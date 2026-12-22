import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Secret } from '@opsiforce/external-service-sdk';

import { assertAccepted, assertRefused } from './support/check.ts';
import { trelloManifest, type JsonObject } from './support/fixtures.ts';
import { generateServiceTypes } from '../src/service-types.ts';
import { checkServiceManifest } from '../src/check-manifest.ts';
import { withSecrets } from '../src/form-levels.ts';

const clientFields: JsonObject[] = [
  { key: 'authorizeUrl', label: 'Authorize URL', type: 'text', default: 'https://auth.example.com/authorize' },
  { key: 'tokenUrl', label: 'Token URL', type: 'text', default: 'https://auth.example.com/token' },
  { key: 'clientId', label: 'Client ID', type: 'text', required: true },
  { key: 'clientSecret', label: 'Client secret', type: 'secret', required: true },
];

function oauthField(overrides: JsonObject = {}): JsonObject {
  return {
    key: 'account',
    label: 'Your account',
    type: 'oauth',
    authorizeUrl: 'authorizeUrl',
    tokenUrl: 'tokenUrl',
    clientId: 'clientId',
    clientSecret: 'clientSecret',
    scopes: ['read', 'write'],
    ...overrides,
  };
}

function personalWith(field: JsonObject): JsonObject {
  const manifest = trelloManifest();
  manifest.mode = 'personal';
  manifest.serviceForm.push(...clientFields);
  manifest.userForm = [field];
  return manifest;
}

function sharedWith(field: JsonObject): JsonObject {
  const manifest = trelloManifest();
  manifest.serviceForm.push(...clientFields, field);
  return manifest;
}

const serviceFieldCount = 6;

test('an oauth field in a User form reads its client from the Service configuration', () => {
  assertAccepted(
    personalWith(
      oauthField({
        authorizeParams: { prompt: 'consent', access_type: 'offline' },
        tokenAuth: 'basic',
        accountLabel: { pointer: '/user/email' },
      })
    )
  );
});

test('an oauth field in a Service form connects the Organization account', () => {
  assertAccepted(
    sharedWith(oauthField({ clientSecret: undefined, accountLabel: { pointer: '/email', userinfoUrl: 'tokenUrl' } }))
  );
});

test('an oauth field never sits in a Project form', () => {
  const manifest = trelloManifest();
  manifest.serviceForm.push(...clientFields);
  manifest.projectForm.push(oauthField());
  assertRefused(manifest, 'projectForm[3].type', /Service form or the User form/);
});

test('an oauth field never sits inside a list item', () => {
  const manifest = trelloManifest();
  manifest.serviceForm.push(...clientFields, {
    key: 'accounts',
    type: 'list',
    item: [oauthField()],
  });
  assertRefused(manifest, `serviceForm[${serviceFieldCount}].item[0].type`, /a list item/);
});

test('each client reference names a Service form text or secret field', () => {
  assertRefused(
    personalWith(oauthField({ tokenUrl: 'nowhere' })),
    'userForm[0].tokenUrl',
    /"nowhere" is not a field of the Service form/
  );
  assertRefused(
    personalWith(oauthField({ clientId: 'workspaces' })),
    'userForm[0].clientId',
    /"workspaces" is a list field; the client comes from a text or secret field/
  );
});

test('a malformed oauth field is refused', () => {
  assertRefused(personalWith(oauthField({ tokenAuth: 'header' })), 'userForm[0].tokenAuth', /./);
  assertRefused(
    personalWith(oauthField({ accountLabel: { pointer: 'email' } })),
    'userForm[0].accountLabel.pointer',
    /JSON pointer/
  );
  assertRefused(personalWith(oauthField({ scopes: ['has space'] })), 'userForm[0].scopes[0]', /./);
  assertRefused(
    personalWith(oauthField({ default: 'x' })),
    'userForm[0]',
    /not a property of this field type: default/
  );
});

test('the generated types give an oauth field its connection', () => {
  const manifest = personalWith(oauthField());
  const checked = checkServiceManifest(manifest).manifest;
  assert.ok(checked);
  const types = generateServiceTypes(manifest, checked);
  assert.match(types, /import type \{ Secret, OAuthConnection \} from '@opsiforce\/external-service-sdk';/);
  assert.match(types, /account\?: OAuthConnection;/);
});

test('service code reads the access token of a connection as a Secret', () => {
  const values = withSecrets([oauthField() as never], {
    account: { accessToken: 'token-1', expiresAt: null, scopes: ['read'], accountLabel: 'ada@example-org.com' },
  });
  const connection = values.account as { accessToken: Secret; accountLabel: string };
  assert.ok(connection.accessToken instanceof Secret);
  assert.equal(connection.accessToken.reveal(), 'token-1');
  assert.equal(connection.accountLabel, 'ada@example-org.com');
  assert.equal(JSON.stringify(connection.accessToken), '"[secret]"');
});
