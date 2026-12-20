import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ValueLabels } from '@opsiforce/external-service-sdk/platform';
import {
  verifyCallerIdentity,
  type AccountOwner,
  type CalledForm,
  type WithheldAccount,
} from '@opsiforce/external-service-sdk/server';
import { and, eq } from 'drizzle-orm';
import { db } from '../../../db';
import { externalServiceProjectConfigs, externalServices, projectEnvironments, projects } from '../../../db/schema';
import { GatewayKeyService } from '../../gateway/gateway-key.service';
import { keepsRecords } from '../calls/records-switch';
import { GateCallers, NO_TENANT_CLAIM, type GateCaller } from '../gate/gate-caller';
import { laneReceivers } from '../inbound/event-receivers';
import { servableOrNone } from '../registry/custom-service-catalog';
import { ServiceRegistry, type RegisteredService } from '../registry/service-registry';
import { accountLinkOf } from './account-links';
import { ConfigurationDelivery } from './configuration-delivery';
import { OwnerAccounts, type OwnerAccount } from './owner-accounts';
import { OAuthRefresh, type RefreshRequest } from '../oauth/oauth-refresh';
import { callersOwner, reconnectRequiredKeys, type ConfigurationValues } from './configuration-values';
import { ProjectConfigurationStore, projectConfigurationFromStored } from './project-configuration.store';
import { ServiceConfigurationStore } from './service-configuration.store';
import { configuredPublicUrl } from './webhook-url';

export interface FetchedConfiguration {
  serviceConfiguration: ConfigurationValues;
  projectConfiguration: ConfigurationValues | null;
  userConfiguration?: ConfigurationValues | null;
  withheld?: WithheldAccount;
  owner?: AccountOwner | null;
  accountsLink?: string;
  missing: { serviceForm: string[]; projectForm: string[]; userForm?: string[] };
  settingsLink?: string;
  valueLabels?: ValueLabels;
  keepsRecords?: false;
}

const NO_FORCED_REFRESH: RefreshRequest = { force: false };

export interface AskingEnvironment {
  tenantId: string;
  projectEnvironmentId?: string;
  user?: string;
  form?: CalledForm;
}

type AskingCaller = Omit<AskingEnvironment, 'tenantId'>;

export interface FetchedProjectConfiguration {
  projectId: string;
  projectEnvironmentId: string;
  projectConfiguration: ConfigurationValues;
  owner: string | null;
}

export interface FetchedUserConfiguration {
  owner: AccountOwner | null;
  userConfiguration: ConfigurationValues | null;
  withheld?: WithheldAccount;
  missing: { userForm: string[] };
}

export class ConfigurationFetchRefused extends Error {
  constructor(
    readonly status: 401 | 403 | 404,
    message: string
  ) {
    super(message);
  }
}

export function settingsLinkOf(
  publicUrl: string,
  caller: { tenant: string; projectId: string; projectEnvironmentId: string },
  slug: string
): string {
  const link = `${publicUrl}/projects/${encodeURIComponent(caller.projectId)}?configure=${encodeURIComponent(slug)}&tenant=${encodeURIComponent(caller.tenant)}`;
  return caller.projectEnvironmentId === caller.projectId
    ? link
    : `${link}&environment=${encodeURIComponent(caller.projectEnvironmentId)}`;
}

@Injectable()
export class ConfigurationFetch {
  private readonly publicUrl: string;

  constructor(
    config: ConfigService,
    private readonly keys: GatewayKeyService,
    private readonly callers: GateCallers,
    private readonly registry: ServiceRegistry,
    private readonly serviceConfigurations: ServiceConfigurationStore,
    private readonly projectConfigurations: ProjectConfigurationStore,
    private readonly delivery: ConfigurationDelivery,
    private readonly ownerAccounts: OwnerAccounts,
    private readonly oauthRefresh: OAuthRefresh
  ) {
    this.publicUrl = configuredPublicUrl(config);
  }

  async forPod(
    podKey: string | null,
    callerIdentity: string | undefined,
    refresh: RefreshRequest = NO_FORCED_REFRESH
  ): Promise<FetchedConfiguration> {
    const copy = await this.copyOf(podKey);
    const asking = this.callerOf(callerIdentity, podKey ?? '');
    return this.forCopy(
      copy,
      asking === null ? null : { tenantId: copy.tenantId ?? NO_TENANT_CLAIM, ...asking },
      refresh
    );
  }

  async forCopy(
    copy: RegisteredService,
    asking: AskingEnvironment | null,
    refresh: RefreshRequest = NO_FORCED_REFRESH
  ): Promise<FetchedConfiguration> {
    const caller =
      asking?.projectEnvironmentId === undefined
        ? null
        : await this.callers.byProjectEnvironment(asking.tenantId, asking.projectEnvironmentId);
    if (asking?.projectEnvironmentId !== undefined && !caller) {
      throw new ConfigurationFetchRefused(403, 'The Caller identity names no ProjectEnvironment of this Organization.');
    }

    const owner = callersOwner(copy);
    await this.oauthRefresh.refresh({ level: 'service', service: copy, owner }, refresh);
    const serviceRead = await this.serviceConfigurations.read(copy, owner);
    const projectRead = caller ? await this.projectConfigurations.read(copy, caller.projectEnvironmentId) : null;
    const stored =
      caller && projectRead?.saved ? { projectEnvironmentId: caller.projectEnvironmentId, ...projectRead } : null;
    const opened = this.delivery.forFetch({
      service: copy,
      owner,
      serviceConfiguration: serviceRead.values,
      projectConfigurations: stored ? [stored] : [],
    });
    const account = asking === null ? null : await this.accountFor(copy, asking, caller, refresh);
    return {
      serviceConfiguration: opened.serviceConfiguration,
      projectConfiguration: opened.projectConfigurations[0]?.values ?? null,
      missing: {
        serviceForm: [...serviceRead.missing, ...reconnectRequiredKeys(serviceRead.values)],
        projectForm: stored?.missing ?? [],
        ...(account ? { userForm: account.missing } : {}),
      },
      ...(caller ? { settingsLink: settingsLinkOf(this.publicUrl, caller, copy.slug) } : {}),
      ...(stored ? { valueLabels: stored.labels } : {}),
      ...(keepsRecords(copy) ? {} : { keepsRecords: false as const }),
      ...(account ? account.fetched : {}),
    };
  }

  private async accountFor(
    copy: RegisteredService,
    asking: AskingEnvironment,
    caller: GateCaller | null,
    refresh: RefreshRequest
  ): Promise<{ fetched: Partial<FetchedConfiguration>; missing: string[] } | null> {
    if (copy.mode !== 'personal') return null;
    const account = await this.accountOf(copy, asking, caller, refresh);
    if (account === null) return null;
    const tenant = caller?.tenant ?? (await this.callers.tenantNameOf(asking.tenantId));
    return {
      fetched: { owner: account.owner, accountsLink: this.accountsLinkOf(copy, tenant), ...this.opened(copy, account) },
      missing: account.userConfiguration === null ? account.missing : [],
    };
  }

  private accountOf(
    copy: RegisteredService,
    asking: AskingEnvironment,
    caller: GateCaller | null,
    refresh: RefreshRequest
  ): Promise<OwnerAccount> | null {
    if (asking.user !== undefined && (caller === null || asking.form === 'projectForm')) {
      return this.ownerAccounts.of(copy, asking.tenantId, asking.user, refresh);
    }
    if (caller === null) return null;
    return copy.home?.lane === 'development'
      ? this.ownerAccounts.ofDevelopmentTester(copy, asking.tenantId, refresh)
      : this.ownerAccounts.ofProject(copy, asking.tenantId, caller.projectId, refresh);
  }

  private opened(copy: RegisteredService, account: OwnerAccount): Partial<FetchedConfiguration> {
    if (account.userConfiguration === null) return { userConfiguration: null, withheld: account.withheld };
    return { userConfiguration: this.delivery.forUserFetch(copy, account.place, account.userConfiguration) };
  }

  private accountsLinkOf(copy: RegisteredService, tenant: string | null): string {
    const link = `${this.publicUrl}${accountLinkOf(copy)}`;
    return tenant === null ? link : `${link}&tenant=${encodeURIComponent(tenant)}`;
  }

  async userConfigurationFor(
    podKey: string | null,
    userId: string,
    refresh: RefreshRequest = NO_FORCED_REFRESH
  ): Promise<FetchedUserConfiguration> {
    const copy = await this.copyOf(podKey);
    if (copy.mode !== 'personal' || copy.tenantId === null) {
      throw new ConfigurationFetchRefused(404, 'This service has no User configurations: it is not Personal.');
    }
    return this.userConfigurationOf(copy, copy.tenantId, userId, refresh);
  }

  async userConfigurationOf(
    copy: RegisteredService,
    tenantId: string,
    userId: string,
    refresh: RefreshRequest = NO_FORCED_REFRESH
  ): Promise<FetchedUserConfiguration> {
    const account = await this.ownerAccounts.of(copy, tenantId, userId, refresh);
    if (account.userConfiguration !== null) {
      return {
        owner: account.owner,
        userConfiguration: this.delivery.forUserFetch(copy, account.place, account.userConfiguration),
        missing: { userForm: [] },
      };
    }
    return {
      owner: account.withheld === 'owner-not-member' ? null : account.owner,
      userConfiguration: null,
      withheld: account.withheld,
      missing: { userForm: account.missing },
    };
  }

  async projectConfigurationsFor(podKey: string | null): Promise<FetchedProjectConfiguration[]> {
    return this.projectConfigurationsOf(await this.copyOf(podKey));
  }

  async projectConfigurationsOf(copy: RegisteredService): Promise<FetchedProjectConfiguration[]> {
    const rows = await db
      .select({
        projectId: projectEnvironments.projectId,
        projectEnvironmentId: externalServiceProjectConfigs.projectEnvironmentId,
        values: externalServiceProjectConfigs.values,
        ownerOnlyUserId: projects.ownerOnlyUserId,
      })
      .from(externalServiceProjectConfigs)
      .innerJoin(projectEnvironments, eq(projectEnvironments.id, externalServiceProjectConfigs.projectEnvironmentId))
      .innerJoin(projects, eq(projects.id, projectEnvironments.projectId))
      .where(and(eq(externalServiceProjectConfigs.externalServiceId, copy.id), ...laneReceivers(copy)));
    const opened = this.delivery.forFetch({
      service: copy,
      owner: callersOwner(copy),
      serviceConfiguration: {},
      projectConfigurations: rows.map((row) => ({
        projectEnvironmentId: row.projectEnvironmentId,
        values: projectConfigurationFromStored(copy, row.values).values,
      })),
    });
    return rows.map((row, index) => ({
      projectId: row.projectId,
      projectEnvironmentId: row.projectEnvironmentId,
      projectConfiguration: opened.projectConfigurations[index]?.values ?? {},
      owner: copy.mode === 'personal' ? row.ownerOnlyUserId : null,
    }));
  }

  callerOf(callerIdentity: string | undefined, podKey: string): AskingCaller | null {
    if (callerIdentity === undefined || callerIdentity === '') return null;
    const caller = verifyCallerIdentity(callerIdentity, podKey);
    if (!caller) throw new ConfigurationFetchRefused(401, 'The Caller identity is not valid for this pod.');
    const user = caller.kind === 'platform' ? caller.user : undefined;
    if (caller.projectEnvironmentId === undefined && user === undefined) return null;
    return {
      ...(caller.projectEnvironmentId === undefined ? {} : { projectEnvironmentId: caller.projectEnvironmentId }),
      ...(user === undefined ? {} : { user }),
      ...(caller.form === undefined ? {} : { form: caller.form }),
    };
  }

  async copyOf(podKey: string | null): Promise<RegisteredService> {
    const identity = podKey === null ? null : await this.keys.validateToken(podKey);
    if (!identity?.projectEnvironmentId || !identity.tenantId) {
      throw new ConfigurationFetchRefused(401, "Send the pod's Gateway Key: Authorization: Bearer gw-…");
    }
    const [row] = await db
      .select({
        id: externalServices.id,
        isDevelopment: projectEnvironments.isDefault,
        environmentId: projectEnvironments.environmentId,
      })
      .from(externalServices)
      .innerJoin(projectEnvironments, eq(projectEnvironments.projectId, externalServices.builderChatId))
      .where(
        and(
          eq(projectEnvironments.id, identity.projectEnvironmentId),
          eq(externalServices.tenantId, identity.tenantId),
          eq(externalServices.origin, 'custom')
        )
      );
    const copy = !row
      ? null
      : row.isDevelopment
        ? await servableOrNone(this.registry.development(row.id))
        : row.environmentId
          ? await servableOrNone(this.registry.publishedAt(row.id, row.environmentId))
          : null;
    if (!copy) throw new ConfigurationFetchRefused(403, 'This Gateway Key belongs to no copy of an External Service.');
    return copy;
  }
}
