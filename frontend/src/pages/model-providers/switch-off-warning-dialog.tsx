import { Link } from '@tanstack/solid-router';
import { For, Show } from 'solid-js';
import type { AffectedAgent, AffectedBySave, AffectedProject } from '~/api/model-providers';
import { ConfirmDialog } from '~/components/ui/confirm-dialog';

const LIST_CLASS = 'max-h-48 space-y-1 overflow-y-auto overscroll-contain text-sm';

export function SwitchOffWarningDialog(props: {
  formatLabel: string;
  affected: AffectedBySave | null;
  onClose: () => void;
  onSaveAnyway: () => void;
}) {
  const agents = () => props.affected?.agents ?? [];
  const projects = () => props.affected?.projects ?? [];
  const title = () =>
    agents().length > 0
      ? `No ${props.formatLabel} model provider will be on`
      : 'Some Projects will lose their Agent Model';
  const description = () =>
    [
      ...(agents().length > 0
        ? [`These Agents use ${props.formatLabel} models, which stop working in your organization once you save.`]
        : []),
      ...(projects().length > 0
        ? [
            'These Projects switched model providers off for their Agent, so it can no longer reach its Agent Model once you save.',
          ]
        : []),
      'Saving doesn’t change the Agents or Projects themselves.',
    ].join(' ');

  return (
    <ConfirmDialog
      open={props.affected !== null}
      onOpenChange={(open) => !open && props.onClose()}
      title={title()}
      description={description()}
      confirmLabel="Save anyway"
      variant="destructive"
      onConfirm={() => props.onSaveAnyway()}
    >
      <Show when={agents().length > 0}>
        <AffectedAgentList agents={agents()} />
      </Show>
      <Show when={projects().length > 0}>
        <AffectedProjectList projects={projects()} />
      </Show>
    </ConfirmDialog>
  );
}

function AffectedAgentList(props: { agents: AffectedAgent[] }) {
  return (
    <ul class={LIST_CLASS}>
      <For each={props.agents}>
        {(agent) => (
          <li class="flex items-center justify-between gap-2">
            <span class="min-w-0 truncate" title={agent.name}>
              {agent.name}
            </span>
            <span class="shrink-0 text-xs text-muted-foreground">
              {agent.origin === 'built_in' ? 'Built-in Agent' : 'Custom Agent'}
            </span>
          </li>
        )}
      </For>
    </ul>
  );
}

function AffectedProjectList(props: { projects: AffectedProject[] }) {
  return (
    <ul class={LIST_CLASS}>
      <For each={props.projects}>
        {(project) => (
          <li class="flex items-center justify-between gap-2">
            <Link
              to="/projects/$projectId"
              params={{ projectId: project.id }}
              search={{ prompt: undefined, promptId: undefined, settings: 'model-providers' }}
              class="min-w-0 truncate underline underline-offset-2"
              title={project.title}
            >
              {project.title}
            </Link>
            <span class="shrink-0 text-xs text-muted-foreground">Project</span>
          </li>
        )}
      </For>
    </ul>
  );
}
