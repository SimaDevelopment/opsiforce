import { setTimeout as sleep } from 'node:timers/promises';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { eq } from 'drizzle-orm';
import { db } from '../../db';
import { projects } from '../../db/schema';
import {
  EnvironmentNotRunning,
  PodTimeout,
  PodUnreachable,
  type EnvironmentNotRunningState,
} from '../agent-session/agent-session.errors';
import { PlatformPromptService } from '../agent-session/platform-prompt.service';
import { Deadline } from '../common/deadline';
import { lockScheduleDelivery, tryLockScheduleDelivery } from '../common/locks';
import { ScheduleService } from './schedule.service';
import { ProjectService } from '../project/project.service';
import { AppReadinessService } from '../project/app-readiness.service';
import { ProxyService } from '../proxy/proxy.service';
import type { PodRequestInit } from '../pod/pod-fetch';
import {
  SCHEDULE_QUEUE_NAME,
  type ScheduleJobData,
  type ScheduleRun,
  type ScheduleSkipReason,
  type ScheduleTrigger,
} from './schedule.types';

const APP_ANSWER_TIMEOUT_MS = 5 * 60 * 1000;
const APP_STARTUP_TIMEOUT_MS = 120_000;
const WOKEN_APP_RETRY_PAUSE_MS = 3_000;
const APP_NOT_READY_STATUSES = new Set([502, 503]);
const AGENT_WAKE_DEADLINE_MS = 120_000;
const LATE_AFTER_MS = 60_000;
const NOT_RUNNING_RUNS: Record<EnvironmentNotRunningState, ScheduleRun> = {
  disabled: { outcome: 'skipped', reason: 'project-disabled' },
  failed: { outcome: 'failed', reason: 'environment-failed' },
  starting: { outcome: 'failed', reason: 'environment-start-timeout' },
  'not-found': { outcome: 'failed', reason: 'project-missing' },
};

type ScheduleRow = NonNullable<Awaited<ReturnType<ScheduleService['findOneRaw']>>>;

interface Firing {
  schedule: ScheduleRow;
  trigger: ScheduleTrigger;
  late: boolean;
  slot: number;
}

function isConnectionRefused(error: unknown): boolean {
  return (error as { cause?: { code?: string } } | null)?.cause?.code === 'ECONNREFUSED';
}

@Processor(SCHEDULE_QUEUE_NAME)
export class ScheduleWorker extends WorkerHost {
  private readonly logger = new Logger(ScheduleWorker.name);

  constructor(
    private readonly scheduleService: ScheduleService,
    private readonly projectService: ProjectService,
    private readonly appReadiness: AppReadinessService,
    private readonly proxyService: ProxyService,
    private readonly platformPrompts: PlatformPromptService
  ) {
    super();
  }

  async process(job: Job<ScheduleJobData>): Promise<void> {
    const { scheduleId } = job.data;
    const isManual = job.name === 'manual';

    const trigger: ScheduleTrigger = isManual ? 'manual' : 'cron';

    const schedule = await this.scheduleService.findOneRaw(scheduleId);
    if (!schedule) {
      this.logger.warn(`Schedule ${scheduleId} not found, skipping`);
      return;
    }

    if (!isManual && (!schedule.isActive || schedule.doneAt)) {
      return;
    }
    if (!isManual && (job.data.runAt ?? null) !== (schedule.runAt?.getTime() ?? null)) {
      return;
    }

    const runAt = isManual ? null : schedule.runAt;
    const plannedAt = isManual ? null : (runAt?.getTime() ?? job.opts.prevMillis ?? null);
    const firing: Firing = {
      schedule,
      trigger,
      late: plannedAt !== null && Date.now() - plannedAt > LATE_AFTER_MS,
      slot: plannedAt ?? job.timestamp,
    };
    try {
      await this.fire(firing);
    } finally {
      if (runAt) await this.scheduleService.markDone(scheduleId, runAt);
    }
  }

  private async fire(firing: Firing): Promise<void> {
    const { schedule } = firing;
    const [project] = await db.select().from(projects).where(eq(projects.id, schedule.projectId));

    if (!project) {
      await this.record(firing, NOT_RUNNING_RUNS['not-found']);
      return;
    }

    if (schedule.kind === 'agent') {
      await this.sendPrompt(firing);
      return;
    }
    await this.callAppSchedule(firing);
  }

  private record({ schedule, trigger, late }: Firing, run: ScheduleRun): Promise<void> {
    return this.scheduleService.recordExecution(schedule.id, trigger, { ...run, late });
  }

  private async sendPrompt(firing: Firing): Promise<void> {
    await db.transaction(async (tx) => {
      if (firing.trigger === 'manual') {
        await lockScheduleDelivery(tx, firing.schedule.id);
      } else if (!(await tryLockScheduleDelivery(tx, firing.schedule.id))) {
        await this.record(firing, { outcome: 'skipped', reason: 'previous-run-sending' });
        return;
      }
      const schedule = await this.scheduleService.findOneRaw(firing.schedule.id);
      if (schedule) await this.deliverPrompt({ ...firing, schedule });
    });
  }

  private async deliverPrompt(firing: Firing): Promise<void> {
    const { schedule, trigger } = firing;
    const sameSession = schedule.session !== 'new';
    try {
      const waiting = trigger === 'cron' ? await this.waitingFromLastRun(schedule) : null;
      if (waiting) {
        await this.record(firing, { outcome: 'skipped', ...waiting });
        return;
      }
      const delivered = await this.platformPrompts.send({
        environmentId: schedule.projectEnvironmentId,
        text: schedule.prompt ?? '',
        sessionId: sameSession ? schedule.sessionId : null,
        newSessionTitle: schedule.name,
        sender: { kind: 'schedule', id: schedule.id, name: schedule.name },
        occurrence: { key: `schedule:${schedule.id}`, at: firing.slot },
        deadline: Deadline.in(AGENT_WAKE_DEADLINE_MS),
      });
      const replacedSession = sameSession && delivered.startedSession;
      if (replacedSession) await this.scheduleService.keepSession(schedule.id, delivered.sessionId);
      await this.record(firing, {
        outcome: 'delivered',
        sessionId: delivered.sessionId,
        messageId: delivered.messageId,
        reason: replacedSession ? (schedule.sessionId === null ? 'session-started' : 'session-replaced') : null,
      });
    } catch (error) {
      if (error instanceof EnvironmentNotRunning) {
        await this.record(firing, NOT_RUNNING_RUNS[error.state]);
        return;
      }
      const reason =
        error instanceof PodUnreachable || error instanceof PodTimeout ? 'agent-unreachable' : 'prompt-not-sent';
      await this.record(firing, { outcome: 'failed', reason, error: messageOf(error) });
      this.logger.error(`Schedule "${schedule.name}" could not send its Prompt: ${messageOf(error)}`);
    }
  }

  private async waitingFromLastRun(
    schedule: ScheduleRow
  ): Promise<{ reason: ScheduleSkipReason; sessionId: string } | null> {
    const last = await this.scheduleService.lastDelivery(schedule.id);
    if (!last) return null;
    if (schedule.session === 'new') {
      const active = await this.platformPrompts.isSessionActive(schedule.projectEnvironmentId, last.sessionId);
      return active ? { reason: 'session-still-busy', sessionId: last.sessionId } : null;
    }
    const waiting = await this.platformPrompts.isWaitingInInbox(
      schedule.projectEnvironmentId,
      last.sessionId,
      last.messageId
    );
    return waiting ? { reason: 'prompt-still-waiting', sessionId: last.sessionId } : null;
  }

  private async callAppSchedule(firing: Firing): Promise<void> {
    const { schedule } = firing;
    const routingId = schedule.projectEnvironmentId;
    const ensured = await this.projectService.ensureEnvironmentById(routingId, 'app');

    if (ensured.state === 'disabled' || ensured.state === 'failed') {
      await this.record(firing, NOT_RUNNING_RUNS[ensured.state]);
      return;
    }

    const woken = ensured.state === 'starting';
    if (woken && !(await this.appReadiness.awaitReady(routingId, APP_STARTUP_TIMEOUT_MS))) {
      await this.record(firing, NOT_RUNNING_RUNS.starting);
      return;
    }
    const start = Date.now();

    try {
      const response = woken ? await this.callWokenApp(routingId, schedule) : await this.callApp(routingId, schedule);
      const latencyMs = Date.now() - start;
      await this.record(firing, { statusCode: response.status, latencyMs });

      this.logger.log(`Schedule "${schedule.name}" fired: ${response.status} in ${latencyMs}ms`);
    } catch (err) {
      const latencyMs = Date.now() - start;
      const errorMessage = messageOf(err);
      const reason = isTimeout(err) ? 'app-timeout' : 'app-unreachable';
      await this.record(firing, { outcome: 'failed', reason, latencyMs, error: errorMessage });
      this.logger.error(`Schedule "${schedule.name}" failed: ${errorMessage}`);
    }
  }

  private async callWokenApp(routingId: string, schedule: ScheduleRow): Promise<Response> {
    try {
      const response = await this.callApp(routingId, schedule);
      if (!APP_NOT_READY_STATUSES.has(response.status)) return response;
      await response.body?.cancel();
    } catch (error) {
      if (!isConnectionRefused(error)) throw error;
    }
    await sleep(WOKEN_APP_RETRY_PAUSE_MS);
    return this.callApp(routingId, schedule);
  }

  private callApp(routingId: string, schedule: ScheduleRow): Promise<Response> {
    const extraHeaders =
      schedule.headers && typeof schedule.headers === 'object' ? (schedule.headers as Record<string, string>) : {};
    const hasBody = schedule.body != null && schedule.method !== 'GET';
    const init: PodRequestInit = {
      method: schedule.method ?? 'POST',
      headers: {
        ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
        ...extraHeaders,
      },
      ...(hasBody ? { body: JSON.stringify(schedule.body) } : {}),
      signal: AbortSignal.timeout(APP_ANSWER_TIMEOUT_MS),
    };
    return this.proxyService.fetchApp(routingId, schedule.targetPath ?? '/', init);
  }
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === 'TimeoutError';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
