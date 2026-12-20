import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { inArray, lt } from 'drizzle-orm';
import { db } from '../../db';
import { meterEvents } from '../../db/schema';

export const METER_EVENT_CLEANUP_QUEUE = 'meter-event-cleanup';

export const METER_EVENT_RETENTION_DAYS = 90;

const BATCH_SIZE = 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

@Processor(METER_EVENT_CLEANUP_QUEUE)
export class MeterEventCleanupProcessor extends WorkerHost {
  private readonly logger = new Logger(MeterEventCleanupProcessor.name);

  async process(): Promise<void> {
    const startedAt = Date.now();
    const cutoff = new Date(startedAt - METER_EVENT_RETENTION_DAYS * DAY_MS);
    let deleted = 0;
    let batches = 0;

    for (;;) {
      const expired = db
        .select({ id: meterEvents.id })
        .from(meterEvents)
        .where(lt(meterEvents.occurredAt, cutoff))
        .limit(BATCH_SIZE);
      const removed = (
        await db.delete(meterEvents).where(inArray(meterEvents.id, expired)).returning({ id: meterEvents.id })
      ).length;
      deleted += removed;
      batches++;
      if (removed < BATCH_SIZE) break;
    }

    this.logger.log(
      `Meter event cleanup finished: deleted=${deleted} batches=${batches} retentionDays=${METER_EVENT_RETENTION_DAYS} durationMs=${Date.now() - startedAt}`
    );
  }
}
