import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProjectConfigurationBackups } from '../../src/external-services';
import { shippedBuiltInServicesDir } from '../../src/external-services/registry/built-in-services';
import { SecretSealer } from '../../src/sealing/secret-sealer';
import { createExternalServicesTestApp, type ExternalServicesTestApp } from '../support/external-services-app';
import {
  builtInServiceId,
  forgetPlatformServiceConfiguration,
  forgetProjectConfiguration,
  platformOperator,
  storedPlatformServiceConfiguration,
} from '../support/external-service-fixtures';
import { storedProjectConfiguration } from './support/gate';
import { callThroughGate } from './support/gate-proxy';
import {
  configuringProject,
  readProjectService,
  saveProjectService,
  saveServiceConfiguration,
  type ConfiguringProject,
} from './support/generating';
import { environmentDatabase, fileOnDisk } from './support/inbound';
import {
  EMAIL_SERVICE,
  MAILGUN_SIGNING_KEY,
  RECEIVING_DOMAIN,
  runAddressMigration,
  sendMail,
  storeV1Address,
} from './support/incoming-email';

function bootWith(mailgun: { domain: string; signingKey: string }, env: Record<string, string> = {}) {
  return createExternalServicesTestApp({
    builtInsDir: shippedBuiltInServicesDir(),
    env,
    config: { mailgunReceiveDomain: mailgun.domain, mailgunWebhookSigningKey: mailgun.signingKey },
  });
}

describe('incoming email on a deployment upgraded with the Mailgun settings', () => {
  it('imports the receiving domain and signing key once at boot, so email is Available with no operator step', async () => {
    const before = await bootWith({ domain: '', signingKey: '' });
    await forgetPlatformServiceConfiguration(EMAIL_SERVICE);
    await before.close();

    const upgraded = await bootWith({ domain: RECEIVING_DOMAIN, signingKey: MAILGUN_SIGNING_KEY });
    try {
      const operator = await platformOperator(upgraded.app);
      const view = await upgraded.app.inject({
        method: 'GET',
        url: `/api/external-services/platform/services/${await builtInServiceId(EMAIL_SERVICE)}`,
        headers: operator.headers,
      });

      expect(view.statusCode, view.body).toBe(200);
      expect(view.json()).toMatchObject({
        slug: EMAIL_SERVICE,
        available: true,
        serviceConfiguration: { values: { receivingDomain: RECEIVING_DOMAIN }, missing: [] },
      });
      const stored = await storedPlatformServiceConfiguration(EMAIL_SERVICE);
      expect(JSON.stringify(stored)).not.toContain(MAILGUN_SIGNING_KEY);
      expect(
        upgraded.app
          .get(SecretSealer)
          .open(stored?.signingKey as never, `${await builtInServiceId(EMAIL_SERVICE)}|platform|signingKey`)
      ).toBe(MAILGUN_SIGNING_KEY);
    } finally {
      await upgraded.close();
    }
  });

  it('never overwrites a Service configuration that is already stored', async () => {
    const first = await bootWith({ domain: RECEIVING_DOMAIN, signingKey: MAILGUN_SIGNING_KEY });
    await first.close();

    const later = await bootWith({ domain: 'other.example.test', signingKey: 'another-key' });
    try {
      expect(await storedPlatformServiceConfiguration(EMAIL_SERVICE)).toMatchObject({
        receivingDomain: RECEIVING_DOMAIN,
      });
    } finally {
      await later.close();
    }
  });

  it('writes nothing without the settings, so email stays Needs setup, connects no new Project and its webhook answers 503', async () => {
    const before = await bootWith({ domain: '', signingKey: '' });
    await forgetPlatformServiceConfiguration(EMAIL_SERVICE);
    await before.close();

    const unset = await bootWith({ domain: '', signingKey: '' });
    try {
      await unset.listen();
      expect(await storedPlatformServiceConfiguration(EMAIL_SERVICE)).toBeNull();
      const project = await configuringProject(unset.app);
      expect(await storedProjectConfiguration(EMAIL_SERVICE, project.projectEnvironmentId)).toBeNull();
      const res = await sendMail(unset.app, { to: `abcdefghijklmnop@${RECEIVING_DOMAIN}` });
      expect(res.status).toBe(503);
    } finally {
      await unset.close();
    }
  });
});

describe('receiving email at a Project environment address, through the built-ins adapter', () => {
  let harness: ExternalServicesTestApp;
  let app: NestFastifyApplication;
  let storageRoot: string;
  let serviceId: string;

  beforeAll(async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'incoming-email-'));
    const configured = await bootWith({ domain: '', signingKey: '' });
    await forgetPlatformServiceConfiguration(EMAIL_SERVICE);
    await configured.close();
    harness = await bootWith(
      { domain: RECEIVING_DOMAIN, signingKey: MAILGUN_SIGNING_KEY },
      { STORAGE_MOUNT_PATH: storageRoot }
    );
    app = harness.app;
    await harness.listen();
    serviceId = await builtInServiceId(EMAIL_SERVICE);
  });

  afterAll(async () => {
    await harness.close();
    await rm(storageRoot, { recursive: true, force: true });
  });

  async function receivingProject(): Promise<{ project: ConfiguringProject; localPart: string }> {
    const project = await configuringProject(app);
    const saved = await saveProjectService(app, project, serviceId, {});
    expect(saved.statusCode, saved.body).toBe(200);
    return { project, localPart: saved.json().projectConfiguration.values.localPart as string };
  }

  async function addressOf(project: ConfiguringProject) {
    return callThroughGate(app, { credential: `Bearer ${project.key}`, slug: EMAIL_SERVICE }, '/address');
  }

  it('connects a new Project from the start: an address on the Service host and the Service skill', async () => {
    const project = await configuringProject(app);

    const view = (await readProjectService(app, project, serviceId)).json().projectConfiguration;
    expect(view.values.localPart).toMatch(/^[a-z0-9]{16}$/);
    const told = await addressOf(project);
    expect(told.status).toBe(200);
    expect(await told.json()).toEqual({ address: `${view.values.localPart}@${RECEIVING_DOMAIN}` });
    expect(
      existsSync(
        join(
          storageRoot,
          'projects',
          project.projectEnvironmentId,
          '.opencode/skills',
          `service-${EMAIL_SERVICE}`,
          'SKILL.md'
        )
      )
    ).toBe(true);
  });

  it('gives an environment without a configuration an address once one is saved', async () => {
    const project = await configuringProject(app);
    await forgetProjectConfiguration(EMAIL_SERVICE, project.projectEnvironmentId);

    const notConnected = await addressOf(project);
    expect(notConnected.status).toBe(403);
    expect(notConnected.headers.get('opsiforce-outcome')).toBe('not connected');

    const saved = await saveProjectService(app, project, serviceId, {});
    const localPart = saved.json().projectConfiguration.values.localPart as string;
    expect(localPart).toMatch(/^[a-z0-9]{16}$/);
    expect(await (await addressOf(project)).json()).toEqual({ address: `${localPart}@${RECEIVING_DOMAIN}` });
  });

  it('refuses to put back a backed-up address another environment has claimed since', async () => {
    const restored = await configuringProject(app);
    const claimer = await configuringProject(app);
    const address = `orders-${crypto.randomUUID().slice(0, 8)}`;
    const backups = app.get(ProjectConfigurationBackups);
    await saveProjectService(app, restored, serviceId, { localPart: address });
    const backedUp = await backups.storedIn(restored.projectEnvironmentId);
    await saveProjectService(app, restored, serviceId, { localPart: `moved-${crypto.randomUUID().slice(0, 8)}` });

    await backups.putBack(restored.projectEnvironmentId, backedUp);
    expect(await (await addressOf(restored)).json()).toEqual({ address: `${address}@${RECEIVING_DOMAIN}` });

    await saveProjectService(app, restored, serviceId, { localPart: `moved-${crypto.randomUUID().slice(0, 8)}` });
    const claimed = await saveProjectService(app, claimer, serviceId, { localPart: address });
    expect(claimed.statusCode, claimed.body).toBe(200);

    await expect(backups.putBack(restored.projectEnvironmentId, backedUp)).rejects.toThrow();
    expect(await (await addressOf(claimer)).json()).toEqual({ address: `${address}@${RECEIVING_DOMAIN}` });
    expect(await (await addressOf(restored)).json()).not.toEqual({ address: `${address}@${RECEIVING_DOMAIN}` });
  });

  it('gives the configuration dialog the receiving domain its address template needs, and no secret', async () => {
    const project = await configuringProject(app);

    const view = await readProjectService(app, project, serviceId);

    expect(view.statusCode, view.body).toBe(200);
    expect(view.json().templateValues).toEqual({ 'serviceConfiguration.receivingDomain': RECEIVING_DOMAIN });
    expect(view.body).not.toContain(MAILGUN_SIGNING_KEY);
  });

  it('lets the configurer choose the address, refusing one another environment holds, a reserved or a malformed one', async () => {
    const holder = await configuringProject(app);
    const chooser = await configuringProject(app);
    const chosen = `orders-${crypto.randomUUID().slice(0, 8)}`;

    const saved = await saveProjectService(app, holder, serviceId, { localPart: chosen });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await (await addressOf(holder)).json()).toEqual({ address: `${chosen}@${RECEIVING_DOMAIN}` });

    const taken = await saveProjectService(app, chooser, serviceId, { localPart: chosen });
    expect(taken.statusCode).toBe(400);
    expect(taken.body).toContain('is taken');

    const reserved = await saveProjectService(app, chooser, serviceId, { localPart: 'support' });
    expect(reserved.statusCode).toBe(403);
    expect(reserved.json()).toMatchObject({ code: 'configuration-not-allowed', setting: 'localPart' });

    const malformed = await saveProjectService(app, chooser, serviceId, { localPart: 'Orders' });
    expect(malformed.statusCode).toBe(403);
    expect(malformed.json()).toMatchObject({ code: 'configuration-not-allowed', setting: 'localPart' });
  });

  it('lets the operator turn off the common role names through a real save, keeping only the names they list', async () => {
    const operator = await platformOperator(app);
    const chooser = await configuringProject(app);
    const ownName = `desk-${crypto.randomUUID().slice(0, 8)}`;
    const configure = (values: Record<string, unknown>) =>
      saveServiceConfiguration(app, operator, serviceId, { receivingDomain: RECEIVING_DOMAIN, ...values });

    try {
      const turnedOff = await configure({ reserveRoleNames: false, reservedLocalParts: ownName });
      expect(turnedOff.statusCode, turnedOff.body).toBe(200);
      expect(await storedPlatformServiceConfiguration(EMAIL_SERVICE)).toMatchObject({ reserveRoleNames: false });

      const roleName = await saveProjectService(app, chooser, serviceId, { localPart: 'support' });
      expect(roleName.statusCode, roleName.body).toBe(200);

      const listed = await saveProjectService(app, chooser, serviceId, { localPart: ownName });
      expect(listed.statusCode).toBe(403);
      expect(listed.json()).toMatchObject({ code: 'configuration-not-allowed', setting: 'localPart' });
    } finally {
      await saveProjectService(app, chooser, serviceId, { localPart: `freed-${crypto.randomUUID().slice(0, 8)}` });
      await configure({ reserveRoleNames: true, reservedLocalParts: '' });
    }
  });

  it('stores mail sent to the address as an email.received Event with its attachments as files', async () => {
    const { project, localPart } = await receivingProject();

    const res = await sendMail(app, {
      to: `${localPart.toUpperCase()}@${RECEIVING_DOMAIN}`,
      subject: 'Order 7',
      text: 'Two boxes, please.',
      attachments: [{ filename: 'order.csv', mimeType: 'text/csv', text: 'sku,qty\nbox,2\n' }],
    });

    expect(res.status, await res.text()).toBe(200);
    const stored = await environmentDatabase(storageRoot, project.projectEnvironmentId);
    expect(stored.events).toEqual([
      expect.objectContaining({
        service: EMAIL_SERVICE,
        type: 'email.received',
        data: expect.objectContaining({
          address: localPart,
          recipient: `${localPart}@${RECEIVING_DOMAIN}`,
          from: 'ann@customer.example',
          subject: 'Order 7',
          text: 'Two boxes, please.',
          attachments: [{ filename: 'order.csv', mimeType: 'text/csv', size: 14 }],
        }),
      }),
    ]);
    expect(stored.eventFiles).toEqual([expect.objectContaining({ name: 'order.csv', mimeType: 'text/csv' })]);
    expect(await fileOnDisk(storageRoot, project.projectEnvironmentId, stored.eventFiles[0].path)).toBe(
      'sku,qty\nbox,2\n'
    );
  });

  it('refuses mail with a wrong signature and stores nothing', async () => {
    const { project, localPart } = await receivingProject();

    const res = await sendMail(app, { to: `${localPart}@${RECEIVING_DOMAIN}`, signingKey: 'not-the-key' });

    expect(res.status).toBe(401);
    expect((await res.json()).message).toMatch(/signature does not match/);
    expect((await environmentDatabase(storageRoot, project.projectEnvironmentId)).events).toEqual([]);
  });

  it('answers 200 to mail for an address no environment has', async () => {
    const res = await sendMail(app, { to: `nobodyhasthisone@${RECEIVING_DOMAIN}` });

    expect(res.status, await res.text()).toBe(200);
  });

  it('stops receiving at an address once its environment is disconnected', async () => {
    const { project, localPart } = await receivingProject();
    const disconnected = await app.inject({
      method: 'DELETE',
      url: `/api/external-services/projects/${project.projectId}/environments/${project.projectEnvironmentId}/services/${serviceId}/configuration`,
      headers: project.configurer.headers,
    });
    expect(disconnected.statusCode, disconnected.body).toBeLessThan(300);

    await sendMail(app, { to: `${localPart}@${RECEIVING_DOMAIN}` });

    expect((await environmentDatabase(storageRoot, project.projectEnvironmentId)).events).toEqual([]);
  });

  it('moves an existing address into a Project configuration that receives, keeping it claimed', async () => {
    const project = await configuringProject(app);
    await forgetProjectConfiguration(EMAIL_SERVICE, project.projectEnvironmentId);
    await storeV1Address(project.projectEnvironmentId, `k3p9x2mq7fd41abv@${RECEIVING_DOMAIN}`);

    await runAddressMigration();

    const view = (await readProjectService(app, project, serviceId)).json().projectConfiguration;
    expect(view).toMatchObject({ values: { localPart: 'k3p9x2mq7fd41abv' } });
    await sendMail(app, { to: `k3p9x2mq7fd41abv@${RECEIVING_DOMAIN}`, subject: 'Still here' });
    expect((await environmentDatabase(storageRoot, project.projectEnvironmentId)).events).toEqual([
      expect.objectContaining({ data: expect.objectContaining({ subject: 'Still here' }) }),
    ]);
    const other = await configuringProject(app);
    const taken = await saveProjectService(app, other, serviceId, { localPart: 'k3p9x2mq7fd41abv' });
    expect(taken.statusCode).toBe(400);
    expect(taken.json().errors).toEqual([{ pointer: '/localPart', message: 'is taken' }]);
  });

  it('keeps the local part of an address on another domain, now on the configured one', async () => {
    const project = await configuringProject(app);
    await forgetProjectConfiguration(EMAIL_SERVICE, project.projectEnvironmentId);
    await storeV1Address(project.projectEnvironmentId, 'Q1W2E3R4T5Y6U7I8@old-mail.example.test');

    await runAddressMigration();

    expect(await (await addressOf(project)).json()).toEqual({ address: `q1w2e3r4t5y6u7i8@${RECEIVING_DOMAIN}` });
    await sendMail(app, { to: `q1w2e3r4t5y6u7i8@${RECEIVING_DOMAIN}` });
    expect((await environmentDatabase(storageRoot, project.projectEnvironmentId)).events).toHaveLength(1);
  });

  it('leaves an environment that already has its own address as it is', async () => {
    const { project, localPart } = await receivingProject();
    await storeV1Address(project.projectEnvironmentId, `zzzzyyyyxxxxwwww@${RECEIVING_DOMAIN}`);

    await runAddressMigration();

    expect((await readProjectService(app, project, serviceId)).json().projectConfiguration.values.localPart).toBe(
      localPart
    );
  });
});
