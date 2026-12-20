import { and, eq, inArray, isNull, notInArray, or, type SQL } from 'drizzle-orm';
import { projectModelProviderSwitches, projectSettings, projects } from '../../db/schema';
import type { DbExecutor } from '../common/locks';
import type { BaseFormatId } from './base-formats';
import { FOLLOWS_ORGANIZATION, type ProjectKeyType, type ProjectSwitches } from './project-provider-configs';
import type { ProviderRowIdentity } from './provider-rows';

export interface ProviderSwitchChoice extends ProviderRowIdentity {
  enabled: boolean;
}

function identityOf(row: ProviderRowIdentity): ProviderRowIdentity {
  return { bifrostProvider: row.bifrostProvider, bifrostKey: row.bifrostKey, baseFormat: row.baseFormat };
}

export function choiceOf(row: ProviderRowIdentity, enabled: boolean): ProviderSwitchChoice {
  return { bifrostProvider: row.bifrostProvider, bifrostKey: row.bifrostKey, baseFormat: row.baseFormat, enabled };
}

function matchesIdentity(row: ProviderRowIdentity) {
  return and(
    eq(projectModelProviderSwitches.bifrostProvider, row.bifrostProvider),
    row.bifrostKey === null
      ? isNull(projectModelProviderSwitches.bifrostKey)
      : eq(projectModelProviderSwitches.bifrostKey, row.bifrostKey),
    row.baseFormat === null
      ? isNull(projectModelProviderSwitches.baseFormat)
      : eq(projectModelProviderSwitches.baseFormat, row.baseFormat)
  );
}

const NEW_PROVIDERS_ON_FIELD = {
  chat: 'chatNewProvidersOn',
  backend: 'backendNewProvidersOn',
} as const satisfies Record<ProjectKeyType, keyof typeof projectSettings.$inferInsert>;

export type SwitchesOfProject = (projectId: string) => ProjectSwitches;

export async function projectSwitchesOf(executor: DbExecutor, projectIds: string[]): Promise<SwitchesOfProject> {
  if (projectIds.length === 0) return () => FOLLOWS_ORGANIZATION;
  const settings = await executor
    .select({
      projectId: projectSettings.projectId,
      chat: projectSettings.chatNewProvidersOn,
      backend: projectSettings.backendNewProvidersOn,
    })
    .from(projectSettings)
    .where(inArray(projectSettings.projectId, projectIds));
  const rows = await executor
    .select()
    .from(projectModelProviderSwitches)
    .where(inArray(projectModelProviderSwitches.projectId, projectIds));
  const switches = new Map(projectIds.map((projectId) => [projectId, structuredClone(FOLLOWS_ORGANIZATION)]));
  for (const setting of settings) {
    const project = switches.get(setting.projectId);
    if (!project) continue;
    project.chat.newProvidersOn = setting.chat;
    project.backend.newProvidersOn = setting.backend;
  }
  for (const row of rows) {
    const side = switches.get(row.projectId)?.[row.keyType];
    if (side && row.enabled !== side.newProvidersOn) side.exceptions.push(identityOf(row));
  }
  return (projectId) => switches.get(projectId) ?? FOLLOWS_ORGANIZATION;
}

export async function projectSwitchesFor(executor: DbExecutor, projectId: string): Promise<ProjectSwitches> {
  return (await projectSwitchesOf(executor, [projectId]))(projectId);
}

async function insertExceptions(
  executor: DbExecutor,
  projectId: string,
  keyType: ProjectKeyType,
  newProvidersOn: boolean,
  choices: ProviderSwitchChoice[]
): Promise<void> {
  const exceptions = choices.filter((choice) => choice.enabled !== newProvidersOn);
  if (exceptions.length === 0) return;
  await executor.insert(projectModelProviderSwitches).values(
    exceptions.map((choice) => ({
      projectId,
      keyType,
      bifrostProvider: choice.bifrostProvider,
      bifrostKey: choice.bifrostKey,
      baseFormat: choice.baseFormat,
      enabled: choice.enabled,
    }))
  );
}

export async function replaceProjectSwitches(
  executor: DbExecutor,
  projectId: string,
  keyType: ProjectKeyType,
  newProvidersOn: boolean,
  choices: ProviderSwitchChoice[]
): Promise<void> {
  if (choices.length === 0) return;
  await executor
    .delete(projectModelProviderSwitches)
    .where(
      and(
        eq(projectModelProviderSwitches.projectId, projectId),
        eq(projectModelProviderSwitches.keyType, keyType),
        or(...choices.map(matchesIdentity))
      )
    );
  await insertExceptions(executor, projectId, keyType, newProvidersOn, choices);
}

export async function changeNewProvidersOn(
  executor: DbExecutor,
  projectId: string,
  keyType: ProjectKeyType,
  newProvidersOn: boolean,
  everyProviderOn: ProviderSwitchChoice[]
): Promise<void> {
  await executor
    .update(projectSettings)
    .set({ [NEW_PROVIDERS_ON_FIELD[keyType]]: newProvidersOn })
    .where(eq(projectSettings.projectId, projectId));
  await replaceProjectSwitches(executor, projectId, keyType, newProvidersOn, everyProviderOn);
}

export async function copyProjectSwitches(executor: DbExecutor, sourceId: string, copyId: string): Promise<void> {
  const [settings] = await executor
    .select({ chat: projectSettings.chatNewProvidersOn, backend: projectSettings.backendNewProvidersOn })
    .from(projectSettings)
    .where(eq(projectSettings.projectId, sourceId));
  if (settings) {
    await executor
      .update(projectSettings)
      .set({ chatNewProvidersOn: settings.chat, backendNewProvidersOn: settings.backend })
      .where(eq(projectSettings.projectId, copyId));
  }
  const rows = await executor
    .select()
    .from(projectModelProviderSwitches)
    .where(eq(projectModelProviderSwitches.projectId, sourceId));
  if (rows.length === 0) return;
  await executor.insert(projectModelProviderSwitches).values(
    rows.map((row) => ({
      projectId: copyId,
      keyType: row.keyType,
      bifrostProvider: row.bifrostProvider,
      bifrostKey: row.bifrostKey,
      baseFormat: row.baseFormat,
      enabled: row.enabled,
    }))
  );
}

function namedProvider(name: string): SQL | undefined {
  return or(
    eq(projectModelProviderSwitches.bifrostKey, name),
    and(isNull(projectModelProviderSwitches.bifrostKey), eq(projectModelProviderSwitches.bifrostProvider, name))
  );
}

function inProjectsOf(executor: DbExecutor, tenantId: string | null): SQL | undefined {
  if (tenantId === null) return undefined;
  return inArray(
    projectModelProviderSwitches.projectId,
    executor.select({ id: projects.id }).from(projects).where(eq(projects.tenantId, tenantId))
  );
}

export async function deleteSwitchesOfProvider(
  executor: DbExecutor,
  name: string,
  tenantId: string | null
): Promise<void> {
  await executor.delete(projectModelProviderSwitches).where(and(namedProvider(name), inProjectsOf(executor, tenantId)));
}

export async function deleteSwitchesOfAzureFormatsOtherThan(
  executor: DbExecutor,
  bifrostKey: string,
  formats: BaseFormatId[],
  tenantId: string | null
): Promise<void> {
  await executor
    .delete(projectModelProviderSwitches)
    .where(
      and(
        eq(projectModelProviderSwitches.bifrostKey, bifrostKey),
        notInArray(projectModelProviderSwitches.baseFormat, formats),
        inProjectsOf(executor, tenantId)
      )
    );
}
