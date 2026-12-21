import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parseWebSearchResults, type WebSearchResult } from './web-search-result';

const SEARCH_TOOL = 'web_search_exa';
const RESULT_COUNT = 8;
const SEARCH_TIMEOUT_MS = 20_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const VENDOR_FAILED = 'the search provider could not answer';
const RATE_LIMITED = 'ai.exa/rateLimited';

export class WebSearchVendorFailed extends HttpException {
  constructor(
    readonly code: string,
    message = VENDOR_FAILED,
    status = HttpStatus.BAD_GATEWAY
  ) {
    super(message, status);
  }
}

export class WebSearchVendorBusy extends Error {
  constructor(
    readonly retryAfterSeconds: number | undefined,
    readonly code = 'status_429'
  ) {
    super(
      retryAfterSeconds === undefined
        ? 'the search provider is busy; try again later'
        : `the search provider is busy; try again in ${retryAfterSeconds} ${retryAfterSeconds === 1 ? 'second' : 'seconds'}`
    );
  }
}

interface McpMessage {
  id?: unknown;
  method?: unknown;
  result?: { isError?: boolean; content?: unknown; _meta?: Record<string, unknown> };
  error?: { message?: unknown };
}

@Injectable()
export class ExaSearch {
  private readonly logger = new Logger(ExaSearch.name);
  private readonly mcpUrl: string;
  private readonly apiKey: string;

  constructor(config: ConfigService) {
    this.mcpUrl = config.getOrThrow<string>('exaMcpUrl');
    this.apiKey = config.get<string>('exaApiKey', '');
  }

  get keyed(): boolean {
    return this.apiKey !== '';
  }

  async search(query: string): Promise<WebSearchResult[]> {
    const url = new URL(this.mcpUrl);
    if (this.apiKey) url.searchParams.set('exaApiKey', this.apiKey);
    const { response, body } = await this.call(url, query);
    if (body === undefined) {
      this.logger.warn(`Search provider answered ${response.status} with more than ${MAX_RESPONSE_BYTES} bytes`);
      throw new WebSearchVendorFailed('too_large');
    }
    if (!response.ok) {
      this.logger.warn(`Search provider answered ${response.status}: ${body.slice(0, 500)}`);
      throw new WebSearchVendorFailed(`status_${response.status}`);
    }

    const message = answerOf(body);
    if (message?.result?.['_meta']?.[RATE_LIMITED] === true) throw new WebSearchVendorBusy(undefined, 'rate_limited');
    const content = message?.result?.content;
    if (
      !message?.result ||
      message.error ||
      message.result.isError ||
      !Array.isArray(content) ||
      !content.every(isContentBlock)
    ) {
      this.logger.warn(`Search provider failed the call: ${body.slice(0, 500)}`);
      throw new WebSearchVendorFailed('tool_error');
    }
    const text = content
      .map((block) => block.text)
      .find((item): item is string => typeof item === 'string' && item.trim() !== '');
    return text === undefined ? [] : parseWebSearchResults(text);
  }

  private async call(url: URL, query: string): Promise<{ response: Response; body: string | undefined }> {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: SEARCH_TOOL, arguments: { query, numResults: RESULT_COUNT } },
        }),
        signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      });
      if (response.status === 429) {
        void response.body?.cancel().catch(() => undefined);
        throw new WebSearchVendorBusy(retryAfterSecondsOf(response.headers.get('retry-after')));
      }
      return { response, body: await boundedTextOf(response) };
    } catch (error) {
      if (error instanceof WebSearchVendorBusy) throw error;
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new WebSearchVendorFailed(
          'timeout',
          'the search provider did not answer in time',
          HttpStatus.GATEWAY_TIMEOUT
        );
      }
      this.logger.warn(`Search provider unreachable: ${error instanceof Error ? error.message : String(error)}`);
      throw new WebSearchVendorFailed('unreachable');
    }
  }
}

async function boundedTextOf(response: Response): Promise<string | undefined> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString('utf8');
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
}

function isContentBlock(block: unknown): block is { type: string; text?: unknown } {
  return (
    typeof block === 'object' &&
    block !== null &&
    'type' in block &&
    typeof block.type === 'string' &&
    (block.type !== 'text' || ('text' in block && typeof block.text === 'string'))
  );
}

function answerOf(body: string): McpMessage | undefined {
  const payloads = [body, ...body.split('\n').flatMap((line) => (line.startsWith('data: ') ? [line.slice(6)] : []))];
  for (const payload of payloads) {
    const message = parseJson(payload.trim());
    if (message && 'id' in message && !('method' in message)) return message;
  }
  return undefined;
}

function parseJson(payload: string): McpMessage | undefined {
  if (!payload.startsWith('{')) return undefined;
  try {
    const parsed: unknown = JSON.parse(payload);
    return typeof parsed === 'object' && parsed !== null ? (parsed as McpMessage) : undefined;
  } catch {
    return undefined;
  }
}

function retryAfterSecondsOf(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, Math.ceil((at - Date.now()) / 1000)) : undefined;
}
