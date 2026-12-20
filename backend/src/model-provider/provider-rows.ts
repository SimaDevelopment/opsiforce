import type { BifrostProviderKeySummary, BifrostProviderSummary } from '../bifrost/bifrost.types';
import { BASE_FORMATS, isBaseFormatId, type BaseFormatId } from './base-formats';
import { isServedByLinkedAccountProxy, servedModelsOf } from './bifrost-provider-shape';
import { familyModels, keyModelsOf, servesEveryModel } from './key-model-formats';
import type { ModelProviderStatus } from './model-provider.types';

export type BifrostProvidersByName = Map<string, BifrostProviderSummary>;

export type KeysByProvider = Map<string, BifrostProviderKeySummary[]>;

export interface LinkedAccountSignIn {
  linkedAccountConnected: boolean;
  linkedAccountNeedsSignIn: boolean;
}

export interface ProviderRowIdentity {
  bifrostProvider: string;
  bifrostKey: string | null;
  baseFormat: BaseFormatId | null;
}

export interface ProviderSwitch {
  chatEnabled: boolean;
  chatWeight: number;
  backendEnabled: boolean;
  backendWeight: number;
}

export interface EffectiveRow extends LinkedAccountSignIn, ProviderSwitch, ProviderRowIdentity {
  id: string;
  ownsLinkedAccount: boolean;
}

export interface Serving {
  models: string[] | null;
  keyIds: string[];
}

const EVERY_KEY = ['*'];

const NOT_SIGNED_IN: LinkedAccountSignIn = { linkedAccountConnected: false, linkedAccountNeedsSignIn: false };
const IN_TRAFFIC: ReadonlySet<ModelProviderStatus> = new Set(['working', 'failing']);

export function baseFormatOf(provider: BifrostProviderSummary | undefined): BaseFormatId | null {
  if (!provider) return null;
  const type = provider.baseProviderType ?? provider.name;
  return isBaseFormatId(type) ? type : null;
}

export function nameOfRow(row: { bifrostProvider: string; bifrostKey: string | null }): string {
  return row.bifrostKey ?? row.bifrostProvider;
}

export function identityKeyOf(row: ProviderRowIdentity): string {
  return [row.bifrostProvider, row.bifrostKey ?? '', row.baseFormat ?? ''].join('\u0000');
}

export function rowFormatOf(row: ProviderRowIdentity, providers: BifrostProvidersByName | null): BaseFormatId | null {
  return row.baseFormat ?? baseFormatOf(providers?.get(row.bifrostProvider));
}

export function readsKeyModels(provider: BifrostProviderSummary | undefined): boolean {
  return provider !== undefined && provider.baseProviderType !== null && !provider.listsModels;
}

export function connectionKeyOf(row: ProviderRowIdentity, keys: KeysByProvider): BifrostProviderKeySummary | undefined {
  if (!row.bifrostKey) return undefined;
  return keys.get(row.bifrostProvider)?.find((key) => key.name === row.bifrostKey);
}

export function servingOf(
  row: ProviderRowIdentity,
  providers: BifrostProvidersByName | null,
  keys: KeysByProvider
): Serving {
  const format = rowFormatOf(row, providers);
  if (row.bifrostKey) {
    const key = connectionKeyOf(row, keys);
    if (!key || !format) return { models: [], keyIds: [] };
    return { models: familyModels(keyModelsOf([key]), format), keyIds: [key.id] };
  }
  const provider = providers?.get(row.bifrostProvider);
  if (!format) return { models: null, keyIds: EVERY_KEY };
  const wholeCatalog = readsKeyModels(provider)
    ? [...servedModelsOf(BASE_FORMATS[format]), ...(provider?.servesImages ? BASE_FORMATS[format].imageModels : [])]
    : null;
  const providerKeys = keys.get(row.bifrostProvider);
  if (!providerKeys || provider?.keyLess) return { models: wholeCatalog, keyIds: EVERY_KEY };
  const keyModels = keyModelsOf(providerKeys);
  if (keyModels.length === 0 || servesEveryModel(keyModels)) return { models: wholeCatalog, keyIds: EVERY_KEY };
  if (!readsKeyModels(provider)) return { models: keyModels, keyIds: EVERY_KEY };
  return { models: familyModels(keyModels, format), keyIds: EVERY_KEY };
}

export function servedSubsetOf(row: ProviderRowIdentity, serving: Serving, providers: BifrostProvidersByName | null) {
  const format = rowFormatOf(row, providers);
  if (!serving.models || !format) return undefined;
  const catalog = servedModelsOf(BASE_FORMATS[format]);
  const servedFromCatalog = serving.models.filter((model) => catalog.includes(model));
  return catalog.every((model) => servedFromCatalog.includes(model)) ? undefined : servedFromCatalog;
}

export function providersReadForKeys(rows: ProviderRowIdentity[], providers: BifrostProvidersByName | null): string[] {
  return [...new Set(rows.filter((row) => providers?.has(row.bifrostProvider)).map((row) => row.bifrostProvider))];
}

export function statusOf(
  providers: BifrostProvidersByName | null,
  bifrostProvider: string,
  linkedAccountProxyUrl: string,
  signIn: LinkedAccountSignIn = NOT_SIGNED_IN
): ModelProviderStatus {
  if (!providers) return 'unknown';
  const provider = providers.get(bifrostProvider);
  if (!provider) return 'missing';
  if (isServedByLinkedAccountProxy(provider, linkedAccountProxyUrl) && !signIn.linkedAccountConnected) {
    return signIn.linkedAccountNeedsSignIn ? 'needs-sign-in' : 'not-signed-in';
  }
  return provider.status === 'error' ? 'failing' : 'working';
}

export function rowStatusOf(
  row: ProviderRowIdentity,
  providers: BifrostProvidersByName | null,
  keys: KeysByProvider,
  linkedAccountProxyUrl: string,
  signIn: LinkedAccountSignIn = NOT_SIGNED_IN
): ModelProviderStatus {
  const status = statusOf(providers, row.bifrostProvider, linkedAccountProxyUrl, signIn);
  if (!row.bifrostKey || !IN_TRAFFIC.has(status) || !keys.has(row.bifrostProvider)) return status;
  return connectionKeyOf(row, keys) ? status : 'missing';
}

export function isInTrafficStatus(status: ModelProviderStatus): boolean {
  return IN_TRAFFIC.has(status);
}

export function isInTraffic(
  row: EffectiveRow,
  providers: BifrostProvidersByName,
  keys: KeysByProvider,
  linkedAccountProxyUrl: string
): boolean {
  return isInTrafficStatus(rowStatusOf(row, providers, keys, linkedAccountProxyUrl, row));
}
