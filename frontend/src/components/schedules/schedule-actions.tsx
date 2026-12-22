import { Show, createSignal } from 'solid-js';
import type { Schedule } from '~/api/client';
import { useRemoveSchedule, useRunSchedule, useUpdateSchedule } from '~/api/schedules';
import { EllipsisVertical, Pencil, Play, Trash2 } from '~/components/icons';
import { ConfirmDialog } from '~/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu';
import { toast } from '~/lib/toast';
import { cn } from '~/lib/cn';
import { EditScheduleDialog } from './edit-schedule-dialog';

export type ScheduleActions = ReturnType<typeof createScheduleActions>;

export function createScheduleActions(options?: { onDeleted?: (schedule: Schedule) => void }) {
  const update = useUpdateSchedule();
  const remove = useRemoveSchedule();
  const run = useRunSchedule();
  const [editing, setEditing] = createSignal<Schedule | null>(null);
  const [deleting, setDeleting] = createSignal<Schedule | null>(null);
  const [running, setRunning] = createSignal<Schedule | null>(null);

  return {
    update,
    editing,
    deleting,
    running,
    edit: (schedule: Schedule) => {
      update.reset();
      setEditing(schedule);
    },
    closeEdit: () => setEditing(null),
    askDelete: setDeleting,
    closeDelete: () => setDeleting(null),
    askRun: setRunning,
    closeRun: () => setRunning(null),
    toggle: (schedule: Schedule) =>
      update.mutate(
        { schedule, edit: { isActive: !schedule.isActive } },
        { onError: () => toast.error(`${schedule.name} could not be ${schedule.isActive ? 'paused' : 'resumed'}.`) }
      ),
    runNow: (schedule: Schedule) =>
      run.mutate(schedule, {
        onSuccess: () => toast.success(`${schedule.name} is running now.`),
        onError: () => toast.error(`${schedule.name} could not be run. Try again in a moment.`),
      }),
    delete: (schedule: Schedule) =>
      remove.mutate(schedule, {
        onSuccess: () => {
          toast.success(`${schedule.name} is deleted.`);
          options?.onDeleted?.(schedule);
        },
        onError: () => toast.error(`${schedule.name} could not be deleted.`),
      }),
  };
}

function runDescription(schedule: Schedule | null): string {
  if (schedule?.kind === 'agent')
    return 'Sends its Prompt to the Agent now, without waiting for its set time. The run shows in its history.';
  return `Calls ${schedule?.method ?? 'POST'} ${schedule?.targetPath ?? ''} on the App now, without waiting for its set time. The run shows in its history.`;
}

export function ScheduleActionDialogs(props: { actions: ScheduleActions }) {
  return (
    <>
      <EditScheduleDialog
        schedule={props.actions.editing()}
        saving={props.actions.update.isPending}
        refusal={props.actions.update.error}
        onClose={props.actions.closeEdit}
        onSave={(edit) => {
          const schedule = props.actions.editing();
          if (schedule) {
            props.actions.update.mutate({ schedule, edit }, { onSuccess: props.actions.closeEdit });
          }
        }}
      />
      <ConfirmDialog
        open={!!props.actions.deleting()}
        onOpenChange={(open) => {
          if (!open) props.actions.closeDelete();
        }}
        title={`Delete “${props.actions.deleting()?.name ?? ''}”?`}
        description="It will not run again, and its history is deleted with it."
        confirmLabel="Delete"
        variant="destructive"
        onConfirm={() => {
          const schedule = props.actions.deleting();
          if (schedule) props.actions.delete(schedule);
        }}
      />
      <ConfirmDialog
        open={!!props.actions.running()}
        onOpenChange={(open) => {
          if (!open) props.actions.closeRun();
        }}
        title={`Run “${props.actions.running()?.name ?? ''}” now?`}
        description={runDescription(props.actions.running())}
        confirmLabel="Run now"
        onConfirm={() => {
          const schedule = props.actions.running();
          if (schedule) props.actions.runNow(schedule);
        }}
      />
    </>
  );
}

export function ScheduleActionsMenu(props: {
  schedule: Schedule;
  actions: ScheduleActions;
  showRunAndEdit?: boolean;
  class?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        class={cn(
          'relative z-10 inline-flex h-10 w-10 shrink-0 sm:h-8 sm:w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
          props.class
        )}
        aria-label={`Actions for ${props.schedule.name}`}
      >
        <EllipsisVertical class="h-4 w-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <Show when={props.showRunAndEdit !== false}>
          <DropdownMenuItem onSelect={() => props.actions.askRun(props.schedule)}>
            <Play class="of-ink of-tone-done h-3.5 w-3.5" />
            Run now
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => props.actions.edit(props.schedule)}>
            <Pencil class="of-ink of-tone-running h-3.5 w-3.5" />
            Edit
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </Show>
        <DropdownMenuItem
          class="text-destructive data-[highlighted]:text-destructive"
          onSelect={() => props.actions.askDelete(props.schedule)}
        >
          <Trash2 class="h-3.5 w-3.5 text-destructive" />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
