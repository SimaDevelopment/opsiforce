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

export function budgetTone(state: BudgetCrossing): string {
  return state === 'out' ? 'of-tone-failed' : 'of-tone-needs-you';
}

export function formatResetDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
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

export type BudgetRaise = 'tenant' | 'project';

export interface BannerBudgetSign {
  budget: CrossedBudget;
  headline: string;
  detail: string;
  raise: BudgetRaise;
  raiseLabel: string;
  ask: string;
}

const BANNER_LEVELS: readonly BudgetLevel[] = ['tenant', 'project', 'chat', 'app'];

const OTHER_SIDE: Partial<Record<BudgetLevel, BudgetLevel>> = { chat: 'app', app: 'chat' };

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function amountsOf(budget: CrossedBudget): string {
  return `${usd.format(budget.spent)} of ${usd.format(budget.cap)} used (${budget.percent}%).`;
}

type BannerCopy = (budget: CrossedBudget, resets: string, otherSideOut: boolean) => [headline: string, detail: string];

const BANNER_COPY: Record<BudgetCrossing, Record<BudgetLevel, BannerCopy>> = {
  out: {
    tenant: (_, resets) => [
      'Your Organization is out of budget.',
      `No Project can use AI until the Organization budget resets on ${resets}.`,
    ],
    project: (_, resets) => [
      'This Project is out of budget.',
      `The agent can’t answer and your App’s AI calls fail until it resets on ${resets}.`,
    ],
    chat: (_, resets, otherSideOut) => [
      'The chat budget is used up.',
      `The agent can’t answer until it resets on ${resets}.${otherSideOut ? '' : ' Your App keeps working.'}`,
    ],
    app: (_, resets, otherSideOut) => [
      'Your App’s AI budget is used up.',
      `Your App’s AI calls fail until it resets on ${resets}.${otherSideOut ? '' : ' Chat still works.'}`,
    ],
  },
  nearly: {
    tenant: (budget, resets) => [
      'Your Organization is nearly out of budget.',
      `${amountsOf(budget)} When it runs out, no Project can use AI until it resets on ${resets}.`,
    ],
    project: (budget, resets) => [
      'This Project is nearly out of budget.',
      `${amountsOf(budget)} When it runs out, the agent stops answering and your App’s AI calls fail until it resets on ${resets}.`,
    ],
    chat: (budget, resets) => [
      'The chat budget is nearly used up.',
      `${amountsOf(budget)} When it runs out, the agent stops answering until it resets on ${resets}.`,
    ],
    app: (budget, resets) => [
      'Your App’s AI budget is nearly used up.',
      `${amountsOf(budget)} When it runs out, your App’s AI calls fail until it resets on ${resets}. Chat keeps working.`,
    ],
  },
};

const BANNER_ASKS: Record<BudgetCrossing, Record<BudgetRaise, string>> = {
  out: {
    tenant: 'Ask an Organization admin to raise it.',
    project: 'Ask someone who manages this Project’s budget to raise it.',
  },
  nearly: {
    tenant: 'An Organization admin can raise it.',
    project: 'Someone who manages this Project’s budget can raise it.',
  },
};

const RAISE_LABELS: Record<BudgetRaise, string> = {
  tenant: 'Raise the Organization budget',
  project: 'Raise the budget',
};

export function bannerBudgetSign(budgets: readonly CrossedBudget[]): BannerBudgetSign | null {
  const budget = mostSevere(budgets, BANNER_LEVELS);
  if (!budget) return null;
  const otherSide = OTHER_SIDE[budget.level];
  const otherSideOut = budgets.some((other) => other.level === otherSide && other.state === 'out');
  const [headline, detail] = BANNER_COPY[budget.state][budget.level](
    budget,
    formatResetDate(budget.resetsAt),
    otherSideOut
  );
  const raise: BudgetRaise = budget.level === 'tenant' ? 'tenant' : 'project';
  return { budget, headline, detail, raise, raiseLabel: RAISE_LABELS[raise], ask: BANNER_ASKS[budget.state][raise] };
}
