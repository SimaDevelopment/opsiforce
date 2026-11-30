export const BUDGET_CHECK_QUEUE = 'budget-checks';

export const BUDGET_CHECK_JOB = 'check-project';

export const BUDGET_HOURLY_PASS_JOB = 'hourly-pass';

export const BUDGET_CHECK_EVERY_PROJECT_JOB = 'check-every-project';

export const RUN_ENDED_CHECK_DELAY_MS = 15_000;

export interface BudgetCheckJobData {
  projectId: string;
}

export type BudgetLevel = 'tenant' | 'project' | 'chat' | 'app';

export const BUDGET_LEVELS: readonly BudgetLevel[] = ['tenant', 'project', 'chat', 'app'];

export type BudgetCrossing = 'out' | 'nearly';

export type BudgetCheckScope = { projectId: string } | { projectIds: readonly string[] } | { tenantId: string } | 'all';

export const BUDGET_EMAIL_QUEUE = 'budget-emails';

export const BUDGET_EMAIL_JOB = 'send';

export const BUDGET_EMAIL_ATTEMPTS = 5;

export const BUDGET_EMAIL_FIRST_RETRY_MS = 60_000;

export interface BudgetEmailJobData {
  notificationId: string;
}

export type ProjectBudgetLevel = Exclude<BudgetLevel, 'tenant'>;

export type BudgetNotificationKind = 'warning' | 'out';

export type BudgetNotificationSkipReason = 'email_off' | 'first_sight' | 'mail_not_configured' | 'jumped_past_both';

export interface BudgetCheckOptions {
  keysFromMemory?: boolean;
}

export interface CrossedBudget {
  level: BudgetLevel;
  state: BudgetCrossing;
  spent: number;
  cap: number;
  percent: number;
  resetsAt: string;
}
