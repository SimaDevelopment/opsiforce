import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { meterEvents, meterUsage, type MeterEventOutcomeValue } from '../../db/schema';
import {
  addMember,
  addNamedEnvironment,
  createProject,
  createTenant,
  privateWorkspaceIdOf,
  type MemberFixture,
  type TenantFixture,
} from '../support/project-fixtures';
import { startFakeExaMcp, type FakeExaMcp } from '../support/fake-exa-mcp';
import { currentPeriod } from '../support/meter-period';
import { startSearchApp, type SearchApp } from '../support/search-app';

interface SeededSearch {
  outcome: MeterEventOutcomeValue;
  projectEnvironmentId?: string;
  latencyMs?: number | null;
  costMicrousd?: number;
  occurredAt?: Date;
}

function lastMonth(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
}

async function seedSearches(tenant: TenantFixture, projectId: string | null, searches: SeededSearch[]) {
  await db.insert(meterEvents).values(
    searches.map((search) => ({
      id: randomUUID(),
      occurredAt: search.occurredAt ?? new Date(),
      meter: 'websearch' as const,
      tenantId: tenant.tenantId,
      projectId,
      projectEnvironmentId: search.projectEnvironmentId ?? projectId,
      outcome: search.outcome,
      counted: search.outcome === 'ok',
      keyed: true,
      vendor: 'exa',
      searchType: 'auto',
      resultCount: search.outcome === 'ok' ? 8 : null,
      latencyMs: search.latencyMs === undefined ? 900 : search.latencyMs,
      costMicrousd: search.costMicrousd ?? (search.outcome === 'ok' ? 7000 : 0),
      errorCode: null,
    }))
  );
}

async function seedUsage(
  scope: 'tenant' | 'project',
  scopeId: string,
  used: number,
  answered: { answered: number; costMicrousd: number } = { answered: 0, costMicrousd: 0 }
) {
  await db
    .insert(meterUsage)
    .values({ scope, scopeId, meter: 'websearch', period: currentPeriod(), used, ...answered });
}

describe('the Organization view of a Meter', () => {
  let exa: FakeExaMcp;
  let searchApp: SearchApp;

  beforeAll(async () => {
    exa = await startFakeExaMcp();
    searchApp = await startSearchApp(exa);
  });

  afterAll(async () => {
    await searchApp?.harness.close();
    await exa?.close();
  });

  async function organization() {
    const tenant = await createTenant(searchApp.app);
    const owner = await addMember(searchApp.app, tenant, ['can_manage_tenant_budget']);
    return { tenant, owner };
  }

  function view(member: MemberFixture) {
    return searchApp.app.inject({ method: 'GET', url: '/api/meters/organization/websearch', headers: member.headers });
  }

  function projectDetail(member: MemberFixture, projectId: string) {
    return searchApp.app.inject({
      method: 'GET',
      url: `/api/meters/organization/websearch/projects/${projectId}`,
      headers: member.headers,
    });
  }

  it("shows this month's searches, estimated cost, refused and failed counts for the Organization", async () => {
    const { tenant, owner } = await organization();
    const projectId = await createProject(searchApp.app, tenant);
    await seedSearches(tenant, projectId, [
      { outcome: 'ok' },
      { outcome: 'ok' },
      { outcome: 'ok' },
      { outcome: 'refused_allowance' },
      { outcome: 'refused_rate' },
      { outcome: 'failed' },
      { outcome: 'vendor_limited' },
      { outcome: 'ok', occurredAt: lastMonth() },
    ]);
    await seedUsage('tenant', tenant.tenantId, 4, { answered: 3, costMicrousd: 21_000 });

    const res = await view(owner);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      meter: 'websearch',
      period: currentPeriod(),
      tenantId: tenant.tenantId,
      totals: { searches: 3, estimatedCostUsd: 0.021, refused: 2, failed: 2 },
      organization: { used: 4, allowance: { value: null, source: 'platform' }, status: 'ok' },
      projectAllowance: { value: null, source: 'platform' },
    });
  });

  it('shows each Project its answered searches and its use against the Allowance in force, with OK, Nearly out of allowance or Out of allowance', async () => {
    const { tenant, owner } = await organization();
    const quiet = await createProject(searchApp.app, tenant, { title: 'quiet' });
    const nearlyOut = await createProject(searchApp.app, tenant, { title: 'nearly out' });
    const out = await createProject(searchApp.app, tenant, { title: 'out' });
    const busy = await createProject(searchApp.app, tenant, { title: 'busy' });
    await setProjectAllowance(tenant, nearlyOut, 10);
    await setProjectAllowance(tenant, out, 10);
    await seedUsage('project', nearlyOut, 8, { answered: 7, costMicrousd: 0 });
    await seedUsage('project', out, 10, { answered: 10, costMicrousd: 0 });
    await seedUsage('project', busy, 2399, { answered: 2398, costMicrousd: 0 });

    const projects = (await view(owner)).json().projects;

    expect(projects).toEqual([
      {
        projectId: busy,
        title: 'busy',
        searches: 2398,
        used: 2399,
        allowance: { value: null, source: 'tenant' },
        status: 'ok',
      },
      {
        projectId: out,
        title: 'out',
        searches: 10,
        used: 10,
        allowance: { value: 10, source: 'project' },
        status: 'out',
      },
      {
        projectId: nearlyOut,
        title: 'nearly out',
        searches: 7,
        used: 8,
        allowance: { value: 10, source: 'project' },
        status: 'nearly_out',
      },
      {
        projectId: quiet,
        title: 'quiet',
        searches: 0,
        used: 0,
        allowance: { value: null, source: 'tenant' },
        status: 'ok',
      },
    ]);
  });

  it('keeps the cost of a month whose searches are past retention', async () => {
    const { tenant, owner } = await organization();
    await seedUsage('tenant', tenant.tenantId, 2, { answered: 2, costMicrousd: 14_000 });

    expect((await view(owner)).json().totals).toEqual({
      searches: 2,
      estimatedCostUsd: 0.014,
      refused: 0,
      failed: 0,
    });
  });

  it("leaves out a Project the viewer cannot see, but counts its searches in the Organization's totals", async () => {
    const { tenant, owner } = await organization();
    const author = await addMember(searchApp.app, tenant);
    const shared = await createProject(searchApp.app, tenant);
    const personal = await createProject(searchApp.app, tenant, {
      workspaceId: await privateWorkspaceIdOf(searchApp.app, tenant, author),
      createdBy: author.userId,
    });
    await seedUsage('project', personal, 3);
    await seedUsage('tenant', tenant.tenantId, 3, { answered: 3, costMicrousd: 21_000 });

    const body = (await view(owner)).json();

    expect(body.projects.map((project: { projectId: string }) => project.projectId)).toEqual([shared]);
    expect(body.organization.used).toBe(3);
    expect(body.totals.searches).toBe(3);
    expect((await projectDetail(owner, personal)).statusCode).toBe(404);
  });

  it('leaves out the Projects of other Organizations', async () => {
    const { tenant, owner } = await organization();
    const own = await createProject(searchApp.app, tenant);
    const other = await createTenant(searchApp.app);
    const foreign = await createProject(searchApp.app, other);
    await seedUsage('project', foreign, 5);
    await seedSearches(other, foreign, [{ outcome: 'ok' }]);

    const body = (await view(owner)).json();

    expect(body.projects.map((project: { projectId: string }) => project.projectId)).toEqual([own]);
    expect(body.totals.searches).toBe(0);
  });

  it("shows a Project's outcomes, its split by environment and the median latency of its answered searches", async () => {
    const { tenant, owner } = await organization();
    const projectId = await createProject(searchApp.app, tenant);
    const staging = await addNamedEnvironment(searchApp.app, tenant, projectId, 'Staging');
    await seedSearches(tenant, projectId, [
      { outcome: 'ok', latencyMs: 100 },
      { outcome: 'ok', latencyMs: 900 },
      { outcome: 'refused_rate', latencyMs: null },
      { outcome: 'failed', latencyMs: 20000 },
      { outcome: 'ok', projectEnvironmentId: staging, latencyMs: 300 },
      { outcome: 'refused_allowance', projectEnvironmentId: staging, latencyMs: null },
      { outcome: 'vendor_limited', projectEnvironmentId: staging, latencyMs: 400 },
      { outcome: 'ok', occurredAt: lastMonth(), latencyMs: 5000 },
    ]);

    const res = await projectDetail(owner, projectId);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      projectId,
      period: currentPeriod(),
      outcomes: { ok: 3, refused_allowance: 1, refused_rate: 1, failed: 1, vendor_limited: 1 },
      environments: [
        {
          projectEnvironmentId: projectId,
          environmentName: 'Development',
          searches: 2,
          estimatedCostUsd: 0.014,
          refused: 1,
          failed: 1,
        },
        {
          projectEnvironmentId: staging,
          environmentName: 'Staging',
          searches: 1,
          estimatedCostUsd: 0.007,
          refused: 1,
          failed: 1,
        },
      ],
      medianLatencyMs: 300,
    });
  });

  it('shows no median latency for a Project without answered searches this month', async () => {
    const { tenant, owner } = await organization();
    const projectId = await createProject(searchApp.app, tenant);

    const res = await projectDetail(owner, projectId);

    expect(res.json()).toMatchObject({ environments: [], medianLatencyMs: null });
  });

  it('is visible only with the Budget permission, and only for Projects of the Organization', async () => {
    const { tenant, owner } = await organization();
    const projectId = await createProject(searchApp.app, tenant);
    const member = await addMember(searchApp.app, tenant, ['can_manage_project_budget_settings']);
    const foreign = await createProject(searchApp.app, await createTenant(searchApp.app));

    expect((await view(member)).statusCode).toBe(403);
    expect((await projectDetail(member, projectId)).statusCode).toBe(403);
    expect((await projectDetail(owner, foreign)).statusCode).toBe(404);
  });

  it("shows the Organization's Allowances as a platform admin overrides them, and refuses the override to an Organization owner", async () => {
    const { tenant, owner } = await organization();
    const admin = await addMember(searchApp.app, tenant, ['can_manage_tenant_budget', 'can_manage_platform_defaults']);
    await seedUsage('tenant', tenant.tenantId, 450);
    const override = (member: MemberFixture, setting: string, value: number) =>
      searchApp.app.inject({
        method: 'PUT',
        url: `/api/meters/tenants/${tenant.tenantId}/websearch/${setting}`,
        headers: member.headers,
        payload: { value },
      });

    expect((await override(owner, 'tenantAllowance', 1000)).statusCode).toBe(403);
    expect((await override(admin, 'tenantAllowance', 500)).statusCode).toBe(200);
    expect((await override(admin, 'projectAllowance', 100)).statusCode).toBe(200);

    expect((await view(owner)).json()).toMatchObject({
      organization: { used: 450, allowance: { value: 500, source: 'tenant' }, status: 'nearly_out' },
      projectAllowance: { value: 100, source: 'tenant' },
    });
  });

  async function setProjectAllowance(tenant: TenantFixture, projectId: string, value: number) {
    const member = await addMember(searchApp.app, tenant, ['can_manage_project_budget_settings']);
    const res = await searchApp.app.inject({
      method: 'PUT',
      url: `/api/meters/projects/${projectId}/websearch/allowance`,
      headers: member.headers,
      payload: { value },
    });
    expect(res.statusCode).toBe(200);
  }
});
