import { Show } from 'solid-js';
import { useProjects } from '~/api/projects';
import { Lock } from '~/components/icons';
import { cn } from '~/lib/cn';

export function OwnerOnlyAppNotice(props: { projectId: string; class?: string }) {
  const projects = useProjects();
  const ownerOnly = () => projects.data?.find((project) => project.id === props.projectId)?.ownerOnlyUserId != null;

  return (
    <Show when={ownerOnly()}>
      <p
        class={cn(
          'flex items-start gap-2 rounded-md border border-border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground',
          props.class
        )}
      >
        <Lock class="mt-px h-3.5 w-3.5 shrink-0" />
        While this Project is Owner-only, its App opens only for you.
      </p>
    </Show>
  );
}
