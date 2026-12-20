import { Show, createSignal } from 'solid-js';
import { useMakeAvailableView, useMakeProjectAvailable } from '~/api/make-available';
import { useProject } from '~/api/projects';
import { useCurrentUser } from '~/api/user';
import { Lock } from '~/components/icons';
import { badgeVariants } from '~/components/ui/badge';
import { ConfirmDialog } from '~/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu';
import { cn } from '~/lib/cn';
import { toast } from '~/lib/toast';

export function OwnerOnlyBadge(props: { projectId: string }) {
  const project = useProject(() => props.projectId);
  const currentUser = useCurrentUser();
  const isOwner = () => {
    const owner = project.data?.ownerOnlyUserId;
    return owner != null && owner === currentUser.data?.id;
  };
  return (
    <Show when={isOwner()}>
      <OwnerOnlyMenu projectId={props.projectId} />
    </Show>
  );
}

function OwnerOnlyMenu(props: { projectId: string }) {
  const view = useMakeAvailableView(() => props.projectId);
  const makeAvailable = useMakeProjectAvailable(() => props.projectId);
  const [confirming, setConfirming] = createSignal(false);
  const ready = () => (view.data?.state === 'ready' ? view.data : null);
  const refusal = () => (view.data?.state === 'personal-service-connected' ? view.data.message : null);

  const confirm = () =>
    makeAvailable.mutate(undefined, {
      onSuccess: () => toast.success('Everyone in its Workspace can open this Project again'),
      onError: (error) => toast.error('The Project could not be made available', { description: error.message }),
    });

  return (
    <>
      <DropdownMenu onOpenChange={(open) => open && void view.refetch()}>
        <DropdownMenuTrigger
          class={cn(badgeVariants({ variant: 'outline' }), 'shrink-0 gap-1 font-normal cursor-pointer')}
        >
          <Lock class="h-3 w-3" aria-hidden="true" />
          Only you can open this
        </DropdownMenuTrigger>
        <DropdownMenuContent class="max-w-72">
          <DropdownMenuItem disabled={!ready() || makeAvailable.isPending} onSelect={() => setConfirming(true)}>
            {view.data?.label ?? 'Make available again'}
          </DropdownMenuItem>
          <Show when={refusal()}>
            {(message) => <p class="px-2 pb-1.5 text-[0.6875rem] text-muted-foreground">{message()}</p>}
          </Show>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirming()}
        onOpenChange={setConfirming}
        title={`${ready()?.label ?? 'Make available again'}?`}
        description={ready()?.warning}
        confirmLabel="Make available"
        onConfirm={confirm}
      />
    </>
  );
}
