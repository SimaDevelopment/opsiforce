import { Show } from 'solid-js';
import {
  formatAuthorizationParams,
  parseAuthorizationParams,
  signsInWithGoogle,
  staysSignedInWithGoogle,
  STAY_SIGNED_IN_WITH_GOOGLE,
} from '~/lib/authorization-params';
import { Button } from '~/components/ui/button';
import { FieldWithTooltip, TextInput } from './field-with-tooltip';

export function SignInParametersField(props: {
  value: string;
  onInput: (value: string) => void;
  discoveryUrl: string | undefined;
  disabled?: boolean;
}) {
  const addStaySignedIn = () => {
    const parsed = parseAuthorizationParams(props.value);
    const current = 'params' in parsed ? parsed.params : {};
    props.onInput(formatAuthorizationParams({ ...current, ...STAY_SIGNED_IN_WITH_GOOGLE }));
  };

  return (
    <FieldWithTooltip
      label="Sign-in parameters (optional)"
      tooltip="Extra parameters added to the request that sends someone to the identity provider to sign in. The platform sets response_type, client_id, redirect_uri, state, scope, nonce and the PKCE parameters itself."
    >
      <TextInput value={props.value} onInput={props.onInput} placeholder="name=value" disabled={props.disabled} />
      <p class="text-xs text-muted-foreground">
        Space-separated <span class="font-mono">name=value</span> pairs. Visitors stay signed in only while the identity
        provider gives out refresh tokens, which most do once <span class="font-mono">offline_access</span> is in the
        scope.
      </p>
      <Show when={signsInWithGoogle(props.discoveryUrl) && !staysSignedInWithGoogle(props.value)}>
        <div class="of-note of-tone-needs-you flex items-start justify-between gap-3 text-xs">
          <span>
            Google gives out refresh tokens only with <span class="font-mono">access_type=offline</span> and{' '}
            <span class="font-mono">prompt=consent</span>. Without them, visitors are signed out within an hour.
          </span>
          <Button size="sm" variant="outline" disabled={props.disabled} onClick={addStaySignedIn}>
            Add both
          </Button>
        </div>
      </Show>
    </FieldWithTooltip>
  );
}
