import { HttpException, HttpStatus } from '@nestjs/common';
import type { MeterValue } from '../../db/schema';
import { METERS } from './meter-settings';

export type RateLimitScope = 'project' | 'platform';

const SCOPE_NAMES: Record<RateLimitScope, string> = { project: "this Project's", platform: 'the platform-wide' };

export class RateLimited extends HttpException {
  constructor(
    readonly meter: MeterValue,
    readonly scope: RateLimitScope,
    readonly retryAfterSeconds: number
  ) {
    super(
      `Rate limit: ${SCOPE_NAMES[scope]} ${METERS[meter].name} Rate limit is reached. Try again in ${retryAfterSeconds} ${retryAfterSeconds === 1 ? 'second' : 'seconds'}.`,
      HttpStatus.TOO_MANY_REQUESTS
    );
  }

  get code(): string {
    return `${this.scope}_rate`;
  }
}
