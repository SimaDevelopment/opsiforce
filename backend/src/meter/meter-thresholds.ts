import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { and, eq, isNotNull, lt } from 'drizzle-orm';
import { db } from '../../db';
import {
  meterThresholds,
  projects,
  tenants,
  userTenants,
  users,
  type MeterThresholdKindValue,
  type MeterValue,
} from '../../db/schema';
import type { DbExecutor } from '../common/locks';
import { Mailer } from '../mail/mailer';
import { hasPermission } from '../permission/permission.utils';
import { accessibleTenantNamesOf } from '../permission/sso-group-map';
import {
  METER_EMAIL_ATTEMPTS,
  METER_EMAIL_FIRST_RETRY_MS,
  METER_EMAIL_JOB,
  METER_EMAIL_KEPT_SECONDS,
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

function emailJobIdOf({ scope, scopeId, meter, period, kind }: MeterThresholdKey, userId: string): string {
  return [meter, scope, scopeId, period, kind, userId].join('-');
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

export async function recipientsOf(scope: AllowanceScope, scopeId: string): Promise<string[]> {
  if (scope === 'project') {
    const [project] = await db.select({ createdBy: projects.createdBy }).from(projects).where(eq(projects.id, scopeId));
    return project?.createdBy ? [project.createdBy] : [];
  }
  const members = await db
    .select({ id: users.id, groups: users.groups, tenantName: tenants.name })
    .from(users)
    .innerJoin(userTenants, and(eq(userTenants.userId, users.id), eq(userTenants.tenantId, scopeId)))
    .innerJoin(tenants, eq(tenants.id, userTenants.tenantId))
    .where(isNotNull(users.email));
  return members
    .filter(
      (member) =>
        accessibleTenantNamesOf(member.groups ?? '').includes(member.tenantName) &&
        hasPermission(member.groups ?? '', 'can_manage_tenant_budget')
    )
    .map((member) => member.id);
}

@Injectable()
export class MeterThresholds {
  private readonly logger = new Logger(MeterThresholds.name);

  constructor(
    @InjectQueue(METER_EMAIL_QUEUE) private readonly emails: Queue,
    private readonly mailer: Mailer
  ) {}

  async recordCrossings(
    executor: DbExecutor,
    meter: MeterValue,
    period: string,
    taken: readonly TakenAllowance[]
  ): Promise<MeterThresholdKey[]> {
    const toEmail: MeterThresholdKey[] = [];
    for (const allowance of taken) {
      const crossing = await this.recordCrossing(executor, meter, period, allowance);
      if (crossing) toEmail.push(crossing);
    }
    return toEmail;
  }

  async queueEmailsOf(thresholds: readonly MeterThresholdKey[]): Promise<void> {
    for (const threshold of thresholds) await this.queueEmails(threshold);
  }

  async queuePendingEmails(period: string): Promise<void> {
    await db
      .update(meterThresholds)
      .set({ emailsPending: false })
      .where(and(eq(meterThresholds.emailsPending, true), lt(meterThresholds.period, period)));
    const pending = await db
      .select({
        scope: meterThresholds.scope,
        scopeId: meterThresholds.scopeId,
        meter: meterThresholds.meter,
        period: meterThresholds.period,
        kind: meterThresholds.kind,
      })
      .from(meterThresholds)
      .where(and(eq(meterThresholds.emailsPending, true), eq(meterThresholds.period, period)));
    await this.queueEmailsOf(pending);
  }

  private async recordCrossing(
    executor: DbExecutor,
    meter: MeterValue,
    period: string,
    { scope, scopeId, allowance, used }: TakenAllowance
  ): Promise<MeterThresholdKey | null> {
    if (allowance === null) return null;
    const kinds = crossedKinds(used, allowance);
    const kind = kinds.at(-1);
    if (!kind) return null;
    const claimed = await executor
      .insert(meterThresholds)
      .values(
        kinds.map((crossed) => ({
          scope,
          scopeId,
          meter,
          period,
          kind: crossed,
          used,
          allowance,
          emailsPending: this.mailer.enabled && crossed === kind,
        }))
      )
      .onConflictDoNothing()
      .returning({ emailsPending: meterThresholds.emailsPending });
    return claimed.some((row) => row.emailsPending) ? { scope, scopeId, meter, period, kind } : null;
  }

  private async queueEmails(threshold: MeterThresholdKey): Promise<void> {
    try {
      const recipients = await recipientsOf(threshold.scope, threshold.scopeId);
      await Promise.all(
        recipients.map((userId) =>
          this.emails.add(METER_EMAIL_JOB, { ...threshold, userId } satisfies MeterEmailJobData, {
            jobId: emailJobIdOf(threshold, userId),
            attempts: METER_EMAIL_ATTEMPTS,
            backoff: { type: 'exponential', delay: METER_EMAIL_FIRST_RETRY_MS },
            removeOnComplete: { age: METER_EMAIL_KEPT_SECONDS },
            removeOnFail: true,
          })
        )
      );
      await db.update(meterThresholds).set({ emailsPending: false }).where(keyOf(threshold));
    } catch (error) {
      this.logger.warn(
        `Could not queue the ${threshold.kind} email for ${threshold.scope} ${threshold.scopeId}'s ${threshold.meter} Allowance: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}

export async function storedThreshold(threshold: MeterThresholdKey) {
  const [row] = await db.select().from(meterThresholds).where(keyOf(threshold));
  return row ?? null;
}
