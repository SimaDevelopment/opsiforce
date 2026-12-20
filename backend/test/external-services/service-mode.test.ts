import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../db';
import { externalServices, projectEnvironments } from '../../db/schema';
import {
  createExternalServicesTestApp,
  FIXTURE_SERVICE,
  type ExternalServicesTestApp,
} from '../support/external-services-app';
import {
  createCustomService,
  ensureExternalServiceBuilder,
  postCustomService,
  renameSlug,
  TENANT_SERVICES,
} from '../support/custom-services';
import {
  builtInServiceId,
  platformOperator,
  tenantAdmin,
  type PersonFixture,
} from '../support/external-service-fixtures';
import { BOARDS_MANIFEST, productionEnvironmentOf, writeServiceFiles } from './support/published-services';
import { publishReview, publishService } from './support/service-publishing';
import { runningDevelopment } from './support/test-lane';

const PLATFORM_SERVICES = '/api/external-services/platform/services';
const PERSONAL_BUILT_INS = resolve(__dirname, 'support/personal-built-ins');
const PERSONAL_BUILT_IN = 'fixture-diary';

const PERSONAL_BOARDS = {
  ...BOARDS_MANIFEST,
  mode: 'personal',
  userForm: [{ key: 'apiToken', type: 'secret', label: 'Your API token', required: true }],
};

function uniqueSlug(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 6)}`;
}

function serviceView(app: NestFastifyApplication, person: PersonFixture, id: string) {
  return app.inject({ method: 'GET', url: `${TENANT_SERVICES}/${id}`, headers: person.headers });
}

describe('the Service mode of a Custom External Service', () => {
  let harness: ExternalServicesTestApp;
  let app: NestFastifyApplication;
  let storageRoot: string;
  let admin: PersonFixture;

  beforeAll(async () => {
    await ensureExternalServiceBuilder();
    storageRoot = await mkdtemp(join(tmpdir(), 'service-mode-'));
    harness = await createExternalServicesTestApp({ env: { STORAGE_MOUNT_PATH: storageRoot } });
    app = harness.app;
    admin = await tenantAdmin(app);
  });

  afterAll(async () => {
    await harness.close();
    await rm(storageRoot, { recursive: true, force: true });
  });

  async function createIn(mode: 'shared' | 'personal', slug = uniqueSlug(mode)) {
    const res = await postCustomService(app, admin, { name: 'Boards', slug, mode });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<{ id: string; builderChatId: string; mode: string }>();
  }

  it('offers Personal when the template the Builder starts from carries an SDK that knows it', async () => {
    const res = await app.inject({ method: 'GET', url: `${TENANT_SERVICES}/new`, headers: admin.headers });

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ personal: { available: true, sdkVersion: '2.7.0' } });
  });

  it('stores the mode a service is created in and shows it on the service page', async () => {
    const personal = await createIn('personal');

    expect(personal.mode).toBe('personal');
    const page = await serviceView(app, admin, personal.id);
    expect(page.statusCode, page.body).toBe(200);
    expect(page.json()).toMatchObject({ mode: 'personal' });
  });

  async function templateVariantFile(builderChatId: string): Promise<string> {
    const [row] = await db
      .select({ directory: projectEnvironments.directory })
      .from(projectEnvironments)
      .where(and(eq(projectEnvironments.projectId, builderChatId), eq(projectEnvironments.isDefault, true)));
    if (!row) throw new Error(`Builder chat ${builderChatId} has no Development`);
    return join(storageRoot, row.directory, '.opsiforce', 'template-variant');
  }

  it("starts a Personal service's builder from the Personal template, and a Shared one from the usual template", async () => {
    const personal = await createIn('personal');
    const shared = await createIn('shared');

    expect(await readFile(await templateVariantFile(personal.builderChatId), 'utf8')).toBe('personal\n');
    expect(existsSync(await templateVariantFile(shared.builderChatId))).toBe(false);
  });

  it('refuses a Personal service while the template the Builder starts from carries an older SDK', async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), 'older-builder-template-'));
    const template = join(elsewhere, 'agent-config', 'agents', 'external-service-builder', 'template', 'app');
    await mkdir(template, { recursive: true });
    await writeFile(
      join(template, 'package.json'),
      JSON.stringify({
        dependencies: { '@opsiforce/external-service-sdk': 'file:./vendor/external-service-sdk-2.6.0.tgz' },
      })
    );
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(join(elsewhere, 'backend'));
    try {
      const offered = await app.inject({ method: 'GET', url: `${TENANT_SERVICES}/new`, headers: admin.headers });
      const res = await postCustomService(app, admin, {
        name: 'Boards',
        slug: uniqueSlug('personal'),
        mode: 'personal',
      });

      expect(offered.json()).toEqual({ personal: { available: false, sdkVersion: '2.7.0' } });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ type: 'urn:opsiforce:error:personal-needs-newer-sdk' });
    } finally {
      cwd.mockRestore();
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it('creates a Shared service when no mode is asked for', async () => {
    const created = await createCustomService(app, admin, 'Boards', uniqueSlug('boards'));

    expect((await serviceView(app, admin, created.id)).json()).toMatchObject({ mode: 'shared' });
  });

  it('refuses a mode that is neither Shared nor Personal', async () => {
    const res = await postCustomService(app, admin, { name: 'Boards', slug: uniqueSlug('boards'), mode: 'private' });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ type: 'urn:opsiforce:error:invalid-mode' });
  });

  it('never changes the mode afterwards', async () => {
    const personal = await createIn('personal');

    const res = await app.inject({
      method: 'PATCH',
      url: `${TENANT_SERVICES}/${personal.id}`,
      headers: admin.headers,
      payload: { slug: uniqueSlug('renamed'), mode: 'shared' },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ mode: 'personal' });
    expect((await renameSlug(app, admin, personal.id, uniqueSlug('again'))).json()).toMatchObject({
      mode: 'personal',
    });
  });

  describe('Publish', () => {
    async function developmentOf(mode: 'shared' | 'personal', manifest: unknown) {
      const service = await createIn(mode);
      const development = await runningDevelopment(app, storageRoot, service.builderChatId, manifest);
      return { service, development };
    }

    async function publishRefusal(serviceId: string) {
      const res = await publishService(app, admin, serviceId, {
        environmentId: await productionEnvironmentOf(admin.tenant.tenantId),
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ type: 'urn:opsiforce:error:check-failed' });
      return res.json<{ detail: string }>().detail;
    }

    it('refuses a Personal service whose manifest has no User form', async () => {
      const { service } = await developmentOf('personal', BOARDS_MANIFEST);

      expect(await publishRefusal(service.id)).toMatch(/This service is Personal.*"mode": "personal".*userForm/);
    });

    it('refuses a Shared service whose manifest has a User form', async () => {
      const { service } = await developmentOf('shared', PERSONAL_BOARDS);

      expect(await publishRefusal(service.id)).toMatch(/This service is Shared.*must not have a userForm/);
    });

    it('refuses a Personal service that connects every new Project', async () => {
      const { service } = await developmentOf('personal', { ...PERSONAL_BOARDS, connectedByDefault: true });

      expect(await publishRefusal(service.id)).toMatch(/a Personal service cannot connect every new Project/);
    });

    it('refuses a Personal service on an SDK older than Personal mode', async () => {
      const { service, development } = await developmentOf('personal', PERSONAL_BOARDS);
      await writeServiceFiles(storageRoot, development.directory, PERSONAL_BOARDS, { sdkVersion: '2.6.0' });

      expect(await publishRefusal(service.id)).toMatch(/Personal mode needs SDK 2\.7\.0.*2\.6\.0/);
    });

    it('shows the mismatch in the Publish dialog as a check problem', async () => {
      const { service } = await developmentOf('personal', BOARDS_MANIFEST);

      const review = await publishReview(app, admin, service.id, await productionEnvironmentOf(admin.tenant.tenantId));

      expect(review.statusCode, review.body).toBe(200);
      expect(review.json().check).toMatchObject({
        ok: false,
        problems: [{ severity: 'error', path: 'mode', message: expect.stringMatching(/This service is Personal/) }],
      });
    });

    it('passes the check of a manifest that matches its mode', async () => {
      const { service } = await developmentOf('personal', PERSONAL_BOARDS);

      const review = await publishReview(app, admin, service.id, await productionEnvironmentOf(admin.tenant.tenantId));

      expect(review.json().check).toMatchObject({ ok: true, problems: [] });
    });
  });
});

describe('the Service mode of a Built-in External Service', () => {
  let harness: ExternalServicesTestApp;
  let app: NestFastifyApplication;
  let operator: PersonFixture;

  beforeAll(async () => {
    await db
      .insert(externalServices)
      .values({ id: crypto.randomUUID(), origin: 'built_in', slug: PERSONAL_BUILT_IN })
      .onConflictDoNothing();
    await db
      .update(externalServices)
      .set({ mode: 'shared' })
      .where(and(eq(externalServices.slug, PERSONAL_BUILT_IN), isNull(externalServices.tenantId)));
    harness = await createExternalServicesTestApp({ builtInsDir: PERSONAL_BUILT_INS });
    app = harness.app;
    operator = await platformOperator(app);
  });

  afterAll(async () => {
    await harness.close();
  });

  it('is the mode its manifest declares, read when the registry syncs it', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `${PLATFORM_SERVICES}/${await builtInServiceId(PERSONAL_BUILT_IN)}`,
      headers: operator.headers,
    });

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ mode: 'personal' });
  });
});

describe('every service that existed before Service modes', () => {
  let harness: ExternalServicesTestApp;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    harness = await createExternalServicesTestApp();
    app = harness.app;
  });

  afterAll(async () => {
    await harness.close();
  });

  it('reads as Shared, built-ins included', async () => {
    const operator = await platformOperator(app);

    const res = await app.inject({
      method: 'GET',
      url: `${PLATFORM_SERVICES}/${await builtInServiceId(FIXTURE_SERVICE)}`,
      headers: operator.headers,
    });

    expect(res.json()).toMatchObject({ mode: 'shared' });
  });
});
