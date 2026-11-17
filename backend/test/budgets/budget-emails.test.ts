import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFakeMailgun, type FakeMailgun } from '../support/fake-mailgun';
import type { ObservedProject } from '../support/observation-seam';
import { clearProjectCreator } from '../support/project-fixtures';
import { waitFor } from '../support/wait-for';
import { createBudgetsHarness, PLATFORM_URL, type BudgetLevel, type BudgetsHarness } from './support/budgets';

type ProjectBudget = Exclude<BudgetLevel, 'tenant'>;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

let mailgun: FakeMailgun;
let budgets: BudgetsHarness;

beforeAll(async () => {
  mailgun = await startFakeMailgun();
  budgets = await createBudgetsHarness({ mailgun });
});

afterAll(async () => {
  await budgets?.close();
  await mailgun?.close();
});

beforeEach(async () => {
  await budgets.seam.reset();
  await mailgun.reset();
});

afterEach(() => {
  vi.useRealTimers();
  budgets.bifrost.becomeReachable();
});

async function seenFine(project: ObservedProject, level: BudgetLevel = 'chat', createdAt?: Date) {
  await budgets.setBudget(project.projectId, level, { spent: 10, cap: 40, duration: '1M', createdAt });
  await budgets.checkAfterRun(project);
}

async function runOut(project: ObservedProject, level: BudgetLevel = 'chat', cap = 40) {
  await budgets.setBudget(project.projectId, level, { spent: cap, cap });
  await budgets.checkAfterRun(project);
}

async function usedUpBudget(level: ProjectBudget = 'chat'): Promise<ObservedProject> {
  const project = await budgets.createProject();
  await seenFine(project, level);
  await runOut(project, level);
  return project;
}

async function notificationOf(project: ObservedProject) {
  const [notification] = await budgets.notificationsOf(project.projectId);
  if (!notification) throw new Error(`Project ${project.projectId} has no budget notification`);
  return notification;
}

async function statusOf(project: ObservedProject): Promise<string> {
  return (await notificationOf(project)).status;
}

function setOutOfBudgetEmail(project: ObservedProject, headers: Record<string, string>, on: boolean) {
  return budgets.app.inject({
    method: 'PUT',
    url: `/api/usage/projects/${project.projectId}/budget-notifications`,
    headers,
    payload: { warningEmail: null, warningThresholdPercent: null, outOfBudgetEmail: on },
  });
}

describe('a Budget that runs out', () => {
  it('emails the Project’s author once', async () => {
    const project = await usedUpBudget();

    await budgets.sendEmailsDueWithin(0);

    expect(mailgun.received.map((mail) => mail.to)).toEqual([await budgets.emailOf(project.member.userId)]);
    expect(await budgets.notificationsOf(project.projectId)).toMatchObject([
      { budget: 'chat', kind: 'out', cap: 40, status: 'sent', recipientUserId: project.member.userId },
    ]);
  });

  it('keeps one row per Budget that ran out', async () => {
    const project = await budgets.createProject();
    await seenFine(project, 'project');
    await seenFine(project, 'chat');
    await seenFine(project, 'app');

    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });
    await runOut(project, 'app');
    await budgets.sendEmailsDueWithin(0);

    const notifications = await budgets.notificationsOf(project.projectId);
    expect(notifications.map(({ budget, kind, status }) => ({ budget, kind, status }))).toEqual(
      expect.arrayContaining([
        { budget: 'chat', kind: 'out', status: 'sent' },
        { budget: 'app', kind: 'out', status: 'sent' },
      ])
    );
    expect(notifications).toHaveLength(2);
    expect(mailgun.received).toHaveLength(2);
  });

  it('adds nothing when a later check finds it still out', async () => {
    const project = await usedUpBudget();
    await budgets.sendEmailsDueWithin(0);

    await budgets.checkAfterRun(project);
    await budgets.checkAfterRun(project);
    await budgets.sendEmailsDueWithin(HOUR_MS);

    expect(await budgets.notificationsOf(project.projectId)).toHaveLength(1);
    expect(mailgun.received).toHaveLength(1);
  });

  it('emails again when it runs out in its next period', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', {
      spent: 10,
      cap: 40,
      duration: '1d',
      createdAt: new Date(Date.now() - 12 * HOUR_MS),
    });
    await budgets.checkAfterRun(project);
    await runOut(project);
    await budgets.sendEmailsDueWithin(0);

    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(Date.now() + DAY_MS);
    await budgets.checkAfterRun(project);
    await budgets.sendEmailsDueWithin(0);

    const notifications = await budgets.notificationsOf(project.projectId);
    expect(notifications.map((notification) => notification.status)).toEqual(['sent', 'sent']);
    expect(notifications[1].periodStart.getTime() - notifications[0].periodStart.getTime()).toBe(DAY_MS);
    expect(mailgun.received).toHaveLength(2);
  });

  it('emails again when it runs out after its cap was raised', async () => {
    const project = await usedUpBudget();
    await budgets.sendEmailsDueWithin(0);

    await runOut(project, 'chat', 60);
    await budgets.sendEmailsDueWithin(0);

    const notifications = await budgets.notificationsOf(project.projectId);
    expect(notifications.map(({ cap, status }) => ({ cap, status }))).toEqual([
      { cap: 40, status: 'sent' },
      { cap: 60, status: 'sent' },
    ]);
    expect(mailgun.received).toHaveLength(2);
  });
});

describe('a Budget that runs out without an email', () => {
  it('is recorded as skipped when the Project’s out-of-budget email is off, and stays unsent once it is on', async () => {
    const project = await budgets.createProject();
    const manager = (await budgets.memberWith(project, ['can_manage_project_budget_settings'])).headers;
    expect((await setOutOfBudgetEmail(project, manager, false)).statusCode).toBe(200);
    await seenFine(project);

    await runOut(project);
    expect((await setOutOfBudgetEmail(project, manager, true)).statusCode).toBe(200);
    await budgets.checkAfterRun(project);
    await budgets.sendEmailsDueWithin(HOUR_MS);

    expect(await budgets.notificationsOf(project.projectId)).toMatchObject([
      { budget: 'chat', kind: 'out', status: 'skipped', skipReason: 'email_off' },
    ]);
    expect(mailgun.received).toEqual([]);
  });

  it('is recorded as skipped when the first check of the Budget finds it already out', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });

    await budgets.checkAfterRun(project);
    await budgets.checkAfterRun(project);
    await budgets.sendEmailsDueWithin(HOUR_MS);

    expect(await budgets.notificationsOf(project.projectId)).toMatchObject([
      { budget: 'chat', kind: 'out', status: 'skipped', skipReason: 'first_sight' },
    ]);
    expect(mailgun.received).toEqual([]);
  });

  it('records nothing when the Organization’s Budget runs out', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'tenant', { spent: 10, cap: 500, duration: '1M' });
    await budgets.checkAfterRun(project);

    await runOut(project, 'tenant', 500);
    await budgets.sendEmailsDueWithin(HOUR_MS);

    expect(await budgets.notificationsOf(project.projectId)).toEqual([]);
    expect(mailgun.received).toEqual([]);
  });

  it('records nothing for a Project with no author, as a pool slot has none', async () => {
    const project = await budgets.createProject();
    await clearProjectCreator(project.projectId);
    await seenFine(project);

    await runOut(project);
    await budgets.sendEmailsDueWithin(HOUR_MS);

    expect(await budgets.notificationsOf(project.projectId)).toEqual([]);
    expect(mailgun.received).toEqual([]);
  });

  it('records and sends nothing when Bifrost can’t be read', async () => {
    const project = await budgets.createProject();
    await seenFine(project);
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });

    budgets.bifrost.becomeUnreachable();
    await budgets.checkAfterRun(project);
    await budgets.sendEmailsDueWithin(HOUR_MS);

    expect(await budgets.notificationsOf(project.projectId)).toEqual([]);
    expect(mailgun.received).toEqual([]);
  });
});

describe('sending a budget email', () => {
  it('claims the row before it sends', async () => {
    const project = await usedUpBudget();
    expect(await statusOf(project)).toBe('pending');
    await mailgun.answer('sent', { delayMs: 300 });

    await budgets.sendEmailsWhile(() => waitFor(async () => (await statusOf(project)) === 'sending'));

    expect(await statusOf(project)).toBe('sent');
  });

  it('stores Mailgun’s id and the time it was sent', async () => {
    const project = await usedUpBudget();
    const before = Date.now();

    await budgets.sendEmailsDueWithin(0);

    const notification = await notificationOf(project);
    expect(notification.providerMessageId).toMatch(/^<fake-\d+@mail\.example-org\.com>$/);
    expect(notification.sentAt?.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it.each(['rate-limited', 'refused'] as const)(
    'puts the row back to pending when Mailgun is %s and retries a minute later',
    async (answer) => {
      const project = await usedUpBudget();
      await mailgun.answer(answer);

      await budgets.sendEmailsDueWithin(0);
      expect(await statusOf(project)).toBe('pending');
      await mailgun.answer('sent');
      await budgets.sendEmailsDueWithin(MINUTE_MS - 1000);
      expect(mailgun.sent).toHaveLength(0);

      await budgets.sendEmailsDueWithin(MINUTE_MS);

      expect(await statusOf(project)).toBe('sent');
      expect(mailgun.sent).toHaveLength(1);
    }
  );

  it('gives up as failed when the fifth attempt is still rate-limited', async () => {
    const project = await usedUpBudget();
    await mailgun.answer('rate-limited');

    await budgets.sendEmailsDueWithin(DAY_MS);

    expect(mailgun.received).toHaveLength(5);
    expect(await statusOf(project)).toBe('failed');
  });

  it('marks the row failed on another 4xx and never retries', async () => {
    const project = await usedUpBudget();
    await mailgun.answer('rejected');

    await budgets.sendEmailsDueWithin(DAY_MS);

    expect(mailgun.received).toHaveLength(1);
    expect(await statusOf(project)).toBe('failed');
  });

  it.each(['server-error', 'timeout'] as const)('marks the row unknown on a %s and never retries', async (answer) => {
    const project = await usedUpBudget();
    await mailgun.answer(answer);

    await budgets.sendEmailsDueWithin(DAY_MS);

    expect(mailgun.received).toHaveLength(1);
    expect(await statusOf(project)).toBe('unknown');
  });

  it('sends nothing when the same job runs again', async () => {
    const project = await usedUpBudget();
    await budgets.sendEmailsDueWithin(0);

    await budgets.runEmailJobAgain((await notificationOf(project)).id);

    expect(mailgun.received).toHaveLength(1);
    expect(await statusOf(project)).toBe('sent');
  });
});

describe('the out-of-budget email', () => {
  it('tells the author which Budget ran out, what stops, when it resets and where to change it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-11-17T12:00:00Z'));
    const project = await budgets.createProject();
    await seenFine(project, 'chat', new Date('2026-11-10T00:00:00Z'));
    await runOut(project);

    await budgets.sendEmailsDueWithin(0);

    const [mail] = mailgun.received;
    const settingsUrl = `${PLATFORM_URL}/projects/${project.projectId}?settings=budgets`;
    const footer = `You’re getting this because you created Observed in ${project.tenant.name}. Someone who manages this Project’s budget can change or turn off these emails in the Project’s settings. Replies aren’t read.`;
    expect(mail.to).toBe(await budgets.emailOf(project.member.userId));
    expect(mail.subject).toBe('"Observed" is out of budget');
    expect(mail.text).toBe(
      [
        '"Observed" is out of budget',
        '',
        'The chat budget is used up: $40.00 of $40.00 spent. The agent can’t answer until it resets on Dec 10, 2026 (UTC) or someone raises it. The App keeps working.',
        '',
        `Open Project Settings: ${settingsUrl}`,
        '',
        footer,
      ].join('\n')
    );
    expect(mail.html).toContain(`href="${settingsUrl.replace('&', '&amp;')}"`);
    expect(mail.html).toContain('Open Project Settings</a>');
    expect(mail.html).toContain('You’re getting this because you created Observed in');
    expect(mail.headers).toEqual({ 'Auto-Submitted': 'auto-generated' });
    expect(mail.variables).toEqual({ 'notification-id': (await notificationOf(project)).id });
    expect(mail.options).toEqual({ tracking: 'no', 'tracking-clicks': 'no', 'tracking-opens': 'no' });
    expect(mail.bcc).toBe('');
  });

  it.each([
    ['project', 'The Project’s budget is used up', 'The agent can’t answer and the App’s AI calls fail until'],
    ['app', 'The App budget is used up', 'The App’s AI calls fail until'],
  ] as const)('names the %s Budget and what stops', async (level, names, stops) => {
    await usedUpBudget(level);

    await budgets.sendEmailsDueWithin(0);

    expect(mailgun.received[0].text).toContain(names);
    expect(mailgun.received[0].text).toContain(stops);
  });

  it('goes to the human who asked for a Project an agent created', async () => {
    const { project } = await budgets.createTestProject();
    await seenFine(project);
    await runOut(project);

    await budgets.sendEmailsDueWithin(0);

    expect(mailgun.received.map((mail) => mail.to)).toEqual([await budgets.emailOf(project.member.userId)]);
    expect(await notificationOf(project)).toMatchObject({ recipientUserId: project.member.userId, status: 'sent' });
  });
});
