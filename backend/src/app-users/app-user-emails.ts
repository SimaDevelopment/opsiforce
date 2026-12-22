import {
  escapeHtml,
  MAIL_FONT,
  mailButton,
  mailCard,
  mailHeading,
  mailLinkFallback,
  mailNote,
  mailParagraph,
} from '../mail/mail-layout';
import type { AppUserLinkPurpose } from './app-users.types';
import { letterMarkOf } from './sign-in-page';

export interface AppUserLinkEmail {
  purpose: AppUserLinkPurpose;
  appName: string;
  url: string;
  expiresAt: Date;
}

const EXPIRES = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

interface Copy {
  subject: string;
  preview: string;
  heading: string;
  intro: string;
  action: string;
  ignore: string;
}

const COPY: Record<AppUserLinkPurpose, (appName: string) => Copy> = {
  invite: (appName) => ({
    subject: `You’re invited to ${appName}`,
    preview: `Choose a password to start using ${appName}.`,
    heading: `Join ${appName}`,
    intro: `You’ve been invited to ${appName}. Choose a password to finish setting up your account, then sign in with this email address.`,
    action: 'Choose a Password',
    ignore: 'If you weren’t expecting this invite, you can ignore this email.',
  }),
  reset: (appName) => ({
    subject: `Reset your password for ${appName}`,
    preview: `Choose a new password for ${appName}.`,
    heading: 'Reset your password',
    intro: `Someone asked to reset the password for your ${appName} account. Choose a new one below; you’ll be signed out everywhere else.`,
    action: 'Choose a New Password',
    ignore: 'If you didn’t ask for this, you can ignore this email. Your password stays the same.',
  }),
};

const appHeader = (appName: string) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td width="40" height="40" align="center" valign="middle" style="width:40px;height:40px;border-radius:10px;background-color:#dbeafe;color:#2563eb;font-family:${MAIL_FONT};font-size:18px;font-weight:700;">${escapeHtml(letterMarkOf(appName))}</td>
<td style="padding-left:12px;font-family:${MAIL_FONT};font-size:15px;font-weight:600;color:#111827;">${escapeHtml(appName)}</td>
</tr></table>`;

export function appUserLinkEmail(email: AppUserLinkEmail): { subject: string; text: string; html: string } {
  const copy = COPY[email.purpose](email.appName);
  const expiry = `This link works once, until ${EXPIRES.format(email.expiresAt)} UTC.`;
  const text = [copy.heading, '', copy.intro, '', `${copy.action}: ${email.url}`, '', expiry, copy.ignore].join('\n');
  const html = mailCard({
    title: copy.subject,
    preview: copy.preview,
    content: [
      appHeader(email.appName),
      mailHeading(copy.heading),
      mailParagraph(copy.intro),
      mailButton(copy.action, email.url),
      mailNote(expiry),
      mailLinkFallback(email.url),
    ],
    footnote: copy.ignore,
  });
  return { subject: copy.subject, text, html };
}
