import type { Schedule } from '~/api/client';

const WEEKDAY_NAMES = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const WEEKDAY_SHORT_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const isNumber = (field: string) => /^\d+$/.test(field);

function clockTime(hour: string, minute: string): string {
  return `${Number(hour)}:${minute.padStart(2, '0')}`;
}

function weekdaysOf(field: string): number[] | null {
  if (!/^[0-7](,[0-7])*$/.test(field)) return null;
  return [...new Set(field.split(',').map((day) => Number(day) % 7))].toSorted((a, b) => a - b);
}

function daysPhrase(dayOfWeek: string): string | null {
  if (dayOfWeek === '*') return 'Every day';
  if (dayOfWeek === '1-5' || dayOfWeek === 'MON-FRI') return 'Weekdays';
  const days = weekdaysOf(dayOfWeek);
  if (!days) return null;
  if (days.join(',') === '0,6') return 'Weekends';
  if (days.length === 1) return WEEKDAY_NAMES[days[0]];
  return days.map((day) => WEEKDAY_SHORT_NAMES[day]).join(', ');
}

export function cronPhrase(cronPattern: string): string {
  const fields = cronPattern.trim().split(/\s+/);
  const custom = `Custom pattern ${cronPattern}`;
  if (fields.length !== 5) return custom;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
  if (month !== '*') return custom;

  if (dayOfMonth === '*' && dayOfWeek === '*') {
    if (minute === '*' && hour === '*') return 'Every minute';
    const everyMinutes = /^\*\/(\d+)$/.exec(minute);
    if (everyMinutes && hour === '*') return `Every ${everyMinutes[1]} minutes`;
    if (isNumber(minute) && hour === '*') return `Every hour at :${minute.padStart(2, '0')}`;
    const everyHours = /^\*\/(\d+)$/.exec(hour);
    if (isNumber(minute) && everyHours) return `Every ${everyHours[1]} hours at :${minute.padStart(2, '0')}`;
  }

  if (!isNumber(minute) || !isNumber(hour)) return custom;
  const at = clockTime(hour, minute);
  if (dayOfMonth !== '*') {
    return isNumber(dayOfMonth) && dayOfWeek === '*' ? `Monthly on day ${Number(dayOfMonth)} at ${at}` : custom;
  }
  const days = daysPhrase(dayOfWeek);
  return days ? `${days} at ${at}` : custom;
}

export function onceMoment(runAt: string, timeZone: string, now = Date.now()): string {
  const sameYear = new Date(runAt).getFullYear() === new Date(now).getFullYear();
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: 'numeric',
    month: 'short',
    year: sameYear ? undefined : 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(runAt));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? '';
  const date = [part('day'), part('month'), part('year')].filter(Boolean).join(' ');
  return `${date} ${part('hour')}:${part('minute')}`;
}

export function isOneTime(schedule: Pick<Schedule, 'runAt'>): boolean {
  return schedule.runAt !== null;
}

export function schedulePhrase(schedule: Pick<Schedule, 'runAt' | 'cronPattern' | 'timeZone'>, now = Date.now()) {
  if (schedule.runAt !== null) return `Once, ${onceMoment(schedule.runAt, schedule.timeZone, now)}`;
  return cronPhrase(schedule.cronPattern ?? '');
}
