import { defaultRepeatStrategy } from 'bullmq';
import type { ScheduleStatus } from './schedule.types';

export function nextRunAtOf(
  schedule: { status: ScheduleStatus; runAt: Date | null; cronPattern: string | null; timeZone: string },
  now: number
): Date | null {
  if (schedule.status !== 'active') return null;
  if (schedule.runAt !== null) return schedule.runAt;
  if (schedule.cronPattern === null) return null;
  try {
    const next = defaultRepeatStrategy(now, { pattern: schedule.cronPattern, tz: schedule.timeZone });
    return typeof next === 'number' ? new Date(next) : null;
  } catch {
    return null;
  }
}
