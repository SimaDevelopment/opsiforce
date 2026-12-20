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

const HELM_PROVIDERS = ['openai', 'anthropic', 'custom-openai-1'];
const OPENAI_OFF_FOR_ORGANIZATION = [{ name: 'openai', chatEnabled: false, chatWeight: 0 }];

@Module({
  imports: [ModelProvidersModule],
  controllers: [ProjectModelProvidersController],
  providers: [ProjectModelProvidersService],
})
class OrganizationSaveRoutesModule {}

interface Scene {
  tenant: TenantFixture;
  admin: MemberFixture;
}

interface AffectedBody {
  code: string;
  agents: unknown[];
  projects: { id: string; title: string }[];
}

describe('an Organization card save that a Project’s switches make harmful', () => {
  let bifrost: FakeBifrost;
  let harness: PublicApiTestApp;
  let app: NestFastifyApplication;
  let builtInAgentId: string;

  beforeAll(async () => {
    bifrost = await startFakeBifrost();
    harness = await createPublicApiTestApp(bifrost.env, [OrganizationSaveRoutesModule], [BifrostService]);
    app = harness.app;
    builtInAgentId = await createAgent();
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
      admin: await addMember(app, tenant, ['can_manage_tenant_model_providers', 'can_manage_project_model_providers']),
    };
  }

  async function projectSwitchingOff(s: Scene, title: string, name: string, baseFormat: string): Promise<string> {
    const projectId = await createProject(app, s.tenant, { agentId: builtInAgentId, title });
    const res = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/model-providers/chat`,
      headers: s.admin.headers,
      payload: { providers: [{ name, baseFormat, enabled: false }] },
    });
    expect(res.statusCode, res.body).toBe(200);
    return projectId;
  }

  function saveOpenAi(s: Scene, extra: Record<string, unknown> = {}) {
    return app.inject({
      method: 'PUT',
      url: '/api/model-providers/formats/openai',
      headers: s.admin.headers,
      payload: { providers: OPENAI_OFF_FOR_ORGANIZATION, ...extra },
    });
  }

  async function chatProvidersOf(projectId: string): Promise<string[]> {
    return bifrost
      .chatKeyOf(projectId)
      .provider_configs.map((config) => config.provider)
      .toSorted();
  }

  it('names a Project that kept only the provider being switched off, and changes nothing', async () => {
    const s = await scene();
    const kept = await projectSwitchingOff(s, 'Kept only openai', 'custom-openai-1', 'openai');
    const builderChat = await projectSwitchingOff(s, 'Builder chat', 'custom-openai-1', 'openai');
    await stampProjectKind(builderChat, 'agent_builder_chat');
    await createProject(app, s.tenant, { agentId: builtInAgentId });

    const res = await saveOpenAi(s);

    expect(res.statusCode, res.body).toBe(409);
    const body = res.json<AffectedBody>();
    expect(body.code).toBe('agents_affected');
    expect(body.agents).toEqual([]);
    expect(body.projects).toEqual([{ id: kept, title: 'Kept only openai' }]);
    expect(await chatProvidersOf(kept)).toEqual(['anthropic', 'openai']);
  });

  it('names no Project whose switches leave another provider serving its Agent Model', async () => {
    const s = await scene();
    const project = await projectSwitchingOff(s, 'No anthropic', 'anthropic', 'anthropic');

    const res = await saveOpenAi(s);

    expect(res.statusCode, res.body).toBe(200);
    expect(await chatProvidersOf(project)).toEqual(['custom-openai-1']);
  });

  it('applies the save once the request acknowledges the affected Agents and Projects', async () => {
    const s = await scene();
    const kept = await projectSwitchingOff(s, 'Kept only openai', 'custom-openai-1', 'openai');

    const res = await saveOpenAi(s, { acknowledgeAffectedAgents: true });

    expect(res.statusCode, res.body).toBe(200);
    expect(await chatProvidersOf(kept)).toEqual(['anthropic']);
  });
});
