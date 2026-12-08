import { lstat, mkdir, readFile, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { writeJsonAtomic } from '../common/fs';

const PUBLISH_BACKUPS = 'publish-backups';
const MANIFEST_FILE = 'manifest.json';
export const BACKED_UP_VARIABLES_FILE = 'env.json';
export const BACKED_UP_SOURCE_FILE = 'source.bundle';

export interface PublishBackupManifest {
  publishJobId: string;
  commitSha: string;
  files: number;
  bytes: number;
}

export function keptBackupDirectory(projectEnvironmentId: string): string {
  return path.posix.join(PUBLISH_BACKUPS, projectEnvironmentId);
}

export function keptBackupPath(storageMountPath: string, projectEnvironmentId: string): string {
  return path.join(storageMountPath, keptBackupDirectory(projectEnvironmentId));
}

export function pendingBackupPath(storageMountPath: string, projectEnvironmentId: string): string {
  return path.join(storageMountPath, PUBLISH_BACKUPS, `.${projectEnvironmentId}.pending`);
}

function supersededBackupPath(storageMountPath: string, projectEnvironmentId: string): string {
  return path.join(storageMountPath, PUBLISH_BACKUPS, `.${projectEnvironmentId}.superseded`);
}

export async function startPendingBackup(storageMountPath: string, projectEnvironmentId: string): Promise<string> {
  const pending = pendingBackupPath(storageMountPath, projectEnvironmentId);
  await rm(pending, { recursive: true, force: true });
  await mkdir(pending, { recursive: true });
  return pending;
}

export async function discardPendingBackup(storageMountPath: string, projectEnvironmentId: string): Promise<void> {
  await rm(pendingBackupPath(storageMountPath, projectEnvironmentId), { recursive: true, force: true });
}

export async function sealBackup(
  directory: string,
  backup: { publishJobId: string; commitSha: string }
): Promise<PublishBackupManifest> {
  const manifest = { ...backup, ...(await contentsOf(directory)) };
  await writeJsonAtomic(path.join(directory, MANIFEST_FILE), manifest);
  return manifest;
}

export async function isBackupOf(directory: string, publishJobId: string): Promise<boolean> {
  const manifest = await readFile(path.join(directory, MANIFEST_FILE), 'utf8')
    .then((raw) => JSON.parse(raw) as PublishBackupManifest)
    .catch(() => null);
  if (!manifest || manifest.publishJobId !== publishJobId) return false;
  const held = await contentsOf(directory);
  return held.files === manifest.files && held.bytes === manifest.bytes;
}

export async function promotePendingBackup(storageMountPath: string, projectEnvironmentId: string): Promise<void> {
  const kept = keptBackupPath(storageMountPath, projectEnvironmentId);
  const superseded = supersededBackupPath(storageMountPath, projectEnvironmentId);
  await rm(superseded, { recursive: true, force: true });
  await rename(kept, superseded).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;
  });
  await rename(pendingBackupPath(storageMountPath, projectEnvironmentId), kept).catch(async (err) => {
    await rename(superseded, kept).catch(() => undefined);
    throw err;
  });
  await rm(superseded, { recursive: true, force: true });
}

export async function removeBackupFiles(storageMountPath: string, projectEnvironmentId: string): Promise<void> {
  await Promise.all(
    [keptBackupPath, pendingBackupPath, supersededBackupPath].map((pathOf) =>
      rm(pathOf(storageMountPath, projectEnvironmentId), { recursive: true, force: true })
    )
  );
}

async function contentsOf(directory: string, isBackupRoot = true): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const nested = await contentsOf(entryPath, false);
      files += nested.files;
      bytes += nested.bytes;
    } else if (!isBackupRoot || entry.name !== MANIFEST_FILE) {
      files += 1;
      if (entry.isFile()) bytes += (await lstat(entryPath)).size;
    }
  }
  return { files, bytes };
}
