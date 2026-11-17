import { Module } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Job } from 'bullmq';
import { and, eq } from 'drizzle-orm';
import { callerIdentityHeader } from '@opsiforce/external-service-sdk/server';
import { db } from '../../../db';
import { agents, budgetHourlyPass, budgetNotifications, projects, tenants, users } from '../../../db/schema';
import { BifrostService } from '../../../src/bifrost/bifrost.service';
import { UsageController } from '../../../src/bifrost/usage.controller';
import { BudgetCheckProcessor } from '../../../src/budgets/budget-check.processor';
import { BudgetEmailProcessor } from '../../../src/budgets/budget-email.processor';
import { BudgetHourlyPassProcessor } from '../../../src/budgets/budget-hourly-pass.processor';
import {
  BUDGET_CHECK_QUEUE,
  BUDGET_EMAIL_JOB,
  BUDGET_EMAIL_QUEUE,
  type BudgetNotificationKind,
} from '../../../src/budgets/budgets.types';
import { DefaultsController } from '../../../src/defaults/defaults.controller';
import { GatewayKeyService } from '../../../src/gateway/gateway-key.service';
import { TranscriptionController } from '../../../src/transcription/transcription.controller';
import { TranscriptionService } from '../../../src/transcription/transcription.service';
import { seedLiveAgent } from '../../support/agent-fixtures';
import type { AgentStatusStream, CrossedBudgetEvent } from '../../support/agent-status-stream';
import {
  startFakeBifrost,
  type FakeBifrost,
  type FakeBudgetOwner,
  type FakeBudgetSetting,
} from '../../support/fake-bifrost';
import type { FakeCoalescingQueue, QueuedJob } from '../../support/infra-fakes';
import type { FakeMailgun } from '../../support/fake-mailgun';
import {
  createObservationSeam,
  type ObservationSeam,
  type ObservedProject,
  type RunError,
} from '../../support/observation-seam';
import {
  addMember,
  callerIdentityFor,
  createProject,
  createTenant,
  stampProjectKind,
  type MemberFixture,
} from '../../support/project-fixtures';
import { waitFor } from '../../support/wait-for';

export type BudgetLevel = 'tenant' | 'project' | 'chat' | 'app';

export const RUN_ENDED_CHECK_DELAY_MS = 15_000;

export const REFUSED_FOR_BUDGET: RunError = { type: 'provider.quota', status: 402 };

const DICTATION_BOUNDARY = 'budgets-dictation';

const DICTATION_BODY = [
  `--${DICTATION_BOUNDARY}`,
  'Content-Disposition: form-data; name="file"; filename="dictation.webm"',
  'Content-Type: audio/webm',
  '',
  'fake-audio',
  `--${DICTATION_BOUNDARY}--`,
  '',
].join('\r\n');

@Module({
  controllers: [UsageController, DefaultsController, TranscriptionController],
  providers: [BudgetCheckProcessor, BudgetHourlyPassProcessor, BudgetEmailProcessor, TranscriptionService],
})
class BudgetRoutesModule {}

export const PLATFORM_URL = 'https://opsiforce.example-org.test';

export type BudgetNotification = typeof budgetNotifications.$inferSelect;

export interface BudgetsHarnessOptions {
  mailgun?: FakeMailgun;
}

export interface TestProjectFixture {
  project: ObservedProject;
  reset: () => Promise<number>;
}

export interface BudgetsHarness {
  app: NestFastifyApplication;
  bifrost: FakeBifrost;
  seam: ObservationSeam;
  createProject: () => Promise<ObservedProject>;
  createSiblingProject: (project: ObservedProject) => Promise<string>;
  createTestProject: () => Promise<TestProjectFixture>;
  memberWith: (project: ObservedProject, permissions: string[]) => Promise<MemberFixture>;
  setBudget: (projectId: string, level: BudgetLevel, setting: FakeBudgetSetting) => Promise<void>;
  setUnflushedSpend: (projectId: string, level: 'chat' | 'app', spent: number) => void;
  runEnded: (project: ObservedProject, error?: RunError) => Promise<void>;
  dictate: (project: ObservedProject) => Promise<number>;
  runChecksDueWithin: (ms: number) => Promise<void>;
  sendEmailsDueWithin: (ms: number) => Promise<void>;
  sendEmailsWhile: (during: () => Promise<void>) => Promise<void>;
  runEmailJobAgain: (notificationId: string) => Promise<void>;
  failNextEmailQueueing: () => void;
  queuedEmails: () => QueuedJob[];
  notificationsOf: (projectId: string, kind?: BudgetNotificationKind) => Promise<BudgetNotification[]>;
  emailOf: (userId: string) => Promise<string>;
  checkAfterRun: (project: ObservedProject) => Promise<void>;
  hourlyPass: () => Promise<void>;
  forgetHourlyPasses: () => Promise<void>;
  lastHourlyPassWas: (at: Date) => Promise<void>;
  openStream: (member: MemberFixture) => Promise<AgentStatusStream>;
  latestBudgets: (stream: AgentStatusStream, projectId: string, count?: number) => Promise<CrossedBudgetEvent[]>;
  close: () => Promise<void>;
}

async function latestBudgets(stream: AgentStatusStream, projectId: string, count = 1): Promise<CrossedBudgetEvent[]> {
  await waitFor(() => stream.budgetsOf(projectId).length >= count);
  return stream.budgetsOf(projectId).at(-1) ?? [];
}

async function giveEmail(member: MemberFixture): Promise<void> {
  await db
    .update(users)
    .set({ email: `author-${member.userId.slice(0, 8)}@example.test` })
    .where(eq(users.id, member.userId));
}

async function giveAuthor(project: ObservedProject): Promise<ObservedProject> {
  await giveEmail(project.member);
  await db.update(projects).set({ createdBy: project.member.userId }).where(eq(projects.id, project.projectId));
  return project;
}

export async function createBudgetsHarness(options: BudgetsHarnessOptions = {}): Promise<BudgetsHarness> {
  const bifrost = await startFakeBifrost();
  let seam: ObservationSeam;
  try {
    seam = await createObservationSeam({
      env: {
        ...bifrost.env,
        ...(options.mailgun ? { ...options.mailgun.env, MAILGUN_TIMEOUT_MS: '500' } : {}),
        OPSIFORCE_PUBLIC_URL: PLATFORM_URL,
      },
      modules: [BudgetRoutesModule],
      realServices: [BifrostService],
    });
  } catch (error) {
    await bifrost.close();
    throw error;
  }
  const { app } = seam;
  const checks = app.get<FakeCoalescingQueue>(getQueueToken(BUDGET_CHECK_QUEUE));
  const processor = app.get(BudgetCheckProcessor);
  const emails = app.get<FakeCoalescingQueue>(getQueueToken(BUDGET_EMAIL_QUEUE));
  const emailProcessor = app.get(BudgetEmailProcessor);

  async function ownerOf(projectId: string, level: BudgetLevel): Promise<FakeBudgetOwner> {
    if (level === 'chat') return { virtualKey: bifrost.chatKeyOf(projectId).id };
    if (level === 'app') return { virtualKey: bifrost.backendKeyOf(projectId).id };
    const [row] = await db
      .select({ teamId: projects.bifrostProjectId, customerId: tenants.bifrostTenantId })
      .from(projects)
      .innerJoin(tenants, eq(tenants.id, projects.tenantId))
      .where(eq(projects.id, projectId));
    const id = level === 'project' ? row?.teamId : row?.customerId;
    if (!id) throw new Error(`Project ${projectId} has no Bifrost ${level} Budget owner`);
    return level === 'project' ? { team: id } : { customer: id };
  }

  function sendEmails(until: number): Promise<void> {
    return emails.drain((job) => emailProcessor.process(job as unknown as Job), until);
  }

  function runChecksDueWithin(ms: number): Promise<void> {
    return checks.drain((job) => processor.process(job as unknown as Job), Date.now() + ms);
  }

  async function createTestProject(): Promise<TestProjectFixture> {
    const tenant = await createTenant(app);
    const member = await addMember(app, tenant, ['can_use_public_api', 'can_manage_agents']);
    await giveEmail(member);
    const builderAgent = await seedLiveAgent(tenant.tenantId, member.userId);
    const testedAgent = await seedLiveAgent(tenant.tenantId, member.userId, { visibility: 'private' });
    const chatId = await createProject(app, tenant, { agentId: builderAgent.id, createdBy: member.userId });
    await stampProjectKind(chatId, 'agent_builder_chat');
    await db.update(agents).set({ builderChatId: chatId }).where(eq(agents.id, testedAgent.id));
    const asChat = { [callerIdentityHeader]: callerIdentityFor(app, tenant, chatId) };
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: asChat,
      payload: { title: 'Budgeted test', agentId: testedAgent.id, kind: 'test' },
    });
    if (created.statusCode !== 201)
      throw new Error(`Test Project create answered ${created.statusCode}: ${created.body}`);
    const projectId = created.json<{ id: string }>().id;
    const gatewayKey = await app.get(GatewayKeyService).createKey(projectId, projectId, tenant.tenantId);
    return {
      project: { tenant, member, projectId, environmentId: projectId, gatewayKey },
      reset: async () =>
        (await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/test/reset`, headers: asChat }))
          .statusCode,
    };
  }

  async function runEnded(project: ObservedProject, error?: RunError): Promise<void> {
    const res = await seam.runEnded(project, 'ses_budget', error);
    if (res.statusCode !== 204) throw new Error(`run.ended answered ${res.statusCode}: ${res.body}`);
  }

  return {
    app,
    bifrost,
    seam,
    createProject: async () => giveAuthor(await seam.createRunningProject()),
    createSiblingProject: (project) => createProject(app, project.tenant, { title: 'Sibling' }),
    createTestProject,
    memberWith: (project, permissions) => addMember(app, project.tenant, permissions),
    setBudget: async (projectId, level, setting) => bifrost.setBudget(await ownerOf(projectId, level), setting),
    setUnflushedSpend: (projectId, level, spent) => {
      const key = level === 'chat' ? bifrost.chatKeyOf(projectId) : bifrost.backendKeyOf(projectId);
      bifrost.setUnflushedSpend(key.id, spent);
    },
    runEnded,
    dictate: async (project) =>
      (
        await app.inject({
          method: 'POST',
          url: `/api/projects/${project.projectId}/transcription`,
          headers: {
            ...project.member.headers,
            'content-type': `multipart/form-data; boundary=${DICTATION_BOUNDARY}`,
          },
          payload: DICTATION_BODY,
        })
      ).statusCode,
    runChecksDueWithin,
    sendEmailsDueWithin: (ms) => sendEmails(Date.now() + ms),
    sendEmailsWhile: async (during) => {
      const sending = sendEmails(Date.now());
      await during();
      await sending;
    },
    failNextEmailQueueing: () => emails.failNextAdd(new Error('Redis is unreachable')),
    queuedEmails: () => emails.jobs(),
    runEmailJobAgain: async (notificationId) => {
      await emails.add(BUDGET_EMAIL_JOB, { notificationId }, { jobId: `budget-email-${notificationId}` });
      await sendEmails(Date.now());
    },
    notificationsOf: (projectId, kind) =>
      db
        .select()
        .from(budgetNotifications)
        .where(and(eq(budgetNotifications.projectId, projectId), kind ? eq(budgetNotifications.kind, kind) : undefined))
        .orderBy(budgetNotifications.createdAt),
    emailOf: async (userId) => {
      const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
      if (!user?.email) throw new Error(`User ${userId} has no email`);
      return user.email;
    },
    checkAfterRun: async (project) => {
      await runEnded(project);
      await runChecksDueWithin(RUN_ENDED_CHECK_DELAY_MS);
    },
    hourlyPass: () => app.get(BudgetHourlyPassProcessor).process(),
    forgetHourlyPasses: async () => {
      await db.delete(budgetHourlyPass);
    },
    lastHourlyPassWas: async (at) => {
      await db.delete(budgetHourlyPass);
      await db.insert(budgetHourlyPass).values({ id: 'default', lastPassAt: at });
    },
    openStream: (member) => seam.openAgentStatusStream(member),
    latestBudgets,
    close: async () => {
      try {
        await seam.close();
      } finally {
        await bifrost.close();
      }
    },
  };
}
