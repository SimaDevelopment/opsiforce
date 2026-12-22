import { resolve } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { agents, projects, skills } from '../../db/schema';
import { AgentProfileService } from '../../src/agent/agent-profile.service';
import type { AgentCaller, AgentRow } from '../../src/agent/agent.types';
import { ProjectService } from '../../src/project/project.service';
import { TEST_PROJECT_KIND } from '../../src/project/project.types';
import { seedLiveAgent } from '../support/agent-fixtures';
import { createExternalServicesTestApp, type ExternalServicesTestApp } from '../support/external-services-app';
import { builtInServiceId } from '../support/external-service-fixtures';
import { addMember, createTenant, type MemberFixture, type TenantFixture } from '../support/project-fixtures';

const PERSONAL_BUILT_INS = resolve(__dirname, 'support/personal-built-ins');
const ACCOUNTS = '/api/external-services/accounts';

async function ownerOnlyUserOf(projectId: string): Promise<string | null> {
  const [row] = await db.select({ owner: projects.ownerOnlyUserId }).from(projects).where(eq(projects.id, projectId));
  return row?.owner ?? null;
}

async function agentRow(agentId: string): Promise<AgentRow> {
  const [row] = await db.select().from(agents).where(eq(agents.id, agentId));
  return { ...row, disabled: false };
}

describe('new Projects from an Agent with a Personal service', () => {
  let harness: ExternalServicesTestApp;
  let app: NestFastifyApplication;
  let diaryId: string;
  let diarySkillId: string;
  let tenant: TenantFixture;
  let manager: MemberFixture;
  let ada: MemberFixture;
  let bob: MemberFixture;
  let agent: AgentRow;

  beforeAll(async () => {
    harness = await createExternalServicesTestApp({ builtInsDir: PERSONAL_BUILT_INS });
    app = harness.app;
    diaryId = await builtInServiceId('fixture-diary');
    const [skill] = await db.select({ id: skills.id }).from(skills).where(eq(skills.externalServiceId, diaryId));
    diarySkillId = skill.id;
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    tenant = await createTenant(app);
    manager = await addMember(app, tenant, ['can_manage_agents', 'can_configure_project_external_services']);
    ada = await addMember(app, tenant);
    bob = await addMember(app, tenant);
    agent = await agentRow((await seedLiveAgent(tenant.tenantId, manager.userId)).id);
    await profiles().setSkill(agent, managerCaller(), diarySkillId, {});
  });

  function profiles(): AgentProfileService {
    return app.get(AgentProfileService);
  }

  function managerCaller(): AgentCaller {
    return { tenantId: tenant.tenantId, userId: manager.userId, canManageAgents: true };
  }

  function setDiarySettings(values: Record<string, unknown>) {
    return profiles().setServiceSettings(
      agent,
      managerCaller(),
      diarySkillId,
      { values },
      { canConfigureProjects: true }
    );
  }

  async function createProjectAs(person: MemberFixture, kind: typeof TEST_PROJECT_KIND | null = null) {
    const project = await app
      .get(ProjectService)
      .create({ agentId: agent.id }, tenant.tenantId, { createdBy: person.userId, kind });
    return project.id;
  }

  function diaryView(person: MemberFixture, projectId: string) {
    return app.inject({
      method: 'GET',
      url: `/api/external-services/projects/${projectId}/environments/${projectId}/services/${diaryId}`,
      headers: person.headers,
    });
  }

  function saveAccount(person: MemberFixture) {
    return app.inject({
      method: 'PUT',
      url: `${ACCOUNTS}/${diaryId}/configuration`,
      headers: person.headers,
      payload: { values: { apiToken: 'diary-token' } },
    });
  }

  function personalAgents(person: MemberFixture) {
    return app.inject({ method: 'GET', url: `${ACCOUNTS}/agents`, headers: person.headers });
  }

  it("lets an Agent manager set a Personal service's Service settings", async () => {
    const listed = await setDiarySettings({ notebook: 'clients' });

    expect(listed.find((skill) => skill.skillId === diarySkillId)?.serviceSettings).toEqual({ notebook: 'clients' });
  });

  it('makes a new Project Owner-only to its creator before they connect, the service asking for their account', async () => {
    await setDiarySettings({ notebook: 'clients' });

    const projectId = await createProjectAs(ada);

    const view = await diaryView(ada, projectId);
    expect(await ownerOnlyUserOf(projectId)).toBe(ada.userId);
    expect(view.statusCode, view.body).toBe(200);
    expect(view.json().projectConfiguration).toMatchObject({ saved: true, values: { notebook: 'clients' } });
    expect(view.json().personalConnect).toEqual({
      state: 'account-required',
      message: 'Connect your Fixture Diary account first',
      accountsLink: `/accounts?service=${diaryId}`,
    });
    expect((await diaryView(bob, projectId)).json()).toMatchObject({
      code: 'project-access-blocked',
      reasons: [{ kind: 'owner-only' }],
    });
  });

  it('makes it Owner-only to whoever creates it, the service ready once they have connected', async () => {
    await setDiarySettings({ notebook: 'clients' });
    expect((await saveAccount(bob)).statusCode).toBe(200);

    const projectId = await createProjectAs(bob);

    expect(await ownerOnlyUserOf(projectId)).toBe(bob.userId);
    expect((await diaryView(bob, projectId)).json().personalConnect).toEqual({ state: 'ready', warning: null });
  });

  it('leaves Projects open when the Agent carries the Personal service without Service settings', async () => {
    const projectId = await createProjectAs(ada);

    expect(await ownerOnlyUserOf(projectId)).toBeNull();
  });

  it("leaves the Agent's Test Project open", async () => {
    await setDiarySettings({ notebook: 'clients' });

    const projectId = await createProjectAs(manager, TEST_PROJECT_KIND);

    expect(await ownerOnlyUserOf(projectId)).toBeNull();
  });

  describe('the new-Project picker', () => {
    it('names the Agents whose Projects open only for the person, with their account status', async () => {
      await setDiarySettings({ notebook: 'clients' });
      const other = await agentRow((await seedLiveAgent(tenant.tenantId, manager.userId)).id);
      await profiles().setSkill(other, managerCaller(), diarySkillId, {});

      const before = await personalAgents(ada);
      expect((await saveAccount(ada)).statusCode).toBe(200);
      const after = await personalAgents(ada);

      expect(before.statusCode, before.body).toBe(200);
      expect(before.json()).toEqual([
        {
          agentId: agent.id,
          accounts: [{ serviceId: diaryId, displayName: 'Fixture Diary', status: 'not-connected' }],
        },
      ]);
      expect(after.json()).toEqual([
        { agentId: agent.id, accounts: [{ serviceId: diaryId, displayName: 'Fixture Diary', status: 'connected' }] },
      ]);
    });

    it('offers no Connect for a service the person is not among the Allowed users of', async () => {
      await setDiarySettings({ notebook: 'clients' });
      const admin = await addMember(app, tenant, ['can_manage_tenant_external_services']);
      const allowed = await app.inject({
        method: 'PUT',
        url: `/api/external-services/services/${diaryId}/allowed-users`,
        headers: admin.headers,
        payload: { selection: { mode: 'selected', userIds: [bob.userId] } },
      });
      expect(allowed.statusCode, allowed.body).toBe(200);

      const res = await personalAgents(ada);

      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual([]);
    });

    it("leaves out another Organization's Agents", async () => {
      await setDiarySettings({ notebook: 'clients' });
      const elsewhere = await addMember(app, await createTenant(app));

      const res = await personalAgents(elsewhere);

      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual([]);
    });
  });
});
