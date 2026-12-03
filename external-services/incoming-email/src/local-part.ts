import manifest from '../service.json' with { type: 'json' };

const localPartPattern = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;

const separators = /[._-]/g;

const defaultReservedLocalParts =
  manifest.serviceForm.find((field) => field.key === 'reservedLocalParts')?.default ?? '';

function comparable(localPart: string): string {
  return localPart.toLowerCase().replace(separators, '');
}

export function reservedLocalPartsOf(list: string | undefined): Set<string> {
  return new Set(
    (list ?? String(defaultReservedLocalParts))
      .split(/[\s,]+/)
      .map(comparable)
      .filter(Boolean)
  );
}

export function localPartProblem(localPart: string, reserved: ReadonlySet<string>): string | undefined {
  if (!localPartPattern.test(localPart) || localPart.includes('..')) {
    return 'Use lowercase letters, digits, dots, hyphens and underscores, starting and ending with a letter or digit.';
  }
  if (reserved.has(comparable(localPart))) return 'This address is reserved on this deployment. Choose another one.';
  return undefined;
}
