import { HttpException } from '@nestjs/common';
import { outcomeHeader, settingHeader } from '@opsiforce/external-service-sdk/server';
import {
  fallbackSlugForStatus,
  hasFallbackSlug,
  ERROR_TYPES,
  errorTypeUri,
  RETRY_AFTER_HEADER,
  retryAfterSecondsOf,
  type ErrorSlug,
} from './error-types';
import type { TenantRef, ApiError, ValidationErrorItem } from './error.schema';
import { LIMITS } from '../../limit/limit-registry';
import { BLOCKED_TITLE, refusalLine, type AccessRefusal } from '../../external-services/access/access-refusal';
import type { LimitKey } from '../../limit/limit.types';

type ErrorExtensions = Partial<
  Pick<ApiError, 'detail' | 'errors' | 'lints' | 'tenants' | 'permission' | 'testProjectId'>
>;

export class PublicApiError extends HttpException {
  constructor(
    readonly slug: ErrorSlug,
    private readonly extensions: ErrorExtensions = {},
    readonly headers: Readonly<Record<string, string>> = {},
    status: number = ERROR_TYPES[slug].status
  ) {
    super(ERROR_TYPES[slug].title, status);
  }

  toApiError(instance: string): ApiError {
    const { title } = ERROR_TYPES[this.slug];
    return { type: errorTypeUri(this.slug), title, status: this.getStatus(), instance, ...this.extensions };
  }
}

function retryAfterHeader(slug: ErrorSlug): Record<string, string> {
  const seconds = retryAfterSecondsOf(slug);
  return seconds === null ? {} : { [RETRY_AFTER_HEADER]: String(seconds) };
}

export const Errors = {
  validationError: (errors: ValidationErrorItem[]) =>
    new PublicApiError('validation-error', { detail: 'One or more request fields are invalid', errors }),
  invalidReference: (errors: ValidationErrorItem[]) =>
    new PublicApiError('invalid-reference', { detail: 'One or more referenced resources do not exist', errors }),
  tenantRequired: (tenants: TenantRef[]) =>
    new PublicApiError('tenant-required', {
      detail: 'You belong to several tenants; pick one with the x-tenant-name header',
      tenants,
    }),
  unauthenticated: () => new PublicApiError('unauthenticated', { detail: 'Send a bearer token issued by the IdP' }),
  tenantForbidden: () => new PublicApiError('tenant-forbidden'),
  permissionDenied: (permission: string) =>
    new PublicApiError('permission-denied', { detail: `Missing permission: ${permission}`, permission }),
  routeClosedToAgentCaller: () =>
    new PublicApiError('permission-denied', { detail: 'This route is not open to an Agent Caller' }),
  projectNotFound: (detail?: string) => new PublicApiError('project-not-found', detail === undefined ? {} : { detail }),
  routeNotFound: () => new PublicApiError('route-not-found'),
  environmentDisabled: () =>
    new PublicApiError('environment-disabled', { detail: 'This environment is disabled; enable it to continue' }),
  environmentStarting: () =>
    new PublicApiError(
      'environment-starting',
      { detail: 'The environment is starting; retry shortly' },
      retryAfterHeader('environment-starting')
    ),
  environmentFailed: () =>
    new PublicApiError('environment-failed', { detail: 'The environment failed to start; restart the project' }),
  agentUnreachable: () => new PublicApiError('agent-unreachable', { detail: 'The agent could not be reached' }),
  agentTimeout: () => new PublicApiError('agent-timeout', { detail: 'The agent did not respond in time' }),
  nameUnavailable: (detail: string) => new PublicApiError('name-unavailable', { detail }),
  validationFailed: (detail: string, errors: ValidationErrorItem[], lints: ValidationErrorItem[]) =>
    new PublicApiError('validation-failed', { detail, errors, lints }),
  visibilityIncoherent: (detail: string) => new PublicApiError('visibility-incoherent', { detail }),
  notEditable: (detail: string) => new PublicApiError('not-editable', { detail }),
  skillInUse: (detail: string) => new PublicApiError('skill-in-use', { detail }),
  skillDisabled: (detail: string) => new PublicApiError('skill-disabled', { detail }),
  duplicateSkillName: (detail: string) => new PublicApiError('duplicate-skill-name', { detail }),
  modelUnknown: (detail: string) => new PublicApiError('model-unknown', { detail }),
  modelUnreachable: (detail: string) => new PublicApiError('model-unreachable', { detail }),
  notPublishable: (detail: string) => new PublicApiError('not-publishable', { detail }),
  templateRefused: (detail: string, errors: ValidationErrorItem[]) =>
    new PublicApiError('template-refused', { detail, errors }),
  templateChanged: (detail: string) => new PublicApiError('template-changed', { detail }),
  testProjectExists: (testProjectId: string) =>
    new PublicApiError('test-project-exists', {
      detail: 'This Builder chat already has its one Test Project; Update or Reset it instead of creating another',
      testProjectId,
    }),
  outsideCallingProject: (detail: string) => new PublicApiError('permission-denied', { detail }),
  notTestProjectOwner: () =>
    new PublicApiError('permission-denied', {
      detail: 'Only the Builder chat that created this Test Project may refresh it',
    }),
  limitReached: (key: LimitKey, limit: number) =>
    new PublicApiError('limit-reached', {
      detail: `This tenant has reached its limit of ${limit} ${LIMITS[key].noun}.`,
    }),
  chainTooDeep: (maxDepth: number) =>
    new PublicApiError('chain-too-deep', {
      detail: `This Project was made by a chain of ${maxDepth} Projects already, so it cannot create another.`,
    }),
  maxCreatedProjects: (max: number, setting: string) =>
    new PublicApiError('max-created-projects', {
      detail: `This Project may create at most ${max} Projects (${setting}). Delete one you created, or ask someone who can configure this Project's External Services to raise it.`,
    }),
  notAllowedBy: (settingKey: string, detail: string) =>
    new PublicApiError(
      'permission-denied',
      { detail },
      { [outcomeHeader]: 'not allowed', [settingHeader]: settingKey }
    ),
  maxCreatedAgents: (max: number, setting: string) =>
    new PublicApiError('max-created-agents', {
      detail: `This Project may create at most ${max} Agents (${setting}). Ask someone who can configure this Project's External Services to raise it.`,
    }),
  projectAccessBlocked: (reasons: readonly AccessRefusal[]) =>
    new PublicApiError('permission-denied', {
      detail: [`${BLOCKED_TITLE}.`, ...reasons.map(refusalLine)].join(' '),
    }),
  unexpected: () => new PublicApiError('unexpected'),
  fromForeignStatus: (status: number, detail: string) =>
    new PublicApiError(fallbackSlugForStatus(status), { detail }, {}, hasFallbackSlug(status) ? undefined : status),
};
