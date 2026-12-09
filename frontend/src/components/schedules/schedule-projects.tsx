import { For, Show, createMemo, createSignal } from 'solid-js';
import { Link } from '@tanstack/solid-router';
import type { ScheduleProject } from '~/api/client';
import { Calendar, ChevronDown, ChevronRight, FolderKanban, UserRound } from '~/components/icons';
import { ErrorState, FOCUS_RING, SearchInput } from '~/components/store/store-list';
import { EmptyState } from '~/components/ui/empty-state';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select';
import { Skeleton } from '~/components/ui/skeleton';
import { cn } from '~/lib/cn';
import { createSearchDraft } from '~/pages/store/store-filters';
import { ME, creatorsOf, matchingProjects, projectTitle, type SchedulesSearch } from './schedule-filters';

type ScheduleEnvironment = ScheduleProject['environments'][number];

export interface ScheduleCounts {
  byProject: Map<string, number>;
  activeByProject: Map<string, number>;
  byEnvironment: Map<string, number>;
}

export interface ScheduleProjectListProps {
  projects: ScheduleProject[] | undefined;
  failed: boolean;
  counts: ScheduleCounts;
  viewerId: string | undefined;
  query: string;
  createdBy: string | undefined;
  onQuery: (query: string) => void;
  onCreatedBy: (createdBy: string | undefined) => void;
}

export function ScheduleProjectList(props: ScheduleProjectListProps) {
  const search = createSearchDraft(
    () => props.query,
    (query) => props.onQuery(query)
  );
  const shown = createMemo(() =>
    matchingProjects(
      props.projects ?? [],
      { query: props.query, createdBy: props.createdBy, viewerId: props.viewerId },
      props.counts.byProject
    )
  );
  const countOf = (project: ScheduleProject) => props.counts.byProject.get(project.id) ?? 0;
  const scheduled = createMemo(() => shown().filter((project) => countOf(project) > 0));
  const unscheduled = createMemo(() => shown().filter((project) => countOf(project) === 0));
  const [unscheduledOpen, setUnscheduledOpen] = createSignal(false);
  const unscheduledForced = () => props.query.trim() !== '';
  const unscheduledShown = () => scheduled().length === 0 || unscheduledForced() || unscheduledOpen();
  const nothingScheduled = () => props.counts.byProject.size === 0 && props.query === '' && !props.createdBy;
  const backTo = () => ({ projectQ: props.query || undefined, createdBy: props.createdBy });

  return (
    <div class="flex flex-col gap-3">
      <div class="flex items-center gap-2">
        <div class="min-w-0 flex-1">
          <SearchInput value={search.draft()} onInput={search.onInput} label="Search Projects" />
        </div>
        <CreatorSelect
          projects={props.projects ?? []}
          viewerId={props.viewerId}
          value={props.createdBy}
          onChange={props.onCreatedBy}
        />
      </div>
      <Show when={!props.failed} fallback={<ErrorState message="The Projects could not be loaded." />}>
        <Show when={props.projects} fallback={<ProjectListSkeleton />}>
          <Show when={nothingScheduled()}>
            <EmptyState
              icon={Calendar}
              title="No Schedules yet."
              description="Ask the Agent in a Project’s chat, for example: “Every weekday at 9:00, summarise new issues.” Its Schedules show up here."
            />
          </Show>
          <Show
            when={shown().length > 0}
            fallback={<EmptyState icon={FolderKanban} title="No Projects match." description="Try another search." />}
          >
            <ul
              class="flex flex-col gap-2 sm:gap-0 sm:divide-y sm:divide-border sm:overflow-hidden sm:rounded-xl sm:border sm:border-border sm:bg-card"
              aria-label="Projects"
            >
              <For each={scheduled()}>
                {(project) => (
                  <ProjectRow project={project} counts={props.counts} viewerId={props.viewerId} keep={backTo()} />
                )}
              </For>
              <Show when={unscheduled().length > 0}>
                <Show when={scheduled().length > 0}>
                  <UnscheduledFold
                    count={unscheduled().length}
                    open={unscheduledShown()}
                    forced={unscheduledForced()}
                    onToggle={() => setUnscheduledOpen(!unscheduledOpen())}
                  />
                </Show>
                <Show when={unscheduledShown()}>
                  <For each={unscheduled()}>
                    {(project) => (
                      <ProjectRow project={project} counts={props.counts} viewerId={props.viewerId} keep={backTo()} />
                    )}
                  </For>
                </Show>
              </Show>
            </ul>
          </Show>
        </Show>
      </Show>
    </div>
  );
}

function ProjectRow(props: {
  project: ScheduleProject;
  counts: ScheduleCounts;
  viewerId: string | undefined;
  keep: Pick<SchedulesSearch, 'projectQ' | 'createdBy'>;
}) {
  const total = () => props.counts.byProject.get(props.project.id) ?? 0;
  const active = () => props.counts.activeByProject.get(props.project.id) ?? 0;
  return (
    <li class="relative flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 transition-colors hover:bg-accent/40 sm:flex-row sm:items-center sm:gap-4 sm:rounded-none sm:border-0 sm:bg-transparent">
      <div class="flex min-w-0 flex-1 items-center gap-3">
        <FolderKanban class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div class="min-w-0 flex-1">
          <Link
            to="/schedules"
            search={{ ...props.keep, projectId: props.project.id }}
            class={cn(
              'line-clamp-2 break-words rounded-sm text-sm font-medium text-foreground after:absolute after:inset-0 after:content-[""]',
              FOCUS_RING
            )}
          >
            {projectTitle(props.project)}
          </Link>
          <span class="block truncate text-xs text-muted-foreground">
            <CreatorName project={props.project} viewerId={props.viewerId} />
          </span>
        </div>
      </div>
      <div class="flex min-w-0 flex-wrap items-center gap-1.5 pl-7 sm:justify-end sm:pl-0">
        <For each={props.project.environments}>
          {(environment) => (
            <EnvironmentPill
              project={props.project}
              environment={environment}
              count={props.counts.byEnvironment.get(environment.id) ?? 0}
              keep={props.keep}
            />
          )}
        </For>
      </div>
      <div class="flex shrink-0 items-center gap-3 pl-7 sm:pl-0">
        <ActiveCount total={total()} active={active()} />
        <ChevronRight class="h-4 w-4 shrink-0 text-muted-foreground/60 max-sm:hidden" aria-hidden="true" />
      </div>
    </li>
  );
}

function EnvironmentPill(props: {
  project: ScheduleProject;
  environment: ScheduleEnvironment;
  count: number;
  keep: Pick<SchedulesSearch, 'projectQ' | 'createdBy'>;
}) {
  return (
    <Link
      to="/schedules"
      search={{ ...props.keep, projectId: props.project.id, projectEnvironmentId: props.environment.id }}
      class={cn(
        'relative z-10 inline-flex h-6 max-w-full items-center gap-1.5 rounded-full border border-border px-2 text-xs transition-colors hover:border-foreground/30 hover:bg-background',
        props.count > 0 ? 'bg-muted/60 text-foreground' : 'text-muted-foreground',
        FOCUS_RING
      )}
      aria-label={`${props.environment.name}: ${props.count} Schedule${props.count === 1 ? '' : 's'}`}
    >
      <span class="truncate">{props.environment.name}</span>
      <span class="font-medium tabular-nums">{props.count}</span>
    </Link>
  );
}

function ActiveCount(props: { total: number; active: number }) {
  return (
    <span class={cn('text-xs tabular-nums', props.active > 0 ? 'text-foreground' : 'text-muted-foreground')}>
      <Show when={props.total > 0} fallback="No Schedules">
        {props.active} Active
      </Show>
    </span>
  );
}

function UnscheduledFold(props: { count: number; open: boolean; forced: boolean; onToggle: () => void }) {
  const label = () => `${props.count} Project${props.count === 1 ? '' : 's'} without Schedules`;
  return (
    <li class="overflow-hidden rounded-xl max-sm:border max-sm:border-border sm:rounded-none">
      <Show
        when={!props.forced}
        fallback={
          <div class="bg-muted/30 px-4 py-1.5 text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground">
            Without Schedules · {props.count}
          </div>
        }
      >
        <button
          type="button"
          class={cn(
            'flex w-full items-center gap-1.5 bg-muted/30 px-4 py-2.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground',
            FOCUS_RING
          )}
          aria-expanded={props.open}
          onClick={props.onToggle}
        >
          <Show when={props.open} fallback={<ChevronRight class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}>
            <ChevronDown class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          </Show>
          {props.open ? `Hide ${label()}` : `Show ${label()}`}
        </button>
      </Show>
    </li>
  );
}

function CreatorName(props: { project: ScheduleProject; viewerId: string | undefined }) {
  return (
    <Show
      when={props.project.createdBy && props.project.createdBy === props.viewerId}
      fallback={<>{props.project.createdByName ? `Created by ${props.project.createdByName}` : 'Creator unknown'}</>}
    >
      Created by you
    </Show>
  );
}

interface CreatorOption {
  id: string;
  label: string;
}

const ANYONE = 'anyone';

function CreatorSelect(props: {
  projects: ScheduleProject[];
  viewerId: string | undefined;
  value: string | undefined;
  onChange: (createdBy: string | undefined) => void;
}) {
  const options = createMemo<CreatorOption[]>(() => [
    { id: ANYONE, label: 'Anyone' },
    { id: ME, label: 'Me' },
    ...creatorsOf(props.projects, props.viewerId).map((creator) => ({ id: creator.id, label: creator.name })),
  ]);
  const selected = () => options().find((option) => option.id === (props.value ?? ANYONE)) ?? options()[0];
  return (
    <Select<CreatorOption>
      options={options()}
      optionValue="id"
      optionTextValue="label"
      value={selected()}
      onChange={(option) => option && props.onChange(option.id === ANYONE ? undefined : option.id)}
      itemComponent={(itemProps) => <SelectItem item={itemProps.item}>{itemProps.item.rawValue.label}</SelectItem>}
    >
      <SelectTrigger
        aria-label="Created by"
        class="h-9 w-auto max-w-40 shrink-0 gap-2 px-3 text-sm shadow-sm hover:bg-accent/40"
      >
        <UserRound class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <SelectValue<CreatorOption> class="truncate text-sm">{(state) => state.selectedOption()?.label}</SelectValue>
      </SelectTrigger>
      <SelectContent />
    </Select>
  );
}

function ProjectListSkeleton() {
  return (
    <div class="divide-y divide-border rounded-xl border border-border bg-card">
      <For each={[0, 1, 2, 3]}>
        {() => (
          <div class="flex items-center gap-3 px-4 py-3">
            <Skeleton class="h-4 w-4" />
            <div class="flex-1 space-y-1.5">
              <Skeleton class="h-4 w-40" />
              <Skeleton class="h-3 w-24" />
            </div>
            <Skeleton class="h-5 w-28 max-sm:hidden" />
          </div>
        )}
      </For>
    </div>
  );
}
