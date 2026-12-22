import { Link } from '@tanstack/solid-router';
import type { Schedule } from '~/api/client';
import { ScheduleKindBadge } from '~/components/schedule-badge';
import { FOCUS_RING } from '~/components/store/store-list';
import { cn } from '~/lib/cn';
import { LastRun, NextRun, SchedulePhrase, ScheduleStatusSwitch } from './schedule-labels';
import { ScheduleActionsMenu, type ScheduleActions } from './schedule-actions';

export const SCHEDULE_COLUMNS = '@2xl:grid-cols-[minmax(0,1.7fr)_minmax(0,0.8fr)_minmax(0,1fr)]';

export function ScheduleRow(props: { schedule: Schedule; actions: ScheduleActions; now: number }) {
  return (
    <div class="relative flex items-center gap-3 px-4 py-3 transition-colors hover:bg-accent/40">
      <div class={cn('grid min-w-0 flex-1 gap-1 @2xl:items-center @2xl:gap-4', SCHEDULE_COLUMNS)}>
        <div class="min-w-0">
          <div class="min-w-0 break-words text-sm leading-6">
            <Link
              to="/schedules/$scheduleId"
              params={{ scheduleId: props.schedule.id }}
              class={cn(
                'mr-2 rounded-sm font-medium text-foreground after:absolute after:inset-0 after:content-[""]',
                FOCUS_RING
              )}
            >
              {props.schedule.name}
            </Link>
            <span class="inline-flex align-text-bottom">
              <ScheduleKindBadge kind={props.schedule.kind} />
            </span>
          </div>
          <SchedulePhrase schedule={props.schedule} class="mt-0.5 max-w-full" />
        </div>
        <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 @2xl:contents">
          <NextRun
            schedule={props.schedule}
            now={props.now}
            class={props.schedule.nextRunAt ? undefined : '@max-2xl:hidden'}
          />
          <LastRun schedule={props.schedule} now={props.now} />
        </div>
      </div>
      <ScheduleStatusSwitch
        schedule={props.schedule}
        disabled={props.actions.update.isPending}
        onToggle={() => props.actions.toggle(props.schedule)}
        class="relative z-10 shrink-0 @2xl:w-[5.5rem]"
      />
      <ScheduleActionsMenu schedule={props.schedule} actions={props.actions} />
    </div>
  );
}

export function ScheduleColumnHeadings() {
  return (
    <div class="hidden items-center gap-3 border-b border-border px-4 py-2 text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground @2xl:flex">
      <div class={cn('grid min-w-0 flex-1 gap-4', SCHEDULE_COLUMNS)}>
        <span>Schedule</span>
        <span>Next run</span>
        <span>Last run</span>
      </div>
      <span class="w-[5.5rem] shrink-0">Status</span>
      <span class="w-8 shrink-0" />
    </div>
  );
}
