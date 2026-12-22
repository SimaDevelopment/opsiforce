import { For, Show, createEffect } from 'solid-js';
import { useYourAccounts } from '~/api/your-accounts';
import { YourAccountCard } from '~/components/external-service/your-account-card';
import { useOAuthOutcome } from '~/components/external-service-form/oauth-return';
import { KeyRound } from '~/components/icons';
import { SettingsSection } from '~/components/settings/settings-section';
import { ErrorState } from '~/components/store/store-list';
import { EmptyState } from '~/components/ui/empty-state';
import { Spinner } from '~/components/ui/spinner';
import { createDocumentTitle } from '~/lib/create-document-title';

export function YourAccountsPage(props: { focusedServiceId: string | undefined }) {
  const accounts = useYourAccounts();
  createDocumentTitle(() => 'Your accounts');
  useOAuthOutcome();

  createEffect(() => {
    const serviceId = props.focusedServiceId;
    if (!serviceId || !accounts.data?.some((account) => account.id === serviceId)) return;
    requestAnimationFrame(() =>
      document.getElementById(`account-${serviceId}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    );
  });

  return (
    <SettingsSection
      icon={KeyRound}
      title="Your accounts"
      description="The accounts you connect to personal services. Only you can see or change them, and only Projects you own use them."
    >
      <Show
        when={accounts.data}
        fallback={
          <Show
            when={accounts.isError}
            fallback={
              <div class="flex justify-center py-10">
                <Spinner />
              </div>
            }
          >
            <ErrorState message="Your accounts could not be loaded." />
          </Show>
        }
      >
        {(list) => (
          <Show
            when={list().length > 0}
            fallback={
              <EmptyState
                icon={KeyRound}
                title="No personal services to connect."
                description="When your Organization adds a service that each person connects with their own account, it shows up here."
              />
            }
          >
            <div class="flex flex-col gap-4">
              <For each={list()}>
                {(account) => <YourAccountCard account={account} focused={account.id === props.focusedServiceId} />}
              </For>
            </div>
          </Show>
        )}
      </Show>
    </SettingsSection>
  );
}
