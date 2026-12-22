import { Show, createSignal, type Component } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { valueFieldsOf } from '@opsiforce/external-service-sdk/forms';
import { toast } from '~/lib/toast';
import { ApiError } from '~/api/client';
import {
  callAccountForm,
  startAccountConnection,
  useDiscardAccountHook,
  useForgetAccountConnection,
  useRemoveAccount,
  useRetryAccountHook,
  useRotateAccount,
  useSaveAccount,
  useYourAccount,
  yourAccountAddress,
  type AccountAddress,
  type AccountStatus,
  type AccountView,
} from '~/api/your-accounts';
import {
  ConfigurationFooter,
  createConfigurationEdits,
  useConfigurationForm,
  type ConfigurationEdits,
} from '~/components/external-service-form/configuration-form';
import type { FormContext } from '~/components/external-service-form/form-context';
import { ServiceFormFields } from '~/components/external-service-form/form-renderer';
import { storedOrDefaults } from '~/components/external-service-form/form-values';
import { signInAtProvider } from '~/components/external-service-form/oauth-return';
import { HookFailureNotice } from '~/components/external-service-form/save-notices';
import { ServiceIcon } from '~/components/external-service/service-marks';
import { callLogSources } from '~/api/external-service-call-log';
import { CallLog } from '~/components/external-service/call-log';
import { AlertTriangle, ChevronDown, ChevronRight, CircleCheck, CircleDashed } from '~/components/icons';
import { Badge } from '~/components/ui/badge';
import { Button } from '~/components/ui/button';
import { ConfirmDialog } from '~/components/ui/confirm-dialog';
import { Spinner } from '~/components/ui/spinner';
import { cn } from '~/lib/cn';

const STATUS: Record<
  AccountStatus,
  { label: string; icon: Component<{ class?: string }>; variant: 'success' | 'warning' | 'outline' }
> = {
  connected: { label: 'Connected', icon: CircleCheck, variant: 'success' },
  'needs-attention': { label: 'Needs attention', icon: AlertTriangle, variant: 'warning' },
  'reconnect-required': { label: 'Reconnect required', icon: AlertTriangle, variant: 'warning' },
  'not-connected': { label: 'Not connected', icon: CircleDashed, variant: 'outline' },
};

export function AccountStatusBadge(props: { status: AccountStatus; accountLabel?: string | null }) {
  return (
    <Badge variant={STATUS[props.status].variant} class="min-w-0 gap-1 font-medium">
      <Dynamic component={STATUS[props.status].icon} class="h-3 w-3 shrink-0" aria-hidden="true" />
      <span class="truncate">
        {props.status === 'connected' && props.accountLabel
          ? `Connected as ${props.accountLabel}`
          : STATUS[props.status].label}
      </span>
    </Badge>
  );
}

export function createAccountEdits<View extends AccountView>(initial: View, address: () => AccountAddress<View>) {
  const rotate = useRotateAccount(address);
  const retry = useRetryAccountHook(address);
  const discard = useDiscardAccountHook(address);
  const forgetConnection = useForgetAccountConnection(address);
  return createConfigurationEdits(initial, {
    rotate: (target) => rotate.mutateAsync(target),
    forgetConnection: (fieldKey) => forgetConnection.mutateAsync(fieldKey),
    retry: () => retry.mutateAsync(undefined),
    discard: () => discard.mutateAsync(undefined),
  });
}

export function YourAccountCard(props: { account: AccountView; focused?: boolean }) {
  const address = () => yourAccountAddress(props.account.id);
  const edits = createAccountEdits(props.account, address);

  return (
    <section
      id={`account-${props.account.id}`}
      class={cn(
        'scroll-mt-6 rounded-xl border bg-card p-5',
        props.focused ? 'border-ring ring-1 ring-ring' : 'border-border'
      )}
      aria-label={props.account.displayName}
    >
      <div class="mb-4 flex items-start gap-3">
        <ServiceIcon icon={props.account.icon} name={props.account.displayName} class="mt-0.5 h-6 w-6" />
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <h3 class="text-sm font-semibold">{props.account.displayName}</h3>
            <AccountStatusBadge status={edits.base().status} accountLabel={edits.base().accountLabel} />
          </div>
          <p class="mt-1 text-xs text-muted-foreground">{props.account.description}</p>
        </div>
      </div>
      <Show when={edits.base()} keyed>
        {(view) => (
          <AccountForm
            address={address()}
            view={view}
            edits={edits}
            onRemoved={(next) => edits.rebase(next)}
            savedMessage={`Saved your ${view.displayName} account`}
            needsAttentionHint="Your Projects can’t use this account until the required fields are filled."
            reconnectRequiredHint="Your Projects can’t use this account until you reconnect it."
            removeDescription="Your stored values are deleted. Projects that use this account stop reaching it until you connect it again."
          />
        )}
      </Show>
      <YourCalls serviceId={props.account.id} />
    </section>
  );
}

function YourCalls(props: { serviceId: string }) {
  const [shown, setShown] = createSignal(false);
  return (
    <div class="mt-4 border-t border-border pt-3">
      <button
        type="button"
        class="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        aria-expanded={shown()}
        onClick={() => setShown(!shown())}
      >
        <Dynamic component={shown() ? ChevronDown : ChevronRight} class="h-3.5 w-3.5" aria-hidden="true" />
        Calls made with your account
      </button>
      <Show when={shown()}>
        <div class="mt-3">
          <CallLog source={callLogSources.ownCalls(props.serviceId)} showProject compact />
        </div>
      </Show>
    </div>
  );
}

export function AccountForm<View extends AccountView>(props: {
  address: AccountAddress<View>;
  view: View;
  edits: ConfigurationEdits<View>;
  onRemoved: (view: View) => void;
  savedMessage: string;
  needsAttentionHint: string;
  reconnectRequiredHint: string;
  removeDescription: string;
}) {
  const [confirmingRemove, setConfirmingRemove] = createSignal(false);
  const address = () => props.address;
  const form = props.view.userForm;
  const save = useSaveAccount(address);
  const remove = useRemoveAccount(address);
  const connected = props.view.status !== 'not-connected';
  const signsIn = valueFieldsOf(form).some((field) => field.type === 'oauth');
  const configuration = useConfigurationForm({
    form,
    initial: storedOrDefaults(form, props.view.userConfiguration.values),
    missing: connected ? props.view.userConfiguration.missing : [],
    save,
    onEdit: props.edits.edited,
    onSaved: (next) => {
      props.edits.rebase(next);
      if (!next.hookFailure) toast.success(props.savedMessage);
    },
    saveFailedMessage: 'Your account could not be saved.',
  });

  const ctx: FormContext = {
    draft: configuration.draft,
    readOnly: configuration.saving,
    templateValues: () => ({}),
    serviceConfigurationOptions: () => [],
    storedLabel: configuration.labels.storedLabel,
    seenOptions: configuration.labels.seenOptions,
    callService: (route, name, request) =>
      callAccountForm(props.address, route, name, { values: configuration.draftValues(), ...request }),
    revealed: props.edits.revealed,
    rotate: props.edits.rotate,
    oauth: {
      connect: (fieldKey) => signInAtProvider((returnTo) => startAccountConnection(props.address, fieldKey, returnTo)),
      remove: props.edits.forgetConnection,
    },
  };

  const removeAccount = () =>
    remove.mutate(undefined, {
      onSuccess: (next) => {
        props.onRemoved(next);
        toast.success(`Removed your ${next.displayName} account`);
      },
      onError: (error) => toast.error(error.message || 'Your account could not be removed.'),
    });

  return (
    <>
      <Show when={props.view.hookFailure}>
        {(hookFailure) => (
          <HookFailureNotice failure={hookFailure()} onRetry={props.edits.retry} onDiscard={props.edits.discard} />
        )}
      </Show>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void configuration.submit();
        }}
      >
        <ServiceFormFields fields={form} ctx={ctx} />
        <ConfigurationFooter
          saving={configuration.saving()}
          failure={configuration.failure()}
          saveLabel={connected || signsIn ? 'Save' : 'Connect'}
          hint={
            props.view.status === 'needs-attention'
              ? props.needsAttentionHint
              : props.view.status === 'reconnect-required'
                ? props.reconnectRequiredHint
                : null
          }
          leading={
            <Show when={connected}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                loading={remove.isPending}
                onClick={() => setConfirmingRemove(true)}
              >
                Remove
              </Button>
            </Show>
          }
        />
      </form>
      <ConfirmDialog
        open={confirmingRemove()}
        onOpenChange={setConfirmingRemove}
        title={`Remove your ${props.view.displayName} account?`}
        description={props.removeDescription}
        confirmLabel="Remove"
        variant="destructive"
        onConfirm={removeAccount}
      />
    </>
  );
}

export function YourAccountSection(props: { serviceId: string }) {
  const account = useYourAccount(
    () => props.serviceId,
    () => true
  );
  const refusal = () => (account.error instanceof ApiError ? account.error : null);

  return (
    <section>
      <h2 class="mb-3 text-sm font-semibold">Your account</h2>
      <Show
        when={account.data}
        fallback={
          <Show
            when={account.isError}
            fallback={
              <div class="flex justify-center py-6">
                <Spinner />
              </div>
            }
          >
            <p class="text-xs text-muted-foreground">
              {refusal()?.status === 404
                ? 'Each person connects their own account once this service is set up and published.'
                : (refusal()?.message ?? 'Your account could not be loaded.')}
            </p>
          </Show>
        }
      >
        {(loaded) => <YourAccountCard account={loaded()} />}
      </Show>
    </section>
  );
}
