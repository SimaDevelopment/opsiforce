import { randomUUID } from 'node:crypto';
import { and, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { db } from '../../db';
import { budgetStates, projects } from '../../db/schema';
import type { BifrostBudget } from '../bifrost/bifrost.types';
import { chunked } from '../common/chunked';
import { crossingOf, isCurrentAndCapped, percentUsed, periodOf } from './budget-state';
import { BUDGET_LEVELS, type CrossedBudget, type ProjectBudgetLevel } from './budgets.types';
import { effectiveNotificationSettings } from './notification-settings';

export type BudgetOwner = { tenantId: string } | { projectId: string; level: ProjectBudgetLevel };

export type BudgetTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface StoredProjectBudget {
  projectId: string;
  level: ProjectBudgetLevel;
  spent: number;
  cap: number | null;
  periodStart: Date | null;
  resetsAt: Date | null;
  firstSight: boolean;
}

export interface BudgetReading {
  owner: BudgetOwner;
  budget: BifrostBudget | null;
}

const ROWS_WRITTEN_AT_ONCE = 1000;

const NOT_READ_BY_A_LATER_CHECK = sql.raw('budget_states.checked_at <= excluded.checked_at');

const SAME_PERIOD_AND_CAP = sql.raw(
  'budget_states.period_start is not distinct from excluded.period_start and budget_states.cap is not distinct from excluded.cap'
);

function rowOf({ owner, budget }: BudgetReading, now: Date) {
  const period = budget ? periodOf(budget.created_at, budget.reset_duration, now) : null;
  return {
    id: randomUUID(),
    scope: 'tenantId' in owner ? ('tenant' as const) : owner.level,
    tenantId: 'tenantId' in owner ? owner.tenantId : null,
    projectId: 'projectId' in owner ? owner.projectId : null,
    spent: budget?.current_usage ?? 0,
    cap: budget ? budget.max_limit : null,
    periodStart: period?.periodStart ?? null,
    resetsAt: period?.resetsAt ?? null,
    checkedAt: now,
  };
}

export async function writeBudgetStates<T>(
  readings: readonly BudgetReading[],
  now: Date,
  afterWrite: (tx: BudgetTransaction, stored: StoredProjectBudget[]) => Promise<T>
): Promise<T> {
  const rows = readings.map((reading) => rowOf(reading, now));
  const tenantRows = rows.filter((row) => row.scope === 'tenant');
  const projectRows = rows.filter((row) => row.scope !== 'tenant');
  const updated = {
    spent: sql`excluded.spent`,
    cap: sql`excluded.cap`,
    periodStart: sql`excluded.period_start`,
    resetsAt: sql`excluded.resets_at`,
    checkedAt: sql`excluded.checked_at`,
    warningCrossedAt: sql`case when ${SAME_PERIOD_AND_CAP} then budget_states.warning_crossed_at end`,
    outCrossedAt: sql`case when ${SAME_PERIOD_AND_CAP} then budget_states.out_crossed_at end`,
  };
  return db.transaction(async (tx) => {
    for (const chunk of chunked(tenantRows, ROWS_WRITTEN_AT_ONCE)) {
      await tx
        .insert(budgetStates)
        .values(chunk)
        .onConflictDoUpdate({
          target: [budgetStates.tenantId, budgetStates.scope],
          targetWhere: eq(budgetStates.scope, 'tenant'),
          set: updated,
          setWhere: NOT_READ_BY_A_LATER_CHECK,
        });
    }
    const stored: StoredProjectBudget[] = [];
    for (const chunk of chunked(projectRows, ROWS_WRITTEN_AT_ONCE)) {
      const written = await tx
        .insert(budgetStates)
        .values(chunk)
        .onConflictDoUpdate({
          target: [budgetStates.projectId, budgetStates.scope],
          targetWhere: ne(budgetStates.scope, 'tenant'),
          set: updated,
          setWhere: NOT_READ_BY_A_LATER_CHECK,
        })
        .returning({
          projectId: budgetStates.projectId,
          scope: budgetStates.scope,
          spent: budgetStates.spent,
          cap: budgetStates.cap,
          periodStart: budgetStates.periodStart,
          resetsAt: budgetStates.resetsAt,
          firstSight: sql<boolean>`xmax = 0`,
        });
      stored.push(
        ...written.map((row) => ({
          projectId: row.projectId as string,
          level: row.scope as ProjectBudgetLevel,
          spent: row.spent,
          cap: row.cap,
          periodStart: row.periodStart,
          resetsAt: row.resetsAt,
          firstSight: row.firstSight,
        }))
      );
    }
    return afterWrite(tx, stored);
  });
}

export async function crossedBudgetsOf(
  projectIds: readonly string[],
  now: Date = new Date()
): Promise<Map<string, CrossedBudget[]>> {
  const crossed = new Map<string, CrossedBudget[]>(projectIds.map((projectId) => [projectId, []]));
  if (projectIds.length === 0) return crossed;
  const [rows, settings] = await Promise.all([
    db
      .select({
        projectId: projects.id,
        scope: budgetStates.scope,
        spent: budgetStates.spent,
        cap: budgetStates.cap,
        periodStart: budgetStates.periodStart,
        resetsAt: budgetStates.resetsAt,
      })
      .from(projects)
      .innerJoin(
        budgetStates,
        or(
          eq(budgetStates.projectId, projects.id),
          and(eq(budgetStates.scope, 'tenant'), eq(budgetStates.tenantId, projects.tenantId))
        )
      )
      .where(inArray(projects.id, [...projectIds])),
    effectiveNotificationSettings(projectIds),
  ]);
  for (const row of rows.toSorted((a, b) => BUDGET_LEVELS.indexOf(a.scope) - BUDGET_LEVELS.indexOf(b.scope))) {
    if (!isCurrentAndCapped(row, now)) continue;
    const threshold = settings.get(row.projectId)?.warningThresholdPercent;
    const state = threshold === undefined ? null : crossingOf(row.spent, row.cap, threshold);
    if (!state) continue;
    crossed.get(row.projectId)?.push({
      level: row.scope,
      state,
      spent: row.spent,
      cap: row.cap,
      percent: percentUsed(row.spent, row.cap),
      resetsAt: row.resetsAt.toISOString(),
    });
  }
  return crossed;
}
