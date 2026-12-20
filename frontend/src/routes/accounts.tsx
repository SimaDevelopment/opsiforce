import { createFileRoute } from '@tanstack/solid-router';
import { oauthOutcomeSearchOf, type OAuthOutcomeSearch } from '~/components/external-service-form/oauth-return';
import { YourAccountsPage } from '~/pages/your-accounts';

interface AccountsSearch extends OAuthOutcomeSearch {
  service?: string;
}

export const Route = createFileRoute('/accounts')({
  component: Accounts,
  validateSearch: (search: Record<string, unknown>): AccountsSearch => ({
    ...(typeof search.service === 'string' && search.service !== '' ? { service: search.service } : {}),
    ...oauthOutcomeSearchOf(search),
  }),
});

function Accounts() {
  const search = Route.useSearch();
  return <YourAccountsPage focusedServiceId={search().service} />;
}
