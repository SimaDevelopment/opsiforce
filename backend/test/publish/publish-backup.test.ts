import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { projectEnvironmentBackups, projectEnvironments, projectPublishJobs } from '../../db/schema';
import { EnvironmentService } from '../../src/environment/environment.service';
import { GitService } from '../../src/git/git.service';
import { ProjectEnvironmentService } from '../../src/project-environment/project-environment.service';
import { PublicUrlService } from '../../src/project-environment/public-url.service';
import { ProjectEventsService } from '../../src/project/project-events.service';
import { ProjectService } from '../../src/project/project.service';
import { replaceAppData, restoreReplacedAppData } from '../../src/publish/app-data';
import { PublishCancellations } from '../../src/publish/publish-cancellations';
import { PublishService } from '../../src/publish/publish.service';
import { ScheduleService } from '../../src/schedule/schedule.service';
import { TargetRecords } from '../../src/publish/target-records';
import { PublishJobKind, PublishStatus } from '../../src/publish/publish.types';
import { PublishBackups } from '../../src/publish-backup/publish-backups';
import { FakeQueue } from '../support/infra-fakes';
import { createProject, createTenant, type TenantFixture } from '../support/project-fixtures';
import { createPublicApiTestApp, type PublicApiTestApp } from '../public-api/support/app';

const run = promisify(execFile);
const PUBLISHER = 'a-publisher-of-no-services';

async function git(directory: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd: directory });
  return stdout.trim();
}

async function commit(workspace: string, file: string, content: string): Promise<string> {
  await writeFile(path.join(workspace, file), content);
  await git(workspace, 'add', '-A');
  await git(
    workspace,
    '-c',
    'user.name=Publisher',
    '-c',
    'user.email=publisher@example-org.test',
    'commit',
    '-m',
    file
  );
  return git(workspace, 'rev-parse', 'HEAD');
}

async function writeData(workspace: string, files: Record<string, string>): Promise<void> {
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(workspace, 'app', 'data', file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

describe('Putting backed-up records back', () => {
  const target = { projectId: randomUUID(), projectEnvironmentId: randomUUID(), tenantId: 'local' };
  const records = { schedules: [], switchedOffSkills: [], configurations: [] };
  const working = {
    setForEnvironment: async () => undefined,
    switchedOffSetTo: async () => [],
    putBack: async () => [],
  };
  const failing = async () => {
    throw new Error('database is away');
  };

  it('fails when the Schedules cannot be written', async () => {
    const targetRecords = new TargetRecords(
      { ...working, setForEnvironment: failing } as never,
      working as never,
      working as never
    );

    await expect(targetRecords.putBack(target, records)).rejects.toThrow('database is away');
  });

  it('fails when the switched-off Skills cannot be written', async () => {
    const targetRecords = new TargetRecords(
      working as never,
      { ...working, switchedOffSetTo: failing } as never,
      working as never
    );

    await expect(targetRecords.putBack(target, records)).rejects.toThrow('database is away');
  });
});

describe('Publish backup', () => {
  let harness: PublicApiTestApp;
  let app: NestFastifyApplication;
  let tenant: TenantFixture;
  let storage: string;
  let backups: PublishBackups;
  let workspace: string;
  let projectEnvironmentId: string;
  let publishedSha: string;

  const backUp = async (state: string) => {
    await backups.prepare({
      projectEnvironmentId,
      workspace,
      commitSha: publishedSha,
      variables: { GREETING: state },
    });
  };
  const keep = (state: string) =>
    backups.keep({
      projectEnvironmentId,
      publishJobId: randomUUID(),
      commitSha: publishedSha,
      state: { label: state },
      createdBy: null,
    });

  const backupFoldersOf = async (id: string) =>
    (await readdir(path.join(storage, 'publish-backups'))).filter((folder) => folder.includes(id));

  beforeAll(async () => {
    harness = await createPublicApiTestApp();
    app = harness.app;
    tenant = await createTenant(app);
    storage = await mkdtemp(path.join(tmpdir(), 'publish-backups-'));
    backups = new PublishBackups({ getOrThrow: () => storage } as never, app.get(GitService));
  });

  afterAll(async () => {
    await rm(storage, { recursive: true, force: true });
    await harness.close();
  });

  beforeEach(async () => {
    const projectId = await createProject(app, tenant);
    projectEnvironmentId = (await app.get(ProjectEnvironmentService).findDefaultByProjectId(projectId)).id;
    workspace = path.join(storage, 'projects', projectEnvironmentId);
    await mkdir(workspace, { recursive: true });
    await git(workspace, 'init', '-q');
    publishedSha = await commit(workspace, 'index.ts', 'published');
    await writeData(workspace, { 'app.db': 'published rows', 'uploads/roster.csv': 'Ada' });
  });

  it('opens with the source, variables, data and records the environment held when it was taken', async () => {
    await backUp('before');
    await keep('before');
    await commit(workspace, 'index.ts', 'updated');
    await writeData(workspace, { 'app.db': 'updated rows' });

    const backup = await backups.open(projectEnvironmentId);

    expect(backup).toMatchObject({
      commitSha: publishedSha,
      variables: { GREETING: 'before' },
      state: { label: 'before' },
    });
    expect(await readFile(path.join(backup.directory, 'app', 'data', 'app.db'), 'utf8')).toBe('published rows');
    expect(await readFile(path.join(backup.directory, 'app', 'data', 'uploads', 'roster.csv'), 'utf8')).toBe('Ada');
  });

  it('brings the published commit back into a workspace that no longer has it', async () => {
    await backUp('before');
    await keep('before');
    const elsewhere = await mkdtemp(path.join(storage, 'elsewhere-'));
    await git(elsewhere, 'init', '-q');

    const backup = await backups.open(projectEnvironmentId);
    await app.get(GitService).fetchBundledCommit(elsewhere, backup.sourceFile);

    expect(await git(elsewhere, 'show', `${publishedSha}:index.ts`)).toBe('published');
  });

  it('reports how much it holds and who can see it', async () => {
    await backUp('before');
    await keep('before');

    const view = (await backups.viewsOf([projectEnvironmentId])).get(projectEnvironmentId);

    expect(view?.sizeBytes).toBeGreaterThan('published rows'.length);
    expect(view?.createdAt).toBeInstanceOf(Date);
  });

  it('keeps the records it was given out of its files', async () => {
    await backUp('before');
    await keep('a-stored-configuration');

    const backup = await backups.open(projectEnvironmentId);

    expect(await readFile(path.join(backup.directory, 'manifest.json'), 'utf8')).not.toContain(
      'a-stored-configuration'
    );
  });

  it('leaves the earlier backup in place when a later one is never kept', async () => {
    await backUp('earlier');
    await keep('earlier');
    await writeData(workspace, { 'app.db': 'later rows' });

    await backUp('later');
    await backups.discardPending(projectEnvironmentId);

    const backup = await backups.open(projectEnvironmentId);
    expect(backup.variables).toEqual({ GREETING: 'earlier' });
    expect(await readFile(path.join(backup.directory, 'app', 'data', 'app.db'), 'utf8')).toBe('published rows');
  });

  it('is replaced by a newer one', async () => {
    await backUp('earlier');
    await keep('earlier');
    await writeData(workspace, { 'app.db': 'later rows' });

    await backUp('later');
    await keep('later');

    const backup = await backups.open(projectEnvironmentId);
    expect(backup).toMatchObject({ variables: { GREETING: 'later' }, state: { label: 'later' } });
    expect(await readFile(path.join(backup.directory, 'app', 'data', 'app.db'), 'utf8')).toBe('later rows');
    expect(await backupFoldersOf(projectEnvironmentId)).toEqual([projectEnvironmentId]);
  });

  it('holds the data a Publish with data replaces and leaves the moved-aside copy to roll back to', async () => {
    const development = await mkdtemp(path.join(storage, 'development-'));
    await writeData(development, { 'app.db': 'development rows' });
    const publishJobId = randomUUID();

    await backUp('before');
    await replaceAppData(development, workspace, publishJobId, async () => false);
    await keep('before');

    const backup = await backups.open(projectEnvironmentId);
    expect(await readFile(path.join(backup.directory, 'app', 'data', 'app.db'), 'utf8')).toBe('published rows');
    expect(await readFile(path.join(workspace, 'app', 'data', 'app.db'), 'utf8')).toBe('development rows');

    await restoreReplacedAppData(workspace, publishJobId);

    expect(await readFile(path.join(workspace, 'app', 'data', 'app.db'), 'utf8')).toBe('published rows');
  });

  it('refuses to open when its files are those of another Publish than its record', async () => {
    await backUp('earlier');
    await keep('earlier');
    await db
      .update(projectEnvironmentBackups)
      .set({ publishJobId: randomUUID() })
      .where(eq(projectEnvironmentBackups.projectEnvironmentId, projectEnvironmentId));

    await expect(backups.open(projectEnvironmentId)).rejects.toMatchObject({
      response: { code: 'backup-missing' },
    });
  });

  it('refuses to open once a file it held is gone', async () => {
    await backUp('before');
    await keep('before');
    const backup = await backups.open(projectEnvironmentId);

    await rm(path.join(backup.directory, 'app', 'data', 'uploads', 'roster.csv'));

    await expect(backups.open(projectEnvironmentId)).rejects.toMatchObject({
      response: { code: 'backup-missing' },
    });
  });

  it('refuses to open once a file of the App data named like its own manifest is gone', async () => {
    await writeData(workspace, { 'manifest.json': '{"rows":3}' });
    await backUp('before');
    await keep('before');
    const backup = await backups.open(projectEnvironmentId);

    await rm(path.join(backup.directory, 'app', 'data', 'manifest.json'));

    await expect(backups.open(projectEnvironmentId)).rejects.toMatchObject({
      response: { code: 'backup-missing' },
    });
  });

  it('puts a Schedule back in the timezone it was stored with', async () => {
    const projectId = await createProject(app, tenant);
    const environment = (await app.get(ProjectEnvironmentService).findDefaultByProjectId(projectId)).id;
    const target = { projectId, projectEnvironmentId: environment, tenantId: tenant.tenantId };
    const unused = {
      switchedOffIn: async () => [],
      storedIn: async () => [],
      switchedOffSetTo: async () => [],
      putBack: async () => [],
    };
    const schedules = new ScheduleService({
      upsertJobScheduler: async () => undefined,
      removeJobScheduler: async () => undefined,
      getJob: async () => undefined,
      getJobScheduler: async () => undefined,
    } as never);
    const targetRecords = new TargetRecords(schedules, unused as never, unused as never);
    await schedules.upsert(
      projectId,
      environment,
      tenant.tenantId,
      { kind: 'app', name: 'nightly', cronPattern: '0 2 * * *', targetPath: '/run', method: 'POST' },
      { storedTimeZone: 'Europe/Kyiv' }
    );

    const records = await targetRecords.of(environment);
    await schedules.setForEnvironment(projectId, environment, tenant.tenantId, []);
    await targetRecords.putBack(target, records);

    expect(await schedules.findByEnvironment(environment)).toMatchObject([
      { name: 'nightly', timeZone: 'Europe/Kyiv' },
    ]);
  });

  it('puts back Schedules of both kinds as stored, a Done one-time Schedule and a kept Session included', async () => {
    const projectId = await createProject(app, tenant);
    const environment = (await app.get(ProjectEnvironmentService).findDefaultByProjectId(projectId)).id;
    const target = { projectId, projectEnvironmentId: environment, tenantId: tenant.tenantId };
    const unused = {
      switchedOffIn: async () => [],
      storedIn: async () => [],
      switchedOffSetTo: async () => [],
      putBack: async () => [],
    };
    const schedules = new ScheduleService({
      upsertJobScheduler: async () => undefined,
      removeJobScheduler: async () => undefined,
      getJob: async () => undefined,
      getJobScheduler: async () => undefined,
      add: async () => undefined,
    } as never);
    const targetRecords = new TargetRecords(schedules, unused as never, unused as never);
    const runAt = new Date('2026-12-01T09:00:00.000Z');
    await schedules.upsert(projectId, environment, tenant.tenantId, {
      kind: 'agent',
      name: 'email-digest',
      cronPattern: '0 */6 * * *',
      prompt: 'Read the new emails.',
      session: 'same',
      sessionId: 'ses_kept',
    });
    const launch = await schedules.upsert(projectId, environment, tenant.tenantId, {
      kind: 'app',
      name: 'launch-mail',
      runAt: runAt.toISOString(),
      targetPath: '/api/launch',
    });
    await schedules.markDone(launch.id, runAt);
    const before = await schedules.findByEnvironment(environment);

    const records = await targetRecords.of(environment);
    await schedules.setForEnvironment(projectId, environment, tenant.tenantId, []);
    await targetRecords.putBack(target, records);

    const fields = ({ id: _id, createdAt: _c, updatedAt: _u, ...rest }: (typeof before)[number]) => rest;
    expect((await schedules.findByEnvironment(environment)).map(fields).toSorted(byName)).toEqual(
      before.map(fields).toSorted(byName)
    );
    expect(before.find((schedule) => schedule.name === 'launch-mail')).toMatchObject({ runAt, status: 'done' });
  });

  it('puts back a Schedule from a backup taken before Schedules had a kind or a Done state', async () => {
    const projectId = await createProject(app, tenant);
    const environment = (await app.get(ProjectEnvironmentService).findDefaultByProjectId(projectId)).id;
    const unused = { switchedOffSetTo: async () => [], putBack: async () => [] };
    const schedules = new ScheduleService({
      upsertJobScheduler: async () => undefined,
      removeJobScheduler: async () => undefined,
      getJob: async () => undefined,
      getJobScheduler: async () => undefined,
    } as never);
    const targetRecords = new TargetRecords(schedules, unused as never, unused as never);
    const oldRecords = {
      schedules: [{ name: 'nightly', cronPattern: '0 2 * * *', targetPath: '/run', method: 'POST', timeZone: 'UTC' }],
      switchedOffSkills: [],
      configurations: [],
    };

    await targetRecords.putBack(
      { projectId, projectEnvironmentId: environment, tenantId: tenant.tenantId },
      oldRecords as never
    );

    expect(await schedules.findByEnvironment(environment)).toMatchObject([
      { name: 'nightly', kind: 'app', cronPattern: '0 2 * * *', doneAt: null, status: 'active' },
    ]);
  });

  it('is gone, files and all, once removed', async () => {
    await backUp('before');
    await keep('before');

    await backups.remove(projectEnvironmentId);

    expect(await backups.exists(projectEnvironmentId)).toBe(false);
    expect(await backupFoldersOf(projectEnvironmentId)).toEqual([]);
    await expect(backups.open(projectEnvironmentId)).rejects.toMatchObject({ response: { code: 'backup-missing' } });
  });
});

describe('Asking for a Publish backup', () => {
  let harness: PublicApiTestApp;
  let app: NestFastifyApplication;
  let publisher: PublishService;
  let tenant: TenantFixture;
  let production: string;

  const publishedTo = async (projectId: string) => {
    const first = await publisher.publish(projectId, tenant.tenantId, { environmentId: production }, PUBLISHER);
    await db.update(projectPublishJobs).set({ status: PublishStatus.Done }).where(eq(projectPublishJobs.id, first.id));
    await db
      .update(projectEnvironments)
      .set({ deployedCommitSha: 'a'.repeat(40) })
      .where(eq(projectEnvironments.id, first.projectEnvironmentId));
    return first.projectEnvironmentId;
  };

  beforeAll(async () => {
    harness = await createPublicApiTestApp();
    app = harness.app;
    publisher = new PublishService(
      app.get(ConfigService),
      app.get(EnvironmentService),
      app.get(ProjectEnvironmentService),
      app.get(PublicUrlService),
      app.get(ProjectService),
      { choices: async () => [], assertCarriable: async () => undefined } as never,
      app.get(ProjectEventsService),
      new PublishCancellations(),
      app.get(PublishBackups),
      { assertRestorable: async () => undefined } as never,
      { measure: async () => new Map() } as never,
      new FakeQueue() as never
    );
    tenant = await createTenant(app);
    production = (
      await app
        .get(EnvironmentService)
        .create(tenant.tenantId, { name: 'Live', slug: `live-${randomUUID().slice(0, 6)}` })
    ).id;
  });

  afterAll(async () => {
    await harness.close();
  });

  it('never backs up a first Publish, which has nothing to keep', async () => {
    const projectId = await createProject(app, tenant);

    const job = await publisher.publish(
      projectId,
      tenant.tenantId,
      { environmentId: production, backup: true },
      PUBLISHER
    );

    expect(job.takesBackup).toBe(false);
  });

  it('backs up a Publish update when asked, and not otherwise', async () => {
    const asked = await createProject(app, tenant);
    await publishedTo(asked);
    const unasked = await createProject(app, tenant);
    await publishedTo(unasked);

    const withBackup = await publisher.publish(
      asked,
      tenant.tenantId,
      { environmentId: production, backup: true },
      PUBLISHER
    );
    const without = await publisher.publish(unasked, tenant.tenantId, { environmentId: production }, PUBLISHER);

    expect(withBackup.takesBackup).toBe(true);
    expect(without.takesBackup).toBe(false);
  });

  it('refuses to restore an environment that has no backup', async () => {
    const projectId = await createProject(app, tenant);
    await publishedTo(projectId);

    await expect(publisher.restoreBackup(projectId, tenant.tenantId, production, randomUUID())).rejects.toMatchObject({
      status: 404,
      message: 'This environment has no backup',
    });
  });

  it('restores as a job nobody can cancel, and holds off other publishes meanwhile', async () => {
    const projectId = await createProject(app, tenant);
    const projectEnvironmentId = await publishedTo(projectId);
    await seedBackupRow(projectEnvironmentId);

    const restore = await publisher.restoreBackup(projectId, tenant.tenantId, production, randomUUID());

    expect(restore).toMatchObject({ kind: PublishJobKind.Restore, status: PublishStatus.Queued });
    await expect(publisher.cancel(projectId, production)).rejects.toMatchObject({
      message: "A restore can't be cancelled",
    });
    await expect(
      publisher.publish(projectId, tenant.tenantId, { environmentId: production }, PUBLISHER)
    ).rejects.toMatchObject({ status: 409 });
    await expect(publisher.deleteBackup(projectId, tenant.tenantId, production)).rejects.toMatchObject({
      status: 409,
    });
  });

  it('deletes the backup on request', async () => {
    const projectId = await createProject(app, tenant);
    const projectEnvironmentId = await publishedTo(projectId);
    await seedBackupRow(projectEnvironmentId);

    await publisher.deleteBackup(projectId, tenant.tenantId, production);

    expect(await app.get(PublishBackups).exists(projectEnvironmentId)).toBe(false);
  });

  it('discards the backup an interrupted Publish was taking once the platform starts again', async () => {
    const projectId = await createProject(app, tenant);
    const projectEnvironmentId = await publishedTo(projectId);
    await publisher.publish(projectId, tenant.tenantId, { environmentId: production, backup: true }, PUBLISHER);
    const pending = path.join(
      app.get(ConfigService).getOrThrow<string>('storageMountPath'),
      'publish-backups',
      `.${projectEnvironmentId}.pending`
    );
    await mkdir(pending, { recursive: true });
    await writeFile(path.join(pending, 'env.json'), '{}');

    await publisher.onApplicationBootstrap();

    await expect(readdir(pending)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

async function seedBackupRow(projectEnvironmentId: string): Promise<void> {
  await db
    .insert(projectEnvironmentBackups)
    .values({
      id: randomUUID(),
      projectEnvironmentId,
      publishJobId: randomUUID(),
      commitSha: 'a'.repeat(40),
      sizeBytes: 0,
      state: {},
      createdBy: null,
    })
    .onConflictDoNothing();
}

function byName(a: { name: string }, b: { name: string }): number {
  return a.name.localeCompare(b.name);
}
