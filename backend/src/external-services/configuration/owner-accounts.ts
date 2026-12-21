import { Injectable } from '@nestjs/common';
import type { AccountOwner, WithheldAccount } from '@opsiforce/external-service-sdk/server';
import { eq } from 'drizzle-orm';
import { db } from '../../../db';
import { projects, users } from '../../../db/schema';
import { isAllowedToUse } from '../access/allowed-users';
import { personNameOf } from '../access/owner-only';
import type { RegisteredService } from '../registry/service-registry';
import { OAuthRefresh, type RefreshRequest } from '../oauth/oauth-refresh';
import { callersOwner, reconnectRequiredKeys, type ConfigurationValues } from './configuration-values';
import { developmentTesterOf } from './development-testers';
import { tenantUsersAmong } from './user-pickers';
import { UserConfigurationStore, type UserConfigurationOwner } from './user-configuration.store';

export type OwnerAccount =
  | { owner: AccountOwner; place: UserConfigurationOwner; userConfiguration: ConfigurationValues }
  | { owner: AccountOwner | null; userConfiguration: null; withheld: WithheldAccount; missing: string[] };

@Injectable()
export class OwnerAccounts {
  constructor(
    private readonly userConfigurations: UserConfigurationStore,
    private readonly oauthRefresh: OAuthRefresh
  ) {}

  async ofProject(
    service: RegisteredService,
    tenantId: string,
    projectId: string,
    refresh: RefreshRequest | null = null
  ): Promise<OwnerAccount> {
    const [row] = await db
      .select({ ownerId: projects.ownerOnlyUserId })
      .from(projects)
      .where(eq(projects.id, projectId));
    return this.of(service, tenantId, row?.ownerId ?? null, refresh);
  }

  async ofDevelopmentTester(
    service: RegisteredService,
    tenantId: string,
    refresh: RefreshRequest | null = null
  ): Promise<OwnerAccount> {
    return this.of(service, tenantId, (await developmentTesterOf(service.id))?.userId ?? null, refresh);
  }

  async of(
    service: RegisteredService,
    tenantId: string,
    userId: string | null,
    refresh: RefreshRequest | null = null
  ): Promise<OwnerAccount> {
    const owner = userId === null ? null : await this.ownerNamed(userId);
    if (owner === null) return { owner: null, userConfiguration: null, withheld: 'not-connected', missing: [] };
    const withheld = await this.withheldFrom(service, tenantId, owner.user);
    if (withheld) return { owner, userConfiguration: null, withheld, missing: [] };
    const place: UserConfigurationOwner = {
      tenantId,
      userId: owner.user,
      environment: callersOwner(service).environment,
    };
    if (refresh !== null) await this.oauthRefresh.refresh({ level: 'user', service, owner: place }, refresh);
    const account = await this.userConfigurations.read(service, place);
    if (!account.saved) return { owner, userConfiguration: null, withheld: 'not-connected', missing: [] };
    if (reconnectRequiredKeys(account.values).length > 0) {
      return { owner, userConfiguration: null, withheld: 'reconnect-required', missing: [] };
    }
    if (account.missing.length > 0) {
      return { owner, userConfiguration: null, withheld: 'needs-attention', missing: account.missing };
    }
    return { owner, place, userConfiguration: account.values };
  }

  private async withheldFrom(
    service: RegisteredService,
    tenantId: string,
    userId: string
  ): Promise<WithheldAccount | null> {
    if (!(await tenantUsersAmong(db, tenantId, [userId])).has(userId)) return 'owner-not-member';
    if (!(await isAllowedToUse(tenantId, userId, service.id))) return 'owner-not-allowed';
    return null;
  }

  private async ownerNamed(userId: string): Promise<AccountOwner | null> {
    const [row] = await db
      .select({ id: users.id, displayName: users.displayName, email: users.email })
      .from(users)
      .where(eq(users.id, userId));
    return row ? { user: row.id, name: personNameOf(row) } : null;
  }
}
