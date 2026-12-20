import type { RegisteredService } from '../registry/service-registry';

export function yourAccountsLink(serviceId?: string): string {
  return serviceId === undefined ? '/accounts' : `/accounts?service=${encodeURIComponent(serviceId)}`;
}

export function developmentAccountLink(serviceId: string): string {
  return `/store/external-services/${encodeURIComponent(serviceId)}/builder?configure=development`;
}

export function accountLinkOf(service: RegisteredService): string {
  return service.home?.lane === 'development' ? developmentAccountLink(service.id) : yourAccountsLink(service.id);
}
