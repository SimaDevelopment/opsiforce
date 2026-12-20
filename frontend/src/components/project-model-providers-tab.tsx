import { For, Show, createSignal } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import { ApiError } from '~/api/client';
import {
  PROJECT_AGENT_AFFECTED_CODE,
  useProjectModelProviders,
  useSaveProjectModelProviders,
  type BaseFormatId,
  type ProjectAgentWarning,
  type ProjectKeyType,
  type ProjectModelProvider,
  type ProjectTraffic,
} from '~/api/model-providers';
import { Button } from '~/components/ui/button';
import { ConfirmDialog } from '~/components/ui/confirm-dialog';
import { Skeleton } from '~/components/ui/skeleton';
import { OnOffSwitch, ProjectShareText } from '~/pages/model-providers/provider-widgets';
import { BASE_FORMAT_LABEL, projectTrafficOf, type SplitRow } from '~/pages/model-providers/traffic-split';

const KEY_TYPES: ProjectKeyType[] = ['chat', 'backend'];

const SIDE_LABEL: Record<ProjectKeyType, string> = { chat: 'Agent', backend: 'App' };

const SIDE_AUDIENCE: Record<ProjectKeyType, string> = { chat: 'Agents', backend: 'Apps' };

type Changes = Record<ProjectKeyType, { providers: Record<string, boolean | undefined>; newProvidersOn?: boolean }>;

const NO_CHANGES: Changes = { chat: { providers: {} }, backend: { providers: {} } };

function providerKeyOf(provider: ProjectModelProvider): string {
  return `${provider.name}\u0000${provider.baseFormat ?? ''}`;
}

function agentWarningOf(err: unknown): ProjectAgentWarning | null {
  if (!(err instanceof ApiError) || err.code !== PROJECT_AGENT_AFFECTED_CODE) return null;
  return {
    message: err.message,
    agentModel: (err.details.agentModel as ProjectAgentWarning['agentModel']) ?? null,
    dictation: err.details.dictation === true,
  };
}

export interface ProjectModelProvidersSaved {
  warnings: string[];
}

export type ProjectModelProvidersDraft = ReturnType<typeof createProjectModelProvidersDraft>;

export function createProjectModelProvidersDraft(projectId: () => string, enabled: () => boolean) {
  const query = useProjectModelProviders(projectId, enabled);
  const saveSide = useSaveProjectModelProviders();
  const [changes, setChanges] = createStore<Changes>(structuredClone(NO_CHANGES));
  const [agentWarning, setAgentWarning] = createSignal<ProjectAgentWarning | null>(null);

  const providersOf = (keyType: ProjectKeyType) => query.data?.[keyType].providers ?? [];
  const enabledOf = (keyType: ProjectKeyType, provider: ProjectModelProvider) =>
    changes[keyType].providers[providerKeyOf(provider)] ?? provider.enabled;
  const savedNewProvidersOn = (keyType: ProjectKeyType) => query.data?.[keyType].newProvidersOn ?? true;
  const newProvidersOnOf = (keyType: ProjectKeyType) => changes[keyType].newProvidersOn ?? savedNewProvidersOn(keyType);
  const sideDirty = (keyType: ProjectKeyType) =>
    newProvidersOnOf(keyType) !== savedNewProvidersOn(keyType) ||
    providersOf(keyType).some((provider) => enabledOf(keyType, provider) !== provider.enabled);
  const draftedOf = (keyType: ProjectKeyType, provider: ProjectModelProvider): SplitRow => ({
    name: provider.name,
    enabled: enabledOf(keyType, provider),
    weight: provider.weight,
    status: provider.status,
  });
  const trafficOf = (keyType: ProjectKeyType, provider: ProjectModelProvider): ProjectTraffic => {
    if (!sideDirty(keyType)) return provider;
    const formatRows = providersOf(keyType).filter((other) => other.baseFormat === provider.baseFormat);
    return projectTrafficOf(
      draftedOf(keyType, provider),
      formatRows.map((other) => draftedOf(keyType, other))
    );
  };

  return {
    loading: () => query.isLoading,
    agentWarning,
    dismissAgentWarning: () => setAgentWarning(null),
    providersOf,
    enabledOf,
    trafficOf,
    newProvidersOnOf,
    sideDirty,
    dirty: () => KEY_TYPES.some(sideDirty),
    set(keyType: ProjectKeyType, provider: ProjectModelProvider, on: boolean) {
      setChanges(keyType, 'providers', providerKeyOf(provider), on === provider.enabled ? undefined : on);
    },
    setNewProvidersOn(keyType: ProjectKeyType, on: boolean) {
      setChanges(keyType, 'newProvidersOn', on === savedNewProvidersOn(keyType) ? undefined : on);
    },
    discard() {
      setChanges(reconcile(structuredClone(NO_CHANGES)));
      setAgentWarning(null);
    },
    async save(acknowledgeAgentWarning = false): Promise<ProjectModelProvidersSaved | null> {
      const warnings: string[] = [];
      for (const keyType of KEY_TYPES.filter(sideDirty)) {
        try {
          const saved = await saveSide.mutateAsync({
            projectId: projectId(),
            keyType,
            providers: providersOf(keyType)
              .filter((provider) => enabledOf(keyType, provider) !== provider.enabled)
              .map((provider) => ({
                name: provider.name,
                baseFormat: provider.baseFormat,
                enabled: enabledOf(keyType, provider),
              })),
            newProvidersOn:
              newProvidersOnOf(keyType) === savedNewProvidersOn(keyType) ? undefined : newProvidersOnOf(keyType),
            acknowledgeAgentWarning,
          });
          if (saved.appFormatsLost.length > 0) warnings.push(appFormatsLostWarning(saved.appFormatsLost));
        } catch (err) {
          const warning = agentWarningOf(err);
          if (!warning) throw err;
          setAgentWarning(warning);
          return null;
        }
        setChanges(keyType, reconcile({ providers: {} }));
      }
      return { warnings };
    },
  };
}

function appFormatsLostWarning(formats: BaseFormatId[]): string {
  const labels = formats.map((format) => BASE_FORMAT_LABEL[format]);
  return `Saved, but this Project’s App now has no ${labels.join(' or ')} model provider on, so its ${labels.join(' and ')} models won’t work`;
}

export function ProjectModelProvidersTab(props: { draft: ProjectModelProvidersDraft; disabled: boolean }) {
  const [keyType, setKeyType] = createSignal<ProjectKeyType>('chat');
  const providers = () => props.draft.providersOf(keyType());

  return (
    <div class="space-y-3">
      <p class="text-xs text-muted-foreground text-pretty">
        Switch off a Model provider this Project’s Agent or App shouldn’t use. The rest keep the Organization’s weights,
        so each share is worked out among the providers of its Base format still on here, and a provider the
        Organization switches off is off here too.
      </p>
      <div class="flex items-center justify-between gap-2">
        <SideToggle value={keyType()} onChange={setKeyType} dirty={props.draft.sideDirty} />
        <Show when={props.draft.dirty()}>
          <Button size="sm" variant="ghost" disabled={props.disabled} onClick={() => props.draft.discard()}>
            Discard
          </Button>
        </Show>
      </div>
      <Show
        when={!props.draft.loading()}
        fallback={
          <div class="space-y-2 py-2">
            <Skeleton class="h-8 w-full" />
            <Skeleton class="h-8 w-full" />
          </div>
        }
      >
        <Show
          when={providers().length > 0}
          fallback={
            <p class="py-4 text-center text-xs text-muted-foreground">
              The Organization has no Model provider on for {SIDE_AUDIENCE[keyType()]}.
            </p>
          }
        >
          <ul class="divide-y divide-border rounded-lg border border-border">
            <For each={providers()}>
              {(provider) => (
                <li class="flex items-center justify-between gap-3 px-3 py-2">
                  <div class="flex min-w-0 flex-wrap items-baseline gap-x-2">
                    <span class="break-all font-mono text-xs font-medium" translate="no">
                      {provider.name}
                    </span>
                    <Show when={provider.baseFormat}>
                      {(format) => <span class="text-xs text-muted-foreground">{BASE_FORMAT_LABEL[format()]}</span>}
                    </Show>
                  </div>
                  <div class="flex shrink-0 items-center gap-3">
                    <ProjectShareText traffic={props.draft.trafficOf(keyType(), provider)} weight={provider.weight} />
                    <OnOffSwitch
                      checked={props.draft.enabledOf(keyType(), provider)}
                      disabled={props.disabled}
                      label={`${provider.name} on for this Project’s ${SIDE_LABEL[keyType()]}`}
                      onChange={(on) => props.draft.set(keyType(), provider, on)}
                    />
                  </div>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <label class="flex items-center gap-2 pl-1 text-xs">
          <input
            type="checkbox"
            checked={props.draft.newProvidersOnOf(keyType())}
            disabled={props.disabled}
            onChange={(e) => props.draft.setNewProvidersOn(keyType(), e.currentTarget.checked)}
            class="h-4 w-4 accent-[var(--primary)]"
          />
          Also switch on providers the Organization adds later
        </label>
      </Show>
    </div>
  );
}

function SideToggle(props: {
  value: ProjectKeyType;
  onChange: (keyType: ProjectKeyType) => void;
  dirty: (keyType: ProjectKeyType) => boolean;
}) {
  return (
    <div
      role="group"
      aria-label="Requests from"
      class="inline-flex h-9 items-center rounded-lg bg-muted p-1 text-muted-foreground"
    >
      <For each={KEY_TYPES}>
        {(keyType) => (
          <button
            type="button"
            aria-pressed={props.value === keyType}
            class="inline-flex h-7 items-center gap-1.5 rounded-md px-4 text-xs font-medium transition-[color,background-color,box-shadow] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
            onClick={() => props.onChange(keyType)}
          >
            {SIDE_LABEL[keyType]}
            <Show when={props.dirty(keyType)}>
              <span class="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
              <span class="sr-only">(unsaved changes)</span>
            </Show>
          </button>
        )}
      </For>
    </div>
  );
}

export function ProjectAgentWarningDialog(props: { draft: ProjectModelProvidersDraft; onSaveAnyway: () => void }) {
  const title = () => {
    const agentModel = props.draft.agentWarning()?.agentModel;
    return agentModel ? `This Project’s Agent will lose ${agentModel.name}` : 'Dictation will stop working';
  };
  return (
    <ConfirmDialog
      open={props.draft.agentWarning() !== null}
      onOpenChange={(open) => !open && props.draft.dismissAgentWarning()}
      title={title()}
      description={`${props.draft.agentWarning()?.message ?? ''}. Saving doesn’t change the Agent itself, and the chat’s model picker stops offering the models this Project can no longer reach.`}
      confirmLabel="Save anyway"
      variant="destructive"
      onConfirm={() => props.onSaveAnyway()}
    />
  );
}
