import { mailButton, mailCard, mailHeading, mailLinkFallback, mailParagraph } from '../mail/mail-layout';
import { percentUsed } from './budget-state';
import type { ProjectBudgetLevel } from './budgets.types';

export interface BudgetEmailFacts {
  projectTitle: string;
  organizationName: string;
  budget: ProjectBudgetLevel;
  spent: number;
  cap: number;
  resetsAt: Date;
  settingsUrl: string;
}

export interface BudgetEmail {
  subject: string;
  text: string;
  html: string;
}

const BUDGET_NAMES: Record<ProjectBudgetLevel, string> = {
  project: 'The Project’s budget',
  chat: 'The chat budget',
  app: 'The App budget',
};

const OWN_BUDGET_NAMES: Record<ProjectBudgetLevel, string> = {
  project: 'its budget',
  chat: 'its chat budget',
  app: 'its App budget',
};

const WHAT_STOPS: Record<ProjectBudgetLevel, { stops: string; still: string }> = {
  project: { stops: 'The agent can’t answer and the App’s AI calls fail', still: '' },
  chat: { stops: 'The agent can’t answer', still: ' The App keeps working.' },
  app: { stops: 'The App’s AI calls fail', still: ' Chat keeps working.' },
};

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

const RESET_DATE = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });

const SETTINGS_ACTION = 'Open Project Settings';

function budgetEmail(facts: BudgetEmailFacts, subject: string, body: string, preview: string): BudgetEmail {
  const footnote = `You’re getting this because you created ${facts.projectTitle} in ${facts.organizationName}. Someone who manages this Project’s budget can change or turn off these emails in the Project’s settings. Replies aren’t read.`;
  const text = [subject, '', body, '', `${SETTINGS_ACTION}: ${facts.settingsUrl}`, '', footnote].join('\n');
  const html = mailCard({
    title: subject,
    preview,
    content: [
      mailHeading(subject),
      mailParagraph(body),
      mailButton(SETTINGS_ACTION, facts.settingsUrl),
      mailLinkFallback(facts.settingsUrl),
    ],
    footnote,
  });
  return { subject, text, html };
}

function resetDateOf(facts: BudgetEmailFacts): string {
  return `${RESET_DATE.format(facts.resetsAt)} (UTC)`;
}

export function outOfBudgetEmail(facts: BudgetEmailFacts): BudgetEmail {
  const resets = resetDateOf(facts);
  const { stops, still } = WHAT_STOPS[facts.budget];
  return budgetEmail(
    facts,
    `"${facts.projectTitle}" is out of budget`,
    `${BUDGET_NAMES[facts.budget]} is used up: ${usd.format(facts.spent)} of ${usd.format(facts.cap)} spent. ${stops} until it resets on ${resets} or someone raises it.${still}`,
    `${BUDGET_NAMES[facts.budget]} is used up. It resets on ${resets}.`
  );
}

export function nearlyOutOfBudgetEmail(facts: BudgetEmailFacts): BudgetEmail {
  const used = `${facts.projectTitle} has used ${percentUsed(facts.spent, facts.cap)}% of ${OWN_BUDGET_NAMES[facts.budget]}`;
  const { stops, still } = WHAT_STOPS[facts.budget];
  const whenItRunsOut = `${stops.charAt(0).toLowerCase()}${stops.slice(1)}`;
  return budgetEmail(
    facts,
    `"${facts.projectTitle}" is nearly out of budget`,
    `${used} (${usd.format(facts.spent)} of ${usd.format(facts.cap)}). It resets on ${resetDateOf(facts)}. When it runs out, ${whenItRunsOut} until it resets or someone raises it.${still}`,
    `${used}.`
  );
}
