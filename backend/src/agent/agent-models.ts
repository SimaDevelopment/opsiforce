import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASE_FORMATS, BASE_FORMAT_IDS, type BaseFormatId } from '../model-provider/base-formats';
import { modelUnknown } from './agent-errors';

interface ReasoningOption {
  type?: string;
  values?: string[];
}

interface CatalogModel {
  name?: string;
  reasoning_options?: ReasoningOption[];
  experimental?: { modes?: Record<string, unknown> };
  mode?: ModeOf;
}

interface ModeOf {
  name: string;
  of: string;
}

interface CatalogProvider {
  name?: string;
  models?: Record<string, CatalogModel>;
}

export type ModelCatalog = Record<string, CatalogProvider>;

let cached: ModelCatalog | null = null;

export function modelCatalogPath(): string {
  return join(process.cwd(), '..', 'agent-config', 'models.json');
}

export function loadModelCatalog(path = modelCatalogPath()): ModelCatalog {
  let contents: string;
  try {
    contents = readFileSync(path, 'utf8');
  } catch (cause) {
    throw new Error(`The model catalog is missing at ${path}; the backend image must ship agent-config/models.json`, {
      cause,
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch (cause) {
    throw new Error(`The model catalog at ${path} is not valid JSON`, { cause });
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`The model catalog at ${path} is not an object keyed by provider`);
  }

  const catalog = parsed as ModelCatalog;
  const offersAModel = Object.values(catalog).some((provider) => Object.keys(provider?.models ?? {}).length > 0);
  if (!offersAModel) throw new Error(`The model catalog at ${path} declares no models, so no agent could run`);

  return catalog;
}

export function readModelCatalog(): ModelCatalog {
  cached ??= loadModelCatalog();
  return cached;
}

export function assertModelCatalogShipped(): void {
  readModelCatalog();
}

export function effortValues(model: CatalogModel): string[] {
  const effort = model.reasoning_options?.find((option) => option.type === 'effort');
  return effort?.values ?? [];
}

interface SelectableModel {
  id: string;
  name: string;
  reasoning_options?: ReasoningOption[];
  mode?: ModeOf;
}

function selectableModelsOf(provider: CatalogProvider | undefined): SelectableModel[] {
  return Object.entries(provider?.models ?? {}).flatMap(([id, model]) => {
    const base: SelectableModel = {
      id,
      name: model.name ?? id,
      reasoning_options: model.reasoning_options,
      mode: model.mode,
    };
    return [base].concat(
      Object.keys(model.experimental?.modes ?? {}).map((mode) => {
        const modeName = `${mode.charAt(0).toUpperCase()}${mode.slice(1)}`;
        return {
          id: `${id}-${mode}`,
          name: `${base.name} ${modeName}`,
          reasoning_options: base.reasoning_options,
          mode: { name: modeName, of: id },
        };
      })
    );
  });
}

export function assertModelSelection(model: string, variant: string | null, catalog = readModelCatalog()): void {
  const separator = model.indexOf('/');
  const providerId = separator === -1 ? model : model.slice(0, separator);
  const modelId = separator === -1 ? '' : model.slice(separator + 1);

  const provider = catalog[providerId];
  if (!provider) throw modelUnknown('provider', providerId);

  const entry = selectableModelsOf(provider).find((selectable) => selectable.id === modelId);
  if (!entry) throw modelUnknown('model', modelId);

  if (variant !== null && !effortValues(entry).includes(variant)) throw modelUnknown('variant', variant);
}

export function catalogModelIdsOf(providerId: string, catalog = readModelCatalog()): string[] {
  return selectableModelsOf(catalog[providerId]).map((selectable) => selectable.id);
}

export interface ModelCatalogModel {
  id: string;
  name: string;
  efforts: string[];
  mode: { name: string; of: string } | null;
}

export interface ModelCatalogProvider {
  id: string;
  name: string;
  models: ModelCatalogModel[];
}

export function modelCatalogResponse(catalog = readModelCatalog()): ModelCatalogProvider[] {
  return Object.entries(catalog)
    .map(([providerId, provider]) => ({
      id: providerId,
      name: provider.name ?? providerId,
      models: selectableModelsOf(provider)
        .map((model) => ({
          id: `${providerId}/${model.id}`,
          name: model.name,
          efforts: effortValues(model),
          mode: model.mode ? { name: model.mode.name, of: `${providerId}/${model.mode.of}` } : null,
        }))
        .toSorted((left, right) => left.name.localeCompare(right.name)),
    }))
    .filter((provider) => provider.models.length > 0)
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

export function catalogOfModels(modelRefs: string[], catalog = readModelCatalog()): ModelCatalog {
  const wanted = new Set(modelRefs);
  return Object.fromEntries(
    Object.entries(catalog).flatMap(([providerId, provider]) => {
      const models = selectableModelsOf(provider)
        .filter((model) => wanted.has(`${providerId}/${model.id}`))
        .map(({ id, ...model }) => [id, model]);
      return models.length > 0 ? [[providerId, { ...provider, models: Object.fromEntries(models) }]] : [];
    })
  );
}

export function baseFormatOfModel(model: string): BaseFormatId | null {
  const catalogKey = model.slice(0, Math.max(model.indexOf('/'), 0));
  return BASE_FORMAT_IDS.find((format) => BASE_FORMATS[format].modelCatalogKey === catalogKey) ?? null;
}
