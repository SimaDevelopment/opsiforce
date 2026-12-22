import { createMutation, useQueryClient } from '@tanstack/solid-query';
import type { ServiceManifest } from '@opsiforce/external-service-sdk/forms';
import { createAppQuery } from '~/lib/create-app-query';
import { api } from './client';
import { projectKeys } from './projects';
import type {
  ConfigurationValues,
  ExternalServiceSummary,
  HookFailure,
  RevealedSecret,
  RotateTarget,
} from './external-service-views';

export interface ProjectConfigurationState {
  saved: boolean;
  missing: string[];
}

export type ProjectServiceState = 'enabled' | 'needs-configuration' | 'available';

export interface ProjectServiceSummary extends ExternalServiceSummary {
  state: ProjectServiceState;
  configuration: ProjectConfigurationState;
  allowed: boolean;
  reconnectRequired: boolean;
}

export interface ProjectServiceList {
  agentId: string;
  services: ProjectServiceSummary[];
}

export interface ProjectConfiguration {
  saved: boolean;
  values: ConfigurationValues;
  missing: string[];
  labels: Record<string, Record<string, string>>;
}

export interface ServiceConfigurationOptions {
  list: string;
  labelKey: string;
  options: { value: string; label: string }[];
}

export interface RemovedItemsNotice {
  removed: { label: string; fields: string[] }[];
}

export type PersonalConnect =
  | { state: 'ready'; warning: string | null }
  | { state: 'creator-only'; message: string }
  | { state: 'account-required'; message: string; accountsLink: string };

export interface ProjectServiceView extends ExternalServiceSummary {
  state: ProjectServiceState;
  personalConnect: PersonalConnect | null;
  manifest: Omit<ServiceManifest, 'serviceForm'>;
  projectConfiguration: ProjectConfiguration;
  serviceConfigurationOptions: ServiceConfigurationOptions[];
  templateValues: Record<string, string>;
  hookFailure: HookFailure | null;
  notice: RemovedItemsNotice | null;
  revealed?: RevealedSecret[];
}

export interface ProjectEnvironmentRef {
  projectId: string;
  projectEnvironmentId: string;
}

function servicesPath(ref: ProjectEnvironmentRef): string {
  return `/external-services/projects/${ref.projectId}/environments/${ref.projectEnvironmentId}/services`;
}

export const projectExternalServiceKeys = {
  all: ['project-external-services'] as const,
  list: (ref: ProjectEnvironmentRef) =>
    [...projectExternalServiceKeys.all, ref.projectId, ref.projectEnvironmentId] as const,
  view: (ref: ProjectEnvironmentRef, serviceId: string) =>
    [...projectExternalServiceKeys.list(ref), serviceId] as const,
  eventDelivery: (ref: ProjectEnvironmentRef, serviceId: string) =>
    [...projectExternalServiceKeys.view(ref, serviceId), 'event-delivery'] as const,
};

export interface EventDeliveryStatus {
  notYetTaken: number;
  appNotWired: boolean;
}

const EVENT_DELIVERY_REFRESH_MS = 15_000;

export function needsAttention(configuration: Pick<ProjectConfigurationState, 'saved' | 'missing'>): boolean {
  return configuration.saved && configuration.missing.length > 0;
}

export interface FormCallBody {
  values: ConfigurationValues;
  query?: string;
  item?: string;
}

export function callProjectForm(
  ref: ProjectEnvironmentRef,
  serviceId: string,
  route: 'options' | 'info' | 'buttons',
  name: string,
  body: FormCallBody
): Promise<unknown> {
  return api.post<unknown>(`${servicesPath(ref)}/${serviceId}/${route}/${encodeURIComponent(name)}`, body);
}

export function useProjectExternalServices(ref: () => ProjectEnvironmentRef) {
  return createAppQuery(() => ({
    queryKey: projectExternalServiceKeys.list(ref()),
    queryFn: () => api.get<ProjectServiceList>(servicesPath(ref())),
  }));
}

export function useEventDeliveryStatus(ref: () => ProjectEnvironmentRef, serviceId: () => string) {
  return createAppQuery(() => ({
    queryKey: projectExternalServiceKeys.eventDelivery(ref(), serviceId()),
    queryFn: () => api.get<EventDeliveryStatus>(`${servicesPath(ref())}/${serviceId()}/event-delivery`),
    refetchInterval: EVENT_DELIVERY_REFRESH_MS,
    refetchIntervalInBackground: false,
  }));
}

export function useProjectExternalService(ref: () => ProjectEnvironmentRef, serviceId: () => string) {
  return createAppQuery(() => ({
    queryKey: projectExternalServiceKeys.view(ref(), serviceId()),
    queryFn: () => api.get<ProjectServiceView>(`${servicesPath(ref())}/${serviceId()}`),
    reconcile: false,
    retry: false,
  }));
}

export function useSaveProjectConfiguration(ref: () => ProjectEnvironmentRef, serviceId: () => string) {
  return useProjectViewMutation(ref, (values: ConfigurationValues) =>
    api.put<ProjectServiceView>(`${servicesPath(ref())}/${serviceId()}/configuration`, { values })
  );
}

function useProjectViewMutation<Input>(
  ref: () => ProjectEnvironmentRef,
  request: (input: Input) => Promise<ProjectServiceView>
) {
  const qc = useQueryClient();
  return createMutation(() => ({
    mutationFn: request,
    onSuccess: (view: ProjectServiceView) => {
      qc.setQueryData(projectExternalServiceKeys.view(ref(), view.id), view);
      void qc.invalidateQueries({ queryKey: projectExternalServiceKeys.list(ref()), exact: true });
      if (view.mode === 'personal') void qc.invalidateQueries({ queryKey: projectKeys.all });
    },
  }));
}

export function useRotateProjectConfiguration(ref: () => ProjectEnvironmentRef, serviceId: () => string) {
  return useProjectViewMutation(ref, (target: RotateTarget) =>
    api.post<ProjectServiceView>(`${servicesPath(ref())}/${serviceId()}/configuration/rotate`, target)
  );
}

export function useRetryProjectConfigurationHook(ref: () => ProjectEnvironmentRef, serviceId: () => string) {
  return useProjectViewMutation(ref, () =>
    api.post<ProjectServiceView>(`${servicesPath(ref())}/${serviceId()}/configuration/hook/retry`, {})
  );
}

export function useDiscardProjectConfigurationHook(ref: () => ProjectEnvironmentRef, serviceId: () => string) {
  return useProjectViewMutation(ref, () =>
    api.post<ProjectServiceView>(`${servicesPath(ref())}/${serviceId()}/configuration/hook/discard`, {})
  );
}

export function useDisconnectProjectService(ref: () => ProjectEnvironmentRef, serviceId: () => string) {
  return useProjectViewMutation(ref, () =>
    api.delete<ProjectServiceView>(`${servicesPath(ref())}/${serviceId()}/configuration`)
  );
}
