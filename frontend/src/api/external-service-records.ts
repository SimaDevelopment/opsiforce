import { createMutation, useQueryClient } from '@tanstack/solid-query';
import { api } from './client';
import { TENANT_SERVICES, externalServiceViewKeys, type RecordsSwitch } from './external-service-views';

export function useSaveRecordsPaused(id: () => string) {
  const qc = useQueryClient();
  return createMutation(() => ({
    mutationFn: (paused: boolean) => api.put<RecordsSwitch>(`${TENANT_SERVICES}/${id()}/records`, { paused }),
    onSuccess: () => qc.invalidateQueries({ queryKey: externalServiceViewKeys.tenantView(id()) }),
  }));
}
