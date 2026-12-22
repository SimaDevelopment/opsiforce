import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addMember, type TenantFixture } from '../support/project-fixtures';
import { startFakeExaMcp, type FakeExaMcp } from '../support/fake-exa-mcp';
import { currentPeriod } from '../support/meter-period';
import { awaitEventsOf, usageOf } from './support/meter-records';
import { startSearchApp, type SearchApp, type SearchingProject } from '../support/search-app';

function nextReset(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

describe('web search Allowances', () => {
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

  beforeEach(() => exa.reset());

  async function setProjectAllowance(project: SearchingProject, value: number) {
    const owner = await addMember(searchApp.app, project.tenant, ['can_manage_project_budget_settings']);
    const res = await searchApp.app.inject({
      method: 'PUT',
      url: `/api/meters/projects/${project.projectId}/websearch/allowance`,
      headers: owner.headers,
      payload: { value },
    });
    expect(res.statusCode).toBe(200);
  }

  async function setTenantSetting(tenant: TenantFixture, setting: string, value: number | null) {
    const admin = await addMember(searchApp.app, tenant, ['can_manage_platform_defaults']);
    const res = await searchApp.app.inject({
      method: 'PUT',
      url: `/api/meters/tenants/${tenant.tenantId}/websearch/${setting}`,
      headers: admin.headers,
      payload: { value },
    });
    expect(res.statusCode).toBe(200);
  }

  async function searchTimes(project: SearchingProject, times: number) {
    const statuses: number[] = [];
    for (let i = 0; i < times; i++) {
      statuses.push((await searchApp.search(project.gatewayKey, { query: 'effect typescript' })).statusCode);
    }
    return statuses;
  }

  it("refuses the search after the Project's Allowance is spent, before the vendor is asked, naming the Allowance and its reset", async () => {
    const project = await searchApp.createGatewayKey();
    await setProjectAllowance(project, 3);

    expect(await searchTimes(project, 3)).toEqual([200, 200, 200]);
    const refused = await searchApp.search(project.gatewayKey, { query: 'effect typescript' });

    expect(refused.statusCode).toBe(429);
    expect(refused.json().message).toBe(
      `Out of allowance: this Project's Web search Allowance of 3 searches a month is used up. It resets on ${nextReset()} (UTC). Carry on without searching the web.`
    );
    expect(exa.received).toHaveLength(3);
    expect((await awaitEventsOf(project.projectId, 4)).map((event) => [event.outcome, event.counted])).toEqual([
      ['ok', true],
      ['ok', true],
      ['ok', true],
      ['refused_allowance', false],
    ]);
    expect(await usageOf('project', project.projectId)).toEqual({ [currentPeriod()]: 3 });
  });

  it("refuses every Project of an Organization once the Organization's Allowance is spent, naming the Organization's Allowance", async () => {
    const first = await searchApp.createGatewayKey();
    const second = await searchApp.createGatewayKey(first.tenant);
    await setTenantSetting(first.tenant, 'tenantAllowance', 2);

    expect(await searchTimes(first, 1)).toEqual([200]);
    expect(await searchTimes(second, 1)).toEqual([200]);
    const refused = [
      await searchApp.search(first.gatewayKey, { query: 'effect typescript' }),
      await searchApp.search(second.gatewayKey, { query: 'effect typescript' }),
    ];

    expect(refused.map((res) => res.statusCode)).toEqual([429, 429]);
    for (const res of refused) {
      expect(res.json().message).toMatch(
        /^Out of allowance: this Organization's Web search Allowance of 2 searches a month is used up\./
      );
    }
    expect(exa.received).toHaveLength(2);
    expect(await usageOf('tenant', first.tenantId)).toEqual({ [currentPeriod()]: 2 });
    expect(await usageOf('project', first.projectId)).toEqual({ [currentPeriod()]: 1 });
  });

  it("applies an owner's lower Allowance and its clearing from the next search, showing this month's use", async () => {
    const project = await searchApp.createGatewayKey();
    await setTenantSetting(project.tenant, 'projectAllowance', 5);
    const owner = await addMember(searchApp.app, project.tenant, ['can_manage_project_budget_settings']);
    const allowanceUrl = `/api/meters/projects/${project.projectId}/websearch/allowance`;

    expect(await searchTimes(project, 2)).toEqual([200, 200]);
    const lowered = await searchApp.app.inject({
      method: 'PUT',
      url: allowanceUrl,
      headers: owner.headers,
      payload: { value: 2 },
    });
    expect(lowered.json()).toMatchObject({ used: 2, allowance: { value: 2, source: 'project' } });
    expect(await searchTimes(project, 1)).toEqual([429]);

    const cleared = await searchApp.app.inject({ method: 'DELETE', url: allowanceUrl, headers: owner.headers });
    expect(cleared.json()).toMatchObject({ used: 2, allowance: { value: 5, source: 'tenant' } });
    expect(await searchTimes(project, 1)).toEqual([200]);

    const shown = await searchApp.app.inject({
      method: 'GET',
      url: `/api/meters/projects/${project.projectId}/websearch`,
      headers: owner.headers,
    });
    expect(shown.json()).toMatchObject({ used: 3, allowance: { value: 5, source: 'tenant' } });
  });

  it('refuses every search of a Project whose Allowance is 0', async () => {
    const project = await searchApp.createGatewayKey();
    await setProjectAllowance(project, 0);

    expect(await searchTimes(project, 1)).toEqual([429]);
    expect(exa.received).toEqual([]);
  });

  it('never takes the count past the Allowance when searches arrive at the same moment', async () => {
    const project = await searchApp.createGatewayKey();
    await setProjectAllowance(project, 3);

    const responses = await Promise.all(
      Array.from({ length: 12 }, () => searchApp.search(project.gatewayKey, { query: 'effect typescript' }))
    );

    expect(responses.filter((res) => res.statusCode === 200)).toHaveLength(3);
    expect(responses.filter((res) => res.statusCode === 429)).toHaveLength(9);
    expect(exa.received).toHaveLength(3);
    expect(await usageOf('project', project.projectId)).toEqual({ [currentPeriod()]: 3 });
    expect(await usageOf('tenant', project.tenantId)).toEqual({ [currentPeriod()]: 3 });
  });

  it('gives back the use of a search the vendor failed to answer, so it never counts against the Allowance', async () => {
    const project = await searchApp.createGatewayKey();
    await setProjectAllowance(project, 1);

    exa.answer({ status: 500, body: 'upstream exploded' });
    expect(await searchTimes(project, 1)).toEqual([502]);
    exa.reset();
    expect(await searchTimes(project, 2)).toEqual([200, 429]);

    expect(await usageOf('project', project.projectId)).toEqual({ [currentPeriod()]: 1 });
    expect(await usageOf('tenant', project.tenantId)).toEqual({ [currentPeriod()]: 1 });
    expect((await awaitEventsOf(project.projectId, 3)).map((event) => [event.outcome, event.counted])).toEqual([
      ['failed', false],
      ['ok', true],
      ['refused_allowance', false],
    ]);
  });
});
