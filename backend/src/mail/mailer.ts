import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import formData from 'form-data';
import Mailgun from 'mailgun.js';
import type { Interfaces } from 'mailgun.js/definitions';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  tags?: Record<string, string>;
  headers?: Record<string, string>;
  tracking?: boolean;
}

export type MailSendResult =
  | { kind: 'sent'; id: string }
  | { kind: 'rejected'; retryable: boolean; reason: string }
  | { kind: 'unknown'; reason: string };

interface MailgunApiError {
  type: 'MailgunAPIError';
  status: number;
  message: string;
  details?: string;
}

const NEVER_LANDED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);
const TRANSPORT_CODE = /^(E[A-Z]+|ERR_[A-Z_]+)$/;

const isMailgunApiError = (error: unknown): error is MailgunApiError =>
  typeof error === 'object' &&
  error !== null &&
  (error as { type?: unknown }).type === 'MailgunAPIError' &&
  typeof (error as { status?: unknown }).status === 'number';

function outcomeOf(error: unknown): Exclude<MailSendResult, { kind: 'sent' }> {
  if (!isMailgunApiError(error)) return { kind: 'unknown', reason: (error as Error).message ?? String(error) };
  const reason = error.message || error.details || `Mailgun answered ${error.status}`;
  if (NEVER_LANDED.has(error.message)) return { kind: 'rejected', retryable: true, reason };
  if (TRANSPORT_CODE.test(error.message)) return { kind: 'unknown', reason };
  if (error.status === 429) return { kind: 'rejected', retryable: true, reason };
  if (error.status >= 400 && error.status < 500) return { kind: 'rejected', retryable: false, reason };
  return { kind: 'unknown', reason };
}

const prefixed = (prefix: string, values: Record<string, string> = {}) =>
  Object.fromEntries(Object.entries(values).map(([name, value]) => [`${prefix}${name}`, value]));

@Injectable()
export class Mailer {
  private readonly logger = new Logger(Mailer.name);
  private readonly client: Interfaces.IMailgunClient | null;
  private readonly domain: string;
  private readonly sender: string;

  constructor(config: ConfigService) {
    const apiKey = config.get<string>('mailgunApiKey') ?? '';
    const url = config.get<string>('mailgunUrl') ?? '';
    this.domain = config.get<string>('mailgunDomain') ?? '';
    this.sender = config.get<string>('mailgunSender') ?? '';
    this.client =
      apiKey && this.domain && this.sender
        ? new Mailgun(formData).client({
            username: 'api',
            key: apiKey,
            timeout: config.get<number>('mailgunTimeoutMs'),
            ...(url ? { url } : {}),
          })
        : null;
    if (!this.client) {
      this.logger.warn('MAILGUN_API_KEY, MAILGUN_DOMAIN or MAILGUN_SENDER is not set: no emails are sent');
    }
  }

  get enabled(): boolean {
    return this.client !== null;
  }

  async send(message: MailMessage): Promise<MailSendResult> {
    if (!this.client) return { kind: 'rejected', retryable: false, reason: 'Mailgun is not configured' };
    const trackingOff =
      message.tracking === false
        ? { 'o:tracking': 'no' as const, 'o:tracking-clicks': 'no' as const, 'o:tracking-opens': 'no' as const }
        : {};
    try {
      const answer = await this.client.messages.create(this.domain, {
        from: this.sender,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        ...prefixed('v:', message.tags),
        ...prefixed('h:', message.headers),
        ...trackingOff,
      });
      return { kind: 'sent', id: answer.id ?? '' };
    } catch (error) {
      return outcomeOf(error);
    }
  }
}
