import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, eq, gt, lt, sql } from 'drizzle-orm';
import { db } from '../../db';
import { meterEvents, meterUsage, projects, type MeterEventOutcomeValue, type MeterValue } from '../../db/schema';
import type { GatewayIdentity } from '../gateway/gateway-key.service';
import { MeterSettings, type MeteredProject } from './meter-settings.service';
import { MeterThresholds, type TakenAllowance } from './meter-thresholds';
import type { ProjectMeterUsage } from './meter-usage';
import { OutOfAllowance, type AllowanceScope } from './out-of-allowance.exception';

export interface MeterSubject {
  tenantId: string | null;
  projectId: string;
  projectEnvironmentId: string | null;
}

export interface MeterUse {
  meter: MeterValue;
  subject: MeterSubject;
  occurredAt: Date;
  outcome: MeterEventOutcomeValue;
  counted: boolean;
  keyed: boolean;
  vendor: string;
  searchType: string | null;
  resultCount: number | null;
  latencyMs: number | null;
  costMicrousd: number;
  errorCode: string | null;
}

export type HeldAllowance = Omit<TakenAllowance, 'used'>;

export interface HeldUse {
  meter: MeterValue;
  period: string;
  allowances: HeldAllowance[];
}

export function meterPeriodOf(at: Date): string {
  return at.toISOString().slice(0, 7);
}

export function resetOf(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1));
}

function usageRow(scope: AllowanceScope, scopeId: string, meter: MeterValue, period: string) {
  return and(
    eq(meterUsage.scope, scope),
    eq(meterUsage.scopeId, scopeId),
    eq(meterUsage.meter, meter),
    eq(meterUsage.period, period)
  );
}

@Injectable()
export class MeterLedger {
  private readonly logger = new Logger(MeterLedger.name);

  constructor(
    private readonly settings: MeterSettings,
    private readonly thresholds: MeterThresholds
  ) {}

  async subjectOf(identity: GatewayIdentity): Promise<MeterSubject> {
    return {
      tenantId: identity.tenantId ?? (await this.tenantOfProject(identity.projectId)),
      projectId: identity.projectId,
      projectEnvironmentId: identity.projectEnvironmentId,
    };
  }

  async take(meter: MeterValue, subject: MeterSubject, at: Date): Promise<HeldUse> {
    const allowances = await this.settings.forProject(meter, subject);
    const period = meterPeriodOf(at);
    const scopes: HeldAllowance[] = [
      { scope: 'project', scopeId: subject.projectId, allowance: allowances.allowance.value },
    ];
    if (subject.tenantId) {
      scopes.push({ scope: 'tenant', scopeId: subject.tenantId, allowance: allowances.tenantAllowance.value });
    }

    await db.transaction(async (tx) => {
      await tx
        .insert(meterUsage)
        .values(scopes.map(({ scope, scopeId }) => ({ scope, scopeId, meter, period, used: 0 })))
        .onConflictDoNothing();
      for (const { scope, scopeId, allowance } of scopes) {
        const [taken] = await tx
          .update(meterUsage)
          .set({ used: sql`${meterUsage.used} + 1`, updatedAt: new Date() })
          .where(
            and(
              usageRow(scope, scopeId, meter, period),
              allowance === null ? undefined : lt(meterUsage.used, allowance)
            )
          )
          .returning({ used: meterUsage.used });
        if (!taken) throw new OutOfAllowance(meter, scope, allowance ?? 0, resetOf(at));
      }
    });
    return { meter, period, allowances: scopes };
  }

  async answered({ meter, period, allowances }: HeldUse, costMicrousd: number): Promise<void> {
    try {
      const toEmail = await db.transaction(async (tx) => {
        const rows: TakenAllowance[] = [];
        for (const held of allowances) {
          const [row] = await tx
            .update(meterUsage)
            .set({
              answered: sql`${meterUsage.answered} + 1`,
              costMicrousd: sql`${meterUsage.costMicrousd} + ${costMicrousd}`,
              updatedAt: new Date(),
            })
            .where(usageRow(held.scope, held.scopeId, meter, period))
            .returning({ answered: meterUsage.answered });
          if (row) rows.push({ ...held, used: row.answered });
        }
        return this.thresholds.recordCrossings(tx, meter, period, rows);
      });
      void this.thresholds.queueEmailsOf(toEmail);
    } catch (error) {
      this.logger.warn(
        `Could not count an answered ${meter} use for ${allowances.map(({ scope, scopeId }) => `${scope} ${scopeId}`).join(' and ')}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  async projectUsage(meter: MeterValue, project: MeteredProject, at: Date): Promise<ProjectMeterUsage> {
    const period = meterPeriodOf(at);
    const [settings, [usage]] = await Promise.all([
      this.settings.forProject(meter, project),
      db
        .select({ used: meterUsage.used })
        .from(meterUsage)
        .where(usageRow('project', project.projectId, meter, period)),
    ]);
    return { ...settings, period, used: usage?.used ?? 0, resetsAt: resetOf(at).toISOString() };
  }

  async refund(meter: MeterValue, subject: MeterSubject, at: Date): Promise<void> {
    const period = meterPeriodOf(at);
    const rows = [usageRow('project', subject.projectId, meter, period)];
    if (subject.tenantId) rows.push(usageRow('tenant', subject.tenantId, meter, period));
    try {
      await db.transaction(async (tx) => {
        for (const row of rows) {
          await tx
            .update(meterUsage)
            .set({ used: sql`${meterUsage.used} - 1`, updatedAt: new Date() })
            .where(and(row, gt(meterUsage.used, 0)));
        }
      });
    } catch (error) {
      this.logger.warn(
        `Could not give back a ${meter} use for project ${subject.projectId}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  async record(use: MeterUse): Promise<void> {
    try {
      await db.insert(meterEvents).values({
        id: randomUUID(),
        occurredAt: use.occurredAt,
        meter: use.meter,
        tenantId: use.subject.tenantId,
        projectId: use.subject.projectId,
        projectEnvironmentId: use.subject.projectEnvironmentId,
        outcome: use.outcome,
        counted: use.counted,
        keyed: use.keyed,
        vendor: use.vendor,
        searchType: use.searchType,
        resultCount: use.resultCount,
        latencyMs: use.latencyMs,
        costMicrousd: use.costMicrousd,
        errorCode: use.errorCode,
      });
    } catch (error) {
      this.logger.warn(
        `Could not record a ${use.meter} use for project ${use.subject.projectId}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  private async tenantOfProject(projectId: string): Promise<string | null> {
    const [project] = await db.select({ tenantId: projects.tenantId }).from(projects).where(eq(projects.id, projectId));
    return project?.tenantId ?? null;
  }
}
