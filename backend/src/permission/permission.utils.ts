import { RESTRICTIONS, type Permission, type Restriction } from './permission.constants';
import { mapGroupsToPermissions } from './sso-group-map';

const ROLE_PREFIX = 'role:opsiforce_';
const TENANT_PREFIX = 'role:opsiforce_tenant_name_';

const restrictionNames: ReadonlySet<string> = new Set(RESTRICTIONS);

function parseRoles(groupsHeader: string): string[] {
  const mapped = mapGroupsToPermissions(groupsHeader);
  if (mapped) return mapped;
  return groupsHeader
    .split(',')
    .map((g) => g.trim())
    .filter((g) => g.startsWith(ROLE_PREFIX) && !g.startsWith(TENANT_PREFIX))
    .map((g) => g.replace(ROLE_PREFIX, ''));
}

export function parsePermissions(groupsHeader: string): string[] {
  return parseRoles(groupsHeader).filter((role) => !restrictionNames.has(role));
}

export function hasPermission(groupsHeader: string, permission: Permission): boolean {
  return parsePermissions(groupsHeader).includes(permission);
}

export function hasRestriction(groupsHeader: string, restriction: Restriction): boolean {
  return parseRoles(groupsHeader).includes(restriction);
}

export function getGroupsHeader(request: { headers: Record<string, string | string[] | undefined> }): string {
  return (request.headers['x-forwarded-groups'] as string) ?? '';
}

function readHeader(request: { headers: Record<string, string | string[] | undefined> }, name: string): string | null {
  const raw = request.headers[name];
  if (typeof raw === 'string' && raw.length > 0) return raw;
  if (Array.isArray(raw) && raw[0]) return raw[0];
  return null;
}

export function getUserIdHeader(request: { headers: Record<string, string | string[] | undefined> }): string | null {
  return readHeader(request, 'x-forwarded-user');
}

export function getUsernameHeader(request: { headers: Record<string, string | string[] | undefined> }): string | null {
  return readHeader(request, 'x-forwarded-preferred-username');
}

export function getEmailHeader(request: { headers: Record<string, string | string[] | undefined> }): string | null {
  return readHeader(request, 'x-forwarded-email');
}
