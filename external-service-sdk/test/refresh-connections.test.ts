import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import {
  allowAll,
  defineService,
  route,
  upstream,
  type OAuthConnection,
  type Route,
  type Secret,
  type Upstream,
} from '@opsiforce/external-service-sdk';
import {
  createFileServiceRecords,
  createServiceHttpServer,
  gatewayConfigurations,
  mintCallerIdentity,
  type CallerIdentity,
} from '@opsiforce/external-service-sdk/server';
import { testService } from '@opsiforce/external-service-sdk/testing';

const gatewayKey = 'gw-refresh-pod-key-0123456789';
const bob = { user: 'user_bob', name: 'Bob' };

const caller: CallerIdentity = {
  kind: 'call',
  tenantId: 't-1',
  projectId: 'p-1',
  projectEnvironmentId: 'pe-1',
  environment: 'default',
};

const clientFields = [
  { key: 'authorizeUrl', type: 'text', label: 'Authorize URL', default: 'https://boards.example.com/authorize' },
  { key: 'tokenUrl', type: 'text', label: 'Token URL', default: 'https://boards.example.com/token' },
  { key: 'clientId', type: 'text', label: 'Client id', required: true },
  { key: 'clientSecret', type: 'secret', label: 'Client secret', required: true },
];

const connectionField = {
  key: 'connection',
  type: 'oauth',
  label: 'Your account',
  required: true,
  authorizeUrl: 'authorizeUrl',
  tokenUrl: 'tokenUrl',
  clientId: 'clientId',
  clientSecret: 'clientSecret',
};

const personalManifest = {
  sdk: 2,
  displayName: 'Boards',
  description: 'Boards a person can see.',
  mode: 'personal',
  serviceForm: clientFields,
  projectForm: [],
  userForm: [connectionField],
};

const sharedManifest = {
  sdk: 2,
  displayName: 'Boards',
  description: 'Boards the Organization can see.',
  serviceForm: [...clientFields, { ...connectionField, label: 'Organization account' }],
  projectForm: [],
};

const serviceClient = { clientId: 'client-1', clientSecret: 'client-secret-1' };

function connection(accessToken: string) {
  return { accessToken, expiresAt: null, scopes: ['read'], accountLabel: 'bob@example.com' };
}

async function listening(t: TestContext, server: Server): Promise<string> {
  const sockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => sockets.add(socket));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

type Answer = (forced: boolean, path: string) => Record<string, unknown>;

async function fakeGateway(t: TestContext, answer: Answer) {
  const asked: string[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = request.url ?? '';
    asked.push(url);
    const { pathname, searchParams } = new URL(url, 'http://gateway.local');
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(answer(searchParams.get('force_refresh') === 'true', pathname)));
  });
  return { asked, url: `${await listening(t, server)}/api/gateway` };
}

function personalAnswer(tokenBefore: string, after: Record<string, unknown>): Answer {
  return (forced) => ({
    serviceConfiguration: serviceClient,
    projectConfiguration: {},
    missing: { serviceForm: [], projectForm: [], userForm: [] },
    owner: bob,
    ...(forced ? after : { userConfiguration: { connection: connection(tokenBefore) } }),
  });
}

async function boardsUpstream(t: TestContext, acceptedToken: string) {
  const sent: string[] = [];
  const server = createServer((request, response) => {
    const authorization = request.headers.authorization ?? '';
    sent.push(authorization);
    response.statusCode = authorization === `Bearer ${acceptedToken}` ? 200 : 401;
    response.setHeader('content-type', 'application/json');
    response.end(response.statusCode === 200 ? '[{"id":"b1"}]' : '{"message":"token rejected"}');
  });
  return { sent, url: await listening(t, server) };
}

function retryingRoute(api: Upstream, refreshes: boolean[]): Route {
  return route('GET /boards', {
    summary: 'Boards',
    allowedBy: [],
    check: allowAll,
    to: api,
    through: async (_request, ctx, forward) => {
      const answer = await forward();
      if (answer.status !== 401) return answer;
      const refreshed = await ctx.refreshConnections();
      refreshes.push(refreshed);
      return refreshed ? forward() : answer;
    },
  });
}

async function servedPod(t: TestContext, manifest: Record<string, unknown>, routes: Route[], gatewayUrl: string) {
  const defined = defineService({ manifest, routes });
  const { server, service } = createServiceHttpServer(defined, {
    gatewayKey,
    stateFile: join(mkdtempSync(join(tmpdir(), 'service-state-')), 'service-state.db'),
    records: createFileServiceRecords({ file: join(mkdtempSync(join(tmpdir(), 'records-')), 'service-records.db') }),
    configurations: gatewayConfigurations({ url: gatewayUrl, gatewayKey }),
  });
  return { service, url: await listening(t, server) };
}

function call(url: string, path = '/boards') {
  return fetch(`${url}${path}`, { headers: { 'x-opsiforce-caller': mintCallerIdentity(caller, gatewayKey) } });
}

function userAccessToken(configurations: { userConfiguration?: unknown }): Secret {
  return (configurations.userConfiguration as { connection: OAuthConnection }).connection.accessToken;
}

test('a route whose upstream rejected the token asks the platform to refresh it and forwards again with the new one', async (t) => {
  const boards = await boardsUpstream(t, 'fresh-token');
  const api = upstream({
    name: 'api',
    api: 'Boards API',
    url: boards.url,
    credentials: (configurations) => ({
      headers: { authorization: `Bearer ${userAccessToken(configurations).reveal()}` },
    }),
  });
  const gateway = await fakeGateway(
    t,
    personalAnswer('stale-token', { userConfiguration: { connection: connection('fresh-token') } })
  );
  const refreshes: boolean[] = [];
  const pod = await servedPod(t, personalManifest, [retryingRoute(api, refreshes)], gateway.url);

  const answer = await call(pod.url);
  const next = await call(pod.url);

  assert.equal(answer.status, 200);
  assert.equal(next.status, 200);
  assert.deepEqual(refreshes, [true]);
  assert.deepEqual(boards.sent, ['Bearer stale-token', 'Bearer fresh-token', 'Bearer fresh-token']);
  assert.deepEqual(gateway.asked, ['/api/gateway/configuration', '/api/gateway/configuration?force_refresh=true']);
});

test('a refresh the provider refused for good resolves false, and the route answers what the upstream said', async (t) => {
  const boards = await boardsUpstream(t, 'fresh-token');
  const api = upstream({
    name: 'api',
    api: 'Boards API',
    url: boards.url,
    credentials: (configurations) => ({
      headers: { authorization: `Bearer ${userAccessToken(configurations).reveal()}` },
    }),
  });
  const gateway = await fakeGateway(
    t,
    personalAnswer('stale-token', { userConfiguration: null, withheld: 'reconnect-required' })
  );
  const refreshes: boolean[] = [];
  const pod = await servedPod(t, personalManifest, [retryingRoute(api, refreshes)], gateway.url);

  const answer = await call(pod.url);
  const next = await call(pod.url);

  assert.equal(answer.status, 401);
  assert.deepEqual(refreshes, [false]);
  assert.equal(next.status, 403);
  assert.match(
    ((await next.json()) as { message: string }).message,
    /^Reconnect your Boards account: .*whose sign-in has expired/
  );
});

test('a Shared service refreshes its Service-form connection, and learns when the Organization must reconnect it', async (t) => {
  const seen: { token: string | null; refreshed: boolean; missing: readonly string[] }[] = [];
  const gateway = await fakeGateway(t, (forced) => ({
    serviceConfiguration: forced ? serviceClient : { ...serviceClient, connection: connection('org-token') },
    projectConfiguration: {},
    missing: { serviceForm: forced ? ['connection'] : [], projectForm: [] },
  }));
  const probe = route('GET /probe', {
    summary: 'Probe',
    allowedBy: [],
    check: allowAll,
    handle: async (_request, ctx) => {
      const refreshed = await ctx.refreshConnections();
      const held = ctx.serviceConfiguration.connection as OAuthConnection | undefined;
      seen.push({ token: held?.accessToken.reveal() ?? null, refreshed, missing: ctx.missingServiceFields });
      return Response.json({});
    },
  });
  const pod = await servedPod(t, sharedManifest, [probe], gateway.url);

  assert.equal((await call(pod.url, '/probe')).status, 200);
  assert.deepEqual(seen, [{ token: null, refreshed: false, missing: ['connection'] }]);
});

test('background work refreshes one person’s connection, or the Service configuration’s, by asking with force_refresh', async (t) => {
  const gateway = await fakeGateway(t, (forced, path) =>
    path.startsWith('/api/gateway/configuration/users/')
      ? { owner: bob, userConfiguration: { connection: connection(forced ? 'fresh-token' : 'stale-token') } }
      : {
          serviceConfiguration: { ...serviceClient, connection: connection(forced ? 'fresh-org' : 'stale-org') },
          projectConfiguration: null,
        }
  );
  const pod = await servedPod(t, personalManifest, [], gateway.url);

  const kept = await pod.service.userConfiguration(bob.user);
  const refreshed = await pod.service.userConfiguration(bob.user, { refresh: true });
  const keptAfter = await pod.service.userConfiguration(bob.user);
  const service = await pod.service.configuration({ refresh: true });

  assert.equal(userAccessToken({ userConfiguration: kept }).reveal(), 'stale-token');
  assert.equal(userAccessToken({ userConfiguration: refreshed }).reveal(), 'fresh-token');
  assert.equal(userAccessToken({ userConfiguration: keptAfter }).reveal(), 'fresh-token');
  assert.equal(service.clientId, 'client-1');
  assert.deepEqual(gateway.asked, [
    '/api/gateway/configuration/users/user_bob',
    '/api/gateway/configuration/users/user_bob?force_refresh=true',
    '/api/gateway/configuration?force_refresh=true',
  ]);
});

test('the test kit answers a refresh with the configurations it is given for after one', async () => {
  const seen: { before: string; after: string | null; refreshed: boolean }[] = [];
  const probe = route('GET /probe', {
    summary: 'Probe',
    allowedBy: [],
    check: allowAll,
    handle: async (_request, ctx) => {
      const before = userAccessToken(ctx).reveal();
      const refreshed = await ctx.refreshConnections();
      const after = (ctx.userConfiguration.connection as OAuthConnection | undefined)?.accessToken.reveal() ?? null;
      seen.push({ before, after, refreshed });
      return Response.json({});
    },
  });
  const kitRefreshedTo = (userConfiguration: Record<string, unknown> | null) =>
    testService(defineService({ manifest: personalManifest, routes: [probe] }), {
      serviceConfiguration: serviceClient,
      projectConfiguration: {},
      userConfiguration: { connection: connection('stale-token') },
      refreshed: { userConfiguration },
    });

  await kitRefreshedTo({ connection: connection('fresh-token') }).fetch('/probe');
  await kitRefreshedTo(null).fetch('/probe');

  assert.deepEqual(seen, [
    { before: 'stale-token', after: 'fresh-token', refreshed: true },
    { before: 'stale-token', after: null, refreshed: false },
  ]);
});

test('a route answer that carries the account’s access token is refused like a secret', async () => {
  const leak = route('GET /leak', {
    summary: 'Leaks the token',
    allowedBy: [],
    check: allowAll,
    handle: (_request, ctx) =>
      Response.json({ token: (ctx.userConfiguration?.connection as OAuthConnection).accessToken.reveal() }),
  });
  const kit = testService(defineService({ manifest: personalManifest, routes: [leak] }), {
    serviceConfiguration: serviceClient,
    projectConfiguration: {},
    userConfiguration: { connection: connection('tok-0123456789abcdef') },
  });

  const answer = await kit.fetch('/leak');

  assert.ok(answer.status >= 500);
  assert.doesNotMatch(await answer.text(), /tok-0123456789abcdef/);
});
