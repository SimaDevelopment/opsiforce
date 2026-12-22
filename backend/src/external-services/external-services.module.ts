import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DiscoveryModule } from '@nestjs/core';
import { ServiceSkillSource } from '../delivery/service-skill-source';
import { ServiceSkillAvailability } from '../store/service-skill-availability';
import { ServiceSettingsCatalog } from '../store/service-settings-catalog';
import { GatewayModule } from '../gateway/gateway.module';
import { PodModule } from '../pod/pod.module';
import { ProjectEnvironmentModule } from '../project-environment/project-environment.module';
import { SealingModule } from '../sealing/sealing.module';
import { BuiltInRecords } from './built-ins/built-in-records';
import { BuiltInsAdapter } from './built-ins/built-ins-adapter';
import { PublicApiService } from './built-ins/public-api-service';
import { ServiceCallLog } from './calls/service-call-log';
import { ServiceRecordsHomes } from './calls/service-records-file';
import { ServiceUsage } from './usage/service-usage';
import { ConfigurationDelivery } from './configuration/configuration-delivery';
import { ConfigurationFetch } from './configuration/configuration-fetch';
import { ConfigurationSaves } from './configuration/configuration-saves';
import { GeneratedValueBackfill } from './configuration/generated-value-backfill';
import { GeneratedValueSource } from './configuration/generated-values';
import { LevelSaves } from './configuration/level-saves';
import { PublicApiSettings } from './configuration/public-api-settings';
import { PendingHooks } from './configuration/pending-hooks';
import { ServiceConfigurationSaveHooks } from './configuration/service-configuration-save-hooks';
import { PublishedDefaults } from './configuration/published-defaults';
import { ProjectConfigurationBackups } from './configuration/project-configuration-backups';
import { ProjectConfigurationCarry } from './configuration/project-configuration-carry';
import { ProjectConfigurationSaveHooks } from './configuration/project-configuration-save-hooks';
import { ProjectConfigurationStore } from './configuration/project-configuration.store';
import { OwnerAccounts } from './configuration/owner-accounts';
import { PersonalConnections } from './configuration/personal-connections';
import { ProjectServiceViews } from './configuration/project-service-views';
import { ServiceAvailability } from './configuration/service-availability';
import { ServiceConfigurationStore } from './configuration/service-configuration.store';
import { ServiceConsumers } from './configuration/service-consumers';
import { ServiceViews } from './configuration/service-views';
import { UserConfigurationSaveHooks } from './configuration/user-configuration-save-hooks';
import { UserConfigurationStore } from './configuration/user-configuration.store';
import { YourAccounts } from './configuration/your-accounts';
import { DevelopmentAccounts } from './configuration/development-accounts';
import { CustomServiceRepository } from './custom/custom-service.repository';
import { Doorbell } from './doorbell/doorbell';
import { FormCalls } from './gate/form-calls';
import { GateCallers } from './gate/gate-caller';
import { HookCalls } from './gate/hook-calls';
import { TenantUsersController } from './http/tenant-users.controller';
import { AllowedUsersController } from './http/allowed-users.controller';
import { RecordsSwitchController } from './http/records-switch.controller';
import { AccessQuestions } from './access/access-questions';
import { ConfigurationWriteCheck } from './access/configuration-write-check';
import { ProjectAccessCheck } from './access/project-access-check';
import { RememberedAccessAnswers } from './access/remembered-access-answers';
import { ProjectAccess } from '../project/project-access';
import { EventDeliveries } from './inbound/event-deliveries';
import { EventDeliveryCap } from './inbound/event-delivery-cap';
import { EventDeliveryStatus } from './inbound/event-delivery-status';
import { EventDeliveriesController } from './http/event-deliveries.controller';
import { DefaultLaneHolds, SERVICE_SWITCH_DRAIN, SERVICE_SWITCH_DRAIN_MS } from './gate/default-lane-holds';
import { ServiceDispatcher } from './gate/service-dispatcher';
import { SERVICE_POD_PORT, SERVICE_START_HOLD, SERVICE_START_HOLD_MS, ServicePods } from './gate/service-pods';
import { TenantServicesController } from './http/tenant-services.controller';
import { YourAccountController, YourAccountsController } from './http/your-accounts.controller';
import { DevelopmentAccountsController } from './http/development-accounts.controller';
import { MakeAvailableController } from './http/make-available.controller';
import { MakeAvailable } from './access/make-available';
import { ProjectEventsModule } from '../project/project-events.module';
import { OAuthCallbackController } from './http/oauth-callback.controller';
import { OAuthCallback } from './oauth/oauth-callback';
import { OAuthConnections } from './oauth/oauth-connections';
import { OAuthRefresh } from './oauth/oauth-refresh';
import { OAuthStates } from './oauth/oauth-states';
import { PlatformServicesController } from './http/platform-services.controller';
import { ProjectServicesController } from './http/project-services.controller';
import { ConfigurationFetchController } from './http/configuration-fetch.controller';
import { GateController } from './http/gate.controller';
import { CallerResolutions } from './gate/caller-resolution';
import { ServiceSkillReach } from './knowledge/service-skill-reach';
import { ServiceSkillVersions } from './knowledge/service-skill-versions';
import { ServiceSkills } from './knowledge/service-skills';
import { ConfigurationsAtCreate } from './test-lane/configurations-at-create';
import { ServiceStateFiles } from './custom/service-state-files';
import { GateEviction } from './gate/gate-eviction';
import { ExternalServiceStore } from './inbound/external-service-store';
import { BUILT_IN_SERVICES_DIR, shippedBuiltInServicesDir } from './registry/built-in-services';
import { CustomServiceCatalog } from './registry/custom-service-catalog';
import { PublishedServiceFilesReader } from './registry/published-service-files';
import { ServiceDefaultEnvironments } from './publishing/service-default-environments';
import { ServiceRegistry } from './registry/service-registry';
import { TestProjectRefreshes } from './test-lane/test-project-refreshes';
import { IncomingEmailUpgrade } from './upgrade/incoming-email-upgrade';
import { ExternalServiceUsageService } from './usage/external-service-usage.service';
import { RetiredSkillSwapUpgrade } from './upgrade/retired-skill-swap-upgrade';
import { WhatsappUpgrade } from './upgrade/whatsapp-upgrade';
import { PROJECT_LIFECYCLE } from '../project/project-lifecycle';
import { ExternalServicesProjectLifecycle } from './external-services-project-lifecycle';
import { AvailableServiceSettings } from './knowledge/available-service-settings';

@Global()
@Module({
  imports: [DiscoveryModule, GatewayModule, PodModule, ProjectEnvironmentModule, ProjectEventsModule, SealingModule],
  controllers: [
    PlatformServicesController,
    TenantServicesController,
    ProjectServicesController,
    GateController,
    ConfigurationFetchController,
    EventDeliveriesController,
    TenantUsersController,
    AllowedUsersController,
    RecordsSwitchController,
    YourAccountsController,
    YourAccountController,
    DevelopmentAccountsController,
    MakeAvailableController,
    OAuthCallbackController,
  ],
  providers: [
    ProjectAccessCheck,
    { provide: ProjectAccess, useExisting: ProjectAccessCheck },
    RememberedAccessAnswers,
    AccessQuestions,
    ConfigurationWriteCheck,
    BuiltInRecords,
    BuiltInsAdapter,
    PublicApiService,
    ExternalServiceStore,
    EventDeliveryCap,
    EventDeliveries,
    EventDeliveryStatus,
    ExternalServiceUsageService,
    { provide: BUILT_IN_SERVICES_DIR, useFactory: shippedBuiltInServicesDir },
    PublishedServiceFilesReader,
    CustomServiceCatalog,
    ServiceRegistry,
    GeneratedValueSource,
    LevelSaves,
    GeneratedValueBackfill,
    PublishedDefaults,
    ServiceDefaultEnvironments,
    ServiceStateFiles,
    GateEviction,
    {
      provide: SERVICE_POD_PORT,
      useFactory: (config: ConfigService) => config.getOrThrow<number>('appPort'),
      inject: [ConfigService],
    },
    { provide: SERVICE_START_HOLD_MS, useValue: SERVICE_START_HOLD },
    { provide: SERVICE_SWITCH_DRAIN_MS, useValue: SERVICE_SWITCH_DRAIN },
    DefaultLaneHolds,
    ServiceConfigurationStore,
    OAuthStates,
    OAuthConnections,
    OAuthRefresh,
    OAuthCallback,
    ServiceAvailability,
    ServiceViews,
    ServiceSkills,
    { provide: ServiceSkillSource, useExisting: ServiceSkills },
    { provide: ServiceSkillAvailability, useExisting: ServiceSkills },
    AvailableServiceSettings,
    { provide: ServiceSettingsCatalog, useExisting: AvailableServiceSettings },
    ServiceSkillVersions,
    ServiceSkillReach,
    ConfigurationsAtCreate,
    // TODO: remove in the release after External Services v2 ships: the three one-time upgrades below
    IncomingEmailUpgrade,
    WhatsappUpgrade,
    RetiredSkillSwapUpgrade,
    CustomServiceRepository,
    ProjectConfigurationStore,
    PublicApiSettings,
    ProjectConfigurationSaveHooks,
    ServiceConfigurationSaveHooks,
    UserConfigurationStore,
    UserConfigurationSaveHooks,
    YourAccounts,
    DevelopmentAccounts,
    PersonalConnections,
    OwnerAccounts,
    MakeAvailable,
    PendingHooks,
    HookCalls,
    ProjectConfigurationBackups,
    ProjectConfigurationCarry,
    ConfigurationSaves,
    ServiceConsumers,
    ConfigurationDelivery,
    ConfigurationFetch,
    CallerResolutions,
    ProjectServiceViews,
    GateCallers,
    ServicePods,
    ServiceDispatcher,
    ServiceCallLog,
    ServiceRecordsHomes,
    ServiceUsage,
    FormCalls,
    Doorbell,
    TestProjectRefreshes,
    ExternalServicesProjectLifecycle,
    { provide: PROJECT_LIFECYCLE, useExisting: ExternalServicesProjectLifecycle },
  ],
  exports: [
    ProjectAccess,
    BuiltInsAdapter,
    EventDeliveries,
    ServiceDefaultEnvironments,
    ServiceSkillSource,
    ServiceSkillAvailability,
    ServiceSettingsCatalog,
    ServiceSkillReach,
    PROJECT_LIFECYCLE,
    PublicApiSettings,
    Doorbell,
    ServiceRegistry,
    ExternalServiceStore,
    ProjectConfigurationBackups,
    ProjectConfigurationCarry,
    ConfigurationSaves,
    ServiceConfigurationStore,
    ServiceConfigurationSaveHooks,
    ProjectConfigurationStore,
    ProjectConfigurationSaveHooks,
    GateCallers,
    ServicePods,
    FormCalls,
    ServiceConsumers,
    CustomServiceRepository,
    GateEviction,
  ],
})
export class ExternalServicesModule {}
