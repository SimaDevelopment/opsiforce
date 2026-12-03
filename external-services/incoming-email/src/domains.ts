import type { FormHandlerContext, OptionItem, OptionsDraft } from '@opsiforce/external-service-sdk';

import type { Manifest, ProjectConfiguration, ServiceConfiguration } from '../service.types.ts';

export function offeredDomains(serviceConfiguration: ServiceConfiguration): string[] {
  const configured = [
    serviceConfiguration.receivingDomain,
    ...(serviceConfiguration.additionalDomains ?? []).map((item) => item.domain),
  ];
  return [...new Set(configured.filter(Boolean).map((domain) => domain.toLowerCase()))];
}

export function isOfferedDomain(serviceConfiguration: ServiceConfiguration, domain: string): boolean {
  return offeredDomains(serviceConfiguration).includes(domain.toLowerCase());
}

export function domainOf(
  projectConfiguration: ProjectConfiguration,
  serviceConfiguration: ServiceConfiguration
): string {
  return (projectConfiguration.domain || serviceConfiguration.receivingDomain).toLowerCase();
}

export function domains(_draft: OptionsDraft, ctx: FormHandlerContext<Manifest>): OptionItem[] {
  const [defaultDomain, ...additional] = offeredDomains(ctx.serviceConfiguration);
  if (!defaultDomain) return [];
  return [
    { value: defaultDomain, label: defaultDomain, description: 'Default domain' },
    ...additional.map((domain) => ({ value: domain, label: domain })),
  ];
}
