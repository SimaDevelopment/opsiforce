import { BadRequestException, NotFoundException } from '@nestjs/common';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../db';
import { globalBudgetNotificationDefaults, projectSettings } from '../../db/schema';

const GLOBAL_ID = 'default';

type Reader = Pick<typeof db, 'select'>;

export interface BudgetNotificationSettings {
  warningEmail: boolean;
  warningThresholdPercent: number;
  outOfBudgetEmail: boolean;
}

export type BudgetNotificationOverrides = {
  [K in keyof BudgetNotificationSettings]: BudgetNotificationSettings[K] | null;
};

export interface BudgetNotificationSetting<T> {
  value: T;
  source: 'platform' | 'project';
  platformDefault: T;
}

export type ProjectBudgetNotificationSettings = {
  [K in keyof BudgetNotificationSettings]: BudgetNotificationSetting<BudgetNotificationSettings[K]>;
};

const SETTING_NAMES = ['warningEmail', 'warningThresholdPercent', 'outOfBudgetEmail'] as const;

type SettingName = (typeof SETTING_NAMES)[number];

function eachSetting(valueOf: (name: SettingName) => unknown): Record<SettingName, unknown> {
  return Object.fromEntries(SETTING_NAMES.map((name) => [name, valueOf(name)])) as Record<SettingName, unknown>;
}

const overrideColumns = {
  warningEmail: projectSettings.warningEmail,
  warningThresholdPercent: projectSettings.warningThresholdPercent,
  outOfBudgetEmail: projectSettings.outOfBudgetEmail,
};

export async function platformNotificationDefaults(reader: Reader = db): Promise<BudgetNotificationSettings> {
  const [row] = await reader
    .select()
    .from(globalBudgetNotificationDefaults)
    .where(eq(globalBudgetNotificationDefaults.id, GLOBAL_ID));
  if (!row) throw new Error('Global budget notification defaults not initialized');
  return eachSetting((name) => row[name]) as BudgetNotificationSettings;
}

export async function updatePlatformNotificationDefaults(body: unknown): Promise<BudgetNotificationSettings> {
  const settings = parsedSettings(body, false) as BudgetNotificationSettings;
  await db
    .update(globalBudgetNotificationDefaults)
    .set({ ...settings, updatedAt: new Date() })
    .where(eq(globalBudgetNotificationDefaults.id, GLOBAL_ID));
  return platformNotificationDefaults();
}

async function overridesOf(
  projectIds: readonly string[],
  reader: Reader
): Promise<Map<string, BudgetNotificationOverrides>> {
  if (projectIds.length === 0) return new Map();
  const rows = await reader
    .select({ projectId: projectSettings.projectId, ...overrideColumns })
    .from(projectSettings)
    .where(inArray(projectSettings.projectId, [...projectIds]));
  return new Map(rows.map(({ projectId, ...overrides }) => [projectId, overrides]));
}

export async function effectiveNotificationSettings(
  projectIds: readonly string[],
  reader: Reader = db
): Promise<Map<string, BudgetNotificationSettings>> {
  const platform = await platformNotificationDefaults(reader);
  const overrides = await overridesOf(projectIds, reader);
  return new Map(
    projectIds.map((projectId) => {
      const own = overrides.get(projectId);
      return [projectId, eachSetting((name) => own?.[name] ?? platform[name]) as BudgetNotificationSettings];
    })
  );
}

function settingOf<T>(own: T | null | undefined, platformDefault: T): BudgetNotificationSetting<T> {
  return own === null || own === undefined
    ? { value: platformDefault, source: 'platform', platformDefault }
    : { value: own, source: 'project', platformDefault };
}

export async function projectNotificationSettings(projectId: string): Promise<ProjectBudgetNotificationSettings> {
  const [platform, overrides] = await Promise.all([platformNotificationDefaults(), overridesOf([projectId], db)]);
  const own = overrides.get(projectId);
  return eachSetting((name) => settingOf(own?.[name], platform[name])) as ProjectBudgetNotificationSettings;
}

export async function updateProjectNotificationSettings(projectId: string, body: unknown): Promise<void> {
  const overrides = parsedSettings(body, true);
  const updated = await db
    .update(projectSettings)
    .set(overrides)
    .where(eq(projectSettings.projectId, projectId))
    .returning({ projectId: projectSettings.projectId });
  if (updated.length === 0) throw new NotFoundException(`Project ${projectId} has no settings`);
}

function parsedSettings(body: unknown, nullable: boolean): BudgetNotificationOverrides {
  if (typeof body !== 'object' || body === null) throw new BadRequestException('Expected the three settings');
  const fields = body as Record<string, unknown>;
  for (const name of SETTING_NAMES) {
    const value = fields[name];
    if (value === null && nullable) continue;
    if (name === 'warningThresholdPercent') {
      if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 99) {
        throw new BadRequestException(
          `warningThresholdPercent must be a whole percent from 1 to 99${nullable ? ', or null' : ''}`
        );
      }
    } else if (typeof value !== 'boolean') {
      throw new BadRequestException(`${name} must be true or false${nullable ? ', or null' : ''}`);
    }
  }
  return eachSetting((name) => fields[name]) as BudgetNotificationOverrides;
}
