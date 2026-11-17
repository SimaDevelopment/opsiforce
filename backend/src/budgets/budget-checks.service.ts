import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { and, eq, inArray, type SQL } from 'drizzle-orm';
import { db } from '../../db';
import { projects, projectVirtualKeys, tenants } from '../../db/schema';
import { BifrostApiError, BifrostService } from '../bifrost/bifrost.service';
import type { BifrostBudget, BifrostBudgetRow, BifrostModelConfig } from '../bifrost/bifrost.types';
import { ProjectEventsService } from '../project/project-events.service';
import { chunked, crossedBudgetsOf, writeBudgetStates, type BudgetOwner, type BudgetReading } from './budget-states';
import {
  BUDGET_CHECK_JOB,
  BUDGET_CHECK_QUEUE,
  RUN_ENDED_CHECK_DELAY_MS,
  type BudgetCheckJobData,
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

function scopeName(scope: BudgetCheckScope): string {
  if (scope === 'all') return 'every Project';
  if ('projectId' in scope) return `Project ${scope.projectId}`;
  if ('projectIds' in scope) return `${scope.projectIds.length} Project(s)`;
  return `Organization ${scope.tenantId}`;
}

function customersOf(owners: readonly ProjectBudgetOwners[]): Map<string, string> {
  return new Map(
    owners.flatMap((owner) => (owner.tenantId && owner.customerId ? [[owner.tenantId, owner.customerId] as const] : []))
  );
}

type BudgetHolder = `customer:${string}` | `team:${string}` | `key:${string}`;

function holdersOf(rows: readonly BifrostBudgetRow[], configs: readonly BifrostModelConfig[]) {
  const keyOfConfig = new Map(
    configs.flatMap((config) => (config.model_name === '*' && config.scope_id ? [[config.id, config.scope_id]] : []))
  );
  const budgets = new Map<BudgetHolder, BifrostBudget>();
  for (const row of rows) {
    const keyId = row.model_config_id ? keyOfConfig.get(row.model_config_id) : undefined;
    const holder: BudgetHolder | null = row.customer_id
      ? `customer:${row.customer_id}`
      : row.team_id
        ? `team:${row.team_id}`
        : keyId
          ? `key:${keyId}`
          : null;
    if (holder && !budgets.has(holder)) budgets.set(holder, row);
  }
  return (holder: BudgetHolder): BifrostBudget | null => budgets.get(holder) ?? null;
}

@Injectable()
export class BudgetChecks {
  private readonly logger = new Logger(BudgetChecks.name);

  constructor(
    private readonly bifrost: BifrostService,
    private readonly projectEvents: ProjectEventsService,
    @InjectQueue(BUDGET_CHECK_QUEUE) private readonly queue: Queue<BudgetCheckJobData>
  ) {}

  async checkAfterRun(projectId: string): Promise<void> {
    if (!this.bifrost.isEnabled()) return;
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

  async checkAfterChange(scope: BudgetCheckScope): Promise<void> {
    await this.checkBudgets(scope).catch((err: Error) => {
      this.logger.warn(`Budget check of ${scopeName(scope)} failed: ${err.message}`);
    });
  }

  async checkBudgets(scope: BudgetCheckScope): Promise<void> {
    if (!this.bifrost.isEnabled()) return;
    const owners = await budgetOwnersIn(scope);
    if (owners.length === 0) return;
    const readings = scope === 'all' ? await this.readAll(owners) : await this.read(owners);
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

  private async read(owners: readonly ProjectBudgetOwners[]): Promise<BudgetReading[]> {
    const readings: BudgetReading[] = [];
    for (const [tenantId, customerId] of customersOf(owners)) {
      readings.push(
        ...this.reading({ tenantId }, await this.budgetOf(() => this.bifrost.getCustomerBudget(customerId)))
      );
    }
    for (const chunk of chunked(owners, PROJECTS_READ_AT_ONCE)) {
      const read = await Promise.all(chunk.map((owner) => this.readProject(owner)));
      readings.push(...read.flat());
    }
    return readings;
  }

  private async readAll(owners: readonly ProjectBudgetOwners[]): Promise<BudgetReading[]> {
    const [rows, configs] = await Promise.all([this.bifrost.getAllBudgets(), this.bifrost.getVirtualKeyModelConfigs()]);
    const budgetOf = holdersOf(rows, configs);
    const readings: BudgetReading[] = [...customersOf(owners)].map(([tenantId, customerId]) => ({
      owner: { tenantId },
      budget: budgetOf(`customer:${customerId}`),
    }));
    for (const { projectId, teamId, chatKeyId, appKeyId } of owners) {
      if (teamId) readings.push({ owner: { projectId, level: 'project' }, budget: budgetOf(`team:${teamId}`) });
      if (chatKeyId) readings.push({ owner: { projectId, level: 'chat' }, budget: budgetOf(`key:${chatKeyId}`) });
      if (appKeyId) readings.push({ owner: { projectId, level: 'app' }, budget: budgetOf(`key:${appKeyId}`) });
    }
    return readings;
  }

  private async readProject(owner: ProjectBudgetOwners): Promise<BudgetReading[]> {
    const { projectId, teamId, chatKeyId, appKeyId } = owner;
    const [project, chat, app] = await Promise.all([
      teamId ? this.budgetOf(() => this.bifrost.getTeamBudget(teamId)) : undefined,
      chatKeyId ? this.budgetOf(() => this.bifrost.getVirtualKeyBudget(chatKeyId)) : undefined,
      appKeyId ? this.budgetOf(() => this.bifrost.getVirtualKeyBudget(appKeyId)) : undefined,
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

function projectsIn(scope: BudgetCheckScope): SQL | undefined {
  if (scope === 'all') return undefined;
  if ('projectId' in scope) return eq(projects.id, scope.projectId);
  if ('projectIds' in scope) return inArray(projects.id, [...scope.projectIds]);
  return eq(projects.tenantId, scope.tenantId);
}

async function budgetOwnersIn(scope: BudgetCheckScope): Promise<ProjectBudgetOwners[]> {
  if (scope !== 'all' && 'projectIds' in scope && scope.projectIds.length === 0) return [];
  const rows = await db
    .select({
      projectId: projects.id,
      tenantId: projects.tenantId,
      customerId: tenants.bifrostTenantId,
      teamId: projects.bifrostProjectId,
    })
    .from(projects)
    .leftJoin(tenants, eq(tenants.id, projects.tenantId))
    .where(projectsIn(scope));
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
        scope === 'all'
          ? undefined
          : inArray(
              projectVirtualKeys.projectId,
              rows.map((row) => row.projectId)
            ),
        eq(projectVirtualKeys.status, 'active')
      )
    );
  const keysOf = new Map<string, typeof keys>();
  for (const key of keys) {
    const group = `${key.projectId}:${key.keyType}`;
    keysOf.set(group, [...(keysOf.get(group) ?? []), key]);
  }
  const keyOf = (projectId: string, keyType: 'chat' | 'backend') => {
    const candidates = keysOf.get(`${projectId}:${keyType}`) ?? [];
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
