import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PERMISSIONS, RESTRICTIONS } from '../../src/permission/permission.constants';

const STORE_PERMISSIONS = ['can_manage_skills', 'can_manage_agents'] as const;

const pulumiPermissions = readFileSync(
  resolve(__dirname, '../../../../infra/pulumi/keycloak-configurator/opsiforce/permissions.ts'),
  'utf8'
);

function listBetween(source: string, marker: string): string[] {
  const start = source.indexOf(marker);
  const end = source.indexOf('];', start);
  return [...source.slice(start, end).matchAll(/"([a-z_]+)"/g)].map((match) => match[1]);
}

describe('the two store permissions', () => {
  it.each(STORE_PERMISSIONS)('%s is a backend permission constant', (permission) => {
    expect(PERMISSIONS).toContain(permission);
  });

  it.each(STORE_PERMISSIONS)('%s is in the Pulumi permission list', (permission) => {
    expect(listBetween(pulumiPermissions, 'OPSIFORCE_ALL_PERMISSIONS')).toContain(`opsiforce_${permission}`);
  });

  it.each(STORE_PERMISSIONS)('%s is in the Pulumi admin bundle', (permission) => {
    expect(listBetween(pulumiPermissions, 'OPSIFORCE_ADMIN_GROUP_PERMISSIONS')).toContain(`opsiforce_${permission}`);
  });
});

describe('the Restrictions', () => {
  it('are the Pulumi restriction list, role for role', () => {
    expect(listBetween(pulumiPermissions, 'OPSIFORCE_RESTRICTIONS')).toEqual(
      RESTRICTIONS.map((restriction) => `opsiforce_${restriction}`)
    );
  });

  it.each(RESTRICTIONS)('%s is in no Pulumi permission list or bundle', (restriction) => {
    for (const list of [
      'OPSIFORCE_ALL_PERMISSIONS',
      'OPSIFORCE_ADMIN_GROUP_PERMISSIONS',
      'OPSIFORCE_PLATFORM_ADMIN_GROUP_PERMISSIONS',
    ]) {
      expect(listBetween(pulumiPermissions, list)).not.toContain(`opsiforce_${restriction}`);
    }
  });
});
