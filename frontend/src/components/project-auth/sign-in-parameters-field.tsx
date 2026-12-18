import { Show, createUniqueId } from 'solid-js';
import {
  formatAuthorizationParams,
  parseAuthorizationParams,
  signsInWithGoogle,
  staysSignedInWithGoogle,
  STAY_SIGNED_IN_WITH_GOOGLE,
} from '~/lib/authorization-params';
import { Button } from '~/components/ui/button';
import { Textarea } from '~/components/ui/textarea';
import { FieldWithTooltip } from './field-with-tooltip';

export function SignInParametersField(props: {
  value: string;
  onInput: (value: string) => void;
  discoveryUrl: string | undefined;
  disabled?: boolean;
}) {
  const id = createUniqueId();
  const parsed = () => parseAuthorizationParams(props.value);

  const addStaySignedIn = () => {
    const current = parsed();
    if ('error' in current) return;
    props.onInput(formatAuthorizationParams({ ...current.params, ...STAY_SIGNED_IN_WITH_GOOGLE }));
  };

  return (
    <FieldWithTooltip
      for={id}
      label="Sign-in parameters (optional)"
      tooltip="Extra parameters added to the request that sends someone to the identity provider to sign in. The platform sets response_type, response_mode, client_id, redirect_uri, state, scope, nonce and the PKCE parameters itself."
    >
      <Textarea
        id={id}
        value={props.value}
        onInput={(e) => props.onInput(e.currentTarget.value)}
        placeholder="name=value"
        rows={2}
        spellcheck={false}
        autocomplete="off"
        disabled={props.disabled}
        class="font-mono"
      />
      <p class="text-xs text-muted-foreground">
        One <span class="font-mono">name=value</span> per line; a value may contain spaces. Visitors stay signed in only
        while the identity provider gives out refresh tokens, which most do once{' '}
        <span class="font-mono">offline_access</span> is in the scope.
      </p>
      <Show when={signsInWithGoogle(props.discoveryUrl) && !staysSignedInWithGoogle(props.value)}>
        <div class="of-note of-tone-needs-you flex items-start justify-between gap-3 text-xs">
          <span>
            Google gives out refresh tokens only with <span class="font-mono">access_type=offline</span> and{' '}
            <span class="font-mono">prompt=consent</span>. Without them, visitors are signed out within an hour.
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={props.disabled || 'error' in parsed()}
            onClick={addStaySignedIn}
          >
            Add both
          </Button>
        </div>
      </Show>
    </FieldWithTooltip>
  );
}
