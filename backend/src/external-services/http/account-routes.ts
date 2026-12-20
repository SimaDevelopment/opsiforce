import {
  Body,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Res,
  UnauthorizedException,
  type Type,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { CurrentTenant, type TenantContext } from '../../tenant/tenant.decorator';
import { CurrentUser, type UserContext } from '../../user/user.decorator';
import type { AccountHolder, AccountLane, AccountView, Saved } from '../configuration/account-lane';
import { userIdOf } from '../configuration/user-ids';
import { formCallRouteOf } from '../gate/form-calls';
import { sendGateAnswer } from '../gate/service-answers';
import { returnAddress } from '../oauth/oauth-callback';
import { OAuthConnections, type OAuthStart } from '../oauth/oauth-connections';

export async function accountHolderOf(tenant: TenantContext, user: UserContext): Promise<AccountHolder> {
  const userId = await userIdOf(user.userId);
  if (!userId) throw new UnauthorizedException('No signed-in person');
  return { tenantId: tenant.tenantId, userId };
}

export function AccountRoutes<View extends AccountView, Lane extends AccountLane<View>>(lane: Type<Lane>) {
  abstract class Routes {
    constructor(
      @Inject(lane) readonly accounts: Lane,
      @Inject(OAuthConnections) readonly oauth: OAuthConnections
    ) {}

    @Get()
    async view(
      @Param('serviceId') serviceId: string,
      @CurrentTenant() tenant: TenantContext,
      @CurrentUser() user: UserContext
    ): Promise<View> {
      return this.accounts.view(await accountHolderOf(tenant, user), serviceId);
    }

    @Put('configuration')
    async save(
      @Param('serviceId') serviceId: string,
      @Body() body: { values?: unknown } | undefined,
      @CurrentTenant() tenant: TenantContext,
      @CurrentUser() user: UserContext
    ): Promise<Saved<View>> {
      return this.accounts.save(await accountHolderOf(tenant, user), serviceId, body?.values);
    }

    @Delete('configuration')
    async remove(
      @Param('serviceId') serviceId: string,
      @CurrentTenant() tenant: TenantContext,
      @CurrentUser() user: UserContext
    ): Promise<View> {
      return this.accounts.remove(await accountHolderOf(tenant, user), serviceId);
    }

    @Post('configuration/rotate')
    @HttpCode(200)
    async rotate(
      @Param('serviceId') serviceId: string,
      @Body() body: unknown,
      @CurrentTenant() tenant: TenantContext,
      @CurrentUser() user: UserContext
    ): Promise<Saved<View>> {
      return this.accounts.rotate(await accountHolderOf(tenant, user), serviceId, body);
    }

    @Post('configuration/hook/retry')
    @HttpCode(200)
    async retryHook(
      @Param('serviceId') serviceId: string,
      @CurrentTenant() tenant: TenantContext,
      @CurrentUser() user: UserContext
    ): Promise<View> {
      return this.accounts.retryHook(await accountHolderOf(tenant, user), serviceId);
    }

    @Post('configuration/hook/discard')
    @HttpCode(200)
    async discardHook(
      @Param('serviceId') serviceId: string,
      @CurrentTenant() tenant: TenantContext,
      @CurrentUser() user: UserContext
    ): Promise<View> {
      return this.accounts.discardHook(await accountHolderOf(tenant, user), serviceId);
    }

    @Post('oauth/:field/start')
    @HttpCode(200)
    async startConnection(
      @Param('serviceId') serviceId: string,
      @Param('field') field: string,
      @Body() body: { returnTo?: unknown } | undefined,
      @CurrentTenant() tenant: TenantContext,
      @CurrentUser() user: UserContext
    ): Promise<OAuthStart> {
      const holder = await accountHolderOf(tenant, user);
      return this.oauth.start(
        await this.accounts.oauthTarget(holder, serviceId),
        field,
        holder.userId,
        returnAddress(body?.returnTo, this.accounts.returnAddress(serviceId))
      );
    }

    @Delete('oauth/:field')
    async forgetConnection(
      @Param('serviceId') serviceId: string,
      @Param('field') field: string,
      @CurrentTenant() tenant: TenantContext,
      @CurrentUser() user: UserContext
    ): Promise<View> {
      return this.accounts.forgetConnection(await accountHolderOf(tenant, user), serviceId, field);
    }

    @Post(':route/:name')
    async callForm(
      @Param('serviceId') serviceId: string,
      @Param('route') route: string,
      @Param('name') name: string,
      @Body() body: unknown,
      @CurrentTenant() tenant: TenantContext,
      @CurrentUser() user: UserContext,
      @Res() reply: FastifyReply
    ): Promise<void> {
      const formCallRoute = formCallRouteOf(route);
      if (!formCallRoute) throw new NotFoundException(`No form call route ${route}`);
      await sendGateAnswer(
        reply,
        await this.accounts.formCall(await accountHolderOf(tenant, user), serviceId, {
          route: formCallRoute,
          name,
          body,
        })
      );
    }
  }

  return Routes;
}
