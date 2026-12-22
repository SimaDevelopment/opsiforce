import { Module } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppUsersModule } from '../../src/app-users/app-users.module';
import type { AppSignInSetup } from '../../src/project/app-sign-in-setup.service';
import { GatewayKeyService } from '../../src/gateway/gateway-key.service';
import { ProjectAppUsersController } from '../../src/project/project-app-users.controller';
import { ProjectController } from '../../src/project/project.controller';
import { SignInProvidersModule } from '../../src/sign-in-provider/sign-in-provider.module';
import { addMember, createProject, createTenant, type TenantFixture } from '../support/project-fixtures';
import { createExternalServicesTestApp, type ExternalServicesTestApp } from '../support/external-services-app';

const STAFF = {
  name: 'Example staff',
  discoveryUrl: 'https://login.microsoftonline.com/example-org/v2.0',
  clientId: 'example-client',
  clientSecret: 'example-secret-1',
  scope: 'openid profile email https://graph.microsoft.com/Files.Read',
  requiredClaimName: 'roles',
  requiredClaimValues: ['may-open-apps'],
  groupsClaim: 'groups',
};

const STAFF_SUMMARY = {
  name: STAFF.name,
  scope: STAFF.scope,
  groupsClaim: 'groups',
  restrictsWhoSignsIn: true,
};

@Module({ imports: [AppUsersModule], controllers: [ProjectController, ProjectAppUsersController] })
class AppAuthRoutes {}

let harness: ExternalServicesTestApp;
let app: NestFastifyApplication;

beforeAll(async () => {
  harness = await createExternalServicesTestApp({ extraModules: [SignInProvidersModule, AppAuthRoutes] });
  app = harness.app;
});

afterAll(async () => {
  await harness.close();
});

async function registerProvider(tenant: TenantFixture, payload: Record<string, unknown> = STAFF): Promise<string> {
  const admin = await addMember(app, tenant, ['can_manage_tenant_sign_in_providers']);
  const res = await app.inject({ method: 'POST', url: '/api/sign-in-providers', headers: admin.headers, payload });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ id: string }>().id;
}

async function asOwner(tenant: TenantFixture, method: 'PUT' | 'POST', url: string, payload: Record<string, unknown>) {
  const owner = await addMember(app, tenant, ['can_manage_project_auth_settings']);
  const res = await app.inject({ method, url, headers: owner.headers, payload });
  expect(res.statusCode, res.body).toBeLessThan(300);
}

function chooseAccess(tenant: TenantFixture, projectId: string, payload: Record<string, unknown>): Promise<void> {
  return asOwner(tenant, 'PUT', `/api/projects/${projectId}/environments/${projectId}/auth`, payload);
}

async function askSignInSetup(tenant: TenantFixture, projectId: string) {
  const key = await app.get(GatewayKeyService).createKey(projectId, projectId, tenant.tenantId);
  const res = await app.inject({
    method: 'GET',
    url: '/api/gateway/app/sign-in',
    headers: { authorization: `Bearer ${key}` },
  });
  expect(res.statusCode, res.body).toBe(200);
  return { body: res.body, setup: res.json<AppSignInSetup>() };
}

describe("the agent asking how its App's visitors sign in", () => {
  it('hears that a new App is public, and which Sign-in providers the Organization offers', async () => {
    const tenant = await createTenant(app);
    await registerProvider(tenant);
    const projectId = await createProject(app, tenant);

    const { setup } = await askSignInSetup(tenant, projectId);

    expect(setup).toEqual({
      mode: 'public',
      signInProvider: null,
      forwardsAccessToken: false,
      bypassAuthPaths: [],
      appUserRoles: [],
      signInProviders: [STAFF_SUMMARY],
    });
  });

  it('hears the Sign-in provider the owner chose, with token forwarding', async () => {
    const tenant = await createTenant(app);
    const providerId = await registerProvider(tenant);
    const projectId = await createProject(app, tenant);
    await chooseAccess(tenant, projectId, {
      mode: 'provider',
      signInProviderId: providerId,
      config: { forwardAccessToken: true },
    });

    const { setup } = await askSignInSetup(tenant, projectId);

    expect(setup).toMatchObject({ mode: 'provider', signInProvider: STAFF.name, forwardsAccessToken: true });
  });

  it('hears the App Users roles and the paths that skip sign-in', async () => {
    const tenant = await createTenant(app);
    const projectId = await createProject(app, tenant);
    await asOwner(tenant, 'POST', `/api/projects/${projectId}/app-user-roles`, { name: 'editor' });
    await chooseAccess(tenant, projectId, { mode: 'app_users', bypassAuthPaths: ['/api/webhooks'] });

    const { setup } = await askSignInSetup(tenant, projectId);

    expect(setup).toMatchObject({
      mode: 'app_users',
      signInProvider: null,
      bypassAuthPaths: ['/api/webhooks'],
      appUserRoles: ['editor'],
    });
  });

  it('never hears a client ID, a client secret, an issuer or who may sign in', async () => {
    const tenant = await createTenant(app);
    await registerProvider(tenant);
    const projectId = await createProject(app, tenant);

    const { body } = await askSignInSetup(tenant, projectId);

    for (const hidden of [STAFF.clientId, STAFF.clientSecret, 'login.microsoftonline.com', 'may-open-apps']) {
      expect(body).not.toContain(hidden);
    }
  });

  it("never hears another Organization's Sign-in providers", async () => {
    await registerProvider(await createTenant(app));
    const tenant = await createTenant(app);
    const projectId = await createProject(app, tenant);

    const { setup } = await askSignInSetup(tenant, projectId);

    expect(setup.signInProviders).toEqual([]);
  });

  it('is refused without a Gateway Key', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/gateway/app/sign-in' });

    expect(res.statusCode).toBe(401);
  });
});
