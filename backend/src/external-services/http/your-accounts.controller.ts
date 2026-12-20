import { Controller, Get, Inject, Param, Query, UseFilters } from '@nestjs/common';
import { CurrentTenant, type TenantContext } from '../../tenant/tenant.decorator';
import { CurrentUser, type UserContext } from '../../user/user.decorator';
import { parseCallLogQuery, ServiceCallLog, type CallLogPage } from '../calls/service-call-log';
import type { AccountView } from '../configuration/account-lane';
import { InvalidConfigurationFilter } from '../configuration/invalid-configuration.error';
import { YourAccounts, type AgentAccounts } from '../configuration/your-accounts';
import { accountHolderOf, AccountRoutes } from './account-routes';

@Controller('external-services/accounts')
export class YourAccountsController {
  constructor(private readonly accounts: YourAccounts) {}

  @Get()
  async list(@CurrentTenant() tenant: TenantContext, @CurrentUser() user: UserContext): Promise<AccountView[]> {
    return this.accounts.list(await accountHolderOf(tenant, user));
  }

  @Get('agents')
  async byAgent(@CurrentTenant() tenant: TenantContext, @CurrentUser() user: UserContext): Promise<AgentAccounts[]> {
    return this.accounts.byAgent(await accountHolderOf(tenant, user));
  }
}

@Controller('external-services/accounts/:serviceId')
@UseFilters(InvalidConfigurationFilter)
export class YourAccountController extends AccountRoutes<AccountView, YourAccounts>(YourAccounts) {
  @Inject(ServiceCallLog) private readonly callLog!: ServiceCallLog;

  @Get('call-log')
  async readOwnCalls(
    @Param('serviceId') serviceId: string,
    @Query() query: Record<string, unknown>,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<CallLogPage> {
    const page = parseCallLogQuery(query);
    const scope = await this.accounts.ownCallsScope(await accountHolderOf(tenant, user), serviceId);
    return this.callLog.page(scope, page);
  }
}
