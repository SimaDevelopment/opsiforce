import { TRANSCRIPTION_PROVIDER } from '../transcription/transcription.constants';
import type { ProjectAgentModel } from './affected-agents';
import { BASE_FORMATS, type BaseFormatId } from './base-formats';
import { servedModelsOf } from './bifrost-provider-shape';
import type { OrganizationProjection } from './project-provider-configs';
import { isInTraffic, rowFormatOf, servingOf, type EffectiveRow, type ProviderRowIdentity } from './provider-rows';

export function modelRefOf(format: BaseFormatId, model: string): string {
  return `${BASE_FORMATS[format].modelCatalogKey}/${model}`;
}

export function narrowedTo(
  projection: OrganizationProjection,
  switchedOn: (row: ProviderRowIdentity) => boolean
): OrganizationProjection {
  return { ...projection, rows: projection.rows.filter(switchedOn) };
}

export function reachableRows({
  rows,
  providers,
  keys,
  linkedAccountProxyUrl,
}: OrganizationProjection): EffectiveRow[] {
  return rows.filter((row) => row.chatEnabled && isInTraffic(row, providers, keys, linkedAccountProxyUrl));
}

export function servedModelRefs(projection: OrganizationProjection): Set<string> {
  const { providers, keys } = projection;
  const served = new Set<string>();
  for (const row of reachableRows(projection)) {
    const format = rowFormatOf(row, providers);
    if (!format) continue;
    const models = servingOf(row, providers, keys).models ?? servedModelsOf(BASE_FORMATS[format]);
    for (const model of models) served.add(modelRefOf(format, model));
  }
  return served;
}

export function reachesDictation(projection: OrganizationProjection): boolean {
  return reachableRows(projection).some((row) => row.bifrostProvider === TRANSCRIPTION_PROVIDER && !row.bifrostKey);
}

export function losesAgentModel(
  agentModel: ProjectAgentModel,
  before: OrganizationProjection,
  after: OrganizationProjection
): boolean {
  return servedModelRefs(before).has(agentModel.id) && !servedModelRefs(after).has(agentModel.id);
}
