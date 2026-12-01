import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { pickerIncludes, type Secret, type UserSelection } from '@opsiforce/external-service-sdk';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db';
import { agents, environments, projectEnvironments, projectPublishJobs, projects, skills } from '../../db/schema';
import { AgentProfileService } from '../../src/agent/agent-profile.service';
import type { AgentCaller, AgentRow } from '../../src/agent/agent.types';
import { ProjectConfigurationCarry } from '../../src/external-services/configuration/project-configuration-carry';
import { ProjectConfigurationStore } from '../../src/external-services/configuration/project-configuration.store';
import { ConfigurationsAtCreate } from '../../src/external-services/test-lane/configurations-at-create';
import { PRODUCTION_ENVIRONMENT_SLUG } from '../../src/environment/environment.types';
import { ProjectService } from '../../src/project/project.service';
import { PublishService } from '../../src/publish/publish.service';
import { seedLiveAgent } from '../support/agent-fixtures';
import { createExternalServicesTestApp, type ExternalServicesTestApp } from '../support/external-services-app';
import { ensureExternalServiceBuilder, TENANT_SERVICES } from '../support/custom-services';
import { tenantAdmin, type PersonFixture } from '../support/external-service-fixtures';
import { addMember, createProject, stampProjectKind, type MemberFixture } from '../support/project-fixtures';
import { gatewayUrlOf } from './support/gate-proxy';
import { projectServiceUrl } from './support/generating';
import {
  callableService,
  consumerIn,
  freePort,
  publishCustomService,
  saveCustomServiceConfiguration,
  type PublishedService,
} from './support/published-services';
import { startSdk2ServicePod, type Sdk2ServicePod } from './support/sdk2-service-pod';
import type { GateCallerFixture } from './support/gate';

const WRITE_REFUSAL = 'This Project writes to Deploys, which you may not write to.';

const DEPLOYS_MANIFEST = {
  sdk: 2,
  displayName: 'Fixture Deploys',
  description: 'A pretend deploy tool that lets only some people write.',
  connectedByDefault: true,
  serviceForm: [
    { key: 'apiToken', type: 'secret', label: 'API token', required: true },
    { key: 'canWrite', type: 'users', label: 'Can write' },
  ],
  projectForm: [
    { key: 'access', type: 'select', label: 'Access', options: { call: 'access' } },
    { key: 'deployKey', type: 'secret', label: 'Deploy key' },
  ],
} as const;

type Behaviour = 'decide' | 'throw' | 'hold';

function mayWrite(canWrite: unknown, user: string): boolean {
  return pickerIncludes(canWrite as UserSelection | undefined, user);
}

function projectsCreatedBy(person: MemberFixture) {
  return db.select({ id: projects.id }).from(projects).where(eq(projects.createdBy, person.userId));
}

const AGENT_CREATORS = ['can_manage_agents', 'can_configure_project_external_services', 'can_publish_project'];

describe('every write of a Project configuration asks for the user writing', () => {
  let harness: ExternalServicesTestApp;
  let app: NestFastifyApplication;
  let backendUrl: string;
  let storageRoot: string;
  let podPort: number;
  let admin: PersonFixture;
  let writer: MemberFixture;
  let reader: MemberFixture;
  let service: PublishedService;
  let consumer: GateCallerFixture;
  let pod: Sdk2ServicePod | undefined;
  let behaviour: Behaviour;
  let asking: () => void = () => undefined;
  let answering: Promise<void> = Promise.resolve();

  beforeAll(async () => {
    await ensureExternalServiceBuilder();
    storageRoot = await mkdtemp(join(tmpdir(), 'configuration-writes-'));
    podPort = await freePort();
    harness = await createExternalServicesTestApp({
      env: { STORAGE_MOUNT_PATH: storageRoot },
      servicePodPort: podPort,
      serviceStartHoldMs: 1_500,
    });
    app = harness.app;
    backendUrl = await harness.listen();
  });

  afterAll(async () => {
    await harness.close();
    await rm(storageRoot, { recursive: true, force: true });
  });

  beforeEach(async () => {
    behaviour = 'decide';
    admin = await tenantAdmin(app);
    writer = await addMember(app, admin.tenant, AGENT_CREATORS);
    reader = await addMember(app, admin.tenant, AGENT_CREATORS);
    service = await publishCustomService(app, admin, storageRoot, { slug: 'deploys', manifest: DEPLOYS_MANIFEST });
    const saved = await saveCustomServiceConfiguration(app, admin, service.id, {
      apiToken: 'deploys-token',
      canWrite: { mode: 'selected', userIds: [writer.userId] },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    consumer = await consumerIn(app, admin.tenant);
    pod = await startSdk2ServicePod({
      gatewayKey: service.key,
      gatewayUrl: gatewayUrlOf(backendUrl),
      port: podPort,
      manifest: DEPLOYS_MANIFEST,
      handlers: {
        options: {
          access: (_draft, ctx) => [
            { value: 'read', label: 'Read' },
            ...(mayWrite(ctx.serviceConfiguration.canWrite, ctx.user ?? '')
              ? [{ value: 'write', label: 'Write' }]
              : []),
          ],
        },
        canAccessProject: async (projectConfiguration, ctx) => {
          if (behaviour === 'throw') throw new Error('the deploy tool is down');
          if (projectConfiguration.deployKey !== undefined) (projectConfiguration.deployKey as Secret).reveal();
          if (behaviour === 'hold' && projectConfiguration.access === 'write') {
            behaviour = 'decide';
            asking();
            await answering;
          }
          return projectConfiguration.access !== 'write' || mayWrite(ctx.serviceConfiguration.canWrite, ctx.user)
            ? ctx.allow()
            : ctx.notAllowed({ setting: 'access', message: WRITE_REFUSAL });
        },
      },
    });
  });

  afterEach(async () => {
    await pod?.close();
    pod = undefined;
  });

  async function deploys() {
    return callableService(app, admin.tenant.tenantId, 'deploys');
  }

  async function configurationOf(projectEnvironmentId: string) {
    return app.get(ProjectConfigurationStore).read(await deploys(), projectEnvironmentId);
  }

  async function connect(projectEnvironmentId: string, access: 'read' | 'write'): Promise<void> {
    await app.get(ProjectConfigurationStore).save(await deploys(), projectEnvironmentId, { access });
  }

  function restrictAllowedUsers(userIds: string[]) {
    return app.inject({
      method: 'PUT',
      url: `${TENANT_SERVICES}/${service.id}/allowed-users`,
      headers: admin.headers,
      payload: { selection: { mode: 'selected', userIds } },
    });
  }

  function projectSaveHooks() {
    return pod?.hooks.filter((hook) => hook.hook === 'onProjectConfigurationSaved') ?? [];
  }

  describe('the chat bar save', () => {
    function save(person: MemberFixture, access: string) {
      return app.inject({
        method: 'PUT',
        url: `${projectServiceUrl(consumer, service.id)}/configuration`,
        headers: person.headers,
        payload: { values: { access } },
      });
    }

    it('asks while the stored configuration is held, so no other write lands between the question and the save', async () => {
      await connect(consumer.projectEnvironmentId, 'read');
      const asked = new Promise<void>((resolve) => (asking = resolve));
      let answer: () => void = () => undefined;
      answering = new Promise<void>((resolve) => (answer = resolve));
      behaviour = 'hold';
      let answeredAt = Number.POSITIVE_INFINITY;
      let otherWroteAt = 0;

      const saving = save(writer, 'write');
      await asked;
      const other = app
        .get(ProjectConfigurationStore)
        .save(await deploys(), consumer.projectEnvironmentId, { access: 'read' })
        .then(() => (otherWroteAt = Date.now()));
      await new Promise((resolve) => setTimeout(resolve, 300));
      answeredAt = Date.now();
      answer();
      const [saved] = await Promise.all([saving, other]);

      expect(saved.statusCode, saved.body).toBe(200);
      expect(otherWroteAt).toBeGreaterThanOrEqual(answeredAt);
    });

    it('refuses a value the options never offered, naming the setting, storing nothing and running no hook', async () => {
      const offered = await app.inject({
        method: 'POST',
        url: `${projectServiceUrl(consumer, service.id)}/options/access`,
        headers: reader.headers,
        payload: { values: {} },
      });
      expect(offered.statusCode, offered.body).toBe(200);
      expect(offered.json().map((option: { value: string }) => option.value)).toEqual(['read']);
      const before = await configurationOf(consumer.projectEnvironmentId);

      const res = await save(reader, 'write');

      expect(res.statusCode, res.body).toBe(403);
      expect(res.json()).toMatchObject({
        code: 'configuration-not-allowed',
        setting: 'access',
        message: WRITE_REFUSAL,
      });
      expect(await configurationOf(consumer.projectEnvironmentId)).toEqual(before);
      expect(projectSaveHooks()).toEqual([]);
    });

    it('saves the same value for someone the service lets write', async () => {
      const res = await save(writer, 'write');

      expect(res.statusCode, res.body).toBe(200);
      expect((await configurationOf(consumer.projectEnvironmentId)).values).toEqual({ access: 'write' });
    });
  });

  describe('Publish', () => {
    async function productionId(): Promise<string> {
      const [production] = await db
        .select({ id: environments.id })
        .from(environments)
        .where(
          and(eq(environments.tenantId, admin.tenant.tenantId), eq(environments.slug, PRODUCTION_ENVIRONMENT_SLUG))
        );
      return production.id;
    }

    function publish(person: MemberFixture, environmentId: string) {
      return app
        .get(PublishService)
        .publish(consumer.projectId, admin.tenant.tenantId, { environmentId, serviceIds: [service.id] }, person.userId);
    }

    it('refuses to carry a configuration the publisher may not write, before anything is queued', async () => {
      await connect(consumer.projectEnvironmentId, 'write');
      const production = await productionId();

      await expect(publish(reader, production)).rejects.toMatchObject({
        response: {
          code: 'configuration-not-allowed',
          setting: 'access',
          message: `Fixture Deploys: ${WRITE_REFUSAL}`,
        },
      });

      expect(
        await db.select().from(projectPublishJobs).where(eq(projectPublishJobs.projectId, consumer.projectId))
      ).toEqual([]);
      expect(
        await db
          .select()
          .from(projectEnvironments)
          .where(
            and(
              eq(projectEnvironments.projectId, consumer.projectId),
              eq(projectEnvironments.environmentId, production)
            )
          )
      ).toEqual([]);
    });

    it('queues the Publish for a publisher the service lets write', async () => {
      await connect(consumer.projectEnvironmentId, 'write');

      await expect(publish(writer, await productionId())).resolves.toMatchObject({ status: 'queued' });
    });

    it('leaves a target another Publish adopted while a refused one waited for its answer', async () => {
      await connect(consumer.projectEnvironmentId, 'write');
      const production = await productionId();
      const asked = new Promise<void>((resolve) => (asking = resolve));
      let answer: () => void = () => undefined;
      answering = new Promise<void>((resolve) => (answer = resolve));
      behaviour = 'hold';

      const refused = publish(reader, production);
      await asked;
      const queued = await publish(writer, production);
      answer();

      await expect(refused).rejects.toMatchObject({ response: { code: 'configuration-not-allowed' } });
      expect(queued).toMatchObject({ status: 'queued' });
      expect(
        await db.select().from(projectPublishJobs).where(eq(projectPublishJobs.projectId, consumer.projectId))
      ).toHaveLength(1);
    });

    async function carryAs(person: MemberFixture) {
      const production = await productionId();
      const [target] = await db
        .select({ id: projectEnvironments.id })
        .from(projectEnvironments)
        .where(
          and(eq(projectEnvironments.projectId, consumer.projectId), eq(projectEnvironments.environmentId, production))
        );
      const lines = await app
        .get(ProjectConfigurationCarry)
        .carry(consumer.projectEnvironmentId, target.id, [service.id], {
          publisher: { tenantId: admin.tenant.tenantId, userId: person.userId },
          target: {
            projectId: consumer.projectId,
            projectEnvironmentId: target.id,
            environment: PRODUCTION_ENVIRONMENT_SLUG,
          },
        });
      const carried = await app.get(ProjectConfigurationStore).configuredServiceIds(target.id);
      return { lines, carried };
    }

    it('does not carry what Development was changed to after the Publish was queued, if the publisher may not write it', async () => {
      await connect(consumer.projectEnvironmentId, 'read');
      await expect(publish(reader, await productionId())).resolves.toMatchObject({ status: 'queued' });
      await connect(consumer.projectEnvironmentId, 'write');

      const { lines, carried } = await carryAs(reader);

      expect(lines).toEqual([expect.objectContaining({ outcome: 'failed', code: 'not-allowed' })]);
      expect(carried).not.toContain(service.id);
    });

    it('carries a configuration whose access check reads a Project-form secret', async () => {
      await app
        .get(ProjectConfigurationStore)
        .save(await deploys(), consumer.projectEnvironmentId, { access: 'write', deployKey: 'dk-0123456789abcdef' });
      await expect(publish(writer, await productionId())).resolves.toMatchObject({ status: 'queued' });

      const { lines, carried } = await carryAs(writer);

      expect(lines).toEqual([expect.objectContaining({ outcome: 'carried' })]);
      expect(carried).toContain(service.id);
    });

    it('carries the configuration for a publisher the service lets write', async () => {
      await connect(consumer.projectEnvironmentId, 'write');
      await expect(publish(writer, await productionId())).resolves.toMatchObject({ status: 'queued' });

      const { lines, carried } = await carryAs(writer);

      expect(lines).toEqual([expect.objectContaining({ outcome: 'carried' })]);
      expect(carried).toContain(service.id);
    });
  });

  describe("an Agent's Service settings", () => {
    let agent: AgentRow;
    let agentName: string;
    let skillId: string;

    beforeEach(async () => {
      const seeded = await seedLiveAgent(admin.tenant.tenantId, writer.userId);
      agentName = seeded.displayName;
      const [row] = await db.select().from(agents).where(eq(agents.id, seeded.id));
      agent = { ...row, disabled: false };
      const [skill] = await db.select({ id: skills.id }).from(skills).where(eq(skills.externalServiceId, service.id));
      skillId = skill.id;
      await profiles().setSkill(agent, callerOf(writer), skillId, {});
    });

    function profiles(): AgentProfileService {
      return app.get(AgentProfileService);
    }

    function callerOf(person: MemberFixture): AgentCaller {
      return { tenantId: admin.tenant.tenantId, userId: person.userId, canManageAgents: true };
    }

    function setSettings(person: MemberFixture, access: string) {
      return profiles().setServiceSettings(
        agent,
        callerOf(person),
        skillId,
        { values: { access } },
        { canConfigureProjects: true }
      );
    }

    function createFromAgent(person: MemberFixture) {
      return app.get(ProjectService).create({ agentId: agent.id }, admin.tenant.tenantId, { createdBy: person.userId });
    }

    const refusedCreate = () => ({
      response: {
        code: 'agent-service-settings-not-allowed',
        agentName,
        serviceName: 'Fixture Deploys',
        message: `${agentName} connects Fixture Deploys with access you don't have. Ask an Organization admin to give you access.`,
      },
    });

    it('refuses settings on the Agent page that the editor may not choose', async () => {
      await expect(setSettings(reader, 'write')).rejects.toMatchObject({
        response: { code: 'configuration-not-allowed', setting: 'access', message: WRITE_REFUSAL },
      });
      await expect(setSettings(writer, 'write')).resolves.toBeDefined();
    });

    it('refuses to create a Project from the Agent for someone its settings refuse, creating nothing', async () => {
      await setSettings(writer, 'write');

      await expect(createFromAgent(reader)).rejects.toMatchObject(refusedCreate());

      expect(await projectsCreatedBy(reader)).toEqual([]);
      const created = await createFromAgent(writer);
      expect((await configurationOf(created.id)).values).toEqual({ access: 'write' });
    });

    it('leaves out settings changed to ones the creator may not use before the new Project is configured', async () => {
      await setSettings(writer, 'read');
      const created = await createFromAgent(reader);
      await app.get(ProjectConfigurationStore).forget(await deploys(), created.id);
      await setSettings(writer, 'write');

      await app.get(ConfigurationsAtCreate).startConfigurations(created.id);

      expect((await configurationOf(created.id)).saved).toBe(false);
    });

    it('refuses a Duplicate for someone the Agent settings refuse', async () => {
      await setSettings(writer, 'write');
      const source = await createFromAgent(writer);

      await expect(
        app.get(ProjectService).duplicate(source.id, admin.tenant.tenantId, undefined, reader.userId)
      ).rejects.toMatchObject(refusedCreate());
    });
  });

  describe('a service that connects every new Project', () => {
    it("leaves out a service a Skill or Agent Builder chat's author may not use", async () => {
      expect((await restrictAllowedUsers([writer.userId])).statusCode).toBe(200);
      const chat = await createProject(app, admin.tenant, { createdBy: reader.userId });
      await stampProjectKind(chat, 'skill_builder_chat');
      await app.get(ProjectConfigurationStore).forget(await deploys(), chat);

      await app.get(ConfigurationsAtCreate).startConfigurations(chat);

      expect((await configurationOf(chat)).saved).toBe(false);
    });

    it('leaves out a service the creator is not among the Allowed users of', async () => {
      expect((await restrictAllowedUsers([writer.userId])).statusCode).toBe(200);

      const refused = await createProject(app, admin.tenant, { createdBy: reader.userId });
      const allowed = await createProject(app, admin.tenant, { createdBy: writer.userId });

      expect((await configurationOf(refused)).saved).toBe(false);
      expect((await configurationOf(allowed)).saved).toBe(true);
    });

    it("leaves out a service whose canAccessProject doesn't let the creator in", async () => {
      behaviour = 'throw';

      const created = await createProject(app, admin.tenant, { createdBy: reader.userId });

      expect((await configurationOf(created)).saved).toBe(false);
    });
  });
});
