import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Job } from 'bullmq';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db';
import { budgetStates, projects, tenants, users } from '../../db/schema';
import { Mailer, type MailMessage } from '../mail/mailer';
import { nearlyOutOfBudgetEmail, outOfBudgetEmail } from './budget-emails';
import { BUDGET_EMAIL_QUEUE, type BudgetEmailJobData } from './budgets.types';

const UNTITLED_PROJECT = 'Untitled project';

const SUPERSEDED = 'superseded';

function isLastAttempt(job: Job): boolean {
  return job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
}

function nameOf({ projectId, budget, kind }: BudgetEmailJobData): string {
  return `${kind} email for Project ${projectId}'s ${budget} Budget`;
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
    const message = await this.messageFor(job.data);
    if (message === SUPERSEDED) {
      this.logger.log(`The ${nameOf(job.data)} is no longer due: the Budget was raised, reset or renewed`);
      return;
    }
    if (!message) {
      this.logger.warn(`The ${nameOf(job.data)} has no recipient address or stored Budget; not sent`);
      return;
    }
    const result = await this.mailer.send(message);
    if (result.kind === 'sent') return;
    this.logger.warn(`The ${nameOf(job.data)} to ${message.to} was not sent: ${result.reason}`);
    if (result.kind === 'unknown' || !result.retryable || isLastAttempt(job)) return;
    throw new Error(`The ${nameOf(job.data)} will be retried: ${result.reason}`);
  }

  private async messageFor({
    projectId,
    budget,
    kind,
  }: BudgetEmailJobData): Promise<MailMessage | typeof SUPERSEDED | null> {
    const [facts] = await db
      .select({
        title: projects.title,
        tenant: tenants.name,
        tenantName: tenants.displayName,
        to: users.email,
        spent: budgetStates.spent,
        cap: budgetStates.cap,
        resetsAt: budgetStates.resetsAt,
        crossedAt: kind === 'warning' ? budgetStates.warningCrossedAt : budgetStates.outCrossedAt,
      })
      .from(projects)
      .innerJoin(tenants, eq(tenants.id, projects.tenantId))
      .innerJoin(users, eq(users.id, projects.createdBy))
      .innerJoin(
        budgetStates,
        and(eq(budgetStates.projectId, projects.id), eq(budgetStates.scope, budget))
      )
      .where(eq(projects.id, projectId));
    if (facts && facts.crossedAt === null) return SUPERSEDED;
    if (!facts?.to || facts.cap === null || facts.resetsAt === null) return null;
    const compose = kind === 'warning' ? nearlyOutOfBudgetEmail : outOfBudgetEmail;
    const email = compose({
      projectTitle: facts.title?.trim() || UNTITLED_PROJECT,
      tenantName: facts.tenantName,
      budget,
      spent: facts.spent,
      cap: facts.cap,
      resetsAt: facts.resetsAt,
      settingsUrl: `${this.platformUrl}/projects/${projectId}?settings=budgets&tenant=${encodeURIComponent(facts.tenant)}`,
    });
    return {
      to: facts.to,
      ...email,
      headers: { 'Auto-Submitted': 'auto-generated' },
      tracking: false,
    };
  }
}
