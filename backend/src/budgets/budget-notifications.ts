import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../db';
import { budgetNotifications, projects } from '../../db/schema';
import { crossingOf } from './budget-state';
import { chunked, type BudgetTransaction, type StoredProjectBudget } from './budget-states';
import type { BudgetNotificationKind, BudgetNotificationSkipReason } from './budgets.types';
import { effectiveNotificationSettings, type BudgetNotificationSettings } from './notification-settings';

const ROWS_INSERTED_AT_ONCE = 1000;

interface Crossing {
  kind: BudgetNotificationKind;
  emailOn: boolean;
  jumpedPastBoth?: boolean;
}

interface CurrentBudget extends StoredProjectBudget {
  cap: number;
  periodStart: Date;
}

function isCurrentAndCapped(budget: StoredProjectBudget, now: Date): budget is CurrentBudget {
  return budget.cap !== null && budget.periodStart !== null && budget.resetsAt !== null && budget.resetsAt > now;
}

function crossingsOf(budget: CurrentBudget, settings: BudgetNotificationSettings): Crossing[] {
  const crossing = crossingOf(budget.spent, budget.cap, settings.warningThresholdPercent);
  if (crossing === 'nearly') return [{ kind: 'warning', emailOn: settings.warningEmail }];
  if (crossing !== 'out') return [];
  return [
    { kind: 'warning', emailOn: settings.warningEmail, jumpedPastBoth: true },
    { kind: 'out', emailOn: settings.outOfBudgetEmail },
  ];
}

function skipReasonOf(
  budget: CurrentBudget,
  crossing: Crossing,
  mailEnabled: boolean
): BudgetNotificationSkipReason | null {
  if (!crossing.emailOn) return 'email_off';
  if (budget.firstSight) return 'first_sight';
  if (!mailEnabled) return 'mail_not_configured';
  if (crossing.jumpedPastBoth) return 'jumped_past_both';
  return null;
}

export async function recordCrossings(
  tx: BudgetTransaction,
  stored: readonly StoredProjectBudget[],
  now: Date,
  mailEnabled: boolean
): Promise<string[]> {
  const current = stored.filter((budget) => isCurrentAndCapped(budget, now));
  const projectIds = [...new Set(current.map((budget) => budget.projectId))];
  if (projectIds.length === 0) return [];
  const [authors, settings] = await Promise.all([
    tx
      .select({ projectId: projects.id, createdBy: projects.createdBy })
      .from(projects)
      .where(inArray(projects.id, projectIds)),
    effectiveNotificationSettings(projectIds),
  ]);
  const authorOf = new Map(authors.map(({ projectId, createdBy }) => [projectId, createdBy]));
  const rows = current.flatMap((budget) => {
    const author = authorOf.get(budget.projectId);
    const own = settings.get(budget.projectId);
    if (!author || !own) return [];
    return crossingsOf(budget, own).map((crossing) => {
      const skipReason = skipReasonOf(budget, crossing, mailEnabled);
      return {
        id: randomUUID(),
        projectId: budget.projectId,
        budget: budget.level,
        kind: crossing.kind,
        periodStart: budget.periodStart,
        cap: budget.cap,
        status: skipReason ? ('skipped' as const) : ('pending' as const),
        skipReason,
        recipientUserId: author,
      };
    });
  });
  const pending: string[] = [];
  for (const chunk of chunked(rows, ROWS_INSERTED_AT_ONCE)) {
    const inserted = await tx
      .insert(budgetNotifications)
      .values(chunk)
      .onConflictDoNothing()
      .returning({ id: budgetNotifications.id, status: budgetNotifications.status });
    pending.push(...inserted.filter((row) => row.status === 'pending').map((row) => row.id));
  }
  return pending;
}

export async function forgetNotifications(projectId: string): Promise<void> {
  await db.delete(budgetNotifications).where(eq(budgetNotifications.projectId, projectId));
}
