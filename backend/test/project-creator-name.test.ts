import { Module } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db';
import { users } from '../db/schema';
import { ProjectController } from '../src/project/project.controller';
import { createPublicApiTestApp, type PublicApiTestApp } from './public-api/support/app';
import {
  addMember,
  createProject,
  createTenant,
  type MemberFixture,
  type TenantFixture,
} from './support/project-fixtures';

@Module({ controllers: [ProjectController] })
class ProjectRoutes {}

interface ListedProject {
  id: string;
  createdBy: string | null;
  createdByName: string | null;
}

describe('the Project list names who created each Project', () => {
  let harness: PublicApiTestApp;
  let app: NestFastifyApplication;
  let tenant: TenantFixture;
  let viewer: MemberFixture;

  beforeAll(async () => {
    harness = await createPublicApiTestApp({}, [ProjectRoutes]);
    app = harness.app;
    tenant = await createTenant(app);
    viewer = await addMember(app, tenant);
  });

  afterAll(async () => {
    await harness.close();
  });

  async function memberKnownAs(identity: { displayName?: string; email?: string }): Promise<MemberFixture> {
    const member = await addMember(app, tenant);
    await db
      .update(users)
      .set({ displayName: identity.displayName ?? null, email: identity.email ?? null })
      .where(eq(users.id, member.userId));
    return member;
  }

  async function listedFor(member: MemberFixture, projectId: string): Promise<ListedProject> {
    const res = await app.inject({ method: 'GET', url: '/api/projects', headers: member.headers });
    expect(res.statusCode).toBe(200);
    const row = res.json<ListedProject[]>().find((project) => project.id === projectId);
    if (!row) throw new Error(`Project ${projectId} is not in the list`);
    return row;
  }

  it('by display name, to another member who sees the Project', async () => {
    const creator = await memberKnownAs({ displayName: 'Dana Whitfield', email: 'dana@example-org.test' });
    const projectId = await createProject(app, tenant, { createdBy: creator.userId });

    expect(await listedFor(viewer, projectId)).toMatchObject({
      createdBy: creator.userId,
      createdByName: 'Dana Whitfield',
    });
  });

  it('by email when the creator has no display name', async () => {
    const creator = await memberKnownAs({ email: 'sam@example-org.test' });
    const projectId = await createProject(app, tenant, { createdBy: creator.userId });

    expect((await listedFor(viewer, projectId)).createdByName).toBe('sam@example-org.test');
  });

  it('with no name when the Project has no creator', async () => {
    const projectId = await createProject(app, tenant);

    expect(await listedFor(viewer, projectId)).toMatchObject({ createdBy: null, createdByName: null });
  });
});
