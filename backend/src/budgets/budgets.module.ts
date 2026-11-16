import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { BullBoardModule } from '@bull-board/nestjs';
import { BullModule } from '@nestjs/bullmq';
import { Global, Module, forwardRef } from '@nestjs/common';
import { BifrostModule } from '../bifrost/bifrost.module';
import { ProjectEventsModule } from '../project/project-events.module';
import { BudgetCheckProcessor } from './budget-check.processor';
import { BudgetChecks } from './budget-checks.service';
import { BUDGET_CHECK_QUEUE } from './budgets.types';

@Global()
@Module({
  imports: [
    BullModule.registerQueue({ name: BUDGET_CHECK_QUEUE }),
    BullBoardModule.forFeature({ name: BUDGET_CHECK_QUEUE, adapter: BullMQAdapter }),
    forwardRef(() => BifrostModule),
    ProjectEventsModule,
  ],
  providers: [BudgetChecks, BudgetCheckProcessor],
  exports: [BudgetChecks],
})
export class BudgetsModule {}
