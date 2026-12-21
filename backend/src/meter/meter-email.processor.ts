import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Job } from 'bullmq';
import { eq } from 'drizzle-orm';
import { db } from '../../db';
import { projects, tenants, users } from '../../db/schema';
import { Mailer, type MailMessage } from '../mail/mailer';
import { METER_EMAIL_QUEUE, type MeterEmailJobData } from './meter-email-job';
import { allowanceEmail } from './meter-emails';
import { meterPeriodOf, resetOf } from './meter-ledger';
import { recipientsOf, storedThreshold } from './meter-thresholds';

const UNTITLED_PROJECT = 'Untitled project';

function isLastAttempt(job: Job): boolean {
  return job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
}

function nameOf({ scope, scopeId, meter, kind }: MeterEmailJobData): string {
  return `${kind} email for ${scope} ${scopeId}'s ${meter} Allowance`;
}

@Processor(METER_EMAIL_QUEUE)
export class MeterEmailProcessor extends WorkerHost {
  private readonly logger = new Logger(MeterEmailProcessor.name);
  private readonly platformUrl: string;

  constructor(
    private readonly mailer: Mailer,
    config: ConfigService
  ) {
    super();
    this.platformUrl = config.get<string>('opsiforcePublicUrl', '').trim().replace(/\/+$/, '');
  }

  async process(job: Job<MeterEmailJobData>): Promise<void> {
    const message = await this.messageFor(job.data);
    if (
      message &&
      job.data.scope === 'tenant' &&
      !(await recipientsOf('tenant', job.data.scopeId)).includes(job.data.userId)
    ) {
      this.logger.log(`The ${nameOf(job.data)}'s recipient no longer manages the Organization's budget; not sent`);
      return;
    }
    if (!message) {
      this.logger.warn(`The ${nameOf(job.data)} has no recipient address or recorded crossing; not sent`);
      return;
    }
    if (job.data.kind === 'nearly_out' && (await storedThreshold({ ...job.data, kind: 'out' }))) {
      this.logger.log(`The ${nameOf(job.data)} is superseded by its Out of allowance email; not sent`);
      return;
    }
    if (job.data.period !== meterPeriodOf(new Date())) {
      this.logger.log(`The ${nameOf(job.data)} belongs to a month that has ended; not sent`);
      return;
    }
    const result = await this.mailer.send(message);
    if (result.kind === 'sent') return;
    this.logger.warn(`The ${nameOf(job.data)} to ${message.to} was not sent: ${result.reason}`);
    if (result.kind === 'unknown' || !result.retryable || isLastAttempt(job)) return;
    throw new Error(`The ${nameOf(job.data)} will be retried: ${result.reason}`);
  }

  private async messageFor(data: MeterEmailJobData): Promise<MailMessage | null> {
    const [threshold, [recipient]] = await Promise.all([
      storedThreshold(data),
      db.select({ email: users.email }).from(users).where(eq(users.id, data.userId)),
    ]);
    const owner = await this.ownerOf(data);
    if (!threshold || !recipient?.email || !owner) return null;
    const email = allowanceEmail({
      scope: data.scope,
      meter: data.meter,
      kind: data.kind,
      name: owner.name,
      tenantName: owner.tenantName,
      used: threshold.used,
      allowance: threshold.allowance,
      resetsAt: resetOf(new Date(`${data.period}-01T00:00:00Z`)),
      settingsUrl: owner.settingsUrl,
    });
    return {
      to: recipient.email,
      ...email,
      headers: { 'Auto-Submitted': 'auto-generated' },
      tracking: false,
    };
  }

  private async ownerOf({ scope, scopeId }: MeterEmailJobData) {
    if (scope === 'tenant') {
      const [tenant] = await db.select().from(tenants).where(eq(tenants.id, scopeId));
      if (!tenant) return null;
      return {
        name: tenant.displayName,
        tenantName: tenant.displayName,
        settingsUrl: `${this.platformUrl}/settings/billing?tenant=${encodeURIComponent(tenant.name)}`,
      };
    }
    const [project] = await db
      .select({ title: projects.title, tenant: tenants.name, tenantName: tenants.displayName })
      .from(projects)
      .innerJoin(tenants, eq(tenants.id, projects.tenantId))
      .where(eq(projects.id, scopeId));
    if (!project) return null;
    return {
      name: project.title?.trim() || UNTITLED_PROJECT,
      tenantName: project.tenantName,
      settingsUrl: `${this.platformUrl}/projects/${scopeId}?settings=budgets&tenant=${encodeURIComponent(project.tenant)}`,
    };
  }
}
