import { and, eq } from 'drizzle-orm';
import { db } from '../../../db';
import { externalServices } from '../../../db/schema';
import { builtOnSdkOlderThan } from '../publishing/sdk-status';
import type { RegisteredService } from '../registry/service-registry';

const recordsSwitchSdk = '2.6.0';

export interface RecordsSwitch {
  paused: boolean;
  switchable: boolean;
}

export function recordsSwitchOf(service: RegisteredService): RecordsSwitch {
  const vendored = service.home?.sdkVersion ?? null;
  const switchable = vendored !== null && !builtOnSdkOlderThan(vendored, recordsSwitchSdk);
  return { paused: switchable && (service.home?.recordsPaused ?? false), switchable };
}

export function keepsRecords(copy: RegisteredService): boolean {
  return !(copy.home?.lane === 'default' && copy.home.recordsPaused);
}

export async function saveRecordsPaused(tenantId: string, serviceId: string, paused: boolean): Promise<void> {
  await db
    .update(externalServices)
    .set({ recordsPaused: paused, updatedAt: new Date() })
    .where(and(eq(externalServices.id, serviceId), eq(externalServices.tenantId, tenantId)));
}
