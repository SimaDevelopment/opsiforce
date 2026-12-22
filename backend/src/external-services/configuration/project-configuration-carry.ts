import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { db } from '../../../db';
import { projectEnvironments, projects } from '../../../db/schema';
import { errorMessage } from '../../common/error-message';
import type { ProjectViewer } from '../../project/project-access';
import { SecretUnreadableError } from '../../sealing/secret-sealer';
import { ConfigurationNotAllowed, ConfigurationWriteCheck } from '../access/configuration-write-check';
import type { PlatformCallTarget } from '../gate/service-dispatcher';
import { ServiceRegistry, type RegisteredService } from '../registry/service-registry';
import { ConfigurationDelivery } from './configuration-delivery';
import type { ConfigurationValues } from './configuration-values';
import { ConfigurationSaves } from './configuration-saves';
import { ProjectConfigurationStore } from './project-configuration.store';

export type ProjectConfigurationCarryLine =
  | {
      kind: 'project-configuration';
      service: string;
      displayName: string;
      outcome: 'carried';
    }
  | { kind: 'project-configuration'; service: string; displayName: string; outcome: 'failed'; code: string };

export type CarryTarget = Omit<PlatformCallTarget, 'tenantId' | 'user'>;

export interface CarryCheck {
  publisher: ProjectViewer;
  target: CarryTarget;
}

export interface CarryChoice {
  id: string;
  name: string;
  targetHasOwn: boolean;
}

@Injectable()
export class ProjectConfigurationCarry {
  private readonly logger = new Logger(ProjectConfigurationCarry.name);

  constructor(
    private readonly registry: ServiceRegistry,
    private readonly store: ProjectConfigurationStore,
    private readonly saves: ConfigurationSaves,
    private readonly writeCheck: ConfigurationWriteCheck,
    private readonly delivery: ConfigurationDelivery
  ) {}

  async choices(sourceEnvironmentId: string, targetEnvironmentId: string | null): Promise<CarryChoice[]> {
    const targetOwn = new Set(targetEnvironmentId ? await this.store.configuredServiceIds(targetEnvironmentId) : []);
    return (await this.configuredServices(sourceEnvironmentId)).map((service) => ({
      id: service.id,
      name: service.manifest.displayName,
      targetHasOwn: targetOwn.has(service.id),
    }));
  }

  async assertCarriable(
    publisher: ProjectViewer,
    sourceEnvironmentId: string,
    target: CarryTarget,
    chosenServiceIds: readonly string[] | null
  ): Promise<void> {
    if (sourceEnvironmentId === target.projectEnvironmentId) return;
    for (const service of await this.chosenServices(
      sourceEnvironmentId,
      target.projectEnvironmentId,
      chosenServiceIds
    )) {
      const source = await this.store.read(service, sourceEnvironmentId);
      await this.assertAllowed(
        { publisher, target },
        service,
        this.delivery.forStoredProject(service, { projectEnvironmentId: sourceEnvironmentId, values: source.values })
      );
    }
  }

  async carry(
    sourceEnvironmentId: string,
    targetEnvironmentId: string,
    chosenServiceIds: readonly string[] | null,
    check: CarryCheck | null = null
  ): Promise<ProjectConfigurationCarryLine[]> {
    if (sourceEnvironmentId === targetEnvironmentId) return [];
    const lines: ProjectConfigurationCarryLine[] = [];
    for (const service of await this.chosenServices(sourceEnvironmentId, targetEnvironmentId, chosenServiceIds)) {
      const line = await this.carryService(service, sourceEnvironmentId, targetEnvironmentId, check);
      if (line) lines.push(line);
    }
    return lines;
  }

  private async assertAllowed(
    { publisher, target }: CarryCheck,
    service: RegisteredService,
    projectConfiguration: ConfigurationValues
  ): Promise<void> {
    const refusal = await this.writeCheck.refusalOf({
      writer: publisher,
      service,
      caller: target,
      projectConfiguration,
    });
    if (refusal) {
      throw new ConfigurationNotAllowed({ ...refusal, message: `${service.manifest.displayName}: ${refusal.message}` });
    }
  }

  private async chosenServices(
    sourceEnvironmentId: string,
    targetEnvironmentId: string,
    chosenServiceIds: readonly string[] | null
  ): Promise<RegisteredService[]> {
    const targetOwn = new Set(await this.store.configuredServiceIds(targetEnvironmentId));
    const chosen = (service: RegisteredService) =>
      chosenServiceIds ? chosenServiceIds.includes(service.id) : !targetOwn.has(service.id);
    return (await this.configuredServices(sourceEnvironmentId)).filter(chosen);
  }

  private async configuredServices(projectEnvironmentId: string): Promise<RegisteredService[]> {
    const configured = new Set(await this.store.configuredServiceIds(projectEnvironmentId));
    return (await this.servicesOf(projectEnvironmentId)).filter((service) => configured.has(service.id));
  }

  private async servicesOf(projectEnvironmentId: string): Promise<readonly RegisteredService[]> {
    const [row] = await db
      .select({ tenantId: projects.tenantId })
      .from(projectEnvironments)
      .innerJoin(projects, eq(projects.id, projectEnvironments.projectId))
      .where(eq(projectEnvironments.id, projectEnvironmentId));
    return row?.tenantId ? this.registry.listForTenant(row.tenantId) : this.registry.list();
  }

  private async carryService(
    service: RegisteredService,
    sourceEnvironmentId: string,
    targetEnvironmentId: string,
    check: CarryCheck | null
  ): Promise<ProjectConfigurationCarryLine | null> {
    const named = {
      kind: 'project-configuration',
      service: service.slug,
      displayName: service.manifest.displayName,
    } as const;
    try {
      const carried = await this.saves.carried(service, sourceEnvironmentId, targetEnvironmentId, () =>
        this.store.carry(
          service,
          sourceEnvironmentId,
          targetEnvironmentId,
          check
            ? (source) =>
                this.assertAllowed(check, service, this.delivery.openedStored(service, sourceEnvironmentId, source))
            : undefined
        )
      );
      if (!carried) return null;
      return { ...named, outcome: 'carried' };
    } catch (err) {
      this.logger.warn(
        `Carrying the ${service.slug} Project configuration from ${sourceEnvironmentId} to ${targetEnvironmentId} failed: ${errorMessage(err)}`
      );
      const code =
        err instanceof SecretUnreadableError
          ? err.code
          : err instanceof ConfigurationNotAllowed
            ? 'not-allowed'
            : 'carry-failed';
      return { ...named, outcome: 'failed', code };
    }
  }
}
