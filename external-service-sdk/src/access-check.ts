import type { CallerIdentity } from './caller-identity.ts';
import { defaultBodyLimit, type AccessContext, type DefinedService } from './define-service.ts';
import { isPlainObject, withSecrets } from './form-levels.ts';
import { issueVerdict, isVerdict } from './refusals.ts';
import type { ConfigurationSource } from './service-pipeline.ts';
import { wellKnownPath } from './well-known.ts';

export const accessPath = `${wellKnownPath}/access`;

export const accessTimeoutSeconds = 5;

export const maxAccessMessageLength = 300;

export type AccessAnswer = { allowed: true } | { allowed: false; setting?: string; message: string };

export type AccessResult = { kind: 'answered'; answer: AccessAnswer } | { kind: 'failed'; reason: string };

export interface AccessCall {
  body: ReadableStream<Uint8Array> | null;
  caller: CallerIdentity;
  callerIdentity: string;
}

export interface AccessPlatform {
  configurations: ConfigurationSource;
  containsServiceSecret(texts: readonly string[], serviceConfiguration: unknown): boolean;
}

class AccessFailure extends Error {}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function projectConfigurationOf(body: ReadableStream<Uint8Array> | null): Promise<Record<string, unknown>> {
  if (body === null) throw new AccessFailure('the access question has no body');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > defaultBodyLimit) throw new AccessFailure(`the access question is over ${defaultBodyLimit} bytes`);
    chunks.push(chunk);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AccessFailure('the access question is not JSON');
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.projectConfiguration)) {
    throw new AccessFailure('the access question has no projectConfiguration object');
  }
  return parsed.projectConfiguration;
}

function withinTimeout<Value>(run: () => Value | Promise<Value>): Promise<Value> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new AccessFailure(`canAccessProject took longer than ${accessTimeoutSeconds} s`)),
      accessTimeoutSeconds * 1000
    );
    timer.unref?.();
  });
  return Promise.race([Promise.resolve().then(run), timeout]).finally(() => clearTimeout(timer));
}

function answerOf(verdict: unknown): AccessAnswer {
  if (!isVerdict(verdict) || verdict.verdict === 'not supported') {
    throw new AccessFailure('canAccessProject returned neither ctx.allow() nor ctx.notAllowed(…)');
  }
  if (verdict.verdict === 'allow') return { allowed: true };
  if (typeof verdict.message !== 'string' || verdict.message.trim() === '') {
    throw new AccessFailure('ctx.notAllowed needs a message');
  }
  if (verdict.message.length > maxAccessMessageLength) {
    throw new AccessFailure(`ctx.notAllowed message is over ${maxAccessMessageLength} characters`);
  }
  return {
    allowed: false,
    ...(typeof verdict.setting === 'string' ? { setting: verdict.setting } : {}),
    message: verdict.message,
  };
}

export function createAccessCheck(defined: DefinedService, platform: AccessPlatform) {
  const { definition, manifest } = defined;

  return async function answer(call: AccessCall, user: string): Promise<AccessResult> {
    try {
      const projectConfiguration = await projectConfigurationOf(call.body);
      const handler = definition.canAccessProject;
      if (handler === undefined) return { kind: 'answered', answer: { allowed: true } };
      let saved;
      try {
        saved = await platform.configurations.freshForCaller(call.caller, call.callerIdentity);
      } catch (error) {
        throw new AccessFailure(`configuration fetch failed: ${errorText(error)}`);
      }
      const ctx: AccessContext = {
        user,
        caller: call.caller,
        serviceConfiguration: withSecrets(manifest.serviceForm, saved.serviceConfiguration),
        missingServiceFields: [...(saved.missing?.serviceForm ?? [])],
        allow: () => issueVerdict({ verdict: 'allow' }),
        notAllowed: ({ setting, message }) =>
          issueVerdict({ verdict: 'not allowed', message, ...(setting === undefined ? {} : { setting }) }),
      };
      const verdict = await withinTimeout(() =>
        handler(withSecrets(manifest.projectForm, projectConfiguration), ctx)
      ).catch((error: unknown) => {
        if (error instanceof AccessFailure) throw error;
        throw new AccessFailure(`canAccessProject threw: ${errorText(error)}`);
      });
      const answer = answerOf(verdict);
      if (!answer.allowed && platform.containsServiceSecret([answer.message], saved.serviceConfiguration)) {
        throw new AccessFailure('answer contained a secret');
      }
      return { kind: 'answered', answer };
    } catch (error) {
      call.body?.cancel().catch(() => undefined);
      if (error instanceof AccessFailure) return { kind: 'failed', reason: error.message };
      throw error;
    }
  };
}
