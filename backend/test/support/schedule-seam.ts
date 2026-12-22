import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Global, Module, type Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getQueueToken } from '@nestjs/bullmq';
import { defaultRepeatStrategy, type Job } from 'bullmq';
import { GatewayAuthGuard } from '../../src/gateway/gateway-auth.guard';
import { PodService } from '../../src/pod/pod.service';
import { AppReadinessService } from '../../src/project/app-readiness.service';
import { ProjectStatus } from '../../src/project/project.types';
import { ProjectEnvironmentService } from '../../src/project-environment/project-environment.service';
import { ScheduleAdminController } from '../../src/schedule/schedule.controller.admin';
import { ScheduleAgentController } from '../../src/schedule/schedule.controller.agent';
import { ScheduleService } from '../../src/schedule/schedule.service';
import { ScheduleWorker } from '../../src/schedule/schedule.worker';
import { SCHEDULE_QUEUE_NAME, type ScheduleJobData } from '../../src/schedule/schedule.types';
import { assertBullMqJobId, type FakePodService } from './infra-fakes';
import { createObservationSeam, type ObservationSeam, type ObservedProject } from './observation-seam';
import { addMember, type MemberFixture } from './project-fixtures';
import { waitFor } from './wait-for';

interface QueuedJob {
  id: string;
  name: string;
  data: ScheduleJobData;
  opts: { delay?: number };
  timestamp: number;
  state: 'delayed' | 'waiting' | 'active' | 'completed';
}

export interface ClockEntry {
  id: string;
  pattern?: string;
  tz?: string;
  runAt?: number;
  job: { name: string; data: ScheduleJobData };
}

export class FakeScheduleQueue {
  private readonly entries = new Map<string, ClockEntry>();
  private readonly jobs = new Map<string, QueuedJob>();
  private readonly schedulerWrites = new Map<string, number>();
  private nextId = 1;
  claimWaitingJob: ((job: QueuedJob) => Promise<void>) | null = null;

  async upsertJobScheduler(
    id: string,
    repeat: { pattern: string; tz?: string },
    job: { name: string; data: ScheduleJobData }
  ): Promise<void> {
    defaultRepeatStrategy(Date.now(), repeat);
    this.entries.set(id, { id, pattern: repeat.pattern, tz: repeat.tz, job });
    this.schedulerWrites.set(id, (this.schedulerWrites.get(id) ?? 0) + 1);
  }

  async getJobScheduler(id: string): Promise<{ key: string; pattern?: string; tz?: string } | undefined> {
    const entry = this.entries.get(id);
    return entry && { key: id, pattern: entry.pattern, tz: entry.tz };
  }

  schedulerWritesOf(scheduleId: string): number {
    return this.schedulerWrites.get(`schedule:${scheduleId}`) ?? 0;
  }

  async removeJobScheduler(id: string): Promise<boolean> {
    return this.entries.delete(id);
  }

  async add(
    name: string,
    data: ScheduleJobData,
    opts: { jobId?: string; delay?: number } = {}
  ): Promise<{ id: string }> {
    if (opts.jobId !== undefined) assertBullMqJobId(opts.jobId);
    const id = opts.jobId ?? `job-${this.nextId++}`;
    if (!this.jobs.has(id)) {
      const delay = opts.delay ?? 0;
      this.jobs.set(id, {
        id,
        name,
        data,
        opts: { delay },
        timestamp: Date.now(),
        state: delay > 0 ? 'delayed' : 'waiting',
      });
      const added = this.jobs.get(id);
      if (added?.state === 'waiting' && this.claimWaitingJob) {
        added.state = 'completed';
        await this.claimWaitingJob(added);
      }
    }
    return { id };
  }

  async getJob(id: string) {
    const job = this.jobs.get(id);
    if (!job) return undefined;
    return {
      id,
      data: job.data,
      getState: async () => this.jobs.get(id)?.state ?? 'unknown',
      remove: async () => {
        if (this.jobs.get(id)?.state === 'active') {
          throw new Error(`Job ${id} could not be removed because it is locked by another worker`);
        }
        this.jobs.delete(id);
      },
    };
  }

  clockEntriesOf(scheduleId: string): ClockEntry[] {
    const pending = [...this.jobs.values()]
      .filter((job) => job.name !== 'manual' && job.state !== 'completed')
      .map((job) => ({ id: job.id, runAt: job.timestamp + (job.opts.delay ?? 0), job }));
    return [...this.entries.values(), ...pending].filter((entry) => entry.job.data.scheduleId === scheduleId);
  }

  loseClockEntry(scheduleId: string): void {
    for (const entry of this.clockEntriesOf(scheduleId)) {
      this.entries.delete(entry.id);
      this.jobs.delete(entry.id);
    }
  }

  takeDelayedJobsOf(scheduleId: string): QueuedJob[] {
    return this.take((job) => job.state === 'delayed' && job.data.scheduleId === scheduleId);
  }

  startDelayedJobsOf(scheduleId: string): QueuedJob[] {
    const started = [...this.jobs.values()].filter(
      (job) => job.state === 'delayed' && job.data.scheduleId === scheduleId
    );
    for (const job of started) job.state = 'active';
    return started;
  }

  complete(jobs: QueuedJob[]): void {
    for (const job of jobs) job.state = 'completed';
  }

  takeWaitingJobs(): QueuedJob[] {
    return this.take((job) => job.state === 'waiting');
  }

  private take(due: (job: QueuedJob) => boolean): QueuedJob[] {
    const taken = [...this.jobs.values()].filter(due);
    for (const job of taken) job.state = 'completed';
    return taken;
  }
}

export interface FakeApp {
  port: number;
  requests: { method: string; path: string; body: string }[];
  answerNext: (...statuses: number[]) => void;
  reset: () => void;
  stop: () => Promise<void>;
}

export async function startFakeApp(): Promise<FakeApp> {
  const requests: FakeApp['requests'] = [];
  const scripted: number[] = [];
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      requests.push({ method: req.method ?? '', path: req.url ?? '', body });
      res.writeHead(scripted.shift() ?? 200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    answerNext: (...statuses) => scripted.push(...statuses),
    reset: () => {
      requests.length = 0;
      scripted.length = 0;
    },
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function scheduleRoutesWith(queue: FakeScheduleQueue): Type {
  @Global()
  @Module({
    controllers: [ScheduleAgentController, ScheduleAdminController],
    providers: [GatewayAuthGuard, ScheduleWorker, { provide: getQueueToken(SCHEDULE_QUEUE_NAME), useValue: queue }],
    exports: [getQueueToken(SCHEDULE_QUEUE_NAME)],
  })
  class ScheduleRoutesModule {}
  return ScheduleRoutesModule;
}

export interface ScheduledProject extends ObservedProject {
  manager: MemberFixture;
}

export interface ScheduleBackend {
  seam: ObservationSeam;
  pods: FakePodService;
  createRunningProject: () => Promise<ScheduledProject>;
  register: (project: ScheduledProject, body: object) => ReturnType<ObservationSeam['app']['inject']>;
  scheduleNamed: (project: ScheduledProject, name: string) => Promise<ListedSchedule>;
  runsOf: (project: ScheduledProject, scheduleId: string) => Promise<ScheduleRun[]>;
  manage: (
    project: ScheduledProject,
    method: 'PATCH' | 'POST' | 'DELETE',
    path: string,
    body?: object
  ) => ReturnType<ObservationSeam['app']['inject']>;
  fireClock: (scheduleId: string, slot?: number) => Promise<void>;
  fireClockWhile: (scheduleId: string, change: () => Promise<void>) => Promise<void>;
  fireRecurringJobAfter: (scheduleId: string, change: () => Promise<void>) => Promise<void>;
  runWaitingJobs: () => Promise<void>;
  runJobsAsSoonAsQueued: <T>(during: () => Promise<T>) => Promise<T>;
  suspend: (project: ScheduledProject) => Promise<void>;
  wakeWhenAsked: (project: ScheduledProject, options?: { app: boolean }) => Promise<void>;
  close: () => Promise<void>;
}

export interface ListedSchedule {
  id: string;
  kind: 'app' | 'agent';
  name: string;
  cronPattern: string | null;
  runAt: string | null;
  doneAt: string | null;
  status: 'active' | 'paused' | 'done';
  targetPath: string | null;
  method: string | null;
  prompt: string | null;
  session: 'same' | 'new' | null;
  sessionId: string | null;
  isActive: boolean;
}

export interface ScheduleRun {
  trigger: string;
  late: boolean;
  outcome: 'delivered' | 'skipped' | 'failed' | null;
  statusCode: number | null;
  sessionId: string | null;
  messageId: string | null;
  reason: string | null;
  note: string | null;
  error: string | null;
}

export async function startScheduleBackend(queue: FakeScheduleQueue, app: FakeApp): Promise<ScheduleBackend> {
  const seam = await createObservationSeam({ modules: [scheduleRoutesWith(queue)], realServices: [ScheduleService] });
  const pods = seam.app.get<typeof PodService, FakePodService>(PodService);
  pods.routePort(seam.app.get(ConfigService).getOrThrow<number>('appPort'), app.port);
  const worker = seam.app.get(ScheduleWorker);

  async function createRunningProject(): Promise<ScheduledProject> {
    const project = await seam.createRunningProject();
    const manager = await addMember(seam.app, project.tenant, ['can_manage_schedules']);
    seam.app.get(AppReadinessService).markServing(project.environmentId, project.projectId);
    return { ...project, manager };
  }

  function register(project: ScheduledProject, body: object) {
    return seam.app.inject({
      method: 'POST',
      url: '/api/gateway/schedules',
      headers: { authorization: `Bearer ${project.gatewayKey}` },
      payload: body,
    });
  }

  async function scheduleNamed(project: ScheduledProject, name: string): Promise<ListedSchedule> {
    const res = await seam.app.inject({
      method: 'GET',
      url: `/api/schedules?projectEnvironmentId=${project.environmentId}`,
      headers: project.manager.headers,
    });
    if (res.statusCode !== 200) throw new Error(`GET schedules answered ${res.statusCode}: ${res.body}`);
    const listed = res.json<ListedSchedule[]>().find((schedule) => schedule.name === name);
    if (!listed) throw new Error(`Schedule ${name} is not listed`);
    return listed;
  }

  async function runsOf(project: ScheduledProject, scheduleId: string): Promise<ScheduleRun[]> {
    const res = await seam.app.inject({
      method: 'GET',
      url: `/api/projects/${project.projectId}/schedules/${scheduleId}/executions`,
      headers: project.manager.headers,
    });
    if (res.statusCode !== 200) throw new Error(`GET executions answered ${res.statusCode}: ${res.body}`);
    return res.json<ScheduleRun[]>();
  }

  function manage(project: ScheduledProject, method: 'PATCH' | 'POST' | 'DELETE', path: string, body?: object) {
    return seam.app.inject({
      method,
      url: `/api/projects/${project.projectId}/schedules/${path}`,
      headers: project.manager.headers,
      ...(body ? { payload: body } : {}),
    });
  }

  let lastSlot = Date.now();

  async function fireClock(scheduleId: string, slot = (lastSlot += 60_000)): Promise<void> {
    for (const entry of queue.clockEntriesOf(scheduleId).filter((clock) => clock.pattern !== undefined)) {
      await worker.process({ ...entry.job, opts: { prevMillis: slot } } as Job<ScheduleJobData>);
    }
    for (const job of queue.takeDelayedJobsOf(scheduleId)) await worker.process(job as unknown as Job<ScheduleJobData>);
  }

  async function fireClockWhile(scheduleId: string, change: () => Promise<void>): Promise<void> {
    const started = queue.startDelayedJobsOf(scheduleId);
    await change();
    for (const job of started) await worker.process(job as unknown as Job<ScheduleJobData>);
    queue.complete(started);
  }

  async function fireRecurringJobAfter(scheduleId: string, change: () => Promise<void>): Promise<void> {
    const waiting = queue.clockEntriesOf(scheduleId).filter((clock) => clock.pattern !== undefined);
    await change();
    for (const entry of waiting) {
      await worker.process({ ...entry.job, opts: { prevMillis: (lastSlot += 60_000) } } as Job<ScheduleJobData>);
    }
  }

  async function runWaitingJobs(): Promise<void> {
    for (const job of queue.takeWaitingJobs()) await worker.process(job as unknown as Job<ScheduleJobData>);
  }

  async function runJobsAsSoonAsQueued<T>(during: () => Promise<T>): Promise<T> {
    queue.claimWaitingJob = (job) => worker.process(job as unknown as Job<ScheduleJobData>);
    try {
      return await during();
    } finally {
      queue.claimWaitingJob = null;
    }
  }

  async function suspend(project: ScheduledProject): Promise<void> {
    await pods.deletePod(pods.assignedPodName(project.environmentId));
    await seam.app.get(ProjectEnvironmentService).patch(project.environmentId, { status: ProjectStatus.Suspended });
    seam.app.get(AppReadinessService).clear(project.environmentId);
  }

  async function wakeWhenAsked(project: ScheduledProject, options = { app: true }): Promise<void> {
    const readyBefore = pods.callsTo('waitForReady').length;
    await waitFor(() => pods.callsTo('waitForReady').length > readyBefore);
    pods.markPodReady(pods.assignedPodName(project.environmentId), '127.0.0.1');
    await waitFor(
      async () =>
        (await seam.app.get(ProjectEnvironmentService).findByIdOrNull(project.environmentId))?.status ===
        ProjectStatus.Active
    );
    if (options.app) seam.app.get(AppReadinessService).markServing(project.environmentId, project.projectId);
  }

  return {
    seam,
    pods,
    createRunningProject,
    register,
    scheduleNamed,
    runsOf,
    manage,
    fireClock,
    fireClockWhile,
    fireRecurringJobAfter,
    runWaitingJobs,
    runJobsAsSoonAsQueued,
    suspend,
    wakeWhenAsked,
    close: () => seam.close(),
  };
}
