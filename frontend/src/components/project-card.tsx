import { Show, createSignal } from 'solid-js';
import {
  crossedBudgetsOf,
  isAgentWaiting,
  isAgentWorking,
  isProjectBlocked,
  ownerOnlyNameOf,
} from '~/api/agent-status';
import { ownerOnlyBadge } from '~/api/projects';
import { Lock } from '~/components/icons';
import type { Project } from '~/api/client';
import { useCurrentUser } from '~/api/user';
import { budgetTone, rowBudgetSign } from '~/lib/budget-sign';
import { cn } from '~/lib/cn';
import { otherCreatorName } from '~/lib/project-creator';
import { projectDisplayTitle } from '~/lib/project-display';
import { EnvironmentBadges } from './project/environment-badges';
import { ProjectActionsMenu } from './project-actions-menu';
import { CreatorLabel } from './project/creation-fact';
import { Spinner } from '~/components/ui/spinner';
import {
  capitalized,
  formatMoment,
  formatRelative,
  isDue,
  isSoon,
  nextCleanup,
  type ScheduledCleanup,
} from '~/lib/inactivity-cleanup';

export function ProjectCard(props: {
  project: Project;
  isActive: boolean;
  onSelect: () => void;
  onRename: (id: string, title: string) => void;
  onSettings?: () => void;
  onDeleted?: () => void;
}) {
  const isBlocked = () => isProjectBlocked(props.project.id);
  const blockedLabel = () => {
    const ownerName = ownerOnlyNameOf(props.project.id);
    return ownerName === null ? "You don't have access to this Project" : ownerOnlyBadge(ownerName);
  };
  const isDisabled = () => props.project.status === 'disabled' || isBlocked();
  const isFailed = () => props.project.status === 'failed';
  const isWaiting = () => isAgentWaiting(props.project.id);
  const budgetSign = () => rowBudgetSign(crossedBudgetsOf(props.project.id));
  const currentUser = useCurrentUser();
  const creatorName = () => otherCreatorName(props.project, currentUser.data?.id);
  const upcomingCleanup = () => {
    const step = nextCleanup(props.project);
    return step && isSoon(step.at) ? step : null;
  };

  const [editing, setEditing] = createSignal(false);
  const [editValue, setEditValue] = createSignal('');

  const title = () => projectDisplayTitle(props.project);

  function startRename() {
    setEditValue(props.project.title ?? '');
    setEditing(true);
  }

  function commitRename() {
    const val = editValue().trim();
    if (val && val !== props.project.title) {
      props.onRename(props.project.id, val);
    }
    setEditing(false);
  }

  function cancelRename() {
    setEditing(false);
  }

  function handleCardClick(e: MouseEvent & { currentTarget: HTMLElement; target: Element }) {
    const retargetedFromPortal = !e.currentTarget.contains(e.target);
    if (editing() || retargetedFromPortal) return;
    props.onSelect();
  }

  return (
    <div
      onClick={handleCardClick}
      title={isBlocked() ? blockedLabel() : undefined}
      class={cn(
        'of-sb-card w-full text-left rounded-lg transition-all duration-150 group relative cursor-pointer',
        props.isActive ? 'of-sb-open-card' : 'hover:bg-sidebar-accent/60'
      )}
    >
      <div class="flex items-center gap-2 min-w-0">
        <div class="flex-1 min-w-0">
          <Show
            when={!editing()}
            fallback={
              <input
                ref={(el) => setTimeout(() => el.focus(), 0)}
                value={editValue()}
                onInput={(e) => setEditValue(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitRename();
                  if (e.key === 'Escape') cancelRename();
                }}
                onBlur={commitRename}
                onClick={(e) => e.stopPropagation()}
                class="w-full text-xs font-medium text-sidebar-foreground bg-background border border-input rounded px-1.5 py-0.5 outline-none focus:ring-1 focus:ring-ring"
              />
            }
          >
            <div class="flex items-center gap-1 min-w-0">
              <Show
                when={isWaiting()}
                fallback={
                  <Show when={isAgentWorking(props.project.id)}>
                    <span role="status" aria-label="Agent working" class="flex items-center shrink-0">
                      <Spinner size="xs" />
                    </span>
                  </Show>
                }
              >
                <span
                  role="status"
                  aria-label="Waiting for an answer"
                  title="Waiting for an answer"
                  class="of-dot of-tone-needs-you shrink-0"
                />
              </Show>
              <span
                class={cn(
                  'block t-ui-med truncate flex-1 min-w-0',
                  isDisabled() ? 'text-sidebar-muted-foreground' : 'text-sidebar-foreground'
                )}
              >
                {title()}
              </span>
            </div>
          </Show>
          <Show when={!editing()}>
            <div class="flex items-center gap-1.5 mt-0.5 min-w-0 overflow-hidden">
              <Show when={isBlocked()}>
                <Lock class="h-3 w-3 text-sidebar-muted-foreground" aria-label={blockedLabel()} />
              </Show>
              <Show when={ownerOnlyNameOf(props.project.id)}>
                {(ownerName) => (
                  <span class="truncate text-xs text-sidebar-muted-foreground">{ownerOnlyBadge(ownerName())}</span>
                )}
              </Show>
              <Show when={props.project.status === 'disabled'}>
                <span class="text-xs text-sidebar-muted-foreground">Disabled</span>
              </Show>
              <Show when={isFailed()}>
                <span class="text-xs of-ink of-tone-failed">Failed</span>
              </Show>
              <Show when={upcomingCleanup()}>
                {(cleanup) => <CleanupCountdown cleanup={cleanup()} projectDisabled={isDisabled()} />}
              </Show>
              <Show when={budgetSign()}>
                {(sign) => (
                  <span class={cn('text-xs of-ink whitespace-nowrap', budgetTone(sign().state))} title={sign().tooltip}>
                    {sign().label}
                  </span>
                )}
              </Show>
              <EnvironmentBadges environmentIds={props.project.environmentIds} dimmed={isDisabled()} size="sm" />
              <Show when={creatorName()}>
                {(name) => <CreatorLabel name={name()} class="flex-1 text-xs text-sidebar-muted-foreground" />}
              </Show>
            </div>
          </Show>
        </div>

        <Show when={!editing()}>
          <ProjectActionsMenu
            projectId={props.project.id}
            status={props.project.status}
            workspaceId={props.project.workspaceId}
            project={props.project}
            showRename
            onRename={startRename}
            onSettings={props.onSettings}
            onDeleted={props.onDeleted}
            triggerClass={cn(
              'inline-flex items-center justify-center rounded-md w-6 h-6 shrink-0 text-sidebar-muted-foreground transition-colors',
              'opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100',
              'hover:text-sidebar-foreground hover:bg-sidebar-accent',
              props.isActive && 'opacity-100'
            )}
            onTriggerClick={(e) => e.stopPropagation()}
          />
        </Show>
      </div>
    </div>
  );
}

function CleanupCountdown(props: { cleanup: ScheduledCleanup; projectDisabled: boolean }) {
  const label = () =>
    isDue(props.cleanup.at)
      ? props.cleanup.step.soon
      : `${props.cleanup.step.upcoming} ${formatRelative(props.cleanup.at)}`;
  return (
    <span
      class={cn(
        'text-xs of-ink whitespace-nowrap',
        props.cleanup.step.destructive ? 'of-tone-failed' : 'of-tone-needs-you'
      )}
      title={`${capitalized(props.cleanup.step.done)} on ${formatMoment(props.cleanup.at)} unless ${props.projectDisabled ? 'someone enables it' : 'it’s used before then'}`}
    >
      {label()}
    </span>
  );
}
