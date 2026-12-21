import type { OAuthField } from '@opsiforce/external-service-sdk';
import {
  callersOwner,
  servicePlaceOf,
  type ConfigurationOwner,
  type SealingPlaceOf,
} from '../configuration/configuration-values';
import type { ServiceConfigurationStore } from '../configuration/service-configuration.store';
import { userPlaceOf, type UserConfigurationOwner } from '../configuration/user-configuration.store';
import type { RegisteredService } from '../registry/service-registry';
import { OAuthProviderError, providerUrl, type OAuthClient } from './oauth-provider';

export type OAuthConnectionPlace =
  | { level: 'user'; service: RegisteredService; owner: UserConfigurationOwner }
  | { level: 'service'; service: RegisteredService; owner: ConfigurationOwner };

export function oauthPlaceOf(target: OAuthConnectionPlace): SealingPlaceOf {
  return target.level === 'user'
    ? userPlaceOf(target.service, target.owner)
    : servicePlaceOf(target.service, target.owner);
}

export async function oauthClientOf(
  serviceStore: ServiceConfigurationStore,
  service: RegisteredService,
  field: OAuthField
): Promise<OAuthClient> {
  const keys = [
    field.authorizeUrl,
    field.tokenUrl,
    field.clientId,
    field.clientSecret,
    field.accountLabel?.userinfoUrl,
  ];
  const values = await serviceStore.openedValues(
    service,
    callersOwner(service),
    keys.filter((key): key is string => key !== undefined)
  );
  const clientId = values[field.clientId];
  if (typeof clientId !== 'string' || clientId.trim() === '') {
    throw new OAuthProviderError(
      'client-missing',
      `Set ${field.clientId} in the ${service.manifest.displayName} Service configuration first.`
    );
  }
  const clientSecret = field.clientSecret === undefined ? undefined : values[field.clientSecret];
  const userinfoKey = field.accountLabel?.userinfoUrl;
  return {
    authorizeUrl: providerUrl(values[field.authorizeUrl], field.authorizeUrl),
    tokenUrl: providerUrl(values[field.tokenUrl], field.tokenUrl),
    userinfoUrl: userinfoKey === undefined ? null : providerUrl(values[userinfoKey], userinfoKey),
    clientId,
    clientSecret: typeof clientSecret === 'string' && clientSecret !== '' ? clientSecret : null,
  };
}
