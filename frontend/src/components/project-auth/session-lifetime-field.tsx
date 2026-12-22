import { createUniqueId } from 'solid-js';
import { FieldWithTooltip, TextInput } from './field-with-tooltip';

export function SessionLifetimeField(props: { value: string; onInput: (value: string) => void; disabled?: boolean }) {
  const id = createUniqueId();
  return (
    <FieldWithTooltip
      for={id}
      label="Stay signed in for (days)"
      tooltip="How long the session cookie lasts after the session was last renewed with the identity provider. The session renews only while the identity provider gives out refresh tokens; without them it ends once three quarters of the identity provider's token lifetime has passed, whatever this says. The browser enforces this lifetime, so a shorter one reaches visitors already signed in at their next renewal."
    >
      <TextInput
        id={id}
        value={props.value}
        onInput={props.onInput}
        type="number"
        placeholder="7"
        disabled={props.disabled}
      />
      <p class="text-xs text-muted-foreground">
        Counted from the session's last renewal, which happens on a visit once most of the identity provider's token
        lifetime has passed (45 minutes for Google); earlier visits don't reset it. 0 signs visitors out when the
        browser closes.
      </p>
    </FieldWithTooltip>
  );
}
