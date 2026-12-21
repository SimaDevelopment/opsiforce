import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { BullBoardModule } from '@bull-board/nestjs';
import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { METER_EMAIL_QUEUE } from './meter-email-job';
import { MeterEmailProcessor } from './meter-email.processor';

const meterEmailQueue = BullModule.registerQueue({ name: METER_EMAIL_QUEUE });

@Global()
@Module({
  imports: [
    meterEmailQueue,
    BullBoardModule.forFeature({ name: METER_EMAIL_QUEUE, adapter: BullMQAdapter }),
    MailModule,
  ],
  providers: [MeterEmailProcessor],
  exports: [meterEmailQueue],
})
export class MeterEmailsModule {}
