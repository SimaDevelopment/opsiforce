import { onMount } from 'solid-js';
import { useNavigate } from '@tanstack/solid-router';
import { toast } from '~/lib/toast';

const OUTCOME_PARAMS = ['oauth', 'oauthReason', 'oauthField'];

const FAILURES: Record<string, string> = {
  'state-unknown': 'That sign-in was already used or is unknown. Connect again.',
  'state-expired': 'The sign-in took longer than ten minutes. Connect again.',
  'wrong-person': 'Someone else started that sign-in. Connect again from your own account.',
  denied: 'The sign-in was cancelled at the provider.',
  unavailable: 'This service can no longer be connected here.',
  'exchange-failed':
    'The provider refused the sign-in. Check the client in the Service configuration and connect again.',
};

export interface OAuthOutcomeSearch {
  oauth?: string;
  oauthReason?: string;
  oauthField?: string;
}

export function oauthOutcomeSearchOf(search: Record<string, unknown>): OAuthOutcomeSearch {
  return Object.fromEntries(
    OUTCOME_PARAMS.flatMap((param) => {
      const value = search[param];
      return typeof value === 'string' && value !== '' ? [[param, value]] : [];
    })
  );
}

function hereWithout(params: readonly string[]): string {
  const url = new URL(window.location.href);
  for (const param of params) url.searchParams.delete(param);
  return `${url.pathname}${url.search}${url.hash}`;
}

export async function signInAtProvider(start: (returnTo: string) => Promise<{ authorizeUrl: string }>): Promise<void> {
  const { authorizeUrl } = await start(hereWithout(OUTCOME_PARAMS));
  window.location.assign(authorizeUrl);
}

export function useOAuthOutcome(): void {
  const navigate = useNavigate();
  onMount(() => {
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get('oauth');
    if (outcome === null) return;
    if (outcome === 'connected') toast.success('Account connected');
    else toast.error(FAILURES[params.get('oauthReason') ?? ''] ?? 'The account could not be connected.');
    void navigate({
      to: '.',
      search: (previous: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(previous).filter(([key]) => !OUTCOME_PARAMS.includes(key))),
      replace: true,
    });
  });
}
