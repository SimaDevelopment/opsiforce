import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inject } from 'vitest';
import { workerRedisUrl } from '../support/redis';
import { workerDatabaseUrl } from './workers';

const poolId = Number(process.env.VITEST_POOL_ID ?? '1');
const workerCount = inject('workerCount');

if (!Number.isInteger(poolId) || poolId < 1 || poolId > workerCount) {
  throw new Error(
    `VITEST_POOL_ID ${process.env.VITEST_POOL_ID} has no database: only ${workerCount} were created. Vitest resolved a higher maxWorkers than globalSetup cloned databases for.`
  );
}

process.env.DATABASE_URL = workerDatabaseUrl(inject('databaseUrl'), poolId);
process.env.REDIS_URL = workerRedisUrl(inject('redisUrl'), poolId);
process.env.NODE_ENV ??= 'test';
process.env.K8S_NAMESPACE ??= 'opsiforce-test';
process.env.STORAGE_TYPE ??= 'hostPath';
process.env.EXTERNAL_SERVICES_ENCRYPTION_KEY ??= 'e'.repeat(64);
process.env.OPSIFORCE_PUBLIC_URL ??= 'https://opsiforce.test';
process.env.OAUTH_PROVIDERS_MAY_BE_INTERNAL ??= 'true';
const storageMountPath = process.env.STORAGE_MOUNT_PATH ?? path.join(tmpdir(), `opsiforce-test-storage-${poolId}`);
mkdirSync(path.join(storageMountPath, 'projects'), { recursive: true });
process.env.STORAGE_MOUNT_PATH = storageMountPath;
