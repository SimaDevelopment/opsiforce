import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { db } from '../../db';
import { lockPlatformModelProvidersShared, lockTenantModelProviders, type DbExecutor } from '../common/locks';
import { projectAgentAffected, projectAgentModels } from '../model-provider/affected-agents';
import { losesAgentModel, narrowedTo, reachesDictation } from '../model-provider/agent-reach';
import type { BaseFormatId } from '../model-provider/base-formats';
import { ModelProvidersService } from '../model-provider/model-provider.service';
import {
  BIFROST_UNREACHABLE_MESSAGE,
  type ProjectModelProviderSideView,
  type ProjectModelProvidersView,
  type ProjectSideSave,
  type SavedProjectModelProvidersView,
} from '../model-provider/model-provider.types';
import {
  isOnForOrganization,
  organizationWeightOf,
  switchedOnFor,
  type ProjectKeyType,
  type ProjectSideSwitches,
} from '../model-provider/project-provider-configs';
import {
  changeNewProvidersOn,
  choiceOf,
  projectSwitchesFor,
  replaceProjectSwitches,
} from '../model-provider/project-switches';
import { displayKeyOf, displayKeyOfRow, displayNameOf } from '../model-provider/provider-display-names';
import {
  nameOfRow,
  providersReadForKeys,
  rowFormatOf,
  type BifrostProvidersByName,
  type EffectiveRow,
} from '../model-provider/provider-rows';
import { trafficOf } from '../model-provider/traffic-shares';
import type { TenantContext } from '../tenant/tenant.decorator';

const SIDE_AUDIENCES: Record<ProjectKeyType, string> = { chat: 'Agents', backend: 'Apps' };

function appFormatsOf(
  rows: EffectiveRow[],
  providers: BifrostProvidersByName,
  switches: ProjectSideSwitches
): Set<BaseFormatId> {
  const switchedOn = switchedOnFor(switches);
  return new Set(
    rows
      .filter((row) => isOnForOrganization(row, 'backend') && switchedOn(row))
      .flatMap((row) => rowFormatOf(row, providers) ?? [])
  );
}

function formatsLost(before: Set<BaseFormatId>, after: Set<BaseFormatId>): BaseFormatId[] {
  return [...before].filter((format) => !after.has(format));
}

@Injectable()
export class ProjectModelProvidersService {
  constructor(private readonly modelProviders: ModelProvidersService) {}

  async listProjectProviders(tenant: TenantContext, projectId: string): Promise<ProjectModelProvidersView> {
    const providers = await this.modelProviders.bifrostProvidersOrNull();
    const [rows, platformNames, switches] = await Promise.all([
      this.modelProviders.effectiveRows(db, tenant.tenantId),
      this.modelProviders.platformProviderNames(),
      projectSwitchesFor(db, projectId),
    ]);
    const keys = await this.modelProviders.keysOrEmpty(providersReadForKeys(rows, providers));
    const sideView = (keyType: ProjectKeyType): ProjectModelProviderSideView => {
      const switchedOn = switchedOnFor(switches[keyType]);
      const entries = rows
        .filter((row) => isOnForOrganization(row, keyType))
        .map((row) => ({
          name: displayNameOf(tenant, nameOfRow(row), platformNames),
          baseFormat: rowFormatOf(row, providers),
          enabled: switchedOn(row),
          weight: organizationWeightOf(row, keyType),
          status: this.modelProviders.statusOfRow(row, providers, keys),
        }));
      return {
        newProvidersOn: switches[keyType].newProvidersOn,
        providers: entries.map((entry) => {
          const { share, label } = trafficOf(entry, entries);
          return {
            name: entry.name,
            baseFormat: entry.baseFormat,
            enabled: entry.enabled,
            weight: entry.weight,
            status: entry.status,
            share,
            label,
          };
        }),
      };
    };
    return { bifrostReachable: providers !== null, chat: sideView('chat'), backend: sideView('backend') };
  }

  async saveProjectSide(
    tenant: TenantContext,
    projectId: string,
    keyType: ProjectKeyType,
    save: ProjectSideSave
  ): Promise<SavedProjectModelProvidersView> {
    const providers = await this.modelProviders.bifrostProvidersOrNull();
    if (!providers) throw new ServiceUnavailableException(BIFROST_UNREACHABLE_MESSAGE);
    const platformNames = await this.modelProviders.platformProviderNames();

    const appFormatsLost = await db.transaction(async (tx) => {
      await lockPlatformModelProvidersShared(tx);
      await lockTenantModelProviders(tx, tenant.tenantId);
      const rows = await this.modelProviders.effectiveRows(tx, tenant.tenantId);
      const onForOrganization = rows.filter((row) => isOnForOrganization(row, keyType));
      const rowByKey = new Map(
        onForOrganization.map((row) => [displayKeyOfRow(tenant, row, platformNames, providers), row])
      );
      const chosen = new Map(
        save.providers.map((choice) => {
          const row = rowByKey.get(displayKeyOf(choice.name, choice.baseFormat));
          if (!row) {
            throw new BadRequestException(
              `${choice.name} is not on for this Organization's ${SIDE_AUDIENCES[keyType]}, so a Project can't switch it`
            );
          }
          return [row, choice.enabled];
        })
      );
      const before = (await projectSwitchesFor(tx, projectId))[keyType];
      await this.writeProjectSide(tx, projectId, keyType, before, save.newProvidersOn, chosen, onForOrganization);
      const after = (await projectSwitchesFor(tx, projectId))[keyType];
      if (keyType === 'chat' && !save.acknowledgeAgentWarning) {
        await this.refuseLosingAgentReach(tx, projectId, rows, providers, before, after);
      }
      await this.modelProviders.writeTenantKeys(tx, tenant.tenantId, { projectId }, providers);
      if (keyType === 'chat') return [];
      return formatsLost(appFormatsOf(rows, providers, before), appFormatsOf(rows, providers, after));
    });

    return { ...(await this.listProjectProviders(tenant, projectId)), appFormatsLost };
  }

  private async writeProjectSide(
    tx: DbExecutor,
    projectId: string,
    keyType: ProjectKeyType,
    current: ProjectSideSwitches,
    newProvidersOnInput: boolean | undefined,
    chosen: Map<EffectiveRow, boolean>,
    onForOrganization: EffectiveRow[]
  ): Promise<void> {
    const newProvidersOn = newProvidersOnInput ?? current.newProvidersOn;
    if (newProvidersOn === current.newProvidersOn) {
      await replaceProjectSwitches(
        tx,
        projectId,
        keyType,
        newProvidersOn,
        [...chosen].map(([row, enabled]) => choiceOf(row, enabled))
      );
      return;
    }
    const switchedOn = switchedOnFor(current);
    await changeNewProvidersOn(
      tx,
      projectId,
      keyType,
      newProvidersOn,
      onForOrganization.map((row) => choiceOf(row, chosen.get(row) ?? switchedOn(row)))
    );
  }

  private async refuseLosingAgentReach(
    tx: DbExecutor,
    projectId: string,
    rows: EffectiveRow[],
    providers: BifrostProvidersByName,
    before: ProjectSideSwitches,
    after: ProjectSideSwitches
  ): Promise<void> {
    const keys = await this.modelProviders.keys(providersReadForKeys(rows, providers));
    const projection = this.modelProviders.projectionOf(rows, providers, keys);
    const reachBefore = narrowedTo(projection, switchedOnFor(before));
    const reachAfter = narrowedTo(projection, switchedOnFor(after));
    const agentModel = (await projectAgentModels(tx, [projectId])).get(projectId) ?? null;
    const losesModel = agentModel !== null && losesAgentModel(agentModel, reachBefore, reachAfter);
    const losesDictation = reachesDictation(reachBefore) && !reachesDictation(reachAfter);
    if (losesModel || losesDictation) throw projectAgentAffected(losesModel ? agentModel : null, losesDictation);
  }
}
