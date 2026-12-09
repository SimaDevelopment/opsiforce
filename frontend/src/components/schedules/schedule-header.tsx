import { Link } from '@tanstack/solid-router';
import type { Schedule } from '~/api/client';
import { ChevronLeft, Pencil, Play } from '~/components/icons';
import { ScheduleKindBadge } from '~/components/schedule-badge';
import { FOCUS_RING } from '~/components/store/store-list';
import { Button } from '~/components/ui/button';
import { cn } from '~/lib/cn';
import { ScheduleActionsMenu, type ScheduleActions } from './schedule-actions';
import { projectTitle } from './schedule-filters';
import { ScheduleStatusSwitch } from './schedule-labels';

export function ScheduleHeader(props: { schedule: Schedule; actions: ScheduleActions }) {
  return (
    <header class="mb-6">
      <Link
        to="/schedules"
        search={{ projectId: props.schedule.projectId, projectEnvironmentId: props.schedule.projectEnvironmentId }}
        class={cn(
          '-ml-1 mb-2 inline-flex min-h-8 max-w-full items-start gap-1 rounded-md px-1 py-2 text-xs text-muted-foreground hover:text-foreground',
          FOCUS_RING
        )}
      >
        <ChevronLeft class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span class="min-w-0 break-words">
          Schedules of {projectTitle({ title: props.schedule.projectTitle })} /{' '}
          {props.schedule.environmentName ?? 'Environment'}
        </span>
      </Link>
      <div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div class="flex min-w-0 items-center gap-2.5">
          <h1 class="min-w-0 break-words text-xl font-semibold tracking-tight text-foreground">
            {props.schedule.name}
          </h1>
          <ScheduleKindBadge kind={props.schedule.kind} />
        </div>
        <div class="flex shrink-0 items-center gap-2">
          <ScheduleStatusSwitch
            schedule={props.schedule}
            disabled={props.actions.update.isPending}
            onToggle={() => props.actions.toggle(props.schedule)}
          />
          <Button variant="outline" size="sm" onClick={() => props.actions.askRun(props.schedule)}>
            <Play class="h-3.5 w-3.5" aria-hidden="true" />
            Run now
          </Button>
          <Button variant="outline" size="sm" onClick={() => props.actions.edit(props.schedule)}>
            <Pencil class="h-3.5 w-3.5" aria-hidden="true" />
            Edit
          </Button>
          <ScheduleActionsMenu schedule={props.schedule} actions={props.actions} showRunAndEdit={false} />
        </div>
      </div>
    </header>
  );
}
