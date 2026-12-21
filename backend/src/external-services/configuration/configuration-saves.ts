import { Injectable, Logger } from '@nestjs/common';
import { errorMessage } from '../../common/error-message';
import { SkillDeliveryService } from '../../delivery/skill-delivery.service';
import type { HookFailure } from '../gate/hook-calls';
import { ServiceSkillReach } from '../knowledge/service-skill-reach';
import type { RegisteredService } from '../registry/service-registry';
import type { ConfigurationOwner } from './configuration-values';
import { ProjectConfigurationSaveHooks } from './project-configuration-save-hooks';
import type {
  CarriedProjectConfiguration,
  ProjectConfiguration,
  ProjectConfigurationChange,
  ProjectConfigurationSave,
} from './project-configuration.store';
import { isAvailable, ServiceAvailability } from './service-availability';
import { ServiceConfigurationSaveHooks } from './service-configuration-save-hooks';
import type { ServiceConfigurationSave } from './service-configuration.store';

export interface SavedServiceConfiguration extends ServiceConfigurationSave {
  hookFailure: HookFailure | null;
}

export interface SavedProjectConfiguration extends ProjectConfigurationSave {
  hookFailure: HookFailure | null;
}

@Injectable()
export class ConfigurationSaves {
  private readonly logger = new Logger(ConfigurationSaves.name);

  constructor(
    private readonly availability: ServiceAvailability,
    private readonly serviceSkillReach: ServiceSkillReach,
    private readonly skillDeliveries: SkillDeliveryService,
    private readonly serviceHooks: ServiceConfigurationSaveHooks,
    private readonly projectHooks: ProjectConfigurationSaveHooks
  ) {}

  async service(
    service: RegisteredService,
    owner: ConfigurationOwner,
    save: () => Promise<ServiceConfigurationSave>,
    savedBy: string | null
  ): Promise<SavedServiceConfiguration> {
    const wasAvailable = owner.environment === null && (await this.availability.isAvailable(service));
    return this.announced(service, owner, await save(), savedBy, wasAvailable);
  }

  serviceConnection(
    service: RegisteredService,
    owner: ConfigurationOwner,
    saved: ServiceConfigurationSave,
    savedBy: string | null
  ): Promise<SavedServiceConfiguration> {
    const wasAvailable =
      owner.environment === null && !service.home?.disabled && isAvailable(saved.previous ?? undefined);
    return this.announced(service, owner, saved, savedBy, wasAvailable);
  }

  private async announced(
    service: RegisteredService,
    owner: ConfigurationOwner,
    saved: ServiceConfigurationSave,
    savedBy: string | null,
    wasAvailable: boolean
  ): Promise<SavedServiceConfiguration> {
    const reachesCallers = owner.environment === null;
    if (reachesCallers && isAvailable(saved.current) !== wasAvailable) {
      await this.serviceSkillReach.reachEnvironmentsOf(service);
    }
    const hookFailure = await this.serviceHooks.saved(
      service,
      owner,
      { previous: saved.previous?.values ?? null, current: saved.current.values },
      savedBy
    );
    for (const cascaded of saved.cascaded) {
      this.logger.log(
        `Removed deleted ${service.slug} list items from the Project configuration of ${cascaded.projectEnvironmentId}`
      );
      await this.projectHooks.saved(service, cascaded.projectEnvironmentId, cascaded);
    }
    return { ...saved, hookFailure };
  }

  async project(
    service: RegisteredService,
    projectEnvironmentId: string,
    save: () => Promise<ProjectConfigurationSave>,
    savedBy: string | null
  ): Promise<SavedProjectConfiguration> {
    const saved = await save();
    await this.deliverOnFirstSave(projectEnvironmentId, saved.previous);
    const hookFailure = await this.projectHooks.saved(service, projectEnvironmentId, saved, savedBy);
    return { ...saved, hookFailure };
  }

  async carried(
    service: RegisteredService,
    sourceEnvironmentId: string,
    targetEnvironmentId: string,
    carry: () => Promise<CarriedProjectConfiguration | null>
  ): Promise<CarriedProjectConfiguration | null> {
    const carried = await carry();
    if (!carried) return null;
    await this.deliverOnFirstSave(targetEnvironmentId, carried.target.previous);
    await this.announceCarry(service, targetEnvironmentId, carried.target);
    return carried;
  }

  async putBack(
    service: RegisteredService,
    projectEnvironmentId: string,
    putBack: () => Promise<ProjectConfigurationChange>
  ): Promise<{ serviceNotified: boolean }> {
    const change = await putBack();
    await this.deliverOnFirstSave(projectEnvironmentId, change.previous);
    try {
      return { serviceNotified: (await this.projectHooks.saved(service, projectEnvironmentId, change)) === null };
    } catch (err) {
      this.logger.warn(
        `The ${service.slug} save hook for ${projectEnvironmentId} failed after a Restore backup: ${errorMessage(err)}`
      );
      return { serviceNotified: false };
    }
  }

  private async deliverOnFirstSave(projectEnvironmentId: string, previous: ProjectConfiguration | null): Promise<void> {
    if (previous === null) await this.skillDeliveries.enqueueEnvironments([projectEnvironmentId]);
  }

  private async announceCarry(
    service: RegisteredService,
    projectEnvironmentId: string,
    change: ProjectConfigurationChange
  ): Promise<void> {
    try {
      await this.projectHooks.saved(service, projectEnvironmentId, change);
    } catch (err) {
      this.logger.warn(
        `The ${service.slug} save hook for ${projectEnvironmentId} failed after a Publish carry: ${errorMessage(err)}`
      );
    }
  }
}
