import { Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { WorkspaceService } from '../../workspace/workspace.service';
import { Caller } from '../auth/caller';
import { ServiceRoute } from '../auth/service-route.decorator';
import { PublicApiController, PublicResponse } from '../public-api.decorator';
import { WorkspaceMapper } from './workspaces.mapper';
import { WorkspaceListSchema, type WorkspaceListDto } from './workspaces.schema';

@ApiTags('Workspaces')
@PublicApiController('workspaces')
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspaceService) {}

  @Get()
  @ServiceRoute({ summary: 'List the Workspaces the creator of this Project is a member of', allowedBy: [] })
  @ApiOperation({
    operationId: 'list_workspaces',
    summary: 'List Workspaces',
    description:
      'Every workspace you are a member of in the selected tenant: your Personal one while the tenant keeps private workspaces on, and each shared one you were added to. Membership alone decides, whatever your permissions, exactly as it does when a Project is created. The tenant-wide Public area is not a workspace and is not listed. A service account has no Personal workspace, so it sees only the shared ones it was added to.\n\n**Use it for** turning a workspace name into the `workspaceId` that Create a Project and List Projects take. The answer is the whole set — a member belongs to a handful of workspaces, so this list does not paginate.',
  })
  @PublicResponse(200, WorkspaceListSchema)
  async list(@Caller() caller: Caller): Promise<WorkspaceListDto> {
    const workspaces = await this.workspaces.findAll({ userId: caller.user.platformId, tenantId: caller.tenant.id });
    return { items: workspaces.map(WorkspaceMapper.toDto) };
  }
}
