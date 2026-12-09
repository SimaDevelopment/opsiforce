import { For, Index, Show, createMemo, createSignal } from 'solid-js';
import type { Schedule, ScheduleRunOutcome } from '~/api/client';
import { useScheduleRuns } from '~/api/schedules';
import { Button } from '~/components/ui/button';
import { List } from '~/components/icons';
import { SegmentedControl, type SegmentedControlOption } from '~/components/ui/segmented-control';
import { Skeleton } from '~/components/ui/skeleton';
import { dayOf } from '~/lib/relative-time';
import { useNow } from '~/lib/use-now';
import { runOutcomeOf } from './run-story';
import { DetailSection } from './schedule-details';
import { OUTCOME_ICONS, RUN_OUTCOMES, outcomeLabel } from './schedule-labels';
import { RepeatedRuns, RunEntry, runGroupsOf, type RunGroup } from './schedule-run';

type RunFilter = 'all' | ScheduleRunOutcome;

const PAGE_SIZE = 25;

function runFiltersOf(kind: Schedule['kind']): SegmentedControlOption<RunFilter>[] {
  return [
    { value: 'all', label: 'All', icon: List },
    ...RUN_OUTCOMES.map((outcome) => ({
      value: outcome,
      label: outcomeLabel(outcome, kind),
      icon: OUTCOME_ICONS[outcome],
    })),
  ];
}

export function ScheduleHistory(props: { schedule: Schedule }) {
  const [limit, setLimit] = createSignal(PAGE_SIZE);
  const [filter, setFilter] = createSignal<RunFilter>('all');
  const runs = useScheduleRuns(
    () => props.schedule,
    () => limit()
  );
  const shown = createMemo(() =>
    (runs.data ?? []).filter((run) => filter() === 'all' || runOutcomeOf(run, props.schedule) === filter())
  );
  const mayHaveMore = () => (runs.data?.length ?? 0) >= limit();
  const now = useNow(60_000);
  const runGroups = createMemo(() => runGroupsOf(shown(), props.schedule));
  const days = createMemo(() => {
    const grouped: { day: string; groups: RunGroup[] }[] = [];
    for (const group of runGroups()) {
      const day = dayOf(group.runs[0].firedAt, now());
      const last = grouped.at(-1);
      if (last?.day === day) last.groups.push(group);
      else grouped.push({ day, groups: [group] });
    }
    return grouped;
  });

  return (
    <DetailSection title="History">
      <SegmentedControl
        label="Show runs"
        options={runFiltersOf(props.schedule.kind)}
        value={filter()}
        onChange={setFilter}
        class="mb-3"
      />
      <Show when={runs.data} fallback={<HistorySkeleton />}>
        <Show
          when={shown().length > 0}
          fallback={
            <p class="py-4 text-sm text-muted-foreground">
              {filter() === 'all' ? 'No runs yet.' : 'No runs match this filter.'}
            </p>
          }
        >
          <div class="space-y-4">
            <Index each={days()}>
              {(group) => (
                <section aria-label={group().day}>
                  <h3 class="border-b border-border pb-1.5 text-xs font-medium text-muted-foreground">{group().day}</h3>
                  <ol class="divide-y divide-border">
                    <For each={group().groups}>
                      {(runGroup) => (
                        <Show
                          when={runGroup.runs.length > 1}
                          fallback={
                            <RunEntry run={runGroup.runs[0]} story={runGroup.story} schedule={props.schedule} />
                          }
                        >
                          <RepeatedRuns group={runGroup} schedule={props.schedule} />
                        </Show>
                      )}
                    </For>
                  </ol>
                </section>
              )}
            </Index>
          </div>
        </Show>
        <Show when={mayHaveMore()}>
          <Button
            variant="outline"
            size="sm"
            class="mt-3"
            loading={runs.isFetching}
            onClick={() => setLimit(limit() + PAGE_SIZE)}
          >
            Show more
          </Button>
        </Show>
      </Show>
    </DetailSection>
  );
}

function HistorySkeleton() {
  return (
    <div class="space-y-2 py-2">
      <Skeleton class="h-4 w-full" />
      <Skeleton class="h-4 w-4/5" />
      <Skeleton class="h-4 w-3/5" />
    </div>
  );
}
