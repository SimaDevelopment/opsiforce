import { eq } from 'drizzle-orm';
import { db } from '../../db';
import { globalBudgetNotificationDefaults } from '../../db/schema';

const GLOBAL_ID = 'default';

export interface BudgetNotificationSettings {
  warningEmail: boolean;
  warningThresholdPercent: number;
  outOfBudgetEmail: boolean;
}

async function platformDefaults(): Promise<BudgetNotificationSettings> {
  const [row] = await db
    .select({
      warningEmail: globalBudgetNotificationDefaults.warningEmail,
      warningThresholdPercent: globalBudgetNotificationDefaults.warningThresholdPercent,
      outOfBudgetEmail: globalBudgetNotificationDefaults.outOfBudgetEmail,
    })
    .from(globalBudgetNotificationDefaults)
    .where(eq(globalBudgetNotificationDefaults.id, GLOBAL_ID));
  if (!row) throw new Error('Global budget notification defaults not initialized');
  return row;
}

export async function effectiveNotificationSettings(
  projectIds: readonly string[]
): Promise<Map<string, BudgetNotificationSettings>> {
  const platform = await platformDefaults();
  return new Map(projectIds.map((projectId) => [projectId, platform]));
}
