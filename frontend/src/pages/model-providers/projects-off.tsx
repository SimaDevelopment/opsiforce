import { Link } from '@tanstack/solid-router';
import { For, Show, createSignal } from 'solid-js';
import {
  useProjectsOff,
  type ProjectKeyType,
  type ProjectRef,
  type ProjectStartingOff,
  type TenantModelProvider,
} from '~/api/model-providers';
import { ChevronDown } from '~/components/icons';
import { Button } from '~/components/ui/button';
import { DialogDescription, DialogFooter, DialogTitle } from '~/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover';
import { AUDIENCE_KEY_TYPE, AUDIENCE_LABEL, type Audience } from './audience';

const SIDE_LABEL: Record<ProjectKeyType, string> = { chat: 'Agent', backend: 'App' };

function projectCount(count: number): string {
  return `${count} ${count === 1 ? 'Project' : 'Projects'}`;
}

function ProjectLink(props: { project: ProjectRef }) {
  return (
    <Link
      to="/projects/$projectId"
      params={{ projectId: props.project.id }}
      search={{ prompt: undefined, promptId: undefined, settings: 'model-providers' }}
      class="fr min-w-0 truncate underline-offset-2 hover:underline"
      title={props.project.title ?? undefined}
    >
      {props.project.title?.trim() || 'Untitled project'}
    </Link>
  );
}

export function OffInProjects(props: { row: TenantModelProvider; audience: Audience }) {
  const [open, setOpen] = createSignal(false);
  const keyType = () => AUDIENCE_KEY_TYPE[props.audience];
  const count = () => props.row.offInProjects[keyType()];
  const projectsOff = useProjectsOff(
    () => ({ name: props.row.name, baseFormat: props.row.baseFormat, keyType: keyType() }),
    open
  );

  return (
    <Show when={count() > 0}>
      <Popover open={open()} onOpenChange={setOpen}>
        <PopoverTrigger class="fr inline-flex items-center gap-0.5 rounded-md text-[0.6875rem] text-muted-foreground hover:text-foreground">
          Off in {projectCount(count())}
          <ChevronDown class="h-3 w-3" />
        </PopoverTrigger>
        <PopoverContent class="space-y-2 p-3 text-xs">
          <p class="text-muted-foreground">
            {props.row.name} is off for the {AUDIENCE_LABEL[props.audience]} of these Projects, switched off there or
            because they don’t switch on providers the organization adds later.
          </p>
          <Show
            when={projectsOff.data}
            fallback={
              <p class="text-muted-foreground">
                {projectsOff.isError ? 'The Projects could not be loaded' : 'Loading Projects'}
              </p>
            }
          >
            {(data) => (
              <ul class="max-h-48 space-y-1 overflow-y-auto overscroll-contain">
                <For each={data().projects}>
                  {(project) => (
                    <li class="flex">
                      <ProjectLink project={project} />
                    </li>
                  )}
                </For>
              </ul>
            )}
          </Show>
        </PopoverContent>
      </Popover>
    </Show>
  );
}

function sidesOf(project: ProjectStartingOff): string {
  return project.sides.map((side) => SIDE_LABEL[side]).join(' and ');
}

export function StartsOffStep(props: { name: string; projects: ProjectStartingOff[]; onClose: () => void }) {
  return (
    <>
      <DialogTitle>{props.name} added</DialogTitle>
      <DialogDescription>
        It starts off in {projectCount(props.projects.length)}, because they don’t switch on providers the organization
        adds later. Switch it on in a Project’s Model providers tab if that Project should use it.
      </DialogDescription>
      <ul class="mt-4 max-h-56 space-y-1 overflow-y-auto overscroll-contain text-sm">
        <For each={props.projects}>
          {(project) => (
            <li class="flex items-center justify-between gap-2">
              <ProjectLink project={project} />
              <span class="shrink-0 text-xs text-muted-foreground">Off for its {sidesOf(project)}</span>
            </li>
          )}
        </For>
      </ul>
      <DialogFooter>
        <Button size="sm" onClick={() => props.onClose()}>
          Done
        </Button>
      </DialogFooter>
    </>
  );
}
