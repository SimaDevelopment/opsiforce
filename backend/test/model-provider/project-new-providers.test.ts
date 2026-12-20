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

describe('whether a Project switches on providers the Organization adds later', () => {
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
      projectId: await createProject(app, tenant, { agentId }),
      otherProjectId: await createProject(app, tenant, { agentId }),
    };
  }

  function saveSide(s: Scene, side: string, payload: Record<string, unknown>) {
    return app.inject({
      method: 'PUT',
      url: `/api/projects/${s.projectId}/model-providers/${side}`,
      headers: s.projectAdmin.headers,
      payload,
    });
  }

  async function read(s: Scene): Promise<ProjectView> {
    const res = await app.inject({
      method: 'GET',
      url: `/api/projects/${s.projectId}/model-providers`,
      headers: s.projectAdmin.headers,
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<ProjectView>();
  }

  function saveOrganizationFormat(s: Scene, format: string, providers: Record<string, unknown>[]) {
    return app.inject({
      method: 'PUT',
      url: `/api/model-providers/formats/${format}`,
      headers: s.orgAdmin.headers,
      payload: { providers },
    });
  }

  async function addOrganizationProvider(s: Scene, name: string): Promise<void> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/model-providers',
      headers: s.orgAdmin.headers,
      payload: { baseFormat: 'openai', kind: 'official-api-key', name, key: 'sk-live-later' },
    });
    expect(res.statusCode, res.body).toBe(201);
  }

  it('takes new providers on both sides by default', async () => {
    const s = await scene();

    const view = await read(s);

    expect(view.chat.newProvidersOn).toBe(true);
    expect(view.backend.newProvidersOn).toBe(true);
  });

  it('changes no switch and no key when the setting changes, in either direction', async () => {
    const s = await scene();
    await saveSide(s, 'chat', { providers: [{ name: 'anthropic', baseFormat: 'anthropic', enabled: false }] });
    const viewBefore = await read(s);
    const chatBefore = bifrost.chatKeyOf(s.projectId).provider_configs;
    const backendBefore = bifrost.backendKeyOf(s.projectId).provider_configs;

    const unticked = await saveSide(s, 'chat', { providers: [], newProvidersOn: false });

    expect(unticked.statusCode, unticked.body).toBe(200);
    expect(unticked.json<ProjectView>().chat).toEqual({ ...viewBefore.chat, newProvidersOn: false });
    expect(unticked.json<ProjectView>().backend).toEqual(viewBefore.backend);
    expect(bifrost.chatKeyOf(s.projectId).provider_configs).toEqual(chatBefore);
    expect(bifrost.backendKeyOf(s.projectId).provider_configs).toEqual(backendBefore);

    const ticked = await saveSide(s, 'chat', { providers: [], newProvidersOn: true });

    expect(ticked.statusCode, ticked.body).toBe(200);
    expect(ticked.json<ProjectView>().chat).toEqual(viewBefore.chat);
    expect(bifrost.chatKeyOf(s.projectId).provider_configs).toEqual(chatBefore);
  });

  it('lists a provider the Organization adds afterwards switched off and keeps it out of the key while unticked', async () => {
    const s = await scene();
    await saveSide(s, 'chat', { providers: [], newProvidersOn: false });

    await addOrganizationProvider(s, 'later-key');

    const bifrostName = `${s.tenant.name}-later-key`;
    expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).not.toContain(bifrostName);
    expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).toEqual(
      expect.arrayContaining(['openai', 'anthropic'])
    );
    expect(providersOn(bifrost.backendKeyOf(s.projectId).provider_configs)).toContain(bifrostName);
    expect(providersOn(bifrost.chatKeyOf(s.otherProjectId).provider_configs)).toContain(bifrostName);
    const view = await read(s);
    expect(view.chat.providers).toContainEqual(
      expect.objectContaining({ name: 'later-key', baseFormat: 'openai', enabled: false })
    );
    expect(view.backend.providers).toContainEqual(
      expect.objectContaining({ name: 'later-key', baseFormat: 'openai', enabled: true })
    );
  });

  it('routes to a provider the Organization adds afterwards while ticked', async () => {
    const s = await scene();
    await saveSide(s, 'chat', { providers: [], newProvidersOn: false });
    await saveSide(s, 'chat', { providers: [], newProvidersOn: true });

    await addOrganizationProvider(s, 'later-key');

    expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).toContain(`${s.tenant.name}-later-key`);
    expect((await read(s)).chat.providers).toContainEqual(
      expect.objectContaining({ name: 'later-key', baseFormat: 'openai', enabled: true })
    );
  });

  it('returns a provider the Organization switches off and on again only where the Project’s switch is on', async () => {
    const s = await scene();
    await saveSide(s, 'chat', { providers: [], newProvidersOn: false });
    const switchedOff = await saveSide(s, 'chat', {
      providers: [{ name: 'openai', baseFormat: 'openai', enabled: false }],
      acknowledgeAgentWarning: true,
    });
    expect(switchedOff.statusCode, switchedOff.body).toBe(200);

    await saveOrganizationFormat(s, 'anthropic', [{ name: 'anthropic', chatEnabled: false }]);
    await saveOrganizationFormat(s, 'openai', [{ name: 'openai', chatEnabled: false }]);
    await saveOrganizationFormat(s, 'anthropic', [{ name: 'anthropic', chatEnabled: true, chatWeight: 1 }]);
    await saveOrganizationFormat(s, 'openai', [{ name: 'openai', chatEnabled: true, chatWeight: 1 }]);

    expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).toContain('anthropic');
    expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).not.toContain('openai');
    expect(providersOn(bifrost.chatKeyOf(s.otherProjectId).provider_configs)).toEqual(
      expect.arrayContaining(['openai', 'anthropic'])
    );
  });

  it('starts a provider the Organization has off while the setting changes from the new setting', async () => {
    const s = await scene();
    await saveOrganizationFormat(s, 'anthropic', [{ name: 'anthropic', chatEnabled: false }]);

    await saveSide(s, 'chat', { providers: [], newProvidersOn: false });
    await saveOrganizationFormat(s, 'anthropic', [{ name: 'anthropic', chatEnabled: true, chatWeight: 1 }]);

    expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).not.toContain('anthropic');
    expect((await read(s)).chat.providers).toContainEqual(
      expect.objectContaining({ name: 'anthropic', baseFormat: 'anthropic', enabled: false })
    );
  });

  it('refuses a setting that is not true or false', async () => {
    const s = await scene();

    const res = await saveSide(s, 'chat', { providers: [], newProvidersOn: 'no' });

    expect(res.statusCode).toBe(400);
    expect((await read(s)).chat.newProvidersOn).toBe(true);
  });
});
