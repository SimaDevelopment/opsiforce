import { BadRequestException } from '@nestjs/common';

export const DEFAULT_SESSION_LIFETIME_DAYS = 7;
const MAX_SESSION_LIFETIME_DAYS = 90;
const SECONDS_PER_DAY = 24 * 60 * 60;

export function normalizeSessionLifetimeDays(raw: unknown): number {
  if (raw === undefined || raw === null) return DEFAULT_SESSION_LIFETIME_DAYS;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > MAX_SESSION_LIFETIME_DAYS) {
    throw new BadRequestException(
      `Session lifetime must be a whole number of days from 0 to ${MAX_SESSION_LIFETIME_DAYS}; 0 ends it when the browser closes`
    );
  }
  return raw;
}

export const sessionCookieMaxAge = (days: number) => days * SECONDS_PER_DAY;

export const sessionLifetimeDaysOf = (maxAge: number | undefined) =>
  maxAge && maxAge > 0 ? Math.round(maxAge / SECONDS_PER_DAY) : 0;
