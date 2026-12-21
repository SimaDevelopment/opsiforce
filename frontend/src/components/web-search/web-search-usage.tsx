import { For, Show, createSignal } from 'solid-js';
import {
  ALLOWANCE_STATUS_LABELS,
  usePlatformMeterSettings,
  useOrganizationMeter,
  useOrganizationProjectMeter,
  useOverrideTenantAllowance,
  type AllowanceStatus,
  type AllowanceUse,
  type EffectiveMeterSetting,
  type MeterEventOutcome,
  type OrganizationMeterView,
  type ProjectAllowanceUse,
  type TenantAllowanceSetting,
} from '~/api/meters';
import { usePermissions } from '~/api/permissions';
import { ChevronRight } from '~/components/icons';
import { Badge } from '~/components/ui/badge';
import { Button } from '~/components/ui/button';
import {
  NumberField,
  NumberFieldDecrementTrigger,
  NumberFieldGroup,
  NumberFieldIncrementTrigger,
  NumberFieldInput,
} from '~/components/ui/number-field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/ui/table';
import { cn } from '~/lib/cn';
import { toast } from '~/lib/toast';

const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

const STATUS_VARIANTS: Record<AllowanceStatus, 'success' | 'warning' | 'destructive'> = {
  ok: 'success',
  nearly_out: 'warning',
  out: 'destructive',
};

const OUTCOME_LABELS: Record<MeterEventOutcome, string> = {
  ok: 'Answered',
  refused_allowance: 'Refused: Out of allowance',
  refused_rate: 'Refused: Rate limit',
  failed: 'Failed',
  vendor_limited: 'Failed: search provider busy',
};

const OUTCOMES = Object.keys(OUTCOME_LABELS) as MeterEventOutcome[];

type OverrideMode = 'platform' | 'none' | 'custom';

const OVERRIDE_MODES: { value: OverrideMode; label: string }[] = [
  { value: 'platform', label: 'Use the platform value' },
  { value: 'none', label: 'No ceiling' },
  { value: 'custom', label: 'Custom' },
];

function formatMonth(period: string): string {
  return new Date(`${period}-01T00:00:00Z`).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatAllowance(allowance: number | null): string {
  return allowance === null ? 'No ceiling' : `${allowance.toLocaleString()} a month`;
}

function sourceLabel(setting: EffectiveMeterSetting): string {
  if (setting.source === 'project') return "This Project's own";
  return setting.source === 'tenant' ? "This Organization's own" : 'Platform value';
}

export function WebSearchUsage() {
  const view = useOrganizationMeter(() => 'websearch');

  return (
    <div class="space-y-2">
      <div class="flex items-baseline justify-between gap-2">
        <span class="text-sm font-medium">Web search</span>
        <Show when={view.data}>
          {(data) => <span class="text-xs text-muted-foreground">{formatMonth(data().period)}</span>}
        </Show>
      </div>
      <Show
        when={view.data}
        fallback={
          <div class="rounded-lg border border-dashed border-border p-6 text-center">
            <p class="text-xs text-muted-foreground">
              {view.isError ? 'Failed to load Web search use.' : 'Loading Web search use.'}
            </p>
          </div>
        }
      >
        {(data) => <WebSearchOverview view={data()} />}
      </Show>
    </div>
  );
}

function WebSearchOverview(props: { view: OrganizationMeterView }) {
  return (
    <div class="space-y-3">
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <UsageStat label="Searches" value={props.view.totals.searches.toLocaleString()} />
        <UsageStat label="Estimated cost" value={USD.format(props.view.totals.estimatedCostUsd)} />
        <UsageStat label="Refused" value={props.view.totals.refused.toLocaleString()} />
        <UsageStat label="Failed" value={props.view.totals.failed.toLocaleString()} />
      </div>
      <OrganizationAllowances view={props.view} />
      <ProjectAllowanceTable view={props.view} />
    </div>
  );
}

function UsageStat(props: { label: string; value: string }) {
  return (
    <div class="rounded-lg border border-border p-3">
      <div class="text-xs text-muted-foreground">{props.label}</div>
      <div class="mt-1 text-lg font-semibold tabular-nums">{props.value}</div>
    </div>
  );
}

function StatusBadge(props: { status: AllowanceStatus }) {
  return (
    <Badge variant={STATUS_VARIANTS[props.status]} class="whitespace-nowrap">
      {ALLOWANCE_STATUS_LABELS[props.status]}
    </Badge>
  );
}

function AllowanceBar(props: { use: AllowanceUse }) {
  const share = () => {
    const allowance = props.use.allowance.value;
    if (allowance === null) return 0;
    return allowance === 0 ? 100 : Math.min(100, (props.use.used / allowance) * 100);
  };

  return (
    <Show when={props.use.allowance.value !== null}>
      <div class="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          class="h-full rounded-full transition-all"
          classList={{
            'bg-primary': props.use.status === 'ok',
            'of-fill of-tone-needs-you': props.use.status === 'nearly_out',
            'bg-destructive': props.use.status === 'out',
          }}
          style={{ width: `${share()}%` }}
        />
      </div>
    </Show>
  );
}

function OrganizationAllowances(props: { view: OrganizationMeterView }) {
  const { hasPermission } = usePermissions();
  const [editing, setEditing] = createSignal(false);

  return (
    <div class="rounded-lg border border-border p-4 space-y-3">
      <div class="flex items-center justify-between gap-2">
        <span class="text-sm font-medium">Allowances</span>
        <Show when={hasPermission('can_manage_platform_defaults') && !editing()}>
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            Edit
          </Button>
        </Show>
      </div>
      <Show
        when={editing()}
        fallback={
          <div class="space-y-3">
            <div class="space-y-1.5">
              <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span class="text-muted-foreground">
                  Organization Allowance · {sourceLabel(props.view.organization.allowance)}
                </span>
                <span class="flex items-center gap-2">
                  <span class="tabular-nums">
                    {props.view.organization.used.toLocaleString()} /{' '}
                    {formatAllowance(props.view.organization.allowance.value)}
                  </span>
                  <StatusBadge status={props.view.organization.status} />
                </span>
              </div>
              <AllowanceBar use={props.view.organization} />
            </div>
            <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span class="text-muted-foreground">Project Allowance · {sourceLabel(props.view.projectAllowance)}</span>
              <span class="tabular-nums">{formatAllowance(props.view.projectAllowance.value)}</span>
            </div>
            <p class="text-xs text-muted-foreground text-pretty">
              A Project can have a lower Allowance than its Organization's Project Allowance, never a higher one. This
              month's use resets on{' '}
              {new Date(props.view.resetsAt).toLocaleDateString(undefined, { dateStyle: 'long', timeZone: 'UTC' })}{' '}
              (UTC).
            </p>
          </div>
        }
      >
        <AllowanceOverrideForm view={props.view} onDone={() => setEditing(false)} />
      </Show>
    </div>
  );
}

interface OverrideDraft {
  mode: OverrideMode;
  value: string;
}

function draftOf(setting: EffectiveMeterSetting): OverrideDraft {
  if (setting.source === 'platform') return { mode: 'platform', value: '' };
  if (setting.value === null) return { mode: 'none', value: '' };
  return { mode: 'custom', value: String(setting.value) };
}

function overrideValueOf(draft: OverrideDraft): number | null | 'platform' | undefined {
  if (draft.mode === 'platform') return 'platform';
  if (draft.mode === 'none') return null;
  const value = Number(draft.value.trim());
  return draft.value.trim() !== '' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function AllowanceOverrideForm(props: { view: OrganizationMeterView; onDone: () => void }) {
  const override = useOverrideTenantAllowance();
  const platform = usePlatformMeterSettings();
  const tenantInitial = draftOf(props.view.organization.allowance);
  const projectInitial = draftOf(props.view.projectAllowance);
  const [tenantDraft, setTenantDraft] = createSignal(tenantInitial);
  const [projectDraft, setProjectDraft] = createSignal(projectInitial);
  const platformValue = (setting: TenantAllowanceSetting) =>
    platform.data?.find((settings) => settings.meter === props.view.meter)?.[setting];

  async function save() {
    const changes = [
      { setting: 'tenantAllowance' as const, draft: tenantDraft(), initial: tenantInitial },
      { setting: 'projectAllowance' as const, draft: projectDraft(), initial: projectInitial },
    ].filter(({ draft, initial }) => draft.mode !== initial.mode || draft.value !== initial.value);
    if (changes.some(({ draft }) => overrideValueOf(draft) === undefined)) {
      toast.error('A custom Allowance must be a whole number of searches');
      return;
    }
    try {
      for (const { setting, draft } of changes) {
        await override.mutateAsync({
          tenantId: props.view.tenantId,
          meter: props.view.meter,
          setting,
          value: overrideValueOf(draft) ?? null,
        });
      }
      toast.success('Allowances updated');
      props.onDone();
    } catch {
      toast.error('Failed to save allowances');
    }
  }

  return (
    <div class="space-y-3">
      <AllowanceOverrideField
        label="Organization Allowance"
        description="Searches a month across all of this Organization's Projects."
        draft={tenantDraft()}
        platformValue={platformValue('tenantAllowance')}
        onChange={setTenantDraft}
      />
      <AllowanceOverrideField
        label="Project Allowance"
        description="Searches a month for each of this Organization's Projects."
        draft={projectDraft()}
        platformValue={platformValue('projectAllowance')}
        onChange={setProjectDraft}
      />
      <div class="flex justify-end gap-2 pt-1">
        <Button size="sm" variant="outline" onClick={() => props.onDone()}>
          Cancel
        </Button>
        <Button size="sm" disabled={override.isPending} onClick={save}>
          {override.isPending ? 'Saving...' : 'Save'}
        </Button>
      </div>
    </div>
  );
}

function AllowanceOverrideField(props: {
  label: string;
  description: string;
  draft: OverrideDraft;
  platformValue: number | null | undefined;
  onChange: (draft: OverrideDraft) => void;
}) {
  return (
    <div class="space-y-1.5">
      <div class="text-xs font-medium">{props.label}</div>
      <p class="text-xs text-muted-foreground">{props.description}</p>
      <div class="flex flex-wrap items-center gap-2">
        <div class="w-52">
          <Select
            options={OVERRIDE_MODES}
            optionValue="value"
            optionTextValue="label"
            value={OVERRIDE_MODES.find((mode) => mode.value === props.draft.mode) ?? null}
            onChange={(option) => {
              if (option) props.onChange({ ...props.draft, mode: option.value });
            }}
            itemComponent={(itemProps) => (
              <SelectItem item={itemProps.item}>{itemProps.item.rawValue.label}</SelectItem>
            )}
          >
            <SelectTrigger aria-label={props.label}>
              <SelectValue<(typeof OVERRIDE_MODES)[0]>>
                {(state) => <span>{state.selectedOption()?.label}</span>}
              </SelectValue>
            </SelectTrigger>
            <SelectContent />
          </Select>
        </div>
        <Show when={props.draft.mode === 'custom'}>
          <NumberField
            class="w-36"
            minValue={0}
            step={1}
            formatOptions={{ useGrouping: false, maximumFractionDigits: 0 }}
            value={props.draft.value}
            onChange={(value) => props.onChange({ ...props.draft, value })}
          >
            <NumberFieldGroup>
              <NumberFieldInput aria-label={`${props.label} in searches a month`} placeholder="0" />
              <NumberFieldIncrementTrigger />
              <NumberFieldDecrementTrigger />
            </NumberFieldGroup>
          </NumberField>
        </Show>
        <Show when={props.draft.mode === 'platform' && props.platformValue !== undefined}>
          <span class="text-xs text-muted-foreground">
            Currently {formatAllowance(props.platformValue ?? null).toLowerCase()}
          </span>
        </Show>
      </div>
    </div>
  );
}

function ProjectAllowanceTable(props: { view: OrganizationMeterView }) {
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const toggle = (projectId: string) => {
    const next = new Set(expanded());
    if (next.has(projectId)) next.delete(projectId);
    else next.add(projectId);
    setExpanded(next);
  };

  return (
    <Show
      when={props.view.projects.length > 0}
      fallback={
        <div class="rounded-lg border border-dashed border-border p-6 text-center">
          <p class="text-xs text-muted-foreground">No projects yet.</p>
        </div>
      }
    >
      <div class="rounded-lg border border-border overflow-hidden bg-card">
        <Table layout="responsive">
          <TableHeader>
            <TableRow>
              <TableHead>Project</TableHead>
              <TableHead class="text-right">Searches</TableHead>
              <TableHead>Allowance</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <For each={props.view.projects}>
              {(project) => (
                <ProjectAllowanceRows
                  project={project}
                  meter={props.view.meter}
                  expanded={expanded().has(project.projectId)}
                  onToggle={() => toggle(project.projectId)}
                />
              )}
            </For>
          </TableBody>
        </Table>
      </div>
    </Show>
  );
}

function ProjectAllowanceRows(props: {
  project: ProjectAllowanceUse;
  meter: OrganizationMeterView['meter'];
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <TableRow
        class="cursor-pointer"
        tabindex="0"
        aria-expanded={props.expanded}
        onClick={() => props.onToggle()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            props.onToggle();
          }
        }}
      >
        <TableCell class="text-xs font-medium">
          <span class="inline-flex items-center gap-1.5">
            <ChevronRight
              class={cn(
                'h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform',
                props.expanded && 'rotate-90'
              )}
              aria-hidden="true"
            />
            {props.project.title?.trim() || 'Untitled project'}
          </span>
        </TableCell>
        <TableCell label="Searches" class="text-right text-xs tabular-nums">
          {props.project.searches.toLocaleString()}
        </TableCell>
        <TableCell label="Allowance" class="text-xs">
          <div class="w-36 space-y-1">
            <span class="block tabular-nums text-muted-foreground" title={sourceLabel(props.project.allowance)}>
              {formatAllowance(props.project.allowance.value)}
            </span>
            <AllowanceBar use={props.project} />
          </div>
        </TableCell>
        <TableCell label="Status">
          <StatusBadge status={props.project.status} />
        </TableCell>
      </TableRow>
      <Show when={props.expanded}>
        <TableRow class="bg-muted/20 hover:bg-muted/20">
          <TableCell colSpan={4} class="pl-9">
            <ProjectWebSearchDetail meter={props.meter} projectId={props.project.projectId} />
          </TableCell>
        </TableRow>
      </Show>
    </>
  );
}

function ProjectWebSearchDetail(props: { meter: OrganizationMeterView['meter']; projectId: string }) {
  const detail = useOrganizationProjectMeter(
    () => props.meter,
    () => props.projectId
  );

  return (
    <Show
      when={detail.data}
      fallback={
        <p class="text-xs text-muted-foreground">
          {detail.isError ? "Failed to load this Project's Web search use." : "Loading this Project's Web search use."}
        </p>
      }
    >
      {(data) => (
        <div class="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <div class="space-y-1.5">
            <div class="text-xs font-medium">Outcomes</div>
            <dl class="space-y-1 text-xs">
              <For each={OUTCOMES}>
                {(outcome) => (
                  <div class="flex justify-between gap-4">
                    <dt class="text-muted-foreground">{OUTCOME_LABELS[outcome]}</dt>
                    <dd class="tabular-nums">{data().outcomes[outcome].toLocaleString()}</dd>
                  </div>
                )}
              </For>
              <div class="flex justify-between gap-4 border-t border-border pt-1">
                <dt class="text-muted-foreground">Median latency</dt>
                <dd class="tabular-nums">
                  {data().medianLatencyMs === null ? '—' : `${data().medianLatencyMs?.toLocaleString()} ms`}
                </dd>
              </div>
            </dl>
          </div>
          <div class="space-y-1.5">
            <div class="text-xs font-medium">By environment</div>
            <Show
              when={data().environments.length > 0}
              fallback={<p class="text-xs text-muted-foreground">No searches this month.</p>}
            >
              <table class="w-full text-xs">
                <thead class="text-muted-foreground">
                  <tr>
                    <th class="text-left font-normal">Environment</th>
                    <th class="text-right font-normal">Searches</th>
                    <th class="text-right font-normal">Estimated cost</th>
                    <th class="text-right font-normal">Refused</th>
                    <th class="text-right font-normal">Failed</th>
                  </tr>
                </thead>
                <tbody>
                  <For each={data().environments}>
                    {(environment) => (
                      <tr>
                        <td class="py-0.5">{environment.environmentName ?? 'Deleted environment'}</td>
                        <td class="text-right tabular-nums">{environment.searches.toLocaleString()}</td>
                        <td class="text-right tabular-nums">{USD.format(environment.estimatedCostUsd)}</td>
                        <td class="text-right tabular-nums">{environment.refused.toLocaleString()}</td>
                        <td class="text-right tabular-nums">{environment.failed.toLocaleString()}</td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </Show>
          </div>
        </div>
      )}
    </Show>
  );
}
