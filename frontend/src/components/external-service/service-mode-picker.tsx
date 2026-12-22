import { For, Show } from 'solid-js';
import type { ServiceMode } from '@opsiforce/external-service-sdk/forms';
import type { ServiceModeOptions } from '~/api/external-service-views';
import { OptionCard, OptionCardGroup } from '~/components/ui/option-card';
import { SERVICE_MODE_ORDER, SERVICE_MODES } from './service-modes';

export function ServiceModePicker(props: {
  mode: ServiceMode;
  onChange: (mode: ServiceMode) => void;
  options: ServiceModeOptions | undefined;
}) {
  const unavailable = (mode: ServiceMode) => mode === 'personal' && props.options?.personal.available !== true;

  return (
    <div class="flex flex-col gap-1.5">
      <span class="text-xs font-medium text-foreground">Whose account it uses</span>
      <OptionCardGroup label="Whose account it uses" class="sm:grid-cols-2">
        <For each={SERVICE_MODE_ORDER}>
          {(mode) => (
            <OptionCard
              selected={props.mode === mode}
              onSelect={() => props.onChange(mode)}
              disabled={unavailable(mode)}
            >
              <span class="text-xs font-medium text-foreground">{SERVICE_MODES[mode].label}</span>
              <span class="text-xs text-muted-foreground text-pretty">{SERVICE_MODES[mode].explanation}</span>
            </OptionCard>
          )}
        </For>
      </OptionCardGroup>
      <Show when={props.options && !props.options.personal.available ? props.options : undefined}>
        {(options) => (
          <p class="text-xs text-muted-foreground">
            Personal needs SDK {options().personal.sdkVersion}, and the External Service Builder still starts from an
            older one.
          </p>
        )}
      </Show>
      <p class="text-xs text-muted-foreground">The choice is kept for good.</p>
    </div>
  );
}
