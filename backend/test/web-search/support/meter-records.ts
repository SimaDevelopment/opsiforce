import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../../db';
import { meterEvents, meterUsage } from '../../../db/schema';
import { currentPeriod } from '../../support/meter-period';
import { waitFor } from '../../support/wait-for';

export type MeterEventRow = typeof meterEvents.$inferSelect;

export function eventsOf(projectId: string): Promise<MeterEventRow[]> {
  return db.select().from(meterEvents).where(eq(meterEvents.projectId, projectId)).orderBy(asc(meterEvents.occurredAt));
}

export async function awaitEventsOf(projectId: string, count: number): Promise<MeterEventRow[]> {
  await waitFor(async () => (await eventsOf(projectId)).length >= count);
  return eventsOf(projectId);
}

export async function usageOf(scope: 'tenant' | 'project', scopeId: string): Promise<Record<string, number>> {
  const rows = await db
    .select({ period: meterUsage.period, used: meterUsage.used })
    .from(meterUsage)
    .where(and(eq(meterUsage.scope, scope), eq(meterUsage.scopeId, scopeId), eq(meterUsage.meter, 'websearch')));
  return Object.fromEntries(rows.map((row) => [row.period, row.used]));
}

export async function answeredOf(
  scope: 'tenant' | 'project',
  scopeId: string
): Promise<{ answered: number; costMicrousd: number } | undefined> {
  const [row] = await db
    .select({ answered: meterUsage.answered, costMicrousd: meterUsage.costMicrousd })
    .from(meterUsage)
    .where(
      and(
        eq(meterUsage.scope, scope),
        eq(meterUsage.scopeId, scopeId),
        eq(meterUsage.meter, 'websearch'),
        eq(meterUsage.period, currentPeriod())
      )
    );
  return row;
}
