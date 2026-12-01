import { Module } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BifrostService } from '../../src/bifrost/bifrost.service';
import { UsageController } from '../../src/bifrost/usage.controller';
import { startFakeBifrost, type FakeBifrost } from '../support/fake-bifrost';
import { addMember, createProject, createTenant, type TenantFixture } from '../support/project-fixtures';
import { createPublicApiTestApp, type PublicApiTestApp } from '../public-api/support/app';

@Module({ controllers: [UsageController] })
class UsageRoutesModule {}

let bifrost: FakeBifrost;
let harness: PublicApiTestApp;
let app: NestFastifyApplication;

beforeAll(async () => {
  bifrost = await startFakeBifrost();
  harness = await createPublicApiTestApp(bifrost.env, [UsageRoutesModule], [BifrostService]);
  app = harness.app;
});

afterAll(async () => {
  await harness.close();
  await bifrost.close();
});

interface Scene {
  tenant: TenantFixture;
  projectId: string;
}

async function scene(): Promise<Scene> {
  const tenant = await createTenant(app);
  const projectId = await createProject(app, tenant);
  return { tenant, projectId };
}

async function headersOf(tenant: TenantFixture, permissions: string[]) {
  return (await addMember(app, tenant, permissions)).headers;
}

function bifrostWritesSince(count: number) {
  return bifrost.writes.slice(count).filter((write) => write.method === 'PUT');
}

function putKeyBudget(projectId: string, headers: Record<string, string>) {
  return app.inject({
    method: 'PUT',
    url: `/api/usage/projects/${projectId}/budgets`,
    headers,
    payload: { keyType: 'chat', maxBudget: 40, budgetDuration: '1M' },
  });
}

function putProjectBudget(projectId: string, headers: Record<string, string>) {
  return app.inject({
    method: 'PUT',
    url: `/api/usage/projects/${projectId}/budget`,
    headers,
    payload: { maxBudget: 50, budgetDuration: '1M' },
  });
}

function putTenantBudget(headers: Record<string, string>) {
  return app.inject({
    method: 'PUT',
    url: '/api/usage/tenant/budget',
    headers,
    payload: { tenantBudget: 500, budgetDuration: '1M' },
  });
}

describe('a Project’s key Budgets', () => {
  it('are refused to a member who cannot manage the Project’s budget, and Bifrost is left alone', async () => {
    const { tenant, projectId } = await scene();
    const headers = await headersOf(tenant, ['can_manage_tenant_budget']);
    const before = bifrost.writes.length;

    const res = await putKeyBudget(projectId, headers);

    expect(res.statusCode).toBe(403);
    expect(bifrostWritesSince(before)).toEqual([]);
  });

  it('are changed for a member who manages the Project’s budget', async () => {
    const { tenant, projectId } = await scene();
    const headers = await headersOf(tenant, ['can_manage_project_budget_settings']);

    const res = await putKeyBudget(projectId, headers);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toContainEqual({ keyType: 'chat', maxBudget: 40, budgetDuration: '1M', currentUsage: 0 });
  });
});

describe('a Project’s own Budget', () => {
  it('is refused to a member who cannot manage the Project’s budget, and Bifrost is left alone', async () => {
    const { tenant, projectId } = await scene();
    const headers = await headersOf(tenant, ['can_manage_tenant_budget']);
    const before = bifrost.writes.length;

    const res = await putProjectBudget(projectId, headers);

    expect(res.statusCode).toBe(403);
    expect(bifrostWritesSince(before)).toEqual([]);
  });

  it('is changed for a member who manages the Project’s budget', async () => {
    const { tenant, projectId } = await scene();
    const headers = await headersOf(tenant, ['can_manage_project_budget_settings']);

    const res = await putProjectBudget(projectId, headers);
    const read = await app.inject({ method: 'GET', url: `/api/usage/projects/${projectId}/budget`, headers });

    expect(res.statusCode).toBe(200);
    expect(read.json()).toEqual({ maxBudget: 50, budgetDuration: '1M', currentUsage: 0 });
  });
});

describe('the Organization’s Budget', () => {
  it('is refused to a member who cannot manage the Organization’s budget, and Bifrost is left alone', async () => {
    const { tenant } = await scene();
    const headers = await headersOf(tenant, ['can_manage_project_budget_settings']);
    const before = bifrost.writes.length;

    const res = await putTenantBudget(headers);

    expect(res.statusCode).toBe(403);
    expect(bifrostWritesSince(before)).toEqual([]);
  });

  it('is changed for a member who manages the Organization’s budget', async () => {
    const { tenant } = await scene();
    const headers = await headersOf(tenant, ['can_manage_tenant_budget']);
    const before = bifrost.writes.length;

    const res = await putTenantBudget(headers);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ tenantBudget: 500, budgetDuration: '1M', currentUsage: 0 });
    expect(bifrostWritesSince(before)).toEqual([
      expect.objectContaining({ body: { budget: { max_limit: 500, reset_duration: '1M' } } }),
    ]);
  });
});

describe('reading Budgets', () => {
  it('stays open to any member who can see the Project', async () => {
    const { tenant, projectId } = await scene();
    const headers = await headersOf(tenant, []);

    const reads = await Promise.all(
      [
        `/api/usage/projects/${projectId}/budgets`,
        `/api/usage/projects/${projectId}/budget`,
        '/api/usage/tenant/budget',
      ].map((url) => app.inject({ method: 'GET', url, headers }))
    );

    expect(reads.map((read) => read.statusCode)).toEqual([200, 200, 200]);
  });
});
