import { externalServiceConfigs, externalServiceProjectConfigs, externalServiceUserConfigs } from '../../../db/schema';

export const configurationTables = {
  service: externalServiceConfigs,
  project: externalServiceProjectConfigs,
  user: externalServiceUserConfigs,
} as const;

export type ConfigurationLevel = keyof typeof configurationTables;

export const configurationLevels = Object.keys(configurationTables) as ConfigurationLevel[];

export interface ConfigurationRow {
  level: ConfigurationLevel;
  configId: string;
}
