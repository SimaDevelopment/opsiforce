import assert from 'node:assert/strict';
import { test } from 'node:test';

import { registerWebSearch, type WebSearchProvider } from '../websearch/search.ts';

const GATEWAY_URL = 'http://service-gateway.test/api/gateway';
const GATEWAY_KEY = 'gw-test-key';
const GATEWAY_ENV = { SERVICE_GATEWAY_URL: `${GATEWAY_URL}/`, SERVICE_GATEWAY_API_KEY: GATEWAY_KEY };

type Request = { url: string; method: string | undefined; authorization: string | null; body: unknown };

type Backend = (request: Request) => Response | Promise<Response>;

async function registered(options: { env?: Record<string, string | undefined>; backend?: Backend } = {}) {
  const requests: Request[] = [];
  const added: WebSearchProvider[] = [];
  const defaults: string[] = [];
  const backend = options.backend ?? (() => Response.json({ results: [] }));
  await registerWebSearch({
    env: options.env ?? GATEWAY_ENV,
    transform: async (callback) => {
      callback({ add: (provider) => added.push(provider), default: { set: (id) => defaults.push(id) } });
    },
    fetch: async (input, init) => {
      const request = {
        url: String(input),
        method: init?.method,
        authorization: new Headers(init?.headers).get('authorization'),
        body: JSON.parse(String(init?.body)),
      };
      requests.push(request);
      return backend(request);
    },
  });
  const [provider] = added;
  assert.ok(provider, 'no provider was registered');
  return { provider, added, defaults, requests };
}

function search(provider: WebSearchProvider, query = 'effect typescript') {
  return provider.execute({ query }, { signal: new AbortController().signal });
}

async function refusalOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
  assert.fail('the search did not fail');
}

test('registers the one Web search provider and makes it the default', async () => {
  const { added, defaults } = await registered();

  assert.deepEqual(
    added.map(({ id, name }) => ({ id, name })),
    [{ id: 'opsiforce', name: 'Web search' }]
  );
  assert.deepEqual(defaults, ['opsiforce']);
});

test('sends only the query to the backend with the gateway key and answers its results', async () => {
  const results = [
    { url: 'https://effect.website/', title: 'Effect', content: 'Reliable TypeScript', time: {} },
    { url: 'https://www.npmjs.com/package/effect', time: { published: 1797190215000 } },
  ];
  const { provider, requests } = await registered({ backend: () => Response.json({ results }) });

  assert.deepEqual(await search(provider), results);
  assert.deepEqual(requests, [
    {
      url: `${GATEWAY_URL}/agent/websearch`,
      method: 'POST',
      authorization: `Bearer ${GATEWAY_KEY}`,
      body: { query: 'effect typescript' },
    },
  ]);
});

test("a refusal reaches the agent with the backend's message", async () => {
  const { provider } = await registered({
    backend: () => Response.json({ statusCode: 429, message: 'try again in 12 seconds' }, { status: 429 }),
  });

  const refusal = await refusalOf(search(provider));

  assert.equal(refusal.message, 'try again in 12 seconds');
  assert.equal(refusal['~effect/Schema/Class/WebSearchMcp.ToolError' as keyof Error], true);
});

test('an answer without a message fails with its status', async () => {
  const { provider } = await registered({ backend: () => new Response('<html>bad gateway</html>', { status: 502 }) });

  assert.equal((await refusalOf(search(provider))).message, 'the search service answered HTTP 502');
});

test('an unreachable backend fails the search with a plain error', async () => {
  const { provider } = await registered({
    backend: () => {
      throw new TypeError('fetch failed');
    },
  });

  const refusal = await refusalOf(search(provider));

  assert.equal(refusal.message, 'the search service could not be reached');
  assert.equal(refusal['~effect/Schema/Class/WebSearchMcp.ToolError' as keyof Error], true);
});

test('without a gateway the provider still registers and each search fails plainly', async () => {
  const { provider, requests, defaults } = await registered({ env: {} });

  const refusal = await refusalOf(search(provider));

  assert.deepEqual(defaults, ['opsiforce']);
  assert.equal(refusal.message, 'it is not available in this environment');
  assert.deepEqual(requests, []);
});
