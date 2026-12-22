import type { ProjectKindValue } from '../../db/schema';
import type { PodClassSelection } from '../pod/pod-classes';
import type { CreatedProjectsCap } from './project-limit';
import type { SidebarAccess } from '../external-services/access/access-refusal';

export const ProjectStatus = {
  Starting: 'starting',
  Active: 'active',
  Suspended: 'suspended',
  Disabled: 'disabled',
  Failed: 'failed',
  Pending: 'pending',
  Claiming: 'claiming',
  Publishing: 'publishing',
} as const;

export type ProjectStatus = (typeof ProjectStatus)[keyof typeof ProjectStatus];

export const AgentStatus = {
  Working: 'working',
  Idle: 'idle',
} as const;

export type AgentStatus = (typeof AgentStatus)[keyof typeof AgentStatus];

export const RequestLogMode = {
  Off: 'off',
  Metadata: 'metadata',
  Full: 'full',
} as const;

export type RequestLogMode = (typeof RequestLogMode)[keyof typeof RequestLogMode];

export const REQUEST_LOG_BODY_LIMIT_MAX = 3 * 1024 * 1024;

/** Where a new Project belongs and who made it — the facts `CreateProjectDto` does not carry. */
export interface ProjectCreationContext {
  workspaceId?: string | null;
  folderId?: string | null;
  createdBy?: string | null;
  createdByProjectId?: string | null;
  kind?: ProjectKind | null;
  builderSubjectAgentId?: string | null;
  configureBeforeDelivery?: ((projectEnvironmentId: string) => Promise<void>) | null;
  createdProjectsCap?: CreatedProjectsCap | null;
}

export interface CreateProjectDto {
  title?: string;
  description?: string;
  timezone?: string;
  agentId?: string;
}

export interface UpdateProjectDto {
  title?: string;
  description?: string;
  timeoutIdle?: number;
  appTimeoutIdle?: number;
  disableAfter?: number | null;
  deleteAfter?: number | null;
  timezone?: string;
}

export interface DuplicateProjectDto {
  title?: string;
}

export interface UpdateProjectLoggingDto {
  mode: RequestLogMode;
  bodyLimit?: number;
}

export interface ProjectLoggingResponse {
  mode: RequestLogMode;
  bodyLimit: number;
}

export type UpdateProjectPodClassDto = PodClassSelection;

export type ProjectKind = ProjectKindValue;

export const PROJECT_KINDS = [
  'skill_builder_chat',
  'agent_builder_chat',
  'external_service_builder_chat',
  'test',
] as const satisfies readonly ProjectKind[];

export const EXTERNAL_SERVICE_CHAT_KIND = 'external_service_builder_chat' satisfies ProjectKind;

export const CHAT_KINDS = [
  'skill_builder_chat',
  'agent_builder_chat',
  EXTERNAL_SERVICE_CHAT_KIND,
] as const satisfies readonly ProjectKind[];

export type ChatKind = (typeof CHAT_KINDS)[number];

export const TEST_PROJECT_KIND = 'test' satisfies ProjectKind;

export function isChatKind(kind: ProjectKind | null | undefined): kind is ChatKind {
  return kind !== null && kind !== undefined && (CHAT_KINDS as readonly string[]).includes(kind);
}

export interface ProjectResponse {
  id: string;
  tenantId: string | null;
  workspaceId: string | null;
  folderId: string | null;
  agentId: string;
  title: string | null;
  description: string | null;
  disabled: boolean;
  bifrostProjectId: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdByProjectId: string | null;
  kind: ProjectKind | null;
  ownerOnlyUserId: string | null;
  importedAgent: string | null;
  directory: string;
  status: ProjectStatus;
  authMode: ProjectAuthMode;
  timeoutIdle: number;
  appTimeoutIdle: number;
  disableAfter: number | null;
  deleteAfter: number | null;
  timezone: string;
  requestLogMode: RequestLogMode;
  requestLogBodyLimit: number;
  presetId: string | null;
  presetName: string | null;
  cpuMillicores: number;
  memoryRequestMib: number;
  memoryLimitMib: number;
  hasApp: boolean;
  appName: string | null;
  appDescription: string | null;
  environmentIds: string[];
  agentStatus?: AgentStatus;
  waitingForInput?: boolean;
  access?: SidebarAccess;
  lastPromptAt: Date | null;
  lastActivityAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProjectState {
  id: string;
  status: ProjectStatus;
  workspaceId: string | null;
  title: string | null;
  app: ProjectAppMeta | null;
}

export interface ProjectEnvironmentSummary {
  id: string;
  projectId: string;
  environmentId: string | null;
  name: string;
  slug: string | null;
  isDefault: boolean;
  status: ProjectStatus;
  authMode: ProjectAuthMode;
  deployedCommitSha: string | null;
  lastActiveAt: Date | null;
  hasApp: boolean;
  appName: string | null;
  appDescription: string | null;
  publicUrl: string | null;
  defaultAddress: string | null;
  appSlug: string | null;
  suggestedAppSlug: string | null;
  shortId: string;
  sessionId: string | null;
}

export interface ProjectAppMeta {
  exists: boolean;
  name: string | null;
  description: string | null;
}

export interface ProjectAuthOidcConfig {
  forwardAccessToken?: boolean;
  clientId?: string;
  clientSecret?: string;
  discoveryUrl?: string;
  scope?: string;
  authorizationParams?: Record<string, string>;
  sessionLifetimeDays?: number;
}

export type ProjectAuthMode = 'public' | 'manual' | 'provider' | 'app_users';

export const SELECTABLE_AUTH_MODES: ProjectAuthMode[] = ['public', 'manual', 'provider', 'app_users'];

export interface ProjectAuthResponse {
  mode: ProjectAuthMode;
  signInProviderId?: string;
  config?: ProjectAuthOidcConfig;
  bypassAuthPaths?: string[];
  callbackUrls: string[];
}

export interface UpdateProjectAuthDto {
  mode: ProjectAuthMode;
  signInProviderId?: string;
  config?: ProjectAuthOidcConfig;
  bypassAuthPaths?: string[];
}

export interface UpdateAppDto {
  name?: string;
  description?: string | null;
  appSlug?: string;
  environmentId?: string;
}
