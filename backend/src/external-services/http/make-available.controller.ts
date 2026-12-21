import { Controller, Get, HttpCode, Param, Post, UnauthorizedException } from '@nestjs/common';
import { CurrentTenant, type TenantContext } from '../../tenant/tenant.decorator';
import { CurrentUser, type UserContext } from '../../user/user.decorator';
import { MakeAvailable, type MakeAvailableView, type MakeAvailableViewer } from '../access/make-available';
import { userIdOf } from '../configuration/user-ids';

@Controller('external-services/projects/:projectId/make-available')
export class MakeAvailableController {
  constructor(private readonly makeAvailable: MakeAvailable) {}

  @Get()
  async view(
    @Param('projectId') projectId: string,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<MakeAvailableView> {
    return this.makeAvailable.view(await this.viewer(projectId, tenant, user));
  }

  @Post()
  @HttpCode(204)
  async run(
    @Param('projectId') projectId: string,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<void> {
    await this.makeAvailable.run(await this.viewer(projectId, tenant, user));
  }

  private async viewer(projectId: string, tenant: TenantContext, user: UserContext): Promise<MakeAvailableViewer> {
    const userId = await userIdOf(user.userId);
    if (!userId) throw new UnauthorizedException('No signed-in person');
    return { tenantId: tenant.tenantId, userId, projectId };
  }
}
