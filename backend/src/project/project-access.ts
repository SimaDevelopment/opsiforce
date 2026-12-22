import type { ProjectAccessAnswer, SidebarAccess } from '../external-services/access/access-refusal';

export interface ProjectViewer {
  tenantId: string;
  userId: string;
}

export abstract class ProjectAccess {
  abstract check(viewer: ProjectViewer, projectId: string): Promise<ProjectAccessAnswer>;
  abstract assertCanOpen(viewer: ProjectViewer, projectId: string): Promise<void>;
  abstract assertCanDelete(viewer: ProjectViewer, projectId: string): Promise<void>;
  abstract assertCanMove(viewer: ProjectViewer, projectId: string): Promise<void>;
  abstract sidebarAccessOf(viewer: ProjectViewer, projectIds: readonly string[]): Promise<Map<string, SidebarAccess>>;
}
