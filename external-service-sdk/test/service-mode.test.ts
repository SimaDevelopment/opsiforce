import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkServiceManifest } from '@opsiforce/external-service-sdk';
import { serviceModeOf } from '@opsiforce/external-service-sdk/platform';

import { assertAccepted, assertRefused } from './support/check.ts';
import { fixtureManifest, trelloManifest, type JsonObject } from './support/fixtures.ts';

function personalTrello(): JsonObject {
  const manifest = trelloManifest();
  manifest.mode = 'personal';
  manifest.userForm = [{ key: 'token', label: 'Your Trello token', type: 'secret', required: true }];
  return manifest;
}

test('every existing manifest validates unchanged and reads as Shared', () => {
  for (const name of ['github', 'trello', 'whatsapp']) {
    const manifest = fixtureManifest(name);
    assertAccepted(manifest);
    assert.equal(serviceModeOf(checkServiceManifest(manifest).manifest ?? {}), 'shared');
  }
});

test('a Personal manifest with a User form is accepted and reads as Personal', () => {
  const manifest = personalTrello();
  assertAccepted(manifest);
  assert.equal(serviceModeOf(checkServiceManifest(manifest).manifest ?? {}), 'personal');
});

test('a Shared manifest may say so', () => {
  const manifest = trelloManifest();
  manifest.mode = 'shared';
  assertAccepted(manifest);
});

test('a mode other than shared or personal is refused', () => {
  const manifest = trelloManifest();
  manifest.mode = 'private';
  assertRefused(manifest, 'mode', /./);
});

test('a Personal manifest without a User form is refused', () => {
  const manifest = personalTrello();
  delete manifest.userForm;
  assertRefused(manifest, 'userForm', /a Personal service needs a userForm/);
});

test('a User form on a Shared manifest is refused, said or not', () => {
  const unsaid = personalTrello();
  delete unsaid.mode;
  assertRefused(unsaid, 'userForm', /only a Personal service has a userForm/);

  const said = personalTrello();
  said.mode = 'shared';
  assertRefused(said, 'userForm', /only a Personal service has a userForm/);
});

test('a Personal manifest that connects every new Project is refused', () => {
  const manifest = personalTrello();
  manifest.connectedByDefault = true;
  assertRefused(manifest, 'connectedByDefault', /a Personal service cannot connect every new Project/);
});

test('the User form takes the Project form field catalog, without User pickers', () => {
  const manifest = personalTrello();
  manifest.userForm.push(
    { key: 'workspace', label: 'Workspace', type: 'select', options: { call: 'listWorkspaces' } },
    { key: 'check', type: 'button', label: 'Check my token', call: 'checkToken' },
    { key: 'colleagues', label: 'Colleagues', type: 'users' }
  );
  assertRefused(manifest, 'userForm[3].type', /"colleagues" is a User picker.*never in the User form/);

  manifest.userForm.pop();
  assertAccepted(manifest);
});

test('the User form is checked like the other forms', () => {
  const manifest = personalTrello();
  manifest.userForm.push({ key: 'token', label: 'Again', type: 'text' });
  assertRefused(manifest, 'userForm[1].key', /key "token" is used twice at this level/);
});
