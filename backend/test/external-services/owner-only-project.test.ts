import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Module } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { externalServiceProjectConfigs, externalServiceUserConfigs, projects, users } from '../../db/schema';
import { ProjectExportController } from '../../src/export/project-export.controller';
import { ProjectExportService } from '../../src/export/project-export.service';
import { ProjectConfigurationBackups } from '../../src/external-services/configuration/project-configuration-backups';
import { ProjectConfigurationCarry } from '../../src/external-services/configuration/project-configuration-carry';
import { shippedBuiltInServicesDir } from '../../src/external-services/registry/built-in-services';
import { FilesController } from '../../src/files/files.controller';
import { FilesService } from '../../src/files/files.service';
import { WorkspaceAccessService } from '../../src/files/workspace-access.service';
import { ProjectController } from '../../src/project/project.controller';
import { ProjectService } from '../../src/project/project.service';
import { ProxyController } from '../../src/proxy/proxy.controller';
import { WorkspaceService } from '../../src/workspace/workspace.service';
import { loadVisibilityViewer } from '../../src/project/project-visibility';
import { createExternalServicesTestApp, type ExternalServicesTestApp } from '../support/external-services-app';
import { ensureExternalServiceBuilder, TENANT_SERVICES } from '../support/custom-services';
import { tenantAdmin, type PersonFixture } from '../support/external-service-fixtures';
import {
  addMember,
  createProject,
  createSharedWorkspace,
  serviceKeyFor,
  stampProjectKind,
  type MemberFixture,
} from '../support/project-fixtures';
import { callThroughGate, gatewayUrlOf } from './support/gate-proxy';
import { productionCaller, saveProjectConfiguration as savePublicApiSettings } from './support/gate';
import { freePort, publishCustomService, type PublishedService } from './support/published-services';
import { startServicePod, type ServicePod } from './support/service-pod';

const CONTROL_TOKEN = 'proxy-control-token-for-owner-only-tests';
const ACCOUNTS = '/api/external-services/accounts';

const NOTES_MANIFEST = {
  sdk: 2,
  displayName: 'Fixture Notes',
  description: 'A pretend note tool each person connects with their own account.',
  mode: 'personal',
  projectForm: [{ key: 'folder', type: 'text', label: 'Folder' }],
  userForm: [{ key: 'apiToken', type: 'secret', label: 'Your API token', required: true }],
} as const;

const EVERYDAY = [
  'can_use_public_api',
  'can_export_project',
  'can_duplicate_project',
  'can_configure_project_external_services',
];

@Module({
  controllers: [ProjectController, FilesController, ProjectExportController, ProxyController],
  providers: [
    FilesService,
    WorkspaceAccessService,
    { provide: ProjectExportService, useValue: { getLatestJob: () => Promise.resolve(null) } },
  ],
})
class ProjectEntriesModule {}

type Person = Pick<MemberFixture, 'headers' | 'userId'>;

async function ownerOnlyUserOf(project: string): Promise<string | null> {
  const [row] = await db.select({ owner: projects.ownerOnlyUserId }).from(projects).where(eq(projects.id, project));
  return row?.owner ?? null;
}

async function projectConfigurationsOf(projectEnvironmentId: string) {
  return db
    .select({ values: externalServiceProjectConfigs.values })
    .from(externalServiceProjectConfigs)
    .where(eq(externalServiceProjectConfigs.projectEnvironmentId, projectEnvironmentId));
}

async function named(name: string, member: MemberFixture): Promise<MemberFixture> {
  await db.update(users).set({ displayName: name }).where(eq(users.id, member.userId));
  return { ...member, headers: { ...member.headers, 'x-forwarded-preferred-username': name } };
}

describe('the Owner-only Project', () => {
  let harness: ExternalServicesTestApp;
  let app: NestFastifyApplication;
  let backendUrl: string;
  let storageRoot: string;
  let podPort: number;
  let admin: PersonFixture;
  let alice: MemberFixture;
  let bob: MemberFixture;
  let service: PublishedService;
  let pod: ServicePod | undefined;
  let projectId: string;

  beforeAll(async () => {
    await ensureExternalServiceBuilder();
    storageRoot = await mkdtemp(join(tmpdir(), 'owner-only-'));
    podPort = await freePort();
    harness = await createExternalServicesTestApp({
      builtInsDir: shippedBuiltInServicesDir(),
      env: { STORAGE_MOUNT_PATH: storageRoot, PROXY_CONTROL_TOKEN: CONTROL_TOKEN },
      servicePodPort: podPort,
      serviceStartHoldMs: 1_500,
      extraModules: [ProjectEntriesModule],
    });
    app = harness.app;
    backendUrl = await harness.listen();
  });

  afterAll(async () => {
    await harness.close();
    await rm(storageRoot, { recursive: true, force: true });
  });

  beforeEach(async () => {
    admin = await tenantAdmin(app);
    alice = await named('Alice', await addMember(app, admin.tenant, EVERYDAY));
    bob = await named('Bob', await addMember(app, admin.tenant, EVERYDAY));
    service = await publishCustomService(app, admin, storageRoot, {
      slug: `notes-${crypto.randomUUID().slice(0, 6)}`,
      name: 'Notes',
      manifest: NOTES_MANIFEST,
      mode: 'personal',
    });
    pod = await startServicePod({
      gatewayKey: service.key,
      gatewayUrl: gatewayUrlOf(backendUrl),
      port: podPort,
      manifest: NOTES_MANIFEST,
    });
    projectId = await createProject(app, admin.tenant, { createdBy: alice.userId });
  });

  afterEach(async () => {
    await pod?.close();
    pod = undefined;
  });

  function servicePath(project = projectId): string {
    return `/api/external-services/projects/${project}/environments/${project}/services/${service.id}`;
  }

  function connect(person: Person, project = projectId) {
    return app.inject({
      method: 'PUT',
      url: `${servicePath(project)}/configuration`,
      headers: person.headers,
      payload: { values: { folder: 'clients' } },
    });
  }

  function connectView(person: Person, project = projectId) {
    return app.inject({ method: 'GET', url: servicePath(project), headers: person.headers });
  }

  function saveAccount(person: Person) {
    return app.inject({
      method: 'PUT',
      url: `${ACCOUNTS}/${service.id}/configuration`,
      headers: person.headers,
      payload: { values: { apiToken: `${person.userId}-token` } },
    });
  }

  function open(person: Person, project = projectId) {
    return app.inject({ method: 'GET', url: `/api/projects/${project}`, headers: person.headers });
  }

  function sidebarAccessOf(person: Person, project = projectId) {
    return app
      .inject({ method: 'GET', url: '/api/projects', headers: person.headers })
      .then((res) => res.json<{ id: string; access: unknown }[]>().find((row) => row.id === project)?.access);
  }

  function ensureAgent(project: string, headers: Record<string, string>) {
    return app.inject({
      method: 'POST',
      url: `/api/internal/proxy/projects/${project}/ensure`,
      headers: { 'x-proxy-control-token': CONTROL_TOKEN, ...headers },
      payload: { surface: 'agent' },
    });
  }

  async function connectAsAlice(): Promise<void> {
    expect((await saveAccount(alice)).statusCode).toBe(200);
    const res = await connect(alice);
    expect(res.statusCode, res.body).toBe(200);
  }

  const blockedForAlice = {
    code: 'project-access-blocked',
    reasons: [
      {
        kind: 'owner-only',
        ownerName: 'Alice',
        message: 'Only Alice can open this Project. It uses their personal accounts.',
      },
    ],
  };

  describe('connecting a Personal service', () => {
    it('refuses anyone but the creator and tells them to Duplicate it', async () => {
      expect((await saveAccount(bob)).statusCode).toBe(200);

      const view = await connectView(bob);
      const res = await connect(bob);

      const refusal =
        'Only Alice, who created this Project, can connect personal services here. Duplicate it to use your own account.';
      expect(view.json().personalConnect).toEqual({ state: 'creator-only', message: refusal });
      expect(res.statusCode, res.body).toBe(403);
      expect(res.json()).toMatchObject({ code: 'personal-service-creator-only', message: refusal });
      expect(await ownerOnlyUserOf(projectId)).toBeNull();
    });

    it('refuses the creator until their User configuration is complete, linking Your accounts', async () => {
      const view = await connectView(alice);
      const res = await connect(alice);

      const required = {
        message: 'Connect your Fixture Notes account first',
        accountsLink: `/accounts?service=${service.id}`,
      };
      expect(view.json().personalConnect).toEqual({ state: 'account-required', ...required });
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toMatchObject({ code: 'user-configuration-required', ...required });
      expect(await ownerOnlyUserOf(projectId)).toBeNull();
    });

    it('warns how many people lose access, then makes the Project Owner-only to its creator', async () => {
      expect((await saveAccount(alice)).statusCode).toBe(200);

      const before = await connectView(alice);
      const res = await connect(alice);
      const after = await connectView(alice);

      expect(before.json().personalConnect).toEqual({
        state: 'ready',
        warning:
          'This Project will open only for you, in every environment. 2 people who can open it now will lose access, including its chats.',
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(await ownerOnlyUserOf(projectId)).toBe(alice.userId);
      expect(after.json().personalConnect).toEqual({ state: 'ready', warning: null });
    });

    it('leaves one Owner-only state when the creator connects twice at once', async () => {
      expect((await saveAccount(alice)).statusCode).toBe(200);
      const production = await createProject(app, admin.tenant, { createdBy: alice.userId });

      const answers = await Promise.all([connect(alice), connect(alice)]);

      expect(answers.map((answer) => answer.statusCode)).toEqual([200, 200]);
      expect(await ownerOnlyUserOf(projectId)).toBe(alice.userId);
      const stored = await db
        .select()
        .from(externalServiceProjectConfigs)
        .where(eq(externalServiceProjectConfigs.projectEnvironmentId, projectId));
      expect(stored).toHaveLength(1);
      expect(await ownerOnlyUserOf(production)).toBeNull();
    });

    it('never makes a Test Project Owner-only', async () => {
      const manager = await addMember(app, admin.tenant, [
        'can_manage_tenant_external_services',
        'can_configure_project_external_services',
      ]);
      const testProject = await createProject(app, admin.tenant, {
        createdBy: admin.userId,
        createdByProjectId: service.builderChatId,
      });
      await stampProjectKind(testProject, 'test');
      expect((await saveAccount(manager)).statusCode).toBe(200);

      const res = await connect(manager, testProject);

      expect(res.statusCode, res.body).toBe(200);
      expect(await ownerOnlyUserOf(testProject)).toBeNull();
    });
  });

  describe('its door', () => {
    beforeEach(connectAsAlice);

    it('opens for the owner and refuses everyone else, Organization admins included', async () => {
      const owner = await open(alice);
      const member = await open(bob);
      const organizationAdmin = await open(admin);

      expect(owner.statusCode, owner.body).toBe(200);
      expect(owner.json()).toMatchObject({ ownerOnlyUserId: alice.userId });
      expect(member.statusCode, member.body).toBe(403);
      expect(member.json()).toMatchObject(blockedForAlice);
      expect(organizationAdmin.statusCode, organizationAdmin.body).toBe(403);
      expect(organizationAdmin.json()).toMatchObject(blockedForAlice);
    });

    it('greys the row for everyone else straight from the stored lock', async () => {
      expect(await sidebarAccessOf(bob)).toEqual({ ownerOnly: 'Alice' });
      expect(await sidebarAccessOf(admin)).toEqual({ ownerOnly: 'Alice' });
      expect(await sidebarAccessOf(alice)).toBe('unknown');
    });

    it("refuses the Project's files and export to everyone else", async () => {
      const files = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/files`, headers: bob.headers });
      const exported = await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/export/job`,
        headers: bob.headers,
      });

      expect(files.statusCode, files.body).toBe(403);
      expect(files.json()).toMatchObject(blockedForAlice);
      expect(exported.statusCode, exported.body).toBe(403);
      expect(exported.json()).toMatchObject(blockedForAlice);
    });

    it('refuses the agent surface to everyone else and admits a pod acting as the owner', async () => {
      const calling = await createProject(app, admin.tenant, { createdBy: alice.userId });
      await savePublicApiSettings(app, 'public-api', calling, { driveCreatedProjects: true });
      await db.update(projects).set({ createdByProjectId: calling }).where(eq(projects.id, projectId));

      const person = await ensureAgent(projectId, bob.headers);
      const agent = await ensureAgent(projectId, {
        authorization: `Bearer ${await serviceKeyFor(app, admin.tenant, calling)}`,
      });

      expect(person.statusCode, person.body).toBe(403);
      expect(person.json()).toMatchObject(blockedForAlice);
      expect(agent.statusCode, agent.body).not.toBe(403);
    });

    it('answers a Public API caller acting for someone else permission-denied with the owner-only reason', async () => {
      const calling = await createProject(app, admin.tenant, { createdBy: bob.userId });
      await savePublicApiSettings(app, 'public-api', calling, {});
      await db.update(projects).set({ createdByProjectId: calling }).where(eq(projects.id, projectId));

      const res = await callThroughGate(
        app,
        { credential: `Bearer ${await serviceKeyFor(app, admin.tenant, calling)}`, slug: 'public-api' },
        `/api/v1/projects/${projectId}`
      );

      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        detail:
          "You don't have access to this Project. Only Alice can open this Project. It uses their personal accounts.",
      });
    });

    it('moves to another Workspace only for its owner', async () => {
      const workspaces = app.get(WorkspaceService);
      const move = async (person: Person, workspaceId: string) =>
        workspaces.assignProject({
          workspaceId,
          projectId,
          viewer: await loadVisibilityViewer(admin.tenant.tenantId, person.userId),
          canManageWorkspaces: true,
          canMoveProjectsBetweenWorkspaces: true,
        });

      await expect(move(admin, await createSharedWorkspace(app, admin.tenant, admin))).rejects.toMatchObject({
        response: blockedForAlice,
      });
      const moved = await move(alice, await createSharedWorkspace(app, admin.tenant, alice));

      expect(moved.id).toBe(projectId);
    });

    it('still lets someone with the delete permission delete it', async () => {
      const deleter = await addMember(app, admin.tenant, ['can_delete_project']);

      const res = await app.inject({ method: 'DELETE', url: `/api/projects/${projectId}`, headers: deleter.headers });

      expect(res.statusCode, res.body).toBe(200);
    });
  });

  describe('what never opens it again', () => {
    beforeEach(connectAsAlice);

    it("a service manager's Disconnect", async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: `${TENANT_SERVICES}/${service.id}/consumers/${projectId}`,
        headers: admin.headers,
      });

      expect(res.statusCode, res.body).toBe(204);
      expect(await ownerOnlyUserOf(projectId)).toBe(alice.userId);
      expect((await open(bob)).json()).toMatchObject(blockedForAlice);
    });

    it("the owner's own Disconnect", async () => {
      const res = await app.inject({ method: 'DELETE', url: `${servicePath()}/configuration`, headers: alice.headers });

      expect(res.statusCode, res.body).toBe(200);
      expect((await open(bob)).json()).toMatchObject(blockedForAlice);
    });

    it('disabling the service', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `${TENANT_SERVICES}/${service.id}/disable`,
        headers: admin.headers,
      });

      expect(res.statusCode, res.body).toBe(200);
      expect((await open(bob)).json()).toMatchObject(blockedForAlice);
    });

    it('deleting the service', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: `${TENANT_SERVICES}/${service.id}?confirmSlug=${service.slug}`,
        headers: admin.headers,
      });

      expect(res.statusCode, res.body).toBe(204);
      expect((await open(bob)).json()).toMatchObject(blockedForAlice);
    });

    it("removing the owner's User configuration", async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: `${ACCOUNTS}/${service.id}/configuration`,
        headers: alice.headers,
      });

      expect(res.statusCode, res.body).toBe(200);
      expect((await open(bob)).json()).toMatchObject(blockedForAlice);
    });
  });

  describe('its copies', () => {
    beforeEach(connectAsAlice);

    function duplicate(person: Person, project = projectId) {
      return app.inject({
        method: 'POST',
        url: `/api/projects/${project}/duplicate`,
        headers: person.headers,
        payload: {},
      });
    }

    async function userConfigurationOwners(): Promise<string[]> {
      const rows = await db
        .select({ userId: externalServiceUserConfigs.userId })
        .from(externalServiceUserConfigs)
        .where(eq(externalServiceUserConfigs.externalServiceId, service.id));
      return rows.map((row) => row.userId);
    }

    it('makes a Duplicate Owner-only to whoever made it, without its Personal connection', async () => {
      const res = await duplicate(alice);
      expect(res.statusCode, res.body).toBe(201);
      const copy = res.json<{ id: string }>().id;

      await app.get(ProjectService).configureCopiedProject(copy);

      expect(await ownerOnlyUserOf(copy)).toBe(alice.userId);
      expect((await open(bob, copy)).json()).toMatchObject(blockedForAlice);
      expect(await projectConfigurationsOf(copy)).toEqual([]);
      expect(await userConfigurationOwners()).toEqual([alice.userId]);
    });

    it('leaves a Duplicate of an ordinary Project open to everyone who could open its source', async () => {
      const ordinary = await createProject(app, admin.tenant, { createdBy: alice.userId });

      const res = await duplicate(bob, ordinary);

      expect(res.statusCode, res.body).toBe(201);
      expect(await ownerOnlyUserOf(res.json<{ id: string }>().id)).toBeNull();
    });

    it('keeps the lock through Publish and carries the Personal Project configuration to the target', async () => {
      const development = {
        tenant: admin.tenant,
        projectId,
        projectTitle: '',
        projectEnvironmentId: projectId,
        key: '',
      };
      const production = await productionCaller(app, development);
      const target = { projectId, projectEnvironmentId: production.projectEnvironmentId, environment: 'production' };

      const report = await app.get(ProjectConfigurationCarry).carry(projectId, production.projectEnvironmentId, null, {
        publisher: { tenantId: admin.tenant.tenantId, userId: alice.userId },
        target,
      });

      expect(report).toEqual([
        { kind: 'project-configuration', service: service.slug, displayName: 'Fixture Notes', outcome: 'carried' },
      ]);
      expect(await projectConfigurationsOf(production.projectEnvironmentId)).toEqual([
        { values: expect.objectContaining({ folder: 'clients' }) },
      ]);
      expect(await ownerOnlyUserOf(projectId)).toBe(alice.userId);
      expect(await userConfigurationOwners()).toEqual([alice.userId]);
    });

    it('makes the Project Owner-only again when its creator restores a backup holding a Personal connection', async () => {
      const production = await productionCaller(app, {
        tenant: admin.tenant,
        projectId,
        projectTitle: '',
        projectEnvironmentId: projectId,
        key: '',
      });
      const target = { projectId, projectEnvironmentId: production.projectEnvironmentId, environment: 'production' };
      await app.get(ProjectConfigurationCarry).carry(projectId, production.projectEnvironmentId, null, {
        publisher: { tenantId: admin.tenant.tenantId, userId: alice.userId },
        target,
      });
      const backups = app.get(ProjectConfigurationBackups);
      const backup = await backups.storedIn(production.projectEnvironmentId);
      await db
        .delete(externalServiceProjectConfigs)
        .where(eq(externalServiceProjectConfigs.externalServiceId, service.id));
      await db.update(projects).set({ ownerOnlyUserId: null }).where(eq(projects.id, projectId));

      await expect(
        backups.assertRestorable({ tenantId: admin.tenant.tenantId, userId: bob.userId }, target, backup)
      ).rejects.toMatchObject({ response: { code: 'personal-service-creator-only' } });
      await backups.assertRestorable({ tenantId: admin.tenant.tenantId, userId: alice.userId }, target, backup);
      await backups.putBack(production.projectEnvironmentId, backup);

      expect(await projectConfigurationsOf(production.projectEnvironmentId)).toEqual([
        { values: expect.objectContaining({ folder: 'clients' }) },
      ]);
      expect(await ownerOnlyUserOf(projectId)).toBe(alice.userId);
    });
  });
});
