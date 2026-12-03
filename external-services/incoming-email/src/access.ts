import type { CanAccessProject } from '@opsiforce/external-service-sdk';

import type { Manifest } from '../service.types.ts';
import { isOfferedDomain } from './domains.ts';
import { localPartProblem, reservedLocalPartsOf } from './local-part.ts';

export const canAccessProject: CanAccessProject<Manifest> = (projectConfiguration, ctx) => {
  const { localPart, domain } = projectConfiguration;
  if (localPart) {
    const problem = localPartProblem(localPart, reservedLocalPartsOf(ctx.serviceConfiguration.reservedLocalParts));
    if (problem) return ctx.notAllowed({ setting: 'localPart', message: problem });
  }
  if (domain && !isOfferedDomain(ctx.serviceConfiguration, domain)) {
    return ctx.notAllowed({ setting: 'domain', message: `${domain} is not a receiving domain of this deployment.` });
  }
  return ctx.allow();
};
