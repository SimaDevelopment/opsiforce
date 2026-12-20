import { Show } from 'solid-js';
import { ApiError } from '~/api/client';
import { useCurrentUser } from '~/api/user';
import {
  developmentAccountAddress,
  useAccount,
  useTestWithMyAccount,
  type DevelopmentAccountView,
} from '~/api/your-accounts';
import { AccountForm, AccountStatusBadge, createAccountEdits } from '~/components/external-service/your-account-card';
import { Button } from '~/components/ui/button';
import { Spinner } from '~/components/ui/spinner';
import { toast } from '~/lib/toast';

export function DevelopmentAccountSection(props: { serviceId: string }) {
  const account = useAccount(
    () => developmentAccountAddress(props.serviceId),
    () => true
  );
  return (
    <section class="border-t border-border pt-4" aria-label="Your Development account">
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
            <p class="text-xs text-muted-foreground" role="alert">
              {account.error instanceof ApiError
                ? account.error.message
                : 'Your Development account could not be loaded.'}
            </p>
          </Show>
        }
      >
        {(loaded) => <DevelopmentAccountCard serviceId={props.serviceId} account={loaded()} />}
      </Show>
    </section>
  );
}

function DevelopmentAccountCard(props: { serviceId: string; account: DevelopmentAccountView }) {
  const address = () => developmentAccountAddress(props.serviceId);
  const edits = createAccountEdits(props.account, address);
  return (
    <div class="flex flex-col gap-3">
      <div>
        <div class="flex flex-wrap items-center gap-2">
          <h3 class="text-sm font-semibold">Your Development account</h3>
          <AccountStatusBadge status={edits.base().status} accountLabel={edits.base().accountLabel} />
        </div>
        <p class="mt-1 text-xs text-muted-foreground">
          The account this chat's Test Project calls the service with, signed in against Development's own client. Only
          you see it, and Your accounts never lists it.
        </p>
      </div>
      <TesterNotice serviceId={props.serviceId} view={edits.base()} onChanged={edits.rebase} />
      <Show when={edits.base()} keyed>
        {(view) => (
          <AccountForm
            address={address()}
            view={view}
            edits={edits}
            onRemoved={(next) => edits.rebase(next)}
            savedMessage={`Saved your Development ${view.displayName} account. The Test Project now tests with it.`}
            needsAttentionHint="The Test Project's calls are refused until the required fields are filled."
            reconnectRequiredHint="The Test Project's calls are refused until you reconnect it."
            removeDescription="Your stored values are deleted. While the Test Project tests with your account, its calls are refused until you connect it again."
          />
        )}
      </Show>
    </div>
  );
}

function TesterNotice(props: {
  serviceId: string;
  view: DevelopmentAccountView;
  onChanged: (view: DevelopmentAccountView) => void;
}) {
  const currentUser = useCurrentUser();
  const testWithMine = useTestWithMyAccount(() => props.serviceId);
  const testsWithMine = () => props.view.tester !== null && props.view.tester.userId === currentUser.data?.id;
  const choose = () =>
    testWithMine.mutate(undefined, {
      onSuccess: (next) => {
        props.onChanged(next);
        toast.success('The Test Project now tests with your account');
      },
      onError: (error) => toast.error(error.message || 'The Test Project could not be switched to your account.'),
    });
  return (
    <div class="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-border px-2.5 py-2 text-xs text-muted-foreground">
      <span class="min-w-0 flex-1">
        <Show
          when={props.view.tester}
          fallback="The Test Project tests with no one's account yet: its calls are refused until someone saves theirs here."
        >
          {(tester) =>
            testsWithMine()
              ? 'The Test Project tests with your account.'
              : `The Test Project tests with ${tester().name}’s account.`
          }
        </Show>
      </span>
      <Show when={!testsWithMine() && props.view.status !== 'not-connected'}>
        <Button type="button" size="sm" variant="outline" loading={testWithMine.isPending} onClick={choose}>
          Test with my account
        </Button>
      </Show>
    </div>
  );
}
