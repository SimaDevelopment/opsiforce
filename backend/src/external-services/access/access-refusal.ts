import { ForbiddenException } from '@nestjs/common';

export type AccessRefusalKind = 'not-allowed-to-use' | 'not-allowed' | 'unavailable';

export interface ServiceRefusal {
  serviceId: string;
  serviceName: string;
  kind: AccessRefusalKind;
  message: string;
}

export interface OwnerOnlyRefusal {
  kind: 'owner-only';
  ownerName: string;
  message: string;
}

export type AccessRefusal = ServiceRefusal | OwnerOnlyRefusal;

export type ProjectAccessAnswer = { state: 'allowed' } | { state: 'blocked'; reasons: AccessRefusal[] };

export function notAllowedToUseMessage(serviceName: string): string {
  return `You don't have access to ${serviceName}.`;
}

export function couldNotCheckMessage(serviceName: string): string {
  return `We couldn't check your access to ${serviceName}.`;
}

export function ownerOnlyMessage(ownerName: string): string {
  return `Only ${ownerName} can open this Project. It uses their personal accounts.`;
}

export function ownerOnlyRefusal(ownerName: string): OwnerOnlyRefusal {
  return { kind: 'owner-only', ownerName, message: ownerOnlyMessage(ownerName) };
}

export function ownerOnlyAppRefusal(ownerName: string): OwnerOnlyRefusal {
  return {
    kind: 'owner-only',
    ownerName,
    message: `Only ${ownerName} can open this App, from its Project's preview in Opsiforce. It uses their personal accounts.`,
  };
}

export function refusalLine(reason: AccessRefusal): string {
  return reason.kind === 'not-allowed' ? `${reason.serviceName}: ${reason.message}` : reason.message;
}

export type SidebarAccess = 'blocked' | 'unknown' | { ownerOnly: string };

export const PROJECT_ACCESS_BLOCKED = 'project-access-blocked';

export const BLOCKED_TITLE = "You don't have access to this Project";

export class ProjectAccessBlocked extends ForbiddenException {
  constructor(readonly reasons: AccessRefusal[]) {
    super({ code: PROJECT_ACCESS_BLOCKED, message: BLOCKED_TITLE, reasons });
  }
}
