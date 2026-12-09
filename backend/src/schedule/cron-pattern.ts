import { ScheduleFieldRefused } from './schedule-refusal';
import { defaultRepeatStrategy } from 'bullmq';

export function assertCronPattern(cronPattern: string, timeZone: string): void {
  try {
    defaultRepeatStrategy(Date.now(), { pattern: cronPattern, tz: timeZone });
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).replace(/\.$/, '');
    throw new ScheduleFieldRefused('cronPattern', `cronPattern "${cronPattern}" is not a cron pattern: ${reason}.`);
  }
}
