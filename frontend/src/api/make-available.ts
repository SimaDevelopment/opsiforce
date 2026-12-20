import { createMutation, useQueryClient } from '@tanstack/solid-query';
import { createAppQuery } from '~/lib/create-app-query';
import { api } from './client';
import { projectKeys } from './projects';

export type MakeAvailableView =
  | { state: 'ready'; label: string; warning: string }
  | { state: 'personal-service-connected'; label: string; message: string };

const makeAvailablePath = (projectId: string) => `/external-services/projects/${projectId}/make-available`;

const makeAvailableKey = (projectId: string) => [...projectKeys.detail(projectId), 'make-available'] as const;

export function useMakeAvailableView(projectId: () => string) {
  return createAppQuery(() => ({
    queryKey: makeAvailableKey(projectId()),
    queryFn: () => api.get<MakeAvailableView>(makeAvailablePath(projectId())),
    retry: false,
  }));
}

export function useMakeProjectAvailable(projectId: () => string) {
  const qc = useQueryClient();
  return createMutation(() => ({
    mutationFn: () => api.post<void>(makeAvailablePath(projectId())),
    onSettled: () => qc.invalidateQueries({ queryKey: projectKeys.detail(projectId()) }),
  }));
}
