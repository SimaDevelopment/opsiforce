import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { BullBoardModule } from '@bull-board/nestjs';
import { BullModule, InjectQueue } from '@nestjs/bullmq';
import { Global, Module, forwardRef, type OnApplicationBootstrap } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { BifrostModule } from '../bifrost/bifrost.module';
import { MailModule } from '../mail/mail.module';
import { ProjectEventsModule } from '../project/project-events.module';
import { BudgetCheckProcessor } from './budget-check.processor';
import { BudgetChecks } from './budget-checks.service';
import { BudgetEmailProcessor } from './budget-email.processor';
import { BudgetHourlyPassProcessor } from './budget-hourly-pass.processor';
import { BUDGET_CHECK_QUEUE, BUDGET_EMAIL_QUEUE, BUDGET_HOURLY_PASS_QUEUE } from './budgets.types';

@Global()
@Module({
  imports: [
    BullModule.registerQueue(
      { name: BUDGET_CHECK_QUEUE },
      { name: BUDGET_HOURLY_PASS_QUEUE },
      { name: BUDGET_EMAIL_QUEUE }
    ),
    BullBoardModule.forFeature(
      { name: BUDGET_CHECK_QUEUE, adapter: BullMQAdapter },
      { name: BUDGET_HOURLY_PASS_QUEUE, adapter: BullMQAdapter },
      { name: BUDGET_EMAIL_QUEUE, adapter: BullMQAdapter }
    ),
    forwardRef(() => BifrostModule),
    MailModule,
    ProjectEventsModule,
  ],
  providers: [BudgetChecks, BudgetCheckProcessor, BudgetHourlyPassProcessor, BudgetEmailProcessor],
  exports: [BudgetChecks],
})
export class BudgetsModule implements OnApplicationBootstrap {
  constructor(@InjectQueue(BUDGET_HOURLY_PASS_QUEUE) private readonly hourlyPassQueue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.hourlyPassQueue.upsertJobScheduler(
      'budget-hourly-pass',
      { pattern: '43 * * * *', tz: 'UTC' },
      { name: 'pass', opts: { removeOnComplete: true, removeOnFail: true } }
    );
  }
}
