import { describe, expect, it } from 'vitest';
import { AccessQuestions } from '../../src/external-services/access/access-questions';
import type { ServiceDispatcher } from '../../src/external-services/gate/service-dispatcher';
import type { RegisteredService } from '../../src/external-services/registry/service-registry';

function builtOn(sdkVersion: string | null): RegisteredService {
  return {
    id: 'es_deploys',
    slug: 'deploys',
    origin: 'custom',
    manifest: { displayName: 'Deploys' },
    manifestHash: 'manifest-now',
    home: { sdkVersion },
  } as RegisteredService;
}

function answering(status: number, body = '', manifest: string | null = 'manifest-now'): AccessQuestions {
  const dispatcher = {
    dispatch: async () => ({
      status,
      headers: manifest === null ? {} : { 'x-opsiforce-manifest': manifest },
      body: new TextEncoder().encode(body),
    }),
  } as unknown as ServiceDispatcher;
  return new AccessQuestions(dispatcher);
}

function ask(questions: AccessQuestions, service: RegisteredService) {
  return questions.ask(service, {}, { tenantId: 't_1', user: 'u_1' });
}

describe('the access question to a Custom External Service', () => {
  it('reads a 404 from a service built before SDK 2.3 as no handler', async () => {
    await expect(ask(answering(404), builtOn('2.2.4'))).resolves.toEqual({ allowed: true });
  });

  it('reads a 404 from a service built on SDK 2.3 or later as no answer', async () => {
    await expect(ask(answering(404), builtOn('2.3.0'))).rejects.toThrow('answered 404');
  });

  it('reads a 404 from a service whose SDK version is unknown as no answer', async () => {
    await expect(ask(answering(404), builtOn(null))).rejects.toThrow('answered 404');
  });

  it("passes on the service's answer", async () => {
    await expect(
      ask(answering(200, JSON.stringify({ allowed: false, setting: 'access', message: 'No.' })), builtOn('2.3.0'))
    ).resolves.toEqual({ allowed: false, setting: 'access', message: 'No.' });
  });

  it('reads an answer from another version of the service as no answer', async () => {
    await expect(
      ask(answering(200, JSON.stringify({ allowed: true }), 'manifest-before'), builtOn('2.3.0'))
    ).rejects.toThrow('answered for manifest manifest-before, the platform uses manifest-now');
    await expect(ask(answering(200, JSON.stringify({ allowed: true }), null), builtOn('2.3.0'))).rejects.toThrow(
      'answered for manifest none'
    );
  });
});
