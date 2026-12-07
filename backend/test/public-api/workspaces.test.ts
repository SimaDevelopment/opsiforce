import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WorkspaceService } from '../../src/workspace/workspace.service';
import { createPublicApiTestApp, type PublicApiTestApp } from './support/app';
import {
  addMember,
  addServiceAccount,
  createAgent,
  createSharedWorkspace,
  createTenant,
  disablePrivateWorkspaces,
  privateWorkspaceIdOf,
} from '../support/project-fixtures';

interface WorkspaceBody {
  id: string;
  name: string;
  description: string | null;
  type: 'private' | 'shared';
}

interface CallerHeaders {
  headers: Record<string, string>;
}

describe('workspaces read route', () => {
  let harness: PublicApiTestApp;
  let app: NestFastifyApplication;

  async function listWorkspaces(caller: CallerHeaders): Promise<WorkspaceBody[]> {
    const res = await app.inject({ method: 'GET', url: '/api/v1/workspaces', headers: caller.headers });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<{ items: WorkspaceBody[] }>().items;
  }

  beforeAll(async () => {
    harness = await createPublicApiTestApp();
    app = harness.app;
  });

  afterAll(async () => {
    await harness.close();
  });

  it('lists the Personal workspace and the shared ones the caller is a member of, and nothing else', async () => {
    const tenant = await createTenant(app);
    const member = await addMember(app, tenant, ['can_use_public_api']);
    const colleague = await addMember(app, tenant, ['can_use_public_api']);
    const personal = await privateWorkspaceIdOf(app, tenant, member);
    const joined = await createSharedWorkspace(app, tenant, member);
    await createSharedWorkspace(app, tenant, colleague);

    const items = await listWorkspaces(member);

    expect(items.map((item) => item.id).toSorted()).toEqual([personal, joined].toSorted());
    expect(items.find((item) => item.id === personal)).toMatchObject({ type: 'private' });
    expect(Object.keys(items.find((item) => item.id === joined) ?? {}).toSorted()).toEqual([
      'description',
      'id',
      'name',
      'type',
    ]);
  });

  it('hides a shared workspace from a caller who is not a member, though it may manage every workspace', async () => {
    const tenant = await createTenant(app);
    const owner = await addMember(app, tenant, ['can_use_public_api']);
    const admin = await addMember(app, tenant, ['can_use_public_api', 'can_manage_workspaces']);
    const theirs = await createSharedWorkspace(app, tenant, owner);

    expect((await listWorkspaces(admin)).map((item) => item.id)).not.toContain(theirs);
  });

  it('leaves out the Personal workspace once the Organization turns private workspaces off', async () => {
    const tenant = await createTenant(app);
    const member = await addMember(app, tenant, ['can_use_public_api']);
    await privateWorkspaceIdOf(app, tenant, member);
    const joined = await createSharedWorkspace(app, tenant, member);
    await disablePrivateWorkspaces(tenant);

    expect(await listWorkspaces(member)).toEqual([expect.objectContaining({ id: joined, type: 'shared' })]);
  });

  it('keeps another Organization’s workspaces out', async () => {
    const tenant = await createTenant(app);
    const other = await createTenant(app);
    const member = await addMember(app, tenant, ['can_use_public_api']);
    const foreign = await createSharedWorkspace(app, other, await addMember(app, other, ['can_use_public_api']));

    expect((await listWorkspaces(member)).map((item) => item.id)).not.toContain(foreign);
  });

  it('gives a service account only the shared workspaces it was added to', async () => {
    const tenant = await createTenant(app);
    const owner = await addMember(app, tenant, ['can_use_public_api']);
    const serviceAccount = addServiceAccount(tenant, ['can_use_public_api']);
    const workspaceId = await createSharedWorkspace(app, tenant, owner);

    expect(await listWorkspaces(serviceAccount)).toEqual([]);

    const me = await app.inject({ method: 'GET', url: '/api/v1/me', headers: serviceAccount.headers });
    const { id: serviceAccountId } = me.json<{ id: string }>();
    await app.get(WorkspaceService).addMember(workspaceId, serviceAccountId, tenant.tenantId);

    expect((await listWorkspaces(serviceAccount)).map((item) => item.id)).toEqual([workspaceId]);
  });

  it('answers ids that Create a Project accepts as workspaceId', async () => {
    const tenant = await createTenant(app);
    const member = await addMember(app, tenant, ['can_use_public_api']);
    await createSharedWorkspace(app, tenant, member);
    const agentId = await createAgent();
    const workspace = (await listWorkspaces(member)).find((item) => item.type === 'shared');
    if (!workspace) throw new Error('No shared workspace listed');

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: member.headers,
      payload: { title: 'Placed by listing', agentId, workspaceId: workspace.id },
    });

    expect(res.statusCode, res.body).toBe(201);
    const placed = res.json<{ workspace: WorkspaceBody }>().workspace;
    expect(placed).toMatchObject({ id: workspace.id, name: workspace.name });
  });
});
