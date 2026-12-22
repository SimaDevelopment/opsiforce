import { createAppQuery } from '~/lib/create-app-query';
import { createTenantState } from '~/lib/tenant-state';
import { api, type Tenant } from './client';

export function tenantDisplayName(tenant: Tenant): string {
  return tenant.displayName || tenant.name;
}

export function useTenants() {
  return createAppQuery(() => ({
    queryKey: ['tenants'],
    queryFn: () => api.get<Tenant[]>('/tenants'),
  }));
}

export function useOrganizationName(): () => string {
  const [currentTenant] = createTenantState();
  const tenants = useTenants();
  return () => {
    const tenant = tenants.data?.find((t) => t.name === currentTenant());
    return tenant ? tenantDisplayName(tenant) : currentTenant();
  };
}
