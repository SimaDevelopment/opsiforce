import { For, Show, createMemo, createSignal } from 'solid-js';
import type { Schedule } from '~/api/client';
import { AppWindow, Bot, Calendar, CalendarClock, ChevronDown, ChevronRight, List, Repeat } from '~/components/icons';
import { ErrorState, SearchInput } from '~/components/store/store-list';
import { Button } from '~/components/ui/button';
import { EmptyState } from '~/components/ui/empty-state';
import { SegmentedControl, type SegmentedControlOption } from '~/components/ui/segmented-control';
import { Skeleton } from '~/components/ui/skeleton';
import { useNow } from '~/lib/use-now';
import { createSearchDraft } from '~/pages/store/store-filters';
import { ScheduleActionDialogs, createScheduleActions } from './schedule-actions';
import {
  filterSchedules,
  groupByStatus,
  isNarrowed,
  type ScheduleKindFilter,
  type ScheduleListFilters,
  type ScheduleRepeatFilter,
} from './schedule-filters';
import { ScheduleColumnHeadings, ScheduleRow } from './schedule-row';

const KIND_OPTIONS: SegmentedControlOption<ScheduleKindFilter>[] = [
  { value: 'all', label: 'All kinds', icon: List },
  { value: 'agent', label: 'Agent', icon: Bot },
  { value: 'app', label: 'App', icon: AppWindow },
];

const REPEAT_OPTIONS: SegmentedControlOption<ScheduleRepeatFilter>[] = [
  { value: 'all', label: 'All', icon: List },
  { value: 'recurring', label: 'Repeats', icon: Repeat },
  { value: 'once', label: 'Once', icon: CalendarClock },
];

export const NO_FILTERS: ScheduleListFilters = { q: '', kind: 'all', repeat: 'all' };

export interface ScheduleListProps {
  schedules: Schedule[] | undefined;
  failed: boolean;
  environmentName: string;
  filters: ScheduleListFilters;
  onFilters: (filters: Partial<ScheduleListFilters>) => void;
}

export function ScheduleList(props: ScheduleListProps) {
  const actions = createScheduleActions();
  const now = useNow(30_000);
  const shown = createMemo(() => filterSchedules(props.schedules ?? [], props.filters));
  const groups = createMemo(() => groupByStatus(shown()));

  return (
    <div class="flex flex-col gap-3">
      <Show when={props.schedules?.length !== 0 || isNarrowed(props.filters)}>
        <ScheduleFilterBar filters={props.filters} onFilters={props.onFilters} />
      </Show>
      <Show when={!props.failed} fallback={<ErrorState message="The Schedules could not be loaded." />}>
        <Show when={props.schedules} fallback={<ScheduleListSkeleton />}>
          <Show
            when={shown().length > 0}
            fallback={
              <ScheduleListEmptyState
                narrowed={isNarrowed(props.filters)}
                environmentName={props.environmentName}
                onClear={() => props.onFilters(NO_FILTERS)}
              />
            }
          >
            <div class="@container divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
              <ScheduleColumnHeadings />
              <For each={groups().active}>
                {(schedule) => <ScheduleRow schedule={schedule} actions={actions} now={now()} />}
              </For>
              <ScheduleGroup title="Paused" schedules={groups().paused} actions={actions} now={now()} open />
              <ScheduleGroup
                title="Done"
                schedules={groups().done}
                actions={actions}
                now={now()}
                open={props.filters.q.trim() !== '' || groups().done.length === shown().length}
                collapsible
              />
            </div>
          </Show>
        </Show>
      </Show>
      <ScheduleActionDialogs actions={actions} />
    </div>
  );
}

function ScheduleGroup(props: {
  title: string;
  schedules: Schedule[];
  actions: ReturnType<typeof createScheduleActions>;
  now: number;
  open: boolean;
  collapsible?: boolean;
}) {
  const [expanded, setExpanded] = createSignal(false);
  const visible = () => !props.collapsible || props.open || expanded();
  return (
    <Show when={props.schedules.length > 0}>
      <Show
        when={props.collapsible && !props.open}
        fallback={
          <div class="bg-muted/30 px-4 py-1.5 text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground">
            {props.title} · {props.schedules.length}
          </div>
        }
      >
        <button
          type="button"
          class="flex w-full items-center gap-1.5 bg-muted/30 px-4 py-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          aria-expanded={expanded()}
          onClick={() => setExpanded(!expanded())}
        >
          <Show when={expanded()} fallback={<ChevronRight class="h-3.5 w-3.5" aria-hidden="true" />}>
            <ChevronDown class="h-3.5 w-3.5" aria-hidden="true" />
          </Show>
          {expanded() ? 'Hide' : 'Show'} {props.title} ({props.schedules.length})
        </button>
      </Show>
      <Show when={visible()}>
        <For each={props.schedules}>
          {(schedule) => <ScheduleRow schedule={schedule} actions={props.actions} now={props.now} />}
        </For>
      </Show>
    </Show>
  );
}

function ScheduleFilterBar(props: {
  filters: ScheduleListFilters;
  onFilters: (filters: Partial<ScheduleListFilters>) => void;
}) {
  const search = createSearchDraft(
    () => props.filters.q,
    (q) => props.onFilters({ q })
  );
  return (
    <div class="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      <div class="min-w-0 sm:min-w-56 sm:flex-1">
        <SearchInput value={search.draft()} onInput={search.onInput} label="Search Schedules" />
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <SegmentedControl
          label="Kind"
          options={KIND_OPTIONS}
          value={props.filters.kind}
          onChange={(kind) => props.onFilters({ kind })}
        />
        <SegmentedControl
          label="Repeats"
          options={REPEAT_OPTIONS}
          value={props.filters.repeat}
          onChange={(repeat) => props.onFilters({ repeat })}
        />
      </div>
    </div>
  );
}

function ScheduleListEmptyState(props: { narrowed: boolean; environmentName: string; onClear: () => void }) {
  return (
    <Show
      when={props.narrowed}
      fallback={
        <EmptyState
          icon={Calendar}
          title={`No Schedules in ${props.environmentName} yet.`}
          description="Ask the Agent in chat, for example: “Every weekday at 9:00, summarise new issues.”"
        />
      }
    >
      <EmptyState
        icon={Calendar}
        title="No Schedules match your filters."
        action={
          <Button variant="outline" size="sm" onClick={props.onClear}>
            Clear filters
          </Button>
        }
      />
    </Show>
  );
}

function ScheduleListSkeleton() {
  return (
    <div class="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
      <For each={[0, 1, 2]}>
        {() => (
          <div class="flex items-center gap-3 px-4 py-3.5">
            <div class="flex-1 space-y-1.5">
              <Skeleton class="h-4 w-48" />
              <Skeleton class="h-3 w-32" />
            </div>
            <Skeleton class="h-5 w-20" />
          </div>
        )}
      </For>
    </div>
  );
}
