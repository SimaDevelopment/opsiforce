import type { Schedule, ScheduleProject } from '~/api/client';
import { isOneTime } from './schedule-phrase';

export type ScheduleKindFilter = 'all' | 'agent' | 'app';
export type ScheduleRepeatFilter = 'all' | 'recurring' | 'once';

export interface SchedulesSearch {
  projectId?: string;
  projectEnvironmentId?: string;
  q?: string;
  kind?: Exclude<ScheduleKindFilter, 'all'>;
  repeat?: Exclude<ScheduleRepeatFilter, 'all'>;
  projectQ?: string;
  createdBy?: string;
}

const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined);

export function validateSchedulesSearch(search: Record<string, unknown>): SchedulesSearch {
  return {
    projectId: text(search.projectId),
    projectEnvironmentId: text(search.projectEnvironmentId),
    q: text(search.q),
    kind: search.kind === 'agent' || search.kind === 'app' ? search.kind : undefined,
    repeat: search.repeat === 'recurring' || search.repeat === 'once' ? search.repeat : undefined,
    projectQ: text(search.projectQ),
    createdBy: text(search.createdBy),
  };
}

export interface ScheduleListFilters {
  q: string;
  kind: ScheduleKindFilter;
  repeat: ScheduleRepeatFilter;
}

export function listFiltersOf(search: SchedulesSearch): ScheduleListFilters {
  return { q: search.q ?? '', kind: search.kind ?? 'all', repeat: search.repeat ?? 'all' };
}

export function isNarrowed(filters: ScheduleListFilters): boolean {
  return filters.q.trim() !== '' || filters.kind !== 'all' || filters.repeat !== 'all';
}

export function filterSchedules(schedules: readonly Schedule[], filters: ScheduleListFilters): Schedule[] {
  const query = filters.q.trim().toLowerCase();
  return schedules.filter(
    (schedule) =>
      (query === '' || schedule.name.toLowerCase().includes(query)) &&
      (filters.kind === 'all' || schedule.kind === filters.kind) &&
      (filters.repeat === 'all' || isOneTime(schedule) === (filters.repeat === 'once'))
  );
}

const byName = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

export interface ScheduleGroups {
  active: Schedule[];
  paused: Schedule[];
  done: Schedule[];
}

export function groupByStatus(schedules: readonly Schedule[]): ScheduleGroups {
  const sorted = schedules.toSorted((a, b) => byName.compare(a.name, b.name));
  return {
    active: sorted.filter((schedule) => schedule.status === 'active'),
    paused: sorted.filter((schedule) => schedule.status === 'paused'),
    done: sorted.filter((schedule) => schedule.status === 'done'),
  };
}

export function countBy<K extends keyof Schedule>(schedules: readonly Schedule[], key: K): Map<Schedule[K], number> {
  const counts = new Map<Schedule[K], number>();
  for (const schedule of schedules) counts.set(schedule[key], (counts.get(schedule[key]) ?? 0) + 1);
  return counts;
}

export function projectTitle(project: Pick<ScheduleProject, 'title'> | undefined): string {
  return project?.title?.trim() || 'Untitled project';
}

export const ME = 'me';

export function matchingProjects(
  projects: readonly ScheduleProject[],
  filter: { query: string; createdBy: string | undefined; viewerId: string | undefined },
  scheduleCounts: Map<string, number>
): ScheduleProject[] {
  const query = filter.query.trim().toLowerCase();
  const creator = filter.createdBy === ME ? filter.viewerId : filter.createdBy;
  return projects
    .filter(
      (project) =>
        (query === '' || projectTitle(project).toLowerCase().includes(query)) &&
        (filter.createdBy === undefined || project.createdBy === creator)
    )
    .toSorted((a, b) => {
      const scheduled = Number((scheduleCounts.get(b.id) ?? 0) > 0) - Number((scheduleCounts.get(a.id) ?? 0) > 0);
      return scheduled || byName.compare(projectTitle(a), projectTitle(b));
    });
}

export function creatorsOf(projects: readonly ScheduleProject[], viewerId: string | undefined) {
  const creators = new Map<string, string>();
  for (const project of projects) {
    if (project.createdBy && project.createdBy !== viewerId) {
      creators.set(project.createdBy, project.createdByName ?? 'Unknown person');
    }
  }
  return [...creators].map(([id, name]) => ({ id, name })).toSorted((a, b) => byName.compare(a.name, b.name));
}

export function environmentToShow(
  project: ScheduleProject,
  scheduleCounts: Map<string, number>
): ScheduleProject['environments'][number] | undefined {
  return (
    project.environments.find((environment) => (scheduleCounts.get(environment.id) ?? 0) > 0) ??
    project.environments.find((environment) => environment.isDefault) ??
    project.environments[0]
  );
}
