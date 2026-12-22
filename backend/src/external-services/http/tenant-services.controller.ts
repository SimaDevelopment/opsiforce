import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseFilters,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { RequireAnyPermission, RequirePermission } from '../../permission/permission.guard';
import { getGroupsHeader, hasPermission } from '../../permission/permission.utils';
import { CurrentTenant, type TenantContext } from '../../tenant/tenant.decorator';
import { CurrentUser, type UserContext } from '../../user/user.decorator';
import { parseCallLogQuery, ServiceCallLog, type CallLogPage } from '../calls/service-call-log';
import { parseServiceCopy } from '../calls/service-records-file';
import { InvalidConfigurationFilter } from '../configuration/invalid-configuration.error';
import { userIdOf } from '../configuration/user-ids';
import {
  ServiceViews,
  type CustomServiceView,
  type DevelopmentServiceView,
  type TenantServiceView,
  type SavedCustomServiceView,
  type UncallableCustomServiceView,
} from '../configuration/service-views';
import { CustomServiceRepository } from '../custom/custom-service.repository';
import { customServiceSummaryOf, type CustomServiceSummary } from '../custom/custom-service-summary';
import { FormCalls, formCallRouteOf } from '../gate/form-calls';
import { sendGateAnswer } from '../gate/service-answers';
import type { ServiceLane } from '../registry/custom-service-catalog';
import { returnAddress } from '../oauth/oauth-callback';
import { OAuthConnections, type OAuthStart } from '../oauth/oauth-connections';
import { ServiceRegistry } from '../registry/service-registry';
import { parseUsageMonth, ServiceUsage, type ServiceUsageView } from '../usage/service-usage';

export type TenantServiceEntry = TenantServiceView | CustomServiceSummary;

function serviceReturn(id: string): string {
  return `/store/external-services/${encodeURIComponent(id)}`;
}

export function managesCustomServices(req: FastifyRequest): boolean {
  return hasPermission(getGroupsHeader(req), 'can_manage_tenant_external_services');
}

@Controller('external-services/services')
@RequireAnyPermission(['can_manage_tenant_external_services', 'can_manage_platform_external_services'])
@UseFilters(InvalidConfigurationFilter)
export class TenantServicesController {
  constructor(
    private readonly views: ServiceViews,
    private readonly customServices: CustomServiceRepository,
    private readonly registry: ServiceRegistry,
    private readonly callLog: ServiceCallLog,
    private readonly usage: ServiceUsage,
    private readonly formCalls: FormCalls,
    private readonly oauth: OAuthConnections
  ) {}

  @Get()
  async list(@CurrentTenant() tenant: TenantContext, @Req() req: FastifyRequest): Promise<TenantServiceEntry[]> {
    const builtIns = await this.views.tenantList(tenant.tenantId);
    if (!managesCustomServices(req)) return builtIns;
    const [rows, callable] = await Promise.all([
      this.customServices.listForTenant(tenant.tenantId),
      this.registry.listForTenant(tenant.tenantId),
    ]);
    const publishedIn = await this.customServices.publishedEnvironmentIds(rows.map((row) => row.builderChatId));
    const builtInSlugs = new Set(this.registry.list().map((service) => service.slug));
    return [
      ...builtIns,
      ...rows.map((row) =>
        customServiceSummaryOf(row, {
          published: callable.find((service) => service.id === row.id),
          publishedEnvironmentIds: publishedIn.get(row.builderChatId) ?? [],
          hidesBuiltIn: builtInSlugs.has(row.slug),
        })
      ),
    ];
  }

  @Get(':id')
  get(
    @Param('id') id: string,
    @CurrentTenant() tenant: TenantContext,
    @Req() req: FastifyRequest
  ): Promise<TenantServiceView | CustomServiceView | UncallableCustomServiceView> {
    return this.views.tenantView(tenant.tenantId, id, managesCustomServices(req));
  }

  @Put(':id/configuration')
  @RequirePermission('can_manage_tenant_external_services')
  async saveServiceConfiguration(
    @Param('id') id: string,
    @Body() body: { values?: unknown } | undefined,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<SavedCustomServiceView> {
    return this.views.saveCustomServiceConfiguration(tenant.tenantId, id, body?.values, await userIdOf(user.userId));
  }

  @Post(':id/configuration/rotate')
  @HttpCode(200)
  @RequirePermission('can_manage_tenant_external_services')
  async rotateServiceConfiguration(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<SavedCustomServiceView> {
    return this.views.rotateCustomServiceConfiguration(tenant.tenantId, id, body, await userIdOf(user.userId));
  }

  @Post(':id/configuration/hook/retry')
  @HttpCode(200)
  @RequirePermission('can_manage_tenant_external_services')
  retryServiceConfigurationHook(
    @Param('id') id: string,
    @CurrentTenant() tenant: TenantContext
  ): Promise<CustomServiceView> {
    return this.views.retryCustomServiceConfigurationHook(tenant.tenantId, id);
  }

  @Post(':id/configuration/hook/discard')
  @HttpCode(200)
  @RequirePermission('can_manage_tenant_external_services')
  discardServiceConfigurationHook(
    @Param('id') id: string,
    @CurrentTenant() tenant: TenantContext
  ): Promise<CustomServiceView> {
    return this.views.discardCustomServiceConfigurationHook(tenant.tenantId, id);
  }

  @Get(':id/development')
  @RequirePermission('can_manage_tenant_external_services')
  getDevelopment(@Param('id') id: string, @CurrentTenant() tenant: TenantContext): Promise<DevelopmentServiceView> {
    return this.views.developmentView(tenant.tenantId, id);
  }

  @Put(':id/development/configuration')
  @RequirePermission('can_manage_tenant_external_services')
  async saveDevelopmentConfiguration(
    @Param('id') id: string,
    @Body() body: { values?: unknown } | undefined,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<DevelopmentServiceView> {
    return this.views.saveDevelopmentConfiguration(tenant.tenantId, id, body?.values, await userIdOf(user.userId));
  }

  @Post(':id/development/configuration/rotate')
  @HttpCode(200)
  @RequirePermission('can_manage_tenant_external_services')
  async rotateDevelopmentConfiguration(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<DevelopmentServiceView> {
    return this.views.rotateDevelopmentConfiguration(tenant.tenantId, id, body, await userIdOf(user.userId));
  }

  @Post(':id/development/configuration/hook/retry')
  @HttpCode(200)
  @RequirePermission('can_manage_tenant_external_services')
  retryDevelopmentConfigurationHook(
    @Param('id') id: string,
    @CurrentTenant() tenant: TenantContext
  ): Promise<DevelopmentServiceView> {
    return this.views.retryDevelopmentConfigurationHook(tenant.tenantId, id);
  }

  @Post(':id/development/configuration/hook/discard')
  @HttpCode(200)
  @RequirePermission('can_manage_tenant_external_services')
  discardDevelopmentConfigurationHook(
    @Param('id') id: string,
    @CurrentTenant() tenant: TenantContext
  ): Promise<DevelopmentServiceView> {
    return this.views.discardDevelopmentConfigurationHook(tenant.tenantId, id);
  }

  @Post(':id/development/configuration/copy-from-production')
  @HttpCode(200)
  @RequirePermission('can_manage_tenant_external_services')
  async copyProductionToDevelopment(
    @Param('id') id: string,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<DevelopmentServiceView> {
    return this.views.copyProductionToDevelopment(tenant.tenantId, id, await userIdOf(user.userId));
  }

  @Post(':id/configuration/oauth/:field/start')
  @HttpCode(200)
  @RequirePermission('can_manage_tenant_external_services')
  async startServiceConnection(
    @Param('id') id: string,
    @Param('field') field: string,
    @Body() body: { returnTo?: unknown } | undefined,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<OAuthStart> {
    return this.oauth.start(
      await this.views.customOAuthTarget(tenant.tenantId, id),
      field,
      await this.signedIn(user),
      returnAddress(body?.returnTo, serviceReturn(id))
    );
  }

  @Delete(':id/configuration/oauth/:field')
  @RequirePermission('can_manage_tenant_external_services')
  async forgetServiceConnection(
    @Param('id') id: string,
    @Param('field') field: string,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext,
    @Req() req: FastifyRequest
  ): Promise<TenantServiceView | CustomServiceView | UncallableCustomServiceView> {
    await this.oauth.forget(await this.views.customOAuthTarget(tenant.tenantId, id), field, await this.signedIn(user));
    return this.views.tenantView(tenant.tenantId, id, managesCustomServices(req));
  }

  @Post(':id/development/configuration/oauth/:field/start')
  @HttpCode(200)
  @RequirePermission('can_manage_tenant_external_services')
  async startDevelopmentConnection(
    @Param('id') id: string,
    @Param('field') field: string,
    @Body() body: { returnTo?: unknown } | undefined,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<OAuthStart> {
    return this.oauth.start(
      await this.views.developmentOAuthTarget(tenant.tenantId, id),
      field,
      await this.signedIn(user),
      returnAddress(body?.returnTo, serviceReturn(id))
    );
  }

  @Delete(':id/development/configuration/oauth/:field')
  @RequirePermission('can_manage_tenant_external_services')
  async forgetDevelopmentConnection(
    @Param('id') id: string,
    @Param('field') field: string,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<DevelopmentServiceView> {
    await this.oauth.forget(
      await this.views.developmentOAuthTarget(tenant.tenantId, id),
      field,
      await this.signedIn(user)
    );
    return this.views.developmentView(tenant.tenantId, id);
  }

  @Post(':id/development/:route/:name')
  @RequirePermission('can_manage_tenant_external_services')
  async callDevelopmentServiceForm(
    @Param('id') id: string,
    @Param('route') route: string,
    @Param('name') name: string,
    @Body() body: unknown,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext,
    @Res() reply: FastifyReply
  ): Promise<void> {
    await this.sendServiceFormCall(reply, { id, route, name, body, tenant, user, lane: 'development' });
  }

  @Post(':id/:route/:name')
  @RequirePermission('can_manage_tenant_external_services')
  async callServiceForm(
    @Param('id') id: string,
    @Param('route') route: string,
    @Param('name') name: string,
    @Body() body: unknown,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext,
    @Res() reply: FastifyReply
  ): Promise<void> {
    await this.sendServiceFormCall(reply, { id, route, name, body, tenant, user, lane: 'default' });
  }

  private async signedIn(user: UserContext): Promise<string> {
    const userId = await userIdOf(user.userId);
    if (!userId) throw new UnauthorizedException('No signed-in person');
    return userId;
  }

  private async sendServiceFormCall(
    reply: FastifyReply,
    call: {
      id: string;
      route: string;
      name: string;
      body: unknown;
      tenant: TenantContext;
      user: UserContext;
      lane: ServiceLane;
    }
  ): Promise<void> {
    const formCallRoute = formCallRouteOf(call.route);
    if (!formCallRoute) throw new NotFoundException(`No form call route ${call.route}`);
    await sendGateAnswer(
      reply,
      await this.formCalls.callServiceForm({
        serviceId: call.id,
        tenantId: call.tenant.tenantId,
        route: formCallRoute,
        name: call.name,
        body: call.body,
        lane: call.lane,
        askedBy: await userIdOf(call.user.userId),
      })
    );
  }

  @Get(':id/call-log')
  @RequirePermission('can_manage_tenant_external_services')
  readCallLog(
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
    @CurrentTenant() tenant: TenantContext
  ): Promise<CallLogPage> {
    const page = parseCallLogQuery(query);
    const copy = parseServiceCopy(query.copy);
    return this.callLog.page({ tenantId: tenant.tenantId, serviceId: id, copy }, page);
  }

  @Get(':id/usage')
  @RequirePermission('can_manage_tenant_external_services')
  readUsage(
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
    @CurrentTenant() tenant: TenantContext
  ): Promise<ServiceUsageView> {
    return this.usage.view(tenant.tenantId, id, parseServiceCopy(query.copy), parseUsageMonth(query.month));
  }
}
