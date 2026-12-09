import { Controller, Post, Get, Delete, Body, Param, Req, UseGuards, BadRequestException } from '@nestjs/common';
import { Public } from '../tenant/tenant.decorator';
import { GatewayAuthGuard } from '../gateway/gateway-auth.guard';
import { ScheduleService } from './schedule.service';
import type { GatewayRequest } from '../gateway/gateway-key.service';
import { scheduleRequestOf } from './schedule-request';

@Public()
@UseGuards(GatewayAuthGuard)
@Controller('gateway/schedules')
export class ScheduleAgentController {
  constructor(private readonly scheduleService: ScheduleService) {}

  @Post()
  async upsert(@Body() body: unknown, @Req() req: GatewayRequest) {
    const { projectId, projectEnvironmentId, tenantId } = req.gatewayContext;
    const dto = scheduleRequestOf(body);

    if (!tenantId) {
      throw new BadRequestException('Schedules can be registered only for a claimed Project.');
    }

    return this.scheduleService.register(projectId, projectEnvironmentId ?? projectId, tenantId, dto);
  }

  @Get()
  async list(@Req() req: GatewayRequest) {
    const { projectId, projectEnvironmentId } = req.gatewayContext;
    return this.scheduleService.findByEnvironment(projectEnvironmentId ?? projectId);
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: GatewayRequest) {
    const { projectId, projectEnvironmentId } = req.gatewayContext;
    await this.scheduleService.removeByEnvironment(projectEnvironmentId ?? projectId, id);
    return { success: true };
  }
}
