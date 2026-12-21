import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addMember, createTenant, type MemberFixture } from '../support/project-fixtures';
import { startFakeExaMcp, type FakeExaMcp } from '../support/fake-exa-mcp';
import { currentPeriod } from '../support/meter-period';
import { awaitEventsOf, usageOf } from './support/meter-records';
import { startSearchApp, type SearchApp, type SearchingProject } from '../support/search-app';

const PROJECT_RATE_LIMITED = /^Rate limit: this Project's Web search Rate limit is reached\. Try again in 1 second\.$/;
const PLATFORM_RATE_LIMITED =
  /^Rate limit: the platform-wide Web search Rate limit is reached\. Try again in 1 second\.$/;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function searchAtOnce(app: SearchApp, project: SearchingProject, times: number) {
  return Promise.all(
    Array.from({ length: times }, () => app.search(project.gatewayKey, { query: 'effect typescript' }))
  );
}

describe('web search Rate limits', () => {
  let exa: FakeExaMcp;
  let replica: SearchApp;
  let otherReplica: SearchApp;
  let admin: MemberFixture;

  beforeAll(async () => {
    exa = await startFakeExaMcp();
    [replica, otherReplica] = await Promise.all([startSearchApp(exa), startSearchApp(exa)]);
    admin = await addMember(replica.app, await createTenant(replica.app), ['can_manage_platform_defaults']);
  });

  beforeEach(async () => {
    expect((await setPlatform({ projectBurst: 10, projectRefillPerSecond: 1 })).statusCode).toBe(200);
  });

  afterEach(async () => {
    expect(
      (await setPlatform({ projectBurst: null, projectRefillPerSecond: null, platformRatePerSecond: null })).statusCode
    ).toBe(200);
  });

  afterAll(async () => {
    await replica?.harness.close();
    await otherReplica?.harness.close();
    await exa?.close();
  });

  beforeEach(() => exa.reset());

  function setPlatform(payload: object) {
    return replica.app.inject({
      method: 'PATCH',
      url: '/api/meters/platform/websearch',
      headers: admin.headers,
      payload,
    });
  }

  it("lets a Project's burst through at once and refuses the rest with when to search again, without asking the vendor", async () => {
    const project = await replica.createGatewayKey();

    const responses = await searchAtOnce(replica, project, 20);

    const answered = responses.filter((res) => res.statusCode === 200);
    const refused = responses.filter((res) => res.statusCode === 429);
    expect(answered.length).toBeGreaterThanOrEqual(10);
    expect(answered.length).toBeLessThanOrEqual(11);
    expect(answered.length + refused.length).toBe(20);
    for (const res of refused) {
      expect(res.headers['retry-after']).toBe('1');
      expect(res.json().message).toMatch(PROJECT_RATE_LIMITED);
    }
    expect(exa.received).toHaveLength(answered.length);
    expect(await usageOf('project', project.projectId)).toEqual({ [currentPeriod()]: answered.length });
    const events = await awaitEventsOf(project.projectId, 20);
    expect(events.filter((event) => event.outcome === 'refused_rate')).toEqual(
      refused.map(() => expect.objectContaining({ counted: false, costMicrousd: 0, errorCode: 'project_rate' }))
    );
  });

  it('lets every search through when no Rate limit is set', async () => {
    expect((await setPlatform({ projectBurst: null, projectRefillPerSecond: null })).statusCode).toBe(200);
    const project = await replica.createGatewayKey();

    const responses = await searchAtOnce(replica, project, 20);

    expect(responses.map((res) => res.statusCode)).toEqual(Array.from({ length: 20 }, () => 200));
    expect(exa.received).toHaveLength(20);
  });

  it('lets the Project search again at its refill rate', async () => {
    const project = await replica.createGatewayKey();
    await searchAtOnce(replica, project, 12);
    expect((await replica.search(project.gatewayKey, { query: 'effect typescript' })).statusCode).toBe(429);

    await sleep(1100);

    expect((await replica.search(project.gatewayKey, { query: 'effect typescript' })).statusCode).toBe(200);
    expect((await replica.search(project.gatewayKey, { query: 'effect typescript' })).statusCode).toBe(429);
  });

  it("follows the platform admins' Project burst and refill", async () => {
    expect((await setPlatform({ projectBurst: 3, projectRefillPerSecond: 0.5 })).statusCode).toBe(200);
    const project = await replica.createGatewayKey();

    const responses = await searchAtOnce(replica, project, 6);

    expect(responses.filter((res) => res.statusCode === 200)).toHaveLength(3);
    const refused = responses.find((res) => res.statusCode === 429);
    expect(refused?.headers['retry-after']).toBe('2');
    expect(refused?.json().message).toMatch(/Try again in 2 seconds\.$/);
  });

  it('refuses searches across Projects once the platform-wide rate is reached', async () => {
    expect((await setPlatform({ platformRatePerSecond: 3 })).statusCode).toBe(200);
    const projects = await Promise.all([
      replica.createGatewayKey(),
      replica.createGatewayKey(),
      replica.createGatewayKey(),
    ]);

    const responses = (await Promise.all(projects.map((project) => searchAtOnce(replica, project, 2)))).flat();

    expect(responses.filter((res) => res.statusCode === 200)).toHaveLength(3);
    const refused = responses.filter((res) => res.statusCode === 429);
    expect(refused).toHaveLength(3);
    for (const res of refused) expect(res.json().message).toMatch(PLATFORM_RATE_LIMITED);
    expect(exa.received).toHaveLength(3);
    const events = (await Promise.all(projects.map((project) => awaitEventsOf(project.projectId, 2)))).flat();
    expect(events.filter((event) => event.outcome === 'refused_rate').map((event) => event.errorCode)).toEqual([
      'platform_rate',
      'platform_rate',
      'platform_rate',
    ]);
  });

  it('holds a Project to one burst however many backend replicas its searches reach', async () => {
    const project = await replica.createGatewayKey();

    const responses = (
      await Promise.all([searchAtOnce(replica, project, 10), searchAtOnce(otherReplica, project, 10)])
    ).flat();

    const answered = responses.filter((res) => res.statusCode === 200).length;
    expect(answered).toBeGreaterThanOrEqual(10);
    expect(answered).toBeLessThanOrEqual(11);
    expect(exa.received).toHaveLength(answered);
  });
});
