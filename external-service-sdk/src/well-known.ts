import type { CallerIdentity } from './caller-identity.ts';
import { allowAll, type Configurations, type DefinedService, type Upstream } from './define-service.ts';
import {
  isPlainObject,
  serviceConfigurationSourceOf,
  valueFieldsOf,
  withSecrets,
  type FormValues,
  type ValueField,
  type ValueLabels,
} from './form-levels.ts';
import type { RequestConfiguration } from './service-pipeline.ts';
import { sdkPackageVersion } from './package-version.ts';
import { upstreamAddress } from './upstream-forwarding.ts';

export const wellKnownPath = '/.well-known/opsiforce';

export interface DescribedUpstream {
  name: string;
  api: string;
  url?: string;
  mount?: string;
}

export interface DescribedRoute {
  route: string;
  action: 'proxy' | 'handle' | 'refuse';
  upstream?: string;
  summary: string;
  allowedBy: string[];
  allowAll?: true;
}

export type PickedLabels = Record<string, string>;

export interface DescribedSetting {
  label: string;
  value: unknown;
  valueLabels?: PickedLabels | Record<string, PickedLabels>;
}

export interface ServiceDescription {
  sdk: string;
  manifestHash: string;
  settingsLink?: string;
  configuration?: Record<string, DescribedSetting>;
  upstreams: DescribedUpstream[];
  routes: DescribedRoute[];
}

function describedUrl(upstream: Upstream<never>, configurations: Configurations<never>): string | undefined {
  try {
    const { origin, basePath } = upstreamAddress(upstream, configurations);
    return `${origin}${basePath}`;
  } catch {
    return undefined;
  }
}

interface LabelSources {
  serviceConfiguration: FormValues;
  storedLabels: ValueLabels;
}

function storedLabelOf(stored: ValueLabels, fieldKey: string, picked: string): string | undefined {
  const ofField = Object.hasOwn(stored, fieldKey) ? stored[fieldKey] : undefined;
  const label = isPlainObject(ofField) && Object.hasOwn(ofField, picked) ? ofField[picked] : undefined;
  return typeof label === 'string' ? label : undefined;
}

function pickedLabelOf(field: ValueField, picked: string, sources: LabelSources): string | undefined {
  if (!('options' in field)) return undefined;
  if (Array.isArray(field.options)) return field.options.find((option) => option.value === picked)?.label;
  const itemsSource = serviceConfigurationSourceOf(field);
  if (itemsSource === null) return storedLabelOf(sources.storedLabels, field.key, picked);
  const items = sources.serviceConfiguration[itemsSource.serviceConfiguration];
  const item = Array.isArray(items) ? items.find((entry) => isPlainObject(entry) && entry.id === picked) : undefined;
  const label = isPlainObject(item) ? item[itemsSource.labelKey] : undefined;
  return typeof label === 'string' || typeof label === 'number' ? String(label) : undefined;
}

function pickedLabelsOf(field: ValueField, value: unknown, sources: LabelSources): Map<string, string> {
  const labels = new Map<string, string>();
  for (const picked of Array.isArray(value) ? value : [value]) {
    if (typeof picked !== 'string') continue;
    const label = pickedLabelOf(field, picked, sources);
    if (label !== undefined) labels.set(picked, label);
  }
  return labels;
}

function listLabelsOf(
  itemFields: readonly ValueField[],
  value: unknown,
  sources: LabelSources
): Map<string, Map<string, string>> {
  const byItemField = new Map<string, Map<string, string>>();
  for (const item of Array.isArray(value) ? value.filter(isPlainObject) : []) {
    for (const itemField of itemFields) {
      const labels = pickedLabelsOf(itemField, item[itemField.key], sources);
      if (labels.size === 0) continue;
      byItemField.set(itemField.key, new Map([...(byItemField.get(itemField.key) ?? []), ...labels]));
    }
  }
  return byItemField;
}

function valueLabelsOf(field: ValueField, value: unknown, sources: LabelSources): DescribedSetting['valueLabels'] {
  if (field.type !== 'list') {
    const labels = pickedLabelsOf(field, value, sources);
    return labels.size === 0 ? undefined : Object.fromEntries(labels);
  }
  const byItemField = listLabelsOf(valueFieldsOf(field.item), value, sources);
  return byItemField.size === 0
    ? undefined
    : Object.fromEntries([...byItemField].map(([itemFieldKey, labels]) => [itemFieldKey, Object.fromEntries(labels)]));
}

export function describeService(
  defined: DefinedService,
  caller: CallerIdentity,
  configuration: RequestConfiguration | undefined
): ServiceDescription {
  const { manifest, definition } = defined;
  const configurations = {
    serviceConfiguration: withSecrets(manifest.serviceForm, configuration?.serviceConfiguration ?? {}),
    projectConfiguration:
      configuration === undefined || configuration.projectConfiguration === null
        ? null
        : withSecrets(manifest.projectForm, configuration.projectConfiguration),
  } as Configurations<never>;

  const upstreams = new Map<string, DescribedUpstream>();
  for (const entry of definition.routes) {
    const target = entry.to as Upstream<never> | undefined;
    if (!target || upstreams.has(target.name)) continue;
    const url =
      typeof target.url === 'function' && configuration === undefined
        ? undefined
        : describedUrl(target, configurations);
    upstreams.set(target.name, {
      name: target.name,
      api: target.api,
      ...(url === undefined ? {} : { url }),
      ...(target.mount === undefined ? {} : { mount: target.mount }),
    });
  }

  const routes = definition.routes.map(
    (entry): DescribedRoute => ({
      route: entry.pattern.source,
      action: entry.action,
      ...(entry.to ? { upstream: entry.to.name } : {}),
      summary: entry.summary,
      allowedBy: [...entry.allowedBy],
      ...(entry.action !== 'refuse' && entry.check === allowAll ? { allowAll: true as const } : {}),
    })
  );

  const namesProjectEnvironment = caller.projectEnvironmentId !== undefined;
  const projectConfiguration = configurations.projectConfiguration as Record<string, unknown> | null;
  const sources: LabelSources = {
    serviceConfiguration: configurations.serviceConfiguration as FormValues,
    storedLabels: configuration?.valueLabels ?? {},
  };
  const described =
    namesProjectEnvironment && projectConfiguration !== null
      ? Object.fromEntries(
          valueFieldsOf(manifest.projectForm ?? [])
            .filter((field) => projectConfiguration[field.key] !== undefined)
            .map((field): [string, DescribedSetting] => {
              const valueLabels = valueLabelsOf(field, projectConfiguration[field.key], sources);
              return [
                field.key,
                {
                  label: field.label ?? field.key,
                  value: JSON.parse(JSON.stringify(projectConfiguration[field.key])) as unknown,
                  ...(valueLabels === undefined ? {} : { valueLabels }),
                },
              ];
            })
        )
      : undefined;

  return {
    sdk: sdkPackageVersion,
    manifestHash: defined.manifestHash,
    ...(namesProjectEnvironment && configuration?.settingsLink !== undefined
      ? { settingsLink: configuration.settingsLink }
      : {}),
    ...(described === undefined ? {} : { configuration: described }),
    upstreams: [...upstreams.values()],
    routes,
  };
}
