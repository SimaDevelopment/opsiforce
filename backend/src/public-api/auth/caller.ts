import { createParamDecorator, ExecutionContext, InternalServerErrorException } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { TenantContext } from '../../tenant/tenant.decorator';
import type { IdentityKind } from '../../identity/forwarded-identity.service';
import type { Permission } from '../../permission/permission.constants';
import type { VisibilityViewer } from '../../project/visibility-viewer';
import type { TenantRef } from '../errors/error.schema';
import { Errors } from '../errors/public-api-error';

export type CallerSource = 'idp-bearer' | 'caller-identity';
export type CallerUserKind = IdentityKind;

export interface Caller {
  source: CallerSource;
  projectId?: string;
  projectEnvironmentId?: string;
  user: {
    id: string;
    platformId: string;
    username: string;
    email: string | null;
    displayName: string;
    kind: CallerUserKind;
  };
  tenant: TenantRef;
  tenants: TenantRef[];
  permissions: ReadonlySet<string>;
  viewer: VisibilityViewer;
}

export type CallerRequest = FastifyRequest & { caller?: Caller; tenantContext?: TenantContext };

export const Caller = createParamDecorator((_data: unknown, ctx: ExecutionContext): Caller => {
  const { caller } = ctx.switchToHttp().getRequest<CallerRequest>();
  if (!caller) throw new InternalServerErrorException('PublicApiGuard did not run');
  return caller;
});

export function assertPermission(caller: Caller, permission: Permission): void {
  if (!caller.permissions.has(permission)) throw Errors.permissionDenied(permission);
}

export function chatProjectIdOf(caller: Caller): string | null {
  return caller.source === 'idp-bearer' ? null : (caller.projectId ?? null);
}

export interface CallingEnvironment {
  projectId: string;
  projectEnvironmentId: string;
}

export function callingEnvironmentOf(caller: Caller): CallingEnvironment | null {
  if (caller.source !== 'caller-identity' || !caller.projectId || !caller.projectEnvironmentId) return null;
  return { projectId: caller.projectId, projectEnvironmentId: caller.projectEnvironmentId };
}

export function callingProjectOf(caller: Caller): { callingProjectId?: string } {
  const projectId = chatProjectIdOf(caller);
  return projectId === null ? {} : { callingProjectId: projectId };
}
