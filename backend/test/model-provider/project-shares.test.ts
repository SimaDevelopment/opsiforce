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

@Module({
  imports: [ModelProvidersModule],
  controllers: [ProjectModelProvidersController],
  providers: [ProjectModelProvidersService],
})
class ProjectModelProviderRoutesModule {}

interface ProviderView {
  name: string;
  share: number;
  label: string;
}

interface ProjectView {
  chat: { providers: ProviderView[] };
  backend: { providers: ProviderView[] };
}

interface Scene {
  tenant: TenantFixture;
  orgAdmin: MemberFixture;
  projectAdmin: MemberFixture;
  projectId: string;
}

function trafficOf(providers: ProviderView[], name: string) {
  const provider = providers.find((entry) => entry.name === name);
  return provider && { share: provider.share, label: provider.label };
}

describe('the traffic share each provider gets in a Project', () => {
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

  async function scene(openaiFormat: Record<string, unknown>[]): Promise<Scene> {
    const tenant = await createTenant(app);
    const orgAdmin = await addMember(app, tenant, ['can_manage_tenant_model_providers']);
    const weighted = await app.inject({
      method: 'PUT',
      url: '/api/model-providers/formats/openai',
      headers: orgAdmin.headers,
      payload: { providers: openaiFormat },
    });
    expect(weighted.statusCode, weighted.body).toBe(200);
    return {
      tenant,
      orgAdmin,
      projectAdmin: await addMember(app, tenant, ['can_manage_project_model_providers']),
      projectId: await createProject(app, tenant, { agentId }),
    };
  }

  function switchOff(s: Scene, name: string) {
    return app.inject({
      method: 'PUT',
      url: `/api/projects/${s.projectId}/model-providers/chat`,
      headers: s.projectAdmin.headers,
      payload: { providers: [{ name, baseFormat: 'openai', enabled: false }] },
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

  it('splits a format’s traffic by the Organization’s weights among the providers still on for the Project', async () => {
    const s = await scene([
      { name: 'openai', chatEnabled: true, chatWeight: 3 },
      { name: 'custom-openai-1', chatEnabled: true, chatWeight: 1 },
    ]);

    const before = (await read(s)).chat.providers;
    const res = await switchOff(s, 'custom-openai-1');

    expect(trafficOf(before, 'openai')).toEqual({ share: 0.75, label: 'share' });
    expect(trafficOf(before, 'custom-openai-1')).toEqual({ share: 0.25, label: 'share' });
    expect(trafficOf(before, 'anthropic')).toEqual({ share: 1, label: 'share' });
    expect(res.statusCode, res.body).toBe(200);
    const after = res.json<ProjectView>().chat.providers;
    expect(trafficOf(after, 'openai')).toEqual({ share: 1, label: 'share' });
    expect(trafficOf(after, 'custom-openai-1')).toEqual({ share: 0, label: 'off-for-project' });
    expect(trafficOf((await read(s)).backend.providers, 'openai')).toEqual({ share: 1, label: 'share' });
  });

  it('labels a weight-0 provider a Backup while another provider of its format carries traffic', async () => {
    const s = await scene([
      { name: 'openai', chatEnabled: true, chatWeight: 2 },
      { name: 'custom-openai-1', chatEnabled: true, chatWeight: 0 },
    ]);

    const providers = (await read(s)).chat.providers;

    expect(trafficOf(providers, 'openai')).toEqual({ share: 1, label: 'share' });
    expect(trafficOf(providers, 'custom-openai-1')).toEqual({ share: 0, label: 'backup' });
  });

  it('accepts leaving only weight-0 providers in a format, shows the first at 100% and keeps it on the key', async () => {
    const s = await scene([
      { name: 'openai', chatEnabled: true, chatWeight: 0 },
      { name: 'custom-openai-1', chatEnabled: true, chatWeight: 2 },
    ]);

    const res = await switchOff(s, 'custom-openai-1');

    expect(res.statusCode, res.body).toBe(200);
    expect(trafficOf(res.json<ProjectView>().chat.providers, 'openai')).toEqual({ share: 1, label: 'share' });
    expect(bifrost.chatKeyOf(s.projectId).provider_configs).toContainEqual(
      expect.objectContaining({ provider: 'openai', weight: 0 })
    );
  });

  it('gives a provider that cannot serve no share, leaving the split to the others', async () => {
    const s = await scene([
      { name: 'openai', chatEnabled: true, chatWeight: 1 },
      { name: 'custom-openai-1', chatEnabled: true, chatWeight: 1 },
    ]);
    bifrost.loseProvider('custom-openai-1');

    const providers = (await read(s)).chat.providers;

    expect(trafficOf(providers, 'custom-openai-1')).toEqual({ share: 0, label: 'not-serving' });
    expect(trafficOf(providers, 'openai')).toEqual({ share: 1, label: 'share' });
  });
});
