import { Show, createSignal } from 'solid-js';
import type { Field } from '@opsiforce/external-service-sdk/forms';
import { Button } from '~/components/ui/button';
import { AlertTriangle, CircleCheck, LogIn } from '~/components/icons';
import { toast } from '~/lib/toast';
import type { FormContext } from './form-context';
import { isPlainValues } from './form-values';

type OAuthFieldDefinition = Extract<Field, { type: 'oauth' }>;

export interface OAuthConnectionView {
  connected: true;
  accountLabel: string | null;
  reconnectRequired: boolean;
}

export function connectionOf(value: unknown): OAuthConnectionView | null {
  if (!isPlainValues(value) || value.connected !== true) return null;
  return {
    connected: true,
    accountLabel: typeof value.accountLabel === 'string' ? value.accountLabel : null,
    reconnectRequired: value.reconnectRequired === true,
  };
}

function ConnectionStatus(props: { connection: OAuthConnectionView }) {
  return (
    <Show
      when={!props.connection.reconnectRequired}
      fallback={
        <span class="inline-flex min-w-0 items-center gap-1.5 text-xs">
          <AlertTriangle class="of-ink of-tone-needs-you h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span class="truncate">Reconnect required</span>
        </span>
      }
    >
      <span class="inline-flex min-w-0 items-center gap-1.5 text-xs">
        <CircleCheck class="of-ink of-tone-done h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span class="truncate">
          {props.connection.accountLabel ? `Connected as ${props.connection.accountLabel}` : 'Connected'}
        </span>
      </span>
    </Show>
  );
}

export function OAuthField(props: { id: string; field: OAuthFieldDefinition; value: unknown; ctx: FormContext }) {
  const [busy, setBusy] = createSignal<'connect' | 'remove' | null>(null);
  const connection = () => connectionOf(props.value);
  const oauth = () => props.ctx.oauth;
  const disabled = () => props.ctx.readOnly() || busy() !== null;

  const run = async (action: 'connect' | 'remove', step: () => Promise<void>, failure: string) => {
    setBusy(action);
    try {
      await step();
    } catch (error) {
      toast.error((error instanceof Error && error.message) || failure);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div id={props.id} class="flex min-h-8 flex-wrap items-center gap-2">
      <Show when={connection()} fallback={<span class="text-xs text-muted-foreground">Not connected</span>}>
        {(connected) => <ConnectionStatus connection={connected()} />}
      </Show>
      <Show
        when={oauth()}
        fallback={
          <span class="text-[0.6875rem] text-muted-foreground">Connect from the service’s configuration page.</span>
        }
      >
        {(actions) => (
          <div class="ml-auto flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              class="h-7 text-xs"
              disabled={disabled()}
              loading={busy() === 'connect'}
              onClick={() =>
                void run('connect', () => actions().connect(props.field.key), 'The sign-in could not be started.')
              }
            >
              <LogIn class="h-3.5 w-3.5" aria-hidden="true" />
              {connection() ? 'Reconnect' : 'Connect'}
            </Button>
            <Show when={connection()}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                class="h-7 text-xs"
                disabled={disabled()}
                loading={busy() === 'remove'}
                onClick={() =>
                  void run('remove', () => actions().remove(props.field.key), 'The account could not be signed out.')
                }
              >
                Sign out
              </Button>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}
