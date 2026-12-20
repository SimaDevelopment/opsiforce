import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { db } from '../../../db';
import { projects, users } from '../../../db/schema';
import type { Transaction } from '../configuration/transaction';

export interface ProjectOwner {
  userId: string;
  name: string;
}

export function personNameOf(person: { displayName: string | null; email: string | null }): string {
  return person.displayName ?? person.email ?? 'its creator';
}

export async function ownersOfOwnerOnly(projectIds: readonly string[]): Promise<Map<string, ProjectOwner>> {
  if (projectIds.length === 0) return new Map();
  const rows = await db
    .select({
      projectId: projects.id,
      userId: users.id,
      displayName: users.displayName,
      email: users.email,
    })
    .from(projects)
    .innerJoin(users, eq(users.id, projects.ownerOnlyUserId))
    .where(and(inArray(projects.id, [...projectIds]), isNotNull(projects.ownerOnlyUserId)));
  return new Map(rows.map((row) => [row.projectId, { userId: row.userId, name: personNameOf(row) }]));
}

export async function makeOwnerOnly(tx: Transaction, projectId: string, ownerId: string): Promise<void> {
  await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for('update');
  await tx
    .update(projects)
    .set({ ownerOnlyUserId: ownerId })
    .where(and(eq(projects.id, projectId), isNull(projects.ownerOnlyUserId)));
}

export async function makeOwnerOnlyToCreator(tx: Transaction, projectId: string): Promise<void> {
  const [row] = await tx
    .select({ createdBy: projects.createdBy, kind: projects.kind, ownerOnlyUserId: projects.ownerOnlyUserId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .for('update');
  if (!row || row.kind !== null || row.ownerOnlyUserId !== null) return;
  if (row.createdBy === null) throw new Error(`Project ${projectId} has no creator to open only for`);
  await tx.update(projects).set({ ownerOnlyUserId: row.createdBy }).where(eq(projects.id, projectId));
}
