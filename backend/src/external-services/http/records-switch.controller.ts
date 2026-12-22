import { BadRequestException, Body, ConflictException, Controller, Param, Put } from '@nestjs/common';
import { RequirePermission } from '../../permission/permission.guard';
import { CurrentTenant, type TenantContext } from '../../tenant/tenant.decorator';
import { saveRecordsPaused, type RecordsSwitch } from '../calls/records-switch';
import { ServiceViews } from '../configuration/service-views';

@Controller('external-services/services')
@RequirePermission('can_manage_tenant_external_services')
export class RecordsSwitchController {
  constructor(private readonly views: ServiceViews) {}

  @Put(':id/records')
  async write(
    @Param('id') id: string,
    @Body() body: { paused?: unknown } | undefined,
    @CurrentTenant() tenant: TenantContext
  ): Promise<RecordsSwitch> {
    const paused = body?.paused;
    if (typeof paused !== 'boolean') throw new BadRequestException('Send paused as true or false.');
    const service = await this.views.tenantView(tenant.tenantId, id, true);
    if (!('records' in service)) {
      throw new ConflictException('Only a published Custom External Service keeps records that can be paused.');
    }
    if (paused && !service.records.switchable) {
      throw new ConflictException(
        'This service runs an SDK that cannot pause its records; upgrade its SDK and Publish.'
      );
    }
    await saveRecordsPaused(tenant.tenantId, id, paused);
    return { ...service.records, paused };
  }
}
