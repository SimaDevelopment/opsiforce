import { keepPreviousData } from '@tanstack/solid-query';
import { createAppQuery } from '~/lib/create-app-query';
import { api } from './client';

export interface TenantUser {
  id: string;
  displayName: string | null;
  email: string | null;
}

export interface MissingUser {
  id: string;
  missing: true;
}

export type ResolvedUser = TenantUser | MissingUser;

const USERS = '/external-services/users';

export function isMissingUser(user: ResolvedUser): user is MissingUser {
  return 'missing' in user;
}

export function userName(user: TenantUser): string {
  return user.displayName || user.email || user.id;
}

export function useTenantUsers(query: () => string, enabled: () => boolean) {
  return createAppQuery(() => ({
    queryKey: ['external-service-users', 'search', query()],
    queryFn: () => api.get<TenantUser[]>(`${USERS}?${new URLSearchParams({ query: query() }).toString()}`),
    enabled: enabled(),
    placeholderData: keepPreviousData,
    reconcile: false,
    retry: false,
  }));
}

export function useResolvedUsers(ids: () => readonly string[]) {
  const listed = () => [...new Set(ids())].toSorted();
  return createAppQuery(() => ({
    queryKey: ['external-service-users', 'ids', listed()],
    queryFn: () => api.get<ResolvedUser[]>(`${USERS}?${new URLSearchParams({ ids: listed().join(',') }).toString()}`),
    enabled: listed().length > 0,
    placeholderData: keepPreviousData,
    reconcile: false,
    retry: false,
  }));
}
