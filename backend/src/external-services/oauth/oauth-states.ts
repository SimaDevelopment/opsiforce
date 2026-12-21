import { Injectable } from '@nestjs/common';
import { eq, lt } from 'drizzle-orm';
import { db } from '../../../db';
import { externalServiceOAuthStates } from '../../../db/schema';
import type { JsonValue } from '../../common/json';
import { SecretSealer } from '../../sealing/secret-sealer';
import type { Transaction } from '../configuration/transaction';
import { newCodeVerifier, newStateToken, stateIdOf } from './oauth-provider';

export const OAUTH_STATE_LIFETIME_MS = 10 * 60 * 1000;

export type OAuthLevel = 'service' | 'user';

export interface OAuthStateBinding {
  tenantId: string;
  serviceId: string;
  environment: 'development' | null;
  level: OAuthLevel;
  userId: string | null;
  startedBy: string;
  fieldKey: string;
  returnTo: string;
}

export interface MintedOAuthState {
  token: string;
  codeVerifier: string;
}

export interface ConsumedOAuthState extends OAuthStateBinding {
  codeVerifier: string;
  expiresAt: Date;
}

function verifierPlace(stateId: string): string {
  return `oauth-state|${stateId}|codeVerifier`;
}

@Injectable()
export class OAuthStates {
  constructor(private readonly sealer: SecretSealer) {}

  async mint(binding: OAuthStateBinding, now: Date): Promise<MintedOAuthState> {
    const token = newStateToken();
    const codeVerifier = newCodeVerifier();
    const id = stateIdOf(token);
    await db.delete(externalServiceOAuthStates).where(lt(externalServiceOAuthStates.expiresAt, now));
    await db.insert(externalServiceOAuthStates).values({
      id,
      tenantId: binding.tenantId,
      externalServiceId: binding.serviceId,
      environment: binding.environment,
      level: binding.level,
      userId: binding.userId,
      startedBy: binding.startedBy,
      fieldKey: binding.fieldKey,
      codeVerifier: this.sealer.seal(codeVerifier, verifierPlace(id)) as unknown as { [key: string]: JsonValue },
      returnTo: binding.returnTo,
      expiresAt: new Date(now.getTime() + OAUTH_STATE_LIFETIME_MS),
    });
    return { token, codeVerifier };
  }

  async consume(tx: Transaction, token: string): Promise<boolean> {
    const deleted = await tx
      .delete(externalServiceOAuthStates)
      .where(eq(externalServiceOAuthStates.id, stateIdOf(token)))
      .returning({ id: externalServiceOAuthStates.id });
    return deleted.length > 0;
  }

  async read(token: string): Promise<ConsumedOAuthState | null> {
    const id = stateIdOf(token);
    const [row] = await db.select().from(externalServiceOAuthStates).where(eq(externalServiceOAuthStates.id, id));
    if (!row) return null;
    const codeVerifier = this.sealer.open(row.codeVerifier, verifierPlace(id));
    if (typeof codeVerifier !== 'string') return null;
    return {
      tenantId: row.tenantId,
      serviceId: row.externalServiceId,
      environment: row.environment === 'development' ? 'development' : null,
      level: row.level === 'user' ? 'user' : 'service',
      userId: row.userId,
      startedBy: row.startedBy,
      fieldKey: row.fieldKey,
      returnTo: row.returnTo,
      codeVerifier,
      expiresAt: row.expiresAt,
    };
  }
}
