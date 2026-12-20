import { createMutation, useQueryClient, type QueryClient } from '@tanstack/solid-query';
import type { Field } from '@opsiforce/external-service-sdk/forms';
import { createAppQuery } from '~/lib/create-app-query';
import { api } from './client';
import type {
  ConfigurationValues,
  ExternalServiceSummary,
  HookFailure,
  RevealedSecret,
  RotateTarget,
} from './external-service-views';

const ACCOUNTS = '/external-services/accounts';

export type AccountStatus = 'connected' | 'needs-attention' | 'reconnect-required' | 'not-connected';

export interface AccountView extends ExternalServiceSummary {
  status: AccountStatus;
  accountLabel: string | null;
  userForm: Field[];
  userConfiguration: { values: ConfigurationValues; missing: string[] };
  hookFailure: HookFailure | null;
  revealed?: RevealedSecret[];
}

export interface AccountTester {
  userId: string;
  name: string;
}

export interface DevelopmentAccountView extends AccountView {
  tester: AccountTester | null;
}

export interface AccountAddress<View extends AccountView> {
  path: string;
  key: readonly unknown[];
  stored?: (qc: QueryClient, view: View) => void;
}

export interface AgentAccount {
  serviceId: string;
  displayName: string;
  status: AccountStatus;
}

export interface AgentAccounts {
  agentId: string;
  accounts: AgentAccount[];
}

export const accountKeys = {
  all: ['your-accounts'] as const,
  one: (serviceId: string) => [...accountKeys.all, serviceId] as const,
  byAgent: ['your-accounts-by-agent'] as const,
  development: (serviceId: string) => ['development-accounts', serviceId] as const,
};

export function yourAccountAddress(serviceId: string): AccountAddress<AccountView> {
  return {
    path: `${ACCOUNTS}/${serviceId}`,
    key: accountKeys.one(serviceId),
    stored: (qc, view) => {
      qc.setQueryData(accountKeys.all, (accounts: AccountView[] | undefined) =>
        accounts?.map((account) => (account.id === view.id ? view : account))
      );
      void qc.invalidateQueries({ queryKey: accountKeys.byAgent });
    },
  };
}

export function developmentAccountAddress(serviceId: string): AccountAddress<DevelopmentAccountView> {
  return {
    path: `/external-services/services/${serviceId}/development/account`,
    key: accountKeys.development(serviceId),
  };
}

export function yourAccountsHref(serviceId?: string): string {
  return serviceId ? `/accounts?service=${encodeURIComponent(serviceId)}` : '/accounts';
}

export function useYourAccounts() {
  return createAppQuery(() => ({
    queryKey: accountKeys.all,
    queryFn: () => api.get<AccountView[]>(ACCOUNTS),
  }));
}

export function useAgentAccounts() {
  return createAppQuery(() => ({
    queryKey: accountKeys.byAgent,
    queryFn: () => api.get<AgentAccounts[]>(`${ACCOUNTS}/agents`),
    reconcile: 'agentId',
  }));
}

export function useAccount<View extends AccountView>(address: () => AccountAddress<View>, enabled: () => boolean) {
  return createAppQuery(() => ({
    queryKey: address().key,
    queryFn: () => api.get<View>(address().path),
    enabled: enabled(),
    retry: false,
  }));
}

export function useYourAccount(serviceId: () => string, enabled: () => boolean) {
  return useAccount(() => yourAccountAddress(serviceId()), enabled);
}

export function callAccountForm(
  address: Pick<AccountAddress<AccountView>, 'path'>,
  route: 'options' | 'info' | 'buttons',
  name: string,
  body: { values: ConfigurationValues; query?: string; item?: string }
): Promise<unknown> {
  return api.post<unknown>(`${address.path}/${route}/${encodeURIComponent(name)}`, body);
}

function useAccountMutation<View extends AccountView, Input>(
  address: () => AccountAddress<View>,
  request: (input: Input) => Promise<View>
) {
  const qc = useQueryClient();
  return createMutation(() => ({
    mutationFn: request,
    onSuccess: (view: View) => {
      qc.setQueryData(address().key, view);
      address().stored?.(qc, view);
    },
  }));
}

export function useSaveAccount<View extends AccountView>(address: () => AccountAddress<View>) {
  return useAccountMutation(address, (values: ConfigurationValues) =>
    api.put<View>(`${address().path}/configuration`, { values })
  );
}

export function useRemoveAccount<View extends AccountView>(address: () => AccountAddress<View>) {
  return useAccountMutation(address, (_: undefined) => api.delete<View>(`${address().path}/configuration`));
}

export function useRotateAccount<View extends AccountView>(address: () => AccountAddress<View>) {
  return useAccountMutation(address, (target: RotateTarget) =>
    api.post<View>(`${address().path}/configuration/rotate`, target)
  );
}

export function useRetryAccountHook<View extends AccountView>(address: () => AccountAddress<View>) {
  return useAccountMutation(address, (_: undefined) =>
    api.post<View>(`${address().path}/configuration/hook/retry`, {})
  );
}

export function useDiscardAccountHook<View extends AccountView>(address: () => AccountAddress<View>) {
  return useAccountMutation(address, (_: undefined) =>
    api.post<View>(`${address().path}/configuration/hook/discard`, {})
  );
}

export function useForgetAccountConnection<View extends AccountView>(address: () => AccountAddress<View>) {
  return useAccountMutation(address, (fieldKey: string) =>
    api.delete<View>(`${address().path}/oauth/${encodeURIComponent(fieldKey)}`)
  );
}

export function useTestWithMyAccount(serviceId: () => string) {
  return useAccountMutation(
    () => developmentAccountAddress(serviceId()),
    (_: undefined) => api.post<DevelopmentAccountView>(`${developmentAccountAddress(serviceId()).path}/tester`, {})
  );
}

export function startAccountConnection(
  address: Pick<AccountAddress<AccountView>, 'path'>,
  fieldKey: string,
  returnTo: string
): Promise<{ authorizeUrl: string }> {
  return api.post<{ authorizeUrl: string }>(`${address.path}/oauth/${encodeURIComponent(fieldKey)}/start`, {
    returnTo,
  });
}
