import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  defineService,
  pickerIncludes,
  type Secret,
  type ServiceDefinition,
  type UserSelection,
} from '@opsiforce/external-service-sdk';
import {
  createMemoryServiceState,
  createServicePipeline,
  mintCallerIdentity,
  verifyCallerIdentity,
  withAtomicUpdate,
  type CallerIdentity,
  type CallRow,
} from '@opsiforce/external-service-sdk/server';
import {
  staticConfigurations,
  testGatewayKey,
  testService,
  testServiceCaller,
} from '@opsiforce/external-service-sdk/testing';

import { assertAccepted, assertRefused } from './support/check.ts';
import type { JsonObject } from './support/fixtures.ts';

const all: UserSelection = { mode: 'all' };

function makaraManifest(): JsonObject {
  return {
    sdk: 2,
    displayName: 'Makara',
    description: 'Environments with their own credentials; a Project picks one.',
    serviceForm: [
      {
        key: 'environments',
        type: 'list',
        label: 'Environments',
        item: [
          { key: 'name', type: 'text', label: 'Name', required: true },
          { key: 'canRead', type: 'users', label: 'Can read', default: all },
          { key: 'canWrite', type: 'users', label: 'Can write' },
        ],
      },
    ],
    projectForm: [
      {
        key: 'environment',
        type: 'select',
        label: 'Environment',
        required: true,
        options: { serviceConfiguration: 'environments', labelKey: 'name' },
      },
      {
        key: 'access',
        type: 'select',
        label: 'Access',
        required: true,
        options: { call: 'access', dependsOn: ['environment'] },
      },
    ],
  };
}

interface Environment {
  id: string;
  name: string;
  canRead?: UserSelection;
  canWrite?: UserSelection;
}

const makaraServiceConfiguration = {
  environments: [
    { id: 'dev', name: 'Dev', canRead: all, canWrite: all },
    { id: 'prod', name: 'prod', canRead: all, canWrite: { mode: 'selected', userIds: ['alice', 'carol'] } },
  ],
};

function itemOf(list: unknown, id: unknown): Environment | undefined {
  return Array.isArray(list) ? (list as Environment[]).find((item) => item.id === id) : undefined;
}

const allowed = (env: Environment, user: string | null, access: unknown) =>
  pickerIncludes(access === 'write' ? env.canWrite : env.canRead, user);

function makara(definition: Partial<Omit<ServiceDefinition, 'routes' | 'manifest'>> = {}) {
  return defineService({
    manifest: makaraManifest(),
    routes: [],
    options: {
      access: (draft, ctx) => {
        const env = itemOf(ctx.serviceConfiguration.environments, draft.values.environment);
        return ['read', 'write']
          .filter((access) => env !== undefined && allowed(env, ctx.user, access))
          .map((access) => ({ value: access, label: access }));
      },
    },
    canAccessProject: (projectConfiguration, ctx) => {
      const env = itemOf(ctx.serviceConfiguration.environments, projectConfiguration.environment);
      return env && allowed(env, ctx.user, projectConfiguration.access)
        ? ctx.allow()
        : ctx.notAllowed({
            setting: 'access',
            message: `This Project writes to ${env?.name ?? 'an environment'}, which you may not write to.`,
          });
    },
    ...definition,
  });
}

function post(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

test('a User picker is accepted in the Service form, at the top and inside list items', () => {
  const manifest = makaraManifest();
  (manifest.serviceForm as JsonObject[]).push({ key: 'admins', type: 'users', label: 'Admins', required: true });
  assertAccepted(manifest);
});

test('a User picker in the Project form is refused, naming the field', () => {
  const top = makaraManifest();
  (top.projectForm as JsonObject[]).push({ key: 'reviewers', type: 'users', label: 'Reviewers' });
  assertRefused(top, 'projectForm[2].type', /"reviewers" is a User picker.*never in the Project form/);

  const inItem = makaraManifest();
  (inItem.projectForm as JsonObject[]).push({
    key: 'repositories',
    type: 'list',
    label: 'Repositories',
    item: [{ key: 'owners', type: 'users', label: 'Owners' }],
  });
  assertRefused(inItem, 'projectForm[2].item[0].type', /"owners" is a User picker/);
});

test('a User picker takes only the props of its kind and a well-formed default', () => {
  const placeholder = makaraManifest();
  (placeholder.serviceForm as JsonObject[]).push({ key: 'admins', type: 'users', placeholder: 'Pick' });
  assertRefused(placeholder, 'serviceForm[1]', /not a property of this field type: placeholder/);

  const badDefault = makaraManifest();
  (badDefault.serviceForm as JsonObject[]).push({ key: 'admins', type: 'users', default: { mode: 'me' } });
  assertRefused(badDefault, 'serviceForm[1].default.mode', /./);
});

test('pickerIncludes: all includes anyone, selected only the listed ids, anything else no one', () => {
  assert.equal(pickerIncludes({ mode: 'all' }, 'bob'), true);
  assert.equal(pickerIncludes({ mode: 'selected', userIds: ['alice'] }, 'alice'), true);
  assert.equal(pickerIncludes({ mode: 'selected', userIds: ['alice'] }, 'bob'), false);
  assert.equal(pickerIncludes(undefined, 'bob'), false);
  assert.equal(pickerIncludes(null, 'bob'), false);
  assert.equal(pickerIncludes({ mode: 'selected' } as unknown as UserSelection, 'bob'), false);
  assert.equal(pickerIncludes('all' as unknown as UserSelection, 'bob'), false);
  assert.equal(pickerIncludes({ mode: 'all' }, null), false);
});

test('a platform Caller identity carries the user; a call that names a person is refused', () => {
  const platform = mintCallerIdentity({ kind: 'platform', tenantId: 't1', user: 'bob' }, testGatewayKey);
  assert.deepEqual(verifyCallerIdentity(platform, testGatewayKey), { kind: 'platform', tenantId: 't1', user: 'bob' });

  const call = mintCallerIdentity({ ...testServiceCaller, kind: 'call', user: 'bob' }, testGatewayKey);
  assert.equal(verifyCallerIdentity(call, testGatewayKey), undefined);
});

test('a platform Caller identity names the form it calls; a call that names a form is refused', () => {
  const platform = mintCallerIdentity(
    { kind: 'platform', tenantId: 't1', user: 'bob', form: 'projectForm' },
    testGatewayKey
  );
  assert.deepEqual(verifyCallerIdentity(platform, testGatewayKey), {
    kind: 'platform',
    tenantId: 't1',
    user: 'bob',
    form: 'projectForm',
  });

  const call = mintCallerIdentity({ ...testServiceCaller, kind: 'call', form: 'projectForm' }, testGatewayKey);
  assert.equal(verifyCallerIdentity(call, testGatewayKey), undefined);
});

test('Makara: the Access options offer write on prod only to people its picker lists', async () => {
  const asked = async (user: string) => {
    const kit = testService(makara(), { serviceConfiguration: makaraServiceConfiguration, user });
    const answer = await kit.fetch(
      '/.well-known/opsiforce/options/access',
      post({ form: 'projectForm', values: { environment: 'prod' } })
    );
    return ((await answer.json()) as { value: string }[]).map((option) => option.value);
  };
  assert.deepEqual(await asked('bob'), ['read']);
  assert.deepEqual(await asked('alice'), ['read', 'write']);
});

test('Makara: canAccessProject refuses write to prod for Bob and allows his write to Dev', async () => {
  const kit = testService(makara(), { serviceConfiguration: makaraServiceConfiguration });

  assert.deepEqual(
    await kit.canAccessProject({ user: 'bob', projectConfiguration: { environment: 'prod', access: 'write' } }),
    { allowed: false, setting: 'access', message: 'This Project writes to prod, which you may not write to.' }
  );
  assert.deepEqual(
    await kit.canAccessProject({ user: 'bob', projectConfiguration: { environment: 'dev', access: 'write' } }),
    { allowed: true }
  );
  assert.deepEqual(
    await kit.canAccessProject({ user: 'alice', projectConfiguration: { environment: 'prod', access: 'write' } }),
    { allowed: true }
  );
});

test('testService.canAccessProject asks against a Service configuration given for the question', async () => {
  const kit = testService(makara(), { serviceConfiguration: makaraServiceConfiguration });
  const answer = await kit.canAccessProject({
    user: 'bob',
    projectConfiguration: { environment: 'prod', access: 'write' },
    serviceConfiguration: { environments: [{ id: 'prod', name: 'prod', canRead: all, canWrite: all }] },
  });
  assert.deepEqual(answer, { allowed: true });
});

test('form handlers and hooks see the user of the platform Caller identity, or null', async () => {
  const seen: (string | null)[] = [];
  const service = makara({
    info: {
      who: (_draft, ctx) => {
        seen.push(ctx.user);
        return { text: 'ok' };
      },
    },
    hooks: {
      onProjectConfigurationSaved: (_change, ctx) => {
        seen.push(ctx.user);
      },
    },
  });
  const withUser = testService(service, { serviceConfiguration: makaraServiceConfiguration, user: 'bob' });
  await withUser.fetch('/.well-known/opsiforce/info/who', post({ form: 'projectForm', values: {} }));
  await withUser.fetch('/.well-known/opsiforce/hooks/onProjectConfigurationSaved', post({ current: {} }));
  const without = testService(service, { serviceConfiguration: makaraServiceConfiguration });
  await without.fetch('/.well-known/opsiforce/info/who', post({ form: 'projectForm', values: {} }));
  assert.deepEqual(seen, ['bob', 'bob', null]);
});

test('a service without canAccessProject allows anyone', async () => {
  const kit = testService(makara({ canAccessProject: undefined }));
  assert.deepEqual(await kit.canAccessProject({ user: 'bob', projectConfiguration: {} }), { allowed: true });
});

test('canAccessProject fails closed on a throw, a wrong answer or an over-long message', async () => {
  const failing = async (canAccessProject: ServiceDefinition['canAccessProject']) =>
    testService(makara({ canAccessProject })).canAccessProject({ user: 'bob', projectConfiguration: {} });

  assert.deepEqual(
    await failing(() => {
      throw new Error('boom');
    }),
    { failed: true, reason: 'canAccessProject threw: boom' }
  );
  assert.deepEqual(await failing(() => ({ verdict: 'allow' }) as never), {
    failed: true,
    reason: 'canAccessProject returned neither ctx.allow() nor ctx.notAllowed(…)',
  });
  assert.deepEqual(await failing((_configuration, ctx) => ctx.notAllowed({ message: 'x'.repeat(301) })), {
    failed: true,
    reason: 'ctx.notAllowed message is over 300 characters',
  });
});

test('canAccessProject fails closed when its refusal carries a Service-configuration secret', async () => {
  const service = defineService({
    manifest: {
      sdk: 2,
      displayName: 'Keyed',
      description: 'A service with a secret in its Service form.',
      serviceForm: [{ key: 'apiToken', type: 'secret', label: 'API token' }],
    },
    routes: [],
    canAccessProject: (_projectConfiguration, ctx) =>
      ctx.notAllowed({ message: `Ask the owner of ${(ctx.serviceConfiguration.apiToken as Secret).reveal()}.` }),
  });

  const answer = await testService(service, {
    serviceConfiguration: { apiToken: 'tok-0123456789abcdef' },
  }).canAccessProject({
    user: 'bob',
    projectConfiguration: {},
  });

  assert.deepEqual(answer, { failed: true, reason: 'answer contained a secret' });
});

test('canAccessProject fails closed when it takes longer than 5 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = testService(makara({ canAccessProject: () => new Promise(() => undefined) })).canAccessProject({
    user: 'bob',
    projectConfiguration: {},
  });
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(5000);
  assert.deepEqual(await pending, { failed: true, reason: 'canAccessProject took longer than 5 s' });
});

function accessPipeline(rows: CallRow[]) {
  const service = makara();
  return createServicePipeline(service, {
    gatewayKey: testGatewayKey,
    configurations: staticConfigurations({
      manifest: service.manifest,
      serviceConfiguration: makaraServiceConfiguration,
    }),
    upstreams: { runsCredentials: false, send: () => Promise.reject(new Error('no upstream')) },
    state: withAtomicUpdate(createMemoryServiceState()),
    records: { call: (row) => rows.push(row), count: () => undefined },
  });
}

async function askAccess(rows: CallRow[], caller: CallerIdentity, projectConfiguration: unknown) {
  const answer = await accessPipeline(rows).answer({
    method: 'POST',
    target: '/.well-known/opsiforce/access',
    headers: new Headers({ 'x-opsiforce-caller': mintCallerIdentity(caller, testGatewayKey) }),
    body: new Response(JSON.stringify({ projectConfiguration })).body,
  });
  return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
}

const platformCaller = { ...testServiceCaller, kind: 'platform' } as const;

test('the access answer is written to the Call log: allowed, not allowed, failed', async () => {
  const rows: CallRow[] = [];
  await askAccess(rows, { ...platformCaller, user: 'bob' }, { environment: 'dev', access: 'write' });
  await askAccess(rows, { ...platformCaller, user: 'bob' }, { environment: 'prod', access: 'write' });
  await askAccess(rows, platformCaller, { environment: 'dev', access: 'write' });

  assert.deepEqual(
    rows.map((row) => ({ route: row.route, callerKind: row.callerKind, outcome: row.outcome, reason: row.reason })),
    [
      { route: 'access', callerKind: 'platform', outcome: 'handled', reason: null },
      {
        route: 'access',
        callerKind: 'platform',
        outcome: 'not allowed',
        reason: 'This Project writes to prod, which you may not write to.',
      },
      { route: 'access', callerKind: 'platform', outcome: 'failed', reason: 'the access question names no person' },
    ]
  );
});

test('the access question is refused unless the platform asks it for a person, and never reads as allowed', async () => {
  const rows: CallRow[] = [];
  const noUser = await askAccess(rows, platformCaller, {});
  assert.equal(noUser.status, 502);
  assert.equal(noUser.body.allowed, undefined);

  const fromProject = await askAccess(rows, { ...testServiceCaller, kind: 'call' }, {});
  assert.equal(fromProject.status, 404);
  assert.equal(fromProject.body.allowed, undefined);

  const noBody = await accessPipeline(rows).answer({
    method: 'POST',
    target: '/.well-known/opsiforce/access',
    headers: new Headers({
      'x-opsiforce-caller': mintCallerIdentity({ ...platformCaller, user: 'bob' }, testGatewayKey),
    }),
    body: new Response('{"projectConfiguration":"nope"}').body,
  });
  assert.equal(noBody.status, 502);
});

test('an access question meant for another version fails, and every access answer names its manifest', async () => {
  const rows: CallRow[] = [];
  const { manifestHash } = makara();
  const ask = (expected: string) =>
    accessPipeline(rows).answer({
      method: 'POST',
      target: '/.well-known/opsiforce/access',
      headers: new Headers({
        'x-opsiforce-caller': mintCallerIdentity({ ...platformCaller, user: 'alice' }, testGatewayKey),
        'x-opsiforce-expected-manifest': expected,
      }),
      body: new Response(JSON.stringify({ projectConfiguration: { environment: 'dev', access: 'write' } })).body,
    });

  const stale = await ask('another-version');
  const current = await ask(manifestHash);

  assert.equal(stale.status, 502);
  assert.equal(stale.headers.get('x-opsiforce-manifest'), manifestHash);
  assert.equal(((await stale.json()) as { allowed?: boolean }).allowed, undefined);
  assert.equal(current.status, 200);
  assert.equal(current.headers.get('x-opsiforce-manifest'), manifestHash);
  assert.deepEqual(await current.json(), { allowed: true });
});

test('the access question runs before the not-connected and incomplete guards', async () => {
  const rows: CallRow[] = [];
  const service = makara();
  const answer = await createServicePipeline(service, {
    gatewayKey: testGatewayKey,
    configurations: staticConfigurations({ manifest: service.manifest, serviceConfiguration: {} }),
    upstreams: { runsCredentials: false, send: () => Promise.reject(new Error('no upstream')) },
    state: withAtomicUpdate(createMemoryServiceState()),
    records: { call: (row) => rows.push(row), count: () => undefined },
  }).answer({
    method: 'POST',
    target: '/.well-known/opsiforce/access',
    headers: new Headers({
      'x-opsiforce-caller': mintCallerIdentity({ kind: 'platform', tenantId: 't1', user: 'bob' }, testGatewayKey),
    }),
    body: new Response(JSON.stringify({ projectConfiguration: { environment: 'dev', access: 'read' } })).body,
  });
  assert.equal(answer.status, 200);
  assert.deepEqual(await answer.json(), {
    allowed: false,
    setting: 'access',
    message: 'This Project writes to an environment, which you may not write to.',
  });
});
