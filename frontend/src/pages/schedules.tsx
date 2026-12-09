import { Show, createEffect, createMemo } from 'solid-js';
import { Link, useNavigate } from '@tanstack/solid-router';
import type { Schedule, ScheduleProject } from '~/api/client';
import { usePermissions } from '~/api/permissions';
import { useAllSchedules, useScheduleProjects } from '~/api/schedules';
import { useCurrentUser } from '~/api/user';
import { ChevronLeft, Clock, FolderKanban } from '~/components/icons';
import { SettingsSection } from '~/components/settings/settings-section';
import { FOCUS_RING } from '~/components/store/store-list';
import { EmptyState } from '~/components/ui/empty-state';
import { Skeleton } from '~/components/ui/skeleton';
import { cn } from '~/lib/cn';
import {
  countBy,
  environmentToShow,
  listFiltersOf,
  projectTitle,
  type ScheduleListFilters,
  type SchedulesSearch,
} from '~/components/schedules/schedule-filters';
import { EnvironmentTabs } from '~/components/schedules/environment-tabs';
import { ScheduleList } from '~/components/schedules/schedule-list';
import { ScheduleProjectList, type ScheduleCounts } from '~/components/schedules/schedule-projects';
import { createDocumentTitle } from '~/lib/create-document-title';

export interface SchedulesPageProps {
  search: SchedulesSearch;
  onSearch: (patch: Partial<SchedulesSearch>, options?: { replace?: boolean }) => void;
}

export function SchedulesPage(props: SchedulesPageProps) {
  const navigate = useNavigate();
  const { permissions, hasPermission } = usePermissions();
  const allowed = () => hasPermission('can_manage_schedules');
  createEffect(() => {
    if (!permissions.isPending && !allowed()) navigate({ to: '/' });
  });

  const schedules = useAllSchedules({ enabled: allowed });
  const projects = useScheduleProjects({ enabled: allowed });
  const currentUser = useCurrentUser();

  const counts = createMemo<ScheduleCounts>(() => {
    const all = schedules.data ?? [];
    return {
      byProject: countBy(all, 'projectId'),
      activeByProject: countBy(
        all.filter((schedule) => schedule.status === 'active'),
        'projectId'
      ),
      byEnvironment: countBy(all, 'projectEnvironmentId'),
    };
  });

  const scoped = () => props.search.projectId !== undefined || props.search.projectEnvironmentId !== undefined;
  const project = createMemo(() => {
    const { projectId, projectEnvironmentId } = props.search;
    return (projects.data ?? []).find((candidate) =>
      projectId
        ? candidate.id === projectId
        : candidate.environments.some((environment) => environment.id === projectEnvironmentId)
    );
  });
  createDocumentTitle(() => (project() ? `Schedules · ${projectTitle(project())}` : 'Schedules'));

  const toAllProjects = () =>
    props.onSearch({
      projectId: undefined,
      projectEnvironmentId: undefined,
      q: undefined,
      kind: undefined,
      repeat: undefined,
    });

  return (
    <Show when={allowed()}>
      <SettingsSection
        icon={Clock}
        title="Schedules"
        description="Prompts sent to the Agent and calls made to an App, repeating or once at a set time."
        width="wide"
      >
        <Show
          when={scoped()}
          fallback={
            <ScheduleProjectList
              projects={projects.data}
              failed={projects.isError}
              counts={counts()}
              viewerId={currentUser.data?.id}
              query={props.search.projectQ ?? ''}
              createdBy={props.search.createdBy}
              onQuery={(projectQ) => props.onSearch({ projectQ: projectQ || undefined }, { replace: true })}
              onCreatedBy={(createdBy) => props.onSearch({ createdBy }, { replace: true })}
            />
          }
        >
          <div class="flex flex-col gap-3">
            <BackLink onBack={toAllProjects} />
            <Show
              when={project()}
              fallback={<ProjectFallback loading={projects.isPending} failed={projects.isError} />}
            >
              {(current) => (
                <ProjectSchedules
                  project={current()}
                  schedules={schedules.data}
                  failed={schedules.isError}
                  counts={counts().byEnvironment}
                  search={props.search}
                  onSearch={props.onSearch}
                />
              )}
            </Show>
          </div>
        </Show>
      </SettingsSection>
    </Show>
  );
}

function ProjectSchedules(props: {
  project: ScheduleProject;
  schedules: Schedule[] | undefined;
  failed: boolean;
  counts: Map<string, number>;
  search: SchedulesSearch;
  onSearch: SchedulesPageProps['onSearch'];
}) {
  const environment = createMemo(
    () =>
      props.project.environments.find((candidate) => candidate.id === props.search.projectEnvironmentId) ??
      environmentToShow(props.project, props.counts)
  );
  const listed = createMemo(() => {
    const current = environment();
    if (!props.schedules || !current) return undefined;
    return props.schedules.filter((schedule) => schedule.projectEnvironmentId === current.id);
  });
  const filters = () => listFiltersOf(props.search);
  const setFilters = (patch: Partial<ScheduleListFilters>) =>
    props.onSearch(
      {
        ...('q' in patch ? { q: patch.q || undefined } : {}),
        ...('kind' in patch ? { kind: patch.kind === 'all' ? undefined : patch.kind } : {}),
        ...('repeat' in patch ? { repeat: patch.repeat === 'all' ? undefined : patch.repeat } : {}),
      },
      { replace: true }
    );

  return (
    <>
      <ProjectHeading project={props.project} schedules={listed()} />
      <Show when={environment()}>
        {(current) => (
          <EnvironmentTabs
            environments={props.project.environments}
            counts={props.counts}
            value={current().id}
            onChange={(projectEnvironmentId) => props.onSearch({ projectId: props.project.id, projectEnvironmentId })}
          >
            <ScheduleList
              schedules={listed()}
              failed={props.failed}
              environmentName={current().name}
              filters={filters()}
              onFilters={setFilters}
            />
          </EnvironmentTabs>
        )}
      </Show>
    </>
  );
}

function BackLink(props: { onBack: () => void }) {
  return (
    <button
      type="button"
      class={cn(
        '-ml-1 inline-flex min-h-8 w-fit max-w-full items-center gap-1 rounded-md px-1 text-xs text-muted-foreground hover:text-foreground',
        FOCUS_RING
      )}
      onClick={props.onBack}
    >
      <ChevronLeft class="h-3.5 w-3.5" aria-hidden="true" />
      <span class="truncate">All Projects</span>
    </button>
  );
}

function ProjectHeading(props: { project: ScheduleProject; schedules: Schedule[] | undefined }) {
  const active = () => props.schedules?.filter((schedule) => schedule.status === 'active').length ?? 0;
  return (
    <div class="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <h2 class="min-w-0 text-[0.9375rem] font-semibold text-foreground">
        <Link
          to="/projects/$projectId"
          params={{ projectId: props.project.id }}
          search={{ prompt: undefined, promptId: undefined }}
          class={cn('break-words rounded-sm underline-offset-2 hover:underline', FOCUS_RING)}
        >
          {projectTitle(props.project)}
        </Link>
      </h2>
      <Show when={props.schedules}>
        {(listed) => (
          <span class="text-xs tabular-nums text-muted-foreground">
            {listed().length} Schedule{listed().length === 1 ? '' : 's'} · {active()} Active
          </span>
        )}
      </Show>
    </div>
  );
}

function ProjectFallback(props: { loading: boolean; failed: boolean }) {
  return (
    <Show when={!props.loading} fallback={<Skeleton class="h-6 w-56" />}>
      <EmptyState
        icon={FolderKanban}
        title={props.failed ? 'The Project could not be loaded.' : 'This Project does not exist.'}
        description={props.failed ? 'Try again in a moment.' : 'It may have been deleted, or you may not have access.'}
      />
    </Show>
  );
}
