import { Body, Controller, Delete, Get, Param, Patch, Put } from '@nestjs/common';
import { RequirePermission } from '../permission/permission.guard';
import { CurrentTenant, PlatformScope, type TenantContext } from '../tenant/tenant.decorator';
import { CurrentUser, type UserContext } from '../user/user.decorator';
import { MeterLedger } from './meter-ledger';
import { MeterOrganizationView, type OrganizationMeterView, type ProjectMeterDetail } from './meter-organization-view';
import { assertMeter, type PlatformMeterSettings, type TenantMeterSettings } from './meter-settings';
import { MeterSettings, meteredProjectOf } from './meter-settings.service';
import type { ProjectMeterUsage } from './meter-usage';

@Controller('meters')
export class MeterController {
  constructor(
    private readonly settings: MeterSettings,
    private readonly ledger: MeterLedger,
    private readonly organizationView: MeterOrganizationView
  ) {}

  @Get('organization/:meter')
  @RequirePermission('can_manage_tenant_budget')
  organization(@Param('meter') meter: string, @CurrentTenant() tenant: TenantContext): Promise<OrganizationMeterView> {
    return this.organizationView.ofTenant(assertMeter(meter), tenant.tenantId, new Date());
  }

  @Get('organization/:meter/projects/:projectId')
  @RequirePermission('can_manage_tenant_budget')
  async organizationProject(
    @Param('meter') meter: string,
    @Param('projectId') projectId: string,
    @CurrentTenant() tenant: TenantContext
  ): Promise<ProjectMeterDetail> {
    const metered = await meteredProjectOf(projectId, tenant.tenantId);
    return this.organizationView.ofProject(assertMeter(meter), metered.projectId, new Date());
  }

  @Get('platform')
  @RequirePermission('can_manage_platform_defaults')
  platform(): Promise<PlatformMeterSettings[]> {
    return this.settings.platform();
  }

  @Patch('platform/:meter')
  @RequirePermission('can_manage_platform_defaults')
  updatePlatform(
    @Param('meter') meter: string,
    @Body() body: unknown,
    @CurrentUser() user: UserContext
  ): Promise<PlatformMeterSettings> {
    return this.settings.updatePlatform(assertMeter(meter), body, user);
  }

  @Get('tenants/:tenantId/:meter')
  @PlatformScope()
  @RequirePermission('can_manage_platform_defaults')
  tenant(@Param('tenantId') tenantId: string, @Param('meter') meter: string): Promise<TenantMeterSettings> {
    return this.settings.forTenant(assertMeter(meter), tenantId);
  }

  @Put('tenants/:tenantId/:meter/:setting')
  @PlatformScope()
  @RequirePermission('can_manage_platform_defaults')
  setTenant(
    @Param('tenantId') tenantId: string,
    @Param('meter') meter: string,
    @Param('setting') setting: string,
    @Body() body: { value?: unknown } | undefined,
    @CurrentUser() user: UserContext
  ): Promise<TenantMeterSettings> {
    return this.settings.setTenant(tenantId, assertMeter(meter), setting, body?.value, user);
  }

  @Delete('tenants/:tenantId/:meter/:setting')
  @PlatformScope()
  @RequirePermission('can_manage_platform_defaults')
  followPlatform(
    @Param('tenantId') tenantId: string,
    @Param('meter') meter: string,
    @Param('setting') setting: string,
    @CurrentUser() user: UserContext
  ): Promise<TenantMeterSettings> {
    return this.settings.followPlatform(tenantId, assertMeter(meter), setting, user);
  }

  @Get('projects/:projectId/:meter')
  async project(
    @Param('projectId') projectId: string,
    @Param('meter') meter: string,
    @CurrentTenant() tenant: TenantContext
  ): Promise<ProjectMeterUsage> {
    const metered = await meteredProjectOf(projectId, tenant.tenantId);
    return this.ledger.projectUsage(assertMeter(meter), metered, new Date());
  }

  @Put('projects/:projectId/:meter/allowance')
  @RequirePermission('can_manage_project_budget_settings')
  async setProjectAllowance(
    @Param('projectId') projectId: string,
    @Param('meter') meter: string,
    @Body() body: { value?: unknown } | undefined,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<ProjectMeterUsage> {
    const metered = await meteredProjectOf(projectId, tenant.tenantId);
    await this.settings.setProjectAllowance(metered, assertMeter(meter), body?.value, user);
    return this.ledger.projectUsage(assertMeter(meter), metered, new Date());
  }

  @Delete('projects/:projectId/:meter/allowance')
  @RequirePermission('can_manage_project_budget_settings')
  async followTenant(
    @Param('projectId') projectId: string,
    @Param('meter') meter: string,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<ProjectMeterUsage> {
    const metered = await meteredProjectOf(projectId, tenant.tenantId);
    await this.settings.followTenant(metered, assertMeter(meter), user);
    return this.ledger.projectUsage(assertMeter(meter), metered, new Date());
  }
}
