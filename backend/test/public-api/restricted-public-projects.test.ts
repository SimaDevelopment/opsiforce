import { Global, Module } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { callerIdentityHeader } from '@opsiforce/external-service-sdk/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  PublicApiSettings,
  type PublicApiSettingValues,
} from '../../src/external-services/configuration/public-api-settings';
import { PodService } from '../../src/pod/pod.service';
import { AgentStatusStreamController } from '../../src/project/agent-status-stream.controller';
import { ProjectController } from '../../src/project/project.controller';
import { ProjectStatus } from '../../src/project/project.types';
import { ProjectEnvironmentService } from '../../src/project-environment/project-environment.service';
import { ProxyController } from '../../src/proxy/proxy.controller';
import { ScheduleAdminController } from '../../src/schedule/schedule.controller.admin';
import { ScheduleService } from '../../src/schedule/schedule.service';
import { SCHEDULE_QUEUE_NAME } from '../../src/schedule/schedule.types';
import { WorkspaceController } from '../../src/workspace/workspace.controller';
import { WorkspaceService } from '../../src/workspace/workspace.service';
import { openAgentStatusStream } from '../support/agent-status-stream';
import { startFakePod, type FakePod } from '../support/fake-pod';
import type { FakePodService } from '../support/infra-fakes';
import {
  addMember,
  callerIdentityFor,
  createProject,
  createSharedWorkspace,
  createTenant,
  type MemberFixture,
  type ProjectFixtureOptions,
  type TenantFixture,
} from '../support/project-fixtures';
import { proxyHeaders } from '../support/proxy-identity';
import { FakeScheduleQueue } from '../support/schedule-seam';
import { waitFor } from '../support/wait-for';
import { createPublicApiTestApp, type PublicApiTestApp } from './support/app';

const RESTRICTION = 'restrict_public_to_own_projects';
const CONTROL_TOKEN = 'proxy-control-token-for-tests';

@Global()
@Module({
  controllers: [
    ProjectController,
    AgentStatusStreamController,
    ProxyController,
    ScheduleAdminController,
    WorkspaceController,
  ],
  providers: [{ provide: getQueueToken(SCHEDULE_QUEUE_NAME), useValue: new FakeScheduleQueue() }],
  exports: [getQueueToken(SCHEDULE_QUEUE_NAME)],
})
class MemberRoutes {}

function sorted(ids: string[]): string[] {
  return ids.toSorted();
}

describe('a member restricted to their own Public Projects', () => {
  let pod: FakePod;
  let harness: PublicApiTestApp;
  let app: NestFastifyApplication;
  let baseUrl: string;
  let tenant: TenantFixture;
  let restricted: MemberFixture;
  let ordinary: MemberFixture;
  let ownPublic: string;
  let otherPublic: string;
  let creatorless: string;
  let sharedByOther: string;
  let sharedWorkspace: string;

  async function runningProject(options: ProjectFixtureOptions): Promise<string> {
    const pods = app.get<typeof PodService, FakePodService>(PodService);
    const readyBefore = pods.callsTo('waitForReady').length;
    const projectId = await createProject(app, tenant, options);
    await waitFor(() => pods.callsTo('waitForReady').length > readyBefore);
    pods.markPodReady(pods.assignedPodName(projectId), '127.0.0.1');
    await waitFor(
      async () => (await app.get(ProjectEnvironmentService).findByIdOrNull(projectId))?.status === ProjectStatus.Active
    );
    return projectId;
  }

  async function appList(headers: Record<string, string>): Promise<string[]> {
    const res = await app.inject({ method: 'GET', url: '/api/projects', headers });
    expect(res.statusCode).toBe(200);
    return sorted(res.json<{ id: string }[]>().map((row) => row.id));
  }

  async function appOpen(headers: Record<string, string>, projectId: string): Promise<number> {
    return (await app.inject({ method: 'GET', url: `/api/projects/${projectId}`, headers })).statusCode;
  }

  async function apiList(headers: Record<string, string>): Promise<string[]> {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects', headers });
    expect(res.statusCode).toBe(200);
    return sorted(res.json<{ items: { id: string }[] }>().items.map((row) => row.id));
  }

  async function apiOpen(headers: Record<string, string>, projectId: string): Promise<number> {
    return (await app.inject({ method: 'GET', url: `/api/v1/projects/${projectId}`, headers })).statusCode;
  }

  async function ensure(headers: Record<string, string>, projectId: string): Promise<number> {
    const res = await app.inject({
      method: 'POST',
      url: `/api/internal/proxy/projects/${projectId}/ensure`,
      headers: { 'x-proxy-control-token': CONTROL_TOKEN, ...headers },
      payload: { surface: 'agent' },
    });
    return res.statusCode;
  }

  beforeAll(async () => {
    pod = await startFakePod();
    harness = await createPublicApiTestApp(
      { AGENT_PORT: String(pod.port), PROXY_CONTROL_TOKEN: CONTROL_TOKEN },
      [MemberRoutes],
      [ScheduleService]
    );
    app = harness.app;
    baseUrl = await harness.listen();

    tenant = await createTenant(app);
    restricted = await addMember(app, tenant, ['can_use_public_api', RESTRICTION]);
    ordinary = await addMember(app, tenant);
    sharedWorkspace = await createSharedWorkspace(app, tenant, ordinary);
    await app.get(WorkspaceService).addMember(sharedWorkspace, restricted.userId, tenant.tenantId);

    ownPublic = await runningProject({ createdBy: restricted.userId });
    otherPublic = await runningProject({ createdBy: ordinary.userId });
    creatorless = await runningProject({});
    sharedByOther = await runningProject({ workspaceId: sharedWorkspace, createdBy: ordinary.userId });
  });

  afterAll(async () => {
    await harness?.close();
    await pod?.stop().catch(() => undefined);
  });

  it('lists their own Public Projects and every Project of their shared Workspace in the app', async () => {
    expect(await appList(restricted.headers)).toEqual(sorted([ownPublic, sharedByOther]));
  });

  it('opens their own Public Project and the shared one, and answers not found for the rest', async () => {
    expect(await appOpen(restricted.headers, ownPublic)).toBe(200);
    expect(await appOpen(restricted.headers, sharedByOther)).toBe(200);
    expect(await appOpen(restricted.headers, otherPublic)).toBe(404);
    expect(await appOpen(restricted.headers, creatorless)).toBe(404);
  });

  it('gets the same answer through the Public API with their token', async () => {
    expect(await apiList(restricted.headers)).toEqual(sorted([ownPublic, sharedByOther]));
    expect(await apiOpen(restricted.headers, ownPublic)).toBe(200);
    expect(await apiOpen(restricted.headers, otherPublic)).toBe(404);
    expect(await apiOpen(restricted.headers, creatorless)).toBe(404);
  });

  it('gets the same answer through an Agent Caller from one of their Projects', async () => {
    const picked: Partial<PublicApiSettingValues> = { otherProjects: [otherPublic, creatorless, sharedByOther] };
    const settings = vi.spyOn(app.get(PublicApiSettings), 'of').mockResolvedValue(picked as PublicApiSettingValues);
    const asPod = { [callerIdentityHeader]: callerIdentityFor(app, tenant, ownPublic) };
    try {
      expect(await apiList(asPod)).toEqual([sharedByOther]);
      expect(await apiOpen(asPod, sharedByOther)).toBe(200);
      expect(await apiOpen(asPod, otherPublic)).toBe(404);
      expect(await apiOpen(asPod, creatorless)).toBe(404);
    } finally {
      settings.mockRestore();
    }
  });

  it('is refused another member’s Public Project at the runtime proxy', async () => {
    expect(await ensure(restricted.headers, ownPublic)).toBe(201);
    expect(await ensure(restricted.headers, otherPublic)).toBe(404);
    expect(await ensure(ordinary.headers, otherPublic)).toBe(201);
  });

  it('streams the status of their own Projects and leaves the others out', async () => {
    const stream = await openAgentStatusStream(baseUrl, restricted.headers);
    try {
      await waitFor(() => stream.statusesOf(ownPublic).length > 0 && stream.statusesOf(sharedByOther).length > 0);
      expect(stream.statusesOf(otherPublic)).toEqual([]);
      expect(stream.statusesOf(creatorless)).toEqual([]);
    } finally {
      stream.close();
    }
  });

  it('narrows a session the moment it forwards the Restriction, before any request has stored it', async () => {
    const member = await addMember(app, tenant);
    await app.get(WorkspaceService).addMember(sharedWorkspace, member.userId, tenant.tenantId);
    const refreshed = proxyHeaders({
      userId: member.keycloakId,
      tenants: [tenant.name],
      permissions: ['can_use_public_api', RESTRICTION],
    });

    const stream = await openAgentStatusStream(baseUrl, refreshed);
    try {
      await waitFor(() => stream.statusesOf(sharedByOther).length > 0);
      expect(stream.statusesOf(otherPublic)).toEqual([]);
      expect(stream.statusesOf(creatorless)).toEqual([]);
    } finally {
      stream.close();
    }
  });

  it('leaves an ordinary member seeing the restricted member’s Public Project', async () => {
    expect(await appList(ordinary.headers)).toEqual(sorted([ownPublic, otherPublic, creatorless, sharedByOther]));
    expect(await appOpen(ordinary.headers, ownPublic)).toBe(200);
  });

  it('shows every Project in the Schedules admin picker to a restricted holder of can_manage_schedules', async () => {
    const admin = await addMember(app, tenant, [RESTRICTION, 'can_manage_schedules']);
    const res = await app.inject({ method: 'GET', url: '/api/schedules/projects', headers: admin.headers });

    expect(res.statusCode).toBe(200);
    expect(sorted(res.json<{ id: string }[]>().map((row) => row.id))).toEqual(
      sorted([ownPublic, otherPublic, creatorless, sharedByOther])
    );
  });

  it('offers every Public Project in the Workspace admin picker to a restricted holder of can_manage_workspaces', async () => {
    const admin = await addMember(app, tenant, [RESTRICTION, 'can_manage_workspaces']);
    const res = await app.inject({ method: 'GET', url: '/api/workspaces/public-projects', headers: admin.headers });

    expect(res.statusCode).toBe(200);
    expect(sorted(res.json<{ id: string }[]>().map((row) => row.id))).toEqual(
      sorted([ownPublic, otherPublic, creatorless])
    );
  });

  it('keeps the Workspace admin picker from members without can_manage_workspaces', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/workspaces/public-projects',
      headers: restricted.headers,
    });
    expect(res.statusCode).toBe(403);
  });

  it('restores the full Public list once the Restriction is dropped from their groups', async () => {
    const unrestricted = proxyHeaders({ userId: restricted.keycloakId, tenants: [tenant.name] });

    expect(await appList(unrestricted)).toEqual(sorted([ownPublic, otherPublic, creatorless, sharedByOther]));
    expect(await appOpen(unrestricted, otherPublic)).toBe(200);
  });
});
