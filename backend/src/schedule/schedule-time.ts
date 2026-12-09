import { ScheduleFieldRefused } from './schedule-refusal';
import { assertCronPattern } from './cron-pattern';

export type ScheduleTime = { cronPattern: string; runAt: null } | { cronPattern: null; runAt: Date };

const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?(Z|[+-]\d{2}:?\d{2})?$/i;

export function scheduleTimeOf(given: { cronPattern?: unknown; runAt?: unknown }, timeZone: string): ScheduleTime {
  const cronPattern = given.cronPattern ?? '';
  const runAt = given.runAt ?? '';
  if (cronPattern !== '' && runAt !== '') {
    throw new ScheduleFieldRefused(
      'cronPattern',
      'cronPattern and runAt cannot both be given: a Schedule runs on a cron pattern or once at runAt.'
    );
  }
  if (runAt !== '') return { cronPattern: null, runAt: runAtOf(runAt, timeZone) };
  if (typeof cronPattern !== 'string' || cronPattern === '') {
    throw new ScheduleFieldRefused(
      'cronPattern',
      'cronPattern or runAt is required: a cron pattern for a recurring Schedule, an ISO 8601 date-time for a one-time Schedule.'
    );
  }
  assertCronPattern(cronPattern, timeZone);
  return { cronPattern, runAt: null };
}

export function assertRunAtAhead(time: ScheduleTime, given: unknown): void {
  if (time.runAt && time.runAt.getTime() <= Date.now()) {
    throw new ScheduleFieldRefused('runAt', `runAt ${JSON.stringify(given)} is in the past.`);
  }
}

function runAtOf(value: unknown, timeZone: string): Date {
  const match = typeof value === 'string' ? ISO_DATE_TIME.exec(value) : null;
  if (!match) throw new ScheduleFieldRefused('runAt', `runAt ${JSON.stringify(value)} is not an ISO 8601 date-time.`);
  const [, year, month, day, hour, minute, second = '0', fraction = '0', offset] = match;
  const fields = [year, month, day, hour, minute, second].map(Number);
  const wallClock = Date.UTC(
    fields[0],
    fields[1] - 1,
    fields[2],
    fields[3],
    fields[4],
    fields[5],
    Number(fraction.padEnd(3, '0'))
  );
  if (!sameFields(new Date(wallClock), fields)) {
    throw new ScheduleFieldRefused('runAt', `runAt ${JSON.stringify(value)} is not an ISO 8601 date-time.`);
  }
  if (offset === undefined) return new Date(wallClockIn(timeZone, wallClock));
  return new Date(wallClock - offsetMinutes(offset) * 60_000);
}

function sameFields(date: Date, [year, month, day, hour, minute, second]: number[]): boolean {
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
  );
}

function offsetMinutes(offset: string): number {
  if (offset.toUpperCase() === 'Z') return 0;
  const digits = offset.slice(1).replace(':', '');
  const minutes = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2));
  return offset.startsWith('-') ? -minutes : minutes;
}

function wallClockIn(timeZone: string, wallClock: number): number {
  const first = wallClock - zoneOffsetAt(timeZone, wallClock);
  return wallClock - zoneOffsetAt(timeZone, first);
}

function zoneOffsetAt(timeZone: string, instant: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((entry) => entry.type === type)?.value);
  const shown = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
  return shown - Math.floor(instant / 1000) * 1000;
}
