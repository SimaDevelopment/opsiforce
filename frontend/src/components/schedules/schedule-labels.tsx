import { Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { Schedule, ScheduleRunOutcome } from '~/api/client';
import { CalendarClock, CircleCheck, CircleMinus, CircleX, Clock, Play, Repeat } from '~/components/icons';
import { ScheduleBadge } from '~/components/schedule-badge';
import { Switch, SwitchControl, SwitchLabel, SwitchThumb } from '~/components/ui/switch';
import { moment, relativeTime } from '~/lib/relative-time';
import { cn } from '~/lib/cn';
import { runOutcomeOf, runStoryOf } from './run-story';
import { isOneTime, schedulePhrase } from './schedule-phrase';

export function SchedulePhrase(props: { schedule: Schedule; class?: string }) {
  const oneTime = () => isOneTime(props.schedule);
  return (
    <span
      class={cn('inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground', props.class)}
      title={oneTime() ? 'Runs once' : `Repeats on the pattern ${props.schedule.cronPattern ?? ''}`}
    >
      <Show when={oneTime()} fallback={<Repeat class="h-3.5 w-3.5 shrink-0" aria-label="Repeats" />}>
        <CalendarClock class="h-3.5 w-3.5 shrink-0" aria-label="Runs once" />
      </Show>
      <span class="truncate">{schedulePhrase(props.schedule)}</span>
    </span>
  );
}

const STATUS_LABELS = { active: 'Active', paused: 'Paused', done: 'Done' } as const;

export function ScheduleStatusSwitch(props: {
  schedule: Schedule;
  disabled?: boolean;
  onToggle: () => void;
  class?: string;
}) {
  return (
    <Show
      when={props.schedule.status !== 'done'}
      fallback={
        <span class={cn('inline-flex', props.class)}>
          <ScheduleBadge variant="secondary">Done</ScheduleBadge>
        </span>
      }
    >
      <Switch
        checked={props.schedule.isActive}
        onChange={() => props.onToggle()}
        disabled={props.disabled}
        class={cn('inline-flex items-center gap-2', props.class)}
      >
        <SwitchLabel class="sr-only">{`${props.schedule.name} is active`}</SwitchLabel>
        <SwitchControl>
          <SwitchThumb />
        </SwitchControl>
        <span class="w-11 text-xs text-muted-foreground">{STATUS_LABELS[props.schedule.status]}</span>
      </Switch>
    </Show>
  );
}

export const RUN_OUTCOMES: ScheduleRunOutcome[] = ['delivered', 'skipped', 'failed'];

export const OUTCOME_ICONS = { delivered: CircleCheck, skipped: CircleMinus, failed: CircleX } as const;

const OUTCOME_TONES = { delivered: 'of-tone-done', skipped: 'of-tone-neutral', failed: 'of-tone-failed' } as const;

export function outcomeLabel(outcome: ScheduleRunOutcome, kind: Schedule['kind']): string {
  if (outcome === 'delivered') return kind === 'agent' ? 'Delivered' : 'Succeeded';
  return outcome === 'skipped' ? 'Skipped' : 'Failed';
}

export function RunOutcomeBadge(props: { outcome: ScheduleRunOutcome; kind: Schedule['kind']; title?: string }) {
  return (
    <span
      title={props.title}
      class={cn(
        'of-tone inline-flex shrink-0 items-center gap-1 rounded-md py-0.5 pl-1 pr-1.5 text-xs font-medium',
        OUTCOME_TONES[props.outcome]
      )}
    >
      <Dynamic component={OUTCOME_ICONS[props.outcome]} class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {outcomeLabel(props.outcome, props.kind)}
    </span>
  );
}

const TRIGGERS = {
  cron: { label: 'On schedule', title: 'Started by the Schedule at its set time', icon: Clock },
  manual: { label: 'Run now', title: 'Started by a person with Run now', icon: Play },
} as const;

export function RunTrigger(props: { trigger: string; class?: string }) {
  const trigger = () => TRIGGERS[props.trigger as keyof typeof TRIGGERS] ?? TRIGGERS.cron;
  return (
    <span
      title={trigger().title}
      class={cn('inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground', props.class)}
    >
      <Dynamic component={trigger().icon} class="h-3 w-3 shrink-0" aria-hidden="true" />
      {trigger().label}
    </span>
  );
}

export function LateMark() {
  return (
    <span title="Started more than a minute after its set time" class="inline-flex">
      <ScheduleBadge variant="warning">Late</ScheduleBadge>
    </span>
  );
}

export function NextRun(props: { schedule: Schedule; now: number; class?: string }) {
  return (
    <span class={cn('text-xs text-muted-foreground', props.class)}>
      <span class="@2xl:sr-only">Next run </span>
      <Show when={props.schedule.nextRunAt} fallback={<span aria-label="none">—</span>}>
        {(next) => (
          <time datetime={next()} title={moment(next())} class="text-foreground tabular-nums">
            {relativeTime(next(), props.now)}
          </time>
        )}
      </Show>
    </span>
  );
}

export function LastRun(props: { schedule: Schedule; now: number; class?: string }) {
  return (
    <span
      class={cn(
        'inline-flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground',
        props.class
      )}
    >
      <span class="shrink-0 whitespace-nowrap @2xl:sr-only">Last run</span>
      <Show when={props.schedule.lastRun} fallback={<span>Not yet</span>}>
        {(last) => (
          <>
            <RunOutcomeBadge
              outcome={runOutcomeOf(last(), props.schedule)}
              kind={props.schedule.kind}
              title={runStoryOf(last(), props.schedule).summary ?? undefined}
            />
            <time datetime={last().firedAt} title={moment(last().firedAt)} class="truncate tabular-nums">
              {relativeTime(last().firedAt, props.now)}
            </time>
          </>
        )}
      </Show>
    </span>
  );
}
