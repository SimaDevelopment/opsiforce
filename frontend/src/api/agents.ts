import { createMutation, useQueryClient } from '@tanstack/solid-query';
import {
  api,
  currentTenant,
  type Agent,
  type InactivityCleanup,
  type PodSettings,
  type UpdatePodClassDto,
} from './client';
import { createAppQuery } from '~/lib/create-app-query';
import { limitUsageKey } from './limits';
import type { ServiceConfigurationOptions } from './project-external-services';
import { skillKeys, type SkillFlags } from './skills';
import type { StoreFilter } from './store';
import type { ServiceManifest } from '@opsiforce/external-service-sdk/forms';

const MODEL_CATALOG_STALE_MS = 30_000;

export const agentKeys = {
  all: ['agents'] as const,
  list: () => [...agentKeys.all, 'list'] as const,
  store: (filter: StoreFilter, query: string) => [...agentKeys.all, 'store', filter, query] as const,
  detail: (id: string) => [...agentKeys.all, 'detail', id] as const,
  delivery: (id: string) => [...agentKeys.all, 'delivery', id] as const,
  exportPreview: (id: string) => [...agentKeys.all, 'export-preview', id] as const,
  models: () => [...agentKeys.all, 'models'] as const,
  serviceSettings: (id: string, skillId: string) => [...agentKeys.all, 'service-settings', id, skillId] as const,
};

export interface StoreAgent extends Agent {
  origin: string;
  visibility: string;
  disabled: boolean;
  disableable: boolean;
  duplicable: boolean;
  createdBy: string | null;
  imageOwned: boolean;
  builderChatId: string | null;
  live: boolean;
  defaultEnvironmentId: string | null;
  profileEnvironmentIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface AgentProfileSkill {
  skillId: string;
  name: string;
  displayName: string | null;
  origin: string;
  /** The Version row the pin points at — what Undo after Remove re-pins, rather than the latest. */
  pinnedVersionId: string;
  pinnedVersion: number;
  latestVersion: number | null;
  updateAvailable: boolean;
  retired: boolean;
  visibility: string;
  flags: SkillFlags;
  externalServiceId: string | null;
  serviceSettings: AgentServiceSettings | null;
  serviceConnectedByDefault: boolean;
}

export type AgentServiceSettings = Record<string, unknown>;

export interface AgentServiceSettingsView {
  service: {
    id: string;
    slug: string;
    displayName: string;
    manifest: Pick<ServiceManifest, 'projectForm' | 'connectedByDefault'>;
  };
  settings: AgentServiceSettings | null;
  serviceConfigurationOptions: ServiceConfigurationOptions[];
}

export interface AgentServiceSettingsInput {
  values: AgentServiceSettings | null;
}

export interface AgentProfileTemplate {
  hash: string;
  damaged: boolean;
}

export interface AgentProfile {
  environmentId: string;
  promptBody: string | null;
  model: string | null;
  variant: string | null;
  updatedAt: string | null;
  skills: AgentProfileSkill[] | null;
  template: AgentProfileTemplate | null;
}

export interface ShippedSkill {
  skillId: string | null;
  name: string;
  displayName: string | null;
  version: number | null;
}

export interface AgentSettings {
  defaultEnvironmentId: string | null;
  warmPoolSize: number;
  maxWarmPoolSize: number;
}

export interface UpdateAgentSettingsDto {
  defaultEnvironmentId?: string;
  warmPoolSize?: number;
}

export interface AgentInactivityCleanup {
  cleanup: InactivityCleanup;
  source: 'own' | 'platform' | 'default';
  inherited: InactivityCleanup;
  platformChoice: InactivityCleanup | null;
}

export interface AgentDetail extends StoreAgent {
  settings: AgentSettings;
  podSettings: PodSettings;
  /** own: set on this Agent here; platform: a Built-in Agent's platform choice; default: the default preset. */
  podSettingsSource: 'own' | 'platform' | 'default';
  inheritedPodSettings: PodSettings;
  /** A Built-in Agent's platform choice, a preset or Custom numbers; null when it follows the default preset. */
  platformChoice: PodSettings | null;
  profiles: AgentProfile[];
  shippedSkills: ShippedSkill[];
  projectCount: number;
  inactivityCleanup: AgentInactivityCleanup;
}

/** The convergence summary issue 35 adds to `GET /agents/:id/delivery`. */
export interface AgentDeliverySummary {
  total: number;
  converged: number;
  omitted: Array<{ name: string; environments: number }>;
}

export interface CatalogModel {
  /** The `provider/model` pair the profile route takes. */
  id: string;
  name: string;
  efforts: string[];
  mode: { name: string; of: string } | null;
}

export interface CatalogProvider {
  id: string;
  name: string;
  models: CatalogModel[];
}

export interface CreateAgentDto {
  displayName: string;
  description?: string | null;
}

export interface UpdateAgentProfileDto {
  promptBody: string;
  model: string;
  variant: string | null;
}

export type TemplateComparison = 'same' | 'changed' | 'added' | 'removed' | 'none';

export interface PublishApplied {
  prompt: 'changed' | 'same';
  model: { from: string | null; to: string | null } | null;
  skills: { added: string[]; removed: string[]; repinned: string[] };
  serviceSettings: string[];
  template: TemplateComparison;
}

export function useAgents() {
  return createAppQuery(() => ({
    queryKey: agentKeys.list(),
    queryFn: () => api.get<Agent[]>('/agents'),
    refetchOnWindowFocus: false,
  }));
}

function storePath(filter: StoreFilter, query: string): string {
  const params = new URLSearchParams({ filter });
  if (query) params.set('q', query);
  return `/agents/store?${params.toString()}`;
}

export function useStoreAgents(filter: () => StoreFilter, query: () => string) {
  return createAppQuery(() => ({
    queryKey: agentKeys.store(filter(), query()),
    queryFn: () => api.get<StoreAgent[]>(storePath(filter(), query())),
    placeholderData: (previous: StoreAgent[] | undefined) => previous,
  }));
}

export function useAgent(id: () => string, enabled: () => boolean = () => true) {
  return createAppQuery(() => ({
    queryKey: agentKeys.detail(id()),
    queryFn: () => api.get<AgentDetail>(`/agents/${id()}`),
    enabled: enabled(),
  }));
}

export function useCreateAgent() {
  const qc = useQueryClient();
  return createMutation(() => ({
    mutationFn: (dto: CreateAgentDto) => api.post<AgentDetail>('/agents', dto),
    onSuccess: () => qc.invalidateQueries({ queryKey: agentKeys.all }),
  }));
}

export function deliverySummary(payload: unknown): AgentDeliverySummary | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const summary = (payload as { summary?: unknown }).summary;
  if (!summary || typeof summary !== 'object') return null;
  const { total, converged } = summary as { total?: unknown; converged?: unknown };
  if (typeof total !== 'number' || typeof converged !== 'number') return null;
  return { total, converged, omitted: omittedSkills((payload as { environments?: unknown }).environments) };
}

function omittedSkills(environments: unknown): AgentDeliverySummary['omitted'] {
  if (!Array.isArray(environments)) return [];
  const counts = new Map<string, number>();
  for (const environment of environments) {
    const names = (environment as { omittedSkills?: unknown })?.omittedSkills;
    if (!Array.isArray(names)) continue;
    for (const name of names) {
      if (typeof name === 'string') counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return [...counts]
    .map(([name, environmentCount]) => ({ name, environments: environmentCount }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

export function useAgentDelivery(id: () => string, enabled: () => boolean) {
  return createAppQuery(() => ({
    queryKey: agentKeys.delivery(id()),
    queryFn: async () => deliverySummary(await api.get<unknown>(`/agents/${id()}/delivery`)),
    enabled: enabled(),
    reconcile: false as const,
  }));
}

export interface KeyLikeHit {
  path: string;
  reason: string;
}

export interface AgentExportPreview {
  template: KeyLikeHit[];
  skills: { name: string; hits: KeyLikeHit[] }[];
}

export function useAgentServiceSettings(id: () => string, skillId: () => string) {
  return createAppQuery(() => ({
    queryKey: agentKeys.serviceSettings(id(), skillId()),
    queryFn: () => api.get<AgentServiceSettingsView>(`/agents/${id()}/skills/${skillId()}/service-settings`),
    staleTime: 0,
    reconcile: false as const,
  }));
}

export function useAgentExportPreview(id: () => string, enabled: () => boolean) {
  return createAppQuery(() => ({
    queryKey: agentKeys.exportPreview(id()),
    queryFn: () => api.get<AgentExportPreview>(`/agents/${id()}/export/preview`),
    enabled: enabled(),
    staleTime: 0,
    reconcile: false as const,
  }));
}

export function downloadAgentExport(agentId: string, slug: string): void {
  const tenant = currentTenant();
  const query = tenant ? `?${new URLSearchParams({ tenant }).toString()}` : '';
  const link = document.createElement('a');
  link.href = `/api/agents/${agentId}/export${query}`;
  link.download = `${slug}-agent-export.zip`;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function useAgentModels() {
  return createAppQuery(() => ({
    queryKey: agentKeys.models(),
    queryFn: () => api.get<CatalogProvider[]>('/agents/models'),
    staleTime: MODEL_CATALOG_STALE_MS,
  }));
}

/** Every write below refetches the detail query, which is what redraws badges, drift and the strip. */
function useAgentMutation<TVariables, TResult>(
  id: () => string,
  run: (agentId: string, input: TVariables) => Promise<TResult>
) {
  const qc = useQueryClient();
  return createMutation(() => ({
    mutationFn: (input: TVariables) => run(id(), input),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: agentKeys.all }),
        qc.invalidateQueries({ queryKey: limitUsageKey }),
      ]),
  }));
}

export function useUpdateAgent(id: () => string) {
  return useAgentMutation(id, (agentId, dto: { displayName?: string; description?: string | null }) =>
    api.patch<AgentDetail>(`/agents/${agentId}`, dto)
  );
}

export function useUpdateAgentProfile(id: () => string) {
  return useAgentMutation(id, (agentId, dto: UpdateAgentProfileDto) =>
    api.put<AgentDetail>(`/agents/${agentId}/profile`, dto)
  );
}

export function useSetAgentSkill(id: () => string) {
  return useAgentMutation(id, (agentId, input: { skillId: string; versionId?: string }) =>
    api.put<AgentProfileSkill[]>(`/agents/${agentId}/skills/${input.skillId}`, { versionId: input.versionId })
  );
}

export function callAgentServiceSettingsOptions(
  agentId: string,
  skillId: string,
  name: string,
  body: { values: AgentServiceSettings; query?: string; item?: string }
): Promise<unknown> {
  return api.post<unknown>(
    `/agents/${agentId}/skills/${skillId}/service-settings/options/${encodeURIComponent(name)}`,
    body
  );
}

export function useSetAgentServiceSettings(id: () => string) {
  return useAgentMutation(id, (agentId, input: { skillId: string; settings: AgentServiceSettingsInput }) =>
    api.put<AgentProfileSkill[]>(`/agents/${agentId}/skills/${input.skillId}/service-settings`, input.settings)
  );
}

export function useRemoveAgentSkill(id: () => string) {
  return useAgentMutation(id, (agentId, skillId: string) =>
    api.delete<AgentProfileSkill[]>(`/agents/${agentId}/skills/${skillId}`)
  );
}

export function usePublishAgent(id: () => string) {
  return useAgentMutation(id, (agentId, environmentId: string) =>
    api.post<{ applied: PublishApplied }>(`/agents/${agentId}/publish`, { environmentId })
  );
}

export function useUpdateAgentSettings(id: () => string) {
  return useAgentMutation(id, (agentId, dto: UpdateAgentSettingsDto) =>
    api.put<AgentDetail>(`/agents/${agentId}/settings`, dto)
  );
}

export function useUpdateAgentPodClass(id: () => string) {
  return useAgentMutation(id, (agentId, dto: UpdatePodClassDto) =>
    api.put<AgentDetail>(`/agents/${agentId}/pod-class`, dto)
  );
}

export function useResetAgentPodClass(id: () => string) {
  return useAgentMutation(id, (agentId, _: void) => api.delete<AgentDetail>(`/agents/${agentId}/pod-class`));
}

export function useSetAgentPlatformPreset(id: () => string) {
  return useAgentMutation(id, (agentId, presetId: string | null) =>
    api.put<unknown>(`/resource-presets/platform/agents/${agentId}`, { presetId })
  );
}

export function useUpdateAgentInactivityCleanup(id: () => string) {
  return useAgentMutation(id, (agentId, cleanup: Partial<InactivityCleanup>) =>
    api.put<AgentDetail>(`/agents/${agentId}/inactivity-cleanup`, cleanup)
  );
}

export function useResetAgentInactivityCleanup(id: () => string) {
  return useAgentMutation(id, (agentId, _: void) => api.delete<AgentDetail>(`/agents/${agentId}/inactivity-cleanup`));
}

export function useSetAgentPlatformInactivityCleanup(id: () => string) {
  return useAgentMutation(id, (agentId, cleanup: InactivityCleanup | null) =>
    cleanup
      ? api.put<unknown>(`/defaults/global/agents/${agentId}/inactivity-cleanup`, cleanup)
      : api.delete<unknown>(`/defaults/global/agents/${agentId}/inactivity-cleanup`)
  );
}

export function useSetAgentVisibility(id: () => string) {
  return useAgentMutation(id, (agentId, visibility: string) =>
    api.post<AgentDetail>(`/agents/${agentId}/visibility`, { visibility })
  );
}

export function useSetAgentDisabled(id: () => string) {
  return useAgentMutation(id, (agentId, disabled: boolean) =>
    api.post<AgentDetail>(`/agents/${agentId}/${disabled ? 'disable' : 'enable'}`)
  );
}

export interface AgentDuplicateResult {
  agent: AgentDetail;
  notes: AgentImportNote[];
}

export interface AgentProjectSettings {
  resources: PodSettings;
  followsDefault?: boolean;
  warmPoolSize: number;
  inactivityCleanup?: InactivityCleanup | null;
}

export interface AgentProjectSettingsChoice {
  resources?: UpdatePodClassDto;
  warmPoolSize?: number;
}

export function useDuplicateAgent(id: () => string) {
  return useAgentMutation(id, (agentId, input: { displayName: string } & AgentProjectSettingsChoice) =>
    api.post<AgentDuplicateResult>(`/agents/${agentId}/duplicate`, input)
  );
}

export interface AgentImportInspection {
  displayName: string | null;
  slug: string;
  projectSettings: AgentProjectSettings;
  maxWarmPoolSize: number;
}

export function inspectAgentImport(uploadId: string): Promise<AgentImportInspection> {
  return api.post<AgentImportInspection>('/agents/import/inspect', { uploadId });
}

export interface AgentImportNote {
  kind: 'model' | 'skill' | 'template';
  name?: string;
  path?: string;
  message: string;
}

export interface AgentImportProblem {
  kind: 'name' | 'skill' | 'template';
  name?: string;
  path?: string;
  message: string;
}

export interface AgentImportResult {
  agent: AgentDetail;
  notes: AgentImportNote[];
}

export function useImportAgent() {
  const qc = useQueryClient();
  return createMutation(() => ({
    mutationFn: (input: { uploadId: string; displayName: string | null } & AgentProjectSettingsChoice) =>
      api.post<AgentImportResult>('/agents/import', input),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: agentKeys.all }),
        qc.invalidateQueries({ queryKey: skillKeys.all }),
        qc.invalidateQueries({ queryKey: limitUsageKey }),
      ]);
    },
  }));
}

export function useDeleteAgent(id: () => string) {
  return useAgentMutation(id, (agentId, _input: void) => api.delete<void>(`/agents/${agentId}`));
}
