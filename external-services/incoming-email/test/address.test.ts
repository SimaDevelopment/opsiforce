import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { testService } from '@opsiforce/external-service-sdk/testing';

import service from '../service.ts';

const serviceConfiguration = {
  receivingDomain: 'mail.example.com',
  additionalDomains: [{ id: 'li_inbox', domain: 'Inbox.Example.org' }],
  signingKey: 'mailgun-signing-key',
  reservedLocalParts: 'support, info\nno-reply',
};

function posted(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

async function addressOf(projectConfiguration: Record<string, string>, configuration: object = serviceConfiguration) {
  const res = await testService(service, { serviceConfiguration: configuration, projectConfiguration }).fetch(
    '/address'
  );
  return ((await res.json()) as { address: string }).address;
}

function ask(projectConfiguration: Record<string, string>) {
  return testService(service, { serviceConfiguration }).canAccessProject({ user: 'u-1', projectConfiguration });
}

function askFor(configuration: object, localPart: string) {
  return testService(service, { serviceConfiguration: configuration }).canAccessProject({
    user: 'u-1',
    projectConfiguration: { localPart },
  });
}

describe('incoming-email domains', () => {
  it('offers the default domain first, then every additional one, lowercased', async () => {
    const kit = testService(service, { serviceConfiguration, projectConfiguration: {} });

    const res = await kit.fetch(
      '/.well-known/opsiforce/options/domains',
      posted({ form: 'projectForm', values: {}, query: '' })
    );

    assert.deepEqual(await res.json(), [
      { value: 'mail.example.com', label: 'mail.example.com', description: 'Default domain' },
      { value: 'inbox.example.org', label: 'inbox.example.org' },
    ]);
  });

  it('renders the address on the picked domain, and on the default one when none is picked', async () => {
    assert.equal(await addressOf({ localPart: 'orders', domain: 'inbox.example.org' }), 'orders@inbox.example.org');
    assert.equal(await addressOf({ localPart: 'orders' }), 'orders@mail.example.com');
  });

  it('keeps the picked domain once it is no longer offered, as the dialog shows it, and refuses saving it again', async () => {
    const withoutInbox = { ...serviceConfiguration, additionalDomains: [] };

    assert.equal(
      await addressOf({ localPart: 'orders', domain: 'inbox.example.org' }, withoutInbox),
      'orders@inbox.example.org'
    );
    const answer = await testService(service, { serviceConfiguration: withoutInbox }).canAccessProject({
      user: 'u-1',
      projectConfiguration: { localPart: 'orders', domain: 'inbox.example.org' },
    });
    assert.equal('setting' in answer && answer.setting, 'domain');
  });
});

describe('incoming-email address rules', () => {
  it('allows a free, well-formed address on an offered domain, and a blank one the platform will generate', async () => {
    assert.deepEqual(await ask({ localPart: 'orders.eu', domain: 'inbox.example.org' }), { allowed: true });
    assert.deepEqual(await ask({}), { allowed: true });
  });

  it('refuses a reserved address, ignoring dots, hyphens and underscores', async () => {
    for (const localPart of ['support', 'in.fo', 'noreply', 'no_reply']) {
      assert.deepEqual(await ask({ localPart }), {
        allowed: false,
        setting: 'localPart',
        message: 'This address is reserved on this deployment. Choose another one.',
      });
    }
  });

  it('reserves the common role names until the operator turns them off, and always the names they list', async () => {
    const { reservedLocalParts: _unset, ...roleNamesOnly } = serviceConfiguration;
    const ownListOnly = { ...roleNamesOnly, reserveRoleNames: false, reservedLocalParts: 'orders-desk' };

    assert.equal((await askFor(roleNamesOnly, 'legal')).allowed, false);
    assert.deepEqual(await askFor(ownListOnly, 'legal'), { allowed: true });
    assert.equal((await askFor(ownListOnly, 'ordersdesk')).allowed, false);
  });

  it('refuses an address with capitals, other characters or a separator at either end', async () => {
    for (const localPart of ['Orders', 'orders+eu', '.orders', 'orders-', 'or..ders']) {
      const answer = await ask({ localPart });
      assert.equal(answer.allowed, false, localPart);
      assert.equal('setting' in answer && answer.setting, 'localPart');
    }
  });

  it('refuses a domain the deployment does not receive on', async () => {
    assert.deepEqual(await ask({ localPart: 'orders', domain: 'elsewhere.example.net' }), {
      allowed: false,
      setting: 'domain',
      message: 'elsewhere.example.net is not a receiving domain of this deployment.',
    });
  });
});
