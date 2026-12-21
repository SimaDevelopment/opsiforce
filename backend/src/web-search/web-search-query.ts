import { BadRequestException } from '@nestjs/common';

export const MAX_QUERY_LENGTH = 1000;

export function parseWebSearchQuery(body: unknown): string {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestException('A web search needs a body of the form { "query": "..." }');
  }
  const { query, ...rest } = body as Record<string, unknown>;
  if (Object.keys(rest).length > 0) {
    throw new BadRequestException('A web search takes only a "query"');
  }
  if (typeof query !== 'string' || query.trim() === '') {
    throw new BadRequestException('A web search needs a non-empty string "query"');
  }
  if (query.length > MAX_QUERY_LENGTH) {
    throw new BadRequestException(`A web search query is at most ${MAX_QUERY_LENGTH} characters`);
  }
  return query;
}
