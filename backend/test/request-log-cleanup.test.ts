import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ConfigService } from '@nestjs/config';
import type { Job } from 'bullmq';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  REQUEST_LOG_CLEANUP_BATCH_SIZE,
  RequestLogCleanupProcessor,
} from '../src/cleanup/request-log-cleanup.processor';
import { createDomainTestingModule, type DomainTestHarness } from './support/domain';

const volume = vi.hoisted(() => ({ nearlyFull: false }));

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return {
    ...actual,
    statfs: async (target: string) => {
      const stats = await actual.statfs(target);
      return volume.nearlyFull ? { ...stats, bavail: 0 } : stats;
    },
  };
});

let harness: DomainTestHarness;
let storageMountPath: string;

beforeAll(async () => {
  harness = await createDomainTestingModule();
  storageMountPath = mkdtempSync(path.join(tmpdir(), 'request-log-cleanup-'));
});

afterAll(async () => {
  await harness.close();
  rmSync(storageMountPath, { recursive: true, force: true });
});

function runCleanup(): Promise<void> {
  const settings: Record<string, unknown> = { storageMountPath, requestLogRetentionDays: 3 };
  const config = { getOrThrow: (key: string) => settings[key] } as unknown as ConfigService;
  return new RequestLogCleanupProcessor(config).process({} as Job);
}

async function requestLogOfNewProject(schema: string): Promise<DatabaseSync> {
  const tenant = await harness.tenants.getOrCreateTenant(`request-log-${Date.now()}-${Math.random()}`);
  const project = await harness.projects.create({ title: 'Request log' }, tenant.id);
  const environment = await harness.projectEnvironments.findById(project.id);
  const dataDirectory = path.join(storageMountPath, environment.directory, 'data');
  mkdirSync(dataDirectory, { recursive: true });
  const database = new DatabaseSync(path.join(dataDirectory, 'database.db'));
  database.exec(schema);
  return database;
}

const APP_REQUESTS = `CREATE TABLE app_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  method TEXT NOT NULL,
  url TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`;

it('deletes requests past the retention in batches and keeps newer ones', async () => {
  const database = await requestLogOfNewProject(APP_REQUESTS);
  const insert = database.prepare(
    "INSERT INTO app_requests (method, url, created_at) VALUES ('GET', ?, datetime('now', ?))"
  );
  const expired = REQUEST_LOG_CLEANUP_BATCH_SIZE * 2 + 345;
  for (let index = 0; index < expired; index++) insert.run(`/old/${index}`, `-${4 + (index % 20)} days`);
  insert.run('/kept/two-days', '-2 days');
  insert.run('/kept/now', '-0 days');
  const location = database.location() as string;
  database.close();

  await runCleanup();

  const cleaned = new DatabaseSync(location);
  const urls = cleaned.prepare('SELECT url FROM app_requests ORDER BY id').all() as { url: string }[];
  expect(urls.map((row) => row.url)).toEqual(['/kept/two-days', '/kept/now']);
  cleaned.close();
});

it('leaves a database without a request log untouched', async () => {
  const database = await requestLogOfNewProject(
    "CREATE TABLE process_logs (id INTEGER PRIMARY KEY, line TEXT, created_at TEXT); INSERT INTO process_logs (line, created_at) VALUES ('old', datetime('now', '-9 days'))"
  );

  await runCleanup();

  expect(database.prepare('SELECT COUNT(*) AS count FROM process_logs').get()).toEqual({ count: 1 });
  database.close();
});

function fillWithExpiredRequests(database: DatabaseSync): void {
  const insert = database.prepare(
    "INSERT INTO app_requests (method, url, created_at) VALUES ('GET', ?, datetime('now', '-9 days'))"
  );
  for (let index = 0; index < 2000; index++) insert.run(`/old/${index}/${'x'.repeat(2000)}`);
}

function pragma(database: DatabaseSync, name: string): number {
  return Object.values(database.prepare(`PRAGMA ${name}`).get() as Record<string, number>)[0];
}

it('converts an older request log in place, keeping its other tables and its id high-water mark', async () => {
  const database = await requestLogOfNewProject(
    `${APP_REQUESTS}; CREATE TABLE process_logs (id INTEGER PRIMARY KEY, line TEXT); INSERT INTO process_logs (line) VALUES ('kept')`
  );
  fillWithExpiredRequests(database);
  const pagesBefore = pragma(database, 'page_count');
  const location = database.location() as string;
  const inodeBefore = statSync(location).ino;

  await runCleanup();

  database.prepare("INSERT INTO app_requests (method, url) VALUES ('GET', '/next')").run();
  expect(database.prepare("SELECT id FROM app_requests WHERE url = '/next'").get()).toEqual({ id: 2001 });
  expect(database.prepare('SELECT line FROM process_logs').all()).toEqual([{ line: 'kept' }]);
  database.close();
  const reopened = new DatabaseSync(location);
  expect(pragma(reopened, 'auto_vacuum')).toBe(2);
  expect(pragma(reopened, 'page_count')).toBeLessThan(pagesBefore / 100);
  reopened.close();
  expect(statSync(location).ino).toBe(inodeBefore);
});

it('gives the deleted space of an incremental request log back', async () => {
  const database = await requestLogOfNewProject(`PRAGMA auto_vacuum = INCREMENTAL; ${APP_REQUESTS}`);
  fillWithExpiredRequests(database);
  const pagesBefore = pragma(database, 'page_count');

  await runCleanup();

  expect(pragma(database, 'freelist_count')).toBe(0);
  expect(pragma(database, 'page_count')).toBeLessThan(pagesBefore / 100);
  database.close();
});

it('defers converting an older request log when the volume lacks room for it', async () => {
  const database = await requestLogOfNewProject(APP_REQUESTS);
  fillWithExpiredRequests(database);
  const location = database.location() as string;
  database.close();
  volume.nearlyFull = true;

  await runCleanup().finally(() => {
    volume.nearlyFull = false;
  });

  const cleaned = new DatabaseSync(location);
  expect(cleaned.prepare('SELECT COUNT(*) AS count FROM app_requests').get()).toEqual({ count: 0 });
  expect(pragma(cleaned, 'auto_vacuum')).toBe(0);
  cleaned.close();
});
