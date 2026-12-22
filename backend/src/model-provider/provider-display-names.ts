import type { TenantContext } from '../tenant/tenant.decorator';
import type { BaseFormatId } from './base-formats';
import { nameOfRow, rowFormatOf, type BifrostProvidersByName, type ProviderRowIdentity } from './provider-rows';

export function displayNameOf(tenant: TenantContext, name: string, platformNames: Set<string>): string {
  const customPrefix = `${tenant.tenantName}-`;
  if (platformNames.has(name) || !name.startsWith(customPrefix)) return name;
  return name.slice(customPrefix.length);
}

export function displayKeyOf(name: string, baseFormat: BaseFormatId | null): string {
  return `${name}\u0000${baseFormat ?? ''}`;
}

export function displayKeyOfRow(
  tenant: TenantContext,
  row: ProviderRowIdentity,
  platformNames: Set<string>,
  providers: BifrostProvidersByName | null
): string {
  return displayKeyOf(displayNameOf(tenant, nameOfRow(row), platformNames), rowFormatOf(row, providers));
}
