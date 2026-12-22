import { sql } from 'drizzle-orm';
import type { DrizzleDB } from '../../db';
import type { LimitKey } from '../limit/limit.types';

export type DbExecutor = DrizzleDB | Parameters<Parameters<DrizzleDB['transaction']>[0]>[0];

const PROJECT_GIT_NAMESPACE = 'opsiforce:project-git';
const AGENT_INACTIVITY_CLEANUP_NAMESPACE = 'opsiforce:agent-inactivity-cleanup';
const ENVIRONMENT_SESSION_NAMESPACE = 'opsiforce:environment-session';
const AGENT_TEMPLATE_NAMESPACE = 'opsiforce:agent-template';
const SCHEDULE_DELIVERY_NAMESPACE = 'opsiforce:schedule-delivery';
const SCHEDULE_CLOCK_NAMESPACE = 'opsiforce:schedule-clock';
const TENANT_LIMIT_NAMESPACE = 'opsiforce:tenant-limit';
const TENANT_MODEL_PROVIDERS_NAMESPACE = 'opsiforce:tenant-model-providers';
const PLATFORM_MODEL_PROVIDERS_NAMESPACE = 'opsiforce:platform-model-providers';
const CUSTOM_DOMAIN_HOSTNAME_NAMESPACE = 'opsiforce:custom-domain-hostname';
const METER_SETTING_NAMESPACE = 'opsiforce:meter-setting';
const LOCK_NOT_AVAILABLE = '55P03';

export class LockNotAvailable extends Error {
  constructor(resource: string) {
    super(`Could not acquire the lock on ${resource} in time`);
    this.name = 'LockNotAvailable';
  }
}

export async function lockProjectGit(executor: DbExecutor, projectId: string): Promise<void> {
  await executor.execute(sql`select pg_advisory_xact_lock(hashtext(${PROJECT_GIT_NAMESPACE}), hashtext(${projectId}))`);
}

export async function lockAgentInactivityCleanup(
  executor: DbExecutor,
  agentId: string,
  tenantId: string | null
): Promise<void> {
  await executor.execute(
    sql`select pg_advisory_xact_lock(hashtext(${AGENT_INACTIVITY_CLEANUP_NAMESPACE}), hashtext(${`${agentId}:${tenantId ?? 'platform'}`}))`
  );
}

export async function lockAgentTemplate(executor: DbExecutor, agentId: string): Promise<void> {
  await executor.execute(
    sql`select pg_advisory_xact_lock(hashtext(${AGENT_TEMPLATE_NAMESPACE}), hashtext(${agentId}))`
  );
}

export async function tryLockAgentTemplate(executor: DbExecutor, agentId: string): Promise<boolean> {
  const [row] = await executor.execute<{ locked: boolean }>(
    sql`select pg_try_advisory_xact_lock(hashtext(${AGENT_TEMPLATE_NAMESPACE}), hashtext(${agentId})) as locked`
  );
  return row?.locked === true;
}

export async function lockScheduleClock(executor: DbExecutor, scheduleId: string): Promise<void> {
  await executor.execute(
    sql`select pg_advisory_xact_lock(hashtext(${SCHEDULE_CLOCK_NAMESPACE}), hashtext(${scheduleId}))`
  );
}

export async function lockScheduleDelivery(executor: DbExecutor, scheduleId: string): Promise<void> {
  await executor.execute(
    sql`select pg_advisory_xact_lock(hashtext(${SCHEDULE_DELIVERY_NAMESPACE}), hashtext(${scheduleId}))`
  );
}

export async function tryLockScheduleDelivery(executor: DbExecutor, scheduleId: string): Promise<boolean> {
  const [row] = await executor.execute<{ locked: boolean }>(
    sql`select pg_try_advisory_xact_lock(hashtext(${SCHEDULE_DELIVERY_NAMESPACE}), hashtext(${scheduleId})) as locked`
  );
  return row?.locked === true;
}

export async function lockTenantLimit(executor: DbExecutor, tenantId: string, limitKey: LimitKey): Promise<void> {
  await executor.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`${TENANT_LIMIT_NAMESPACE}:${limitKey}`}), hashtext(${tenantId}))`
  );
}

export async function lockTenantModelProviders(executor: DbExecutor, tenantId: string): Promise<void> {
  await executor.execute(
    sql`select pg_advisory_xact_lock(hashtext(${TENANT_MODEL_PROVIDERS_NAMESPACE}), hashtext(${tenantId}))`
  );
}

export async function lockPlatformModelProviders(executor: DbExecutor): Promise<void> {
  await executor.execute(sql`select pg_advisory_xact_lock(hashtext(${PLATFORM_MODEL_PROVIDERS_NAMESPACE}))`);
}

export async function lockPlatformModelProvidersShared(executor: DbExecutor): Promise<void> {
  await executor.execute(sql`select pg_advisory_xact_lock_shared(hashtext(${PLATFORM_MODEL_PROVIDERS_NAMESPACE}))`);
}

export async function lockCustomDomainHostname(executor: DbExecutor, hostname: string): Promise<void> {
  await executor.execute(
    sql`select pg_advisory_xact_lock(hashtext(${CUSTOM_DOMAIN_HOSTNAME_NAMESPACE}), hashtext(${hostname}))`
  );
}

export async function lockMeterSetting(
  executor: DbExecutor,
  setting: { scope: string; scopeId: string | null; meter: string; setting: string }
): Promise<void> {
  await executor.execute(
    sql`select pg_advisory_xact_lock(hashtext(${METER_SETTING_NAMESPACE}), hashtext(${`${setting.scope}:${setting.scopeId ?? ''}:${setting.meter}:${setting.setting}`}))`
  );
}

export async function lockEnvironmentSession(
  executor: DbExecutor,
  environmentId: string,
  timeoutMs: number
): Promise<void> {
  const bounded = Math.max(1, Math.floor(timeoutMs));
  await executor.execute(sql`select set_config('lock_timeout', ${String(bounded)}, true)`);
  try {
    await executor.execute(
      sql`select pg_advisory_xact_lock(hashtext(${ENVIRONMENT_SESSION_NAMESPACE}), hashtext(${environmentId}))`
    );
  } catch (error) {
    if (isLockTimeout(error)) throw new LockNotAvailable(`environment ${environmentId}`);
    throw error;
  }
}

function isLockTimeout(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ((current as Error & { code?: string }).code === LOCK_NOT_AVAILABLE) return true;
  }
  return false;
}
