import type { ProjectMeterSettings } from './meter-settings';

export interface ProjectMeterUsage extends ProjectMeterSettings {
  period: string;
  used: number;
  resetsAt: string;
}
