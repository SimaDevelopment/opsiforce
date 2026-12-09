import { Show, createEffect } from 'solid-js';
import { useNavigate } from '@tanstack/solid-router';
import { ApiError } from '~/api/client';
import { usePermissions } from '~/api/permissions';
import { useSchedule } from '~/api/schedules';
import { Calendar } from '~/components/icons';
import { ScheduleActionDialogs, createScheduleActions } from '~/components/schedules/schedule-actions';
import { ScheduleDoes, ScheduleWhen, ScheduleWhere } from '~/components/schedules/schedule-details';
import { ScheduleHeader } from '~/components/schedules/schedule-header';
import { ScheduleHistory } from '~/components/schedules/schedule-history';
import { ErrorState } from '~/components/store/store-list';
import { EmptyState } from '~/components/ui/empty-state';
import { Button } from '~/components/ui/button';
import { Skeleton } from '~/components/ui/skeleton';
import { createDocumentTitle } from '~/lib/create-document-title';
import { useNow } from '~/lib/use-now';

export function SchedulePage(props: { scheduleId: string }) {
  const navigate = useNavigate();
  const { permissions, hasPermission } = usePermissions();
  const allowed = () => hasPermission('can_manage_schedules');
  createEffect(() => {
    if (!permissions.isPending && !allowed()) navigate({ to: '/' });
  });

  const schedule = useSchedule(() => props.scheduleId);
  createDocumentTitle(() => schedule.data?.name ?? 'Schedule');
  const now = useNow(30_000);
  const actions = createScheduleActions({
    onDeleted: (deleted) =>
      navigate({
        to: '/schedules',
        search: { projectId: deleted.projectId, projectEnvironmentId: deleted.projectEnvironmentId },
      }),
  });
  const missing = () => schedule.error instanceof ApiError && schedule.error.status === 404;

  return (
    <div class="h-full overflow-y-auto bg-background">
      <div class="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 sm:py-8">
        <Show
          when={schedule.data}
          fallback={
            <Show when={schedule.isError} fallback={<SchedulePageSkeleton />}>
              <Show when={missing()} fallback={<ErrorState message="The Schedule could not be loaded." />}>
                <EmptyState
                  icon={Calendar}
                  title="This Schedule does not exist."
                  description="It may have been deleted."
                  action={
                    <Button variant="outline" size="sm" onClick={() => navigate({ to: '/schedules' })}>
                      All Schedules
                    </Button>
                  }
                />
              </Show>
            </Show>
          }
        >
          {(current) => (
            <>
              <ScheduleHeader schedule={current()} actions={actions} />
              <div class="grid gap-4 lg:grid-cols-2">
                <ScheduleWhen schedule={current()} now={now()} />
                <ScheduleWhere schedule={current()} />
                <div class="lg:col-span-2">
                  <ScheduleDoes schedule={current()} />
                </div>
                <div class="lg:col-span-2">
                  <ScheduleHistory schedule={current()} />
                </div>
              </div>
            </>
          )}
        </Show>
        <ScheduleActionDialogs actions={actions} />
      </div>
    </div>
  );
}

function SchedulePageSkeleton() {
  return (
    <div class="space-y-4">
      <Skeleton class="h-4 w-48" />
      <Skeleton class="h-7 w-72" />
      <div class="grid gap-4 lg:grid-cols-2">
        <Skeleton class="h-36 w-full" />
        <Skeleton class="h-36 w-full" />
      </div>
    </div>
  );
}
