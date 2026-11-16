export type BudgetLevel = 'tenant' | 'project' | 'chat' | 'app';

export type BudgetCrossing = 'out' | 'nearly';

export interface CrossedBudget {
  level: BudgetLevel;
  state: BudgetCrossing;
  spent: number;
  cap: number;
  percent: number;
  resetsAt: string;
}

export interface RowBudgetSign {
  state: BudgetCrossing;
  label: string;
  tooltip: string;
}

const ROW_BUDGET_NAMES: Partial<Record<BudgetLevel, string>> = {
  project: 'this Project’s Budget',
  chat: 'the chat Budget',
  app: 'the App’s Budget',
};

const ROW_LEVELS = Object.keys(ROW_BUDGET_NAMES) as BudgetLevel[];

const STATE_NAMES: Record<BudgetCrossing, string> = {
  out: 'Out of budget',
  nearly: 'Nearly out of budget',
};

export function isStillCrossed(budget: CrossedBudget, now: number): boolean {
  return Date.parse(budget.resetsAt) > now;
}

export function mostSevere(budgets: readonly CrossedBudget[], levels: readonly BudgetLevel[]): CrossedBudget | null {
  const severity = (budget: CrossedBudget) =>
    (budget.state === 'out' ? 0 : levels.length) + levels.indexOf(budget.level);
  return (
    budgets.filter((budget) => levels.includes(budget.level)).toSorted((a, b) => severity(a) - severity(b))[0] ?? null
  );
}

export function formatResetDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function rowBudgetSign(budgets: readonly CrossedBudget[]): RowBudgetSign | null {
  const budget = mostSevere(budgets, ROW_LEVELS);
  if (!budget) return null;
  return {
    state: budget.state,
    label: budget.state === 'out' ? 'Out of budget' : `Budget ${budget.percent}%`,
    tooltip: `${STATE_NAMES[budget.state]}: ${ROW_BUDGET_NAMES[budget.level]}, ${budget.percent}% used. Resets ${formatResetDate(budget.resetsAt)}.`,
  };
}
