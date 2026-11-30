import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { inArray } from 'drizzle-orm';
import { db } from '../../db';
import { projectVirtualKeys } from '../../db/schema';
import { BifrostService } from '../bifrost/bifrost.service';
import { BudgetChecks } from './budget-checks.service';
import {
  BUDGET_CHECK_EVERY_PROJECT_JOB,
  BUDGET_CHECK_QUEUE,
  BUDGET_HOURLY_PASS_JOB,
  type BudgetCheckJobData,
  type BudgetCheckScope,
} from './budgets.types';

const HOURLY_PASS_LOOKBACK_MS = 2 * 60 * 60_000 + 5 * 60_000;

async function projectsBehindKeys(keyIds: readonly string[]): Promise<string[]> {
  if (keyIds.length === 0) return [];
  const rows = await db
    .selectDistinct({ projectId: projectVirtualKeys.projectId })
    .from(projectVirtualKeys)
    .where(inArray(projectVirtualKeys.bifrostKeyId, [...keyIds]));
  return rows.map((row) => row.projectId);
}

@Processor(BUDGET_CHECK_QUEUE)
export class BudgetCheckProcessor extends WorkerHost {
  private readonly logger = new Logger(BudgetCheckProcessor.name);

  constructor(
    private readonly budgetChecks: BudgetChecks,
    private readonly bifrost: BifrostService
  ) {
    super();
  }

  async process(job: Job<BudgetCheckJobData>): Promise<void> {
    if (job.name === BUDGET_HOURLY_PASS_JOB) return this.pass(() => this.recentlyActiveProjects());
    if (job.name === BUDGET_CHECK_EVERY_PROJECT_JOB) return this.pass(async () => 'all');
    const { projectId } = job.data;
    await this.budgetChecks.checkBudgets({ projectId }).catch((err: Error) => {
      this.logger.warn(`Budget check of Project ${projectId} after a chat run failed: ${err.message}`);
    });
  }

  private async pass(scope: () => Promise<BudgetCheckScope>): Promise<void> {
    if (!this.bifrost.isEnabled()) return;
    try {
      await this.budgetChecks.checkBudgets(await scope());
    } catch (err) {
      this.logger.warn(`Budget pass failed: ${(err as Error).message}`);
    }
    await this.budgetChecks.queuePendingEmails().catch((err: Error) => {
      this.logger.warn(`Could not queue the pending budget emails: ${err.message}`);
    });
  }

  private async recentlyActiveProjects(): Promise<BudgetCheckScope> {
    try {
      const keyIds = await this.bifrost.getVirtualKeysUsedSince(new Date(Date.now() - HOURLY_PASS_LOOKBACK_MS));
      return { projectIds: await projectsBehindKeys(keyIds) };
    } catch (err) {
      this.logger.warn(`Could not read Bifrost's request log, checking every Project: ${(err as Error).message}`);
      return 'all';
    }
  }
}
