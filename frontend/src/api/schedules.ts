import { createMutation, useQueryClient } from '@tanstack/solid-query';
import { createAppQuery } from '~/lib/create-app-query';
import { scheduleApi, type Schedule, type UpdateScheduleDto } from './client';

const CLOCK_REFRESH_MS = 30_000;

export const scheduleKeys = {
  all: ['schedules'] as const,
  list: () => [...scheduleKeys.all, 'list'] as const,
  forProjectEnvironment: (projectEnvironmentId: string) =>
    [...scheduleKeys.all, 'project-environment', projectEnvironmentId] as const,
  detail: (scheduleId: string) => [...scheduleKeys.all, 'detail', scheduleId] as const,
  projects: () => [...scheduleKeys.all, 'projects'] as const,
  runs: (scheduleId: string, limit: number) => [...scheduleKeys.all, 'runs', scheduleId, limit] as const,
};

export function useAllSchedules(options?: { enabled?: () => boolean }) {
  return createAppQuery(() => ({
    queryKey: scheduleKeys.list(),
    queryFn: () => scheduleApi.list(),
    refetchInterval: CLOCK_REFRESH_MS,
    enabled: options?.enabled ? options.enabled() : true,
  }));
}

export function useProjectEnvironmentSchedules(
  projectEnvironmentId: () => string,
  options?: { enabled?: () => boolean }
) {
  return createAppQuery(() => ({
    queryKey: scheduleKeys.forProjectEnvironment(projectEnvironmentId()),
    queryFn: () => scheduleApi.list({ projectEnvironmentId: projectEnvironmentId() }),
    refetchInterval: CLOCK_REFRESH_MS,
    enabled: options?.enabled ? options.enabled() : true,
  }));
}

export function useSchedule(scheduleId: () => string) {
  return createAppQuery(() => ({
    queryKey: scheduleKeys.detail(scheduleId()),
    queryFn: () => scheduleApi.get(scheduleId()),
    refetchInterval: CLOCK_REFRESH_MS,
  }));
}

export function useScheduleProjects(options?: { enabled?: () => boolean }) {
  return createAppQuery(() => ({
    queryKey: scheduleKeys.projects(),
    queryFn: () => scheduleApi.projects(),
    refetchInterval: CLOCK_REFRESH_MS,
    enabled: options?.enabled ? options.enabled() : true,
  }));
}

export function useScheduleRuns(schedule: () => Schedule | undefined, limit: () => number) {
  return createAppQuery(() => ({
    queryKey: scheduleKeys.runs(schedule()?.id ?? '', limit()),
    queryFn: () => {
      const current = schedule();
      return current ? scheduleApi.getExecutions(current.id, current.projectId, limit()) : Promise.resolve([]);
    },
    enabled: !!schedule(),
    placeholderData: (previous) => previous,
    refetchInterval: CLOCK_REFRESH_MS,
  }));
}

export function useUpdateSchedule() {
  const qc = useQueryClient();
  return createMutation(() => ({
    mutationFn: (args: { schedule: Schedule; edit: UpdateScheduleDto }) =>
      scheduleApi.update(args.schedule.projectId, args.schedule.id, args.edit),
    onSuccess: () => qc.invalidateQueries({ queryKey: scheduleKeys.all }),
  }));
}

export function useRemoveSchedule() {
  const qc = useQueryClient();
  return createMutation(() => ({
    mutationFn: (schedule: Schedule) => scheduleApi.remove(schedule.projectId, schedule.id),
    onSuccess: () => qc.invalidateQueries({ queryKey: scheduleKeys.all }),
  }));
}

export function useRunSchedule() {
  const qc = useQueryClient();
  return createMutation(() => ({
    mutationFn: (schedule: Schedule) => scheduleApi.triggerRun(schedule.projectId, schedule.id),
    onSuccess: () => {
      setTimeout(() => qc.invalidateQueries({ queryKey: scheduleKeys.all }), 1500);
    },
  }));
}
