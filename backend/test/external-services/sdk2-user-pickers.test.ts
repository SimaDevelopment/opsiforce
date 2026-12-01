import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { users, userTenants } from '../../db/schema';
import { createExternalServicesTestApp, type ExternalServicesTestApp } from '../support/external-services-app';
import { ensureExternalServiceBuilder, TENANT_SERVICES } from '../support/custom-services';
import { memberWithout, platformOperator, tenantAdmin, type PersonFixture } from '../support/external-service-fixtures';
import { addMember, type MemberFixture } from '../support/project-fixtures';
import { gatewayUrlOf } from './support/gate-proxy';
import { projectServiceUrl, saveProjectService, type ConfiguringProject } from './support/generating';
import {
  consumerIn,
  freePort,
  publishCustomService,
  saveCustomServiceConfiguration,
  type PublishedService,
} from './support/published-services';
import { startSdk2ServicePod, type Sdk2ServicePod } from './support/sdk2-service-pod';

const TENANT_USERS = '/api/external-services/users';

const PICKERS_MANIFEST = {
  sdk: 2,
  displayName: 'Fixture Environments',
  description: 'A pretend deploy tool whose environments say who may read and write them.',
  serviceForm: [
    { key: 'apiToken', type: 'secret', label: 'API token', required: true },
    { key: 'canWrite', type: 'users', label: 'Can write' },
    { key: 'check', type: 'button', label: 'Check', call: 'check' },
    {
      key: 'environments',
      type: 'list',
      label: 'Environments',
      item: [
        { key: 'name', type: 'text', label: 'Name', required: true },
        { key: 'canRead', type: 'users', label: 'Can read' },
      ],
    },
  ],
  projectForm: [{ key: 'environment', type: 'select', label: 'Environment', options: { call: 'environments' } }],
} as const;

const READY = { apiToken: 'environments-api-token-1' };

describe('User pickers and the user on platform calls', () => {
  let harness: ExternalServicesTestApp;
  let app: NestFastifyApplication;
  let backendUrl: string;
  let storageRoot: string;
  let podPort: number;
  let admin: PersonFixture;
  let colleague: MemberFixture;
  let service: PublishedService;
  let project: ConfiguringProject;
  let pod: Sdk2ServicePod | undefined;
  let usersSeen: { handler: string; user: string | null }[];

  beforeAll(async () => {
    await ensureExternalServiceBuilder();
    storageRoot = await mkdtemp(join(tmpdir(), 'sdk2-user-pickers-'));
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
    usersSeen = [];
    admin = await tenantAdmin(app);
    colleague = await addMember(app, admin.tenant, []);
    service = await publishCustomService(app, admin, storageRoot, { slug: 'environments', manifest: PICKERS_MANIFEST });
    const consumer = await consumerIn(app, admin.tenant);
    project = {
      ...consumer,
      configurer: await addMember(app, consumer.tenant, ['can_configure_project_external_services']),
    };
    pod = await startSdk2ServicePod({
      gatewayKey: service.key,
      gatewayUrl: gatewayUrlOf(backendUrl),
      port: podPort,
      manifest: PICKERS_MANIFEST,
      handlers: {
        options: {
          environments: (_draft, ctx) => {
            usersSeen.push({ handler: 'options.environments', user: ctx.user });
            return [{ value: 'staging', label: 'Staging' }];
          },
        },
        buttons: {
          check: (_draft, ctx) => {
            usersSeen.push({ handler: 'buttons.check', user: ctx.user });
            return { message: 'Checked', level: 'success' };
          },
        },
      },
    });
  });

  afterEach(async () => {
    await pod?.close();
    pod = undefined;
  });

  function saveService(values: Record<string, unknown>) {
    return saveCustomServiceConfiguration(app, admin, service.id, values);
  }

  async function storedServiceValues(): Promise<Record<string, unknown>> {
    const res = await app.inject({ method: 'GET', url: `${TENANT_SERVICES}/${service.id}`, headers: admin.headers });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().serviceConfiguration.values;
  }

  describe('the user on platform calls', () => {
    beforeEach(async () => {
      const saved = await saveService(READY);
      expect(saved.statusCode, saved.body).toBe(200);
    });

    it('an options call in the Project configuration dialog names the person configuring', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `${projectServiceUrl(project, service.id)}/options/environments`,
        headers: project.configurer.headers,
        payload: { values: {} },
      });

      expect(res.statusCode, res.body).toBe(200);
      expect(usersSeen).toEqual([{ handler: 'options.environments', user: project.configurer.userId }]);
    });

    it('a button on the service page names the service manager pressing it', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `${TENANT_SERVICES}/${service.id}/buttons/check`,
        headers: admin.headers,
        payload: { values: { apiToken: { stored: true } } },
      });

      expect(res.statusCode, res.body).toBe(200);
      expect(usersSeen).toEqual([{ handler: 'buttons.check', user: admin.userId }]);
    });

    it('the save hooks name the person who saved', async () => {
      const serviceSave = await saveService({ apiToken: { stored: true }, canWrite: { mode: 'all' } });
      const projectSave = await saveProjectService(app, project, service.id, { environment: 'staging' });

      expect(serviceSave.statusCode, serviceSave.body).toBe(200);
      expect(projectSave.statusCode, projectSave.body).toBe(200);
      expect(pod?.hooks.map(({ hook, caller }) => ({ hook, user: caller.user }))).toEqual([
        { hook: 'onServiceConfigurationSaved', user: admin.userId },
        { hook: 'onServiceConfigurationSaved', user: admin.userId },
        { hook: 'onProjectConfigurationSaved', user: project.configurer.userId },
      ]);
    });
  });

  describe('saving a User picker', () => {
    it('stores the people chosen once each', async () => {
      const saved = await saveService({
        ...READY,
        canWrite: { mode: 'selected', userIds: [colleague.userId, admin.userId, colleague.userId] },
        environments: [{ name: 'Staging', canRead: { mode: 'all' } }],
      });

      expect(saved.statusCode, saved.body).toBe(200);
      expect(await storedServiceValues()).toMatchObject({
        canWrite: { mode: 'selected', userIds: [colleague.userId, admin.userId] },
        environments: [{ name: 'Staging', canRead: { mode: 'all' } }],
      });
    });

    it('refuses someone from another Organization, naming the field', async () => {
      const stranger = await tenantAdmin(app);

      const saved = await saveService({
        ...READY,
        environments: [
          { name: 'Staging', canRead: { mode: 'selected', userIds: [colleague.userId, stranger.userId] } },
        ],
      });

      expect(saved.statusCode, saved.body).toBe(400);
      expect(saved.json()).toMatchObject({
        code: 'invalid-configuration',
        errors: [
          {
            pointer: '/environments/0/canRead',
            message: "Can read: someone you chose isn't in this Organization. Remove them and save again.",
          },
        ],
      });
    });

    it('refuses an id that names no one', async () => {
      const saved = await saveService({ ...READY, canWrite: { mode: 'selected', userIds: ['no-such-user'] } });

      expect(saved.statusCode, saved.body).toBe(400);
      expect(saved.json().errors).toEqual([
        {
          pointer: '/canWrite',
          message: "Can write: someone you chose isn't in this Organization. Remove them and save again.",
        },
      ]);
    });

    it('keeps a stored id of someone who has since left the Organization', async () => {
      const first = await saveService({ ...READY, canWrite: { mode: 'selected', userIds: [colleague.userId] } });
      expect(first.statusCode, first.body).toBe(200);
      await db
        .delete(userTenants)
        .where(and(eq(userTenants.userId, colleague.userId), eq(userTenants.tenantId, admin.tenant.tenantId)));

      const again = await saveService({
        apiToken: { stored: true },
        canWrite: { mode: 'selected', userIds: [colleague.userId, admin.userId] },
      });

      expect(again.statusCode, again.body).toBe(200);
      expect((await storedServiceValues()).canWrite).toEqual({
        mode: 'selected',
        userIds: [colleague.userId, admin.userId],
      });
    });
  });

  describe('the tenant users endpoint', () => {
    function tenantUsers(asker: { headers: Record<string, string> }, query: string) {
      return app.inject({ method: 'GET', url: `${TENANT_USERS}?${query}`, headers: asker.headers });
    }

    it('finds people of this Organization only', async () => {
      const stranger = await tenantAdmin(app);

      const res = await tenantUsers(admin, '');

      expect(res.statusCode, res.body).toBe(200);
      const ids = (res.json() as { id: string }[]).map((user) => user.id);
      expect(ids).toEqual(expect.arrayContaining([admin.userId, colleague.userId, project.configurer.userId]));
      expect(ids).not.toContain(stranger.userId);
      expect(Object.keys(res.json()[0]).toSorted()).toEqual(['displayName', 'email', 'id']);
    });

    it('searches by name or email', async () => {
      const found = await addMember(app, admin.tenant, []);
      await db
        .update(users)
        .set({ displayName: 'Ada Lovelace', email: 'ada@example-org.com' })
        .where(eq(users.id, found.userId));

      const byName = await tenantUsers(admin, 'query=lovelace');
      const byEmail = await tenantUsers(admin, 'query=ada%40example-org');

      expect(byName.json()).toEqual([{ id: found.userId, displayName: 'Ada Lovelace', email: 'ada@example-org.com' }]);
      expect(byEmail.json()).toEqual(byName.json());
    });

    it('resolves stored ids, marking those no longer in the Organization', async () => {
      const stranger = await tenantAdmin(app);

      const res = await tenantUsers(admin, `ids=${colleague.userId},${stranger.userId}`);

      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual([
        { id: colleague.userId, displayName: null, email: null },
        { id: stranger.userId, missing: true },
      ]);
    });

    it('answers a platform operator on a built-in page', async () => {
      const operator = await platformOperator(app);

      const res = await tenantUsers(operator, '');

      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual([{ id: operator.userId, displayName: null, email: null }]);
    });

    it('refuses a search to someone who manages no External Services', async () => {
      const member = await memberWithout(app);

      const res = await tenantUsers(member, 'query=a');

      expect(res.statusCode).toBe(403);
    });

    it('resolves names for any member of the Organization, for a read-only list', async () => {
      const res = await tenantUsers(colleague, `ids=${admin.userId}`);

      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual([{ id: admin.userId, displayName: expect.any(String), email: expect.any(String) }]);
    });
  });
});
