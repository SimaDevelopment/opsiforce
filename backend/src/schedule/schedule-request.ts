import { ScheduleFieldRefused } from './schedule-refusal';
import type { AgentScheduleDto, AppScheduleDto, CreateScheduleDto } from './schedule.types';

const APP_FIELDS = ['targetPath', 'method', 'body', 'headers'] as const;
const AGENT_FIELDS = ['prompt', 'session', 'sessionId'] as const;

type RequestBody = Record<string, unknown>;

export function scheduleRequestOf(body: unknown): CreateScheduleDto {
  const request: RequestBody = body !== null && typeof body === 'object' ? (body as RequestBody) : {};
  const kind = request.kind ?? 'app';
  if (kind === 'app') return appScheduleOf(request);
  if (kind === 'agent') return agentScheduleOf(request);
  throw new ScheduleFieldRefused(
    'kind',
    `kind ${JSON.stringify(kind)} is not a kind of Schedule: use "app" or "agent".`
  );
}

export function scheduleEditOf(stored: CreateScheduleDto, body: unknown): CreateScheduleDto {
  const edit: RequestBody = body !== null && typeof body === 'object' ? (body as RequestBody) : {};
  if (edit.kind !== undefined && edit.kind !== stored.kind) {
    throw new ScheduleFieldRefused(
      'kind',
      `kind ${JSON.stringify(edit.kind)} does not match the Schedule named "${stored.name}", whose kind cannot change: delete it first.`
    );
  }
  const { cronPattern, runAt, ...kept } = stored;
  const time = edit.cronPattern !== undefined || edit.runAt !== undefined ? {} : { cronPattern, runAt };
  return scheduleRequestOf({ ...kept, ...time, ...edit, name: stored.name, kind: stored.kind });
}

function appScheduleOf(request: RequestBody): AppScheduleDto {
  refuseFieldsOfTheOtherKind(request, AGENT_FIELDS, 'an Agent Schedule', 'an App Schedule');
  refuseMissingName(request);
  if (!request.targetPath) {
    throw new ScheduleFieldRefused(
      'targetPath',
      'targetPath is required for an App Schedule: the path the App is called on, such as "/api/report".'
    );
  }
  return { ...(request as Omit<AppScheduleDto, 'kind'>), kind: 'app' };
}

function agentScheduleOf(request: RequestBody): AgentScheduleDto {
  refuseFieldsOfTheOtherKind(request, APP_FIELDS, 'an App Schedule', 'an Agent Schedule');
  refuseMissingName(request);
  if (typeof request.prompt !== 'string' || request.prompt.trim() === '') {
    throw new ScheduleFieldRefused('prompt', 'prompt is required for an Agent Schedule and cannot be empty.');
  }
  const session = request.session ?? 'same';
  if (session !== 'same' && session !== 'new') {
    throw new ScheduleFieldRefused(
      'session',
      `session ${JSON.stringify(session)} is not a Session choice: use "same" or "new".`
    );
  }
  if (session === 'new' && request.sessionId !== undefined) {
    throw new ScheduleFieldRefused(
      'sessionId',
      'sessionId cannot be given with session "new", which starts a new Session each run.'
    );
  }
  if (request.sessionId !== undefined && (typeof request.sessionId !== 'string' || request.sessionId === '')) {
    throw new ScheduleFieldRefused('sessionId', 'sessionId must be the id of a Session.');
  }
  return {
    kind: 'agent',
    name: String(request.name),
    ...timeOf(request),
    prompt: request.prompt,
    session,
    ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
    ...(typeof request.isActive === 'boolean' ? { isActive: request.isActive } : {}),
  };
}

function refuseMissingName(request: RequestBody): void {
  if (!request.name) {
    throw new ScheduleFieldRefused('name', 'name is required: a Schedule is known by its name within its Environment.');
  }
}

function refuseFieldsOfTheOtherKind(
  request: RequestBody,
  fields: readonly string[],
  owner: string,
  requested: string
): void {
  const given = fields.find((field) => request[field] !== undefined);
  if (given) throw new ScheduleFieldRefused(given, `${given} is a field of ${owner}, not of ${requested}.`);
}

function timeOf(request: RequestBody): Pick<AgentScheduleDto, 'cronPattern' | 'runAt'> {
  return {
    ...(request.cronPattern == null ? {} : { cronPattern: request.cronPattern as string }),
    ...(request.runAt == null ? {} : { runAt: request.runAt as string }),
  };
}
