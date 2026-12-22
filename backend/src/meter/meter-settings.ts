import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { MeterSettingValue, MeterValue } from '../../db/schema';

export const METERS: Record<MeterValue, { name: string; unit: string; carryOn: string }> = {
  websearch: { name: 'Web search', unit: 'searches', carryOn: 'Carry on without searching the web.' },
};

export const METER_KEYS = Object.keys(METERS) as MeterValue[];

type SettingKind = 'allowance' | 'count' | 'rate';

export const METER_SETTINGS = {
  tenantAllowance: { column: 'tenant_allowance', kind: 'allowance', platformOnly: false },
  projectAllowance: { column: 'project_allowance', kind: 'allowance', platformOnly: false },
  projectBurst: { column: 'project_burst', kind: 'count', platformOnly: false },
  projectRefillPerSecond: { column: 'project_refill_per_second', kind: 'rate', platformOnly: false },
  platformRatePerSecond: { column: 'platform_rate_per_second', kind: 'rate', platformOnly: true },
} as const satisfies Record<string, { column: MeterSettingValue; kind: SettingKind; platformOnly: boolean }>;

export type MeterSettingKey = keyof typeof METER_SETTINGS;

export const METER_SETTING_KEYS = Object.keys(METER_SETTINGS) as MeterSettingKey[];

export type MeterSettingSource = 'platform' | 'tenant' | 'project';

export interface EffectiveSetting<V extends number | null = number | null> {
  value: V;
  source: MeterSettingSource;
}

export interface PlatformMeterSettings {
  meter: MeterValue;
  tenantAllowance: number | null;
  projectAllowance: number | null;
  projectBurst: number | null;
  projectRefillPerSecond: number | null;
  platformRatePerSecond: number | null;
}

export interface TenantMeterSettings {
  meter: MeterValue;
  tenantAllowance: EffectiveSetting;
  projectAllowance: EffectiveSetting;
  projectBurst: EffectiveSetting;
  projectRefillPerSecond: EffectiveSetting;
  platformRatePerSecond: EffectiveSetting;
}

export interface ProjectMeterSettings extends TenantMeterSettings {
  allowance: EffectiveSetting;
  ownAllowance: number | null;
}

export function assertMeter(meter: string): MeterValue {
  if (!(meter in METERS)) throw new NotFoundException(`Unknown meter ${meter}`);
  return meter as MeterValue;
}

export function assertTenantSettingKey(key: string): MeterSettingKey {
  if (!(key in METER_SETTINGS) || METER_SETTINGS[key as MeterSettingKey].platformOnly) {
    throw new NotFoundException(`Unknown Organization setting ${key}`);
  }
  return key as MeterSettingKey;
}

const MAX_ALLOWANCE = 2_147_483_647;

const MAX_BURST = 1_000_000;

const MIN_RATE_PER_SECOND = 0.001;

const MAX_RATE_PER_SECOND = 1_000_000;

function isAllowance(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_ALLOWANCE;
}

export function assertSettingValue(key: MeterSettingKey, value: unknown): number | null {
  const { kind } = METER_SETTINGS[key];
  if (value === null) return null;
  if (kind === 'allowance') {
    if (isAllowance(value)) return value;
    throw new BadRequestException(
      `${key} must be a whole number from 0 to ${MAX_ALLOWANCE.toLocaleString('en-US')}, or null for no ceiling`
    );
  }
  if (kind === 'count') {
    if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_BURST) return value;
    throw new BadRequestException(
      `${key} must be a whole number from 1 to ${MAX_BURST.toLocaleString('en-US')}, or null for no limit`
    );
  }
  if (typeof value === 'number' && value >= MIN_RATE_PER_SECOND && value <= MAX_RATE_PER_SECOND) return value;
  throw new BadRequestException(
    `${key} must be a number from ${MIN_RATE_PER_SECOND} to ${MAX_RATE_PER_SECOND.toLocaleString('en-US')}, or null for no limit`
  );
}

export function assertProjectAllowance(value: unknown): number {
  if (isAllowance(value)) return value;
  throw new BadRequestException(`value must be a whole number from 0 to ${MAX_ALLOWANCE.toLocaleString('en-US')}`);
}
