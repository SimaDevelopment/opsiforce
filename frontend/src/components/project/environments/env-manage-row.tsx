import { Show } from 'solid-js';
import {
  Archive,
  ArchiveRestore,
  Calendar,
  Check,
  EllipsisVertical,
  Globe,
  KeyRound,
  Rocket,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from '~/components/icons';
import { cn } from '~/lib/cn';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu';
import { Button } from '~/components/ui/button';
import { EnvStatusDot } from './env-status-dot';
import { EnvAppLinkButtons } from './env-app-link-buttons';
import type { ProjectEnvironment } from '~/api/environments';
import type { PublishBackup } from '~/api/publish';
import { formatBackupMoment } from './publish-backup-label';

export interface EnvManageRowProps {
  environment: ProjectEnvironment;
  active: boolean;
  onSelect: () => void;
  hasApp: boolean;
  canManageAuth: boolean;
  canRestart: boolean;
  canDelete: boolean;
  canPublish: boolean;
  canManageVariables: boolean;
  canSchedules: boolean;
  canEditAppDetails: boolean;
  customDomainsOffered: boolean;
  restarting: boolean;
  backup: PublishBackup | null;
  onAuth: () => void;
  onSchedules: () => void;
  onRestart: () => void;
  onRotateGatewayKey: () => void;
  onDelete: () => void;
  onPublish: () => void;
  onVariables: () => void;
  onEditUrl: () => void;
  onDomains: () => void;
  onRestoreBackup: () => void;
  onDeleteBackup: () => void;
}

export function EnvManageRow(props: EnvManageRowProps) {
  const env = () => props.environment;
  const isDevelopment = () => env().isDefault;
  const canDeleteEnv = () => props.canDelete && !isDevelopment();
  const canRestartEnv = () => props.canRestart && env().status !== 'disabled';
  const showPublish = () => props.canPublish && !isDevelopment() && props.hasApp;
  const canEditUrl = () => props.canEditAppDetails && env().hasApp;
  const showDomains = () => props.customDomainsOffered && env().hasApp && env().publicUrl !== null;

  const publishLabel = () => (env().deployedCommitSha !== null ? 'Publish update' : 'Publish');

  const manageableBackup = () => (props.canPublish ? props.backup : null);

  const appRunning = () => (isDevelopment() ? props.hasApp : env().deployedCommitSha !== null);

  return (
    <div
      class={cn(
        'col-span-full grid cursor-pointer grid-cols-subgrid items-center rounded-md border border-transparent px-2.5 py-2 transition-colors hover:bg-accent/50',
        props.active && 'bg-accent/40'
      )}
      role="button"
      tabIndex={0}
      onClick={() => props.onSelect()}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') props.onSelect();
      }}
    >
      <span class="flex min-w-0 items-center gap-1.5">
        <Check class={cn('h-3.5 w-3.5 shrink-0 text-primary', !props.active && 'invisible')} />
        <span class="min-w-0 break-words text-xs font-semibold text-foreground" title={env().name}>
          {env().name}
        </span>
      </span>
      <span class="contents" onClick={(e) => e.stopPropagation()}>
        <Show when={env().publicUrl} fallback={<span />}>
          {(publicUrl) => (
            <EnvAppLinkButtons
              appUrl={publicUrl()}
              enabled={appRunning()}
              disabledReason={
                isDevelopment() ? 'No app is running here yet' : 'Publish first — no app is running here yet'
              }
              onEditUrl={canEditUrl() ? () => props.onEditUrl() : undefined}
            />
          )}
        </Show>
      </span>
      <div class="flex flex-col gap-0.5">
        <span class="flex min-w-0 items-center gap-2">
          <EnvStatusDot status={env().status} withLabel />
        </span>
        <Show when={props.backup}>
          {(backup) => (
            <span class="whitespace-nowrap text-[0.6875rem] text-muted-foreground">
              Backup from {formatBackupMoment(backup())}
            </span>
          )}
        </Show>
      </div>
      <div class="flex shrink-0 items-center gap-1.5 justify-self-end" onClick={(e) => e.stopPropagation()}>
        <Show when={showPublish()}>
          <Button
            size="sm"
            variant="outline"
            class="h-7 px-2.5"
            aria-label={publishLabel()}
            onClick={() => props.onPublish()}
          >
            <Rocket class="h-3.5 w-3.5" />
            <span class="max-sm:hidden">{publishLabel()}</span>
          </Button>
        </Show>
        <DropdownMenu>
          <DropdownMenuTrigger
            class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
            disabled={props.restarting}
            aria-label="Environment actions"
          >
            <EllipsisVertical class="h-4 w-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <Show when={props.canManageAuth}>
              <DropdownMenuItem onSelect={() => props.onAuth()}>
                <ShieldCheck class="h-3.5 w-3.5 text-muted-foreground" />
                Auth
              </DropdownMenuItem>
            </Show>
            <Show when={showDomains()}>
              <DropdownMenuItem onSelect={() => props.onDomains()}>
                <Globe class="h-3.5 w-3.5 text-muted-foreground" />
                Domains
              </DropdownMenuItem>
            </Show>
            <Show when={props.canManageVariables}>
              <DropdownMenuItem onSelect={() => props.onVariables()}>
                <SlidersHorizontal class="h-3.5 w-3.5 text-muted-foreground" />
                Environment variables
              </DropdownMenuItem>
            </Show>
            <Show when={props.canSchedules}>
              <DropdownMenuItem onSelect={() => props.onSchedules()}>
                <Calendar class="h-3.5 w-3.5 text-muted-foreground" />
                Schedules
              </DropdownMenuItem>
            </Show>
            <Show when={canRestartEnv()}>
              <DropdownMenuItem onSelect={() => props.onRestart()}>
                <RotateCcw class="h-3.5 w-3.5 text-muted-foreground" />
                Restart
              </DropdownMenuItem>
            </Show>
            <DropdownMenuItem onSelect={() => props.onRotateGatewayKey()}>
              <KeyRound class="h-3.5 w-3.5 text-muted-foreground" />
              Rotate Gateway Key
            </DropdownMenuItem>
            <Show when={manageableBackup()}>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => props.onRestoreBackup()}>
                <ArchiveRestore class="h-3.5 w-3.5 text-muted-foreground" />
                Restore backup
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => props.onDeleteBackup()}>
                <Archive class="h-3.5 w-3.5 text-muted-foreground" />
                Delete backup
              </DropdownMenuItem>
            </Show>
            <Show when={canDeleteEnv()}>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                class="text-destructive data-[highlighted]:text-destructive"
                onSelect={() => props.onDelete()}
              >
                <Trash2 class="h-3.5 w-3.5 text-destructive" />
                Delete
              </DropdownMenuItem>
            </Show>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
