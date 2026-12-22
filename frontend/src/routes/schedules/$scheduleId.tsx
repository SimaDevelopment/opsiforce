import { createFileRoute } from '@tanstack/solid-router';
import { SchedulePage } from '~/pages/schedule';

export const Route = createFileRoute('/schedules/$scheduleId')({
  component: ScheduleRoute,
});

function ScheduleRoute() {
  const params = Route.useParams();
  return <SchedulePage scheduleId={params().scheduleId} />;
}
