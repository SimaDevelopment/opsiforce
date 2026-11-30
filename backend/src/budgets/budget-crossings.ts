import { and, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import { db } from '../../db';
import { budgetStates, projects } from '../../db/schema';
import { chunked } from '../common/chunked';
import { crossingOf, isCurrentAndCapped, type CurrentAndCapped } from './budget-state';
import type { BudgetTransaction, StoredProjectBudget } from './budget-states';
import type { BudgetEmailJobData, BudgetEmailKind } from './budgets.types';
import { effectiveNotificationSettings, type BudgetNotificationSettings } from './notification-settings';

const BUDGETS_CLAIMED_AT_ONCE = 500;

const CROSSED_AT = { warning: budgetStates.warningCrossedAt, out: budgetStates.outCrossedAt } as const;

interface Crossing {
  budget: CurrentAndCapped<StoredProjectBudget>;
  kind: BudgetEmailKind;
  emailOn: boolean;
  jumpedPastBoth: boolean;
}

function crossingsOf(budget: CurrentAndCapped<StoredProjectBudget>, settings: BudgetNotificationSettings): Crossing[] {
  const crossing = crossingOf(budget.spent, budget.cap, settings.warningThresholdPercent);
  if (crossing === 'nearly')
    return [{ budget, kind: 'warning', emailOn: settings.warningEmail, jumpedPastBoth: false }];
  if (crossing !== 'out') return [];
  return [
    { budget, kind: 'warning', emailOn: settings.warningEmail, jumpedPastBoth: true },
    { budget, kind: 'out', emailOn: settings.outOfBudgetEmail, jumpedPastBoth: false },
  ];
}

function keyOf(projectId: string, level: string): string {
  return `${projectId}:${level}`;
}

async function claim(tx: BudgetTransaction, kind: BudgetEmailKind, crossings: readonly Crossing[], now: Date) {
  const claimed = new Set<string>();
  const column = CROSSED_AT[kind];
  for (const chunk of chunked(crossings, BUDGETS_CLAIMED_AT_ONCE)) {
    const rows = await tx
      .update(budgetStates)
      .set(kind === 'warning' ? { warningCrossedAt: now } : { outCrossedAt: now })
      .where(
        and(
          isNull(column),
          or(
            ...chunk.map(({ budget }) =>
              and(eq(budgetStates.projectId, budget.projectId), eq(budgetStates.scope, budget.level))
            )
          )
        )
      )
      .returning({ projectId: budgetStates.projectId, scope: budgetStates.scope });
    for (const row of rows) claimed.add(keyOf(row.projectId as string, row.scope));
  }
  return claimed;
}

export async function claimCrossings(
  tx: BudgetTransaction,
  stored: readonly StoredProjectBudget[],
  now: Date,
  { mailEnabled, quietOnFirstSight }: { mailEnabled: boolean; quietOnFirstSight: boolean }
): Promise<BudgetEmailJobData[]> {
  const current = stored.filter((budget) => isCurrentAndCapped(budget, now));
  const projectIds = [...new Set(current.map((budget) => budget.projectId))];
  if (projectIds.length === 0) return [];
  const [authored, settings] = await Promise.all([
    tx
      .select({ projectId: projects.id })
      .from(projects)
      .where(and(inArray(projects.id, projectIds), isNotNull(projects.createdBy))),
    effectiveNotificationSettings(projectIds),
  ]);
  const hasAuthor = new Set(authored.map((row) => row.projectId));
  const crossings = current.flatMap((budget) => {
    const own = settings.get(budget.projectId);
    return hasAuthor.has(budget.projectId) && own ? crossingsOf(budget, own) : [];
  });
  const emails: BudgetEmailJobData[] = [];
  for (const kind of ['warning', 'out'] as const) {
    const ofKind = crossings.filter((crossing) => crossing.kind === kind);
    if (ofKind.length === 0) continue;
    const claimed = await claim(tx, kind, ofKind, now);
    for (const { budget, emailOn, jumpedPastBoth } of ofKind) {
      if (!claimed.has(keyOf(budget.projectId, budget.level))) continue;
      if (!emailOn || (quietOnFirstSight && budget.firstSight) || !mailEnabled || jumpedPastBoth) continue;
      emails.push({ projectId: budget.projectId, budget: budget.level, kind });
    }
  }
  return emails;
}

export async function releaseCrossing({ projectId, budget, kind }: BudgetEmailJobData): Promise<void> {
  await db
    .update(budgetStates)
    .set(kind === 'warning' ? { warningCrossedAt: null } : { outCrossedAt: null })
    .where(and(eq(budgetStates.projectId, projectId), eq(budgetStates.scope, budget)));
}

export async function forgetCrossings(projectId: string): Promise<void> {
  await db
    .update(budgetStates)
    .set({ warningCrossedAt: null, outCrossedAt: null })
    .where(eq(budgetStates.projectId, projectId));
}
