import { Show } from 'solid-js';
import { Link } from '@tanstack/solid-router';
import { onEnvironmentIdle } from '~/api/agent-status';
import { usePermissions } from '~/api/permissions';
import { useProjectEnvironmentSchedules } from '~/api/schedules';
import { Clock } from '~/components/icons';

export function ProjectSchedulesButton(props: { projectId: string; projectEnvironmentId: string }) {
  const { hasPermission } = usePermissions();
  const allowed = () => hasPermission('can_manage_schedules');
  const schedules = useProjectEnvironmentSchedules(() => props.projectEnvironmentId, { enabled: allowed });
  onEnvironmentIdle(
    () => props.projectEnvironmentId,
    () => {
      if (allowed()) void schedules.refetch();
    }
  );
  const active = () => schedules.data?.filter((schedule) => schedule.status === 'active').length ?? 0;
  const label = () => `Schedules: ${active()} Active in this Environment`;

  return (
    <Show when={allowed()}>
      <Link
        to="/schedules"
        search={{ projectId: props.projectId, projectEnvironmentId: props.projectEnvironmentId }}
        class="of-btn of-btn-ghost fr inline-flex items-center gap-1.5 px-2"
        aria-label={label()}
        title={label()}
      >
        <Clock class="h-4 w-4" aria-hidden="true" />
        <span class="text-xs max-xl:hidden">Schedules</span>
        <Show when={active() > 0}>
          <span class="min-w-4 rounded-full bg-muted px-1 text-center text-[0.6875rem] font-medium tabular-nums text-foreground">
            {active()}
          </span>
        </Show>
      </Link>
    </Show>
  );
}
