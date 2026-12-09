import type { SkillsOffCarryLine } from '../delivery/environment-skills';
import type { ProjectConfigurationCarryLine, ProjectConfigurationRestoreLine } from '../external-services';
import type { PublishBackupView } from '../publish-backup/publish-backups';
import type { ProjectStatus } from '../project/project.types';

export const PROJECT_PUBLISH_QUEUE = 'project-publish';

export const PublishStatus = {
  Queued: 'queued',
  Committing: 'committing',
  Building: 'building',
  Migrating: 'migrating',
  Swapping: 'swapping',
  Done: 'done',
  Failed: 'failed',
} as const;

export type PublishStatus = (typeof PublishStatus)[keyof typeof PublishStatus];

export const ACTIVE_PUBLISH_STATUSES: PublishStatus[] = [
  PublishStatus.Queued,
  PublishStatus.Committing,
  PublishStatus.Swapping,
  PublishStatus.Building,
  PublishStatus.Migrating,
];

export const PublishJobKind = {
  Publish: 'publish',
  Restore: 'restore',
} as const;

export type PublishJobKind = (typeof PublishJobKind)[keyof typeof PublishJobKind];

export interface PublishJobData {
  kind?: PublishJobKind;
  takesBackup?: boolean;
  publishJobId: string;
  projectId: string;
  projectEnvironmentId: string;
  environmentId: string;
  tenantId: string;
  isFirstPublish: boolean;
  variables: Record<string, string>;
  scheduleIds: string[];
  serviceIds: string[] | null;
  withData: boolean;
  publisherId?: string | null;
  environmentSlug?: string;
}

export interface PublishDto {
  environmentId: string;
  variables?: Record<string, string>;
  scheduleIds?: string[];
  serviceIds?: string[];
  withData?: boolean;
  backup?: boolean;
}

export interface PublishTarget {
  environmentId: string;
  name: string;
  slug: string;
  description: string | null;
  projectEnvironmentId: string | null;
  status: ProjectStatus | null;
  deployedCommitSha: string | null;
  backup: PublishBackupView | null;
}

export interface PublishFormVariable {
  key: string;
  value: string;
  devValue: string;
  isNew: boolean;
}

export interface PublishFormScheduleOption {
  id: string;
  name: string;
  kind: 'app' | 'agent';
  selected: boolean;
}

export interface PublishFormServiceOption {
  id: string;
  name: string;
  selected: boolean;
  targetHasOwn: boolean;
}

export interface PublishFormResponse {
  environmentId: string;
  environmentName: string;
  isFirstPublish: boolean;
  developmentHasData: boolean;
  targetDataBytes: number | null;
  variables: PublishFormVariable[];
  schedules: PublishFormScheduleOption[];
  services: PublishFormServiceOption[];
}

export type AppDataCarryLine = { kind: 'app-data'; outcome: 'replaced' };

export type BackupLine = { kind: 'backup'; outcome: 'kept' | 'failed' };

export type PublishReportLine =
  | ProjectConfigurationCarryLine
  | ProjectConfigurationRestoreLine
  | SkillsOffCarryLine
  | AppDataCarryLine
  | BackupLine;

export interface PublishJobResponse {
  id: string;
  projectEnvironmentId: string;
  environmentId: string;
  kind: PublishJobKind;
  status: PublishStatus;
  takesBackup: boolean;
  backedUpAt: Date | null;
  commitSha: string | null;
  error: string | null;
  report: PublishReportLine[];
  publicUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
}
