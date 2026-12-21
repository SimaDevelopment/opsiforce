import { Injectable, NotFoundException } from '@nestjs/common';
import { db } from '../../../db';
import { SecretSealer } from '../../sealing/secret-sealer';
import type { ProjectOwner } from '../access/owner-only';
import { FormCalls } from '../gate/form-calls';
import { OAuthConnections } from '../oauth/oauth-connections';
import type { RegisteredService } from '../registry/service-registry';
import { developmentAccountLink } from './account-links';
import { AccountLane, type AccountHolder, type AccountView } from './account-lane';
import { developmentTesterOf, makeDevelopmentTester } from './development-testers';
import { ServiceViews } from './service-views';
import { UserConfigurationSaveHooks } from './user-configuration-save-hooks';
import { UserConfigurationStore } from './user-configuration.store';

export interface DevelopmentAccountView extends AccountView {
  tester: ProjectOwner | null;
}

@Injectable()
export class DevelopmentAccounts extends AccountLane<DevelopmentAccountView> {
  protected readonly environment = 'development';

  constructor(
    store: UserConfigurationStore,
    saveHooks: UserConfigurationSaveHooks,
    formCalls: FormCalls,
    oauth: OAuthConnections,
    sealer: SecretSealer,
    private readonly views: ServiceViews
  ) {
    super(store, saveHooks, formCalls, oauth, sealer);
  }

  returnAddress(serviceId: string): string {
    return developmentAccountLink(serviceId);
  }

  async test(holder: AccountHolder, serviceId: string): Promise<DevelopmentAccountView> {
    const service = await this.serviceFor(holder, serviceId);
    await makeDevelopmentTester(db, service.id, holder.userId);
    return this.view(holder, serviceId);
  }

  protected async afterSave(holder: AccountHolder, service: RegisteredService): Promise<void> {
    await makeDevelopmentTester(db, service.id, holder.userId);
  }

  protected async viewed(service: RegisteredService, view: AccountView): Promise<DevelopmentAccountView> {
    return { ...view, tester: await developmentTesterOf(service.id) };
  }

  protected async serviceFor(holder: AccountHolder, serviceId: string): Promise<RegisteredService> {
    const development = await this.views.developmentCopy(holder.tenantId, serviceId);
    if (development.mode !== 'personal') {
      throw new NotFoundException(`${development.manifest.displayName} is Shared: it has no Development account`);
    }
    return development;
  }
}
