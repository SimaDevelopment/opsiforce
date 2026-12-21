import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { projects, users } from '../../db/schema';
import { configuration } from '../../src/config/configuration';
import { PublicApiSettings } from '../../src/external-services/configuration/public-api-settings';
import { PodService } from '../../src/pod/pod.service';
import { ProjectEnvironmentService } from '../../src/project-environment/project-environment.service';
import { ProjectStatus } from '../../src/project/project.types';
import { ProxyController } from '../../src/proxy/proxy.controller';
import { DomainTestModule } from '../support/domain-module';
import { EveryServiceAvailableModule } from '../support/every-service-available';
import { startFakePod, type FakePod } from '../support/fake-pod';
import type { FakePodService } from '../support/infra-fakes';
import {
  addMember,
  createProject,
  createTenant,
  type MemberFixture,
  type TenantFixture,
} from '../support/project-fixtures';
import { PublicApiConfigurationDoubleModule } from '../support/public-api-configuration-double';
import { proxyHeaders } from '../support/proxy-identity';
import { waitFor } from '../support/wait-for';

const CONTROL_TOKEN = 'proxy-control-token-for-owner-only-app-tests';
const APPS = 'apps.owner-only.test';
const PREVIEW = `preview.${APPS}`;

@Module({
  controllers: [ProxyController],
  providers: [{ provide: PublicApiSettings, useValue: { of: () => Promise.resolve(null) } }],
})
class ProxyTestModule {}

let pod: FakePod;
let app: NestFastifyApplication;
let pods: FakePodService;
let environments: ProjectEnvironmentService;

beforeAll(async () => {
  pod = await startFakePod();
  process.env.AGENT_PORT = String(pod.port);
  process.env.PROXY_CONTROL_TOKEN = CONTROL_TOKEN;
  process.env.APPS_HOSTNAME = APPS;
  process.env.PREVIEW_APPS_HOSTNAME = PREVIEW;

  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, load: [configuration], ignoreEnvFile: true }),
      DomainTestModule,
      EveryServiceAvailableModule,
      PublicApiConfigurationDoubleModule,
      ProxyTestModule,
    ],
  }).compile();

  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  app.setGlobalPrefix('api');
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  pods = app.get<PodService, FakePodService>(PodService);
  environments = app.get(ProjectEnvironmentService);
});

afterAll(async () => {
  await app.close();
  await pod.stop().catch(() => undefined);
});

function ensureApp(host: string, headers: Record<string, string> = {}) {
  return app.inject({
    method: 'POST',
    url: '/api/internal/proxy/apps/ensure',
    headers: { 'x-proxy-control-token': CONTROL_TOKEN, ...headers },
    payload: { host },
  });
}

function ensureAppByEnvironment(environmentId: string, headers: Record<string, string> = {}) {
  return ensureSurface(environmentId, 'app', headers);
}

function ensureSurface(environmentId: string, surface: string, headers: Record<string, string> = {}) {
  return app.inject({
    method: 'POST',
    url: `/api/internal/proxy/projects/${environmentId}/ensure`,
    headers: { 'x-proxy-control-token': CONTROL_TOKEN, ...headers },
    payload: { surface },
  });
}

async function runningProjectIn(tenant: TenantFixture, createdBy: string): Promise<string> {
  const projectId = await createProject(app, tenant, { createdBy });
  const podName = pods.assignedPodName(projectId);
  await waitFor(() => pods.callsTo('waitForReady').some((call) => call.args.podName === podName));
  pods.markPodReady(podName, '127.0.0.1');
  await waitFor(async () => (await environments.findByIdOrNull(projectId))?.status === ProjectStatus.Active);
  return projectId;
}

async function setOwnerOnly(projectId: string, ownerId: string | null): Promise<void> {
  await db.update(projects).set({ ownerOnlyUserId: ownerId }).where(eq(projects.id, projectId));
}

interface OwnerOnlyApp {
  tenant: TenantFixture;
  owner: MemberFixture;
  teammate: MemberFixture;
  admin: MemberFixture;
  projectId: string;
  appHost: string;
  previewHost: string;
}

async function ownerOnlyApp(): Promise<OwnerOnlyApp> {
  const tenant = await createTenant(app);
  const owner = await addMember(app, tenant);
  await db.update(users).set({ displayName: 'Bob' }).where(eq(users.id, owner.userId));
  const teammate = await addMember(app, tenant);
  const admin = await addMember(app, tenant, ['can_manage_project_auth_settings', 'can_delete_project']);
  const projectId = await runningProjectIn(tenant, owner.userId);
  await setOwnerOnly(projectId, owner.userId);
  return {
    tenant,
    owner,
    teammate,
    admin,
    projectId,
    appHost: `${projectId}-dev.${APPS}`,
    previewHost: `${projectId}.${PREVIEW}`,
  };
}

function expectOwnerOnlyRefusal(res: Awaited<ReturnType<typeof ensureApp>>): void {
  expect(res.statusCode, res.body).toBe(403);
  expect(res.json()).toMatchObject({
    code: 'project-access-blocked',
    reasons: [{ kind: 'owner-only', ownerName: 'Bob' }],
  });
}

describe("an Owner-only Project's App", () => {
  it('opens in the preview for its owner signed in to the platform', async () => {
    const { owner, previewHost, projectId } = await ownerOnlyApp();

    const res = await ensureApp(previewHost, owner.headers);

    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ action: 'serve', environmentId: projectId, state: 'ready' });
  });

  it('refuses a teammate and an Organization admin holding the preview link', async () => {
    const { teammate, admin, previewHost } = await ownerOnlyApp();

    expectOwnerOnlyRefusal(await ensureApp(previewHost, teammate.headers));
    expectOwnerOnlyRefusal(await ensureApp(previewHost, admin.headers));
  });

  it('refuses a preview visitor who is not signed in', async () => {
    const { previewHost } = await ownerOnlyApp();

    expectOwnerOnlyRefusal(await ensureApp(previewHost));
  });

  it("refuses the owner's identity from a member of another Organization", async () => {
    const { owner, previewHost } = await ownerOnlyApp();
    const elsewhere = await createTenant(app);
    const outside = proxyHeaders({ userId: owner.keycloakId, tenants: [elsewhere.name] });

    expectOwnerOnlyRefusal(await ensureApp(previewHost, outside));
  });

  it('refuses everyone on the App address, where nothing proves who the visitor is, whatever its App Auth says', async () => {
    const { owner, teammate, appHost, projectId } = await ownerOnlyApp();
    await environments.patch(projectId, { authMode: 'public' });

    expectOwnerOnlyRefusal(await ensureApp(appHost));
    expectOwnerOnlyRefusal(await ensureApp(appHost, teammate.headers));
    const asOwner = await ensureApp(appHost, owner.headers);
    expectOwnerOnlyRefusal(asOwner);
    expect(asOwner.json().reasons[0].message).toBe(
      "Only Bob can open this App, from its Project's preview in Opsiforce. It uses their personal accounts."
    );
  });

  it('refuses the per-environment App ensure older proxies call, which cannot tell the preview from the App address', async () => {
    const { owner, projectId } = await ownerOnlyApp();

    expectOwnerOnlyRefusal(await ensureAppByEnvironment(projectId, owner.headers));
  });

  it('opens Code and DB for its owner only', async () => {
    const { owner, teammate, admin, projectId } = await ownerOnlyApp();

    for (const surface of ['vscode', 'db']) {
      expectOwnerOnlyRefusal(await ensureSurface(projectId, surface, teammate.headers));
      expectOwnerOnlyRefusal(await ensureSurface(projectId, surface, admin.headers));
      expectOwnerOnlyRefusal(await ensureSurface(projectId, surface));
    }
    for (const surface of ['vscode', 'db']) {
      expect((await ensureSurface(projectId, surface, owner.headers)).statusCode).toBe(201);
    }
  });

  it('answers the App address under its App Auth again once the Project is available again', async () => {
    const { teammate, appHost, previewHost, projectId } = await ownerOnlyApp();
    await environments.patch(projectId, { authMode: 'manual' });
    await setOwnerOnly(projectId, null);

    const [address, preview] = [await ensureApp(appHost), await ensureApp(previewHost, teammate.headers)];

    expect(address.statusCode, address.body).toBe(201);
    expect(address.json()).toMatchObject({ action: 'serve', protected: true, state: 'ready' });
    expect(preview.statusCode, preview.body).toBe(201);
    expect((await ensureAppByEnvironment(projectId)).statusCode).toBe(201);
  });
});
