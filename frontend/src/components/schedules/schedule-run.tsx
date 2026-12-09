import { For, Show, createSignal } from 'solid-js';
import type { Schedule, ScheduleExecution } from '~/api/client';
import { ChevronRight } from '~/components/icons';
import { FOCUS_RING } from '~/components/store/store-list';
import { cn } from '~/lib/cn';
import { clockOf, moment } from '~/lib/relative-time';
import { ProjectEnvironmentLink } from './environment-links';
import { durationText, runStoryOf, statusText, type RunStory } from './run-story';
import { LateMark, RunOutcomeBadge, RunTrigger } from './schedule-labels';

const REPEATS_FOLDED_FROM = 3;

export interface RunGroup {
  story: RunStory;
  runs: ScheduleExecution[];
}

function sameDay(first: ScheduleExecution, second: ScheduleExecution): boolean {
  return new Date(first.firedAt).toDateString() === new Date(second.firedAt).toDateString();
}

export function runGroupsOf(runs: ScheduleExecution[], schedule: Schedule): RunGroup[] {
  const groups: RunGroup[] = [];
  for (const run of runs) {
    const story = runStoryOf(run, schedule);
    const last = groups.at(-1);
    const repeats = last && story.outcome !== 'delivered' && last.story.key === story.key && sameDay(last.runs[0], run);
    if (last && repeats) last.runs.push(run);
    else groups.push({ story, runs: [run] });
  }
  return groups.flatMap((group) =>
    group.runs.length >= REPEATS_FOLDED_FROM
      ? [group]
      : group.runs.map((run) => ({ story: runStoryOf(run, schedule), runs: [run] }))
  );
}

function RunTime(props: { run: ScheduleExecution; class?: string }) {
  return (
    <time
      datetime={props.run.firedAt}
      title={moment(props.run.firedAt)}
      class={cn('tabular-nums text-foreground', props.class)}
    >
      {clockOf(props.run.firedAt)}
    </time>
  );
}

function RunReason(props: { story: RunStory }) {
  return (
    <Show when={props.story.summary}>
      {(summary) => (
        <p class="text-pretty break-words text-[0.8125rem] leading-5 text-foreground/85">
          {summary()}
          <Show when={props.story.advice}>{(advice) => <span class="text-muted-foreground"> {advice()}</span>}</Show>
        </p>
      )}
    </Show>
  );
}

function DetailFact(props: { label: string; value: string; mono?: boolean }) {
  return (
    <>
      <dt class="text-muted-foreground">{props.label}</dt>
      <dd class={cn('min-w-0 whitespace-pre-wrap break-words text-foreground', props.mono && 'font-mono')}>
        {props.value}
      </dd>
    </>
  );
}

function RunDetails(props: { run: ScheduleExecution; story: RunStory; schedule: Schedule }) {
  const hasDetails = () =>
    props.run.statusCode !== null || props.run.latencyMs !== null || !!props.story.detail || !!props.run.sessionId;
  return (
    <Show when={hasDetails()}>
      <details class="group">
        <summary
          class={cn(
            'inline-flex cursor-pointer list-none items-center gap-0.5 rounded-sm text-xs text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden',
            FOCUS_RING
          )}
        >
          <ChevronRight class="h-3 w-3 transition-transform group-open:rotate-90" aria-hidden="true" />
          Details
        </summary>
        <dl class="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-md bg-muted/50 px-3 py-2 text-xs">
          <Show when={props.run.statusCode}>
            {(status) => <DetailFact label="Answer" value={statusText(status())} />}
          </Show>
          <Show when={props.run.latencyMs !== null}>
            <DetailFact label="Took" value={durationText(props.run.latencyMs ?? 0)} />
          </Show>
          <Show when={props.schedule.kind === 'app' && props.run.statusCode !== null}>
            <DetailFact
              label="Called"
              value={`${props.schedule.method ?? 'POST'} ${props.schedule.targetPath ?? '/'}`}
              mono
            />
          </Show>
          <Show when={props.run.sessionId}>
            {(sessionId) => <DetailFact label="Session" value={sessionId()} mono />}
          </Show>
          <Show when={props.story.detail}>{(detail) => <DetailFact label="Message" value={detail()} mono />}</Show>
        </dl>
      </details>
    </Show>
  );
}

function OpenSession(props: { run: ScheduleExecution; schedule: Schedule }) {
  return (
    <Show when={props.run.sessionId}>
      {(sessionId) => (
        <ProjectEnvironmentLink
          projectId={props.schedule.projectId}
          projectEnvironmentId={props.schedule.projectEnvironmentId}
          sessionId={sessionId()}
          class="ml-auto text-xs"
        >
          Open Session
        </ProjectEnvironmentLink>
      )}
    </Show>
  );
}

export function RunEntry(props: { run: ScheduleExecution; story: RunStory; schedule: Schedule }) {
  return (
    <li class="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-x-3 py-3 text-xs">
      <div class="pt-1">
        <RunTime run={props.run} />
      </div>
      <div class="min-w-0 space-y-1.5">
        <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <RunOutcomeBadge outcome={props.story.outcome} kind={props.schedule.kind} />
          <RunTrigger trigger={props.run.trigger} />
          <Show when={props.run.late}>
            <LateMark />
          </Show>
          <OpenSession run={props.run} schedule={props.schedule} />
        </div>
        <RunReason story={props.story} />
        <RunDetails run={props.run} story={props.story} schedule={props.schedule} />
      </div>
    </li>
  );
}

export function RepeatedRuns(props: { group: RunGroup; schedule: Schedule }) {
  const [open, setOpen] = createSignal(false);
  const newest = () => props.group.runs[0];
  const oldest = () => props.group.runs[props.group.runs.length - 1];
  return (
    <li class="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-x-3 py-3 text-xs">
      <div class="flex flex-col pt-1 leading-5">
        <RunTime run={newest()} />
        <RunTime run={oldest()} class="text-muted-foreground" />
      </div>
      <div class="min-w-0 space-y-1.5">
        <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <RunOutcomeBadge outcome={props.group.story.outcome} kind={props.schedule.kind} />
          <span class="font-medium text-foreground">{props.group.runs.length} times in a row</span>
        </div>
        <RunReason story={props.group.story} />
        <button
          type="button"
          aria-expanded={open()}
          onClick={() => setOpen(!open())}
          class={cn(
            'inline-flex items-center gap-0.5 rounded-sm text-xs text-muted-foreground hover:text-foreground',
            FOCUS_RING
          )}
        >
          <ChevronRight class={cn('h-3 w-3 transition-transform', open() && 'rotate-90')} aria-hidden="true" />
          {open() ? 'Hide runs' : `Show all ${props.group.runs.length} runs`}
        </button>
        <Show when={open()}>
          <ol class="divide-y divide-border border-l border-border pl-3">
            <For each={props.group.runs}>
              {(run) => (
                <RunEntry
                  run={run}
                  story={{ ...runStoryOf(run, props.schedule), summary: null }}
                  schedule={props.schedule}
                />
              )}
            </For>
          </ol>
        </Show>
      </div>
    </li>
  );
}
