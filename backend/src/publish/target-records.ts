import { Injectable, Logger } from '@nestjs/common';
import { errorMessage } from '../common/error-message';
import { EnvironmentSkillsService } from '../delivery/environment-skills';
import { ProjectConfigurationBackups, type StoredProjectConfiguration } from '../external-services';
import { ScheduleService } from '../schedule/schedule.service';
import type { CreateScheduleDto } from '../schedule/schedule.types';
import type { PublishReportLine } from './publish.types';

export interface TargetRecordsSnapshot {
  schedules: CreateScheduleDto[];
  switchedOffSkills: { skillName: string; switchedOffBy: string | null; switchedOffAt: string }[];
  configurations: StoredProjectConfiguration[];
}

export interface RecordsTarget {
  projectId: string;
  projectEnvironmentId: string;
  tenantId: string;
}

@Injectable()
export class TargetRecords {
  private readonly logger = new Logger(TargetRecords.name);

  constructor(
    private readonly schedules: ScheduleService,
    private readonly skills: EnvironmentSkillsService,
    private readonly configurations: ProjectConfigurationBackups
  ) {}

  async of(projectEnvironmentId: string): Promise<TargetRecordsSnapshot> {
    const [schedules, switchedOffSkills, configurations] = await Promise.all([
      this.schedules.findByEnvironment(projectEnvironmentId),
      this.skills.switchedOffIn(projectEnvironmentId),
      this.configurations.storedIn(projectEnvironmentId),
    ]);
    return {
      schedules: schedules.map((schedule) => ({
        name: schedule.name,
        cronPattern: schedule.cronPattern,
        targetPath: schedule.targetPath,
        method: schedule.method,
        body: schedule.body ?? undefined,
        headers: isStringRecord(schedule.headers) ? schedule.headers : undefined,
        isActive: schedule.isActive,
      })),
      switchedOffSkills: switchedOffSkills.map((skill) => ({
        ...skill,
        switchedOffAt: skill.switchedOffAt.toISOString(),
      })),
      configurations,
    };
  }

  async putBack(target: RecordsTarget, records: TargetRecordsSnapshot): Promise<PublishReportLine[]> {
    const { projectId, projectEnvironmentId, tenantId } = target;
    await this.schedules
      .setForEnvironment(projectId, projectEnvironmentId, tenantId, records.schedules)
      .catch((err) =>
        this.logger.warn(`Putting the Schedules of ${projectEnvironmentId} back failed: ${errorMessage(err)}`)
      );
    const skillLines = await this.skills
      .switchedOffSetTo(
        projectEnvironmentId,
        records.switchedOffSkills.map((skill) => ({ ...skill, switchedOffAt: new Date(skill.switchedOffAt) }))
      )
      .catch((err) => {
        this.logger.warn(
          `Putting the switched-off Skills of ${projectEnvironmentId} back failed: ${errorMessage(err)}`
        );
        return [];
      });
    return [...(await this.configurations.putBack(projectEnvironmentId, records.configurations)), ...skillLines];
  }
}

export function isStringRecord(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object') return false;
  return Object.values(value).every((entry) => typeof entry === 'string');
}
