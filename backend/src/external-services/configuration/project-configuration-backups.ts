import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { db } from '../../../db';
import { projectEnvironments, projects } from '../../../db/schema';
import type { ProjectViewer } from '../../project/project-access';
import { ConfigurationNotAllowed, ConfigurationWriteCheck } from '../access/configuration-write-check';
import { makeOwnerOnlyToCreator } from '../access/owner-only';
import type { PlatformCallTarget } from '../gate/service-dispatcher';
import { ServiceRegistry, type RegisteredService } from '../registry/service-registry';
import { ConfigurationDelivery } from './configuration-delivery';
import { ConfigurationSaves } from './configuration-saves';
import { PersonalConnections } from './personal-connections';
import { ProjectConfigurationStore, type StoredProjectConfiguration } from './project-configuration.store';
import { ServiceConsumers } from './service-consumers';
import type { Transaction } from './transaction';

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
    private readonly delivery: ConfigurationDelivery,
    private readonly personalConnections: PersonalConnections
  ) {}

  async assertRestorable(
    restorer: ProjectViewer,
    target: Omit<PlatformCallTarget, 'tenantId' | 'user'>,
    backedUp: readonly StoredProjectConfiguration[]
  ): Promise<void> {
    const { services } = await this.servicesOf(target.projectEnvironmentId);
    for (const configuration of backedUp) {
      const service = services.get(configuration.serviceId);
      if (!service) continue;
      await this.personalConnections.admit({ ...restorer, projectId: target.projectId }, service);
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
    const { projectId, services } = await this.servicesOf(projectEnvironmentId);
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
      lines.push(await this.putBackOne(service, projectId, projectEnvironmentId, configuration));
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
    projectId: string,
    projectEnvironmentId: string,
    configuration: StoredProjectConfiguration
  ): Promise<ProjectConfigurationRestoreLine> {
    const lockFirst =
      service.mode === 'personal' ? (tx: Transaction) => makeOwnerOnlyToCreator(tx, projectId) : undefined;
    const { serviceNotified } = await this.saves.putBack(service, projectEnvironmentId, () =>
      this.store.putBack(service, projectEnvironmentId, configuration.values, lockFirst)
    );
    return { ...named(service), outcome: 'restored', serviceNotified };
  }

  private async servicesOf(
    projectEnvironmentId: string
  ): Promise<{ projectId: string; services: Map<string, RegisteredService> }> {
    const [row] = await db
      .select({ projectId: projects.id, tenantId: projects.tenantId })
      .from(projectEnvironments)
      .innerJoin(projects, eq(projects.id, projectEnvironments.projectId))
      .where(eq(projectEnvironments.id, projectEnvironmentId));
    if (!row) throw new Error(`Project environment ${projectEnvironmentId} has no row`);
    const listed = row.tenantId ? await this.registry.listForTenant(row.tenantId) : this.registry.list();
    return { projectId: row.projectId, services: new Map(listed.map((service) => [service.id, service])) };
  }
}

function named(service: RegisteredService) {
  return {
    kind: 'project-configuration',
    service: service.slug,
    displayName: service.manifest.displayName,
  } as const;
}
