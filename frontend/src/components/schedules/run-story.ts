import type { Schedule, ScheduleExecution, ScheduleRunOutcome } from '~/api/client';

export type RunFacts = Pick<ScheduleExecution, 'outcome' | 'reason' | 'statusCode' | 'note' | 'error'>;

type RunSchedule = Pick<Schedule, 'kind' | 'method' | 'targetPath'>;

export interface RunStory {
  outcome: ScheduleRunOutcome;
  key: string;
  summary: string | null;
  advice: string | null;
  detail: string | null;
}

type Reason =
  | 'project-disabled'
  | 'prompt-still-waiting'
  | 'session-still-busy'
  | 'previous-run-sending'
  | 'environment-failed'
  | 'environment-start-timeout'
  | 'project-missing'
  | 'app-unreachable'
  | 'app-timeout'
  | 'agent-unreachable'
  | 'prompt-not-sent'
  | 'session-started'
  | 'session-replaced';

const SKIP_REASONS = new Set<string>(['project-disabled', 'prompt-still-waiting', 'session-still-busy', 'previous-run-sending']);

const LEGACY_REASONS: Record<string, Reason> = {
  'project disabled': 'project-disabled',
  'project failed': 'environment-failed',
  'pod startup timeout': 'environment-start-timeout',
  'project not found': 'project-missing',
  'The Prompt this Schedule sent last is still waiting in the Session.': 'prompt-still-waiting',
  'The Session this Schedule started last is still working or waiting for input.': 'session-still-busy',
  'Started a new Session.': 'session-started',
  'The Session this Schedule used no longer exists, so a new Session was started.': 'session-replaced',
};

const KEEPS_HAPPENING = 'If this keeps happening, open the Project and check that it starts.';

function endpointOf(schedule: RunSchedule): string {
  return `${schedule.method ?? 'POST'} ${schedule.targetPath ?? '/'}`;
}

type Sentences = Pick<RunStory, 'summary' | 'advice'>;

function reasonSentences(reason: Reason, schedule: RunSchedule): Sentences {
  const notDone = schedule.kind === 'agent' ? 'so the Prompt was not sent' : 'so the App was not called';
  switch (reason) {
    case 'project-disabled':
      return {
        summary: 'Skipped because the Project is disabled.',
        advice: 'Enable the Project to let this Schedule run.',
      };
    case 'prompt-still-waiting':
      return {
        summary: 'Skipped because the Prompt from the last run is still waiting in the Session.',
        advice: 'A Schedule keeps at most one Prompt waiting. The next run sends again once the Agent picks it up.',
      };
    case 'session-still-busy':
      return {
        summary: 'Skipped because the Session the last run started is still working or waiting for input.',
        advice: 'Open that Session to answer the Agent or let it finish.',
      };
    case 'previous-run-sending':
      return {
        summary: 'Skipped because the run before it was still sending its Prompt.',
        advice: 'This happens when the Agent takes long to start. The next run sends again.',
      };
    case 'environment-failed':
      return {
        summary: `The Environment has failed, ${notDone}.`,
        advice: 'Open the Project to see what went wrong and start it again.',
      };
    case 'environment-start-timeout':
      return {
        summary: `The ${schedule.kind === 'agent' ? 'Agent' : 'App'} did not start within 2 minutes, ${notDone}.`,
        advice: KEEPS_HAPPENING,
      };
    case 'project-missing':
      return { summary: 'The Project no longer exists, so nothing ran.', advice: 'Delete this Schedule.' };
    case 'app-unreachable':
      return {
        summary: 'The App could not be reached.',
        advice: `Check that the App is running and answers ${endpointOf(schedule)}.`,
      };
    case 'app-timeout':
      return {
        summary: 'The App did not answer within 5 minutes.',
        advice: 'Make the endpoint answer sooner, for example by doing the work in the background.',
      };
    case 'agent-unreachable':
      return { summary: 'The Agent could not be reached, so the Prompt was not sent.', advice: KEEPS_HAPPENING };
    case 'prompt-not-sent':
      return { summary: 'The Agent did not accept the Prompt.', advice: KEEPS_HAPPENING };
    case 'session-started':
      return { summary: 'Started a new Session for this Schedule.', advice: null };
    case 'session-replaced':
      return { summary: 'The Session this Schedule used was deleted, so a new one was started.', advice: null };
    default:
      return { summary: null, advice: null };
  }
}

function answerSentences(statusCode: number, schedule: RunSchedule): Sentences {
  if (statusCode < 400) return { summary: null, advice: null };
  if (statusCode === 404) {
    return {
      summary: `The App has no endpoint at ${endpointOf(schedule)}.`,
      advice: 'Check the Schedule’s path, or ask the Agent to add the endpoint.',
    };
  }
  if (statusCode === 401 || statusCode === 403) {
    return { summary: `The App refused the call (${statusCode}).`, advice: null };
  }
  if (statusCode >= 502 && statusCode <= 504) {
    return {
      summary: `The App was not ready to answer (${statusCode}).`,
      advice: 'Check that the App starts and stays up.',
    };
  }
  if (statusCode >= 500) {
    return {
      summary: `The App ran into an error while answering (${statusCode}).`,
      advice: 'Ask the Agent to look into this endpoint.',
    };
  }
  return { summary: `The App turned the call down (${statusCode}).`, advice: null };
}

function reasonOf(run: RunFacts, schedule: RunSchedule): Reason | null {
  const stored = run.reason ?? LEGACY_REASONS[run.error ?? ''] ?? LEGACY_REASONS[run.note ?? ''];
  if (stored) return stored as Reason;
  if (!run.error || run.statusCode !== null) return null;
  if (schedule.kind === 'agent') return 'prompt-not-sent';
  return /time ?out|aborted/i.test(run.error) ? 'app-timeout' : 'app-unreachable';
}

export function sentenceOf(text: string): string {
  const trimmed = text.trim();
  if (trimmed === '') return trimmed;
  const capital = trimmed[0].toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
}

export function runOutcomeOf(run: RunFacts, schedule: RunSchedule): ScheduleRunOutcome {
  const reason = reasonOf(run, schedule);
  if (reason && SKIP_REASONS.has(reason)) return 'skipped';
  if (run.outcome) return run.outcome;
  if (reason) return 'failed';
  return run.statusCode !== null && run.statusCode < 400 ? 'delivered' : 'failed';
}

export function runStoryOf(run: RunFacts, schedule: RunSchedule): RunStory {
  const outcome = runOutcomeOf(run, schedule);
  const reason = reasonOf(run, schedule);
  const detail = run.error && !LEGACY_REASONS[run.error] ? run.error : null;
  if (reason) return { outcome, key: `${outcome}:${reason}`, detail, ...reasonSentences(reason, schedule) };
  if (run.statusCode !== null) {
    return { outcome, key: `${outcome}:${run.statusCode}`, detail, ...answerSentences(run.statusCode, schedule) };
  }
  const text = run.note ?? run.error;
  const summary = text ? sentenceOf(text) : null;
  return { outcome, key: `${outcome}:${text ?? ''}`, summary, advice: null, detail: run.note ? detail : null };
}

const STATUS_TEXTS: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  301: 'Moved Permanently',
  302: 'Found',
  304: 'Not Modified',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  408: 'Request Timeout',
  409: 'Conflict',
  413: 'Content Too Large',
  422: 'Unprocessable Content',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

export function statusText(statusCode: number): string {
  const text = STATUS_TEXTS[statusCode];
  return text ? `${statusCode} ${text}` : String(statusCode);
}

export function durationText(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return seconds === 0 ? `${minutes} min` : `${minutes} min ${seconds} s`;
}
