import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GatewayKeyService } from '../../src/gateway/gateway-key.service';
import { startFakeExaMcp, type FakeExaMcp } from '../support/fake-exa-mcp';
import { startSearchApp, type SearchApp } from '../support/search-app';

const RECORDED_RESULTS = [
  {
    url: 'https://effect.website/',
    title: 'Effect | TypeScript for the AI Era',
    content:
      '# Reliable TypeScript for the AI era \n\n Build production-ready systems your team can ship, customers can depend on, and AI agents can work with.',
    time: {},
  },
  {
    url: 'https://github.com/Effect-TS/effect/',
    title: 'Effect-TS/effect',
    content:
      '# Effect\n\nEffect is a library for building robust, maintainable, type-safe, and production grade applications in TypeScript. It helps you handle the hard problems at scale: typed errors, dependency injection, structured concurrency, scheduling, tracing, and unified schema validation.',
    time: {},
  },
  {
    url: 'https://www.npmjs.com/package/effect',
    title: 'effect - npm',
    content: '# effect\n\n4.2.1 • Public • Published 13 days ago',
    time: { published: Date.parse('2026-12-06T19:50:15.000Z') },
  },
];

const SEARCH_CALL = {
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name: 'web_search_exa', arguments: { query: 'effect typescript', numResults: 8 } },
};

describe('web search without a configured vendor key', () => {
  let exa: FakeExaMcp;
  let searchApp: SearchApp;
  let gatewayKey: string;

  beforeAll(async () => {
    exa = await startFakeExaMcp();
    searchApp = await startSearchApp(exa);
    ({ gatewayKey } = await searchApp.createGatewayKey());
  });

  afterAll(async () => {
    await searchApp?.harness.close();
    await exa?.close();
  });

  beforeEach(() => exa.reset());

  it("asks the vendor's keyless endpoint the way opencode's own provider does and answers opencode's results", async () => {
    const res = await searchApp.search(gatewayKey, { query: 'effect typescript' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ results: RECORDED_RESULTS });
    expect(exa.received).toEqual([
      {
        path: '/mcp',
        accept: 'application/json, text/event-stream',
        contentType: 'application/json',
        body: SEARCH_CALL,
      },
    ]);
  });

  it('reads an answer sent as plain JSON as well as one sent as an event stream', async () => {
    exa.answer({
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: { content: [{ type: 'text', text: 'Title: Effect\nURL: https://effect.website\nPublished: N/A' }] },
      }),
    });

    const res = await searchApp.search(gatewayKey, { query: 'effect typescript' });

    expect(res.json()).toEqual({ results: [{ url: 'https://effect.website', title: 'Effect', time: {} }] });
  });

  it('refuses a missing, unknown or revoked gateway key without asking the vendor', async () => {
    const revoked = await searchApp.createGatewayKey();
    await searchApp.app.get(GatewayKeyService).revokeEnvironmentKeys(revoked.projectId);

    const responses = await Promise.all([
      searchApp.search(null, { query: 'effect typescript' }),
      searchApp.search('gw-not-a-key', { query: 'effect typescript' }),
      searchApp.search(revoked.gatewayKey, { query: 'effect typescript' }),
    ]);

    expect(responses.map((res) => res.statusCode)).toEqual([401, 401, 401]);
    expect(exa.received).toEqual([]);
  });

  it('accepts nothing but a bounded query and forwards nothing else to the vendor', async () => {
    const bodies = [
      {},
      { query: 42 },
      { query: '   ' },
      { query: 'x'.repeat(1001) },
      { query: 'effect typescript', numResults: 100 },
      { query: 'effect typescript', url: 'https://mcp.example-org.com/other-tool' },
    ];

    const responses = await Promise.all(bodies.map((body) => searchApp.search(gatewayKey, body)));

    expect(responses.map((res) => res.statusCode)).toEqual(bodies.map(() => 400));
    expect(exa.received).toEqual([]);
  });

  it("passes the vendor's rate limit through with when to search again", async () => {
    exa.answer({ status: 429, headers: { 'retry-after': '12' }, body: 'Too Many Requests' });

    const res = await searchApp.search(gatewayKey, { query: 'effect typescript' });

    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe('12');
    expect(res.json()).toMatchObject({ message: 'the search provider is busy; try again in 12 seconds' });
  });

  it("passes the vendor's rate limit through from its headers, even when its body never finishes", async () => {
    exa.answer({ status: 429, headers: { 'retry-after': '7' }, body: 'Too Many', afterBody: 'stall' });

    const res = await searchApp.search(gatewayKey, { query: 'effect typescript' });

    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe('7');
  });

  it('answers a plain error when the vendor fails, whether by status or by a failed tool call', async () => {
    exa.answer({ status: 500, body: 'upstream exploded' });
    const byStatus = await searchApp.search(gatewayKey, { query: 'effect typescript' });

    exa.answer({
      headers: { 'content-type': 'text/event-stream' },
      body: `event: message\ndata: ${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: { isError: true, content: [{ type: 'text', text: 'free quota exhausted' }] },
      })}\n\n`,
    });
    const byToolCall = await searchApp.search(gatewayKey, { query: 'effect typescript' });

    for (const res of [byStatus, byToolCall]) {
      expect(res.statusCode).toBe(502);
      expect(res.json()).toMatchObject({ message: 'the search provider could not answer' });
    }
  });

  it('answers no results when the vendor finds nothing, and a plain error when its reply is malformed', async () => {
    const reply = (result: unknown) => ({
      headers: { 'content-type': 'text/event-stream' },
      body: `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result })}\n\n`,
    });
    exa.answer(reply({ content: [] }));
    const empty = await searchApp.search(gatewayKey, { query: 'effect typescript' });
    exa.answer(
      reply({
        content: [
          { type: 'text', text: '' },
          { type: 'text', text: 'Title: Effect\nURL: https://effect.website\nPublished: N/A' },
        ],
      })
    );
    const afterEmptyBlock = await searchApp.search(gatewayKey, { query: 'effect typescript' });
    const malformed = [];
    for (const content of [
      'not a list',
      [null],
      [{ type: 'text', text: 7 }],
      [{ type: 'image', data: 'aW1n', mimeType: 'image/png' }],
    ]) {
      exa.answer(reply({ content }));
      malformed.push((await searchApp.search(gatewayKey, { query: 'effect typescript' })).statusCode);
    }

    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toMatchObject({ results: [] });
    expect(afterEmptyBlock.json()).toMatchObject({ results: [{ url: 'https://effect.website' }] });
    expect(malformed).toEqual([502, 502, 502, 502]);
  });

  it('stops reading an answer bigger than 256 KiB and answers a plain error', async () => {
    exa.answer({
      headers: { 'content-type': 'text/event-stream' },
      body: `data: ${'é'.repeat(64 * 1024)}\n`,
      afterBody: 'repeat',
    });

    const res = await searchApp.search(gatewayKey, { query: 'effect typescript' });

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ message: 'the search provider could not answer' });
  });

  it('answers a timeout when the vendor sends its headers and then stalls', async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const shortened = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => timeout(Math.min(ms, 200)));
    exa.answer({ headers: { 'content-type': 'text/event-stream' }, body: 'event: message\n', afterBody: 'stall' });

    try {
      const res = await searchApp.search(gatewayKey, { query: 'effect typescript' });

      expect(res.statusCode).toBe(504);
      expect(res.json()).toMatchObject({ message: 'the search provider did not answer in time' });
    } finally {
      shortened.mockRestore();
    }
  });
});

describe('web search with a configured vendor key', () => {
  let exa: FakeExaMcp;
  let searchApp: SearchApp;

  beforeAll(async () => {
    exa = await startFakeExaMcp();
    searchApp = await startSearchApp(exa, { EXA_API_KEY: 'exa secret' });
  });

  afterAll(async () => {
    await searchApp?.harness.close();
    await exa?.close();
  });

  it('sends the key to the vendor with the same call', async () => {
    const { gatewayKey } = await searchApp.createGatewayKey();

    const res = await searchApp.search(gatewayKey, { query: 'effect typescript' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ results: RECORDED_RESULTS });
    expect(exa.received).toEqual([expect.objectContaining({ path: '/mcp?exaApiKey=exa+secret', body: SEARCH_CALL })]);
  });
});
