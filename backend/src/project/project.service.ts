import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  Logger,
  Inject,
  forwardRef,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import type { V1Pod } from '@kubernetes/client-node';
import { eq, and, desc, asc, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { Queue } from 'bullmq';
import crypto from 'crypto';
import path from 'path';
import { lstat, mkdir, rm } from 'node:fs/promises';
import { db } from '../../db';
import {
  projectSettings,
  projectPodSettings,
  projects,
  projectApps,
  projectEnvironments,
  projectPublishJobs,
  projectSchedules,
  workspaceMembers,
  workspaces,
  tenantSettings,
  projectDuplicateJobs,
  projectTransferJobs,
  users,
} from '../../db/schema';
import { accessibleProjectsFilter, isHiddenProjectReachable, visibleProjectsFilter } from './project-visibility';
import type { VisibilityViewer } from './visibility-viewer';
import { PodService, PodStartupFailedError } from '../pod/pod.service';
import { PodCacheService } from '../pod/pod.cache.service';
import { ProxyService } from '../proxy/proxy.service';
import { podWebhookUrl } from '../external-services/configuration/webhook-url';
import { ProjectAccess, type ProjectViewer } from './project-access';
import { ProjectPoolService } from '../pool/project-pool.service';
import { TimeoutService } from '../timeout/timeout.service';
import { BifrostService } from '../bifrost/bifrost.service';
import { ModelProvidersService } from '../model-provider/model-provider.service';
import { copyProjectSwitches } from '../model-provider/project-switches';
import { appSlugBrokenRule, toAppSlug } from '../common/app-slug';
import { assertIdleTimeoutMs } from '../common/validation';
import { restoreEnvJsonBackup } from '../common/env-file';
import { PublishBackups } from '../publish-backup/publish-backups';
import { settleReplacedAppData } from '../publish/app-data';
import { publishJobDone } from '../publish/publish-job-done';
import { keepingAppDetails } from '../publish/app-details-file';
import { writeJsonAtomic } from '../common/fs';
import { lockProjectGit, type DbExecutor } from '../common/locks';
import { DefaultsService } from '../defaults/defaults.service';
import type { TimeoutDefaults } from '../defaults/defaults.types';
import { GatewayKeyService } from '../gateway/gateway-key.service';
import { ScheduleService } from '../schedule/schedule.service';
import { AgentService } from '../agent/agent.service';
import { EnvironmentService } from '../environment/environment.service';
import { DEVELOPMENT_ENVIRONMENT_NAME } from '../environment/environment.types';
import { BudgetChecks } from '../budgets/budget-checks.service';
import { PROJECT_LIFECYCLE, type ProjectLifecycle } from './project-lifecycle';
import { GitService } from '../git/git.service';
import { ProjectEnvironmentService } from '../project-environment/project-environment.service';
import { PublicUrlService } from '../project-environment/public-url.service';
import { CustomDomainCluster } from '../custom-domain/custom-domain-cluster';
import type { ProjectEnvironmentContext } from '../project-environment/project-environment.types';
import { hasRunningPod } from '../project-environment/running-pod';
import type { EnvironmentNotRunningState } from '../agent-session/agent-session.errors';
import type {
  ExportManifestAppDetails,
  ExportManifestResources,
  ExportManifestSchedule,
  ExportManifestSettings,
  JsonValue,
} from '../export/project-export.types';
import { withEnvironmentAuthLock } from './environment-auth-lock';
import {
  CreateProjectDto,
  UpdateProjectDto,
  DuplicateProjectDto,
  ProjectResponse,
  ProjectCreationContext,
  ProjectEnvironmentSummary,
  ProjectKind,
  ProjectStatus,
  ProjectState,
  ProjectAuthResponse,
  UpdateProjectAuthDto,
  UpdateAppDto,
  UpdateProjectPodClassDto,
  UpdateProjectLoggingDto,
  ProjectLoggingResponse,
  RequestLogMode,
  REQUEST_LOG_BODY_LIMIT_MAX,
  TEST_PROJECT_KIND,
  isChatKind,
  SELECTABLE_AUTH_MODES,
} from './project.types';
import { toK8sResources, type K8sResourceRequirements, type PodSettings } from '../pod/pod-classes';
import { readAgentPodSettings } from '../agent/agent-pod-settings';
import { tenantInactivityCleanup } from '../defaults/defaults.service';
import {
  INACTIVITY_CLEANUP_STEPS,
  NO_INACTIVITY_CLEANUP,
  inactivityCleanupColumns,
  inactivityCleanupForNewProject,
  inactivityCleanupOf,
  patchedInactivityCleanup,
  projectLastActivityAt,
  type InactivityCleanup,
} from './inactivity-cleanup';
import { podSettingsFromRequest } from '../pod/pod-class-request';
import {
  PREVIOUS_RELEASE_READS_NUMBERS,
  podSettingsColumns,
  storedLegacyPodSettings,
} from '../pod/pod-settings-columns';
import {
  defaultPodSettings,
  podClassCatalog,
  podSettingsFromBundle,
  readPresetCatalog,
  type PodClassCatalog,
} from '../pod/resource-presets';

const APP_NAME_MIN_LENGTH = 1;
const APP_NAME_MAX_LENGTH = 80;
const APP_DESCRIPTION_MAX_LENGTH = 500;
const CRASH_LOOP_RECREATE_AGE_MS = 60 * 1000;
const UNSCHEDULABLE_STARTUP_GRACE_MS = 180 * 1000;
const STARTUP_RETRY_BASE_MS = 5 * 1000;
const STARTUP_RETRY_MAX_MS = 5 * 60 * 1000;
const RUNTIME_REPLACEMENT_WINDOW_MS = 10 * 60 * 1000;
const DUPLICATE_APP_READY_TIMEOUT_MS = 5 * 60 * 1000;
const APP_SERVING_PROBE_TIMEOUT_MS = 3 * 1000;
const TEMPLATE_UPDATE_COMMIT_MESSAGE = 'Template update';

interface AppDetailsPatch {
  name?: string;
  description?: string | null;
  appSlug?: string;
}

interface ProjectVisibilityFacts {
  id: string;
  workspaceId: string | null;
  kind: string | null;
  createdBy: string | null;
}

function environmentIdFromPodLabels(pod: V1Pod): string | null {
  return (
    pod.metadata?.labels?.['opsiforce.io/environment-id'] ?? pod.metadata?.labels?.['opsiforce.io/project-id'] ?? null
  );
}

type EditedEnvironment = Pick<
  ProjectEnvironmentContext,
  'environmentSlug' | 'shortId' | 'isDefault' | 'environmentName'
>;

export function environmentDisplayName(env: Pick<ProjectEnvironmentContext, 'isDefault' | 'environmentName'>): string {
  return env.isDefault ? DEVELOPMENT_ENVIRONMENT_NAME : (env.environmentName ?? 'Environment');
}

function offersAReadableAddress(env: ProjectEnvironmentContext): boolean {
  return env.appSlug === null && env.environmentSlug !== null && !env.servesAnExternalService;
}

function validateUpdateAppDto(body: UpdateAppDto, env: EditedEnvironment): AppDetailsPatch {
  const patch: AppDetailsPatch = {};

  if ('name' in body) patch.name = validateAppName(body.name);
  if ('description' in body) patch.description = validateAppDescription(body.description);
  if ('appSlug' in body) patch.appSlug = validateAppSlug(body.appSlug, env);

  if (Object.keys(patch).length === 0) {
    throw new BadRequestException("At least one of 'name', 'description' or 'appSlug' must be provided");
  }

  return patch;
}

function validateAppSlug(value: unknown, env: EditedEnvironment): string {
  if (typeof value !== 'string') {
    throw new BadRequestException("'appSlug' must be a string");
  }
  const brokenRule = appSlugBrokenRule(value, env, environmentDisplayName(env));
  if (brokenRule) throw new BadRequestException(brokenRule);
  return value;
}

function validateAppName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new BadRequestException("'name' must be a string");
  }
  const trimmed = value.trim();
  if (trimmed.length < APP_NAME_MIN_LENGTH || trimmed.length > APP_NAME_MAX_LENGTH) {
    throw new BadRequestException(
      `'name' must be ${APP_NAME_MIN_LENGTH}-${APP_NAME_MAX_LENGTH} characters after trimming`
    );
  }
  return trimmed;
}

function validateAppDescription(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new BadRequestException("'description' must be a string or null");
  }
  const trimmed = value.trim();
  if (trimmed.length > APP_DESCRIPTION_MAX_LENGTH) {
    throw new BadRequestException(
      `'description' must be at most ${APP_DESCRIPTION_MAX_LENGTH} characters after trimming`
    );
  }
  return trimmed.length === 0 ? null : trimmed;
}
import { appSignInCallbackUrls, type AppAuthRouteTarget } from './app-auth-route';
import { ProjectAuthService } from './project-auth.service';
import { connectionOf, findTenantSignInProvider } from '../sign-in-provider/sign-in-provider-rows';
import { SecretSealer } from '../sealing/secret-sealer';
import { ProjectEventsService } from './project-events.service';
import { AppService, appSlugOfNewApp } from './app.service';
import { AppReadinessService } from './app-readiness.service';
import { AgentStatusService } from './agent-status.service';
import { assertRoomForCreatedProject, assertRoomForProject, CreatedProjectsCapReached } from './project-limit';
import { LimitReachedException } from '../limit/limit-reached.exception';
import {
  ACTIVE_DUPLICATE_STATUSES,
  PROJECT_DUPLICATE_QUEUE,
  ProjectDuplicateStatus,
  type ProjectDuplicateJobData,
  type ProjectDuplicateJobResponse,
} from './project-duplicate.types';
import { ACTIVE_IMPORT_STATUSES, ProjectImportStatus } from './project-import.types';
import { ACTIVE_PUBLISH_STATUSES } from '../publish/publish.types';
import { DeliveryService } from '../delivery/delivery.service';

export type ProjectActivityKind = 'agent' | 'app';

export interface EnsureEnvironmentResult {
  state: 'ready' | 'starting' | 'disabled' | 'failed';
  env: ProjectEnvironmentContext;
}

const projectOrderBy = () =>
  [
    asc(sql`CASE WHEN ${projects.disabled} THEN 1 ELSE 0 END`),
    desc(sql`COALESCE(${projects.lastPromptAt}, ${projects.createdAt})`),
    desc(projects.createdAt),
  ] as const;

const effectiveStatus = sql<ProjectStatus>`CASE WHEN ${projects.disabled} THEN 'disabled' ELSE ${projectEnvironments.status} END`;

const createdByName = sql<string | null>`(
  SELECT COALESCE(${users.displayName}, ${users.email})
  FROM ${users}
  WHERE ${users.id} = ${projects.createdBy}
)`;

const projectEnvAll = alias(projectEnvironments, 'project_env_all');
const projectAppEnv = alias(projectApps, 'project_app_env');

const projectSelectFields = {
  id: projects.id,
  tenantId: projects.tenantId,
  workspaceId: projects.workspaceId,
  folderId: projects.folderId,
  agentId: projects.agentId,
  title: projects.title,
  description: projects.description,
  disabled: projects.disabled,
  bifrostProjectId: projects.bifrostProjectId,
  createdBy: projects.createdBy,
  createdByName: createdByName.as('created_by_name'),
  createdByProjectId: projects.createdByProjectId,
  kind: projects.kind,
  ownerOnlyUserId: projects.ownerOnlyUserId,
  importedAgent: projects.importedAgent,
  directory: projectEnvironments.directory,
  status: effectiveStatus.as('status'),
  authMode: projectEnvironments.authMode,
  timeoutIdle: projectSettings.timeoutIdle,
  appTimeoutIdle: projectSettings.appTimeoutIdle,
  ...inactivityCleanupColumns(projectSettings),
  timezone: projectSettings.timezone,
  requestLogMode: projectSettings.requestLogMode,
  requestLogBodyLimit: projectSettings.requestLogBodyLimit,
  ...podSettingsColumns(projectPodSettings),
  hasApp: sql<boolean>`${projectApps.projectEnvironmentId} is not null`.as('has_app'),
  appName: projectApps.name,
  appDescription: projectApps.description,
  environmentIds: sql<string[]>`(
    SELECT COALESCE(array_agg(DISTINCT ${projectEnvAll.environmentId}), '{}')
    FROM ${projectEnvironments} AS ${projectEnvAll}
    INNER JOIN ${projectApps} AS ${projectAppEnv}
      ON ${projectAppEnv.projectEnvironmentId} = ${projectEnvAll.id}
    WHERE ${projectEnvAll.projectId} = ${projects.id}
      AND ${projectEnvAll.environmentId} IS NOT NULL
  )`.as('environment_ids'),
  lastPromptAt: projects.lastPromptAt,
  lastActivityAt: projectLastActivityAt.as('last_activity_at'),
  createdAt: projects.createdAt,
  updatedAt: projects.updatedAt,
};

const DATA_COPY_HOLDABLE_STATUSES: ProjectStatus[] = [
  ProjectStatus.Active,
  ProjectStatus.Suspended,
  ProjectStatus.Failed,
];
@Injectable()
export class ProjectService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ProjectService.name);
  private readonly startupTasks = new Map<string, Promise<void>>();
  private readonly startupRetries = new Map<string, number>();
  private readonly recreateRequests = new Set<string>();
  private readonly recoveryStartups = new Set<string>();
  private readonly runtimeReplacements = new Map<string, { podUid: string; at: number }>();
  constructor(
    private readonly podService: PodService,
    private readonly podCache: PodCacheService,
    private readonly projectPoolService: ProjectPoolService,
    private readonly timeoutService: TimeoutService,
    private readonly configService: ConfigService,
    @Inject(forwardRef(() => BifrostService))
    private readonly bifrostService: BifrostService,
    private readonly modelProviders: ModelProvidersService,
    private readonly defaultsService: DefaultsService,
    private readonly gatewayKeyService: GatewayKeyService,
    @Inject(forwardRef(() => ScheduleService))
    private readonly scheduleService: ScheduleService,
    private readonly projectAuthService: ProjectAuthService,
    private readonly sealer: SecretSealer,
    private readonly projectEventsService: ProjectEventsService,
    private readonly appService: AppService,
    private readonly appReadiness: AppReadinessService,
    @Inject(forwardRef(() => AgentStatusService))
    private readonly agentStatusService: AgentStatusService,
    private readonly agentService: AgentService,
    private readonly environmentService: EnvironmentService,
    private readonly gitService: GitService,
    private readonly projectEnvironmentService: ProjectEnvironmentService,
    private readonly publicUrls: PublicUrlService,
    private readonly proxyService: ProxyService,
    private readonly deliveryService: DeliveryService,
    private readonly customDomainCluster: CustomDomainCluster,
    private readonly budgetChecks: BudgetChecks,
    private readonly projectAccess: ProjectAccess,
    @InjectQueue(PROJECT_DUPLICATE_QUEUE)
    private readonly duplicateQueue: Queue<ProjectDuplicateJobData>,
    @Inject(PROJECT_LIFECYCLE) private readonly lifecycle: ProjectLifecycle,
    private readonly publishBackups: PublishBackups
  ) {}

  async onApplicationBootstrap() {
    this.podCache.onDelete((podName, pod) => this.handleAgentPodDeleteEvent(podName, pod));
    await this.cleanupOrphanedAssignedPods().catch((err) => {
      this.logger.warn(`Failed to clean up orphaned assigned pods: ${err.message}`);
    });
    await this.recoverDuplicateJobs().catch((err) => {
      this.logger.warn(`Failed to recover duplicate jobs on startup: ${err.message}`);
    });
    await this.recoverImportJobs().catch((err) => {
      this.logger.warn(`Failed to recover import jobs on startup: ${err.message}`);
    });
    await this.resumeStartingEnvironments().catch((err) => {
      this.logger.warn(`Failed to resume starting environments: ${err.message}`);
    });
    await this.recoverActiveEnvironmentsMissingPods().catch((err) => {
      this.logger.warn(`Failed to recover active environments with missing pods: ${err.message}`);
    });
  }

  private async resumeStartingEnvironments(): Promise<void> {
    const stranded = (await this.projectEnvironmentService.listByStatus(ProjectStatus.Publishing)).filter(
      (env) => !env.disabled
    );
    for (const env of stranded) {
      const recoveredStatus = await this.rollBackStrandedPublish(env);
      await this.projectEnvironmentService
        .patch(env.id, { status: recoveredStatus }, ProjectStatus.Publishing)
        .catch((err) => {
          this.logger.warn(`Failed to recover publishing environment ${env.id}: ${(err as Error).message}`);
        });
    }
    if (stranded.length > 0) {
      this.logger.warn(
        `Recovered ${stranded.length} environment(s) stranded mid-publish after restart; their publish jobs were marked failed, deployed environments were rolled back to their last deployed commit, never-deployed ones were marked failed`
      );
    }

    const rows = await this.projectEnvironmentService.listByStatus(ProjectStatus.Starting);
    const active = rows.filter((env) => !env.disabled);

    for (const env of active) {
      this.spawnStartupWorker(env.id);
    }

    if (active.length > 0) {
      this.logger.log(`Resumed startup workers for ${active.length} environment(s) in 'starting' state`);
    }
  }

  private async rollBackStrandedPublish(env: ProjectEnvironmentContext): Promise<ProjectStatus> {
    if (env.isDefault) return ProjectStatus.Starting;
    if (env.deployedCommitSha === null) return ProjectStatus.Failed;
    const storageMountPath = this.configService.getOrThrow<string>('storageMountPath');
    try {
      const workspace = path.join(storageMountPath, env.directory);
      const deployedCommitSha = env.deployedCommitSha;
      await this.stopPodForDeploy(env.id);
      await keepingAppDetails(workspace, () => this.gitService.resetHard(workspace, deployedCommitSha));
      await settleReplacedAppData(workspace, publishJobDone);
      await restoreEnvJsonBackup(storageMountPath, env.directory);
      return ProjectStatus.Starting;
    } catch (err) {
      this.logger.warn(
        `Failed to roll back stranded environment ${env.id} to deployed commit ${env.deployedCommitSha}: ${(err as Error).message}`
      );
      return ProjectStatus.Failed;
    }
  }

  private async cleanupOrphanedAssignedPods(): Promise<void> {
    const agentPods = await this.podService.listPods('app=opsiforce-agent');
    const podRefs = agentPods
      .map((pod) => ({
        name: pod.metadata?.name ?? null,
        envId: environmentIdFromPodLabels(pod),
      }))
      .filter((pod): pod is { name: string; envId: string } => !!pod.name && !!pod.envId);

    if (podRefs.length === 0) return;

    const envIds = Array.from(new Set(podRefs.map((pod) => pod.envId)));
    const existingRows = await db
      .select({ id: projectEnvironments.id, status: projectEnvironments.status, disabled: projects.disabled })
      .from(projectEnvironments)
      .innerJoin(projects, eq(projects.id, projectEnvironments.projectId))
      .where(inArray(projectEnvironments.id, envIds));
    const envsExpectingPod = new Set(
      existingRows
        .filter(
          (row) =>
            !row.disabled &&
            (row.status === ProjectStatus.Starting ||
              row.status === ProjectStatus.Active ||
              row.status === ProjectStatus.Pending ||
              row.status === ProjectStatus.Claiming)
        )
        .map((row) => row.id)
    );
    const orphanedPods = podRefs.filter((pod) => !envsExpectingPod.has(pod.envId));

    await Promise.allSettled(
      orphanedPods.map((pod) => {
        this.logger.warn(`Deleting orphaned assigned pod ${pod.name} for missing environment ${pod.envId}`);
        return this.safeDeletePod(pod.name, `orphaned environment ${pod.envId}`);
      })
    );
  }

  private async recoverActiveEnvironmentsMissingPods(): Promise<void> {
    const activeEnvs = await this.projectEnvironmentService.listByStatus(ProjectStatus.Active);
    const recovered: string[] = [];
    for (const env of activeEnvs) {
      try {
        if (await this.recoverEnvironmentIfPodMissing(env)) recovered.push(env.id);
      } catch (err) {
        this.logger.warn(`Skipping recovery for environment ${env.id}: ${(err as Error).message}`);
      }
    }
    if (recovered.length > 0) {
      this.logger.log(
        `Recovered ${recovered.length} active environment(s) whose pods were externally deleted: ${recovered.join(', ')}`
      );
    }
  }

  private handleAgentPodDeleteEvent(podName: string, pod: V1Pod): void {
    const envId = environmentIdFromPodLabels(pod);
    if (!envId) return;
    void (async () => {
      const env = await this.projectEnvironmentService.findByIdOrNull(envId);
      if (!env) return;
      if (await this.recoverEnvironmentIfPodMissing(env)) {
        this.logger.log(`Delete event for pod ${podName}: recovery started for environment ${env.id}`);
      }
    })().catch((err) => {
      this.logger.warn(`Failed to recover after delete event for pod ${podName}: ${(err as Error).message}`);
    });
  }

  private async recoverEnvironmentIfPodMissing(env: ProjectEnvironmentContext): Promise<boolean> {
    if (env.disabled || env.status !== ProjectStatus.Active) return false;
    if (await this.timeoutService.isFullyExpired(env.id)) return false;

    const podName = this.podService.assignedPodName(env.id);
    let pod: V1Pod | null;
    try {
      pod = await this.readPodOrNull(podName);
    } catch (err) {
      this.logger.warn(
        `Skipping recovery for environment ${env.id}: cannot confirm pod ${podName} is absent: ${(err as Error).message}`
      );
      return false;
    }
    if (pod && !pod.metadata?.deletionTimestamp) return false;

    const [updated] = await db
      .update(projectEnvironments)
      .set({ status: ProjectStatus.Starting, updatedAt: new Date() })
      .where(
        and(
          eq(projectEnvironments.id, env.id),
          eq(projectEnvironments.status, ProjectStatus.Active),
          sql`exists (select 1 from ${projects} where ${projects.id} = ${projectEnvironments.projectId} and ${projects.disabled} = false)`
        )
      )
      .returning({ id: projectEnvironments.id });
    if (!updated) return false;

    this.logger.log(`Recovering environment ${env.id}: pod ${podName} gone while status was 'active'`);
    this.appReadiness.markDown(env.id);
    this.recoveryStartups.add(env.id);
    this.spawnStartupWorker(env.id);
    await this.projectEventsService.publish(env.projectId).catch((err) => {
      this.logger.warn(`Failed to publish recovery event for environment ${env.id}: ${(err as Error).message}`);
    });
    return true;
  }

  async create(
    dto: CreateProjectDto | undefined,
    tenantId: string,
    context: ProjectCreationContext = {}
  ): Promise<ProjectResponse> {
    const {
      workspaceId = null,
      folderId = null,
      createdBy = null,
      createdByProjectId = null,
      kind = null,
      builderSubjectAgentId = null,
      configureBeforeDelivery = null,
      createdProjectsCap = null,
    } = context;
    const agentId = dto?.agentId ?? (await this.agentService.getDefaultAgentId(tenantId));
    if (dto?.agentId) await this.agentService.assertLiveForProjectCreate(agentId, tenantId, createdBy, kind);
    if (createdBy && kind === null) await this.lifecycle.creating({ tenantId, userId: createdBy }, agentId);
    const timeouts = await this.creationTimeouts(tenantId, kind);
    const inactivityCleanup = await inactivityCleanupForNewProject(
      agentId,
      tenantId,
      tenantInactivityCleanup(timeouts)
    );

    const claimedId = await this.projectPoolService
      .claimPending(agentId, {
        tenantId,
        workspaceId,
        folderId,
        title: dto?.title ?? null,
        description: dto?.description ?? null,
        createdBy,
        createdByProjectId,
        kind,
        configureBeforeDelivery,
        createdProjectsCap,
        timeoutIdle: timeouts.defaultTimeoutIdle,
        appTimeoutIdle: timeouts.defaultAppTimeoutIdle,
        inactivityCleanup,
        timezone: dto?.timezone || 'UTC',
      })
      .catch((err) => {
        if (err instanceof LimitReachedException || err instanceof CreatedProjectsCapReached) throw err;
        this.logger.warn(`Pool claim failed; falling back to slow path: ${(err as Error).message}`);
        return null;
      });

    if (claimedId) {
      const project = await this.findOne(claimedId, tenantId);
      await Promise.allSettled([this.timeoutService.touch(project.id), this.projectEventsService.publish(project.id)]);
      return project;
    }

    return this.createDirect(dto, tenantId, agentId, timeouts, inactivityCleanup, {
      workspaceId,
      folderId,
      createdBy,
      createdByProjectId,
      kind,
      builderSubjectAgentId,
      configureBeforeDelivery,
      createdProjectsCap,
    });
  }

  private async creationTimeouts(tenantId: string, kind: ProjectKind | null): Promise<TimeoutDefaults> {
    const timeouts = await this.defaultsService.getTenantTimeouts(tenantId);
    if (kind !== TEST_PROJECT_KIND) return timeouts;
    return { ...timeouts, defaultAppTimeoutIdle: timeouts.defaultTimeoutIdle };
  }

  private async createDirect(
    dto: CreateProjectDto | undefined,
    tenantId: string,
    agentId: string,
    timeouts: { defaultTimeoutIdle: number; defaultAppTimeoutIdle: number },
    inactivityCleanup: InactivityCleanup,
    context: Required<ProjectCreationContext>
  ): Promise<ProjectResponse> {
    const {
      workspaceId,
      folderId,
      createdBy,
      createdByProjectId,
      kind,
      builderSubjectAgentId,
      configureBeforeDelivery,
      createdProjectsCap,
    } = context;
    const id = crypto.randomUUID();
    const directory = `projects/${id}`;
    const platformVersion = this.configService.get<string>('platformVersion', '0.1.0');
    const defaultEnvironment = await this.environmentService.ensureDefaultForTenant(tenantId);
    const podSettings = await readAgentPodSettings(agentId, tenantId);

    await db.transaction(async (tx) => {
      await assertRoomForProject(tx, tenantId, kind);
      await assertRoomForCreatedProject(tx, createdProjectsCap);
      await tx.insert(projects).values({
        id,
        tenantId,
        workspaceId,
        folderId,
        agentId,
        title: dto?.title ?? null,
        description: dto?.description ?? null,
        createdBy,
        createdByProjectId,
        kind,
      });

      await tx.insert(projectSettings).values({
        projectId: id,
        timeoutIdle: timeouts.defaultTimeoutIdle,
        appTimeoutIdle: timeouts.defaultAppTimeoutIdle,
        ...inactivityCleanup,
        timezone: dto?.timezone || 'UTC',
      });

      await tx.insert(projectPodSettings).values({ projectId: id, ...storedLegacyPodSettings(podSettings) });

      await tx.insert(projectEnvironments).values({
        id,
        projectId: id,
        environmentId: defaultEnvironment.id,
        isDefault: true,
        directory,
        platformVersion,
        status: ProjectStatus.Starting,
      });
    });

    await this.discardOnFailure(id, async () => {
      await this.lifecycle.created(id);
      await configureBeforeDelivery?.(id);
      await this.createBifrostResources(id, tenantId);
      await this.createGatewayKey(id, id, tenantId);
    });
    try {
      await this.deliveryService.deliverAtCreate(id, { builderSubjectAgentId });
    } catch (err) {
      await this.discardHalfCreatedProject(id);
      throw new InternalServerErrorException(`Could not deliver the agent's files: ${(err as Error).message}`);
    }
    await this.lifecycle.delivered(id);
    this.spawnStartupWorker(id);

    return this.findOne(id, tenantId);
  }

  async duplicate(
    sourceId: string,
    tenantId: string,
    dto: DuplicateProjectDto | undefined,
    createdBy: string | null
  ): Promise<ProjectResponse> {
    const [source] = await db
      .select({ kind: projects.kind, ownerOnlyUserId: projects.ownerOnlyUserId })
      .from(projects)
      .where(and(eq(projects.id, sourceId), eq(projects.tenantId, tenantId)));
    if (source?.kind) {
      throw new BadRequestException({
        code: 'not_duplicable',
        message: isChatKind(source.kind)
          ? 'A Builder chat belongs to its skill or agent and cannot be duplicated'
          : 'A test Project belongs to its Builder chat and cannot be duplicated',
      });
    }
    const ownerOnlyUserId = source?.ownerOnlyUserId ? (createdBy ?? source.ownerOnlyUserId) : null;
    return this.duplicateOne(sourceId, tenantId, dto, createdBy, ownerOnlyUserId);
  }

  private async duplicateOne(
    sourceId: string,
    tenantId: string,
    dto: DuplicateProjectDto | undefined,
    createdBy: string | null,
    ownerOnlyUserId: string | null
  ): Promise<ProjectResponse> {
    const source = await this.findOne(sourceId, tenantId);
    if (createdBy) await this.lifecycle.creating({ tenantId, userId: createdBy }, source.agentId);
    const sourceAuth = await this.projectEnvironmentService.findById(source.id);
    const parentProjectId = source.createdByProjectId;
    await this.assertNoActiveGitOperation(source.id);

    const id = crypto.randomUUID();
    const duplicateJobId = crypto.randomUUID();
    const directory = `projects/${id}`;
    const platformVersion = this.configService.get<string>('platformVersion', '0.1.0');
    const title = dto?.title ?? (source.title ? `${source.title} (copy)` : null);
    const defaultEnvironment = await this.environmentService.ensureDefaultForTenant(tenantId);
    const [sourceApp] = await db.select().from(projectApps).where(eq(projectApps.projectEnvironmentId, source.id));
    const sourceSchedules = await db
      .select()
      .from(projectSchedules)
      .where(eq(projectSchedules.projectEnvironmentId, source.id));

    await db.transaction(async (tx) => {
      await lockProjectGit(tx, source.id);
      await this.assertNoActiveGitOperation(source.id, tx);
      await assertRoomForProject(tx, tenantId);

      await tx.insert(projects).values({
        id,
        tenantId,
        workspaceId: source.workspaceId,
        agentId: source.agentId,
        kind: source.kind,
        title,
        description: source.description,
        createdBy,
        createdByProjectId: parentProjectId,
        ownerOnlyUserId,
      });

      await tx.insert(projectSettings).values({
        projectId: id,
        timeoutIdle: source.timeoutIdle,
        appTimeoutIdle: source.appTimeoutIdle,
        ...inactivityCleanupOf(source),
        timezone: source.timezone,
        requestLogMode: source.requestLogMode,
        requestLogBodyLimit: source.requestLogBodyLimit,
      });
      await copyProjectSwitches(tx, source.id, id);

      await tx.insert(projectPodSettings).values({
        projectId: id,
        presetId: source.presetId,
        cpuMillicores: source.cpuMillicores,
        memoryRequestMib: source.memoryRequestMib,
        memoryLimitMib: source.memoryLimitMib,
        ...PREVIOUS_RELEASE_READS_NUMBERS,
      });

      const [copy] = await tx
        .insert(projectEnvironments)
        .values({
          id,
          projectId: id,
          environmentId: defaultEnvironment.id,
          isDefault: true,
          directory,
          platformVersion,
          status: ProjectStatus.Starting,
          authMode: sourceAuth.authMode,
          signInProviderId: sourceAuth.signInProviderId,
        })
        .returning({ shortId: projectEnvironments.shortId, authMode: projectEnvironments.authMode });

      if (sourceApp) {
        await tx.insert(projectApps).values({
          projectEnvironmentId: id,
          projectId: id,
          name: sourceApp.name,
          description: sourceApp.description,
          slug: appSlugOfNewApp(sourceApp, { ...copy, environmentSlug: defaultEnvironment.slug }),
        });
      }

      if (sourceSchedules.length > 0) {
        await tx.insert(projectSchedules).values(
          sourceSchedules.map((schedule) => ({
            id: crypto.randomUUID(),
            projectId: id,
            projectEnvironmentId: id,
            tenantId,
            name: schedule.name,
            kind: schedule.kind,
            cronPattern: schedule.cronPattern,
            runAt: schedule.runAt,
            doneAt: schedule.doneAt,
            timeZone: schedule.timeZone,
            targetPath: schedule.targetPath,
            method: schedule.method,
            body: schedule.body,
            headers: schedule.headers,
            prompt: schedule.prompt,
            session: schedule.session,
            sessionId: schedule.sessionId,
            isActive: false,
          }))
        );
      }

      await tx.insert(projectDuplicateJobs).values({
        id: duplicateJobId,
        sourceProjectId: source.id,
        targetProjectId: id,
        tenantId,
        status: ProjectDuplicateStatus.Queued,
      });
    });

    await this.discardOnFailure(id, async () => {
      await this.createBifrostResources(id, tenantId);
      await this.createGatewayKey(id, id, tenantId);
      await this.inheritAuth(source, await this.projectEnvironmentService.findById(id));
      await this.enqueueDuplicateJob({
        duplicateJobId,
        sourceProjectId: source.id,
        targetProjectId: id,
      });
    });
    await this.projectEventsService.publish(id);

    return this.findOne(id, tenantId);
  }

  async createImportedProject(params: {
    tenantId: string;
    workspaceId: string | null;
    folderId: string | null;
    title: string | null;
    timezone: string;
    agentId: string;
    importedAgent: string | null;
    description: string | null;
    settings: ExportManifestSettings | null;
    resources: ExportManifestResources | null;
    appDetails: ExportManifestAppDetails | null;
    schedules: ExportManifestSchedule[];
    createdBy: string | null;
    ownerOnlyUserId?: string | null;
  }): Promise<ProjectResponse> {
    const {
      tenantId,
      workspaceId,
      folderId,
      title,
      timezone,
      agentId,
      importedAgent,
      description,
      settings,
      resources,
      appDetails,
      schedules,
      createdBy,
      ownerOnlyUserId,
    } = params;
    if (createdBy) await this.lifecycle.creating({ tenantId, userId: createdBy }, agentId);
    const id = crypto.randomUUID();
    const directory = `projects/${id}`;
    const platformVersion = this.configService.get<string>('platformVersion', '0.1.0');
    const timeouts = await this.defaultsService.getTenantTimeouts(tenantId);
    const inactivityCleanup = await inactivityCleanupForNewProject(
      agentId,
      tenantId,
      tenantInactivityCleanup(timeouts)
    );
    const defaultEnvironment = await this.environmentService.ensureDefaultForTenant(tenantId);
    const tz = timezone || 'UTC';
    const podResources = await this.resolveImportedResources(resources, agentId, tenantId);

    await db.transaction(async (tx) => {
      await assertRoomForProject(tx, tenantId);
      await tx.insert(projects).values({
        id,
        tenantId,
        workspaceId,
        folderId,
        agentId,
        importedAgent,
        title,
        description,
        createdBy,
        ownerOnlyUserId,
      });

      await tx.insert(projectSettings).values({
        projectId: id,
        timeoutIdle: settings?.timeoutIdle ?? timeouts.defaultTimeoutIdle,
        appTimeoutIdle: settings?.appTimeoutIdle ?? timeouts.defaultAppTimeoutIdle,
        ...inactivityCleanup,
        timezone: tz,
        ...(settings
          ? { requestLogMode: settings.requestLogMode, requestLogBodyLimit: settings.requestLogBodyLimit }
          : {}),
      });

      await tx.insert(projectPodSettings).values({ projectId: id, ...storedLegacyPodSettings(podResources) });

      const [copy] = await tx
        .insert(projectEnvironments)
        .values({
          id,
          projectId: id,
          environmentId: defaultEnvironment.id,
          isDefault: true,
          directory,
          platformVersion,
          status: ProjectStatus.Starting,
          authMode: 'public',
        })
        .returning({ shortId: projectEnvironments.shortId, authMode: projectEnvironments.authMode });

      if (appDetails) {
        const exportedAppSlug = typeof appDetails.appSlug === 'string' ? appDetails.appSlug : null;
        await tx.insert(projectApps).values({
          projectEnvironmentId: id,
          projectId: id,
          name: appDetails.name,
          description: appDetails.description,
          slug: appSlugOfNewApp(
            { slug: exportedAppSlug, name: appDetails.name },
            { ...copy, environmentSlug: defaultEnvironment.slug }
          ),
        });
      }

      if (schedules.length > 0) {
        await tx.insert(projectSchedules).values(
          schedules.map((schedule) => ({
            id: crypto.randomUUID(),
            projectId: id,
            projectEnvironmentId: id,
            tenantId,
            name: schedule.name,
            kind: schedule.kind ?? 'app',
            cronPattern: schedule.cronPattern,
            runAt: schedule.runAt ? new Date(schedule.runAt) : null,
            doneAt: schedule.doneAt ? new Date(schedule.doneAt) : null,
            timeZone: tz,
            targetPath: schedule.targetPath,
            method: schedule.method,
            body: schedule.body,
            headers: schedule.headers,
            prompt: schedule.prompt ?? null,
            session: schedule.session ?? null,
            sessionId: schedule.sessionId ?? null,
            isActive: false,
          }))
        );
      }
    });

    await this.discardOnFailure(id, async () => {
      await this.createBifrostResources(id, tenantId);
      await this.createGatewayKey(id, id, tenantId);
    });

    return this.findOne(id, tenantId);
  }

  private async resolveImportedResources(
    resources: ExportManifestResources | null,
    agentId: string,
    tenantId: string
  ): Promise<PodSettings> {
    return (
      podSettingsFromBundle(resources, await readPresetCatalog(tenantId)) ?? readAgentPodSettings(agentId, tenantId)
    );
  }

  async getSchedulesForExport(projectEnvironmentId: string): Promise<ExportManifestSchedule[]> {
    const rows = await db
      .select()
      .from(projectSchedules)
      .where(eq(projectSchedules.projectEnvironmentId, projectEnvironmentId));

    return rows.map((row) => ({
      name: row.name,
      kind: row.kind,
      cronPattern: row.cronPattern,
      runAt: row.runAt?.toISOString() ?? null,
      doneAt: row.doneAt?.toISOString() ?? null,
      timeZone: row.timeZone,
      targetPath: row.targetPath,
      method: row.method,
      body: (row.body ?? null) as JsonValue,
      headers: (row.headers ?? null) as Record<string, string> | null,
      prompt: row.prompt,
      session: row.session,
      sessionId: row.sessionId,
    }));
  }

  async ensureEnvironmentById(envId: string, activity: ProjectActivityKind): Promise<EnsureEnvironmentResult> {
    const env = await this.projectEnvironmentService.findByIdOrNull(envId);
    if (!env) throw new NotFoundException(`Project environment ${envId} not found`);
    return this.ensureEnvironment(env, activity);
  }

  async findAll(tenantId: string): Promise<ProjectResponse[]> {
    return this.selectProjects(tenantId);
  }

  async findAllForUser(viewer: VisibilityViewer): Promise<ProjectResponse[]> {
    const visible = visibleProjectsFilter(viewer);

    const rows = (await db
      .select(projectSelectFields)
      .from(projects)
      .innerJoin(projectEnvironments, eq(projectEnvironments.id, projects.id))
      .innerJoin(projectSettings, eq(projectSettings.projectId, projects.id))
      .innerJoin(projectPodSettings, eq(projectPodSettings.projectId, projects.id))
      .leftJoin(projectApps, eq(projectApps.projectEnvironmentId, projects.id))
      .leftJoin(workspaceMembers, visible.workspaceMemberJoin)
      .where(visible.where)
      .orderBy(...projectOrderBy())) as ProjectResponse[];

    const access = await this.projectAccess.sidebarAccessOf(
      viewer,
      rows.map((row) => row.id)
    );
    for (const row of rows) {
      row.agentStatus = this.agentStatusService.statusOf(row.id);
      row.waitingForInput = this.agentStatusService.waitingForInput(row.id);
      row.access = access.get(row.id) ?? 'unknown';
    }
    return rows;
  }

  /** Every Project this user may watch: the ordinary visible set plus the hidden ones they created. */
  async findVisibleProjectIds(viewer: VisibilityViewer): Promise<string[]> {
    const accessible = accessibleProjectsFilter(viewer);

    const rows = await db
      .select({ id: projects.id })
      .from(projects)
      .leftJoin(workspaceMembers, accessible.workspaceMemberJoin)
      .where(accessible.where);
    return rows.map((row) => row.id);
  }

  async findAllPublic(tenantId: string): Promise<ProjectResponse[]> {
    return this.selectProjects(tenantId, isNull(projects.workspaceId));
  }

  async findAllInWorkspace(tenantId: string, workspaceId: string): Promise<ProjectResponse[]> {
    return this.selectProjects(tenantId, eq(projects.workspaceId, workspaceId));
  }

  private selectProjects(tenantId: string, scope?: SQL): Promise<ProjectResponse[]> {
    return db
      .select(projectSelectFields)
      .from(projects)
      .innerJoin(projectEnvironments, eq(projectEnvironments.id, projects.id))
      .innerJoin(projectSettings, eq(projectSettings.projectId, projects.id))
      .innerJoin(projectPodSettings, eq(projectPodSettings.projectId, projects.id))
      .leftJoin(projectApps, eq(projectApps.projectEnvironmentId, projects.id))
      .where(and(eq(projects.tenantId, tenantId), isNull(projects.kind), scope))
      .orderBy(...projectOrderBy()) as Promise<ProjectResponse[]>;
  }

  async findOne(id: string, tenantId: string): Promise<ProjectResponse> {
    const [project] = (await db
      .select(projectSelectFields)
      .from(projects)
      .innerJoin(projectEnvironments, eq(projectEnvironments.id, projects.id))
      .innerJoin(projectSettings, eq(projectSettings.projectId, projects.id))
      .innerJoin(projectPodSettings, eq(projectPodSettings.projectId, projects.id))
      .leftJoin(projectApps, eq(projectApps.projectEnvironmentId, projects.id))
      .where(and(eq(projects.id, id), eq(projects.tenantId, tenantId)))) as ProjectResponse[];
    if (!project) throw new NotFoundException(`Project ${id} not found`);
    return project;
  }

  async findOneUnlessHidden(id: string, viewer: VisibilityViewer): Promise<ProjectResponse> {
    const project = await this.findOne(id, viewer.tenantId);
    if (project.kind !== null && !(await isHiddenProjectReachable(viewer, id))) {
      throw new NotFoundException(`Project ${id} not found`);
    }
    return project;
  }

  async findOneForUser(projectId: string, viewer: VisibilityViewer): Promise<ProjectResponse> {
    const project = await this.findOneVisibleToUser(projectId, viewer);
    await this.projectAccess.assertCanOpen(viewer, project.id);
    return project;
  }

  async findOneDeletableByUser(projectId: string, viewer: VisibilityViewer): Promise<ProjectResponse> {
    const project = await this.findOneVisibleToUser(projectId, viewer);
    await this.projectAccess.assertCanDelete({ tenantId: viewer.tenantId, userId: viewer.userId }, project.id);
    return project;
  }

  async assertMovableBy(viewer: ProjectViewer, projectId: string): Promise<void> {
    await this.projectAccess.assertCanMove(viewer, projectId);
  }

  async findOneVisibleToUser(projectId: string, viewer: VisibilityViewer): Promise<ProjectResponse> {
    const project = await this.findOneUnlessHidden(projectId, viewer);
    await this.assertProjectVisibleToUser(project, viewer);
    return project;
  }

  private async assertProjectVisibleToUser(
    { id: projectId, workspaceId, kind, createdBy }: ProjectVisibilityFacts,
    { userId, publicLimitedToOwnProjects }: VisibilityViewer
  ): Promise<void> {
    if (!workspaceId) {
      if (kind === null && publicLimitedToOwnProjects && createdBy !== userId) {
        throw new NotFoundException(`Project ${projectId} not found`);
      }
      return;
    }

    const [ws] = await db
      .select({
        type: workspaces.type,
        ownerId: workspaces.ownerId,
        privateWorkspaceEnabled: tenantSettings.privateWorkspaceEnabled,
      })
      .from(workspaces)
      .leftJoin(tenantSettings, eq(tenantSettings.tenantId, workspaces.tenantId))
      .where(eq(workspaces.id, workspaceId));

    if (!ws) return;

    if (ws.type === 'private') {
      const privateWorkspacesEnabled = ws.privateWorkspaceEnabled ?? true;
      if (ws.ownerId !== userId || !privateWorkspacesEnabled) {
        throw new NotFoundException(`Project ${projectId} not found`);
      }
      return;
    }

    const [member] = await db
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
    if (!member) {
      throw new NotFoundException(`Project ${projectId} not found`);
    }
  }

  async getState(projectId: string, viewer: VisibilityViewer): Promise<ProjectState> {
    const { tenantId } = viewer;

    const [row] = await db
      .select({
        id: projects.id,
        status: projectEnvironments.status,
        disabled: projects.disabled,
        workspaceId: projects.workspaceId,
        title: projects.title,
        kind: projects.kind,
        createdBy: projects.createdBy,
      })
      .from(projects)
      .innerJoin(projectEnvironments, eq(projectEnvironments.id, projects.id))
      .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)));

    if (!row) throw new NotFoundException(`Project ${projectId} not found`);
    if (row.kind !== null && !(await isHiddenProjectReachable(viewer, projectId))) {
      throw new NotFoundException(`Project ${projectId} not found`);
    }

    await this.assertProjectVisibleToUser(row, viewer);
    await this.projectAccess.assertCanOpen(viewer, row.id);

    const status = row.disabled ? ProjectStatus.Disabled : (row.status as ProjectStatus);
    const app = status === ProjectStatus.Active ? await this.appService.get(row.id) : null;
    return {
      id: row.id,
      status,
      workspaceId: row.workspaceId,
      title: row.title,
      app,
    };
  }

  async findOneById(id: string): Promise<ProjectResponse> {
    const [project] = (await db
      .select(projectSelectFields)
      .from(projects)
      .innerJoin(projectEnvironments, eq(projectEnvironments.id, projects.id))
      .innerJoin(projectSettings, eq(projectSettings.projectId, projects.id))
      .innerJoin(projectPodSettings, eq(projectPodSettings.projectId, projects.id))
      .leftJoin(projectApps, eq(projectApps.projectEnvironmentId, projects.id))
      .where(eq(projects.id, id))) as ProjectResponse[];

    if (!project) throw new NotFoundException(`Project ${id} not found`);
    return project;
  }

  async listEnvironments(projectId: string, tenantId: string): Promise<ProjectEnvironmentSummary[]> {
    await this.findOne(projectId, tenantId);
    const envs = await this.projectEnvironmentService.listByProjectId(projectId);
    const appRows = await db
      .select({
        projectEnvironmentId: projectApps.projectEnvironmentId,
        name: projectApps.name,
        description: projectApps.description,
      })
      .from(projectApps)
      .where(eq(projectApps.projectId, projectId));
    const appByEnv = new Map(appRows.map((row) => [row.projectEnvironmentId, row]));

    return envs
      .toSorted((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.createdAt.getTime() - b.createdAt.getTime())
      .map((env) => {
        const app = appByEnv.get(env.id);
        return {
          id: env.id,
          projectId: env.projectId,
          environmentId: env.environmentId,
          name: environmentDisplayName(env),
          slug: env.environmentSlug,
          isDefault: env.isDefault,
          status: env.disabled ? ProjectStatus.Disabled : env.status,
          authMode: env.authMode,
          deployedCommitSha: env.deployedCommitSha,
          lastActiveAt: env.lastActiveAt,
          hasApp: !!app,
          appName: app?.name ?? null,
          appDescription: app?.description ?? null,
          publicUrl: this.publicUrls.publicUrlOnceLive(env),
          defaultAddress: this.publicUrls.defaultAddressOnceLive(env),
          appSlug: env.appSlug,
          suggestedAppSlug: app && offersAReadableAddress(env) ? toAppSlug(app.name, env) : null,
          shortId: env.shortId,
          sessionId: env.sessionId,
        };
      });
  }

  async update(id: string, dto: UpdateProjectDto, tenantId: string): Promise<ProjectResponse> {
    const project = await this.findOne(id, tenantId);
    const now = new Date();
    const projectUpdates: Partial<typeof projects.$inferInsert> = {};
    const settingsUpdates: Partial<typeof projectSettings.$inferInsert> = {};

    if (dto.title !== undefined) projectUpdates.title = dto.title;
    if (dto.description !== undefined) projectUpdates.description = dto.description;
    if (dto.timeoutIdle !== undefined)
      settingsUpdates.timeoutIdle = assertIdleTimeoutMs(dto.timeoutIdle, 'timeoutIdle');
    if (dto.appTimeoutIdle !== undefined)
      settingsUpdates.appTimeoutIdle = assertIdleTimeoutMs(dto.appTimeoutIdle, 'appTimeoutIdle');
    if (dto.timezone !== undefined) settingsUpdates.timezone = dto.timezone;
    const touchesCleanup = INACTIVITY_CLEANUP_STEPS.some((step) => dto[step.field] !== undefined);

    await db.transaction(async (tx) => {
      if (touchesCleanup) {
        const [current] = await tx
          .select(inactivityCleanupColumns(projectSettings))
          .from(projectSettings)
          .where(eq(projectSettings.projectId, project.id))
          .for('update');
        const inactivityCleanup = patchedInactivityCleanup(current ?? NO_INACTIVITY_CLEANUP, dto);
        if (inactivityCleanup) Object.assign(settingsUpdates, inactivityCleanup);
      }

      if (Object.keys(projectUpdates).length > 0) {
        await tx
          .update(projects)
          .set({ ...projectUpdates, updatedAt: now })
          .where(eq(projects.id, project.id));
      }

      if (Object.keys(settingsUpdates).length > 0) {
        await tx.update(projectSettings).set(settingsUpdates).where(eq(projectSettings.projectId, project.id));
      }
    });

    if (dto.timeoutIdle !== undefined) {
      await this.timeoutService.touch(id).catch((err) => {
        this.logger.warn(`Failed to refresh agent timeout for project ${id}: ${(err as Error).message}`);
      });
    }
    if (dto.appTimeoutIdle !== undefined) {
      await this.timeoutService.touchApp(id).catch((err) => {
        this.logger.warn(`Failed to refresh app timeout for project ${id}: ${(err as Error).message}`);
      });
    }

    return this.findOne(id, tenantId);
  }

  async nameAfterPrimarySession(envId: string, sessionId: string, title: string): Promise<void> {
    const [named] = await db
      .update(projects)
      .set({ title, updatedAt: new Date() })
      .from(projectEnvironments)
      .where(
        and(
          eq(projectEnvironments.id, envId),
          eq(projectEnvironments.sessionId, sessionId),
          eq(projects.id, projectEnvironments.projectId),
          isNull(projects.title)
        )
      )
      .returning({ id: projects.id });
    if (named) await this.projectEventsService.publish(named.id);
  }

  async getPodClassCatalog(tenantId: string): Promise<PodClassCatalog> {
    return podClassCatalog(await readPresetCatalog(tenantId));
  }

  async updatePodClass(id: string, dto: UpdateProjectPodClassDto, tenantId: string): Promise<ProjectResponse> {
    const project = await this.findOne(id, tenantId);
    await db
      .update(projectPodSettings)
      .set(storedLegacyPodSettings(podSettingsFromRequest(dto, await readPresetCatalog(tenantId))))
      .where(eq(projectPodSettings.projectId, project.id));

    return this.findOne(id, tenantId);
  }

  private async podResourcesForProject(projectId: string): Promise<K8sResourceRequirements> {
    const [row] = await db
      .select(podSettingsColumns(projectPodSettings))
      .from(projectPodSettings)
      .where(eq(projectPodSettings.projectId, projectId));
    return toK8sResources(row ?? defaultPodSettings(await readPresetCatalog(null)));
  }

  async getLogging(id: string, tenantId: string): Promise<ProjectLoggingResponse> {
    const project = await this.findOne(id, tenantId);
    return { mode: project.requestLogMode, bodyLimit: project.requestLogBodyLimit };
  }

  async updateLogging(id: string, dto: UpdateProjectLoggingDto, tenantId: string): Promise<ProjectLoggingResponse> {
    const project = await this.findOne(id, tenantId);

    if (!Object.values(RequestLogMode).includes(dto.mode)) {
      throw new BadRequestException(`Unknown request log mode: ${dto.mode}`);
    }

    const settingsUpdates: Partial<typeof projectSettings.$inferInsert> = {
      requestLogMode: dto.mode,
    };

    if (dto.bodyLimit !== undefined) {
      if (!Number.isFinite(dto.bodyLimit) || dto.bodyLimit < 0) {
        throw new BadRequestException('bodyLimit must be a non-negative byte value');
      }
      settingsUpdates.requestLogBodyLimit = Math.min(Math.round(dto.bodyLimit), REQUEST_LOG_BODY_LIMIT_MAX);
    }

    await db.update(projectSettings).set(settingsUpdates).where(eq(projectSettings.projectId, project.id));

    return this.getLogging(id, tenantId);
  }

  private async resolveProjectEnvironment(
    projectId: string,
    environmentId: string,
    tenantId: string
  ): Promise<ProjectEnvironmentContext> {
    await this.findOne(projectId, tenantId);
    const env = await this.projectEnvironmentService.findById(environmentId);
    if (env.projectId !== projectId) {
      throw new NotFoundException(`Environment ${environmentId} not found`);
    }
    return env;
  }

  async getAuth(projectId: string, environmentId: string, tenantId: string): Promise<ProjectAuthResponse> {
    const env = await this.resolveProjectEnvironment(projectId, environmentId, tenantId);
    const callbackUrls = appSignInCallbackUrls(env, this.configService.getOrThrow<string>('appsHostname'));
    if (env.authMode === 'public') return { mode: 'public', callbackUrls };
    const { config, bypassAuthPaths } = await this.projectAuthService.getConfig(env.id);
    if (env.authMode === 'app_users') return { mode: 'app_users', bypassAuthPaths, callbackUrls: [] };
    if (env.authMode === 'provider') {
      return {
        mode: 'provider',
        signInProviderId: env.signInProviderId ?? undefined,
        config: { forwardAccessToken: config?.forwardAccessToken },
        bypassAuthPaths,
        callbackUrls: [],
      };
    }
    return { mode: 'manual', config, bypassAuthPaths, callbackUrls };
  }

  async updateAuth(
    projectId: string,
    environmentId: string,
    dto: UpdateProjectAuthDto,
    tenantId: string
  ): Promise<ProjectAuthResponse> {
    const env = await this.resolveProjectEnvironment(projectId, environmentId, tenantId);
    if (!SELECTABLE_AUTH_MODES.includes(dto.mode)) {
      throw new BadRequestException(`Unknown or unavailable auth mode: ${String(dto.mode)}`);
    }
    if (dto.mode === 'provider' && !dto.signInProviderId) {
      throw new BadRequestException('signInProviderId is required for the provider mode');
    }
    const provider =
      dto.mode === 'provider' && dto.signInProviderId
        ? await findTenantSignInProvider(tenantId, dto.signInProviderId)
        : null;

    await withEnvironmentAuthLock(env.id, async (tx, current) => {
      if (dto.mode === 'manual' && current?.authMode !== 'manual' && !dto.config?.clientSecret?.trim()) {
        throw new BadRequestException('clientSecret is required when switching to manual auth');
      }
      if (dto.mode === 'manual') {
        await this.projectAuthService.apply(env, dto.config ?? {}, dto.bypassAuthPaths);
      } else if (dto.mode === 'app_users') {
        await this.projectAuthService.applyAppUsers(env, dto.bypassAuthPaths);
      } else if (provider) {
        await this.projectAuthService.applyProvider(
          env,
          connectionOf(this.sealer, provider),
          dto.config?.forwardAccessToken,
          dto.bypassAuthPaths
        );
      } else {
        await this.projectAuthService.remove(env.id);
      }
      await this.customDomainCluster.followAppAuth({ id: env.id, authMode: dto.mode });
      await tx
        .update(projectEnvironments)
        .set({ authMode: dto.mode, signInProviderId: provider?.id ?? null, updatedAt: new Date() })
        .where(eq(projectEnvironments.id, env.id));
    });

    return this.getAuth(projectId, env.id, tenantId);
  }

  async inheritAuth(from: { id: string }, to: AppAuthRouteTarget): Promise<void> {
    const authMode = await withEnvironmentAuthLock(from.id, async (tx, source) => {
      if (!source) throw new NotFoundException(`Environment ${from.id} not found`);
      let signInProviderId: string | null = null;
      if (source.authMode === 'public') await this.projectAuthService.remove(to.id);
      else if (source.authMode === 'app_users') await this.projectAuthService.inheritAppUsers(from.id, to);
      else signInProviderId = await this.projectAuthService.inheritAuth(from.id, to);
      const seeded = signInProviderId ? 'provider' : source.authMode === 'provider' ? 'manual' : source.authMode;
      await tx
        .update(projectEnvironments)
        .set({ authMode: seeded, signInProviderId, updatedAt: new Date() })
        .where(eq(projectEnvironments.id, to.id));
      return seeded;
    });
    await this.customDomainCluster.followAppAuth({ id: to.id, authMode });
  }

  /** A Builder chat's test Projects go with it (ADR-0063); a pod's ordinary Projects outlive their creator (ADR-0062). */
  async remove(id: string, tenantId: string): Promise<void> {
    await this.findOne(id, tenantId);
    await db.update(projects).set({ deleting: true, updatedAt: new Date() }).where(eq(projects.id, id));
    await this.removeClaimed(id, tenantId);
  }

  async removeIfStill(id: string, tenantId: string, condition: SQL): Promise<boolean> {
    const claimed = await db
      .update(projects)
      .set({ disabled: true, deleting: true, updatedAt: new Date() })
      .where(and(eq(projects.id, id), eq(projects.tenantId, tenantId), condition))
      .returning({ id: projects.id });
    if (claimed.length === 0) return false;
    await this.removeClaimed(id, tenantId);
    return true;
  }

  private async removeClaimed(id: string, tenantId: string): Promise<void> {
    for (const child of await this.testProjectsCreatedBy(id, tenantId)) {
      await this.remove(child.id, tenantId);
    }
    const envs = await this.projectEnvironmentService.listByProjectId(id);
    for (const env of envs) await this.customDomainCluster.removeEnvironment(env.id);
    for (const env of envs) await this.lifecycle.environmentRemoving(env.id);

    await db
      .update(projectEnvironments)
      .set({ status: ProjectStatus.Suspended, updatedAt: new Date() })
      .where(eq(projectEnvironments.projectId, id));

    await Promise.allSettled([
      ...envs.map((env) => this.safeDeletePod(this.podService.assignedPodName(env.id), `removing project ${id}`)),
      ...envs.map((env) =>
        this.projectAuthService.remove(env.id).catch((err) => {
          this.logger.warn(`Failed to remove auth middleware for environment ${env.id}: ${(err as Error).message}`);
        })
      ),
      this.bifrostService.isEnabled()
        ? this.bifrostService.revokeProjectKeys(id).catch((err) => {
            this.logger.warn(`Failed to revoke Bifrost keys for project ${id}: ${(err as Error).message}`);
          })
        : Promise.resolve(),
      this.gatewayKeyService.revokeKeys(id).catch((err) => {
        this.logger.warn(`Failed to revoke gateway keys for project ${id}: ${(err as Error).message}`);
      }),
      this.scheduleService.removeAllForProject(id).catch((err) => {
        this.logger.warn(`Failed to remove schedules for project ${id}: ${(err as Error).message}`);
      }),
      ...envs.map((env) => this.timeoutService.clear(env.id)),
    ]);

    envs.forEach((env) => {
      this.appReadiness.clear(env.id);
      this.agentStatusService.clear(id, env.id);
    });

    for (const env of envs) {
      await this.customDomainCluster.removeEnvironment(env.id, (tx) => this.projectEnvironmentService.delete(env, tx));
      await this.removePublishBackup(env.id);
    }

    await db.transaction(async (tx) => {
      await this.lifecycle.removing(tx, id);
      await tx.delete(projects).where(eq(projects.id, id));
    });
  }

  private testProjectsCreatedBy(projectId: string, tenantId: string): Promise<{ id: string; title: string | null }[]> {
    return db
      .select({ id: projects.id, title: projects.title })
      .from(projects)
      .where(
        and(
          eq(projects.tenantId, tenantId),
          eq(projects.createdByProjectId, projectId),
          eq(projects.kind, TEST_PROJECT_KIND)
        )
      )
      .orderBy(desc(projects.createdAt));
  }

  async disable(id: string, tenantId: string): Promise<ProjectResponse> {
    const project = await this.findOne(id, tenantId);
    if (project.disabled) {
      throw new BadRequestException('Project is already disabled');
    }
    await this.disableWhere(id, tenantId);
    return this.findOne(id, tenantId);
  }

  disableIfStill(id: string, tenantId: string, condition: SQL): Promise<boolean> {
    return this.disableWhere(id, tenantId, condition);
  }

  private async disableWhere(id: string, tenantId: string, condition?: SQL): Promise<boolean> {
    const envs = await this.projectEnvironmentService.listByProjectId(id);

    const claimed = await db.transaction(async (tx) => {
      const rows = await tx
        .update(projects)
        .set({ disabled: true, updatedAt: new Date() })
        .where(and(eq(projects.id, id), eq(projects.tenantId, tenantId), eq(projects.disabled, false), condition))
        .returning({ id: projects.id });
      if (rows.length === 0) return false;
      await tx
        .update(projectEnvironments)
        .set({ status: ProjectStatus.Suspended, updatedAt: new Date() })
        .where(
          and(
            eq(projectEnvironments.projectId, id),
            inArray(projectEnvironments.status, [ProjectStatus.Active, ProjectStatus.Starting])
          )
        );
      return true;
    });
    if (!claimed) return false;

    await Promise.allSettled([
      ...envs.map((env) => this.safeDeletePod(this.podService.assignedPodName(env.id), `disabling project ${id}`)),
      ...envs.map((env) => this.timeoutService.clear(env.id)),
    ]);

    envs.forEach((env) => {
      this.appReadiness.markDown(env.id);
      this.agentStatusService.clear(id, env.id);
    });

    await this.lifecycle.disabled(id);
    await this.projectEventsService.publish(id);
    return true;
  }

  async enable(id: string, tenantId: string): Promise<ProjectResponse> {
    const project = await this.findOne(id, tenantId);
    if (!project.disabled) {
      throw new BadRequestException('Project is not disabled');
    }

    const envs = await this.projectEnvironmentService.listByProjectId(id);

    await db.transaction(async (tx) => {
      await assertRoomForProject(tx, tenantId, project.kind);
      const enabled = await tx
        .update(projects)
        .set({ disabled: false, updatedAt: new Date() })
        .where(and(eq(projects.id, id), eq(projects.disabled, true), eq(projects.deleting, false)))
        .returning({ id: projects.id });
      if (enabled.length === 0) throw new ConflictException('Project is being deleted');
    });
    const enabledAt = new Date();
    await Promise.all(
      envs.map((env) =>
        this.projectEnvironmentService.patch(env.id, { status: ProjectStatus.Starting, lastActiveAt: enabledAt })
      )
    );

    envs.forEach((env) => this.spawnStartupWorker(env.id));
    await this.lifecycle.enabled(id);
    await this.projectEventsService.publish(id);
    return this.findOne(id, tenantId);
  }

  async restart(id: string, tenantId: string, environmentId?: string): Promise<ProjectResponse> {
    const project = await this.findOne(id, tenantId);
    if (project.disabled) {
      throw new BadRequestException('Disabled project cannot be restarted');
    }

    const env = await this.projectEnvironmentService.findById(environmentId ?? id);
    if (env.projectId !== id) {
      throw new NotFoundException(`Environment ${environmentId ?? id} not found`);
    }

    await this.requestEnvironmentStartup(env, { deleteExistingPod: true });
    return this.findOne(id, tenantId);
  }

  async rotateGatewayKey(id: string, tenantId: string, environmentId: string): Promise<void> {
    const project = await this.findOne(id, tenantId);
    const env = await this.projectEnvironmentService.findById(environmentId);
    if (env.projectId !== id) {
      throw new NotFoundException(`Environment ${environmentId} not found`);
    }

    const { revoked } = await this.gatewayKeyService.rotate(id, env.id, tenantId);
    await this.lifecycle.gatewayKeysRevoked(id, revoked);
    if (!project.disabled && env.status !== ProjectStatus.Suspended) {
      await this.requestEnvironmentStartup(env, { deleteExistingPod: true });
    }
  }

  /** Update (Test Project): overlay Development's Template and commit it, leaving the pod and the chat running. */
  async updateTestProject(id: string): Promise<void> {
    const env = await this.projectEnvironmentService.findById(id);
    const written = await this.deliveryService.overlayTemplate(env.id);
    await this.lifecycle.updated(env.id);
    const workspace = this.workspacePath(env.directory);
    if (written.length === 0 || !(await isGitWorkspace(workspace))) return;
    await db.transaction(async (tx) => {
      await lockProjectGit(tx, id);
      await this.gitService.commitPaths(workspace, written, TEMPLATE_UPDATE_COMMIT_MESSAGE);
    });
  }

  /** Reset (Test Project): the same Project laid again from scratch, with a new session and a fresh budget. */
  async resetTestProject(id: string): Promise<void> {
    const env = await this.projectEnvironmentService.findById(id);
    await this.lifecycle.resetting(env.id);
    this.agentStatusService.clear(env.projectId, env.id);
    this.appReadiness.markDown(env.id);
    await this.projectEnvironmentService.patch(env.id, { status: ProjectStatus.Suspended });
    await this.podService.deletePodAndWait(this.podService.assignedPodName(env.id));

    const workspace = this.workspacePath(env.directory);
    await rm(workspace, { recursive: true, force: true });
    await mkdir(workspace, { recursive: true });
    await this.deliveryService.redeliverIntoWipedWorkspace(env.id);
    await this.projectEnvironmentService.patch(env.id, { sessionId: null });
    await this.bifrostService.resetProjectSpend(env.projectId);
    await this.budgetChecks.checkAfterTestProjectReset(env.projectId);

    await this.requestEnvironmentStartup(await this.projectEnvironmentService.findById(env.id), {
      deleteExistingPod: false,
    });
  }

  private workspacePath(directory: string): string {
    return path.join(this.configService.getOrThrow<string>('storageMountPath'), directory);
  }

  async removeEnvironment(projectId: string, environmentId: string, tenantId: string): Promise<void> {
    await this.findOne(projectId, tenantId);
    const env = await this.projectEnvironmentService.findById(environmentId);
    if (env.projectId !== projectId) {
      throw new NotFoundException(`Environment ${environmentId} not found`);
    }
    if (env.isDefault) {
      throw new BadRequestException('The Development environment cannot be deleted');
    }
    await this.customDomainCluster.removeEnvironment(env.id);
    await this.lifecycle.environmentRemoving(env.id);

    await this.projectEnvironmentService.patch(env.id, { status: ProjectStatus.Suspended });

    await Promise.allSettled([
      this.safeDeletePod(this.podService.assignedPodName(env.id), `deleting environment ${env.id}`),
      this.projectAuthService.remove(env.id).catch((err) => {
        this.logger.warn(`Failed to remove auth middleware for environment ${env.id}: ${(err as Error).message}`);
      }),
      this.bifrostService.isEnabled()
        ? this.bifrostService.revokeEnvironmentKeys(env.id).catch((err) => {
            this.logger.warn(`Failed to revoke Bifrost keys for environment ${env.id}: ${(err as Error).message}`);
          })
        : Promise.resolve(),
      this.gatewayKeyService.revokeEnvironmentKeys(env.id).catch((err) => {
        this.logger.warn(`Failed to revoke gateway keys for environment ${env.id}: ${(err as Error).message}`);
      }),
      this.scheduleService.removeAllForEnvironment(env.id).catch((err) => {
        this.logger.warn(`Failed to remove schedules for environment ${env.id}: ${(err as Error).message}`);
      }),
      this.timeoutService.clear(env.id),
    ]);

    this.appReadiness.clear(env.id);
    this.agentStatusService.clear(projectId, env.id);

    await this.customDomainCluster.removeEnvironment(env.id, (tx) => this.projectEnvironmentService.delete(env, tx));
    await this.removePublishBackup(env.id);

    await this.projectEventsService.publish(projectId);
  }

  private async removePublishBackup(projectEnvironmentId: string): Promise<void> {
    await this.publishBackups.remove(projectEnvironmentId).catch((err) => {
      this.logger.warn(
        `Failed to remove the Publish backup of environment ${projectEnvironmentId}: ${(err as Error).message}`
      );
    });
  }

  async updateApp(
    id: string,
    tenantId: string,
    environmentId: string | undefined,
    body: UpdateAppDto
  ): Promise<ProjectResponse> {
    await this.findOne(id, tenantId);
    const targetEnv = await this.projectEnvironmentService.findById(environmentId ?? id);
    if (targetEnv.projectId !== id) {
      throw new NotFoundException(`Environment ${environmentId ?? id} not found`);
    }

    const [appRow] = await db
      .select({ name: projectApps.name, description: projectApps.description })
      .from(projectApps)
      .where(eq(projectApps.projectEnvironmentId, targetEnv.id));
    if (!appRow) {
      throw new BadRequestException(
        'APP_NOT_DETECTED: this environment has no detectable app yet. Make sure app/startup.sh serves on $APP_PORT and app/app.meta.json exists before editing app details.'
      );
    }

    const patch = validateUpdateAppDto(body, targetEnv);
    if (patch.appSlug !== undefined && targetEnv.servesAnExternalService) {
      throw new BadRequestException('A Project that serves an External Service has no Public URL to edit');
    }

    const changes: Partial<typeof projectApps.$inferInsert> = { updatedAt: new Date() };
    if ('name' in patch || 'description' in patch) {
      const name = patch.name ?? appRow.name;
      const description = 'description' in patch ? (patch.description ?? null) : appRow.description;
      if (!name) {
        throw new BadRequestException("'name' is required and cannot be empty");
      }
      await this.writeAppMetaFile(targetEnv.directory, { name, description });
      Object.assign(changes, { name, description });
    }
    if (patch.appSlug !== undefined) changes.slug = patch.appSlug;

    await db.update(projectApps).set(changes).where(eq(projectApps.projectEnvironmentId, targetEnv.id));

    await this.projectEventsService.publish(id);

    return this.findOne(id, tenantId);
  }

  private async writeAppMetaFile(
    projectDirectory: string,
    meta: { name: string; description: string | null }
  ): Promise<void> {
    const storageMountPath = this.configService.getOrThrow<string>('storageMountPath');
    const target = path.join(storageMountPath, projectDirectory, 'app', 'app.meta.json');
    const content: Record<string, JsonValue> = { name: meta.name };
    if (meta.description !== null) content.description = meta.description;
    await writeJsonAtomic(target, content);
  }

  async reassignPodById(id: string): Promise<void> {
    const env = await this.projectEnvironmentService.findById(id);
    await this.requestEnvironmentStartup(env, { deleteExistingPod: true });
  }

  async configureCopiedProject(id: string): Promise<void> {
    await this.lifecycle.copied(id);
  }

  async requestStartupForId(id: string): Promise<void> {
    const env = await this.projectEnvironmentService.findById(id);
    await this.requestEnvironmentStartup(env, { deleteExistingPod: false });
  }

  async beginPublishDeploy(envId: string): Promise<void> {
    const updated = await this.projectEnvironmentService.patch(envId, { status: ProjectStatus.Publishing }, [
      ProjectStatus.Active,
      ProjectStatus.Starting,
      ProjectStatus.Failed,
      ProjectStatus.Suspended,
      ProjectStatus.Publishing,
    ]);
    if (updated) {
      this.agentStatusService.clear(updated.projectId, envId);
      await this.projectEventsService.publish(updated.projectId).catch(() => undefined);
    }
  }

  async assertCanHoldForDataCopy(envId: string): Promise<ProjectEnvironmentContext> {
    const env = await this.projectEnvironmentService.findById(envId);
    if (!DATA_COPY_HOLDABLE_STATUSES.includes(env.status)) {
      throw new ConflictException({
        code: 'development-busy',
        message: `Development is ${env.status}; publish with data once it is running`,
      });
    }
    if (this.agentStatusService.workingEnvironmentsOf(env.projectId).has(envId)) {
      throw new ConflictException({
        code: 'development-agent-working',
        message: "Development's agent is working; publish with data once it has finished",
      });
    }
    return env;
  }

  async whileHeldForDataCopy(envId: string, copy: () => Promise<void>): Promise<void> {
    const env = await this.assertCanHoldForDataCopy(envId);
    const held = await this.projectEnvironmentService.patch(
      envId,
      { status: ProjectStatus.Publishing },
      DATA_COPY_HOLDABLE_STATUSES
    );
    if (!held) {
      throw new ConflictException({ code: 'development-busy', message: 'Development changed state; try again' });
    }
    try {
      this.agentStatusService.clear(env.projectId, envId);
      await this.stopPodForDeploy(envId);
      await this.projectEventsService.publish(env.projectId).catch(() => undefined);
      await copy();
    } finally {
      await this.releaseAfterDataCopy(env, env.status).catch((err) => {
        this.logger.warn(`Releasing Development ${envId} after its data copy failed: ${(err as Error).message}`);
      });
    }
  }

  private async releaseAfterDataCopy(env: ProjectEnvironmentContext, previous: ProjectStatus): Promise<void> {
    const resting = previous === ProjectStatus.Failed ? ProjectStatus.Failed : ProjectStatus.Suspended;
    await this.projectEnvironmentService.patch(env.id, { status: resting }, ProjectStatus.Publishing);
    if (previous === ProjectStatus.Active) await this.requestStartupForId(env.id);
    else await this.projectEventsService.publish(env.projectId);
  }

  async stopPodForDeploy(envId: string): Promise<void> {
    this.appReadiness.markDown(envId);
    await this.podService.deletePodAndWait(this.podService.assignedPodName(envId));
  }

  async recreatePodForDeploy(envId: string, timeoutMs: number): Promise<void> {
    const env = await this.projectEnvironmentService.findById(envId);
    const podName = this.podService.assignedPodName(envId);
    await this.safeDeletePod(podName, `publish deploy for environment ${envId}`);
    await this.spawnPodForEnvironment(env);
    await this.podService.waitForReady(podName, timeoutMs);
  }

  async finishPublishDeploy(envId: string, deployedCommitSha: string): Promise<void> {
    const updated = await this.projectEnvironmentService.patch(
      envId,
      { status: ProjectStatus.Active, deployedCommitSha, lastActiveAt: new Date() },
      ProjectStatus.Publishing
    );
    if (!updated) {
      this.logger.warn(`finishPublishDeploy: environment ${envId} was not in 'publishing' state; leaving as-is`);
      return;
    }
    this.startupRetries.delete(envId);
    await Promise.allSettled([
      this.agentStatusService.readAgain(updated.projectId, envId),
      this.timeoutService.touch(envId).catch(() => undefined),
      this.projectEventsService.publish(updated.projectId).catch(() => undefined),
    ]);
  }

  async failPublishDeploy(envId: string): Promise<void> {
    const updated = await this.projectEnvironmentService.patch(
      envId,
      { status: ProjectStatus.Failed },
      ProjectStatus.Publishing
    );
    if (updated) {
      this.agentStatusService.clear(updated.projectId, envId);
      await this.projectEventsService.publish(updated.projectId).catch(() => undefined);
    }
  }

  async touchActivity(projectId: string): Promise<void> {
    await this.touchEnvironmentActivity(projectId, 'agent');
  }

  async touchEnvironmentActivity(envId: string, activity: ProjectActivityKind): Promise<void> {
    if (activity === 'agent') await this.timeoutService.touch(envId);
    else await this.timeoutService.touchApp(envId);
    await this.projectEnvironmentService.touchActivity(envId);
  }

  async ensureEnvironment(
    env: ProjectEnvironmentContext,
    activity: ProjectActivityKind
  ): Promise<EnsureEnvironmentResult> {
    if (env.status === ProjectStatus.Pending || env.status === ProjectStatus.Claiming) {
      throw new NotFoundException(`Project environment ${env.id} not found`);
    }

    if (env.disabled) {
      return { state: 'disabled', env };
    }

    if (env.status === ProjectStatus.Failed) {
      return { state: 'failed', env };
    }

    if (env.status === ProjectStatus.Publishing) {
      return { state: 'starting', env };
    }

    this.recordActivity(env.id, activity);

    if (env.status === ProjectStatus.Suspended) {
      return this.wakeSuspendedEnvironment(env);
    }

    if (env.status === ProjectStatus.Starting) {
      return this.handleStartingEnvironment(env);
    }

    return this.verifyActiveEnvironment(env);
  }

  async handleProxyFailureByEnvId(envId: string): Promise<boolean> {
    const env = await this.projectEnvironmentService.findByIdOrNull(envId);
    if (!env) return false;
    return this.handleProxyFailureForEnvironment(env);
  }

  async replaceRefusingRuntime(envId: string): Promise<Extract<EnvironmentNotRunningState, 'starting' | 'failed'>> {
    const env = await this.projectEnvironmentService.findById(envId);
    const podName = this.podService.assignedPodName(env.id);
    const pod = await this.readPodOrNull(podName);
    const podUid = pod?.metadata?.uid;
    if (!hasRunningPod(env) || !pod || !podUid || !this.podService.isPodReady(pod)) {
      await this.handleProxyFailureForEnvironment(env);
      return 'starting';
    }

    this.forgetExpiredRuntimeReplacements();
    const replaced = this.runtimeReplacements.get(env.id);
    if (replaced?.podUid === podUid) return 'starting';
    if (replaced) {
      if (!(await this.failRefusingEnvironment(env, podName))) return 'starting';
      this.runtimeReplacements.delete(env.id);
      return 'failed';
    }

    this.runtimeReplacements.set(env.id, { podUid, at: Date.now() });
    this.logger.warn(`Pod ${podName} is ready but its runtime refused to identify itself; recreating it`);
    await this.requestEnvironmentStartup(env, { deleteExistingPod: true });
    return 'starting';
  }

  private forgetExpiredRuntimeReplacements(): void {
    for (const [envId, replacement] of this.runtimeReplacements) {
      if (Date.now() - replacement.at >= RUNTIME_REPLACEMENT_WINDOW_MS) this.runtimeReplacements.delete(envId);
    }
  }

  private async failRefusingEnvironment(env: ProjectEnvironmentContext, podName: string): Promise<boolean> {
    const failed = await this.projectEnvironmentService.patch(
      env.id,
      { status: ProjectStatus.Failed },
      ProjectStatus.Active
    );
    if (!failed) return false;

    this.logger.warn(`Pod ${podName} replaced a refusing runtime and refused too; environment ${env.id} failed`);
    this.agentStatusService.clear(env.projectId, env.id);
    this.appReadiness.markDown(env.id);
    await this.safeDeletePod(podName, `refusing runtime for environment ${env.id}`);
    await this.projectEventsService.publish(env.projectId).catch(() => {});
    return true;
  }

  async stampLastPromptByEnvId(envId: string): Promise<void> {
    const env = await this.projectEnvironmentService.findByIdOrNull(envId);
    if (!env) return;
    await db.update(projects).set({ lastPromptAt: new Date() }).where(eq(projects.id, env.projectId));
  }

  private async handleProxyFailureForEnvironment(env: ProjectEnvironmentContext): Promise<boolean> {
    if (env.disabled) return false;
    if (env.status === ProjectStatus.Failed) return false;
    if (env.status === ProjectStatus.Publishing) return false;

    if (env.status === ProjectStatus.Starting) {
      this.spawnStartupWorker(env.id);
      return true;
    }

    const podName = this.podService.assignedPodName(env.id);
    const pod = await this.readPodOrNull(podName);
    if (!pod || !this.podService.isPodReady(pod)) {
      await this.requestEnvironmentStartup(env, { deleteExistingPod: !!pod });
      return true;
    }

    return false;
  }

  private async wakeSuspendedEnvironment(env: ProjectEnvironmentContext): Promise<EnsureEnvironmentResult> {
    const updated = await this.projectEnvironmentService.patch(
      env.id,
      { status: ProjectStatus.Starting },
      ProjectStatus.Suspended
    );

    if (updated) {
      this.appReadiness.markDown(env.id);
      await this.projectEventsService.publish(env.projectId);
    }

    this.spawnStartupWorker(env.id);
    return {
      state: 'starting',
      env: { ...env, status: ProjectStatus.Starting },
    };
  }

  private async handleStartingEnvironment(env: ProjectEnvironmentContext): Promise<EnsureEnvironmentResult> {
    const podName = this.podService.assignedPodName(env.id);
    const pod = await this.readPodOrNull(podName);

    if (!pod || pod.metadata?.deletionTimestamp) {
      this.spawnStartupWorker(env.id);
      return { state: 'starting', env };
    }

    if (this.podService.isPodReady(pod)) {
      await this.markEnvironmentActive(env.id, podName);
      return {
        state: 'ready',
        env: { ...env, status: ProjectStatus.Active },
      };
    }

    const failure = this.podService.inspectFailureReason(pod);
    if (failure === 'ImagePullBackOff') {
      await this.handleStartupFailure(
        env.id,
        podName,
        new PodStartupFailedError(podName, failure, this.podService.inspectFailureMessage(pod))
      );
      return {
        state: 'failed',
        env: { ...env, status: ProjectStatus.Failed },
      };
    }

    if (failure === 'Unschedulable' && this.podService.podAgeMs(pod) > UNSCHEDULABLE_STARTUP_GRACE_MS) {
      await this.handleStartupFailure(
        env.id,
        podName,
        new PodStartupFailedError(podName, failure, this.podService.inspectFailureMessage(pod))
      );
      return {
        state: 'failed',
        env: { ...env, status: ProjectStatus.Failed },
      };
    }

    if (failure === 'CrashLoopBackOff') {
      const ageMs = this.podService.podAgeMs(pod);
      if (ageMs > CRASH_LOOP_RECREATE_AGE_MS) {
        this.logger.warn(`Pod ${podName} stuck in CrashLoopBackOff (age=${ageMs}ms); recreating`);
        await this.safeDeletePod(podName, `CrashLoopBackOff recreate for environment ${env.id}`);
        this.spawnStartupWorker(env.id);
      }
    }

    return { state: 'starting', env };
  }

  private async verifyActiveEnvironment(env: ProjectEnvironmentContext): Promise<EnsureEnvironmentResult> {
    const podName = this.podService.assignedPodName(env.id);
    const snapshot = this.podService.getCachedPodSnapshot(podName);
    if (!snapshot.synced) return { state: 'ready', env };

    const pod = snapshot.pod;
    if (pod && this.podService.isPodReady(pod)) {
      return { state: 'ready', env };
    }

    const startingEnv = await this.requestEnvironmentStartup(env, { deleteExistingPod: !!pod });
    return { state: 'starting', env: startingEnv };
  }

  private async markEnvironmentActive(envId: string, podName: string): Promise<void> {
    const recovery = this.recoveryStartups.delete(envId);

    if (
      recovery &&
      (await this.timeoutService.isFullyExpired(envId).catch(() => false)) &&
      !(await this.lifecycle.neverSleeps(envId))
    ) {
      const suspended = await this.projectEnvironmentService.patch(
        envId,
        { status: ProjectStatus.Suspended },
        ProjectStatus.Starting
      );
      if (suspended) {
        this.startupRetries.delete(envId);
        await this.safeDeletePod(podName, `Keep-alive timers expired during recovery of environment ${envId}`);
        this.appReadiness.markDown(envId);
        this.logger.log(`Environment ${envId} suspended after recovery: Keep-alive timers expired during startup`);
        await this.projectEventsService.publish(suspended.projectId).catch(() => {});
        return;
      }
    }

    const [updated] = await db
      .update(projectEnvironments)
      .set({ status: ProjectStatus.Active, lastActiveAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(projectEnvironments.id, envId),
          eq(projectEnvironments.status, ProjectStatus.Starting),
          sql`exists (select 1 from ${projects} where ${projects.id} = ${projectEnvironments.projectId} and ${projects.disabled} = false)`
        )
      )
      .returning({ projectId: projectEnvironments.projectId, isDefault: projectEnvironments.isDefault });

    if (!updated) {
      this.startupRetries.delete(envId);
      const current = await this.projectEnvironmentService.findByIdOrNull(envId);
      if (current && hasRunningPod(current)) return;
      await this.safeDeletePod(podName, `orphan after disable/delete race for environment ${envId}`);
      return;
    }

    this.startupRetries.delete(envId);

    if (updated.isDefault) {
      this.completeDuplicateWhenAppReady(updated.projectId, envId);
      this.completeImportWhenAppReady(updated.projectId, envId);
    }

    await Promise.allSettled([
      recovery
        ? Promise.resolve()
        : this.timeoutService.touch(envId).catch((err) => {
            this.logger.warn(`Failed to touch timeout for environment ${envId}: ${(err as Error).message}`);
          }),
      this.projectEventsService.publish(updated.projectId).catch((err) => {
        this.logger.warn(`Failed to publish active event for environment ${envId}: ${(err as Error).message}`);
      }),
    ]);
    this.logger.log(`Environment ${envId} active on pod ${podName}`);
  }

  private async createBifrostResources(projectId: string, tenantId: string): Promise<void> {
    if (!this.bifrostService.isEnabled()) return;

    try {
      await this.bifrostService.createProjectResources({ projectId, tenantId });
    } catch (err) {
      this.logger.warn(`Failed to create Bifrost resources for project ${projectId}: ${(err as Error).message}`);
      return;
    }
    if (!(await this.modelProviders.writeProjectKeys(tenantId, projectId))) {
      throw new InternalServerErrorException("Could not give the Project's keys the Organization's model providers");
    }
  }

  private async createGatewayKey(projectId: string, environmentId: string, tenantId: string): Promise<void> {
    try {
      await this.gatewayKeyService.createKey(projectId, environmentId, tenantId);
    } catch (err) {
      this.logger.warn(`Failed to create the gateway key for environment ${environmentId}: ${(err as Error).message}`);
    }
  }

  private async enqueueDuplicateJob(data: ProjectDuplicateJobData): Promise<void> {
    await this.duplicateQueue.add('copy', data, {
      jobId: data.duplicateJobId,
      attempts: 2,
      backoff: { type: 'exponential', delay: 5000 },
    });
  }

  private async recoverDuplicateJobs(): Promise<void> {
    const activeJobs = await db
      .select()
      .from(projectDuplicateJobs)
      .where(
        inArray(projectDuplicateJobs.status, [
          ProjectDuplicateStatus.Queued,
          ProjectDuplicateStatus.Committing,
          ProjectDuplicateStatus.Cloning,
          ProjectDuplicateStatus.Copying,
          ProjectDuplicateStatus.Starting,
        ])
      );

    for (const job of activeJobs) {
      if (job.status === ProjectDuplicateStatus.Starting) {
        const env = await this.projectEnvironmentService.findByIdOrNull(job.targetProjectId);
        if (env && hasRunningPod(env)) {
          this.completeDuplicateWhenAppReady(job.targetProjectId, env.id, true);
        } else {
          this.spawnStartupWorker(job.targetProjectId);
        }
        continue;
      }

      await this.enqueueDuplicateJob({
        duplicateJobId: job.id,
        sourceProjectId: job.sourceProjectId,
        targetProjectId: job.targetProjectId,
      });
    }
  }

  async getLatestDuplicateJob(projectId: string): Promise<ProjectDuplicateJobResponse | null> {
    const [job] = await db
      .select({
        id: projectDuplicateJobs.id,
        status: projectDuplicateJobs.status,
        bytesTotal: projectDuplicateJobs.bytesTotal,
        bytesCopied: projectDuplicateJobs.bytesCopied,
        error: projectDuplicateJobs.error,
        createdAt: projectDuplicateJobs.createdAt,
        updatedAt: projectDuplicateJobs.updatedAt,
      })
      .from(projectDuplicateJobs)
      .where(eq(projectDuplicateJobs.targetProjectId, projectId))
      .orderBy(desc(projectDuplicateJobs.createdAt))
      .limit(1);

    if (!job) return null;

    return {
      id: job.id,
      projectId,
      status: job.status,
      bytesTotal: job.bytesTotal,
      bytesProcessed: job.bytesCopied,
      error: job.error,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
  }

  private async hasBlockingDuplicateOperation(projectId: string): Promise<boolean> {
    const [job] = await db
      .select({ id: projectDuplicateJobs.id })
      .from(projectDuplicateJobs)
      .where(
        and(
          eq(projectDuplicateJobs.targetProjectId, projectId),
          inArray(projectDuplicateJobs.status, [
            ProjectDuplicateStatus.Queued,
            ProjectDuplicateStatus.Committing,
            ProjectDuplicateStatus.Cloning,
            ProjectDuplicateStatus.Copying,
            ProjectDuplicateStatus.Failed,
          ])
        )
      );
    return !!job;
  }

  private async assertNoActiveGitOperation(projectId: string, executor: DbExecutor = db): Promise<void> {
    const [publishing] = await executor
      .select({ id: projectPublishJobs.id })
      .from(projectPublishJobs)
      .where(
        and(eq(projectPublishJobs.projectId, projectId), inArray(projectPublishJobs.status, ACTIVE_PUBLISH_STATUSES))
      )
      .limit(1);
    if (publishing) {
      throw new ConflictException('Cannot duplicate while a publish is in progress for this project');
    }

    const [duplicating] = await executor
      .select({ id: projectDuplicateJobs.id })
      .from(projectDuplicateJobs)
      .where(
        and(
          or(eq(projectDuplicateJobs.sourceProjectId, projectId), eq(projectDuplicateJobs.targetProjectId, projectId)),
          inArray(projectDuplicateJobs.status, ACTIVE_DUPLICATE_STATUSES)
        )
      )
      .limit(1);
    if (duplicating) {
      throw new ConflictException('A duplicate is already in progress for this project');
    }
  }

  private completeDuplicateWhenAppReady(projectId: string, envId: string, probeFirst = false): void {
    void (async () => {
      const [job] = await db
        .select({ id: projectDuplicateJobs.id })
        .from(projectDuplicateJobs)
        .where(
          and(
            eq(projectDuplicateJobs.targetProjectId, projectId),
            eq(projectDuplicateJobs.status, ProjectDuplicateStatus.Starting)
          )
        )
        .limit(1);
      if (!job) return;

      if (probeFirst && (await this.probeAppServing(envId))) {
        this.appReadiness.markServing(envId, projectId);
      }

      const appReady = await this.appReadiness.awaitReady(envId, DUPLICATE_APP_READY_TIMEOUT_MS);

      const settled = await db
        .update(projectDuplicateJobs)
        .set(
          appReady
            ? { status: ProjectDuplicateStatus.Completed, updatedAt: new Date() }
            : {
                status: ProjectDuplicateStatus.Failed,
                error: "The duplicated app didn't come online in time. Please try again.",
                updatedAt: new Date(),
              }
        )
        .where(
          and(
            eq(projectDuplicateJobs.targetProjectId, projectId),
            eq(projectDuplicateJobs.status, ProjectDuplicateStatus.Starting)
          )
        )
        .returning({ id: projectDuplicateJobs.id });

      if (settled.length > 0) {
        await this.projectEventsService.publish(projectId).catch(() => undefined);
      }
    })().catch((err) => {
      this.logger.warn(`Failed to finish duplicate for project ${projectId}: ${(err as Error).message}`);
    });
  }

  private async hasBlockingImportOperation(projectId: string): Promise<boolean> {
    const [job] = await db
      .select({ id: projectTransferJobs.id })
      .from(projectTransferJobs)
      .where(
        and(
          eq(projectTransferJobs.kind, 'import'),
          eq(projectTransferJobs.projectId, projectId),
          inArray(projectTransferJobs.status, [
            ProjectImportStatus.Queued,
            ProjectImportStatus.Unpacking,
            ProjectImportStatus.Failed,
          ])
        )
      )
      .limit(1);
    return !!job;
  }

  private completeImportWhenAppReady(projectId: string, envId: string, probeFirst = false): void {
    void (async () => {
      const [job] = await db
        .select({ id: projectTransferJobs.id })
        .from(projectTransferJobs)
        .where(
          and(
            eq(projectTransferJobs.kind, 'import'),
            eq(projectTransferJobs.projectId, projectId),
            eq(projectTransferJobs.status, ProjectImportStatus.Starting)
          )
        )
        .limit(1);
      if (!job) return;

      if (probeFirst && (await this.probeAppServing(envId))) {
        this.appReadiness.markServing(envId, projectId);
      }

      const appReady = await this.appReadiness.awaitReady(envId, DUPLICATE_APP_READY_TIMEOUT_MS);

      const settled = await db
        .update(projectTransferJobs)
        .set(
          appReady
            ? { status: ProjectImportStatus.Completed, completedAt: new Date(), updatedAt: new Date() }
            : {
                status: ProjectImportStatus.Failed,
                error: "The imported app didn't come online in time. Please try again.",
                completedAt: new Date(),
                updatedAt: new Date(),
              }
        )
        .where(
          and(
            eq(projectTransferJobs.kind, 'import'),
            eq(projectTransferJobs.projectId, projectId),
            eq(projectTransferJobs.status, ProjectImportStatus.Starting)
          )
        )
        .returning({ id: projectTransferJobs.id });

      if (settled.length > 0) {
        await this.projectEventsService.publish(projectId).catch(() => undefined);
        if (!appReady) await this.discardHalfCreatedProject(projectId);
      }
    })().catch((err) => {
      this.logger.warn(`Failed to finish import for project ${projectId}: ${(err as Error).message}`);
    });
  }

  private async recoverImportJobs(): Promise<void> {
    const activeJobs = await db
      .select()
      .from(projectTransferJobs)
      .where(and(eq(projectTransferJobs.kind, 'import'), inArray(projectTransferJobs.status, ACTIVE_IMPORT_STATUSES)));

    for (const job of activeJobs) {
      if (job.status === ProjectImportStatus.Starting) {
        const env = await this.projectEnvironmentService.findByIdOrNull(job.projectId);
        if (env && hasRunningPod(env)) {
          this.completeImportWhenAppReady(job.projectId, env.id, true);
        } else {
          this.spawnStartupWorker(job.projectId);
        }
        continue;
      }

      await db
        .update(projectTransferJobs)
        .set({
          status: ProjectImportStatus.Failed,
          error: 'Import interrupted by a server restart',
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(projectTransferJobs.id, job.id));
      await this.projectEventsService.publish(job.projectId).catch(() => undefined);
      await this.discardHalfCreatedProject(job.projectId);
    }
  }

  private async discardOnFailure(projectId: string, provision: () => Promise<void>): Promise<void> {
    try {
      await provision();
    } catch (err) {
      await this.discardHalfCreatedProject(projectId);
      throw err;
    }
  }

  /** Unwinds a Project whose creation or Import failed: its rows, its keys and its directory. */
  async discardHalfCreatedProject(projectId: string): Promise<void> {
    const project = await this.findOneById(projectId).catch(() => null);
    if (!project || !project.tenantId) return;

    const storageMountPath = this.configService.getOrThrow<string>('storageMountPath');
    const projectDir = path.join(storageMountPath, project.directory);

    await this.remove(projectId, project.tenantId).catch((err) => {
      this.logger.warn(`Failed to remove project ${projectId} during import cleanup: ${(err as Error).message}`);
    });
    await rm(projectDir, { recursive: true, force: true }).catch((err) => {
      this.logger.warn(
        `Failed to remove project directory ${projectDir} during import cleanup: ${(err as Error).message}`
      );
    });
  }

  private async probeAppServing(envId: string): Promise<boolean> {
    try {
      await this.proxyService.fetchApp(envId, '/', {
        signal: AbortSignal.timeout(APP_SERVING_PROBE_TIMEOUT_MS),
      });
      return true;
    } catch {
      return false;
    }
  }

  private async requestEnvironmentStartup(
    env: ProjectEnvironmentContext,
    options: { deleteExistingPod: boolean }
  ): Promise<ProjectEnvironmentContext> {
    this.agentStatusService.clear(env.projectId, env.id);

    if (env.status === ProjectStatus.Starting) {
      if (options.deleteExistingPod) {
        const podName = this.podService.assignedPodName(env.id);
        this.recreateRequests.add(env.id);
        await this.safeDeletePod(podName, `restart for environment ${env.id}`);
      }
      this.spawnStartupWorker(env.id);
      return env;
    }

    const updated = await this.projectEnvironmentService.patch(env.id, { status: ProjectStatus.Starting }, [
      ProjectStatus.Active,
      ProjectStatus.Suspended,
      ProjectStatus.Failed,
    ]);

    if (!updated) {
      const current = await this.projectEnvironmentService.findById(env.id);
      if (current.status === ProjectStatus.Starting) {
        this.spawnStartupWorker(current.id);
      }
      return current;
    }

    this.appReadiness.markDown(env.id);
    if (options.deleteExistingPod) {
      const podName = this.podService.assignedPodName(env.id);
      this.recreateRequests.add(env.id);
      await this.safeDeletePod(podName, `restart for environment ${env.id}`);
    }

    this.spawnStartupWorker(env.id);
    await this.projectEventsService.publish(env.projectId);

    return this.projectEnvironmentService.findById(env.id);
  }

  private spawnStartupWorker(envId: string): void {
    if (this.startupTasks.has(envId)) return;
    const task = this.runStartup(envId)
      .catch((err) => {
        this.recoveryStartups.delete(envId);
        this.logger.warn(`Startup worker for environment ${envId} crashed: ${(err as Error).message}`);
      })
      .finally(() => {
        this.startupTasks.delete(envId);
      });
    this.startupTasks.set(envId, task);
  }

  private async runStartup(envId: string): Promise<void> {
    const current = await this.projectEnvironmentService.findByIdOrNull(envId).catch(() => null);
    if (!current || current.status !== ProjectStatus.Starting) {
      this.recoveryStartups.delete(envId);
      return;
    }
    if (current.disabled) {
      this.recoveryStartups.delete(envId);
      this.startupRetries.delete(envId);
      await this.projectEnvironmentService.patch(envId, { status: ProjectStatus.Suspended }, ProjectStatus.Starting);
      return;
    }
    if (current.isDefault && (await this.hasBlockingDuplicateOperation(current.projectId))) {
      this.recoveryStartups.delete(envId);
      return;
    }
    if (current.isDefault && (await this.hasBlockingImportOperation(current.projectId))) {
      this.recoveryStartups.delete(envId);
      return;
    }

    const podName = this.podService.assignedPodName(envId);
    const recreateRequested = this.recreateRequests.delete(envId);
    const existingPod = await this.readPodOrNull(podName);
    if (recreateRequested || existingPod?.metadata?.deletionTimestamp) {
      try {
        await this.podService.deletePodAndWait(podName);
      } catch (err) {
        await this.handleStartupFailure(envId, podName, err);
        return;
      }
    } else if (existingPod) {
      if (this.podService.isPodReady(existingPod)) {
        await this.markEnvironmentActive(envId, podName);
        return;
      }

      const failure = this.podService.inspectFailureReason(existingPod);
      if (failure === 'ImagePullBackOff') {
        await this.handleStartupFailure(
          envId,
          podName,
          new PodStartupFailedError(podName, failure, this.podService.inspectFailureMessage(existingPod))
        );
        return;
      }
      if (failure === 'Unschedulable' && this.podService.podAgeMs(existingPod) > UNSCHEDULABLE_STARTUP_GRACE_MS) {
        await this.handleStartupFailure(
          envId,
          podName,
          new PodStartupFailedError(podName, failure, this.podService.inspectFailureMessage(existingPod))
        );
        return;
      }

      if (failure !== 'CrashLoopBackOff' || this.podService.podAgeMs(existingPod) <= CRASH_LOOP_RECREATE_AGE_MS) {
        try {
          await this.podService.waitForReady(podName);
          await this.markEnvironmentActive(envId, podName);
        } catch (err) {
          await this.handleStartupFailure(envId, podName, err);
        }
        return;
      }

      await this.safeDeletePod(podName, `CrashLoopBackOff recreate for environment ${envId}`);
    }

    if (!current.tenantId) {
      this.logger.warn(`runStartup invoked for pool environment ${envId}; skipping`);
      return;
    }

    try {
      await this.spawnPodForEnvironment(current);
      await this.podService.waitForReady(podName);
      await this.markEnvironmentActive(envId, podName);
    } catch (err) {
      await this.handleStartupFailure(envId, podName, err);
    }
  }

  private async spawnPodForEnvironment(env: ProjectEnvironmentContext): Promise<void> {
    if (!env.tenantId) {
      throw new Error(`Cannot start pool environment ${env.id} without a tenant`);
    }

    const [bifrostOptions, gatewayApiKey, agentName, podResources, serviceWebhookUrl] = await Promise.all([
      this.bifrostService.getEnvironmentPodOptions(env.id),
      this.gatewayKeyService.getEnvironmentToken(env.id),
      this.agentService.resolvePackageName(env.agentId),
      this.podResourcesForProject(env.projectId),
      podWebhookUrl(this.configService, env),
    ]);

    if (this.bifrostService.isEnabled() && !bifrostOptions) {
      throw new Error(
        `No active LLM virtual keys for environment ${env.id}; refusing to start pod without credentials`
      );
    }

    const tenantOptions = {
      ...bifrostOptions,
      agentName,
      gatewayApiKey: gatewayApiKey ?? undefined,
      gatewayUrl: this.configService.get<string>('gatewayUrl', ''),
      serviceWebhookUrl,
      runtimeProxyUrl: this.configService.get<string>('runtimeProxyUrl', ''),
      opsiforceEnv: env.isDefault ? undefined : 'production',
      appPublicUrl: this.publicUrls.publicUrlLiveOrNot(env) ?? undefined,
      resources: podResources,
      controlToken: crypto.randomBytes(32).toString('hex'),
    };

    const { created } = await this.podService.createAssignedPod(env.id, env.directory, env.projectId, tenantOptions);
    if (created) this.appReadiness.markDown(env.id);
  }

  private async handleStartupFailure(envId: string, podName: string, err: unknown): Promise<void> {
    const message = err instanceof Error ? err.message : 'Project pod failed to start';
    const isPermanentFailure =
      err instanceof PodStartupFailedError && (err.reason === 'ImagePullBackOff' || err.reason === 'Unschedulable');

    this.logger.warn(`Startup failed for environment ${envId}: ${message}`);

    const env = await this.projectEnvironmentService.findByIdOrNull(envId).catch(() => null);

    const projectId = env?.projectId ?? envId;

    const duplicateFailUpdate = isPermanentFailure
      ? db
          .update(projectDuplicateJobs)
          .set({ status: ProjectDuplicateStatus.Failed, error: message, updatedAt: new Date() })
          .where(
            and(
              eq(projectDuplicateJobs.targetProjectId, projectId),
              eq(projectDuplicateJobs.status, ProjectDuplicateStatus.Starting)
            )
          )
      : Promise.resolve();

    await Promise.allSettled([
      isPermanentFailure ? Promise.resolve() : this.safeDeletePod(podName, `startup failure for environment ${envId}`),
      duplicateFailUpdate,
      this.projectEventsService.publish(projectId).catch((publishErr) => {
        this.logger.warn(`Failed to publish startup failure event for ${envId}: ${(publishErr as Error).message}`);
      }),
    ]);

    if (isPermanentFailure) {
      this.startupRetries.delete(envId);
      this.agentStatusService.clear(projectId, envId);
      this.recoveryStartups.delete(envId);
      await this.projectEnvironmentService.patch(envId, { status: ProjectStatus.Failed }, ProjectStatus.Starting);
      await this.projectEventsService.publish(projectId).catch(() => {});
      return;
    }

    if (this.recoveryStartups.has(envId) && (await this.timeoutService.isFullyExpired(envId).catch(() => false))) {
      const suspended = await this.projectEnvironmentService.patch(
        envId,
        { status: ProjectStatus.Suspended },
        ProjectStatus.Starting
      );
      if (suspended) {
        this.recoveryStartups.delete(envId);
        this.startupRetries.delete(envId);
        this.appReadiness.markDown(envId);
        this.logger.log(`Environment ${envId} suspended after recovery: Keep-alive timers expired during startup`);
        await this.projectEventsService.publish(suspended.projectId).catch(() => {});
        return;
      }
    }

    const attempts = (this.startupRetries.get(envId) ?? 0) + 1;
    this.startupRetries.set(envId, attempts);
    const delay = Math.min(STARTUP_RETRY_BASE_MS * Math.pow(2, attempts - 1), STARTUP_RETRY_MAX_MS);
    this.logger.warn(`Scheduling retry ${attempts} for environment ${envId} in ${delay}ms`);
    setTimeout(() => {
      this.spawnStartupWorker(envId);
    }, delay);
  }

  private async safeDeletePod(podName: string, context: string): Promise<void> {
    await this.podService.deletePod(podName).catch((err) => {
      this.logger.warn(`Failed to delete pod ${podName} (${context}): ${(err as Error).message}`);
    });
  }

  private async readPodOrNull(podName: string) {
    try {
      return await this.podService.getPod(podName);
    } catch (err) {
      if (this.podService.isNotFound(err)) return null;
      throw err;
    }
  }

  private recordActivity(envId: string, activity: ProjectActivityKind) {
    void this.touchEnvironmentActivity(envId, activity).catch((err) => {
      this.logger.warn(`Failed to touch ${activity} activity for environment ${envId}: ${err.message}`);
    });
  }
}

async function isGitWorkspace(workspace: string): Promise<boolean> {
  try {
    await lstat(path.join(workspace, '.git'));
    return true;
  } catch {
    return false;
  }
}
