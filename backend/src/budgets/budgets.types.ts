export const BUDGET_CHECK_QUEUE = 'budget-checks';

export const BUDGET_CHECK_JOB = 'check-project';

export const RUN_ENDED_CHECK_DELAY_MS = 15_000;

export interface BudgetCheckJobData {
  projectId: string;
}

export type BudgetLevel = 'tenant' | 'project' | 'chat' | 'app';

export const BUDGET_LEVELS: readonly BudgetLevel[] = ['tenant', 'project', 'chat', 'app'];

export type BudgetCrossing = 'out' | 'nearly';

export type BudgetCheckScope = { projectId: string } | { projectIds: readonly string[] } | { tenantId: string } | 'all';

export const BUDGET_HOURLY_PASS_QUEUE = 'budget-hourly-pass';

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
