import { Show, createSignal, type JSX } from 'solid-js';
import { KobalteSwitch } from '~/components/ui/switch/switch';
import { SwitchControl, SwitchThumb } from '~/components/ui/switch';
import { NumberField, NumberFieldGroup, NumberFieldInput, NumberFieldLabel } from '~/components/ui/number-field';
import type {
  BudgetNotificationSetting,
  BudgetNotificationSettings,
  ProjectBudgetNotificationSettings,
} from '~/api/client';

type SettingName = keyof BudgetNotificationSettings;

interface DraftValues {
  warningEmail: boolean | null;
  warningThresholdPercent: string | null;
  outOfBudgetEmail: boolean | null;
}

export type BudgetNotificationOverrides = { [K in SettingName]: BudgetNotificationSettings[K] | null };

export type BudgetNotificationDraft = ReturnType<typeof createBudgetNotificationDraft>;

const FOLLOWING: DraftValues = { warningEmail: null, warningThresholdPercent: null, outOfBudgetEmail: null };

function validThreshold(text: string): boolean {
  return /^\d+$/.test(text.trim()) && Number(text) >= 1 && Number(text) <= 99;
}

function draftOf(settings: BudgetNotificationOverrides): DraftValues {
  return {
    warningEmail: settings.warningEmail,
    warningThresholdPercent:
      settings.warningThresholdPercent === null ? null : String(settings.warningThresholdPercent),
    outOfBudgetEmail: settings.outOfBudgetEmail,
  };
}

function ownValueOf<T>(setting: BudgetNotificationSetting<T>): T | null {
  return setting.source === 'project' ? setting.value : null;
}

function overridesOf(settings: ProjectBudgetNotificationSettings): BudgetNotificationOverrides {
  return {
    warningEmail: ownValueOf(settings.warningEmail),
    warningThresholdPercent: ownValueOf(settings.warningThresholdPercent),
    outOfBudgetEmail: ownValueOf(settings.outOfBudgetEmail),
  };
}

function platformOf(settings: ProjectBudgetNotificationSettings): BudgetNotificationSettings {
  return {
    warningEmail: settings.warningEmail.platformDefault,
    warningThresholdPercent: settings.warningThresholdPercent.platformDefault,
    outOfBudgetEmail: settings.outOfBudgetEmail.platformDefault,
  };
}

export function createBudgetNotificationDraft() {
  const [saved, setSaved] = createSignal<DraftValues>(FOLLOWING);
  const [draft, setDraft] = createSignal<DraftValues>(FOLLOWING);
  const [platform, setPlatform] = createSignal<BudgetNotificationSettings | null>(null);

  function load(values: BudgetNotificationOverrides, platformDefaults: BudgetNotificationSettings | null) {
    setPlatform(platformDefaults);
    setSaved(draftOf(values));
    setDraft(draftOf(values));
  }

  return {
    draft,
    platform,
    set: <K extends keyof DraftValues>(name: K, value: DraftValues[K]) =>
      setDraft((current) => ({ ...current, [name]: value })),
    dirty: () => JSON.stringify(draft()) !== JSON.stringify(saved()),
    invalid: () => {
      const threshold = draft().warningThresholdPercent;
      return threshold !== null && !validThreshold(threshold);
    },
    loadPlatform: (values: BudgetNotificationSettings) => load(values, null),
    loadProject: (settings: ProjectBudgetNotificationSettings) => load(overridesOf(settings), platformOf(settings)),
    toOverrides: (): BudgetNotificationOverrides => {
      const { warningEmail, warningThresholdPercent, outOfBudgetEmail } = draft();
      return {
        warningEmail,
        warningThresholdPercent: warningThresholdPercent === null ? null : Number(warningThresholdPercent),
        outOfBudgetEmail,
      };
    },
  };
}

function formatPlatformValue(name: SettingName, platform: BudgetNotificationSettings): string {
  const value = platform[name];
  if (typeof value === 'number') return `${value}%`;
  return value ? 'on' : 'off';
}

type EmailSettingName = 'warningEmail' | 'outOfBudgetEmail';

interface SettingProps {
  draft: BudgetNotificationDraft;
  disabled?: boolean;
}

function SettingCard(props: { children: JSX.Element }) {
  return <div class="rounded-lg border border-[var(--border-subtle)] p-3 space-y-2">{props.children}</div>;
}

function SettingFooter(props: SettingProps & { name: SettingName }) {
  return (
    <Show when={props.draft.platform()}>
      {(defaults) => (
        <p class="text-xs t-sub">
          <Show when={props.draft.draft()[props.name] !== null} fallback="Platform default">
            Changed for this Project ·{' '}
            <button
              type="button"
              class="text-[var(--ink-default)] underline underline-offset-2 disabled:opacity-50"
              disabled={props.disabled}
              onClick={() => props.draft.set(props.name, null)}
            >
              Use the platform default ({formatPlatformValue(props.name, defaults())})
            </button>
          </Show>
        </p>
      )}
    </Show>
  );
}

function EmailSwitch(props: SettingProps & { name: EmailSettingName; label: string; description: string }) {
  const checked = () => props.draft.draft()[props.name] ?? props.draft.platform()?.[props.name] ?? false;
  return (
    <>
      <KobalteSwitch
        checked={checked()}
        disabled={props.disabled}
        onChange={(on) => props.draft.set(props.name, on)}
        class="flex items-start justify-between gap-3"
      >
        <div class="min-w-0 space-y-0.5">
          <KobalteSwitch.Label class="block text-xs font-medium text-[var(--ink-default)]">
            {props.label}
          </KobalteSwitch.Label>
          <KobalteSwitch.Description class="block text-xs t-sub text-pretty">
            {props.description}
          </KobalteSwitch.Description>
        </div>
        <SwitchControl class="mt-0.5">
          <SwitchThumb />
        </SwitchControl>
      </KobalteSwitch>
      <SettingFooter draft={props.draft} disabled={props.disabled} name={props.name} />
    </>
  );
}

function ThresholdField(props: SettingProps) {
  const shown = () =>
    props.draft.draft().warningThresholdPercent ?? String(props.draft.platform()?.warningThresholdPercent ?? '');
  return (
    <>
      <NumberField
        class="gap-1.5"
        minValue={1}
        maxValue={99}
        step={1}
        formatOptions={{ useGrouping: false, maximumFractionDigits: 0 }}
        value={shown()}
        onChange={(value) => {
          if (value !== shown()) props.draft.set('warningThresholdPercent', value);
        }}
        validationState={props.draft.invalid() ? 'invalid' : 'valid'}
        disabled={props.disabled}
      >
        <NumberFieldLabel class="text-xs font-medium text-[var(--ink-default)]">Warning threshold</NumberFieldLabel>
        <div class="flex items-center gap-2">
          <NumberFieldGroup class="w-20">
            <NumberFieldInput
              name="warningThresholdPercent"
              autocomplete="off"
              inputMode="numeric"
              class="pr-2.5 aria-[invalid=true]:border-[var(--job-failed)]"
            />
          </NumberFieldGroup>
          <span class="text-xs t-sub">% of each Budget</span>
        </div>
      </NumberField>
      <p class="text-xs t-sub text-pretty">
        The sidebar and the banner above the chat turn amber at this point, whether or not the warning email is on.
      </p>
      <SettingFooter draft={props.draft} disabled={props.disabled} name="warningThresholdPercent" />
    </>
  );
}

export function BudgetNotificationFields(props: {
  draft: BudgetNotificationDraft;
  author: 'the Project’s author' | 'each Project’s author';
  disabled?: boolean;
}) {
  return (
    <div class="space-y-3">
      <SettingCard>
        <ThresholdField draft={props.draft} disabled={props.disabled} />
        <div class="border-t border-[var(--border-subtle)] pt-3 space-y-2">
          <EmailSwitch
            draft={props.draft}
            disabled={props.disabled}
            name="warningEmail"
            label="Warning email"
            description={`Email ${props.author} when a Budget reaches this threshold.`}
          />
        </div>
      </SettingCard>
      <SettingCard>
        <EmailSwitch
          draft={props.draft}
          disabled={props.disabled}
          name="outOfBudgetEmail"
          label="Out-of-budget email"
          description={`Email ${props.author} when a Budget runs out.`}
        />
      </SettingCard>
    </div>
  );
}
