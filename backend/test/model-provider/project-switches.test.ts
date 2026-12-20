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

const HELM_PROVIDERS = ['openai', 'anthropic', 'custom-openai-1'];
const CATALOG_WIDE = { allowed_models: ['*'], key_ids: ['*'] };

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
  member: MemberFixture;
  projectId: string;
  otherProjectId: string;
}

interface SideView {
  providers: { name: string; baseFormat: string | null; enabled: boolean }[];
}

interface ProjectView {
  chat: SideView;
  backend: SideView;
}

describe('a Project’s Model provider switches', () => {
  let bifrost: FakeBifrost;
  let harness: PublicApiTestApp;
  let app: NestFastifyApplication;
  let agentId: string;

  beforeAll(async () => {
    bifrost = await startFakeBifrost();
    harness = await createPublicApiTestApp(bifrost.env, [ProjectModelProviderRoutesModule], [BifrostService]);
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
  });

  async function scene(): Promise<Scene> {
    const tenant = await createTenant(app);
    return {
      tenant,
      orgAdmin: await addMember(app, tenant, ['can_manage_tenant_model_providers']),
      projectAdmin: await addMember(app, tenant, ['can_manage_project_model_providers']),
      member: await addMember(app, tenant, []),
      projectId: await createProject(app, tenant, { agentId }),
      otherProjectId: await createProject(app, tenant, { agentId }),
    };
  }

  function saveSide(projectId: string, side: string, member: MemberFixture, providers: Record<string, unknown>[]) {
    return app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/model-providers/${side}`,
      headers: member.headers,
      payload: { providers },
    });
  }

  async function read(projectId: string, member: MemberFixture): Promise<ProjectView> {
    const res = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/model-providers`,
      headers: member.headers,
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

  it('lists, per side, each provider the Organization has on, switched on, to any member who can see the Project', async () => {
    const s = await scene();

    const view = await read(s.projectId, s.member);

    expect(view.chat.providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'openai', baseFormat: 'openai', enabled: true }),
        expect.objectContaining({ name: 'anthropic', baseFormat: 'anthropic', enabled: true }),
      ])
    );
    expect(view.backend.providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'openai', baseFormat: 'openai', enabled: true }),
        expect.objectContaining({ name: 'anthropic', baseFormat: 'anthropic', enabled: true }),
      ])
    );
    expect(view.backend.providers.map((provider) => provider.name)).not.toContain('custom-openai-1');
  });

  it('removes a provider switched off for the Agent from that Project’s chat key only', async () => {
    const s = await scene();
    const backendBefore = bifrost.backendKeyOf(s.projectId).provider_configs;
    const otherChatBefore = bifrost.chatKeyOf(s.otherProjectId).provider_configs;

    const res = await saveSide(s.projectId, 'chat', s.projectAdmin, [
      { name: 'anthropic', baseFormat: 'anthropic', enabled: false },
    ]);

    expect(res.statusCode, res.body).toBe(200);
    expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).not.toContain('anthropic');
    expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).toContain('openai');
    expect(bifrost.backendKeyOf(s.projectId).provider_configs).toEqual(backendBefore);
    expect(bifrost.chatKeyOf(s.otherProjectId).provider_configs).toEqual(otherChatBefore);
    const view = res.json<ProjectView>();
    expect(view.chat.providers).toContainEqual(
      expect.objectContaining({ name: 'anthropic', baseFormat: 'anthropic', enabled: false })
    );
    expect(view.backend.providers).toContainEqual(
      expect.objectContaining({ name: 'anthropic', baseFormat: 'anthropic', enabled: true })
    );
    expect((await read(s.projectId, s.member)).chat.providers).toContainEqual(
      expect.objectContaining({ name: 'anthropic', baseFormat: 'anthropic', enabled: false })
    );
  });

  it('keeps the switches a save leaves out, so two members’ saves both hold', async () => {
    const s = await scene();

    await saveSide(s.projectId, 'backend', s.projectAdmin, [
      { name: 'anthropic', baseFormat: 'anthropic', enabled: false },
    ]);
    const res = await saveSide(s.projectId, 'backend', s.projectAdmin, [
      { name: 'openai', baseFormat: 'openai', enabled: false },
    ]);

    expect(res.statusCode, res.body).toBe(200);
    expect(providersOn(bifrost.backendKeyOf(s.projectId).provider_configs)).not.toContain('anthropic');
    expect(providersOn(bifrost.backendKeyOf(s.projectId).provider_configs)).not.toContain('openai');
  });

  it('removes a provider switched off for the App from that Project’s backend key only', async () => {
    const s = await scene();
    const chatBefore = bifrost.chatKeyOf(s.projectId).provider_configs;

    const res = await saveSide(s.projectId, 'backend', s.projectAdmin, [
      { name: 'openai', baseFormat: 'openai', enabled: false },
      { name: 'anthropic', baseFormat: 'anthropic', enabled: true },
    ]);

    expect(res.statusCode, res.body).toBe(200);
    expect(bifrost.backendKeyOf(s.projectId).provider_configs).toEqual([
      { provider: 'anthropic', weight: 1, ...CATALOG_WIDE },
    ]);
    expect(bifrost.chatKeyOf(s.projectId).provider_configs).toEqual(chatBefore);
    expect(providersOn(bifrost.backendKeyOf(s.otherProjectId).provider_configs)).toContain('openai');
  });

  it('restores a provider switched back on at the Organization’s weight', async () => {
    const s = await scene();
    const weighted = await saveOrganizationFormat(s, 'anthropic', [
      { name: 'anthropic', chatEnabled: true, chatWeight: 7 },
    ]);
    expect(weighted.statusCode, weighted.body).toBe(200);
    await saveSide(s.projectId, 'chat', s.projectAdmin, [
      { name: 'anthropic', baseFormat: 'anthropic', enabled: false },
    ]);

    const res = await saveSide(s.projectId, 'chat', s.projectAdmin, [
      { name: 'anthropic', baseFormat: 'anthropic', enabled: true },
    ]);

    expect(res.statusCode, res.body).toBe(200);
    expect(bifrost.chatKeyOf(s.projectId).provider_configs).toContainEqual({
      provider: 'anthropic',
      weight: 7,
      ...CATALOG_WIDE,
    });
  });

  it('lets the Organization switching a provider off win over a Project that has it on', async () => {
    const s = await scene();
    await saveSide(s.projectId, 'chat', s.projectAdmin, [
      { name: 'anthropic', baseFormat: 'anthropic', enabled: true },
    ]);

    const off = await saveOrganizationFormat(s, 'anthropic', [{ name: 'anthropic', chatEnabled: false }]);

    expect(off.statusCode, off.body).toBe(200);
    expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).not.toContain('anthropic');
    expect((await read(s.projectId, s.member)).chat.providers.map((provider) => provider.name)).not.toContain(
      'anthropic'
    );
  });

  it('keeps a Project’s switch-off when the Organization switches the provider off and on again', async () => {
    const s = await scene();
    await saveSide(s.projectId, 'chat', s.projectAdmin, [
      { name: 'anthropic', baseFormat: 'anthropic', enabled: false },
    ]);

    await saveOrganizationFormat(s, 'anthropic', [{ name: 'anthropic', chatEnabled: false }]);
    const on = await saveOrganizationFormat(s, 'anthropic', [{ name: 'anthropic', chatEnabled: true, chatWeight: 1 }]);

    expect(on.statusCode, on.body).toBe(200);
    expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).not.toContain('anthropic');
    expect(providersOn(bifrost.chatKeyOf(s.otherProjectId).provider_configs)).toContain('anthropic');
  });

  it('refuses switching on a provider the Organization has off, and sending a weight', async () => {
    const s = await scene();
    await saveOrganizationFormat(s, 'anthropic', [{ name: 'anthropic', chatEnabled: false }]);
    const before = bifrost.chatKeyOf(s.projectId).provider_configs;

    const orgOff = await saveSide(s.projectId, 'chat', s.projectAdmin, [
      { name: 'anthropic', baseFormat: 'anthropic', enabled: true },
    ]);
    const weighted = await saveSide(s.projectId, 'chat', s.projectAdmin, [
      { name: 'openai', baseFormat: 'openai', enabled: true, chatWeight: 5 },
    ]);

    expect(orgOff.statusCode).toBe(400);
    expect(weighted.statusCode).toBe(400);
    expect(bifrost.chatKeyOf(s.projectId).provider_configs).toEqual(before);
  });

  it('refuses a save to a member without the permission, leaving the key as it was', async () => {
    const s = await scene();
    const before = bifrost.chatKeyOf(s.projectId).provider_configs;

    const res = await saveSide(s.projectId, 'chat', s.orgAdmin, [
      { name: 'anthropic', baseFormat: 'anthropic', enabled: false },
    ]);

    expect(res.statusCode).toBe(403);
    expect(bifrost.chatKeyOf(s.projectId).provider_configs).toEqual(before);
  });
});
