import { Show, createSignal } from 'solid-js';
import { toast } from 'solid-sonner';
import type { UserSelection } from '@opsiforce/external-service-sdk/forms';
import { useAllowedUsers, useSaveAllowedUsers } from '~/api/external-service-allowed-users';
import { UserPicker } from '~/components/external-service-form/user-picker';
import { SectionTitle } from '~/components/store/store-list';
import { Button } from '~/components/ui/button';

const TITLE = 'Who can use this service';

function sameSelection(a: UserSelection | undefined, b: UserSelection | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function AllowedUsersCard(props: { serviceId: string; serviceName: string; editable: boolean }) {
  const allowed = useAllowedUsers(() => props.serviceId);
  const save = useSaveAllowedUsers(() => props.serviceId);
  const [draft, setDraft] = createSignal<UserSelection | null>(null);
  const stored = () => allowed.data?.selection;
  const shown = () => draft() ?? stored();
  const changed = () => draft() !== null && !sameSelection(draft() ?? undefined, stored());

  const submit = () => {
    const selection = draft();
    if (!selection) return;
    save.mutate(selection, {
      onSuccess: () => {
        setDraft(null);
        toast.success(`Saved who can use ${props.serviceName}`);
      },
      onError: (error) => toast.error(error.message || `Failed to save who can use ${props.serviceName}`),
    });
  };

  return (
    <Show when={stored()}>
      <section>
        <SectionTitle>{TITLE}</SectionTitle>
        <div class="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
          <p class="text-xs text-muted-foreground">
            People not on this list can't connect {props.serviceName} or open Projects that use it.
          </p>
          <UserPicker
            id={`allowed-users-${props.serviceId}`}
            label={TITLE}
            value={shown()}
            onChange={setDraft}
            readOnly={!props.editable || save.isPending}
          />
          <Show when={props.editable && changed()}>
            <div class="flex justify-end gap-2">
              <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => setDraft(null)}>
                Cancel
              </Button>
              <Button size="sm" loading={save.isPending} onClick={submit}>
                Save
              </Button>
            </div>
          </Show>
        </div>
      </section>
    </Show>
  );
}
