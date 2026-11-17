import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../db';
import { budgetHourlyPass, projectVirtualKeys } from '../../db/schema';
import { BifrostService } from '../bifrost/bifrost.service';
import { BudgetChecks } from './budget-checks.service';
import { BUDGET_HOURLY_PASS_QUEUE, type BudgetCheckScope } from './budgets.types';

const HOURLY_PASS_ROW = 'default';

const REQUEST_LOG_OVERLAP_MS = 5 * 60_000;

async function lastHourlyPassAt(): Promise<Date | null> {
  const [row] = await db
    .select({ lastPassAt: budgetHourlyPass.lastPassAt })
    .from(budgetHourlyPass)
    .where(eq(budgetHourlyPass.id, HOURLY_PASS_ROW));
  return row?.lastPassAt ?? null;
}

async function recordHourlyPass(at: Date): Promise<void> {
  await db
    .insert(budgetHourlyPass)
    .values({ id: HOURLY_PASS_ROW, lastPassAt: at })
    .onConflictDoUpdate({ target: budgetHourlyPass.id, set: { lastPassAt: at } });
}

async function projectsBehindKeys(keyIds: readonly string[]): Promise<string[]> {
  if (keyIds.length === 0) return [];
  const rows = await db
    .selectDistinct({ projectId: projectVirtualKeys.projectId })
    .from(projectVirtualKeys)
    .where(inArray(projectVirtualKeys.bifrostKeyId, [...keyIds]));
  return rows.map((row) => row.projectId);
}

@Processor(BUDGET_HOURLY_PASS_QUEUE)
export class BudgetHourlyPassProcessor extends WorkerHost {
  private readonly logger = new Logger(BudgetHourlyPassProcessor.name);

  constructor(
    private readonly budgetChecks: BudgetChecks,
    private readonly bifrost: BifrostService
  ) {
    super();
  }

  async process(): Promise<void> {
    if (!this.bifrost.isEnabled()) return;
    const startedAt = new Date();
    try {
      const lastPassAt = await lastHourlyPassAt();
      await this.budgetChecks.checkBudgets(lastPassAt ? await this.scopeSince(lastPassAt) : 'all');
      await recordHourlyPass(startedAt);
    } catch (err) {
      this.logger.warn(`Hourly Budget pass failed: ${(err as Error).message}`);
    }
    await this.budgetChecks.queuePendingEmails().catch((err: Error) => {
      this.logger.warn(`Could not queue the pending budget emails: ${err.message}`);
    });
  }

  private async scopeSince(lastPassAt: Date): Promise<BudgetCheckScope> {
    try {
      const keyIds = await this.bifrost.getVirtualKeysUsedSince(
        new Date(lastPassAt.getTime() - REQUEST_LOG_OVERLAP_MS)
      );
      return { projectIds: await projectsBehindKeys(keyIds) };
    } catch (err) {
      this.logger.warn(`Could not read Bifrost's request log, checking every Project: ${(err as Error).message}`);
      return 'all';
    }
  }
}
