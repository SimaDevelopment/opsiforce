import type { MeterThresholdKindValue, MeterValue } from '../../db/schema';
import { mailButton, mailCard, mailHeading, mailLinkFallback, mailParagraph } from '../mail/mail-layout';
import { METERS } from './meter-settings';
import type { AllowanceScope } from './out-of-allowance.exception';

export interface AllowanceEmailFacts {
  scope: AllowanceScope;
  meter: MeterValue;
  kind: MeterThresholdKindValue;
  name: string;
  tenantName: string;
  used: number;
  allowance: number;
  resetsAt: Date;
  settingsUrl: string;
}

export interface AllowanceEmail {
  subject: string;
  text: string;
  html: string;
}

const WHAT_STOPS: Record<MeterValue, Record<AllowanceScope, string>> = {
  websearch: {
    project: 'its Agents can’t search the web',
    tenant: 'the Agents in all of its Projects can’t search the web',
  },
};

const SETTINGS_ACTIONS: Record<AllowanceScope, string> = {
  project: 'Open Project Settings',
  tenant: 'Open Billing',
};

const RESET_DATE = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });

function footnoteOf(facts: AllowanceEmailFacts): string {
  const reason =
    facts.scope === 'project'
      ? `you created ${facts.name} in ${facts.tenantName}`
      : `you manage the budget of ${facts.tenantName}`;
  return `You’re getting this because ${reason}. Replies aren’t read.`;
}

function bodyOf(facts: AllowanceEmailFacts): string {
  const { unit } = METERS[facts.meter];
  const stops = WHAT_STOPS[facts.meter][facts.scope];
  const resets = `${RESET_DATE.format(facts.resetsAt)} (UTC)`;
  if (facts.kind === 'out') {
    return `${facts.name} has used all ${facts.allowance} of its ${unit} this month. ${stops.charAt(0).toUpperCase()}${stops.slice(1)} until it resets on ${resets} or someone raises it.`;
  }
  const percent = Math.floor((facts.used * 100) / facts.allowance);
  return `${facts.name} has used ${facts.used} of its ${facts.allowance} ${unit} this month (${percent}%). It resets on ${resets}. When it runs out, ${stops} until it resets or someone raises it.`;
}

export function allowanceEmail(facts: AllowanceEmailFacts): AllowanceEmail {
  const state = facts.kind === 'out' ? 'out' : 'nearly out';
  const subject = `"${facts.name}" is ${state} of its ${METERS[facts.meter].name} allowance`;
  const body = bodyOf(facts);
  const action = SETTINGS_ACTIONS[facts.scope];
  const footnote = footnoteOf(facts);
  const text = [subject, '', body, '', `${action}: ${facts.settingsUrl}`, '', footnote].join('\n');
  const html = mailCard({
    title: subject,
    preview: body,
    content: [
      mailHeading(subject),
      mailParagraph(body),
      mailButton(action, facts.settingsUrl),
      mailLinkFallback(facts.settingsUrl),
    ],
    footnote,
  });
  return { subject, text, html };
}
