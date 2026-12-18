export const DEFAULT_SESSION_LIFETIME_DAYS = 7;
const MAX_SESSION_LIFETIME_DAYS = 90;

export function parseSessionLifetimeDays(text: string): { days: number } | { error: string } {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed) || Number(trimmed) > MAX_SESSION_LIFETIME_DAYS) {
    return { error: `Stay signed in for takes a whole number of days from 0 to ${MAX_SESSION_LIFETIME_DAYS}` };
  }
  return { days: Number(trimmed) };
}
