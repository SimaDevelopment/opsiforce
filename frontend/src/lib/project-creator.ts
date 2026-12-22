import type { Project } from '~/api/client';

export function otherCreatorName(
  project: Pick<Project, 'createdBy' | 'createdByName'>,
  viewerId: string | undefined
): string | null {
  if (!viewerId || project.createdBy === viewerId) return null;
  return project.createdByName;
}
