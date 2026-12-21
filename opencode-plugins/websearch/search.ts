export const WEBSEARCH_PLUGIN_ID = 'opsiforce.websearch';
const PROVIDER_ID = 'opsiforce';
const PROVIDER_NAME = 'Web search';
const WEBSEARCH_PATH = '/agent/websearch';
const SEARCH_TIMEOUT_MS = 30_000;
const TOOL_ERROR_CLASS_ID = '~effect/Schema/Class/WebSearchMcp.ToolError';

export type WebSearchResult = {
  readonly url: string;
  readonly title?: string;
  readonly content?: string;
  readonly time: { readonly published?: number };
};

export type WebSearchProvider = {
  readonly id: string;
  readonly name: string;
  readonly execute: (
    input: { readonly query: string },
    context: { readonly signal: AbortSignal }
  ) => Promise<readonly WebSearchResult[]>;
};

type WebSearchEditor = {
  add(provider: WebSearchProvider): void;
  readonly default: { set(selection: string): void };
};

export type WebSearchHost = {
  env: Record<string, string | undefined>;
  transform: (callback: (editor: WebSearchEditor) => void) => Promise<unknown>;
  fetch?: typeof fetch;
};

class WebSearchRefusal extends Error {
  readonly [TOOL_ERROR_CLASS_ID] = true;
}

export async function registerWebSearch(host: WebSearchHost): Promise<void> {
  const provider: WebSearchProvider = {
    id: PROVIDER_ID,
    name: PROVIDER_NAME,
    execute: (input, { signal }) => searchThroughGateway(host, input.query, signal),
  };
  await host.transform((editor) => {
    editor.add(provider);
    editor.default.set(PROVIDER_ID);
  });
}

async function searchThroughGateway(
  host: WebSearchHost,
  query: string,
  signal: AbortSignal
): Promise<readonly WebSearchResult[]> {
  const { SERVICE_GATEWAY_URL: gatewayUrl, SERVICE_GATEWAY_API_KEY: gatewayKey } = host.env;
  if (!gatewayUrl || !gatewayKey) throw new WebSearchRefusal('it is not available in this environment');
  const httpFetch = host.fetch ?? fetch;
  let response: Response;
  try {
    response = await httpFetch(`${gatewayUrl.replace(/\/+$/, '')}${WEBSEARCH_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${gatewayKey}` },
      body: JSON.stringify({ query }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    throw new WebSearchRefusal(
      timedOut ? 'the search service did not answer in time' : 'the search service could not be reached',
      { cause: error }
    );
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok)
    throw new WebSearchRefusal(messageOf(body) ?? `the search service answered HTTP ${response.status}`);
  if (!isRecord(body) || !Array.isArray(body.results)) {
    throw new WebSearchRefusal('the search service answered without results');
  }
  return body.results as WebSearchResult[];
}

function messageOf(body: unknown): string | undefined {
  return isRecord(body) && typeof body.message === 'string' && body.message ? body.message : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
