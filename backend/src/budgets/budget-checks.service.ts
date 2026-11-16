import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../db';
import { projects, projectVirtualKeys, tenants } from '../../db/schema';
import { BifrostApiError, BifrostService } from '../bifrost/bifrost.service';
import type { BifrostBudget } from '../bifrost/bifrost.types';
import { ProjectEventsService } from '../project/project-events.service';
import { crossedBudgetsOf, writeBudgetStates, type BudgetOwner, type BudgetReading } from './budget-states';
import {
  BUDGET_CHECK_JOB,
  BUDGET_CHECK_QUEUE,
  RUN_ENDED_CHECK_DELAY_MS,
  type BudgetCheckJobData,
  type BudgetCheckOptions,
  type BudgetCheckScope,
} from './budgets.types';

const PROJECTS_READ_AT_ONCE = 10;

interface ProjectBudgetOwners {
  projectId: string;
  tenantId: string | null;
  customerId: string | null;
  teamId: string | null;
  chatKeyId: string | null;
  appKeyId: string | null;
}

function chunked<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) chunks.push(items.slice(start, start + size));
  return chunks;
}

function isBudgetRefusal(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { type, status } = error as { type?: unknown; status?: unknown };
  return type === 'provider.quota' && status === 402;
}

function scopeName(scope: BudgetCheckScope): string {
  return 'projectId' in scope ? `Project ${scope.projectId}` : `Organization ${scope.tenantId}`;
}

@Injectable()
export class BudgetChecks {
  private readonly logger = new Logger(BudgetChecks.name);

  constructor(
    private readonly bifrost: BifrostService,
    private readonly projectEvents: ProjectEventsService,
    @InjectQueue(BUDGET_CHECK_QUEUE) private readonly queue: Queue<BudgetCheckJobData>
  ) {}

  async checkAfterRun(projectId: string, error?: unknown): Promise<void> {
    if (!this.bifrost.isEnabled()) return;
    if (isBudgetRefusal(error)) await this.checkAfterChange({ projectId }, { keysFromMemory: true });
    await this.queue
      .add(
        BUDGET_CHECK_JOB,
        { projectId },
        { jobId: projectId, delay: RUN_ENDED_CHECK_DELAY_MS, removeOnComplete: true, removeOnFail: true }
      )
      .catch((err: Error) => {
        this.logger.warn(`Could not schedule the Budget check of Project ${projectId}: ${err.message}`);
      });
  }

  async checkAfterChange(scope: BudgetCheckScope, options: BudgetCheckOptions = {}): Promise<void> {
    await this.checkBudgets(scope, options).catch((err: Error) => {
      this.logger.warn(`Budget check of ${scopeName(scope)} failed: ${err.message}`);
    });
  }

  async checkBudgets(scope: BudgetCheckScope, options: BudgetCheckOptions = {}): Promise<void> {
    if (!this.bifrost.isEnabled()) return;
    const owners = await budgetOwnersIn(scope);
    if (owners.length === 0) return;
    const readings = await this.read(owners, options);
    const projectIds = owners.map((owner) => owner.projectId);
    const now = new Date();
    const before = await crossedBudgetsOf(projectIds, now);
    await writeBudgetStates(readings, now);
    const after = await crossedBudgetsOf(projectIds, now);
    const changed = projectIds.filter(
      (projectId) => JSON.stringify(before.get(projectId)) !== JSON.stringify(after.get(projectId))
    );
    await Promise.all(changed.map((projectId) => this.projectEvents.publish(projectId)));
  }

  private async read(owners: readonly ProjectBudgetOwners[], options: BudgetCheckOptions): Promise<BudgetReading[]> {
    const customers = new Map(
      owners.flatMap((owner) =>
        owner.tenantId && owner.customerId ? [[owner.tenantId, owner.customerId] as const] : []
      )
    );
    const readings: BudgetReading[] = [];
    for (const [tenantId, customerId] of customers) {
      readings.push(
        ...this.reading({ tenantId }, await this.budgetOf(() => this.bifrost.getCustomerBudget(customerId)))
      );
    }
    for (const chunk of chunked(owners, PROJECTS_READ_AT_ONCE)) {
      const read = await Promise.all(chunk.map((owner) => this.readProject(owner, options)));
      readings.push(...read.flat());
    }
    return readings;
  }

  private async readProject(owner: ProjectBudgetOwners, options: BudgetCheckOptions): Promise<BudgetReading[]> {
    const { projectId, teamId, chatKeyId, appKeyId } = owner;
    const fromMemory = options.keysFromMemory === true;
    const [project, chat, app] = await Promise.all([
      teamId ? this.budgetOf(() => this.bifrost.getTeamBudget(teamId)) : undefined,
      chatKeyId ? this.budgetOf(() => this.bifrost.getVirtualKeyBudget(chatKeyId, { fromMemory })) : undefined,
      appKeyId ? this.budgetOf(() => this.bifrost.getVirtualKeyBudget(appKeyId, { fromMemory })) : undefined,
    ]);
    return [
      ...this.reading({ projectId, level: 'project' }, project),
      ...this.reading({ projectId, level: 'chat' }, chat),
      ...this.reading({ projectId, level: 'app' }, app),
    ];
  }

  private reading(owner: BudgetOwner, budget: BifrostBudget | null | undefined): BudgetReading[] {
    return budget === undefined ? [] : [{ owner, budget }];
  }

  private async budgetOf(read: () => Promise<BifrostBudget | null>): Promise<BifrostBudget | null | undefined> {
    try {
      return await read();
    } catch (err) {
      if (err instanceof BifrostApiError && err.status === 404) return undefined;
      throw err;
    }
  }
}

async function budgetOwnersIn(scope: BudgetCheckScope): Promise<ProjectBudgetOwners[]> {
  const rows = await db
    .select({
      projectId: projects.id,
      tenantId: projects.tenantId,
      customerId: tenants.bifrostTenantId,
      teamId: projects.bifrostProjectId,
    })
    .from(projects)
    .leftJoin(tenants, eq(tenants.id, projects.tenantId))
    .where('projectId' in scope ? eq(projects.id, scope.projectId) : eq(projects.tenantId, scope.tenantId));
  if (rows.length === 0) return [];
  const keys = await db
    .select({
      projectId: projectVirtualKeys.projectId,
      keyType: projectVirtualKeys.keyType,
      bifrostKeyId: projectVirtualKeys.bifrostKeyId,
      projectEnvironmentId: projectVirtualKeys.projectEnvironmentId,
    })
    .from(projectVirtualKeys)
    .where(
      and(
        inArray(
          projectVirtualKeys.projectId,
          rows.map((row) => row.projectId)
        ),
        eq(projectVirtualKeys.status, 'active')
      )
    );
  const keyOf = (projectId: string, keyType: 'chat' | 'backend') => {
    const candidates = keys.filter((key) => key.projectId === projectId && key.keyType === keyType);
    return (candidates.find((key) => key.projectEnvironmentId === null) ?? candidates[0])?.bifrostKeyId ?? null;
  };
  return rows.map(({ projectId, tenantId, customerId, teamId }) => ({
    projectId,
    tenantId,
    customerId,
    teamId,
    chatKeyId: keyOf(projectId, 'chat'),
    appKeyId: keyOf(projectId, 'backend'),
  }));
}
