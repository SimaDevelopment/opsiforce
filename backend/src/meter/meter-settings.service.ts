import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db';
import {
  globalMeterSettings,
  meterSettingChanges,
  projectMeterAllowances,
  projects,
  tenantMeterSettings,
  tenants,
  type MeterSettingScopeValue,
  type MeterSettingValue,
  type MeterValue,
} from '../../db/schema';
import { lockMeterSetting, type DbExecutor } from '../common/locks';
import {
  assertProjectAllowance,
  assertSettingValue,
  assertTenantSettingKey,
  METER_KEYS,
  METER_SETTING_KEYS,
  METER_SETTINGS,
  METERS,
  type EffectiveSetting,
  type MeterSettingKey,
  type PlatformMeterSettings,
  type ProjectMeterSettings,
  type TenantMeterSettings,
} from './meter-settings';

export interface MeterSettingsActor {
  userId: string;
  username: string;
}

export interface MeteredProject {
  projectId: string;
  tenantId: string | null;
}

type StoredValues = Map<MeterSettingValue, number | null>;

interface SettingChange {
  scope: MeterSettingScopeValue;
  scopeId: string | null;
  meter: MeterValue;
  setting: MeterSettingValue;
  from: { value: number | null; inherited: boolean };
  to: { value: number | null; inherited: boolean };
}

@Injectable()
export class MeterSettings {
  async platform(): Promise<PlatformMeterSettings[]> {
    return Promise.all(METER_KEYS.map((meter) => this.platformOf(meter)));
  }

  async platformOf(meter: MeterValue): Promise<PlatformMeterSettings> {
    const values = await storedPlatformValues(db, meter);
    return {
      meter,
      tenantAllowance: values.get('tenant_allowance') ?? null,
      projectAllowance: values.get('project_allowance') ?? null,
      projectBurst: values.get('project_burst') ?? null,
      projectRefillPerSecond: values.get('project_refill_per_second') ?? null,
      platformRatePerSecond: values.get('platform_rate_per_second') ?? null,
    };
  }

  async forTenant(meter: MeterValue, tenantId: string | null): Promise<TenantMeterSettings> {
    const [platform, own] = await Promise.all([
      storedPlatformValues(db, meter),
      tenantId ? storedTenantValues(db, meter, tenantId) : new Map<MeterSettingValue, number | null>(),
    ]);
    return tenantSettingsOf(meter, platform, own);
  }

  async forProject(meter: MeterValue, project: MeteredProject): Promise<ProjectMeterSettings> {
    const [tenant, [own]] = await Promise.all([
      this.forTenant(meter, project.tenantId),
      db
        .select({ allowance: projectMeterAllowances.allowance })
        .from(projectMeterAllowances)
        .where(and(eq(projectMeterAllowances.projectId, project.projectId), eq(projectMeterAllowances.meter, meter))),
    ]);
    const ownAllowance = own?.allowance ?? null;
    return { ...tenant, allowance: allowanceInForce(tenant.projectAllowance.value, ownAllowance), ownAllowance };
  }

  async projectAllowancesOf(
    meter: MeterValue,
    tenantId: string
  ): Promise<{ tenant: TenantMeterSettings; allowanceOf: (projectId: string) => EffectiveSetting }> {
    const [tenant, own] = await Promise.all([
      this.forTenant(meter, tenantId),
      db
        .select({ projectId: projectMeterAllowances.projectId, allowance: projectMeterAllowances.allowance })
        .from(projectMeterAllowances)
        .innerJoin(projects, eq(projects.id, projectMeterAllowances.projectId))
        .where(and(eq(projects.tenantId, tenantId), eq(projectMeterAllowances.meter, meter))),
    ]);
    const ownById = new Map(own.map((row) => [row.projectId, row.allowance]));
    return {
      tenant,
      allowanceOf: (projectId) => allowanceInForce(tenant.projectAllowance.value, ownById.get(projectId) ?? null),
    };
  }

  async updatePlatform(meter: MeterValue, body: unknown, actor: MeterSettingsActor): Promise<PlatformMeterSettings> {
    const updates = METER_SETTING_KEYS.flatMap((key) =>
      isRecord(body) && key in body ? [{ key, value: assertSettingValue(key, body[key]) }] : []
    );
    await db.transaction(async (tx) => {
      for (const { key } of updates) {
        await lockMeterSetting(tx, { scope: 'platform', scopeId: null, meter, setting: METER_SETTINGS[key].column });
      }
      const stored = await storedPlatformValues(tx, meter);
      for (const { key, value } of updates) {
        const setting = METER_SETTINGS[key].column;
        const from = stored.get(setting) ?? null;
        if (from === value) continue;
        await tx
          .insert(globalMeterSettings)
          .values({ meter, setting, value })
          .onConflictDoUpdate({
            target: [globalMeterSettings.meter, globalMeterSettings.setting],
            set: { value, updatedAt: new Date() },
          });
        await audit(tx, actor, {
          scope: 'platform',
          scopeId: null,
          meter,
          setting,
          from: { value: from, inherited: false },
          to: { value, inherited: false },
        });
      }
    });
    return this.platformOf(meter);
  }

  async setTenant(
    tenantId: string,
    meter: MeterValue,
    rawKey: string,
    rawValue: unknown,
    actor: MeterSettingsActor
  ): Promise<TenantMeterSettings> {
    const key = assertTenantSettingKey(rawKey);
    const value = assertSettingValue(key, rawValue);
    await assertTenantExists(tenantId);
    await this.changeTenant(tenantId, meter, key, { value, inherited: false }, actor);
    return this.forTenant(meter, tenantId);
  }

  async followPlatform(
    tenantId: string,
    meter: MeterValue,
    rawKey: string,
    actor: MeterSettingsActor
  ): Promise<TenantMeterSettings> {
    const key = assertTenantSettingKey(rawKey);
    await assertTenantExists(tenantId);
    await this.changeTenant(tenantId, meter, key, { value: null, inherited: true }, actor);
    return this.forTenant(meter, tenantId);
  }

  async setProjectAllowance(
    project: MeteredProject,
    meter: MeterValue,
    rawValue: unknown,
    actor: MeterSettingsActor
  ): Promise<void> {
    const value = assertProjectAllowance(rawValue);
    const ceiling = (await this.forTenant(meter, project.tenantId)).projectAllowance.value;
    if (ceiling !== null && value > ceiling) {
      throw new UnprocessableEntityException(
        `A Project's ${METERS[meter].name} Allowance can only be lower than its Organization's Project default of ${ceiling} ${METERS[meter].unit} a month.`
      );
    }
    await this.changeProject(project.projectId, meter, { value, inherited: false }, actor);
  }

  async followTenant(project: MeteredProject, meter: MeterValue, actor: MeterSettingsActor): Promise<void> {
    await this.changeProject(project.projectId, meter, { value: null, inherited: true }, actor);
  }

  private async changeTenant(
    tenantId: string,
    meter: MeterValue,
    key: MeterSettingKey,
    to: { value: number | null; inherited: boolean },
    actor: MeterSettingsActor
  ): Promise<void> {
    const setting = METER_SETTINGS[key].column;
    await db.transaction(async (tx) => {
      await lockMeterSetting(tx, { scope: 'tenant', scopeId: tenantId, meter, setting });
      const stored = await storedTenantValues(tx, meter, tenantId);
      const from = { value: stored.get(setting) ?? null, inherited: !stored.has(setting) };
      if (from.inherited === to.inherited && from.value === to.value) return;
      const row = and(
        eq(tenantMeterSettings.tenantId, tenantId),
        eq(tenantMeterSettings.meter, meter),
        eq(tenantMeterSettings.setting, setting)
      );
      if (to.inherited) await tx.delete(tenantMeterSettings).where(row);
      else
        await tx
          .insert(tenantMeterSettings)
          .values({ tenantId, meter, setting, value: to.value })
          .onConflictDoUpdate({
            target: [tenantMeterSettings.tenantId, tenantMeterSettings.meter, tenantMeterSettings.setting],
            set: { value: to.value, updatedAt: new Date() },
          });
      await audit(tx, actor, { scope: 'tenant', scopeId: tenantId, meter, setting, from, to });
    });
  }

  private async changeProject(
    projectId: string,
    meter: MeterValue,
    to: { value: number | null; inherited: boolean },
    actor: MeterSettingsActor
  ): Promise<void> {
    const row = and(eq(projectMeterAllowances.projectId, projectId), eq(projectMeterAllowances.meter, meter));
    await db.transaction(async (tx) => {
      await lockMeterSetting(tx, { scope: 'project', scopeId: projectId, meter, setting: 'project_allowance' });
      const [stored] = await tx
        .select({ allowance: projectMeterAllowances.allowance })
        .from(projectMeterAllowances)
        .where(row);
      const from = { value: stored?.allowance ?? null, inherited: !stored };
      if (from.inherited === to.inherited && from.value === to.value) return;
      if (to.value === null || to.inherited) await tx.delete(projectMeterAllowances).where(row);
      else
        await tx
          .insert(projectMeterAllowances)
          .values({ projectId, meter, allowance: to.value })
          .onConflictDoUpdate({
            target: [projectMeterAllowances.projectId, projectMeterAllowances.meter],
            set: { allowance: to.value, updatedAt: new Date() },
          });
      await audit(tx, actor, {
        scope: 'project',
        scopeId: projectId,
        meter,
        setting: 'project_allowance',
        from,
        to,
      });
    });
  }
}

function allowanceInForce(ceiling: number | null, own: number | null): EffectiveSetting {
  return own !== null && (ceiling === null || own < ceiling)
    ? { value: own, source: 'project' }
    : { value: ceiling, source: 'tenant' };
}

function tenantSettingsOf(meter: MeterValue, platform: StoredValues, own: StoredValues): TenantMeterSettings {
  function resolved(key: MeterSettingKey): EffectiveSetting {
    const setting = METER_SETTINGS[key].column;
    if (!METER_SETTINGS[key].platformOnly && own.has(setting)) {
      return { value: own.get(setting) ?? null, source: 'tenant' };
    }
    return { value: platform.get(setting) ?? null, source: 'platform' };
  }
  return {
    meter,
    tenantAllowance: resolved('tenantAllowance'),
    projectAllowance: resolved('projectAllowance'),
    projectBurst: resolved('projectBurst'),
    projectRefillPerSecond: resolved('projectRefillPerSecond'),
    platformRatePerSecond: resolved('platformRatePerSecond'),
  };
}

async function storedPlatformValues(executor: DbExecutor, meter: MeterValue): Promise<StoredValues> {
  const rows = await executor
    .select({ setting: globalMeterSettings.setting, value: globalMeterSettings.value })
    .from(globalMeterSettings)
    .where(eq(globalMeterSettings.meter, meter));
  return new Map(rows.map((row) => [row.setting, row.value]));
}

async function storedTenantValues(executor: DbExecutor, meter: MeterValue, tenantId: string): Promise<StoredValues> {
  const rows = await executor
    .select({ setting: tenantMeterSettings.setting, value: tenantMeterSettings.value })
    .from(tenantMeterSettings)
    .where(and(eq(tenantMeterSettings.tenantId, tenantId), eq(tenantMeterSettings.meter, meter)));
  return new Map(rows.map((row) => [row.setting, row.value]));
}

async function audit(executor: DbExecutor, actor: MeterSettingsActor, change: SettingChange): Promise<void> {
  await executor.insert(meterSettingChanges).values({
    id: randomUUID(),
    changedBy: actor.userId,
    changedByName: actor.username,
    scope: change.scope,
    scopeId: change.scopeId,
    meter: change.meter,
    setting: change.setting,
    fromValue: change.from.value,
    fromInherited: change.from.inherited,
    toValue: change.to.value,
    toInherited: change.to.inherited,
  });
}

async function assertTenantExists(tenantId: string): Promise<void> {
  const [row] = await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId));
  if (!row) throw new NotFoundException(`Organization ${tenantId} not found`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
