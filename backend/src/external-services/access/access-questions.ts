import { Injectable } from '@nestjs/common';
import { accessTimeoutSeconds, manifestHeader, type AccessAnswer } from '@opsiforce/external-service-sdk/server';
import { isPlainValues, type ConfigurationValues } from '../configuration/configuration-values';
import { ServiceDispatcher, type PlatformCallFor, type ServiceResponse } from '../gate/service-dispatcher';
import { builtOnSdkOlderThan } from '../publishing/sdk-status';
import type { RegisteredService } from '../registry/service-registry';

const ACCESS_TIMEOUT_MS = accessTimeoutSeconds * 1000;

const accessQuestionSdk = '2.3.0';

class AccessUnavailable extends Error {}

function answerOf(service: RegisteredService, response: ServiceResponse): AccessAnswer {
  const { status, body } = response;
  if (status === 404 && builtOnSdkOlderThan(service.home?.sdkVersion ?? null, accessQuestionSdk)) {
    return { allowed: true };
  }
  const answeredHash = response.headers[manifestHeader];
  if (answeredHash !== service.manifestHash) {
    throw new AccessUnavailable(
      `answered for manifest ${answeredHash ?? 'none'}, the platform uses ${service.manifestHash}`
    );
  }
  if (status !== 200) throw new AccessUnavailable(`answered ${status}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    throw new AccessUnavailable('answered something other than JSON');
  }
  if (isPlainValues(parsed) && parsed.allowed === true) return { allowed: true };
  if (isPlainValues(parsed) && parsed.allowed === false && typeof parsed.message === 'string') {
    return {
      allowed: false,
      ...(typeof parsed.setting === 'string' ? { setting: parsed.setting } : {}),
      message: parsed.message,
    };
  }
  throw new AccessUnavailable('answered neither allowed nor not allowed');
}

function withinTimeout<Value>(run: (signal: AbortSignal) => Promise<Value>): Promise<Value> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new AccessUnavailable(`took longer than ${accessTimeoutSeconds} s`));
    }, ACCESS_TIMEOUT_MS);
  });
  return Promise.race([run(controller.signal), timeout]).finally(() => clearTimeout(timer));
}

@Injectable()
export class AccessQuestions {
  constructor(private readonly dispatcher: ServiceDispatcher) {}

  ask(
    service: RegisteredService,
    projectConfiguration: ConfigurationValues,
    asking: PlatformCallFor
  ): Promise<AccessAnswer> {
    return withinTimeout(async (signal) => {
      const response = await this.dispatcher.dispatch(service, {
        route: 'access',
        body: { projectConfiguration },
        signal,
        for: asking,
      });
      return answerOf(service, response);
    });
  }
}
