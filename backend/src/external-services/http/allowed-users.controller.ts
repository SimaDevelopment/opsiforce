import { Body, Controller, Get, Param, Put, Req, UseFilters } from '@nestjs/common';
import type { UserSelection } from '@opsiforce/external-service-sdk';
import type { FastifyRequest } from 'fastify';
import { RequireAnyPermission, RequirePermission } from '../../permission/permission.guard';
import { CurrentTenant, type TenantContext } from '../../tenant/tenant.decorator';
import { CurrentUser, type UserContext } from '../../user/user.decorator';
import { allowedUsersOf, saveAllowedUsers } from '../access/allowed-users';
import { InvalidConfigurationFilter } from '../configuration/invalid-configuration.error';
import { ServiceViews } from '../configuration/service-views';
import { userIdOf } from '../configuration/user-ids';
import { managesCustomServices } from './tenant-services.controller';

export interface AllowedUsersView {
  selection: UserSelection;
}

@Controller('external-services/services')
@RequireAnyPermission(['can_manage_tenant_external_services', 'can_manage_platform_external_services'])
@UseFilters(InvalidConfigurationFilter)
export class AllowedUsersController {
  constructor(private readonly views: ServiceViews) {}

  @Get(':id/allowed-users')
  async read(
    @Param('id') id: string,
    @CurrentTenant() tenant: TenantContext,
    @Req() req: FastifyRequest
  ): Promise<AllowedUsersView> {
    await this.views.requireTenantService(tenant.tenantId, id, managesCustomServices(req));
    return { selection: await allowedUsersOf(tenant.tenantId, id) };
  }

  @Put(':id/allowed-users')
  @RequirePermission('can_manage_tenant_external_services')
  async write(
    @Param('id') id: string,
    @Body() body: { selection?: unknown } | undefined,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<AllowedUsersView> {
    await this.views.requireTenantService(tenant.tenantId, id, true);
    return {
      selection: await saveAllowedUsers(tenant.tenantId, id, body?.selection, await userIdOf(user.userId)),
    };
  }
}
