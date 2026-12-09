import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../../db';
import { projectSchedules } from '../../db/schema';
import type { ScheduleService } from '../schedule/schedule.service';
import { scheduleDtoOf } from '../schedule/stored-schedule';
import type { PublishFormScheduleOption } from './publish.types';
import type { RecordsTarget } from './target-records';

export async function scheduleChoices(
  developmentId: string,
  targetId: string | null
): Promise<PublishFormScheduleOption[]> {
  const [offered, targetNames] = await Promise.all([
    db
      .select({ id: projectSchedules.id, name: projectSchedules.name, kind: projectSchedules.kind })
      .from(projectSchedules)
      .where(and(eq(projectSchedules.projectEnvironmentId, developmentId), isNull(projectSchedules.doneAt))),
    targetId === null ? new Set<string>() : namesIn(targetId),
  ]);
  return offered.map(({ id, name, kind }) => ({ id, name, kind, selected: kind === 'app' || targetNames.has(name) }));
}

export async function copyChosenSchedules(
  schedules: ScheduleService,
  developmentId: string,
  target: RecordsTarget,
  scheduleIds: string[]
): Promise<void> {
  const chosen =
    scheduleIds.length === 0
      ? []
      : await db
          .select()
          .from(projectSchedules)
          .where(
            and(
              eq(projectSchedules.projectEnvironmentId, developmentId),
              inArray(projectSchedules.id, scheduleIds),
              isNull(projectSchedules.doneAt)
            )
          );
  await schedules.setForEnvironment(
    target.projectId,
    target.projectEnvironmentId,
    target.tenantId,
    chosen.map(scheduleDtoOf)
  );
}

async function namesIn(projectEnvironmentId: string): Promise<Set<string>> {
  const rows = await db
    .select({ name: projectSchedules.name })
    .from(projectSchedules)
    .where(eq(projectSchedules.projectEnvironmentId, projectEnvironmentId));
  return new Set(rows.map((row) => row.name));
}
