import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Module } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { users, workspaces } from '../../db/schema';
import { shippedBuiltInServicesDir } from '../../src/external-services/registry/built-in-services';
import { AgentStatusStreamController } from '../../src/project/agent-status-stream.controller';
import { ProjectController } from '../../src/project/project.controller';
import { openAgentStatusStream } from '../support/agent-status-stream';
import { createExternalServicesTestApp, type ExternalServicesTestApp } from '../support/external-services-app';
import { ensureExternalServiceBuilder } from '../support/custom-services';
import { tenantAdmin, type PersonFixture } from '../support/external-service-fixtures';
import {
  addMember,
  addNamedEnvironment,
  createProject,
  createSharedWorkspace,
  type MemberFixture,
} from '../support/project-fixtures';
import { waitFor } from '../support/wait-for';
import { gatewayUrlOf } from './support/gate-proxy';
import { freePort, publishCustomService, type PublishedService } from './support/published-services';
import { startServicePod, type ServicePod } from './support/service-pod';

const ACCOUNTS = '/api/external-services/accounts';

const NOTES_MANIFEST = {
  sdk: 2,
  displayName: 'Fixture Notes',
  description: 'A pretend note tool each person connects with their own account.',
  mode: 'personal',
  projectForm: [{ key: 'folder', type: 'text', label: 'Folder' }],
  userForm: [{ key: 'apiToken', type: 'secret', label: 'Your API token', required: true }],
} as const;

const EVERYDAY = ['can_configure_project_external_services'];

@Module({ controllers: [ProjectController, AgentStatusStreamController] })
class ProjectRoutesModule {}

type Person = Pick<MemberFixture, 'headers' | 'userId'>;

async function named(name: string, member: MemberFixture): Promise<MemberFixture> {
  await db.update(users).set({ displayName: name }).where(eq(users.id, member.userId));
  return { ...member, headers: { ...member.headers, 'x-forwarded-preferred-username': name } };
}

describe('making an Owner-only Project available again', () => {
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
    storageRoot = await mkdtemp(join(tmpdir(), 'make-available-'));
    podPort = await freePort();
    harness = await createExternalServicesTestApp({
      builtInsDir: shippedBuiltInServicesDir(),
      env: { STORAGE_MOUNT_PATH: storageRoot },
      servicePodPort: podPort,
      serviceStartHoldMs: 1_500,
      extraModules: [ProjectRoutesModule],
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
    expect((await saveAccount(alice)).statusCode).toBe(200);
  });

  afterEach(async () => {
    await pod?.close();
    pod = undefined;
  });

  function configurationPath(projectEnvironmentId = projectId): string {
    return `/api/external-services/projects/${projectId}/environments/${projectEnvironmentId}/services/${service.id}/configuration`;
  }

  async function connect(projectEnvironmentId = projectId): Promise<void> {
    const res = await app.inject({
      method: 'PUT',
      url: configurationPath(projectEnvironmentId),
      headers: alice.headers,
      payload: { values: { folder: 'clients' } },
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  async function disconnect(projectEnvironmentId = projectId): Promise<void> {
    const res = await app.inject({
      method: 'DELETE',
      url: configurationPath(projectEnvironmentId),
      headers: alice.headers,
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  function saveAccount(person: Person) {
    return app.inject({
      method: 'PUT',
      url: `${ACCOUNTS}/${service.id}/configuration`,
      headers: person.headers,
      payload: { values: { apiToken: `${person.userId}-token` } },
    });
  }

  function makeAvailableView(person: Person) {
    return app.inject({
      method: 'GET',
      url: `/api/external-services/projects/${projectId}/make-available`,
      headers: person.headers,
    });
  }

  function makeAvailable(person: Person) {
    return app.inject({
      method: 'POST',
      url: `/api/external-services/projects/${projectId}/make-available`,
      headers: person.headers,
    });
  }

  function open(person: Person) {
    return app.inject({ method: 'GET', url: `/api/projects/${projectId}`, headers: person.headers });
  }

  function sidebarAccessOf(person: Person) {
    return app
      .inject({ method: 'GET', url: '/api/projects', headers: person.headers })
      .then((res) => res.json<{ id: string; access: unknown }[]>().find((row) => row.id === projectId)?.access);
  }

  const blockedForAlice = {
    code: 'project-access-blocked',
    reasons: [{ kind: 'owner-only', ownerName: 'Alice' }],
  };

  it("tells the owner their Project is Owner-only, through the Project's own answer", async () => {
    await connect();

    const project = await open(alice);

    expect(project.json()).toMatchObject({ ownerOnlyUserId: alice.userId });
  });

  it('is offered with its warning once no Personal service is connected', async () => {
    const workspaceId = await createSharedWorkspace(app, admin.tenant, alice);
    await db.update(workspaces).set({ name: 'Sales' }).where(eq(workspaces.id, workspaceId));
    projectId = await createProject(app, admin.tenant, { createdBy: alice.userId, workspaceId });
    await connect();
    await disconnect();

    const res = await makeAvailableView(alice);

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      label: 'Make available to Sales again',
      state: 'ready',
      warning:
        "Everyone in Sales will see this Project's chats, files and App data, including anything that came from your personal accounts.",
    });
  });

  it('is refused personal-service-connected while a Personal service is connected in any environment', async () => {
    const staging = await addNamedEnvironment(app, admin.tenant, projectId, 'Staging');
    await connect();
    await connect(staging);
    await disconnect();

    const view = await makeAvailableView(alice);
    const res = await makeAvailable(alice);

    const message = 'Disconnect Fixture Notes in every environment first.';
    expect(view.json()).toMatchObject({ state: 'personal-service-connected', message });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ code: 'personal-service-connected', message });
    expect((await open(bob)).json()).toMatchObject(blockedForAlice);
  });

  it('opens the Project again for everyone who could see it', async () => {
    await connect();
    await disconnect();

    const res = await makeAvailable(alice);

    expect(res.statusCode, res.body).toBe(204);
    expect((await open(bob)).statusCode).toBe(200);
    expect((await open(admin)).statusCode).toBe(200);
    expect(await sidebarAccessOf(bob)).toBe('unknown');
    expect((await open(alice)).json()).toMatchObject({ ownerOnlyUserId: null });
  });

  it("clears a teammate's greyed row without waiting", async () => {
    await connect();
    await disconnect();
    const stream = await openAgentStatusStream(backendUrl, bob.headers);
    try {
      const accessOf = () => stream.events.filter((event) => event.projectId === projectId).map((e) => e.access);
      await waitFor(() => accessOf().length > 0);
      expect(accessOf().at(-1)).toEqual({ ownerOnly: 'Alice' });

      expect((await makeAvailable(alice)).statusCode).toBe(204);

      await waitFor(() => accessOf().at(-1) === 'unknown');
    } finally {
      stream.close();
    }
  });

  it('is refused to anyone but the owner, Organization admins included', async () => {
    await connect();
    await disconnect();

    const member = await makeAvailable(bob);
    const organizationAdmin = await makeAvailable(admin);
    const view = await makeAvailableView(admin);

    expect(member.statusCode, member.body).toBe(403);
    expect(member.json()).toMatchObject(blockedForAlice);
    expect(organizationAdmin.statusCode, organizationAdmin.body).toBe(403);
    expect(organizationAdmin.json()).toMatchObject(blockedForAlice);
    expect(view.statusCode, view.body).toBe(403);
    expect((await open(bob)).json()).toMatchObject(blockedForAlice);
  });

  it('is refused for a Project that is not Owner-only', async () => {
    const res = await makeAvailable(alice);

    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ code: 'not-owner-only' });
  });
});
