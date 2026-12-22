import { BadRequestException } from '@nestjs/common';

export type AuthorizationParams = Record<string, string>;

const MAX_PARAMS = 10;
const MAX_VALUE_LENGTH = 512;
const KEY_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const VALUE_PATTERN = /^[^\p{Cc}]+$/u;

const RESERVED_KEYS = new Set([
  'response_type',
  'client_id',
  'redirect_uri',
  'state',
  'scope',
  'resource',
  'response_mode',
  'nonce',
  'code_challenge',
  'code_challenge_method',
]);

export function normalizeAuthorizationParams(raw: unknown): AuthorizationParams {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BadRequestException('authorizationParams must be an object of parameter names to values');
  }
  const entries = Object.entries(raw).map(([key, value]) => [key.trim(), value] as const);
  if (entries.length > MAX_PARAMS) {
    throw new BadRequestException(`At most ${MAX_PARAMS} sign-in parameters are allowed`);
  }
  const params: Array<[string, string]> = [];
  for (const [key, value] of entries) {
    if (!KEY_PATTERN.test(key)) {
      throw new BadRequestException(`Sign-in parameter name "${key}" may only use letters, digits, _, . and -`);
    }
    if (RESERVED_KEYS.has(key.toLowerCase())) {
      throw new BadRequestException(`Sign-in parameter "${key}" is set by the platform and cannot be overridden`);
    }
    const text = typeof value === 'string' ? value.trim() : '';
    if (!VALUE_PATTERN.test(text) || text.length > MAX_VALUE_LENGTH) {
      throw new BadRequestException(
        `Sign-in parameter "${key}" needs a value of up to ${MAX_VALUE_LENGTH} characters without line breaks or control characters`
      );
    }
    params.push([key, text]);
  }
  return Object.fromEntries(params);
}
