import { callerIdentityHeader, type CallerIdentity } from './caller-identity.ts';
import type { FormName, ProjectConfigurationEntry, RefreshOptions } from './define-service.ts';
import type { FormValues } from './form-levels.ts';
import type { ConfigurationSource, FetchedUserConfiguration, RequestConfiguration } from './service-pipeline.ts';

export const configurationCacheLifeMs = 5_000;

export const configurationPath = '/configuration';

export const projectConfigurationsPath = '/configuration/projects';

export function userConfigurationPath(userId: string): string {
  return `/configuration/users/${encodeURIComponent(userId)}`;
}

const forceRefreshQuery = '?force_refresh=true';

export interface GatewayConfigurationsOptions {
  url: string;
  gatewayKey: string;
  now?: () => number;
  fetch?: typeof fetch;
}

interface Cached<T> {
  fetchedAt: number;
  value: Promise<T>;
}

interface CachedConfiguration extends Cached<RequestConfiguration> {
  owner?: string | null;
}

const serviceEntry = '';

function entryKeyOf(caller: CallerIdentity): string {
  const projectEnvironment = caller.projectEnvironmentId ?? serviceEntry;
  return caller.kind === 'platform' && caller.user !== undefined
    ? `${projectEnvironment}|${caller.user}`
    : projectEnvironment;
}

function identityNeeded(caller: CallerIdentity): boolean {
  return caller.projectEnvironmentId !== undefined || (caller.kind === 'platform' && caller.user !== undefined);
}

function ownerNoted(entry: CachedConfiguration): CachedConfiguration {
  entry.value.then(
    (configuration) => {
      entry.owner = configuration.owner?.user ?? null;
      return configuration;
    },
    () => undefined
  );
  return entry;
}

export function gatewayConfigurations(options: GatewayConfigurationsOptions): ConfigurationSource {
  const now = options.now ?? Date.now;
  const send = options.fetch ?? fetch;
  const base = options.url.replace(/\/+$/, '');
  const configurations = new Map<string, CachedConfiguration>();
  let projectConfigurations: Cached<ProjectConfigurationEntry[]> | null = null;
  const userConfigurations = new Map<string, Cached<FetchedUserConfiguration>>();
  let keepsRecords = true;
  let recordsChoiceAskedAt = Number.NEGATIVE_INFINITY;

  const fresh = <T>(cached: Cached<T> | null | undefined): cached is Cached<T> =>
    cached !== undefined && cached !== null && now() - cached.fetchedAt < configurationCacheLifeMs;

  const ask = async <T>(path: string, callerIdentity?: string): Promise<T> => {
    const headers: Record<string, string> = { authorization: `Bearer ${options.gatewayKey}` };
    if (callerIdentity !== undefined) headers[callerIdentityHeader] = callerIdentity;
    const answer = await send(`${base}${path}`, { headers });
    if (!answer.ok) {
      const text = await answer.text().catch(() => '');
      throw new Error(
        `the configuration fetch answered ${answer.status}${text === '' ? '' : `: ${text.slice(0, 300)}`}`
      );
    }
    return (await answer.json()) as T;
  };

  const askConfiguration = async (callerIdentity?: string, refresh = false) => {
    try {
      const configuration = await ask<RequestConfiguration>(
        refresh ? `${configurationPath}${forceRefreshQuery}` : configurationPath,
        callerIdentity
      );
      keepsRecords = configuration.keepsRecords !== false;
      return configuration;
    } finally {
      recordsChoiceAskedAt = now();
    }
  };

  const remembered = <T>(
    read: () => Cached<T> | null | undefined,
    keep: (entry: Cached<T> | null) => void,
    fetchNow: () => Promise<T>
  ) => {
    const cached = read();
    if (fresh(cached)) return cached.value;
    const entry: Cached<T> = { fetchedAt: now(), value: fetchNow() };
    keep(entry);
    entry.value.catch(() => {
      if (read() === entry) keep(null);
    });
    return entry.value;
  };

  const fetchedFor = (key: string, callerIdentity?: string, refresh = false) => {
    const entry = ownerNoted({ fetchedAt: now(), value: askConfiguration(callerIdentity, refresh) });
    configurations.set(key, entry);
    entry.value.catch(() => {
      if (configurations.get(key) === entry) configurations.delete(key);
    });
    return entry.value;
  };

  const configurationFor = (key: string, callerIdentity?: string) =>
    remembered(
      () => configurations.get(key),
      (entry) => (entry === null ? configurations.delete(key) : configurations.set(key, ownerNoted(entry))),
      () => askConfiguration(callerIdentity)
    );

  const forgetAccountOf = (user: string) => {
    userConfigurations.delete(user);
    for (const [key, entry] of configurations) {
      if (entry.owner === undefined || entry.owner === user) configurations.delete(key);
    }
  };

  return {
    forCaller(caller: CallerIdentity, callerIdentity: string) {
      if (!identityNeeded(caller)) return configurationFor(serviceEntry);
      return configurationFor(entryKeyOf(caller), callerIdentity);
    },
    freshForCaller(caller: CallerIdentity, callerIdentity: string) {
      if (!identityNeeded(caller)) return fetchedFor(serviceEntry);
      return fetchedFor(entryKeyOf(caller), callerIdentity);
    },
    refreshedForCaller(caller: CallerIdentity, callerIdentity: string) {
      if (!identityNeeded(caller)) return fetchedFor(serviceEntry, undefined, true);
      return fetchedFor(entryKeyOf(caller), callerIdentity, true);
    },
    async service(options?: RefreshOptions): Promise<FormValues> {
      const configuration = options?.refresh
        ? fetchedFor(serviceEntry, undefined, true)
        : configurationFor(serviceEntry);
      return (await configuration).serviceConfiguration;
    },
    forget(caller: CallerIdentity, form?: FormName) {
      if (form === 'userForm' && caller.user !== undefined) {
        forgetAccountOf(caller.user);
        return;
      }
      if (caller.projectEnvironmentId === undefined) {
        configurations.clear();
        userConfigurations.clear();
      } else {
        for (const key of configurations.keys()) {
          if (key === caller.projectEnvironmentId || key.startsWith(`${caller.projectEnvironmentId}|`)) {
            configurations.delete(key);
          }
        }
        configurations.delete(serviceEntry);
      }
      projectConfigurations = null;
    },
    keepsRecords() {
      if (now() - recordsChoiceAskedAt < configurationCacheLifeMs) return keepsRecords;
      return configurationFor(serviceEntry).then(
        () => keepsRecords,
        () => keepsRecords
      );
    },
    projectConfigurations() {
      return remembered(
        () => projectConfigurations,
        (entry) => {
          projectConfigurations = entry;
        },
        async () =>
          (await ask<{ projectConfigurations: ProjectConfigurationEntry[] }>(projectConfigurationsPath))
            .projectConfigurations
      );
    },
    userConfiguration(userId: string, options?: RefreshOptions) {
      const read = () => userConfigurations.get(userId);
      const keep = (entry: Cached<FetchedUserConfiguration> | null) =>
        entry === null ? userConfigurations.delete(userId) : userConfigurations.set(userId, entry);
      if (options?.refresh) {
        userConfigurations.delete(userId);
        return remembered(read, keep, () =>
          ask<FetchedUserConfiguration>(`${userConfigurationPath(userId)}${forceRefreshQuery}`)
        );
      }
      return remembered(read, keep, () => ask<FetchedUserConfiguration>(userConfigurationPath(userId)));
    },
  };
}
