import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { OAuthField } from '@opsiforce/external-service-sdk';
import { valueFieldsOf } from '@opsiforce/external-service-sdk/platform';
import { db } from '../../../db';
import type { JsonObject } from '../../common/json';
import { SecretSealer } from '../../sealing/secret-sealer';
import { ConfigurationSaves } from '../configuration/configuration-saves';
import {
  sealedOAuthConnection,
  type ConfigurationOwner,
  type OAuthConnection,
} from '../configuration/configuration-values';
import type { HookFailure } from '../gate/hook-calls';
import { ServiceConfigurationStore } from '../configuration/service-configuration.store';
import type { Transaction } from '../configuration/transaction';
import { UserConfigurationSaveHooks } from '../configuration/user-configuration-save-hooks';
import { UserConfigurationStore, type UserConfigurationOwner } from '../configuration/user-configuration.store';
import { configuredPublicUrl } from '../configuration/webhook-url';
import type { RegisteredService } from '../registry/service-registry';
import { authorizeAddress, exchangeCode, OAuthProviderError, type OAuthClient } from './oauth-provider';
import { oauthClientOf, oauthPlaceOf } from './oauth-client';
import { OAuthStates, type ConsumedOAuthState } from './oauth-states';

export const OAUTH_CALLBACK_PATH = '/api/external-services/oauth/callback';

export type OAuthTarget =
  | { level: 'user'; service: RegisteredService; owner: UserConfigurationOwner }
  | { level: 'service'; service: RegisteredService; owner: ConfigurationOwner & { tenantId: string } };

export interface OAuthStart {
  authorizeUrl: string;
}

export type OAuthAnnouncement = () => Promise<HookFailure | null>;

function formOf(target: OAuthTarget) {
  return (target.level === 'user' ? target.service.manifest.userForm : target.service.manifest.serviceForm) ?? [];
}

export function oauthFieldOf(target: OAuthTarget, fieldKey: string): OAuthField {
  const field = valueFieldsOf(formOf(target)).find((candidate) => candidate.key === fieldKey);
  if (field?.type !== 'oauth') {
    throw new NotFoundException(`${target.service.manifest.displayName} has no account to connect named ${fieldKey}`);
  }
  return field;
}

@Injectable()
export class OAuthConnections {
  constructor(
    private readonly config: ConfigService,
    private readonly sealer: SecretSealer,
    private readonly states: OAuthStates,
    private readonly serviceStore: ServiceConfigurationStore,
    private readonly userStore: UserConfigurationStore,
    private readonly saves: ConfigurationSaves,
    private readonly userHooks: UserConfigurationSaveHooks
  ) {}

  redirectUri(): string {
    return `${configuredPublicUrl(this.config)}${OAUTH_CALLBACK_PATH}`;
  }

  async start(target: OAuthTarget, fieldKey: string, startedBy: string, returnTo: string): Promise<OAuthStart> {
    const field = oauthFieldOf(target, fieldKey);
    let client: OAuthClient;
    try {
      client = await this.clientOf(target.service, field);
    } catch (error) {
      if (!(error instanceof OAuthProviderError)) throw error;
      throw new ConflictException({ code: 'oauth-client-missing', message: error.message });
    }
    const minted = await this.states.mint(
      {
        tenantId: target.owner.tenantId,
        serviceId: target.service.id,
        environment: target.owner.environment,
        level: target.level,
        userId: target.level === 'user' ? target.owner.userId : null,
        startedBy,
        fieldKey,
        returnTo,
      },
      new Date()
    );
    return {
      authorizeUrl: authorizeAddress(field, client, {
        state: minted.token,
        codeVerifier: minted.codeVerifier,
        redirectUri: this.redirectUri(),
      }),
    };
  }

  async exchanged(target: OAuthTarget, state: ConsumedOAuthState, code: string): Promise<OAuthConnection> {
    const field = oauthFieldOf(target, state.fieldKey);
    return exchangeCode(
      field,
      await this.clientOf(target.service, field),
      { code, codeVerifier: state.codeVerifier, redirectUri: this.redirectUri() },
      new Date()
    );
  }

  async stored(
    tx: Transaction,
    target: OAuthTarget,
    fieldKey: string,
    connection: OAuthConnection,
    savedBy: string
  ): Promise<OAuthAnnouncement> {
    const stored = sealedOAuthConnection(this.sealer, connection, oauthPlaceOf(target)(fieldKey));
    return this.put(tx, target, fieldKey, stored, savedBy);
  }

  async forget(target: OAuthTarget, fieldKey: string, removedBy: string): Promise<HookFailure | null> {
    oauthFieldOf(target, fieldKey);
    const announce = await db.transaction((tx) => this.put(tx, target, fieldKey, null, removedBy));
    return announce();
  }

  private async put(
    tx: Transaction,
    target: OAuthTarget,
    fieldKey: string,
    stored: JsonObject | null,
    savedBy: string
  ): Promise<OAuthAnnouncement> {
    if (target.level === 'user') {
      const saved = await this.userStore.putConnection(tx, target.service, target.owner, fieldKey, stored);
      return async () => (saved ? this.userHooks.saved(target.service, target.owner, saved) : null);
    }
    const saved = await this.serviceStore.putConnection(tx, target.service, target.owner, fieldKey, stored);
    return async () =>
      saved ? (await this.saves.serviceConnection(target.service, target.owner, saved, savedBy)).hookFailure : null;
  }

  private clientOf(service: RegisteredService, field: OAuthField): Promise<OAuthClient> {
    return oauthClientOf(this.serviceStore, service, field);
  }
}
