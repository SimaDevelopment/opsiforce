import { ConflictException } from '@nestjs/common';
import { and, asc, eq, exists, inArray, isNull, like, not, or, sql } from 'drizzle-orm';
import {
  agentProfiles,
  agentSettings,
  agents,
  environments,
  projectModelProviderSwitches,
  projectSettings,
  projects,
} from '../../db/schema';
import { defaultProfileModel, readMergedAgentRegistry } from '../agent/agent-config';
import { baseFormatOfModel, modelCatalogResponse } from '../agent/agent-models';
import { agentDisabledIn } from '../agent/agent-visibility';
import type { DbExecutor } from '../common/locks';
import { BASE_FORMATS, type BaseFormatId } from './base-formats';

export interface AffectedAgent {
  id: string;
  name: string;
  origin: 'custom' | 'built_in';
}

export async function agentsUsingFormat(
  executor: DbExecutor,
  tenantId: string,
  format: BaseFormatId
): Promise<AffectedAgent[]> {
  const [custom, builtIn] = await Promise.all([
    customAgentsUsing(executor, tenantId, format),
    builtInAgentsUsing(executor, tenantId, format),
  ]);
  return [...custom, ...builtIn];
}

async function customAgentsUsing(
  executor: DbExecutor,
  tenantId: string,
  format: BaseFormatId
): Promise<AffectedAgent[]> {
  const name = sql<string>`coalesce(${agents.displayName}, ${agents.name})`;
  const rows = await executor
    .selectDistinct({ id: agents.id, name })
    .from(agents)
    .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
    .where(
      and(
        eq(agents.tenantId, tenantId),
        eq(agents.origin, 'custom'),
        like(agentProfiles.model, `${BASE_FORMATS[format].modelCatalogKey}/%`)
      )
    )
    .orderBy(asc(name));
  return rows.map((row) => ({ id: row.id, name: row.name, origin: 'custom' }));
}

async function builtInAgentsUsing(
  executor: DbExecutor,
  tenantId: string,
  format: BaseFormatId
): Promise<AffectedAgent[]> {
  const registry = readMergedAgentRegistry().agents;
  const slugs = Object.keys(registry).filter((slug) => baseFormatOfModel(registry[slug]?.model ?? '') === format);
  if (slugs.length === 0) return [];
  const rows = await executor
    .select({ id: agents.id, slug: agents.name, displayName: agents.displayName })
    .from(agents)
    .where(
      and(
        isNull(agents.tenantId),
        eq(agents.origin, 'built_in'),
        inArray(agents.name, slugs),
        not(agentDisabledIn(tenantId))
      )
    )
    .orderBy(asc(agents.name));
  return rows.map((row) => ({
    id: row.id,
    name: row.displayName ?? registry[row.slug]?.name ?? row.slug,
    origin: 'built_in',
  }));
}

export interface AffectedProject {
  id: string;
  title: string;
}

export async function projectsWithOwnChatSwitches(executor: DbExecutor, tenantId: string): Promise<AffectedProject[]> {
  const rows = await executor
    .select({ id: projects.id, title: projects.title })
    .from(projects)
    .innerJoin(projectSettings, eq(projectSettings.projectId, projects.id))
    .where(
      and(
        eq(projects.tenantId, tenantId),
        isNull(projects.kind),
        eq(projects.deleting, false),
        or(
          eq(projectSettings.chatNewProvidersOn, false),
          exists(
            executor
              .select({ projectId: projectModelProviderSwitches.projectId })
              .from(projectModelProviderSwitches)
              .where(
                and(
                  eq(projectModelProviderSwitches.projectId, projects.id),
                  eq(projectModelProviderSwitches.keyType, 'chat')
                )
              )
          )
        )
      )
    )
    .orderBy(asc(projects.title), asc(projects.id));
  return rows.map((row) => ({ id: row.id, title: row.title?.trim() || 'Untitled project' }));
}

export function agentsAffected(
  format: BaseFormatId,
  affected: AffectedAgent[],
  affectedProjects: AffectedProject[]
): ConflictException {
  const consequences = [
    ...(affected.length > 0
      ? [`no ${format} model provider would be on, so these Agents' ${format} models would stop working`]
      : []),
    ...(affectedProjects.length > 0 ? ["these Projects' Agents could no longer reach their Agent Model"] : []),
  ].join(', and ');
  return new ConflictException({
    code: 'agents_affected',
    message: `${consequences.charAt(0).toUpperCase()}${consequences.slice(1)}`,
    format,
    agents: affected,
    projects: affectedProjects,
  });
}

export interface ProjectAgentModel {
  id: string;
  name: string;
}

export async function projectAgentModels(
  executor: DbExecutor,
  projectIds: string[]
): Promise<Map<string, ProjectAgentModel>> {
  if (projectIds.length === 0) return new Map();
  const rows = await executor
    .select({ projectId: projects.id, origin: agents.origin, slug: agents.name, model: agentProfiles.model })
    .from(projects)
    .innerJoin(agents, eq(agents.id, projects.agentId))
    .leftJoin(agentSettings, eq(agentSettings.agentId, agents.id))
    .leftJoin(environments, and(eq(environments.tenantId, projects.tenantId), eq(environments.isDefault, true)))
    .leftJoin(
      agentProfiles,
      and(
        eq(agentProfiles.agentId, agents.id),
        eq(agentProfiles.environmentId, sql`coalesce(${agentSettings.defaultEnvironmentId}, ${environments.id})`)
      )
    )
    .where(inArray(projects.id, projectIds));
  const catalog = modelCatalogResponse().flatMap((provider) => provider.models);
  const registry = readMergedAgentRegistry().agents;
  const models = new Map<string, ProjectAgentModel>();
  for (const row of rows) {
    if (models.has(row.projectId)) continue;
    const id = row.origin === 'custom' ? (row.model ?? defaultProfileModel().model) : registry[row.slug]?.model;
    if (!id || !baseFormatOfModel(id)) continue;
    models.set(row.projectId, { id, name: catalog.find((model) => model.id === id)?.name ?? id });
  }
  return models;
}

export function projectAgentAffected(agentModel: ProjectAgentModel | null, dictation: boolean): ConflictException {
  const consequences = [
    ...(agentModel ? [`this Project’s Agent could no longer reach ${agentModel.name}`] : []),
    ...(dictation ? ['dictation would stop working in this Project'] : []),
  ].join(', and ');
  return new ConflictException({
    code: 'project_agent_affected',
    message: `${consequences.charAt(0).toUpperCase()}${consequences.slice(1)}`,
    agentModel,
    dictation,
  });
}
