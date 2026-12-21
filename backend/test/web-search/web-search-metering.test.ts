import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { projectGatewayKeys } from '../../db/schema';
import { GatewayKeyService } from '../../src/gateway/gateway-key.service';
import { createProject, createTenant } from '../support/project-fixtures';
import { startFakeExaMcp, type FakeExaMcp } from '../support/fake-exa-mcp';
import { currentPeriod } from '../support/meter-period';
import { answeredOf, awaitEventsOf, eventsOf, usageOf } from './support/meter-records';
import { startSearchApp, type SearchApp } from '../support/search-app';

describe('web search metering', () => {
  let exa: FakeExaMcp;
  let searchApp: SearchApp;
  let keylessRepricedApp: SearchApp;

  beforeAll(async () => {
    exa = await startFakeExaMcp();
    searchApp = await startSearchApp(exa, { EXA_API_KEY: 'exa secret' });
    keylessRepricedApp = await startSearchApp(exa, { WEB_SEARCH_PRICE_PER_1000_USD: '4' });
  });

  afterAll(async () => {
    await searchApp?.harness.close();
    await keylessRepricedApp?.harness.close();
    await exa?.close();
  });

  beforeEach(() => exa.reset());

  it("records an answered search as one counted use and moves this month's count for its Project and Organization", async () => {
    const project = await searchApp.createGatewayKey();

    const res = await searchApp.search(project.gatewayKey, { query: 'effect typescript' });

    expect(res.statusCode).toBe(200);
    const [event, ...others] = await awaitEventsOf(project.projectId, 1);
    expect(others).toEqual([]);
    expect(event).toMatchObject({
      meter: 'websearch',
      tenantId: project.tenantId,
      projectId: project.projectId,
      projectEnvironmentId: project.projectId,
      outcome: 'ok',
      counted: true,
      keyed: true,
      vendor: 'exa',
      searchType: 'auto',
      resultCount: 3,
      costMicrousd: 7000,
      errorCode: null,
    });
    expect(event?.latencyMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(event)).not.toContain('effect typescript');
    expect(await usageOf('project', project.projectId)).toEqual({ [currentPeriod()]: 1 });
    expect(await usageOf('tenant', project.tenantId)).toEqual({ [currentPeriod()]: 1 });
    expect(await answeredOf('project', project.projectId)).toEqual({ answered: 1, costMicrousd: 7000 });
    expect(await answeredOf('tenant', project.tenantId)).toEqual({ answered: 1, costMicrousd: 7000 });
  });

  it('records a search the vendor failed to answer as failed and does not count it', async () => {
    const project = await searchApp.createGatewayKey();
    exa.answer({ status: 500, body: 'upstream exploded' });

    const res = await searchApp.search(project.gatewayKey, { query: 'effect typescript' });

    expect(res.statusCode).toBe(502);
    expect(await awaitEventsOf(project.projectId, 1)).toEqual([
      expect.objectContaining({ outcome: 'failed', counted: false, costMicrousd: 0, errorCode: 'status_500' }),
    ]);
    expect(await usageOf('project', project.projectId)).toEqual({ [currentPeriod()]: 0 });
    expect(await usageOf('tenant', project.tenantId)).toEqual({ [currentPeriod()]: 0 });
    expect(await answeredOf('tenant', project.tenantId)).toEqual({ answered: 0, costMicrousd: 0 });
  });

  it("records the vendor's own rate limit as vendor_limited and does not count it", async () => {
    const project = await searchApp.createGatewayKey();
    exa.answer({ status: 429, headers: { 'retry-after': '12' }, body: 'Too Many Requests' });

    const res = await searchApp.search(project.gatewayKey, { query: 'effect typescript' });

    expect(res.statusCode).toBe(429);
    expect(await awaitEventsOf(project.projectId, 1)).toEqual([
      expect.objectContaining({ outcome: 'vendor_limited', counted: false, costMicrousd: 0, errorCode: 'status_429' }),
    ]);
    expect(await usageOf('project', project.projectId)).toEqual({ [currentPeriod()]: 0 });
  });

  it("records the vendor's keyless rate limit, sent as a failed tool call, as vendor_limited and does not count it", async () => {
    const project = await searchApp.createGatewayKey();
    exa.answer({
      headers: { 'content-type': 'text/event-stream' },
      body: `event: message\ndata: ${JSON.stringify({
        result: {
          _meta: { 'ai.exa/rateLimited': true },
          content: [{ type: 'text', text: "You've hit Exa's free MCP rate limit." }],
          isError: true,
        },
        jsonrpc: '2.0',
        id: 1,
      })}\n\n`,
    });

    const res = await searchApp.search(project.gatewayKey, { query: 'effect typescript' });

    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual(expect.objectContaining({ message: 'the search provider is busy; try again later' }));
    expect(await awaitEventsOf(project.projectId, 1)).toEqual([
      expect.objectContaining({
        outcome: 'vendor_limited',
        counted: false,
        costMicrousd: 0,
        errorCode: 'rate_limited',
      }),
    ]);
    expect(await usageOf('project', project.projectId)).toEqual({ [currentPeriod()]: 0 });
  });

  it('counts a search made without a vendor key and marks it keyless', async () => {
    const project = await keylessRepricedApp.createGatewayKey();

    const res = await keylessRepricedApp.search(project.gatewayKey, { query: 'effect typescript' });

    expect(res.statusCode).toBe(200);
    expect(await awaitEventsOf(project.projectId, 1)).toEqual([
      expect.objectContaining({ outcome: 'ok', counted: true, keyed: false }),
    ]);
    expect(await usageOf('project', project.projectId)).toEqual({ [currentPeriod()]: 1 });
  });

  it('keeps the cost each search had when it was made after the price changes', async () => {
    const project = await searchApp.createGatewayKey();

    await searchApp.search(project.gatewayKey, { query: 'effect typescript' });
    await awaitEventsOf(project.projectId, 1);
    await keylessRepricedApp.search(project.gatewayKey, { query: 'effect typescript' });

    expect((await awaitEventsOf(project.projectId, 2)).map((event) => event.costMicrousd)).toEqual([7000, 4000]);
    expect(await usageOf('project', project.projectId)).toEqual({ [currentPeriod()]: 2 });
    expect(await answeredOf('tenant', project.tenantId)).toEqual({ answered: 2, costMicrousd: 11_000 });
  });

  it('counts the search for the Organization of the Project when the gateway key names no Organization', async () => {
    const tenant = await createTenant(searchApp.app);
    const projectId = await createProject(searchApp.app, tenant);
    const gatewayKey = await searchApp.app.get(GatewayKeyService).createKey(projectId, projectId, null);

    await searchApp.search(gatewayKey, { query: 'effect typescript' });

    expect(await awaitEventsOf(projectId, 1)).toEqual([expect.objectContaining({ tenantId: tenant.tenantId })]);
    expect(await usageOf('tenant', tenant.tenantId)).toEqual({ [currentPeriod()]: 1 });
  });

  it('records the search with no environment when the gateway key names no environment', async () => {
    const tenant = await createTenant(searchApp.app);
    const projectId = await createProject(searchApp.app, tenant);
    const gatewayKey = `gw-${randomUUID()}`;
    await db.insert(projectGatewayKeys).values({
      id: randomUUID(),
      projectId,
      projectEnvironmentId: null,
      tenantId: tenant.tenantId,
      token: gatewayKey,
    });

    await searchApp.search(gatewayKey, { query: 'effect typescript' });

    expect(await awaitEventsOf(projectId, 1)).toEqual([
      expect.objectContaining({ outcome: 'ok', projectId, projectEnvironmentId: null }),
    ]);
  });

  it('answers before the search is recorded, so recording never holds up a search', async () => {
    const project = await searchApp.createGatewayKey();

    await db.transaction(async (tx) => {
      await tx.execute(sql`lock table meter_events in exclusive mode`);

      const res = await searchApp.search(project.gatewayKey, { query: 'effect typescript' });

      expect(res.statusCode).toBe(200);
      expect(await usageOf('project', project.projectId)).toEqual({ [currentPeriod()]: 1 });
      expect(await eventsOf(project.projectId)).toEqual([]);
    });

    expect(await awaitEventsOf(project.projectId, 1)).toEqual([expect.objectContaining({ outcome: 'ok' })]);
  });
});
