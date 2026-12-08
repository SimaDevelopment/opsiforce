import { For, createEffect, createSignal } from 'solid-js';
import { toast } from '~/lib/toast';
import { ConfirmDialog } from '~/components/ui/confirm-dialog';
import { TextField, TextFieldInput, TextFieldLabel } from '~/components/ui/text-field';
import { useRestoreBackup, type PublishTarget } from '~/api/publish';
import { useJobDock } from '~/components/project/jobs/job-dock-context';
import { formatBytes } from '~/components/project/jobs/job-kind';
import { formatBackupMoment } from './publish-backup-label';

const RESTORED = [
  'The code version that was published',
  'Environment variables',
  'Data',
  'Schedules',
  'Skills that were switched off',
  'External Service configurations',
];

export interface RestoreBackupDialogProps {
  projectId: string;
  target: PublishTarget | null;
  onOpenChange: (open: boolean) => void;
}

export function RestoreBackupDialog(props: RestoreBackupDialogProps) {
  const [typedName, setTypedName] = createSignal('');
  const restore = useRestoreBackup();
  const jobDock = useJobDock();

  const name = () => props.target?.name ?? '';
  const moment = () => (props.target?.backup ? formatBackupMoment(props.target.backup) : '');
  const taken = () => {
    const backup = props.target?.backup;
    if (!backup) return undefined;
    const by = backup.createdBy ? ` by ${backup.createdBy}` : '';
    return `Taken ${moment()}${by}, ${formatBytes(backup.sizeBytes)}.`;
  };

  createEffect(() => {
    if (props.target) setTypedName('');
  });

  const runRestore = () => {
    const target = props.target;
    if (!target) return;
    restore.mutate(
      { projectId: props.projectId, environmentId: target.environmentId },
      {
        onSuccess: () =>
          jobDock.trackPublish({
            projectId: props.projectId,
            environmentId: target.environmentId,
            environmentName: target.name,
            restores: true,
          }),
        onError: (err) => toast.error(err instanceof Error ? err.message : `Couldn't restore ${target.name}`),
      }
    );
  };

  return (
    <ConfirmDialog
      open={props.target !== null}
      onOpenChange={props.onOpenChange}
      title={`Restore ${name()}'s backup?`}
      description={taken()}
      confirmLabel="Restore backup"
      variant="destructive"
      confirmDisabled={typedName().trim() !== name()}
      onConfirm={runRestore}
    >
      <div class="mt-3 space-y-3">
        <div class="text-xs text-muted-foreground">
          <p class="font-medium text-foreground">{name()} goes back to:</p>
          <ul class="mt-1.5 list-disc space-y-0.5 pl-4">
            <For each={RESTORED}>{(item) => <li>{item}</li>}</For>
          </ul>
        </div>
        <p class="of-note of-tone-failed text-xs">
          Everything {name()} stored since {moment()} is lost.
        </p>
        <p class="text-xs text-muted-foreground">
          {name()} stops while the backup is restored. A restore can't be cancelled, and the backup is kept afterwards.
        </p>
        <TextField value={typedName()} onChange={setTypedName} class="gap-1.5">
          <TextFieldLabel>
            Type{' '}
            <span class="font-mono text-foreground" translate="no">
              {name()}
            </span>{' '}
            to confirm
          </TextFieldLabel>
          <TextFieldInput
            name="confirmEnvironment"
            autocomplete="off"
            autocapitalize="none"
            autocorrect="off"
            spellcheck={false}
            class="font-mono"
          />
        </TextField>
      </div>
    </ConfirmDialog>
  );
}
