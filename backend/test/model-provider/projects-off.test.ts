import { Module } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BifrostService } from '../../src/bifrost/bifrost.service';
import { ModelProvidersModule } from '../../src/model-provider/model-provider.module';
import { ProjectModelProvidersController } from '../../src/project/project-model-providers.controller';
import { ProjectModelProvidersService } from '../../src/project/project-model-providers.service';
import { startFakeBifrost, type FakeBifrost } from '../support/fake-bifrost';
import {
  addMember,
  createAgent,
  createProject,
  createTenant,
  stampProjectKind,
  type MemberFixture,
  type TenantFixture,
} from '../support/project-fixtures';
import { createPublicApiTestApp, type PublicApiTestApp } from '../public-api/support/app';
import { startFakeVendorApi, type FakeVendorApi } from './support/fake-vendor-api';

const HELM_PROVIDERS = ['openai', 'anthropic', 'custom-openai-1'];

@Module({
  imports: [ModelProvidersModule],
  controllers: [ProjectModelProvidersController],
  providers: [ProjectModelProvidersService],
})
class ProjectModelProviderRoutesModule {}

interface Scene {
  tenant: TenantFixture;
  orgAdmin: MemberFixture;
  projectAdmin: MemberFixture;
}

interface ProviderRow {
  name: string;
  baseFormat: string | null;
  offInProjects: { chat: number; backend: number };
}

interface ProjectRef {
  id: string;
  title: string | null;
}

describe('the Projects where an Organization’s Model provider is off', () => {
  let bifrost: FakeBifrost;
  let vendor: FakeVendorApi;
  let harness: PublicApiTestApp;
  let app: NestFastifyApplication;
  let agentId: string;

  beforeAll(async () => {
    bifrost = await startFakeBifrost();
    vendor = await startFakeVendorApi();
    harness = await createPublicApiTestApp(
      {
        ...bifrost.env,
        MODEL_PROVIDER_OFFICIAL_API_URLS: JSON.stringify({ openai: vendor.baseUrl, anthropic: vendor.baseUrl }),
      },
      [ProjectModelProviderRoutesModule],
      [BifrostService]
    );
    app = harness.app;
    agentId = await createAgent();
  });

  afterEach(() => {
    bifrost.becomeReachable();
    bifrost.setProviders(HELM_PROVIDERS);
  });

  afterAll(async () => {
    await harness.close();
    await bifrost.close();
    await vendor.close();
  });

  async function scene(): Promise<Scene> {
    const tenant = await createTenant(app);
    return {
      tenant,
      orgAdmin: await addMember(app, tenant, ['can_manage_tenant_model_providers']),
      projectAdmin: await addMember(app, tenant, ['can_manage_project_model_providers']),
    };
  }

  async function project(s: Scene, title: string): Promise<string> {
    return createProject(app, s.tenant, { agentId, title });
  }

  async function saveSide(s: Scene, projectId: string, side: string, payload: Record<string, unknown>) {
    const res = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/model-providers/${side}`,
      headers: s.projectAdmin.headers,
      payload: { ...payload, acknowledgeAgentWarning: true },
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  async function rowOf(s: Scene, name: string): Promise<ProviderRow> {
    const res = await app.inject({ method: 'GET', url: '/api/model-providers', headers: s.orgAdmin.headers });
    expect(res.statusCode, res.body).toBe(200);
    const row = res.json<{ providers: ProviderRow[] }>().providers.find((provider) => provider.name === name);
    if (!row) throw new Error(`${name} is not on the page`);
    return row;
  }

  function listOff(s: Scene, name: string, side: string, baseFormat: string, member: MemberFixture = s.orgAdmin) {
    return app.inject({
      method: 'GET',
      url: `/api/model-providers/${encodeURIComponent(name)}/off-in-projects?side=${side}&baseFormat=${baseFormat}`,
      headers: member.headers,
    });
  }

  async function projectsOff(s: Scene, name: string, side: string, baseFormat: string): Promise<ProjectRef[]> {
    const res = await listOff(s, name, side, baseFormat);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<{ projects: ProjectRef[] }>().projects;
  }

  function addProvider(s: Scene, name: string) {
    return app.inject({
      method: 'POST',
      url: '/api/model-providers',
      headers: s.orgAdmin.headers,
      payload: { baseFormat: 'openai', kind: 'official-api-key', name, key: 'sk-live-later' },
    });
  }

  it('counts no Project while every Project follows the Organization', async () => {
    const s = await scene();
    await project(s, 'following');

    expect((await rowOf(s, 'openai')).offInProjects).toEqual({ chat: 0, backend: 0 });
    expect(await projectsOff(s, 'openai', 'chat', 'openai')).toEqual([]);
  });

  it('counts, per side, Projects that switched it off and Projects that don’t take new providers', async () => {
    const s = await scene();
    const switchedOff = await project(s, 'switched off');
    const takesNone = await project(s, 'takes no new providers');
    await project(s, 'following');
    await saveSide(s, switchedOff, 'chat', { providers: [{ name: 'openai', baseFormat: 'openai', enabled: false }] });
    await saveSide(s, takesNone, 'backend', { providers: [], newProvidersOn: false });
    const added = await addProvider(s, 'later-key');
    expect(added.statusCode, added.body).toBe(201);

    expect((await rowOf(s, 'openai')).offInProjects).toEqual({ chat: 1, backend: 0 });
    expect((await rowOf(s, 'later-key')).offInProjects).toEqual({ chat: 0, backend: 1 });
    expect(await projectsOff(s, 'openai', 'chat', 'openai')).toEqual([{ id: switchedOff, title: 'switched off' }]);
    expect(await projectsOff(s, 'later-key', 'backend', 'openai')).toEqual([
      { id: takesNone, title: 'takes no new providers' },
    ]);
    expect(await projectsOff(s, 'later-key', 'chat', 'openai')).toEqual([]);
  });

  it('counts no Project on a side where the Organization has the provider off', async () => {
    const s = await scene();
    const switchedOff = await project(s, 'switched off');
    const takesNone = await project(s, 'takes no new providers');
    await saveSide(s, switchedOff, 'chat', {
      providers: [{ name: 'anthropic', baseFormat: 'anthropic', enabled: false }],
    });
    await saveSide(s, takesNone, 'chat', { providers: [], newProvidersOn: false });
    const saved = await app.inject({
      method: 'PUT',
      url: '/api/model-providers/formats/anthropic',
      headers: s.orgAdmin.headers,
      payload: { providers: [{ name: 'anthropic', chatEnabled: false }], acknowledgeAffectedAgents: true },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const added = await addProvider(s, 'later-key');
    expect(added.statusCode, added.body).toBe(201);

    expect((await rowOf(s, 'anthropic')).offInProjects).toEqual({ chat: 0, backend: 0 });
    expect(await projectsOff(s, 'anthropic', 'chat', 'anthropic')).toEqual([]);
    expect((await rowOf(s, 'later-key')).offInProjects).toEqual({ chat: 1, backend: 0 });
  });

  it('never counts Builder chats or Test Projects', async () => {
    const s = await scene();
    const builderChat = await project(s, 'builder chat');
    const testProject = await project(s, 'test project');
    for (const id of [builderChat, testProject]) {
      await saveSide(s, id, 'chat', {
        providers: [{ name: 'openai', baseFormat: 'openai', enabled: false }],
        newProvidersOn: false,
      });
    }
    await stampProjectKind(builderChat, 'agent_builder_chat');
    await stampProjectKind(testProject, 'test');

    const added = await addProvider(s, 'later-key');

    expect(added.statusCode, added.body).toBe(201);
    expect(added.json<{ startsOffIn: unknown[] }>().startsOffIn).toEqual([]);
    expect((await rowOf(s, 'openai')).offInProjects).toEqual({ chat: 0, backend: 0 });
    expect((await rowOf(s, 'later-key')).offInProjects).toEqual({ chat: 0, backend: 0 });
    expect(await projectsOff(s, 'openai', 'chat', 'openai')).toEqual([]);
  });

  it('answers a new provider with the Projects where it starts off and on which side', async () => {
    const s = await scene();
    const agentsOnly = await project(s, 'agents take none');
    const both = await project(s, 'both take none');
    await project(s, 'following');
    await saveSide(s, agentsOnly, 'chat', { providers: [], newProvidersOn: false });
    await saveSide(s, both, 'chat', { providers: [], newProvidersOn: false });
    await saveSide(s, both, 'backend', { providers: [], newProvidersOn: false });

    const added = await addProvider(s, 'later-key');

    expect(added.statusCode, added.body).toBe(201);
    const startsOffIn = added.json<{ startsOffIn: { id: string; title: string; sides: string[] }[] }>().startsOffIn;
    expect(startsOffIn).toHaveLength(2);
    expect(startsOffIn).toEqual(
      expect.arrayContaining([
        { id: agentsOnly, title: 'agents take none', sides: ['chat'] },
        { id: both, title: 'both take none', sides: ['chat', 'backend'] },
      ])
    );
  });

  it('refuses the list without the Organization model-provider permission, and an unknown provider or side', async () => {
    const s = await scene();

    expect((await listOff(s, 'openai', 'chat', 'openai', s.projectAdmin)).statusCode).toBe(403);
    expect((await listOff(s, 'nope', 'chat', 'openai')).statusCode).toBe(404);
    expect((await listOff(s, 'openai', 'sideways', 'openai')).statusCode).toBe(400);
  });
});
