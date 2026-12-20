import { Body, Controller, HttpCode, HttpException, HttpStatus, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { finished } from 'node:stream';
import { GatewayAuthGuard } from '../gateway/gateway-auth.guard';
import type { GatewayRequest } from '../gateway/gateway-key.service';
import { RateLimited } from '../meter/rate-limited.exception';
import { Public } from '../tenant/tenant.decorator';
import { WebSearchVendorBusy } from './exa-search';
import { parseWebSearchQuery } from './web-search-query';
import type { WebSearchResult } from './web-search-result';
import { WebSearchService } from './web-search.service';

@Public()
@UseGuards(GatewayAuthGuard)
@Controller('gateway/agent')
export class WebSearchController {
  constructor(private readonly webSearch: WebSearchService) {}

  @Post('websearch')
  @HttpCode(HttpStatus.OK)
  async search(
    @Body() body: unknown,
    @Req() req: GatewayRequest,
    @Res({ passthrough: true }) reply: FastifyReply
  ): Promise<{ results: WebSearchResult[] }> {
    const query = parseWebSearchQuery(body);
    const attempt = await this.webSearch.search(req.gatewayContext, query);
    finished(reply.raw, () => void this.webSearch.record(attempt.use));

    if (attempt.answered) return { results: attempt.results };
    const { error } = attempt;
    if (error instanceof RateLimited) reply.header('retry-after', String(error.retryAfterSeconds));
    if (!(error instanceof WebSearchVendorBusy)) throw error;
    if (error.retryAfterSeconds !== undefined) reply.header('retry-after', String(error.retryAfterSeconds));
    throw new HttpException(error.message, HttpStatus.TOO_MANY_REQUESTS);
  }
}
