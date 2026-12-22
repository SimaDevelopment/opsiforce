import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { WebhookHandler } from '@opsiforce/external-service-sdk';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { userTenants, users } from '../../db/schema';
import { createExternalServicesTestApp, type ExternalServicesTestApp } from '../support/external-services-app';
import { ensureExternalServiceBuilder, TENANT_SERVICES } from '../support/custom-services';
import { tenantAdmin, type PersonFixture } from '../support/external-service-fixtures';
import { addMember, createProject, type MemberFixture } from '../support/project-fixtures';
import { gatewayUrlOf, resolvedWebhook, webhookAsGate } from './support/gate-proxy';
import { environmentDatabase } from './support/inbound';
import { freePort, publishCustomService, type PublishedService } from './support/published-services';
import { startServicePod, type ServicePod } from './support/service-pod';

const ACCOUNTS = '/api/external-services/accounts';

const RECORDINGS_MANIFEST = {
  sdk: 2,
  displayName: 'Fixture Recordings',
  description: 'A pretend meeting recorder each person connects with their own account.',
  mode: 'personal',
  inbound: true,
  events: { 'meeting.ready': { title: 'Meeting ready', description: 'A recording finished processing.' } },
  projectForm: [{ key: 'folder', type: 'text', label: 'Folder' }],
  userForm: [
    { key: 'accountId', type: 'text', label: 'Account id', required: true },
    { key: 'apiToken', type: 'secret', label: 'Your API token', required: true },
  ],
} as const;

const EVERYDAY = ['can_use_public_api', 'can_configure_project_external_services'];

const routingByAccount: WebhookHandler = async (request, ctx) => {
  const { account, key } = (await request.json()) as { account: string; key: string };
  const entries = await ctx.service.projectConfigurations();
  const owners = new Set<string>();
  for (const owner of new Set(entries.map((entry) => entry.owner))) {
    if (owner === null) continue;
    const configuration = await ctx.service.userConfiguration(owner);
    if (configuration?.accountId === account) owners.add(owner);
  }
  const to = entries.filter((entry) => entry.owner !== null && owners.has(entry.owner));
  if (to.length === 0) return Response.json({ delivered: 0 });
  await ctx.service.deliver(
    { type: 'meeting.ready', key, occurredAt: '2026-12-20T09:30:00.000Z', data: { account } },
    { to: to.map((entry) => entry.projectEnvironmentId) }
  );
  return Response.json({ delivered: to.length });
};

async function named(name: string, member: MemberFixture): Promise<MemberFixture> {
  await db.update(users).set({ displayName: name }).where(eq(users.id, member.userId));
  return { ...member, headers: { ...member.headers, 'x-forwarded-preferred-username': name } };
}

function accountOf(person: Pick<MemberFixture, 'userId'>) {
  return { accountId: `${person.userId}-account`, apiToken: `${person.userId}-token` };
}

describe('Inbound Events of a Personal service', () => {
  let harness: ExternalServicesTestApp;
  let app: NestFastifyApplication;
  let backendUrl: string;
  let storageRoot: string;
  let podPort: number;
  let admin: PersonFixture;
  let alice: MemberFixture;
  let bob: MemberFixture;
  let service: PublishedService;
  let pod: ServicePod | undefined;
  let alicesProject: string;
  let bobsProject: string;

  beforeAll(async () => {
    await ensureExternalServiceBuilder();
    storageRoot = await mkdtemp(join(tmpdir(), 'personal-inbound-'));
    podPort = await freePort();
    harness = await createExternalServicesTestApp({
      env: { STORAGE_MOUNT_PATH: storageRoot },
      servicePodPort: podPort,
      serviceStartHoldMs: 1_500,
    });
    app = harness.app;
    backendUrl = await harness.listen();
  });

  afterAll(async () => {
    await harness.close();
    await rm(storageRoot, { recursive: true, force: true });
  });

  beforeEach(async () => {
    admin = await tenantAdmin(app);
    alice = await named('Alice', await addMember(app, admin.tenant, EVERYDAY));
    bob = await named('Bob', await addMember(app, admin.tenant, EVERYDAY));
    service = await publishCustomService(app, admin, storageRoot, {
      slug: `recordings-${crypto.randomUUID().slice(0, 6)}`,
      name: 'Recordings',
      manifest: RECORDINGS_MANIFEST,
      mode: 'personal',
    });
    pod = await startServicePod({
      gatewayKey: service.key,
      gatewayUrl: gatewayUrlOf(backendUrl),
      port: podPort,
      manifest: RECORDINGS_MANIFEST,
      webhook: routingByAccount,
    });
    alicesProject = await connectedProjectOf(alice);
    bobsProject = await connectedProjectOf(bob);
  });

  afterEach(async () => {
    await pod?.close();
    pod = undefined;
  });

  async function connectedProjectOf(person: MemberFixture): Promise<string> {
    const account = await app.inject({
      method: 'PUT',
      url: `${ACCOUNTS}/${service.id}/configuration`,
      headers: person.headers,
      payload: { values: accountOf(person) },
    });
    expect(account.statusCode, account.body).toBe(200);
    const projectId = await createProject(app, admin.tenant, { createdBy: person.userId });
    const connected = await app.inject({
      method: 'PUT',
      url: `/api/external-services/projects/${projectId}/environments/${projectId}/services/${service.id}/configuration`,
      headers: person.headers,
      payload: { values: { folder: 'meetings' } },
    });
    expect(connected.statusCode, connected.body).toBe(200);
    return projectId;
  }

  function fromThePod(path: string) {
    return app.inject({
      method: 'GET',
      url: `/api/gateway${path}`,
      headers: { authorization: `Bearer ${service.key}` },
    });
  }

  async function postWebhook(body: { account: string; key: string }): Promise<Response> {
    const resolved = await resolvedWebhook(app, { service: service.id });
    return webhookAsGate(resolved, '', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async function storedKeys(projectEnvironmentId: string): Promise<string[]> {
    return (await environmentDatabase(storageRoot, projectEnvironmentId)).events.map((event) => event.key);
  }

  it("delivers a webhook for one person's account only to that person's Projects", async () => {
    const res = await postWebhook({ account: accountOf(bob).accountId, key: 'meeting-1' });

    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({ delivered: 1 });
    expect(await storedKeys(bobsProject)).toEqual(['meeting-1']);
    expect(await storedKeys(alicesProject)).toEqual([]);
  });

  it("lists every Project configuration with its Project's owner", async () => {
    const res = await fromThePod('/configuration/projects');

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().projectConfigurations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ projectId: alicesProject, owner: alice.userId }),
        expect.objectContaining({ projectId: bobsProject, owner: bob.userId }),
      ])
    );
  });

  it("answers one person's User configuration, opened", async () => {
    const res = await fromThePod(`/configuration/users/${alice.userId}`);

    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({
      owner: { user: alice.userId, name: 'Alice' },
      userConfiguration: accountOf(alice),
      missing: { userForm: [] },
    });
  });

  it('withholds the User configuration of a person no longer among Allowed users, so their webhooks reach nothing', async () => {
    const allowed = await app.inject({
      method: 'PUT',
      url: `${TENANT_SERVICES}/${service.id}/allowed-users`,
      headers: admin.headers,
      payload: { selection: { mode: 'selected', userIds: [bob.userId] } },
    });
    expect(allowed.statusCode, allowed.body).toBe(200);

    const fetched = await fromThePod(`/configuration/users/${alice.userId}`);
    const res = await postWebhook({ account: accountOf(alice).accountId, key: 'meeting-2' });

    expect(fetched.json()).toEqual({
      owner: { user: alice.userId, name: 'Alice' },
      userConfiguration: null,
      withheld: 'owner-not-allowed',
      missing: { userForm: [] },
    });
    expect(await res.json()).toEqual({ delivered: 0 });
    expect(await storedKeys(alicesProject)).toEqual([]);
  });

  it('withholds the User configuration of a person no longer a member, without naming them', async () => {
    await db
      .delete(userTenants)
      .where(and(eq(userTenants.userId, alice.userId), eq(userTenants.tenantId, admin.tenant.tenantId)));

    const res = await fromThePod(`/configuration/users/${alice.userId}`);

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      owner: null,
      userConfiguration: null,
      withheld: 'owner-not-member',
      missing: { userForm: [] },
    });
  });

  it('answers a person who never connected as not connected', async () => {
    const carol = await named('Carol', await addMember(app, admin.tenant, EVERYDAY));

    const res = await fromThePod(`/configuration/users/${carol.userId}`);

    expect(res.json()).toEqual({
      owner: { user: carol.userId, name: 'Carol' },
      userConfiguration: null,
      withheld: 'not-connected',
      missing: { userForm: [] },
    });
  });

  it("refuses the fetch without the pod's Gateway Key", async () => {
    const res = await app.inject({ method: 'GET', url: `/api/gateway/configuration/users/${alice.userId}` });

    expect(res.statusCode).toBe(401);
  });
});
