import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeOAuthClient {
  clientId: string;
  clientSecret: string;
}

export interface TokenRequest {
  authorization: string | undefined;
  form: Record<string, string>;
}

interface IssuedCode {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  account: string;
}

export interface FakeOAuthProvider {
  url: string;
  authorizeUrl: string;
  tokenUrl: string;
  userinfoUrl: string;
  tokenRequests: TokenRequest[];
  signInAs(account: string): void;
  issueTokensLasting(seconds: number): void;
  issueBareTokens(bare: boolean): void;
  answerTokensAfter(ms: number): void;
  revokeGrants(): void;
  failTokenRequests(failing: boolean): void;
  refreshRequests(): TokenRequest[];
  issuedAccessTokens(): string[];
  close(): Promise<void>;
}

async function bodyOf(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

function clientOf(request: TokenRequest): FakeOAuthClient | null {
  const basic = /^Basic (.+)$/.exec(request.authorization ?? '')?.[1];
  if (basic) {
    const [id = '', secret = ''] = Buffer.from(basic, 'base64').toString('utf8').split(':');
    return { clientId: decodeURIComponent(id), clientSecret: decodeURIComponent(secret) };
  }
  const { client_id: clientId, client_secret: clientSecret } = request.form;
  return clientId === undefined ? null : { clientId, clientSecret: clientSecret ?? '' };
}

export async function startFakeOAuthProvider(client: FakeOAuthClient): Promise<FakeOAuthProvider> {
  const codes = new Map<string, IssuedCode>();
  const accessTokens = new Map<string, string>();
  const refreshTokens = new Map<string, string>();
  const tokenRequests: TokenRequest[] = [];
  let account = 'ada@example-org.com';
  let lifetimeSeconds = 3600;
  let delayMs = 0;
  let failing = false;
  let bare = false;

  const issue = (response: ServerResponse, holder: string, scope: string) => {
    const accessToken = `access-${randomBytes(8).toString('hex')}`;
    const refreshToken = `refresh-${randomBytes(8).toString('hex')}`;
    accessTokens.set(accessToken, holder);
    if (!bare) refreshTokens.set(refreshToken, holder);
    json(response, 200, {
      access_token: accessToken,
      ...(bare ? {} : { refresh_token: refreshToken, expires_in: lifetimeSeconds }),
      token_type: 'Bearer',
      scope,
      user: { email: holder },
    });
  };

  const refresh = (form: Record<string, string>, response: ServerResponse) => {
    const holder = refreshTokens.get(form.refresh_token ?? '');
    if (holder === undefined) return json(response, 400, { error: 'invalid_grant' });
    refreshTokens.delete(form.refresh_token ?? '');
    issue(response, holder, 'journal.read journal.write');
  };

  const authorize = (url: URL, response: ServerResponse) => {
    const params = url.searchParams;
    const redirectUri = params.get('redirect_uri') ?? '';
    if (params.get('client_id') !== client.clientId || params.get('code_challenge_method') !== 'S256') {
      return json(response, 400, { error: 'invalid_request' });
    }
    const code = `code-${randomBytes(8).toString('hex')}`;
    codes.set(code, {
      clientId: client.clientId,
      redirectUri,
      codeChallenge: params.get('code_challenge') ?? '',
      scope: params.get('scope') ?? '',
      account,
    });
    const back = new URL(redirectUri);
    back.searchParams.set('code', code);
    back.searchParams.set('state', params.get('state') ?? '');
    response.writeHead(302, { location: back.toString() });
    response.end();
  };

  const token = async (request: IncomingMessage, response: ServerResponse) => {
    const form = Object.fromEntries(new URLSearchParams(await bodyOf(request)));
    const received = { authorization: request.headers.authorization, form };
    tokenRequests.push(received);
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (failing) return json(response, 503, { error: 'temporarily_unavailable' });
    const issued = codes.get(form.code ?? '');
    codes.delete(form.code ?? '');
    const caller = clientOf(received);
    if (caller?.clientId !== client.clientId || caller.clientSecret !== client.clientSecret) {
      return json(response, 401, { error: 'invalid_client' });
    }
    if (form.grant_type === 'refresh_token') return refresh(form, response);
    const verifier = form.code_verifier ?? '';
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    if (
      form.grant_type !== 'authorization_code' ||
      !issued ||
      issued.redirectUri !== form.redirect_uri ||
      issued.codeChallenge !== challenge
    ) {
      return json(response, 400, { error: 'invalid_grant' });
    }
    issue(response, issued.account, issued.scope);
  };

  const userinfo = (request: IncomingMessage, response: ServerResponse) => {
    const accessToken = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? '';
    const holder = accessTokens.get(accessToken);
    if (!holder) return json(response, 401, { error: 'invalid_token' });
    json(response, 200, { profile: { name: holder } });
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method === 'GET' && url.pathname === '/authorize') return authorize(url, response);
    if (request.method === 'POST' && url.pathname === '/token') return void token(request, response);
    if (request.method === 'GET' && url.pathname === '/userinfo') return userinfo(request, response);
    json(response, 404, { error: 'not_found' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url: base,
    authorizeUrl: `${base}/authorize`,
    tokenUrl: `${base}/token`,
    userinfoUrl: `${base}/userinfo`,
    tokenRequests,
    signInAs: (next) => {
      account = next;
    },
    issueTokensLasting: (seconds) => {
      lifetimeSeconds = seconds;
    },
    issueBareTokens: (next) => {
      bare = next;
    },
    answerTokensAfter: (ms) => {
      delayMs = ms;
    },
    revokeGrants: () => refreshTokens.clear(),
    failTokenRequests: (next) => {
      failing = next;
    },
    refreshRequests: () => tokenRequests.filter((request) => request.form.grant_type === 'refresh_token'),
    issuedAccessTokens: () => [...accessTokens.keys()],
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
