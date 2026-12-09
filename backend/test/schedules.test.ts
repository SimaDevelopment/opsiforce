import { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  FakeScheduleQueue,
  startFakeApp,
  startScheduleBackend,
  type FakeApp,
  type ScheduleBackend,
} from './support/schedule-seam';
import { addMember, addNamedEnvironment, disableProject } from './support/project-fixtures';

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
  backend.pods.refuseConnections(backend.seam.app.get(ConfigService).getOrThrow<number>('appPort'), 0);
});

const nightlyReport = { name: 'nightly-report', cronPattern: '0 9 * * *', targetPath: '/api/report' };

describe('registering a Schedule', () => {
  it('stores a Schedule the Agent registers and runs it against the App on its clock', async () => {
    const project = await backend.createRunningProject();

    const res = await backend.register(project, { ...nightlyReport, body: { scope: 'all' } });

    expect(res.statusCode).toBe(201);
    const schedule = await backend.scheduleNamed(project, 'nightly-report');
    expect(schedule).toMatchObject({ cronPattern: '0 9 * * *', targetPath: '/api/report', isActive: true });

    await backend.fireClock(schedule.id);

    expect(app.requests).toEqual([{ method: 'POST', path: '/api/report', body: '{"scope":"all"}' }]);
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([
      { trigger: 'cron', statusCode: 200, error: null },
    ]);
  });

  it('refuses a cron pattern that does not parse with one sentence that names the field', async () => {
    const project = await backend.createRunningProject();

    const res = await backend.register(project, { ...nightlyReport, cronPattern: 'every morning' });

    expect(res.statusCode).toBe(400);
    expect(res.json<{ message: string }>().message).toMatch(
      /^cronPattern "every morning" is not a cron pattern: .+\.$/
    );
    await expect(backend.scheduleNamed(project, 'nightly-report')).rejects.toThrow('is not listed');
  });

  it.each([
    ['name', { cronPattern: '0 9 * * *', targetPath: '/api/report' }],
    ['targetPath', { name: 'nightly-report', cronPattern: '0 9 * * *' }],
  ])('refuses an App Schedule without %s with one sentence that names the field', async (field, body) => {
    const project = await backend.createRunningProject();

    const res = await backend.register(project, body);

    expect(res.statusCode).toBe(400);
    expect(res.json<{ message: string; field: string }>()).toMatchObject({
      field,
      message: expect.stringMatching(new RegExp(`^${field} is required.+\\.$`)),
    });
  });
});

describe('managing a Schedule on the Schedules page', () => {
  it('runs a Schedule now and records the run as manual', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, nightlyReport);
    const schedule = await backend.scheduleNamed(project, 'nightly-report');

    const res = await backend.manage(project, 'POST', `${schedule.id}/run`);
    await backend.runWaitingJobs();

    expect(res.statusCode).toBe(201);
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([{ trigger: 'manual', statusCode: 200 }]);
  });

  it('pauses a Schedule off its clock and resumes it onto the clock again', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, nightlyReport);
    const schedule = await backend.scheduleNamed(project, 'nightly-report');

    await backend.manage(project, 'PATCH', schedule.id, { isActive: false });
    expect(queue.clockEntriesOf(schedule.id)).toEqual([]);
    expect((await backend.scheduleNamed(project, 'nightly-report')).isActive).toBe(false);

    await backend.manage(project, 'PATCH', schedule.id, { isActive: true });
    await backend.fireClock(schedule.id);
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([{ trigger: 'cron', statusCode: 200 }]);
  });

  it('edits the cron pattern and target of a Schedule, and refuses a pattern that does not parse', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, nightlyReport);
    const schedule = await backend.scheduleNamed(project, 'nightly-report');

    const edited = await backend.manage(project, 'PATCH', schedule.id, {
      cronPattern: '*/15 * * * *',
      targetPath: '/api/refresh',
    });
    const refused = await backend.manage(project, 'PATCH', schedule.id, { cronPattern: 'soon' });
    await backend.fireClock(schedule.id);

    expect(edited.statusCode).toBe(200);
    expect(refused.statusCode).toBe(400);
    expect(await backend.scheduleNamed(project, 'nightly-report')).toMatchObject({
      cronPattern: '*/15 * * * *',
      targetPath: '/api/refresh',
    });
    expect(queue.clockEntriesOf(schedule.id)).toMatchObject([{ pattern: '*/15 * * * *' }]);
    expect(app.requests).toMatchObject([{ path: '/api/refresh' }]);
  });

  it('deletes a Schedule with its clock entry', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, nightlyReport);
    const schedule = await backend.scheduleNamed(project, 'nightly-report');

    const res = await backend.manage(project, 'DELETE', schedule.id);

    expect(res.statusCode).toBe(200);
    expect(queue.clockEntriesOf(schedule.id)).toEqual([]);
    await expect(backend.scheduleNamed(project, 'nightly-report')).rejects.toThrow('is not listed');
  });
});

describe('reading Schedules for the Schedules page', () => {
  it('reads one Schedule by id with its next run and the outcome of its last run', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, nightlyReport);
    const schedule = await backend.scheduleNamed(project, 'nightly-report');
    await backend.fireClock(schedule.id);

    const res = await backend.seam.app.inject({
      method: 'GET',
      url: `/api/schedules/${schedule.id}`,
      headers: project.manager.headers,
    });

    expect(res.statusCode).toBe(200);
    const read = res.json<{ nextRunAt: string; lastRun: object; environmentName: string; projectTitle: string }>();
    expect(read).toMatchObject({
      id: schedule.id,
      status: 'active',
      environmentName: 'Development',
      projectTitle: 'Observed',
      lastRun: { outcome: null, statusCode: 200, late: false },
    });
    expect(new Date(read.nextRunAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('shows the newest run as the last run when the Schedule ran more than once', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, nightlyReport);
    const schedule = await backend.scheduleNamed(project, 'nightly-report');
    await backend.fireClock(schedule.id);
    await disableProject(project.projectId);
    await backend.fireClock(schedule.id);

    const res = await backend.seam.app.inject({
      method: 'GET',
      url: `/api/schedules/${schedule.id}`,
      headers: project.manager.headers,
    });

    expect(res.json()).toMatchObject({ lastRun: { outcome: 'skipped', reason: 'project-disabled', statusCode: null } });
  });

  it('shows no next run for a paused Schedule', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, nightlyReport);
    const schedule = await backend.scheduleNamed(project, 'nightly-report');
    await backend.manage(project, 'PATCH', schedule.id, { isActive: false });

    const res = await backend.seam.app.inject({
      method: 'GET',
      url: `/api/schedules/${schedule.id}`,
      headers: project.manager.headers,
    });

    expect(res.json()).toMatchObject({ status: 'paused', nextRunAt: null, lastRun: null });
  });

  it('answers 404 for a Schedule of another Organization and 403 without the permission', async () => {
    const project = await backend.createRunningProject();
    const stranger = await backend.createRunningProject();
    await backend.register(project, nightlyReport);
    const schedule = await backend.scheduleNamed(project, 'nightly-report');
    const member = await addMember(backend.seam.app, project.tenant);

    const fromStranger = await backend.seam.app.inject({
      method: 'GET',
      url: `/api/schedules/${schedule.id}`,
      headers: stranger.manager.headers,
    });
    const fromMember = await backend.seam.app.inject({
      method: 'GET',
      url: `/api/schedules/${schedule.id}`,
      headers: member.headers,
    });

    expect(fromStranger.statusCode).toBe(404);
    expect(fromMember.statusCode).toBe(403);
  });

  it('lists every Project with its Environments, those without Schedules included', async () => {
    const project = await backend.createRunningProject();
    const stagingId = await addNamedEnvironment(backend.seam.app, project.tenant, project.projectId, 'Staging');
    await backend.register(project, nightlyReport);

    const res = await backend.seam.app.inject({
      method: 'GET',
      url: '/api/schedules/projects',
      headers: project.manager.headers,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      {
        id: project.projectId,
        title: 'Observed',
        createdBy: null,
        createdByName: null,
        environments: [
          { id: project.environmentId, name: 'Development', isDefault: true },
          { id: stagingId, name: 'Staging', isDefault: false },
        ],
      },
    ]);
  });
});

describe('a run that wakes the ProjectEnvironment', () => {
  const appPort = () => backend.seam.app.get(ConfigService).getOrThrow<number>('appPort');

  async function registeredOnSuspended() {
    const project = await backend.createRunningProject();
    await backend.register(project, nightlyReport);
    const schedule = await backend.scheduleNamed(project, 'nightly-report');
    await backend.suspend(project);
    return { project, schedule };
  }

  it.each([
    ['a refused connection', () => backend.pods.refuseConnections(appPort(), 1)],
    ['a 502', () => app.answerNext(502)],
    ['a 503', () => app.answerNext(503)],
  ])('calls the App again after %s and records the App’s answer once', async (_, failFirstCall) => {
    const { project, schedule } = await registeredOnSuspended();
    failFirstCall();

    await Promise.all([backend.fireClock(schedule.id), backend.wakeWhenAsked(project)]);

    expect(app.requests.at(-1)).toMatchObject({ method: 'POST', path: '/api/report' });
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([
      { trigger: 'cron', statusCode: 200, error: null },
    ]);
  });

  it('records the failure once when the second call fails too', async () => {
    const { project, schedule } = await registeredOnSuspended();
    app.answerNext(503, 503);

    await Promise.all([backend.fireClock(schedule.id), backend.wakeWhenAsked(project)]);

    expect(app.requests).toHaveLength(2);
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([{ trigger: 'cron', statusCode: 503 }]);
  });

  it('records a refused connection on both calls as one failed run', async () => {
    const { project, schedule } = await registeredOnSuspended();
    backend.pods.refuseConnections(appPort(), 2);

    await Promise.all([backend.fireClock(schedule.id), backend.wakeWhenAsked(project)]);

    const runs = await backend.runsOf(project, schedule.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ trigger: 'cron', outcome: 'failed', reason: 'app-unreachable', statusCode: null });
    expect(runs[0].error).toBeTruthy();
  });

  it('skips the run without calling the App while the Project is disabled', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, nightlyReport);
    const schedule = await backend.scheduleNamed(project, 'nightly-report');
    await disableProject(project.projectId);

    await backend.fireClock(schedule.id);

    expect(app.requests).toEqual([]);
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([
      { outcome: 'skipped', reason: 'project-disabled', statusCode: null, error: null },
    ]);
  });

  it('never calls an App that was already running a second time', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, nightlyReport);
    const schedule = await backend.scheduleNamed(project, 'nightly-report');
    app.answerNext(502);

    await backend.fireClock(schedule.id);

    expect(app.requests).toHaveLength(1);
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([{ trigger: 'cron', statusCode: 502 }]);
  });
});

describe('the clock after the backend starts', () => {
  async function bootBackends(count: number): Promise<void> {
    const booted = await Promise.all(Array.from({ length: count }, () => startScheduleBackend(queue, app)));
    await Promise.all(booted.map((replica) => replica.close()));
  }

  it('gives an active Schedule whose clock entry is missing its entry again, and a paused one none', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, nightlyReport);
    await backend.register(project, { ...nightlyReport, name: 'paused-report' });
    const active = await backend.scheduleNamed(project, 'nightly-report');
    const paused = await backend.scheduleNamed(project, 'paused-report');
    await backend.manage(project, 'PATCH', paused.id, { isActive: false });
    queue.loseClockEntry(active.id);

    await bootBackends(1);

    expect(queue.clockEntriesOf(active.id)).toMatchObject([{ pattern: '0 9 * * *', job: { name: 'fire-schedule' } }]);
    expect(queue.clockEntriesOf(paused.id)).toEqual([]);
  });

  it('leaves a recurring Schedule’s clock untouched on restart, so a run that is already due still runs', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, nightlyReport);
    const schedule = await backend.scheduleNamed(project, 'nightly-report');
    const writes = queue.schedulerWritesOf(schedule.id);

    await bootBackends(1);

    expect(queue.schedulerWritesOf(schedule.id)).toBe(writes);
  });

  it('leaves exactly one clock entry per active Schedule when two replicas start at once and one starts again', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, nightlyReport);
    const schedule = await backend.scheduleNamed(project, 'nightly-report');
    queue.loseClockEntry(schedule.id);

    await bootBackends(2);
    await bootBackends(1);

    expect(queue.clockEntriesOf(schedule.id)).toHaveLength(1);
  });
});
