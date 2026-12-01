import { pickerIncludes, type UserSelection } from '@opsiforce/external-service-sdk';
import { userSelectionSchema } from '@opsiforce/external-service-sdk/platform';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../../db';
import { externalServiceAllowedUsers } from '../../../db/schema';
import { InvalidConfigurationError } from '../configuration/invalid-configuration.error';
import { tenantUsersAmong } from '../configuration/user-pickers';

const ALL_USERS: UserSelection = { mode: 'all' };

const SELECTION_LABEL = 'Who can use this service';

function chosenIdsOf(selection: UserSelection | undefined): string[] {
  return selection?.mode === 'selected' ? selection.userIds : [];
}

async function isMember(tenantId: string, userId: string): Promise<boolean> {
  return (await tenantUsersAmong(db, tenantId, [userId])).has(userId);
}

async function storedSelections(tenantId: string, serviceIds: readonly string[]): Promise<Map<string, UserSelection>> {
  const rows = await db
    .select({
      serviceId: externalServiceAllowedUsers.externalServiceId,
      selection: externalServiceAllowedUsers.selection,
    })
    .from(externalServiceAllowedUsers)
    .where(
      and(
        eq(externalServiceAllowedUsers.tenantId, tenantId),
        inArray(externalServiceAllowedUsers.externalServiceId, [...serviceIds])
      )
    );
  return new Map(rows.map((row) => [row.serviceId, row.selection]));
}

export async function allowedToUseAmong(
  tenantId: string,
  userId: string,
  serviceIds: readonly string[]
): Promise<Set<string>> {
  if (serviceIds.length === 0 || !(await isMember(tenantId, userId))) return new Set();
  const selections = await storedSelections(tenantId, serviceIds);
  return new Set(
    serviceIds.filter((serviceId) => {
      const selection = selections.get(serviceId);
      return selection === undefined || pickerIncludes(selection, userId);
    })
  );
}

export async function isAllowedToUse(tenantId: string, userId: string, serviceId: string): Promise<boolean> {
  return (await allowedToUseAmong(tenantId, userId, [serviceId])).has(serviceId);
}

export async function allowedUsersOf(tenantId: string, serviceId: string): Promise<UserSelection> {
  return (await storedSelections(tenantId, [serviceId])).get(serviceId) ?? ALL_USERS;
}

function submittedSelection(submitted: unknown): UserSelection {
  const parsed = userSelectionSchema.safeParse(submitted);
  if (!parsed.success) {
    throw new InvalidConfigurationError([
      { pointer: '/selection', message: `${SELECTION_LABEL}: choose Everyone or specific people` },
    ]);
  }
  return parsed.data.mode === 'all' ? ALL_USERS : { mode: 'selected', userIds: [...new Set(parsed.data.userIds)] };
}

export async function saveAllowedUsers(
  tenantId: string,
  serviceId: string,
  submitted: unknown,
  updatedBy: string | null
): Promise<UserSelection> {
  const selection = submittedSelection(submitted);
  return db.transaction(async (tx) => {
    const [stored] = await tx
      .select({ selection: externalServiceAllowedUsers.selection })
      .from(externalServiceAllowedUsers)
      .where(
        and(
          eq(externalServiceAllowedUsers.tenantId, tenantId),
          eq(externalServiceAllowedUsers.externalServiceId, serviceId)
        )
      )
      .for('update');
    const chosen = chosenIdsOf(selection);
    const pickable = new Set([...chosenIdsOf(stored?.selection), ...(await tenantUsersAmong(tx, tenantId, chosen))]);
    if (chosen.some((id) => !pickable.has(id))) {
      throw new InvalidConfigurationError([
        {
          pointer: '/selection',
          message: `${SELECTION_LABEL}: someone you chose isn't in this Organization. Remove them and save again.`,
        },
      ]);
    }
    const updatedAt = new Date();
    await tx
      .insert(externalServiceAllowedUsers)
      .values({ tenantId, externalServiceId: serviceId, selection, updatedBy, updatedAt })
      .onConflictDoUpdate({
        target: [externalServiceAllowedUsers.tenantId, externalServiceAllowedUsers.externalServiceId],
        set: { selection, updatedBy, updatedAt },
      });
    return selection;
  });
}
