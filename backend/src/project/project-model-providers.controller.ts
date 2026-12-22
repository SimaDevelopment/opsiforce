import { Body, Controller, Get, NotFoundException, Param, Put, UseGuards } from '@nestjs/common';
import { AgentCallerRefusalGuard } from '../model-provider/agent-caller-refusal.guard';
import { ModelProvidersService } from '../model-provider/model-provider.service';
import { parseProjectKeyType, parseProjectSideSave } from '../model-provider/project-switch-input';
import type {
  ProjectModelProvidersView,
  SavedProjectModelProvidersView,
  SaveProjectModelProvidersDto,
} from '../model-provider/model-provider.types';
import { RequirePermission } from '../permission/permission.guard';
import { CurrentTenant, type TenantContext } from '../tenant/tenant.decorator';
import { CurrentUser, type UserContext } from '../user/user.decorator';
import { UserService } from '../user/user.service';
import { ProjectModelProvidersService } from './project-model-providers.service';
import type { ProjectResponse } from './project.types';
import { ProjectService } from './project.service';

@Controller('projects/:id/model-providers')
@UseGuards(AgentCallerRefusalGuard)
export class ProjectModelProvidersController {
  constructor(
    private readonly modelProvidersService: ModelProvidersService,
    private readonly projectModelProvidersService: ProjectModelProvidersService,
    private readonly projectService: ProjectService,
    private readonly userService: UserService
  ) {}

  @Get()
  async list(
    @Param('id') id: string,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<ProjectModelProvidersView> {
    await this.requireSwitchableProject(id, tenant, user);
    return this.projectModelProvidersService.listProjectProviders(tenant, id);
  }

  @Get('reachable-models')
  async reachableModels(
    @Param('id') id: string,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<string[]> {
    const project = await this.visibleProject(id, tenant, user);
    return this.modelProvidersService.reachableModels(tenant.tenantId, project.kind === null ? id : undefined);
  }

  @Put(':side')
  @RequirePermission('can_manage_project_model_providers')
  async save(
    @Param('id') id: string,
    @Param('side') side: string,
    @Body() body: SaveProjectModelProvidersDto | undefined,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: UserContext
  ): Promise<SavedProjectModelProvidersView> {
    await this.requireSwitchableProject(id, tenant, user);
    return this.projectModelProvidersService.saveProjectSide(
      tenant,
      id,
      parseProjectKeyType(side),
      parseProjectSideSave(body)
    );
  }

  private async visibleProject(projectId: string, tenant: TenantContext, user: UserContext): Promise<ProjectResponse> {
    const viewer = await this.userService.resolveVisibilityViewer(user, tenant.tenantId);
    return this.projectService.findOneForUser(projectId, viewer);
  }

  private async requireSwitchableProject(projectId: string, tenant: TenantContext, user: UserContext): Promise<void> {
    const project = await this.visibleProject(projectId, tenant, user);
    if (project.kind !== null) throw new NotFoundException(`Project ${projectId} has no Model provider switches`);
  }
}
