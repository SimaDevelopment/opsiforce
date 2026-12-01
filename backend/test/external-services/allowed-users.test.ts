import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { userTenants } from '../../db/schema';
import { isAllowedToUse } from '../../src/external-services/access/allowed-users';
import {
  createExternalServicesTestApp,
  FIXTURE_SERVICE,
  type ExternalServicesTestApp,
} from '../support/external-services-app';
import { createCustomService, ensureExternalServiceBuilder, TENANT_SERVICES } from '../support/custom-services';
import {
  builtInServiceId,
  forgetPlatformServiceConfiguration,
  platformOperator,
  tenantAdmin,
  type PersonFixture,
} from '../support/external-service-fixtures';
import { addMember, type MemberFixture } from '../support/project-fixtures';
import {
  configurePlatformService,
  gateCaller,
  mailboxIds,
  READY_FIXTURE_CRM,
  storedProjectConfiguration,
  type GateCallerFixture,
} from './support/gate';

interface TestTenant {
  caller: GateCallerFixture;
  admin: PersonFixture;
  configurer: MemberFixture;
}

function allowedUsersUrl(id: string): string {
  return `${TENANT_SERVICES}/${id}/allowed-users`;
}

function servicesUrl(caller: GateCallerFixture): string {
  return `/api/external-services/projects/${caller.projectId}/environments/${caller.projectEnvironmentId}/services`;
}

describe('Allowed users', () => {
  let harness: ExternalServicesTestApp;
  let app: NestFastifyApplication;
  let serviceId: string;
  let supportMailbox: string;
  let tenant: TestTenant;

  beforeAll(async () => {
    await ensureExternalServiceBuilder();
    harness = await createExternalServicesTestApp();
    app = harness.app;
    serviceId = await builtInServiceId(FIXTURE_SERVICE);
  });

  afterAll(async () => {
    await harness.close();
  });

  async function testTenant(): Promise<TestTenant> {
    const caller = await gateCaller(app);
    const admin = await addMember(app, caller.tenant, ['can_manage_tenant_external_services']);
    const configurer = await addMember(app, caller.tenant, ['can_configure_project_external_services']);
    return { caller, admin: { ...admin, tenant: caller.tenant }, configurer };
  }

  beforeEach(async () => {
    await forgetPlatformServiceConfiguration(FIXTURE_SERVICE);
    [supportMailbox] = mailboxIds(await configurePlatformService(app, FIXTURE_SERVICE, READY_FIXTURE_CRM)) as [string];
    tenant = await testTenant();
  });

  function readAllowedUsers(person: { headers: Record<string, string> }, id = serviceId) {
    return app.inject({ method: 'GET', url: allowedUsersUrl(id), headers: person.headers });
  }

  function writeAllowedUsers(person: { headers: Record<string, string> }, selection: unknown, id = serviceId) {
    return app.inject({ method: 'PUT', url: allowedUsersUrl(id), headers: person.headers, payload: { selection } });
  }

  function chatBar(at: TestTenant, person: MemberFixture) {
    return app.inject({ method: 'GET', url: servicesUrl(at.caller), headers: person.headers });
  }

  function connect(at: TestTenant, person: MemberFixture) {
    return app.inject({
      method: 'PUT',
      url: `${servicesUrl(at.caller)}/${serviceId}/configuration`,
      headers: person.headers,
      payload: { values: { mailbox: supportMailbox } },
    });
  }

  it('starts every service at All users', async () => {
    const read = await readAllowedUsers(tenant.admin);
    const list = await chatBar(tenant, tenant.configurer);
    const connected = await connect(tenant, tenant.configurer);

    expect(read.statusCode, read.body).toBe(200);
    expect(read.json()).toEqual({ selection: { mode: 'all' } });
    expect(list.json().services).toEqual([expect.objectContaining({ id: serviceId, allowed: true })]);
    expect(connected.statusCode, connected.body).toBe(200);
  });

  it('greys a service out for someone outside a narrowed list and refuses their connect', async () => {
    const written = await writeAllowedUsers(tenant.admin, { mode: 'selected', userIds: [tenant.admin.userId] });

    const list = await chatBar(tenant, tenant.configurer);
    const refused = await connect(tenant, tenant.configurer);

    expect(written.statusCode, written.body).toBe(200);
    expect(written.json()).toEqual({ selection: { mode: 'selected', userIds: [tenant.admin.userId] } });
    expect(list.json().services).toEqual([expect.objectContaining({ id: serviceId, allowed: false })]);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json()).toMatchObject({
      code: 'not-allowed-to-use-service',
      message: "You don't have access to Fixture CRM.",
    });
    expect(await storedProjectConfiguration(FIXTURE_SERVICE, tenant.caller.projectEnvironmentId)).toBeNull();
  });

  it("refuses the form calls of a service someone outside the list hasn't connected", async () => {
    await writeAllowedUsers(tenant.admin, { mode: 'selected', userIds: [tenant.admin.userId] });

    const calls = await Promise.all(
      ['options/listAccounts', 'info/accountsSummary', 'buttons/sendInvite'].map((call) =>
        app.inject({
          method: 'POST',
          url: `${servicesUrl(tenant.caller)}/${serviceId}/${call}`,
          headers: tenant.configurer.headers,
          payload: { values: {} },
        })
      )
    );

    for (const refused of calls) {
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.json()).toMatchObject({ code: 'not-allowed-to-use-service' });
    }
  });

  it('lets someone on the list connect', async () => {
    await writeAllowedUsers(tenant.admin, {
      mode: 'selected',
      userIds: [tenant.configurer.userId, tenant.configurer.userId],
    });

    const read = await readAllowedUsers(tenant.admin);
    const connected = await connect(tenant, tenant.configurer);

    expect(read.json()).toEqual({ selection: { mode: 'selected', userIds: [tenant.configurer.userId] } });
    expect(connected.statusCode, connected.body).toBe(200);
  });

  it("keeps a built-in's list to the Organization that wrote it", async () => {
    const other = await testTenant();
    await writeAllowedUsers(tenant.admin, { mode: 'selected', userIds: [] });

    const theirs = await readAllowedUsers(other.admin);
    const connected = await connect(other, other.configurer);

    expect(theirs.json()).toEqual({ selection: { mode: 'all' } });
    expect(connected.statusCode, connected.body).toBe(200);
  });

  it('refuses someone from another Organization', async () => {
    const stranger = await tenantAdmin(app);

    const written = await writeAllowedUsers(tenant.admin, { mode: 'selected', userIds: [stranger.userId] });

    expect(written.statusCode, written.body).toBe(400);
    expect(written.json()).toMatchObject({
      code: 'invalid-configuration',
      errors: [
        {
          pointer: '/selection',
          message:
            "Who can use this service: someone you chose isn't in this Organization. Remove them and save again.",
        },
      ],
    });
    expect((await readAllowedUsers(tenant.admin)).json()).toEqual({ selection: { mode: 'all' } });
  });

  it('refuses a selection of the wrong shape', async () => {
    const written = await writeAllowedUsers(tenant.admin, { mode: 'everyone' });

    expect(written.statusCode, written.body).toBe(400);
    expect(written.json()).toMatchObject({ code: 'invalid-configuration' });
  });

  it('keeps a stored id of someone who left the Organization, matching nothing', async () => {
    const leaver = await addMember(app, tenant.caller.tenant, []);
    await writeAllowedUsers(tenant.admin, { mode: 'selected', userIds: [leaver.userId] });
    await db
      .delete(userTenants)
      .where(and(eq(userTenants.userId, leaver.userId), eq(userTenants.tenantId, tenant.caller.tenant.tenantId)));

    const written = await writeAllowedUsers(tenant.admin, {
      mode: 'selected',
      userIds: [leaver.userId, tenant.admin.userId],
    });

    expect(written.statusCode, written.body).toBe(200);
    expect(written.json()).toEqual({ selection: { mode: 'selected', userIds: [leaver.userId, tenant.admin.userId] } });
    expect(await isAllowedToUse(tenant.caller.tenant.tenantId, leaver.userId, serviceId)).toBe(false);
    expect(await isAllowedToUse(tenant.caller.tenant.tenantId, tenant.admin.userId, serviceId)).toBe(true);
  });

  it("edits the Organization's own Custom services, and no one else's", async () => {
    const custom = await createCustomService(app, tenant.admin, 'Deploys', 'deploys');
    const stranger = await tenantAdmin(app);

    const written = await writeAllowedUsers(
      tenant.admin,
      { mode: 'selected', userIds: [tenant.admin.userId] },
      custom.id
    );
    const theirs = await readAllowedUsers(stranger, custom.id);

    expect(written.statusCode, written.body).toBe(200);
    expect((await readAllowedUsers(tenant.admin, custom.id)).json()).toEqual({
      selection: { mode: 'selected', userIds: [tenant.admin.userId] },
    });
    expect(theirs.statusCode).toBe(404);
    expect((await writeAllowedUsers(stranger, { mode: 'all' }, custom.id)).statusCode).toBe(404);
  });

  it('answers 404 for a built-in that is not Available', async () => {
    await forgetPlatformServiceConfiguration(FIXTURE_SERVICE);

    expect((await readAllowedUsers(tenant.admin)).statusCode).toBe(404);
  });

  it('lets only can_manage_tenant_external_services change the list', async () => {
    const operator = await platformOperator(app);

    expect((await readAllowedUsers(operator)).statusCode).toBe(200);
    expect((await writeAllowedUsers(operator, { mode: 'all' })).statusCode).toBe(403);
    expect((await readAllowedUsers(tenant.configurer)).statusCode).toBe(403);
  });
});
