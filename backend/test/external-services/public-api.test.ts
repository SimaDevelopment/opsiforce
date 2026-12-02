import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { mintCallerIdentity, callerIdentityHeader } from '@opsiforce/external-service-sdk/server';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db';
import { agents, projects, skills } from '../../db/schema';
import { builtInCallerKey } from '../../src/external-services/built-ins/built-in-caller-key';
import { ServiceRegistry } from '../../src/external-services/registry/service-registry';
import { AgentProfileService } from '../../src/agent/agent-profile.service';
import {
  CREATED_PROJECT_AGENTS,
  CREATED_PROJECTS_WORKSPACE,
  MAX_CREATED_AGENTS,
  MAX_CREATED_PROJECTS,
  OTHER_PROJECTS,
  PUBLIC_API_SWITCHES,
  PublicApiSettings,
} from '../../src/external-services/configuration/public-api-settings';
import { shippedBuiltInServicesDir } from '../../src/external-services/registry/built-in-services';
import { ProjectEventsService } from '../../src/project/project-events.service';
import { SecretSealer } from '../../src/sealing/secret-sealer';
import { seedLiveAgent } from '../support/agent-fixtures';
import type { FakeProjectEventsService } from '../support/infra-fakes';
import {
  addMember,
  clearProjectCreator,
  createProject,
  createSharedWorkspace,
  createTenant,
  removeMemberFromTenant,
  serviceKeyFor,
  setMemberPermissions,
  stampProjectKind,
  type MemberFixture,
  type TenantFixture,
} from '../support/project-fixtures';
import { createExternalServicesTestApp, type ExternalServicesTestApp } from '../support/external-services-app';
import { TENANT_SERVICES } from '../support/custom-services';
import { builtInServiceId } from '../support/external-service-fixtures';
import { callThroughGate } from './support/gate-proxy';
import { saveProjectConfiguration } from './support/gate';

const PUBLIC_API = 'public-api';

const WHO_CHANGES_IT = "Someone who can configure this Project's External Services can change it.";

const UNREACHED_DETAIL =
  'The calling Project reaches only the Projects it created and those listed under "Opsiforce Public API → Other Projects", and only while the person who created it can see them. Someone who can configure the calling Project\'s External Services can add a Project there.';

const READS = [
  'GET /api/v1/agents',
  'GET /api/v1/agents/:id',
  'GET /api/v1/agents/:id/skills',
  'GET /api/v1/me',
  'GET /api/v1/projects',
  'GET /api/v1/projects/:id',
  'GET /api/v1/skills',
  'GET /api/v1/skills/:id',
  'GET /api/v1/skills/:id/versions/:version/files',
  'GET /api/v1/workspaces',
  'POST /api/v1/skills/validate',
];

const WRITES: Record<string, string[]> = {
  authorSkillsAndAgents: [
    'PATCH /api/v1/agents/:id',
    'PUT /api/v1/agents/:id/profile',
    'PUT /api/v1/agents/:id/template',
    'PUT /api/v1/agents/:id/skills/:skillId',
    'DELETE /api/v1/agents/:id/skills/:skillId',
    'POST /api/v1/skills',
    'PATCH /api/v1/skills/:id',
    'POST /api/v1/skills/:id/versions',
    'POST /api/v1/skills/:id/duplicate',
  ],
  createAgents: ['POST /api/v1/agents'],
  createProjects: ['POST /api/v1/projects'],
  driveCreatedProjects: [
    'POST /api/v1/projects/:id/environments/:environmentId/connect',
    'POST /api/v1/projects/:id/restart',
    'POST /api/v1/projects/:id/test/update',
    'POST /api/v1/projects/:id/test/reset',
  ],
  deleteCreatedProjects: ['DELETE /api/v1/projects/:id'],
};

const ALL_OFF = {
  authorSkillsAndAgents: false,
  createAgents: false,
  maxCreatedAgents: 5,
  createProjects: false,
  maxCreatedProjects: 5,
  driveCreatedProjects: false,
  deleteCreatedProjects: false,
  otherProjects: [] as string[],
  createdProjectAgents: [] as string[],
  createdProjectsWorkspace: undefined as string | undefined,
};

interface Pod {
  projectId: string;
  key: string;
}

function idsOf(page: unknown): string[] {
  return (page as { items: { id: string }[] }).items.map((item) => item.id);
}

interface DescribedRoute {
  route: string;
  allowedBy?: string[];
  allowAll?: true;
}

describe('the Public API on its Service host', () => {
  let harness: ExternalServicesTestApp;
  let app: NestFastifyApplication;
  let tenant: TenantFixture;
  let creator: MemberFixture;
  let admin: MemberFixture;
  let agentId: string;

  async function pod(createdByProjectId?: string): Promise<Pod> {
    const projectId = await createProject(app, tenant, { agentId, createdBy: creator.userId, createdByProjectId });
    return { projectId, key: await serviceKeyFor(app, tenant, projectId) };
  }

  async function connectedPod(settings: Partial<typeof ALL_OFF> = {}, createdByProjectId?: string): Promise<Pod> {
    const caller = await pod(createdByProjectId);
    await saveProjectConfiguration(app, PUBLIC_API, caller.projectId, { ...ALL_OFF, ...settings });
    return caller;
  }

  function call(caller: Pod, method: string, path: string, body?: unknown): Promise<Response> {
    return callThroughGate(app, { credential: `Bearer ${caller.key}`, slug: PUBLIC_API }, path, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    });
  }

  function createProjectAs(caller: Pod, title: string): Promise<Response> {
    return call(caller, 'POST', '/api/v1/projects', { title, agentId });
  }

  beforeAll(async () => {
    harness = await createExternalServicesTestApp({ builtInsDir: shippedBuiltInServicesDir() });
    app = harness.app;
    await harness.listen();
    tenant = await createTenant(app);
    creator = await addMember(app, tenant, ['can_delete_project']);
    admin = await addMember(app, tenant, ['can_manage_tenant_external_services']);
    agentId = (await seedLiveAgent(tenant.tenantId, creator.userId)).id;
  });

  afterAll(async () => {
    await harness.close();
  });

  it('answers the real /api/v1 paths as the human who created the calling Project', async () => {
    const caller = await connectedPod();

    const res = await call(caller, 'GET', '/api/v1/me');

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id: creator.userId,
      source: 'caller-identity',
      tenant: { id: tenant.tenantId, name: tenant.name },
    });
  });

  it('refuses a Project with no public-api configuration as not connected, in the API’s problem shape', async () => {
    const caller = await pod();

    const res = await call(caller, 'GET', '/api/v1/me');

    expect(res.status).toBe(403);
    expect(res.headers.get('opsiforce-outcome')).toBe('not connected');
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    const problem = await res.json();
    expect(problem).toMatchObject({ type: 'urn:opsiforce:error:permission-denied', status: 403 });
    expect(problem.detail).toContain(`/projects/${caller.projectId}?configure=public-api&tenant=${tenant.name}`);
    expect(problem.detail).toContain(WHO_CHANGES_IT);
  });

  describe('which routes a Caller identity reaches', () => {
    it('describes exactly the 27 decorated routes, reads open to every connected Project and each write behind one setting', async () => {
      const caller = await connectedPod();

      const res = await call(caller, 'GET', '/.well-known/opsiforce');

      expect(res.status).toBe(200);
      const routes = ((await res.json()) as { routes: DescribedRoute[] }).routes;
      expect(routes).toHaveLength(27);
      for (const read of READS) {
        expect(routes.find((entry) => entry.route === read)).toMatchObject({ allowedBy: [], allowAll: true });
      }
      for (const [setting, writes] of Object.entries(WRITES)) {
        for (const write of writes) {
          expect(routes.find((entry) => entry.route === write)).toMatchObject({ allowedBy: [setting] });
        }
      }
    });

    it('answers not supported to an undecorated route, without running it', async () => {
      const caller = await connectedPod({ authorSkillsAndAgents: true });
      const project = await pod(caller.projectId);

      const res = await call(caller, 'POST', `/api/v1/agents/${project.projectId}/publish`);

      expect(res.status).toBe(404);
      expect(res.headers.get('opsiforce-outcome')).toBe('not supported');
      expect(await res.json()).toMatchObject({ type: 'urn:opsiforce:error:route-not-found' });
    });
  });

  describe('the five settings', () => {
    const probes: Record<string, { method: string; path: (id: string) => string; body?: unknown; label: string }> = {
      authorSkillsAndAgents: {
        method: 'PATCH',
        path: () => `/api/v1/skills/${randomUUID()}`,
        body: { displayName: 'Renamed' },
        label: 'Edit Skills and Agents',
      },
      createAgents: { method: 'POST', path: () => '/api/v1/agents', body: {}, label: 'Create Agents' },
      createProjects: { method: 'POST', path: () => '/api/v1/projects', body: {}, label: 'Create Projects' },
      driveCreatedProjects: {
        method: 'POST',
        path: (id) => `/api/v1/projects/${id}/restart`,
        label: 'Open and restart Projects',
      },
      deleteCreatedProjects: {
        method: 'DELETE',
        path: () => `/api/v1/projects/${randomUUID()}`,
        label: 'Delete Projects',
      },
    };

    for (const [setting, probe] of Object.entries(probes)) {
      it(`refuses ${setting} while it is off, naming the setting, its link and who changes it`, async () => {
        const caller = await connectedPod();

        const res = await call(caller, probe.method, probe.path(caller.projectId), probe.body);

        expect(res.status).toBe(403);
        expect(res.headers.get('opsiforce-outcome')).toBe('not allowed');
        expect(res.headers.get('opsiforce-setting')).toBe(setting);
        const problem = await res.json();
        expect(problem.type).toBe('urn:opsiforce:error:permission-denied');
        expect(problem.detail).toContain(`Setting "${probe.label}"`);
        expect(problem.detail).toContain(`configure=public-api&tenant=${tenant.name}&field=${setting}`);
        expect(problem.detail).toContain(WHO_CHANGES_IT);
      });

      it(`lets the API answer once ${setting} is on`, async () => {
        const caller = await connectedPod({ [setting]: true });

        const res = await call(caller, probe.method, probe.path(caller.projectId), probe.body);

        expect(res.headers.get('opsiforce-outcome')).toBeNull();
        expect(res.status).not.toBe(403);
        await res.text();
      });
    }
  });

  it("knows every setting of the service's Project form, labelled as the form labels it", () => {
    const manifest = app.get(ServiceRegistry).bySlug('public-api')?.manifest;
    const keys = (manifest?.projectForm ?? []).flatMap((field) =>
      'key' in field && field.type !== 'info' ? [field.key] : []
    );

    expect(keys.toSorted()).toEqual(
      [
        ...PUBLIC_API_SWITCHES,
        MAX_CREATED_PROJECTS,
        MAX_CREATED_AGENTS,
        OTHER_PROJECTS,
        CREATED_PROJECT_AGENTS,
        CREATED_PROJECTS_WORKSPACE,
      ].toSorted()
    );
    expect(app.get(PublicApiSettings).labelOf(MAX_CREATED_PROJECTS)).toBe('Opsiforce Public API → Project limit');
  });

  describe('Project limit', () => {
    it('refuses the next Project at the cap with 409 naming the setting and who can raise it', async () => {
      const caller = await connectedPod({ createProjects: true, maxCreatedProjects: 2 });
      for (const title of ['First', 'Second']) {
        const created = await createProjectAs(caller, title);
        expect(created.status, await created.text()).toBe(201);
      }

      const refused = await createProjectAs(caller, 'Third');

      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({
        type: 'urn:opsiforce:error:max-created-projects',
        detail:
          "This Project may create at most 2 Projects (Opsiforce Public API → Project limit). Delete one you created, or ask someone who can configure this Project's External Services to raise it.",
      });
    });

    it('lets parallel creates through only up to the cap', async () => {
      const caller = await connectedPod({ createProjects: true, maxCreatedProjects: 2 });

      const answers = await Promise.all(
        ['One', 'Two', 'Three', 'Four', 'Five'].map((title) => createProjectAs(caller, title))
      );

      expect(answers.map((answer) => answer.status).toSorted()).toEqual([201, 201, 409, 409, 409]);
      const created = await db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.createdByProjectId, caller.projectId));
      expect(created).toHaveLength(2);
    });

    it('counts every created Project still there, a disabled one and a Test Project included', async () => {
      const caller = await connectedPod({ createProjects: true, maxCreatedProjects: 2 });
      const disabled = await pod(caller.projectId);
      await db.update(projects).set({ disabled: true }).where(eq(projects.id, disabled.projectId));
      const test = await pod(caller.projectId);
      await stampProjectKind(test.projectId, 'test');

      const refused = await createProjectAs(caller, 'Over the cap');

      expect(refused.status).toBe(409);
    });

    it('frees a slot when a created Project is deleted', async () => {
      const caller = await connectedPod({ createProjects: true, maxCreatedProjects: 1, deleteCreatedProjects: true });
      const first = await createProjectAs(caller, 'Only one');
      expect(first.status).toBe(201);
      expect((await createProjectAs(caller, 'Refused')).status).toBe(409);

      const deleted = await call(caller, 'DELETE', `/api/v1/projects/${(await first.json()).id}`);
      expect(deleted.status, await deleted.text()).toBe(204);

      const again = await createProjectAs(caller, 'In the freed slot');
      expect(again.status, await again.text()).toBe(201);
    });

    it('leaves the depth-2 chain stop in place', async () => {
      const root = await pod();
      const child = await pod(root.projectId);
      const grandchild = await connectedPod({ createProjects: true }, child.projectId);

      const res = await createProjectAs(grandchild, 'Too deep');

      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ type: 'urn:opsiforce:error:chain-too-deep' });
    });
  });

  describe('who the call acts as', () => {
    it("carries the creator's permissions as they stand at each call", async () => {
      const caller = await connectedPod({ deleteCreatedProjects: true });
      const target = (await pod(caller.projectId)).projectId;

      await setMemberPermissions(tenant, creator, []);
      const refused = await call(caller, 'DELETE', `/api/v1/projects/${target}`);
      await setMemberPermissions(tenant, creator, ['can_delete_project']);
      const allowed = await call(caller, 'DELETE', `/api/v1/projects/${target}`);

      expect(refused.status).toBe(403);
      expect(refused.headers.get('opsiforce-outcome')).toBeNull();
      expect(await refused.json()).toMatchObject({ type: 'urn:opsiforce:error:permission-denied' });
      expect(allowed.status, await allowed.text()).toBe(204);
    });

    it('refuses a Project that records no creator', async () => {
      const caller = await connectedPod();
      await clearProjectCreator(caller.projectId);

      const res = await call(caller, 'GET', '/api/v1/me');

      expect(await res.json()).toMatchObject({ type: 'urn:opsiforce:error:unauthenticated' });
    });

    it('refuses a creator who no longer belongs to the Organization', async () => {
      const leaver = await addMember(app, tenant);
      const projectId = await createProject(app, tenant, { agentId, createdBy: leaver.userId });
      await saveProjectConfiguration(app, PUBLIC_API, projectId, ALL_OFF);
      const caller = { projectId, key: await serviceKeyFor(app, tenant, projectId) };
      await removeMemberFromTenant(leaver);

      const res = await call(caller, 'GET', '/api/v1/me');

      expect(await res.json()).toMatchObject({ type: 'urn:opsiforce:error:tenant-forbidden' });
    });

    it('lists only the Projects its Project created', async () => {
      const caller = await connectedPod();
      const own = (await pod(caller.projectId)).projectId;
      const { projectId: foreign } = await pod();

      const res = await call(caller, 'GET', '/api/v1/projects');

      const ids = ((await res.json()) as { items: { id: string }[] }).items.map((item) => item.id);
      expect(ids).toContain(own);
      expect(ids).not.toContain(foreign);
      expect(ids).not.toContain(caller.projectId);
    });
  });

  describe('Other Projects', () => {
    it('lists the picked Projects beside the ones its Project created, and no others', async () => {
      const { projectId: picked } = await pod();
      const { projectId: unpicked } = await pod();
      const caller = await connectedPod({ otherProjects: [picked] });
      const own = (await pod(caller.projectId)).projectId;

      const res = await call(caller, 'GET', '/api/v1/projects');

      const ids = idsOf(await res.json());
      expect(ids).toEqual(expect.arrayContaining([own, picked]));
      expect(ids).not.toContain(unpicked);
    });

    it('reads a picked Project and answers 404 for one left out', async () => {
      const { projectId: picked } = await pod();
      const { projectId: unpicked } = await pod();
      const caller = await connectedPod({ otherProjects: [picked] });

      const read = await call(caller, 'GET', `/api/v1/projects/${picked}`);
      const hidden = await call(caller, 'GET', `/api/v1/projects/${unpicked}`);

      expect(read.status, await read.text()).toBe(200);
      expect(hidden.status).toBe(404);
      expect(await hidden.json()).toMatchObject({
        type: 'urn:opsiforce:error:project-not-found',
        detail: UNREACHED_DETAIL,
      });
    });

    it('still hides a picked Project its creator cannot see', async () => {
      const outsider = await addMember(app, tenant);
      const workspaceId = await createSharedWorkspace(app, tenant, outsider);
      const unseen = await createProject(app, tenant, { agentId, createdBy: outsider.userId, workspaceId });
      const caller = await connectedPod({ otherProjects: [unseen] });

      const listed = idsOf(await (await call(caller, 'GET', '/api/v1/projects')).json());
      const read = await call(caller, 'GET', `/api/v1/projects/${unseen}`);

      expect(listed).not.toContain(unseen);
      expect(read.status).toBe(404);
    });

    it('reaches no Project that lists itself among its Other Projects', async () => {
      const caller = await pod();
      await saveProjectConfiguration(app, PUBLIC_API, caller.projectId, {
        ...ALL_OFF,
        driveCreatedProjects: true,
        otherProjects: [caller.projectId],
      });

      const read = await call(caller, 'GET', `/api/v1/projects/${caller.projectId}`);

      expect(read.status).toBe(404);
    });

    it('reaches no Builder chat listed among its Other Projects', async () => {
      const { projectId: chat } = await pod();
      await stampProjectKind(chat, 'agent_builder_chat');
      const caller = await connectedPod({ otherProjects: [chat] });

      const read = await call(caller, 'GET', `/api/v1/projects/${chat}`);

      expect(read.status).toBe(404);
    });

    it('restarts a picked Project under Open and restart Projects', async () => {
      const { projectId: picked } = await pod();
      const caller = await connectedPod({ driveCreatedProjects: true, otherProjects: [picked] });
      await setMemberPermissions(tenant, creator, ['can_delete_project', 'can_restart_project']);

      const res = await call(caller, 'POST', `/api/v1/projects/${picked}/restart`);
      await setMemberPermissions(tenant, creator, ['can_delete_project']);

      expect(res.status, await res.text()).toBe(204);
    });

    it('never deletes a picked Project, even with Delete Projects on', async () => {
      const { projectId: picked } = await pod();
      const caller = await connectedPod({ deleteCreatedProjects: true, otherProjects: [picked] });

      const res = await call(caller, 'DELETE', `/api/v1/projects/${picked}`);

      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        type: 'urn:opsiforce:error:permission-denied',
        detail:
          'The calling Project may delete only the Projects it created, never those listed under "Opsiforce Public API → Other Projects".',
      });
      expect(await db.select({ id: projects.id }).from(projects).where(eq(projects.id, picked))).toHaveLength(1);
    });

    it('offers the Projects its creator can see, but not itself or the ones it created, to pick from', async () => {
      const configurer = await addMember(app, tenant, ['can_configure_project_external_services']);
      const titled = await createProject(app, tenant, { agentId, createdBy: creator.userId, title: 'Billing repo' });
      const outsider = await addMember(app, tenant);
      const workspaceId = await createSharedWorkspace(app, tenant, outsider);
      const unseen = await createProject(app, tenant, { agentId, createdBy: outsider.userId, workspaceId });
      const caller = await connectedPod();
      const own = (await pod(caller.projectId)).projectId;
      const serviceId = await builtInServiceId(PUBLIC_API);

      const options = async (query: string) => {
        const res = await app.inject({
          method: 'POST',
          url: `/api/external-services/projects/${caller.projectId}/environments/${caller.projectId}/services/${serviceId}/options/otherProjectChoices`,
          headers: configurer.headers,
          payload: { values: {}, query },
        });
        expect(res.statusCode, res.body).toBe(200);
        return res.json() as { value: string; label: string }[];
      };

      const all = (await options('')).map((option) => option.value);
      expect(all).toContain(titled);
      expect(all).not.toContain(unseen);
      expect(all).not.toContain(caller.projectId);
      expect(all).not.toContain(own);
      expect(await options('billing')).toEqual([{ value: titled, label: 'Billing repo · Public' }]);
    });

    it('offers the Projects the person configuring an Agent can see, when no Project asks', async () => {
      const configurer = await addMember(app, tenant, ['can_configure_project_external_services', 'can_manage_agents']);
      const seen = await createProject(app, tenant, { agentId, createdBy: configurer.userId, title: 'Shared notes' });
      const outsider = await addMember(app, tenant);
      const workspaceId = await createSharedWorkspace(app, tenant, outsider);
      const unseen = await createProject(app, tenant, { agentId, createdBy: outsider.userId, workspaceId });
      const serviceId = await builtInServiceId(PUBLIC_API);
      const [skill] = await db.select({ id: skills.id }).from(skills).where(eq(skills.externalServiceId, serviceId));
      const [row] = await db.select().from(agents).where(eq(agents.id, agentId));
      const agent = { ...row, disabled: false };
      const asConfigurer = { tenantId: tenant.tenantId, userId: configurer.userId, canManageAgents: true };
      const profiles = app.get(AgentProfileService);
      await profiles.setSkill(agent, asConfigurer, skill.id, {});

      const answer = await profiles.serviceSettingsOptions(
        agent,
        asConfigurer,
        skill.id,
        'otherProjectChoices',
        { values: {}, query: '' },
        { canConfigureProjects: true }
      );

      const offered = (JSON.parse(Buffer.from(answer.body).toString('utf8')) as { value: string }[]).map(
        (option) => option.value
      );
      expect(offered).toContain(seen);
      expect(offered).not.toContain(unseen);
    });

    it('offers the Agents its creator can start, for Allowed Agents', async () => {
      const configurer = await addMember(app, tenant, ['can_configure_project_external_services']);
      const caller = await connectedPod();
      const serviceId = await builtInServiceId(PUBLIC_API);

      const res = await app.inject({
        method: 'POST',
        url: `/api/external-services/projects/${caller.projectId}/environments/${caller.projectId}/services/${serviceId}/options/createdProjectAgentChoices`,
        headers: configurer.headers,
        payload: { values: {}, query: '' },
      });

      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as { value: string }[]).map((option) => option.value)).toContain(agentId);
    });

    it('creates Projects only of the Agents listed under Allowed Agents', async () => {
      const allowedAgentId = (await seedLiveAgent(tenant.tenantId, creator.userId)).id;
      const caller = await connectedPod({ createProjects: true, createdProjectAgents: [allowedAgentId] });

      const refused = await createProjectAs(caller, 'Another Agent');
      const allowed = await call(caller, 'POST', '/api/v1/projects', {
        title: 'Listed Agent',
        agentId: allowedAgentId,
      });

      expect(refused.status).toBe(403);
      expect(refused.headers.get('opsiforce-outcome')).toBe('not allowed');
      expect(refused.headers.get('opsiforce-setting')).toBe(CREATED_PROJECT_AGENTS);
      expect(await refused.json()).toMatchObject({
        type: 'urn:opsiforce:error:permission-denied',
        detail: expect.stringContaining('"Opsiforce Public API → Allowed Agents"'),
      });
      expect(allowed.status, await allowed.clone().text()).toBe(201);
    });
  });

  describe('Agent limit', () => {
    it('refuses the next Agent at the cap with 409 naming the setting', async () => {
      const caller = await connectedPod({ createAgents: true, maxCreatedAgents: 1 });
      await setMemberPermissions(tenant, creator, ['can_delete_project', 'can_manage_agents']);

      const first = await call(caller, 'POST', '/api/v1/agents', { displayName: `Capped ${randomUUID().slice(0, 6)}` });
      const second = await call(caller, 'POST', '/api/v1/agents', {
        displayName: `Capped ${randomUUID().slice(0, 6)}`,
      });
      await setMemberPermissions(tenant, creator, ['can_delete_project']);

      expect(first.status, await first.clone().text()).toBe(201);
      expect(second.status).toBe(409);
      expect(await second.json()).toMatchObject({
        type: 'urn:opsiforce:error:max-created-agents',
        detail: expect.stringContaining('at most 1 Agents (Opsiforce Public API → Agent limit)'),
      });
    });
  });

  describe('Workspace for new Projects', () => {
    it('puts a created Project in the chosen Workspace and refuses another one', async () => {
      const chosen = await createSharedWorkspace(app, tenant, creator);
      const elsewhere = await createSharedWorkspace(app, tenant, creator);
      const caller = await connectedPod({ createProjects: true, createdProjectsWorkspace: chosen });

      const placed = await createProjectAs(caller, 'Placed');
      const refused = await call(caller, 'POST', '/api/v1/projects', {
        title: 'Elsewhere',
        agentId,
        workspaceId: elsewhere,
      });

      expect(placed.status, await placed.clone().text()).toBe(201);
      const [row] = await db
        .select({ workspaceId: projects.workspaceId })
        .from(projects)
        .where(eq(projects.id, ((await placed.json()) as { id: string }).id));
      expect(row?.workspaceId).toBe(chosen);
      expect(refused.status).toBe(403);
      expect(refused.headers.get('opsiforce-setting')).toBe(CREATED_PROJECTS_WORKSPACE);
    });

    it('lists the Workspaces its creator is a member of, whose ids it may create Projects in', async () => {
      const outsider = await addMember(app, tenant);
      const mine = await createSharedWorkspace(app, tenant, creator);
      const theirs = await createSharedWorkspace(app, tenant, outsider);
      const caller = await connectedPod({ createProjects: true });

      const listed = await call(caller, 'GET', '/api/v1/workspaces');

      expect(listed.status, await listed.clone().text()).toBe(200);
      const ids = idsOf(await listed.json());
      expect(ids).toContain(mine);
      expect(ids).not.toContain(theirs);
      const placed = await call(caller, 'POST', '/api/v1/projects', { title: 'Listed', agentId, workspaceId: mine });
      expect(placed.status, await placed.clone().text()).toBe(201);
    });

    it('refuses to place a Project in a chosen Workspace its creator is not a member of', async () => {
      const outsider = await addMember(app, tenant);
      const theirs = await createSharedWorkspace(app, tenant, outsider);
      const caller = await connectedPod({ createProjects: true, createdProjectsWorkspace: theirs });

      const refused = await createProjectAs(caller, 'Not a member');

      expect(refused.status).toBe(403);
      expect(refused.headers.get('opsiforce-setting')).toBe(CREATED_PROJECTS_WORKSPACE);
      expect((await refused.json()).detail).toContain('is not a member of the Workspace chosen under');
    });

    it('offers the shared Workspaces its creator is in, for Workspace for new Projects', async () => {
      const configurer = await addMember(app, tenant, ['can_configure_project_external_services']);
      const mine = await createSharedWorkspace(app, tenant, creator);
      const theirs = await createSharedWorkspace(app, tenant, configurer);
      const caller = await connectedPod();
      const serviceId = await builtInServiceId(PUBLIC_API);

      const res = await app.inject({
        method: 'POST',
        url: `/api/external-services/projects/${caller.projectId}/environments/${caller.projectId}/services/${serviceId}/options/createdProjectWorkspaceChoices`,
        headers: configurer.headers,
        payload: { values: {}, query: '' },
      });

      expect(res.statusCode, res.body).toBe(200);
      const offered = (res.json() as { value: string }[]).map((option) => option.value);
      expect(offered).toContain(mine);
      expect(offered).not.toContain(theirs);
    });
  });

  describe('records', () => {
    it('writes Caller-identity calls to the built-ins Call log and counts projects_created, but not a human’s calls', async () => {
      const serviceId = await builtInServiceId(PUBLIC_API);
      const caller = await connectedPod({ createProjects: true });
      expect((await createProjectAs(caller, 'Counted')).status).toBe(201);
      const human = await app.inject({ method: 'GET', url: '/api/v1/me', headers: creator.headers });
      expect(human.statusCode).toBe(403);

      const page = await vi.waitFor(async () => {
        const res = await app.inject({
          method: 'GET',
          url: `/api/external-services/projects/${caller.projectId}/environments/${caller.projectId}/services/${serviceId}/call-log`,
          headers: admin.headers,
        });
        expect(res.statusCode, res.body).toBe(200);
        const calls = res.json().calls as unknown[];
        expect(calls).toHaveLength(1);
        return res.json();
      });
      expect(page.calls[0]).toMatchObject({
        callerKind: 'call',
        method: 'POST',
        path: '/api/v1/projects',
        route: 'Create a Project',
        outcome: 'handled',
        status: 201,
      });
      await vi.waitFor(async () => {
        const res = await app.inject({
          method: 'GET',
          url: `${TENANT_SERVICES}/${serviceId}/usage`,
          headers: admin.headers,
        });
        const view = res.json();
        expect(
          view.projects.find((project: { projectId: string }) => project.projectId === caller.projectId)?.values
        ).toMatchObject({ requests: 1, projects_created: 1 });
        expect(view.counters).toContainEqual(
          expect.objectContaining({ name: 'projects_created', label: 'Projects created' })
        );
      });
    });
  });

  describe('waking the page that watches the calling Project', () => {
    let events: FakeProjectEventsService;

    beforeEach(async () => {
      events = app.get(ProjectEventsService) as unknown as FakeProjectEventsService;
      await new Promise((resolve) => setImmediate(resolve));
      events.calls.length = 0;
    });

    it('publishes on the calling Project after a write', async () => {
      const caller = await connectedPod({ createProjects: true });

      const res = await createProjectAs(caller, 'Wakes the page');

      expect(res.status, await res.text()).toBe(201);
      expect(events.callsTo('publish').map((entry) => entry.args.projectId)).toContain(caller.projectId);
    });

    it('stays quiet on a read', async () => {
      const caller = await connectedPod();
      await new Promise((resolve) => setImmediate(resolve));
      events.calls.length = 0;

      const res = await call(caller, 'GET', '/api/v1/me');

      expect(res.status).toBe(200);
      expect(events.callsTo('publish')).toEqual([]);
    });
  });

  describe('/api/v1 reached without the Service host', () => {
    it('answers 401 to a Gateway Key', async () => {
      const { key } = await connectedPod();

      const res = await app.inject({ method: 'GET', url: '/api/v1/me', headers: { authorization: `Bearer ${key}` } });

      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ type: 'urn:opsiforce:error:unauthenticated' });
    });

    it('answers 401 to a Caller identity made for another built-in, and to an expired one', async () => {
      const { projectId } = await connectedPod();
      const claims = {
        kind: 'call' as const,
        tenantId: tenant.tenantId,
        projectId,
        projectEnvironmentId: projectId,
        environment: 'development',
      };
      const sealer = app.get(SecretSealer);
      const forEmail = mintCallerIdentity(claims, builtInCallerKey(sealer, 'incoming-email'));
      const expired = mintCallerIdentity(claims, builtInCallerKey(sealer, PUBLIC_API), {
        now: Date.now() - 10 * 60_000,
      });

      for (const identity of [forEmail, expired]) {
        const res = await app.inject({
          method: 'GET',
          url: '/api/v1/me',
          headers: { [callerIdentityHeader]: identity },
        });
        expect(res.statusCode).toBe(401);
      }
    });
  });
});
