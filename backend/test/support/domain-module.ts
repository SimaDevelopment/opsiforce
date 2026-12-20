import { Global, InjectionToken, Module, type Provider, type Type } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { AgentBundleReader } from '../../src/agent/agent-bundle.reader';
import { AgentBundleWriter } from '../../src/agent/agent-bundle.writer';
import { AgentExportService } from '../../src/agent/agent-export.service';
import { AgentImportService } from '../../src/agent/agent-import.service';
import { AgentProfileService } from '../../src/agent/agent-profile.service';
import { AgentReconcilerService } from '../../src/agent/agent-reconciler.service';
import { AgentRepository } from '../../src/agent/agent.repository';
import { AgentService } from '../../src/agent/agent.service';
import { AgentTemplateStore } from '../../src/agent-template/agent-template.store';
import { SkillAvailability } from '../../src/store/skill-availability';
import { SkillPublishService } from '../../src/store/skill-publish.service';
import { SkillReconcilerService } from '../../src/store/skill-reconciler.service';
import { SkillRepository } from '../../src/store/skill.repository';
import { SkillService } from '../../src/store/skill.service';
import { AgentConnectionService } from '../../src/agent-session/agent-connection.service';
import { AgentSessionGateway } from '../../src/agent-session/agent-session.gateway';
import { PlatformPromptService } from '../../src/agent-session/platform-prompt.service';
import { PodOpencodeClient } from '../../src/agent-session/pod-opencode.client';
import { AgentUpdateK8sService } from '../../src/agent-update/agent-update.k8s.service';
import { AgentUpdateService } from '../../src/agent-update/agent-update.service';
import { BuilderChatRepository } from '../../src/builder/builder-chat.repository';
import { BuilderChatService } from '../../src/builder/builder-chat.service';
import { CustomDomainCluster } from '../../src/custom-domain/custom-domain-cluster';
import { AGENT_WORKSPACE_UPDATE_QUEUE } from '../../src/agent-update/agent-update.types';
import { DefaultsService } from '../../src/defaults/defaults.service';
import { DeliveryRepository } from '../../src/delivery/delivery.repository';
import { DeliveryService } from '../../src/delivery/delivery.service';
import { EnvironmentSkillsService } from '../../src/delivery/environment-skills';
import { SKILL_DELIVERY_QUEUE } from '../../src/delivery/delivery.types';
import { PodReloadClient } from '../../src/delivery/pod-reload.client';
import { SkillDeliveryRepository } from '../../src/delivery/skill-delivery.repository';
import { SkillDeliveryService } from '../../src/delivery/skill-delivery.service';
import { SkillSwitchRepository } from '../../src/delivery/skill-switch.repository';
import { WorkspaceWriter } from '../../src/delivery/workspace-writer';
import { EnvironmentService } from '../../src/environment/environment.service';
import { GatewayKeyService } from '../../src/gateway/gateway-key.service';
import { GitService } from '../../src/git/git.service';
import { ForwardedIdentityService } from '../../src/identity/forwarded-identity.service';
import { PermissionGuard } from '../../src/permission/permission.guard';
import { AppReadinessService } from '../../src/project/app-readiness.service';
import { AppService } from '../../src/project/app.service';
import { AgentObservationsService } from '../../src/project/agent-observations.service';
import { AGENT_STATUS_TIMER, AgentStatusService } from '../../src/project/agent-status.service';
import { ProjectAuthService } from '../../src/project/project-auth.service';
import { ProjectEventsService } from '../../src/project/project-events.service';
import { ProjectProvenanceRepository } from '../../src/project/project-provenance.repository';
import { ProjectFilesService } from '../../src/project/project-files.service';
import { ProjectService } from '../../src/project/project.service';
import { PROJECT_DUPLICATE_QUEUE } from '../../src/project/project-duplicate.types';
import { ProjectImportService } from '../../src/project/project-import.service';
import { ProjectImportUploadService } from '../../src/project/project-import-upload.service';
import { PROJECT_IMPORT_QUEUE } from '../../src/project/project-import.types';
import { ProjectEnvironmentService } from '../../src/project-environment/project-environment.service';
import { EnvironmentVariablesService } from '../../src/project-environment/environment-variables.service';
import { PublicUrlService } from '../../src/project-environment/public-url.service';
import { PublishBackups } from '../../src/publish-backup/publish-backups';
import { DIRECTORY_USAGE_STRATEGY } from '../../src/storage/directory-usage.strategy';
import { ProjectPoolService } from '../../src/pool/project-pool.service';
import { PROJECT_POOL_QUEUE, PROJECT_POOL_TEARDOWN_QUEUE } from '../../src/pool/project-pool.types';
import { ModelProvidersService } from '../../src/model-provider/model-provider.service';
import { PodCacheService } from '../../src/pod/pod.cache.service';
import { PodService } from '../../src/pod/pod.service';
import { ProxyService } from '../../src/proxy/proxy.service';
import { ScheduleService } from '../../src/schedule/schedule.service';
import { SecretSealer } from '../../src/sealing/secret-sealer';
import { TenantService } from '../../src/tenant/tenant.service';
import { TimeoutService } from '../../src/timeout/timeout.service';
import { UserService } from '../../src/user/user.service';
import { WorkspaceService } from '../../src/workspace/workspace.service';
import { BifrostService } from '../../src/bifrost/bifrost.service';
import { BudgetChecks } from '../../src/budgets/budget-checks.service';
import { BUDGET_CHECK_QUEUE, BUDGET_EMAIL_QUEUE } from '../../src/budgets/budgets.types';
import { METER_EMAIL_QUEUE } from '../../src/meter/meter-email-job';
import { Mailer } from '../../src/mail/mailer';
import { EXTERNAL_SERVICE_DOORBELL_QUEUE } from '../../src/external-services/doorbell/doorbell.types';
import {
  FakeAgentUpdateK8sService,
  FakeBifrostService,
  FakeCoalescingQueue,
  FakePodCacheService,
  FakePodService,
  FakeProjectAuthService,
  FakeProjectEventsService,
  FakeProjectPoolService,
  FakeQueue,
  FakeScheduleService,
  FakeTimeoutService,
  fakeTimer,
} from './infra-fakes';

const REAL_SERVICES = [
  AgentBundleReader,
  AgentBundleWriter,
  AgentConnectionService,
  AgentExportService,
  AgentImportService,
  AgentObservationsService,
  AgentProfileService,
  AgentReconcilerService,
  AgentRepository,
  AgentService,
  AgentSessionGateway,
  AgentStatusService,
  AgentTemplateStore,
  AgentUpdateService,
  AppReadinessService,
  AppService,
  BuilderChatRepository,
  BuilderChatService,
  BudgetChecks,
  CustomDomainCluster,
  DefaultsService,
  DeliveryRepository,
  DeliveryService,
  EnvironmentService,
  EnvironmentSkillsService,
  EnvironmentVariablesService,
  ForwardedIdentityService,
  GatewayKeyService,
  GitService,
  Mailer,
  ModelProvidersService,
  PermissionGuard,
  PlatformPromptService,
  PodOpencodeClient,
  PodReloadClient,
  ProjectEnvironmentService,
  ProjectFilesService,
  ProjectImportService,
  ProjectImportUploadService,
  ProjectProvenanceRepository,
  ProjectService,
  ProxyService,
  PublicUrlService,
  PublishBackups,
  SecretSealer,
  SkillAvailability,
  SkillDeliveryRepository,
  SkillDeliveryService,
  SkillSwitchRepository,
  SkillPublishService,
  SkillReconcilerService,
  SkillRepository,
  SkillService,
  TenantService,
  UserService,
  WorkspaceService,
  WorkspaceWriter,
];

const FAKED_SERVICES: { provide: InjectionToken; useClass: Type }[] = [
  { provide: AgentUpdateK8sService, useClass: FakeAgentUpdateK8sService },
  { provide: BifrostService, useClass: FakeBifrostService },
  { provide: PodCacheService, useClass: FakePodCacheService },
  { provide: PodService, useClass: FakePodService },
  { provide: ProjectAuthService, useClass: FakeProjectAuthService },
  { provide: ProjectEventsService, useClass: FakeProjectEventsService },
  { provide: ProjectPoolService, useClass: FakeProjectPoolService },
  { provide: ScheduleService, useClass: FakeScheduleService },
  { provide: TimeoutService, useClass: FakeTimeoutService },
  { provide: getQueueToken(PROJECT_DUPLICATE_QUEUE), useClass: FakeQueue },
  { provide: getQueueToken(PROJECT_IMPORT_QUEUE), useClass: FakeQueue },
  { provide: getQueueToken(AGENT_WORKSPACE_UPDATE_QUEUE), useClass: FakeQueue },
  { provide: getQueueToken(SKILL_DELIVERY_QUEUE), useClass: FakeQueue },
  { provide: getQueueToken(PROJECT_POOL_QUEUE), useClass: FakeQueue },
  { provide: getQueueToken(PROJECT_POOL_TEARDOWN_QUEUE), useClass: FakeQueue },
  { provide: getQueueToken(EXTERNAL_SERVICE_DOORBELL_QUEUE), useClass: FakeCoalescingQueue },
  { provide: getQueueToken(BUDGET_CHECK_QUEUE), useClass: FakeCoalescingQueue },
  { provide: getQueueToken(BUDGET_EMAIL_QUEUE), useClass: FakeCoalescingQueue },
  { provide: getQueueToken(METER_EMAIL_QUEUE), useClass: FakeCoalescingQueue },
];

export const DOMAIN_TEST_PROVIDERS: Provider[] = [
  ...REAL_SERVICES,
  ...FAKED_SERVICES,
  { provide: AGENT_STATUS_TIMER, useFactory: fakeTimer },
  { provide: DIRECTORY_USAGE_STRATEGY, useValue: { measure: async () => new Map() } },
];

@Global()
@Module({
  providers: DOMAIN_TEST_PROVIDERS,
  exports: [
    ...REAL_SERVICES,
    ...FAKED_SERVICES.map(({ provide }) => provide),
    AGENT_STATUS_TIMER,
    DIRECTORY_USAGE_STRATEGY,
  ],
})
export class DomainTestModule {}
