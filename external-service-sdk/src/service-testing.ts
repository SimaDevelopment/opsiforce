import { accessPath, type AccessAnswer } from './access-check.ts';
import { callerIdentityHeader, mintCallerIdentity, type CallerIdentity } from './caller-identity.ts';
import type {
  DefinedService,
  DeliveryResult,
  DeliveryResultKind,
  ProjectConfigurationEntry,
  DeliveredEvent,
  ServiceHandle,
} from './define-service.ts';
import type { Field } from './fields.ts';
import type { FormValues, ValueLabels } from './form-levels.ts';
import { missingRequiredFieldKeys } from './form-values.ts';
import { createServicePipeline, webhookPath, type CallRow, type ConfigurationSource } from './service-pipeline.ts';
import { createMemoryServiceState, withAtomicUpdate } from './service-state.ts';
import type { UpstreamCall, UpstreamTransport } from './upstream-forwarding.ts';
import { wellKnownPath } from './well-known.ts';

export type UpstreamFake = (request: Request) => Response | Promise<Response>;

export interface ServiceTestOptions {
  serviceConfiguration?: FormValues;
  projectConfiguration?: FormValues;
  projectConfigurations?: ProjectConfigurationEntry[];
  valueLabels?: ValueLabels;
  caller?: Partial<Omit<CallerIdentity, 'user'>>;
  user?: string;
  upstreams?: Record<string, UpstreamFake>;
  deliveryResults?: Record<string, DeliveryResultKind>;
}

export interface TestDelivery {
  event: DeliveredEvent;
  to: readonly string[];
}

export interface AccessQuestion {
  user: string;
  projectConfiguration: FormValues;
  serviceConfiguration?: FormValues;
}

export type TestAccessAnswer = AccessAnswer | { failed: true; reason: string };

export interface ServiceTestKit {
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
  canAccessProject(question: AccessQuestion): Promise<TestAccessAnswer>;
  readonly service: ServiceHandle;
  readonly deliveries: readonly TestDelivery[];
}

export const testGatewayKey = 'gw-test-service-pod-key';

export const testServiceHost = 'service.test';

export const testServiceCaller = {
  tenantId: 'tenant_test',
  projectId: 'project_test',
  projectEnvironmentId: 'pe_test',
  environment: 'development',
} as const;

export const testSettingsBase = 'https://opsiforce.test/projects';

export const testServiceWebhookUrl = 'https://opsiforce.test/api/external-services/webhooks/test/development';

export interface StaticConfigurationOptions {
  manifest: { serviceForm?: readonly Field[]; projectForm?: readonly Field[] };
  serviceConfiguration?: FormValues;
  projectConfiguration?: FormValues;
  projectConfigurations?: ProjectConfigurationEntry[];
  valueLabels?: ValueLabels;
  slug?: string;
}

export function staticConfigurations(options: StaticConfigurationOptions): ConfigurationSource {
  const serviceConfiguration = options.serviceConfiguration ?? {};
  const slug = options.slug ?? 'service';
  const forCaller: ConfigurationSource['forCaller'] = async (caller) => {
    const projectConfiguration =
      caller.projectEnvironmentId === undefined ? null : (options.projectConfiguration ?? null);
    return {
      serviceConfiguration,
      projectConfiguration,
      missing: {
        serviceForm: missingRequiredFieldKeys(options.manifest.serviceForm ?? [], serviceConfiguration),
        projectForm:
          projectConfiguration === null
            ? []
            : missingRequiredFieldKeys(options.manifest.projectForm ?? [], projectConfiguration),
      },
      ...(caller.projectId === undefined
        ? {}
        : { settingsLink: `${testSettingsBase}/${caller.projectId}?configure=${slug}&tenant=example-org` }),
      ...(projectConfiguration === null || options.valueLabels === undefined
        ? {}
        : { valueLabels: options.valueLabels }),
    };
  };
  return {
    forCaller,
    freshForCaller: forCaller,
    service: async () => serviceConfiguration,
    projectConfigurations: async () => options.projectConfigurations ?? [],
  };
}

function fakeUpstreams(fakes: Record<string, UpstreamFake>): UpstreamTransport {
  return {
    runsCredentials: false,
    async send(call: UpstreamCall) {
      const fake = fakes[call.upstream.name];
      if (!fake) throw new Error(`upstream ${call.upstream.name} is not faked in this test`);
      const carriesBody = call.body !== null && call.method !== 'GET' && call.method !== 'HEAD';
      const request = new Request(`${call.origin}${call.target}`, {
        method: call.method,
        headers: call.headers,
        ...(carriesBody ? { body: call.body, duplex: 'half' } : {}),
      } as RequestInit);
      const answer = await fake(request);
      if (!(answer instanceof Response))
        throw new Error(`the fake for upstream ${call.upstream.name} gave no Response`);
      return answer;
    },
  };
}

function targetOf(input: string | URL | Request): string {
  if (typeof input === 'string' && input.startsWith('/')) return input;
  const url = new URL(input instanceof Request ? input.url : input);
  return `${url.pathname}${url.search}`;
}

export function testDefinedService(defined: DefinedService, options: ServiceTestOptions = {}): ServiceTestKit {
  const deliveries: TestDelivery[] = [];
  const caller = { ...testServiceCaller, ...options.caller };
  const state = withAtomicUpdate(createMemoryServiceState());
  const pipelineFor = (serviceConfiguration: FormValues | undefined, records?: (row: CallRow) => void) =>
    createServicePipeline(defined, {
      gatewayKey: testGatewayKey,
      configurations: staticConfigurations({ ...options, serviceConfiguration, manifest: defined.manifest }),
      upstreams: fakeUpstreams(options.upstreams ?? {}),
      state,
      webhookUrl: testServiceWebhookUrl,
      ...(records === undefined ? {} : { records: { call: records, count: () => undefined } }),
      events: {
        async deliver(event, to): Promise<DeliveryResult[]> {
          deliveries.push({ event, to });
          return to.map((projectEnvironmentId) => ({
            projectEnvironmentId,
            result: options.deliveryResults?.[projectEnvironmentId] ?? 'stored',
          }));
        },
      },
    });
  const pipeline = pipelineFor(options.serviceConfiguration);
  const platformIdentity = (user: string | undefined) =>
    mintCallerIdentity({ ...caller, kind: 'platform', ...(user === undefined ? {} : { user }) }, testGatewayKey);

  return {
    service: pipeline.service,
    deliveries,
    async fetch(input, init) {
      const target = targetOf(input);
      const request = new Request(
        typeof input === 'string' && input.startsWith('/') ? `http://${testServiceHost}/` : input,
        init
      );
      const headers = new Headers(request.headers);
      if (!headers.has('host')) headers.set('host', testServiceHost);
      if (!headers.has(callerIdentityHeader)) {
        const path = target.split('?')[0] ?? target;
        const identity =
          path === webhookPath || path.startsWith(`${webhookPath}/`)
            ? mintCallerIdentity({ kind: 'platform', tenantId: caller.tenantId }, testGatewayKey)
            : target.startsWith(`${wellKnownPath}/`)
              ? platformIdentity(options.user)
              : mintCallerIdentity({ ...caller, kind: 'call' }, testGatewayKey);
        headers.set(callerIdentityHeader, identity);
      } else if (headers.get(callerIdentityHeader) === '') {
        headers.delete(callerIdentityHeader);
      }
      return pipeline.answer({ method: request.method, target, headers, body: request.body, signal: request.signal });
    },
    async canAccessProject(question) {
      const rows: CallRow[] = [];
      const asked = pipelineFor(question.serviceConfiguration ?? options.serviceConfiguration, (row) => rows.push(row));
      const answer = await asked.answer({
        method: 'POST',
        target: accessPath,
        headers: new Headers({
          host: testServiceHost,
          'content-type': 'application/json',
          [callerIdentityHeader]: platformIdentity(question.user),
        }),
        body: new Response(JSON.stringify({ projectConfiguration: question.projectConfiguration })).body,
      });
      const body = (await answer.json()) as AccessAnswer;
      if (answer.status === 200) return body;
      return { failed: true, reason: rows.at(-1)?.reason ?? `answered ${answer.status}` };
    },
  };
}
