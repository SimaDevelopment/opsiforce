import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Module } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { pickerIncludes, type UserSelection } from '@opsiforce/external-service-sdk';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { externalServiceConfigs } from '../../db/schema';
import { ProjectExportController } from '../../src/export/project-export.controller';
import { ProjectExportService } from '../../src/export/project-export.service';
import { ProjectConfigurationStore } from '../../src/external-services/configuration/project-configuration.store';
import { shippedBuiltInServicesDir } from '../../src/external-services/registry/built-in-services';
import { FilesController } from '../../src/files/files.controller';
import { FilesService } from '../../src/files/files.service';
import { WorkspaceAccessService } from '../../src/files/workspace-access.service';
import { ProjectController } from '../../src/project/project.controller';
import { ProxyController } from '../../src/proxy/proxy.controller';
import { createExternalServicesTestApp, type ExternalServicesTestApp } from '../support/external-services-app';
import { ensureExternalServiceBuilder, TENANT_SERVICES } from '../support/custom-services';
import { tenantAdmin, type PersonFixture } from '../support/external-service-fixtures';
import {
  addMember,
  createProject,
  serviceKeyFor,
  stampProjectKind,
  type MemberFixture,
} from '../support/project-fixtures';
import { callThroughGate, gatewayUrlOf } from './support/gate-proxy';
import { productionCaller, saveProjectConfiguration, type GateCallerFixture } from './support/gate';
import {
  callableService,
  consumerIn,
  freePort,
  publishCustomService,
  saveCustomServiceConfiguration,
  type PublishedService,
} from './support/published-services';
import { startSdk2ServicePod, type Sdk2ServicePod } from './support/sdk2-service-pod';

const CONTROL_TOKEN = 'proxy-control-token-for-project-access-tests';
const PUBLIC_API = 'public-api';
const WRITE_REFUSAL = 'This Project writes to Deploys, which you may not write to.';

const DEPLOYS_MANIFEST = {
  sdk: 2,
  displayName: 'Fixture Deploys',
  description: 'A pretend deploy tool that lets only some people write.',
  serviceForm: [
    { key: 'apiToken', type: 'secret', label: 'API token', required: true },
    { key: 'canWrite', type: 'users', label: 'Can write' },
  ],
  projectForm: [
    {
      key: 'access',
      type: 'select',
      label: 'Access',
      options: [
        { value: 'read', label: 'Read' },
        { value: 'write', label: 'Write' },
      ],
    },
  ],
} as const;

type Behaviour = 'decide' | 'throw' | 'slow-throw' | 'sleep';

function blockedBody(reasons: unknown[]) {
  return { code: 'project-access-blocked', message: "You don't have access to this Project", reasons };
}

function accessOf(sidebar: { json(): unknown }, projectId: string): string | undefined {
  return (sidebar.json() as { id: string; access: string }[]).find((project) => project.id === projectId)?.access;
}

@Module({
  controllers: [ProjectController, FilesController, ProjectExportController, ProxyController],
  providers: [
    FilesService,
    WorkspaceAccessService,
    { provide: ProjectExportService, useValue: { getLatestJob: () => Promise.resolve(null) } },
  ],
})
class ProjectEntriesModule {}

describe('the Project access check', () => {
  let harness: ExternalServicesTestApp;
  let app: NestFastifyApplication;
  let backendUrl: string;
  let storageRoot: string;
  let podPort: number;
  let admin: PersonFixture;
  let writer: MemberFixture;
  let reader: MemberFixture;
  let service: PublishedService;
  let consumer: GateCallerFixture;
  let pod: Sdk2ServicePod | undefined;
  let behaviour: Behaviour;
  let asked: { user: string; environment: string | undefined }[];

  beforeAll(async () => {
    await ensureExternalServiceBuilder();
    storageRoot = await mkdtemp(join(tmpdir(), 'project-access-'));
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
    behaviour = 'decide';
    asked = [];
    admin = await tenantAdmin(app);
    const everyday = ['can_use_public_api', 'can_export_project'];
    writer = await addMember(app, admin.tenant, everyday);
    reader = await addMember(app, admin.tenant, everyday);
    service = await publishCustomService(app, admin, storageRoot, { slug: 'deploys', manifest: DEPLOYS_MANIFEST });
    const saved = await saveCustomServiceConfiguration(app, admin, service.id, {
      apiToken: 'deploys-token',
      canWrite: { mode: 'selected', userIds: [writer.userId] },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    consumer = await consumerIn(app, admin.tenant);
    pod = await startSdk2ServicePod({
      gatewayKey: service.key,
      gatewayUrl: gatewayUrlOf(backendUrl),
      port: podPort,
      manifest: DEPLOYS_MANIFEST,
      handlers: {
        canAccessProject: async (projectConfiguration, ctx) => {
          asked.push({ user: ctx.user, environment: ctx.caller.environment });
          if (behaviour === 'throw') throw new Error('the deploy tool is down');
          if (behaviour === 'slow-throw') {
            await new Promise((resolve) => setTimeout(resolve, 500));
            throw new Error('the deploy tool is down');
          }
          if (behaviour === 'sleep') await new Promise((resolve) => setTimeout(resolve, 6_000));
          const canWrite = ctx.serviceConfiguration.canWrite as UserSelection | undefined;
          return projectConfiguration.access !== 'write' || pickerIncludes(canWrite, ctx.user)
            ? ctx.allow()
            : ctx.notAllowed({ setting: 'access', message: WRITE_REFUSAL });
        },
      },
    });
  });

  afterEach(async () => {
    await pod?.close();
    pod = undefined;
  });

  async function connect(projectEnvironmentId: string, access: 'read' | 'write'): Promise<void> {
    const deploys = await callableService(app, admin.tenant.tenantId, 'deploys');
    await app.get(ProjectConfigurationStore).save(deploys, projectEnvironmentId, { access });
  }

  function open(person: { headers: Record<string, string> }, projectId = consumer.projectId) {
    return app.inject({ method: 'GET', url: `/api/projects/${projectId}`, headers: person.headers });
  }

  function sidebar(person: { headers: Record<string, string> }) {
    return app.inject({ method: 'GET', url: '/api/projects', headers: person.headers });
  }

  function restrictAllowedUsers(userIds: string[]) {
    return app.inject({
      method: 'PUT',
      url: `${TENANT_SERVICES}/${service.id}/allowed-users`,
      headers: admin.headers,
      payload: { selection: { mode: 'selected', userIds } },
    });
  }

  function ensureAgent(projectId: string, headers: Record<string, string>) {
    return app.inject({
      method: 'POST',
      url: `/api/internal/proxy/projects/${projectId}/ensure`,
      headers: { 'x-proxy-control-token': CONTROL_TOKEN, ...headers },
      payload: { surface: 'agent' },
    });
  }

  const notAllowed = () => ({
    serviceId: service.id,
    serviceName: 'Fixture Deploys',
    kind: 'not-allowed',
    message: WRITE_REFUSAL,
  });

  it('opens a Project whose services all allow the person', async () => {
    await connect(consumer.projectEnvironmentId, 'write');

    const res = await open(writer);

    expect(res.statusCode, res.body).toBe(200);
    expect(asked).toEqual([{ user: writer.userId, environment: 'dev' }]);
  });

  it('refuses someone outside Allowed users without asking the service', async () => {
    await connect(consumer.projectEnvironmentId, 'read');
    expect((await restrictAllowedUsers([writer.userId])).statusCode).toBe(200);

    const res = await open(reader);

    expect(res.statusCode, res.body).toBe(403);
    expect(res.json()).toMatchObject(
      blockedBody([
        {
          serviceId: service.id,
          serviceName: 'Fixture Deploys',
          kind: 'not-allowed-to-use',
          message: "You don't have access to Fixture Deploys.",
        },
      ])
    );
    expect(asked).toEqual([]);
  });

  it("blocks on canAccessProject's refusal in a second environment", async () => {
    const production = await productionCaller(app, consumer);
    await connect(consumer.projectEnvironmentId, 'read');
    await connect(production.projectEnvironmentId, 'write');

    const res = await open(reader);

    expect(res.statusCode, res.body).toBe(403);
    expect(res.json()).toMatchObject(blockedBody([notAllowed()]));
    expect(asked.map((question) => question.environment ?? '').toSorted((a, b) => a.localeCompare(b))).toEqual([
      'dev',
      'prod',
    ]);
  });

  it('judges by the Service configuration just saved, before its save hook clears what the service holds', async () => {
    await connect(consumer.projectEnvironmentId, 'write');
    expect((await open(writer)).statusCode).toBe(200);
    const callers = and(
      eq(externalServiceConfigs.externalServiceId, service.id),
      isNull(externalServiceConfigs.environment)
    );
    const [stored] = await db.select().from(externalServiceConfigs).where(callers);
    await db
      .update(externalServiceConfigs)
      .set({ values: { ...stored.values, canWrite: { mode: 'selected', userIds: [] } }, updatedAt: new Date() })
      .where(callers);

    const res = await open(writer);

    expect(res.statusCode, res.body).toBe(403);
    expect(res.json()).toMatchObject(blockedBody([notAllowed()]));
  });

  it('blocks an Organization admin too', async () => {
    await connect(consumer.projectEnvironmentId, 'write');

    const res = await open(admin);

    expect(res.statusCode, res.body).toBe(403);
    expect(res.json()).toMatchObject(blockedBody([notAllowed()]));
  });

  it('reads a thrown handler as unavailable and asks again next time', async () => {
    await connect(consumer.projectEnvironmentId, 'read');
    behaviour = 'throw';

    const first = await open(writer);
    const second = await open(writer);

    expect(first.statusCode, first.body).toBe(403);
    expect(first.json()).toMatchObject(
      blockedBody([
        {
          serviceId: service.id,
          serviceName: 'Fixture Deploys',
          kind: 'unavailable',
          message: "We couldn't check your access to Fixture Deploys.",
        },
      ])
    );
    expect(second.statusCode).toBe(403);
    expect(asked).toHaveLength(2);
  });

  it('asks a failing service once for requests that open the Project at the same time', async () => {
    await connect(consumer.projectEnvironmentId, 'read');
    behaviour = 'slow-throw';

    const answers = await Promise.all([open(writer), open(writer), open(writer)]);

    expect(answers.map((answer) => answer.statusCode)).toEqual([403, 403, 403]);
    expect(asked).toHaveLength(1);
  });

  it('reads an answer from a running version other than the published one as unavailable', async () => {
    await connect(consumer.projectEnvironmentId, 'write');
    await pod?.close();
    pod = await startSdk2ServicePod({
      gatewayKey: service.key,
      gatewayUrl: gatewayUrlOf(backendUrl),
      port: podPort,
      manifest: { ...DEPLOYS_MANIFEST, description: 'An older version that lets everyone write.' },
      handlers: { canAccessProject: (_projectConfiguration, ctx) => ctx.allow() },
    });

    const res = await open(reader);

    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().reasons).toEqual([expect.objectContaining({ kind: 'unavailable' })]);
  });

  it('reads a handler slower than 5 s as unavailable', async () => {
    await connect(consumer.projectEnvironmentId, 'read');
    behaviour = 'sleep';

    const res = await open(writer);

    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().reasons).toEqual([expect.objectContaining({ kind: 'unavailable' })]);
  });

  it('remembers an answer until the Project configuration changes', async () => {
    await connect(consumer.projectEnvironmentId, 'write');

    expect((await open(writer)).statusCode).toBe(200);
    expect((await open(writer)).statusCode).toBe(200);
    expect(asked).toHaveLength(1);

    await connect(consumer.projectEnvironmentId, 'read');
    expect((await open(writer)).statusCode).toBe(200);
    expect(asked).toHaveLength(2);
  });

  it('greys the Project in the sidebar from Allowed users and remembered refusals only', async () => {
    const other = await consumerIn(app, admin.tenant);
    await connect(consumer.projectEnvironmentId, 'write');
    await connect(other.projectEnvironmentId, 'write');

    const before = await sidebar(reader);
    expect(asked).toEqual([]);
    await open(reader);
    const after = await sidebar(reader);

    expect(accessOf(before, consumer.projectId)).toBe('unknown');
    expect(accessOf(after, consumer.projectId)).toBe('blocked');
    expect(accessOf(after, other.projectId)).toBe('unknown');

    await restrictAllowedUsers([writer.userId]);
    expect(accessOf(await sidebar(reader), other.projectId)).toBe('blocked');
  });

  it("refuses the Project's files and its export", async () => {
    await connect(consumer.projectEnvironmentId, 'write');

    const files = await app.inject({
      method: 'GET',
      url: `/api/projects/${consumer.projectId}/files`,
      headers: reader.headers,
    });
    const exported = await app.inject({
      method: 'GET',
      url: `/api/projects/${consumer.projectId}/export/job`,
      headers: reader.headers,
    });

    expect(files.statusCode, files.body).toBe(403);
    expect(files.json()).toMatchObject({ code: 'project-access-blocked' });
    expect(exported.statusCode, exported.body).toBe(403);
    expect(exported.json()).toMatchObject({ code: 'project-access-blocked' });
  });

  it("refuses the agent surface to a person, and to a pod whose Project's creator is blocked", async () => {
    const calling = await createProject(app, admin.tenant, { createdBy: reader.userId });
    await saveProjectConfiguration(app, PUBLIC_API, calling, { driveCreatedProjects: true });
    const child = await createProject(app, admin.tenant, { createdBy: reader.userId, createdByProjectId: calling });
    await connect(child, 'write');

    const person = await ensureAgent(child, reader.headers);
    const agent = await ensureAgent(child, {
      authorization: `Bearer ${await serviceKeyFor(app, admin.tenant, calling)}`,
    });

    expect(person.statusCode, person.body).toBe(403);
    expect(person.json()).toMatchObject({ code: 'project-access-blocked' });
    expect(agent.statusCode, agent.body).toBe(403);
    expect(agent.json()).toMatchObject({ code: 'project-access-blocked' });
  });

  it("refuses a Public API Agent Caller a Project its creator can't open", async () => {
    const calling = await createProject(app, admin.tenant, { createdBy: reader.userId });
    await saveProjectConfiguration(app, PUBLIC_API, calling, {});
    const child = await createProject(app, admin.tenant, { createdBy: reader.userId, createdByProjectId: calling });
    await connect(child, 'write');

    const res = await callThroughGate(
      app,
      { credential: `Bearer ${await serviceKeyFor(app, admin.tenant, calling)}`, slug: PUBLIC_API },
      `/api/v1/projects/${child}`
    );

    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe(`You don't have access to this Project. Fixture Deploys: ${WRITE_REFUSAL}`);
  });

  it("leaves the service's Builder chat and its Test Project to the service's managers", async () => {
    const testProject = await createProject(app, admin.tenant, {
      createdBy: admin.userId,
      createdByProjectId: service.builderChatId,
    });
    await stampProjectKind(testProject, 'test');
    await connect(service.projectEnvironmentId, 'write');
    await connect(testProject, 'write');

    const chat = await open(admin, service.builderChatId);
    const test = await open(admin, testProject);

    expect(chat.statusCode, chat.body).toBe(200);
    expect(test.statusCode, test.body).toBe(200);
    expect(asked).toEqual([]);
  });
});
