import { FieldWithTooltip, TextInput } from './field-with-tooltip';

export function SessionLifetimeField(props: { value: string; onInput: (value: string) => void; disabled?: boolean }) {
  return (
    <FieldWithTooltip
      label="Stay signed in for (days)"
      tooltip="How long the session cookie lasts after the session was last renewed with the identity provider. The session renews only while the identity provider gives out refresh tokens; without them it ends when the ID token expires, whatever this says."
    >
      <TextInput value={props.value} onInput={props.onInput} type="number" placeholder="7" disabled={props.disabled} />
      <p class="text-xs text-muted-foreground">
        Visitors are signed out after this many days without visiting. 0 signs them out when the browser closes.
      </p>
    </FieldWithTooltip>
  );
}
