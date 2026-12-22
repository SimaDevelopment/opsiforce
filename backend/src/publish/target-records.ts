import { Injectable } from '@nestjs/common';
import { EnvironmentSkillsService } from '../delivery/environment-skills';
import { ProjectConfigurationBackups, type StoredProjectConfiguration } from '../external-services';
import { ScheduleService, type StoredSchedule } from '../schedule/schedule.service';
import type { AppScheduleDto } from '../schedule/schedule.types';
import { scheduleDtoOf, type ScheduleRow } from '../schedule/stored-schedule';
import type { PublishReportLine } from './publish.types';

export interface TargetRecordsSnapshot {
  schedules: StoredSchedule[];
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
      schedules: schedules.map(storedAsIs),
      switchedOffSkills: switchedOffSkills.map((skill) => ({
        ...skill,
        switchedOffAt: skill.switchedOffAt.toISOString(),
      })),
      configurations,
    };
  }

  async putBack(target: RecordsTarget, records: TargetRecordsSnapshot): Promise<PublishReportLine[]> {
    const { projectId, projectEnvironmentId, tenantId } = target;
    await this.schedules.setForEnvironment(projectId, projectEnvironmentId, tenantId, records.schedules.map(withKind));
    const skillLines = await this.skills.switchedOffSetTo(
      projectEnvironmentId,
      records.switchedOffSkills.map((skill) => ({ ...skill, switchedOffAt: new Date(skill.switchedOffAt) }))
    );
    return [...(await this.configurations.putBack(projectEnvironmentId, records.configurations)), ...skillLines];
  }
}

function storedAsIs(row: ScheduleRow): StoredSchedule {
  const dto = scheduleDtoOf(row);
  const asStored = { timeZone: row.timeZone, doneAt: row.doneAt?.toISOString() ?? null };
  return dto.kind === 'agent' ? { ...dto, sessionId: row.sessionId, ...asStored } : { ...dto, ...asStored };
}

function withKind(schedule: StoredSchedule): StoredSchedule {
  return 'kind' in schedule ? schedule : { ...(schedule as Omit<AppScheduleDto, 'kind'>), kind: 'app' };
}
