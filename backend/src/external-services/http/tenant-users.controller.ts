import { BadRequestException, Controller, Get, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { and, asc, eq, ilike, inArray, or } from 'drizzle-orm';
import { db } from '../../../db';
import { users, userTenants } from '../../../db/schema';
import { containsPattern } from '../../common/like-pattern';
import { MissingPermissionException } from '../../permission/missing-permission.exception';
import type { Permission } from '../../permission/permission.constants';
import { RelaxPermission } from '../../permission/permission.guard';
import { getGroupsHeader, hasPermission } from '../../permission/permission.utils';
import { CurrentTenant, type TenantContext } from '../../tenant/tenant.decorator';

export interface TenantUser {
  id: string;
  displayName: string | null;
  email: string | null;
}

export interface MissingUser {
  id: string;
  missing: true;
}

const MAX_FOUND = 50;

const MAX_IDS = 1000;

const SEARCHERS: readonly Permission[] = [
  'can_manage_tenant_external_services',
  'can_manage_platform_external_services',
];

function canSearch(req: FastifyRequest): boolean {
  const groups = getGroupsHeader(req);
  return SEARCHERS.some((permission) => hasPermission(groups, permission));
}

const tenantUserColumns = { id: users.id, displayName: users.displayName, email: users.email };

function tenantUsers(tenantId: string) {
  return db
    .select(tenantUserColumns)
    .from(users)
    .innerJoin(userTenants, and(eq(userTenants.userId, users.id), eq(userTenants.tenantId, tenantId)));
}

function idsOf(ids: string): string[] {
  const listed = [...new Set(ids.split(',').filter((id) => id !== ''))];
  if (listed.length > MAX_IDS) throw new BadRequestException(`At most ${MAX_IDS} ids`);
  return listed;
}

@Controller('external-services/users')
export class TenantUsersController {
  @Get()
  @RelaxPermission()
  async find(
    @CurrentTenant() tenant: TenantContext,
    @Query('query') query: string | undefined,
    @Query('ids') ids: string | undefined,
    @Req() req: FastifyRequest
  ): Promise<(TenantUser | MissingUser)[]> {
    if (ids !== undefined) return this.resolved(tenant.tenantId, idsOf(ids));
    if (!canSearch(req)) throw new MissingPermissionException(SEARCHERS.join(' or '));
    const text = query?.trim() ?? '';
    const pattern = containsPattern(text);
    return tenantUsers(tenant.tenantId)
      .where(text === '' ? undefined : or(ilike(users.displayName, pattern), ilike(users.email, pattern)))
      .orderBy(asc(users.displayName), asc(users.email), asc(users.id))
      .limit(MAX_FOUND);
  }

  private async resolved(tenantId: string, ids: string[]): Promise<(TenantUser | MissingUser)[]> {
    if (ids.length === 0) return [];
    const found = new Map((await tenantUsers(tenantId).where(inArray(users.id, ids))).map((row) => [row.id, row]));
    return ids.map((id) => found.get(id) ?? { id, missing: true });
  }
}
