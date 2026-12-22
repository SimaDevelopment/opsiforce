import type { BaseFormatId } from './base-formats';
import type { ModelProviderStatus, ProjectTrafficLabel } from './model-provider.types';
import { isInTrafficStatus } from './provider-rows';

export interface SplitRow {
  baseFormat: BaseFormatId | null;
  enabled: boolean;
  weight: number;
  status: ModelProviderStatus;
}

export interface Traffic {
  share: number;
  label: ProjectTrafficLabel;
}

function carriesTraffic(row: SplitRow): boolean {
  return row.enabled && isInTrafficStatus(row.status);
}

function shareOf(row: SplitRow, formatRows: SplitRow[]): number {
  if (!carriesTraffic(row)) return 0;
  const inTraffic = formatRows.filter(carriesTraffic);
  const total = inTraffic.reduce((sum, other) => sum + other.weight, 0);
  if (total > 0) return row.weight / total;
  return inTraffic[0] === row ? 1 : 0;
}

function labelOf(row: SplitRow, share: number): ProjectTrafficLabel {
  if (!row.enabled) return 'off-for-project';
  if (!isInTrafficStatus(row.status)) return 'not-serving';
  if (row.weight === 0 && share < 1) return 'backup';
  return 'share';
}

export function trafficOf(row: SplitRow, rows: SplitRow[]): Traffic {
  const share = shareOf(
    row,
    rows.filter((other) => other.baseFormat === row.baseFormat)
  );
  return { share, label: labelOf(row, share) };
}
