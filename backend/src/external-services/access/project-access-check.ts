import { Injectable, Logger } from '@nestjs/common';
import type { AccessAnswer } from '@opsiforce/external-service-sdk/server';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../../../db';
import {
  environments,
  externalServiceConfigs,
  externalServiceProjectConfigs,
  externalServices,
  projectEnvironments,
  projects,
} from '../../../db/schema';
import { ProjectAccess, type ProjectViewer } from '../../project/project-access';
import { governedByExternalServiceAmong } from '../../project/project-visibility';
import type { ConfigurationValues } from '../configuration/configuration-values';
import { ConfigurationDelivery } from '../configuration/configuration-delivery';
import { servableOrNone } from '../registry/custom-service-catalog';
import { ServiceRegistry, type RegisteredService } from '../registry/service-registry';
import { errorMessage } from '../../common/error-message';
import {
  couldNotCheckMessage,
  notAllowedToUseMessage,
  ownerOnlyRefusal,
  ProjectAccessBlocked,
  type AccessRefusal,
  type ProjectAccessAnswer,
  type SidebarAccess,
} from './access-refusal';
import { AccessQuestions } from './access-questions';
import { allowedToUseAmong } from './allowed-users';
import { ownersOfOwnerOnly } from './owner-only';
import { RememberedAccessAnswers } from './remembered-access-answers';

interface Connection {
  projectId: string;
  serviceId: string;
  origin: 'built_in' | 'custom';
  slug: string;
  projectEnvironmentId: string;
  environment: string;
  values: ConfigurationValues;
  rememberedAs: string;
}

const serviceHome = alias(projectEnvironments, 'service_home');
const builderChat = alias(projects, 'builder_chat');

function timeIn(value: Date | null): string {
  return value?.toISOString() ?? '-';
}

function nameOf(service: RegisteredService | undefined, slug: string): string {
  return service?.manifest.displayName ?? slug;
}

@Injectable()
export class ProjectAccessCheck extends ProjectAccess {
  private readonly logger = new Logger(ProjectAccessCheck.name);
  private readonly asking = new Map<string, Promise<AccessAnswer | null>>();

  constructor(
    private readonly registry: ServiceRegistry,
    private readonly questions: AccessQuestions,
    private readonly delivery: ConfigurationDelivery,
    private readonly remembered: RememberedAccessAnswers
  ) {
    super();
  }

  async check(viewer: ProjectViewer, projectId: string): Promise<ProjectAccessAnswer> {
    const owner = (await ownersOfOwnerOnly([projectId])).get(projectId);
    if (owner && owner.userId !== viewer.userId) {
      return { state: 'blocked', reasons: [ownerOnlyRefusal(owner.name)] };
    }
    const connections = await this.connectionsOf([projectId]);
    if (connections.length === 0) return { state: 'allowed' };
    const allowed = await allowedToUseAmong(viewer.tenantId, viewer.userId, [
      ...new Set(connections.map((connection) => connection.serviceId)),
    ]);
    const services = await this.registeredServices(connections);
    const reasons: AccessRefusal[] = [];
    const refusedToUse = new Set<string>();
    for (const connection of connections) {
      if (allowed.has(connection.serviceId) || refusedToUse.has(connection.serviceId)) continue;
      refusedToUse.add(connection.serviceId);
      const serviceName = nameOf(services.get(connection.serviceId), connection.slug);
      reasons.push({
        serviceId: connection.serviceId,
        serviceName,
        kind: 'not-allowed-to-use',
        message: notAllowedToUseMessage(serviceName),
      });
    }
    const asked = connections.filter(
      (connection) => connection.origin === 'custom' && allowed.has(connection.serviceId)
    );
    const answers = await Promise.all(
      asked.map((connection) => this.answerFor(viewer, connection, services.get(connection.serviceId)))
    );
    reasons.push(...this.refusalsOf(asked, answers, services));
    return reasons.length === 0 ? { state: 'allowed' } : { state: 'blocked', reasons };
  }

  async assertCanOpen(viewer: ProjectViewer, projectId: string): Promise<void> {
    const access = await this.check(viewer, projectId);
    if (access.state === 'blocked') throw new ProjectAccessBlocked(access.reasons);
  }

  async assertCanDelete(viewer: ProjectViewer, projectId: string): Promise<void> {
    const access = await this.check(viewer, projectId);
    if (access.state === 'blocked' && !access.reasons.some((reason) => reason.kind === 'owner-only')) {
      throw new ProjectAccessBlocked(access.reasons);
    }
  }

  async assertCanMove(viewer: ProjectViewer, projectId: string): Promise<void> {
    const owner = (await ownersOfOwnerOnly([projectId])).get(projectId);
    if (owner && owner.userId !== viewer.userId) throw new ProjectAccessBlocked([ownerOnlyRefusal(owner.name)]);
  }

  async sidebarAccessOf(viewer: ProjectViewer, projectIds: readonly string[]): Promise<Map<string, SidebarAccess>> {
    const access = new Map(projectIds.map((id) => [id, 'unknown' as SidebarAccess]));
    const lockedOut = new Set<string>();
    for (const [projectId, owner] of await ownersOfOwnerOnly(projectIds)) {
      if (owner.userId === viewer.userId) continue;
      lockedOut.add(projectId);
      access.set(projectId, { ownerOnly: owner.name });
    }
    const connections = (await this.connectionsOf(projectIds)).filter(
      (connection) => !lockedOut.has(connection.projectId)
    );
    if (connections.length === 0) return access;
    const allowed = await allowedToUseAmong(viewer.tenantId, viewer.userId, [
      ...new Set(connections.map((connection) => connection.serviceId)),
    ]);
    for (const connection of connections) {
      const refused =
        !allowed.has(connection.serviceId) ||
        this.remembered.get(this.rememberedKey(viewer, connection))?.allowed === false;
      if (refused) access.set(connection.projectId, 'blocked');
    }
    return access;
  }

  private refusalsOf(
    asked: readonly Connection[],
    answers: readonly (AccessAnswer | null)[],
    services: ReadonlyMap<string, RegisteredService>
  ): AccessRefusal[] {
    const reasons: AccessRefusal[] = [];
    const unavailable = new Set<string>();
    const refusedMessages = new Set<string>();
    asked.forEach((connection, index) => {
      const answer = answers[index];
      const serviceName = nameOf(services.get(connection.serviceId), connection.slug);
      if (answer === null || answer === undefined) {
        if (unavailable.has(connection.serviceId)) return;
        unavailable.add(connection.serviceId);
        reasons.push({
          serviceId: connection.serviceId,
          serviceName,
          kind: 'unavailable',
          message: couldNotCheckMessage(serviceName),
        });
        return;
      }
      if (answer.allowed) return;
      const seen = `${connection.serviceId}|${answer.message}`;
      if (refusedMessages.has(seen)) return;
      refusedMessages.add(seen);
      reasons.push({ serviceId: connection.serviceId, serviceName, kind: 'not-allowed', message: answer.message });
    });
    return reasons;
  }

  private answerFor(
    viewer: ProjectViewer,
    connection: Connection,
    service: RegisteredService | undefined
  ): Promise<AccessAnswer | null> {
    const key = this.rememberedKey(viewer, connection);
    const remembered = this.remembered.get(key);
    if (remembered) return Promise.resolve(remembered);
    if (!service) return Promise.resolve(null);
    const inFlight = this.asking.get(key);
    if (inFlight) return inFlight;
    const answer = this.askAndRemember(viewer, connection, service, key).finally(() => this.asking.delete(key));
    this.asking.set(key, answer);
    return answer;
  }

  private async askAndRemember(
    viewer: ProjectViewer,
    connection: Connection,
    service: RegisteredService,
    key: string
  ): Promise<AccessAnswer | null> {
    try {
      const answer = await this.ask(viewer, connection, service);
      this.remembered.set(key, answer);
      return answer;
    } catch (error) {
      this.logger.warn(
        `canAccessProject of "${connection.slug}" for ${connection.projectEnvironmentId} couldn't answer: ${errorMessage(error)}`
      );
      return null;
    }
  }

  private ask(viewer: ProjectViewer, connection: Connection, service: RegisteredService): Promise<AccessAnswer> {
    const projectConfiguration = this.delivery.openedStored(
      service,
      connection.projectEnvironmentId,
      connection.values
    );
    return this.questions.ask(service, projectConfiguration, {
      tenantId: viewer.tenantId,
      projectId: connection.projectId,
      projectEnvironmentId: connection.projectEnvironmentId,
      environment: connection.environment,
      user: viewer.userId,
    });
  }

  private rememberedKey(viewer: ProjectViewer, connection: Connection): string {
    return `${viewer.userId}|${connection.serviceId}|${connection.projectEnvironmentId}|${connection.rememberedAs}`;
  }

  private async registeredServices(connections: readonly Connection[]): Promise<Map<string, RegisteredService>> {
    const services = new Map<string, RegisteredService>();
    for (const connection of connections) {
      if (services.has(connection.serviceId)) continue;
      const service = await servableOrNone(
        this.registry.byIdForEnvironment(connection.projectEnvironmentId, connection.serviceId)
      );
      if (service) services.set(connection.serviceId, service);
    }
    return services;
  }

  private async connectionsOf(projectIds: readonly string[]): Promise<Connection[]> {
    if (projectIds.length === 0) return [];
    const exempt = await governedByExternalServiceAmong(projectIds);
    const checked = projectIds.filter((id) => !exempt.has(id));
    if (checked.length === 0) return [];
    const rows = await db
      .select({
        projectId: projectEnvironments.projectId,
        serviceId: externalServiceProjectConfigs.externalServiceId,
        origin: externalServices.origin,
        slug: externalServices.slug,
        projectEnvironmentId: externalServiceProjectConfigs.projectEnvironmentId,
        environment: environments.slug,
        values: externalServiceProjectConfigs.values,
        projectConfigurationUpdatedAt: externalServiceProjectConfigs.updatedAt,
        serviceConfigurationUpdatedAt: externalServiceConfigs.updatedAt,
        serviceHomeId: serviceHome.id,
        deployedVersion: serviceHome.deployedCommitSha,
        serviceDisabled: builderChat.disabled,
      })
      .from(externalServiceProjectConfigs)
      .innerJoin(projectEnvironments, eq(projectEnvironments.id, externalServiceProjectConfigs.projectEnvironmentId))
      .innerJoin(externalServices, eq(externalServices.id, externalServiceProjectConfigs.externalServiceId))
      .leftJoin(environments, eq(environments.id, projectEnvironments.environmentId))
      .leftJoin(
        externalServiceConfigs,
        and(
          eq(externalServiceConfigs.externalServiceId, externalServices.id),
          sql`${externalServiceConfigs.tenantId} is not distinct from ${externalServices.tenantId}`,
          isNull(externalServiceConfigs.environment)
        )
      )
      .leftJoin(builderChat, eq(builderChat.id, externalServices.builderChatId))
      .leftJoin(
        serviceHome,
        and(
          eq(serviceHome.projectId, externalServices.builderChatId),
          eq(serviceHome.environmentId, externalServices.defaultEnvironmentId)
        )
      )
      .where(inArray(projectEnvironments.projectId, checked));
    return rows.flatMap((row) => {
      if (row.origin === 'custom' && (row.serviceDisabled !== false || row.serviceHomeId === null)) return [];
      return [
        {
          projectId: row.projectId,
          serviceId: row.serviceId,
          origin: row.origin,
          slug: row.slug,
          projectEnvironmentId: row.projectEnvironmentId,
          environment: row.environment ?? 'default',
          values: row.values,
          rememberedAs: [
            timeIn(row.projectConfigurationUpdatedAt),
            timeIn(row.serviceConfigurationUpdatedAt),
            row.deployedVersion ?? '-',
          ].join('|'),
        },
      ];
    });
  }
}
