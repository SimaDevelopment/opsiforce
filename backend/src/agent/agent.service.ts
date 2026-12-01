import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { MissingPermissionException } from '../permission/missing-permission.exception';
import { and, asc, desc, eq, isNull, not, or } from 'drizzle-orm';
import { db } from '../../db';
import { agentSettings, agents, environments, projectEnvironments } from '../../db/schema';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { AgentTemplateStore } from '../agent-template/agent-template.store';
import { lockAgentInactivityCleanup, lockAgentTemplate, type DbExecutor } from '../common/locks';
import type { TemplateSaveResult } from '../agent-template/agent-template.types';
import { CUSTOM_AGENT_PACKAGE } from '../delivery/delivery.types';
import { ProjectPoolService } from '../pool/project-pool.service';
import { isPostgresError, PG_FOREIGN_KEY_VIOLATION } from '../common/postgres-errors';
import { podSettingsFromRequest } from '../pod/pod-class-request';
import { readPresetCatalog } from '../pod/resource-presets';
import type { PodSettings } from '../pod/pod-classes';
import { defaultAgentProjectSettings, settingsForCopy } from './agent-copy-settings';
import {
  readAgentResources,
  validWarmPoolSize,
  writeAgentPodSettings,
  writeTenantAgentPodSettings,
  writeWarmPoolSize,
} from './agent-pod-settings';
import { SkillDeliveryRepository } from '../delivery/skill-delivery.repository';
import { SkillAvailability } from '../store/skill-availability';
import { developmentEnvironmentId } from '../store/agent-profile.repository';
import {
  CATALOG_LIST_FILTERS,
  catalogFilterWhere,
  catalogSearchWhere,
  type CatalogColumns,
  type CatalogListFilter,
} from '../store/catalog-filters';
import { isWithinCallingProject } from '../store/calling-project';
import type { ProjectlessOptionsAnswer } from '../store/service-settings-catalog';
import { notDisableable, outsideCallingProject, visibilityIncoherent } from '../store/store-errors';
import { defaultProfileModel } from './agent-config';
import {
  agentInUse,
  developmentNotDefault,
  lastAgent,
  lastAgentUnpublished,
  notDuplicable,
  notPublishable,
} from './agent-errors';
import { AgentBundleReader } from './agent-bundle.reader';
import { AgentBundleWriter } from './agent-bundle.writer';
import { isChatKind, type ProjectKind } from '../project/project.types';
import {
  patchedInactivityCleanup,
  readAgentInactivityCleanup,
  writeAgentInactivityCleanup,
  writeTenantAgentInactivityCleanup,
  type AgentInactivityCleanup,
  type InactivityCleanup,
} from '../project/inactivity-cleanup';
import { DefaultsService, tenantInactivityCleanup } from '../defaults/defaults.service';
import { assertModelSelection } from './agent-models';
import { AgentProfileService, assertAgentCarriesNoPrivateSkill } from './agent-profile.service';
import { AgentRepository } from './agent.repository';
import type { CreatedAgentsCap } from './created-agents-cap';
import {
  agentDisabledIn,
  assertAgentVisibleToUser,
  BUILDER_AGENT_SLUG,
  builderAgentSlugOf,
  canDisableAgent,
  canDuplicateAgent,
  canEditAgent,
  liveAgentsWhere,
  projectCreatableAgentsWhere,
  tenantStartableAgentsWhere,
  visibleAgentsWhere,
} from './agent-visibility';
import {
  DEFAULT_AGENT_NAME,
  type AgentCaller,
  type AgentDeliveryEnvironment,
  type AgentDeliveryResponse,
  type AgentDetail,
  type AgentDuplicateResult,
  type AgentIdentity,
  type AgentProfileResponse,
  type AgentProfileSkillResponse,
  type AgentResponse,
  type AgentRow,
  type AgentServiceSettingsView,
  type AgentSummary,
  type CreateAgentDto,
  type DuplicateAgentDto,
  type PublishAgentDto,
  type PublishAgentResponse,
  type SetAgentSkillDto,
  type SetAgentVisibilityDto,
  type SetServiceSettingsDto,
  type UpdateAgentDto,
  type UpdateAgentProfileDto,
  type AgentCopyGrants,
  type UpdateAgentInactivityCleanupDto,
  type UpdateAgentPodClassDto,
  type UpdateAgentSettingsDto,
} from './agent.types';

const AGENT_CATALOG_COLUMNS: CatalogColumns = {
  tenantId: agents.tenantId,
  name: agents.name,
  displayName: agents.displayName,
  description: agents.description,
  origin: agents.origin,
  visibility: agents.visibility,
  createdBy: agents.createdBy,
};

function agentBeingClaimed(): ConflictException {
  return new ConflictException({
    code: 'agent_in_use',
    message: 'A Project is being created from this agent right now; try deleting it again in a moment',
  });
}

const DELETE_ATTEMPTS = 3;

@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);

  constructor(
    private readonly repository: AgentRepository,
    private readonly profiles: AgentProfileService,
    private readonly skillDeliveries: SkillDeliveryRepository,
    private readonly templates: AgentTemplateStore,
    private readonly bundleReader: AgentBundleReader,
    private readonly bundles: AgentBundleWriter,
    private readonly configService: ConfigService,
    private readonly pool: ProjectPoolService,
    private readonly skillAvailability: SkillAvailability,
    private readonly defaults: DefaultsService
  ) {}

  async findAll(caller: AgentCaller): Promise<AgentResponse[]> {
    const rows = await this.repository.list(caller.tenantId, liveAgentsWhere(caller.tenantId, caller.userId));
    return rows.map(toResponse);
  }

  async listStore(caller: AgentCaller, rawFilter?: string, query?: string): Promise<AgentSummary[]> {
    const filter = parseFilter(rawFilter);
    if (filter === 'disabled' && !caller.canManageAgents) throw new MissingPermissionException('can_manage_agents');

    const rows = await this.repository.list(
      caller.tenantId,
      and(
        visibleAgentsWhere(caller.tenantId, caller.userId, { includeDisabled: true }),
        catalogFilterWhere(AGENT_CATALOG_COLUMNS, filter, {
          userId: caller.userId,
          disabled: agentDisabledIn(caller.tenantId),
        }),
        catalogSearchWhere(AGENT_CATALOG_COLUMNS, query)
      )
    );
    const ids = rows.map((row) => row.id);
    const [live, profileEnvironments, defaults] = await Promise.all([
      this.repository.liveIds(liveAgentsWhere(caller.tenantId, caller.userId)),
      this.repository.profileEnvironmentIds(ids, caller.tenantId),
      this.repository.defaultEnvironmentIds(ids),
    ]);

    return rows.map((row) =>
      toSummary(
        row,
        caller.userId,
        live.has(row.id),
        profileEnvironments.get(row.id) ?? [],
        defaults.get(row.id) ?? null
      )
    );
  }

  async findOne(caller: AgentCaller, agentId: string): Promise<AgentDetail> {
    const agent = await assertAgentVisibleToUser(caller.tenantId, caller.userId, agentId);
    const live = await this.repository.liveIds(liveAgentsWhere(caller.tenantId, caller.userId));

    const profiles = await this.readProfiles(agent, caller.tenantId);
    const settings = await this.repository.settings(agent.id);
    const resources = await readAgentResources(agent.id, caller.tenantId);
    return {
      ...toSummary(
        agent,
        caller.userId,
        live.has(agent.id),
        profiles.map((profile) => profile.environmentId),
        settings.defaultEnvironmentId
      ),
      settings,
      podSettings: resources.resources,
      podSettingsSource: resources.source,
      inheritedPodSettings: resources.inherited,
      platformChoice: resources.platformChoice,
      profiles,
      shippedSkills:
        agent.origin === 'built_in'
          ? await this.repository.shippedSkills(this.skillAvailability.packageSkillNames(agent.name))
          : [],
      projectCount: await this.repository.projectCount(agent.id, caller.tenantId),
      inactivityCleanup: await this.agentInactivityCleanup(agent.id, caller.tenantId),
    };
  }

  async create(
    caller: AgentCaller,
    dto: CreateAgentDto,
    createdAgentsCap: CreatedAgentsCap | null = null
  ): Promise<AgentDetail> {
    const { displayName } = await this.bundles.availableName(caller.tenantId, dto.displayName ?? '');

    const fallback = defaultProfileModel();
    const model = dto.model?.trim() || fallback.model;
    const variant = dto.variant === undefined ? fallback.variant : dto.variant?.trim() || null;
    assertModelSelection(model, variant);
    if (dto.model?.trim()) await this.profiles.assertModelReachable(caller.tenantId, model);

    const agentId = await this.bundles.write(caller, {
      displayName,
      bundle: {
        identity: { displayName, description: dto.description ?? null },
        profile: { promptBody: '', model, variant },
        skills: [],
        template: null,
        projectSettings: defaultAgentProjectSettings(await readPresetCatalog(caller.tenantId)),
      },
      pins: [],
      createdAgentsCap,
    });
    return this.findOne(caller, agentId);
  }

  async update(caller: AgentCaller, agentId: string, dto: UpdateAgentDto): Promise<AgentDetail> {
    const agent = await this.assertEditable(caller, agentId);

    const patch: Partial<typeof agents.$inferInsert> = {};
    if (dto.displayName !== undefined) {
      const displayName = dto.displayName.trim();
      if (!displayName) throw new BadRequestException({ code: 'bad_request', message: 'displayName is required' });
      patch.displayName = displayName;
    }
    if (dto.description !== undefined) patch.description = dto.description?.trim() || null;

    if (Object.keys(patch).length > 0) {
      await db
        .update(agents)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(agents.id, agent.id));
    }
    return this.findOne(caller, agentId);
  }

  async updateSettings(caller: AgentCaller, agentId: string, dto: UpdateAgentSettingsDto): Promise<AgentDetail> {
    const agent = await this.assertEditable(caller, agentId);

    const patch: Partial<typeof agentSettings.$inferInsert> = {};
    if (dto.defaultEnvironmentId !== undefined) {
      const [environment] = await db
        .select({ id: environments.id, isDevelopment: environments.isDefault })
        .from(environments)
        .where(and(eq(environments.id, dto.defaultEnvironmentId ?? ''), eq(environments.tenantId, caller.tenantId)))
        .limit(1);
      if (!environment) throw new NotFoundException(`Environment ${dto.defaultEnvironmentId} not found`);
      if (environment.isDevelopment) throw developmentNotDefault();
      patch.defaultEnvironmentId = environment.id;
    }
    const warmPoolSize = dto.warmPoolSize === undefined ? undefined : validWarmPoolSize(dto.warmPoolSize);

    if (
      Object.keys(patch).length > 0 &&
      !(await this.repository.writeSettingsUnlessLast(caller.tenantId, agent.id, patch))
    ) {
      throw lastAgentUnpublished(agent.displayName ?? agent.name);
    }
    if (warmPoolSize !== undefined) {
      await db.transaction((tx) => writeWarmPoolSize(tx, caller.tenantId, agent.id, warmPoolSize));
    }
    if (Object.keys(patch).length > 0 || warmPoolSize !== undefined) await this.reconcilePool(agent.id);
    return this.findOne(caller, agentId);
  }

  async updatePodClass(caller: AgentCaller, agentId: string, dto: UpdateAgentPodClassDto): Promise<AgentDetail> {
    const agent = await this.assertProjectSettingsEditable(caller, agentId);
    await this.writeResources(caller, agent, podSettingsFromRequest(dto, await readPresetCatalog(caller.tenantId)));
    return this.findOne(caller, agentId);
  }

  /** A Built-in Agent goes back to the platform's choice here, a Custom Agent to the default preset. */
  async resetPodClass(caller: AgentCaller, agentId: string): Promise<AgentDetail> {
    const agent = await this.assertProjectSettingsEditable(caller, agentId);
    await this.writeResources(caller, agent, null);
    return this.findOne(caller, agentId);
  }

  private async writeResources(caller: AgentCaller, agent: AgentRow, settings: PodSettings | null): Promise<void> {
    if (agent.origin === 'built_in') {
      await writeTenantAgentPodSettings(db, caller.tenantId, agent.id, settings);
      return;
    }
    await writeAgentPodSettings(db, agent.id, settings);
    await this.reconcilePool(agent.id);
  }

  async updateInactivityCleanup(
    caller: AgentCaller,
    agentId: string,
    dto: UpdateAgentInactivityCleanupDto
  ): Promise<AgentDetail> {
    const agent = await this.assertProjectSettingsEditable(caller, agentId);
    const tenantDefault = tenantInactivityCleanup(await this.defaults.getTenantTimeouts(caller.tenantId));
    await db.transaction(async (tx) => {
      await lockAgentInactivityCleanup(tx, agent.id, agent.origin === 'built_in' ? caller.tenantId : null);
      const current = await readAgentInactivityCleanup(agent.id, caller.tenantId, tenantDefault, tx);
      const cleanup = patchedInactivityCleanup(current.cleanup, dto);
      if (cleanup) await this.writeInactivityCleanup(caller, agent, cleanup, tx);
    });
    return this.findOne(caller, agentId);
  }

  async resetInactivityCleanup(caller: AgentCaller, agentId: string): Promise<AgentDetail> {
    const agent = await this.assertProjectSettingsEditable(caller, agentId);
    await db.transaction(async (tx) => {
      await lockAgentInactivityCleanup(tx, agent.id, agent.origin === 'built_in' ? caller.tenantId : null);
      await this.writeInactivityCleanup(caller, agent, null, tx);
    });
    return this.findOne(caller, agentId);
  }

  private async writeInactivityCleanup(
    caller: AgentCaller,
    agent: AgentRow,
    cleanup: InactivityCleanup | null,
    executor: DbExecutor
  ): Promise<void> {
    if (agent.origin === 'built_in') {
      await writeTenantAgentInactivityCleanup(caller.tenantId, agent.id, cleanup, executor);
    } else {
      await writeAgentInactivityCleanup(agent.id, cleanup, executor);
    }
  }

  private async agentInactivityCleanup(agentId: string, tenantId: string): Promise<AgentInactivityCleanup> {
    const tenantDefault = tenantInactivityCleanup(await this.defaults.getTenantTimeouts(tenantId));
    return readAgentInactivityCleanup(agentId, tenantId, tenantDefault);
  }

  private async assertProjectSettingsEditable(caller: AgentCaller, agentId: string): Promise<AgentRow> {
    const agent = await assertAgentVisibleToUser(caller.tenantId, caller.userId, agentId);
    if (agent.origin === 'custom') return this.assertEditable(caller, agentId);
    if (!caller.canManageAgents) throw new MissingPermissionException('can_manage_agents');
    return agent;
  }

  async reconcilePool(agentId: string): Promise<void> {
    await this.pool.reconcileAgent(agentId).catch((err: Error) => {
      this.logger.warn(`Could not reconcile the warm pool of agent ${agentId}: ${err.message}`);
    });
  }

  async setVisibility(caller: AgentCaller, agentId: string, dto: SetAgentVisibilityDto): Promise<AgentDetail> {
    const agent = await this.assertEditable(caller, agentId);
    if (dto.visibility !== 'public') throw visibilityIncoherent("Public agents can't be made private");

    if (agent.visibility !== 'public') {
      const profile = await this.profiles.targetProfile(agent, caller.tenantId);
      assertAgentCarriesNoPrivateSkill(
        { ...agent, visibility: 'public' },
        await this.repository.privateSkillNames(profile.id)
      );
      await db.update(agents).set({ visibility: 'public', updatedAt: new Date() }).where(eq(agents.id, agent.id));
    }
    return this.findOne(caller, agentId);
  }

  async duplicate(
    caller: AgentCaller,
    agentId: string,
    dto: DuplicateAgentDto,
    grants: AgentCopyGrants
  ): Promise<AgentDuplicateResult> {
    const source = await assertAgentVisibleToUser(caller.tenantId, caller.userId, agentId);
    if (!canDuplicateAgent(source)) throw notDuplicable(source.displayName ?? source.name);
    const { displayName } = await this.bundles.availableName(caller.tenantId, dto.displayName ?? '');

    const read = await this.bundleReader.read(source, caller.tenantId);
    const bundle = {
      ...read,
      projectSettings: settingsForCopy(
        { ...read.projectSettings, warmPoolSize: 0 },
        dto,
        await readPresetCatalog(caller.tenantId),
        grants
      ),
    };
    const { pins, notes } = await this.profiles.pinsWithinGrants(caller.tenantId, bundle.skills, grants);
    const copyId = await this.bundles.write(caller, { displayName, bundle, pins });
    if (bundle.projectSettings.warmPoolSize > 0) await this.reconcilePool(copyId);
    return { agent: await this.findOne(caller, copyId), notes };
  }

  async setDisabled(caller: AgentCaller, agentId: string, disabled: boolean): Promise<AgentDetail> {
    const agent = await this.assertDisableable(caller, agentId);
    if (disabled === agent.disabled) return this.findOne(caller, agentId);
    if (!disabled) {
      await this.repository.enableIn(caller.tenantId, agent.id);
    } else if (!(await this.repository.disableUnlessLast(caller.tenantId, agent.id, caller.userId))) {
      throw lastAgent(agent.displayName ?? agent.name);
    }
    if (agent.origin === 'custom') await this.reconcilePool(agent.id);
    return this.findOne(caller, agentId);
  }

  async remove(
    caller: AgentCaller,
    agentId: string,
    removeProjects: (projectIds: string[]) => Promise<void>
  ): Promise<void> {
    const agent = await this.assertEditable(caller, agentId);
    if (!agent.disabled && (await this.repository.publishedBeyondDevelopment(agent.id, caller.tenantId))) {
      throw new BadRequestException({
        code: 'agent_not_disabled',
        message: `\`${agent.name}\` is published beyond Development; disable it before deleting it`,
      });
    }
    const projectCount = await this.repository.projectCount(agent.id, caller.tenantId);
    if (projectCount > 0) throw agentInUse(projectCount);

    const testProjects = await this.repository.testProjectIds(agent.id, caller.tenantId);
    await removeProjects(agent.builderChatId ? [...testProjects, agent.builderChatId] : testProjects);
    await this.deleteReleasingWarmSlots(agent.id);
    await this.templates.removeAgent(agent.id);
  }

  private async deleteReleasingWarmSlots(agentId: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      await this.pool.releaseAgentSlots(agentId);
      try {
        await db.transaction(async (tx) => {
          await lockAgentTemplate(tx, agentId);
          await tx.delete(agents).where(eq(agents.id, agentId));
        });
        return;
      } catch (err) {
        if (!isPostgresError(err, PG_FOREIGN_KEY_VIOLATION)) throw err;
        if (attempt === DELETE_ATTEMPTS) throw agentBeingClaimed();
      }
    }
  }

  async updateProfile(caller: AgentCaller, agentId: string, dto: UpdateAgentProfileDto): Promise<AgentDetail> {
    const agent = assertWithinCallingProject(
      caller,
      await assertAgentVisibleToUser(caller.tenantId, caller.userId, agentId)
    );
    await this.profiles.updateProfile(agent, caller, dto);
    return this.findOne(caller, agentId);
  }

  async saveTemplate(caller: AgentCaller, agentId: string, chatProjectId: string | null): Promise<TemplateSaveResult> {
    const agent = await assertAgentVisibleToUser(caller.tenantId, caller.userId, agentId);
    if (agent.origin === 'built_in') throw notPublishable(`Agent \`${agent.name}\` is owned by the agent image`);
    if (!chatProjectId || agent.builderChatId !== chatProjectId) {
      throw new ForbiddenException({
        code: 'not_builder_chat',
        message: `Only the Builder chat of \`${agent.name}\` may save its Template`,
      });
    }

    const [chatWorkspace] = await db
      .select({ directory: projectEnvironments.directory })
      .from(projectEnvironments)
      .where(and(eq(projectEnvironments.projectId, chatProjectId), eq(projectEnvironments.isDefault, true)))
      .limit(1);
    if (!chatWorkspace) throw new NotFoundException(`Builder chat ${chatProjectId} has no workspace`);

    const sourceDir = join(
      this.configService.getOrThrow<string>('storageMountPath'),
      chatWorkspace.directory,
      'template'
    );
    return this.templates.save(agent.id, await developmentEnvironmentId(caller.tenantId), sourceDir);
  }

  async listSkills(caller: AgentCaller, agentId: string): Promise<AgentProfileSkillResponse[]> {
    const agent = await assertAgentVisibleToUser(caller.tenantId, caller.userId, agentId);
    return this.profiles.listSkills(agent, caller);
  }

  async setSkill(
    caller: AgentCaller,
    agentId: string,
    skillId: string,
    dto: SetAgentSkillDto
  ): Promise<AgentProfileSkillResponse[]> {
    const agent = assertWithinCallingProject(
      caller,
      await assertAgentVisibleToUser(caller.tenantId, caller.userId, agentId)
    );
    return this.profiles.setSkill(agent, caller, skillId, dto);
  }

  async removeSkill(caller: AgentCaller, agentId: string, skillId: string): Promise<AgentProfileSkillResponse[]> {
    const agent = assertWithinCallingProject(
      caller,
      await assertAgentVisibleToUser(caller.tenantId, caller.userId, agentId)
    );
    return this.profiles.removeSkill(agent, caller, skillId);
  }

  async serviceSettings(
    caller: AgentCaller,
    agentId: string,
    skillId: string,
    grants: { canConfigureProjects: boolean }
  ): Promise<AgentServiceSettingsView> {
    const agent = await assertAgentVisibleToUser(caller.tenantId, caller.userId, agentId);
    return this.profiles.serviceSettings(agent, caller, skillId, grants);
  }

  async setServiceSettings(
    caller: AgentCaller,
    agentId: string,
    skillId: string,
    dto: SetServiceSettingsDto,
    grants: { canConfigureProjects: boolean }
  ): Promise<AgentProfileSkillResponse[]> {
    const agent = await assertAgentVisibleToUser(caller.tenantId, caller.userId, agentId);
    return this.profiles.setServiceSettings(agent, caller, skillId, dto, grants);
  }

  async serviceSettingsOptions(
    caller: AgentCaller,
    agentId: string,
    skillId: string,
    name: string,
    body: unknown,
    grants: { canConfigureProjects: boolean }
  ): Promise<ProjectlessOptionsAnswer> {
    const agent = await assertAgentVisibleToUser(caller.tenantId, caller.userId, agentId);
    return this.profiles.serviceSettingsOptions(agent, caller, skillId, name, body, grants);
  }

  async publish(caller: AgentCaller, agentId: string, dto: PublishAgentDto): Promise<PublishAgentResponse> {
    const agent = await assertAgentVisibleToUser(caller.tenantId, caller.userId, agentId);
    const published = await this.profiles.publish(agent, caller, dto);
    await this.reconcilePool(agent.id);
    return published;
  }

  async delivery(caller: AgentCaller, agentId: string): Promise<AgentDeliveryResponse> {
    await assertAgentVisibleToUser(caller.tenantId, caller.userId, agentId);
    const agent = await this.skillDeliveries.agent(agentId);
    if (agent?.origin !== 'built_in') return { environments: [], summary: { total: 0, converged: 0 } };

    // Builder chats and test Projects are delivered to but never listed (ADR-0064).
    const targets = (await this.skillDeliveries.fanOutTargets(agentId, caller.tenantId)).filter(
      (target) => target.projectKind === null
    );
    const states = new Map(
      (await this.skillDeliveries.statesFor(targets.map((target) => target.projectEnvironmentId))).map((state) => [
        state.projectEnvironmentId,
        state,
      ])
    );
    const rows: AgentDeliveryEnvironment[] = [];
    for (const target of targets) {
      const state = states.get(target.projectEnvironmentId);
      const row: AgentDeliveryEnvironment = {
        projectEnvironmentId: target.projectEnvironmentId,
        projectId: target.projectId,
        projectTitle: target.projectTitle,
        environmentId: target.environmentId,
        converged: state?.converged ?? true,
        pendingSkills: state?.pendingSkills ?? [],
        omittedSkills: state?.omittedSkills ?? [],
      };
      if (state?.failedAt) row.failedAt = state.failedAt;
      if (state?.error) row.error = state.error;
      rows.push(row);
    }
    return {
      environments: rows,
      summary: { total: rows.length, converged: rows.filter((row) => row.converged).length },
    };
  }

  async assertLiveForProjectCreate(
    agentId: string,
    tenantId: string,
    userId: string | null,
    kind: ProjectKind | null = null
  ): Promise<void> {
    if (isChatKind(kind) && (await this.findBuilderAgentId(builderAgentSlugOf(kind))) === agentId) return;
    const creatable = await this.repository.liveIds(projectCreatableAgentsWhere(tenantId, userId, kind));
    if (!creatable.has(agentId)) throw new UnprocessableEntityException(`Agent ${agentId} not found`);
  }

  async findBuilderAgentId(slug: string = BUILDER_AGENT_SLUG): Promise<string | null> {
    const [row] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.name, slug), isNull(agents.tenantId)));
    return row?.id ?? null;
  }

  async findById(id: string): Promise<AgentResponse> {
    const [row] = await db
      .select({ id: agents.id, name: agents.name, displayName: agents.displayName, description: agents.description })
      .from(agents)
      .where(eq(agents.id, id));
    if (!row) throw new NotFoundException(`Agent ${id} not found`);
    return row;
  }

  async resolveName(id: string): Promise<string> {
    const [row] = await db.select({ name: agents.name }).from(agents).where(eq(agents.id, id));
    if (!row) throw new NotFoundException(`Agent ${id} not found`);
    return row.name;
  }

  async resolveIdentity(id: string): Promise<AgentIdentity> {
    const [row] = await db
      .select({ name: agents.name, displayName: agents.displayName, origin: agents.origin })
      .from(agents)
      .where(eq(agents.id, id));
    if (!row) throw new NotFoundException(`Agent ${id} not found`);
    return { ...row, package: row.origin === 'custom' ? CUSTOM_AGENT_PACKAGE : row.name };
  }

  async resolvePackageName(id: string): Promise<string> {
    return (await this.resolveIdentity(id)).package;
  }

  async findIdByName(name: string, tenantId: string): Promise<string | null> {
    const rows = await db
      .select({ id: agents.id, tenantId: agents.tenantId })
      .from(agents)
      .where(
        and(
          eq(agents.name, name),
          or(isNull(agents.tenantId), eq(agents.tenantId, tenantId)),
          not(agentDisabledIn(tenantId))
        )
      );
    const builtIn = rows.find((row) => row.tenantId === null);
    return (builtIn ?? rows[0])?.id ?? null;
  }

  async getDefaultAgentId(tenantId: string): Promise<string> {
    const [row] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(tenantStartableAgentsWhere(tenantId))
      .orderBy(desc(eq(agents.origin, 'built_in')), desc(eq(agents.name, DEFAULT_AGENT_NAME)), asc(agents.name))
      .limit(1);
    if (!row) throw new Error(`No agent is enabled for tenant ${tenantId}`);
    return row.id;
  }

  private async assertDisableable(caller: AgentCaller, agentId: string): Promise<AgentRow> {
    const agent = await assertAgentVisibleToUser(caller.tenantId, caller.userId, agentId);
    if (agent.origin === 'custom') return this.assertEditable(caller, agentId);
    if (!canDisableAgent(agent, caller.userId)) {
      throw notDisableable('The Skill & Agent Builder is always available to whoever may author');
    }
    if (!caller.canManageAgents) throw new MissingPermissionException('can_manage_agents');
    return agent;
  }

  private async assertEditable(caller: AgentCaller, agentId: string): Promise<AgentRow> {
    const agent = await assertAgentVisibleToUser(caller.tenantId, caller.userId, agentId);
    if (agent.origin === 'built_in') throw notPublishable(`Agent \`${agent.name}\` is owned by the agent image`);
    if (!canEditAgent(agent, caller.userId)) {
      throw new ForbiddenException({ code: 'not_editable', message: `Agent \`${agent.name}\` cannot be edited` });
    }
    return assertWithinCallingProject(caller, agent);
  }

  private async readProfiles(agent: AgentRow, tenantId: string): Promise<AgentProfileResponse[]> {
    const rows = await this.repository.profiles(agent.id, tenantId);
    const skillsByProfile = await this.profiles.skillsOfProfiles(
      tenantId,
      rows.map((row) => row.id)
    );
    const templates = await this.templates.hashes(agent.id);
    const templateAt = (environmentId: string) => templates.get(environmentId) ?? null;

    if (agent.origin === 'built_in') {
      return rows.map((row) => ({
        environmentId: row.environmentId,
        promptBody: null,
        model: null,
        variant: null,
        updatedAt: row.updatedAt,
        skills: skillsByProfile.get(row.id) ?? [],
        template: templateAt(row.environmentId),
      }));
    }

    const byEnvironment = new Map(rows.map((row) => [row.environmentId, row]));
    return (await this.repository.environmentIds(tenantId)).map((environmentId) => {
      const row = byEnvironment.get(environmentId);
      if (!row) {
        return {
          environmentId,
          promptBody: null,
          model: null,
          variant: null,
          updatedAt: null,
          skills: null,
          template: templateAt(environmentId),
        };
      }
      return {
        environmentId,
        promptBody: row.promptBody,
        model: row.model,
        variant: row.variant,
        updatedAt: row.updatedAt,
        skills: skillsByProfile.get(row.id) ?? [],
        template: templateAt(environmentId),
      };
    });
  }
}

function toResponse(row: AgentRow): AgentResponse {
  return { id: row.id, name: row.name, displayName: row.displayName, description: row.description };
}

function toSummary(
  row: AgentRow,
  userId: string,
  live: boolean,
  profileEnvironmentIds: string[],
  defaultEnvironmentId: string | null
): AgentSummary {
  return {
    ...toResponse(row),
    origin: row.origin,
    visibility: row.visibility,
    disabled: row.disabled,
    disableable: canDisableAgent(row, userId),
    duplicable: canDuplicateAgent(row),
    createdBy: row.createdBy,
    imageOwned: row.origin === 'built_in',
    builderChatId: row.builderChatId,
    live,
    defaultEnvironmentId,
    profileEnvironmentIds,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function parseFilter(raw: string | undefined): CatalogListFilter {
  if (!raw) return 'all';
  const filter = CATALOG_LIST_FILTERS.find((candidate) => candidate === raw);
  if (!filter) throw new BadRequestException({ code: 'bad_request', message: `Unknown filter \`${raw}\`` });
  return filter;
}

function assertWithinCallingProject(caller: AgentCaller, agent: AgentRow): AgentRow {
  if (!isWithinCallingProject(agent, caller.callingProjectId)) throw outsideCallingProject(`Agent \`${agent.name}\``);
  return agent;
}
