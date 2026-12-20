import { resolve } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { externalServiceUserConfigs } from '../../db/schema';
import { UserService } from '../../src/user/user.service';
import { createExternalServicesTestApp, type ExternalServicesTestApp } from '../support/external-services-app';
import { builtInServiceId, tenantAdmin, type PersonFixture } from '../support/external-service-fixtures';
import { addMember, createTenant, type MemberFixture } from '../support/project-fixtures';
import { proxyHeaders } from '../support/proxy-identity';

const PERSONAL_BUILT_INS = resolve(__dirname, 'support/personal-built-ins');
const DIARY = 'fixture-diary';
const ACCOUNTS = '/api/external-services/accounts';

interface DiarySeen {
  fail: boolean;
  hooks: { caller: Record<string, unknown>; previous: string | null; current: string | null }[];
  calls: { user: string | null; form: string; token: unknown }[];
}

function diarySeen(): DiarySeen {
  return ((globalThis as Record<symbol, unknown>)[Symbol.for('opsiforce.test.fixture-diary')] ??= {
    fail: false,
    hooks: [],
    calls: [],
  }) as DiarySeen;
}

type Person = Pick<MemberFixture, 'headers'>;

describe('Your accounts', () => {
  let harness: ExternalServicesTestApp;
  let app: NestFastifyApplication;
  let diaryId: string;
  let ada: PersonFixture;

  beforeAll(async () => {
    harness = await createExternalServicesTestApp({ builtInsDir: PERSONAL_BUILT_INS });
    app = harness.app;
    diaryId = await builtInServiceId(DIARY);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    const tenant = await createTenant(app);
    ada = { ...(await addMember(app, tenant)), tenant };
    const seen = diarySeen();
    seen.fail = false;
    seen.hooks.length = 0;
    seen.calls.length = 0;
  });

  function list(person: Person) {
    return app.inject({ method: 'GET', url: ACCOUNTS, headers: person.headers });
  }

  function read(person: Person) {
    return app.inject({ method: 'GET', url: `${ACCOUNTS}/${diaryId}`, headers: person.headers });
  }

  function save(person: Person, values: Record<string, unknown>) {
    return app.inject({
      method: 'PUT',
      url: `${ACCOUNTS}/${diaryId}/configuration`,
      headers: person.headers,
      payload: { values },
    });
  }

  function remove(person: Person) {
    return app.inject({ method: 'DELETE', url: `${ACCOUNTS}/${diaryId}/configuration`, headers: person.headers });
  }

  function post(person: Person, path: string, payload: Record<string, unknown> = {}) {
    return app.inject({ method: 'POST', url: `${ACCOUNTS}/${diaryId}/${path}`, headers: person.headers, payload });
  }

  async function storedRowOf(person: PersonFixture) {
    const [row] = await db
      .select()
      .from(externalServiceUserConfigs)
      .where(
        and(
          eq(externalServiceUserConfigs.externalServiceId, diaryId),
          eq(externalServiceUserConfigs.tenantId, person.tenant.tenantId),
          eq(externalServiceUserConfigs.userId, person.userId)
        )
      );
    return row;
  }

  async function colleagueOf(person: PersonFixture, permissions?: string[]): Promise<PersonFixture> {
    return { ...(await addMember(app, person.tenant, permissions)), tenant: person.tenant };
  }

  it('lists every Personal service the person may use, Not connected until they fill its User form', async () => {
    const res = await list(ada);

    expect(res.statusCode, res.body).toBe(200);
    const accounts = res.json<{ id: string; mode: string }[]>();
    expect(accounts.every((account) => account.mode === 'personal')).toBe(true);
    expect(accounts.find((account) => account.id === diaryId)).toMatchObject({
      slug: DIARY,
      displayName: 'Fixture Diary',
      status: 'not-connected',
      userForm: expect.arrayContaining([expect.objectContaining({ key: 'apiToken', type: 'secret' })]),
      userConfiguration: { values: {}, missing: ['apiToken'] },
      hookFailure: null,
    });
  });

  it('saves the User configuration sealed, fills generated values and tells the service who saved it', async () => {
    const res = await save(ada, { apiToken: 'ada-diary-token', notebook: 'work' });

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      status: 'connected',
      userConfiguration: {
        values: { apiToken: { stored: true }, notebook: 'work', inboxKey: expect.stringMatching(/^\d{8}$/) },
        missing: [],
      },
      hookFailure: null,
    });
    expect(JSON.stringify(await storedRowOf(ada))).not.toContain('ada-diary-token');
    expect(diarySeen().hooks).toEqual([
      {
        caller: { kind: 'platform', tenantId: ada.tenant.tenantId, user: ada.userId },
        previous: null,
        current: 'ada-diary-token',
      },
    ]);
    expect((await read(ada)).json()).toMatchObject({ status: 'connected' });
  });

  it('keeps a stored secret left blank, replaces it when typed and never reveals it', async () => {
    await save(ada, { apiToken: 'first-diary-token' });

    const kept = await save(ada, { apiToken: '', notebook: 'home' });
    const replaced = await save(ada, { apiToken: 'second-diary-token' });

    expect(kept.json()).toMatchObject({
      status: 'connected',
      userConfiguration: { values: { apiToken: { stored: true } } },
    });
    expect(replaced.body).not.toContain('second-diary-token');
    expect(diarySeen().hooks.map(({ previous, current }) => ({ previous, current }))).toEqual([
      { previous: null, current: 'first-diary-token' },
      { previous: 'first-diary-token', current: 'first-diary-token' },
      { previous: 'first-diary-token', current: 'second-diary-token' },
    ]);
  });

  it('refuses a User form without its required fields', async () => {
    const res = await save(ada, { notebook: 'work' });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ type: 'urn:opsiforce:error:invalid-configuration' });
    expect(await storedRowOf(ada)).toBeUndefined();
  });

  it('needs attention when a stored User configuration lacks a required field', async () => {
    await db.insert(externalServiceUserConfigs).values({
      id: crypto.randomUUID(),
      externalServiceId: diaryId,
      tenantId: ada.tenant.tenantId,
      userId: ada.userId,
      values: { notebook: 'work' },
    });

    expect((await read(ada)).json()).toMatchObject({
      status: 'needs-attention',
      userConfiguration: { values: { notebook: 'work' }, missing: ['apiToken'] },
    });
  });

  it('removes the User configuration and tells the service with current null', async () => {
    await save(ada, { apiToken: 'ada-diary-token' });

    const res = await remove(ada);

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: 'not-connected', userConfiguration: { values: {} }, hookFailure: null });
    expect(await storedRowOf(ada)).toBeUndefined();
    expect(diarySeen().hooks.at(-1)).toMatchObject({ previous: 'ada-diary-token', current: null });
  });

  it('keeps the save when the hook fails, then runs it again on Retry', async () => {
    diarySeen().fail = true;

    const failed = await save(ada, { apiToken: 'ada-diary-token' });
    expect(failed.statusCode, failed.body).toBe(200);
    expect(failed.json()).toMatchObject({ status: 'connected', hookFailure: { code: 'service-failed' } });
    expect((await read(ada)).json().hookFailure).toMatchObject({ code: 'service-failed' });

    diarySeen().fail = false;
    const retried = await post(ada, 'configuration/hook/retry');

    expect(retried.statusCode, retried.body).toBe(200);
    expect(retried.json().hookFailure).toBeNull();
    expect(diarySeen().hooks.at(-1)).toMatchObject({ previous: null, current: 'ada-diary-token' });
    expect((await read(ada)).json().hookFailure).toBeNull();
  });

  it('forgets a failed hook on Discard without calling the service again', async () => {
    diarySeen().fail = true;
    await save(ada, { apiToken: 'ada-diary-token' });
    const calls = diarySeen().hooks.length;

    const discarded = await post(ada, 'configuration/hook/discard');

    expect(discarded.statusCode, discarded.body).toBe(200);
    expect(discarded.json()).toMatchObject({ status: 'connected', hookFailure: null });
    expect(diarySeen().hooks).toHaveLength(calls);
  });

  it('rotates a generated value on request', async () => {
    const saved = await save(ada, { apiToken: 'ada-diary-token' });

    const rotated = await post(ada, 'configuration/rotate', { field: 'inboxKey' });

    expect(rotated.statusCode, rotated.body).toBe(200);
    const before = saved.json().userConfiguration.values.inboxKey as string;
    expect(rotated.json().userConfiguration.values.inboxKey).toMatch(/^\d{8}$/);
    expect(rotated.json().userConfiguration.values.inboxKey).not.toBe(before);
  });

  it('runs the User form’s buttons and options for the person, with their stored secret', async () => {
    await save(ada, { apiToken: 'ada-diary-token' });

    const button = await post(ada, 'buttons/testToken', { values: { apiToken: '' } });
    const options = await post(ada, 'options/yourNotebooks', { values: {}, query: '' });

    expect(button.statusCode, button.body).toBe(200);
    expect(button.json()).toEqual({ message: 'Your token works', level: 'success' });
    expect(options.json()).toEqual([{ value: 'work', label: `Work notebook of ${ada.userId}` }]);
    expect(diarySeen().calls[0]).toEqual({ user: ada.userId, form: 'userForm', token: 'ada-diary-token' });
  });

  it('shows and changes only the signed-in person’s own, Organization admins and service managers included', async () => {
    await save(ada, { apiToken: 'ada-diary-token' });
    const admin = await colleagueOf(ada, ['can_manage_tenant_external_services', 'can_manage_tenant_users']);
    const bob = await colleagueOf(ada);

    for (const other of [admin, bob]) {
      const seen = await read(other);
      expect(seen.json()).toMatchObject({ status: 'not-connected', userConfiguration: { values: {} } });
      expect(seen.body).not.toContain('stored');
      await post(other, 'buttons/testToken', { values: {} });
      expect(diarySeen().calls.at(-1)).toEqual({ user: other.userId, form: 'userForm', token: null });
      await remove(other);
    }
    expect((await read(ada)).json()).toMatchObject({ status: 'connected' });
  });

  it('keeps a separate User configuration in each Organization the person belongs to', async () => {
    const other = await createTenant(app);
    const tenants = [ada.tenant.name, other.name];
    const groups = proxyHeaders({ userId: ada.keycloakId, tenants })['x-forwarded-groups'];
    await app.get(UserService).getOrCreateUser({ keycloakId: ada.keycloakId, groups }, other.tenantId);
    const inFirst = {
      headers: proxyHeaders({
        userId: ada.keycloakId,
        tenants,
        tenant: ada.tenant.name,
      }),
    };
    const inSecond = {
      headers: proxyHeaders({ userId: ada.keycloakId, tenants, tenant: other.name }),
    };

    await save(inFirst, { apiToken: 'ada-diary-token' });

    expect((await read(inSecond)).json()).toMatchObject({ status: 'not-connected' });
    expect((await read(inFirst)).json()).toMatchObject({ status: 'connected' });
  });

  it('lists and accepts it only for the service’s Allowed users', async () => {
    const admin = await colleagueOf(ada, ['can_manage_tenant_external_services']);
    const bob = await colleagueOf(ada);
    const allowed = await app.inject({
      method: 'PUT',
      url: `/api/external-services/services/${diaryId}/allowed-users`,
      headers: admin.headers,
      payload: { selection: { mode: 'selected', userIds: [ada.userId] } },
    });
    expect(allowed.statusCode, allowed.body).toBe(200);

    const bobs = await list(bob);
    const refused = await save(bob, { apiToken: 'bob-diary-token' });

    expect(bobs.json<{ id: string }[]>().map((account) => account.id)).not.toContain(diaryId);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ code: 'not-allowed-to-use-service' });
    expect((await list(ada)).json<{ id: string }[]>().map((account) => account.id)).toContain(diaryId);
  });

  it('still removes the person’s own account after they leave Allowed users', async () => {
    await save(ada, { apiToken: 'ada-diary-token' });
    const admin = await colleagueOf(ada, ['can_manage_tenant_external_services']);
    const allowed = await app.inject({
      method: 'PUT',
      url: `/api/external-services/services/${diaryId}/allowed-users`,
      headers: admin.headers,
      payload: { selection: { mode: 'selected', userIds: [admin.userId] } },
    });
    expect(allowed.statusCode, allowed.body).toBe(200);

    const res = await remove(ada);

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: 'not-connected' });
    expect(await storedRowOf(ada)).toBeUndefined();
  });

  it('refuses a secret sealed for one person when it is copied to another’s row', async () => {
    await save(ada, { apiToken: 'ada-diary-token' });
    const bob = await colleagueOf(ada);
    const stolen = await storedRowOf(ada);
    await db.insert(externalServiceUserConfigs).values({
      id: crypto.randomUUID(),
      externalServiceId: diaryId,
      tenantId: bob.tenant.tenantId,
      userId: bob.userId,
      values: stolen?.values ?? {},
    });

    const res = await post(bob, 'buttons/testToken', { values: {} });

    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ code: 'secret-unreadable' });
    expect(diarySeen().calls).toEqual([]);
  });

  it('answers 404 for anything but a Personal service the Organization can use', async () => {
    const admin = await tenantAdmin(app);

    const res = await app.inject({ method: 'GET', url: `${ACCOUNTS}/${crypto.randomUUID()}`, headers: admin.headers });

    expect(res.statusCode).toBe(404);
  });
});
