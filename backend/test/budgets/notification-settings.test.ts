import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ObservedProject } from '../support/observation-seam';
import { addMember, createTenant } from '../support/project-fixtures';
import { createBudgetsHarness, type BudgetsHarness } from './support/budgets';

let budgets: BudgetsHarness;

const PLATFORM_START = { warningEmail: false, warningThresholdPercent: 80, outOfBudgetEmail: true };

beforeAll(async () => {
  budgets = await createBudgetsHarness();
});

afterAll(async () => {
  await budgets?.close();
});

beforeEach(() => budgets.seam.reset());

afterEach(async () => {
  const res = await putPlatformDefaults(await platformAdmin(), PLATFORM_START);
  expect(res.statusCode).toBe(200);
});

async function platformAdmin(): Promise<Record<string, string>> {
  const tenant = await createTenant(budgets.app);
  return (await addMember(budgets.app, tenant, ['can_manage_platform_defaults'])).headers;
}

async function budgetManagerOf(project: ObservedProject): Promise<Record<string, string>> {
  return (await budgets.memberWith(project, ['can_manage_project_budget_settings'])).headers;
}

function getSettings(project: ObservedProject, headers: Record<string, string>) {
  return budgets.app.inject({
    method: 'GET',
    url: `/api/usage/projects/${project.projectId}/budget-notifications`,
    headers,
  });
}

function putSettings(project: ObservedProject, headers: Record<string, string>, payload: object) {
  return budgets.app.inject({
    method: 'PUT',
    url: `/api/usage/projects/${project.projectId}/budget-notifications`,
    headers,
    payload,
  });
}

function getPlatformDefaults(headers: Record<string, string>) {
  return budgets.app.inject({ method: 'GET', url: '/api/defaults/global/budget-notifications', headers });
}

function putPlatformDefaults(headers: Record<string, string>, payload: object) {
  return budgets.app.inject({
    method: 'PUT',
    url: '/api/defaults/global/budget-notifications',
    headers,
    payload,
  });
}

const FOLLOWING_THE_PLATFORM = {
  warningEmail: { value: false, source: 'platform', platformDefault: false },
  warningThresholdPercent: { value: 80, source: 'platform', platformDefault: 80 },
  outOfBudgetEmail: { value: true, source: 'platform', platformDefault: true },
};

function allBudgetsReads(): number {
  return budgets.bifrost.requests.filter(
    (request) => request.method === 'GET' && request.path === '/api/governance/budgets'
  ).length;
}

describe('a Project’s budget notification settings', () => {
  it('follow the platform defaults until the Project changes them', async () => {
    const project = await budgets.createProject();

    const res = await getSettings(project, project.member.headers);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(FOLLOWING_THE_PLATFORM);
  });

  it('give each changed setting its own value and source', async () => {
    const project = await budgets.createProject();
    const manager = await budgetManagerOf(project);

    const res = await putSettings(project, manager, {
      warningEmail: true,
      warningThresholdPercent: 65,
      outOfBudgetEmail: null,
    });

    const expected = {
      warningEmail: { value: true, source: 'project', platformDefault: false },
      warningThresholdPercent: { value: 65, source: 'project', platformDefault: 80 },
      outOfBudgetEmail: { value: true, source: 'platform', platformDefault: true },
    };
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(expected);
    expect((await getSettings(project, project.member.headers)).json()).toEqual(expected);
  });

  it('go back to the platform default when set to null', async () => {
    const project = await budgets.createProject();
    const manager = await budgetManagerOf(project);
    await putSettings(project, manager, { warningEmail: true, warningThresholdPercent: 65, outOfBudgetEmail: false });

    const res = await putSettings(project, manager, {
      warningEmail: null,
      warningThresholdPercent: null,
      outOfBudgetEmail: null,
    });

    expect(res.statusCode).toBe(200);
    expect((await getSettings(project, project.member.headers)).json()).toEqual(FOLLOWING_THE_PLATFORM);
  });

  it.each([0, 100, 50.5, '80'])('refuse a Warning threshold of %j', async (threshold) => {
    const project = await budgets.createProject();
    const manager = await budgetManagerOf(project);

    const res = await putSettings(project, manager, {
      warningEmail: null,
      warningThresholdPercent: threshold,
      outOfBudgetEmail: null,
    });

    expect(res.statusCode).toBe(400);
    expect((await getSettings(project, project.member.headers)).json()).toEqual(FOLLOWING_THE_PLATFORM);
  });

  it('refuse an email setting that is not on, off or null', async () => {
    const project = await budgets.createProject();
    const manager = await budgetManagerOf(project);

    const res = await putSettings(project, manager, {
      warningEmail: 'yes',
      warningThresholdPercent: null,
      outOfBudgetEmail: null,
    });

    expect(res.statusCode).toBe(400);
  });

  it('turn the Project Nearly out of budget at once when the threshold is lowered below its spend', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'project', { spent: 30, cap: 50 });
    await budgets.checkAfterRun(project);
    const stream = await budgets.openStream(project.member);
    expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([]);

    const res = await putSettings(project, await budgetManagerOf(project), {
      warningEmail: null,
      warningThresholdPercent: 50,
      outOfBudgetEmail: null,
    });

    expect(res.statusCode).toBe(200);
    expect(await budgets.latestBudgets(stream, project.projectId, 2)).toMatchObject([
      { level: 'project', state: 'nearly', spent: 30, cap: 50, percent: 60 },
    ]);
  });

  it('judge the Organization’s Budget by the Project’s own threshold', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'tenant', { spent: 300, cap: 500 });
    await budgets.checkAfterRun(project);
    const stream = await budgets.openStream(project.member);
    expect(await budgets.latestBudgets(stream, project.projectId)).toEqual([]);

    await putSettings(project, await budgetManagerOf(project), {
      warningEmail: null,
      warningThresholdPercent: 60,
      outOfBudgetEmail: null,
    });

    expect(await budgets.latestBudgets(stream, project.projectId, 2)).toMatchObject([
      { level: 'tenant', state: 'nearly' },
    ]);
  });

  it('are refused to a member who cannot manage the Project’s budget', async () => {
    const project = await budgets.createProject();
    const headers = (await budgets.memberWith(project, ['can_manage_tenant_budget', 'can_manage_platform_defaults']))
      .headers;

    const res = await putSettings(project, headers, {
      warningEmail: true,
      warningThresholdPercent: 50,
      outOfBudgetEmail: false,
    });

    expect(res.statusCode).toBe(403);
    expect((await getSettings(project, project.member.headers)).json()).toEqual(FOLLOWING_THE_PLATFORM);
  });

  it('are read by any member who can see the Project, and by no one else', async () => {
    const project = await budgets.createProject();
    const noPermissions = (await budgets.memberWith(project, [])).headers;
    const outsider = await addMember(budgets.app, await createTenant(budgets.app), [
      'can_manage_project_budget_settings',
    ]);

    expect((await getSettings(project, noPermissions)).statusCode).toBe(200);
    expect((await getSettings(project, outsider.headers)).statusCode).toBe(404);
  });
});

describe('the platform’s budget notification defaults', () => {
  it('start as warning email off, 80% and out-of-budget email on', async () => {
    const res = await getPlatformDefaults(await platformAdmin());

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(PLATFORM_START);
  });

  it('reach every Project that follows them, and not one that changed its own, at once', async () => {
    const following = await budgets.createProject();
    const changed = await budgets.createProject();
    for (const project of [following, changed]) {
      await budgets.setBudget(project.projectId, 'project', { spent: 70, cap: 100 });
    }
    await putSettings(changed, await budgetManagerOf(changed), {
      warningEmail: null,
      warningThresholdPercent: 90,
      outOfBudgetEmail: null,
    });
    const followingStream = await budgets.openStream(following.member);
    const changedStream = await budgets.openStream(changed.member);
    expect(await budgets.latestBudgets(followingStream, following.projectId)).toEqual([]);
    const readsBefore = allBudgetsReads();

    const res = await putPlatformDefaults(await platformAdmin(), {
      warningEmail: true,
      warningThresholdPercent: 70,
      outOfBudgetEmail: false,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ warningEmail: true, warningThresholdPercent: 70, outOfBudgetEmail: false });
    expect(allBudgetsReads()).toBe(readsBefore + 1);
    expect(await budgets.latestBudgets(followingStream, following.projectId, 2)).toMatchObject([
      { level: 'project', state: 'nearly', spent: 70, cap: 100 },
    ]);
    expect(await budgets.latestBudgets(changedStream, changed.projectId)).toEqual([]);
    expect((await getSettings(following, following.member.headers)).json()).toEqual({
      warningEmail: { value: true, source: 'platform', platformDefault: true },
      warningThresholdPercent: { value: 70, source: 'platform', platformDefault: 70 },
      outOfBudgetEmail: { value: false, source: 'platform', platformDefault: false },
    });
    expect((await getSettings(changed, changed.member.headers)).json()).toMatchObject({
      warningThresholdPercent: { value: 90, source: 'project', platformDefault: 70 },
    });
  });

  it.each([
    ['a threshold of 0', { ...PLATFORM_START, warningThresholdPercent: 0 }],
    ['a threshold of 100', { ...PLATFORM_START, warningThresholdPercent: 100 }],
    ['a fractional threshold', { ...PLATFORM_START, warningThresholdPercent: 79.5 }],
    ['a null setting', { ...PLATFORM_START, warningEmail: null }],
    ['a missing setting', { warningThresholdPercent: 80, outOfBudgetEmail: true }],
  ])('refuse %s', async (_name, payload) => {
    const admin = await platformAdmin();

    const res = await putPlatformDefaults(admin, payload);

    expect(res.statusCode).toBe(400);
    expect((await getPlatformDefaults(admin)).json()).toEqual(PLATFORM_START);
  });

  it('are neither read nor changed by a member without the platform defaults permission', async () => {
    const tenant = await createTenant(budgets.app);
    const { headers } = await addMember(budgets.app, tenant, [
      'can_manage_tenant_defaults',
      'can_manage_project_budget_settings',
    ]);

    const read = await getPlatformDefaults(headers);
    const write = await putPlatformDefaults(headers, { ...PLATFORM_START, warningThresholdPercent: 50 });

    expect(read.statusCode).toBe(403);
    expect(write.statusCode).toBe(403);
    expect((await getPlatformDefaults(await platformAdmin())).json()).toEqual(PLATFORM_START);
  });
});
