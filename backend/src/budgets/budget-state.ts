import type { BudgetCrossing } from './budgets.types';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const UNIT_MS: Record<string, number> = {
  m: MINUTE_MS,
  h: 60 * MINUTE_MS,
  d: DAY_MS,
  w: 7 * DAY_MS,
  M: 30 * DAY_MS,
  Q: 90 * DAY_MS,
  Y: 365 * DAY_MS,
};

export interface BudgetPeriod {
  periodStart: Date;
  resetsAt: Date;
}

function durationMs(resetDuration: string): number | null {
  const match = /^(\d+)([mhdwMQY])$/.exec(resetDuration);
  if (!match) return null;
  const length = Number(match[1]) * UNIT_MS[match[2]];
  return length > 0 ? length : null;
}

export function periodOf(createdAt: string | undefined, resetDuration: string, now: Date): BudgetPeriod | null {
  const anchor = createdAt ? Date.parse(createdAt) : Number.NaN;
  const length = durationMs(resetDuration);
  if (Number.isNaN(anchor) || length === null) return null;
  const elapsed = Math.max(0, Math.floor((now.getTime() - anchor) / length));
  return {
    periodStart: new Date(anchor + elapsed * length),
    resetsAt: new Date(anchor + (elapsed + 1) * length),
  };
}

interface BudgetPeriodAndCap {
  cap: number | null;
  periodStart: Date | null;
  resetsAt: Date | null;
}

export type CurrentAndCapped<B extends BudgetPeriodAndCap> = B & { cap: number; periodStart: Date; resetsAt: Date };

export function isCurrentAndCapped<B extends BudgetPeriodAndCap>(budget: B, now: Date): budget is CurrentAndCapped<B> {
  return budget.cap !== null && budget.periodStart !== null && budget.resetsAt !== null && budget.resetsAt > now;
}

export function crossingOf(spent: number, cap: number | null, thresholdPercent: number): BudgetCrossing | null {
  if (cap === null) return null;
  if (spent >= cap) return 'out';
  if (spent * 100 >= cap * thresholdPercent) return 'nearly';
  return null;
}

export function percentUsed(spent: number, cap: number): number {
  if (cap <= 0) return 100;
  return Math.min(100, Math.floor((spent / cap) * 100 + 1e-9));
}
