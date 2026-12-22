import { Injectable } from '@nestjs/common';
import { AppUserRolesService } from '../app-users/app-user-roles.service';
import type { ProjectEnvironmentContext } from '../project-environment/project-environment.types';
import { tenantSignInProviders } from '../sign-in-provider/sign-in-provider-rows';
import { ProjectAuthService } from './project-auth.service';
import type { ProjectAuthMode } from './project.types';

export interface SignInProviderSummary {
  name: string;
  scope: string;
  groupsClaim: string | null;
  restrictsWhoSignsIn: boolean;
}

export interface AppSignInSetup {
  mode: ProjectAuthMode;
  signInProvider: string | null;
  forwardsAccessToken: boolean;
  bypassAuthPaths: string[];
  appUserRoles: string[];
  signInProviders: SignInProviderSummary[];
}

@Injectable()
export class AppSignInSetupService {
  constructor(
    private readonly projectAuth: ProjectAuthService,
    private readonly appUserRoles: AppUserRolesService
  ) {}

  async of(env: ProjectEnvironmentContext): Promise<AppSignInSetup> {
    const providers = env.tenantId ? await tenantSignInProviders(env.tenantId) : [];
    const gate =
      env.authMode === 'public' ? { config: undefined, bypassAuthPaths: [] } : await this.projectAuth.getConfig(env.id);
    const roles = await this.appUserRoles.list(env.projectId);

    return {
      mode: env.authMode,
      signInProvider: providers.find((provider) => provider.id === env.signInProviderId)?.name ?? null,
      forwardsAccessToken: gate.config?.forwardAccessToken ?? false,
      bypassAuthPaths: gate.bypassAuthPaths,
      appUserRoles: roles.map((role) => role.name),
      signInProviders: providers.map((provider) => ({
        name: provider.name,
        scope: provider.scope,
        groupsClaim: provider.groupsClaim,
        restrictsWhoSignsIn: provider.requiredClaimName !== null,
      })),
    };
  }
}
