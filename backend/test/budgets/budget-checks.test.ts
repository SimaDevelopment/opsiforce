import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ObservedProject } from '../support/observation-seam';
import {
  createBudgetsHarness,
  REFUSED_FOR_BUDGET,
  RUN_ENDED_CHECK_DELAY_MS,
  type BudgetsHarness,
} from './support/budgets';

let budgets: BudgetsHarness;

beforeAll(async () => {
  budgets = await createBudgetsHarness();
});

afterAll(async () => {
  await budgets?.close();
});

beforeEach(() => budgets.seam.reset());

afterEach(() => {
  vi.useRealTimers();
});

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

  it('checks 15 seconds after the latest of staggered run ends, so spend that lands late is seen', async () => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 10, cap: 40 });
    await budgets.runEnded(project);
    vi.setSystemTime(Date.now() + 14_000);
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });
    await budgets.runEnded(project);
    const stream = await budgets.openStream(project.member);

    await budgets.runChecksDueWithin(1_000);
    expect(chatKeyReadsOf(project)).toBe(0);
    await budgets.runChecksDueWithin(RUN_ENDED_CHECK_DELAY_MS);

    expect(chatKeyReadsOf(project)).toBe(1);
    expect(await budgets.latestBudgets(stream, project.projectId, 2)).toMatchObject([{ level: 'chat', state: 'out' }]);
  });

  it('tells every Project of the Organization when the Organization’s Budget runs out', async () => {
    const project = await budgets.createProject();
    const siblingId = await budgets.createSiblingProject(project);
    await budgets.setBudget(project.projectId, 'tenant', { spent: 500, cap: 500 });
    const stream = await budgets.openStream(project.member);
    expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([]);
    expect(await budgets.latestBudgets(stream, siblingId)).toEqual([]);

    await budgets.checkAfterRun(project);

    for (const projectId of [project.projectId, siblingId]) {
      expect(await budgets.latestBudgets(stream, projectId, 2)).toMatchObject([{ level: 'tenant', state: 'out' }]);
    }
  });

  it('checks again for a run that ends after the last check', async () => {
    const project = await budgets.createProject();
    await budgets.checkAfterRun(project);

    await budgets.checkAfterRun(project);

    expect(chatKeyReadsOf(project)).toBe(2);
  });
});

describe('a chat run refused because a Budget ran out', () => {
  it('checks the Project at once, reading the chat key’s Budget from Bifrost’s memory', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 30, cap: 40 });
    budgets.setUnflushedSpend(project.projectId, 'chat', 40);
    const stream = await budgets.openStream(project.member);
    expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([]);

    await budgets.runEnded(project, REFUSED_FOR_BUDGET);

    expect(await budgets.latestBudgets(stream, project.projectId, 2)).toMatchObject([
      { level: 'chat', state: 'out', spent: 40, cap: 40 },
    ]);
  });

  it('still checks 15 seconds later as the backstop', async () => {
    const project = await budgets.createProject();

    await budgets.runEnded(project, REFUSED_FOR_BUDGET);
    expect(chatKeyReadsOf(project)).toBe(1);
    await budgets.runChecksDueWithin(RUN_ENDED_CHECK_DELAY_MS);

    expect(chatKeyReadsOf(project)).toBe(2);
  });

  it.each([
    ['a rate limit', { type: 'provider.rate-limit', status: 429 }],
    ['a quota error without a status', { type: 'provider.quota' }],
    ['another 402', { type: 'provider.auth', status: 402 }],
    ['an error without a status', { type: 'unknown' }],
  ])('a run that ends with %s is checked only 15 seconds later', async (_name, error) => {
    const project = await budgets.createProject();

    await budgets.runEnded(project, error);
    expect(chatKeyReadsOf(project)).toBe(0);
    await budgets.runChecksDueWithin(RUN_ENDED_CHECK_DELAY_MS);

    expect(chatKeyReadsOf(project)).toBe(1);
  });

  it('leaves the Project idle, as any run end does', async () => {
    const project = await budgets.createProject();
    await budgets.seam.runStarted(project, 'ses_budget');
    expect(await budgets.seam.agentStatusOf(project)).toBe('working');

    await budgets.runEnded(project, REFUSED_FOR_BUDGET);

    expect(await budgets.seam.agentStatusOf(project)).toBe('idle');
  });
});

describe('dictation refused because a Budget ran out', () => {
  it('checks the Project at once, reading the chat key’s Budget from Bifrost’s memory', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 30, cap: 40 });
    budgets.setUnflushedSpend(project.projectId, 'chat', 40);
    const stream = await budgets.openStream(project.member);
    expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([]);

    expect(await budgets.dictate(project)).toBe(402);

    expect(await budgets.latestBudgets(stream, project.projectId, 2)).toMatchObject([
      { level: 'chat', state: 'out', spent: 40, cap: 40 },
    ]);
  });

  it('still checks 15 seconds later as the backstop', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });
    expect(await budgets.dictate(project)).toBe(402);
    expect(chatKeyReadsOf(project)).toBe(1);
    await budgets.runChecksDueWithin(RUN_ENDED_CHECK_DELAY_MS);

    expect(chatKeyReadsOf(project)).toBe(2);
  });

  it('checks nothing when the dictation goes through', async () => {
    const project = await budgets.createProject();

    expect(await budgets.dictate(project)).toBe(201);

    expect(chatKeyReadsOf(project)).toBe(0);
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

describe('a Budget that runs out while mail isn’t configured', () => {
  it('queues nothing to send', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 10, cap: 40 });
    await budgets.checkAfterRun(project);

    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });
    await budgets.checkAfterRun(project);

    expect(budgets.queuedEmails()).toEqual([]);
  });
});

describe('many checks at once', () => {
  it('finish without waiting on more database connections than the pool has', { timeout: 20_000 }, async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 10, cap: 40 });

    await Promise.all(Array.from({ length: 15 }, () => budgets.checkEveryProjectOnStart()));
    const stream = await budgets.openStream(project.member);

    expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([]);
  });
});
