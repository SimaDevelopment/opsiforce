export type ScheduleKind = 'app' | 'agent';

export type SessionChoice = 'same' | 'new';

interface ScheduleBase {
  name: string;
  cronPattern?: string;
  runAt?: string;
  isActive?: boolean;
}

export interface AppScheduleDto extends ScheduleBase {
  kind: 'app';
  targetPath: string;
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface AgentScheduleDto extends ScheduleBase {
  kind: 'agent';
  prompt: string;
  session: SessionChoice;
  sessionId?: string | null;
}

export type CreateScheduleDto = AppScheduleDto | AgentScheduleDto;

export type ScheduleEdit = Record<string, unknown>;

export type ScheduleTrigger = 'cron' | 'manual';

export type ScheduleSkipReason =
  | 'project-disabled'
  | 'prompt-still-waiting'
  | 'session-still-busy'
  | 'previous-run-sending';

export type ScheduleFailureReason =
  | 'environment-failed'
  | 'environment-start-timeout'
  | 'project-missing'
  | 'app-unreachable'
  | 'app-timeout'
  | 'agent-unreachable'
  | 'prompt-not-sent';

export type ScheduleDeliveryReason = 'session-started' | 'session-replaced';

export type ScheduleRunReason = ScheduleSkipReason | ScheduleFailureReason | ScheduleDeliveryReason;

export type ScheduleRun =
  | { outcome?: undefined; statusCode: number; latencyMs: number }
  | { outcome: 'delivered'; sessionId: string; messageId: string; reason: ScheduleDeliveryReason | null }
  | { outcome: 'skipped'; reason: ScheduleSkipReason; sessionId?: string }
  | { outcome: 'failed'; reason: ScheduleFailureReason; latencyMs?: number; error?: string };

export type ScheduleStatus = 'active' | 'paused' | 'done';

export const SCHEDULE_QUEUE_NAME = 'project-schedules';

export interface ScheduleJobData {
  scheduleId: string;
  runAt?: number;
}

export interface ScheduleLastRun {
  firedAt: Date;
  outcome: 'delivered' | 'skipped' | 'failed' | null;
  reason: ScheduleRunReason | null;
  statusCode: number | null;
  late: boolean;
  note: string | null;
  error: string | null;
}

export interface ScheduleSummary {
  id: string;
  projectId: string;
  projectEnvironmentId: string;
  name: string;
  kind: ScheduleKind;
  cronPattern: string | null;
  runAt: Date | null;
  doneAt: Date | null;
  status: ScheduleStatus;
  timeZone: string;
  isActive: boolean;
  projectTitle: string | null;
  environmentName: string | null;
  isDefault: boolean | null;
  nextRunAt: Date | null;
  lastRun: ScheduleLastRun | null;
}

export interface ScheduleProject {
  id: string;
  title: string | null;
  createdBy: string | null;
  createdByName: string | null;
  environments: { id: string; name: string; isDefault: boolean }[];
}
