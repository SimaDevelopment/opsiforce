import { currentTenant, type Workspace } from '~/api/client';
import { useOrganizationName } from '~/api/tenants';
import { toast } from '~/lib/toast';

export function isDevelopmentEnvironment(projectId: string, environmentId: string): boolean {
  return environmentId === projectId;
}

export function projectLink(projectId: string, viewedEnvironmentId?: string): string {
  const url = new URL(`/projects/${encodeURIComponent(projectId)}`, window.location.origin);
  if (viewedEnvironmentId && !isDevelopmentEnvironment(projectId, viewedEnvironmentId)) {
    url.searchParams.set('environment', viewedEnvironmentId);
  }
  const tenant = currentTenant();
  if (tenant) url.searchParams.set('tenant', tenant);
  return url.toString();
}

export async function copyProjectLink(projectId: string, viewedEnvironmentId?: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(projectLink(projectId, viewedEnvironmentId));
    return true;
  } catch {
    toast.error("Couldn't copy the project link");
    return false;
  }
}

export type ProjectLinkWorkspace = Pick<Workspace, 'type' | 'name'> | null;

export function projectLinkAudience(params: { workspace: ProjectLinkWorkspace; organizationName: string }): string {
  const { workspace, organizationName } = params;
  if (workspace === null) return `Everyone in ${organizationName} can open this link.`;
  if (workspace.type === 'private') {
    return 'Only you can open this link. Move the Project to a shared Workspace or Public so others can open it.';
  }
  return `Members of ${workspace.name} can open this link.`;
}

export function useProjectLinkAudience(workspace: () => ProjectLinkWorkspace | undefined): () => string | undefined {
  const organizationName = useOrganizationName();
  return () => {
    const resolved = workspace();
    if (resolved === undefined) return undefined;
    return projectLinkAudience({ workspace: resolved, organizationName: organizationName() });
  };
}
