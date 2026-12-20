import { Match, Show, Switch, createSignal, onCleanup } from 'solid-js';
import { useWorkspace } from '~/api/workspaces';
import type { Project, Workspace } from '~/api/client';
import { ArrowRightLeft, Boxes, Check, ChevronDown, Globe, Link2, Lock } from '~/components/icons';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '~/components/ui/dropdown-menu';
import {
  ProjectMoveConfirm,
  ProjectMoveTargets,
  useProjectMove,
  type ProjectMove,
} from '~/components/project/project-move';
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover';
import { Skeleton } from '~/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip';
import { copyProjectLink, useProjectLinkAudience } from '~/lib/project-link';

const SHARE_LABEL = 'Share project link';
const COPIED_FOR_MS = 2000;

export interface ProjectLinkSharePopoverProps {
  projectId: string;
  workspaceId: string | null;
  project?: Project;
  activeEnvironmentId: string;
}

export function ProjectLinkSharePopover(props: ProjectLinkSharePopoverProps) {
  const workspace = useWorkspace(() => props.workspaceId);
  const audience = useProjectLinkAudience(workspace);
  let copyButton: HTMLButtonElement | undefined;
  const move = useProjectMove(props, { onSettled: () => copyButton?.focus() });
  const canOfferMove = () => workspace()?.type === 'private' && move.available();
  const [copied, setCopied] = createSignal(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(copiedTimer));

  const copyLink = async () => {
    if (!(await copyProjectLink(props.projectId, props.activeEnvironmentId))) return;
    clearTimeout(copiedTimer);
    setCopied(true);
    copiedTimer = setTimeout(() => setCopied(false), COPIED_FOR_MS);
  };

  return (
    <Popover placement="bottom-end">
      <Tooltip>
        <TooltipTrigger as={PopoverTrigger} class="of-btn of-btn-icon of-btn-ghost fr" aria-label={SHARE_LABEL}>
          <Link2 class="w-4 h-4" aria-hidden="true" />
        </TooltipTrigger>
        <TooltipContent>{SHARE_LABEL}</TooltipContent>
      </Tooltip>
      <PopoverContent
        aria-label={SHARE_LABEL}
        class="flex flex-col gap-3 p-3"
        onOpenAutoFocus={(event: Event) => {
          event.preventDefault();
          copyButton?.focus();
        }}
      >
        <Show when={audience()} fallback={<Skeleton class="h-5 w-full" />}>
          {(text) => (
            <div class="flex items-start gap-2.5">
              <ProjectLinkWorkspaceIcon workspace={workspace() ?? null} />
              <p class="t-body t-strong min-w-0">{text()}</p>
            </div>
          )}
        </Show>
        <Show when={canOfferMove()}>
          <ProjectLinkMoveMenu move={move} />
        </Show>
        <button
          ref={(el) => (copyButton = el)}
          type="button"
          class="of-btn of-btn-primary fr w-full"
          onClick={() => void copyLink()}
        >
          <Show when={copied()} fallback={<Link2 class="w-4 h-4" aria-hidden="true" />}>
            <Check class="w-4 h-4" aria-hidden="true" />
          </Show>
          <span aria-live="polite">{copied() ? 'Copied!' : 'Copy project link'}</span>
        </button>
        <ProjectMoveConfirm move={move} />
      </PopoverContent>
    </Popover>
  );
}

function ProjectLinkMoveMenu(props: { move: ProjectMove }) {
  return (
    <DropdownMenu placement="bottom-start" sameWidth>
      <DropdownMenuTrigger class="of-btn of-btn-outline fr w-full">
        <ArrowRightLeft class="w-4 h-4" aria-hidden="true" />
        Move
        <ChevronDown class="ml-auto w-4 h-4" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <ProjectMoveTargets move={props.move} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ProjectLinkWorkspaceIcon(props: { workspace: Workspace | null }) {
  const iconClass = 'mt-0.5 w-4 h-4 shrink-0';

  return (
    <Switch fallback={<Boxes class={`${iconClass} t-sub`} aria-hidden="true" />}>
      <Match when={props.workspace === null}>
        <Globe class={`${iconClass} t-sub`} aria-hidden="true" />
      </Match>
      <Match when={props.workspace?.type === 'private'}>
        <Lock class={`${iconClass} of-ink of-tone-needs-you`} aria-hidden="true" />
      </Match>
    </Switch>
  );
}
