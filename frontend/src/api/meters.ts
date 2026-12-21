import { createMutation, useQueryClient } from '@tanstack/solid-query';
import { api } from './client';
import { createAppQuery } from '~/lib/create-app-query';

export type Meter = 'websearch';

export type MeterSettingSource = 'platform' | 'tenant' | 'project';

export interface EffectiveMeterSetting<V extends number | null = number | null> {
  value: V;
  source: MeterSettingSource;
}

export interface PlatformMeterSettings {
  meter: Meter;
  tenantAllowance: number | null;
  projectAllowance: number | null;
  projectBurst: number | null;
  projectRefillPerSecond: number | null;
  platformRatePerSecond: number | null;
}

export type PlatformMeterSettingsUpdate = Partial<Omit<PlatformMeterSettings, 'meter'>>;

export interface TenantMeterSettings {
  meter: Meter;
  tenantAllowance: EffectiveMeterSetting;
  projectAllowance: EffectiveMeterSetting;
  projectBurst: EffectiveMeterSetting;
  projectRefillPerSecond: EffectiveMeterSetting;
  platformRatePerSecond: EffectiveMeterSetting;
}

export interface ProjectMeterUsage extends TenantMeterSettings {
  allowance: EffectiveMeterSetting;
  ownAllowance: number | null;
  period: string;
  used: number;
  resetsAt: string;
}

export const METER_NAMES: Record<Meter, string> = { websearch: 'Web search' };

export const meterKeys = {
  platform: ['meters', 'platform'] as const,
};

export function usePlatformMeterSettings() {
  return createAppQuery(() => ({
    queryKey: meterKeys.platform,
    queryFn: () => api.get<PlatformMeterSettings[]>('/meters/platform'),
    reconcile: 'meter',
  }));
}

export function useUpdatePlatformMeterSettings() {
  const qc = useQueryClient();
  return createMutation(() => ({
    mutationFn: (vars: { meter: Meter; update: PlatformMeterSettingsUpdate }) =>
      api.patch<PlatformMeterSettings>(`/meters/platform/${vars.meter}`, vars.update),
    onSuccess: () => qc.invalidateQueries({ queryKey: meterKeys.platform }),
  }));
}

export function projectMeterKey(projectId: string, meter: Meter) {
  return ['projects', projectId, 'meters', meter] as const;
}

export function useProjectMeterUsage(projectId: () => string, meter: Meter, enabled: () => boolean) {
  return createAppQuery(() => ({
    queryKey: projectMeterKey(projectId(), meter),
    queryFn: () => api.get<ProjectMeterUsage>(`/meters/projects/${projectId()}/${meter}`),
    enabled: enabled(),
  }));
}

export function setProjectAllowance(projectId: string, meter: Meter, value: number | null) {
  const url = `/meters/projects/${projectId}/${meter}/allowance`;
  return value === null ? api.delete<ProjectMeterUsage>(url) : api.put<ProjectMeterUsage>(url, { value });
}

export type AllowanceStatus = 'ok' | 'nearly_out' | 'out';

export const ALLOWANCE_STATUS_LABELS: Record<AllowanceStatus, string> = {
  ok: 'OK',
  nearly_out: 'Nearly out of allowance',
  out: 'Out of allowance',
};

export type MeterEventOutcome = 'ok' | 'refused_allowance' | 'refused_rate' | 'failed' | 'vendor_limited';

export interface MeterTotals {
  searches: number;
  estimatedCostUsd: number;
  refused: number;
  failed: number;
}

export interface AllowanceUse {
  used: number;
  allowance: EffectiveMeterSetting;
  status: AllowanceStatus;
}

export interface ProjectAllowanceUse extends AllowanceUse {
  searches: number;
  projectId: string;
  title: string | null;
}

export interface OrganizationMeterView {
  meter: Meter;
  period: string;
  resetsAt: string;
  tenantId: string;
  totals: MeterTotals;
  organization: AllowanceUse;
  projectAllowance: EffectiveMeterSetting;
  projects: ProjectAllowanceUse[];
}

export interface EnvironmentMeterUse extends MeterTotals {
  projectEnvironmentId: string | null;
  environmentName: string | null;
}

export interface OrganizationProjectMeterDetail {
  projectId: string;
  period: string;
  outcomes: Record<MeterEventOutcome, number>;
  environments: EnvironmentMeterUse[];
  medianLatencyMs: number | null;
}

export type TenantAllowanceSetting = 'tenantAllowance' | 'projectAllowance';

export const organizationMeterKeys = {
  all: ['meters', 'organization'] as const,
  view: (meter: Meter) => ['meters', 'organization', meter] as const,
  project: (meter: Meter, projectId: string) => ['meters', 'organization', meter, 'projects', projectId] as const,
};

export function useOrganizationMeter(meter: () => Meter) {
  return createAppQuery(() => ({
    queryKey: organizationMeterKeys.view(meter()),
    queryFn: () => api.get<OrganizationMeterView>(`/meters/organization/${meter()}`),
    reconcile: false,
  }));
}

export function useOrganizationProjectMeter(meter: () => Meter, projectId: () => string) {
  return createAppQuery(() => ({
    queryKey: organizationMeterKeys.project(meter(), projectId()),
    queryFn: () => api.get<OrganizationProjectMeterDetail>(`/meters/organization/${meter()}/projects/${projectId()}`),
    reconcile: false,
  }));
}

export function useOverrideTenantAllowance() {
  const qc = useQueryClient();
  return createMutation(() => ({
    mutationFn: (vars: {
      tenantId: string;
      meter: Meter;
      setting: TenantAllowanceSetting;
      value: number | null | 'platform';
    }) => {
      const url = `/meters/tenants/${vars.tenantId}/${vars.meter}/${vars.setting}`;
      return vars.value === 'platform'
        ? api.delete<TenantMeterSettings>(url)
        : api.put<TenantMeterSettings>(url, { value: vars.value });
    },
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: organizationMeterKeys.all }),
        qc.invalidateQueries({ queryKey: ['projects'] }),
      ]),
  }));
}
