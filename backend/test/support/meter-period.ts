export function currentPeriod(): string {
  return new Date().toISOString().slice(0, 7);
}
