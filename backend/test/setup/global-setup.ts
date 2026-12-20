import type { TestProject } from 'vitest/node';
import { startTestPostgres, type TestPostgres } from '../support/postgres';
import { startTestRedis, type TestRedis } from '../support/redis';

declare module 'vitest' {
  interface ProvidedContext {
    databaseUrl: string;
    redisUrl: string;
    workerCount: number;
  }
}

let postgres: TestPostgres | null = null;
let redis: TestRedis | null = null;

export async function setup(project: TestProject): Promise<void> {
  const workerCount = project.vitest.config.maxWorkers ?? 1;

  [postgres, redis] = await Promise.all([startTestPostgres(workerCount), startTestRedis(workerCount)]);
  project.provide('databaseUrl', postgres.url);
  project.provide('redisUrl', redis.url);
  project.provide('workerCount', workerCount);
}

export async function teardown(): Promise<void> {
  await Promise.all([postgres?.stop(), redis?.stop()]);
  postgres = null;
  redis = null;
}
