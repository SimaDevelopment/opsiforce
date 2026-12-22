import { For, Show, createUniqueId, type Component } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { cn } from '~/lib/cn';

export interface SegmentedControlOption<T extends string> {
  value: T;
  label: string;
  icon?: Component<{ class?: string }>;
}

export function SegmentedControl<T extends string>(props: {
  label: string;
  options: SegmentedControlOption<T>[];
  value: T;
  onChange: (value: T) => void;
  class?: string;
}) {
  const group = `segment-${createUniqueId()}`;
  return (
    <fieldset class={cn('inline-flex shrink-0 rounded-md border border-border bg-muted/40 p-0.5', props.class)}>
      <legend class="sr-only">{props.label}</legend>
      <For each={props.options}>
        {(option) => {
          const checked = () => props.value === option.value;
          return (
            <label
              class={cn(
                'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded px-2.5 text-xs font-medium transition-colors',
                'has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-ring',
                checked() ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <input
                type="radio"
                name={group}
                class="sr-only"
                value={option.value}
                checked={checked()}
                onChange={() => props.onChange(option.value)}
              />
              <Show when={option.icon}>
                {(icon) => <Dynamic component={icon()} class="h-3.5 w-3.5 shrink-0 opacity-80" aria-hidden="true" />}
              </Show>
              {option.label}
            </label>
          );
        }}
      </For>
    </fieldset>
  );
}
