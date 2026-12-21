import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { callerIdentityHeader, mintCallerIdentity } from '@opsiforce/external-service-sdk/server';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { externalServiceConfigs, externalServiceUserConfigs } from '../../db/schema';
import { TENANT_NAME_HEADER } from '../../src/tenant/tenant.decorator';
import { createExternalServicesTestApp, type ExternalServicesTestApp } from '../support/external-services-app';
import { ensureExternalServiceBuilder, TENANT_SERVICES } from '../support/custom-services';
import { tenantAdmin, type PersonFixture } from '../support/external-service-fixtures';
import { addMember, type MemberFixture } from '../support/project-fixtures';
import { startFakeOAuthProvider, type FakeOAuthProvider } from './support/fake-oauth-provider';
import {
  publishCustomService,
  saveCustomServiceConfiguration,
  type PublishedService,
} from './support/published-services';

const ACCOUNTS = '/api/external-services/accounts';
const FETCH = '/api/gateway/configuration';
const PUBLIC_URL = 'https://opsiforce.example-org.test';
const CLIENT = { clientId: 'journal-client', clientSecret: 'journal-client-secret' };
const WITHIN_REFRESH_WINDOW_SECONDS = 120;
const SIGNED_IN_AS = 'ada@example-org.com';

const CLIENT_FIELDS = [
  { key: 'authorizeUrl', type: 'text', label: 'Authorize URL', required: true },
  { key: 'tokenUrl', type: 'text', label: 'Token URL', required: true },
  { key: 'clientId', type: 'text', label: 'Client ID', required: true },
  { key: 'clientSecret', type: 'secret', label: 'Client secret', required: true },
];

const ACCOUNT_FIELD = {
  key: 'account',
  type: 'oauth',
  label: 'Journal account',
  required: true,
  authorizeUrl: 'authorizeUrl',
  tokenUrl: 'tokenUrl',
  clientId: 'clientId',
  clientSecret: 'clientSecret',
  scopes: ['journal.read', 'journal.write'],
  accountLabel: { pointer: '/user/email' },
};

const PERSONAL_MANIFEST = {
  sdk: 2,
  displayName: 'Fixture Journal',
  description: 'A pretend journal each person signs in to.',
  mode: 'personal',
  serviceForm: CLIENT_FIELDS,
  userForm: [ACCOUNT_FIELD],
};

const SHARED_MANIFEST = {
  sdk: 2,
  displayName: 'Fixture Ledger',
  description: 'A pretend ledger the Organization signs in to once.',
  serviceForm: [...CLIENT_FIELDS, { ...ACCOUNT_FIELD, label: 'Ledger account' }],
};

interface Delivered {
  accessToken: string;
  expiresAt: string | null;
  scopes: string[];
  accountLabel: string | null;
}

interface FetchedReply {
  serviceConfiguration: Record<string, unknown>;
  userConfiguration?: { account?: Delivered } | null;
  withheld?: string;
  missing: { serviceForm: string[] };
}

type Person = Pick<MemberFixture, 'headers' | 'userId'>;

describe('OAuth tokens are refreshed where they are stored', () => {
  let harness: ExternalServicesTestApp;
  let app: NestFastifyApplication;
  let storageRoot: string;
  let provider: FakeOAuthProvider;
  let admin: PersonFixture;
  let ada: MemberFixture;

  beforeAll(async () => {
    await ensureExternalServiceBuilder();
    storageRoot = await mkdtemp(join(tmpdir(), 'oauth-refresh-'));
    provider = await startFakeOAuthProvider(CLIENT);
    harness = await createExternalServicesTestApp({
      env: { STORAGE_MOUNT_PATH: storageRoot },
      config: { opsiforcePublicUrl: PUBLIC_URL },
    });
    app = harness.app;
  });

  afterAll(async () => {
    await harness.close();
    await provider.close();
    await rm(storageRoot, { recursive: true, force: true });
  });

  beforeEach(async () => {
    admin = await tenantAdmin(app);
    ada = await addMember(app, admin.tenant);
    provider.tokenRequests.length = 0;
    provider.signInAs(SIGNED_IN_AS);
    provider.issueTokensLasting(3600);
    provider.answerTokensAfter(0);
    provider.failTokenRequests(false);
  });

  async function published(manifest: unknown, mode: 'shared' | 'personal'): Promise<PublishedService> {
    const service = await publishCustomService(app, admin, storageRoot, {
      slug: `journal-${crypto.randomUUID().slice(0, 8)}`,
      manifest,
      mode,
    });
    const saved = await saveCustomServiceConfiguration(app, admin, service.id, {
      authorizeUrl: provider.authorizeUrl,
      tokenUrl: provider.tokenUrl,
      clientId: CLIENT.clientId,
      clientSecret: CLIENT.clientSecret,
    });
    expect(saved.statusCode, saved.body).toBe(200);
    return service;
  }

  async function signedIn(startUrl: string, person: Person): Promise<void> {
    const start = await app.inject({ method: 'POST', url: startUrl, headers: person.headers, payload: {} });
    expect(start.statusCode, start.body).toBe(200);
    const atProvider = await fetch(start.json<{ authorizeUrl: string }>().authorizeUrl, { redirect: 'manual' });
    const back = new URL(atProvider.headers.get('location') ?? '');
    const { [TENANT_NAME_HEADER]: _chosenInTheApp, ...browserHeaders } = person.headers;
    const res = await app.inject({ method: 'GET', url: `${back.pathname}${back.search}`, headers: browserHeaders });
    expect(res.headers.location).toContain('oauth=connected');
  }

  async function fetchFor(service: PublishedService, person: Person | null, query = ''): Promise<FetchedReply> {
    const identity =
      person === null
        ? null
        : mintCallerIdentity({ kind: 'platform', tenantId: service.tenantId, user: person.userId }, service.key);
    const res = await app.inject({
      method: 'GET',
      url: `${FETCH}${query}`,
      headers: {
        authorization: `Bearer ${service.key}`,
        ...(identity === null ? {} : { [callerIdentityHeader]: identity }),
      },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<FetchedReply>();
  }

  describe('a person’s account in a Personal service', () => {
    let service: PublishedService;

    beforeEach(async () => {
      service = await published(PERSONAL_MANIFEST, 'personal');
    });

    function connect(person: Person): Promise<void> {
      return signedIn(`${ACCOUNTS}/${service.id}/oauth/account/start`, person);
    }

    async function storedValues(person: Person) {
      const [row] = await db
        .select({ values: externalServiceUserConfigs.values })
        .from(externalServiceUserConfigs)
        .where(
          and(
            eq(externalServiceUserConfigs.externalServiceId, service.id),
            eq(externalServiceUserConfigs.userId, person.userId)
          )
        );
      return row?.values as Record<string, unknown> | undefined;
    }

    async function accountStatus(person: Person) {
      const res = await app.inject({ method: 'GET', url: `${ACCOUNTS}/${service.id}`, headers: person.headers });
      expect(res.statusCode, res.body).toBe(200);
      return res.json<{ status: string; accountLabel: string | null; userConfiguration: { values: unknown } }>();
    }

    it('hands over the stored token while it is far from expiry, asking the provider nothing', async () => {
      await connect(ada);
      const [accessToken] = provider.issuedAccessTokens().slice(-1);

      const fetched = await fetchFor(service, ada);

      expect(fetched.userConfiguration?.account).toMatchObject({
        accessToken,
        scopes: ['journal.read', 'journal.write'],
        accountLabel: SIGNED_IN_AS,
      });
      expect(fetched.userConfiguration?.account).not.toHaveProperty('refreshToken');
      expect(provider.refreshRequests()).toHaveLength(0);
    });

    it('refreshes a token within five minutes of expiry and saves it before answering', async () => {
      provider.issueTokensLasting(WITHIN_REFRESH_WINDOW_SECONDS);
      await connect(ada);
      const [connectedToken] = provider.issuedAccessTokens().slice(-1);
      provider.issueTokensLasting(3600);

      const fetched = await fetchFor(service, ada);
      const [refreshedToken] = provider.issuedAccessTokens().slice(-1);

      expect(provider.refreshRequests()).toHaveLength(1);
      expect(refreshedToken).not.toBe(connectedToken);
      expect(fetched.userConfiguration?.account?.accessToken).toBe(refreshedToken);
      expect((await fetchFor(service, ada)).userConfiguration?.account?.accessToken).toBe(refreshedToken);
      expect(provider.refreshRequests()).toHaveLength(1);
      expect(JSON.stringify(await storedValues(ada))).not.toContain(refreshedToken);
    });

    it('refreshes one person’s account when the service reads it by their id', async () => {
      provider.issueTokensLasting(WITHIN_REFRESH_WINDOW_SECONDS);
      await connect(ada);
      provider.issueTokensLasting(3600);

      const res = await app.inject({
        method: 'GET',
        url: `${FETCH}/users/${ada.userId}`,
        headers: { authorization: `Bearer ${service.key}` },
      });

      expect(res.statusCode, res.body).toBe(200);
      expect(provider.refreshRequests()).toHaveLength(1);
      expect(res.json<FetchedReply>().userConfiguration?.account?.accessToken).toBe(
        provider.issuedAccessTokens().at(-1)
      );
    });

    it('refreshes once when two fetches arrive together', async () => {
      provider.issueTokensLasting(WITHIN_REFRESH_WINDOW_SECONDS);
      await connect(ada);
      provider.issueTokensLasting(3600);
      provider.answerTokensAfter(200);

      const [first, second] = await Promise.all([fetchFor(service, ada), fetchFor(service, ada)]);

      expect(provider.refreshRequests()).toHaveLength(1);
      expect(first.userConfiguration?.account?.accessToken).toBe(second.userConfiguration?.account?.accessToken);
    });

    it('keeps the rotated refresh token across consecutive refreshes', async () => {
      provider.issueTokensLasting(WITHIN_REFRESH_WINDOW_SECONDS);
      await connect(ada);

      for (let round = 0; round < 3; round += 1) {
        const fetched = await fetchFor(service, ada);
        expect(fetched.withheld).toBeUndefined();
        expect(fetched.userConfiguration?.account?.accessToken).toBe(provider.issuedAccessTokens().at(-1));
      }

      const used = provider.refreshRequests().map((request) => request.form.refresh_token);
      expect(used).toHaveLength(3);
      expect(new Set(used).size).toBe(3);
      expect((await accountStatus(ada)).status).toBe('connected');
    });

    it('refreshes a token the service reports rejected', async () => {
      await connect(ada);

      const fetched = await fetchFor(service, ada, '?force_refresh=true');

      expect(provider.refreshRequests()).toHaveLength(1);
      expect(fetched.userConfiguration?.account?.accessToken).toBe(provider.issuedAccessTokens().at(-1));
    });

    it('marks the account Reconnect required when the provider refuses the refresh for good, storing nothing else', async () => {
      await connect(ada);
      const before = (await storedValues(ada))?.account as Record<string, unknown>;
      provider.revokeGrants();

      const fetched = await fetchFor(service, ada, '?force_refresh=true');

      expect(fetched).toMatchObject({ userConfiguration: null, withheld: 'reconnect-required' });
      expect((await storedValues(ada))?.account).toEqual({ sealed: expect.anything(), reconnectRequired: true });
      expect(Object.keys((await storedValues(ada)) ?? {}).toSorted()).toEqual(Object.keys({ account: before }));
      expect(await accountStatus(ada)).toMatchObject({
        status: 'reconnect-required',
        accountLabel: SIGNED_IN_AS,
        userConfiguration: { values: { account: { connected: true, reconnectRequired: true } } },
      });

      await fetchFor(service, ada, '?force_refresh=true');
      expect(provider.refreshRequests()).toHaveLength(1);

      await connect(ada);
      expect((await accountStatus(ada)).status).toBe('connected');
      expect((await fetchFor(service, ada)).userConfiguration?.account?.accessToken).toBe(
        provider.issuedAccessTokens().at(-1)
      );
    });

    it('marks a token it cannot refresh Reconnect required when the service reports it rejected', async () => {
      provider.issueBareTokens(true);
      try {
        await connect(ada);
      } finally {
        provider.issueBareTokens(false);
      }

      const fetched = await fetchFor(service, ada, '?force_refresh=true');

      expect(fetched).toMatchObject({ userConfiguration: null, withheld: 'reconnect-required' });
      expect(provider.refreshRequests()).toHaveLength(0);
      expect((await accountStatus(ada)).status).toBe('reconnect-required');
    });

    it('hands over the current token when the provider cannot be reached, and tries again next time', async () => {
      provider.issueTokensLasting(WITHIN_REFRESH_WINDOW_SECONDS);
      await connect(ada);
      const [connectedToken] = provider.issuedAccessTokens().slice(-1);
      provider.failTokenRequests(true);

      expect((await fetchFor(service, ada)).userConfiguration?.account?.accessToken).toBe(connectedToken);

      provider.failTokenRequests(false);
      expect((await fetchFor(service, ada)).userConfiguration?.account?.accessToken).not.toBe(connectedToken);
      expect((await accountStatus(ada)).status).toBe('connected');
    });
  });

  describe('the Organization’s account in a Shared service', () => {
    let service: PublishedService;

    beforeEach(async () => {
      service = await published(SHARED_MANIFEST, 'shared');
      await signedIn(`${TENANT_SERVICES}/${service.id}/configuration/oauth/account/start`, admin);
    });

    async function serviceFormValues(): Promise<Record<string, unknown>> {
      const res = await app.inject({ method: 'GET', url: `${TENANT_SERVICES}/${service.id}`, headers: admin.headers });
      expect(res.statusCode, res.body).toBe(200);
      return res.json<{ serviceConfiguration: { values: Record<string, unknown> } }>().serviceConfiguration.values;
    }

    it('refreshes the Service configuration’s token the service reports rejected', async () => {
      const fetched = await fetchFor(service, null, '?force_refresh=true');

      expect(provider.refreshRequests()).toHaveLength(1);
      expect((fetched.serviceConfiguration.account as Delivered).accessToken).toBe(
        provider.issuedAccessTokens().at(-1)
      );
    });

    it('withholds a refused account from the service and shows Reconnect required on the Service form', async () => {
      provider.revokeGrants();

      const fetched = await fetchFor(service, null, '?force_refresh=true');

      expect(fetched.serviceConfiguration).not.toHaveProperty('account');
      expect(fetched.missing.serviceForm).toContain('account');
      expect(await serviceFormValues()).toMatchObject({
        account: { connected: true, accountLabel: SIGNED_IN_AS, reconnectRequired: true },
      });
      const [row] = await db
        .select({ values: externalServiceConfigs.values })
        .from(externalServiceConfigs)
        .where(eq(externalServiceConfigs.externalServiceId, service.id));
      const stored = row?.values as Record<string, Record<string, unknown>> | undefined;
      expect(Object.keys(stored?.account ?? {}).toSorted()).toEqual(['reconnectRequired', 'sealed']);
    });
  });
});
