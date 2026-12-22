import { ConflictException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import crypto from 'crypto';
import { lstat, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../db';
import { projectEnvironmentBackups, users, type JsonValue } from '../../db/schema';
import { copyTree } from '../common/copy-tree';
import { writeJsonAtomic } from '../common/fs';
import { GitService } from '../git/git.service';
import {
  BACKED_UP_SOURCE_FILE,
  BACKED_UP_VARIABLES_FILE,
  discardPendingBackup,
  isBackupOf,
  keptBackupPath,
  pendingBackupPath,
  promotePendingBackup,
  removeBackupFiles,
  sealBackup,
  startPendingBackup,
} from './publish-backup.files';

const APP_DATA = path.join('app', 'data');

export interface PublishBackupView {
  createdAt: Date;
  createdBy: string | null;
  sizeBytes: number;
}

export interface OpenedPublishBackup {
  directory: string;
  sourceFile: string;
  commitSha: string;
  variables: Record<string, string>;
  state: JsonValue;
}

@Injectable()
export class PublishBackups {
  private readonly storageMountPath: string;

  constructor(
    configService: ConfigService,
    private readonly git: GitService
  ) {
    this.storageMountPath = configService.getOrThrow<string>('storageMountPath');
  }

  async viewsOf(projectEnvironmentIds: readonly string[]): Promise<Map<string, PublishBackupView>> {
    if (projectEnvironmentIds.length === 0) return new Map();
    const rows = await db
      .select({
        projectEnvironmentId: projectEnvironmentBackups.projectEnvironmentId,
        createdAt: projectEnvironmentBackups.createdAt,
        sizeBytes: projectEnvironmentBackups.sizeBytes,
        displayName: users.displayName,
        email: users.email,
      })
      .from(projectEnvironmentBackups)
      .leftJoin(users, eq(users.id, projectEnvironmentBackups.createdBy))
      .where(inArray(projectEnvironmentBackups.projectEnvironmentId, [...projectEnvironmentIds]));
    return new Map(
      rows.map((row) => [
        row.projectEnvironmentId,
        { createdAt: row.createdAt, createdBy: row.displayName ?? row.email, sizeBytes: row.sizeBytes },
      ])
    );
  }

  async recordsOf(projectEnvironmentId: string): Promise<JsonValue | undefined> {
    const [row] = await db
      .select({ state: projectEnvironmentBackups.state })
      .from(projectEnvironmentBackups)
      .where(eq(projectEnvironmentBackups.projectEnvironmentId, projectEnvironmentId));
    return row?.state;
  }

  async exists(projectEnvironmentId: string): Promise<boolean> {
    const [row] = await db
      .select({ id: projectEnvironmentBackups.id })
      .from(projectEnvironmentBackups)
      .where(eq(projectEnvironmentBackups.projectEnvironmentId, projectEnvironmentId));
    return !!row;
  }

  async prepare(backup: {
    projectEnvironmentId: string;
    workspace: string;
    commitSha: string;
    variables: Record<string, string>;
  }): Promise<void> {
    const pending = await startPendingBackup(this.storageMountPath, backup.projectEnvironmentId);
    await writeJsonAtomic(path.join(pending, BACKED_UP_VARIABLES_FILE), backup.variables);
    await this.git.bundleCommit(backup.workspace, backup.commitSha, path.join(pending, BACKED_UP_SOURCE_FILE));
    const appData = path.join(backup.workspace, APP_DATA);
    if (await holds(appData)) await copyTree(appData, path.join(pending, APP_DATA));
    else await mkdir(path.join(pending, APP_DATA), { recursive: true });
  }

  async keep(backup: {
    projectEnvironmentId: string;
    publishJobId: string;
    commitSha: string;
    state: JsonValue;
    createdBy: string | null;
  }): Promise<void> {
    const pending = pendingBackupPath(this.storageMountPath, backup.projectEnvironmentId);
    const { bytes } = await sealBackup(pending, { publishJobId: backup.publishJobId, commitSha: backup.commitSha });
    const kept = {
      publishJobId: backup.publishJobId,
      commitSha: backup.commitSha,
      sizeBytes: bytes,
      state: backup.state,
      createdBy: backup.createdBy,
      createdAt: new Date(),
    };
    await db.transaction(async (tx) => {
      await tx
        .insert(projectEnvironmentBackups)
        .values({ id: crypto.randomUUID(), projectEnvironmentId: backup.projectEnvironmentId, ...kept })
        .onConflictDoUpdate({ target: projectEnvironmentBackups.projectEnvironmentId, set: kept });
      await promotePendingBackup(this.storageMountPath, backup.projectEnvironmentId);
    });
  }

  async discardPending(projectEnvironmentId: string): Promise<void> {
    await discardPendingBackup(this.storageMountPath, projectEnvironmentId);
  }

  async open(projectEnvironmentId: string): Promise<OpenedPublishBackup> {
    const [row] = await db
      .select({
        publishJobId: projectEnvironmentBackups.publishJobId,
        commitSha: projectEnvironmentBackups.commitSha,
        state: projectEnvironmentBackups.state,
      })
      .from(projectEnvironmentBackups)
      .where(eq(projectEnvironmentBackups.projectEnvironmentId, projectEnvironmentId));
    const directory = keptBackupPath(this.storageMountPath, projectEnvironmentId);
    if (!row || !(await isBackupOf(directory, row.publishJobId))) {
      throw new ConflictException({ code: 'backup-missing', message: 'Backup is missing or incomplete' });
    }
    const variables = JSON.parse(await readFile(path.join(directory, BACKED_UP_VARIABLES_FILE), 'utf8')) as Record<
      string,
      string
    >;
    return {
      directory,
      sourceFile: path.join(directory, BACKED_UP_SOURCE_FILE),
      commitSha: row.commitSha,
      variables,
      state: row.state,
    };
  }

  async remove(projectEnvironmentId: string): Promise<void> {
    await db
      .delete(projectEnvironmentBackups)
      .where(eq(projectEnvironmentBackups.projectEnvironmentId, projectEnvironmentId));
    await removeBackupFiles(this.storageMountPath, projectEnvironmentId);
  }
}

async function holds(directory: string): Promise<boolean> {
  return lstat(directory).then(
    () => true,
    () => false
  );
}
