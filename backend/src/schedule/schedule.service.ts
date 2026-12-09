import { Injectable, Logger, NotFoundException, type OnApplicationBootstrap } from '@nestjs/common';
import { eq, and, asc, desc, inArray, isNull, sql } from 'drizzle-orm';
import crypto from 'crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { db } from '../../db';
import { lockScheduleClock, type DbExecutor } from '../common/locks';
import {
  projectSchedules,
  scheduleExecutions,
  projects,
  projectSettings,
  projectEnvironments,
  environments,
  users,
} from '../../db/schema';
import { DEVELOPMENT_ENVIRONMENT_NAME } from '../environment/environment.types';
import { nextRunAtOf } from './next-run';
import type {
  CreateScheduleDto,
  ScheduleEdit,
  ScheduleJobData,
  ScheduleProject,
  ScheduleRun,
  ScheduleRunReason,
  ScheduleSummary,
  ScheduleStatus,
  ScheduleTrigger,
} from './schedule.types';
import { SCHEDULE_QUEUE_NAME } from './schedule.types';
import { assertRunAtAhead, scheduleTimeOf } from './schedule-time';
import { scheduleEditOf } from './schedule-request';
import { scheduleDtoOf } from './stored-schedule';
import { ScheduleFieldRefused } from './schedule-refusal';

export type StoredSchedule = CreateScheduleDto & { timeZone?: string; doneAt?: string | null };

interface ClockedSchedule {
  id: string;
  cronPattern: string | null;
  runAt: Date | null;
  doneAt: Date | null;
  timeZone: string;
  isActive: boolean;
}

const CLOCK_FIELDS = {
  id: projectSchedules.id,
  cronPattern: projectSchedules.cronPattern,
  runAt: projectSchedules.runAt,
  doneAt: projectSchedules.doneAt,
  timeZone: projectSchedules.timeZone,
  isActive: projectSchedules.isActive,
};

export function statusOf(schedule: { doneAt: Date | null; isActive: boolean }): ScheduleStatus {
  if (schedule.doneAt) return 'done';
  return schedule.isActive ? 'active' : 'paused';
}

function withStatus<T extends { doneAt: Date | null; isActive: boolean }>(schedule: T): T & { status: ScheduleStatus } {
  return { ...schedule, status: statusOf(schedule) };
}

function onceJobId(scheduleId: string, runAt: Date): string {
  return `once-${scheduleId}-${runAt.getTime()}`;
}

const PENDING_JOB_STATES = new Set(['active', 'delayed', 'waiting', 'waiting-children', 'prioritized']);

@Injectable()
export class ScheduleService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ScheduleService.name);

  constructor(@InjectQueue(SCHEDULE_QUEUE_NAME) private readonly queue: Queue<ScheduleJobData>) {}

  async onApplicationBootstrap(): Promise<void> {
    const rows = await db.select(CLOCK_FIELDS).from(projectSchedules);

    for (const row of rows) {
      try {
        await this.syncClock(row, row.runAt);
      } catch (error) {
        this.logger.warn(`Could not restore the clock of schedule ${row.id}: ${(error as Error).message}`);
      }
    }
    this.logger.log(`Restored the clocks of ${rows.length} schedules`);
  }

  async register(projectId: string, projectEnvironmentId: string, tenantId: string, dto: CreateScheduleDto) {
    return this.upsert(projectId, projectEnvironmentId, tenantId, dto, { refusePastRunAt: true });
  }

  async upsert(
    projectId: string,
    projectEnvironmentId: string,
    tenantId: string,
    dto: CreateScheduleDto,
    options: { storedTimeZone?: string; storedDoneAt?: string | null; refusePastRunAt?: boolean } = {}
  ) {
    const [settings] = await db
      .select({ timezone: projectSettings.timezone })
      .from(projectSettings)
      .where(eq(projectSettings.projectId, projectId));

    const tz = options.storedTimeZone ?? (settings?.timezone || 'UTC');
    const time = scheduleTimeOf(dto, tz);
    if (options.refusePastRunAt) assertRunAtAhead(time, dto.runAt);
    const parts = kindFields(dto);
    const chosenSession = dto.kind === 'agent' && dto.sessionId !== undefined ? { sessionId: dto.sessionId } : {};
    const doneAt = options.storedDoneAt ? new Date(options.storedDoneAt) : null;
    const [previous] = await db
      .select({ runAt: projectSchedules.runAt })
      .from(projectSchedules)
      .where(and(eq(projectSchedules.projectEnvironmentId, projectEnvironmentId), eq(projectSchedules.name, dto.name)));

    const [row] = await db
      .insert(projectSchedules)
      .values({
        id: crypto.randomUUID(),
        projectId,
        projectEnvironmentId,
        tenantId,
        name: dto.name,
        kind: dto.kind,
        ...time,
        doneAt,
        timeZone: tz,
        ...parts,
        ...chosenSession,
        isActive: dto.isActive ?? true,
      })
      .onConflictDoUpdate({
        target: [projectSchedules.projectEnvironmentId, projectSchedules.name],
        set: {
          ...time,
          doneAt,
          ...parts,
          ...chosenSession,
          timeZone: tz,
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          updatedAt: new Date(),
        },
        setWhere: eq(projectSchedules.kind, dto.kind),
      })
      .returning();

    if (!row) {
      throw new ScheduleFieldRefused(
        'kind',
        `kind "${dto.kind}" does not match the Schedule named "${dto.name}", whose kind cannot change: delete it first.`
      );
    }

    await this.syncClock(row, previous?.runAt ?? null);

    this.logger.log(`Upserted schedule "${dto.name}" for environment ${projectEnvironmentId}`);
    return row;
  }

  async setForEnvironment(
    projectId: string,
    projectEnvironmentId: string,
    tenantId: string,
    schedules: readonly StoredSchedule[]
  ): Promise<void> {
    const existing = await this.findByEnvironment(projectEnvironmentId);
    for (const { timeZone, doneAt, ...schedule } of schedules) {
      const replaced = existing.find((row) => row.name === schedule.name && row.kind !== schedule.kind);
      if (replaced) await this.removeByEnvironment(projectEnvironmentId, replaced.id);
      await this.upsert(projectId, projectEnvironmentId, tenantId, schedule, {
        storedTimeZone: timeZone,
        storedDoneAt: doneAt,
      });
    }
    const kept = new Set(schedules.map((schedule) => schedule.name));
    for (const current of await this.findByEnvironment(projectEnvironmentId)) {
      if (!kept.has(current.name)) await this.removeByEnvironment(projectEnvironmentId, current.id);
    }
  }

  async findByEnvironment(projectEnvironmentId: string) {
    const rows = await db
      .select()
      .from(projectSchedules)
      .where(eq(projectSchedules.projectEnvironmentId, projectEnvironmentId))
      .orderBy(desc(projectSchedules.createdAt));
    return rows.map(withStatus);
  }

  async findByTenant(
    tenantId: string,
    filter?: { environmentId?: string; projectEnvironmentId?: string; scheduleId?: string }
  ): Promise<ScheduleSummary[]> {
    const conditions = [eq(projectSchedules.tenantId, tenantId)];
    if (filter?.environmentId) {
      conditions.push(eq(projectEnvironments.environmentId, filter.environmentId));
    }
    if (filter?.projectEnvironmentId) {
      conditions.push(eq(projectSchedules.projectEnvironmentId, filter.projectEnvironmentId));
    }
    if (filter?.scheduleId) {
      conditions.push(eq(projectSchedules.id, filter.scheduleId));
    }

    const rows = await db
      .select({
        id: projectSchedules.id,
        projectId: projectSchedules.projectId,
        projectEnvironmentId: projectSchedules.projectEnvironmentId,
        tenantId: projectSchedules.tenantId,
        name: projectSchedules.name,
        kind: projectSchedules.kind,
        cronPattern: projectSchedules.cronPattern,
        runAt: projectSchedules.runAt,
        doneAt: projectSchedules.doneAt,
        timeZone: projectSchedules.timeZone,
        targetPath: projectSchedules.targetPath,
        method: projectSchedules.method,
        body: projectSchedules.body,
        headers: projectSchedules.headers,
        prompt: projectSchedules.prompt,
        session: projectSchedules.session,
        sessionId: projectSchedules.sessionId,
        isActive: projectSchedules.isActive,
        createdAt: projectSchedules.createdAt,
        updatedAt: projectSchedules.updatedAt,
        projectTitle: projects.title,
        environmentName: environments.name,
        isDefault: projectEnvironments.isDefault,
      })
      .from(projectSchedules)
      .innerJoin(projects, eq(projects.id, projectSchedules.projectId))
      .leftJoin(projectEnvironments, eq(projectEnvironments.id, projectSchedules.projectEnvironmentId))
      .leftJoin(environments, eq(environments.id, projectEnvironments.environmentId))
      .where(and(...conditions))
      .orderBy(desc(projectSchedules.createdAt));

    const lastRuns = await this.lastRunsOf(rows.map((row) => row.id));
    const now = Date.now();
    return rows.map((row) => {
      const schedule = withStatus(row);
      return {
        ...schedule,
        environmentName: row.isDefault ? DEVELOPMENT_ENVIRONMENT_NAME : row.environmentName,
        nextRunAt: nextRunAtOf(schedule, now),
        lastRun: lastRuns.get(row.id) ?? null,
      };
    });
  }

  async findSummary(scheduleId: string, tenantId: string): Promise<ScheduleSummary> {
    const [schedule] = await this.findByTenant(tenantId, { scheduleId });
    if (!schedule) throw new NotFoundException(`Schedule ${scheduleId} not found`);
    return schedule;
  }

  async projectsOf(tenantId: string): Promise<ScheduleProject[]> {
    const rows = await db
      .select({
        projectId: projects.id,
        title: projects.title,
        createdBy: projects.createdBy,
        createdByName: sql<string | null>`COALESCE(${users.displayName}, ${users.email})`,
        projectEnvironmentId: projectEnvironments.id,
        isDefault: projectEnvironments.isDefault,
        environmentName: environments.name,
      })
      .from(projects)
      .innerJoin(projectEnvironments, eq(projectEnvironments.projectId, projects.id))
      .leftJoin(environments, eq(environments.id, projectEnvironments.environmentId))
      .leftJoin(users, eq(users.id, projects.createdBy))
      .where(and(eq(projects.tenantId, tenantId), isNull(projects.kind)))
      .orderBy(asc(projects.createdAt), desc(projectEnvironments.isDefault), asc(projectEnvironments.createdAt));

    const byProject = new Map<string, ScheduleProject>();
    for (const row of rows) {
      const project = byProject.get(row.projectId) ?? {
        id: row.projectId,
        title: row.title,
        createdBy: row.createdBy,
        createdByName: row.createdByName,
        environments: [],
      };
      project.environments.push({
        id: row.projectEnvironmentId,
        name: row.isDefault ? DEVELOPMENT_ENVIRONMENT_NAME : (row.environmentName ?? 'Environment'),
        isDefault: row.isDefault,
      });
      byProject.set(row.projectId, project);
    }
    return [...byProject.values()];
  }

  private async lastRunsOf(scheduleIds: string[]): Promise<Map<string, ScheduleSummary['lastRun']>> {
    if (scheduleIds.length === 0) return new Map();
    const latestRun = db
      .select({
        firedAt: scheduleExecutions.firedAt,
        outcome: scheduleExecutions.outcome,
        reason: scheduleExecutions.reason,
        statusCode: scheduleExecutions.statusCode,
        late: scheduleExecutions.late,
        note: scheduleExecutions.note,
        error: scheduleExecutions.error,
      })
      .from(scheduleExecutions)
      .where(eq(scheduleExecutions.scheduleId, projectSchedules.id))
      .orderBy(desc(scheduleExecutions.firedAt))
      .limit(1)
      .as('latest_run');
    const runs = await db
      .select({
        scheduleId: projectSchedules.id,
        firedAt: latestRun.firedAt,
        outcome: latestRun.outcome,
        reason: latestRun.reason,
        statusCode: latestRun.statusCode,
        late: latestRun.late,
        note: latestRun.note,
        error: latestRun.error,
      })
      .from(projectSchedules)
      .innerJoinLateral(latestRun, sql`true`)
      .where(inArray(projectSchedules.id, scheduleIds));
    return new Map(
      runs.map(({ scheduleId, reason, ...run }) => [scheduleId, { ...run, reason: reason as ScheduleRunReason | null }])
    );
  }

  async findOne(scheduleId: string, tenantId: string) {
    const [schedule] = await db
      .select()
      .from(projectSchedules)
      .where(and(eq(projectSchedules.id, scheduleId), eq(projectSchedules.tenantId, tenantId)));

    if (!schedule) throw new NotFoundException(`Schedule ${scheduleId} not found`);
    return schedule;
  }

  async findOneRaw(scheduleId: string) {
    const [schedule] = await db.select().from(projectSchedules).where(eq(projectSchedules.id, scheduleId));

    return schedule ?? null;
  }

  async update(scheduleId: string, tenantId: string, edit: ScheduleEdit) {
    const { updated, previousRunAt } = await db.transaction(async (tx) => {
      const [schedule] = await tx
        .select()
        .from(projectSchedules)
        .where(and(eq(projectSchedules.id, scheduleId), eq(projectSchedules.tenantId, tenantId)))
        .for('update');
      if (!schedule) throw new NotFoundException(`Schedule ${scheduleId} not found`);
      return { updated: await this.applyEdit(tx, schedule, edit), previousRunAt: schedule.runAt };
    });
    await this.syncSavedClock(scheduleId, previousRunAt);
    this.logger.log(`Updated schedule ${scheduleId}`);
    return updated;
  }

  private async applyEdit(tx: DbExecutor, schedule: typeof projectSchedules.$inferSelect, edit: ScheduleEdit) {
    const dto = scheduleEditOf(scheduleDtoOf(schedule), edit);
    const time = scheduleTimeOf(dto, schedule.timeZone);
    const newTime = edit.cronPattern !== undefined || edit.runAt !== undefined;
    if (newTime) assertRunAtAhead(time, dto.runAt);
    const newSessionChoice = dto.kind === 'agent' && dto.session !== schedule.session;

    const [updated] = await tx
      .update(projectSchedules)
      .set({
        ...time,
        ...kindFields(dto),
        ...(newSessionChoice ? { sessionId: null } : {}),
        ...(dto.kind === 'agent' && dto.sessionId !== undefined ? { sessionId: dto.sessionId } : {}),
        ...(newTime ? { doneAt: null } : {}),
        isActive: dto.isActive ?? schedule.isActive,
        updatedAt: new Date(),
      })
      .where(eq(projectSchedules.id, schedule.id))
      .returning();
    return updated;
  }

  private async syncSavedClock(scheduleId: string, previousRunAt: Date | null): Promise<void> {
    await db.transaction(async (tx) => {
      await lockScheduleClock(tx, scheduleId);
      const [saved] = await tx.select(CLOCK_FIELDS).from(projectSchedules).where(eq(projectSchedules.id, scheduleId));
      if (saved) await this.syncClock(saved, previousRunAt);
    });
  }

  async remove(scheduleId: string, tenantId: string) {
    const schedule = await this.findOne(scheduleId, tenantId);
    await this.removeClock(schedule);
    await db.delete(projectSchedules).where(eq(projectSchedules.id, scheduleId));
    this.logger.log(`Deleted schedule ${scheduleId}`);
  }

  async removeByEnvironment(projectEnvironmentId: string, scheduleId: string) {
    const [schedule] = await db
      .select()
      .from(projectSchedules)
      .where(and(eq(projectSchedules.projectEnvironmentId, projectEnvironmentId), eq(projectSchedules.id, scheduleId)));

    if (!schedule) throw new NotFoundException(`Schedule ${scheduleId} not found`);

    await this.removeClock(schedule);
    await db.delete(projectSchedules).where(eq(projectSchedules.id, schedule.id));
    this.logger.log(`Deleted schedule ${scheduleId} for environment ${projectEnvironmentId}`);
  }

  async removeAllForProject(projectId: string) {
    const rows = await db
      .select({ id: projectSchedules.id, runAt: projectSchedules.runAt })
      .from(projectSchedules)
      .where(eq(projectSchedules.projectId, projectId));

    await Promise.all(rows.map((row) => this.removeClock(row).catch(() => {})));

    await db.delete(projectSchedules).where(eq(projectSchedules.projectId, projectId));
    this.logger.log(`Removed all schedules for project ${projectId}`);
  }

  async removeAllForEnvironment(projectEnvironmentId: string): Promise<void> {
    const rows = await db
      .select({ id: projectSchedules.id, runAt: projectSchedules.runAt })
      .from(projectSchedules)
      .where(eq(projectSchedules.projectEnvironmentId, projectEnvironmentId));

    await Promise.all(rows.map((row) => this.removeClock(row).catch(() => {})));

    await db.delete(projectSchedules).where(eq(projectSchedules.projectEnvironmentId, projectEnvironmentId));
    this.logger.log(`Removed all schedules for environment ${projectEnvironmentId}`);
  }

  async triggerNow(scheduleId: string) {
    await this.queue.add('manual', { scheduleId }, { jobId: `manual:${scheduleId}:${Date.now()}` });
  }

  async getExecutions(scheduleId: string, limit = 50) {
    return db
      .select()
      .from(scheduleExecutions)
      .where(eq(scheduleExecutions.scheduleId, scheduleId))
      .orderBy(desc(scheduleExecutions.firedAt))
      .limit(limit);
  }

  async recordExecution(scheduleId: string, trigger: ScheduleTrigger, run: ScheduleRun & { late?: boolean }) {
    await db.insert(scheduleExecutions).values({
      id: crypto.randomUUID(),
      scheduleId,
      trigger,
      ...run,
    });
  }

  async lastDelivery(scheduleId: string): Promise<{ sessionId: string; messageId: string } | null> {
    const [last] = await db
      .select({ sessionId: scheduleExecutions.sessionId, messageId: scheduleExecutions.messageId })
      .from(scheduleExecutions)
      .where(and(eq(scheduleExecutions.scheduleId, scheduleId), eq(scheduleExecutions.outcome, 'delivered')))
      .orderBy(desc(scheduleExecutions.firedAt))
      .limit(1);
    if (!last?.sessionId || !last.messageId) return null;
    return { sessionId: last.sessionId, messageId: last.messageId };
  }

  async keepSession(scheduleId: string, sessionId: string): Promise<void> {
    await db
      .update(projectSchedules)
      .set({ sessionId, updatedAt: new Date() })
      .where(eq(projectSchedules.id, scheduleId));
  }

  async markDone(scheduleId: string, runAt: Date): Promise<void> {
    await db
      .update(projectSchedules)
      .set({ doneAt: new Date(), updatedAt: new Date() })
      .where(and(eq(projectSchedules.id, scheduleId), eq(projectSchedules.runAt, runAt)));
  }

  private async syncClock(schedule: ClockedSchedule, previousRunAt: Date | null): Promise<void> {
    if (previousRunAt !== null && previousRunAt.getTime() !== schedule.runAt?.getTime()) {
      await this.removeOnceJob(schedule.id, previousRunAt);
    }
    if (schedule.runAt !== null) {
      await this.removeJobScheduler(schedule.id);
      await this.syncOnceJob(schedule, schedule.runAt);
      return;
    }
    if (!schedule.isActive || schedule.cronPattern === null) {
      await this.removeJobScheduler(schedule.id);
      return;
    }
    const current = await this.queue.getJobScheduler(`schedule:${schedule.id}`);
    if (current?.pattern === schedule.cronPattern && current.tz === schedule.timeZone) return;
    await this.queue.upsertJobScheduler(
      `schedule:${schedule.id}`,
      { pattern: schedule.cronPattern, tz: schedule.timeZone },
      { name: 'fire-schedule', data: { scheduleId: schedule.id } }
    );
  }

  private async syncOnceJob(schedule: ClockedSchedule, runAt: Date): Promise<void> {
    if (!schedule.isActive || schedule.doneAt !== null) {
      await this.removeOnceJob(schedule.id, runAt);
      return;
    }
    const jobId = onceJobId(schedule.id, runAt);
    const job = await this.queue.getJob(jobId);
    if (job && PENDING_JOB_STATES.has(await job.getState())) return;
    await job?.remove();
    await this.queue.add(
      'fire-schedule',
      { scheduleId: schedule.id, runAt: runAt.getTime() },
      { jobId, delay: Math.max(0, runAt.getTime() - Date.now()) }
    );
  }

  private async removeClock(schedule: { id: string; runAt: Date | null }): Promise<void> {
    await this.removeJobScheduler(schedule.id);
    if (schedule.runAt !== null) await this.removeOnceJob(schedule.id, schedule.runAt);
  }

  private async removeOnceJob(scheduleId: string, runAt: Date): Promise<void> {
    const job = await this.queue.getJob(onceJobId(scheduleId, runAt));
    if (!job || (await job.getState()) === 'active') return;
    await job.remove();
  }

  private async removeJobScheduler(scheduleId: string) {
    await this.queue.removeJobScheduler(`schedule:${scheduleId}`);
  }
}

function kindFields(dto: CreateScheduleDto) {
  if (dto.kind === 'agent') {
    const agentPart = { targetPath: null, method: null, body: null, headers: null, prompt: dto.prompt };
    if (dto.session === 'new') return { ...agentPart, session: dto.session, sessionId: null };
    return { ...agentPart, session: dto.session };
  }
  return {
    targetPath: dto.targetPath,
    method: dto.method || 'POST',
    body: dto.body ?? null,
    headers: dto.headers ?? null,
    prompt: null,
    session: null,
  };
}
