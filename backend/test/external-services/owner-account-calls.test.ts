import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FormHandlerContext } from '@opsiforce/external-service-sdk';
import { recordsFileInWorkspace } from '@opsiforce/external-service-sdk/server';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { projects, userTenants, users } from '../../db/schema';
import { ConfigurationFetch } from '../../src/external-services/configuration/configuration-fetch';
import { shippedBuiltInServicesDir } from '../../src/external-services/registry/built-in-services';
import { ServiceRegistry } from '../../src/external-services/registry/service-registry';
import { createExternalServicesTestApp, type ExternalServicesTestApp } from '../support/external-services-app';
import { ensureExternalServiceBuilder, TENANT_SERVICES } from '../support/custom-services';
import { tenantAdmin, type PersonFixture } from '../support/external-service-fixtures';
import { addMember, createProject, serviceKeyFor, type MemberFixture } from '../support/project-fixtures';
import { productionCaller } from './support/gate';
import { callThroughGate, gatewayUrlOf } from './support/gate-proxy';
import { freePort, publishCustomService, type PublishedService } from './support/published-services';
import { revealed, startServicePod, type ServicePod } from './support/service-pod';

const ACCOUNTS = '/api/external-services/accounts';

const NOTES_MANIFEST = {
  sdk: 2,
  displayName: 'Fixture Notes',
  description: 'A pretend note tool each person connects with their own account.',
  mode: 'personal',
  projectForm: [
    { key: 'folder', type: 'text', label: 'Folder' },
    { key: 'board', type: 'select', label: 'Board', options: { call: 'boards' } },
  ],
  userForm: [{ key: 'apiToken', type: 'secret', label: 'Your API token', required: true }],
} as const;

const EVERYDAY = ['can_use_public_api', 'can_configure_project_external_services'];

type Person = Pick<MemberFixture, 'headers' | 'userId'>;

async function named(name: string, member: MemberFixture): Promise<MemberFixture> {
  await db.update(users).set({ displayName: name }).where(eq(users.id, member.userId));
  return { ...member, headers: { ...member.headers, 'x-forwarded-preferred-username': name } };
}

function reconnectMessage(why: string): string {
  return `Reconnect your Fixture Notes account: this Project uses Alice’s, ${why}.`;
}

function tokenOf(person: Person): string {
  return `${person.userId}-personal-token`;
}

describe("the owner's account reaches the service", () => {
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
  let optionsSeen: unknown[];

  beforeAll(async () => {
    await ensureExternalServiceBuilder();
    storageRoot = await mkdtemp(join(tmpdir(), 'owner-account-'));
    podPort = await freePort();
    harness = await createExternalServicesTestApp({
      builtInsDir: shippedBuiltInServicesDir(),
      env: { STORAGE_MOUNT_PATH: storageRoot },
      servicePodPort: podPort,
      serviceStartHoldMs: 1_500,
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
    optionsSeen = [];
    pod = await startServicePod({
      gatewayKey: service.key,
      gatewayUrl: gatewayUrlOf(backendUrl),
      port: podPort,
      manifest: NOTES_MANIFEST,
      recordsFile: join(storageRoot, service.directory, recordsFileInWorkspace),
      handlers: {
        options: {
          boards: (_draft, ctx: FormHandlerContext) => {
            optionsSeen.push(revealed(ctx.userConfiguration));
            return [{ value: 'b1', label: 'Roadmap' }];
          },
        },
      },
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

  function saveAccount(person: Person) {
    return app.inject({
      method: 'PUT',
      url: `${ACCOUNTS}/${service.id}/configuration`,
      headers: person.headers,
      payload: { values: { apiToken: tokenOf(person) } },
    });
  }

  async function connectAsAlice(): Promise<void> {
    expect((await saveAccount(alice)).statusCode).toBe(200);
    const res = await app.inject({
      method: 'PUT',
      url: `${servicePath()}/configuration`,
      headers: alice.headers,
      payload: { values: { folder: 'clients' } },
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  async function callFromProject(path = '/notes'): Promise<Response> {
    const key = await serviceKeyFor(app, admin.tenant, projectId);
    return callThroughGate(app, { credential: `Bearer ${key}`, slug: service.slug }, path);
  }

  function ownCalls(person: Person) {
    return app.inject({ method: 'GET', url: `${ACCOUNTS}/${service.id}/call-log`, headers: person.headers });
  }

  function chatBarEntry(person: Person) {
    return app
      .inject({
        method: 'GET',
        url: `/api/external-services/projects/${projectId}/environments/${projectId}/services`,
        headers: person.headers,
      })
      .then((res) => res.json<{ services: { id: string; reconnectRequired: boolean }[] }>())
      .then((list) => list.services.find((entry) => entry.id === service.id));
  }

  describe('a call from the Project', () => {
    beforeEach(connectAsAlice);

    it("hands the service its owner's User configuration, with the Caller identity unchanged", async () => {
      const res = await callFromProject();

      expect(res.status, await res.clone().text()).toBe(200);
      expect(pod?.received).toEqual([
        expect.objectContaining({
          path: '/notes',
          caller: expect.objectContaining({ kind: 'call', projectId, projectEnvironmentId: projectId }),
          projectConfiguration: { folder: 'clients' },
          userConfiguration: { apiToken: tokenOf(alice) },
        }),
      ]);
      expect(pod?.received[0]?.caller).not.toHaveProperty('user');
    });

    it("uses the owner's account from the Project's published environment too, where its App runs", async () => {
      const production = await productionCaller(app, {
        tenant: admin.tenant,
        projectId,
        projectTitle: 'Owner-only',
        projectEnvironmentId: projectId,
        key: '',
      });
      const connected = await app.inject({
        method: 'PUT',
        url: `/api/external-services/projects/${projectId}/environments/${production.projectEnvironmentId}/services/${service.id}/configuration`,
        headers: alice.headers,
        payload: { values: { folder: 'published' } },
      });
      expect(connected.statusCode, connected.body).toBe(200);

      const res = await callThroughGate(app, { credential: `Bearer ${production.key}`, slug: service.slug }, '/app');

      expect(res.status, await res.clone().text()).toBe(200);
      expect(pod?.received).toEqual([
        expect.objectContaining({
          path: '/app',
          caller: expect.objectContaining({ projectEnvironmentId: production.projectEnvironmentId }),
          projectConfiguration: { folder: 'published' },
          userConfiguration: { apiToken: tokenOf(alice) },
        }),
      ]);
    });

    it('records whose account was used, shown to the service manager and to the owner alone', async () => {
      expect((await callFromProject()).status).toBe(200);
      pod?.flushRecords();

      const managers = await app.inject({
        method: 'GET',
        url: `${TENANT_SERVICES}/${service.id}/call-log?copy=default`,
        headers: admin.headers,
      });
      const owners = await ownCalls(alice);
      const someoneElses = await ownCalls(bob);

      expect(managers.statusCode, managers.body).toBe(200);
      expect(managers.json().calls).toEqual([
        expect.objectContaining({ path: '/notes', owner: { userId: alice.userId, name: 'Alice' } }),
      ]);
      expect(owners.statusCode, owners.body).toBe(200);
      expect(owners.json().calls).toEqual([
        expect.objectContaining({ path: '/notes', projectId, owner: { userId: alice.userId, name: 'Alice' } }),
      ]);
      expect(someoneElses.statusCode, someoneElses.body).toBe(200);
      expect(someoneElses.json().calls).toEqual([]);
    });

    it('never shows the account’s values in a browser answer or the call’s own answer', async () => {
      const answer = await callFromProject();
      pod?.flushRecords();

      const seen = [
        await answer.text(),
        (await app.inject({ method: 'GET', url: servicePath(), headers: alice.headers })).body,
        (
          await app.inject({
            method: 'GET',
            url: `/api/external-services/projects/${projectId}/environments/${projectId}/services`,
            headers: alice.headers,
          })
        ).body,
        (await app.inject({ method: 'GET', url: `${ACCOUNTS}/${service.id}`, headers: alice.headers })).body,
        (await ownCalls(alice)).body,
        (await app.inject({ method: 'GET', url: `${servicePath()}/call-log`, headers: alice.headers })).body,
      ];

      for (const body of seen) expect(body).not.toContain(tokenOf(alice));
    });
  });

  describe('a withheld account', () => {
    beforeEach(connectAsAlice);

    it('is refused before service code when the owner leaves Allowed users, and the Project stays Owner-only', async () => {
      const allowed = await app.inject({
        method: 'PUT',
        url: `${TENANT_SERVICES}/${service.id}/allowed-users`,
        headers: admin.headers,
        payload: { selection: { mode: 'selected', userIds: [bob.userId] } },
      });
      expect(allowed.statusCode, allowed.body).toBe(200);

      const res = await callFromProject();
      const body = (await res.json()) as { message: string; link: string };

      expect(res.status).toBe(403);
      expect(body.message).toContain(reconnectMessage('and Alice is no longer allowed to use Fixture Notes'));
      expect(body.link).toContain(`/accounts?service=${service.id}`);
      expect(pod?.received).toEqual([]);
      const [row] = await db
        .select({ owner: projects.ownerOnlyUserId })
        .from(projects)
        .where(eq(projects.id, projectId));
      expect(row?.owner).toBe(alice.userId);
    });

    it('is refused when the owner leaves the Organization', async () => {
      await db
        .delete(userTenants)
        .where(and(eq(userTenants.userId, alice.userId), eq(userTenants.tenantId, admin.tenant.tenantId)));

      const res = await callFromProject();

      expect(res.status).toBe(403);
      expect(((await res.json()) as { message: string }).message).toContain(
        reconnectMessage('and Alice is no longer a member of this Organization')
      );
      expect(pod?.received).toEqual([]);
    });

    it('is refused when the owner removes it, and the chat bar says Reconnect required', async () => {
      const removed = await app.inject({
        method: 'DELETE',
        url: `${ACCOUNTS}/${service.id}/configuration`,
        headers: alice.headers,
      });
      expect(removed.statusCode, removed.body).toBe(200);

      const res = await callFromProject();

      expect(res.status).toBe(403);
      expect(((await res.json()) as { message: string }).message).toContain(reconnectMessage('which is not connected'));
      expect(await chatBarEntry(alice)).toMatchObject({ reconnectRequired: true });
    });

    it('is not Reconnect required while the account works', async () => {
      expect(await chatBarEntry(alice)).toMatchObject({ reconnectRequired: false });
    });
  });

  describe('a platform call naming a person', () => {
    beforeEach(connectAsAlice);

    async function fetchedFor(asking: { user: string; form?: 'projectForm' }) {
      const copy = await app.get(ServiceRegistry).byIdForTenant(admin.tenant.tenantId, service.id);
      if (!copy) throw new Error('The published service is not registered');
      return app
        .get(ConfigurationFetch)
        .forCopy(copy, { tenantId: admin.tenant.tenantId, projectEnvironmentId: projectId, ...asking });
    }

    it("reads the Project owner's account for anything but a Project-form call", async () => {
      expect((await saveAccount(bob)).statusCode).toBe(200);

      const hook = await fetchedFor({ user: bob.userId });
      const formCall = await fetchedFor({ user: bob.userId, form: 'projectForm' });

      expect(hook.owner).toMatchObject({ user: alice.userId });
      expect(formCall.owner).toMatchObject({ user: bob.userId });
    });
  });

  describe('a Project-form options call', () => {
    it("reads the editor's own User configuration", async () => {
      expect((await saveAccount(alice)).statusCode).toBe(200);

      const res = await app.inject({
        method: 'POST',
        url: `${servicePath()}/options/boards`,
        headers: alice.headers,
        payload: { values: {}, query: '' },
      });

      expect(res.statusCode, res.body).toBe(200);
      expect(res.body).not.toContain(tokenOf(alice));
      expect(optionsSeen).toEqual([{ apiToken: tokenOf(alice) }]);
    });
  });
});
