import { For, Show, createMemo, createSignal } from 'solid-js';
import { toast } from '~/lib/toast';
import { usePermissions } from '~/api/permissions';
import type { Project } from '~/api/client';
import { PUBLIC_LABEL, useMoveProject, useWorkspace, useWorkspaces } from '~/api/workspaces';
import { projectMoveBlockReason } from '~/lib/project-move';
import { projectTitleOf } from '~/lib/project-title';
import { ConfirmDialog } from '~/components/ui/confirm-dialog';
import { DropdownMenuSeparator } from '~/components/ui/dropdown-menu';
import { FolderKanban, Globe } from '~/components/icons';
import { ActionsMenuItem } from '~/components/actions-menu';

export interface ProjectMoveTarget {
  toWorkspaceId: string | null;
  toName: string;
}

export type ProjectMove = ReturnType<typeof useProjectMove>;

export function useProjectMove(
  props: { projectId: string; workspaceId: string | null; project?: Project },
  options: { onSettled?: () => void } = {}
) {
  const { hasPermission } = usePermissions();
  const workspaces = useWorkspaces();
  const currentWorkspace = useWorkspace(() => props.workspaceId);
  const move = useMoveProject();
  const [pending, setPending] = createSignal<ProjectMoveTarget | null>(null);

  const workspaceTargets = createMemo(() => (workspaces.data ?? []).filter((w) => w.id !== props.workspaceId));
  const canMoveToPublic = () => hasPermission('can_manage_workspaces') && props.workspaceId !== null;
  const available = () => props.project?.kind === null && (workspaceTargets().length > 0 || canMoveToPublic());

  const currentWorkspaceName = createMemo(() => {
    const workspace = currentWorkspace();
    if (workspace === null) return PUBLIC_LABEL;
    return workspace?.name ?? 'workspace';
  });

  const request = (target: ProjectMoveTarget) => {
    const blockReason = projectMoveBlockReason({
      workspaces: workspaces.data ?? [],
      fromWorkspaceId: props.workspaceId,
      toWorkspaceId: target.toWorkspaceId,
    });
    if (blockReason) {
      toast.error(blockReason);
      return;
    }
    setPending(target);
  };

  const confirm = () => {
    const target = pending();
    if (!target) return;
    move.mutate(
      {
        projectId: props.projectId,
        fromWorkspaceId: props.workspaceId,
        toWorkspaceId: target.toWorkspaceId,
        fromName: currentWorkspaceName(),
        toName: target.toName,
      },
      { onSettled: options.onSettled }
    );
  };

  const description = () => {
    const target = pending();
    return target ? `Move "${projectTitleOf(props.project)}" from ${currentWorkspaceName()} to ${target.toName}?` : '';
  };

  return {
    workspaceTargets,
    canMoveToPublic,
    available,
    request,
    pending,
    cancel: () => setPending(null),
    confirm,
    description,
  };
}

export function ProjectMoveConfirm(props: { move: ProjectMove }) {
  return (
    <ConfirmDialog
      open={props.move.pending() !== null}
      onOpenChange={(open) => {
        if (!open) props.move.cancel();
      }}
      title="Move project"
      description={props.move.description()}
      confirmLabel="Move"
      onConfirm={props.move.confirm}
    />
  );
}

export function ProjectMoveTargets(props: { move: ProjectMove }) {
  return (
    <>
      <For each={props.move.workspaceTargets()}>
        {(ws) => (
          <ActionsMenuItem
            icon={FolderKanban}
            onSelect={() => props.move.request({ toWorkspaceId: ws.id, toName: ws.name })}
          >
            {ws.name}
          </ActionsMenuItem>
        )}
      </For>
      <Show when={props.move.canMoveToPublic()}>
        <Show when={props.move.workspaceTargets().length > 0}>
          <DropdownMenuSeparator />
        </Show>
        <ActionsMenuItem
          icon={Globe}
          onSelect={() => props.move.request({ toWorkspaceId: null, toName: PUBLIC_LABEL })}
        >
          {PUBLIC_LABEL}
        </ActionsMenuItem>
      </Show>
    </>
  );
}
