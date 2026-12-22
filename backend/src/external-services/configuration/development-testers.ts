import { eq } from 'drizzle-orm';
import { db } from '../../../db';
import { externalServices, users } from '../../../db/schema';
import { personNameOf, type ProjectOwner } from '../access/owner-only';
import type { Transaction } from './transaction';

export async function developmentTesterOf(serviceId: string): Promise<ProjectOwner | null> {
  const [row] = await db
    .select({ userId: users.id, displayName: users.displayName, email: users.email })
    .from(externalServices)
    .innerJoin(users, eq(users.id, externalServices.developmentTesterId))
    .where(eq(externalServices.id, serviceId));
  return row ? { userId: row.userId, name: personNameOf(row) } : null;
}

export async function makeDevelopmentTester(
  executor: Transaction | typeof db,
  serviceId: string,
  userId: string
): Promise<void> {
  await executor
    .update(externalServices)
    .set({ developmentTesterId: userId })
    .where(eq(externalServices.id, serviceId));
}
