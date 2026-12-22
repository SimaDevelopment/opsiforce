import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { GatewayIdentity } from '../gateway/gateway-key.service';
import { MeterLedger, type HeldUse, type MeterUse } from '../meter/meter-ledger';
import { MeterRateLimits } from '../meter/meter-rate-limits';
import { OutOfAllowance } from '../meter/out-of-allowance.exception';
import { RateLimited } from '../meter/rate-limited.exception';
import { ExaSearch, WebSearchVendorBusy, WebSearchVendorFailed } from './exa-search';
import type { WebSearchResult } from './web-search-result';

export type WebSearchAttempt = { use: MeterUse } & (
  | { answered: true; results: WebSearchResult[] }
  | { answered: false; error: unknown }
);

@Injectable()
export class WebSearchService {
  private readonly costMicrousd: number;

  constructor(
    private readonly exa: ExaSearch,
    private readonly ledger: MeterLedger,
    private readonly rateLimits: MeterRateLimits,
    config: ConfigService
  ) {
    this.costMicrousd = Math.round(config.getOrThrow<number>('webSearchPricePer1000Usd') * 1000);
  }

  async search(identity: GatewayIdentity, query: string): Promise<WebSearchAttempt> {
    const subject = await this.ledger.subjectOf(identity);
    const occurredAt = new Date();
    const use = {
      meter: 'websearch',
      subject,
      occurredAt,
      keyed: this.exa.keyed,
      vendor: 'exa',
      searchType: 'auto',
    } as const;

    let held: HeldUse;
    try {
      await this.rateLimits.take('websearch', subject);
      held = await this.ledger.take('websearch', subject, occurredAt);
    } catch (error) {
      if (!(error instanceof RateLimited || error instanceof OutOfAllowance)) throw error;
      return {
        answered: false,
        error,
        use: {
          ...use,
          outcome: error instanceof RateLimited ? 'refused_rate' : 'refused_allowance',
          counted: false,
          resultCount: null,
          latencyMs: null,
          costMicrousd: 0,
          errorCode: error.code,
        },
      };
    }

    const startedAt = performance.now();
    let results: WebSearchResult[];
    try {
      results = await this.exa.search(query);
    } catch (error) {
      await this.ledger.refund('websearch', subject, occurredAt);
      return {
        answered: false,
        error,
        use: {
          ...use,
          outcome: error instanceof WebSearchVendorBusy ? 'vendor_limited' : 'failed',
          counted: false,
          resultCount: null,
          latencyMs: Math.round(performance.now() - startedAt),
          costMicrousd: 0,
          errorCode:
            error instanceof WebSearchVendorFailed || error instanceof WebSearchVendorBusy ? error.code : 'internal',
        },
      };
    }

    const latencyMs = Math.round(performance.now() - startedAt);
    await this.ledger.answered(held, this.costMicrousd);
    return {
      answered: true,
      results,
      use: {
        ...use,
        outcome: 'ok',
        counted: true,
        resultCount: results.length,
        latencyMs,
        costMicrousd: this.costMicrousd,
        errorCode: null,
      },
    };
  }

  record(use: MeterUse): Promise<void> {
    return this.ledger.record(use);
  }
}
