import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { and, eq, inArray, type SQL } from 'drizzle-orm';
import { db } from '../../db';
import { projects, projectVirtualKeys, tenants } from '../../db/schema';
import { BifrostApiError, BifrostService } from '../bifrost/bifrost.service';
import type { BifrostBudget, BifrostBudgetRow, BifrostModelConfig } from '../bifrost/bifrost.types';
import { chunked } from '../common/chunked';
import { Mailer } from '../mail/mailer';
import { ProjectEventsService } from '../project/project-events.service';
import { claimCrossings, forgetCrossings, releaseCrossing } from './budget-crossings';
import { crossedBudgetsOf, writeBudgetStates, type BudgetOwner, type BudgetReading } from './budget-states';
import {
  BUDGET_CHECK_JOB,
  BUDGET_CHECK_QUEUE,
  BUDGET_EMAIL_ATTEMPTS,
  BUDGET_EMAIL_FIRST_RETRY_MS,
  BUDGET_EMAIL_JOB,
  BUDGET_EMAIL_QUEUE,
  RUN_ENDED_CHECK_DELAY_MS,
  type BudgetCheckJobData,
  type BudgetEmailJobData,
  type BudgetCheckOptions,
  type BudgetCheckScope,
  type CrossedBudget,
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

function isBudgetRefusal(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { type, status } = error as { type?: unknown; status?: unknown };
  return type === 'provider.quota' && status === 402;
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
    private readonly mailer: Mailer,
    @InjectQueue(BUDGET_CHECK_QUEUE) private readonly queue: Queue<BudgetCheckJobData>,
    @InjectQueue(BUDGET_EMAIL_QUEUE) private readonly emails: Queue<BudgetEmailJobData>
  ) {}

  async checkAfterRun(projectId: string, error?: unknown): Promise<void> {
    if (isBudgetRefusal(error)) return this.checkAfterRefusal(projectId);
    if (!this.bifrost.isEnabled()) return;
    await this.scheduleCheck(projectId);
  }

  async checkAfterRefusal(projectId: string): Promise<void> {
    if (!this.bifrost.isEnabled()) return;
    await this.checkAfterChange({ projectId }, { keysFromMemory: true });
    await this.scheduleCheck(projectId);
  }

  private async scheduleCheck(projectId: string): Promise<void> {
    try {
      const pending = await this.queue.getJob(projectId);
      if (pending && (await pending.isDelayed())) {
        await pending.changeDelay(RUN_ENDED_CHECK_DELAY_MS);
        return;
      }
      await this.queue.add(
        BUDGET_CHECK_JOB,
        { projectId },
        { jobId: projectId, delay: RUN_ENDED_CHECK_DELAY_MS, removeOnComplete: true, removeOnFail: true }
      );
    } catch (err) {
      this.logger.warn(`Could not schedule the Budget check of Project ${projectId}: ${(err as Error).message}`);
    }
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
    const now = new Date();
    const readings = scope === 'all' ? await this.readAll(owners) : await this.read(owners, options);
    const projectIds = scope === 'all' ? owners.map((owner) => owner.projectId) : await projectsReachedBy(owners);
    const before = await crossedBudgetsOf(projectIds, now);
    const emails = await writeBudgetStates(readings, now, (tx, stored) =>
      claimCrossings(tx, stored, now, {
        mailEnabled: this.mailer.enabled,
        quietOnFirstSight: options.quietOnFirstSight === true,
      })
    );
    await Promise.all(emails.map((email) => this.enqueueEmail(email)));
    await this.publishChanged(projectIds, before, await crossedBudgetsOf(projectIds, now));
  }

  private async enqueueEmail(email: BudgetEmailJobData): Promise<void> {
    await this.emails
      .add(BUDGET_EMAIL_JOB, email, {
        attempts: BUDGET_EMAIL_ATTEMPTS,
        backoff: { type: 'exponential', delay: BUDGET_EMAIL_FIRST_RETRY_MS },
        removeOnComplete: true,
        removeOnFail: true,
      })
      .catch(async (err: Error) => {
        this.logger.warn(
          `Could not queue the ${email.kind} email for Project ${email.projectId}'s ${email.budget} Budget: ${err.message}`
        );
        await releaseCrossing(email);
      });
  }

  async checkAfterTestProjectReset(projectId: string): Promise<void> {
    await forgetCrossings(projectId);
    await this.checkAfterChange({ projectId });
  }

  async checkAfterSettingsChange<T>(scope: BudgetCheckScope, change: () => Promise<T>): Promise<T> {
    const projectIds = (await projectsOf(scope)).map((project) => project.projectId);
    const before = await crossedBudgetsOf(projectIds);
    const result = await change();
    await this.publishChanged(projectIds, before, await crossedBudgetsOf(projectIds));
    await this.checkAfterChange(scope);
    return result;
  }

  private async publishChanged(
    projectIds: readonly string[],
    before: Map<string, CrossedBudget[]>,
    after: Map<string, CrossedBudget[]>
  ): Promise<void> {
    const changed = projectIds.filter(
      (projectId) => JSON.stringify(before.get(projectId)) !== JSON.stringify(after.get(projectId))
    );
    await Promise.all(changed.map((projectId) => this.projectEvents.publish(projectId)));
  }

  private async read(owners: readonly ProjectBudgetOwners[], options: BudgetCheckOptions): Promise<BudgetReading[]> {
    const readings: BudgetReading[] = [];
    for (const [tenantId, customerId] of customersOf(owners)) {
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

function projectsIn(scope: BudgetCheckScope): SQL | undefined {
  if (scope === 'all') return undefined;
  if ('projectId' in scope) return eq(projects.id, scope.projectId);
  if ('projectIds' in scope) return inArray(projects.id, [...scope.projectIds]);
  return eq(projects.tenantId, scope.tenantId);
}

async function projectsOf(scope: BudgetCheckScope) {
  if (scope !== 'all' && 'projectIds' in scope && scope.projectIds.length === 0) return [];
  return db
    .select({
      projectId: projects.id,
      tenantId: projects.tenantId,
      customerId: tenants.bifrostTenantId,
      teamId: projects.bifrostProjectId,
    })
    .from(projects)
    .leftJoin(tenants, eq(tenants.id, projects.tenantId))
    .where(projectsIn(scope));
}

async function projectsReachedBy(owners: readonly ProjectBudgetOwners[]): Promise<string[]> {
  const tenantIds = [...customersOf(owners).keys()];
  const siblings =
    tenantIds.length === 0
      ? []
      : await db.select({ projectId: projects.id }).from(projects).where(inArray(projects.tenantId, tenantIds));
  return [...new Set([...owners.map((owner) => owner.projectId), ...siblings.map((row) => row.projectId)])];
}

async function budgetOwnersIn(scope: BudgetCheckScope): Promise<ProjectBudgetOwners[]> {
  const rows = await projectsOf(scope);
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
