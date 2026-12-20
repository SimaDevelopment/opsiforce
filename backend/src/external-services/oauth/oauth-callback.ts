import { HttpException, Injectable, Logger } from '@nestjs/common';
import { db } from '../../../db';
import { errorMessage } from '../../common/error-message';
import { DevelopmentAccounts } from '../configuration/development-accounts';
import { makeDevelopmentTester } from '../configuration/development-testers';
import { ServiceViews } from '../configuration/service-views';
import { yourAccountsLink } from '../configuration/account-links';
import { YourAccounts } from '../configuration/your-accounts';
import { OAuthConnections, type OAuthAnnouncement, type OAuthTarget } from './oauth-connections';
import { OAuthProviderError } from './oauth-provider';
import { OAuthStates, type ConsumedOAuthState } from './oauth-states';

export type OAuthFailure =
  | 'state-unknown'
  | 'state-expired'
  | 'wrong-person'
  | 'denied'
  | 'unavailable'
  | 'exchange-failed';

export interface OAuthCallbackQuery {
  state?: string;
  code?: string;
  error?: string;
}

interface Settled {
  location: string;
  announce?: OAuthAnnouncement;
}

export function returnAddress(requested: unknown, fallback: string): string {
  if (typeof requested !== 'string' || requested.length > 2000) return fallback;
  if (!requested.startsWith('/') || requested.startsWith('//') || requested.includes('\\')) return fallback;
  return requested;
}

function withOutcome(returnTo: string, fieldKey: string | null, failure: OAuthFailure | null): string {
  const url = new URL(returnTo, 'http://return.invalid');
  url.searchParams.set('oauth', failure === null ? 'connected' : 'failed');
  if (failure !== null) url.searchParams.set('oauthReason', failure);
  if (fieldKey !== null) url.searchParams.set('oauthField', fieldKey);
  return `${url.pathname}${url.search}${url.hash}`;
}

@Injectable()
export class OAuthCallback {
  private readonly logger = new Logger(OAuthCallback.name);

  constructor(
    private readonly states: OAuthStates,
    private readonly connections: OAuthConnections,
    private readonly accounts: YourAccounts,
    private readonly developmentAccounts: DevelopmentAccounts,
    private readonly views: ServiceViews
  ) {}

  async complete(query: OAuthCallbackQuery, callerId: string | null): Promise<string> {
    const settled = await db.transaction(async (tx): Promise<Settled> => {
      const state = query.state ? await this.states.consume(tx, query.state) : null;
      if (!state) return { location: withOutcome(yourAccountsLink(), null, 'state-unknown') };
      const failed = (failure: OAuthFailure): Settled => ({
        location: withOutcome(state.returnTo, state.fieldKey, failure),
      });
      if (state.startedBy !== callerId) return failed('wrong-person');
      if (state.expiresAt.getTime() <= Date.now()) return failed('state-expired');
      if (query.error !== undefined || !query.code) return failed('denied');
      const target = await this.targetOf(state).catch((error: unknown) => {
        if (error instanceof HttpException) return null;
        throw error;
      });
      if (!target) return failed('unavailable');
      try {
        const connection = await this.connections.exchanged(target, state, query.code);
        const announce = await this.connections.stored(tx, target, state.fieldKey, connection, state.startedBy);
        if (target.level === 'user' && target.owner.environment === 'development') {
          await makeDevelopmentTester(tx, target.service.id, target.owner.userId);
        }
        return { location: withOutcome(state.returnTo, state.fieldKey, null), announce };
      } catch (error) {
        if (error instanceof HttpException) return failed('unavailable');
        if (!(error instanceof OAuthProviderError)) throw error;
        this.logger.warn(`Connecting ${state.fieldKey} of ${state.serviceId} failed: ${errorMessage(error)}`);
        return failed('exchange-failed');
      }
    });
    await settled.announce?.();
    return settled.location;
  }

  private targetOf(state: ConsumedOAuthState): Promise<OAuthTarget> {
    if (state.level === 'user' && state.userId !== null) {
      const holder = { tenantId: state.tenantId, userId: state.userId };
      return state.environment === 'development'
        ? this.developmentAccounts.oauthTarget(holder, state.serviceId)
        : this.accounts.oauthTarget(holder, state.serviceId);
    }
    return state.environment === 'development'
      ? this.views.developmentOAuthTarget(state.tenantId, state.serviceId)
      : this.views.customOAuthTarget(state.tenantId, state.serviceId);
  }
}
