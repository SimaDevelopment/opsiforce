import { hasPermission, hasRestriction } from '../permission/permission.utils';

export interface VisibilityViewer {
  tenantId: string;
  userId: string;
  managesTenantExternalServices: boolean;
  publicLimitedToOwnProjects: boolean;
}

export function visibilityViewerOf(tenantId: string, user: { id: string; groups: string | null }): VisibilityViewer {
  return {
    tenantId,
    userId: user.id,
    managesTenantExternalServices: hasPermission(user.groups ?? '', 'can_manage_tenant_external_services'),
    publicLimitedToOwnProjects: hasRestriction(user.groups ?? '', 'restrict_public_to_own_projects'),
  };
}
