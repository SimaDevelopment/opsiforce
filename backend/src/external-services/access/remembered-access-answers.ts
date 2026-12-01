import { Injectable } from '@nestjs/common';
import type { AccessAnswer } from '@opsiforce/external-service-sdk/server';

const MAX_REMEMBERED = 10_000;

@Injectable()
export class RememberedAccessAnswers {
  private readonly answers = new Map<string, AccessAnswer>();

  get(key: string): AccessAnswer | undefined {
    return this.answers.get(key);
  }

  set(key: string, answer: AccessAnswer): void {
    this.answers.delete(key);
    this.answers.set(key, answer);
    if (this.answers.size <= MAX_REMEMBERED) return;
    const oldest = this.answers.keys().next();
    if (!oldest.done) this.answers.delete(oldest.value);
  }
}
