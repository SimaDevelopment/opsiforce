import { For, Show, createEffect, createMemo, createSignal, onMount, type JSX } from 'solid-js';
import { useQueryClient } from '@tanstack/solid-query';
import { createAppQuery } from '~/lib/create-app-query';
import { toast } from '~/lib/toast';
import { api, type TimeoutDefaults, type BudgetDefaults, type BudgetNotificationSettings } from '~/api/client';
import { usePermissions } from '~/api/permissions';
import {
  AppWindow,
  Archive,
  Building2,
  Clock,
  CircleDollarSign,
  Gauge,
  Mail,
  SlidersHorizontal,
} from '~/components/icons';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '~/components/ui/tabs';
import { Button } from '~/components/ui/button';
import {
  NumberField,
  NumberFieldDecrementTrigger,
  NumberFieldGroup,
  NumberFieldIncrementTrigger,
  NumberFieldInput,
} from '~/components/ui/number-field';
import {
  METER_NAMES,
  usePlatformMeterSettings,
  useUpdatePlatformMeterSettings,
  type PlatformMeterSettings,
} from '~/api/meters';
import { SettingsSection } from '~/components/settings/settings-section';
import { TimeoutRow } from '~/components/ui/timeout-row';
import { BudgetRow } from '~/components/ui/budget-row';
import { InactivityCleanupFields, createInactivityCleanupDraft } from '~/components/inactivity-cleanup-fields';
import { BudgetNotificationFields, createBudgetNotificationDraft } from '~/components/budget-notification-fields';
import { MIN_IDLE_TIMEOUT_LABEL, MIN_IDLE_TIMEOUT_MS, msToUnit, unitToMs } from '~/lib/duration-units';

type Scope = 'global' | 'tenant';

type Section = 'timeouts' | 'cleanup' | 'budgets' | 'notifications' | 'allowances';

const SECTIONS: readonly { value: Section; label: string; icon: typeof Clock }[] = [
  { value: 'timeouts', label: 'Timeouts', icon: Clock },
  { value: 'cleanup', label: 'Inactivity cleanup', icon: Archive },
  { value: 'budgets', label: 'Budgets', icon: CircleDollarSign },
  { value: 'notifications', label: 'Budget notifications', icon: Mail },
  { value: 'allowances', label: 'Allowances', icon: Gauge },
];

const PLATFORM_ONLY_SECTIONS: ReadonlySet<Section> = new Set(['notifications', 'allowances']);

export function DefaultsPage() {
  const { hasPermission } = usePermissions();
  const canPlatform = () => hasPermission('can_manage_platform_defaults');
  const canTenant = () => hasPermission('can_manage_tenant_defaults');
  const defaultScope = createMemo<Scope>(() => (canPlatform() ? 'global' : 'tenant'));
  const [scope, setScope] = createSignal<Scope>(defaultScope());
  const [section, setSection] = createSignal<Section>('timeouts');

  const scopeDescription = () =>
    scope() === 'global'
      ? 'These seed every new organization created on the platform. Existing organizations keep their own values, except for Allowances, which apply to every organization right away.'
      : 'These seed every new project (and its LLM keys) in this organization. Existing projects keep their own values.';

  return (
    <SettingsSection
      icon={SlidersHorizontal}
      title="Defaults"
      description="The starting timeouts and budgets new organizations and projects are created with, and the Allowances every organization follows."
    >
      <Tabs value={scope()} onChange={(v) => setScope(v as Scope)}>
        <TabsList>
          <Show when={canPlatform()}>
            <TabsTrigger value="global" class="inline-flex items-center gap-1.5">
              <Building2 class="h-3.5 w-3.5" />
              New organizations
            </TabsTrigger>
          </Show>
          <Show when={canTenant()}>
            <TabsTrigger value="tenant" class="inline-flex items-center gap-1.5">
              <AppWindow class="h-3.5 w-3.5" />
              New projects
            </TabsTrigger>
          </Show>
        </TabsList>
        <p class="mt-3 text-xs text-muted-foreground">{scopeDescription()}</p>
        <Show when={canPlatform()}>
          <TabsContent value="global">
            <DefaultsForm scope="global" section={section()} onSectionChange={setSection} />
          </TabsContent>
        </Show>
        <Show when={canTenant()}>
          <TabsContent value="tenant">
            <DefaultsForm scope="tenant" section={section()} onSectionChange={setSection} />
          </TabsContent>
        </Show>
      </Tabs>
    </SettingsSection>
  );
}

function DefaultsForm(props: { scope: Scope; section: Section; onSectionChange: (section: Section) => void }) {
  const qc = useQueryClient();
  const base = () => `/defaults/${props.scope}`;
  const keyPrefix = () => ['defaults', props.scope] as const;

  const timeouts = createAppQuery(() => ({
    queryKey: [...keyPrefix(), 'timeouts'],
    queryFn: () => api.get<TimeoutDefaults>(`${base()}/timeouts`),
  }));
  const budgets = createAppQuery(() => ({
    queryKey: [...keyPrefix(), 'budgets'],
    queryFn: () => api.get<BudgetDefaults>(`${base()}/budgets`),
  }));

  async function invalidate() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: [...keyPrefix(), 'timeouts'] }),
      qc.invalidateQueries({ queryKey: [...keyPrefix(), 'budgets'] }),
    ]);
  }

  const sections = () =>
    SECTIONS.filter((section) => props.scope === 'global' || !PLATFORM_ONLY_SECTIONS.has(section.value));
  const shownSection = () =>
    sections().some((section) => section.value === props.section) ? props.section : sections()[0].value;

  return (
    <Tabs value={shownSection()} onChange={(value) => props.onSectionChange(value as Section)} class="mt-4">
      <TabsList class="w-auto">
        <For each={sections()}>
          {(section) => (
            <TabsTrigger value={section.value} class="inline-flex items-center gap-1.5">
              <section.icon class="h-3.5 w-3.5" />
              {section.label}
            </TabsTrigger>
          )}
        </For>
      </TabsList>
      <TabsContent value="timeouts">
        <Show when={timeouts.data}>
          {(data) => <TimeoutsSection base={base()} data={data()} onSaved={invalidate} />}
        </Show>
      </TabsContent>
      <TabsContent value="cleanup">
        <Show when={timeouts.data}>
          {(data) => <InactivityCleanupSection scope={props.scope} base={base()} data={data()} onSaved={invalidate} />}
        </Show>
      </TabsContent>
      <TabsContent value="budgets">
        <Show when={budgets.data}>{(data) => <BudgetsSection base={base()} data={data()} onSaved={invalidate} />}</Show>
      </TabsContent>
      <Show when={props.scope === 'global'}>
        <TabsContent value="notifications">
          <BudgetNotificationsSection />
        </TabsContent>
        <TabsContent value="allowances">
          <AllowancesSection />
        </TabsContent>
      </Show>
    </Tabs>
  );
}

function TimeoutsSection(props: { base: string; data: TimeoutDefaults; onSaved: () => Promise<void> }) {
  const agentInit = msToUnit(props.data.defaultTimeoutIdle);
  const appInit = msToUnit(props.data.defaultAppTimeoutIdle);
  const [agentValue, setAgentValue] = createSignal(agentInit.value);
  const [agentUnit, setAgentUnit] = createSignal(agentInit.unit);
  const [appValue, setAppValue] = createSignal(appInit.value);
  const [appUnit, setAppUnit] = createSignal(appInit.unit);
  const [dirty, setDirty] = createSignal(false);
  const [saving, setSaving] = createSignal(false);

  async function save() {
    const defaultTimeoutIdle = unitToMs(agentValue(), agentUnit(), props.data.defaultTimeoutIdle);
    const defaultAppTimeoutIdle = unitToMs(appValue(), appUnit(), props.data.defaultAppTimeoutIdle);
    if (defaultTimeoutIdle < MIN_IDLE_TIMEOUT_MS || defaultAppTimeoutIdle < MIN_IDLE_TIMEOUT_MS) {
      toast.error(`Idle timeouts must be at least ${MIN_IDLE_TIMEOUT_LABEL}`);
      return;
    }

    setSaving(true);
    try {
      await api.patch(`${props.base}/timeouts`, { defaultTimeoutIdle, defaultAppTimeoutIdle });
      await props.onSaved();
      setDirty(false);
      toast.success('Timeouts updated');
    } catch {
      toast.error('Failed to save timeouts');
    } finally {
      setSaving(false);
    }
  }

  return (
    <SectionCard
      icon={<Clock class="w-4 h-4 text-muted-foreground" />}
      title="Timeouts"
      saving={saving()}
      dirty={dirty()}
      onSave={save}
    >
      <TimeoutRow
        label="Agent Idle Timeout"
        description={`Minimum ${MIN_IDLE_TIMEOUT_LABEL}.`}
        placeholder="30"
        value={agentValue()}
        unit={agentUnit()}
        onValueChange={(v) => {
          setAgentValue(v);
          setDirty(true);
        }}
        onUnitChange={(v) => {
          setAgentUnit(v);
          setDirty(true);
        }}
      />
      <TimeoutRow
        label="App Idle Timeout"
        description={`Minimum ${MIN_IDLE_TIMEOUT_LABEL}.`}
        placeholder="7"
        value={appValue()}
        unit={appUnit()}
        onValueChange={(v) => {
          setAppValue(v);
          setDirty(true);
        }}
        onUnitChange={(v) => {
          setAppUnit(v);
          setDirty(true);
        }}
      />
    </SectionCard>
  );
}

function InactivityCleanupSection(props: {
  scope: Scope;
  base: string;
  data: TimeoutDefaults;
  onSaved: () => Promise<void>;
}) {
  const draft = createInactivityCleanupDraft();
  const [saving, setSaving] = createSignal(false);
  onMount(() =>
    draft.reset({
      disableAfter: props.data.defaultDisableAfter,
      deleteAfter: props.data.defaultDeleteAfter,
    })
  );

  async function save() {
    if (draft.invalid()) return;
    const { disableAfter, deleteAfter } = draft.toCleanup();
    setSaving(true);
    try {
      const saved = await api.patch<TimeoutDefaults>(`${props.base}/timeouts`, {
        defaultDisableAfter: disableAfter,
        defaultDeleteAfter: deleteAfter,
      });
      draft.reset({ disableAfter: saved.defaultDisableAfter, deleteAfter: saved.defaultDeleteAfter });
      await props.onSaved();
      toast.success('Inactivity cleanup updated');
    } catch {
      toast.error('Failed to save inactivity cleanup');
    } finally {
      setSaving(false);
    }
  }

  return (
    <SectionCard
      icon={<Archive class="w-4 h-4 text-muted-foreground" />}
      title="Inactivity cleanup"
      saving={saving()}
      dirty={draft.dirty() && !draft.invalid()}
      onSave={save}
    >
      <p class="text-xs text-muted-foreground text-pretty">
        {props.scope === 'global'
          ? 'New organizations start with these rules for their Projects.'
          : 'New Projects get these rules unless their Agent sets its own in Agent Settings.'}
      </p>
      <InactivityCleanupFields draft={draft} disabled={saving()} />
    </SectionCard>
  );
}

function BudgetsSection(props: { base: string; data: BudgetDefaults; onSaved: () => Promise<void> }) {
  const [tenantBudget, setTenantBudget] = createSignal(String(props.data.defaultTenantBudget));
  const [tenantDuration, setTenantDuration] = createSignal(props.data.defaultTenantBudgetDuration);
  const [projectBudget, setProjectBudget] = createSignal(String(props.data.defaultProjectBudget));
  const [projectDuration, setProjectDuration] = createSignal(props.data.defaultProjectBudgetDuration);
  const [chatBudget, setChatBudget] = createSignal(String(props.data.defaultChatBudget));
  const [chatDuration, setChatDuration] = createSignal(props.data.defaultChatBudgetDuration);
  const [backendBudget, setBackendBudget] = createSignal(String(props.data.defaultBackendBudget));
  const [backendDuration, setBackendDuration] = createSignal(props.data.defaultBackendBudgetDuration);
  const [dirty, setDirty] = createSignal(false);
  const [saving, setSaving] = createSignal(false);

  async function save() {
    setSaving(true);
    try {
      await api.patch(`${props.base}/budgets`, {
        defaultTenantBudget: parseFloat(tenantBudget()) || 0,
        defaultTenantBudgetDuration: tenantDuration(),
        defaultProjectBudget: parseFloat(projectBudget()) || 0,
        defaultProjectBudgetDuration: projectDuration(),
        defaultChatBudget: parseFloat(chatBudget()) || 0,
        defaultChatBudgetDuration: chatDuration(),
        defaultBackendBudget: parseFloat(backendBudget()) || 0,
        defaultBackendBudgetDuration: backendDuration(),
      });
      await props.onSaved();
      setDirty(false);
      toast.success('Budgets updated');
    } catch {
      toast.error('Failed to save budgets');
    } finally {
      setSaving(false);
    }
  }

  return (
    <SectionCard
      icon={<CircleDollarSign class="w-4 h-4 text-muted-foreground" />}
      title="Budgets"
      saving={saving()}
      dirty={dirty()}
      onSave={save}
    >
      <BudgetRow
        label="Organization"
        draftBudget={tenantBudget()}
        draftDuration={tenantDuration()}
        onBudgetChange={(v) => {
          setTenantBudget(v);
          setDirty(true);
        }}
        onDurationChange={(v) => {
          setTenantDuration(v);
          setDirty(true);
        }}
      />
      <BudgetRow
        label="Project"
        draftBudget={projectBudget()}
        draftDuration={projectDuration()}
        onBudgetChange={(v) => {
          setProjectBudget(v);
          setDirty(true);
        }}
        onDurationChange={(v) => {
          setProjectDuration(v);
          setDirty(true);
        }}
      />
      <BudgetRow
        label="Agent (Chat) Key"
        draftBudget={chatBudget()}
        draftDuration={chatDuration()}
        onBudgetChange={(v) => {
          setChatBudget(v);
          setDirty(true);
        }}
        onDurationChange={(v) => {
          setChatDuration(v);
          setDirty(true);
        }}
      />
      <BudgetRow
        label="App Backend Key"
        draftBudget={backendBudget()}
        draftDuration={backendDuration()}
        onBudgetChange={(v) => {
          setBackendBudget(v);
          setDirty(true);
        }}
        onDurationChange={(v) => {
          setBackendDuration(v);
          setDirty(true);
        }}
      />
    </SectionCard>
  );
}

function BudgetNotificationsSection() {
  const qc = useQueryClient();
  const queryKey = ['defaults', 'global', 'budget-notifications'];
  const draft = createBudgetNotificationDraft();
  const [saving, setSaving] = createSignal(false);
  const settings = createAppQuery(() => ({
    queryKey,
    queryFn: () => api.get<BudgetNotificationSettings>('/defaults/global/budget-notifications'),
  }));

  createEffect(() => {
    if (settings.data) draft.loadPlatform(settings.data);
  });

  async function save() {
    if (draft.invalid()) return;
    setSaving(true);
    try {
      const saved = await api.put<BudgetNotificationSettings>(
        '/defaults/global/budget-notifications',
        draft.toOverrides()
      );
      draft.loadPlatform(saved);
      await qc.invalidateQueries({ queryKey });
      toast.success('Budget notifications updated');
    } catch {
      toast.error('Failed to save budget notifications');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Show when={settings.data}>
      <SectionCard
        icon={<Mail class="w-4 h-4 text-muted-foreground" />}
        title="Budget notifications"
        saving={saving()}
        dirty={draft.dirty() && !draft.invalid()}
        onSave={save}
      >
        <p class="text-xs text-muted-foreground text-pretty">
          Every Project follows these unless its own settings change them. Changes apply right away.
        </p>
        <BudgetNotificationFields draft={draft} author="each Project’s author" disabled={saving()} />
      </SectionCard>
    </Show>
  );
}

function AllowancesSection() {
  const settings = usePlatformMeterSettings();

  return (
    <div class="space-y-3">
      <For each={settings.data}>{(meter) => <MeterAllowancesCard settings={meter} />}</For>
    </div>
  );
}

type MeterSettingField =
  | 'tenantAllowance'
  | 'projectAllowance'
  | 'projectBurst'
  | 'projectRefillPerSecond'
  | 'platformRatePerSecond';

const PARSERS: Record<MeterSettingField, (draft: string) => number | null | undefined> = {
  tenantAllowance: parseAllowance,
  projectAllowance: parseAllowance,
  projectBurst: parseBurst,
  projectRefillPerSecond: parseRate,
  platformRatePerSecond: parseRate,
};

function MeterAllowancesCard(props: { settings: PlatformMeterSettings }) {
  const update = useUpdatePlatformMeterSettings();
  const [edits, setEdits] = createSignal<Partial<Record<MeterSettingField, string>>>({});
  const draft = (field: MeterSettingField) => edits()[field] ?? draftOf(props.settings[field]);
  function edit(field: MeterSettingField, value: string) {
    setEdits(({ [field]: _previous, ...rest }) =>
      PARSERS[field](value) === props.settings[field] ? rest : { ...rest, [field]: value }
    );
  }
  const tenantAllowance = () => draft('tenantAllowance');
  const projectAllowance = () => draft('projectAllowance');
  const projectBurst = () => draft('projectBurst');
  const projectRefill = () => draft('projectRefillPerSecond');
  const platformRate = () => draft('platformRatePerSecond');
  const setTenantAllowance = (value: string) => edit('tenantAllowance', value);
  const setProjectAllowance = (value: string) => edit('projectAllowance', value);
  const setProjectBurst = (value: string) => edit('projectBurst', value);
  const setProjectRefill = (value: string) => edit('projectRefillPerSecond', value);
  const setPlatformRate = (value: string) => edit('platformRatePerSecond', value);

  const parsed = () => ({
    tenantAllowance: PARSERS.tenantAllowance(tenantAllowance()),
    projectAllowance: PARSERS.projectAllowance(projectAllowance()),
    projectBurst: PARSERS.projectBurst(projectBurst()),
    projectRefillPerSecond: PARSERS.projectRefillPerSecond(projectRefill()),
    platformRatePerSecond: PARSERS.platformRatePerSecond(platformRate()),
  });
  const invalid = () => Object.values(parsed()).some((value) => value === undefined);
  const changed = () => {
    const next = parsed();
    return Object.fromEntries(
      (Object.keys(edits()) as MeterSettingField[])
        .filter((field) => next[field] !== props.settings[field])
        .map((field) => [field, next[field]])
    );
  };
  const dirty = () => Object.keys(changed()).length > 0;

  async function save() {
    if (invalid()) return;
    try {
      const submitted = edits();
      await update.mutateAsync({ meter: props.settings.meter, update: changed() });
      setEdits((current) =>
        Object.fromEntries(
          Object.entries(current).filter(([field, value]) => submitted[field as MeterSettingField] !== value)
        )
      );
      toast.success('Allowances updated');
    } catch {
      toast.error('Failed to save allowances');
    }
  }

  return (
    <SectionCard
      icon={<Gauge class="w-4 h-4 text-muted-foreground" />}
      title={METER_NAMES[props.settings.meter]}
      saving={update.isPending}
      dirty={dirty() && !invalid()}
      onSave={save}
    >
      <p class="text-xs text-muted-foreground text-pretty">
        Every Organization follows these unless it has its own, and a Project can only set a lower Allowance than its
        Organization's. Changes apply right away.
      </p>
      <MeterSettingField
        label="Organization Allowance"
        description="Searches a month across all of an Organization's Projects. Leave empty for no ceiling."
        placeholder="No ceiling"
        value={tenantAllowance()}
        onChange={setTenantAllowance}
      />
      <MeterSettingField
        label="Project Allowance"
        description="Searches a month for each Project. Leave empty for no ceiling."
        placeholder="No ceiling"
        value={projectAllowance()}
        onChange={setProjectAllowance}
      />
      <MeterSettingField
        label="Project Rate limit burst"
        description="Searches a Project can make at once before it has to wait. Leave empty for no limit; it needs a refill too."
        placeholder="No limit"
        value={projectBurst()}
        onChange={setProjectBurst}
      />
      <MeterSettingField
        label="Project Rate limit refill"
        description="Searches a second a Project gets back after a burst. Leave empty for no limit."
        placeholder="No limit"
        step={0.1}
        value={projectRefill()}
        onChange={setProjectRefill}
      />
      <MeterSettingField
        label="Platform-wide Rate limit"
        description="Searches a second across every Organization. Keep it under the vendor plan's request rate. Leave empty for no limit."
        placeholder="No limit"
        step={0.1}
        value={platformRate()}
        onChange={setPlatformRate}
      />
    </SectionCard>
  );
}

function MeterSettingField(props: {
  label: string;
  description: string;
  value: string;
  placeholder?: string;
  step?: number;
  onChange: (value: string) => void;
}) {
  return (
    <div class="flex items-center justify-between gap-4">
      <div class="min-w-0">
        <div class="text-sm">{props.label}</div>
        <p class="text-xs text-muted-foreground text-pretty">{props.description}</p>
      </div>
      <NumberField
        class="w-32 shrink-0"
        minValue={0}
        step={props.step ?? 1}
        formatOptions={{ useGrouping: false, maximumFractionDigits: props.step === undefined ? 0 : 2 }}
        value={props.value}
        onChange={props.onChange}
      >
        <NumberFieldGroup>
          <NumberFieldInput aria-label={props.label} placeholder={props.placeholder} />
          <NumberFieldIncrementTrigger />
          <NumberFieldDecrementTrigger />
        </NumberFieldGroup>
      </NumberField>
    </div>
  );
}

function draftOf(value: number | null): string {
  return value === null ? '' : String(value);
}

function parseAllowance(draft: string): number | null | undefined {
  const trimmed = draft.trim();
  if (trimmed === '') return null;
  const value = Number(trimmed);
  return Number.isInteger(value) && value >= 0 && value <= 2_147_483_647 ? value : undefined;
}

function parseBurst(draft: string): number | null | undefined {
  if (draft.trim() === '') return null;
  const value = Number(draft.trim());
  return Number.isInteger(value) && value >= 1 && value <= 1_000_000 ? value : undefined;
}

function parseRate(draft: string): number | null | undefined {
  if (draft.trim() === '') return null;
  const value = Number(draft.trim());
  return value >= 0.001 && value <= 1_000_000 ? value : undefined;
}

function SectionCard(props: {
  icon: JSX.Element;
  title: string;
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  children: JSX.Element;
}) {
  return (
    <div class="rounded-lg border border-border p-4 space-y-3">
      <div class="flex items-center gap-2">
        {props.icon}
        <span class="text-sm font-medium">{props.title}</span>
      </div>
      <div class="space-y-3">{props.children}</div>
      <div class="flex justify-end pt-1">
        <Button size="sm" disabled={!props.dirty || props.saving} onClick={props.onSave}>
          {props.saving ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </div>
  );
}
