import { Show } from 'solid-js';
import { toast } from '~/lib/toast';
import { useSaveRecordsPaused } from '~/api/external-service-records';
import type { RecordsSwitch } from '~/api/external-service-views';
import { SwitchControl, SwitchThumb } from '~/components/ui/switch';
import { KobalteSwitch } from '~/components/ui/switch/switch';

export function RecordsSwitchRow(props: { serviceId: string; serviceName: string; records: RecordsSwitch }) {
  const save = useSaveRecordsPaused(() => props.serviceId);
  const keeps = () => !(save.isPending ? save.variables : props.records.paused);
  const locked = () => !props.records.switchable && !props.records.paused;

  const change = (keep: boolean) =>
    save.mutate(!keep, {
      onSuccess: () =>
        toast.success(
          keep
            ? `${props.serviceName} keeps its Call log and Usage again`
            : `${props.serviceName} stopped keeping its Call log and Usage`
        ),
      onError: (error) => toast.error(error.message || `Failed to change the records of ${props.serviceName}`),
    });

  return (
    <KobalteSwitch
      checked={keeps()}
      disabled={locked() || save.isPending}
      onChange={change}
      class="flex items-start justify-between gap-3 rounded-lg border border-border p-3"
    >
      <div class="min-w-0 space-y-0.5">
        <KobalteSwitch.Label class="block text-xs font-medium text-[var(--ink-default)]">
          Keep the Call log and Usage
        </KobalteSwitch.Label>
        <KobalteSwitch.Description class="block text-xs t-sub text-pretty">
          <Show
            when={!locked()}
            fallback="This service runs an SDK that always keeps its records. Upgrade its SDK and Publish to turn them off."
          >
            <Show
              when={keeps()}
              fallback="The published service answers its calls and records nothing: no new rows appear here and Usage counts nothing. Development still records."
            >
              The published service writes each call here and counts Usage. Turn this off to see whether the service
              answers faster without its records.
            </Show>
          </Show>
        </KobalteSwitch.Description>
      </div>
      <SwitchControl class="mt-0.5">
        <SwitchThumb />
      </SwitchControl>
    </KobalteSwitch>
  );
}
