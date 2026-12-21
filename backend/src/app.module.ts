import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import { BullBoardModule } from '@bull-board/nestjs';
import { FastifyAdapter as BullBoardFastifyAdapter } from '@bull-board/fastify';
import { configuration } from './config/configuration';
import { PodModule } from './pod/pod.module';
import { AgentStatusModule } from './project/agent-status.module';
import { ProjectModule } from './project/project.module';
import { TimeoutModule } from './timeout/timeout.module';
import { IdentityModule } from './identity/identity.module';
import { ProxyModule } from './proxy/proxy.module';
import { FilesModule } from './files/files.module';
import { TranscriptionModule } from './transcription/transcription.module';
import { TenantModule } from './tenant/tenant.module';
import { TenantGuard } from './tenant/tenant.guard';
import { HealthController } from './health.controller';
import { BifrostModule } from './bifrost/bifrost.module';
import { BudgetsModule } from './budgets/budgets.module';
import { PermissionModule } from './permission/permission.module';
import { CleanupModule } from './cleanup/cleanup.module';
import { GatewayModule } from './gateway/gateway.module';
import { ScheduleModule } from './schedule/schedule.module';
import { UserModule } from './user/user.module';
import { DefaultsModule } from './defaults/defaults.module';
import { WorkspaceModule } from './workspace/workspace.module';
import { AgentModule } from './agent/agent.module';
import { StoreModule } from './store/store.module';
import { BuilderModule } from './builder/builder.module';
import { DeliveryModule } from './delivery/delivery.module';
import { ProjectSkillsModule } from './project-skills/project-skills.module';
import { AgentUpdateModule } from './agent-update/agent-update.module';
import { PRIVATE_MODULES } from './private-loader';
import { ProjectPoolModule } from './pool/project-pool.module';
import { EnvironmentModule } from './environment/environment.module';
import { ProjectEnvironmentModule } from './project-environment/project-environment.module';
import { PublishModule } from './publish/publish.module';
import { ProjectExportModule } from './export/project-export.module';
import { AdminModule } from './admin/admin.module';
import { CallLogCleanupModule, ExternalServicesModule } from './external-services';
import { CustomServicesModule } from './external-services/custom/custom-services.module';
import { DoorbellQueueModule } from './external-services/doorbell/doorbell-queue.module';
import { DoorbellModule } from './external-services/doorbell/doorbell.module';
import { StorageModule } from './storage/storage.module';
import { LimitModule } from './limit/limit.module';
import { ResourcePresetModule } from './resource-preset/resource-preset.module';
import { LinkedAccountsModule } from './linked-accounts/linked-accounts.module';
import { ModelProvidersModule } from './model-provider/model-provider.module';
import { PublicApiModule } from './public-api/public-api.module';
import { SignInProvidersModule } from './sign-in-provider/sign-in-provider.module';
import { MeterEmailsModule } from './meter/meter-emails.module';
import { MeterEventCleanupModule } from './meter/meter-event-cleanup.module';
import { MeterModule } from './meter/meter.module';
import { WebSearchModule } from './web-search/web-search.module';
import { CustomDomainModule } from './custom-domain/custom-domain.module';

function parseRedisUrl(url: string) {
  const parsed = new URL(url);
  return {
    host: parsed.hostname || 'localhost',
    port: parseInt(parsed.port || '6379', 10),
    ...(parsed.password ? { password: parsed.password } : {}),
    ...(parsed.pathname && parsed.pathname !== '/' ? { db: parseInt(parsed.pathname.slice(1), 10) } : {}),
  };
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
    }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: parseRedisUrl(config.getOrThrow<string>('redisUrl')),
      }),
    }),
    BullBoardModule.forRoot({
      route: '/admin/queues',
      adapter: BullBoardFastifyAdapter,
    }),
    TenantModule,
    UserModule,
    IdentityModule,
    PodModule,
    ProjectModule,
    AgentStatusModule,
    WorkspaceModule,
    AgentModule,
    StoreModule,
    BuilderModule,
    DeliveryModule,
    ProjectSkillsModule,
    TimeoutModule,
    ProxyModule,
    FilesModule,
    TranscriptionModule,
    BifrostModule,
    BudgetsModule,
    PermissionModule,
    CleanupModule,
    GatewayModule,
    ScheduleModule,
    DefaultsModule,
    AgentUpdateModule,
    ...PRIVATE_MODULES,
    ProjectPoolModule,
    EnvironmentModule,
    ProjectEnvironmentModule,
    PublishModule,
    ProjectExportModule,
    AdminModule,
    DoorbellQueueModule,
    ExternalServicesModule,
    CustomServicesModule,
    CallLogCleanupModule,
    DoorbellModule,
    StorageModule,
    LimitModule,
    ResourcePresetModule,
    ModelProvidersModule,
    LinkedAccountsModule,
    PublicApiModule,
    SignInProvidersModule,
    CustomDomainModule,
    MeterModule,
    MeterEmailsModule,
    WebSearchModule,
    MeterEventCleanupModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: TenantGuard }],
})
export class AppModule {}
