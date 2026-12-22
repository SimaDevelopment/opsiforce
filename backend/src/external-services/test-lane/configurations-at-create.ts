import { governedByExternalServiceAmong } from '../../project/project-visibility';
import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { valueFieldsOf } from '@opsiforce/external-service-sdk/platform';
import { eq } from 'drizzle-orm';
import { db } from '../../../db';
import { agents, environments, projectEnvironments, projects, type AgentServiceSettings } from '../../../db/schema';
import { errorMessage } from '../../common/error-message';
import { DeliveryService } from '../../delivery/delivery.service';
import type { ServiceSkillAudience } from '../../delivery/service-skill-source';
import { SkillDeliveryService } from '../../delivery/skill-delivery.service';
import type { ProjectViewer } from '../../project/project-access';
import { ConfigurationWriteCheck, type WriteRefusal } from '../access/configuration-write-check';
import { makeOwnerOnly } from '../access/owner-only';
import { ProjectConfigurationSaveHooks } from '../configuration/project-configuration-save-hooks';
import type { ConfigurationValues } from '../configuration/configuration-values';
import { withNewListItemIds } from '../configuration/form-save';
import {
  ProjectConfigurationStore,
  type ProjectConfigurationStart,
} from '../configuration/project-configuration.store';
import type { Transaction } from '../configuration/transaction';
import { ServiceAvailability } from '../configuration/service-availability';
import { profileIdAt, serviceSettingsCarriedBy } from '../knowledge/service-skill.repository';
import { servableOrNone } from '../registry/custom-service-catalog';
import { ServiceRegistry, type RegisteredService } from '../registry/service-registry';
import { settableFieldValues, settingLabels } from '../../store/service-settings-catalog';

interface StartingConfiguration {
  service: RegisteredService;
  start: ProjectConfigurationStart;
}

interface Creator {
  writer: ProjectViewer;
  projectId: string;
  environment: string;
}

interface NewProject {
  kind: string | null;
  creator: Creator | null;
}

type PersonalStart = { lockFirst?: (tx: Transaction) => Promise<void> } | 'left-out';

function personalStartOf({ kind, creator }: NewProject): PersonalStart {
  if (kind !== null) return {};
  if (!creator) return 'left-out';
  return { lockFirst: (tx) => makeOwnerOnly(tx, creator.projectId, creator.writer.userId) };
}

export const AGENT_SERVICE_SETTINGS_NOT_ALLOWED = 'agent-service-settings-not-allowed';

function formDefaultsOf(service: RegisteredService): ConfigurationValues {
  return Object.fromEntries(
    valueFieldsOf(service.manifest.projectForm ?? []).flatMap((field) =>
      'default' in field && field.default !== undefined ? [[field.key, field.default]] : []
    )
  );
}

function startOf(service: RegisteredService, settings: AgentServiceSettings | undefined): ProjectConfigurationStart {
  if (!settings) return { values: formDefaultsOf(service) };
  const carried = withNewListItemIds(
    service.manifest.projectForm ?? [],
    settableFieldValues(service.manifest, settings)
  );
  return { values: { ...formDefaultsOf(service), ...carried }, labels: settingLabels(service.manifest, settings) };
}

export function startingValuesOf(service: RegisteredService, settings: AgentServiceSettings): ConfigurationValues {
  return startOf(service, settings).values ?? {};
}

function agentSettingsNotAllowed(agentName: string, serviceName: string, refusal: WriteRefusal): ForbiddenException {
  return new ForbiddenException({
    code: AGENT_SERVICE_SETTINGS_NOT_ALLOWED,
    agentName,
    serviceName,
    message:
      refusal.kind === 'unavailable'
        ? refusal.message
        : `${agentName} connects ${serviceName} with access you don't have. Ask an Organization admin to give you access.`,
  });
}

@Injectable()
export class ConfigurationsAtCreate {
  private readonly logger = new Logger(ConfigurationsAtCreate.name);

  constructor(
    private readonly registry: ServiceRegistry,
    private readonly projectConfigurationStore: ProjectConfigurationStore,
    private readonly availability: ServiceAvailability,
    private readonly delivery: DeliveryService,
    private readonly skillDeliveries: SkillDeliveryService,
    private readonly saveHooks: ProjectConfigurationSaveHooks,
    private readonly writeCheck: ConfigurationWriteCheck
  ) {}

  async assertAgentSettingsAllowed(creator: ProjectViewer, agentId: string): Promise<void> {
    const [agent] = await db
      .select({ name: agents.name, displayName: agents.displayName, origin: agents.origin })
      .from(agents)
      .where(eq(agents.id, agentId));
    if (!agent) return;
    const environmentId = await this.delivery.agentBehaviourEnvironmentId(creator.tenantId, agentId, agent.origin);
    const profileId = environmentId ? await profileIdAt(agentId, environmentId) : undefined;
    if (!profileId) return;
    const settingsByServiceId = new Map(
      (await serviceSettingsCarriedBy(profileId)).map(({ externalServiceId, serviceSettings }) => [
        externalServiceId,
        serviceSettings,
      ])
    );
    for (const service of await this.availability.availableToTenant(creator.tenantId)) {
      const settings = settingsByServiceId.get(service.id);
      if (!settings) continue;
      const refusal = await this.writeCheck.refusalOf({
        writer: creator,
        service,
        caller: null,
        projectConfiguration: startingValuesOf(service, settings),
      });
      if (refusal) {
        throw agentSettingsNotAllowed(agent.displayName ?? agent.name, service.manifest.displayName, refusal);
      }
    }
  }

  async configureServiceUnderTest(projectEnvironmentId: string): Promise<void> {
    const tested = await this.registry.testedBy(projectEnvironmentId);
    if (!tested) return;
    const service = await servableOrNone(this.registry.byIdForEnvironment(projectEnvironmentId, tested.id));
    if (!service) return;
    await this.projectConfigurationStore.startWith(service, projectEnvironmentId);
  }

  async startConfigurations(projectEnvironmentId: string): Promise<void> {
    const project = await this.newProjectOf(projectEnvironmentId);
    if (!project) return;
    const { creator } = project;
    for (const starting of await this.startingConfigurationsOf(projectEnvironmentId)) {
      if (creator && !(await this.allowsCreator(creator, projectEnvironmentId, starting))) continue;
      const personal = starting.service.mode === 'personal' ? personalStartOf(project) : {};
      if (personal === 'left-out') continue;
      await this.projectConfigurationStore.startWith(
        starting.service,
        projectEnvironmentId,
        starting.start,
        personal.lockFirst
      );
    }
  }

  private async allowsCreator(
    creator: Creator,
    projectEnvironmentId: string,
    { service, start }: StartingConfiguration
  ): Promise<boolean> {
    const refusal = await this.writeCheck.refusalOf({
      writer: creator.writer,
      service,
      caller: { projectId: creator.projectId, projectEnvironmentId, environment: creator.environment },
      projectConfiguration: start.values ?? {},
    });
    return refusal === null;
  }

  private async newProjectOf(projectEnvironmentId: string): Promise<NewProject | null> {
    const [row] = await db
      .select({
        projectId: projects.id,
        tenantId: projects.tenantId,
        createdBy: projects.createdBy,
        kind: projects.kind,
        environment: environments.slug,
      })
      .from(projectEnvironments)
      .innerJoin(projects, eq(projects.id, projectEnvironments.projectId))
      .leftJoin(environments, eq(environments.id, projectEnvironments.environmentId))
      .where(eq(projectEnvironments.id, projectEnvironmentId));
    if (!row) return null;
    const governed = (await governedByExternalServiceAmong([row.projectId])).has(row.projectId);
    const creator =
      row.createdBy && row.tenantId && !governed
        ? {
            writer: { tenantId: row.tenantId, userId: row.createdBy },
            projectId: row.projectId,
            environment: row.environment ?? 'default',
          }
        : null;
    return { kind: row.kind, creator };
  }

  async announceStartedConfigurations(projectEnvironmentId: string): Promise<void> {
    for (const { service } of await this.startingConfigurationsOf(projectEnvironmentId)) {
      try {
        const current = await this.projectConfigurationStore.read(service, projectEnvironmentId);
        if (!current.saved || current.missing.length > 0) continue;
        await this.saveHooks.saved(service, projectEnvironmentId, { previous: null, current });
      } catch (err) {
        this.logger.warn(
          `The ${service.slug} save hook for the new Project ${projectEnvironmentId} failed: ${errorMessage(err)}`
        );
      }
    }
  }

  async startCopiedConfigurations(projectEnvironmentId: string): Promise<void> {
    await this.startConfigurations(projectEnvironmentId);
    await this.deliverServiceSkills(projectEnvironmentId);
    await this.announceStartedConfigurations(projectEnvironmentId);
  }

  private async deliverServiceSkills(projectEnvironmentId: string): Promise<void> {
    const job = { projectEnvironmentId, attempt: 0 };
    try {
      await this.skillDeliveries.deliver(job);
    } catch (err) {
      await this.skillDeliveries.recordFailure(job, err instanceof Error ? err : String(err));
    }
  }

  private async startingConfigurationsOf(projectEnvironmentId: string): Promise<StartingConfiguration[]> {
    const audience = await this.delivery.serviceAudienceFor(projectEnvironmentId);
    if (!audience) return [];
    const settingsByServiceId = await this.agentSettingsOf(audience);
    const starting: StartingConfiguration[] = [];
    for (const available of await this.availability.availableToTenant(audience.tenantId)) {
      const settings = settingsByServiceId.get(available.id);
      if (!settings && !available.manifest.connectedByDefault) continue;
      const service = await servableOrNone(this.registry.byIdForEnvironment(projectEnvironmentId, available.id));
      if (service) {
        starting.push({ service, start: startOf(service, settings) });
      }
    }
    return starting;
  }

  private async agentSettingsOf(audience: ServiceSkillAudience): Promise<Map<string, AgentServiceSettings>> {
    const profileId = await profileIdAt(audience.agentId, audience.environmentId);
    const carried = profileId ? await serviceSettingsCarriedBy(profileId) : [];
    return new Map(carried.map(({ externalServiceId, serviceSettings }) => [externalServiceId, serviceSettings]));
  }
}
