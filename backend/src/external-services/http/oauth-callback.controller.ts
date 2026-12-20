import { Controller, Get, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { PlatformScope } from '../../tenant/tenant.decorator';
import { CurrentUser, type UserContext } from '../../user/user.decorator';
import { userIdOf } from '../configuration/user-ids';
import { OAuthCallback, type OAuthCallbackQuery } from '../oauth/oauth-callback';

@Controller('external-services/oauth')
export class OAuthCallbackController {
  constructor(private readonly callback: OAuthCallback) {}

  @Get('callback')
  @PlatformScope()
  async callbackFromProvider(
    @Query() query: OAuthCallbackQuery,
    @CurrentUser() user: UserContext,
    @Res() reply: FastifyReply
  ): Promise<void> {
    const location = await this.callback.complete(query, await userIdOf(user.userId));
    await reply.redirect(location, 302);
  }
}
