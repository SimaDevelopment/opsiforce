import type { keyTypeEnum } from '../../db/schema';
import type { BifrostProviderConfig } from '../bifrost/bifrost.types';
import {
  identityKeyOf,
  isInTraffic,
  servingOf,
  type BifrostProvidersByName,
  type EffectiveRow,
  type KeysByProvider,
  type ProviderRowIdentity,
} from './provider-rows';

export type ProjectKeyType = (typeof keyTypeEnum.enumValues)[number];

export interface ProjectSideSwitches {
  newProvidersOn: boolean;
  exceptions: ProviderRowIdentity[];
}

export type ProjectSwitches = Record<ProjectKeyType, ProjectSideSwitches>;

export const FOLLOWS_ORGANIZATION: ProjectSwitches = {
  chat: { newProvidersOn: true, exceptions: [] },
  backend: { newProvidersOn: true, exceptions: [] },
};

export interface OrganizationProjection {
  rows: EffectiveRow[];
  providers: BifrostProvidersByName;
  keys: KeysByProvider;
  linkedAccountProxyUrl: string;
}

const EVERY_MODEL = ['*'];

const SIDES = {
  chat: { enabled: (row: EffectiveRow) => row.chatEnabled, weight: (row: EffectiveRow) => row.chatWeight },
  backend: { enabled: (row: EffectiveRow) => row.backendEnabled, weight: (row: EffectiveRow) => row.backendWeight },
} satisfies Record<ProjectKeyType, { enabled: (row: EffectiveRow) => boolean; weight: (row: EffectiveRow) => number }>;

export function isOnForOrganization(row: EffectiveRow, keyType: ProjectKeyType): boolean {
  return SIDES[keyType].enabled(row);
}

export function organizationWeightOf(row: EffectiveRow, keyType: ProjectKeyType): number {
  return SIDES[keyType].weight(row);
}

export function switchedOnFor(side: ProjectSideSwitches): (row: ProviderRowIdentity) => boolean {
  const exceptions = new Set(side.exceptions.map(identityKeyOf));
  return (row) => side.newProvidersOn !== exceptions.has(identityKeyOf(row));
}

function sideConfigs(
  projection: OrganizationProjection,
  keyType: ProjectKeyType,
  switches: ProjectSideSwitches
): BifrostProviderConfig[] {
  const { rows, providers, keys, linkedAccountProxyUrl } = projection;
  const side = SIDES[keyType];
  const switchedOn = switchedOnFor(switches);
  return rows
    .filter((row) => side.enabled(row) && isInTraffic(row, providers, keys, linkedAccountProxyUrl) && switchedOn(row))
    .flatMap((row) => {
      const serving = servingOf(row, providers, keys);
      const allowedModels = serving.models ?? EVERY_MODEL;
      if (allowedModels.length === 0 || serving.keyIds.length === 0) return [];
      return [
        {
          provider: row.bifrostProvider,
          weight: side.weight(row),
          allowed_models: allowedModels,
          key_ids: serving.keyIds,
        },
      ];
    });
}

export function projectProviderConfigs(
  projection: OrganizationProjection,
  switches: ProjectSwitches
): Record<ProjectKeyType, BifrostProviderConfig[]> {
  return {
    chat: sideConfigs(projection, 'chat', switches.chat),
    backend: sideConfigs(projection, 'backend', switches.backend),
  };
}
