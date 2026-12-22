import { and, eq, exists, inArray, isNotNull, isNull, ne, not, notExists, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { db } from '../../db';
import {
  agents,
  externalServices,
  projects,
  skills,
  tenantSettings,
  userTenants,
  users,
  workspaceMembers,
  workspaces,
} from '../../db/schema';
import { visibleAgentsWhere } from '../agent/agent-visibility';
import { visibleSkillsWhere } from '../store/skill-visibility';
import { visibilityViewerOf, type VisibilityViewer } from './visibility-viewer';
import { TEST_PROJECT_KIND } from './project.types';

export interface ProjectVisibilityFilter {
  workspaceMemberJoin: SQL | undefined;
  where: SQL | undefined;
}

function notInDisabledPrivateWorkspace(): SQL {
  return notExists(
    db
      .select({ one: sql`1` })
      .from(workspaces)
      .innerJoin(tenantSettings, eq(tenantSettings.tenantId, workspaces.tenantId))
      .where(
        and(
          eq(workspaces.id, projects.workspaceId),
          eq(workspaces.type, 'private'),
          eq(tenantSettings.privateWorkspaceEnabled, false)
        )
      )
  );
}

export async function loadVisibilityViewer(tenantId: string, userId: string): Promise<VisibilityViewer> {
  const [row] = await db.select({ groups: users.groups }).from(users).where(eq(users.id, userId)).limit(1);
  return visibilityViewerOf(tenantId, { id: userId, groups: row?.groups ?? null });
}

function publicProjectsVisibleTo({ userId, publicLimitedToOwnProjects }: VisibilityViewer): SQL | undefined {
  return publicLimitedToOwnProjects
    ? and(isNull(projects.workspaceId), eq(projects.createdBy, userId))
    : isNull(projects.workspaceId);
}

export function visibleProjectsFilter(viewer: VisibilityViewer): ProjectVisibilityFilter {
  return visibleProjectsFilterOf(viewer.tenantId, viewer.userId, publicProjectsVisibleTo(viewer));
}

function visibleProjectsFilterOf(
  tenantId: string,
  userId: string | AnyPgColumn,
  publicProjects: SQL | undefined
): ProjectVisibilityFilter {
  return {
    workspaceMemberJoin: and(
      eq(workspaceMembers.workspaceId, projects.workspaceId),
      eq(workspaceMembers.userId, userId)
    ),
    where: and(
      eq(projects.tenantId, tenantId),
      isNull(projects.kind),
      or(publicProjects, sql`${workspaceMembers.workspaceId} is not null`),
      notInDisabledPrivateWorkspace()
    ),
  };
}

export async function countOfOthersWhoSee(tenantId: string, projectId: string, except: string): Promise<number> {
  const visible = visibleProjectsFilterOf(tenantId, userTenants.userId, isNull(projects.workspaceId));
  const [project] = await db
    .select({ workspaceId: projects.workspaceId, createdBy: projects.createdBy })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) return 0;
  const others = await db
    .select({ id: userTenants.userId, groups: users.groups })
    .from(userTenants)
    .innerJoin(users, eq(users.id, userTenants.userId))
    .where(
      and(
        eq(userTenants.tenantId, tenantId),
        ne(userTenants.userId, except),
        exists(
          db
            .select({ one: sql`1` })
            .from(projects)
            .leftJoin(workspaceMembers, visible.workspaceMemberJoin)
            .where(and(visible.where, eq(projects.id, projectId)))
        )
      )
    );
  const isPublic = project.workspaceId === null;
  return others.filter(
    (other) =>
      !isPublic ||
      project.createdBy === other.id ||
      !visibilityViewerOf(tenantId, other).publicLimitedToOwnProjects
  ).length;
}

function governingChatId(): SQL {
  return sql`case when ${projects.kind} = ${TEST_PROJECT_KIND} then ${projects.createdByProjectId} else ${projects.id} end`;
}

function governingChatSubjectVisibleTo(tenantId: string, userId: string): SQL | undefined {
  const visible = { includeDisabled: true };
  const agentSubject = exists(
    db
      .select({ one: sql`1` })
      .from(agents)
      .where(and(eq(agents.builderChatId, governingChatId()), visibleAgentsWhere(tenantId, userId, visible)))
  );
  const skillSubject = exists(
    db
      .select({ one: sql`1` })
      .from(skills)
      .where(and(eq(skills.builderChatId, governingChatId()), visibleSkillsWhere(tenantId, userId, visible)))
  );
  return or(agentSubject, skillSubject);
}

function governedByExternalService(): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(externalServices)
      .where(eq(externalServices.builderChatId, governingChatId()))
  );
}

export async function governedByExternalServiceAmong(projectIds: readonly string[]): Promise<Set<string>> {
  if (projectIds.length === 0) return new Set();
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(inArray(projects.id, [...projectIds]), isNotNull(projects.kind), governedByExternalService()));
  return new Set(rows.map((row) => row.id));
}

export function reachableHiddenProjectsWhere(viewer: VisibilityViewer): SQL | undefined {
  const { tenantId, userId } = viewer;
  const byCreatorOrSubject = or(eq(projects.createdBy, userId), governingChatSubjectVisibleTo(tenantId, userId));
  return and(
    eq(projects.tenantId, tenantId),
    isNotNull(projects.kind),
    viewer.managesTenantExternalServices
      ? or(governedByExternalService(), byCreatorOrSubject)
      : and(not(governedByExternalService()), byCreatorOrSubject)
  );
}

export function accessibleProjectsFilter(viewer: VisibilityViewer): ProjectVisibilityFilter {
  const visible = visibleProjectsFilter(viewer);
  return {
    workspaceMemberJoin: visible.workspaceMemberJoin,
    where: or(visible.where, reachableHiddenProjectsWhere(viewer)),
  };
}

/** The one answer to "may this user reach this kind-stamped Project?", asked wherever a row is held. */
export async function isHiddenProjectReachable(viewer: VisibilityViewer, projectId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), reachableHiddenProjectsWhere(viewer)))
    .limit(1);

  return row !== undefined;
}

export async function isProjectAccessible(viewer: VisibilityViewer, projectId: string): Promise<boolean> {
  const accessible = accessibleProjectsFilter(viewer);
  const [row] = await db
    .select({ id: projects.id })
    .from(projects)
    .leftJoin(workspaceMembers, accessible.workspaceMemberJoin)
    .where(and(accessible.where, eq(projects.id, projectId)))
    .limit(1);

  return row !== undefined;
}
