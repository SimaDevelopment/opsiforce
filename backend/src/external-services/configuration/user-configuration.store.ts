import { Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, type SQL } from 'drizzle-orm';
import { db } from '../../../db';
import { externalServiceUserConfigs } from '../../../db/schema';
import type { JsonObject } from '../../common/json';
import type { RegisteredService } from '../registry/service-registry';
import type { ConfigurationValues, SealingPlaceOf } from './configuration-values';
import { revealedSecrets, type RevealedSecret, type SaveOptions } from './generated-values';
import { LevelSaves } from './level-saves';
import { readTolerantly, withoutField } from './tolerant-read';
import type { Transaction } from './transaction';

export interface UserConfigurationOwner {
  tenantId: string;
  userId: string;
  environment: 'development' | null;
}

export interface UserConfiguration {
  saved: boolean;
  values: ConfigurationValues;
  missing: string[];
}

export interface UserConfigurationChange {
  previous: UserConfiguration | null;
  current: UserConfiguration | null;
}

export interface UserConfigurationSave extends UserConfigurationChange {
  current: UserConfiguration;
  revealed: RevealedSecret[];
}

export function userPlaceOf(service: { id: string }, owner: UserConfigurationOwner): SealingPlaceOf {
  const user = `user:${owner.userId}${owner.environment ? `+${owner.environment}` : ''}`;
  return (path) => `${service.id}|${owner.tenantId}|${user}|${path}`;
}

export function userConfigurationFromStored(
  service: RegisteredService,
  stored: ConfigurationValues | undefined
): UserConfiguration {
  const read = readTolerantly(service.manifest.userForm ?? [], stored ?? {});
  return { saved: stored !== undefined, values: read.values, missing: read.missing };
}

function ownedBy(owner: UserConfigurationOwner): SQL[] {
  return [
    eq(externalServiceUserConfigs.tenantId, owner.tenantId),
    eq(externalServiceUserConfigs.userId, owner.userId),
    owner.environment === null
      ? isNull(externalServiceUserConfigs.environment)
      : eq(externalServiceUserConfigs.environment, owner.environment),
  ];
}

@Injectable()
export class UserConfigurationStore {
  constructor(private readonly levelSaves: LevelSaves) {}

  async read(service: RegisteredService, owner: UserConfigurationOwner): Promise<UserConfiguration> {
    const [row] = await db
      .select({ values: externalServiceUserConfigs.values })
      .from(externalServiceUserConfigs)
      .where(this.rowOf(service, owner));
    return userConfigurationFromStored(service, row?.values);
  }

  async readAll(
    services: readonly RegisteredService[],
    owner: UserConfigurationOwner
  ): Promise<Map<string, UserConfiguration>> {
    const rows =
      services.length === 0
        ? []
        : await db
            .select({
              serviceId: externalServiceUserConfigs.externalServiceId,
              values: externalServiceUserConfigs.values,
            })
            .from(externalServiceUserConfigs)
            .where(
              and(
                inArray(
                  externalServiceUserConfigs.externalServiceId,
                  services.map((service) => service.id)
                ),
                ...ownedBy(owner)
              )
            );
    const storedById = new Map(rows.map((row) => [row.serviceId, row.values]));
    return new Map(
      services.map((service) => [service.id, userConfigurationFromStored(service, storedById.get(service.id))])
    );
  }

  async rowIdOf(service: RegisteredService, owner: UserConfigurationOwner): Promise<string | null> {
    const [row] = await db
      .select({ id: externalServiceUserConfigs.id })
      .from(externalServiceUserConfigs)
      .where(this.rowOf(service, owner));
    return row?.id ?? null;
  }

  async storedOwners(service: RegisteredService): Promise<UserConfigurationOwner[]> {
    const rows = await db
      .select({
        tenantId: externalServiceUserConfigs.tenantId,
        userId: externalServiceUserConfigs.userId,
        environment: externalServiceUserConfigs.environment,
      })
      .from(externalServiceUserConfigs)
      .where(eq(externalServiceUserConfigs.externalServiceId, service.id));
    return rows.map((row) => ({
      tenantId: row.tenantId,
      userId: row.userId,
      environment: row.environment === 'development' ? 'development' : null,
    }));
  }

  async saveAndReport(
    service: RegisteredService,
    owner: UserConfigurationOwner,
    submitted: unknown,
    options: SaveOptions = {}
  ): Promise<UserConfigurationSave> {
    return db.transaction(async (tx) => {
      const stored = await this.storedForUpdate(tx, service, owner);
      const saved = await this.levelSaves.submitted(tx, {
        serviceId: service.id,
        level: 'user',
        form: service.manifest.userForm ?? [],
        stored,
        submitted,
        placeOf: userPlaceOf(service, owner),
        options,
        write: (next) => this.write(tx, service, owner, next.values as JsonObject),
      });
      return {
        previous: stored ? userConfigurationFromStored(service, stored) : null,
        current: userConfigurationFromStored(service, saved.values),
        revealed: revealedSecrets(saved.generated),
      };
    });
  }

  async lockedValues(
    tx: Transaction,
    service: RegisteredService,
    owner: UserConfigurationOwner
  ): Promise<ConfigurationValues> {
    return userConfigurationFromStored(service, await this.storedForUpdate(tx, service, owner)).values;
  }

  async putConnection(
    tx: Transaction,
    service: RegisteredService,
    owner: UserConfigurationOwner,
    fieldKey: string,
    stored: JsonObject | null
  ): Promise<UserConfigurationSave | null> {
    const previous = await this.storedForUpdate(tx, service, owner);
    if (!previous && stored === null) return null;
    const kept = withoutField(service.manifest.userForm ?? [], previous ?? {}, fieldKey);
    const values = (stored === null ? kept : { ...kept, [fieldKey]: stored }) as JsonObject;
    await this.write(tx, service, owner, values);
    return {
      previous: previous ? userConfigurationFromStored(service, previous) : null,
      current: userConfigurationFromStored(service, values),
      revealed: [],
    };
  }

  async remove(service: RegisteredService, owner: UserConfigurationOwner): Promise<UserConfiguration | null> {
    const [removed] = await db
      .delete(externalServiceUserConfigs)
      .where(this.rowOf(service, owner))
      .returning({ values: externalServiceUserConfigs.values });
    return removed ? userConfigurationFromStored(service, removed.values) : null;
  }

  private async write(
    tx: Transaction,
    service: RegisteredService,
    owner: UserConfigurationOwner,
    values: JsonObject
  ): Promise<string> {
    const [row] = await tx
      .insert(externalServiceUserConfigs)
      .values({
        id: crypto.randomUUID(),
        externalServiceId: service.id,
        tenantId: owner.tenantId,
        userId: owner.userId,
        environment: owner.environment,
        values,
      })
      .onConflictDoUpdate({
        target: [
          externalServiceUserConfigs.externalServiceId,
          externalServiceUserConfigs.tenantId,
          externalServiceUserConfigs.userId,
          externalServiceUserConfigs.environment,
        ],
        set: { values, updatedAt: new Date() },
      })
      .returning({ id: externalServiceUserConfigs.id });
    if (!row) throw new Error(`Saving the ${service.slug} User configuration wrote no row`);
    return row.id;
  }

  private rowOf(service: Pick<RegisteredService, 'id'>, owner: UserConfigurationOwner) {
    return and(eq(externalServiceUserConfigs.externalServiceId, service.id), ...ownedBy(owner));
  }

  private async storedForUpdate(
    tx: Transaction,
    service: RegisteredService,
    owner: UserConfigurationOwner
  ): Promise<ConfigurationValues | undefined> {
    const [row] = await tx
      .select({ values: externalServiceUserConfigs.values })
      .from(externalServiceUserConfigs)
      .where(this.rowOf(service, owner))
      .for('update');
    return row?.values;
  }
}
