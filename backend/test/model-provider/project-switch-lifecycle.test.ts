import { Module } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { projectVirtualKeys } from '../../db/schema';
import { BifrostService } from '../../src/bifrost/bifrost.service';
import { ModelProvidersModule } from '../../src/model-provider/model-provider.module';
import { ProjectModelProvidersController } from '../../src/project/project-model-providers.controller';
import { ProjectModelProvidersService } from '../../src/project/project-model-providers.service';
import { ProjectService } from '../../src/project/project.service';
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

function providersOn(configs: { provider: string }[]): string[] {
  return configs.map((config) => config.provider);
}

interface Scene {
  tenant: TenantFixture;
  orgAdmin: MemberFixture;
  projectAdmin: MemberFixture;
  projectId: string;
  otherProjectId: string;
}

interface SideView {
  newProvidersOn: boolean;
  providers: { name: string; baseFormat: string | null; enabled: boolean }[];
}

interface ProjectView {
  chat: SideView;
  backend: SideView;
}

describe('a Project’s Model provider switches over the lives of providers and Projects', () => {
  let bifrost: FakeBifrost;
  let vendor: FakeVendorApi;
  let harness: PublicApiTestApp;
  let app: NestFastifyApplication;
  let agentId: string;
  let platformAdmin: MemberFixture;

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
    platformAdmin = await addMember(app, await createTenant(app), ['can_manage_platform_model_providers']);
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
      projectId: await createProject(app, tenant, { agentId }),
      otherProjectId: await createProject(app, tenant, { agentId }),
    };
  }

  async function saveSide(s: Scene, side: string, payload: Record<string, unknown>, projectId = s.projectId) {
    const res = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/model-providers/${side}`,
      headers: s.projectAdmin.headers,
      payload,
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  function readResponse(s: Scene, projectId: string) {
    return app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/model-providers`,
      headers: s.projectAdmin.headers,
    });
  }

  async function read(s: Scene, projectId = s.projectId): Promise<ProjectView> {
    const res = await readResponse(s, projectId);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<ProjectView>();
  }

  async function saveOrganizationFormat(s: Scene, format: string, providers: Record<string, unknown>[]) {
    const res = await app.inject({
      method: 'PUT',
      url: `/api/model-providers/formats/${format}`,
      headers: s.orgAdmin.headers,
      payload: { providers },
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  async function addOrganizationProvider(s: Scene, name: string): Promise<void> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/model-providers',
      headers: s.orgAdmin.headers,
      payload: { baseFormat: 'openai', kind: 'official-api-key', name, key: `sk-${name}` },
    });
    expect(res.statusCode, res.body).toBe(201);
  }

  async function deleteOrganizationProvider(s: Scene, name: string): Promise<void> {
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/model-providers/${name}`,
      headers: s.orgAdmin.headers,
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  async function holdEveryProjectKey(): Promise<void> {
    const keys = await db.select({ id: projectVirtualKeys.bifrostKeyId }).from(projectVirtualKeys);
    bifrost.holdVirtualKeys(keys.map((key) => key.id));
  }

  async function addPlatformProvider(s: Scene, name: string): Promise<void> {
    await holdEveryProjectKey();
    const res = await app.inject({
      method: 'POST',
      url: '/api/platform-model-providers',
      headers: platformAdmin.headers,
      payload: {
        baseFormat: 'openai',
        kind: 'official-api-key',
        name,
        key: `sk-${name}`,
        availability: { mode: 'chosen', tenantIds: [s.tenant.tenantId] },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
  }

  async function deletePlatformProvider(name: string): Promise<void> {
    await holdEveryProjectKey();
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/platform-model-providers/${name}`,
      headers: platformAdmin.headers,
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  async function setWithheld(s: Scene, name: string, withheld: boolean): Promise<void> {
    const res = await app.inject({
      method: 'PUT',
      url: `/api/platform-model-providers/${name}/access/${s.tenant.tenantId}`,
      headers: platformAdmin.headers,
      payload: { withheld },
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  describe('deleting a Model provider', () => {
    it('forgets an Organization provider’s switches, so one added again under its name starts from each Project’s setting', async () => {
      const s = await scene();
      await addOrganizationProvider(s, 'own-key');
      await saveSide(s, 'chat', { providers: [{ name: 'own-key', baseFormat: 'openai', enabled: false }] });

      await deleteOrganizationProvider(s, 'own-key');
      await addOrganizationProvider(s, 'own-key');

      const bifrostName = `${s.tenant.name}-own-key`;
      expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).toContain(bifrostName);
      expect((await read(s)).chat.providers).toContainEqual(
        expect.objectContaining({ name: 'own-key', baseFormat: 'openai', enabled: true })
      );
    });

    it('forgets a platform provider’s switches in every Project, so one added again under its name starts from the setting', async () => {
      const s = await scene();
      const name = 'opsiforce-lifecycle';
      await addPlatformProvider(s, 'lifecycle');
      await saveOrganizationFormat(s, 'openai', [{ name, chatEnabled: true, chatWeight: 1 }]);
      await saveSide(s, 'chat', { providers: [{ name, baseFormat: 'openai', enabled: false }] });
      expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).not.toContain(name);

      await deletePlatformProvider(name);
      await addPlatformProvider(s, 'lifecycle');
      await saveOrganizationFormat(s, 'openai', [{ name, chatEnabled: true, chatWeight: 1 }]);

      expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).toContain(name);
      expect((await read(s)).chat.providers).toContainEqual(
        expect.objectContaining({ name, baseFormat: 'openai', enabled: true })
      );
      await deletePlatformProvider(name);
    });
  });

  it('keeps a Withheld provider’s switches, so making it available again restores each Project’s choice', async () => {
    const s = await scene();
    await saveSide(s, 'chat', { providers: [{ name: 'anthropic', baseFormat: 'anthropic', enabled: false }] });

    await setWithheld(s, 'anthropic', true);

    expect(providersOn(bifrost.chatKeyOf(s.otherProjectId).provider_configs)).not.toContain('anthropic');
    expect((await read(s)).chat.providers.map((provider) => provider.name)).not.toContain('anthropic');

    await setWithheld(s, 'anthropic', false);

    expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).not.toContain('anthropic');
    expect(providersOn(bifrost.chatKeyOf(s.otherProjectId).provider_configs)).toContain('anthropic');
    expect((await read(s)).chat.providers).toContainEqual(
      expect.objectContaining({ name: 'anthropic', baseFormat: 'anthropic', enabled: false })
    );
  });

  it('keeps a Withheld provider’s switch through a change of whether new providers start on', async () => {
    const s = await scene();
    await saveSide(s, 'chat', { providers: [{ name: 'anthropic', baseFormat: 'anthropic', enabled: false }] });
    await setWithheld(s, 'anthropic', true);

    await saveSide(s, 'chat', { providers: [], newProvidersOn: false });
    await saveSide(s, 'chat', { providers: [], newProvidersOn: true });
    await setWithheld(s, 'anthropic', false);

    expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).not.toContain('anthropic');
    expect((await read(s)).chat.providers).toContainEqual(
      expect.objectContaining({ name: 'anthropic', baseFormat: 'anthropic', enabled: false })
    );
  });

  it('keeps the switch of a provider the Organization has off through a change of whether new providers start on', async () => {
    const s = await scene();
    await saveSide(s, 'chat', { providers: [{ name: 'anthropic', baseFormat: 'anthropic', enabled: false }] });
    await saveOrganizationFormat(s, 'anthropic', [{ name: 'anthropic', chatEnabled: false }]);

    await saveSide(s, 'chat', { providers: [], newProvidersOn: false });
    await saveSide(s, 'chat', { providers: [], newProvidersOn: true });
    await saveOrganizationFormat(s, 'anthropic', [{ name: 'anthropic', chatEnabled: true, chatWeight: 1 }]);

    expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).not.toContain('anthropic');
    expect((await read(s)).chat.providers).toContainEqual(
      expect.objectContaining({ name: 'anthropic', baseFormat: 'anthropic', enabled: false })
    );
  });

  it('gives a Duplicate the switches and both settings of its source', async () => {
    const s = await scene();
    await saveSide(s, 'chat', { providers: [{ name: 'anthropic', baseFormat: 'anthropic', enabled: false }] });
    await saveSide(s, 'backend', { providers: [], newProvidersOn: false });

    const copy = await app.get(ProjectService).duplicate(s.projectId, s.tenant.tenantId, undefined, null);

    expect(bifrost.chatKeyOf(copy.id).provider_configs).toEqual(bifrost.chatKeyOf(s.projectId).provider_configs);
    expect(bifrost.backendKeyOf(copy.id).provider_configs).toEqual(bifrost.backendKeyOf(s.projectId).provider_configs);
    expect(await read(s, copy.id)).toEqual(await read(s));
  });

  it('starts an imported Project with every provider on and new ones starting on', async () => {
    const s = await scene();
    await saveSide(s, 'chat', { providers: [{ name: 'anthropic', baseFormat: 'anthropic', enabled: false }] });
    await saveSide(s, 'backend', { providers: [], newProvidersOn: false });

    const imported = await app.get(ProjectService).createImportedProject({
      tenantId: s.tenant.tenantId,
      workspaceId: null,
      folderId: null,
      title: 'Imported',
      timezone: 'UTC',
      agentId,
      importedAgent: null,
      description: null,
      settings: null,
      resources: null,
      appDetails: null,
      schedules: [],
      createdBy: null,
    });

    expect(bifrost.chatKeyOf(imported.id).provider_configs).toEqual(
      bifrost.chatKeyOf(s.otherProjectId).provider_configs
    );
    expect(await read(s, imported.id)).toEqual(await read(s, s.otherProjectId));
  });

  it.each([
    { label: 'Builder chat', kind: 'agent_builder_chat' },
    { label: 'Test Project', kind: 'test' },
  ] as const)(
    'gives a $label no switches, and its keys follow the Organization whatever rows it holds',
    async ({ kind }) => {
      const s = await scene();
      const projectId = await createProject(app, s.tenant, { agentId, createdBy: s.projectAdmin.userId });
      await saveSide(
        s,
        'chat',
        { providers: [{ name: 'anthropic', baseFormat: 'anthropic', enabled: false }] },
        projectId
      );
      await stampProjectKind(projectId, kind);

      await saveOrganizationFormat(s, 'openai', [{ name: 'openai', chatEnabled: true, chatWeight: 1 }]);

      expect(providersOn(bifrost.chatKeyOf(projectId).provider_configs)).toContain('anthropic');
      expect((await readResponse(s, projectId)).statusCode).toBe(404);
      const projectModels = await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/model-providers/reachable-models`,
        headers: s.projectAdmin.headers,
      });
      const organizationModels = await app.inject({
        method: 'GET',
        url: '/api/model-providers/reachable-models',
        headers: s.projectAdmin.headers,
      });
      expect(projectModels.statusCode, projectModels.body).toBe(200);
      expect(projectModels.json()).toEqual(organizationModels.json());
    }
  );
});
