import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ObservedProject } from '../support/observation-seam';
import { createBudgetsHarness, RUN_ENDED_CHECK_DELAY_MS, type BudgetsHarness } from './support/budgets';

let budgets: BudgetsHarness;

beforeAll(async () => {
  budgets = await createBudgetsHarness();
});

afterAll(async () => {
  await budgets?.close();
});

beforeEach(() => budgets.seam.reset());

function chatKeyReadsOf(project: ObservedProject): number {
  const path = `/api/governance/virtual-keys/${budgets.bifrost.chatKeyOf(project.projectId).id}`;
  return budgets.bifrost.requests.filter((request) => request.method === 'GET' && request.path === path).length;
}

async function managerOf(project: ObservedProject) {
  return (await budgets.memberWith(project, ['can_manage_project_budget_settings', 'can_manage_tenant_budget']))
    .headers;
}

describe('a chat run that ends', () => {
  it('checks the Project’s Budgets 15 seconds later, not before', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });
    const stream = await budgets.openStream(project.member);
    expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([]);

    await budgets.runEnded(project);
    await budgets.runChecksDueWithin(RUN_ENDED_CHECK_DELAY_MS - 1000);
    expect(chatKeyReadsOf(project)).toBe(0);

    await budgets.runChecksDueWithin(RUN_ENDED_CHECK_DELAY_MS);

    expect(chatKeyReadsOf(project)).toBe(1);
    expect(await budgets.latestBudgets(stream, project.projectId, 2)).toMatchObject([{ level: 'chat', state: 'out' }]);
  });

  it('checks once for a burst of run ends', async () => {
    const project = await budgets.createProject();

    await budgets.runEnded(project);
    await budgets.runEnded(project);
    await budgets.runEnded(project);
    await budgets.runChecksDueWithin(RUN_ENDED_CHECK_DELAY_MS);

    expect(chatKeyReadsOf(project)).toBe(1);
  });

  it('checks again for a run that ends after the last check', async () => {
    const project = await budgets.createProject();
    await budgets.checkAfterRun(project);

    await budgets.checkAfterRun(project);

    expect(chatKeyReadsOf(project)).toBe(2);
  });
});

describe('changing a Budget', () => {
  it('checks the Project at once when one of its key Budgets is raised', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40, duration: '1M' });
    await budgets.checkAfterRun(project);
    const stream = await budgets.openStream(project.member);
    expect(await budgets.latestBudgets(stream, project.projectId)).toMatchObject([{ level: 'chat', state: 'out' }]);

    const res = await budgets.app.inject({
      method: 'PUT',
      url: `/api/usage/projects/${project.projectId}/budgets`,
      headers: await managerOf(project),
      payload: { keyType: 'chat', maxBudget: 100, budgetDuration: '1M' },
    });

    expect(res.statusCode).toBe(200);
    expect(await budgets.latestBudgets(stream, project.projectId, 2)).toEqual([]);
  });

  it('checks the Project at once when its own Budget is lowered below its spend', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'project', { spent: 20, cap: 50, duration: '1M' });
    const stream = await budgets.openStream(project.member);
    expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([]);

    const res = await budgets.app.inject({
      method: 'PUT',
      url: `/api/usage/projects/${project.projectId}/budget`,
      headers: await managerOf(project),
      payload: { maxBudget: 20, budgetDuration: '1M' },
    });

    expect(res.statusCode).toBe(200);
    expect(await budgets.latestBudgets(stream, project.projectId, 2)).toMatchObject([
      { level: 'project', state: 'out', spent: 20, cap: 20 },
    ]);
  });

  it('checks every Project of the Organization at once when the Organization’s Budget changes', async () => {
    const project = await budgets.createProject();
    const siblingId = await budgets.createSiblingProject(project);
    await budgets.setBudget(project.projectId, 'tenant', { spent: 450, cap: 500, duration: '1M' });
    const stream = await budgets.openStream(project.member);
    expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([]);
    expect(await budgets.latestBudgets(stream, siblingId)).toEqual([]);

    const res = await budgets.app.inject({
      method: 'PUT',
      url: '/api/usage/tenant/budget',
      headers: await managerOf(project),
      payload: { tenantBudget: 450, budgetDuration: '1M' },
    });

    expect(res.statusCode).toBe(200);
    for (const projectId of [project.projectId, siblingId]) {
      expect(await budgets.latestBudgets(stream, projectId, 2)).toMatchObject([
        { level: 'tenant', state: 'out', spent: 450, cap: 450 },
      ]);
    }
  });
});

describe('a Test Project Reset', () => {
  it('checks the Test Project at once, so its cleared spend clears the sign', async () => {
    const { project, reset } = await budgets.createTestProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });
    await budgets.checkAfterRun(project);
    const stream = await budgets.openStream(project.member);
    expect(await budgets.latestBudgets(stream, project.projectId)).toMatchObject([{ level: 'chat', state: 'out' }]);

    expect(await reset()).toBe(204);

    expect(await budgets.latestBudgets(stream, project.projectId, 2)).toEqual([]);
  });
});
