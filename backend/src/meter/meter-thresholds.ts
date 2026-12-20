import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { and, eq, isNotNull } from 'drizzle-orm';
import { db } from '../../db';
import {
  meterThresholds,
  projects,
  userTenants,
  users,
  type MeterThresholdKindValue,
  type MeterValue,
} from '../../db/schema';
import { Mailer } from '../mail/mailer';
import { hasPermission } from '../permission/permission.utils';
import {
  METER_EMAIL_ATTEMPTS,
  METER_EMAIL_FIRST_RETRY_MS,
  METER_EMAIL_JOB,
  METER_EMAIL_QUEUE,
  type MeterEmailJobData,
  type MeterThresholdKey,
} from './meter-email-job';
import type { AllowanceScope } from './out-of-allowance.exception';

export const NEARLY_OUT_PERCENT = 80;

export interface TakenAllowance {
  scope: AllowanceScope;
  scopeId: string;
  allowance: number | null;
  used: number;
}

function crossedKinds(used: number, allowance: number): MeterThresholdKindValue[] {
  if (used >= allowance) return ['nearly_out', 'out'];
  if (used * 100 >= allowance * NEARLY_OUT_PERCENT) return ['nearly_out'];
  return [];
}

function keyOf(threshold: MeterThresholdKey) {
  return and(
    eq(meterThresholds.scope, threshold.scope),
    eq(meterThresholds.scopeId, threshold.scopeId),
    eq(meterThresholds.meter, threshold.meter),
    eq(meterThresholds.period, threshold.period),
    eq(meterThresholds.kind, threshold.kind)
  );
}

async function recipientsOf(scope: AllowanceScope, scopeId: string): Promise<string[]> {
  if (scope === 'project') {
    const [project] = await db.select({ createdBy: projects.createdBy }).from(projects).where(eq(projects.id, scopeId));
    return project?.createdBy ? [project.createdBy] : [];
  }
  const members = await db
    .select({ id: users.id, groups: users.groups })
    .from(users)
    .innerJoin(userTenants, and(eq(userTenants.userId, users.id), eq(userTenants.tenantId, scopeId)))
    .where(isNotNull(users.email));
  return members
    .filter((member) => hasPermission(member.groups ?? '', 'can_manage_tenant_budget'))
    .map((member) => member.id);
}

@Injectable()
export class MeterThresholds {
  private readonly logger = new Logger(MeterThresholds.name);

  constructor(
    @InjectQueue(METER_EMAIL_QUEUE) private readonly emails: Queue,
    private readonly mailer: Mailer
  ) {}

  async claimCrossings(meter: MeterValue, period: string, taken: readonly TakenAllowance[]): Promise<void> {
    for (const allowance of taken) {
      await this.claimCrossing(meter, period, allowance).catch((error: Error) => {
        this.logger.warn(
          `Could not record the ${meter} Allowance crossing of ${allowance.scope} ${allowance.scopeId}: ${error.message}`
        );
      });
    }
  }

  private async claimCrossing(
    meter: MeterValue,
    period: string,
    { scope, scopeId, allowance, used }: TakenAllowance
  ): Promise<void> {
    if (allowance === null) return;
    const kinds = crossedKinds(used, allowance);
    const kind = kinds.at(-1);
    if (!kind) return;
    const claimed = await db
      .insert(meterThresholds)
      .values(kinds.map((crossed) => ({ scope, scopeId, meter, period, kind: crossed, used, allowance })))
      .onConflictDoNothing()
      .returning({ kind: meterThresholds.kind });
    if (!this.mailer.enabled || !claimed.some((row) => row.kind === kind)) return;
    await this.enqueueEmails({ scope, scopeId, meter, period, kind });
  }

  private async enqueueEmails(threshold: MeterThresholdKey): Promise<void> {
    const recipients = await recipientsOf(threshold.scope, threshold.scopeId);
    try {
      await Promise.all(
        recipients.map((userId) =>
          this.emails.add(METER_EMAIL_JOB, { ...threshold, userId } satisfies MeterEmailJobData, {
            attempts: METER_EMAIL_ATTEMPTS,
            backoff: { type: 'exponential', delay: METER_EMAIL_FIRST_RETRY_MS },
            removeOnComplete: true,
            removeOnFail: true,
          })
        )
      );
    } catch (error) {
      this.logger.warn(
        `Could not queue the ${threshold.kind} email for ${threshold.scope} ${threshold.scopeId}'s ${threshold.meter} Allowance: ${error instanceof Error ? error.message : String(error)}`
      );
      await db.delete(meterThresholds).where(keyOf(threshold));
    }
  }
}

export async function storedThreshold(threshold: MeterThresholdKey) {
  const [row] = await db.select().from(meterThresholds).where(keyOf(threshold));
  return row ?? null;
}
