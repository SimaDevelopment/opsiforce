import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { BullBoardModule } from '@bull-board/nestjs';
import { BullModule, InjectQueue } from '@nestjs/bullmq';
import { Module, type OnApplicationBootstrap } from '@nestjs/common';
import { Queue } from 'bullmq';
import { METER_EVENT_CLEANUP_QUEUE, MeterEventCleanupProcessor } from './meter-event-cleanup.processor';

@Module({
  imports: [
    BullModule.registerQueue({ name: METER_EVENT_CLEANUP_QUEUE }),
    BullBoardModule.forFeature({ name: METER_EVENT_CLEANUP_QUEUE, adapter: BullMQAdapter }),
  ],
  providers: [MeterEventCleanupProcessor],
})
export class MeterEventCleanupModule implements OnApplicationBootstrap {
  constructor(@InjectQueue(METER_EVENT_CLEANUP_QUEUE) private readonly cleanupQueue: Queue) {}

  async onApplicationBootstrap() {
    await this.cleanupQueue.upsertJobScheduler(
      'meter-event-cleanup-daily',
      { pattern: '45 4 * * *', tz: 'UTC' },
      { name: 'cleanup', opts: { removeOnComplete: true, removeOnFail: true } }
    );
  }
}
