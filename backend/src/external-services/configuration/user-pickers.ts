import type { Field, UserSelection } from '@opsiforce/external-service-sdk';
import { valueFieldsOf } from '@opsiforce/external-service-sdk/platform';
import { and, eq, inArray } from 'drizzle-orm';
import { userTenants } from '../../../db/schema';
import { isPlainValues, itemFieldsOf, type ConfigurationValues } from './configuration-values';
import type { ConfigurationIssue } from './invalid-configuration.error';
import type { DbExecutor } from '../../common/locks';

function idsIn(value: unknown): string[] {
  if (!isPlainValues(value) || !Array.isArray(value.userIds)) return [];
  return value.userIds.filter((id): id is string => typeof id === 'string');
}

export function pickedUserIds(form: readonly Field[], values: unknown): string[] {
  if (!isPlainValues(values)) return [];
  return valueFieldsOf(form).flatMap((field) => {
    const value = values[field.key];
    if (field.type === 'users') return idsIn(value);
    if (field.type === 'list' && Array.isArray(value)) {
      return value.flatMap((item) => pickedUserIds(itemFieldsOf(field), item));
    }
    return [];
  });
}

export async function tenantUsersAmong(
  executor: DbExecutor,
  tenantId: string | null,
  ids: readonly string[]
): Promise<Set<string>> {
  if (tenantId === null || ids.length === 0) return new Set();
  const rows = await executor
    .select({ userId: userTenants.userId })
    .from(userTenants)
    .where(and(eq(userTenants.tenantId, tenantId), inArray(userTenants.userId, [...new Set(ids)])));
  return new Set(rows.map((row) => row.userId));
}

export interface CheckedUserPickers {
  values: ConfigurationValues;
  issues: ConfigurationIssue[];
}

function checkedSelection(selection: UserSelection): UserSelection {
  return selection.mode === 'all' ? selection : { mode: 'selected', userIds: [...new Set(selection.userIds)] };
}

export function checkedUserPickers(
  form: readonly Field[],
  values: ConfigurationValues,
  allowed: ReadonlySet<string>,
  pointer = ''
): CheckedUserPickers {
  const checked: ConfigurationValues = { ...values };
  const issues: ConfigurationIssue[] = [];
  for (const field of valueFieldsOf(form)) {
    const value = values[field.key];
    if (field.type === 'users' && isPlainValues(value)) {
      const selection = checkedSelection(value as UserSelection);
      checked[field.key] = selection;
      if (selection.mode === 'selected' && selection.userIds.some((id) => !allowed.has(id))) {
        issues.push({
          pointer: `${pointer}/${field.key}`,
          message: `${field.label ?? field.key}: someone you chose isn't in this Organization. Remove them and save again.`,
        });
      }
    } else if (field.type === 'list' && Array.isArray(value)) {
      checked[field.key] = value.map((item: ConfigurationValues, index) => {
        const inner = checkedUserPickers(itemFieldsOf(field), item, allowed, `${pointer}/${field.key}/${index}`);
        issues.push(...inner.issues);
        return inner.values;
      });
    }
  }
  return { values: checked, issues };
}
