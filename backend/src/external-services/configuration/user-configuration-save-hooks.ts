import { Injectable } from '@nestjs/common';
import { HookCalls, type HookFailure, type HookOutcome } from '../gate/hook-calls';
import type { RegisteredService } from '../registry/service-registry';
import { ConfigurationDelivery } from './configuration-delivery';
import type { ConfigurationValues } from './configuration-values';
import { PendingHooks } from './pending-hooks';
import {
  userConfigurationFromStored,
  userPlaceOf,
  UserConfigurationStore,
  type UserConfiguration,
  type UserConfigurationChange,
  type UserConfigurationOwner,
} from './user-configuration.store';

const HOOK = 'onUserConfigurationSaved';

function savedValues(configuration: UserConfiguration | null): ConfigurationValues | null {
  return configuration?.saved ? configuration.values : null;
}

function failureOf(outcome: HookOutcome): HookFailure | null {
  return outcome.kind === 'failed' ? { callId: outcome.callId, code: outcome.code, detail: outcome.detail } : null;
}

@Injectable()
export class UserConfigurationSaveHooks {
  constructor(
    private readonly store: UserConfigurationStore,
    private readonly hooks: HookCalls,
    private readonly pending: PendingHooks,
    private readonly delivery: ConfigurationDelivery
  ) {}

  async saved(
    service: RegisteredService,
    owner: UserConfigurationOwner,
    change: UserConfigurationChange
  ): Promise<HookFailure | null> {
    const configId = await this.store.rowIdOf(service, owner);
    if (!configId) return null;
    const pending = await this.pending.of({ level: 'user', configId });
    const previous = pending
      ? savedValues(pending.previous && userConfigurationFromStored(service, pending.previous))
      : savedValues(change.previous);
    const outcome = await this.send(service, owner, previous, savedValues(change.current));
    return this.pending.settle({ level: 'user', configId }, outcome, previous, userPlaceOf(service, owner));
  }

  async removed(
    service: RegisteredService,
    owner: UserConfigurationOwner,
    previous: UserConfiguration
  ): Promise<HookFailure | null> {
    return failureOf(await this.send(service, owner, savedValues(previous), null));
  }

  async retry(service: RegisteredService, owner: UserConfigurationOwner): Promise<HookFailure | null> {
    const current = await this.store.read(service, owner);
    return this.saved(service, owner, { previous: null, current });
  }

  async discard(service: RegisteredService, owner: UserConfigurationOwner): Promise<void> {
    const configId = await this.store.rowIdOf(service, owner);
    if (configId) await this.pending.clear({ level: 'user', configId });
  }

  async failureOf(service: RegisteredService, owner: UserConfigurationOwner): Promise<HookFailure | null> {
    const configId = await this.store.rowIdOf(service, owner);
    return configId ? ((await this.pending.of({ level: 'user', configId }))?.failure ?? null) : null;
  }

  private send(
    service: RegisteredService,
    owner: UserConfigurationOwner,
    previous: ConfigurationValues | null,
    current: ConfigurationValues | null
  ): Promise<HookOutcome> {
    return this.hooks.call({
      service,
      hook: HOOK,
      for: { tenantId: owner.tenantId, user: owner.userId },
      deliver: () => this.delivery.forUserHook({ service, owner, previous, current }),
    });
  }
}
