import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../../../db';
import { projects, users } from '../../../db/schema';
import { countOfOthersWhoSee } from '../../project/project-visibility';
import { makeOwnerOnly, personNameOf } from '../access/owner-only';
import type { RegisteredService } from '../registry/service-registry';
import { accountLinkOf } from './account-links';
import { callersOwner } from './configuration-values';
import type { Transaction } from './transaction';
import { UserConfigurationStore } from './user-configuration.store';

type ConnectRefusal =
  | { state: 'creator-only'; message: string }
  | { state: 'account-required'; message: string; accountsLink: string };

export type PersonalConnect = { state: 'ready'; warning: string | null } | ConnectRefusal;

export interface PersonalConnector {
  tenantId: string;
  userId: string;
  projectId: string;
}

interface ProjectFacts {
  createdBy: string | null;
  creatorName: string;
  kind: string | null;
  ownerOnly: boolean;
}

export const PERSONAL_SERVICE_CREATOR_ONLY = 'personal-service-creator-only';
export const USER_CONFIGURATION_REQUIRED = 'user-configuration-required';

const creator = alias(users, 'creator');

function creatorOnlyMessage(creatorName: string): string {
  return `Only ${creatorName}, who created this Project, can connect personal services here. Duplicate it to use your own account.`;
}

function accountRequiredMessage(service: RegisteredService): string {
  return `Connect your ${service.manifest.displayName} account first`;
}

function peopleWhoLoseAccess(count: number): string {
  return count === 1
    ? '1 person who can open it now will lose access'
    : `${count} people who can open it now will lose access`;
}

function ownerOnlyWarning(losingAccess: number): string {
  const opensOnlyForYou = 'This Project will open only for you, in every environment.';
  return losingAccess === 0
    ? opensOnlyForYou
    : `${opensOnlyForYou} ${peopleWhoLoseAccess(losingAccess)}, including its chats.`;
}

@Injectable()
export class PersonalConnections {
  constructor(private readonly userConfigurations: UserConfigurationStore) {}

  async connectOf(connector: PersonalConnector, service: RegisteredService): Promise<PersonalConnect | null> {
    if (service.mode !== 'personal') return null;
    const project = await this.factsOf(connector.projectId);
    const refusal = await this.refusalFor(connector, service, project);
    if (refusal) return refusal;
    if (project.kind !== null || project.ownerOnly) return { state: 'ready', warning: null };
    const losingAccess = await countOfOthersWhoSee(connector.tenantId, connector.projectId, connector.userId);
    return { state: 'ready', warning: ownerOnlyWarning(losingAccess) };
  }

  async admit(
    connector: PersonalConnector,
    service: RegisteredService
  ): Promise<((tx: Transaction) => Promise<void>) | undefined> {
    if (service.mode !== 'personal') return undefined;
    const project = await this.factsOf(connector.projectId);
    const refusal = await this.refusalFor(connector, service, project);
    if (refusal?.state === 'creator-only') {
      throw new ForbiddenException({ code: PERSONAL_SERVICE_CREATOR_ONLY, message: refusal.message });
    }
    if (refusal?.state === 'account-required') {
      throw new ConflictException({
        code: USER_CONFIGURATION_REQUIRED,
        message: refusal.message,
        accountsLink: refusal.accountsLink,
      });
    }
    if (project.kind !== null) return undefined;
    return (tx) => makeOwnerOnly(tx, connector.projectId, connector.userId);
  }

  private async refusalFor(
    connector: PersonalConnector,
    service: RegisteredService,
    project: ProjectFacts
  ): Promise<ConnectRefusal | null> {
    if (project.kind === null && project.createdBy !== connector.userId) {
      return { state: 'creator-only', message: creatorOnlyMessage(project.creatorName) };
    }
    if (await this.hasCompleteAccount(connector, service)) return null;
    return {
      state: 'account-required',
      message: accountRequiredMessage(service),
      accountsLink: accountLinkOf(service),
    };
  }

  private async hasCompleteAccount(connector: PersonalConnector, service: RegisteredService): Promise<boolean> {
    const account = await this.userConfigurations.read(service, {
      tenantId: connector.tenantId,
      userId: connector.userId,
      environment: callersOwner(service).environment,
    });
    return account.saved && account.missing.length === 0;
  }

  private async factsOf(projectId: string): Promise<ProjectFacts> {
    const [row] = await db
      .select({
        createdBy: projects.createdBy,
        kind: projects.kind,
        ownerOnlyUserId: projects.ownerOnlyUserId,
        displayName: creator.displayName,
        email: creator.email,
      })
      .from(projects)
      .leftJoin(creator, eq(creator.id, projects.createdBy))
      .where(eq(projects.id, projectId));
    if (!row) throw new Error(`Project ${projectId} has no row`);
    return {
      createdBy: row.createdBy,
      creatorName: personNameOf(row),
      kind: row.kind,
      ownerOnly: row.ownerOnlyUserId !== null,
    };
  }
}
