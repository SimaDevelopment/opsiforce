import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { Doorbell } from '../external-services/doorbell/doorbell';
import { Public } from '../tenant/tenant.decorator';
import { GatewayAuthGuard } from '../gateway/gateway-auth.guard';
import type { GatewayRequest } from '../gateway/gateway-key.service';
import { ProjectEnvironmentService } from '../project-environment/project-environment.service';
import { PublicUrlService } from '../project-environment/public-url.service';
import { AppService } from './app.service';
import { AppReadinessService } from './app-readiness.service';
import { AppSignInSetupService, type AppSignInSetup } from './app-sign-in-setup.service';
import { ProjectEventsService } from './project-events.service';

interface AppStateDto {
  serving?: boolean;
  live?: boolean;
  name?: string | null;
  description?: string | null;
  rerun?: string;
}

interface AppPublicUrlAnswer {
  publicUrl: string | null;
  servesAnExternalService: boolean;
}

@Public()
@UseGuards(GatewayAuthGuard)
@Controller('gateway/app')
export class AppAgentController {
  constructor(
    private readonly appService: AppService,
    private readonly appReadiness: AppReadinessService,
    private readonly projectEventsService: ProjectEventsService,
    private readonly doorbell: Doorbell,
    private readonly projectEnvironmentService: ProjectEnvironmentService,
    private readonly publicUrls: PublicUrlService,
    private readonly signInSetup: AppSignInSetupService
  ) {}

  @Get('public-url')
  async publicUrl(@Req() req: GatewayRequest): Promise<AppPublicUrlAnswer> {
    const { projectId, projectEnvironmentId } = req.gatewayContext;
    const env = await this.projectEnvironmentService.findById(projectEnvironmentId ?? projectId);
    return { publicUrl: this.publicUrls.publicUrlOnceLive(env), servesAnExternalService: env.servesAnExternalService };
  }

  @Get('sign-in')
  async signIn(@Req() req: GatewayRequest): Promise<AppSignInSetup> {
    const { projectId, projectEnvironmentId } = req.gatewayContext;
    return this.signInSetup.of(await this.projectEnvironmentService.findById(projectEnvironmentId ?? projectId));
  }

  @Post('state')
  async state(@Body() dto: AppStateDto, @Req() req: GatewayRequest): Promise<{ ok: true }> {
    const { projectId, projectEnvironmentId } = req.gatewayContext;
    const key = projectEnvironmentId ?? projectId;
    const serving = dto.serving === true;
    const live = dto.live === true;
    const rerun = typeof dto.rerun === 'string' ? dto.rerun : undefined;

    if (live) {
      const name = typeof dto.name === 'string' ? dto.name : null;
      const description = typeof dto.description === 'string' ? dto.description : null;
      const changed = await this.appService.upsertProjectApp(key, projectId, { name, description });
      this.appReadiness.markServing(key, projectId, rerun);
      if (changed) {
        await this.projectEventsService.publish(projectId);
      }
    } else if (serving) {
      this.appReadiness.markServing(key, projectId, rerun);
    } else {
      this.appReadiness.markDown(key);
    }
    if (serving || live) await this.doorbell.appStarted(key);

    return { ok: true };
  }
}
