import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { db } from '../../../db';
import { projectEnvironments, projects } from '../../../db/schema';
import type { ProjectViewer } from '../../project/project-access';
import { ConfigurationNotAllowed, ConfigurationWriteCheck } from '../access/configuration-write-check';
import type { PlatformCallTarget } from '../gate/service-dispatcher';
import { ServiceRegistry, type RegisteredService } from '../registry/service-registry';
import { ConfigurationDelivery } from './configuration-delivery';
import { ConfigurationSaves } from './configuration-saves';
import { ProjectConfigurationStore, type StoredProjectConfiguration } from './project-configuration.store';
import { ServiceConsumers } from './service-consumers';

export type ProjectConfigurationRestoreLine = {
  kind: 'project-configuration';
  service: string;
  displayName: string;
  outcome: 'restored' | 'disconnected';
  serviceNotified: boolean;
};

@Injectable()
export class ProjectConfigurationBackups {
  private readonly logger = new Logger(ProjectConfigurationBackups.name);

  constructor(
    private readonly registry: ServiceRegistry,
    private readonly store: ProjectConfigurationStore,
    private readonly saves: ConfigurationSaves,
    private readonly consumers: ServiceConsumers,
    private readonly writeCheck: ConfigurationWriteCheck,
    private readonly delivery: ConfigurationDelivery
  ) {}

  async assertRestorable(
    restorer: ProjectViewer,
    target: Omit<PlatformCallTarget, 'tenantId' | 'user'>,
    backedUp: readonly StoredProjectConfiguration[]
  ): Promise<void> {
    const services = new Map(
      (await this.servicesOf(target.projectEnvironmentId)).map((service) => [service.id, service])
    );
    for (const configuration of backedUp) {
      const service = services.get(configuration.serviceId);
      if (!service) continue;
      const refusal = await this.writeCheck.refusalOf({
        writer: restorer,
        service,
        caller: target,
        projectConfiguration: this.delivery.openedStored(service, target.projectEnvironmentId, configuration.values),
      });
      if (refusal) {
        throw new ConfigurationNotAllowed({
          ...refusal,
          message: `${service.manifest.displayName}: ${refusal.message}`,
        });
      }
    }
  }

  storedIn(projectEnvironmentId: string): Promise<StoredProjectConfiguration[]> {
    return this.store.storedIn(projectEnvironmentId);
  }

  async putBack(
    projectEnvironmentId: string,
    backedUp: readonly StoredProjectConfiguration[]
  ): Promise<ProjectConfigurationRestoreLine[]> {
    const services = new Map((await this.servicesOf(projectEnvironmentId)).map((service) => [service.id, service]));
    const kept = new Set(backedUp.map((configuration) => configuration.serviceId));
    const lines: ProjectConfigurationRestoreLine[] = [];

    for (const configuration of backedUp) {
      const service = services.get(configuration.serviceId);
      if (!service) {
        this.logger.warn(
          `No ${configuration.serviceId} Project configuration put back in ${projectEnvironmentId}: the service is gone`
        );
        continue;
      }
      lines.push(await this.putBackOne(service, projectEnvironmentId, configuration));
    }

    for (const serviceId of await this.store.configuredServiceIds(projectEnvironmentId)) {
      if (kept.has(serviceId)) continue;
      const service = services.get(serviceId);
      await this.consumers.disconnect(serviceId, projectEnvironmentId);
      if (service) lines.push({ ...named(service), outcome: 'disconnected', serviceNotified: true });
    }

    return lines;
  }

  private async putBackOne(
    service: RegisteredService,
    projectEnvironmentId: string,
    configuration: StoredProjectConfiguration
  ): Promise<ProjectConfigurationRestoreLine> {
    const { serviceNotified } = await this.saves.putBack(service, projectEnvironmentId, () =>
      this.store.putBack(service, projectEnvironmentId, configuration.values)
    );
    return { ...named(service), outcome: 'restored', serviceNotified };
  }

  private async servicesOf(projectEnvironmentId: string): Promise<readonly RegisteredService[]> {
    const [row] = await db
      .select({ tenantId: projects.tenantId })
      .from(projectEnvironments)
      .innerJoin(projects, eq(projects.id, projectEnvironments.projectId))
      .where(eq(projectEnvironments.id, projectEnvironmentId));
    return row?.tenantId ? this.registry.listForTenant(row.tenantId) : this.registry.list();
  }
}

function named(service: RegisteredService) {
  return {
    kind: 'project-configuration',
    service: service.slug,
    displayName: service.manifest.displayName,
  } as const;
}
