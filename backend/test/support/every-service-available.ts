import { Global, Module } from '@nestjs/common';
import { db } from '../../db';
import { externalServices } from '../../db/schema';
import type { ProjectAccessAnswer, SidebarAccess } from '../../src/external-services/access/access-refusal';
import { ProjectAccess } from '../../src/project/project-access';
import { PROJECT_LIFECYCLE, type ProjectLifecycle } from '../../src/project/project-lifecycle';
import { ServiceSkillAvailability } from '../../src/store/service-skill-availability';
import {
  ServiceSettingsCatalog,
  type ServiceConfigurationOptions,
  type ProjectlessOptionsAnswer,
  type SettableService,
} from '../../src/store/service-settings-catalog';

class EveryServiceAvailable extends ServiceSkillAvailability {
  async availableServiceIds(): Promise<ReadonlySet<string>> {
    const rows = await db.select({ id: externalServices.id }).from(externalServices);
    return new Set(rows.map((row) => row.id));
  }
}

class NoSettableServices extends ServiceSettingsCatalog {
  availableServices(): Promise<SettableService[]> {
    return Promise.resolve([]);
  }

  availableService(): Promise<SettableService | null> {
    return Promise.resolve(null);
  }

  tenantService(): Promise<SettableService | null> {
    return Promise.resolve(null);
  }

  serviceConfigurationOptions(): Promise<ServiceConfigurationOptions[]> {
    return Promise.resolve([]);
  }

  callProjectlessOptions(): Promise<ProjectlessOptionsAnswer> {
    return Promise.reject(new Error('No External Service is available'));
  }

  assertSettingsAllowed(): Promise<void> {
    return Promise.reject(new Error('No External Service is available'));
  }

  settingsRefusal(): Promise<string | null> {
    return Promise.reject(new Error('No External Service is available'));
  }
}

class EveryProjectOpens extends ProjectAccess {
  check(): Promise<ProjectAccessAnswer> {
    return Promise.resolve({ state: 'allowed' });
  }

  assertCanOpen(): Promise<void> {
    return Promise.resolve();
  }

  assertCanDelete(): Promise<void> {
    return Promise.resolve();
  }

  assertCanMove(): Promise<void> {
    return Promise.resolve();
  }

  sidebarAccessOf(_viewer: unknown, projectIds: readonly string[]): Promise<Map<string, SidebarAccess>> {
    return Promise.resolve(new Map(projectIds.map((id) => [id, 'unknown'])));
  }
}

class NoExternalServicesLifecycle implements ProjectLifecycle {
  async creating(): Promise<void> {}
  async created(): Promise<void> {}
  async delivered(): Promise<void> {}
  async copied(): Promise<void> {}
  async updated(): Promise<void> {}
  async resetting(): Promise<void> {}
  async disabled(): Promise<void> {}
  async enabled(): Promise<void> {}
  async environmentRemoving(): Promise<void> {}
  async gatewayKeysRevoked(): Promise<void> {}
  async removing(): Promise<void> {}
  async neverSleeps(): Promise<boolean> {
    return false;
  }
}

@Global()
@Module({
  providers: [
    { provide: ServiceSkillAvailability, useClass: EveryServiceAvailable },
    { provide: ServiceSettingsCatalog, useClass: NoSettableServices },
    { provide: ProjectAccess, useClass: EveryProjectOpens },
    { provide: PROJECT_LIFECYCLE, useClass: NoExternalServicesLifecycle },
  ],
  exports: [ServiceSkillAvailability, ServiceSettingsCatalog, ProjectAccess, PROJECT_LIFECYCLE],
})
export class EveryServiceAvailableModule {}
