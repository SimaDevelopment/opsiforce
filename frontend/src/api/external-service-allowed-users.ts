import { createMutation, useQueryClient } from '@tanstack/solid-query';
import type { UserSelection } from '@opsiforce/external-service-sdk/forms';
import { createAppQuery } from '~/lib/create-app-query';
import { api } from './client';
import { TENANT_SERVICES, externalServiceViewKeys } from './external-service-views';

export interface AllowedUsers {
  selection: UserSelection;
}

const allowedUsersKey = (id: string) => [...externalServiceViewKeys.all, 'allowed-users', id] as const;

const allowedUsersPath = (id: string) => `${TENANT_SERVICES}/${id}/allowed-users`;

export function useAllowedUsers(id: () => string) {
  return createAppQuery(() => ({
    queryKey: allowedUsersKey(id()),
    queryFn: () => api.get<AllowedUsers>(allowedUsersPath(id())),
    reconcile: false,
    retry: false,
  }));
}

export function useSaveAllowedUsers(id: () => string) {
  const qc = useQueryClient();
  return createMutation(() => ({
    mutationFn: (selection: UserSelection) => api.put<AllowedUsers>(allowedUsersPath(id()), { selection }),
    onSuccess: (saved: AllowedUsers) => {
      qc.setQueryData(allowedUsersKey(id()), saved);
    },
  }));
}
