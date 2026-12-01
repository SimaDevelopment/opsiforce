import { userSelectionSchema, type UserSelection } from './fields.ts';

export function pickerIncludes(value: UserSelection | null | undefined, user: string | null | undefined): boolean {
  if (typeof user !== 'string' || user === '') return false;
  const selection = userSelectionSchema.safeParse(value);
  if (!selection.success) return false;
  return selection.data.mode === 'all' || selection.data.userIds.includes(user);
}
