import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DeliveryService } from '../../delivery/delivery.service';
import { SecretSealer } from '../../sealing/secret-sealer';
import { notAllowedToUseMessage } from '../access/access-refusal';
import { allowedToUseAmong, isAllowedToUse } from '../access/allowed-users';
import type { CallLogScope } from '../calls/service-call-log';
import { FormCalls } from '../gate/form-calls';
import { agentsWithServiceSettingsFor, type AgentServiceSettingsPin } from '../knowledge/service-skill.repository';
import { OAuthConnections } from '../oauth/oauth-connections';
import { ServiceRegistry, type RegisteredService } from '../registry/service-registry';
import { yourAccountsLink } from './account-links';
import {
  AccountLane,
  NOT_CONNECTED,
  statusOf,
  type AccountHolder,
  type AccountStatus,
  type AccountUse,
  type AccountView,
} from './account-lane';
import { ServiceAvailability } from './service-availability';
import { UserConfigurationSaveHooks } from './user-configuration-save-hooks';
import { UserConfigurationStore } from './user-configuration.store';

export interface AgentAccount {
  serviceId: string;
  displayName: string;
  status: AccountStatus;
}

export interface AgentAccounts {
  agentId: string;
  accounts: AgentAccount[];
}

function noPersonalService(serviceId: string): NotFoundException {
  return new NotFoundException(`No Personal External Service ${serviceId}`);
}

@Injectable()
export class YourAccounts extends AccountLane<AccountView> {
  protected readonly environment = null;

  constructor(
    store: UserConfigurationStore,
    saveHooks: UserConfigurationSaveHooks,
    formCalls: FormCalls,
    oauth: OAuthConnections,
    sealer: SecretSealer,
    private readonly availability: ServiceAvailability,
    private readonly registry: ServiceRegistry,
    private readonly delivery: DeliveryService
  ) {
    super(store, saveHooks, formCalls, oauth, sealer);
  }

  returnAddress(serviceId: string): string {
    return yourAccountsLink(serviceId);
  }

  async list(holder: AccountHolder): Promise<AccountView[]> {
    const services = await this.allowedServices(holder);
    const owner = this.ownerOf(holder);
    const configurations = await this.store.readAll(services, owner);
    return Promise.all(
      services.map(async (service) =>
        this.viewOf(
          service,
          owner,
          configurations.get(service.id) ?? NOT_CONNECTED,
          await this.saveHooks.failureOf(service, owner)
        )
      )
    );
  }

  async byAgent(holder: AccountHolder): Promise<AgentAccounts[]> {
    const services = await this.allowedServices(holder);
    const pins = await agentsWithServiceSettingsFor(
      holder.tenantId,
      services.map((service) => service.id)
    );
    const configurations = await this.store.readAll(services, this.ownerOf(holder));
    const byAgent = new Map<string, AgentServiceSettingsPin[]>();
    for (const pin of pins) byAgent.set(pin.agentId, [...(byAgent.get(pin.agentId) ?? []), pin]);
    const listed: AgentAccounts[] = [];
    for (const [agentId, agentPins] of byAgent) {
      const environmentId = await this.delivery.agentBehaviourEnvironmentId(
        holder.tenantId,
        agentId,
        agentPins[0].agentOrigin
      );
      const carried = new Set(
        agentPins.filter((pin) => pin.environmentId === environmentId).map((pin) => pin.externalServiceId)
      );
      const accounts = services
        .filter((service) => carried.has(service.id))
        .map((service) => ({
          serviceId: service.id,
          displayName: service.manifest.displayName,
          status: statusOf(configurations.get(service.id) ?? NOT_CONNECTED),
        }));
      if (accounts.length > 0) listed.push({ agentId, accounts });
    }
    return listed;
  }

  async ownCallsScope(holder: AccountHolder, serviceId: string): Promise<CallLogScope> {
    const service = await this.availablePersonal(holder.tenantId, serviceId);
    return { tenantId: holder.tenantId, serviceId: service.id, copy: 'default', owner: holder.userId };
  }

  protected viewed(_service: RegisteredService, view: AccountView): Promise<AccountView> {
    return Promise.resolve(view);
  }

  protected async serviceFor(holder: AccountHolder, serviceId: string, use: AccountUse): Promise<RegisteredService> {
    if (use === 'remove') return this.anyPersonal(holder.tenantId, serviceId);
    const service = await this.availablePersonal(holder.tenantId, serviceId);
    if (!(await isAllowedToUse(holder.tenantId, holder.userId, service.id))) {
      throw new ForbiddenException({
        code: 'not-allowed-to-use-service',
        message: notAllowedToUseMessage(service.manifest.displayName),
      });
    }
    return service;
  }

  private async anyPersonal(tenantId: string, serviceId: string): Promise<RegisteredService> {
    const service = await this.registry.byIdForTenant(tenantId, serviceId);
    if (service?.mode !== 'personal') throw noPersonalService(serviceId);
    return service;
  }

  private async availablePersonal(tenantId: string, serviceId: string): Promise<RegisteredService> {
    const service = (await this.personalServices(tenantId)).find((candidate) => candidate.id === serviceId);
    if (!service) throw noPersonalService(serviceId);
    return service;
  }

  private async allowedServices(holder: AccountHolder): Promise<RegisteredService[]> {
    const personal = await this.personalServices(holder.tenantId);
    const allowed = await allowedToUseAmong(
      holder.tenantId,
      holder.userId,
      personal.map((service) => service.id)
    );
    return personal.filter((service) => allowed.has(service.id));
  }

  private async personalServices(tenantId: string): Promise<RegisteredService[]> {
    return (await this.availability.availableToTenant(tenantId)).filter((service) => service.mode === 'personal');
  }
}
