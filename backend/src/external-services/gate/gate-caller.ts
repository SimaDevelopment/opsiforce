import { Injectable } from '@nestjs/common';
import type { CallerIdentity } from '@opsiforce/external-service-sdk';
import { eq } from 'drizzle-orm';
import { db } from '../../../db';
import { environments, projectEnvironments, projects, tenants, type ProjectKindValue } from '../../../db/schema';
import { GatewayKeyService } from '../../gateway/gateway-key.service';

export const NO_TENANT_CLAIM = 'no-tenant';

export function platformCallerOf(tenantId: string | null): CallerIdentity {
  return { kind: 'platform', tenantId: tenantId ?? NO_TENANT_CLAIM };
}

export interface GateCaller {
  tenantId: string;
  tenant: string;
  projectId: string;
  projectTitle: string | null;
  projectKind: ProjectKindValue | null;
  projectEnvironmentId: string;
  environment: string;
  environmentName: string;
}

export type GateCallerSource = { serviceKey: string | null } | { caller: GateCaller };

@Injectable()
export class GateCallers {
  constructor(private readonly keys: GatewayKeyService) {}

  resolve(source: GateCallerSource): Promise<GateCaller | null> {
    return 'caller' in source ? Promise.resolve(source.caller) : this.byServiceKey(source.serviceKey);
  }

  async byServiceKey(token: string | null): Promise<GateCaller | null> {
    if (token === null) return null;
    const identity = await this.keys.validateToken(token);
    if (!identity?.projectEnvironmentId || !identity.tenantId) return null;
    return this.byProjectEnvironment(identity.tenantId, identity.projectEnvironmentId);
  }

  async byProjectEnvironment(tenantId: string, projectEnvironmentId: string): Promise<GateCaller | null> {
    const caller = await this.ofProjectEnvironment(projectEnvironmentId);
    return caller?.tenantId === tenantId ? caller : null;
  }

  async tenantNameOf(tenantId: string): Promise<string | null> {
    const [row] = await db.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
    return row?.name ?? null;
  }

  async ofProjectEnvironment(projectEnvironmentId: string): Promise<GateCaller | null> {
    const [row] = await db
      .select({
        tenantId: projects.tenantId,
        tenant: tenants.name,
        projectId: projects.id,
        projectTitle: projects.title,
        projectKind: projects.kind,
        environment: environments.slug,
        environmentName: environments.name,
      })
      .from(projectEnvironments)
      .innerJoin(projects, eq(projects.id, projectEnvironments.projectId))
      .innerJoin(tenants, eq(tenants.id, projects.tenantId))
      .leftJoin(environments, eq(environments.id, projectEnvironments.environmentId))
      .where(eq(projectEnvironments.id, projectEnvironmentId));
    if (!row?.tenantId) return null;
    return {
      tenantId: row.tenantId,
      tenant: row.tenant,
      projectId: row.projectId,
      projectTitle: row.projectTitle,
      projectKind: row.projectKind,
      projectEnvironmentId,
      environment: row.environment ?? 'default',
      environmentName: row.environmentName ?? 'Default',
    };
  }
}
