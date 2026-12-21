import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db } from '../../db';
import { meterEvents, meterUsage } from '../../db/schema';
import { MeterEventCleanupProcessor } from '../../src/meter/meter-event-cleanup.processor';
import type { MeterThresholds } from '../../src/meter/meter-thresholds';

const DAY_MS = 24 * 60 * 60 * 1000;

async function stageEvents(ages: number[]): Promise<string[]> {
  const rows = ages.map((days) => ({
    id: randomUUID(),
    occurredAt: new Date(Date.now() - days * DAY_MS),
    meter: 'websearch' as const,
    outcome: 'ok' as const,
    counted: true,
    keyed: true,
    vendor: 'exa',
    costMicrousd: 7000,
  }));
  await db.insert(meterEvents).values(rows);
  return rows.map((row) => row.id);
}

async function remainingOf(ids: string[]): Promise<string[]> {
  const rows = await db.select({ id: meterEvents.id }).from(meterEvents).where(inArray(meterEvents.id, ids));
  return rows.map((row) => row.id).toSorted();
}

describe('Meter event retention', () => {
  it('deletes search events older than 90 days in batches and keeps newer ones and every monthly count', async () => {
    const expired = await stageEvents(Array.from({ length: 2345 }, (_, index) => 91 + (index % 400)));
    const kept = await stageEvents([89, 30, 0]);
    const scopeId = randomUUID();
    await db.insert(meterUsage).values([
      { scope: 'project', scopeId, meter: 'websearch', period: '2024-01', used: 2345 },
      { scope: 'tenant', scopeId, meter: 'websearch', period: '2024-01', used: 2345 },
    ]);

    await new MeterEventCleanupProcessor({} as MeterThresholds).process({ name: 'cleanup' });

    expect(await remainingOf(expired)).toEqual([]);
    expect(await remainingOf(kept)).toEqual(kept.toSorted());
    expect(
      await db
        .select({ scope: meterUsage.scope, used: meterUsage.used })
        .from(meterUsage)
        .where(inArray(meterUsage.scopeId, [scopeId]))
        .orderBy(meterUsage.scope)
    ).toEqual([
      { scope: 'project', used: 2345 },
      { scope: 'tenant', used: 2345 },
    ]);
  });
});
