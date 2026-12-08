import { Processor, WorkerHost } from '@nestjs/bullmq';
import { ConflictException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DelayedError, Job } from 'bullmq';
import path from 'node:path';
import { mkdir, rename, rm } from 'node:fs/promises';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../db';
import { projectPublishJobs, projectSchedules, type JsonValue } from '../../db/schema';
import { GitService } from '../git/git.service';
import { PublishService } from './publish.service';
import { ProjectEventsService } from '../project/project-events.service';
import {
  PROJECT_PUBLISH_QUEUE,
  PublishJobData,
  PublishJobKind,
  PublishReportLine,
  PublishStatus,
  type BackupLine,
} from './publish.types';
import { ProjectService } from '../project/project.service';
import { ProjectEnvironmentService } from '../project-environment/project-environment.service';
import { GatewayKeyService } from '../gateway/gateway-key.service';
import { ScheduleService } from '../schedule/schedule.service';
import { AppReadinessService } from '../project/app-readiness.service';
import { PodStartupFailedError } from '../pod/pod.service';
import { writeJsonAtomic } from '../common/fs';
import { clearEnvJsonBackup, writeEnvJsonBackup } from '../common/env-file';
import { ProjectConfigurationCarry, ServiceDefaultEnvironments } from '../external-services';
import { DeliveryService } from '../delivery/delivery.service';
import { EnvironmentSkillsService } from '../delivery/environment-skills';
import { WorkspaceWriter } from '../delivery/workspace-writer';
import { CHAT_FILE_FOLDERS } from '../delivery/platform-ignores';
import {
  discardReplacedAppData,
  handOverReplacedAppData,
  holdsAppData,
  holdsReplacedAppData,
  replaceAppData,
  restoreReplacedAppData,
  settleReplacedAppData,
} from './app-data';
import { publishJobDone } from './publish-job-done';
import { keepingAppDetails } from './app-details-file';
import { PublishCancellations, PublishCancelledError, unlessCancelled } from './publish-cancellations';
import { PublishBackups } from '../publish-backup/publish-backups';
import { isStringRecord, TargetRecords, type TargetRecordsSnapshot } from './target-records';

const POD_READY_TIMEOUT_MS = 180 * 1000;
const APP_READY_TIMEOUT_MS = 10 * 60 * 1000;
const CONCURRENT_PUBLISHES = 4;
const BUSY_PROJECT_RETRY_MS = 5000;
const BACKING_UP = 'backing-up';

type PublishPhase = PublishStatus | typeof BACKING_UP;

interface DeployInProgress {
  data: PublishJobData;
  prodDir: string | null;
  prodDirectory: string | null;
  previousSha: string | null;
  previousEnvVars: Record<string, string> | null;
  deployStarted: boolean;
  appDataReplaced: boolean;
}

@Processor(PROJECT_PUBLISH_QUEUE, { concurrency: CONCURRENT_PUBLISHES })
export class PublishProcessor extends WorkerHost {
  private readonly logger = new Logger(PublishProcessor.name);
  private readonly storageMountPath: string;
  private readonly busyProjects = new Set<string>();

  constructor(
    private readonly configService: ConfigService,
    private readonly git: GitService,
    private readonly publishService: PublishService,
    private readonly projectService: ProjectService,
    private readonly projectEnvironmentService: ProjectEnvironmentService,
    private readonly gatewayKeyService: GatewayKeyService,
    private readonly scheduleService: ScheduleService,
    private readonly appReadiness: AppReadinessService,
    private readonly projectEvents: ProjectEventsService,
    private readonly projectConfigurationCarry: ProjectConfigurationCarry,
    private readonly serviceDefaults: ServiceDefaultEnvironments,
    private readonly deliveryService: DeliveryService,
    private readonly workspaceWriter: WorkspaceWriter,
    private readonly environmentSkills: EnvironmentSkillsService,
    private readonly cancellations: PublishCancellations,
    private readonly backups: PublishBackups,
    private readonly targetRecords: TargetRecords
  ) {
    super();
    this.storageMountPath = this.configService.getOrThrow<string>('storageMountPath');
  }

  async process(job: Job<PublishJobData>, token?: string): Promise<void> {
    const { projectId } = job.data;
    if (this.busyProjects.has(projectId)) {
      await job.moveToDelayed(Date.now() + BUSY_PROJECT_RETRY_MS, token);
      throw new DelayedError();
    }
    this.busyProjects.add(projectId);
    try {
      if (job.data.kind === PublishJobKind.Restore) await this.restore(job.data);
      else await this.publish(job.data);
    } finally {
      this.busyProjects.delete(projectId);
    }
  }

  private async publish(data: PublishJobData): Promise<void> {
    let prodDir: string | null = null;
    let prodDirectory: string | null = null;
    let previousSha: string | null = null;
    let previousEnvVars: Record<string, string> | null = null;
    let deployStarted = false;
    let appDataReplaced = false;
    let backedUpRecords: TargetRecordsSnapshot | null = null;
    let phase: PublishPhase = PublishStatus.Queued;

    if (!(await this.publishService.claim(data.publishJobId))) {
      this.logger.warn(`Skipping publish ${data.publishJobId}: it is no longer queued`);
      return;
    }

    try {
      phase = PublishStatus.Committing;

      const devEnv = await this.projectEnvironmentService.findDefaultByProjectId(data.projectId);
      const devDir = path.join(this.storageMountPath, devEnv.directory);
      await this.workspaceWriter.keepPlatformIgnores(devEnv.directory);
      await this.git.untrack(devDir, CHAT_FILE_FOLDERS);
      const sha = await this.git.commitWorkingTree(devDir, `Publish ${data.environmentId}`);
      await this.setStatus(data.publishJobId, PublishStatus.Committing, { commitSha: sha });

      const prodEnv = await this.projectEnvironmentService.findById(data.projectEnvironmentId);
      prodDir = path.join(this.storageMountPath, prodEnv.directory);
      prodDirectory = prodEnv.directory;
      previousSha = prodEnv.deployedCommitSha;

      phase = PublishStatus.Swapping;
      await this.setStatus(data.publishJobId, PublishStatus.Swapping, { previousCommitSha: previousSha });
      await clearEnvJsonBackup(this.storageMountPath, prodEnv.directory);
      await this.projectService.beginPublishDeploy(data.projectEnvironmentId);
      deployStarted = true;

      if (data.takesBackup && previousSha) {
        phase = BACKING_UP;
        backedUpRecords = await this.backUp(data, prodEnv.directory, previousSha);
        phase = PublishStatus.Swapping;
      }

      if (data.isFirstPublish) {
        await rm(prodDir, { recursive: true, force: true });
        await this.git.cloneLocal(devDir, prodDir);
        await this.git.resetHard(prodDir, sha);
        await this.gatewayKeyService.createKey(data.projectId, data.projectEnvironmentId, data.tenantId);
      } else {
        const targetDir = prodDir;
        await keepingAppDetails(targetDir, () => this.syncIncremental(devDir, targetDir, sha));
        previousEnvVars = await this.publishService.readEnvFile(prodEnv.directory);
        await writeEnvJsonBackup(this.storageMountPath, prodEnv.directory, previousEnvVars);
      }

      const leftoverAppData = await holdsReplacedAppData(prodDir);
      if (data.withData || leftoverAppData) await this.projectService.stopPodForDeploy(data.projectEnvironmentId);
      if (leftoverAppData) await settleReplacedAppData(prodDir, publishJobDone);

      if (data.withData) {
        const targetDir = prodDir;
        await this.projectService.whileHeldForDataCopy(devEnv.id, async () => {
          if (!(await holdsAppData(devDir))) {
            throw new ConflictException({ code: 'no-development-data', message: 'Development has no data to copy' });
          }
          appDataReplaced = true;
          await replaceAppData(devDir, targetDir, data.publishJobId, publishJobDone);
        });
      }

      if (!(await this.workspaceWriter.hasOpencodeDir(prodEnv.directory))) {
        await this.deliveryService.copyToNewEnvironment(devEnv.id, data.projectEnvironmentId);
      }

      await this.writeEnvFile(prodEnv.directory, data.variables, data.isFirstPublish);

      if (data.isFirstPublish) {
        await this.projectService.inheritAuth(devEnv, prodEnv);
      }

      phase = PublishStatus.Building;
      const cancelled = this.cancellations.begin(data.publishJobId);
      let appReady: boolean;
      try {
        await this.setStatus(data.publishJobId, PublishStatus.Building);
        await this.projectService.recreatePodForDeploy(data.projectEnvironmentId, POD_READY_TIMEOUT_MS);

        phase = PublishStatus.Migrating;
        await this.setStatus(data.publishJobId, PublishStatus.Migrating);
        appReady = await unlessCancelled(
          cancelled,
          this.appReadiness.awaitReady(data.projectEnvironmentId, APP_READY_TIMEOUT_MS)
        );
      } finally {
        this.cancellations.end(data.publishJobId);
      }
      if (!appReady) {
        throw new Error('Production app did not become ready within the deploy window');
      }

      const report: PublishReportLine[] = [
        ...(appDataReplaced ? [{ kind: 'app-data', outcome: 'replaced' } as const] : []),
        ...(await this.projectConfigurationCarry.carry(
          devEnv.id,
          data.projectEnvironmentId,
          data.serviceIds,
          data.publisherId && data.environmentSlug
            ? {
                publisher: { tenantId: data.tenantId, userId: data.publisherId },
                target: {
                  projectId: data.projectId,
                  projectEnvironmentId: data.projectEnvironmentId,
                  environment: data.environmentSlug,
                },
              }
            : null
        )),
        ...(await this.environmentSkills.carry(devEnv.id, data.projectEnvironmentId)),
      ];
      await this.setStatus(data.publishJobId, PublishStatus.Migrating, { report });

      try {
        await this.reconcileSchedules(data.projectId, data.projectEnvironmentId, data.tenantId, data.scheduleIds);
      } catch (scheduleErr) {
        this.logger.warn(
          `Schedule reconcile for ${data.projectEnvironmentId} failed after a healthy publish: ${(scheduleErr as Error).message}`
        );
      }

      await this.projectService.finishPublishDeploy(data.projectEnvironmentId, sha);
      await this.serviceDefaults.publishedTo(data.projectId, data.projectEnvironmentId).catch((defaultErr) => {
        this.logger.error(
          `Setting the External Service Default environment after publishing ${data.projectEnvironmentId} failed: ${(defaultErr as Error).message}`
        );
      });
      await clearEnvJsonBackup(this.storageMountPath, prodEnv.directory).catch(() => undefined);
      const backupLines =
        backedUpRecords && previousSha
          ? [await this.keepBackup(data, prodDir, previousSha, backedUpRecords, appDataReplaced)]
          : [];
      await this.setStatus(data.publishJobId, PublishStatus.Done, {
        completedAt: new Date(),
        report: [...report, ...backupLines],
      });
      if (appDataReplaced) await discardReplacedAppData(prodDir, data.publishJobId).catch(() => undefined);
      this.logger.log(
        `Published ${data.projectId} to environment ${data.environmentId} (${data.projectEnvironmentId})`
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Publish ${data.publishJobId} failed: ${message}`);

      if (data.takesBackup) await this.backups.discardPending(data.projectEnvironmentId).catch(() => undefined);
      await this.rollBack({
        data,
        prodDir,
        prodDirectory,
        previousSha,
        previousEnvVars,
        deployStarted,
        appDataReplaced,
      });

      await this.setStatus(data.publishJobId, PublishStatus.Failed, {
        error: userFacingPublishError(err, phase, PUBLISH_FAILURE_MESSAGE),
        completedAt: new Date(),
      });
    }
  }

  private async backUp(data: PublishJobData, directory: string, deployedSha: string): Promise<TargetRecordsSnapshot> {
    const workspace = path.join(this.storageMountPath, directory);
    await this.projectService.stopPodForDeploy(data.projectEnvironmentId);
    await settleReplacedAppData(workspace, publishJobDone);
    const records = await this.targetRecords.of(data.projectEnvironmentId);
    await this.backups.prepare({
      projectEnvironmentId: data.projectEnvironmentId,
      workspace,
      commitSha: deployedSha,
      variables: await this.publishService.readEnvFile(directory),
      copiesAppData: !data.withData,
    });
    await this.setStatus(data.publishJobId, PublishStatus.Swapping, { backedUpAt: new Date() });
    return records;
  }

  private async keepBackup(
    data: PublishJobData,
    workspace: string,
    backedUpSha: string,
    records: TargetRecordsSnapshot,
    appDataReplaced: boolean
  ): Promise<BackupLine> {
    try {
      if (appDataReplaced) {
        await handOverReplacedAppData(
          workspace,
          data.publishJobId,
          this.backups.pendingAppDataPath(data.projectEnvironmentId)
        );
      }
      await this.backups.keep({
        projectEnvironmentId: data.projectEnvironmentId,
        publishJobId: data.publishJobId,
        commitSha: backedUpSha,
        state: records as unknown as JsonValue,
        createdBy: data.publisherId ?? null,
      });
      return { kind: 'backup', outcome: 'kept' };
    } catch (err) {
      this.logger.error(
        `Keeping the Publish backup of ${data.projectEnvironmentId} failed after a healthy publish: ${(err as Error).message}`
      );
      await this.backups.discardPending(data.projectEnvironmentId).catch(() => undefined);
      return { kind: 'backup', outcome: 'failed' };
    }
  }

  private async restore(data: PublishJobData): Promise<void> {
    const deploy: DeployInProgress = {
      data,
      prodDir: null,
      prodDirectory: null,
      previousSha: null,
      previousEnvVars: null,
      deployStarted: false,
      appDataReplaced: false,
    };
    let previousRecords: TargetRecordsSnapshot | null = null;
    let recordsPutBack = false;
    let phase: PublishPhase = PublishStatus.Swapping;
    const target = {
      projectId: data.projectId,
      projectEnvironmentId: data.projectEnvironmentId,
      tenantId: data.tenantId,
    };

    if (!(await this.publishService.claim(data.publishJobId))) {
      this.logger.warn(`Skipping restore ${data.publishJobId}: it is no longer queued`);
      return;
    }

    try {
      const backup = await this.backups.open(data.projectEnvironmentId);
      const env = await this.projectEnvironmentService.findById(data.projectEnvironmentId);
      const workspace = path.join(this.storageMountPath, env.directory);
      deploy.prodDir = workspace;
      deploy.prodDirectory = env.directory;
      deploy.previousSha = env.deployedCommitSha;

      await this.setStatus(data.publishJobId, PublishStatus.Swapping, {
        commitSha: backup.commitSha,
        previousCommitSha: env.deployedCommitSha,
      });
      await clearEnvJsonBackup(this.storageMountPath, env.directory);
      await this.projectService.beginPublishDeploy(data.projectEnvironmentId);
      deploy.deployStarted = true;
      await this.projectService.stopPodForDeploy(data.projectEnvironmentId);
      await settleReplacedAppData(workspace, publishJobDone);

      deploy.previousEnvVars = await this.publishService.readEnvFile(env.directory);
      await writeEnvJsonBackup(this.storageMountPath, env.directory, deploy.previousEnvVars);
      previousRecords = await this.targetRecords.of(data.projectEnvironmentId);

      deploy.appDataReplaced = true;
      await replaceAppData(backup.directory, workspace, data.publishJobId, publishJobDone);
      await this.git.fetchBundledCommit(workspace, backup.sourceFile);
      await keepingAppDetails(workspace, () => this.git.resetHard(workspace, backup.commitSha));
      await writeJsonAtomic(path.join(workspace, 'app', 'opsiforce.env.json'), backup.variables);

      phase = PublishStatus.Building;
      await this.setStatus(data.publishJobId, PublishStatus.Building);
      await this.projectService.recreatePodForDeploy(data.projectEnvironmentId, POD_READY_TIMEOUT_MS);

      phase = PublishStatus.Migrating;
      await this.setStatus(data.publishJobId, PublishStatus.Migrating);
      if (!(await this.appReadiness.awaitReady(data.projectEnvironmentId, APP_READY_TIMEOUT_MS))) {
        throw new Error('Production app did not become ready within the deploy window');
      }

      recordsPutBack = true;
      const report = await this.targetRecords.putBack(target, backup.state as unknown as TargetRecordsSnapshot);

      await this.projectService.finishPublishDeploy(data.projectEnvironmentId, backup.commitSha);
      await clearEnvJsonBackup(this.storageMountPath, env.directory).catch(() => undefined);
      await this.setStatus(data.publishJobId, PublishStatus.Done, { completedAt: new Date(), report });
      await discardReplacedAppData(workspace, data.publishJobId).catch(() => undefined);
      this.logger.log(`Restored the Publish backup of ${data.projectEnvironmentId}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Restore ${data.publishJobId} failed: ${message}`);
      if (recordsPutBack && previousRecords) {
        await this.targetRecords.putBack(target, previousRecords).catch(() => undefined);
      }
      await this.rollBack(deploy);
      await this.setStatus(data.publishJobId, PublishStatus.Failed, {
        error: userFacingPublishError(err, phase, RESTORE_FAILURE_MESSAGE),
        completedAt: new Date(),
      });
    }
  }

  private async rollBack(deploy: DeployInProgress): Promise<void> {
    const { data, prodDir, prodDirectory, previousSha, previousEnvVars, deployStarted, appDataReplaced } = deploy;
    if (!data.isFirstPublish && prodDir && prodDirectory && previousSha) {
      try {
        if (appDataReplaced) {
          await this.projectService.stopPodForDeploy(data.projectEnvironmentId);
          await restoreReplacedAppData(prodDir, data.publishJobId);
        }
        await keepingAppDetails(prodDir, () => this.git.resetHard(prodDir, previousSha));
        if (previousEnvVars) {
          await this.restoreEnvFile(prodDir, previousEnvVars);
        }
        if (deployStarted) {
          await this.projectService.recreatePodForDeploy(data.projectEnvironmentId, POD_READY_TIMEOUT_MS);
          await this.projectService.finishPublishDeploy(data.projectEnvironmentId, previousSha);
        }
        await clearEnvJsonBackup(this.storageMountPath, prodDirectory).catch(() => undefined);
      } catch (rollbackErr) {
        this.logger.warn(
          `Rollback of ${data.projectEnvironmentId} to ${previousSha} failed: ${(rollbackErr as Error).message}`
        );
        if (deployStarted) {
          await this.projectService.failPublishDeploy(data.projectEnvironmentId).catch(() => undefined);
        }
      }
    } else if (data.isFirstPublish) {
      await this.projectService.failPublishDeploy(data.projectEnvironmentId).catch((patchErr) => {
        this.logger.warn(
          `Failed to mark environment ${data.projectEnvironmentId} as failed: ${(patchErr as Error).message}`
        );
      });
    }
  }

  private async syncIncremental(devDir: string, prodDir: string, sha: string): Promise<void> {
    if (await this.git.isRepo(prodDir)) {
      try {
        await this.git.fetchOrigin(prodDir);
        await this.git.resetHard(prodDir, sha);
        return;
      } catch (err) {
        this.logger.warn(
          `Incremental sync of ${prodDir} failed, rebuilding its git directory: ${(err as Error).message}`
        );
      }
    } else {
      this.logger.warn(`Unhealthy git repository at ${prodDir}, rebuilding its git directory`);
    }
    await this.rebuildGitDir(devDir, prodDir);
    await this.git.resetHard(prodDir, sha);
  }

  private async rebuildGitDir(devDir: string, prodDir: string): Promise<void> {
    const cloneDir = path.join(path.dirname(prodDir), `.${path.basename(prodDir)}.git-rebuild`);
    await rm(cloneDir, { recursive: true, force: true });
    await this.git.cloneNoCheckout(devDir, cloneDir);
    await rm(path.join(prodDir, '.git'), { recursive: true, force: true });
    await mkdir(prodDir, { recursive: true });
    await rename(path.join(cloneDir, '.git'), path.join(prodDir, '.git'));
    await rm(cloneDir, { recursive: true, force: true });
  }

  private async reconcileSchedules(
    projectId: string,
    projectEnvironmentId: string,
    tenantId: string,
    scheduleIds: string[]
  ): Promise<void> {
    const devSchedules =
      scheduleIds.length === 0
        ? []
        : await db
            .select()
            .from(projectSchedules)
            .where(
              and(
                eq(
                  projectSchedules.projectEnvironmentId,
                  this.projectEnvironmentService.defaultEnvironmentId(projectId)
                ),
                inArray(projectSchedules.id, scheduleIds)
              )
            );

    await this.scheduleService.setForEnvironment(
      projectId,
      projectEnvironmentId,
      tenantId,
      devSchedules.map((schedule) => ({
        name: schedule.name,
        cronPattern: schedule.cronPattern,
        targetPath: schedule.targetPath,
        method: schedule.method,
        body: schedule.body ?? undefined,
        headers: isStringRecord(schedule.headers) ? schedule.headers : undefined,
        isActive: schedule.isActive,
      }))
    );
  }

  private async writeEnvFile(
    directory: string,
    variables: Record<string, string>,
    isFirstPublish: boolean
  ): Promise<void> {
    const existing = isFirstPublish ? {} : await this.publishService.readEnvFile(directory);
    const merged = { ...existing, ...variables };
    const target = path.join(this.storageMountPath, directory, 'app', 'opsiforce.env.json');
    await writeJsonAtomic(target, merged);
  }

  private async restoreEnvFile(prodDir: string, variables: Record<string, string>): Promise<void> {
    const target = path.join(prodDir, 'app', 'opsiforce.env.json');
    await writeJsonAtomic(target, variables);
  }

  private async setStatus(
    jobId: string,
    status: PublishStatus,
    extra?: Partial<typeof projectPublishJobs.$inferInsert>
  ): Promise<void> {
    const [row] = await db
      .update(projectPublishJobs)
      .set({ status, ...extra, updatedAt: new Date() })
      .where(eq(projectPublishJobs.id, jobId))
      .returning();
    if (row) await this.projectEvents.publish(row.projectId);
  }
}

type FailureMessages = Partial<Record<PublishPhase, string>>;

const RESTORE_FAILURE_MESSAGE: FailureMessages = {
  [PublishStatus.Swapping]: "Couldn't put the backup back. Nothing was changed.",
  [PublishStatus.Building]: "The app couldn't start from the backup. Nothing was changed.",
  [PublishStatus.Migrating]: "The app started from the backup but didn't come online in time. Nothing was changed.",
};

const PUBLISH_FAILURE_MESSAGE: FailureMessages = {
  [BACKING_UP]: "Couldn't back up the environment. Nothing was changed.",
  [PublishStatus.Committing]: "Couldn't save the latest changes from Development. Please try again.",
  [PublishStatus.Swapping]: "Couldn't prepare the new version of your app. Please try again.",
  [PublishStatus.Building]: "The app couldn't start. Please try again in a few minutes.",
  [PublishStatus.Migrating]: "The app started but didn't come online in time. Please try again.",
};

function userFacingPublishError(err: unknown, phase: PublishPhase, messages: FailureMessages): string {
  if (err instanceof PublishCancelledError) return 'Publish cancelled.';
  if (err instanceof ConflictException) {
    const refusal = err.getResponse();
    if (typeof refusal === 'object' && 'message' in refusal && typeof refusal.message === 'string')
      return refusal.message;
  }
  if (err instanceof PodStartupFailedError) {
    if (err.reason === 'Unschedulable') {
      return 'Not enough capacity to start the app right now. Please try again in a few minutes.';
    }
    if (err.reason === 'ImagePullBackOff') {
      return "The app image couldn't be loaded. Please try again in a few minutes.";
    }
    return 'The app failed to start. Please try again.';
  }

  const message = err instanceof Error ? err.message : String(err);
  if (/not ready after \d+ms/i.test(message)) {
    return 'The app took too long to start. Please try again in a few minutes.';
  }
  if (message.includes('did not become ready within the deploy window')) {
    return "The app started but didn't come online in time. Please try again.";
  }
  if (message.includes('No active LLM virtual keys')) {
    return 'This environment is missing its LLM credentials. Please reconfigure it and try again.';
  }

  return messages[phase] ?? 'Publishing failed unexpectedly. Please try again.';
}
