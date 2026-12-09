import { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EnvironmentService } from '../src/environment/environment.service';
import { ProjectEnvironmentService } from '../src/project-environment/project-environment.service';
import { PublicUrlService } from '../src/project-environment/public-url.service';
import { ProjectEventsService } from '../src/project/project-events.service';
import { ProjectStatus } from '../src/project/project.types';
import { ProjectService } from '../src/project/project.service';
import { PublishBackups } from '../src/publish-backup/publish-backups';
import { PublishCancellations } from '../src/publish/publish-cancellations';
import { PublishService } from '../src/publish/publish.service';
import { copyChosenSchedules } from '../src/publish/published-schedules';
import { ScheduleService } from '../src/schedule/schedule.service';
import type { InboxEntry } from './support/fake-pod';
import { FakeQueue } from './support/infra-fakes';
import { addNamedEnvironment } from './support/project-fixtures';
import {
  FakeScheduleQueue,
  startFakeApp,
  startScheduleBackend,
  type FakeApp,
  type ListedSchedule,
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
const nest = () => backend.seam.app;

const nightlyReport = { name: 'nightly-report', cronPattern: '0 9 * * *', targetPath: '/api/report' };
const emailDigest = {
  kind: 'agent',
  name: 'email-digest',
  cronPattern: '0 */6 * * *',
  prompt: 'Read the new emails.',
  session: 'same',
};

async function registered(project: ScheduledProject, body: object): Promise<ListedSchedule> {
  const res = await backend.register(project, body);
  if (res.statusCode !== 201) throw new Error(`register answered ${res.statusCode}: ${res.body}`);
  return backend.scheduleNamed(project, (body as { name: string }).name);
}

async function inboxOf(sessionId: string): Promise<InboxEntry[]> {
  const res = await fetch(`${backend.seam.pod.url}/api/session/${sessionId}/inbox`);
  return ((await res.json()) as { data: InboxEntry[] }).data;
}

async function schedulesIn(project: ScheduledProject, environmentId: string): Promise<ListedSchedule[]> {
  const res = await nest().inject({
    method: 'GET',
    url: `/api/schedules?projectEnvironmentId=${environmentId}`,
    headers: project.manager.headers,
  });
  return res.json<ListedSchedule[]>();
}

async function running(environmentId: string): Promise<void> {
  await nest().get(ProjectEnvironmentService).patch(environmentId, { status: ProjectStatus.Active });
  backend.pods.markPodReady(backend.pods.assignedPodName(environmentId), '127.0.0.1');
}

function publisher(): PublishService {
  return new PublishService(
    nest().get(ConfigService),
    nest().get(EnvironmentService),
    nest().get(ProjectEnvironmentService),
    nest().get(PublicUrlService),
    nest().get(ProjectService),
    { choices: async () => [] } as never,
    nest().get(ProjectEventsService),
    new PublishCancellations(),
    nest().get(PublishBackups),
    { assertRestorable: async () => undefined } as never,
    { measure: async () => new Map() } as never,
    new FakeQueue() as never
  );
}

describe('publishing Schedules', () => {
  let project: ScheduledProject;
  let live: ScheduledProject;

  const publish = (...schedules: ListedSchedule[]) =>
    copyChosenSchedules(
      nest().get(ScheduleService),
      project.environmentId,
      { projectId: project.projectId, projectEnvironmentId: live.environmentId, tenantId: project.tenant.tenantId },
      schedules.map((schedule) => schedule.id)
    );

  beforeEach(async () => {
    project = await backend.createRunningProject();
    const liveId = await addNamedEnvironment(nest(), project.tenant, project.projectId, 'Live');
    live = { ...project, environmentId: liveId };
  });

  it('offers App Schedules checked, an Agent Schedule unchecked unless the target has it, each with its kind, and no Done Schedule', async () => {
    await registered(project, nightlyReport);
    await registered(project, emailDigest);
    const standup = await registered(project, { ...emailDigest, name: 'standup' });
    const launch = await registered(project, {
      name: 'launch-mail',
      runAt: new Date(Date.now() + 60_000).toISOString(),
      targetPath: '/api/launch',
    });
    await backend.fireClock(launch.id);
    expect(await backend.scheduleNamed(project, 'launch-mail')).toMatchObject({ status: 'done' });
    await publish(standup);
    const { environmentId } = await nest().get(ProjectEnvironmentService).findById(live.environmentId);
    if (!environmentId) throw new Error('Live has no registry environment');

    const form = await publisher().getForm(project.projectId, project.tenant.tenantId, environmentId);

    expect(form.schedules.map(({ name, kind, selected }) => ({ name, kind, selected })).toSorted(byName)).toEqual([
      { name: 'email-digest', kind: 'agent', selected: false },
      { name: 'nightly-report', kind: 'app', selected: true },
      { name: 'standup', kind: 'agent', selected: true },
    ]);
  });

  it('copies a chosen Agent Schedule with its Prompt, time and Session choice, and no Session', async () => {
    const session = backend.seam.pod.addSession({ title: 'Inbox work' });
    const digest = await registered(project, { ...emailDigest, sessionId: session.id });

    await publish(digest);

    expect(await backend.scheduleNamed(live, 'email-digest')).toMatchObject({
      kind: 'agent',
      prompt: 'Read the new emails.',
      cronPattern: '0 */6 * * *',
      session: 'same',
      sessionId: null,
    });
  });

  it("starts a Session of the target's own on the copy's first run, keeps it, and leaves Development's alone", async () => {
    const session = backend.seam.pod.addSession({ title: 'Inbox work' });
    const digest = await registered(project, { ...emailDigest, sessionId: session.id });
    await publish(digest);
    await running(live.environmentId);
    const copy = await backend.scheduleNamed(live, 'email-digest');

    await backend.fireClock(copy.id);

    const kept = (await backend.scheduleNamed(live, 'email-digest')).sessionId;
    expect(kept).not.toBeNull();
    expect(kept).not.toBe(session.id);
    expect(await inboxOf(session.id)).toEqual([]);
    expect(await backend.scheduleNamed(project, 'email-digest')).toMatchObject({ sessionId: session.id });
  });

  it("updates the copy's Prompt and time on a later Publish and keeps the copy's Session", async () => {
    const digest = await registered(project, emailDigest);
    await publish(digest);
    await running(live.environmentId);
    await backend.fireClock((await backend.scheduleNamed(live, 'email-digest')).id);
    const kept = (await backend.scheduleNamed(live, 'email-digest')).sessionId;
    await registered(project, { ...emailDigest, prompt: 'Read and sort the new emails.', cronPattern: '0 8 * * *' });

    await publish(digest);

    expect(await backend.scheduleNamed(live, 'email-digest')).toMatchObject({
      prompt: 'Read and sort the new emails.',
      cronPattern: '0 8 * * *',
      sessionId: kept,
    });
  });

  it('removes an Agent Schedule from the target when a Publish leaves it unchecked', async () => {
    const report = await registered(project, nightlyReport);
    const digest = await registered(project, emailDigest);
    await publish(report, digest);

    await publish(report);

    expect((await schedulesIn(project, live.environmentId)).map((schedule) => schedule.name)).toEqual([
      'nightly-report',
    ]);
  });

  it('replaces a target Schedule whose kind changed in Development under the same name', async () => {
    const report = await registered(project, nightlyReport);
    await publish(report);
    await backend.manage(project, 'DELETE', report.id);
    const replacement = await registered(project, { ...emailDigest, name: nightlyReport.name });

    await publish(replacement);

    expect(await schedulesIn(project, live.environmentId)).toMatchObject([
      { name: nightlyReport.name, kind: 'agent', prompt: emailDigest.prompt },
    ]);
  });

  it('never copies a Done Schedule, even when asked to', async () => {
    const launch = await registered(project, {
      name: 'launch-mail',
      runAt: new Date(Date.now() + 60_000).toISOString(),
      targetPath: '/api/launch',
    });
    await backend.fireClock(launch.id);

    await publish(launch);

    expect(await schedulesIn(project, live.environmentId)).toEqual([]);
  });
});

describe('copying a Project', () => {
  let project: ScheduledProject;
  let session: { id: string };

  const launchMail = { name: 'launch-mail', runAt: '2026-12-01T09:00:00.000Z', targetPath: '/api/launch' };

  beforeEach(async () => {
    project = await backend.createRunningProject();
    session = backend.seam.pod.addSession({ title: 'Inbox work' });
    await registered(project, nightlyReport);
    await registered(project, { ...emailDigest, sessionId: session.id });
    await registered(project, { ...emailDigest, name: 'morning-brief', session: 'new' });
    await nest()
      .get(ScheduleService)
      .upsert(project.projectId, project.environmentId, project.tenant.tenantId, {
        kind: 'app',
        ...launchMail,
      });
    const launch = await backend.scheduleNamed(project, 'launch-mail');
    await nest().get(ScheduleService).markDone(launch.id, new Date(launchMail.runAt));
  });

  const copyOf = (projectId: string): ScheduledProject => ({ ...project, projectId, environmentId: projectId });

  const carried = (schedules: ListedSchedule[]) =>
    schedules
      .map(({ name, kind, cronPattern, runAt, doneAt, targetPath, prompt, sessionId, isActive, ...rest }) => ({
        name,
        kind,
        cronPattern,
        runAt,
        done: doneAt !== null,
        targetPath,
        prompt,
        session: rest.session,
        sessionId,
        isActive,
      }))
      .toSorted(byName);

  const asCopied = () => [
    {
      name: 'email-digest',
      kind: 'agent',
      cronPattern: '0 */6 * * *',
      runAt: null,
      done: false,
      targetPath: null,
      prompt: 'Read the new emails.',
      session: 'same',
      sessionId: session.id,
      isActive: false,
    },
    {
      name: 'launch-mail',
      kind: 'app',
      cronPattern: null,
      runAt: launchMail.runAt,
      done: true,
      targetPath: '/api/launch',
      prompt: null,
      session: null,
      sessionId: null,
      isActive: false,
    },
    {
      name: 'morning-brief',
      kind: 'agent',
      cronPattern: '0 */6 * * *',
      runAt: null,
      done: false,
      targetPath: null,
      prompt: 'Read the new emails.',
      session: 'new',
      sessionId: null,
      isActive: false,
    },
    {
      name: 'nightly-report',
      kind: 'app',
      cronPattern: '0 9 * * *',
      runAt: null,
      done: false,
      targetPath: '/api/report',
      prompt: null,
      session: null,
      sessionId: null,
      isActive: false,
    },
  ];

  async function resumedSendsIntoItsSession(copy: ScheduledProject): Promise<void> {
    const digest = await backend.scheduleNamed(copy, 'email-digest');
    await backend.manage(copy, 'PATCH', digest.id, { isActive: true });
    await running(copy.environmentId);

    await backend.fireClock(digest.id);

    expect(await inboxOf(session.id)).toMatchObject([
      { payload: { metadata: { displayText: 'Read the new emails.' } } },
    ]);
    expect(await backend.scheduleNamed(copy, 'email-digest')).toMatchObject({ sessionId: session.id });
  }

  it('Duplicate carries Schedules of both kinds with every field, paused', async () => {
    const copy = await nest()
      .get(ProjectService)
      .duplicate(project.projectId, project.tenant.tenantId, undefined, null);

    expect(carried(await schedulesIn(project, copy.id))).toEqual(asCopied());
  });

  it('a resumed Duplicate of a "same" Agent Schedule sends into the Session that travelled with the copy', async () => {
    const copy = await nest()
      .get(ProjectService)
      .duplicate(project.projectId, project.tenant.tenantId, undefined, null);

    await resumedSendsIntoItsSession(copyOf(copy.id));
  });

  async function exportedAndImported(manifestSchedules?: unknown[]) {
    const projects = nest().get(ProjectService);
    const exported = JSON.parse(JSON.stringify(await projects.getSchedulesForExport(project.environmentId)));
    const { agentId } = await projects.findOne(project.projectId, project.tenant.tenantId);
    return projects.createImportedProject({
      tenantId: project.tenant.tenantId,
      workspaceId: null,
      folderId: null,
      title: 'Imported',
      timezone: 'Asia/Tokyo',
      agentId,
      importedAgent: null,
      description: null,
      settings: null,
      resources: null,
      appDetails: null,
      schedules: (manifestSchedules ?? exported) as never,
      createdBy: null,
    });
  }

  it("Export and Import carry Schedules of both kinds with every field, paused, in the importing Project's timezone", async () => {
    const imported = await exportedAndImported();

    const schedules = await schedulesIn(project, imported.id);
    expect(carried(schedules)).toEqual(asCopied());
    expect(new Set(schedules.map((schedule) => (schedule as unknown as { timeZone: string }).timeZone))).toEqual(
      new Set(['Asia/Tokyo'])
    );
  });

  it('a resumed import of a "same" Agent Schedule sends into the Session that travelled with the export', async () => {
    const imported = await exportedAndImported();

    await resumedSendsIntoItsSession(copyOf(imported.id));
  });

  it('imports the Schedules of an export made before Schedules had kinds as recurring App Schedules', async () => {
    const imported = await exportedAndImported([
      {
        name: 'nightly-report',
        cronPattern: '0 9 * * *',
        timeZone: 'UTC',
        targetPath: '/api/report',
        method: 'POST',
        body: null,
        headers: null,
      },
    ]);

    expect(await schedulesIn(project, imported.id)).toMatchObject([
      { name: 'nightly-report', kind: 'app', cronPattern: '0 9 * * *', runAt: null, status: 'paused' },
    ]);
  });
});

function byName(a: { name: string }, b: { name: string }): number {
  return a.name.localeCompare(b.name);
}
