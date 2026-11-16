import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { BudgetChecks } from './budget-checks.service';
import { BUDGET_CHECK_QUEUE, type BudgetCheckJobData } from './budgets.types';

@Processor(BUDGET_CHECK_QUEUE)
export class BudgetCheckProcessor extends WorkerHost {
  private readonly logger = new Logger(BudgetCheckProcessor.name);

  constructor(private readonly budgetChecks: BudgetChecks) {
    super();
  }

  async process(job: Job<BudgetCheckJobData>): Promise<void> {
    const { projectId } = job.data;
    await this.budgetChecks.checkBudgets({ projectId }).catch((err: Error) => {
      this.logger.warn(`Budget check of Project ${projectId} after a chat run failed: ${err.message}`);
    });
  }
}
