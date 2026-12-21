import { Injectable, Logger } from '@nestjs/common';
import type { OAuthField } from '@opsiforce/external-service-sdk';
import { valueFieldsOf } from '@opsiforce/external-service-sdk/platform';
import { db } from '../../../db';
import type { JsonObject } from '../../common/json';
import { errorMessage } from '../../common/error-message';
import { SecretSealer } from '../../sealing/secret-sealer';
import {
  openedOAuthConnection,
  sealedOAuthConnection,
  StoredOAuthConnection,
  type ConfigurationValues,
  type OAuthConnection,
} from '../configuration/configuration-values';
import { ServiceConfigurationStore } from '../configuration/service-configuration.store';
import type { Transaction } from '../configuration/transaction';
import { UserConfigurationStore } from '../configuration/user-configuration.store';
import { oauthClientOf, oauthPlaceOf, type OAuthConnectionPlace } from './oauth-client';
import { OAuthProviderError, renewedConnection, type OAuthClient } from './oauth-provider';

export const REFRESH_WINDOW_MS = 5 * 60_000;

export interface RefreshRequest {
  force: boolean;
}

function oauthFieldsOf(place: OAuthConnectionPlace): OAuthField[] {
  const form = place.level === 'user' ? place.service.manifest.userForm : place.service.manifest.serviceForm;
  return valueFieldsOf(form ?? []).filter((field): field is OAuthField => field.type === 'oauth');
}

function msLeft(connection: OAuthConnection, now: Date): number | null {
  return connection.expiresAt === null ? null : Date.parse(connection.expiresAt) - now.getTime();
}

function isDue(connection: OAuthConnection, force: boolean, now: Date): boolean {
  const left = msLeft(connection, now);
  if (connection.refreshToken === null) return force || (left !== null && left <= 0);
  return force || (left !== null && left <= REFRESH_WINDOW_MS);
}

@Injectable()
export class OAuthRefresh {
  private readonly logger = new Logger(OAuthRefresh.name);

  constructor(
    private readonly sealer: SecretSealer,
    private readonly serviceStore: ServiceConfigurationStore,
    private readonly userStore: UserConfigurationStore
  ) {}

  async refresh(place: OAuthConnectionPlace, request: RefreshRequest): Promise<void> {
    const fields = oauthFieldsOf(place);
    if (fields.length === 0) return;
    const due = this.dueAmong(place, fields, await this.valuesOf(place), request.force);
    if (due.length === 0) return;
    const clients = await this.clientsOf(place, due);
    if (clients.size === 0) return;
    await db.transaction(async (tx) => {
      const locked = await this.lockedValuesOf(tx, place);
      for (const field of this.dueAmong(place, [...clients.keys()], locked, request.force)) {
        const stored = locked[field.key] as StoredOAuthConnection;
        const renewed = await this.renewed(place, field, clients.get(field) as OAuthClient, stored);
        if (renewed !== null) await this.put(tx, place, field.key, renewed);
      }
    });
  }

  private dueAmong(
    place: OAuthConnectionPlace,
    fields: readonly OAuthField[],
    values: ConfigurationValues,
    force: boolean
  ): OAuthField[] {
    const now = new Date();
    return fields.filter((field) => {
      const stored = values[field.key];
      if (!(stored instanceof StoredOAuthConnection) || stored.reconnectRequired) return false;
      return isDue(openedOAuthConnection(this.sealer, stored, oauthPlaceOf(place)), force, now);
    });
  }

  private async renewed(
    place: OAuthConnectionPlace,
    field: OAuthField,
    client: OAuthClient,
    stored: StoredOAuthConnection
  ): Promise<JsonObject | null> {
    const placeOf = oauthPlaceOf(place);
    const opened = openedOAuthConnection(this.sealer, stored, placeOf);
    const renewal = await renewedConnection(field, client, opened, new Date());
    if (renewal.outcome === 'renewed')
      return sealedOAuthConnection(this.sealer, renewal.connection, placeOf(field.key));
    if (renewal.outcome === 'refused') {
      this.logger.warn(`${place.service.slug} refused to refresh ${field.key}; it needs reconnecting`);
      return { ...sealedOAuthConnection(this.sealer, opened, placeOf(field.key)), reconnectRequired: true };
    }
    this.logger.warn(`Refreshing ${field.key} of ${place.service.slug} failed: ${renewal.reason}`);
    return null;
  }

  private async clientsOf(place: OAuthConnectionPlace, fields: readonly OAuthField[]) {
    const clients = new Map<OAuthField, OAuthClient>();
    for (const field of fields) {
      try {
        clients.set(field, await oauthClientOf(this.serviceStore, place.service, field));
      } catch (error) {
        if (!(error instanceof OAuthProviderError)) throw error;
        this.logger.warn(`${field.key} of ${place.service.slug} cannot be refreshed: ${errorMessage(error)}`);
      }
    }
    return clients;
  }

  private async valuesOf(place: OAuthConnectionPlace): Promise<ConfigurationValues> {
    return place.level === 'user'
      ? (await this.userStore.read(place.service, place.owner)).values
      : (await this.serviceStore.read(place.service, place.owner)).values;
  }

  private lockedValuesOf(tx: Transaction, place: OAuthConnectionPlace): Promise<ConfigurationValues> {
    return place.level === 'user'
      ? this.userStore.lockedValues(tx, place.service, place.owner)
      : this.serviceStore.lockedValues(tx, place.service, place.owner);
  }

  private async put(tx: Transaction, place: OAuthConnectionPlace, fieldKey: string, stored: JsonObject) {
    if (place.level === 'user') await this.userStore.putConnection(tx, place.service, place.owner, fieldKey, stored);
    else await this.serviceStore.putConnection(tx, place.service, place.owner, fieldKey, stored);
  }
}
