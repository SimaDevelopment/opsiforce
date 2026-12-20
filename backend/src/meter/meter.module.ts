import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { MeterController } from './meter.controller';
import { MeterLedger } from './meter-ledger';
import { MeterOrganizationView } from './meter-organization-view';
import { MeterRateLimits } from './meter-rate-limits';
import { MeterSettings } from './meter-settings.service';
import { MeterThresholds } from './meter-thresholds';

@Module({
  imports: [MailModule],
  controllers: [MeterController],
  providers: [MeterLedger, MeterOrganizationView, MeterRateLimits, MeterSettings, MeterThresholds],
  exports: [MeterLedger, MeterRateLimits, MeterSettings],
})
export class MeterModule {}
