import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../../db';
import {
  linkedAccounts,
  modelProviderAvailability,
  modelProviderAvailabilityTenants,
  modelProviders,
  projectVirtualKeys,
  projects,
  tenants,
} from '../../db/schema';
import { catalogModelIdsOf } from '../agent/agent-models';
import { BifrostService } from '../bifrost/bifrost.service';
import { retryBifrostWrite } from '../bifrost/bifrost-retries';
import type { BifrostProviderKeySummary } from '../bifrost/bifrost.types';
import { lockPlatformModelProvidersShared, lockTenantModelProviders, type DbExecutor } from '../common/locks';
import type { TenantContext } from '../tenant/tenant.decorator';
import {
  agentsAffected,
  agentsUsingFormat,
  projectAgentModels,
  projectsWithOwnChatSwitches,
  type AffectedProject,
} from './affected-agents';
import { losesAgentModel, modelRefOf, narrowedTo, reachableRows, servedModelRefs } from './agent-reach';
import { BASE_FORMATS, BASE_FORMAT_IDS, isBaseFormatId, type BaseFormatId } from './base-formats';
import { kindOf, servedModelsOf } from './bifrost-provider-shape';
import { deploymentsOf, endpointOf, keyModelsOf } from './key-model-formats';
import {
  BIFROST_UNREACHABLE_MESSAGE,
  APP_WEIGHT_RULE_MESSAGE,
  MAX_WEIGHT,
  MIN_WEIGHT,
  WEIGHT_RULE_MESSAGE,
  type AvailabilityMode,
  type CreatedTenantModelProviderView,
  type ModelProviderStatus,
  type ModelProviderSwitch,
  type ProjectsOffView,
  type TenantModelProviderView,
  type TenantModelProvidersView,
} from './model-provider.types';
import {
  isOnForOrganization,
  projectProviderConfigs,
  switchedOnFor,
  type OrganizationProjection,
  type ProjectKeyType,
} from './project-provider-configs';
import { projectSwitchesFor, projectSwitchesOf } from './project-switches';
import { organizationProjects, PROJECT_KEY_TYPES, projectsOff } from './projects-off';
import { displayKeyOf, displayKeyOfRow, displayNameOf } from './provider-display-names';
import {
  connectionKeyOf,
  identityKeyOf,
  nameOfRow,
  providersReadForKeys,
  rowFormatOf,
  rowStatusOf,
  servedSubsetOf,
  servingOf,
  type BifrostProvidersByName,
  type EffectiveRow,
  type KeysByProvider,
  type LinkedAccountSignIn,
  type ProviderRowIdentity,
  type ProviderSwitch,
} from './provider-rows';

const KEY_WRITES_IN_FLIGHT = 8;
const ROW_ID = sql.raw('"model_providers"."id"');
const ROW_BIFROST_PROVIDER = sql.raw('"model_providers"."bifrost_provider"');
const ROW_BIFROST_KEY = sql.raw('"model_providers"."bifrost_key"');
const ROW_BASE_FORMAT = sql.raw('"model_providers"."base_format"');
const ROW_NAME = sql.raw('coalesce("model_providers"."bifrost_key", "model_providers"."bifrost_provider")');

export const AZURE_PROVIDER = 'azure';

export interface ProjectKeyScope {
  projectId: string;
}

interface ProjectKey {
  projectId: string;
  bifrostKeyId: string;
  keyType: ProjectKeyType;
  hidden: boolean;
}

function catalogModelRefsOf(format: BaseFormatId): string[] {
  return catalogModelIdsOf(BASE_FORMATS[format].modelCatalogKey).map((model) => modelRefOf(format, model));
}

function isWeight(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= MIN_WEIGHT && (value as number) <= MAX_WEIGHT;
}

function parseWeight(value: unknown): number {
  if (!isWeight(value)) throw new BadRequestException(`A weight is a whole number from ${MIN_WEIGHT} to ${MAX_WEIGHT}`);
  return value;
}

const SWITCHES = ['chatEnabled', 'backendEnabled'] as const;
const WEIGHTS = ['chatWeight', 'backendWeight'] as const;

function parseChange(entry: Partial<ModelProviderSwitch>): Partial<ProviderSwitch> {
  const change: Partial<ProviderSwitch> = {};
  for (const field of SWITCHES) {
    const value = entry[field];
    if (value === undefined) continue;
    if (typeof value !== 'boolean') throw new BadRequestException(`${field} must be true or false`);
    change[field] = value;
  }
  for (const field of WEIGHTS) {
    if (entry[field] !== undefined) change[field] = parseWeight(entry[field]);
  }
  return change;
}

function violatesWeightRule(rows: { enabled: boolean; weight: number }[]): boolean {
  const enabled = rows.filter((row) => row.enabled);
  return enabled.length > 0 && enabled.every((row) => row.weight === 0);
}

function parseSwitches(input: unknown): { name: string; changes: Partial<ProviderSwitch> }[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new BadRequestException('providers must be a non-empty list');
  }
  const seen = new Set<string>();
  return input.map((entry: Partial<ModelProviderSwitch> | null) => {
    if (typeof entry?.name !== 'string') throw new BadRequestException('Each provider needs a name');
    if (seen.has(entry.name)) throw new BadRequestException(`${entry.name} is listed twice`);
    seen.add(entry.name);
    return { name: entry.name, changes: parseChange(entry) };
  });
}

function sameSwitch(a: ProviderSwitch, b: ProviderSwitch): boolean {
  return (
    a.chatEnabled === b.chatEnabled &&
    a.chatWeight === b.chatWeight &&
    a.backendEnabled === b.backendEnabled &&
    a.backendWeight === b.backendWeight
  );
}

function switchOf(row: ProviderSwitch): ProviderSwitch {
  return {
    chatEnabled: row.chatEnabled,
    chatWeight: row.chatWeight,
    backendEnabled: row.backendEnabled,
    backendWeight: row.backendWeight,
  };
}

export interface Availability {
  modes: Map<string, AvailabilityMode>;
  listed: Map<string, Set<string>>;
}

export function isAvailable(availability: Availability, name: string, tenantId: string): boolean {
  const chosen = availability.modes.get(name) === 'chosen';
  return chosen === (availability.listed.get(name)?.has(tenantId) ?? false);
}

@Injectable()
export class ModelProvidersService {
  private readonly logger = new Logger(ModelProvidersService.name);
  private readonly linkedAccountProxyUrl: string;

  constructor(
    private readonly bifrostService: BifrostService,
    configService: ConfigService
  ) {
    this.linkedAccountProxyUrl = configService.getOrThrow<string>('linkedAccountProxyUrl');
  }

  async lockAndRewriteTenantKeys(tenantId: string, scope?: ProjectKeyScope): Promise<void> {
    if (!this.bifrostService.isEnabled()) return;

    await db.transaction(async (tx) => {
      await lockTenantModelProviders(tx, tenantId);
      await this.writeTenantKeys(tx, tenantId, scope);
    });
  }

  async listTenantProviders(tenant: TenantContext): Promise<TenantModelProvidersView> {
    const providers = await this.bifrostProvidersOrNull();
    const [rows, platformNames, organization] = await Promise.all([
      this.effectiveRows(db, tenant.tenantId),
      this.platformProviderNames(),
      organizationProjects(db, tenant.tenantId),
    ]);
    const keys = await this.keysOrEmpty(providersReadForKeys(rows, providers));
    return {
      bifrostReachable: providers !== null,
      baseFormats: BASE_FORMAT_IDS,
      catalogModels: Object.fromEntries(
        BASE_FORMAT_IDS.map((format) => [format, servedModelsOf(BASE_FORMATS[format])])
      ) as Record<BaseFormatId, string[]>,
      providers: rows.map((row): TenantModelProviderView => {
        const provider = providers?.get(row.bifrostProvider);
        const view: TenantModelProviderView = {
          name: displayNameOf(tenant, nameOfRow(row), platformNames),
          baseFormat: rowFormatOf(row, providers),
          ...switchOf(row),
          status: this.statusOfRow(row, providers, keys),
          offInProjects: {
            chat: projectsOff(organization, row, 'chat').length,
            backend: projectsOff(organization, row, 'backend').length,
          },
        };
        const servedModels = servedSubsetOf(row, servingOf(row, providers, keys), providers);
        if (servedModels) view.servedModels = servedModels;
        if (!platformNames.has(nameOfRow(row))) {
          if (row.bifrostKey) {
            view.kind = 'azure-foundry';
            const connectionKey = connectionKeyOf(row, keys);
            const endpoint = endpointOf(connectionKey);
            if (endpoint) view.baseUrl = endpoint;
            if (connectionKey) {
              view.connection = { models: keyModelsOf([connectionKey]), deployments: deploymentsOf(connectionKey) };
            }
          } else {
            view.kind = row.ownsLinkedAccount ? 'linked-account' : kindOf(provider, this.linkedAccountProxyUrl);
            if (view.kind === 'compatible-endpoint' && provider?.baseUrl) view.baseUrl = provider.baseUrl;
          }
        }
        return view;
      }),
    };
  }

  async listProjectsOff(
    tenant: TenantContext,
    name: string,
    keyType: ProjectKeyType,
    baseFormat: BaseFormatId | null
  ): Promise<ProjectsOffView> {
    const providers = await this.bifrostProvidersOrNull();
    const [rows, platformNames, organization] = await Promise.all([
      this.effectiveRows(db, tenant.tenantId),
      this.platformProviderNames(),
      organizationProjects(db, tenant.tenantId),
    ]);
    const wanted = displayKeyOf(name, baseFormat);
    const row = rows.find((candidate) => displayKeyOfRow(tenant, candidate, platformNames, providers) === wanted);
    if (!row) throw new NotFoundException(`${name} is not a model provider of this organization`);
    return { projects: projectsOff(organization, row, keyType) };
  }

  async listTenantProvidersAfterCreating(
    tenant: TenantContext,
    bifrostName: string
  ): Promise<CreatedTenantModelProviderView> {
    const view = await this.listTenantProviders(tenant);
    const [rows, organization] = await Promise.all([
      this.effectiveRows(db, tenant.tenantId),
      organizationProjects(db, tenant.tenantId),
    ]);
    const created = rows.filter((row) => nameOfRow(row) === bifrostName);
    const startsOffIn = organization.flatMap(({ project, switchedOn }) => {
      const sides = PROJECT_KEY_TYPES.filter((keyType) =>
        created.some((row) => isOnForOrganization(row, keyType) && !switchedOn[keyType](row))
      );
      return sides.length > 0 ? [{ ...project, sides }] : [];
    });
    return { ...view, startsOffIn };
  }

  async saveBaseFormat(
    tenant: TenantContext,
    format: string,
    input: unknown,
    acknowledgeAffectedAgents = false
  ): Promise<TenantModelProvidersView> {
    if (!isBaseFormatId(format)) throw new BadRequestException(`Unknown Base format: ${format}`);
    const switches = parseSwitches(input);
    const providers = await this.bifrostProvidersOrNull();
    if (!providers) throw new ServiceUnavailableException(BIFROST_UNREACHABLE_MESSAGE);
    const platformNames = await this.platformProviderNames();

    await db.transaction(async (tx) => {
      await lockPlatformModelProvidersShared(tx);
      await lockTenantModelProviders(tx, tenant.tenantId);
      const rows = await this.effectiveRows(tx, tenant.tenantId);
      const formatRows = rows.filter((row) => rowFormatOf(row, providers) === format);
      const rowByName = new Map(formatRows.map((row) => [displayNameOf(tenant, nameOfRow(row), platformNames), row]));

      const changed = switches.map((change): EffectiveRow => {
        const row = rowByName.get(change.name);
        if (!row)
          throw new BadRequestException(`${change.name} is not a ${format} model provider of this organization`);
        return { ...row, ...change.changes };
      });
      const changedById = new Map(changed.map((row) => [row.id, row]));
      const rowsAfter = formatRows.map((row) => changedById.get(row.id) ?? row);
      if (violatesWeightRule(rowsAfter.map((row) => ({ enabled: row.chatEnabled, weight: row.chatWeight })))) {
        throw new BadRequestException(WEIGHT_RULE_MESSAGE);
      }
      if (violatesWeightRule(rowsAfter.map((row) => ({ enabled: row.backendEnabled, weight: row.backendWeight })))) {
        throw new BadRequestException(APP_WEIGHT_RULE_MESSAGE);
      }
      if (!acknowledgeAffectedAgents) {
        const keys = await this.keys(providersReadForKeys(rows, providers));
        const affectedAgents =
          reachableRows(this.projectionOf(rowsAfter, providers, keys)).length === 0
            ? await agentsUsingFormat(tx, tenant.tenantId, format)
            : [];
        const affectedProjects = await this.projectsLosingAgentModel(
          tx,
          tenant.tenantId,
          this.projectionOf(rows, providers, keys),
          this.projectionOf(
            rows.map((row) => changedById.get(row.id) ?? row),
            providers,
            keys
          )
        );
        if (affectedAgents.length > 0 || affectedProjects.length > 0) {
          throw agentsAffected(format, affectedAgents, affectedProjects);
        }
      }

      const platformDefaults = await this.platformDefaults(tx);
      for (const row of changed) {
        const platformDefault = platformDefaults.get(identityKeyOf(row));
        if (platformDefault) {
          await this.writePlatformOverride(tx, tenant.tenantId, row, switchOf(row), platformDefault);
          continue;
        }
        await tx.update(modelProviders).set(switchOf(row)).where(eq(modelProviders.id, row.id));
      }
      await this.writeTenantKeys(tx, tenant.tenantId, undefined, providers);
    });

    return this.listTenantProviders(tenant);
  }

  statusOfRow(row: EffectiveRow, providers: BifrostProvidersByName | null, keys: KeysByProvider): ModelProviderStatus {
    return rowStatusOf(row, providers, keys, this.linkedAccountProxyUrl, row);
  }

  projectionOf(rows: EffectiveRow[], providers: BifrostProvidersByName, keys: KeysByProvider): OrganizationProjection {
    return { rows, providers, keys, linkedAccountProxyUrl: this.linkedAccountProxyUrl };
  }

  private async projectsLosingAgentModel(
    executor: DbExecutor,
    tenantId: string,
    before: OrganizationProjection,
    after: OrganizationProjection
  ): Promise<AffectedProject[]> {
    const candidates = await projectsWithOwnChatSwitches(executor, tenantId);
    const projectIds = candidates.map((project) => project.id);
    const switchesOf = await projectSwitchesOf(executor, projectIds);
    const agentModels = await projectAgentModels(executor, projectIds);
    return candidates.filter((project) => {
      const agentModel = agentModels.get(project.id);
      if (!agentModel) return false;
      const switchedOn = switchedOnFor(switchesOf(project.id).chat);
      return losesAgentModel(agentModel, narrowedTo(before, switchedOn), narrowedTo(after, switchedOn));
    });
  }

  async availability(executor: DbExecutor = db): Promise<Availability> {
    const [modeRows, listedRows] = await Promise.all([
      executor.select().from(modelProviderAvailability),
      executor.select().from(modelProviderAvailabilityTenants),
    ]);
    const listed = new Map<string, Set<string>>();
    for (const row of listedRows) listed.set(row.name, (listed.get(row.name) ?? new Set()).add(row.tenantId));
    return { modes: new Map(modeRows.map((row) => [row.name, row.mode])), listed };
  }

  async setAvailableTo(tenantId: string, name: string, available: boolean): Promise<void> {
    const providers = await this.bifrostProvidersOrNull();
    if (!providers) throw new ServiceUnavailableException(BIFROST_UNREACHABLE_MESSAGE);

    try {
      await this.writeAvailability(tenantId, name, available, providers);
    } catch (err) {
      await this.restoreTenantKeys([tenantId]);
      throw err;
    }
  }

  private async writeAvailability(
    tenantId: string,
    name: string,
    available: boolean,
    providers: BifrostProvidersByName
  ): Promise<void> {
    await db.transaction(async (tx) => {
      await lockPlatformModelProvidersShared(tx);
      await lockTenantModelProviders(tx, tenantId);
      const [mode] = await tx
        .select({ mode: modelProviderAvailability.mode })
        .from(modelProviderAvailability)
        .where(eq(modelProviderAvailability.name, name));
      const listed = (mode?.mode === 'chosen') === available;
      if (listed) {
        await tx.insert(modelProviderAvailabilityTenants).values({ name, tenantId }).onConflictDoNothing();
      } else {
        await tx
          .delete(modelProviderAvailabilityTenants)
          .where(
            and(
              eq(modelProviderAvailabilityTenants.name, name),
              eq(modelProviderAvailabilityTenants.tenantId, tenantId)
            )
          );
      }
      await this.writeTenantKeys(tx, tenantId, undefined, providers);
    });
  }

  async setAvailabilityMode(executor: DbExecutor, name: string, mode: AvailabilityMode): Promise<void> {
    const availability = await this.availability(executor);
    if ((availability.modes.get(name) ?? 'every') === mode) return;
    const everyTenant = await executor.select({ id: tenants.id }).from(tenants);
    const availableTo = everyTenant.filter((tenant) => isAvailable(availability, name, tenant.id));
    const nowListed =
      mode === 'chosen'
        ? availableTo
        : everyTenant.filter((tenant) => !availableTo.some((available) => available.id === tenant.id));
    await executor.delete(modelProviderAvailabilityTenants).where(eq(modelProviderAvailabilityTenants.name, name));
    if (nowListed.length > 0) {
      await executor
        .insert(modelProviderAvailabilityTenants)
        .values(nowListed.map((tenant) => ({ name, tenantId: tenant.id })));
    }
    if (mode === 'every') {
      await executor.delete(modelProviderAvailability).where(eq(modelProviderAvailability.name, name));
    } else {
      await executor
        .insert(modelProviderAvailability)
        .values({ name, mode })
        .onConflictDoUpdate({ target: modelProviderAvailability.name, set: { mode } });
    }
  }

  async setInitialAvailability(executor: DbExecutor, name: string, chosenTenantIds: string[] | null): Promise<void> {
    if (!chosenTenantIds) return;
    await executor.insert(modelProviderAvailability).values({ name, mode: 'chosen' });
    if (chosenTenantIds.length > 0) {
      await executor
        .insert(modelProviderAvailabilityTenants)
        .values(chosenTenantIds.map((tenantId) => ({ name, tenantId })));
    }
  }

  async forgetAvailability(executor: DbExecutor, name: string): Promise<void> {
    await executor.delete(modelProviderAvailabilityTenants).where(eq(modelProviderAvailabilityTenants.name, name));
    await executor.delete(modelProviderAvailability).where(eq(modelProviderAvailability.name, name));
  }

  async rewriteKeysOfTenantsUsing(tx: DbExecutor, name: string): Promise<void> {
    for (const tenantId of await this.tenantIdsUsing(tx, name)) {
      await lockTenantModelProviders(tx, tenantId);
      await this.writeTenantKeys(tx, tenantId);
    }
  }

  async lockAndRewriteKeysOfTenantsUsing(name: string): Promise<void> {
    for (const tenantId of await this.tenantIdsUsing(db, name)) {
      await this.lockAndRewriteTenantKeys(tenantId);
    }
  }

  async tenantIdsUsing(executor: DbExecutor, name: string): Promise<string[]> {
    if ((await this.platformProviderNames(executor)).has(name)) {
      const everyTenant = await executor.select({ id: tenants.id }).from(tenants).orderBy(asc(tenants.id));
      return everyTenant.map((tenant) => tenant.id);
    }
    const rows = await executor
      .selectDistinct({ tenantId: modelProviders.tenantId })
      .from(modelProviders)
      .where(sql`${ROW_NAME} = ${name} and ${modelProviders.tenantId} is not null`)
      .orderBy(asc(modelProviders.tenantId));
    return rows.flatMap((row) => (row.tenantId ? [row.tenantId] : []));
  }

  async reachableModels(tenantId: string, projectId?: string): Promise<string[]> {
    const catalogRefs = BASE_FORMAT_IDS.flatMap(catalogModelRefsOf);
    const providers = await this.bifrostProvidersOrNull();
    if (!providers) return catalogRefs;
    const organizationRows = await this.effectiveRows(db, tenantId);
    const rows = projectId
      ? organizationRows.filter(switchedOnFor((await projectSwitchesFor(db, projectId)).chat))
      : organizationRows;
    const keys = await this.keysOrNull(providersReadForKeys(rows, providers));
    if (!keys) return catalogRefs;
    const served = servedModelRefs(this.projectionOf(rows, providers, keys));
    return catalogRefs.filter((ref) => served.has(ref));
  }

  async isProviderReachable(tenantId: string, bifrostProvider: string): Promise<boolean> {
    const providers = await this.bifrostProvidersOrNull();
    const rows = (await this.effectiveRows(db, tenantId)).filter(
      (row) => row.bifrostProvider === bifrostProvider && !row.bifrostKey
    );
    return providers
      ? reachableRows(this.projectionOf(rows, providers, new Map())).length > 0
      : rows.some((row) => row.chatEnabled);
  }

  async rewriteEveryTenantsKeys(): Promise<string[]> {
    const everyTenant = await db.select({ id: tenants.id }).from(tenants).orderBy(asc(tenants.id));
    const failed: string[] = [];
    for (const { id } of everyTenant) {
      try {
        await this.lockAndRewriteTenantKeys(id);
      } catch (err) {
        this.logger.error(`Keys of tenant ${id} were not rewritten: ${(err as Error).message}`);
        failed.push(id);
      }
    }
    return failed;
  }

  async pinEveryTenantsAzureEntries(): Promise<void> {
    const failed = await this.rewriteEveryTenantsKeys();
    if (failed.length > 0) {
      throw new ServiceUnavailableException(
        `The model gateway keys of ${failed.length} organizations couldn't be updated first, so the Azure connection wasn't added. Try again.`
      );
    }
  }

  async restoreTenantKeys(tenantIds: string[]): Promise<void> {
    for (const tenantId of tenantIds) {
      try {
        await this.lockAndRewriteTenantKeys(tenantId);
      } catch (err) {
        this.logger.error(`Keys of tenant ${tenantId} were not restored: ${(err as Error).message}`);
      }
    }
  }

  async writeProjectKeys(tenantId: string, projectId: string): Promise<boolean> {
    return retryBifrostWrite(this.logger, `Project key write (project=${projectId})`, () =>
      this.lockAndRewriteTenantKeys(tenantId, { projectId })
    );
  }

  async writeTenantKeys(
    tx: DbExecutor,
    tenantId: string,
    scope?: ProjectKeyScope,
    providers?: BifrostProvidersByName
  ): Promise<void> {
    const projection = await this.organizationProjection(tx, tenantId, providers);
    const keys = await this.projectKeys(tx, tenantId, scope);
    const switchesOf = await projectSwitchesOf(tx, [
      ...new Set(keys.filter((key) => !key.hidden).map((key) => key.projectId)),
    ]);
    const writes = this.keysByProject(keys).flatMap((projectKeys) => {
      const configs = projectProviderConfigs(projection, switchesOf(projectKeys[0].projectId));
      return projectKeys.map((key) => ({ bifrostKeyId: key.bifrostKeyId, configs: configs[key.keyType] }));
    });
    for (let start = 0; start < writes.length; start += KEY_WRITES_IN_FLIGHT) {
      await Promise.all(
        writes
          .slice(start, start + KEY_WRITES_IN_FLIGHT)
          .map((write) => this.bifrostService.setVirtualKeyProviderConfigs(write.bifrostKeyId, write.configs))
      );
    }
  }

  private keysByProject(keys: ProjectKey[]): ProjectKey[][] {
    const byProject = new Map<string, ProjectKey[]>();
    for (const key of keys) byProject.set(key.projectId, [...(byProject.get(key.projectId) ?? []), key]);
    return [...byProject.values()];
  }

  private async organizationProjection(
    tx: DbExecutor,
    tenantId: string,
    providers?: BifrostProvidersByName
  ): Promise<OrganizationProjection> {
    const rows = (await this.effectiveRows(tx, tenantId)).filter((row) => row.chatEnabled || row.backendEnabled);
    const projection = { rows, linkedAccountProxyUrl: this.linkedAccountProxyUrl };
    if (rows.length === 0) return { ...projection, providers: new Map(), keys: new Map() };

    const inBifrost = providers ?? (await this.bifrostProviders());
    return { ...projection, providers: inBifrost, keys: await this.keys(providersReadForKeys(rows, inBifrost)) };
  }

  async keys(names: string[]): Promise<KeysByProvider> {
    const entries = await Promise.all(
      names.map(
        async (name): Promise<[string, BifrostProviderKeySummary[]]> => [
          name,
          await this.bifrostService.listProviderKeys(name),
        ]
      )
    );
    return new Map(entries);
  }

  async keysOrEmpty(names: string[]): Promise<KeysByProvider> {
    return (await this.keysOrNull(names)) ?? new Map();
  }

  async keysOrNull(names: string[]): Promise<KeysByProvider | null> {
    if (names.length === 0 || !this.bifrostService.isEnabled()) return new Map();
    try {
      return await this.keys(names);
    } catch (err) {
      this.logger.warn(`The model gateway's provider keys could not be read: ${(err as Error).message}`);
      return null;
    }
  }

  effectiveRows(executor: DbExecutor, tenantId: string): Promise<EffectiveRow[]> {
    return executor
      .select({
        id: modelProviders.id,
        bifrostProvider: modelProviders.bifrostProvider,
        bifrostKey: modelProviders.bifrostKey,
        baseFormat: modelProviders.baseFormat,
        chatEnabled: modelProviders.chatEnabled,
        chatWeight: modelProviders.chatWeight,
        backendEnabled: modelProviders.backendEnabled,
        backendWeight: modelProviders.backendWeight,
        linkedAccountConnected: sql<boolean>`exists (
          select 1 from ${linkedAccounts} account
          join model_providers owner on owner.id = account.model_provider_id
          where owner.bifrost_provider = ${ROW_BIFROST_PROVIDER}
            and (owner.tenant_id is null or owner.id = ${ROW_ID})
            and account.credential is not null
        )`,
        linkedAccountNeedsSignIn: sql<boolean>`exists (
          select 1 from ${linkedAccounts} account
          join model_providers owner on owner.id = account.model_provider_id
          where owner.bifrost_provider = ${ROW_BIFROST_PROVIDER}
            and (owner.tenant_id is null or owner.id = ${ROW_ID})
            and account.credential is null
            and account.status_reason is not null
        )`,
        ownsLinkedAccount: sql<boolean>`exists (
          select 1 from ${linkedAccounts} account where account.model_provider_id = ${ROW_ID}
        )`,
      })
      .from(modelProviders)
      .where(
        sql`(${modelProviders.tenantId} = ${tenantId} or (${modelProviders.tenantId} is null and not exists (
          select 1 from model_providers override
          where override.tenant_id = ${tenantId} and override.bifrost_provider = ${ROW_BIFROST_PROVIDER}
            and override.bifrost_key is not distinct from ${ROW_BIFROST_KEY}
            and override.base_format is not distinct from ${ROW_BASE_FORMAT}
        ))) and (coalesce((
          select availability.mode from ${modelProviderAvailability} availability where availability.name = ${ROW_NAME}
        ), 'every') = 'chosen') = exists (
          select 1 from ${modelProviderAvailabilityTenants} listed
          where listed.name = ${ROW_NAME} and listed.tenant_id = ${tenantId}
        )`
      )
      .orderBy(asc(modelProviders.bifrostProvider), asc(modelProviders.bifrostKey), asc(modelProviders.baseFormat));
  }

  private async writePlatformOverride(
    tx: DbExecutor,
    tenantId: string,
    row: ProviderRowIdentity,
    choice: ProviderSwitch,
    platformDefault: ProviderSwitch
  ): Promise<void> {
    const { bifrostProvider, bifrostKey, baseFormat } = row;
    if (sameSwitch(choice, platformDefault)) {
      await tx
        .delete(modelProviders)
        .where(
          and(
            eq(modelProviders.tenantId, tenantId),
            eq(modelProviders.bifrostProvider, bifrostProvider),
            bifrostKey ? eq(modelProviders.bifrostKey, bifrostKey) : isNull(modelProviders.bifrostKey),
            baseFormat ? eq(modelProviders.baseFormat, baseFormat) : isNull(modelProviders.baseFormat)
          )
        );
      return;
    }
    await tx
      .insert(modelProviders)
      .values({ tenantId, bifrostProvider, bifrostKey, baseFormat, ...choice })
      .onConflictDoUpdate({
        target: [
          modelProviders.tenantId,
          modelProviders.bifrostProvider,
          modelProviders.bifrostKey,
          modelProviders.baseFormat,
        ],
        set: choice,
      });
  }

  private async platformDefaults(executor: DbExecutor): Promise<Map<string, ProviderSwitch>> {
    const rows = await executor
      .select({
        bifrostProvider: modelProviders.bifrostProvider,
        bifrostKey: modelProviders.bifrostKey,
        baseFormat: modelProviders.baseFormat,
        chatEnabled: modelProviders.chatEnabled,
        chatWeight: modelProviders.chatWeight,
        backendEnabled: modelProviders.backendEnabled,
        backendWeight: modelProviders.backendWeight,
      })
      .from(modelProviders)
      .where(isNull(modelProviders.tenantId));
    return new Map(
      rows.map(({ bifrostProvider, bifrostKey, baseFormat, ...choice }) => [
        identityKeyOf({ bifrostProvider, bifrostKey, baseFormat }),
        choice,
      ])
    );
  }

  async platformLinkedAccountSignIns(): Promise<Map<string, LinkedAccountSignIn>> {
    const rows = await db
      .select({
        bifrostProvider: modelProviders.bifrostProvider,
        linkedAccountConnected: sql<boolean>`${linkedAccounts.credential} is not null`,
        linkedAccountNeedsSignIn: sql<boolean>`${linkedAccounts.credential} is null and ${linkedAccounts.statusReason} is not null`,
      })
      .from(linkedAccounts)
      .innerJoin(modelProviders, eq(modelProviders.id, linkedAccounts.modelProviderId))
      .where(isNull(modelProviders.tenantId));
    return new Map(rows.map(({ bifrostProvider, ...signIn }) => [bifrostProvider, signIn]));
  }

  async platformProviderNames(executor: DbExecutor = db): Promise<Set<string>> {
    const rows = await executor
      .select({ bifrostProvider: modelProviders.bifrostProvider, bifrostKey: modelProviders.bifrostKey })
      .from(modelProviders)
      .where(isNull(modelProviders.tenantId));
    return new Set(rows.map(nameOfRow));
  }

  private async bifrostProviders(): Promise<BifrostProvidersByName> {
    const providers = await this.bifrostService.listProviders();
    return new Map(providers.map((provider) => [provider.name, provider]));
  }

  async bifrostProvidersOrNull(): Promise<BifrostProvidersByName | null> {
    if (!this.bifrostService.isEnabled()) return null;
    try {
      return await this.bifrostProviders();
    } catch (err) {
      this.logger.warn(`Bifrost's provider list could not be read: ${(err as Error).message}`);
      return null;
    }
  }

  private projectKeys(tx: DbExecutor, tenantId: string, scope?: ProjectKeyScope): Promise<ProjectKey[]> {
    return tx
      .select({
        projectId: projectVirtualKeys.projectId,
        bifrostKeyId: projectVirtualKeys.bifrostKeyId,
        keyType: projectVirtualKeys.keyType,
        hidden: sql<boolean>`${projects.kind} is not null`,
      })
      .from(projectVirtualKeys)
      .innerJoin(projects, eq(projects.id, projectVirtualKeys.projectId))
      .where(
        and(
          eq(projects.tenantId, tenantId),
          eq(projectVirtualKeys.status, 'active'),
          ...(scope ? [eq(projects.id, scope.projectId)] : [])
        )
      );
  }
}
