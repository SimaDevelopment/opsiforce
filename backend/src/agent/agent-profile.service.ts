import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db';
import {
  agentProfileSkills,
  agentProfiles,
  environments,
  skillVersions,
  skills,
  type AgentServiceSettings,
} from '../../db/schema';
import {
  assertDevelopmentProfile,
  builtInProfileFor,
  developmentEnvironmentId,
  type AgentProfileRow,
} from '../store/agent-profile.repository';
import { ServiceSkillAvailability } from '../store/service-skill-availability';
import {
  fieldValueSettingProblems,
  ServiceSettingsCatalog,
  settingsWithinGrants,
  type ProjectlessOptionsAnswer,
  type SettableManifest,
} from '../store/service-settings-catalog';
import { serviceSkillUnavailable, skillRetired, visibilityIncoherent } from '../store/store-errors';
import { assertSkillVisibleToUser, isRetiredSkill, isServiceSkill, type SkillRow } from '../store/skill-visibility';
import { SkillAvailability } from '../store/skill-availability';
import { SkillDeliveryService } from '../delivery/skill-delivery.service';
import { templateDamaged } from '../agent-template/agent-template.errors';
import { AgentTemplateStore } from '../agent-template/agent-template.store';
import { compareTemplates } from '../agent-template/agent-template.types';
import { lockAgentTemplate } from '../common/locks';
import type { AgentBundleSkillReference, SkillPin } from './agent-bundle';
import {
  serviceSettingsLeftOut,
  serviceSettingsOfUnavailableService,
  serviceSettingsRefused,
  type AgentImportNote,
} from './agent-import';
import { canEditAgent } from './agent-visibility';
import { ModelProvidersService } from '../model-provider/model-provider.service';
import {
  duplicateSkillName,
  modelUnreachable,
  notPublishable,
  fieldSettingsNeedProjectPermission,
  serviceSettingsOptionsNeedProjectPermission,
  serviceSettingsInvalid,
  serviceSettingsUnavailable,
  shippedSkillName,
} from './agent-errors';
import { assertModelSelection, baseFormatOfModel } from './agent-models';
import { AgentRepository } from './agent.repository';
import {
  PLATFORM_SKILL_NAME,
  type AgentCaller,
  type AgentProfileSkillResponse,
  type AgentRow,
  type AgentServiceSettingsView,
  type PublishAgentDto,
  type PublishAgentResponse,
  type SetAgentSkillDto,
  type SetServiceSettingsDto,
  type UpdateAgentProfileDto,
} from './agent.types';

export function assertAgentCarriesNoPrivateSkill(agent: AgentRow, names: string[]): void {
  if (names.length === 0) return;
  if (agent.origin !== 'built_in' && agent.visibility !== 'public') return;
  throw visibilityIncoherent(`A public agent cannot carry the private skill(s) \`${names.join('`, `')}\``);
}

interface CarriedRow {
  skillId: string;
  name: string;
  skillVersionId: string;
  externalServiceId: string | null;
  serviceSettings: AgentServiceSettings | null;
}

@Injectable()
export class AgentProfileService {
  constructor(
    private readonly repository: AgentRepository,
    private readonly skillDeliveries: SkillDeliveryService,
    private readonly templates: AgentTemplateStore,
    private readonly modelProviders: ModelProvidersService,
    private readonly serviceSkillAvailability: ServiceSkillAvailability,
    private readonly serviceCatalog: ServiceSettingsCatalog,
    private readonly skillAvailability: SkillAvailability
  ) {}

  private async serviceAvailable(tenantId: string, externalServiceId: string): Promise<boolean> {
    return (await this.serviceSkillAvailability.availableServiceIds(tenantId)).has(externalServiceId);
  }

  async targetProfile(agent: AgentRow, tenantId: string): Promise<AgentProfileRow> {
    if (agent.origin === 'built_in') return builtInProfileFor(agent.id, tenantId);

    const environmentId = await developmentEnvironmentId(tenantId);
    const profile = await this.repository.profileAt(agent.id, environmentId);
    if (!profile) throw new NotFoundException(`Agent ${agent.id} has no Development profile`);
    await assertDevelopmentProfile(profile);
    return profile;
  }

  async updateProfile(agent: AgentRow, caller: AgentCaller, dto: UpdateAgentProfileDto): Promise<void> {
    this.assertProfileWritable(agent, caller);
    if (agent.origin === 'built_in') throw notPublishable(`Agent \`${agent.name}\` is owned by the agent image`);

    const variant = dto.variant?.trim() ? dto.variant.trim() : null;
    assertModelSelection(dto.model ?? '', variant);

    const profile = await this.targetProfile(agent, caller.tenantId);
    await assertDevelopmentProfile(profile);
    if (dto.model !== profile.model) await this.assertModelReachable(caller.tenantId, dto.model ?? '');
    await db
      .update(agentProfiles)
      .set({ promptBody: dto.promptBody ?? '', model: dto.model, variant, updatedAt: new Date() })
      .where(eq(agentProfiles.id, profile.id));
  }

  async assertModelReachable(tenantId: string, model: string): Promise<void> {
    if (!baseFormatOfModel(model)) return;
    const reachable = await this.modelProviders.reachableModels(tenantId);
    if (!reachable.includes(model)) throw modelUnreachable(model);
  }

  async listSkills(agent: AgentRow, caller: AgentCaller): Promise<AgentProfileSkillResponse[]> {
    const profile = await this.targetProfile(agent, caller.tenantId);
    return (await this.skillsOfProfiles(caller.tenantId, [profile.id])).get(profile.id) ?? [];
  }

  async skillsOfProfiles(tenantId: string, profileIds: string[]): Promise<Map<string, AgentProfileSkillResponse[]>> {
    const byProfile = await this.repository.skillsOf(profileIds);
    const carriesServiceSkill = [...byProfile.values()].some((carried) =>
      carried.some((skill) => skill.externalServiceId !== null)
    );
    const connectedByDefault = new Set(
      carriesServiceSkill
        ? (await this.serviceCatalog.availableServices(tenantId))
            .filter((service) => service.manifest.connectedByDefault)
            .map((service) => service.id)
        : []
    );
    return new Map(
      [...byProfile].map(([profileId, carried]) => [
        profileId,
        carried.map((skill) => ({
          ...skill,
          serviceConnectedByDefault:
            skill.externalServiceId !== null && connectedByDefault.has(skill.externalServiceId),
        })),
      ])
    );
  }

  async setSkill(
    agent: AgentRow,
    caller: AgentCaller,
    skillId: string,
    dto: SetAgentSkillDto
  ): Promise<AgentProfileSkillResponse[]> {
    this.assertProfileWritable(agent, caller);
    const skill = await assertSkillVisibleToUser(caller.tenantId, caller.userId, skillId);
    if (isRetiredSkill(skill)) throw skillRetired(skill.name);
    if (skill.disabled) {
      throw new ForbiddenException({
        code: 'skill_disabled',
        message: `Skill \`${skill.name}\` is disabled`,
      });
    }
    if (skill.visibility === 'private') assertAgentCarriesNoPrivateSkill(agent, [skill.name]);
    if (agent.origin === 'built_in' && this.skillAvailability.packageSkillNames(agent.name).has(skill.name)) {
      throw shippedSkillName(skill.name);
    }
    if (isServiceSkill(skill) && !(await this.serviceAvailable(caller.tenantId, skill.externalServiceId))) {
      throw serviceSkillUnavailable(skill.name);
    }

    const profile = await this.targetProfile(agent, caller.tenantId);
    const versionId = await this.resolveVersion(skill, isServiceSkill(skill) ? undefined : dto.versionId);

    const carried = await this.repository.carriedSkillNames(profile.id);
    const clash = carried.get(skill.name);
    if (clash !== undefined && clash !== skill.id) throw duplicateSkillName(skill.name);

    await db
      .insert(agentProfileSkills)
      .values({ profileId: profile.id, skillId: skill.id, skillVersionId: versionId })
      .onConflictDoUpdate({
        target: [agentProfileSkills.profileId, agentProfileSkills.skillId],
        set: { skillVersionId: versionId, addedAt: new Date() },
      });
    await this.reachProjectsOf(agent, caller.tenantId, skill);

    return this.listSkills(agent, caller);
  }

  async removeSkill(agent: AgentRow, caller: AgentCaller, skillId: string): Promise<AgentProfileSkillResponse[]> {
    this.assertProfileWritable(agent, caller);
    const skill = await assertSkillVisibleToUser(caller.tenantId, caller.userId, skillId);
    if (skill.name === PLATFORM_SKILL_NAME) {
      throw new ForbiddenException({
        code: 'not_editable',
        message: `Skill \`${PLATFORM_SKILL_NAME}\` cannot be removed from an agent`,
      });
    }

    const profile = await this.targetProfile(agent, caller.tenantId);
    await db
      .delete(agentProfileSkills)
      .where(and(eq(agentProfileSkills.profileId, profile.id), eq(agentProfileSkills.skillId, skill.id)));
    await this.reachProjectsOf(agent, caller.tenantId, skill);

    return this.listSkills(agent, caller);
  }

  async serviceSettings(
    agent: AgentRow,
    caller: AgentCaller,
    skillId: string,
    grants: { canConfigureProjects: boolean }
  ): Promise<AgentServiceSettingsView> {
    const { service, pin } = await this.carriedService(agent, caller, skillId);
    return {
      service,
      settings: pin.serviceSettings,
      serviceConfigurationOptions:
        this.isProfileWritable(agent, caller) && grants.canConfigureProjects
          ? await this.serviceCatalog.serviceConfigurationOptions(caller.tenantId, service.id)
          : [],
    };
  }

  async serviceSettingsOptions(
    agent: AgentRow,
    caller: AgentCaller,
    skillId: string,
    name: string,
    body: unknown,
    grants: { canConfigureProjects: boolean }
  ): Promise<ProjectlessOptionsAnswer> {
    this.assertProfileWritable(agent, caller);
    const { service, pin } = await this.carriedService(agent, caller, skillId);
    if (!grants.canConfigureProjects) throw serviceSettingsOptionsNeedProjectPermission(pin.name);
    return this.serviceCatalog.callProjectlessOptions(caller.tenantId, service.id, name, body, caller.userId);
  }

  async setServiceSettings(
    agent: AgentRow,
    caller: AgentCaller,
    skillId: string,
    dto: SetServiceSettingsDto,
    grants: { canConfigureProjects: boolean }
  ): Promise<AgentProfileSkillResponse[]> {
    this.assertProfileWritable(agent, caller);
    const { service, pin, profile } = await this.carriedService(agent, caller, skillId);
    const settings = submittedFieldValueSettings(service.manifest, dto, pin.name, grants);
    if (settings) await this.serviceCatalog.assertSettingsAllowed(caller.tenantId, service.id, settings, caller.userId);
    await db
      .update(agentProfileSkills)
      .set({ serviceSettings: settings })
      .where(and(eq(agentProfileSkills.profileId, profile.id), eq(agentProfileSkills.skillId, pin.skillId)));
    return this.listSkills(agent, caller);
  }

  async pinsWithinGrants(
    copier: AgentCaller,
    references: AgentBundleSkillReference[],
    grants: { canConfigureProjects: boolean }
  ): Promise<{ pins: SkillPin[]; notes: AgentImportNote[] }> {
    const pins: SkillPin[] = [];
    const notes: AgentImportNote[] = [];
    for (const { name, skillId, skillVersionId, externalServiceId, serviceSettings } of references) {
      if (!serviceSettings) {
        pins.push({ skillId, skillVersionId, serviceSettings });
        continue;
      }
      const service = externalServiceId
        ? await this.serviceCatalog.availableService(copier.tenantId, externalServiceId)
        : null;
      if (!service) {
        notes.push(serviceSettingsOfUnavailableService(name));
        pins.push({ skillId, skillVersionId, serviceSettings: null });
        continue;
      }
      const granted = settingsWithinGrants(service.manifest, serviceSettings, grants);
      if (granted.dropped.length > 0) {
        notes.push(serviceSettingsLeftOut(name));
      }
      const refusal = granted.settings
        ? await this.serviceCatalog.settingsRefusal(copier.tenantId, service.id, granted.settings, copier.userId)
        : null;
      if (refusal !== null) notes.push(serviceSettingsRefused(name, refusal));
      pins.push({ skillId, skillVersionId, serviceSettings: refusal === null ? granted.settings : null });
    }
    return { pins, notes };
  }

  private async carriedService(agent: AgentRow, caller: AgentCaller, skillId: string) {
    const profile = await this.targetProfile(agent, caller.tenantId);
    const [pin] = await db
      .select({
        skillId: agentProfileSkills.skillId,
        name: skills.name,
        externalServiceId: skills.externalServiceId,
        serviceSettings: agentProfileSkills.serviceSettings,
      })
      .from(agentProfileSkills)
      .innerJoin(skills, eq(skills.id, agentProfileSkills.skillId))
      .where(and(eq(agentProfileSkills.profileId, profile.id), eq(agentProfileSkills.skillId, skillId)));
    if (!pin?.externalServiceId) {
      throw new NotFoundException(`Agent \`${agent.name}\` carries no Service skill ${skillId}`);
    }
    const service = await this.serviceCatalog.availableService(caller.tenantId, pin.externalServiceId);
    if (!service) throw serviceSettingsUnavailable(pin.name);
    return { service, pin, profile };
  }

  async publish(agent: AgentRow, caller: AgentCaller, dto: PublishAgentDto): Promise<PublishAgentResponse> {
    this.assertProfileWritable(agent, caller);
    if (agent.origin === 'built_in') throw notPublishable(`Agent \`${agent.name}\` is owned by the agent image`);

    const [target] = await db
      .select({ id: environments.id })
      .from(environments)
      .where(and(eq(environments.id, dto.environmentId ?? ''), eq(environments.tenantId, caller.tenantId)))
      .limit(1);
    if (!target) throw new NotFoundException(`Environment ${dto.environmentId} not found`);

    const source = await this.targetProfile(agent, caller.tenantId);
    if (source.environmentId === target.id) {
      throw notPublishable('The Development profile is already the source of every publish');
    }

    assertAgentCarriesNoPrivateSkill(agent, await this.repository.privateSkillNames(source.id));

    let servicesChanged = false;
    const published = await db.transaction(async (tx) => {
      await lockAgentTemplate(tx, agent.id);
      const templates = await this.templates.hashes(agent.id);
      const sourceTemplate = templates.get(source.environmentId) ?? null;
      if (sourceTemplate?.damaged) throw templateDamaged();

      const [existing] = await tx
        .select()
        .from(agentProfiles)
        .where(and(eq(agentProfiles.agentId, agent.id), eq(agentProfiles.environmentId, target.id)))
        .limit(1);

      const before = existing ? await carriedRows(tx, existing.id) : [];
      const after = await carriedRows(tx, source.id);

      const applied = {
        ...diff(existing, source, before, after),
        template: compareTemplates(sourceTemplate?.hash ?? null, templates.get(target.id)?.hash ?? null),
      };
      servicesChanged = !sameServiceSkills(before, after);
      if (existing && isNoOp(applied)) return { applied };

      const profileId = existing?.id ?? crypto.randomUUID();
      if (existing) {
        await tx
          .update(agentProfiles)
          .set({
            promptBody: source.promptBody,
            model: source.model,
            variant: source.variant,
            updatedAt: new Date(),
          })
          .where(eq(agentProfiles.id, profileId));
        await tx.delete(agentProfileSkills).where(eq(agentProfileSkills.profileId, profileId));
      } else {
        await tx.insert(agentProfiles).values({
          id: profileId,
          agentId: agent.id,
          environmentId: target.id,
          promptBody: source.promptBody,
          model: source.model,
          variant: source.variant,
        });
      }

      if (after.length > 0) {
        await tx.insert(agentProfileSkills).values(
          after.map((row) => ({
            profileId,
            skillId: row.skillId,
            skillVersionId: row.skillVersionId,
            serviceSettings: row.serviceSettings,
          }))
        );
      }

      await this.templates.publishLink(tx, agent.id, source.environmentId, target.id);
      return { applied };
    });
    if (servicesChanged) await this.skillDeliveries.enqueueServiceSkillsForAgent(agent.id, caller.tenantId);
    return published;
  }

  private async reachProjectsOf(agent: AgentRow, tenantId: string, skill: SkillRow): Promise<void> {
    if (isServiceSkill(skill)) await this.skillDeliveries.enqueueServiceSkillsForAgent(agent.id, tenantId);
    else await this.skillDeliveries.enqueueForAgent(agent.id, tenantId);
  }

  assertProfileWritable(agent: AgentRow, caller: AgentCaller): void {
    if (!this.isProfileWritable(agent, caller)) {
      throw new ForbiddenException({ code: 'not_editable', message: `Agent \`${agent.name}\` cannot be edited` });
    }
  }

  private isProfileWritable(agent: AgentRow, caller: AgentCaller): boolean {
    return agent.origin === 'built_in' || canEditAgent(agent, caller.userId);
  }

  private async resolveVersion(skill: SkillRow, versionId: string | undefined): Promise<string> {
    if (!versionId) {
      if (!skill.latestVersionId) throw new NotFoundException(`Skill ${skill.id} has no published version`);
      return skill.latestVersionId;
    }
    const [row] = await db
      .select({ id: skillVersions.id })
      .from(skillVersions)
      .where(and(eq(skillVersions.id, versionId), eq(skillVersions.skillId, skill.id)))
      .limit(1);
    if (!row) throw new NotFoundException(`Version ${versionId} is not a version of skill ${skill.id}`);
    return row.id;
  }
}

function submittedFieldValueSettings(
  manifest: SettableManifest,
  dto: SetServiceSettingsDto,
  skillName: string,
  grants: { canConfigureProjects: boolean }
): AgentServiceSettings | null {
  if (!grants.canConfigureProjects) throw fieldSettingsNeedProjectPermission(skillName);
  const values = dto?.values;
  if (values === null) return null;
  if (typeof values !== 'object' || Array.isArray(values)) {
    throw serviceSettingsInvalid(['values must be an object of Project-form field values, or null to clear them']);
  }
  const problems = fieldValueSettingProblems(manifest, values as Record<string, unknown>);
  if (problems.length > 0) throw serviceSettingsInvalid(problems);
  return values as AgentServiceSettings;
}

async function carriedRows(tx: typeof db, profileId: string): Promise<CarriedRow[]> {
  return tx
    .select({
      skillId: agentProfileSkills.skillId,
      name: skills.name,
      skillVersionId: agentProfileSkills.skillVersionId,
      externalServiceId: skills.externalServiceId,
      serviceSettings: agentProfileSkills.serviceSettings,
    })
    .from(agentProfileSkills)
    .innerJoin(skills, eq(skills.id, agentProfileSkills.skillId))
    .where(eq(agentProfileSkills.profileId, profileId));
}

function serviceSkillsKey(rows: CarriedRow[]): string {
  return rows
    .filter((row) => row.externalServiceId !== null)
    .map((row) => row.skillId)
    .toSorted()
    .join('\n');
}

function sameServiceSkills(before: CarriedRow[], after: CarriedRow[]): boolean {
  return serviceSkillsKey(before) === serviceSkillsKey(after);
}

function isNoOp(applied: PublishAgentResponse['applied']): boolean {
  const { added, removed, repinned } = applied.skills;
  return (
    applied.prompt === 'same' &&
    applied.model === null &&
    (applied.template === 'same' || applied.template === 'none') &&
    added.length === 0 &&
    removed.length === 0 &&
    repinned.length === 0 &&
    applied.serviceSettings.length === 0
  );
}

function diff(
  existing: AgentProfileRow | undefined,
  source: AgentProfileRow,
  before: CarriedRow[],
  after: CarriedRow[]
): Omit<PublishAgentResponse['applied'], 'template'> {
  const wasPinned = new Map(before.map((row) => [row.skillId, row]));
  const nowPinned = new Map(after.map((row) => [row.skillId, row]));

  return {
    prompt: existing?.promptBody === source.promptBody ? 'same' : 'changed',
    model:
      existing?.model === source.model && existing?.variant === source.variant
        ? null
        : { from: existing?.model ?? null, to: source.model },
    skills: {
      added: after.filter((row) => !wasPinned.has(row.skillId)).map((row) => row.name),
      removed: before.filter((row) => !nowPinned.has(row.skillId)).map((row) => row.name),
      repinned: after
        .filter((row) => {
          const was = wasPinned.get(row.skillId);
          return was !== undefined && was.skillVersionId !== row.skillVersionId;
        })
        .map((row) => row.name),
    },
    serviceSettings: after
      .filter((row) => {
        const was = wasPinned.get(row.skillId);
        return was !== undefined && !sameServiceSettings(was.serviceSettings, row.serviceSettings);
      })
      .map((row) => row.name),
  };
}

function sameServiceSettings(a: AgentServiceSettings | null, b: AgentServiceSettings | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
