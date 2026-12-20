import { and, asc, eq, isNull } from 'drizzle-orm';
import { projects } from '../../db/schema';
import type { DbExecutor } from '../common/locks';
import type { ProjectRefView } from './model-provider.types';
import { isOnForOrganization, switchedOnFor, type ProjectKeyType } from './project-provider-configs';
import { projectSwitchesOf } from './project-switches';
import type { EffectiveRow, ProviderRowIdentity } from './provider-rows';

export const PROJECT_KEY_TYPES: ProjectKeyType[] = ['chat', 'backend'];

export interface OrganizationProject {
  project: ProjectRefView;
  switchedOn: Record<ProjectKeyType, (row: ProviderRowIdentity) => boolean>;
}

export async function organizationProjects(executor: DbExecutor, tenantId: string): Promise<OrganizationProject[]> {
  const rows = await executor
    .select({ id: projects.id, title: projects.title })
    .from(projects)
    .where(and(eq(projects.tenantId, tenantId), isNull(projects.kind), eq(projects.deleting, false)))
    .orderBy(asc(projects.title), asc(projects.id));
  const switchesOf = await projectSwitchesOf(
    executor,
    rows.map((row) => row.id)
  );
  return rows.map((project) => {
    const own = switchesOf(project.id);
    return { project, switchedOn: { chat: switchedOnFor(own.chat), backend: switchedOnFor(own.backend) } };
  });
}

export function projectsOff(
  organization: OrganizationProject[],
  row: EffectiveRow,
  keyType: ProjectKeyType
): ProjectRefView[] {
  if (!isOnForOrganization(row, keyType)) return [];
  return organization.filter(({ switchedOn }) => !switchedOn[keyType](row)).map(({ project }) => project);
}
