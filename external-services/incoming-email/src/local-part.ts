import type { ServiceConfiguration } from '../service.types.ts';

const localPartPattern = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;

const separators = /[._-]/g;

const roleNames = [
  'abuse',
  'admin',
  'administrator',
  'billing',
  'careers',
  'compliance',
  'contact',
  'finance',
  'help',
  'hello',
  'hostmaster',
  'hr',
  'info',
  'jobs',
  'legal',
  'mailer-daemon',
  'marketing',
  'noreply',
  'office',
  'postmaster',
  'press',
  'privacy',
  'root',
  'sales',
  'security',
  'support',
  'team',
  'webmaster',
];

function comparable(localPart: string): string {
  return localPart.toLowerCase().replace(separators, '');
}

export function reservedLocalPartsOf(
  serviceConfiguration: Pick<ServiceConfiguration, 'reserveRoleNames' | 'reservedLocalParts'>
): Set<string> {
  const listed = (serviceConfiguration.reservedLocalParts ?? '').split(/[\s,]+/);
  const names = serviceConfiguration.reserveRoleNames === false ? listed : [...roleNames, ...listed];
  return new Set(names.map(comparable).filter(Boolean));
}

export function localPartProblem(localPart: string, reserved: ReadonlySet<string>): string | undefined {
  if (!localPartPattern.test(localPart) || localPart.includes('..')) {
    return 'Use lowercase letters, digits, dots, hyphens and underscores, starting and ending with a letter or digit.';
  }
  if (reserved.has(comparable(localPart))) return 'This address is reserved on this deployment. Choose another one.';
  return undefined;
}
