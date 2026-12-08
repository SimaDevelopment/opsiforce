import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import crypto from 'crypto';
import path from 'node:path';
import { db } from '../../db';
import { projectDuplicateJobs, projectEnvironments, projectPublishJobs, projectSchedules } from '../../db/schema';
import { readEnvJson } from '../common/env-file';
import { ProjectConfigurationBackups, ProjectConfigurationCarry } from '../external-services';
import type { TargetRecordsSnapshot } from './target-records';
import { ProjectService } from '../project/project.service';
import { lockProjectGit, type DbExecutor } from '../common/locks';
import { EnvironmentService } from '../environment/environment.service';
import { ProjectEnvironmentService } from '../project-environment/project-environment.service';
import { PublicUrlService } from '../project-environment/public-url.service';
import { ProjectStatus } from '../project/project.types';
import { ACTIVE_DUPLICATE_STATUSES } from '../project/project-duplicate.types';
import {
  ACTIVE_PUBLISH_STATUSES,
  PROJECT_PUBLISH_QUEUE,
  PublishDto,
  PublishFormResponse,
  PublishJobData,
  PublishJobKind,
  PublishJobResponse,
  PublishReportLine,
  PublishStatus,
  PublishTarget,
} from './publish.types';
import { holdsAppData } from './app-data';
import { PublishCancellations } from './publish-cancellations';
import { ProjectEventsService } from '../project/project-events.service';
import { PublishBackups } from '../publish-backup/publish-backups';
import { DIRECTORY_USAGE_STRATEGY, type DirectoryUsageStrategy } from '../storage/directory-usage.strategy';

const PUBLISH_IN_PROGRESS =
  'A publish is already in progress for this environment. To publish again now, open its progress card and cancel it.';

@Injectable()
export class PublishService implements OnApplicationBootstrap {
  private readonly logger = new Logger(PublishService.name);
  private readonly storageMountPath: string;
  private readonly platformVersion: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly environmentService: EnvironmentService,
    private readonly projectEnvironmentService: ProjectEnvironmentService,
    private readonly publicUrls: PublicUrlService,
    private readonly projectService: ProjectService,
    private readonly projectConfigurationCarry: ProjectConfigurationCarry,
    private readonly projectEvents: ProjectEventsService,
    private readonly cancellations: PublishCancellations,
    private readonly backups: PublishBackups,
    private readonly backedUpConfigurations: ProjectConfigurationBackups,
    @Inject(DIRECTORY_USAGE_STRATEGY) private readonly directoryUsage: DirectoryUsageStrategy,
    @InjectQueue(PROJECT_PUBLISH_QUEUE)
    private readonly queue: Queue<PublishJobData>
  ) {
    this.storageMountPath = this.configService.getOrThrow<string>('storageMountPath');
    this.platformVersion = this.configService.get<string>('platformVersion', '0.1.0');
  }

  async onApplicationBootstrap(): Promise<void> {
    const alreadyDeployed = await db
      .select({ id: projectPublishJobs.id, projectEnvironmentId: projectPublishJobs.projectEnvironmentId })
      .from(projectPublishJobs)
      .innerJoin(projectEnvironments, eq(projectEnvironments.id, projectPublishJobs.projectEnvironmentId))
      .where(
        and(
          eq(projectPublishJobs.status, PublishStatus.Migrating),
          eq(projectEnvironments.status, ProjectStatus.Active),
          eq(projectEnvironments.deployedCommitSha, projectPublishJobs.commitSha)
        )
      );
    if (alreadyDeployed.length > 0) {
      await db
        .update(projectPublishJobs)
        .set({ status: PublishStatus.Done, completedAt: new Date(), updatedAt: new Date() })
        .where(
          inArray(
            projectPublishJobs.id,
            alreadyDeployed.map((row) => row.id)
          )
        );
      this.logger.warn(
        `Marked ${alreadyDeployed.length} interrupted publish job(s) as done on startup: their deploys had already completed`
      );
    }

    const stranded = await db
      .update(projectPublishJobs)
      .set({
        status: PublishStatus.Failed,
        error: 'Publish interrupted by a server restart',
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(inArray(projectPublishJobs.status, ACTIVE_PUBLISH_STATUSES))
      .returning({ id: projectPublishJobs.id, projectEnvironmentId: projectPublishJobs.projectEnvironmentId });
    if (stranded.length > 0) {
      this.logger.warn(`Marked ${stranded.length} interrupted publish job(s) as failed on startup`);
    }
    for (const { projectEnvironmentId } of [...alreadyDeployed, ...stranded]) {
      await this.backups.discardPending(projectEnvironmentId).catch(() => undefined);
    }
  }

  async listTargets(projectId: string, tenantId: string): Promise<PublishTarget[]> {
    const registry = (await this.environmentService.listForTenant(tenantId)).filter((env) => !env.isDefault);
    const instances = await this.projectEnvironmentService.listByProjectId(projectId);
    const backups = await this.backups.viewsOf(instances.map((instance) => instance.id));

    return registry.map((env) => {
      const instance = instances.find((i) => i.environmentId === env.id);
      return {
        environmentId: env.id,
        name: env.name,
        slug: env.slug,
        description: env.description,
        projectEnvironmentId: instance?.id ?? null,
        status: instance ? instance.status : null,
        deployedCommitSha: instance?.deployedCommitSha ?? null,
        backup: (instance && backups.get(instance.id)) ?? null,
      };
    });
  }

  async getForm(projectId: string, tenantId: string, environmentId: string): Promise<PublishFormResponse> {
    const registryEnv = await this.environmentService.findForTenant(tenantId, environmentId);
    if (registryEnv.isDefault) {
      throw new BadRequestException('Cannot publish to the Development environment');
    }

    const devEnv = await this.projectEnvironmentService.findDefaultByProjectId(projectId);
    const instances = await this.projectEnvironmentService.listByProjectId(projectId);
    const instance = instances.find((i) => i.environmentId === environmentId);
    const isFirstPublish = !instance || instance.deployedCommitSha === null;

    const devVars = await this.readEnvFile(devEnv.directory);
    const prodVars = instance ? await this.readEnvFile(instance.directory) : {};

    const variables = Object.keys(devVars).map((key) => {
      const existsInTarget = !!instance && key in prodVars;
      return {
        key,
        value: existsInTarget ? prodVars[key] : devVars[key],
        devValue: devVars[key],
        isNew: !existsInTarget,
      };
    });

    const devSchedules = await db
      .select({ id: projectSchedules.id, name: projectSchedules.name })
      .from(projectSchedules)
      .where(eq(projectSchedules.projectEnvironmentId, this.projectEnvironmentService.defaultEnvironmentId(projectId)));

    const schedules = devSchedules.map((s) => ({ id: s.id, name: s.name, selected: true }));

    const services = (await this.projectConfigurationCarry.choices(devEnv.id, instance?.id ?? null)).map((choice) => ({
      id: choice.id,
      name: choice.name,
      targetHasOwn: choice.targetHasOwn,
      selected: !choice.targetHasOwn,
    }));

    return {
      environmentId,
      environmentName: registryEnv.name,
      isFirstPublish,
      developmentHasData: await holdsAppData(this.workspacePath(devEnv.directory)),
      targetDataBytes: instance && !isFirstPublish ? await this.appDataBytes(instance.directory) : null,
      variables,
      schedules,
      services,
    };
  }

  async publish(
    projectId: string,
    tenantId: string,
    dto: PublishDto,
    publisherId: string | null
  ): Promise<PublishJobResponse> {
    if (!dto || typeof dto.environmentId !== 'string') {
      throw new BadRequestException("'environmentId' is required");
    }

    const registryEnv = await this.environmentService.findForTenant(tenantId, dto.environmentId);
    if (registryEnv.isDefault) {
      throw new BadRequestException('Cannot publish to the Development environment');
    }

    if (await this.hasActiveJob(projectId, dto.environmentId)) {
      throw new ConflictException(PUBLISH_IN_PROGRESS);
    }

    if (await this.hasActiveDuplicate(projectId)) {
      throw new ConflictException('Cannot publish while a duplicate is in progress for this project');
    }

    if (dto.withData) await this.assertDataCanMove(projectId);

    const instances = await this.projectEnvironmentService.listByProjectId(projectId);
    const existing = instances.find((i) => i.environmentId === dto.environmentId);
    const isFirstPublish = !existing || existing.deployedCommitSha === null;
    const projectEnvironmentId = existing?.id ?? crypto.randomUUID();
    const takesBackup = !isFirstPublish && (dto.backup === true || dto.withData === true);
    const devEnv = await this.projectEnvironmentService.findDefaultByProjectId(projectId);

    if (!existing) {
      try {
        await this.projectEnvironmentService.create({
          id: projectEnvironmentId,
          projectId,
          environmentId: dto.environmentId,
          isDefault: false,
          directory: `projects/${projectEnvironmentId}`,
          platformVersion: this.platformVersion,
          status: ProjectStatus.Publishing,
          authMode: devEnv.authMode,
          signInProviderId: devEnv.signInProviderId,
        });
      } catch (err) {
        if (isProjectEnvironmentConflict(err)) {
          throw new ConflictException(PUBLISH_IN_PROGRESS);
        }
        throw err;
      }
    }

    if (publisherId !== null) {
      try {
        await this.projectConfigurationCarry.assertCarriable(
          { tenantId, userId: publisherId },
          devEnv.id,
          { projectId, projectEnvironmentId, environment: registryEnv.slug },
          dto.serviceIds ?? null
        );
      } catch (err) {
        if (!existing) {
          await this.dropUnadoptedTarget({
            id: projectEnvironmentId,
            projectId,
            tenantId,
            directory: `projects/${projectEnvironmentId}`,
          });
        }
        throw err;
      }
    }

    const publishJobId = crypto.randomUUID();
    try {
      await db.transaction(async (tx) => {
        await lockProjectGit(tx, projectId);
        if (await this.hasActiveDuplicate(projectId, tx)) {
          throw new ConflictException('Cannot publish while a duplicate is in progress for this project');
        }
        await tx.insert(projectPublishJobs).values({
          id: publishJobId,
          projectId,
          projectEnvironmentId,
          environmentId: dto.environmentId,
          tenantId,
          status: PublishStatus.Queued,
          takesBackup,
        });
      });
    } catch (err) {
      if (isActivePublishConflict(err)) {
        throw new ConflictException(PUBLISH_IN_PROGRESS);
      }
      throw err;
    }

    try {
      await this.queue.add(
        'publish',
        {
          takesBackup,
          publishJobId,
          projectId,
          projectEnvironmentId,
          environmentId: dto.environmentId,
          tenantId,
          isFirstPublish,
          variables: dto.variables ?? {},
          scheduleIds: dto.scheduleIds ?? [],
          serviceIds: dto.serviceIds ?? null,
          withData: dto.withData === true,
          publisherId,
          environmentSlug: registryEnv.slug,
        },
        { jobId: publishJobId, attempts: 1, removeOnComplete: true, removeOnFail: 1000 }
      );
    } catch (err) {
      await this.abandonJob(publishJobId, existing ? null : projectEnvironmentId);
      throw err;
    }

    return this.toJobResponse(publishJobId);
  }

  async restoreBackup(
    projectId: string,
    tenantId: string,
    environmentId: string,
    restorerId: string
  ): Promise<PublishJobResponse> {
    const target = await this.publishedTarget(projectId, tenantId, environmentId);
    const records = await this.backups.recordsOf(target.id);
    if (records === undefined) {
      throw new NotFoundException('This environment has no backup');
    }
    const { slug } = await this.environmentService.findForTenant(tenantId, environmentId);
    await this.backedUpConfigurations.assertRestorable(
      { tenantId, userId: restorerId },
      { projectId, projectEnvironmentId: target.id, environment: slug },
      (records as unknown as TargetRecordsSnapshot).configurations
    );
    if (await this.hasActiveJob(projectId, environmentId)) {
      throw new ConflictException(PUBLISH_IN_PROGRESS);
    }

    const publishJobId = crypto.randomUUID();
    try {
      await db.transaction(async (tx) => {
        await lockProjectGit(tx, projectId);
        if (await this.hasActiveDuplicate(projectId, tx)) {
          throw new ConflictException('Cannot restore a backup while a duplicate is in progress for this project');
        }
        await tx.insert(projectPublishJobs).values({
          id: publishJobId,
          kind: PublishJobKind.Restore,
          projectId,
          projectEnvironmentId: target.id,
          environmentId,
          tenantId,
          status: PublishStatus.Queued,
        });
      });
    } catch (err) {
      if (isActivePublishConflict(err)) {
        throw new ConflictException(PUBLISH_IN_PROGRESS);
      }
      throw err;
    }

    try {
      await this.queue.add(
        'restore',
        {
          kind: PublishJobKind.Restore,
          publishJobId,
          projectId,
          projectEnvironmentId: target.id,
          environmentId,
          tenantId,
          isFirstPublish: false,
          variables: {},
          scheduleIds: [],
          serviceIds: null,
          withData: false,
        },
        { jobId: publishJobId, attempts: 1, removeOnComplete: true, removeOnFail: 1000 }
      );
    } catch (err) {
      await this.abandonJob(publishJobId, null);
      throw err;
    }

    return this.toJobResponse(publishJobId);
  }

  async deleteBackup(projectId: string, tenantId: string, environmentId: string): Promise<void> {
    const target = await this.publishedTarget(projectId, tenantId, environmentId);
    if (await this.hasActiveJob(projectId, environmentId)) {
      throw new ConflictException('Cannot delete the backup while a publish or restore is in progress');
    }
    await this.backups.remove(target.id);
    await this.projectEvents.publish(projectId);
  }

  private async publishedTarget(projectId: string, tenantId: string, environmentId: string) {
    await this.environmentService.findForTenant(tenantId, environmentId);
    const instances = await this.projectEnvironmentService.listByProjectId(projectId);
    const target = instances.find((instance) => instance.environmentId === environmentId && !instance.isDefault);
    if (!target || target.deployedCommitSha === null) {
      throw new NotFoundException('Nothing is published to this environment');
    }
    return target;
  }

  private async appDataBytes(directory: string): Promise<number | null> {
    const appData = path.posix.join(directory, 'app', 'data');
    return (await this.directoryUsage.measure([appData])).get(appData)?.bytes ?? null;
  }

  private async assertDataCanMove(projectId: string): Promise<void> {
    const devEnv = await this.projectEnvironmentService.findDefaultByProjectId(projectId);
    if (!(await holdsAppData(this.workspacePath(devEnv.directory)))) {
      throw new BadRequestException({ code: 'no-development-data', message: 'Development has no data to copy' });
    }
    await this.projectService.assertCanHoldForDataCopy(devEnv.id);
  }

  private workspacePath(directory: string): string {
    return path.join(this.storageMountPath, directory);
  }

  private async dropUnadoptedTarget(target: {
    id: string;
    projectId: string;
    tenantId: string;
    directory: string;
  }): Promise<void> {
    await db.transaction(async (tx) => {
      await lockProjectGit(tx, target.projectId);
      const [adopted] = await tx
        .select({ id: projectPublishJobs.id })
        .from(projectPublishJobs)
        .where(eq(projectPublishJobs.projectEnvironmentId, target.id))
        .limit(1);
      if (!adopted) await this.projectEnvironmentService.delete(target, tx);
    });
  }

  private async abandonJob(jobId: string, createdEnvironmentId: string | null): Promise<void> {
    await db
      .update(projectPublishJobs)
      .set({
        status: PublishStatus.Failed,
        error: 'Failed to enqueue publish job',
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(projectPublishJobs.id, jobId))
      .catch((err) => {
        this.logger.warn(`Failed to abandon publish job ${jobId}: ${(err as Error).message}`);
      });
    if (createdEnvironmentId) {
      await this.projectEnvironmentService
        .patch(createdEnvironmentId, { status: ProjectStatus.Failed })
        .catch(() => undefined);
    }
  }

  async cancel(projectId: string, environmentId: string): Promise<PublishJobResponse> {
    const job = await this.activeJob(projectId, environmentId);
    if (!job) throw new ConflictException('No publish is in progress for this environment');
    if (job.kind === PublishJobKind.Restore) throw new ConflictException("A restore can't be cancelled");
    if (job.status === PublishStatus.Queued) {
      const [dropped] = await db
        .update(projectPublishJobs)
        .set({
          status: PublishStatus.Failed,
          error: 'Publish cancelled.',
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(projectPublishJobs.id, job.id), eq(projectPublishJobs.status, PublishStatus.Queued)))
        .returning({ id: projectPublishJobs.id });
      if (dropped) {
        await this.projectService.failPublishDeploy(job.projectEnvironmentId);
        await this.projectEvents.publish(projectId);
        return this.toJobResponse(job.id);
      }
    }
    if (!this.cancellations.cancel(job.id)) {
      throw new ConflictException("This publish can't be cancelled at this step");
    }
    return this.toJobResponse(job.id);
  }

  private async hasActiveJob(projectId: string, environmentId: string): Promise<boolean> {
    return (await this.activeJob(projectId, environmentId)) !== null;
  }

  private async activeJob(projectId: string, environmentId: string) {
    const [row] = await db
      .select({
        id: projectPublishJobs.id,
        kind: projectPublishJobs.kind,
        status: projectPublishJobs.status,
        projectEnvironmentId: projectPublishJobs.projectEnvironmentId,
      })
      .from(projectPublishJobs)
      .where(
        and(
          eq(projectPublishJobs.projectId, projectId),
          eq(projectPublishJobs.environmentId, environmentId),
          inArray(projectPublishJobs.status, ACTIVE_PUBLISH_STATUSES)
        )
      )
      .limit(1);
    return row ?? null;
  }

  private async hasActiveDuplicate(projectId: string, executor: DbExecutor = db): Promise<boolean> {
    const [row] = await executor
      .select({ id: projectDuplicateJobs.id })
      .from(projectDuplicateJobs)
      .where(
        and(
          or(eq(projectDuplicateJobs.sourceProjectId, projectId), eq(projectDuplicateJobs.targetProjectId, projectId)),
          inArray(projectDuplicateJobs.status, ACTIVE_DUPLICATE_STATUSES)
        )
      )
      .limit(1);
    return !!row;
  }

  async getLatestJob(projectId: string, environmentId: string): Promise<PublishJobResponse | null> {
    const [row] = await db
      .select()
      .from(projectPublishJobs)
      .where(and(eq(projectPublishJobs.projectId, projectId), eq(projectPublishJobs.environmentId, environmentId)))
      .orderBy(desc(projectPublishJobs.createdAt))
      .limit(1);
    return row ? this.toResponse(row) : null;
  }

  async claim(jobId: string): Promise<boolean> {
    const [claimed] = await db
      .update(projectPublishJobs)
      .set({ status: PublishStatus.Committing, startedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(projectPublishJobs.id, jobId), eq(projectPublishJobs.status, PublishStatus.Queued)))
      .returning({ projectId: projectPublishJobs.projectId });
    if (claimed) await this.projectEvents.publish(claimed.projectId);
    return !!claimed;
  }

  private async toJobResponse(jobId: string): Promise<PublishJobResponse> {
    const [row] = await db.select().from(projectPublishJobs).where(eq(projectPublishJobs.id, jobId));
    if (!row) throw new NotFoundException(`Publish job ${jobId} not found`);
    return this.toResponse(row);
  }

  private async toResponse(row: typeof projectPublishJobs.$inferSelect): Promise<PublishJobResponse> {
    const env = await this.projectEnvironmentService.findByIdOrNull(row.projectEnvironmentId);
    return {
      id: row.id,
      projectEnvironmentId: row.projectEnvironmentId,
      environmentId: row.environmentId,
      kind: row.kind,
      status: row.status as PublishStatus,
      takesBackup: row.takesBackup,
      backedUpAt: row.backedUpAt,
      commitSha: row.commitSha,
      error: row.error,
      report: row.report as PublishReportLine[],
      publicUrl: env && this.publicUrls.publicUrlOnceLive(env),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async readEnvFile(directory: string): Promise<Record<string, string>> {
    return readEnvJson(this.storageMountPath, directory);
  }
}

interface PostgresErrorFields {
  code?: string;
  constraint_name?: string;
}

function postgresError(err: unknown): PostgresErrorFields {
  const direct = err as PostgresErrorFields & { cause?: unknown };
  if (direct?.code) return direct;
  return (direct?.cause as PostgresErrorFields | undefined) ?? {};
}

function isUniqueViolation(err: unknown, constraint: string): boolean {
  const pg = postgresError(err);
  return pg.code === '23505' && pg.constraint_name === constraint;
}

function isActivePublishConflict(err: unknown): boolean {
  return isUniqueViolation(err, 'uq_project_publish_jobs_one_active');
}

function isProjectEnvironmentConflict(err: unknown): boolean {
  return isUniqueViolation(err, 'project_environments_project_id_environment_id_unique');
}
