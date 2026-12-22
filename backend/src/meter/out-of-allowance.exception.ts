import { HttpException, HttpStatus } from '@nestjs/common';
import type { MeterValue } from '../../db/schema';
import { METERS } from './meter-settings';

export type AllowanceScope = 'project' | 'tenant';

const SCOPE_NAMES: Record<AllowanceScope, string> = { project: 'Project', tenant: 'Organization' };

export class OutOfAllowance extends HttpException {
  constructor(
    readonly meter: MeterValue,
    readonly scope: AllowanceScope,
    readonly allowance: number,
    readonly resetsAt: Date
  ) {
    const { name, unit, carryOn } = METERS[meter];
    super(
      `Out of allowance: this ${SCOPE_NAMES[scope]}'s ${name} Allowance of ${allowance} ${unit} a month is used up. It resets on ${resetsAt.toISOString().slice(0, 10)} (UTC). ${carryOn}`,
      HttpStatus.TOO_MANY_REQUESTS
    );
  }

  get code(): string {
    return `${this.scope}_allowance`;
  }
}
