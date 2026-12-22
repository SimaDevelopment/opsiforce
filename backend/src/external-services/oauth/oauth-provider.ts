import { createHash, randomBytes } from 'node:crypto';
import type { OAuthField } from '@opsiforce/external-service-sdk';
import { errorMessage } from '../../common/error-message';
import type { OAuthConnection } from '../configuration/configuration-values';
import { fetchProvider, InternalProviderAddress } from './provider-fetch';

const PROVIDER_TIMEOUT_MS = 10_000;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface OAuthClient {
  authorizeUrl: string;
  tokenUrl: string;
  userinfoUrl: string | null;
  clientId: string;
  clientSecret: string | null;
}

export type OAuthRenewal =
  | { outcome: 'renewed'; connection: OAuthConnection }
  | { outcome: 'refused' }
  | { outcome: 'failed'; reason: string };

export class OAuthProviderError extends Error {
  constructor(
    readonly reason: 'exchange-failed' | 'client-missing',
    message: string,
    readonly providerError: string | null = null
  ) {
    super(message);
  }
}

function base64Url(bytes: Buffer): string {
  return bytes.toString('base64url');
}

export function newStateToken(): string {
  return base64Url(randomBytes(32));
}

export function stateIdOf(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function newCodeVerifier(): string {
  return base64Url(randomBytes(48));
}

function codeChallengeOf(verifier: string): string {
  return base64Url(createHash('sha256').update(verifier).digest());
}

export function providerUrl(value: unknown, fieldKey: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!URL.canParse(text)) {
    throw new OAuthProviderError(
      'client-missing',
      `Set ${fieldKey} in the Service configuration to the provider's address first.`
    );
  }
  const url = new URL(text);
  if (url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)))
    return url.toString();
  throw new OAuthProviderError('client-missing', `${fieldKey} must be an https address.`);
}

export function authorizeAddress(
  field: OAuthField,
  client: OAuthClient,
  request: { state: string; codeVerifier: string; redirectUri: string }
): string {
  const url = new URL(client.authorizeUrl);
  for (const [name, value] of Object.entries(field.authorizeParams ?? {})) url.searchParams.set(name, value);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', client.clientId);
  url.searchParams.set('redirect_uri', request.redirectUri);
  if (field.scopes && field.scopes.length > 0) url.searchParams.set('scope', field.scopes.join(' '));
  url.searchParams.set('state', request.state);
  url.searchParams.set('code_challenge', codeChallengeOf(request.codeVerifier));
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

function basicCredentials(client: OAuthClient): string {
  const encoded = `${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret ?? '')}`;
  return `Basic ${Buffer.from(encoded).toString('base64')}`;
}

async function providerJson(url: string, init: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetchProvider(url, { ...init, signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) }).catch(
    (error: unknown) => {
      if (error instanceof InternalProviderAddress) throw new OAuthProviderError('exchange-failed', error.message);
      throw error;
    }
  );
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new OAuthProviderError('exchange-failed', `${new URL(url).host} answered ${response.status} without JSON`);
  }
  if (!response.ok || typeof body !== 'object' || body === null || Array.isArray(body)) {
    const error = (body as { error?: unknown } | null)?.error;
    const providerError = typeof error === 'string' ? error : null;
    throw new OAuthProviderError(
      'exchange-failed',
      `${new URL(url).host} refused with ${response.status}${providerError === null ? '' : ` ${providerError}`}`,
      providerError
    );
  }
  return body as Record<string, unknown>;
}

export function valueAtPointer(document: unknown, pointer: string): string | null {
  let current: unknown = document;
  for (const token of pointer.split('/').slice(1)) {
    const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
    if (typeof current !== 'object' || current === null) return null;
    current = (current as Record<string, unknown>)[key];
  }
  if (typeof current === 'string' && current !== '') return current;
  return typeof current === 'number' ? String(current) : null;
}

async function accountLabelOf(
  field: OAuthField,
  client: OAuthClient,
  answer: Record<string, unknown>,
  accessToken: string
): Promise<string | null> {
  const label = field.accountLabel;
  if (!label) return null;
  if (client.userinfoUrl === null) return valueAtPointer(answer, label.pointer);
  try {
    const userinfo = await providerJson(client.userinfoUrl, {
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
    });
    return valueAtPointer(userinfo, label.pointer);
  } catch {
    return null;
  }
}

async function tokenAnswer(
  field: OAuthField,
  client: OAuthClient,
  grant: Record<string, string>
): Promise<Record<string, unknown>> {
  const basic = field.tokenAuth === 'basic';
  const body = new URLSearchParams(grant);
  if (!basic) {
    body.set('client_id', client.clientId);
    if (client.clientSecret !== null) body.set('client_secret', client.clientSecret);
  }
  let answer: Record<string, unknown>;
  try {
    answer = await providerJson(client.tokenUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
        ...(basic ? { authorization: basicCredentials(client) } : {}),
      },
      body,
    });
  } catch (error) {
    if (error instanceof OAuthProviderError) throw error;
    throw new OAuthProviderError('exchange-failed', `The token address could not be reached: ${errorMessage(error)}`);
  }
  if (typeof answer.access_token !== 'string' || answer.access_token === '') {
    throw new OAuthProviderError('exchange-failed', 'The provider answered without an access token');
  }
  return answer;
}

function connectionFrom(
  answer: Record<string, unknown>,
  previous: Pick<OAuthConnection, 'refreshToken' | 'scopes' | 'accountLabel'>,
  now: Date
): OAuthConnection {
  const expiresIn = Number(answer.expires_in ?? Number.NaN);
  return {
    accessToken: answer.access_token as string,
    refreshToken: typeof answer.refresh_token === 'string' ? answer.refresh_token : previous.refreshToken,
    expiresAt: Number.isFinite(expiresIn) ? new Date(now.getTime() + expiresIn * 1000).toISOString() : null,
    scopes: typeof answer.scope === 'string' ? answer.scope.split(' ').filter(Boolean) : previous.scopes,
    accountLabel: previous.accountLabel,
  };
}

export async function exchangeCode(
  field: OAuthField,
  client: OAuthClient,
  request: { code: string; codeVerifier: string; redirectUri: string },
  now: Date
): Promise<OAuthConnection> {
  const answer = await tokenAnswer(field, client, {
    grant_type: 'authorization_code',
    code: request.code,
    redirect_uri: request.redirectUri,
    code_verifier: request.codeVerifier,
  });
  const connection = connectionFrom(
    answer,
    { refreshToken: null, scopes: field.scopes ?? [], accountLabel: null },
    now
  );
  return { ...connection, accountLabel: await accountLabelOf(field, client, answer, connection.accessToken) };
}

export async function renewedConnection(
  field: OAuthField,
  client: OAuthClient,
  connection: OAuthConnection,
  now: Date
): Promise<OAuthRenewal> {
  if (connection.refreshToken === null) return { outcome: 'refused' };
  try {
    const answer = await tokenAnswer(field, client, {
      grant_type: 'refresh_token',
      refresh_token: connection.refreshToken,
    });
    return { outcome: 'renewed', connection: connectionFrom(answer, connection, now) };
  } catch (error) {
    if (!(error instanceof OAuthProviderError)) throw error;
    if (error.providerError === 'invalid_grant') return { outcome: 'refused' };
    return { outcome: 'failed', reason: error.message };
  }
}
