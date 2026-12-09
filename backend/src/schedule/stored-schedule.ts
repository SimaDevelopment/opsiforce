import type { projectSchedules } from '../../db/schema';
import type { CreateScheduleDto } from './schedule.types';

export type ScheduleRow = typeof projectSchedules.$inferSelect;

export function scheduleDtoOf(row: ScheduleRow): CreateScheduleDto {
  const when = row.runAt ? { runAt: row.runAt.toISOString() } : { cronPattern: row.cronPattern ?? undefined };
  const time = { name: row.name, ...when, isActive: row.isActive };
  if (row.kind === 'agent') {
    return { ...time, kind: 'agent', prompt: row.prompt ?? '', session: row.session ?? 'same' };
  }
  return {
    ...time,
    kind: 'app',
    targetPath: row.targetPath ?? '/',
    method: row.method ?? undefined,
    body: row.body ?? undefined,
    headers: isStringRecord(row.headers) ? row.headers : undefined,
  };
}

export function isStringRecord(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object') return false;
  return Object.values(value).every((entry) => typeof entry === 'string');
}
