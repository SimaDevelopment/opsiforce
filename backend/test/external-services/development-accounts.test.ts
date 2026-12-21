import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Module } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FormHandlerContext } from '@opsiforce/external-service-sdk';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { projects, users } from '../../db/schema';
import { ProjectController } from '../../src/project/project.controller';
import { TENANT_NAME_HEADER } from '../../src/tenant/tenant.decorator';
import { createExternalServicesTestApp, type ExternalServicesTestApp } from '../support/external-services-app';
import { ensureExternalServiceBuilder, TENANT_SERVICES } from '../support/custom-services';
import { tenantAdmin, type PersonFixture } from '../support/external-service-fixtures';
import { addMember, createProject, serviceKeyFor, type MemberFixture } from '../support/project-fixtures';
import { startFakeOAuthProvider, type FakeOAuthProvider } from './support/fake-oauth-provider';
import { callThroughGate, gatewayUrlOf } from './support/gate-proxy';
import { freePort, publishCustomService, type PublishedService } from './support/published-services';
import { revealed, startServicePod, type PodHandlers, type ServicePod } from './support/service-pod';
import {
  builderLane,
  createTestProject,
  runningDevelopment,
  saveDevelopmentConfiguration,
  saveTestProjectConfiguration,
  type BuilderDevelopment,
  type CreatedTestProject,
} from './support/test-lane';

const PUBLIC_URL = 'https://opsiforce.example-org.test';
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

const MANAGER = ['can_manage_tenant_external_services', 'can_configure_project_external_services'];

type Person = Pick<MemberFixture, 'headers' | 'userId'>;

@Module({ controllers: [ProjectController] })
class ProjectPagesModule {}

async function named(name: string, member: MemberFixture): Promise<MemberFixture> {
  await db.update(users).set({ displayName: name }).where(eq(users.id, member.userId));
  return { ...member, headers: { ...member.headers, 'x-forwarded-preferred-username': name } };
}

function developmentTokenOf(person: Person): string {
  return `${person.userId}-development-token`;
}

describe("testing a Personal service in Development's Test Project", () => {
  let harness: ExternalServicesTestApp;
  let app: NestFastifyApplication;
  let gatewayUrl: string;
  let storageRoot: string;
  let podPort: number;
  let admin: PersonFixture;
  let alice: MemberFixture;
  let carol: MemberFixture;
  let pod: ServicePod | undefined;

  beforeAll(async () => {
    await ensureExternalServiceBuilder();
    storageRoot = await mkdtemp(join(tmpdir(), 'development-accounts-'));
    podPort = await freePort();
    harness = await createExternalServicesTestApp({
      env: { STORAGE_MOUNT_PATH: storageRoot },
      config: { opsiforcePublicUrl: PUBLIC_URL },
      servicePodPort: podPort,
      serviceStartHoldMs: 1_500,
      extraModules: [ProjectPagesModule],
    });
    app = harness.app;
    gatewayUrl = gatewayUrlOf(await harness.listen());
  });

  afterAll(async () => {
    await harness.close();
    await rm(storageRoot, { recursive: true, force: true });
  });

  beforeEach(async () => {
    admin = await tenantAdmin(app);
    alice = await named('Alice', await addMember(app, admin.tenant, MANAGER));
    carol = await named('Carol', await addMember(app, admin.tenant, MANAGER));
  });

  afterEach(async () => {
    await pod?.close();
    pod = undefined;
  });

  async function freshPod(key: string, manifest: unknown, handlers?: PodHandlers): Promise<ServicePod> {
    await pod?.close();
    pod = await startServicePod({ gatewayKey: key, gatewayUrl, port: podPort, manifest, handlers });
    return pod;
  }

  function developmentAccount(
    person: Person,
    serviceId: string,
    request: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; path?: string; payload?: unknown } = {}
  ) {
    return app.inject({
      method: request.method ?? 'GET',
      url: `${TENANT_SERVICES}/${serviceId}/development/account${request.path ?? ''}`,
      headers: person.headers,
      ...(request.payload === undefined ? {} : { payload: request.payload as object }),
    });
  }

  describe('with an API key', () => {
    let service: PublishedService;
    let development: BuilderDevelopment;
    let testProject: CreatedTestProject;

    beforeEach(async () => {
      service = await publishCustomService(app, admin, storageRoot, {
        slug: `notes-${crypto.randomUUID().slice(0, 6)}`,
        name: 'Notes',
        manifest: NOTES_MANIFEST,
        mode: 'personal',
      });
      development = await runningDevelopment(app, storageRoot, service.builderChatId, NOTES_MANIFEST);
      testProject = await createTestProject(app, development.key);
      const configured = await saveTestProjectConfiguration(app, development.key, { folder: 'tests' });
      expect(configured.statusCode, configured.body).toBe(200);
    });

    function saveDevelopmentAccount(person: Person) {
      return developmentAccount(person, service.id, {
        method: 'PUT',
        path: '/configuration',
        payload: { values: { apiToken: developmentTokenOf(person) } },
      });
    }

    function callFromTestProject() {
      return callThroughGate(app, { credential: `Bearer ${testProject.key}`, slug: service.slug }, '/notes');
    }

    function chatBarPath(): string {
      return `/api/external-services/projects/${testProject.id}/environments/${testProject.projectEnvironmentId}/services/${service.id}`;
    }

    it("is each service manager's own, names who the Test Project tests with, and stays off Your accounts", async () => {
      const saved = await saveDevelopmentAccount(alice);
      expect(saved.statusCode, saved.body).toBe(200);

      const alices = await developmentAccount(alice, service.id);
      const carols = await developmentAccount(carol, service.id);
      const yourAccount = await app.inject({ method: 'GET', url: `${ACCOUNTS}/${service.id}`, headers: alice.headers });

      expect(alices.json()).toMatchObject({
        status: 'connected',
        userConfiguration: { values: { apiToken: { stored: true } }, missing: [] },
        tester: { userId: alice.userId, name: 'Alice' },
      });
      expect(carols.json()).toMatchObject({
        status: 'not-connected',
        userConfiguration: { values: {} },
        tester: { userId: alice.userId, name: 'Alice' },
      });
      expect(yourAccount.json()).toMatchObject({ status: 'not-connected' });
      for (const body of [saved.body, alices.body, carols.body]) {
        expect(body).not.toContain(developmentTokenOf(alice));
      }
    });

    it('tells the Builder the service is Personal and whose account the Test Project tests with', async () => {
      const before = (await builderLane(app, development.key, {})).json();
      expect((await saveDevelopmentAccount(alice)).statusCode).toBe(200);
      const after = (await builderLane(app, development.key, {})).json();

      expect(before).toMatchObject({ service: { mode: 'personal' }, development: { tester: null } });
      expect(after).toMatchObject({ development: { tester: { name: 'Alice' } } });
    });

    it("hands Development the tester's account on the Test Project's calls", async () => {
      expect((await saveDevelopmentAccount(alice)).statusCode).toBe(200);
      const running = await freshPod(development.key, NOTES_MANIFEST);

      const res = await callFromTestProject();

      expect(res.status, await res.clone().text()).toBe(200);
      expect(running.received).toEqual([
        expect.objectContaining({
          caller: expect.objectContaining({ kind: 'call', projectEnvironmentId: testProject.projectEnvironmentId }),
          projectConfiguration: { folder: 'tests' },
          userConfiguration: { apiToken: developmentTokenOf(alice) },
        }),
      ]);
      expect(running.received[0]?.caller).not.toHaveProperty('user');
    });

    it('tests with whoever saved theirs last, or chose to test with theirs', async () => {
      expect((await saveDevelopmentAccount(alice)).statusCode).toBe(200);
      expect((await saveDevelopmentAccount(carol)).statusCode).toBe(200);
      const carolsTurn = await freshPod(development.key, NOTES_MANIFEST);
      expect((await callFromTestProject()).status).toBe(200);

      const chosen = await developmentAccount(alice, service.id, { method: 'POST', path: '/tester' });
      expect(chosen.statusCode, chosen.body).toBe(200);
      expect(chosen.json()).toMatchObject({ tester: { userId: alice.userId } });
      const alicesTurn = await freshPod(development.key, NOTES_MANIFEST);
      expect((await callFromTestProject()).status).toBe(200);

      expect(carolsTurn.received[0]?.userConfiguration).toEqual({ apiToken: developmentTokenOf(carol) });
      expect(alicesTurn.received[0]?.userConfiguration).toEqual({ apiToken: developmentTokenOf(alice) });
    });

    it('refuses the call before service code while no one tests with their account, pointing to the Builder', async () => {
      const running = await freshPod(development.key, NOTES_MANIFEST);

      const res = await callFromTestProject();
      const body = (await res.json()) as { message: string; link: string };

      expect(res.status).toBe(403);
      expect(body.message).toContain('this Project has no owner whose account it can use');
      expect(body.link).toBe(
        `${PUBLIC_URL}/store/external-services/${service.id}/builder?configure=development&tenant=${admin.tenant.name}`
      );
      expect(running.received).toEqual([]);
    });

    it('keeps Development accounts and Your accounts apart, both ways', async () => {
      const yours = await app.inject({
        method: 'PUT',
        url: `${ACCOUNTS}/${service.id}/configuration`,
        headers: alice.headers,
        payload: { values: { apiToken: 'alice-everyday-token' } },
      });
      expect(yours.statusCode, yours.body).toBe(200);
      expect((await developmentAccount(alice, service.id, { method: 'POST', path: '/tester' })).statusCode).toBe(200);
      const developmentPod = await freshPod(development.key, NOTES_MANIFEST);
      const untested = await callFromTestProject();
      expect(untested.status).toBe(403);
      expect(developmentPod.received).toEqual([]);

      expect((await saveDevelopmentAccount(alice)).statusCode).toBe(200);
      const defaultPod = await freshPod(service.key, NOTES_MANIFEST);
      const projectId = await createProject(app, admin.tenant, { createdBy: alice.userId });
      const connected = await app.inject({
        method: 'PUT',
        url: `/api/external-services/projects/${projectId}/environments/${projectId}/services/${service.id}/configuration`,
        headers: alice.headers,
        payload: { values: { folder: 'clients' } },
      });
      expect(connected.statusCode, connected.body).toBe(200);
      const key = await serviceKeyFor(app, admin.tenant, projectId);
      expect((await callThroughGate(app, { credential: `Bearer ${key}`, slug: service.slug }, '/notes')).status).toBe(
        200
      );

      expect(defaultPod.received[0]?.userConfiguration).toEqual({ apiToken: 'alice-everyday-token' });
    });

    it("lets the Builder's form calls on the Test Project read the tester's account", async () => {
      expect((await saveDevelopmentAccount(alice)).statusCode).toBe(200);
      const seen: unknown[] = [];
      await freshPod(development.key, NOTES_MANIFEST, {
        options: {
          boards: (_draft, ctx: FormHandlerContext) => {
            seen.push(revealed(ctx.userConfiguration));
            return [{ value: 'b1', label: 'Roadmap' }];
          },
        },
      });

      const res = await builderLane(app, development.key, {
        method: 'POST',
        path: '/probe/options/boards',
        payload: { values: {}, query: '' },
      });

      expect(res.statusCode, res.body).toBe(200);
      expect(seen).toEqual([{ apiToken: developmentTokenOf(alice) }]);
    });

    it('needs the saver’s Development account to connect it in the Test Project, which stays open to every manager', async () => {
      await freshPod(development.key, NOTES_MANIFEST);
      const refused = await app.inject({
        method: 'PUT',
        url: `${chatBarPath()}/configuration`,
        headers: carol.headers,
        payload: { values: { folder: 'carol' } },
      });
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json()).toMatchObject({
        code: 'user-configuration-required',
        accountsLink: `/store/external-services/${service.id}/builder?configure=development`,
      });

      expect((await saveDevelopmentAccount(alice)).statusCode).toBe(200);
      const connected = await app.inject({
        method: 'PUT',
        url: `${chatBarPath()}/configuration`,
        headers: alice.headers,
        payload: { values: { folder: 'alice' } },
      });
      expect(connected.statusCode, connected.body).toBe(200);

      const [row] = await db
        .select({ owner: projects.ownerOnlyUserId })
        .from(projects)
        .where(eq(projects.id, testProject.id));
      expect(row?.owner).toBeNull();
      const opened = await app.inject({
        method: 'GET',
        url: `/api/projects/${testProject.id}`,
        headers: carol.headers,
      });
      expect(opened.statusCode, opened.body).toBe(200);
    });

    it('belongs only to those who manage the service', async () => {
      const member = await addMember(app, admin.tenant, ['can_configure_project_external_services']);

      expect((await saveDevelopmentAccount(member)).statusCode).toBe(403);
    });
  });

  describe('with an account to connect', () => {
    const DEVELOPMENT_CLIENT = { clientId: 'journal-development', clientSecret: 'journal-development-secret' };

    const JOURNAL_MANIFEST = {
      sdk: 2,
      displayName: 'Fixture Journal',
      description: 'A pretend journal each person signs in to.',
      mode: 'personal',
      serviceForm: [
        { key: 'authorizeUrl', type: 'text', label: 'Authorize URL', required: true },
        { key: 'tokenUrl', type: 'text', label: 'Token URL', required: true },
        { key: 'clientId', type: 'text', label: 'Client ID', required: true },
        { key: 'clientSecret', type: 'secret', label: 'Client secret', required: true },
        {
          key: 'organizationAccount',
          type: 'oauth',
          label: 'Organization journal account',
          authorizeUrl: 'authorizeUrl',
          tokenUrl: 'tokenUrl',
          clientId: 'clientId',
          clientSecret: 'clientSecret',
          scopes: ['journal.read'],
          accountLabel: { pointer: '/user/email' },
        },
      ],
      userForm: [
        {
          key: 'account',
          type: 'oauth',
          label: 'Journal account',
          required: true,
          authorizeUrl: 'authorizeUrl',
          tokenUrl: 'tokenUrl',
          clientId: 'clientId',
          clientSecret: 'clientSecret',
          scopes: ['journal.read'],
          accountLabel: { pointer: '/user/email' },
        },
      ],
    } as const;

    let provider: FakeOAuthProvider;
    let service: PublishedService;
    let development: BuilderDevelopment;
    let testProject: CreatedTestProject;

    beforeAll(async () => {
      provider = await startFakeOAuthProvider(DEVELOPMENT_CLIENT);
    });

    afterAll(async () => {
      await provider.close();
    });

    beforeEach(async () => {
      service = await publishCustomService(app, admin, storageRoot, {
        slug: `journal-${crypto.randomUUID().slice(0, 6)}`,
        name: 'Journal',
        manifest: JOURNAL_MANIFEST,
        mode: 'personal',
      });
      development = await runningDevelopment(app, storageRoot, service.builderChatId, JOURNAL_MANIFEST);
      const client = await saveDevelopmentConfiguration(app, admin, service.id, {
        authorizeUrl: provider.authorizeUrl,
        tokenUrl: provider.tokenUrl,
        ...DEVELOPMENT_CLIENT,
      });
      expect(client.statusCode, client.body).toBe(200);
      testProject = await createTestProject(app, development.key);
      provider.signInAs('alice@example-org.com');
    });

    async function returnedFromProvider(person: Person, authorizeUrl: URL) {
      const atProvider = await fetch(authorizeUrl, { redirect: 'manual' });
      const back = new URL(atProvider.headers.get('location') ?? '');
      const { [TENANT_NAME_HEADER]: _chosenInTheApp, ...browserHeaders } = person.headers;
      return app.inject({ method: 'GET', url: `${back.pathname}${back.search}`, headers: browserHeaders });
    }

    it("signs in against Development's own client, makes the person the tester and reaches Development", async () => {
      const start = await developmentAccount(alice, service.id, { method: 'POST', path: '/oauth/account/start' });
      expect(start.statusCode, start.body).toBe(200);
      const authorizeUrl = new URL(start.json<{ authorizeUrl: string }>().authorizeUrl);
      expect(authorizeUrl.searchParams.get('client_id')).toBe(DEVELOPMENT_CLIENT.clientId);

      const returned = await returnedFromProvider(alice, authorizeUrl);

      expect(returned.statusCode, returned.body).toBe(302);
      expect(returned.headers.location).toBe(
        `/store/external-services/${service.id}/builder?configure=development&oauth=connected&oauthField=account`
      );
      expect((await developmentAccount(alice, service.id)).json()).toMatchObject({
        status: 'connected',
        accountLabel: 'alice@example-org.com',
        tester: { userId: alice.userId },
      });
      const running = await freshPod(development.key, JOURNAL_MANIFEST);
      const res = await callThroughGate(app, { credential: `Bearer ${testProject.key}`, slug: service.slug }, '/');
      expect(res.status, await res.clone().text()).toBe(200);
      expect(running.received[0]?.userConfiguration).toMatchObject({
        account: { accessToken: provider.issuedAccessTokens().at(-1), accountLabel: 'alice@example-org.com' },
      });
    });

    it("shows the Builder which account Development's Service configuration signed in as", async () => {
      provider.signInAs('ops@example-org.com');
      const start = await app.inject({
        method: 'POST',
        url: `${TENANT_SERVICES}/${service.id}/development/configuration/oauth/organizationAccount/start`,
        headers: admin.headers,
        payload: {},
      });
      expect(start.statusCode, start.body).toBe(200);
      expect(
        (await returnedFromProvider(admin, new URL(start.json<{ authorizeUrl: string }>().authorizeUrl))).statusCode
      ).toBe(302);

      const lane = await builderLane(app, development.key, {});

      expect(lane.json()).toMatchObject({
        development: {
          serviceConfiguration: {
            values: { organizationAccount: { connected: true, accountLabel: 'ops@example-org.com' } },
          },
        },
      });
    });
  });
});
