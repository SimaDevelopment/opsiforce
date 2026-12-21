import { and, asc, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { meterSettingChanges } from '../../db/schema';
import {
  addMember,
  createProject,
  createTenant,
  privateWorkspaceIdOf,
  type MemberFixture,
  type TenantFixture,
} from '../support/project-fixtures';
import { startFakeExaMcp, type FakeExaMcp } from '../support/fake-exa-mcp';
import { startSearchApp, type SearchApp, type SearchingProject } from '../support/search-app';

const PLATFORM_START = {
  meter: 'websearch',
  tenantAllowance: null,
  projectAllowance: null,
  projectBurst: null,
  projectRefillPerSecond: null,
  platformRatePerSecond: null,
};

function changesOf(scope: 'platform' | 'tenant' | 'project', scopeId: string | null) {
  return db
    .select()
    .from(meterSettingChanges)
    .where(
      scopeId === null
        ? eq(meterSettingChanges.scope, scope)
        : and(eq(meterSettingChanges.scope, scope), eq(meterSettingChanges.scopeId, scopeId))
    )
    .orderBy(asc(meterSettingChanges.changedAt));
}

describe('Meter Allowance and Rate limit settings', () => {
  let exa: FakeExaMcp;
  let searchApp: SearchApp;
  let admin: MemberFixture;

  beforeAll(async () => {
    exa = await startFakeExaMcp();
    searchApp = await startSearchApp(exa);
    admin = await addMember(searchApp.app, await createTenant(searchApp.app), ['can_manage_platform_defaults']);
  });

  afterEach(async () => {
    const { meter: _meter, ...start } = PLATFORM_START;
    expect((await patchPlatform(admin.headers, start)).statusCode).toBe(200);
  });

  afterAll(async () => {
    await searchApp?.harness.close();
    await exa?.close();
  });

  function inject(method: 'GET' | 'PUT' | 'PATCH' | 'DELETE', url: string, headers: object, payload?: object) {
    return searchApp.app.inject({
      method,
      url,
      headers: headers as Record<string, string>,
      ...(payload ? { payload } : {}),
    });
  }

  function patchPlatform(headers: object, payload: object) {
    return inject('PATCH', '/api/meters/platform/websearch', headers, payload);
  }

  function tenantSettings(tenant: TenantFixture) {
    return inject('GET', `/api/meters/tenants/${tenant.tenantId}/websearch`, admin.headers);
  }

  function setTenant(tenant: TenantFixture, setting: string, value: number | null) {
    return inject('PUT', `/api/meters/tenants/${tenant.tenantId}/websearch/${setting}`, admin.headers, { value });
  }

  async function projectOwner(project: SearchingProject) {
    return addMember(searchApp.app, project.tenant, ['can_manage_project_budget_settings']);
  }

  async function projectUsage(project: SearchingProject) {
    const owner = await projectOwner(project);
    return inject('GET', `/api/meters/projects/${project.projectId}/websearch`, owner.headers);
  }

  async function setProjectAllowance(project: SearchingProject, value: number, owner?: MemberFixture) {
    const { headers } = owner ?? (await projectOwner(project));
    return inject('PUT', `/api/meters/projects/${project.projectId}/websearch/allowance`, headers, { value });
  }

  it('starts every Project at 3,000 searches a month with no Organization ceiling and the platform Rate limits', async () => {
    const res = await inject('GET', '/api/meters/platform', admin.headers);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([PLATFORM_START]);
  });

  it('lets only platform admins view and change the platform values', async () => {
    const owner = await addMember(searchApp.app, await createTenant(searchApp.app), ['can_manage_tenant_budget']);

    expect((await inject('GET', '/api/meters/platform', owner.headers)).statusCode).toBe(403);
    expect((await patchPlatform(owner.headers, { projectAllowance: 5 })).statusCode).toBe(403);
  });

  it('records every change to a platform value: who, which value, from what, to what and when', async () => {
    const before = new Date();

    const res = await patchPlatform(admin.headers, { projectAllowance: 500, platformRatePerSecond: 2.5 });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ...PLATFORM_START, projectAllowance: 500, platformRatePerSecond: 2.5 });
    const changes = (await changesOf('platform', null)).filter((change) => change.changedAt >= before);
    expect(changes.slice(0, 2)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          changedBy: admin.keycloakId,
          scope: 'platform',
          scopeId: null,
          meter: 'websearch',
          setting: 'project_allowance',
          fromValue: null,
          fromInherited: false,
          toValue: 500,
          toInherited: false,
        }),
        expect.objectContaining({
          setting: 'platform_rate_per_second',
          fromValue: null,
          toValue: 2.5,
        }),
      ])
    );
  });

  it('refuses a platform value that is not a valid count or rate', async () => {
    expect((await patchPlatform(admin.headers, { projectAllowance: -1 })).statusCode).toBe(400);
    expect((await patchPlatform(admin.headers, { projectBurst: 0 })).statusCode).toBe(400);
    expect((await patchPlatform(admin.headers, { projectRefillPerSecond: 0 })).statusCode).toBe(400);
    expect((await patchPlatform(admin.headers, { projectAllowance: 3_000_000_000 })).statusCode).toBe(400);
    expect((await patchPlatform(admin.headers, { projectBurst: 10_000_000 })).statusCode).toBe(400);
    expect((await patchPlatform(admin.headers, { projectRefillPerSecond: 1e-20 })).statusCode).toBe(400);
    expect((await patchPlatform(admin.headers, { platformRatePerSecond: 1e20 })).statusCode).toBe(400);
  });

  it("refuses a Project's own Allowance beyond what a monthly count can hold", async () => {
    const project = await searchApp.createGatewayKey();

    expect((await setProjectAllowance(project, 3_000_000_000)).statusCode).toBe(400);
  });

  it('makes an Organization follow the platform values live until it has its own, and follow them again once that is cleared', async () => {
    const tenant = await createTenant(searchApp.app);

    await patchPlatform(admin.headers, { tenantAllowance: 900, projectBurst: 20 });
    expect((await tenantSettings(tenant)).json()).toMatchObject({
      tenantAllowance: { value: 900, source: 'platform' },
      projectBurst: { value: 20, source: 'platform' },
    });

    expect((await setTenant(tenant, 'tenantAllowance', null)).statusCode).toBe(200);
    expect((await setTenant(tenant, 'projectBurst', 5)).statusCode).toBe(200);
    expect((await tenantSettings(tenant)).json()).toMatchObject({
      tenantAllowance: { value: null, source: 'tenant' },
      projectBurst: { value: 5, source: 'tenant' },
    });

    const cleared = await inject(
      'DELETE',
      `/api/meters/tenants/${tenant.tenantId}/websearch/tenantAllowance`,
      admin.headers
    );
    expect(cleared.json()).toMatchObject({ tenantAllowance: { value: 900, source: 'platform' } });
    expect(
      (await changesOf('tenant', tenant.tenantId)).map((change) => [
        change.setting,
        change.fromValue,
        change.fromInherited,
        change.toValue,
        change.toInherited,
      ])
    ).toEqual([
      ['tenant_allowance', null, true, null, false],
      ['project_burst', null, true, 5, false],
      ['tenant_allowance', null, false, null, true],
    ]);
  });

  it('keeps the platform-wide Rate limit a platform value an Organization cannot override', async () => {
    const tenant = await createTenant(searchApp.app);

    expect((await setTenant(tenant, 'platformRatePerSecond', 100)).statusCode).toBe(404);
  });

  it("makes a Project follow its Organization's Project default unless it is set lower, and refuses a higher value with the reason", async () => {
    const project = await searchApp.createGatewayKey();
    await setTenant(project.tenant, 'projectAllowance', 50);

    expect((await projectUsage(project)).json()).toMatchObject({
      allowance: { value: 50, source: 'tenant' },
      used: 0,
      period: new Date().toISOString().slice(0, 7),
    });

    const tooHigh = await setProjectAllowance(project, 51);
    expect(tooHigh.statusCode).toBe(422);
    expect(tooHigh.json().message).toBe(
      "A Project's Web search Allowance can only be lower than its Organization's Project default of 50 searches a month."
    );

    const owner = await projectOwner(project);
    const lower = await setProjectAllowance(project, 20, owner);
    expect(lower.statusCode).toBe(200);
    expect(lower.json()).toMatchObject({ allowance: { value: 20, source: 'project' } });

    const cleared = await inject(
      'DELETE',
      `/api/meters/projects/${project.projectId}/websearch/allowance`,
      owner.headers
    );
    expect(cleared.json()).toMatchObject({ allowance: { value: 50, source: 'tenant' } });
    expect(
      (await changesOf('project', project.projectId)).map((change) => [
        change.changedBy,
        change.fromValue,
        change.toValue,
        change.toInherited,
      ])
    ).toEqual([
      [owner.keycloakId, null, 20, false],
      [owner.keycloakId, 20, null, true],
    ]);
  });

  it("follows a lowered Project default when it drops below a Project's own Allowance", async () => {
    const project = await searchApp.createGatewayKey();
    await setTenant(project.tenant, 'projectAllowance', 50);
    await setProjectAllowance(project, 40);

    await setTenant(project.tenant, 'projectAllowance', 30);

    expect((await projectUsage(project)).json()).toMatchObject({
      allowance: { value: 30, source: 'tenant' },
      ownAllowance: 40,
    });

    const { headers } = await projectOwner(project);
    const cleared = await inject('DELETE', `/api/meters/projects/${project.projectId}/websearch/allowance`, headers);
    expect(cleared.json()).toMatchObject({ allowance: { value: 30, source: 'tenant' }, ownAllowance: null });

    await setTenant(project.tenant, 'projectAllowance', 50);
    expect((await projectUsage(project)).json()).toMatchObject({
      allowance: { value: 50, source: 'tenant' },
      ownAllowance: null,
    });
  });

  it('records concurrent changes to one setting as a chain, each from the value the other left', async () => {
    const project = await searchApp.createGatewayKey();
    const owner = await projectOwner(project);
    const before = new Date();

    await Promise.all([
      setProjectAllowance(project, 20, owner),
      setProjectAllowance(project, 10, owner),
      patchPlatform(admin.headers, { projectBurst: 200 }),
      patchPlatform(admin.headers, { projectBurst: 300 }),
    ]);

    const projectChanges = await changesOf('project', project.projectId);
    const platformChanges = (await changesOf('platform', null)).filter(
      (change) => change.setting === 'project_burst' && change.changedAt >= before
    );
    for (const changes of [projectChanges, platformChanges]) {
      expect(changes).toHaveLength(2);
      const first = changes.find((change) => change.fromValue === null);
      const second = changes.find((change) => change !== first);
      expect(second?.fromValue).toBe(first?.toValue);
    }
  });

  it("hides another Organization's Project", async () => {
    const project = await searchApp.createGatewayKey();
    const outsider = await addMember(searchApp.app, await createTenant(searchApp.app), [
      'can_manage_project_budget_settings',
    ]);

    const res = await inject('PUT', `/api/meters/projects/${project.projectId}/websearch/allowance`, outsider.headers, {
      value: 1,
    });

    expect(res.statusCode).toBe(404);
  });

  it("refuses a Project in someone else's Personal Workspace to a member of the same Organization", async () => {
    const tenant = await createTenant(searchApp.app);
    const author = await addMember(searchApp.app, tenant);
    const projectId = await createProject(searchApp.app, tenant, {
      workspaceId: await privateWorkspaceIdOf(searchApp.app, tenant, author),
      createdBy: author.userId,
    });
    const colleague = await addMember(searchApp.app, tenant, [
      'can_manage_project_budget_settings',
      'can_manage_tenant_budget',
    ]);
    const url = `/api/meters/projects/${projectId}/websearch`;

    expect((await inject('GET', url, colleague.headers)).statusCode).toBe(404);
    expect((await inject('PUT', `${url}/allowance`, colleague.headers, { value: 1 })).statusCode).toBe(404);
    expect((await inject('DELETE', `${url}/allowance`, colleague.headers)).statusCode).toBe(404);
    expect(await changesOf('project', projectId)).toEqual([]);
  });
});
