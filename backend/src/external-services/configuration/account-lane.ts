import type { Form } from '@opsiforce/external-service-sdk';
import { SecretSealer } from '../../sealing/secret-sealer';
import { FormCalls, type FormCallRequest } from '../gate/form-calls';
import type { HookFailure } from '../gate/hook-calls';
import type { GateAnswer } from '../gate/service-answers';
import { OAuthConnections, type OAuthTarget } from '../oauth/oauth-connections';
import type { RegisteredService } from '../registry/service-registry';
import {
  accountLabelsAt,
  masked,
  reconnectRequiredKeys,
  StoredOAuthConnection,
  type AccountLabels,
  type ConfigurationValues,
} from './configuration-values';
import type { RevealedSecret } from './generated-values';
import { rotationTarget } from './rotation';
import { summaryOf, type ServiceSummary } from './service-views';
import { UserConfigurationSaveHooks } from './user-configuration-save-hooks';
import {
  UserConfigurationStore,
  userPlaceOf,
  type UserConfiguration,
  type UserConfigurationOwner,
  type UserConfigurationSave,
} from './user-configuration.store';

export type AccountStatus = 'connected' | 'needs-attention' | 'reconnect-required' | 'not-connected';

export interface AccountView extends ServiceSummary {
  status: AccountStatus;
  accountLabel: string | null;
  userForm: Form;
  userConfiguration: { values: ConfigurationValues; missing: string[] };
  hookFailure: HookFailure | null;
}

export type Saved<View> = View & { revealed: RevealedSecret[] };

export interface AccountHolder {
  tenantId: string;
  userId: string;
}

export type AccountUse = 'use' | 'remove';

export const NOT_CONNECTED: UserConfiguration = { saved: false, values: {}, missing: [] };

export function statusOf(configuration: UserConfiguration): AccountStatus {
  if (!configuration.saved) return 'not-connected';
  if (reconnectRequiredKeys(configuration.values).length > 0) return 'reconnect-required';
  return configuration.missing.length === 0 ? 'connected' : 'needs-attention';
}

function accountLabelOf(values: ConfigurationValues, accountLabels: AccountLabels): string | null {
  const connection = Object.values(values).find((value) => value instanceof StoredOAuthConnection);
  return connection ? accountLabels(connection) : null;
}

function accountViewOf(
  service: RegisteredService,
  configuration: UserConfiguration,
  hookFailure: HookFailure | null,
  accountLabels: AccountLabels
): AccountView {
  const userForm = service.manifest.userForm ?? [];
  return {
    ...summaryOf(service),
    status: statusOf(configuration),
    accountLabel: accountLabelOf(configuration.values, accountLabels),
    userForm,
    userConfiguration: {
      values: masked(userForm, configuration.values, accountLabels),
      missing: configuration.missing,
    },
    hookFailure,
  };
}

export abstract class AccountLane<View extends AccountView> {
  protected abstract readonly environment: UserConfigurationOwner['environment'];

  constructor(
    protected readonly store: UserConfigurationStore,
    protected readonly saveHooks: UserConfigurationSaveHooks,
    private readonly formCalls: FormCalls,
    private readonly oauth: OAuthConnections,
    private readonly sealer: SecretSealer
  ) {}

  abstract returnAddress(serviceId: string): string;

  protected abstract serviceFor(holder: AccountHolder, serviceId: string, use: AccountUse): Promise<RegisteredService>;

  protected abstract viewed(service: RegisteredService, view: AccountView): Promise<View>;

  protected async afterSave(_holder: AccountHolder, _service: RegisteredService): Promise<void> {}

  async view(holder: AccountHolder, serviceId: string): Promise<View> {
    const service = await this.serviceFor(holder, serviceId, 'use');
    return this.read(service, this.ownerOf(holder), await this.saveHooks.failureOf(service, this.ownerOf(holder)));
  }

  async save(holder: AccountHolder, serviceId: string, values: unknown): Promise<Saved<View>> {
    const service = await this.serviceFor(holder, serviceId, 'use');
    const owner = this.ownerOf(holder);
    const saved = await this.store.saveAndReport(service, owner, values);
    await this.afterSave(holder, service);
    return this.savedView(service, owner, saved);
  }

  async rotate(holder: AccountHolder, serviceId: string, target: unknown): Promise<Saved<View>> {
    const service = await this.serviceFor(holder, serviceId, 'use');
    const owner = this.ownerOf(holder);
    const current = await this.store.read(service, owner);
    const rotate = rotationTarget(service.manifest.userForm ?? [], current.values, target);
    return this.savedView(service, owner, await this.store.saveAndReport(service, owner, current.values, { rotate }));
  }

  async remove(holder: AccountHolder, serviceId: string): Promise<View> {
    const service = await this.serviceFor(holder, serviceId, 'remove');
    const owner = this.ownerOf(holder);
    const removed = await this.store.remove(service, owner);
    return this.read(service, owner, removed ? await this.saveHooks.removed(service, owner, removed) : null);
  }

  async retryHook(holder: AccountHolder, serviceId: string): Promise<View> {
    const service = await this.serviceFor(holder, serviceId, 'use');
    const owner = this.ownerOf(holder);
    return this.read(service, owner, await this.saveHooks.retry(service, owner));
  }

  async discardHook(holder: AccountHolder, serviceId: string): Promise<View> {
    const service = await this.serviceFor(holder, serviceId, 'use');
    const owner = this.ownerOf(holder);
    await this.saveHooks.discard(service, owner);
    return this.read(service, owner, null);
  }

  async oauthTarget(holder: AccountHolder, serviceId: string, use: AccountUse = 'use'): Promise<OAuthTarget> {
    return { level: 'user', service: await this.serviceFor(holder, serviceId, use), owner: this.ownerOf(holder) };
  }

  async forgetConnection(holder: AccountHolder, serviceId: string, fieldKey: string): Promise<View> {
    const target = await this.oauthTarget(holder, serviceId, 'remove');
    const hookFailure = await this.oauth.forget(target, fieldKey, holder.userId);
    return this.read(target.service, this.ownerOf(holder), hookFailure);
  }

  async formCall(holder: AccountHolder, serviceId: string, request: FormCallRequest): Promise<GateAnswer> {
    const service = await this.serviceFor(holder, serviceId, 'use');
    const owner = this.ownerOf(holder);
    return this.formCalls.callUserForm({
      ...request,
      service,
      owner,
      userConfiguration: await this.store.read(service, owner),
    });
  }

  protected ownerOf(holder: AccountHolder): UserConfigurationOwner {
    return { tenantId: holder.tenantId, userId: holder.userId, environment: this.environment };
  }

  protected viewOf(
    service: RegisteredService,
    owner: UserConfigurationOwner,
    configuration: UserConfiguration,
    hookFailure: HookFailure | null
  ): Promise<View> {
    const accountLabels = accountLabelsAt(this.sealer, userPlaceOf(service, owner));
    return this.viewed(service, accountViewOf(service, configuration, hookFailure, accountLabels));
  }

  private async read(
    service: RegisteredService,
    owner: UserConfigurationOwner,
    hookFailure: HookFailure | null
  ): Promise<View> {
    return this.viewOf(service, owner, await this.store.read(service, owner), hookFailure);
  }

  private async savedView(
    service: RegisteredService,
    owner: UserConfigurationOwner,
    saved: UserConfigurationSave
  ): Promise<Saved<View>> {
    const hookFailure = await this.saveHooks.saved(service, owner, saved);
    return { ...(await this.viewOf(service, owner, saved.current, hookFailure)), revealed: saved.revealed };
  }
}
