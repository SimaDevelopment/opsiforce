import { Module } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { agentProfiles } from '../../db/schema';
import { AgentController } from '../../src/agent/agent.controller';
import { BifrostService } from '../../src/bifrost/bifrost.service';
import { ModelProvidersModule } from '../../src/model-provider/model-provider.module';
import { ProjectModelProvidersController } from '../../src/project/project-model-providers.controller';
import { ProjectModelProvidersService } from '../../src/project/project-model-providers.service';
import { seedLiveAgent } from '../support/agent-fixtures';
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
const DEFAULT_AGENT_MODEL = 'openai/gpt-6.1-sol';
const OPENAI_OFF = [
  { name: 'openai', baseFormat: 'openai', enabled: false },
  { name: 'custom-openai-1', baseFormat: 'openai', enabled: false },
];

@Module({
  imports: [ModelProvidersModule],
  controllers: [ProjectModelProvidersController, AgentController],
  providers: [ProjectModelProvidersService],
})
class ProjectReachabilityRoutesModule {}

function providersOn(configs: { provider: string }[]): string[] {
  return configs.map((config) => config.provider);
}

function formatsOf(refs: string[]): string[] {
  return [...new Set(refs.map((ref) => ref.slice(0, ref.indexOf('/'))))].toSorted();
}

interface Scene {
  tenant: TenantFixture;
  projectAdmin: MemberFixture;
  member: MemberFixture;
  projectId: string;
  otherProjectId: string;
}

interface AgentWarning {
  code: string;
  message: string;
  agentModel: { id: string; name: string } | null;
  dictation: boolean;
}

describe('the models a Project can reach', () => {
  let bifrost: FakeBifrost;
  let harness: PublicApiTestApp;
  let app: NestFastifyApplication;
  let builtInAgentId: string;

  beforeAll(async () => {
    bifrost = await startFakeBifrost();
    harness = await createPublicApiTestApp(bifrost.env, [ProjectReachabilityRoutesModule], [BifrostService]);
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

  async function scene(agentModel?: string): Promise<Scene> {
    const tenant = await createTenant(app);
    const projectAdmin = await addMember(app, tenant, ['can_manage_project_model_providers']);
    let agentId = builtInAgentId;
    if (agentModel) {
      const agent = await seedLiveAgent(tenant.tenantId, projectAdmin.userId);
      await db.update(agentProfiles).set({ model: agentModel }).where(eq(agentProfiles.agentId, agent.id));
      agentId = agent.id;
    }
    return {
      tenant,
      projectAdmin,
      member: await addMember(app, tenant, []),
      projectId: await createProject(app, tenant, { agentId }),
      otherProjectId: await createProject(app, tenant, { agentId }),
    };
  }

  function saveSide(s: Scene, side: string, providers: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
    return app.inject({
      method: 'PUT',
      url: `/api/projects/${s.projectId}/model-providers/${side}`,
      headers: s.projectAdmin.headers,
      payload: { providers, ...extra },
    });
  }

  async function reachableModels(projectId: string, member: MemberFixture): Promise<string[]> {
    const res = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/model-providers/reachable-models`,
      headers: member.headers,
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<string[]>();
  }

  async function profileCatalogFormats(member: MemberFixture): Promise<string[]> {
    const res = await app.inject({ method: 'GET', url: '/api/agents/models', headers: member.headers });
    expect(res.statusCode, res.body).toBe(200);
    return res
      .json<{ id: string }[]>()
      .map((provider) => provider.id)
      .toSorted();
  }

  describe('the Project’s reachable-models read', () => {
    it('drops, for any member who can see the Project, the models of a format its Agent switched off', async () => {
      const s = await scene();

      const saved = await saveSide(s, 'chat', [{ name: 'anthropic', baseFormat: 'anthropic', enabled: false }]);

      expect(saved.statusCode, saved.body).toBe(200);
      const models = await reachableModels(s.projectId, s.member);
      expect(models).toContain(DEFAULT_AGENT_MODEL);
      expect(formatsOf(models)).toEqual(['openai']);
      expect(formatsOf(await reachableModels(s.otherProjectId, s.member))).toEqual(['anthropic', 'openai']);
    });

    it('ignores the Project’s App switches', async () => {
      const s = await scene();

      const saved = await saveSide(s, 'backend', [{ name: 'anthropic', baseFormat: 'anthropic', enabled: false }]);

      expect(saved.statusCode, saved.body).toBe(200);
      expect(formatsOf(await reachableModels(s.projectId, s.member))).toEqual(['anthropic', 'openai']);
    });

    it('is refused for a Project of another Organization', async () => {
      const s = await scene();
      const outsider = await addMember(app, await createTenant(app), []);

      const res = await app.inject({
        method: 'GET',
        url: `/api/projects/${s.projectId}/model-providers/reachable-models`,
        headers: outsider.headers,
      });

      expect(res.statusCode).toBe(404);
    });

    it('leaves the Agent Profile model catalog Organization-wide', async () => {
      const s = await scene();

      await saveSide(s, 'chat', [{ name: 'anthropic', baseFormat: 'anthropic', enabled: false }]);

      expect(await profileCatalogFormats(s.member)).toEqual(['anthropic', 'openai']);
    });
  });

  describe('the Agent warning', () => {
    it('names the Agent Model and dictation, and changes nothing until acknowledged', async () => {
      const s = await scene();
      const before = bifrost.chatKeyOf(s.projectId).provider_configs;

      const res = await saveSide(s, 'chat', OPENAI_OFF);

      expect(res.statusCode).toBe(409);
      const warning = res.json<AgentWarning>();
      expect(warning).toMatchObject({ code: 'project_agent_affected', dictation: true });
      expect(warning.agentModel?.id).toBe(DEFAULT_AGENT_MODEL);
      expect(warning.message).toContain(warning.agentModel?.name);
      expect(warning.message).toContain('dictation');
      expect(bifrost.chatKeyOf(s.projectId).provider_configs).toEqual(before);
      expect(formatsOf(await reachableModels(s.projectId, s.member))).toEqual(['anthropic', 'openai']);
    });

    it('applies the save once acknowledged', async () => {
      const s = await scene();

      const res = await saveSide(s, 'chat', OPENAI_OFF, { acknowledgeAgentWarning: true });

      expect(res.statusCode, res.body).toBe(200);
      expect(providersOn(bifrost.chatKeyOf(s.projectId).provider_configs)).toEqual(['anthropic']);
      expect(formatsOf(await reachableModels(s.projectId, s.member))).toEqual(['anthropic']);
    });

    it('warns about dictation alone while another provider still serves the Agent Model', async () => {
      const s = await scene();

      const res = await saveSide(s, 'chat', [{ name: 'openai', baseFormat: 'openai', enabled: false }]);

      expect(res.statusCode).toBe(409);
      expect(res.json<AgentWarning>()).toMatchObject({ agentModel: null, dictation: true });
    });

    it('names a Custom Agent’s model from its profile', async () => {
      const s = await scene('anthropic/claude-sonnet-5');

      const res = await saveSide(s, 'chat', [{ name: 'anthropic', baseFormat: 'anthropic', enabled: false }]);

      expect(res.statusCode).toBe(409);
      expect(res.json<AgentWarning>()).toMatchObject({ dictation: false });
      expect(res.json<AgentWarning>().agentModel?.id).toBe('anthropic/claude-sonnet-5');
    });

    it('does not warn when the Agent keeps its model and dictation', async () => {
      const s = await scene();

      const res = await saveSide(s, 'chat', [{ name: 'anthropic', baseFormat: 'anthropic', enabled: false }]);

      expect(res.statusCode, res.body).toBe(200);
    });
  });

  describe('the App warning', () => {
    it('saves and warns when a format is left with no provider for the App', async () => {
      const s = await scene();

      const res = await saveSide(s, 'backend', [{ name: 'openai', baseFormat: 'openai', enabled: false }]);

      expect(res.statusCode, res.body).toBe(200);
      expect(res.json<{ appFormatsLost: string[] }>().appFormatsLost).toEqual(['openai']);
      expect(providersOn(bifrost.backendKeyOf(s.projectId).provider_configs)).toEqual(['anthropic']);
    });

    it('answers no lost format while every format keeps a provider', async () => {
      const s = await scene();

      const res = await saveSide(s, 'backend', [{ name: 'openai', baseFormat: 'openai', enabled: true }]);

      expect(res.statusCode, res.body).toBe(200);
      expect(res.json<{ appFormatsLost: string[] }>().appFormatsLost).toEqual([]);
    });
  });
});
