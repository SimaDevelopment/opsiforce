import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ManifestProblem, ServiceManifest, ServiceMode } from '@opsiforce/external-service-sdk';
import { serviceModeOf, serviceModes } from '@opsiforce/external-service-sdk/platform';
import { EXTERNAL_SERVICE_BUILDER_AGENT_SLUG } from '../../agent/agent-visibility';
import { builtOnSdkOlderThan } from '../publishing/sdk-status';
import { PACKAGE_FILE, SERVICE_APP_FOLDER, vendoredSdkVersion } from '../registry/published-service-files';
import { CustomServiceRefusal } from './custom-service-refusal';

export const PERSONAL_MODE_SDK = '2.7.0';

export interface ServiceModeOptions {
  personal: { available: boolean; sdkVersion: string };
}

export function requireMode(mode: unknown): ServiceMode {
  if (mode === undefined || mode === null) return 'shared';
  if (typeof mode === 'string' && (serviceModes as readonly string[]).includes(mode)) return mode as ServiceMode;
  throw new CustomServiceRefusal(400, 'invalid-mode', 'A service is either Shared or Personal');
}

export function supportsPersonalMode(vendored: string | null): boolean {
  return vendored !== null && !builtOnSdkOlderThan(vendored, PERSONAL_MODE_SDK);
}

function builderTemplateSdkVersion(): string | null {
  const packageJson = join(
    process.cwd(),
    '..',
    'agent-config',
    'agents',
    EXTERNAL_SERVICE_BUILDER_AGENT_SLUG,
    'template',
    SERVICE_APP_FOLDER,
    PACKAGE_FILE
  );
  try {
    return vendoredSdkVersion(readFileSync(packageJson, 'utf8'));
  } catch {
    return null;
  }
}

export function serviceModeOptions(): ServiceModeOptions {
  return { personal: { available: supportsPersonalMode(builderTemplateSdkVersion()), sdkVersion: PERSONAL_MODE_SDK } };
}

export function personalNeedsNewerSdk(): CustomServiceRefusal {
  return new CustomServiceRefusal(
    409,
    'personal-needs-newer-sdk',
    `Personal mode needs SDK ${PERSONAL_MODE_SDK}, and the External Service Builder starts from an older one`
  );
}

export function modeProblems(
  stored: ServiceMode,
  manifest: ServiceManifest,
  vendored: string | null
): ManifestProblem[] {
  if (serviceModeOf(manifest) !== stored) {
    const message =
      stored === 'personal'
        ? 'This service is Personal: its service.json needs "mode": "personal" and a userForm, the form each person fills with their own account'
        : 'This service is Shared: its service.json must not have a userForm, and leaves "mode" out or sets it to "shared"';
    return [{ severity: 'error', path: 'mode', message }];
  }
  if (stored === 'personal' && !supportsPersonalMode(vendored)) {
    return [
      {
        severity: 'error',
        path: 'mode',
        message: `Personal mode needs SDK ${PERSONAL_MODE_SDK} or later, and this service is built on SDK ${vendored ?? 'unknown'}; upgrade its SDK copy`,
      },
    ];
  }
  return [];
}
