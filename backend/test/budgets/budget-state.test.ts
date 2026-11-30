import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db';
import { budgetStates, globalBudgetNotificationDefaults } from '../../db/schema';
import { createBudgetsHarness, type BudgetsHarness } from './support/budgets';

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
  budgets.bifrost.becomeReachable();
});

const DAY_MS = 86_400_000;

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * DAY_MS);
}

describe('a Budget’s state on the agent-status stream', () => {
  it('is Out of budget once spend reaches the cap', async () => {
    const project = await budgets.createProject();
    const createdAt = daysAgo(10);
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40, duration: '1M', createdAt });

    await budgets.checkAfterRun(project);
    const stream = await budgets.openStream(project.member);

    expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([
      {
        level: 'chat',
        state: 'out',
        spent: 40,
        cap: 40,
        percent: 100,
        resetsAt: new Date(createdAt.getTime() + 30 * DAY_MS).toISOString(),
      },
    ]);
  });

  it('shows at most 100% used when spend runs past the cap', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 56, cap: 40 });

    await budgets.checkAfterRun(project);
    const stream = await budgets.openStream(project.member);

    expect(await budgets.latestBudgets(stream, project.projectId)).toMatchObject([
      { level: 'chat', state: 'out', spent: 56, cap: 40, percent: 100 },
    ]);
  });

  it('is Nearly out of budget once spend reaches the platform’s Warning threshold of 80%', async () => {
    const project = await budgets.createProject();
    const createdAt = daysAgo(3);
    await budgets.setBudget(project.projectId, 'project', { spent: 40, cap: 50, duration: '1M', createdAt });

    await budgets.checkAfterRun(project);
    const stream = await budgets.openStream(project.member);

    expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([
      {
        level: 'project',
        state: 'nearly',
        spent: 40,
        cap: 50,
        percent: 80,
        resetsAt: new Date(createdAt.getTime() + 30 * DAY_MS).toISOString(),
      },
    ]);
  });

  it('sends an empty list for a Project whose spend is below the threshold everywhere', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'project', { spent: 39.99, cap: 50 });
    await budgets.setBudget(project.projectId, 'app', { spent: 3, cap: 5 });

    await budgets.checkAfterRun(project);
    const stream = await budgets.openStream(project.member);

    expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([]);
  });

  it('follows the platform’s Warning threshold when it changes', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 43, cap: 50 });
    await db.update(globalBudgetNotificationDefaults).set({ warningThresholdPercent: 90 });

    try {
      await budgets.checkAfterRun(project);
      const stream = await budgets.openStream(project.member);

      expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([]);
    } finally {
      await db.update(globalBudgetNotificationDefaults).set({ warningThresholdPercent: 80 });
    }
  });

  it('never crosses an unlimited Budget, however much was spent', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 10_000, cap: null });

    await budgets.checkAfterRun(project);
    const stream = await budgets.openStream(project.member);

    expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([]);
  });

  it('applies the Project’s Warning threshold to the Organization’s Budget and lists it first', async () => {
    const project = await budgets.createProject();
    const createdAt = daysAgo(1);
    await budgets.setBudget(project.projectId, 'tenant', { spent: 410, cap: 500, duration: '1M', createdAt });
    await budgets.setBudget(project.projectId, 'app', { spent: 5, cap: 5, duration: '1M', createdAt });

    await budgets.checkAfterRun(project);
    const stream = await budgets.openStream(project.member);

    expect(
      (await budgets.latestBudgets(stream, project.projectId)).map(({ level, state, percent }) => ({
        level,
        state,
        percent,
      }))
    ).toEqual([
      { level: 'tenant', state: 'nearly', percent: 82 },
      { level: 'app', state: 'out', percent: 100 },
    ]);
  });

  it('resets on a rolling window from the Budget’s creation, a month being 30 days', async () => {
    const project = await budgets.createProject();
    const createdAt = daysAgo(45);
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40, duration: '1M', createdAt });

    await budgets.checkAfterRun(project);
    const stream = await budgets.openStream(project.member);

    const [chat] = await budgets.latestBudgets(stream, project.projectId);
    expect(chat.resetsAt).toBe(new Date(createdAt.getTime() + 60 * DAY_MS).toISOString());
  });

  it('reads a Budget past its reset date as fine without asking Bifrost again', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40, duration: '1M', createdAt: daysAgo(29) });
    await budgets.checkAfterRun(project);
    const requestsBefore = budgets.bifrost.requests.length;

    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(Date.now() + 2 * DAY_MS);
    const stream = await budgets.openStream(project.member);

    expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([]);
    expect(budgets.bifrost.requests.slice(requestsBefore)).toEqual([]);
  });
});

describe('the budget event on the agent-status stream', () => {
  it('is sent again when a check finds the Project’s state changed', async () => {
    const project = await budgets.createProject();
    const stream = await budgets.openStream(project.member);
    expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([]);

    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });
    await budgets.checkAfterRun(project);

    expect(await budgets.latestBudgets(stream, project.projectId, 2)).toMatchObject([{ level: 'chat', state: 'out' }]);
  });

  it('is not sent again when a check finds nothing changed', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });
    await budgets.checkAfterRun(project);
    const stream = await budgets.openStream(project.member);
    await budgets.latestBudgets(stream, project.projectId);

    await budgets.checkAfterRun(project);
    await budgets.seam.runStarted(project, 'ses_other');
    await budgets.setBudget(project.projectId, 'app', { spent: 5, cap: 5 });
    await budgets.checkAfterRun(project);

    expect(await budgets.latestBudgets(stream, project.projectId, 2)).toMatchObject([
      { level: 'chat' },
      { level: 'app' },
    ]);
    expect(stream.budgetsOf(project.projectId)).toHaveLength(2);
  });
});

describe('a check while Bifrost is unreachable', () => {
  it('writes nothing and keeps the stored state', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });
    await budgets.checkAfterRun(project);
    const stored = await db.select().from(budgetStates).where(eq(budgetStates.projectId, project.projectId));

    await budgets.setBudget(project.projectId, 'chat', { spent: 0, cap: 40 });
    budgets.bifrost.becomeUnreachable();
    await budgets.checkAfterRun(project);
    const stream = await budgets.openStream(project.member);

    expect(await db.select().from(budgetStates).where(eq(budgetStates.projectId, project.projectId))).toEqual(stored);
    expect(await budgets.latestBudgets(stream, project.projectId)).toMatchObject([{ level: 'chat', state: 'out' }]);
  });
});

describe('a check that started reading before a newer check stored its result', () => {
  it('does not overwrite the newer reading', async () => {
    const project = await budgets.createProject();
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    const startedEarlier = Date.now();
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 100, createdAt: daysAgo(1) });
    vi.setSystemTime(startedEarlier + 60_000);
    await budgets.checkEveryProjectOnStart();

    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40, createdAt: daysAgo(1) });
    vi.setSystemTime(startedEarlier);
    await budgets.checkEveryProjectOnStart();
    const stream = await budgets.openStream(project.member);

    expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([]);
  });
});
