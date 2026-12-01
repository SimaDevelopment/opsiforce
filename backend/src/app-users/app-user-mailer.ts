import { Injectable, Logger } from '@nestjs/common';
import { Mailer } from '../mail/mailer';
import { appUserLinkEmail, type AppUserLinkEmail } from './app-user-emails';

@Injectable()
export class AppUserMailer {
  private readonly logger = new Logger(AppUserMailer.name);

  constructor(private readonly mailer: Mailer) {}

  get enabled(): boolean {
    return this.mailer.enabled;
  }

  async sendLink(to: string, email: AppUserLinkEmail): Promise<void> {
    if (!this.mailer.enabled) throw new Error('Mailgun is not configured');
    const result = await this.mailer.send({ to, ...appUserLinkEmail(email) });
    if (result.kind === 'sent') return;
    this.logger.error(`App User ${email.purpose} email to ${to} failed: ${result.reason}`);
    throw new Error(result.reason);
  }
}
