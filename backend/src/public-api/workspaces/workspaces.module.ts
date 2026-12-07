import { Module } from '@nestjs/common';
import { ProjectEventsModule } from '../../project/project-events.module';
import { WorkspaceModule } from '../../workspace/workspace.module';
import { PublicApiAuthModule } from '../auth/public-api-auth.module';
import { WorkspacesController } from './workspaces.controller';

@Module({ imports: [PublicApiAuthModule, ProjectEventsModule, WorkspaceModule], controllers: [WorkspacesController] })
export class PublicApiWorkspacesModule {}
