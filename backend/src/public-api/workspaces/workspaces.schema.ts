import { z } from 'zod';

export const WorkspaceSchema = z
  .strictObject({
    id: z.string().describe('Pass as workspaceId to place or filter Projects'),
    name: z.string(),
    description: z.string().nullable(),
    type: z
      .enum(['private', 'shared'])
      .describe('private is your own Personal workspace; shared is one you were added to'),
  })
  .meta({ id: 'Workspace' });

export const WorkspaceListSchema = z.strictObject({ items: z.array(WorkspaceSchema) }).meta({ id: 'WorkspaceList' });

export type WorkspaceDto = z.infer<typeof WorkspaceSchema>;
export type WorkspaceListDto = z.infer<typeof WorkspaceListSchema>;
