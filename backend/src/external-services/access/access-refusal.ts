import { ForbiddenException } from '@nestjs/common';

export type AccessRefusalKind = 'not-allowed-to-use' | 'not-allowed' | 'unavailable';

export interface AccessRefusal {
  serviceId: string;
  serviceName: string;
  kind: AccessRefusalKind;
  message: string;
}

export type ProjectAccessAnswer = { state: 'allowed' } | { state: 'blocked'; reasons: AccessRefusal[] };

export function notAllowedToUseMessage(serviceName: string): string {
  return `You don't have access to ${serviceName}.`;
}

export function couldNotCheckMessage(serviceName: string): string {
  return `We couldn't check your access to ${serviceName}.`;
}

export function refusalLine(reason: AccessRefusal): string {
  return reason.kind === 'not-allowed' ? `${reason.serviceName}: ${reason.message}` : reason.message;
}

export type SidebarAccess = 'blocked' | 'unknown';

export const PROJECT_ACCESS_BLOCKED = 'project-access-blocked';

export const BLOCKED_TITLE = "You don't have access to this Project";

export class ProjectAccessBlocked extends ForbiddenException {
  constructor(readonly reasons: AccessRefusal[]) {
    super({ code: PROJECT_ACCESS_BLOCKED, message: BLOCKED_TITLE, reasons });
  }
}
