import { getQueueToken } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import type { Job } from 'bullmq';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db';
import { meterThresholds, tenants, users } from '../../db/schema';
import { MeterEmailProcessor } from '../../src/meter/meter-email.processor';
import { OPSIFORCE_TENANT_GROUP_PREFIX } from '../../src/permission/sso-group-map';
import { METER_EMAIL_RETRY_JOB, MeterEventCleanupProcessor } from '../../src/meter/meter-event-cleanup.processor';
import { MeterThresholds } from '../../src/meter/meter-thresholds';
import { METER_EMAIL_QUEUE } from '../../src/meter/meter-email-job';
import { startFakeMailgun, type FakeMailgun, type ReceivedMail } from '../support/fake-mailgun';
import { waitFor } from '../support/wait-for';
import type { FakeCoalescingQueue } from '../support/infra-fakes';
import {
  addMember,
  createProject,
  createTenant,
  serviceKeyFor,
  type MemberFixture,
  type TenantFixture,
} from '../support/project-fixtures';
import { startFakeExaMcp, type FakeExaMcp } from '../support/fake-exa-mcp';
import { startSearchApp, type SearchApp } from '../support/search-app';

const PLATFORM_URL = 'https://opsiforce.example-org.test';

@Module({ providers: [MeterEmailProcessor] })
class MeterEmailRoutesModule {}

async function withEmail(member: MemberFixture): Promise<string> {
  const email = `owner-${member.userId.slice(0, 8)}@example.test`;
  await db.update(users).set({ email }).where(eq(users.id, member.userId));
  return email;
}

function nextReset(): string {
  const now = new Date();
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
  );
}

interface AuthoredProject {
  tenant: TenantFixture;
  projectId: string;
  title: string;
  gatewayKey: string;
  author: MemberFixture;
}

describe('Allowance emails', () => {
  let exa: FakeExaMcp;
  let mailgun: FakeMailgun;
  let searchApp: SearchApp;
  let emails: FakeCoalescingQueue;
  let processor: MeterEmailProcessor;

  beforeAll(async () => {
    exa = await startFakeExaMcp();
    mailgun = await startFakeMailgun();
    searchApp = await startSearchApp(
      exa,
      { ...mailgun.env, MAILGUN_TIMEOUT_MS: '500', OPSIFORCE_PUBLIC_URL: PLATFORM_URL },
      [MeterEmailRoutesModule]
    );
    emails = searchApp.app.get<FakeCoalescingQueue>(getQueueToken(METER_EMAIL_QUEUE));
    processor = searchApp.app.get(MeterEmailProcessor);
  });

  afterAll(async () => {
    await searchApp?.harness.close();
    await mailgun?.close();
    await exa?.close();
  });

  beforeEach(async () => {
    exa.reset();
    await mailgun.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function queueingSettled(): Promise<void> {
    await waitFor(
      async () => (await db.select().from(meterThresholds).where(eq(meterThresholds.emailsPending, true))).length === 0,
      1_000
    ).catch(() => undefined);
  }

  async function sendEmails(): Promise<ReceivedMail[]> {
    await queueingSettled();
    await emails.drain((job) => processor.process(job as unknown as Job));
    return mailgun.sent;
  }

  async function hourlyPass(): Promise<void> {
    await new MeterEventCleanupProcessor(searchApp.app.get(MeterThresholds)).process({ name: METER_EMAIL_RETRY_JOB });
  }

  async function authoredProject(tenant?: TenantFixture): Promise<AuthoredProject> {
    const owner = tenant ?? (await createTenant(searchApp.app));
    const author = await addMember(searchApp.app, owner);
    await withEmail(author);
    const title = `research-${author.userId.slice(0, 6)}`;
    const projectId = await createProject(searchApp.app, owner, { title, createdBy: author.userId });
    return {
      tenant: owner,
      projectId,
      title,
      author,
      gatewayKey: await serviceKeyFor(searchApp.app, owner, projectId),
    };
  }

  async function setProjectAllowance(project: AuthoredProject, value: number) {
    const owner = await addMember(searchApp.app, project.tenant, ['can_manage_project_budget_settings']);
    const res = await searchApp.app.inject({
      method: 'PUT',
      url: `/api/meters/projects/${project.projectId}/websearch/allowance`,
      headers: owner.headers,
      payload: { value },
    });
    expect(res.statusCode).toBe(200);
  }

  async function setOrganizationAllowance(tenant: TenantFixture, value: number) {
    const admin = await addMember(searchApp.app, tenant, ['can_manage_platform_defaults']);
    const res = await searchApp.app.inject({
      method: 'PUT',
      url: `/api/meters/tenants/${tenant.tenantId}/websearch/tenantAllowance`,
      headers: admin.headers,
      payload: { value },
    });
    expect(res.statusCode).toBe(200);
  }

  async function searchTimes(project: AuthoredProject, times: number): Promise<number[]> {
    const statuses: number[] = [];
    for (let i = 0; i < times; i++) {
      statuses.push((await searchApp.search(project.gatewayKey, { query: 'effect typescript' })).statusCode);
    }
    return statuses;
  }

  it("emails the Project's creator once at Nearly out of allowance and once at Out of allowance", async () => {
    const project = await authoredProject();
    const to = await withEmail(project.author);
    await setProjectAllowance(project, 5);

    expect(await searchTimes(project, 3)).toEqual([200, 200, 200]);
    expect(await sendEmails()).toEqual([]);

    expect(await searchTimes(project, 1)).toEqual([200]);
    const [nearly] = await sendEmails();
    expect(nearly).toMatchObject({ to, subject: `"${project.title}" is nearly out of its Web search allowance` });
    expect(nearly?.text).toContain(`${project.title} has used 4 of its 5 searches this month (80%).`);
    expect(nearly?.text).toContain(`It resets on ${nextReset()} (UTC).`);
    expect(nearly?.text).toContain(
      `${PLATFORM_URL}/projects/${project.projectId}?settings=budgets&tenant=${project.tenant.name}`
    );

    await mailgun.reset();
    expect(await searchTimes(project, 3)).toEqual([200, 429, 429]);
    const sent = await sendEmails();
    expect(sent.map((mail) => [mail.to, mail.subject])).toEqual([
      [to, `"${project.title}" is out of its Web search allowance`],
    ]);
    expect(sent[0]?.text).toContain(`${project.title} has used all 5 of its searches this month.`);
    expect(sent[0]?.text).toContain(`until it resets on ${nextReset()} (UTC)`);
  });

  it("emails the Organization's budget managers once at each threshold of the Organization's Allowance", async () => {
    const first = await authoredProject();
    const second = await authoredProject(first.tenant);
    const managers = await Promise.all([
      addMember(searchApp.app, first.tenant, ['can_manage_tenant_budget']),
      addMember(searchApp.app, first.tenant, ['can_manage_tenant_budget']),
    ]);
    const managerEmails = await Promise.all(managers.map(withEmail));
    await withEmail(await addMember(searchApp.app, first.tenant, ['can_manage_project_budget_settings']));
    const otherTenant = await createTenant(searchApp.app);
    await withEmail(await addMember(searchApp.app, otherTenant, ['can_manage_tenant_budget']));
    await setOrganizationAllowance(first.tenant, 5);
    const [organization] = await db.select().from(tenants).where(eq(tenants.id, first.tenant.tenantId));
    const name = organization?.displayName ?? '';

    expect(await searchTimes(first, 2)).toEqual([200, 200]);
    expect(await searchTimes(second, 2)).toEqual([200, 200]);
    const nearly = await sendEmails();
    expect(nearly.map((mail) => mail.to).toSorted()).toEqual(managerEmails.toSorted());
    for (const mail of nearly) {
      expect(mail.subject).toBe(`"${name}" is nearly out of its Web search allowance`);
      expect(mail.text).toContain(`${name} has used 4 of its 5 searches this month (80%).`);
      expect(mail.text).toContain(`${PLATFORM_URL}/settings/billing?tenant=${first.tenant.name}`);
    }

    await mailgun.reset();
    expect(await searchTimes(second, 2)).toEqual([200, 429]);
    const out = await sendEmails();
    expect(out.map((mail) => [mail.to, mail.subject]).toSorted()).toEqual(
      managerEmails.toSorted().map((to) => [to, `"${name}" is out of its Web search allowance`])
    );
  });

  it('sends Out of allowance once, and no late Nearly out, when many searches cross both thresholds at the same moment', async () => {
    const project = await authoredProject();
    await setProjectAllowance(project, 5);

    const responses = await Promise.all(
      Array.from({ length: 12 }, () => searchApp.search(project.gatewayKey, { query: 'effect typescript' }))
    );

    expect(responses.filter((res) => res.statusCode === 200)).toHaveLength(5);
    expect((await sendEmails()).map((mail) => mail.subject)).toEqual([
      `"${project.title}" is out of its Web search allowance`,
    ]);
  });

  it('sends only the Out of allowance email when one search goes straight past both thresholds', async () => {
    const project = await authoredProject();
    await setProjectAllowance(project, 1);

    expect(await searchTimes(project, 2)).toEqual([200, 429]);

    expect((await sendEmails()).map((mail) => mail.subject)).toEqual([
      `"${project.title}" is out of its Web search allowance`,
    ]);
  });

  it('emails again when the Allowance is nearly spent in a new month', async () => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2031-03-20T12:00:00Z'));
    const project = await authoredProject();
    await setProjectAllowance(project, 5);

    expect(await searchTimes(project, 4)).toEqual([200, 200, 200, 200]);
    expect(await sendEmails()).toHaveLength(1);

    vi.setSystemTime(new Date('2031-04-02T12:00:00Z'));
    await mailgun.reset();
    expect(await searchTimes(project, 4)).toEqual([200, 200, 200, 200]);
    const [april] = await sendEmails();
    expect(april?.subject).toBe(`"${project.title}" is nearly out of its Web search allowance`);
    expect(april?.text).toContain('It resets on May 1, 2031 (UTC).');
  });

  it('emails nothing for a search the vendor fails to answer, and Out of allowance once a search is answered', async () => {
    const project = await authoredProject();
    await setProjectAllowance(project, 1);
    exa.answer({ status: 500, body: 'upstream exploded' });

    expect(await searchTimes(project, 1)).toEqual([502]);
    expect(await sendEmails()).toEqual([]);

    exa.reset();
    expect(await searchTimes(project, 2)).toEqual([200, 429]);
    expect((await sendEmails()).map((mail) => mail.subject)).toEqual([
      `"${project.title}" is out of its Web search allowance`,
    ]);
  });

  it('sends no email queued for a month that has ended, and no Nearly out once Out of allowance is recorded', async () => {
    const project = await authoredProject();
    const crossing = {
      scope: 'project' as const,
      scopeId: project.projectId,
      meter: 'websearch' as const,
      used: 5,
      allowance: 5,
    };
    const period = new Date().toISOString().slice(0, 7);
    await db.insert(meterThresholds).values([
      { ...crossing, period: '2000-01', kind: 'out' },
      { ...crossing, period, kind: 'nearly_out' },
      { ...crossing, period, kind: 'out' },
    ]);
    const job = (data: object) =>
      ({ data: { ...data, userId: project.author.userId }, attemptsMade: 0, opts: {} }) as unknown as Job;

    await processor.process(job({ ...crossing, period: '2000-01', kind: 'out' }));
    await processor.process(job({ ...crossing, period, kind: 'nearly_out' }));

    expect(mailgun.sent).toEqual([]);
  });

  it("drops a past month's crossing that was never queued instead of emailing it late", async () => {
    const project = await authoredProject();
    await db.insert(meterThresholds).values({
      scope: 'project',
      scopeId: project.projectId,
      meter: 'websearch',
      period: '2000-01',
      kind: 'out',
      used: 5,
      allowance: 5,
      emailsPending: true,
    });

    await hourlyPass();

    expect(await sendEmails()).toEqual([]);
    const [stored] = await db
      .select({ emailsPending: meterThresholds.emailsPending })
      .from(meterThresholds)
      .where(eq(meterThresholds.scopeId, project.projectId));
    expect(stored).toEqual({ emailsPending: false });
  });

  it('queues an email that could not be queued on the next hourly pass, once', async () => {
    const project = await authoredProject();
    await setProjectAllowance(project, 1);
    emails.failNextAdd(new Error('queue unavailable'));

    expect(await searchTimes(project, 2)).toEqual([200, 429]);
    expect(await sendEmails()).toEqual([]);

    await hourlyPass();
    expect((await sendEmails()).map((mail) => mail.subject)).toEqual([
      `"${project.title}" is out of its Web search allowance`,
    ]);

    await mailgun.reset();
    await hourlyPass();
    expect(await sendEmails()).toEqual([]);
  });

  it("sends an Organization's queued email only to members who can still reach it and manage its budget", async () => {
    const project = await authoredProject();
    const [staying, leaving] = await Promise.all([
      addMember(searchApp.app, project.tenant, ['can_manage_tenant_budget']),
      addMember(searchApp.app, project.tenant, ['can_manage_tenant_budget']),
    ]);
    const [stayingEmail] = await Promise.all([withEmail(staying), withEmail(leaving)]);
    await setOrganizationAllowance(project.tenant, 1);

    expect(await searchTimes(project, 1)).toEqual([200]);
    await queueingSettled();
    const [{ groups }] = await db.select({ groups: users.groups }).from(users).where(eq(users.id, leaving.userId));
    const withoutThisOrganization = (groups ?? '')
      .split(',')
      .filter((group) => !group.trim().startsWith(OPSIFORCE_TENANT_GROUP_PREFIX))
      .join(',');
    await db.update(users).set({ groups: withoutThisOrganization }).where(eq(users.id, leaving.userId));

    expect((await sendEmails()).map((mail) => mail.to)).toEqual([stayingEmail]);
  });

  it('emails each recipient once when only some of their emails were queued', async () => {
    const project = await authoredProject();
    const managers = await Promise.all([
      addMember(searchApp.app, project.tenant, ['can_manage_tenant_budget']),
      addMember(searchApp.app, project.tenant, ['can_manage_tenant_budget']),
    ]);
    const managerEmails = await Promise.all(managers.map(withEmail));
    await setOrganizationAllowance(project.tenant, 1);
    emails.failNextAdd(new Error('queue unavailable'));

    expect(await searchTimes(project, 1)).toEqual([200]);
    await hourlyPass();

    expect((await sendEmails()).map((mail) => mail.to).toSorted()).toEqual(managerEmails.toSorted());
  });
});
