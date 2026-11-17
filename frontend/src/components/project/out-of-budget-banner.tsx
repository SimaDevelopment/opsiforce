import { Show, createMemo, createSignal } from 'solid-js';
import { Link } from '@tanstack/solid-router';
import { crossedBudgetsOf } from '~/api/agent-status';
import { usePermissions } from '~/api/permissions';
import { Wallet, X } from '~/components/icons';
import type { Permission } from '~/constants/permissions';
import { bannerBudgetSign, type BannerBudgetSign, type BudgetRaise } from '~/lib/budget-sign';
import { cn } from '~/lib/cn';

const DISMISSED_STORAGE_KEY = 'opsiforce:budget-banner:dismissed';

function readDismissed(): string[] {
  try {
    const stored: unknown = JSON.parse(window.sessionStorage.getItem(DISMISSED_STORAGE_KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

const [dismissed, setDismissed] = createSignal<readonly string[]>(readDismissed());

function dismiss(signature: string) {
  const next = [...dismissed(), signature];
  setDismissed(next);
  try {
    window.sessionStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(next));
  } catch {}
}

const RAISE_PERMISSIONS: Record<BudgetRaise, Permission> = {
  tenant: 'can_manage_tenant_budget',
  project: 'can_manage_project_budget_settings',
};

export function OutOfBudgetBanner(props: { projectId: string }) {
  const { hasPermission } = usePermissions();
  const sign = createMemo(() => bannerBudgetSign(crossedBudgetsOf(props.projectId)));
  const signatureOf = (shown: BannerBudgetSign) => `${props.projectId}:${shown.budget.level}:${shown.budget.resetsAt}`;
  const visibleSign = () => {
    const shown = sign();
    if (!shown) return null;
    if (shown.budget.state === 'nearly' && dismissed().includes(signatureOf(shown))) return null;
    return shown;
  };

  return (
    <Show when={visibleSign()}>
      {(shown) => (
        <div
          role={shown().budget.state === 'out' ? 'alert' : 'status'}
          class={cn(
            'of-banner shrink-0 px-3 py-2',
            shown().budget.state === 'out' ? 'of-tone-failed' : 'of-tone-needs-you'
          )}
        >
          <div class="flex items-start gap-2.5">
            <Wallet class="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div class="min-w-0 flex-1 text-xs leading-relaxed">
              <span class="font-semibold">{shown().headline}</span> {shown().detail}{' '}
              <Show when={hasPermission(RAISE_PERMISSIONS[shown().raise])} fallback={shown().ask}>
                <Show
                  when={shown().raise === 'project'}
                  fallback={
                    <Link to="/settings/billing" class="fr font-semibold underline underline-offset-2">
                      {shown().raiseLabel}
                    </Link>
                  }
                >
                  <Link
                    to="/projects/$projectId"
                    params={{ projectId: props.projectId }}
                    search={{ prompt: undefined, promptId: undefined, settings: 'budgets' }}
                    class="fr font-semibold underline underline-offset-2"
                  >
                    {shown().raiseLabel}
                  </Link>
                </Show>
              </Show>
            </div>
            <Show when={shown().budget.state === 'nearly'}>
              <button
                type="button"
                onClick={() => dismiss(signatureOf(shown()))}
                class="fr inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-[color-mix(in_oklch,var(--tone)_20%,transparent)]"
                aria-label="Dismiss"
              >
                <X class="h-3.5 w-3.5" />
              </button>
            </Show>
          </div>
        </div>
      )}
    </Show>
  );
}
