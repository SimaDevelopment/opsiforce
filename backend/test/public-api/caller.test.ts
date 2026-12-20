import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { users, workspaces } from '../../db/schema';
import { PERMISSIONS } from '../../src/permission/permission.constants';
import type { ApiError } from '../../src/public-api/errors/error.schema';
import { createPublicApiTestApp, type PublicApiTestApp } from './support/app';
import { tenantName, proxyHeaders, serviceAccountUsername } from '../support/proxy-identity';

const SEVERAL_PERMISSIONS = ['can_use_public_api', 'can_delete_project', 'can_manage_workspaces'];

function withoutInstance(apiError: ApiError): Omit<ApiError, 'instance'> {
  const { instance: _instance, ...rest } = apiError;
  return rest;
}

async function privateWorkspaceCount(keycloakId: string): Promise<number> {
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.keycloakId, keycloakId));
  if (!user) return 0;
  const rows = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.ownerId, user.id));
  return rows.length;
}

describe('public api caller and GET /me', () => {
  let harness: PublicApiTestApp;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    harness = await createPublicApiTestApp();
    app = harness.app;
  });

  afterAll(async () => {
    await harness.close();
  });

  describe('identity', () => {
    it('answers a single-organization caller without an organization header', async () => {
      const tenant = tenantName();
      const headers = proxyHeaders({ tenants: [tenant] });

      const res = await app.inject({ method: 'GET', url: '/api/v1/me', headers });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toMatchObject({
        username: headers['x-forwarded-preferred-username'],
        email: headers['x-forwarded-email'],
        tenant: { name: tenant },
        tenants: [{ name: tenant }],
        permissions: [...PERMISSIONS].toSorted(),
      });
      expect(body.tenant.id).toEqual(expect.any(String));
      expect(body.tenants).toHaveLength(1);
    });

    it('reports the platform user id, not the token subject', async () => {
      const userId = randomUUID();
      const headers = proxyHeaders({ userId, tenants: [tenantName()] });

      const res = await app.inject({ method: 'GET', url: '/api/v1/me', headers });

      const { id } = res.json();
      expect(id).not.toBe(userId);
      const [row] = await db.select({ id: users.id }).from(users).where(eq(users.keycloakId, userId));
      expect(id).toBe(row.id);
    });

    it('reports every permission, sorted, to a caller holding the public API permission', async () => {
      const headers = proxyHeaders({
        tenants: [tenantName()],
        permissions: SEVERAL_PERMISSIONS,
      });

      const res = await app.inject({ method: 'GET', url: '/api/v1/me', headers });

      expect(res.json().permissions).toEqual([...PERMISSIONS].toSorted());
    });

    it('leaves the Restriction out of every permission, even for a caller whose groups carry it', async () => {
      const headers = proxyHeaders({
        tenants: [tenantName()],
        permissions: ['can_use_public_api', 'restrict_public_to_own_projects'],
      });

      const res = await app.inject({ method: 'GET', url: '/api/v1/me', headers });

      expect(res.json().permissions).not.toContain('restrict_public_to_own_projects');
    });

    it('creates the user row on the first call', async () => {
      const userId = randomUUID();
      const headers = proxyHeaders({ userId, tenants: [tenantName()] });

      const before = await db.select({ id: users.id }).from(users).where(eq(users.keycloakId, userId));
      expect(before).toHaveLength(0);

      await app.inject({ method: 'GET', url: '/api/v1/me', headers });

      const after = await db.select({ id: users.id }).from(users).where(eq(users.keycloakId, userId));
      expect(after).toHaveLength(1);
    });
  });

  describe('organization selection', () => {
    it('asks a multi-organization caller to name one, listing them by id and name', async () => {
      const first = tenantName('first');
      const second = tenantName('second');
      const headers = proxyHeaders({ tenants: [first, second] });

      const res = await app.inject({ method: 'GET', url: '/api/v1/me', headers });

      expect(res.statusCode).toBe(400);
      expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
      const body = res.json();
      expect(body).toMatchObject({ type: 'urn:opsiforce:error:tenant-required', status: 400 });
      expect(body.tenants).toEqual([
        { id: expect.any(String), name: first },
        { id: expect.any(String), name: second },
      ]);
    });

    it('acts in the organization the header names', async () => {
      const first = tenantName('first');
      const second = tenantName('second');
      const headers = proxyHeaders({ tenants: [first, second], tenant: second });

      const res = await app.inject({ method: 'GET', url: '/api/v1/me', headers });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.tenant).toMatchObject({ name: second });
      expect(body.tenants.map((org: { name: string }) => org.name)).toEqual([first, second]);
    });

    it('answers one indistinguishable 403 for a foreign and for an unknown organization', async () => {
      const member = tenantName('member');
      const foreign = tenantName('foreign');
      await app.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: proxyHeaders({ tenants: [foreign] }),
      });

      const toForeign = await app.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: proxyHeaders({ tenants: [member], tenant: foreign }),
      });
      const toUnknown = await app.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: proxyHeaders({ tenants: [member], tenant: tenantName('nowhere') }),
      });

      expect(toForeign.statusCode).toBe(403);
      expect(toUnknown.statusCode).toBe(403);
      expect(withoutInstance(toForeign.json<ApiError>())).toEqual(withoutInstance(toUnknown.json<ApiError>()));
      expect(toForeign.json()).toMatchObject({ type: 'urn:opsiforce:error:tenant-forbidden', status: 403 });
    });
  });

  describe('entry permission', () => {
    it('rejects a member without can_use_public_api and names the permission', async () => {
      const headers = proxyHeaders({
        tenants: [tenantName()],
        permissions: ['can_manage_workspaces'],
      });

      const res = await app.inject({ method: 'GET', url: '/api/v1/me', headers });

      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({
        type: 'urn:opsiforce:error:permission-denied',
        status: 403,
        permission: 'can_use_public_api',
      });
    });

    it('does not leak the organization list to a caller without the entry permission', async () => {
      const headers = proxyHeaders({
        tenants: [tenantName('first'), tenantName('second')],
        permissions: [],
      });

      const res = await app.inject({ method: 'GET', url: '/api/v1/me', headers });

      expect(res.statusCode).toBe(403);
      expect(res.json().tenants).toBeUndefined();
    });
  });

  describe('missing identity', () => {
    it('answers 401 before any 403, and never a redirect', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/me' });

      expect(res.statusCode).toBe(401);
      expect(res.headers.location).toBeUndefined();
      expect(res.json()).toMatchObject({ type: 'urn:opsiforce:error:unauthenticated', status: 401 });
    });

    it('answers 401 when only the groups header arrives', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: { 'x-forwarded-groups': 'role:opsiforce_can_use_public_api' },
      });

      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ type: 'urn:opsiforce:error:unauthenticated' });
    });
  });

  describe('service accounts', () => {
    it('creates a service-account user with no Personal workspace on its first call', async () => {
      const userId = randomUUID();
      const headers = proxyHeaders({
        userId,
        username: serviceAccountUsername('telegram'),
        email: null,
        tenants: [tenantName()],
      });

      const res = await app.inject({ method: 'GET', url: '/api/v1/me', headers });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ email: null, username: headers['x-forwarded-preferred-username'] });
      expect(await privateWorkspaceCount(userId)).toBe(0);
    });

    it('still creates a Personal workspace for a human caller', async () => {
      const userId = randomUUID();
      const headers = proxyHeaders({ userId, tenants: [tenantName()] });

      const res = await app.inject({ method: 'GET', url: '/api/v1/me', headers });

      expect(res.statusCode).toBe(200);
      expect(await privateWorkspaceCount(userId)).toBe(1);
    });
  });

  describe('static mode', () => {
    it('treats the deployment-wide static identity as an admin caller and ignores bearer tokens', async () => {
      const staticHarness = await createPublicApiTestApp();
      try {
        const staticApp = staticHarness.app;
        const headers = {
          ...proxyHeaders({
            tenants: [tenantName('local')],
            permissions: SEVERAL_PERMISSIONS,
          }),
          authorization: 'Bearer not-a-real-token',
        };

        const me = await staticApp.inject({ method: 'GET', url: '/api/v1/me', headers });
        expect(me.statusCode).toBe(200);
        expect(me.json().permissions).toEqual([...PERMISSIONS].toSorted());
      } finally {
        await staticHarness.close();
      }
    });
  });
});
