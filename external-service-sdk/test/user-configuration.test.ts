import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';

import {
  allowAll,
  defineService,
  route,
  upstream,
  type FormHandlerContext,
  type Route,
  type Secret,
  type ServiceDefinition,
} from '@opsiforce/external-service-sdk';
import {
  createFileServiceRecords,
  createServiceHttpServer,
  gatewayConfigurations,
  mintCallerIdentity,
  verifyCallerIdentity,
  type CallerIdentity,
} from '@opsiforce/external-service-sdk/server';
import { testService } from '@opsiforce/external-service-sdk/testing';

import { githubManifest, projectConfiguration, serviceConfiguration } from './support/github.ts';

const gatewayKey = 'gw-default-pod-key-0123456789';
const accountsLink = 'https://opsiforce.example.com/accounts?service=svc-1';
const bob = { user: 'user_bob', name: 'Bob' };
const ada = { user: 'user_ada', name: 'Ada' };

const caller: CallerIdentity = {
  kind: 'call',
  tenantId: 't-1',
  projectId: 'p-1',
  projectEnvironmentId: 'pe-1',
  environment: 'default',
};

const userForm = [
  { key: 'workspace', type: 'text', label: 'Workspace' },
  { key: 'personalToken', type: 'secret', label: 'Your token', required: true },
];

function personalWith(routes: readonly Route[], definition: Partial<Omit<ServiceDefinition, 'routes'>> = {}) {
  return defineService({ manifest: { ...githubManifest(), mode: 'personal', userForm }, routes, ...definition });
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

type Account = { owner: { user: string; name: string } | null } & (
  | { userConfiguration: Record<string, unknown> }
  | { userConfiguration: null; withheld: string; missing?: string[] }
);

function connectedAs(owner: { user: string; name: string }, token: string): Account {
  return { owner, userConfiguration: { workspace: owner.name, personalToken: token } };
}

async function fakeGateway(t: TestContext, accountOf: (asked: CallerIdentity | null) => Account) {
  const asked: (CallerIdentity | null)[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const identity = request.headers['x-opsiforce-caller'] as string | undefined;
    const seen = identity === undefined ? null : (verifyCallerIdentity(identity, gatewayKey) ?? null);
    asked.push(seen);
    const account = accountOf(seen);
    const { missing, ...rest } = account as Account & { missing?: string[] };
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        serviceConfiguration,
        projectConfiguration: seen?.projectEnvironmentId === undefined ? null : projectConfiguration,
        missing: { serviceForm: [], projectForm: [], userForm: missing ?? [] },
        ...rest,
        accountsLink,
      })
    );
  });
  return { asked, url: `${await listening(t, server)}/api/gateway` };
}

function call(url: string, as: CallerIdentity = caller, path = '/whoami') {
  return fetch(`${url}${path}`, { headers: { 'x-opsiforce-caller': mintCallerIdentity(as, gatewayKey) } });
}

function sendHook(url: string, hook: string, as: CallerIdentity) {
  return fetch(`${url}/.well-known/opsiforce/hooks/${hook}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-opsiforce-caller': mintCallerIdentity(as, gatewayKey) },
    body: JSON.stringify({ previous: null, current: null }),
  });
}

function whoami(seen: unknown[]) {
  return route('GET /whoami', {
    summary: 'Who am I',
    allowedBy: [],
    check: allowAll,
    handle: (_request, ctx) => {
      seen.push({
        workspace: ctx.userConfiguration.workspace,
        token: (ctx.userConfiguration.personalToken as Secret).reveal(),
      });
      return Response.json({ ok: true });
    },
  });
}

async function servedPod(t: TestContext, gatewayUrl: string, definition: Partial<ServiceDefinition> = {}) {
  const seen: unknown[] = [];
  const recordsFile = join(mkdtempSync(join(tmpdir(), 'records-')), 'data', 'service-records.db');
  const records = createFileServiceRecords({ file: recordsFile });
  const { server, service } = createServiceHttpServer(personalWith([whoami(seen)], definition), {
    gatewayKey,
    stateFile: join(mkdtempSync(join(tmpdir(), 'service-state-')), 'service-state.db'),
    records,
    configurations: gatewayConfigurations({ url: gatewayUrl, gatewayKey }),
  });
  const storedOwners = () => {
    records.flush();
    const database = new DatabaseSync(recordsFile, { readOnly: true });
    try {
      return database
        .prepare('SELECT owner FROM calls ORDER BY id')
        .all()
        .map((row) => row.owner);
    } finally {
      database.close();
    }
  };
  return { seen, service, storedOwners, url: await listening(t, server) };
}

test('route code reads the Project owner’s User configuration, its secrets wrapped', async (t) => {
  const gateway = await fakeGateway(t, () => connectedAs(bob, 'bob-token'));
  const pod = await servedPod(t, gateway.url);

  const answer = await call(pod.url);

  assert.equal(answer.status, 200);
  assert.deepEqual(pod.seen, [{ workspace: 'Bob', token: 'bob-token' }]);
});

test('the Call log records whose account each call used', async (t) => {
  const gateway = await fakeGateway(t, (asked) =>
    asked?.projectEnvironmentId === 'pe-2'
      ? { owner: ada, userConfiguration: null, withheld: 'not-connected' }
      : connectedAs(bob, 'bob-token')
  );
  const pod = await servedPod(t, gateway.url);

  await call(pod.url);
  await call(pod.url, { ...caller, projectEnvironmentId: 'pe-2' });

  assert.deepEqual(pod.storedOwners(), ['user_bob', 'user_ada']);
});

for (const [withheld, why] of [
  ['not-connected', 'this Project uses Bob’s, which is not connected'],
  ['reconnect-required', 'this Project uses Bob’s, whose sign-in has expired'],
  ['owner-not-allowed', 'this Project uses Bob’s, and Bob is no longer allowed to use GitHub'],
  ['owner-not-member', 'this Project uses Bob’s, and Bob is no longer a member of this Organization'],
] as const) {
  test(`a withheld account (${withheld}) is refused before route code, naming the owner and Your accounts`, async (t) => {
    const gateway = await fakeGateway(t, () => ({ owner: bob, userConfiguration: null, withheld }));
    const pod = await servedPod(t, gateway.url);

    const answer = await call(pod.url);

    assert.equal(answer.status, 403);
    assert.deepEqual(await answer.json(), {
      outcome: 'not connected',
      message: `Reconnect your GitHub account: ${why}. ${accountsLink}`,
      setting: null,
      link: accountsLink,
    });
    assert.deepEqual(pod.seen, []);
  });
}

test('an account missing a required field is refused naming that field', async (t) => {
  const gateway = await fakeGateway(t, () => ({
    owner: bob,
    userConfiguration: null,
    withheld: 'needs-attention',
    missing: ['personalToken'],
  }));
  const pod = await servedPod(t, gateway.url);

  const answer = await call(pod.url);

  assert.equal(answer.status, 403);
  assert.equal(
    ((await answer.json()) as { message: string }).message,
    `Reconnect your GitHub account: this Project uses Bob’s, which is missing "Your token". ${accountsLink}`
  );
  assert.deepEqual(pod.seen, []);
});

test('onUserConfigurationSaved drops the kept configurations of that person’s Projects only', async (t) => {
  const gateway = await fakeGateway(t, (asked) =>
    asked?.projectEnvironmentId === 'pe-2' ? connectedAs(ada, 'ada-token') : connectedAs(bob, 'bob-token')
  );
  const pod = await servedPod(t, gateway.url);
  const adas = { ...caller, projectId: 'p-2', projectEnvironmentId: 'pe-2' };
  await call(pod.url);
  await call(pod.url, adas);

  const hooked = await sendHook(pod.url, 'onUserConfigurationSaved', {
    kind: 'platform',
    tenantId: 't-1',
    user: bob.user,
  });
  const fetchesBefore = gateway.asked.length;
  await call(pod.url);
  await call(pod.url, adas);

  assert.equal(hooked.status, 204);
  assert.deepEqual(
    gateway.asked.slice(fetchesBefore).map((asked) => asked?.projectEnvironmentId),
    ['pe-1']
  );
});

test('a Project-form options call reads the editor’s User configuration, kept apart from the owner’s', async (t) => {
  const seen: unknown[] = [];
  const gateway = await fakeGateway(t, (asked) =>
    asked?.user === ada.user ? connectedAs(ada, 'ada-token') : connectedAs(bob, 'bob-token')
  );
  const pod = await servedPod(t, gateway.url, {
    options: {
      boards: (_draft, ctx: FormHandlerContext) => {
        seen.push((ctx.userConfiguration?.personalToken as Secret | undefined)?.reveal());
        return [];
      },
    },
  });
  const editor: CallerIdentity = { ...caller, kind: 'platform', user: ada.user };

  await call(pod.url);
  const answer = await fetch(`${pod.url}/.well-known/opsiforce/options/boards`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-opsiforce-caller': mintCallerIdentity(editor, gatewayKey) },
    body: JSON.stringify({ form: 'projectForm', values: {}, query: '' }),
  });
  await call(pod.url);

  assert.equal(answer.status, 200);
  assert.deepEqual(seen, ['ada-token']);
  assert.deepEqual(
    gateway.asked.map((asked) => asked?.user ?? null),
    [null, ada.user]
  );
});

test('an upstream’s credentials can come from the owner’s User configuration', async (t) => {
  const sent: (string | undefined)[] = [];
  const upstreamServer = createServer((request, response) => {
    sent.push(request.headers.authorization);
    response.setHeader('content-type', 'application/json');
    response.end('[]');
  });
  const api = upstream({
    name: 'api',
    api: 'Personal API',
    url: await listening(t, upstreamServer),
    credentials: (configurations) => ({
      headers: { authorization: configurations.userConfiguration?.personalToken as Secret },
    }),
  });
  const gateway = await fakeGateway(t, () => connectedAs(bob, 'bob-token'));
  const { server } = createServiceHttpServer(
    personalWith([route('GET /items', { summary: 'Items', allowedBy: [], check: allowAll, to: api })]),
    {
      gatewayKey,
      stateFile: join(mkdtempSync(join(tmpdir(), 'service-state-')), 'service-state.db'),
      configurations: gatewayConfigurations({ url: gateway.url, gatewayKey }),
    }
  );

  const answer = await call(await listening(t, server), caller, '/items');

  assert.equal(answer.status, 200);
  assert.deepEqual(sent, ['bob-token']);
});

test('the test kit hands route code the User configuration it is given, and refuses the call without one', async () => {
  const seen: unknown[] = [];
  const connectedKit = testService(personalWith([whoami(seen)]), {
    serviceConfiguration,
    projectConfiguration,
    userConfiguration: { workspace: 'Mine', personalToken: 'my-token' },
  });
  const unconnectedKit = testService(personalWith([whoami(seen)]), { serviceConfiguration, projectConfiguration });

  const connected = await connectedKit.fetch('/whoami');
  const unconnected = await unconnectedKit.fetch('/whoami');

  assert.equal(connected.status, 200);
  assert.deepEqual(seen, [{ workspace: 'Mine', token: 'my-token' }]);
  assert.equal(unconnected.status, 403);
  assert.match(((await unconnected.json()) as { message: string }).message, /^Reconnect your GitHub account/);
});

test('a Shared service’s routes see no User configuration and are never refused for one', async (t) => {
  const seen: unknown[] = [];
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ serviceConfiguration, projectConfiguration, missing: {} }));
  });
  const gatewayUrl = await listening(t, server);
  const shared = defineService({
    manifest: githubManifest(),
    routes: [
      route('GET /whoami', {
        summary: 'Who am I',
        allowedBy: [],
        check: allowAll,
        handle: (_request, ctx) => {
          seen.push(ctx.userConfiguration);
          return Response.json({ ok: true });
        },
      }),
    ],
  });
  const { server: pod } = createServiceHttpServer(shared, {
    gatewayKey,
    stateFile: join(mkdtempSync(join(tmpdir(), 'service-state-')), 'service-state.db'),
    configurations: gatewayConfigurations({ url: gatewayUrl, gatewayKey }),
  });

  const answer = await call(await listening(t, pod));

  assert.equal(answer.status, 200);
  assert.deepEqual(seen, [{}]);
});

test('a records file written before owners were kept gains the owner column when the SDK opens it', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'records-')), 'service-records.db');
  const older = new DatabaseSync(file);
  older.exec(`CREATE TABLE calls (
    id INTEGER PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, time TEXT NOT NULL, caller_kind TEXT NOT NULL,
    project_id TEXT, project_environment_id TEXT, environment TEXT, method TEXT NOT NULL, path TEXT NOT NULL,
    route TEXT, outcome TEXT NOT NULL, reason TEXT, status INTEGER NOT NULL, bytes_in INTEGER NOT NULL,
    bytes_out INTEGER NOT NULL, duration_ms INTEGER NOT NULL, notes TEXT NOT NULL
  ) STRICT; PRAGMA user_version = 2;`);
  older.close();
  const records = createFileServiceRecords({ file });

  records.call({
    requestId: 'r-1',
    time: new Date().toISOString(),
    callerKind: 'call',
    projectId: 'p-1',
    projectEnvironmentId: 'pe-1',
    environment: 'default',
    owner: bob.user,
    method: 'GET',
    path: '/whoami',
    route: null,
    outcome: 'handled',
    reason: null,
    status: 200,
    bytesIn: 0,
    bytesOut: 0,
    durationMs: 1,
    notes: {},
  });
  records.flush();
  records.close();

  const reopened = new DatabaseSync(file, { readOnly: true });
  try {
    assert.deepEqual({ ...reopened.prepare('SELECT owner FROM calls').get() }, { owner: bob.user });
    assert.deepEqual({ ...reopened.prepare('PRAGMA user_version').get() }, { user_version: 3 });
  } finally {
    reopened.close();
  }
});

async function accountsGateway(t: TestContext, accountOf: (user: string) => Account & { missing?: string[] }) {
  const asked: string[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const path = request.url ?? '';
    asked.push(path);
    const user = /\/configuration\/users\/([^/?]+)$/.exec(path)?.[1];
    response.setHeader('content-type', 'application/json');
    if (user === undefined) {
      response.end(JSON.stringify({ serviceConfiguration, projectConfiguration: null, missing: {} }));
      return;
    }
    const { missing, ...account } = accountOf(decodeURIComponent(user));
    response.end(JSON.stringify({ ...account, missing: { userForm: missing ?? [] } }));
  });
  return { asked, url: `${await listening(t, server)}/api/gateway` };
}

test('a service reads one person’s User configuration by id, its secrets wrapped, and keeps it five seconds', async (t) => {
  const gateway = await accountsGateway(t, (user) =>
    user === bob.user ? connectedAs(bob, 'bob-token') : connectedAs(ada, 'ada-token')
  );
  const pod = await servedPod(t, gateway.url);

  const bobs = await pod.service.userConfiguration(bob.user);
  await pod.service.userConfiguration(bob.user);
  const adas = await pod.service.userConfiguration(ada.user);

  assert.equal(bobs?.workspace, 'Bob');
  assert.equal((bobs?.personalToken as Secret).reveal(), 'bob-token');
  assert.equal((adas?.personalToken as Secret).reveal(), 'ada-token');
  assert.deepEqual(gateway.asked, [
    '/api/gateway/configuration/users/user_bob',
    '/api/gateway/configuration/users/user_ada',
  ]);
});

test('a person’s withheld User configuration reads as null', async (t) => {
  const gateway = await accountsGateway(t, () => ({
    owner: bob,
    userConfiguration: null,
    withheld: 'owner-not-member',
  }));
  const pod = await servedPod(t, gateway.url);

  assert.equal(await pod.service.userConfiguration(bob.user), null);
});

test('onUserConfigurationSaved drops that person’s kept User configuration only', async (t) => {
  let bobsToken = 'bob-token';
  const gateway = await accountsGateway(t, (user) =>
    user === bob.user ? connectedAs(bob, bobsToken) : connectedAs(ada, 'ada-token')
  );
  const pod = await servedPod(t, gateway.url);
  await pod.service.userConfiguration(bob.user);
  await pod.service.userConfiguration(ada.user);

  bobsToken = 'bob-token-2';
  const hooked = await sendHook(pod.url, 'onUserConfigurationSaved', {
    kind: 'platform',
    tenantId: 't-1',
    user: bob.user,
  });
  const bobs = await pod.service.userConfiguration(bob.user);
  await pod.service.userConfiguration(ada.user);

  assert.equal(hooked.status, 204);
  assert.equal((bobs?.personalToken as Secret).reveal(), 'bob-token-2');
  assert.deepEqual(
    gateway.asked.filter((path) => path.includes('/users/')),
    [
      '/api/gateway/configuration/users/user_bob',
      '/api/gateway/configuration/users/user_ada',
      '/api/gateway/configuration/users/user_bob',
    ]
  );
});

test('the test kit lists each Project configuration’s owner and hands out the User configurations it is given', async () => {
  const kit = testService(personalWith([]), {
    serviceConfiguration,
    projectConfigurations: [
      { projectId: 'p-1', projectEnvironmentId: 'pe-1', projectConfiguration, owner: bob.user },
      { projectId: 'p-2', projectEnvironmentId: 'pe-2', projectConfiguration },
    ],
    userConfigurations: {
      [bob.user]: { workspace: 'Bob', personalToken: 'bob-token' },
      [ada.user]: { workspace: 'Ada' },
    },
  });

  const listed = await kit.service.projectConfigurations();
  const bobs = await kit.service.userConfiguration(bob.user);

  assert.deepEqual(
    listed.map((entry) => entry.owner),
    [bob.user, null]
  );
  assert.equal((bobs?.personalToken as Secret).reveal(), 'bob-token');
  assert.equal(await kit.service.userConfiguration(ada.user), null);
  assert.equal(await kit.service.userConfiguration('user_nobody'), null);
});
