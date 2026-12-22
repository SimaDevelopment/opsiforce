import { For } from 'solid-js';
import type { JSX } from 'solid-js';
import type { ScheduleProject } from '~/api/client';
import { Layers } from '~/components/icons';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { cn } from '~/lib/cn';

type ScheduleEnvironment = ScheduleProject['environments'][number];

export function EnvironmentTabs(props: {
  environments: ScheduleEnvironment[];
  counts: Map<string, number>;
  value: string;
  onChange: (environmentId: string) => void;
  children: JSX.Element;
}) {
  return (
    <Tabs value={props.value} onChange={props.onChange}>
      <TabsList class="w-fit max-w-full" aria-label="Environments">
        <For each={props.environments}>
          {(environment) => {
            const count = () => props.counts.get(environment.id) ?? 0;
            return (
              <TabsTrigger value={environment.id} class="flex-none gap-1.5">
                <Layers class="h-3.5 w-3.5 shrink-0 opacity-80" aria-hidden="true" />
                {environment.name}
                <span
                  class={cn(
                    'min-w-4 rounded-full px-1 text-center text-[0.6875rem] font-medium tabular-nums',
                    count() > 0 ? 'bg-muted text-foreground' : 'text-muted-foreground'
                  )}
                >
                  {count()}
                  <span class="sr-only">{count() === 1 ? ' Schedule' : ' Schedules'}</span>
                </span>
              </TabsTrigger>
            );
          }}
        </For>
      </TabsList>
      <TabsContent value={props.value} class="mt-3">
        {props.children}
      </TabsContent>
    </Tabs>
  );
}
