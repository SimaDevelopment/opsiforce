import { Match, Show, Switch, createSignal } from 'solid-js';
import { Button } from '~/components/ui/button';
import {
  NumberField,
  NumberFieldDecrementTrigger,
  NumberFieldGroup,
  NumberFieldIncrementTrigger,
  NumberFieldInput,
} from '~/components/ui/number-field';
import type { ProjectMeterUsage } from '~/api/meters';

function ownAllowanceOf(usage: ProjectMeterUsage): string {
  return usage.ownAllowance === null ? '' : String(usage.ownAllowance);
}

function parseAllowance(draft: string): number | null | undefined {
  const trimmed = draft.trim();
  if (trimmed === '') return null;
  const value = Number(trimmed);
  return Number.isInteger(value) && value >= 0 ? value : undefined;
}

export function createWebSearchAllowanceDraft() {
  const [usage, setUsage] = createSignal<ProjectMeterUsage | null>(null);
  const [saved, setSaved] = createSignal('');
  const [draft, setDraft] = createSignal('');
  const ceiling = () => usage()?.projectAllowance.value ?? null;

  const problem = () => {
    const value = parseAllowance(draft());
    if (value === undefined) return 'Enter a whole number of searches.';
    const max = ceiling();
    if (draft().trim() !== saved() && value !== null && max !== null && value > max) {
      return `A Project's Web search Allowance can only be lower than its Organization's Project default of ${max.toLocaleString()} searches a month.`;
    }
    return null;
  };

  return {
    usage,
    draft,
    ceiling,
    problem,
    set: setDraft,
    load: (next: ProjectMeterUsage) => {
      setUsage(next);
      setSaved(ownAllowanceOf(next));
      setDraft(ownAllowanceOf(next));
    },
    dirty: () => usage() !== null && draft().trim() !== saved(),
    invalid: () => problem() !== null,
    toValue: () => parseAllowance(draft()) ?? null,
  };
}

export type WebSearchAllowanceDraft = ReturnType<typeof createWebSearchAllowanceDraft>;

export function WebSearchAllowanceRow(props: { draft: WebSearchAllowanceDraft; disabled: boolean }) {
  return (
    <Show when={props.draft.usage()}>
      {(usage) => {
        const allowance = () => usage().allowance.value;
        const pct = () => {
          const max = allowance();
          if (max === null) return 0;
          if (max === 0) return 100;
          return Math.min((usage().used / max) * 100, 100);
        };
        return (
          <div class="rounded-lg border border-border p-3 space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="text-xs font-medium text-foreground">Web search Allowance</span>
              <span class="text-xs tabular-nums text-muted-foreground">
                <Show when={allowance() !== null} fallback={`${usage().used.toLocaleString()} searches this month`}>
                  {usage().used.toLocaleString()} / {allowance()?.toLocaleString()} searches this month
                </Show>
              </span>
            </div>

            <Show when={allowance() !== null}>
              <div class="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                <div
                  class="h-full rounded-full transition-all"
                  classList={{
                    'bg-primary': pct() < 80,
                    'of-fill of-tone-needs-you': pct() >= 80 && pct() < 100,
                    'bg-destructive': pct() >= 100,
                  }}
                  style={{ width: `${pct()}%` }}
                />
              </div>
            </Show>

            <p class="text-xs text-muted-foreground text-pretty">
              <Switch
                fallback={
                  <Show
                    when={props.draft.ceiling() !== null}
                    fallback="Follows the Organization's Project default: no Allowance."
                  >
                    Follows the Organization's Project default of {props.draft.ceiling()?.toLocaleString()} searches a
                    month.
                  </Show>
                }
              >
                <Match when={usage().allowance.source === 'project'}>
                  This Project's own Allowance, lower than the Organization's Project default.
                </Match>
                <Match when={usage().ownAllowance !== null && usage().ownAllowance === props.draft.ceiling()}>
                  This Project's own Allowance of {usage().ownAllowance?.toLocaleString()} searches a month equals the
                  Organization's Project default, so the default applies.
                </Match>
                <Match when={usage().ownAllowance !== null}>
                  This Project's own Allowance of {usage().ownAllowance?.toLocaleString()} searches a month is above the
                  Organization's Project default, so the default of {props.draft.ceiling()?.toLocaleString()} searches a
                  month applies.
                </Match>
              </Switch>
            </p>

            <div class="flex items-end gap-2">
              <NumberField
                class="flex-1"
                minValue={0}
                step={1}
                value={props.draft.draft()}
                onChange={(value) => props.draft.set(value)}
                disabled={props.disabled}
              >
                <label class="text-xs text-muted-foreground mb-1 block">Allowance (searches a month)</label>
                <NumberFieldGroup>
                  <NumberFieldInput
                    placeholder={
                      props.draft.ceiling() === null
                        ? "Organization's default: no Allowance"
                        : `Organization's default: ${props.draft.ceiling()?.toLocaleString()}`
                    }
                  />
                  <NumberFieldIncrementTrigger />
                  <NumberFieldDecrementTrigger />
                </NumberFieldGroup>
              </NumberField>
              <Show when={props.draft.draft().trim() !== ''}>
                <Button size="sm" variant="outline" disabled={props.disabled} onClick={() => props.draft.set('')}>
                  Use the Organization's default
                </Button>
              </Show>
            </div>

            <Show when={props.draft.problem()}>
              {(problem) => (
                <p class="of-note of-tone-failed text-xs" role="alert">
                  {problem()}
                </p>
              )}
            </Show>
          </div>
        );
      }}
    </Show>
  );
}
