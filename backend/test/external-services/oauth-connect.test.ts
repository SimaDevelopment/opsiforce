import { resolve } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { externalServiceConfigs, externalServiceOAuthStates, externalServiceUserConfigs } from '../../db/schema';
import { createExternalServicesTestApp, type ExternalServicesTestApp } from '../support/external-services-app';
import {
  builtInServiceId,
  platformOperator,
  tenantAdmin,
  type PersonFixture,
} from '../support/external-service-fixtures';
import type { JsonValue } from '../../src/common/json';
import { SecretSealer } from '../../src/sealing/secret-sealer';
import { TENANT_NAME_HEADER } from '../../src/tenant/tenant.decorator';
import { UserService } from '../../src/user/user.service';
import { addMember, createTenant, type MemberFixture } from '../support/project-fixtures';
import { proxyHeaders } from '../support/proxy-identity';
import { startFakeOAuthProvider, type FakeOAuthProvider } from './support/fake-oauth-provider';
import { publishCustomService, saveCustomServiceConfiguration } from './support/published-services';

const PERSONAL_BUILT_INS = resolve(__dirname, 'support/personal-built-ins');
const JOURNAL = 'fixture-journal';
const ACCOUNTS = '/api/external-services/accounts';
const TENANT_SERVICES = '/api/external-services/services';
const PUBLIC_URL = 'https://opsiforce.example-org.test';
const CALLBACK = `${PUBLIC_URL}/api/external-services/oauth/callback`;
const CLIENT = { clientId: 'journal-client', clientSecret: 'journal-client-secret' };
const storageMountPath = process.env.STORAGE_MOUNT_PATH ?? '';

interface JournalSeen {
  hooks: { user: string | null; previous: string | null; current: string | null; accountLabel: string | null }[];
}

function journalSeen(): JournalSeen {
  return ((globalThis as Record<symbol, unknown>)[Symbol.for('opsiforce.test.fixture-journal')] ??= {
    hooks: [],
  }) as JournalSeen;
}

type Person = Pick<MemberFixture, 'headers'>;

interface AccountReply {
  status: string;
  accountLabel: string | null;
  userConfiguration: { values: Record<string, unknown>; missing: string[] };
}

describe('connecting an account through OAuth 2', () => {
  let harness: ExternalServicesTestApp;
  let app: NestFastifyApplication;
  let provider: FakeOAuthProvider;
  let journalId: string;
  let ada: PersonFixture;

  beforeAll(async () => {
    provider = await startFakeOAuthProvider(CLIENT);
    harness = await createExternalServicesTestApp({
      builtInsDir: PERSONAL_BUILT_INS,
      config: { opsiforcePublicUrl: PUBLIC_URL },
    });
    app = harness.app;
    journalId = await builtInServiceId(JOURNAL);
    await useTokenAddress(provider.tokenUrl);
  });

  async function useTokenAddress(tokenUrl: string) {
    const operator = await platformOperator(app);
    const configured = await app.inject({
      method: 'PUT',
      url: `/api/external-services/platform/services/${journalId}/configuration`,
      headers: operator.headers,
      payload: {
        values: {
          authorizeUrl: provider.authorizeUrl,
          tokenUrl,
          clientId: CLIENT.clientId,
          clientSecret: CLIENT.clientSecret,
        },
      },
    });
    expect(configured.statusCode, configured.body).toBe(200);
  }

  afterAll(async () => {
    await harness.close();
    await provider.close();
  });

  beforeEach(async () => {
    const tenant = await createTenant(app);
    ada = { ...(await addMember(app, tenant)), tenant };
    journalSeen().hooks.length = 0;
    provider.tokenRequests.length = 0;
  });

  async function colleagueOf(person: PersonFixture, permissions?: string[]): Promise<PersonFixture> {
    return { ...(await addMember(app, person.tenant, permissions)), tenant: person.tenant };
  }

  function startConnect(person: Person, payload: Record<string, unknown> = {}, field = 'account') {
    return app.inject({
      method: 'POST',
      url: `${ACCOUNTS}/${journalId}/oauth/${field}/start`,
      headers: person.headers,
      payload,
    });
  }

  async function authorizeUrlFor(person: Person, payload: Record<string, unknown> = {}): Promise<URL> {
    const res = await startConnect(person, payload);
    expect(res.statusCode, res.body).toBe(200);
    return new URL(res.json<{ authorizeUrl: string }>().authorizeUrl);
  }

  async function signInAtProvider(authorizeUrl: URL): Promise<URL> {
    const res = await fetch(authorizeUrl, { redirect: 'manual' });
    expect(res.status).toBe(302);
    const back = new URL(res.headers.get('location') ?? '');
    expect(`${back.origin}${back.pathname}`).toBe(CALLBACK);
    return back;
  }

  function returnToPlatform(person: Person, back: URL) {
    const { [TENANT_NAME_HEADER]: _chosenInTheApp, ...browserHeaders } = person.headers;
    return app.inject({ method: 'GET', url: `${back.pathname}${back.search}`, headers: browserHeaders });
  }

  async function connected(person: Person): Promise<URL> {
    const back = await signInAtProvider(await authorizeUrlFor(person));
    const res = await returnToPlatform(person, back);
    expect(res.statusCode, res.body).toBe(302);
    return back;
  }

  async function account(person: Person): Promise<AccountReply> {
    const res = await app.inject({ method: 'GET', url: `${ACCOUNTS}/${journalId}`, headers: person.headers });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<AccountReply>();
  }

  async function storedJournalRow(person: PersonFixture) {
    const [row] = await db
      .select()
      .from(externalServiceUserConfigs)
      .where(
        and(
          eq(externalServiceUserConfigs.externalServiceId, journalId),
          eq(externalServiceUserConfigs.tenantId, person.tenant.tenantId),
          eq(externalServiceUserConfigs.userId, person.userId)
        )
      );
    return row;
  }

  it('sends the person to the provider with a single-use state, PKCE and the service’s client', async () => {
    const authorizeUrl = await authorizeUrlFor(ada);

    expect(`${authorizeUrl.origin}${authorizeUrl.pathname}`).toBe(provider.authorizeUrl);
    expect(Object.fromEntries(authorizeUrl.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: CLIENT.clientId,
      redirect_uri: CALLBACK,
      scope: 'journal.read journal.write',
      prompt: 'consent',
      code_challenge_method: 'S256',
    });
    expect(authorizeUrl.searchParams.get('state')).toMatch(/^[\w-]{40,}$/);
    expect(authorizeUrl.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/);
  });

  it('exchanges the code, seals the tokens in the person’s User configuration and returns to the card', async () => {
    const back = await signInAtProvider(await authorizeUrlFor(ada));
    const res = await returnToPlatform(ada, back);

    expect(res.statusCode, res.body).toBe(302);
    expect(res.headers.location).toBe(`/accounts?service=${journalId}&oauth=connected&oauthField=account`);
    expect(provider.tokenRequests).toHaveLength(1);
    expect(provider.tokenRequests[0]?.form).toMatchObject({
      grant_type: 'authorization_code',
      redirect_uri: CALLBACK,
      client_id: CLIENT.clientId,
      client_secret: CLIENT.clientSecret,
    });
    expect(await account(ada)).toMatchObject({
      status: 'needs-attention',
      accountLabel: 'ada@example-org.com',
      userConfiguration: {
        values: { account: { connected: true, accountLabel: 'ada@example-org.com' } },
        missing: ['journal'],
      },
    });
    const [accessToken] = provider.issuedAccessTokens();
    expect(journalSeen().hooks).toEqual([
      { user: ada.userId, previous: null, current: accessToken, accountLabel: 'ada@example-org.com' },
    ]);
    expect(JSON.stringify((await storedJournalRow(ada))?.values)).not.toContain(accessToken);
  });

  it('keeps the connection when the person saves the rest of the form', async () => {
    await connected(ada);
    const [accessToken] = provider.issuedAccessTokens().slice(-1);

    const res = await app.inject({
      method: 'PUT',
      url: `${ACCOUNTS}/${journalId}/configuration`,
      headers: ada.headers,
      payload: { values: { journal: 'work', account: { connected: true, accountLabel: 'forged' } } },
    });

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<AccountReply>()).toMatchObject({
      status: 'connected',
      accountLabel: 'ada@example-org.com',
      userConfiguration: { values: { journal: 'work', account: { accountLabel: 'ada@example-org.com' } } },
    });
    expect(journalSeen().hooks.at(-1)).toMatchObject({ previous: accessToken, current: accessToken });
  });

  it('keeps a connection while a form save hides its field, and shows it again when the field comes back', async () => {
    const save = (mirror: boolean) =>
      app.inject({
        method: 'PUT',
        url: `${ACCOUNTS}/${journalId}/configuration`,
        headers: ada.headers,
        payload: { values: { journal: 'work', mirror } },
      });
    expect((await save(true)).statusCode).toBe(200);
    const started = await startConnect(ada, {}, 'mirrorAccount');
    expect(started.statusCode, started.body).toBe(200);
    await returnToPlatform(ada, await signInAtProvider(new URL(started.json<{ authorizeUrl: string }>().authorizeUrl)));

    expect((await save(false)).statusCode).toBe(200);
    expect((await save(true)).statusCode).toBe(200);

    expect((await account(ada)).userConfiguration.values.mirrorAccount).toMatchObject({ connected: true });
  });

  it('lets the person save the rest of the form before connecting', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: `${ACCOUNTS}/${journalId}/configuration`,
      headers: ada.headers,
      payload: { values: { journal: 'work' } },
    });

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<AccountReply>()).toMatchObject({
      status: 'needs-attention',
      userConfiguration: { missing: ['account'] },
    });
  });

  it('stores nothing for a state used twice, and asks the provider only once', async () => {
    const back = await connected(ada);
    await app.inject({ method: 'DELETE', url: `${ACCOUNTS}/${journalId}/oauth/account`, headers: ada.headers });

    const again = await returnToPlatform(ada, back);

    expect(again.statusCode).toBe(302);
    expect(again.headers.location).toBe('/accounts?oauth=failed&oauthReason=state-unknown');
    expect(provider.tokenRequests).toHaveLength(1);
    expect((await account(ada)).userConfiguration.values.account).toBeUndefined();
  });

  it('stores nothing once the state has expired', async () => {
    const authorizeUrl = await authorizeUrlFor(ada);
    await db
      .update(externalServiceOAuthStates)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(externalServiceOAuthStates.tenantId, ada.tenant.tenantId));
    const res = await returnToPlatform(ada, await signInAtProvider(authorizeUrl));

    expect(res.headers.location).toBe(
      `/accounts?service=${journalId}&oauth=failed&oauthReason=state-expired&oauthField=account`
    );
    expect(provider.tokenRequests).toHaveLength(0);
    expect((await account(ada)).status).toBe('not-connected');
  });

  it('stores nothing for an unknown state', async () => {
    const res = await returnToPlatform(ada, new URL(`${CALLBACK}?state=made-up&code=whatever`));

    expect(res.headers.location).toBe('/accounts?oauth=failed&oauthReason=state-unknown');
    expect((await account(ada)).status).toBe('not-connected');
  });

  it('stores nothing when the person declines at the provider', async () => {
    const state = (await authorizeUrlFor(ada)).searchParams.get('state') ?? '';
    const res = await returnToPlatform(ada, new URL(`${CALLBACK}?state=${state}&error=access_denied`));

    expect(res.headers.location).toBe(
      `/accounts?service=${journalId}&oauth=failed&oauthReason=denied&oauthField=account`
    );
    expect((await account(ada)).status).toBe('not-connected');
  });

  it('stores nothing when the provider refuses the code', async () => {
    const back = await signInAtProvider(await authorizeUrlFor(ada));
    back.searchParams.set('code', 'code-the-provider-never-issued');
    const res = await returnToPlatform(ada, back);

    expect(res.headers.location).toBe(
      `/accounts?service=${journalId}&oauth=failed&oauthReason=exchange-failed&oauthField=account`
    );
    expect(await storedJournalRow(ada)).toBeUndefined();
  });

  it('never calls a provider address inside the platform’s network', async () => {
    const internalProvider = await startFakeOAuthProvider(CLIENT);
    const back = await signInAtProvider(await authorizeUrlFor(ada));
    await useTokenAddress(internalProvider.tokenUrl);
    process.env.OAUTH_PROVIDERS_MAY_BE_INTERNAL = 'false';
    try {
      const res = await returnToPlatform(ada, back);

      expect(res.headers.location).toBe(
        `/accounts?service=${journalId}&oauth=failed&oauthReason=exchange-failed&oauthField=account`
      );
      expect(internalProvider.tokenRequests).toHaveLength(0);
      expect(await storedJournalRow(ada)).toBeUndefined();
    } finally {
      process.env.OAUTH_PROVIDERS_MAY_BE_INTERNAL = 'true';
      await useTokenAddress(provider.tokenUrl);
      await internalProvider.close();
    }
  });

  it('never attaches an account to someone other than the person who started the sign-in', async () => {
    const bob = await colleagueOf(ada);
    const back = await signInAtProvider(await authorizeUrlFor(ada));

    const res = await returnToPlatform(bob, back);

    expect(res.headers.location).toBe(
      `/accounts?service=${journalId}&oauth=failed&oauthReason=wrong-person&oauthField=account`
    );
    expect(await storedJournalRow(ada)).toBeUndefined();
    expect(await storedJournalRow(bob)).toBeUndefined();
  });

  it('connects the account in the Organization the sign-in started from, whichever one the browser is in', async () => {
    const other = await createTenant(app);
    const inOther = proxyHeaders({
      userId: ada.keycloakId,
      tenants: [ada.tenant.name, other.name],
      tenant: other.name,
    });
    await app
      .get(UserService)
      .getOrCreateUser({ keycloakId: ada.keycloakId, groups: inOther['x-forwarded-groups'] }, other.tenantId);
    const adaInOther = { ...ada, headers: inOther, tenant: other };

    const res = await returnToPlatform(adaInOther, await signInAtProvider(await authorizeUrlFor(adaInOther)));

    expect(res.headers.location).toContain('oauth=connected');
    expect((await account(adaInOther)).accountLabel).toBe('ada@example-org.com');
    expect(await storedJournalRow(adaInOther)).toBeDefined();
    expect(await storedJournalRow(ada)).toBeUndefined();
  });

  it('returns to the address the card asked for, and only inside the product', async () => {
    const inside = await returnToPlatform(
      ada,
      await signInAtProvider(await authorizeUrlFor(ada, { returnTo: '/store/external-services/x?tab=overview' }))
    );
    const outside = await returnToPlatform(
      ada,
      await signInAtProvider(await authorizeUrlFor(ada, { returnTo: '//evil.example.com/steal' }))
    );

    expect(inside.headers.location).toBe('/store/external-services/x?tab=overview&oauth=connected&oauthField=account');
    expect(outside.headers.location).toBe(`/accounts?service=${journalId}&oauth=connected&oauthField=account`);
  });

  it('Remove forgets the tokens and tells the service', async () => {
    await connected(ada);
    const [accessToken] = provider.issuedAccessTokens().slice(-1);

    const res = await app.inject({
      method: 'DELETE',
      url: `${ACCOUNTS}/${journalId}/oauth/account`,
      headers: ada.headers,
    });

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<AccountReply>()).toMatchObject({
      accountLabel: null,
      userConfiguration: { values: {}, missing: expect.arrayContaining(['account']) },
    });
    expect(journalSeen().hooks.at(-1)).toMatchObject({ previous: accessToken, current: null });
    expect(JSON.stringify((await storedJournalRow(ada))?.values)).not.toContain('tokens');
  });

  it('Sign out also forgets the tokens a renamed field still holds under its old key', async () => {
    await connected(ada);
    const row = await storedJournalRow(ada);
    const sealer = app.get(SecretSealer);
    const placeOf = (path: string) => `${journalId}|${ada.tenant.tenantId}|user:${ada.userId}|${path}`;
    const { account: connection, ...rest } = (row?.values ?? {}) as Record<string, { sealed: JsonValue }>;
    const opened = sealer.open(connection.sealed, placeOf('account'));
    await db
      .update(externalServiceUserConfigs)
      .set({ values: { ...rest, journalAccount: { sealed: sealer.seal(opened, placeOf('journalAccount')) } } })
      .where(eq(externalServiceUserConfigs.id, row?.id ?? ''));
    expect((await account(ada)).userConfiguration.values.account).toBeDefined();

    const res = await app.inject({
      method: 'DELETE',
      url: `${ACCOUNTS}/${journalId}/oauth/account`,
      headers: ada.headers,
    });

    expect(res.statusCode, res.body).toBe(200);
    expect((await account(ada)).userConfiguration.values.account).toBeUndefined();
    expect(Object.keys((await storedJournalRow(ada))?.values ?? {})).not.toContain('journalAccount');
  });

  it('Remove still forgets the tokens after the person leaves Allowed users', async () => {
    await connected(ada);
    const admin = await colleagueOf(ada, ['can_manage_tenant_external_services']);
    const allowed = await app.inject({
      method: 'PUT',
      url: `/api/external-services/services/${journalId}/allowed-users`,
      headers: admin.headers,
      payload: { selection: { mode: 'selected', userIds: [admin.userId] } },
    });
    expect(allowed.statusCode, allowed.body).toBe(200);

    const res = await app.inject({
      method: 'DELETE',
      url: `${ACCOUNTS}/${journalId}/oauth/account`,
      headers: ada.headers,
    });

    expect(res.statusCode, res.body).toBe(200);
    expect(JSON.stringify((await storedJournalRow(ada))?.values)).not.toContain('sealed');
  });

  it('refuses a field that is not an account to connect', async () => {
    const res = await startConnect(ada, {}, 'journal');

    expect(res.statusCode, res.body).toBe(404);
  });

  describe('a Shared service connecting the Organization’s account', () => {
    let admin: PersonFixture;
    let serviceId: string;

    const SHARED_MANIFEST = {
      sdk: 2,
      displayName: 'Fixture Ledger',
      description: 'A pretend ledger the Organization signs in to once.',
      serviceForm: [
        { key: 'authorizeUrl', type: 'text', label: 'Authorize URL', required: true },
        { key: 'tokenUrl', type: 'text', label: 'Token URL', required: true },
        { key: 'userinfoUrl', type: 'text', label: 'Userinfo URL', required: true },
        { key: 'clientId', type: 'text', label: 'Client ID', required: true },
        { key: 'clientSecret', type: 'secret', label: 'Client secret', required: true },
        { key: 'region', type: 'text', label: 'Region' },
        {
          key: 'account',
          type: 'oauth',
          label: 'Ledger account',
          authorizeUrl: 'authorizeUrl',
          tokenUrl: 'tokenUrl',
          clientId: 'clientId',
          clientSecret: 'clientSecret',
          tokenAuth: 'basic',
          accountLabel: { pointer: '/profile/name', userinfoUrl: 'userinfoUrl' },
        },
      ],
    };

    beforeEach(async () => {
      admin = await tenantAdmin(app);
      const published = await publishCustomService(app, admin, storageMountPath, {
        slug: `ledger-${crypto.randomUUID().slice(0, 8)}`,
        manifest: SHARED_MANIFEST,
      });
      serviceId = published.id;
      const saved = await saveCustomServiceConfiguration(app, admin, serviceId, {
        authorizeUrl: provider.authorizeUrl,
        tokenUrl: provider.tokenUrl,
        userinfoUrl: provider.userinfoUrl,
        clientId: CLIENT.clientId,
        clientSecret: CLIENT.clientSecret,
      });
      expect(saved.statusCode, saved.body).toBe(200);
      provider.signInAs('ledger-bot@example-org.com');
    });

    function startOrganizationConnect(person: Person) {
      return app.inject({
        method: 'POST',
        url: `${TENANT_SERVICES}/${serviceId}/configuration/oauth/account/start`,
        headers: person.headers,
        payload: {},
      });
    }

    async function serviceConfiguration(): Promise<Record<string, unknown>> {
      const res = await app.inject({ method: 'GET', url: `${TENANT_SERVICES}/${serviceId}`, headers: admin.headers });
      expect(res.statusCode, res.body).toBe(200);
      return res.json<{ serviceConfiguration: { values: Record<string, unknown> } }>().serviceConfiguration.values;
    }

    async function connectOrganization(): Promise<void> {
      const start = await startOrganizationConnect(admin);
      expect(start.statusCode, start.body).toBe(200);
      const back = await signInAtProvider(new URL(start.json<{ authorizeUrl: string }>().authorizeUrl));
      const res = await returnToPlatform(admin, back);
      expect(res.headers.location).toBe(`/store/external-services/${serviceId}?oauth=connected&oauthField=account`);
    }

    it('signs in the Organization’s account in the Service configuration', async () => {
      await connectOrganization();

      expect(provider.tokenRequests.at(-1)?.authorization).toMatch(/^Basic /);
      expect(provider.tokenRequests.at(-1)?.form.client_id).toBeUndefined();
      expect(await serviceConfiguration()).toMatchObject({
        account: { connected: true, accountLabel: 'ledger-bot@example-org.com' },
      });
      const [row] = await db
        .select({ values: externalServiceConfigs.values })
        .from(externalServiceConfigs)
        .where(eq(externalServiceConfigs.externalServiceId, serviceId));
      const [accessToken] = provider.issuedAccessTokens().slice(-1);
      expect(JSON.stringify(row?.values)).not.toContain(accessToken);
    });

    it('keeps the Organization’s account when an admin saves the Service form again, and Remove forgets it', async () => {
      await connectOrganization();

      const saved = await saveCustomServiceConfiguration(app, admin, serviceId, {
        ...(await serviceConfiguration()),
        region: 'eu',
      });
      expect(saved.statusCode, saved.body).toBe(200);
      expect(await serviceConfiguration()).toMatchObject({
        region: 'eu',
        account: { connected: true, accountLabel: 'ledger-bot@example-org.com' },
      });

      const removed = await app.inject({
        method: 'DELETE',
        url: `${TENANT_SERVICES}/${serviceId}/configuration/oauth/account`,
        headers: admin.headers,
      });
      expect(removed.statusCode, removed.body).toBe(200);
      expect(await serviceConfiguration()).not.toHaveProperty('account');
    });

    it('lets only those who manage the service start the sign-in', async () => {
      const member = await colleagueOf(admin);

      expect((await startOrganizationConnect(member)).statusCode).toBe(403);
    });
  });
});
