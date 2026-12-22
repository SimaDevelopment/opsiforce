import type { WorkspaceResponse } from '../../workspace/workspace.types';
import type { WorkspaceDto } from './workspaces.schema';

export const WorkspaceMapper = {
  toDto: (workspace: WorkspaceResponse): WorkspaceDto => ({
    id: workspace.id,
    name: workspace.name,
    description: workspace.description,
    type: workspace.type,
  }),
};
