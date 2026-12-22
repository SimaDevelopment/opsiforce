import { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ProjectStatus } from '../src/project/project.types';
import { ProjectEnvironmentService } from '../src/project-environment/project-environment.service';
import type { InboxEntry } from './support/fake-pod';
import { addMember, disableProject } from './support/project-fixtures';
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

beforeEach(async () => {
  app.reset();
  await backend.seam.reset();
  backend.seam.pod.requests.length = 0;
  backend.seam.pod.setActive([]);
  backend.pods.refuseConnections(agentPort(), 0);
});

const agentPort = () => backend.seam.app.get(ConfigService).getOrThrow<number>('agentPort');

const emailDigest = { kind: 'agent', name: 'email-digest', cronPattern: '0 */6 * * *', prompt: 'Read the new emails.' };

async function inboxOf(sessionId: string): Promise<InboxEntry[]> {
  const res = await fetch(`${backend.seam.pod.url}/api/session/${sessionId}/inbox`);
  return ((await res.json()) as { data: InboxEntry[] }).data;
}

async function keptSessionOf(project: ScheduledProject): Promise<string> {
  const { sessionId } = await backend.scheduleNamed(project, 'email-digest');
  if (sessionId === null) throw new Error('The Schedule keeps no Session');
  return sessionId;
}

async function registeredInSession(project: ScheduledProject) {
  const session = backend.seam.pod.addSession({ title: 'Inbox work' });
  await backend.register(project, { ...emailDigest, sessionId: session.id });
  return { session, schedule: await backend.scheduleNamed(project, 'email-digest') };
}

describe('registering an Agent Schedule', () => {
  it('stores the Prompt and the Session choice, and lists the Schedule as an Agent Schedule', async () => {
    const project = await backend.createRunningProject();

    const res = await backend.register(project, { ...emailDigest, session: 'same', sessionId: 'ses_chosen' });

    expect(res.statusCode).toBe(201);
    expect(await backend.scheduleNamed(project, 'email-digest')).toMatchObject({
      kind: 'agent',
      cronPattern: '0 */6 * * *',
      prompt: 'Read the new emails.',
      session: 'same',
      sessionId: 'ses_chosen',
      targetPath: null,
      isActive: true,
    });
  });

  it('stores the choice of a new Session each run, with no Session of its own', async () => {
    const project = await backend.createRunningProject();

    const res = await backend.register(project, { ...emailDigest, session: 'new' });

    expect(res.statusCode).toBe(201);
    expect(await backend.scheduleNamed(project, 'email-digest')).toMatchObject({
      kind: 'agent',
      session: 'new',
      sessionId: null,
    });
  });

  it('stores a body with only the App fields as an App Schedule', async () => {
    const project = await backend.createRunningProject();

    await backend.register(project, { name: 'nightly-report', cronPattern: '0 9 * * *', targetPath: '/api/report' });

    expect(await backend.scheduleNamed(project, 'nightly-report')).toMatchObject({
      kind: 'app',
      targetPath: '/api/report',
      method: 'POST',
      prompt: null,
      session: null,
    });
  });

  it.each([
    ['an empty prompt', { ...emailDigest, prompt: '  ' }, /^prompt /],
    ['no prompt', { kind: 'agent', name: 'email-digest', cronPattern: '0 */6 * * *' }, /^prompt /],
    ['a target path on an Agent Schedule', { ...emailDigest, targetPath: '/api/report' }, /^targetPath /],
    ['a method on an Agent Schedule', { ...emailDigest, method: 'GET' }, /^method /],
    [
      'a prompt on an App Schedule',
      { name: 'r', cronPattern: '0 9 * * *', targetPath: '/api/report', prompt: 'Hi' },
      /^prompt /,
    ],
    [
      'a Session on an App Schedule',
      { name: 'r', cronPattern: '0 9 * * *', targetPath: '/api/report', sessionId: 'ses_a' },
      /^sessionId /,
    ],
    ['an unknown kind', { ...emailDigest, kind: 'robot' }, /^kind /],
    ['an unknown Session choice', { ...emailDigest, session: 'other' }, /^session /],
    [
      'a Session with the choice of a new Session',
      { ...emailDigest, session: 'new', sessionId: 'ses_a' },
      /^sessionId /,
    ],
  ])('refuses %s with one sentence that names the field', async (_, body, field) => {
    const project = await backend.createRunningProject();

    const res = await backend.register(project, body);

    expect(res.statusCode).toBe(400);
    const message = res.json<{ message: string }>().message;
    expect(message).toMatch(field);
    expect(message).toMatch(/\.$/);
  });

  it('refuses to turn an App Schedule into an Agent Schedule under the same name', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, { name: 'email-digest', cronPattern: '0 9 * * *', targetPath: '/api/report' });

    const res = await backend.register(project, emailDigest);

    expect(res.statusCode).toBe(400);
    expect(res.json<{ message: string }>().message).toMatch(/^kind /);
    expect((await backend.scheduleNamed(project, 'email-digest')).kind).toBe('app');
  });
});

describe('an Agent Schedule run', () => {
  it('sends the Prompt into the stored Session, queued, with the Schedule as sender', async () => {
    const project = await backend.createRunningProject();
    const { session, schedule } = await registeredInSession(project);

    await backend.fireClock(schedule.id);

    const [sent] = backend.seam.pod.requestsTo('session.prompt');
    expect(sent.sessionId).toBe(session.id);
    expect(sent.body).toMatchObject({
      delivery: 'queue',
      metadata: { opsiforce: { sender: { kind: 'schedule', id: schedule.id, name: 'email-digest' } } },
    });
    const [entry] = await inboxOf(session.id);
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([
      { trigger: 'cron', outcome: 'delivered', sessionId: session.id, messageId: entry.id, note: null, error: null },
    ]);
    expect(app.requests).toEqual([]);
  });

  it('tells the model which Schedule sent the Prompt, while the chat shows the Prompt alone', async () => {
    const project = await backend.createRunningProject();
    const { schedule } = await registeredInSession(project);

    await backend.fireClock(schedule.id);

    const [sent] = backend.seam.pod.requestsTo('session.prompt');
    expect(sent.body).toMatchObject({
      text:
        'Sent by the Schedule "email-digest", which already takes care of when it runs. Do the request below now.' +
        '\n\nRead the new emails.',
      metadata: { displayText: 'Read the new emails.', comments: [], attachments: [] },
    });
  });

  it('sends one Prompt when the queue delivers the same run twice', async () => {
    const project = await backend.createRunningProject();
    const { session, schedule } = await registeredInSession(project);
    const slot = Date.UTC(2026, 11, 9, 12);

    await backend.fireClock(schedule.id, slot);
    backend.seam.pod.startTurn(session.id);
    await backend.fireClock(schedule.id, slot);

    expect(backend.seam.pod.requestsTo('session.prompt')).toHaveLength(2);
    expect(await inboxOf(session.id)).toEqual([]);
    await backend.fireClock(schedule.id, slot + 6 * 3_600_000);
    expect(await inboxOf(session.id)).toHaveLength(1);
  });

  it('starts a Session titled with the Schedule’s name when it never had one, and keeps it', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, emailDigest);
    const schedule = await backend.scheduleNamed(project, 'email-digest');

    await backend.fireClock(schedule.id);
    const kept = await keptSessionOf(project);
    backend.seam.pod.startTurn(kept);
    await backend.fireClock(schedule.id);

    const [created] = backend.seam.pod.requestsTo('session.create');
    expect(backend.seam.pod.requestsTo('session.create')).toHaveLength(1);
    expect(created.body).toMatchObject({ title: 'email-digest' });
    expect(backend.seam.pod.sessions.get(kept)?.title).toBe('email-digest');
    expect(backend.seam.pod.requestsTo('session.prompt').map((sent) => sent.sessionId)).toEqual([kept, kept]);
    const runs = await backend.runsOf(project, schedule.id);
    expect(runs.map((run) => run.reason)).toEqual([null, 'session-started']);
    expect(runs.every((run) => run.outcome === 'delivered' && run.sessionId === kept)).toBe(true);
  });

  it('starts a new Session when the stored one was deleted, and keeps the new one', async () => {
    const project = await backend.createRunningProject();
    const { session, schedule } = await registeredInSession(project);
    backend.seam.pod.sessions.delete(session.id);

    await backend.fireClock(schedule.id);

    const kept = await keptSessionOf(project);
    expect(kept).not.toBe(session.id);
    expect(backend.seam.pod.sessions.get(kept)?.title).toBe('email-digest');
    expect(await inboxOf(kept)).toHaveLength(1);
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([
      {
        outcome: 'delivered',
        sessionId: kept,
        reason: 'session-replaced',
      },
    ]);
  });

  it('wakes a suspended ProjectEnvironment and does not wait for an App', async () => {
    const project = await backend.createRunningProject();
    const { session, schedule } = await registeredInSession(project);
    await backend.suspend(project);

    await Promise.all([backend.fireClock(schedule.id), backend.wakeWhenAsked(project, { app: false })]);

    expect(await inboxOf(session.id)).toHaveLength(1);
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([{ outcome: 'delivered' }]);
    expect(backend.seam.timeouts.callsTo('touch')).toContainEqual(
      expect.objectContaining({ args: { environmentId: project.environmentId } })
    );
  });

  it.each([
    [
      'disabled',
      (project: ScheduledProject) => disableProject(project.projectId),
      { outcome: 'skipped', reason: 'project-disabled' },
    ],
    [
      'failed',
      (project: ScheduledProject) =>
        backend.seam.app
          .get(ProjectEnvironmentService)
          .patch(project.environmentId, { status: ProjectStatus.Failed })
          .then(() => undefined),
      { outcome: 'failed', reason: 'environment-failed' },
    ],
  ])('records the reason and sends nothing when the ProjectEnvironment is %s', async (_, breakIt, run) => {
    const project = await backend.createRunningProject();
    const { schedule } = await registeredInSession(project);
    await breakIt(project);

    await backend.fireClock(schedule.id);

    expect(backend.seam.pod.requestsTo('session.prompt')).toEqual([]);
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([{ ...run, error: null }]);
  });

  it('records the error when the pod cannot be reached', async () => {
    const project = await backend.createRunningProject();
    const { schedule } = await registeredInSession(project);
    backend.pods.refuseConnections(agentPort(), 10);

    await backend.fireClock(schedule.id);

    const [run] = await backend.runsOf(project, schedule.id);
    expect(run).toMatchObject({ outcome: 'failed', reason: 'agent-unreachable', sessionId: null, messageId: null });
    expect(run.error).toBeTruthy();
  });
});

describe('at most one Prompt of a Schedule waits', () => {
  it('skips a run while the previous Prompt is still in the Session’s inbox, and sends nothing', async () => {
    const project = await backend.createRunningProject();
    const { session, schedule } = await registeredInSession(project);

    await backend.fireClock(schedule.id);
    await backend.fireClock(schedule.id);

    expect(backend.seam.pod.requestsTo('session.prompt')).toHaveLength(1);
    expect(await inboxOf(session.id)).toHaveLength(1);
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([
      {
        outcome: 'skipped',
        reason: 'prompt-still-waiting',
        sessionId: session.id,
        messageId: null,
        error: null,
      },
      { outcome: 'delivered' },
    ]);
  });

  it('skips a run that starts while the run before it is still sending, so both never start a Session', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, emailDigest);
    const schedule = await backend.scheduleNamed(project, 'email-digest');

    await Promise.all([backend.fireClock(schedule.id, 60_000), backend.fireClock(schedule.id, 120_000)]);

    expect(backend.seam.pod.requestsTo('session.prompt')).toHaveLength(1);
    expect(
      (await backend.runsOf(project, schedule.id)).map((run) => [run.outcome, run.reason]).sort()
    ).toEqual([
      ['delivered', 'session-started'],
      ['skipped', 'previous-run-sending'],
    ]);
  });

  it('sends the next run once the previous Prompt has left the inbox, also while the Agent is still working on it', async () => {
    const project = await backend.createRunningProject();
    const { session, schedule } = await registeredInSession(project);
    await backend.fireClock(schedule.id);

    backend.seam.pod.startTurn(session.id);
    await backend.fireClock(schedule.id);

    expect(backend.seam.pod.requestsTo('session.prompt')).toHaveLength(2);
    expect((await backend.runsOf(project, schedule.id)).map((run) => run.outcome)).toEqual(['delivered', 'delivered']);
  });

  it('skips a "new" Schedule’s run while the Session its last run started is active, and sends once it is idle', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, { ...emailDigest, session: 'new' });
    const schedule = await backend.scheduleNamed(project, 'email-digest');
    await backend.fireClock(schedule.id);
    const [{ sessionId: started }] = await backend.runsOf(project, schedule.id);

    backend.seam.pod.setActive([started ?? '']);
    await backend.fireClock(schedule.id);
    backend.seam.pod.setActive([]);
    await backend.fireClock(schedule.id);

    expect(backend.seam.pod.requestsTo('session.prompt')).toHaveLength(2);
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([
      { outcome: 'delivered' },
      {
        outcome: 'skipped',
        reason: 'session-still-busy',
        sessionId: started,
      },
      { outcome: 'delivered', sessionId: started },
    ]);
  });

  it('wakes a suspended ProjectEnvironment once, then skips the run while the Prompt from before the stop still waits', async () => {
    const project = await backend.createRunningProject();
    const { session, schedule } = await registeredInSession(project);
    await backend.fireClock(schedule.id);
    await backend.suspend(project);
    const wakesBefore = backend.pods.callsTo('waitForReady').length;

    await Promise.all([backend.fireClock(schedule.id), backend.wakeWhenAsked(project, { app: false })]);

    expect(backend.pods.callsTo('waitForReady').length - wakesBefore).toBe(1);
    expect(await inboxOf(session.id)).toHaveLength(1);
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([
      { outcome: 'skipped', reason: 'prompt-still-waiting', sessionId: session.id },
      { outcome: 'delivered' },
    ]);
  });

  it('sends on "Run now" even while the previous Prompt waits', async () => {
    const project = await backend.createRunningProject();
    const { session, schedule } = await registeredInSession(project);
    await backend.fireClock(schedule.id);

    await backend.manage(project, 'POST', `${schedule.id}/run`);
    await backend.runWaitingJobs();

    expect(await inboxOf(session.id)).toHaveLength(2);
    expect(await backend.runsOf(project, schedule.id)).toMatchObject([
      { trigger: 'manual', outcome: 'delivered' },
      { trigger: 'cron', outcome: 'delivered' },
    ]);
  });
});

describe('an Agent Schedule with a new Session each run', () => {
  it('sends each run into a Session that did not exist before and carries the Schedule’s name', async () => {
    const project = await backend.createRunningProject();
    await backend.register(project, { ...emailDigest, session: 'new' });
    const schedule = await backend.scheduleNamed(project, 'email-digest');

    await backend.fireClock(schedule.id);
    await backend.fireClock(schedule.id);

    const runs = await backend.runsOf(project, schedule.id);
    const sessions = runs.map((run) => run.sessionId ?? '');
    expect(new Set(sessions).size).toBe(2);
    for (const sessionId of sessions) {
      expect(backend.seam.pod.sessions.get(sessionId)?.title).toBe('email-digest');
      expect(await inboxOf(sessionId)).toHaveLength(1);
    }
    expect(runs).toMatchObject([
      { outcome: 'delivered', reason: null },
      { outcome: 'delivered', reason: null },
    ]);
    expect((await backend.scheduleNamed(project, 'email-digest')).sessionId).toBeNull();
  });
});

describe('an Agent Schedule on the Schedules page', () => {
  it('lets another holder of the permission list, run now, pause, resume and delete it', async () => {
    const project = await backend.createRunningProject();
    const { session, schedule } = await registeredInSession(project);
    const admin = await addMember(backend.seam.app, project.tenant, ['can_manage_schedules']);
    const asAdmin = { ...project, manager: admin };

    const listed = await backend.seam.app.inject({ method: 'GET', url: '/api/schedules', headers: admin.headers });
    expect(listed.json<{ id: string; kind: string }[]>()).toContainEqual(
      expect.objectContaining({ id: schedule.id, kind: 'agent' })
    );

    expect((await backend.manage(asAdmin, 'POST', `${schedule.id}/run`)).statusCode).toBe(201);
    await backend.runWaitingJobs();
    expect(await inboxOf(session.id)).toHaveLength(1);
    expect(await backend.runsOf(asAdmin, schedule.id)).toMatchObject([{ trigger: 'manual', outcome: 'delivered' }]);

    await backend.manage(asAdmin, 'PATCH', schedule.id, { isActive: false });
    expect(queue.clockEntriesOf(schedule.id)).toEqual([]);
    await backend.manage(asAdmin, 'PATCH', schedule.id, { isActive: true });
    expect(queue.clockEntriesOf(schedule.id)).toHaveLength(1);

    expect((await backend.manage(asAdmin, 'DELETE', schedule.id)).statusCode).toBe(200);
    await expect(backend.scheduleNamed(project, 'email-digest')).rejects.toThrow('is not listed');
  });

  it('keeps both a pause and a Prompt edit saved at the same time', async () => {
    const project = await backend.createRunningProject();
    const { schedule } = await registeredInSession(project);

    const saved = await Promise.all([
      backend.manage(project, 'PATCH', schedule.id, { prompt: 'Read only the urgent emails.' }),
      backend.manage(project, 'PATCH', schedule.id, { isActive: false }),
    ]);

    expect(saved.map((res) => res.statusCode)).toEqual([200, 200]);
    expect(await backend.scheduleNamed(project, 'email-digest')).toMatchObject({
      isActive: false,
      prompt: 'Read only the urgent emails.',
    });
    expect(queue.clockEntriesOf(schedule.id)).toEqual([]);
  });
});
