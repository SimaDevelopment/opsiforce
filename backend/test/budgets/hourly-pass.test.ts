import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ObservedProject } from '../support/observation-seam';
import { createBudgetsHarness, type BudgetsHarness } from './support/budgets';

let budgets: BudgetsHarness;

const MINUTE_MS = 60_000;

beforeAll(async () => {
  budgets = await createBudgetsHarness();
});

afterAll(async () => {
  await budgets?.close();
});

beforeEach(async () => {
  await budgets.seam.reset();
  budgets.bifrost.failRankings(false);
  budgets.bifrost.limitModelConfigPages(100);
});

async function usedUpChatKey(): Promise<ObservedProject> {
  const project = await budgets.createProject();
  await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });
  return project;
}

async function crossedOnConnect(project: ObservedProject) {
  const stream = await budgets.openStream(project.member);
  return budgets.latestBudgets(stream, project.projectId);
}

function chatKeyIdOf(project: ObservedProject): string {
  return budgets.bifrost.chatKeyOf(project.projectId).id;
}

function minutesAgo(minutes: number): Date {
  return new Date(Date.now() - minutes * MINUTE_MS);
}

describe('the check on start', () => {
  it('records every Project’s Budgets, used or not', async () => {
    const idle = await usedUpChatKey();

    await budgets.checkEveryProjectOnStart();

    expect(await crossedOnConnect(idle)).toMatchObject([{ level: 'chat', state: 'out', spent: 40, cap: 40 }]);
  });

  it('pages through the key Budgets, recording keys past the first page', async () => {
    const first = await budgets.createProject();
    const second = await budgets.createProject();
    for (const project of [first, second]) {
      await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });
      await budgets.setBudget(project.projectId, 'app', { spent: 9, cap: 10 });
    }
    budgets.bifrost.limitModelConfigPages(1);

    await budgets.checkEveryProjectOnStart();

    for (const project of [first, second]) {
      expect(await crossedOnConnect(project)).toMatchObject([
        { level: 'chat', state: 'out' },
        { level: 'app', state: 'nearly' },
      ]);
    }
  });
});

describe('the hourly pass', () => {
  it('checks only the Projects whose keys made requests in the last two hours and five minutes', async () => {
    const active = await usedUpChatKey();
    const activeBeforeTheWindow = await usedUpChatKey();
    const idle = await usedUpChatKey();
    budgets.bifrost.logRequests(chatKeyIdOf(active), minutesAgo(124));
    budgets.bifrost.logRequests(chatKeyIdOf(activeBeforeTheWindow), minutesAgo(126));

    await budgets.hourlyPass();

    expect(await crossedOnConnect(active)).toMatchObject([{ level: 'chat', state: 'out' }]);
    expect(await crossedOnConnect(activeBeforeTheWindow)).toEqual([]);
    expect(await crossedOnConnect(idle)).toEqual([]);
  });

  it('asks for every active key, from a UTC start time and with no end time', async () => {
    const quiet = await usedUpChatKey();
    const busyKeys = Array.from({ length: 100 }, () => crypto.randomUUID());
    budgets.bifrost.holdVirtualKeys(busyKeys);
    for (const keyId of busyKeys) budgets.bifrost.logRequests(keyId, new Date(), 2);
    budgets.bifrost.logRequests(chatKeyIdOf(quiet), new Date());
    const before = minutesAgo(125);

    await budgets.hourlyPass();

    expect(await crossedOnConnect(quiet)).toMatchObject([{ level: 'chat', state: 'out' }]);
    const query = budgets.bifrost.rankingsRequests.at(-1);
    expect(query?.get('all')).toBe('true');
    const startTime = query?.get('start_time') ?? '';
    expect(startTime).toMatch(/Z$/);
    expect(Date.parse(startTime)).toBeGreaterThanOrEqual(before.getTime());
    expect(Date.parse(startTime)).toBeLessThanOrEqual(minutesAgo(125).getTime());
    expect(query?.has('end_time')).toBe(false);
  });

  it('checks every Project when the request log can’t be read', async () => {
    const idle = await usedUpChatKey();
    budgets.bifrost.failRankings(true);

    await budgets.hourlyPass();

    expect(await crossedOnConnect(idle)).toMatchObject([{ level: 'chat', state: 'out' }]);
  });
});
