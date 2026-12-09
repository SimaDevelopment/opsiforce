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

const agentPort = () => backend.seam.app.get(ConfigService).getOrThrow<number>('agentPort');

const emailDigest = { kind: 'agent', name: 'email-digest', cronPattern: '0 */6 * * *', prompt: 'Read the new emails.' };

async function registered(project: ScheduledProject, body: object = emailDigest) {
  const res = await backend.register(project, body);
  if (res.statusCode !== 201) throw new Error(`register answered ${res.statusCode}: ${res.body}`);
  return backend.scheduleNamed(project, (body as { name: string }).name);
}

describe('editing an Agent Schedule', () => {
  it('sends the edited Prompt at the next run', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registered(project);

    const res = await backend.manage(project, 'PATCH', schedule.id, { prompt: 'Answer the new emails.' });
    await backend.fireClock(schedule.id);

    expect(res.statusCode).toBe(200);
    expect((await backend.scheduleNamed(project, 'email-digest')).prompt).toBe('Answer the new emails.');
    expect(backend.seam.pod.requestsTo('session.prompt').map((sent) => sent.body)).toMatchObject([
      { metadata: { displayText: 'Answer the new emails.' } },
    ]);
  });

  it('starts a Session at the next run and keeps it after a change from a new Session each run to the same Session', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registered(project, { ...emailDigest, session: 'new' });

    await backend.manage(project, 'PATCH', schedule.id, { session: 'same' });
    expect(await backend.scheduleNamed(project, 'email-digest')).toMatchObject({ session: 'same', sessionId: null });
    await backend.fireClock(schedule.id);
    const { sessionId: kept } = await backend.scheduleNamed(project, 'email-digest');
    backend.seam.pod.startTurn(kept ?? '');
    await backend.fireClock(schedule.id);

    expect(kept).not.toBeNull();
    expect(backend.seam.pod.requestsTo('session.create')).toHaveLength(1);
    expect(backend.seam.pod.requestsTo('session.prompt').map((sent) => sent.sessionId)).toEqual([kept, kept]);
  });

  it('stops using the stored Session after a change from the same Session to a new Session each run', async () => {
    const project = await backend.createRunningProject();
    const stored = backend.seam.pod.addSession({ title: 'Inbox work' });
    const schedule = await registered(project, { ...emailDigest, sessionId: stored.id });

    await backend.manage(project, 'PATCH', schedule.id, { session: 'new' });
    await backend.fireClock(schedule.id);

    expect(await backend.scheduleNamed(project, 'email-digest')).toMatchObject({ session: 'new', sessionId: null });
    const [sent] = backend.seam.pod.requestsTo('session.prompt');
    expect(sent.sessionId).not.toBe(stored.id);
    expect(backend.seam.pod.requestsTo('session.create')).toHaveLength(1);
  });

  it.each([
    ['an empty prompt', { prompt: '  ' }, 'prompt', /^prompt /],
    ['a target path', { targetPath: '/api/report' }, 'targetPath', /^targetPath /],
    ['a method', { method: 'GET' }, 'method', /^method /],
    ['an unknown Session choice', { session: 'other' }, 'session', /^session /],
    ['a change of kind', { kind: 'app' }, 'kind', /^kind /],
    [
      'a cron pattern that does not parse',
      { cronPattern: 'soon' },
      'cronPattern',
      /^cronPattern "soon" is not a cron pattern/,
    ],
    [
      'both time forms',
      { cronPattern: '0 9 * * *', runAt: '2099-07-01T09:30:00Z' },
      'cronPattern',
      /^cronPattern and runAt /,
    ],
    ['neither time form', { cronPattern: '', runAt: '' }, 'cronPattern', /^cronPattern or runAt /],
    ['a run time that does not parse', { runAt: 'next Tuesday' }, 'runAt', /^runAt "next Tuesday" is not an ISO 8601/],
    [
      'a run time in the past',
      { runAt: '2020-01-01T09:00:00Z' },
      'runAt',
      /^runAt "2020-01-01T09:00:00Z" is in the past\.$/,
    ],
  ])(
    'refuses %s with the sentence of the create call and the field it names, and changes nothing',
    async (_, edit, field, sentence) => {
      const project = await backend.createRunningProject();
      const schedule = await registered(project);

      const res = await backend.manage(project, 'PATCH', schedule.id, edit);

      expect(res.statusCode).toBe(400);
      const refusal = res.json<{ message: string; field: string }>();
      expect(refusal.message).toMatch(sentence);
      expect(refusal.message).toMatch(/\.$/);
      expect(refusal.field).toBe(field);
      expect(await backend.scheduleNamed(project, 'email-digest')).toEqual(schedule);
    }
  );
});

describe('editing the time of a Schedule', () => {
  it.each([
    ['an Agent Schedule', emailDigest],
    ['an App Schedule', { name: 'email-digest', cronPattern: '0 */6 * * *', targetPath: '/api/report' }],
  ])('moves the clock of %s from a cron pattern to one run time and back', async (_, body) => {
    const project = await backend.createRunningProject();
    const schedule = await registered(project, body);
    const runAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    const once = await backend.manage(project, 'PATCH', schedule.id, { runAt });
    expect(once.statusCode).toBe(200);
    expect(await backend.scheduleNamed(project, 'email-digest')).toMatchObject({ cronPattern: null, runAt });
    expect(queue.clockEntriesOf(schedule.id)).toMatchObject([{ job: { data: { runAt: Date.parse(runAt) } } }]);
    expect(queue.clockEntriesOf(schedule.id)[0].pattern).toBeUndefined();

    await backend.manage(project, 'PATCH', schedule.id, { cronPattern: '30 8 * * 1-5' });
    expect(await backend.scheduleNamed(project, 'email-digest')).toMatchObject({
      cronPattern: '30 8 * * 1-5',
      runAt: null,
    });
    expect(queue.clockEntriesOf(schedule.id)).toMatchObject([{ pattern: '30 8 * * 1-5' }]);
  });

  it('reads an edited run time with no offset in the Schedule’s timezone', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registered(project);
    await backend.seam.app
      .get(ProjectService)
      .update(project.projectId, { timezone: 'Europe/Kyiv' }, project.tenant.tenantId);

    await backend.manage(project, 'PATCH', schedule.id, { runAt: '2099-07-01T09:30' });

    expect((await backend.scheduleNamed(project, 'email-digest')).runAt).toBe('2099-07-01T09:30:00.000Z');
  });

  it('makes a "Done" Schedule active again with a new run time, and runs it at that time', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registered(project, {
      name: 'launch-mail',
      runAt: new Date(Date.now() + 60_000).toISOString(),
      targetPath: '/api/launch',
    });
    await backend.fireClock(schedule.id);
    expect((await backend.scheduleNamed(project, 'launch-mail')).status).toBe('done');
    const runAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();

    const res = await backend.manage(project, 'PATCH', schedule.id, { runAt });
    await backend.fireClock(schedule.id);

    expect(res.statusCode).toBe(200);
    expect(app.requests).toHaveLength(2);
    const runs = await backend.runsOf(project, schedule.id);
    expect(runs.map((run) => run.late)).toEqual([false, false]);
    expect(await backend.scheduleNamed(project, 'launch-mail')).toMatchObject({ runAt, status: 'done' });
  });

  it('keeps a "Done" Schedule done when only its other fields change', async () => {
    const project = await backend.createRunningProject();
    const schedule = await registered(project, {
      kind: 'agent',
      name: 'follow-up',
      runAt: new Date(Date.now() + 60_000).toISOString(),
      prompt: 'Check the launch.',
    });
    await backend.fireClock(schedule.id);

    const res = await backend.manage(project, 'PATCH', schedule.id, { prompt: 'Check the launch again.' });

    expect(res.statusCode).toBe(200);
    expect(await backend.scheduleNamed(project, 'follow-up')).toMatchObject({
      prompt: 'Check the launch again.',
      status: 'done',
    });
    expect(queue.clockEntriesOf(schedule.id)).toEqual([]);
  });
});

describe('editing an App Schedule', () => {
  it.each([
    ['a prompt', { prompt: 'Hi' }, /^prompt /],
    ['a Session choice', { session: 'new' }, /^session /],
    ['a change of kind', { kind: 'agent' }, /^kind /],
  ])('refuses %s with the sentence of the create call', async (_, edit, sentence) => {
    const project = await backend.createRunningProject();
    const schedule = await registered(project, { name: 'r', cronPattern: '0 9 * * *', targetPath: '/api/report' });

    const res = await backend.manage(project, 'PATCH', schedule.id, edit);

    expect(res.statusCode).toBe(400);
    expect(res.json<{ message: string }>().message).toMatch(sentence);
    expect((await backend.scheduleNamed(project, 'r')).kind).toBe('app');
  });
});
