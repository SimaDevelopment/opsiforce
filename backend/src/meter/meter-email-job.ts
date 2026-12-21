import type { MeterThresholdKindValue, MeterValue } from '../../db/schema';
import type { AllowanceScope } from './out-of-allowance.exception';

export const METER_EMAIL_QUEUE = 'meter-emails';

export const METER_EMAIL_JOB = 'send';

export const METER_EMAIL_ATTEMPTS = 5;

export const METER_EMAIL_FIRST_RETRY_MS = 60_000;

export const METER_EMAIL_KEPT_SECONDS = 31 * 24 * 60 * 60;

export interface MeterThresholdKey {
  scope: AllowanceScope;
  scopeId: string;
  meter: MeterValue;
  period: string;
  kind: MeterThresholdKindValue;
}

export interface MeterEmailJobData extends MeterThresholdKey {
  userId: string;
}
