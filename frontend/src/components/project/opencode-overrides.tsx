import { createEffect, createMemo, on, onMount, untrack } from 'solid-js';
import { timelinePresets, type TimelineDetail } from '@opencode/session-ui/timeline/detail';
import { useTheme } from '@opencode/ui/theme/context';
import { useSettings } from '@opencode/app/settings/model';
import { useGlobal } from '@opencode/app/runtime/server/runtime';
import { useCommand } from '@opencode/app/shell/commands/command';
import { ServerConnection } from '@opencode/app';
import { BASE_FORMAT_IDS } from '~/api/model-providers';
import { useAppearance } from '~/lib/appearance';
import { shellChatTheme } from './opencode-shell-theme';

const detailedPreset = timelinePresets.find((preset) => preset.id === 'detailed');
if (!detailedPreset) throw new Error('opencode timeline presets no longer include "detailed"');
const activityTimeline: TimelineDetail = {
  ...detailedPreset.value,
  shell: { placement: 'separate', details: 'collapsed' },
  edit: { placement: 'separate', details: 'collapsed' },
  thinking: { placement: 'separate', details: 'expanded' },
};

// opencode keeps a stored theme id only if it knows that id when it starts,
// and a theme registered afterwards is not yet known, so it would be reset to
// the default on every mount and stored again after it. Registering the shell
// theme under the default id makes it the theme opencode starts with: nothing
// is stored, and other tabs see no change.
export const OPENCODE_DEFAULT_THEME_ID = 'oc-2';

type ModelKey = { providerID: string; modelID: string };
type Visibility = 'show' | 'hide';

type ReachableModels = ReadonlySet<string> | undefined;

const ROUTED_PROVIDERS: ReadonlySet<string> = new Set(BASE_FORMAT_IDS);

const visibilityKey = (model: ModelKey) => `${model.providerID}:${model.modelID}`;

const desiredVisibility = (model: ModelKey, reachable: ReachableModels): Visibility =>
  reachable && ROUTED_PROVIDERS.has(model.providerID) && !reachable.has(`${model.providerID}/${model.modelID}`)
    ? 'hide'
    : 'show';

const pinnedEntry = (model: ModelKey, reachable: ReachableModels) => ({
  ...model,
  visibility: desiredVisibility(model, reachable),
});

function pinModelVisibilityToCatalog(server: ServerConnection.Any, reachableModels: () => ReachableModels) {
  const global = useGlobal();
  const key = ServerConnection.key(server);

  createEffect(() => {
    const ctx = global.serverCtx(key);
    if (!ctx) return;
    const location = ctx.data.location.default();
    const served = location ? ctx.data.location.model.list(location) : undefined;
    if (!served) return;
    const reachable = reachableModels();
    const current = new Map(global.models.store.user.map((entry) => [visibilityKey(entry), entry.visibility]));
    const changes = served
      .filter((model) => model.status !== 'deprecated')
      .map((model) => pinnedEntry({ providerID: model.providerID, modelID: model.id }, reachable))
      .filter((model) => current.get(visibilityKey(model)) !== model.visibility);
    if (changes.length === 0) return;
    const changed = new Set(changes.map(visibilityKey));
    global.models.set('user', (user) => [...user.filter((entry) => !changed.has(visibilityKey(entry))), ...changes]);
  });
}

const PROVIDER_METRICS_TOGGLE = 'debug.toggle';
const PROVIDER_METRICS_STORE = 'opencode.global.dat:plugin.debug.bar';

function providerMetricsStoredVisible() {
  try {
    return JSON.parse(localStorage.getItem(PROVIDER_METRICS_STORE) ?? '{}')?.visible === true;
  } catch {
    return false;
  }
}

function showProviderMetrics() {
  const command = useCommand();
  const registered = createMemo(() => command.options.some((option) => option.id === PROVIDER_METRICS_TOGGLE));
  let shown = false;

  createEffect(() => {
    if (shown || !registered()) return;
    shown = true;
    if (providerMetricsStoredVisible()) return;
    void command.trigger(PROVIDER_METRICS_TOGGLE);
  });
}

function openWorkspaceAsProject(server: ServerConnection.Any) {
  const global = useGlobal();
  const key = ServerConnection.key(server);
  const ctx = createMemo(() => global.serverCtx(key));

  createEffect(on(ctx, (current) => void current?.data.location.syncInfo().catch(() => undefined)));
  createEffect(() => {
    const current = ctx();
    const workspace = current?.data.location.default()?.directory;
    if (!workspace) return;
    if (current.projects.forDirectory(workspace)) current.projects.touch(workspace);
    else void current.projects.add(workspace);
  });
}

function silenceTips() {
  useGlobal().notifications.tip = () => undefined;
}

export function OpencodeOverrides(props: { server: ServerConnection.Any; reachableModels: () => ReachableModels }) {
  const theme = useTheme();
  const settings = useSettings();

  const appearance = useAppearance();

  onMount(() => {
    if (theme.themeId() !== OPENCODE_DEFAULT_THEME_ID) theme.setTheme(OPENCODE_DEFAULT_THEME_ID);
    settings.appearance.setTabLayout('horizontal');
    settings.general.setMobileTitlebarPosition('top');
    settings.general.setShowCustomAgents(true);
    settings.general.setTimelineDetail(activityTimeline);
    // opencode's capture-phase listener would swallow these before the shell
    // sees them: Cmd/Ctrl K opens the shell palette, Cmd/Ctrl B its sidebar.
    settings.keybinds.set('command.palette', 'none');
    settings.keybinds.set('home.toggle', 'none');
  });

  // The chat renders from opencode's own theme system. Re-registering the
  // theme is what reapplies it, so a seed change reaches the chat too; the
  // live tokens inside it follow Contrast on their own.
  createEffect(() =>
    theme.registerTheme(shellChatTheme(OPENCODE_DEFAULT_THEME_ID, appearance.scheme(), appearance.seedTokens()))
  );

  // The shell's `system` is already resolved by `appearance.scheme()`, so the
  // chat and the shell can never disagree on light or dark.
  createEffect(() => theme.setColorScheme(appearance.scheme()));

  pinModelVisibilityToCatalog(
    untrack(() => props.server),
    () => props.reachableModels()
  );
  openWorkspaceAsProject(untrack(() => props.server));
  showProviderMetrics();
  silenceTips();

  return null;
}
