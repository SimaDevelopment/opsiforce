import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db';
import { startFakeMailgun, type FakeMailgun } from '../support/fake-mailgun';
import type { ObservedProject } from '../support/observation-seam';
import { clearProjectCreator } from '../support/project-fixtures';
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
  vi.restoreAllMocks();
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

function subjects(): string[] {
  return mailgun.received.map((mail) => mail.subject);
}

const OUT = '"Observed" is out of budget';
const NEARLY = '"Observed" is nearly out of budget';

interface NotificationOverrides {
  warningEmail?: boolean | null;
  warningThresholdPercent?: number | null;
  outOfBudgetEmail?: boolean | null;
}

async function setNotifications(project: ObservedProject, overrides: NotificationOverrides) {
  const manager = (await budgets.memberWith(project, ['can_manage_project_budget_settings'])).headers;
  const res = await budgets.app.inject({
    method: 'PUT',
    url: `/api/usage/projects/${project.projectId}/budget-notifications`,
    headers: manager,
    payload: { warningEmail: null, warningThresholdPercent: null, outOfBudgetEmail: null, ...overrides },
  });
  if (res.statusCode !== 200) throw new Error(`Notification settings PUT answered ${res.statusCode}: ${res.body}`);
}

async function nearlyOut(project: ObservedProject, level: BudgetLevel = 'chat', spent = 34, cap = 40) {
  await budgets.setBudget(project.projectId, level, { spent, cap });
  await budgets.checkAfterRun(project);
}

describe('a Budget that runs out', () => {
  it('emails the Project’s author once', async () => {
    const project = await usedUpBudget();

    await budgets.sendEmailsDueWithin(0);

    expect(mailgun.received.map((mail) => mail.to)).toEqual([await budgets.emailOf(project.member.userId)]);
    expect(subjects()).toEqual([OUT]);
  });

  it('emails once for each Budget that ran out', async () => {
    const project = await budgets.createProject();
    await seenFine(project, 'project');
    await seenFine(project, 'chat');
    await seenFine(project, 'app');

    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });
    await runOut(project, 'app');
    await budgets.sendEmailsDueWithin(0);

    const texts = mailgun.received.map((mail) => mail.text);
    expect(texts).toHaveLength(2);
    expect(texts).toEqual(
      expect.arrayContaining([
        expect.stringContaining('The chat budget is used up'),
        expect.stringContaining('The App budget is used up'),
      ])
    );
  });

  it('sends nothing more when a later check finds it still out', async () => {
    const project = await usedUpBudget();
    await budgets.sendEmailsDueWithin(0);

    await budgets.checkAfterRun(project);
    await budgets.checkAfterRun(project);
    await budgets.sendEmailsDueWithin(HOUR_MS);

    expect(subjects()).toEqual([OUT]);
  });

  it('emails a new Project whose first check after a chat run finds it already out', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });

    await budgets.checkAfterRun(project);
    await budgets.sendEmailsDueWithin(0);

    expect(subjects()).toEqual([OUT]);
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

    expect(subjects()).toEqual([OUT, OUT]);
  });

  it('emails again when it runs out after its cap was raised', async () => {
    const project = await usedUpBudget();
    await budgets.sendEmailsDueWithin(0);

    await runOut(project, 'chat', 60);
    await budgets.sendEmailsDueWithin(0);

    expect(subjects()).toEqual([OUT, OUT]);
    expect(mailgun.received[1].text).toContain('$60.00 of $60.00 spent');
  });
});

describe('a Budget that runs out without an email', () => {
  it('sends nothing while the Project’s out-of-budget email is off, nor once it is turned on', async () => {
    const project = await budgets.createProject();
    await setNotifications(project, { outOfBudgetEmail: false });
    await seenFine(project);

    await runOut(project);
    await setNotifications(project, { outOfBudgetEmail: true });
    await budgets.checkAfterRun(project);
    await budgets.sendEmailsDueWithin(HOUR_MS);

    expect(mailgun.received).toEqual([]);
  });

  it('sends nothing when the check on start is the first to find it already out, as on the first deploy', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });

    await budgets.checkEveryProjectOnStart();
    await budgets.checkAfterRun(project);
    await budgets.sendEmailsDueWithin(HOUR_MS);

    expect(mailgun.received).toEqual([]);
  });

  it('sends nothing when the Organization’s Budget runs out', async () => {
    const project = await budgets.createProject();
    await budgets.setBudget(project.projectId, 'tenant', { spent: 10, cap: 500, duration: '1M' });
    await budgets.checkAfterRun(project);

    await runOut(project, 'tenant', 500);
    await budgets.sendEmailsDueWithin(HOUR_MS);

    expect(mailgun.received).toEqual([]);
  });

  it('sends nothing for a Project with no author, as a pool slot has none', async () => {
    const project = await budgets.createProject();
    await clearProjectCreator(project.projectId);
    await seenFine(project);

    await runOut(project);
    await budgets.sendEmailsDueWithin(HOUR_MS);

    expect(mailgun.received).toEqual([]);
  });

  it('sends nothing when Bifrost can’t be read', async () => {
    const project = await budgets.createProject();
    await seenFine(project);
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 40 });

    budgets.bifrost.becomeUnreachable();
    await budgets.checkAfterRun(project);
    await budgets.sendEmailsDueWithin(HOUR_MS);

    expect(mailgun.received).toEqual([]);
  });
});

describe('sending a budget email', () => {
  it.each(['rate-limited', 'refused'] as const)('retries a minute later when Mailgun is %s', async (answer) => {
    await usedUpBudget();
    await mailgun.answer(answer);

    await budgets.sendEmailsDueWithin(0);
    await mailgun.answer('sent');
    await budgets.sendEmailsDueWithin(MINUTE_MS - 1000);
    expect(mailgun.sent).toHaveLength(0);

    await budgets.sendEmailsDueWithin(MINUTE_MS);

    expect(mailgun.sent).toHaveLength(1);
  });

  it('drops a retry once the cap was raised in between', async () => {
    const project = await usedUpBudget();
    await mailgun.answer('rate-limited');
    await budgets.sendEmailsDueWithin(0);

    await mailgun.answer('sent');
    await budgets.setBudget(project.projectId, 'chat', { spent: 40, cap: 100 });
    await budgets.checkAfterRun(project);
    await budgets.sendEmailsDueWithin(MINUTE_MS);

    expect(mailgun.sent).toHaveLength(0);
  });

  it('gives up when the fifth attempt is still rate-limited', async () => {
    await usedUpBudget();
    await mailgun.answer('rate-limited');

    await budgets.sendEmailsDueWithin(DAY_MS);

    expect(mailgun.received).toHaveLength(5);
  });

  it('never retries after another 4xx', async () => {
    await usedUpBudget();
    await mailgun.answer('rejected');

    await budgets.sendEmailsDueWithin(DAY_MS);

    expect(mailgun.received).toHaveLength(1);
  });

  it.each(['server-error', 'timeout'] as const)('never retries after a %s, so it can’t arrive twice', async (answer) => {
    await usedUpBudget();
    await mailgun.answer(answer);

    await budgets.sendEmailsDueWithin(DAY_MS);

    expect(mailgun.received).toHaveLength(1);
  });

  it('is queued by the next check when queueing it failed', async () => {
    const project = await budgets.createProject();
    await seenFine(project);
    budgets.failNextEmailQueueing();
    await runOut(project);
    expect(budgets.queuedEmails()).toEqual([]);

    await budgets.checkAfterRun(project);
    await budgets.sendEmailsDueWithin(0);

    expect(mailgun.received.map((mail) => mail.to)).toEqual([await budgets.emailOf(project.member.userId)]);
  });

  it('is queued even when reading the stored state fails right after the claim committed', async () => {
    const project = await budgets.createProject();
    await seenFine(project);
    const commit = db.transaction.bind(db);
    vi.spyOn(db, 'transaction').mockImplementationOnce((async (...args: Parameters<typeof db.transaction>) => {
      const committed = await commit(...args);
      vi.spyOn(db, 'select').mockImplementationOnce(() => {
        throw new Error('Connection terminated unexpectedly');
      });
      return committed;
    }) as typeof db.transaction);

    await runOut(project);
    await budgets.sendEmailsDueWithin(0);

    expect(subjects()).toEqual([OUT]);
  });

  it('is retried when the email can’t be built', async () => {
    await usedUpBudget();
    vi.spyOn(db, 'select').mockImplementationOnce(() => {
      throw new Error('Connection terminated unexpectedly');
    });

    await budgets.sendEmailsDueWithin(0);
    expect(mailgun.received).toHaveLength(0);
    await budgets.sendEmailsDueWithin(MINUTE_MS);

    expect(mailgun.received).toHaveLength(1);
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
    const settingsUrl = `${PLATFORM_URL}/projects/${project.projectId}?settings=budgets&tenant=${project.tenant.name}`;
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
  });
});

describe('a Test Project Reset', () => {
  it('forgets that its budget emails went out, so the next test run emails again', async () => {
    const { project, reset } = await budgets.createTestProject();
    await seenFine(project);
    await runOut(project);
    await budgets.sendEmailsDueWithin(0);

    expect(await reset()).toBe(204);

    await runOut(project);
    await budgets.sendEmailsDueWithin(0);

    expect(mailgun.received.map((mail) => mail.subject)).toEqual([
      '"Budgeted test" is out of budget',
      '"Budgeted test" is out of budget',
    ]);
  });
});

describe('a Budget that reaches the Warning threshold', () => {
  it('emails the author once when the Project turns the warning email on', async () => {
    const project = await budgets.createProject();
    await setNotifications(project, { warningEmail: true });
    await seenFine(project);

    await nearlyOut(project);
    await budgets.checkAfterRun(project);
    await budgets.sendEmailsDueWithin(HOUR_MS);

    expect(subjects()).toEqual([NEARLY]);
    expect(mailgun.received.map((mail) => mail.to)).toEqual([await budgets.emailOf(project.member.userId)]);
  });

  it('is not sent while the warning email is off, as it is by default', async () => {
    const project = await budgets.createProject();
    await seenFine(project);

    await nearlyOut(project);
    await budgets.sendEmailsDueWithin(HOUR_MS);

    expect(mailgun.received).toEqual([]);
  });

  it('is not sent when spend jumps past the threshold and the cap in one check; only the out-of-budget email goes', async () => {
    const project = await budgets.createProject();
    await setNotifications(project, { warningEmail: true });
    await seenFine(project);

    await runOut(project);
    await budgets.sendEmailsDueWithin(HOUR_MS);

    expect(subjects()).toEqual([OUT]);
  });

  it('is sent at once when the threshold is lowered below today’s spend', async () => {
    const project = await budgets.createProject();
    await setNotifications(project, { warningEmail: true });
    await seenFine(project, 'chat');
    await budgets.setBudget(project.projectId, 'chat', { spent: 20, cap: 40 });

    await setNotifications(project, { warningEmail: true, warningThresholdPercent: 50 });
    await budgets.sendEmailsDueWithin(0);

    expect(subjects()).toEqual([NEARLY]);
  });

  it('tells the author how much of which Budget is used, when it resets and what stops when it runs out', async () => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-11-17T12:00:00Z'));
    const project = await budgets.createProject();
    await setNotifications(project, { warningEmail: true });
    await seenFine(project, 'chat', new Date('2026-11-10T00:00:00Z'));
    await nearlyOut(project);

    await budgets.sendEmailsDueWithin(0);

    const [mail] = mailgun.received;
    const settingsUrl = `${PLATFORM_URL}/projects/${project.projectId}?settings=budgets&tenant=${project.tenant.name}`;
    expect(mail.subject).toBe('"Observed" is nearly out of budget');
    expect(mail.text).toBe(
      [
        '"Observed" is nearly out of budget',
        '',
        'Observed has used 85% of its chat budget ($34.00 of $40.00). It resets on Dec 10, 2026 (UTC). When it runs out, the agent can’t answer until it resets or someone raises it. The App keeps working.',
        '',
        `Open Project Settings: ${settingsUrl}`,
        '',
        `You’re getting this because you created Observed in ${project.tenant.name}. Someone who manages this Project’s budget can change or turn off these emails in the Project’s settings. Replies aren’t read.`,
      ].join('\n')
    );
    expect(mail.html).toContain(`href="${settingsUrl.replace('&', '&amp;')}"`);
    expect(mail.html).toContain('Open Project Settings</a>');
    expect(mail.headers).toEqual({ 'Auto-Submitted': 'auto-generated' });
    expect(mail.options).toEqual({ tracking: 'no', 'tracking-clicks': 'no', 'tracking-opens': 'no' });
  });

  it.each([
    ['project', 'Observed has used 85% of its budget', 'the agent can’t answer and the App’s AI calls fail until'],
    [
      'app',
      'Observed has used 85% of its App budget',
      'the App’s AI calls fail until it resets or someone raises it. Chat keeps working.',
    ],
  ] as const)('names the %s Budget and what stops when it runs out', async (level, names, stops) => {
    const project = await budgets.createProject();
    await setNotifications(project, { warningEmail: true });
    await seenFine(project, level);

    await nearlyOut(project, level);
    await budgets.sendEmailsDueWithin(0);

    expect(mailgun.received[0].text).toContain(names);
    expect(mailgun.received[0].text).toContain(stops);
  });

  it('is not sent again this period after the threshold is raised and reached again', async () => {
    const project = await budgets.createProject();
    await setNotifications(project, { warningEmail: true });
    await seenFine(project);
    await nearlyOut(project, 'chat', 33);
    await budgets.sendEmailsDueWithin(0);

    await setNotifications(project, { warningEmail: true, warningThresholdPercent: 90 });
    await nearlyOut(project, 'chat', 37);
    await budgets.sendEmailsDueWithin(HOUR_MS);

    expect(subjects()).toEqual([NEARLY]);
  });
});
