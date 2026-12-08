import { chmod, copyFile, lstat, mkdir, readdir, readlink, symlink } from 'node:fs/promises';
import path from 'node:path';
import { restoreOwner, type FileOwner } from './fs';

export async function copyTree(source: string, target: string): Promise<void> {
  const stats = await lstat(source);
  const owner: FileOwner = { uid: stats.uid, gid: stats.gid };
  if (stats.isDirectory()) {
    await mkdir(target, { recursive: true });
    for (const child of await readdir(source)) {
      await copyTree(path.join(source, child), path.join(target, child));
    }
    await restoreOwner(target, owner);
    await chmod(target, stats.mode);
    return;
  }
  if (stats.isSymbolicLink()) {
    await symlink(await readlink(source), target);
    await restoreOwner(target, owner);
    return;
  }
  if (!stats.isFile()) return;
  await copyFile(source, target);
  await restoreOwner(target, owner);
  await chmod(target, stats.mode);
}
