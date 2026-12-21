import { Controller, HttpCode, Param, Post, UseFilters } from '@nestjs/common';
import { RequirePermission } from '../../permission/permission.guard';
import { CurrentTenant, type TenantContext } from '../../tenant/tenant.decorator';
import { CurrentUser, type UserContext } from '../../user/user.decorator';
import { DevelopmentAccounts, type DevelopmentAccountView } from '../configuration/development-accounts';
import { InvalidConfigurationFilter } from '../configuration/invalid-configuration.error';
import { accountHolderOf, AccountRoutes } from './account-routes';

@Controller('external-services/services/:serviceId/development/account')
@RequirePermission('can_manage_tenant_external_services')
@UseFilters(InvalidConfigurationFilter)
export class DevelopmentAccountsController extends AccountRoutes<DevelopmentAccountView, DevelopmentAccounts>(
  DevelopmentAccounts
) {
  @Post('tester')
  @HttpCode(200)
  async test(
    @Param('serviceId') serviceId: string,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<DevelopmentAccountView> {
    return this.accounts.test(await accountHolderOf(tenant, user), serviceId);
  }
}
