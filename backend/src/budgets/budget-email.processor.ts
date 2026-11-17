import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Job } from 'bullmq';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db';
import { budgetNotifications, budgetStates, projects, tenants, users } from '../../db/schema';
import { Mailer, type MailMessage } from '../mail/mailer';
import { nearlyOutOfBudgetEmail, outOfBudgetEmail } from './budget-emails';
import { BUDGET_EMAIL_QUEUE, type BudgetEmailJobData } from './budgets.types';

type BudgetNotification = typeof budgetNotifications.$inferSelect;

type Settled = Partial<Pick<BudgetNotification, 'status' | 'providerMessageId' | 'sentAt'>>;

const UNTITLED_PROJECT = 'Untitled project';

async function settle(notificationId: string, outcome: Settled): Promise<void> {
  await db
    .update(budgetNotifications)
    .set(outcome)
    .where(and(eq(budgetNotifications.id, notificationId), eq(budgetNotifications.status, 'sending')));
}

function isLastAttempt(job: Job): boolean {
  return job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
}

@Processor(BUDGET_EMAIL_QUEUE)
export class BudgetEmailProcessor extends WorkerHost {
  private readonly logger = new Logger(BudgetEmailProcessor.name);
  private readonly platformUrl: string;

  constructor(
    private readonly mailer: Mailer,
    config: ConfigService
  ) {
    super();
    this.platformUrl = config.get<string>('opsiforcePublicUrl', '').trim().replace(/\/+$/, '');
  }

  async process(job: Job<BudgetEmailJobData>): Promise<void> {
    const { notificationId } = job.data;
    const isPending = and(eq(budgetNotifications.id, notificationId), eq(budgetNotifications.status, 'pending'));
    const [notification] = await db.select().from(budgetNotifications).where(isPending);
    if (!notification) return;
    const message = await this.messageFor(notification);
    const [claimed] = await db
      .update(budgetNotifications)
      .set({ status: 'sending' })
      .where(isPending)
      .returning({ id: budgetNotifications.id });
    if (!claimed) return;

    if (!message) {
      this.logger.warn(`Budget email ${notificationId} has no recipient address or stored Budget; not sent`);
      await settle(notificationId, { status: 'failed' });
      return;
    }

    const result = await this.mailer.send(message);
    if (result.kind === 'sent') {
      await settle(notificationId, { status: 'sent', providerMessageId: result.id, sentAt: new Date() });
      return;
    }
    this.logger.warn(`Budget email ${notificationId} to ${message.to} was not sent: ${result.reason}`);
    if (result.kind === 'unknown') {
      await settle(notificationId, { status: 'unknown' });
      return;
    }
    if (!result.retryable || isLastAttempt(job)) {
      await settle(notificationId, { status: 'failed' });
      return;
    }
    await settle(notificationId, { status: 'pending' });
    throw new Error(`Budget email ${notificationId} will be retried: ${result.reason}`);
  }

  private async messageFor(notification: BudgetNotification): Promise<MailMessage | null> {
    if (!notification.recipientUserId) return null;
    const [facts] = await db
      .select({
        title: projects.title,
        tenantName: tenants.displayName,
        to: users.email,
        spent: budgetStates.spent,
        cap: budgetStates.cap,
        resetsAt: budgetStates.resetsAt,
      })
      .from(projects)
      .innerJoin(tenants, eq(tenants.id, projects.tenantId))
      .innerJoin(users, eq(users.id, notification.recipientUserId))
      .innerJoin(
        budgetStates,
        and(eq(budgetStates.projectId, projects.id), eq(budgetStates.scope, notification.budget))
      )
      .where(eq(projects.id, notification.projectId));
    if (!facts?.to || facts.cap === null || facts.resetsAt === null) return null;
    const compose = notification.kind === 'warning' ? nearlyOutOfBudgetEmail : outOfBudgetEmail;
    const email = compose({
      projectTitle: facts.title?.trim() || UNTITLED_PROJECT,
      tenantName: facts.tenantName,
      budget: notification.budget,
      spent: facts.spent,
      cap: facts.cap,
      resetsAt: facts.resetsAt,
      settingsUrl: `${this.platformUrl}/projects/${notification.projectId}?settings=budgets`,
    });
    return {
      to: facts.to,
      ...email,
      tags: { 'notification-id': notification.id },
      headers: { 'Auto-Submitted': 'auto-generated' },
      tracking: false,
    };
  }
}
