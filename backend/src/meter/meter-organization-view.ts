import { Injectable } from '@nestjs/common';
import { and, eq, gte, lt, sql } from 'drizzle-orm';
import { db } from '../../db';
import {
  environments,
  meterEvents,
  meterUsage,
  projectEnvironments,
  projects,
  type MeterEventOutcomeValue,
  type MeterValue,
} from '../../db/schema';
import { meterPeriodOf, resetOf } from './meter-ledger';
import type { EffectiveSetting } from './meter-settings';
import { MeterSettings } from './meter-settings.service';
import { NEARLY_OUT_PERCENT } from './meter-thresholds';

export type AllowanceStatus = 'ok' | 'nearly_out' | 'out';

const OUTCOMES: MeterEventOutcomeValue[] = ['ok', 'refused_allowance', 'refused_rate', 'failed', 'vendor_limited'];

export interface MeterTotals {
  searches: number;
  estimatedCostUsd: number;
  refused: number;
  failed: number;
}

export interface AllowanceUse {
  used: number;
  allowance: EffectiveSetting;
  status: AllowanceStatus;
}

export interface ProjectAllowanceUse extends AllowanceUse {
  projectId: string;
  title: string | null;
}

export interface OrganizationMeterView {
  meter: MeterValue;
  period: string;
  resetsAt: string;
  tenantId: string;
  totals: MeterTotals;
  organization: AllowanceUse;
  projectAllowance: EffectiveSetting;
  projects: ProjectAllowanceUse[];
}

export interface EnvironmentMeterUse extends MeterTotals {
  projectEnvironmentId: string | null;
  environmentName: string | null;
}

export interface ProjectMeterDetail {
  projectId: string;
  period: string;
  outcomes: Record<MeterEventOutcomeValue, number>;
  environments: EnvironmentMeterUse[];
  medianLatencyMs: number | null;
}

const totalsColumns = {
  searches: sql<number>`count(*) filter (where ${meterEvents.counted})::int`,
  costMicrousd: sql<string>`coalesce(sum(${meterEvents.costMicrousd}), 0)`,
  refused: sql<number>`count(*) filter (where ${meterEvents.outcome} in ('refused_allowance', 'refused_rate'))::int`,
  failed: sql<number>`count(*) filter (where ${meterEvents.outcome} in ('failed', 'vendor_limited'))::int`,
};

function totalsOf(row: { searches: number; costMicrousd: string; refused: number; failed: number }): MeterTotals {
  return {
    searches: row.searches,
    estimatedCostUsd: Number(row.costMicrousd) / 1_000_000,
    refused: row.refused,
    failed: row.failed,
  };
}

function eventsIn(meter: MeterValue, at: Date) {
  const { from, to } = monthOf(at);
  return and(eq(meterEvents.meter, meter), gte(meterEvents.occurredAt, from), lt(meterEvents.occurredAt, to));
}

export function allowanceStatus(used: number, allowance: number | null): AllowanceStatus {
  if (allowance === null) return 'ok';
  if (used >= allowance) return 'out';
  return used * 100 >= allowance * NEARLY_OUT_PERCENT ? 'nearly_out' : 'ok';
}

function monthOf(at: Date): { from: Date; to: Date } {
  return { from: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)), to: resetOf(at) };
}

@Injectable()
export class MeterOrganizationView {
  constructor(private readonly settings: MeterSettings) {}

  async ofTenant(meter: MeterValue, tenantId: string, at: Date): Promise<OrganizationMeterView> {
    const period = meterPeriodOf(at);
    const [{ tenant: settings, allowanceOf }, [totals], [usage], projectUsage] = await Promise.all([
      this.settings.projectAllowancesOf(meter, tenantId),
      db
        .select(totalsColumns)
        .from(meterEvents)
        .where(and(eq(meterEvents.tenantId, tenantId), eventsIn(meter, at))),
      db
        .select({ used: meterUsage.used })
        .from(meterUsage)
        .where(
          and(
            eq(meterUsage.scope, 'tenant'),
            eq(meterUsage.scopeId, tenantId),
            eq(meterUsage.meter, meter),
            eq(meterUsage.period, period)
          )
        ),
      db
        .select({ projectId: projects.id, title: projects.title, used: sql<number>`coalesce(${meterUsage.used}, 0)` })
        .from(projects)
        .leftJoin(
          meterUsage,
          and(
            eq(meterUsage.scope, 'project'),
            eq(meterUsage.scopeId, projects.id),
            eq(meterUsage.meter, meter),
            eq(meterUsage.period, period)
          )
        )
        .where(eq(projects.tenantId, tenantId)),
    ]);
    const used = usage?.used ?? 0;
    return {
      meter,
      period,
      resetsAt: resetOf(at).toISOString(),
      tenantId,
      totals: totalsOf(totals),
      organization: {
        used,
        allowance: settings.tenantAllowance,
        status: allowanceStatus(used, settings.tenantAllowance.value),
      },
      projectAllowance: settings.projectAllowance,
      projects: projectUsage
        .map((project) => {
          const allowance = allowanceOf(project.projectId);
          return { ...project, allowance, status: allowanceStatus(project.used, allowance.value) };
        })
        .toSorted((a, b) => b.used - a.used || (a.title ?? '').localeCompare(b.title ?? '')),
    };
  }

  async ofProject(meter: MeterValue, projectId: string, at: Date): Promise<ProjectMeterDetail> {
    const ofProject = and(eq(meterEvents.projectId, projectId), eventsIn(meter, at));
    const [outcomes, environmentRows, [latency]] = await Promise.all([
      db
        .select({ outcome: meterEvents.outcome, count: sql<number>`count(*)::int` })
        .from(meterEvents)
        .where(ofProject)
        .groupBy(meterEvents.outcome),
      db
        .select({
          projectEnvironmentId: meterEvents.projectEnvironmentId,
          environmentName: environments.name,
          isDefault: environments.isDefault,
          ...totalsColumns,
        })
        .from(meterEvents)
        .leftJoin(projectEnvironments, eq(projectEnvironments.id, meterEvents.projectEnvironmentId))
        .leftJoin(environments, eq(environments.id, projectEnvironments.environmentId))
        .where(ofProject)
        .groupBy(meterEvents.projectEnvironmentId, environments.name, environments.isDefault),
      db
        .select({
          medianLatencyMs: sql<
            number | null
          >`round(percentile_cont(0.5) within group (order by ${meterEvents.latencyMs}))::int`,
        })
        .from(meterEvents)
        .where(and(ofProject, eq(meterEvents.outcome, 'ok'))),
    ]);
    const counts = new Map(outcomes.map((row) => [row.outcome, row.count]));
    return {
      projectId,
      period: meterPeriodOf(at),
      outcomes: Object.fromEntries(OUTCOMES.map((outcome) => [outcome, counts.get(outcome) ?? 0])) as Record<
        MeterEventOutcomeValue,
        number
      >,
      environments: environmentRows
        .toSorted(
          (a, b) =>
            Number(b.isDefault ?? false) - Number(a.isDefault ?? false) ||
            (a.environmentName ?? '').localeCompare(b.environmentName ?? '')
        )
        .map((row) => ({
          projectEnvironmentId: row.projectEnvironmentId,
          environmentName: row.environmentName,
          ...totalsOf(row),
        })),
      medianLatencyMs: latency?.medianLatencyMs ?? null,
    };
  }
}
