import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { db } from '../../../db';
import {
  externalServiceProjectConfigs,
  externalServices,
  projectEnvironments,
  projects,
  workspaces,
} from '../../../db/schema';
import { ProjectEventsService } from '../../project/project-events.service';
import { isProjectAccessible, loadVisibilityViewer } from '../../project/project-visibility';
import type { Transaction } from '../configuration/transaction';
import { ServiceRegistry } from '../registry/service-registry';
import { ownerOnlyRefusal, ProjectAccessBlocked } from './access-refusal';
import { ownersOfOwnerOnly } from './owner-only';

export interface MakeAvailableViewer {
  tenantId: string;
  userId: string;
  projectId: string;
}

export type MakeAvailableView =
  | { state: 'ready'; label: string; warning: string }
  | { state: 'personal-service-connected'; label: string; message: string };

export const NOT_OWNER_ONLY = 'not-owner-only';
export const PERSONAL_SERVICE_CONNECTED = 'personal-service-connected';

function audienceOf(workspaceName: string | null): string {
  return workspaceName ?? 'your Organization';
}

function listed(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

function connectedMessage(serviceNames: readonly string[]): string {
  return `Disconnect ${listed(serviceNames)} in every environment first.`;
}

@Injectable()
export class MakeAvailable {
  constructor(
    private readonly registry: ServiceRegistry,
    private readonly projectEvents: ProjectEventsService
  ) {}

  async view(viewer: MakeAvailableViewer): Promise<MakeAvailableView> {
    await this.assertOwner(viewer);
    const audience = audienceOf(await this.workspaceNameOf(viewer.projectId));
    const label = `Make available to ${audience} again`;
    const connected = await this.connectedPersonalServices(db, viewer);
    if (connected.length > 0) {
      return { state: 'personal-service-connected', label, message: await this.connectedMessage(viewer, connected) };
    }
    return {
      state: 'ready',
      label,
      warning: `Everyone in ${audience} will see this Project's chats, files and App data, including anything that came from your personal accounts.`,
    };
  }

  async run(viewer: MakeAvailableViewer): Promise<void> {
    await this.assertOwner(viewer);
    const connected = await db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ owner: projects.ownerOnlyUserId })
        .from(projects)
        .where(eq(projects.id, viewer.projectId))
        .for('update');
      if (locked?.owner !== viewer.userId) throw notOwnerOnly();
      const stillConnected = await this.connectedPersonalServices(tx, viewer);
      if (stillConnected.length === 0) {
        await tx.update(projects).set({ ownerOnlyUserId: null }).where(eq(projects.id, viewer.projectId));
      }
      return stillConnected;
    });
    if (connected.length > 0) {
      throw new ConflictException({
        code: PERSONAL_SERVICE_CONNECTED,
        message: await this.connectedMessage(viewer, connected),
      });
    }
    await this.projectEvents.publish(viewer.projectId);
  }

  private async assertOwner(viewer: MakeAvailableViewer): Promise<void> {
    const visibility = await loadVisibilityViewer(viewer.tenantId, viewer.userId);
    if (!(await isProjectAccessible(visibility, viewer.projectId))) {
      throw new NotFoundException(`Project ${viewer.projectId} not found`);
    }
    const owner = (await ownersOfOwnerOnly([viewer.projectId])).get(viewer.projectId);
    if (!owner) throw notOwnerOnly();
    if (owner.userId !== viewer.userId) throw new ProjectAccessBlocked([ownerOnlyRefusal(owner.name)]);
  }

  private async workspaceNameOf(projectId: string): Promise<string | null> {
    const [row] = await db
      .select({ name: workspaces.name })
      .from(projects)
      .innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
      .where(eq(projects.id, projectId));
    return row?.name ?? null;
  }

  private connectedPersonalServices(
    executor: typeof db | Transaction,
    viewer: MakeAvailableViewer
  ): Promise<{ id: string; slug: string }[]> {
    return executor
      .selectDistinct({ id: externalServices.id, slug: externalServices.slug })
      .from(externalServiceProjectConfigs)
      .innerJoin(projectEnvironments, eq(projectEnvironments.id, externalServiceProjectConfigs.projectEnvironmentId))
      .innerJoin(externalServices, eq(externalServices.id, externalServiceProjectConfigs.externalServiceId))
      .where(and(eq(projectEnvironments.projectId, viewer.projectId), eq(externalServices.mode, 'personal')));
  }

  private async connectedMessage(
    viewer: MakeAvailableViewer,
    connected: readonly { id: string; slug: string }[]
  ): Promise<string> {
    const names = new Map(
      (await this.registry.listForTenant(viewer.tenantId)).map((service) => [service.id, service.manifest.displayName])
    );
    return connectedMessage(
      connected.map((row) => names.get(row.id) ?? row.slug).toSorted((a, b) => a.localeCompare(b))
    );
  }
}

function notOwnerOnly(): ConflictException {
  return new ConflictException({ code: NOT_OWNER_ONLY, message: 'This Project is not Owner-only.' });
}
