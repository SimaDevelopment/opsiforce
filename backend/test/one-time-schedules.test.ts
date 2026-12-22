import { ConfigService } from '@nestjs/config';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectService } from '../src/project/project.service';
import {
  FakeScheduleQueue,
  startFakeApp,
  startScheduleBackend,
  type FakeApp,
  type ScheduleBackend,
  type ScheduledProject,
} from './support/schedule-seam';

let queue: FakeScheduleQueue;
let app: FakeApp;
let backend: ScheduleBackend;

beforeAll(async () => {
  queue = new FakeScheduleQueue();
  app = await startFakeApp();
  backend = await startScheduleBackend(queue, app);
});

afterAll(async () => {
  await backend?.close();
  await app?.stop();
});

beforeEach(() => {
  app.reset();
  backend.seam.pod.requests.length = 0;
  backend.seam.pod.setActive([]);
  backend.pods.refuseConnections(agentPort(), 0);
});

afterEach(() => {
  vi.useRealTimers();
});

const HOUR = 60 * 60 * 1000;
const agentPort = () => backend.seam.app.get(ConfigService).getOrThrow<number>('agentPort');
const inAnHour = () => new Date(Date.now() + HOUR).toISOString();

const launchMail = () => ({ name: 'launch-mail', runAt: inAnHour(), targetPath: '/api/launch' });

function timePasses(ms: number): void {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
  vi.setSystemTime(Date.now() + ms);
}

async function registeredOnce(project: ScheduledProject, body: object = launchMail()) {
  const res = await backend.register(project, body);
  if (res.statusCode !== 201) throw new Error(`register answered ${res.statusCode}: ${res.body}`);
  const name = (body as { name: string }).name;
  return backend.scheduleNamed(project, name);
}

async function bootBackends(count: number): Promise<void> {
  const booted = await Promise.all(Array.from({ length: count }, () => startScheduleBackend(queue, app)));
  await Promise.all(booted.map((replica) => replica.close()));
}

describe('registering a one-time Schedule', () => {
  it('stores a one-time App Schedule with one clock entry at its time, and lists it as active', async () => {
    const project = await backend.createRunningProject();
    const runAt = inAnHour();

    const res = await backend.register(project, { name: 'launch-mail', runAt, targetPath: '/api/launch' });

    expect(res.statusCode).toBe(201);
    const schedule = await backend.scheduleNamed(project, 'launch-mail');
    expect(schedule).toMatchObject({ kind: 'app', cronPattern: null, runAt, doneAt: null, status: 'active' });
    expect(queue.clockEntriesOf(schedule.id)).toMatchObject([{ job: { data: { runAt: Date.parse(runAt) } } }]);
  });

  it('stores a one-time Agent Schedule', async () => {
    const project = await backend.createRunningProject();
    const runAt = inAnHour();

    const res = await backend.register(project, {
      kind: 'agent',
      name: 'follow-up',
      runAt,
      prompt: 'Check the launch.',
    });

    expect(res.statusCode).toBe(201);
    expect(await backend.scheduleNamed(project, 'follow-up')).toMatchObject({
      kind: 'agent',
      cronPattern: null,
      runAt,
      status: 'active',
    });
  });

  it('reads a run time with no offset in the Project’s timezone', async () => {
    const project = await backend.createRunningProject();
    await backend.seam.app
      .get(ProjectService)
      .update(project.projectId, { timezone: 'Europe/Kyiv' }, project.tenant.tenantId);

    await backend.register(project, { name: 'launch-mail', runAt: '2099-07-01T09:30', targetPath: '/api/launch' });

    expect((await backend.scheduleNamed(project, 'launch-mail')).runAt).toBe('2099-07-01T06:30:00.000Z');
  });

  it.each([
    ['both time forms', { cronPattern: '0 9 * * *', runAt: '2099-07-01T09:30:00Z' }, /^cronPattern and runAt /],
    ['neither time form', {}, /^cronPattern or runAt /],
    [
      'a run time that does not parse',
      { runAt: 'next Tuesday' },
      /^runAt "next Tuesday" is not an ISO 8601 date-time\.$/,
    ],
    ['a run time in the past', { runAt: '2020-01-01T09:00:00Z' }, /^runAt "2020-01-01T09:00:00Z" is in the past\.$/],
  ])('refuses %s with one sentence that names the field', async (_, time, sentence) => {
    const project = await backend.createRunningProject();

    const res = await backend.register(project, { name: 'launch-mail', targetPath: '/api/launch', ...time });

    expect(res.statusCode).toBe(400);
    const message = res.json<{ message: string }>().message;
    expect(message).toMatch(sentence);
    expect(message).toMatch(/\.$/);
    await expect(backend.scheduleNamed(project, 'launch-mail')).rejects.toThrow('is not listed');
  });
});

describe('a one-time Schedule at its time', () => {
  it('calls the App once, then is done with no clock entry and never runs again', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registeredOnce(project);

    await backend.fireClock(schedule.id);
    await bootBackends(1);
    await backend.fireClock(schedule.id);
    await backend.runWaitingJobs();

    expect(app.requests).toEqual([{ method: 'POST', path: '/api/launch', body: '' }]);
    expect(await backend.scheduleNamed(project, 'launch-mail')).toMatchObject({ status: 'done', isActive: true });
    expect((await backend.scheduleNamed(project, 'launch-mail')).doneAt).not.toBeNull();
    expect(queue.clockEntriesOf(schedule.id)).toEqual([]);
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([
      { trigger: 'cron', statusCode: 200, late: false },
    ]);
  });

  it('sends an Agent Schedule’s Prompt once, then is done', async () => {
    const project = await backend.createRunningProject();
    const session = backend.seam.pod.addSession({ title: 'Launch' });
    const schedule = await registeredOnce(project, {
      kind: 'agent',
      name: 'follow-up',
      runAt: inAnHour(),
      prompt: 'Check the launch.',
      sessionId: session.id,
    });

    await backend.fireClock(schedule.id);
    await backend.fireClock(schedule.id);

    const sent = backend.seam.pod.requestsTo('session.prompt');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ sessionId: session.id, body: { metadata: { displayText: 'Check the launch.' } } });
    expect((await backend.scheduleNamed(project, 'follow-up')).status).toBe('done');
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([{ trigger: 'cron', outcome: 'delivered' }]);
  });

  it('is done after a run that failed, with the failure in the history', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registeredOnce(project, {
      kind: 'agent',
      name: 'follow-up',
      runAt: inAnHour(),
      prompt: 'Hi.',
    });
    backend.pods.refuseConnections(agentPort(), 10);

    await backend.fireClock(schedule.id);

    expect((await backend.scheduleNamed(project, 'follow-up')).status).toBe('done');
    const [run] = await backend.runsOf(project, schedule.id);
    expect(run).toMatchObject({ trigger: 'cron', outcome: 'failed' });
    expect(run.error).toBeTruthy();
  });

  it('counts as a clock run for the rule that at most one Prompt waits', async () => {
    const project = await backend.createRunningProject();
    const session = backend.seam.pod.addSession({ title: 'Launch' });
    const schedule = await registeredOnce(project, {
      kind: 'agent',
      name: 'follow-up',
      runAt: inAnHour(),
      prompt: 'Check the launch.',
      sessionId: session.id,
    });
    await backend.manage(project, 'POST', `${schedule.id}/run`);
    await backend.runWaitingJobs();

    await backend.fireClock(schedule.id);

    expect(backend.seam.pod.requestsTo('session.prompt')).toHaveLength(1);
    expect((await backend.scheduleNamed(project, 'follow-up')).status).toBe('done');
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([
      { trigger: 'cron', outcome: 'skipped' },
      { trigger: 'manual', outcome: 'delivered' },
    ]);
  });
});

describe('a done one-time Schedule', () => {
  it('runs on "Run now" and stays done', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registeredOnce(project);
    await backend.fireClock(schedule.id);

    const res = await backend.manage(project, 'POST', `${schedule.id}/run`);
    await backend.runWaitingJobs();

    expect(res.statusCode).toBe(201);
    expect(app.requests).toHaveLength(2);
    expect((await backend.scheduleNamed(project, 'launch-mail')).status).toBe('done');
    expect(queue.clockEntriesOf(schedule.id)).toEqual([]);
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([{ trigger: 'manual' }, { trigger: 'cron' }]);
  });

  it('becomes active again when the Agent registers its name with a new run time, and runs at that time', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registeredOnce(project);
    await backend.fireClock(schedule.id);
    const nextRunAt = new Date(Date.now() + 2 * HOUR).toISOString();

    const res = await backend.register(project, { ...launchMail(), runAt: nextRunAt });

    expect(res.statusCode).toBe(201);
    expect(await backend.scheduleNamed(project, 'launch-mail')).toMatchObject({
      id: schedule.id,
      runAt: nextRunAt,
      doneAt: null,
      status: 'active',
    });
    expect(queue.clockEntriesOf(schedule.id)).toMatchObject([{ job: { data: { runAt: Date.parse(nextRunAt) } } }]);
    await backend.fireClock(schedule.id);
    expect(app.requests).toHaveLength(2);
    expect((await backend.scheduleNamed(project, 'launch-mail')).status).toBe('done');
  });
});

describe('pausing and resuming a one-time Schedule', () => {
  it('removes the clock entry on pause and restores it on a resume before its time', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registeredOnce(project);

    await backend.manage(project, 'PATCH', schedule.id, { isActive: false });
    expect(queue.clockEntriesOf(schedule.id)).toEqual([]);
    expect((await backend.scheduleNamed(project, 'launch-mail')).status).toBe('paused');

    await backend.manage(project, 'PATCH', schedule.id, { isActive: true });
    expect(queue.clockEntriesOf(schedule.id)).toMatchObject([
      { job: { data: { runAt: Date.parse(schedule.runAt ?? '') } } },
    ]);
    expect((await backend.scheduleNamed(project, 'launch-mail')).status).toBe('active');
  });

  it('runs at once, recorded as late, when resumed after its time', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registeredOnce(project);
    await backend.manage(project, 'PATCH', schedule.id, { isActive: false });
    timePasses(2 * HOUR);

    await backend.manage(project, 'PATCH', schedule.id, { isActive: true });
    await backend.runWaitingJobs();

    expect(app.requests).toHaveLength(1);
    expect((await backend.scheduleNamed(project, 'launch-mail')).status).toBe('done');
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([{ trigger: 'cron', late: true }]);
  });

  it('runs when resumed after its time, also when a worker takes the run the moment it is queued', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registeredOnce(project);
    await backend.manage(project, 'PATCH', schedule.id, { isActive: false });
    timePasses(2 * HOUR);

    await backend.runJobsAsSoonAsQueued(() => backend.manage(project, 'PATCH', schedule.id, { isActive: true }));

    expect(app.requests).toHaveLength(1);
    expect((await backend.scheduleNamed(project, 'launch-mail')).status).toBe('done');
  });
});

describe('a one-time Schedule changed while its run is in progress', () => {
  it('keeps a clock entry for a new run time set on the page, and runs at that time', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registeredOnce(project);
    const nextRunAt = new Date(Date.now() + 2 * HOUR).toISOString();

    await backend.fireClockWhile(schedule.id, async () => {
      const res = await backend.manage(project, 'PATCH', schedule.id, { runAt: nextRunAt });
      expect(res.statusCode).toBe(200);
    });

    expect(await backend.scheduleNamed(project, 'launch-mail')).toMatchObject({ runAt: nextRunAt, status: 'active' });
    expect(queue.clockEntriesOf(schedule.id)).toMatchObject([{ job: { data: { runAt: Date.parse(nextRunAt) } } }]);
    await backend.fireClock(schedule.id);
    expect(app.requests).toHaveLength(1);
    expect((await backend.scheduleNamed(project, 'launch-mail')).status).toBe('done');
  });

  it('does not run early from a recurring run that was waiting when it became a one-time Schedule', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, { name: 'launch-mail', cronPattern: '0 9 * * *', targetPath: '/api/launch' });
    const schedule = await backend.scheduleNamed(project, 'launch-mail');
    const runAt = inAnHour();

    await backend.fireRecurringJobAfter(schedule.id, async () => {
      const res = await backend.manage(project, 'PATCH', schedule.id, { runAt, cronPattern: null });
      expect(res.statusCode).toBe(200);
    });

    expect(app.requests).toEqual([]);
    expect(await backend.scheduleNamed(project, 'launch-mail')).toMatchObject({ runAt, status: 'active' });
  });

  it('keeps a clock entry for a new run time the Agent registers', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registeredOnce(project);
    const nextRunAt = new Date(Date.now() + 2 * HOUR).toISOString();

    await backend.fireClockWhile(schedule.id, async () => {
      const res = await backend.register(project, { ...launchMail(), runAt: nextRunAt });
      expect(res.statusCode).toBe(201);
    });

    expect((await backend.scheduleNamed(project, 'launch-mail')).status).toBe('active');
    expect(queue.clockEntriesOf(schedule.id)).toMatchObject([{ job: { data: { runAt: Date.parse(nextRunAt) } } }]);
  });

  it('is paused mid-run without an error', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registeredOnce(project);

    await backend.fireClockWhile(schedule.id, async () => {
      const res = await backend.manage(project, 'PATCH', schedule.id, { isActive: false });
      expect(res.statusCode).toBe(200);
    });

    expect(app.requests).toEqual([]);
    expect((await backend.scheduleNamed(project, 'launch-mail')).status).toBe('paused');
    expect(queue.clockEntriesOf(schedule.id)).toEqual([]);
  });

  it('is deleted mid-run without an error', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registeredOnce(project);

    await backend.fireClockWhile(schedule.id, async () => {
      const res = await backend.manage(project, 'DELETE', schedule.id);
      expect(res.statusCode).toBe(200);
    });

    expect(app.requests).toEqual([]);
    await expect(backend.scheduleNamed(project, 'launch-mail')).rejects.toThrow('is not listed');
  });
});

describe('one-time Schedules after the backend starts', () => {
  it('leaves exactly one clock entry for an active one-time Schedule in the future', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registeredOnce(project);
    queue.loseClockEntry(schedule.id);

    await bootBackends(2);
    await bootBackends(1);

    expect(queue.clockEntriesOf(schedule.id)).toMatchObject([
      { job: { data: { runAt: Date.parse(schedule.runAt ?? '') } } },
    ]);
  });

  it('runs one whose time passed while the backend was down once, recorded as late', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registeredOnce(project);
    queue.loseClockEntry(schedule.id);
    timePasses(2 * HOUR);

    await bootBackends(2);
    await backend.runWaitingJobs();
    await bootBackends(1);
    await backend.runWaitingJobs();

    expect(app.requests).toHaveLength(1);
    expect((await backend.scheduleNamed(project, 'launch-mail')).status).toBe('done');
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([{ trigger: 'cron', late: true }]);
  });

  it('runs a delayed entry that outlived the backend late, and leaves a recurring Schedule on its clock', async () => {
    const project = await backend.createRunningProject();
    const once = await registeredOnce(project);
    await backend.register(project, { name: 'nightly-report', cronPattern: '0 9 * * *', targetPath: '/api/report' });
    const recurring = await backend.scheduleNamed(project, 'nightly-report');
    timePasses(2 * HOUR);

    await bootBackends(1);
    await backend.fireClock(once.id, Date.now());
    await backend.runWaitingJobs();

    expect(app.requests).toEqual([{ method: 'POST', path: '/api/launch', body: '' }]);
    expect(await backend.runsOf(project, once.id)).toMatchObject([{ trigger: 'cron', late: true }]);
    expect(await backend.runsOf(project, recurring.id)).toEqual([]);
    expect(queue.clockEntriesOf(recurring.id)).toMatchObject([{ pattern: '0 9 * * *' }]);
  });

  it('runs the one pending run of a recurring Schedule once after the backend was down, recorded as late', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, { name: 'nightly-report', cronPattern: '0 9 * * *', targetPath: '/api/report' });
    const recurring = await backend.scheduleNamed(project, 'nightly-report');
    const plannedAt = Date.now();
    timePasses(2 * HOUR);

    await bootBackends(1);
    await backend.fireClock(recurring.id, plannedAt);

    expect(app.requests).toEqual([{ method: 'POST', path: '/api/report', body: '' }]);
    expect(await backend.runsOf(project, recurring.id)).toMatchObject([
      { trigger: 'cron', statusCode: 200, late: true },
    ]);
  });
});
