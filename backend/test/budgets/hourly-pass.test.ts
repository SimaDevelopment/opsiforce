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
  await budgets.forgetHourlyPasses();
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

const HOUR_MS = 60 * MINUTE_MS;

function minutesBefore(at: Date, minutes: number): Date {
  return new Date(at.getTime() - minutes * MINUTE_MS);
}

async function lastPassAnHourAgo(): Promise<Date> {
  const lastPass = new Date(Date.now() - HOUR_MS);
  await budgets.lastHourlyPassWas(lastPass);
  return lastPass;
}

describe('the first hourly pass', () => {
  it('records every Project’s Budgets, used or not', async () => {
    const idle = await usedUpChatKey();

    await budgets.hourlyPass();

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

    await budgets.hourlyPass();

    for (const project of [first, second]) {
      expect(await crossedOnConnect(project)).toMatchObject([
        { level: 'chat', state: 'out' },
        { level: 'app', state: 'nearly' },
      ]);
    }
  });
});

describe('a later hourly pass', () => {
  it('checks only the Projects whose keys made requests since 5 minutes before the last pass', async () => {
    const lastPass = await lastPassAnHourAgo();
    const active = await usedUpChatKey();
    const activeBeforeTheOverlap = await usedUpChatKey();
    const idle = await usedUpChatKey();
    budgets.bifrost.logRequests(chatKeyIdOf(active), minutesBefore(lastPass, 4));
    budgets.bifrost.logRequests(chatKeyIdOf(activeBeforeTheOverlap), minutesBefore(lastPass, 6));

    await budgets.hourlyPass();

    expect(await crossedOnConnect(active)).toMatchObject([{ level: 'chat', state: 'out' }]);
    expect(await crossedOnConnect(activeBeforeTheOverlap)).toEqual([]);
    expect(await crossedOnConnect(idle)).toEqual([]);
  });

  it('asks for every active key, from a UTC start time and with no end time', async () => {
    const lastPass = await lastPassAnHourAgo();
    const quiet = await usedUpChatKey();
    const busyKeys = Array.from({ length: 100 }, () => crypto.randomUUID());
    budgets.bifrost.holdVirtualKeys(busyKeys);
    for (const keyId of busyKeys) budgets.bifrost.logRequests(keyId, new Date(), 2);
    budgets.bifrost.logRequests(chatKeyIdOf(quiet), new Date());

    await budgets.hourlyPass();

    expect(await crossedOnConnect(quiet)).toMatchObject([{ level: 'chat', state: 'out' }]);
    const query = budgets.bifrost.rankingsRequests.at(-1);
    expect(query?.get('all')).toBe('true');
    expect(query?.get('start_time')).toBe(minutesBefore(lastPass, 5).toISOString());
    expect(query?.has('end_time')).toBe(false);
  });

  it('checks every Project when the request log can’t be read', async () => {
    await lastPassAnHourAgo();
    const idle = await usedUpChatKey();
    budgets.bifrost.failRankings(true);

    await budgets.hourlyPass();

    expect(await crossedOnConnect(idle)).toMatchObject([{ level: 'chat', state: 'out' }]);
  });

  it('starts from the next pass’s time once a pass is done', async () => {
    await lastPassAnHourAgo();
    const before = new Date();
    await budgets.hourlyPass();
    const after = new Date();

    await budgets.hourlyPass();

    const startTime = new Date(budgets.bifrost.rankingsRequests.at(-1)?.get('start_time') ?? 0);
    expect(startTime.getTime()).toBeGreaterThanOrEqual(minutesBefore(before, 5).getTime());
    expect(startTime.getTime()).toBeLessThanOrEqual(minutesBefore(after, 5).getTime());
  });

  it('keeps its window across a pass that couldn’t reach Bifrost', async () => {
    const lastPass = await lastPassAnHourAgo();
    const active = await usedUpChatKey();
    budgets.bifrost.logRequests(chatKeyIdOf(active), minutesBefore(lastPass, 4));
    budgets.bifrost.becomeUnreachable();
    try {
      await budgets.hourlyPass();
    } finally {
      budgets.bifrost.becomeReachable();
    }

    await budgets.hourlyPass();

    expect(await crossedOnConnect(active)).toMatchObject([{ level: 'chat', state: 'out' }]);
  });
});
