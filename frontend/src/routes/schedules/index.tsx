import { createFileRoute } from '@tanstack/solid-router';
import { SchedulesPage } from '~/pages/schedules';
import { validateSchedulesSearch, type SchedulesSearch } from '~/components/schedules/schedule-filters';

export const Route = createFileRoute('/schedules/')({
  component: Schedules,
  validateSearch: validateSchedulesSearch,
});

function Schedules() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();

  return (
    <SchedulesPage
      search={search()}
      onSearch={(patch: Partial<SchedulesSearch>, options?: { replace?: boolean }) =>
        navigate({ search: (previous) => ({ ...previous, ...patch }), replace: options?.replace ?? false })
      }
    />
  );
}
