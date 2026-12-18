import 'reflect-metadata';
import { createHmac } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectAuthService, signInOnEachHost } from '../../src/project/project-auth.service';
import type { SignInProviderConnection } from '../../src/sign-in-provider/sign-in-provider.types';

const kube = vi.hoisted(() => ({
  createNamespacedCustomObject: vi.fn(),
  getNamespacedCustomObject: vi.fn(),
  deleteNamespacedCustomObject: vi.fn(),
}));
vi.mock('../../src/common/k8s-client', () => ({ loadKubeConfig: () => ({ makeApiClient: () => kube }) }));

const FORWARDING_KEY = 'k'.repeat(32);
const ENV_A = { id: 'env-a', shortId: 'enva00000000' };
const ENV_B = { id: 'env-b', shortId: 'envb00000000' };

const PROVIDER_ID = '7d1c2c4e-1b8e-4d0a-9a51-2f6a2c0f9d11';
const CALLBACK = `https://auth.apps.example/p/${PROVIDER_ID}/oidc/callback`;

const provider: SignInProviderConnection = {
  id: PROVIDER_ID,
  discoveryUrl: 'https://login.microsoftonline.com/example-org/v2.0/.well-known/openid-configuration',
  clientId: 'example-client',
  clientSecret: 'example-secret',
  scope: 'openid profile email',
  authorizationParams: {},
  sessionLifetimeDays: 7,
};

const SEVEN_DAYS = 7 * 24 * 60 * 60;

const STAYS_SIGNED_IN = { access_type: 'offline', prompt: 'consent' };

function service() {
  return new ProjectAuthService(
    new ConfigService({
      k8sNamespace: 'opsiforce',
      appsHostname: 'apps.example',
      webappServiceName: 'proxy-app',
      webappServicePort: 3002,
      oidcPluginSecret: 'cookie-encryption-secret-for-test',
      appAuthForwardingSigningKey: FORWARDING_KEY,
    })
  );
}

function written(kind: 'Middleware' | 'IngressRoute') {
  return kube.createNamespacedCustomObject.mock.calls.map((call) => call[0].body).find((body) => body.kind === kind);
}

const plugin = () => written('Middleware').spec.plugin['traefik-oidc-auth'];

beforeEach(() => {
  vi.resetAllMocks();
});

describe('an App protected by a Sign-in provider', () => {
  it("runs the Traefik OIDC plugin on the App's hosts with the provider's settings and its one callback", async () => {
    await service().applyProvider(ENV_A, provider, false);
    expect(written('Middleware').metadata.name).toBe('opsiforce-project-env-a-oidc');
    expect(plugin().Provider).toMatchObject({
      Url: 'https://login.microsoftonline.com/example-org/v2.0',
      ClientId: 'example-client',
      ClientSecret: 'example-secret',
      UsePkce: true,
      TokenValidation: 'IdToken',
    });
    expect(plugin().CallbackUri).toBe(CALLBACK);
    expect(plugin().CookieNamePrefix).toBe(`_opsiforce_sp_${PROVIDER_ID}`);
    expect(plugin().SessionCookie).toEqual({ Secure: true, Domain: '.apps.example', MaxAge: SEVEN_DAYS });
    expect(plugin().Scopes).toEqual(['openid', 'profile', 'email']);
    expect(plugin().Authorization).toBeUndefined();
    expect(written('IngressRoute').metadata.name).toBe('opsiforce-project-env-a');
  });

  it('passes the identity headers and an empty groups array when the provider names no groups claim', async () => {
    await service().applyProvider(ENV_A, provider, false);
    const headers = Object.fromEntries(plugin().Headers.map((h: { Name: string; Value: string }) => [h.Name, h.Value]));
    expect(Object.keys(headers)).toEqual(['X-Oidc-Subject', 'X-Oidc-Email', 'X-Oidc-Username', 'X-Oidc-Groups']);
    expect(headers['X-Oidc-Groups']).toBe('[]');
  });

  it.each([
    ['groups', '{{ with index .claims "groups" }}{{ . | mapToJsonArray }}{{ else }}[]{{ end }}'],
    [
      'realm_access.roles',
      '{{ with index .claims "realm_access" }}{{ with index . "roles" }}{{ . | mapToJsonArray }}{{ else }}[]{{ end }}{{ else }}[]{{ end }}',
    ],
    [
      'https://example.com/roles',
      '{{ with index .claims "https://example.com/roles" }}{{ . | mapToJsonArray }}{{ else }}[]{{ end }}',
    ],
    ['cognito:groups', '{{ with index .claims "cognito:groups" }}{{ . | mapToJsonArray }}{{ else }}[]{{ end }}'],
    [
      'resource_access.example-org-apps.roles',
      '{{ with index .claims "resource_access" }}{{ with index . "example-org-apps" }}{{ with index . "roles" }}{{ . | mapToJsonArray }}{{ else }}[]{{ end }}{{ else }}[]{{ end }}{{ else }}[]{{ end }}',
    ],
  ])('sends the %s claim to the App as the groups header', async (groupsClaim, template) => {
    await service().applyProvider(ENV_A, { ...provider, groupsClaim }, false);
    const groups = plugin().Headers.find((h: { Name: string }) => h.Name === 'X-Oidc-Groups');
    expect(groups.Value).toBe(template);
  });

  it('asserts the required claim on every request', async () => {
    await service().applyProvider(ENV_A, { ...provider, requiredClaim: { name: 'groups', values: ['staff'] } }, false);
    expect(plugin().Authorization).toEqual({
      AssertClaims: [{ Name: 'groups', AnyOf: ['staff'] }],
      CheckOnEveryRequest: true,
    });
  });

  it.each([
    ['cognito:groups', "['cognito:groups']"],
    ['urn:zitadel:iam:org:project:roles', "['urn:zitadel:iam:org:project:roles']"],
    ['realm_access.roles', 'realm_access.roles'],
    ['resource_access.example-org-apps.roles', 'resource_access.example-org-apps.roles'],
  ])('writes the claim %s so the plugin can find it', async (name, path) => {
    await service().applyProvider(ENV_A, { ...provider, requiredClaim: { name, values: ['staff'] } }, false);
    expect(plugin().Authorization.AssertClaims).toEqual([{ Name: path, AnyOf: ['staff'] }]);
  });

  it('quotes a namespaced claim and asserts only presence when no values are listed', async () => {
    await service().applyProvider(
      ENV_A,
      { ...provider, requiredClaim: { name: 'https://example.com/roles', values: [] } },
      false
    );
    expect(plugin().Authorization.AssertClaims).toEqual([{ Name: "['https://example.com/roles']" }]);
  });

  it('keeps bypass paths and token forwarding per environment', async () => {
    await service().applyProvider(ENV_A, provider, false, ['/public']);
    expect(plugin().BypassAuthenticationRule).toBe("PathPrefix('/public')");

    vi.resetAllMocks();
    await service().applyProvider(ENV_A, provider, true);
    expect(plugin().Headers).toContainEqual({
      Name: 'X-Opsiforce-Forwarding-Proof',
      Value: createHmac('sha256', FORWARDING_KEY).update('app-auth-forwarding:env-a').digest('hex'),
    });
    expect(plugin().Headers).toContainEqual({ Name: 'X-Opsiforce-Access-Token', Value: '{{ .accessToken }}' });
  });

  it("asks the identity provider for the provider's sign-in parameters, and for none by default", async () => {
    await service().applyProvider(ENV_A, provider, false);
    expect(plugin().AuthorizationParams).toBeUndefined();

    kube.createNamespacedCustomObject.mockClear();
    await service().applyProvider(ENV_A, { ...provider, authorizationParams: STAYS_SIGNED_IN }, false);
    expect(plugin().AuthorizationParams).toEqual(STAYS_SIGNED_IN);
  });

  it("keeps the session cookie for the provider's lifetime, or until the browser closes when it is 0", async () => {
    await service().applyProvider(ENV_A, { ...provider, sessionLifetimeDays: 30 }, false);
    expect(plugin().SessionCookie.MaxAge).toBe(30 * 24 * 60 * 60);

    kube.createNamespacedCustomObject.mockClear();
    await service().applyProvider(ENV_A, { ...provider, sessionLifetimeDays: 0 }, false);
    expect(plugin().SessionCookie).toEqual({ Secure: true, Domain: '.apps.example' });
  });

  it("gives a Custom domain's own copy of the gate the same session lifetime", async () => {
    await service().applyProvider(ENV_A, provider, false);
    const onEachHost = signInOnEachHost(written('Middleware'));
    expect(onEachHost?.plugin['traefik-oidc-auth'].SessionCookie).toEqual({ Secure: true, MaxAge: SEVEN_DAYS });
  });

  it('refuses token forwarding together with bypass paths', async () => {
    await expect(service().applyProvider(ENV_A, provider, true, ['/public'])).rejects.toThrow(
      'Token forwarding cannot be combined with authentication bypass paths'
    );
  });
});

describe("a Sign-in provider's callback route", () => {
  it('runs the same plugin settings on the sign-in host under the provider path', async () => {
    await service().applySignInHost(provider);
    expect(written('Middleware').metadata.name).toBe(`opsiforce-sign-in-${PROVIDER_ID}`);
    expect(plugin()).toMatchObject({
      CallbackUri: CALLBACK,
      CookieNamePrefix: `_opsiforce_sp_${PROVIDER_ID}`,
      SessionCookie: { Secure: true, Domain: '.apps.example', MaxAge: SEVEN_DAYS },
    });
    const route = written('IngressRoute').spec.routes[0];
    expect(route.match).toBe(`Host(\`auth.apps.example\`) && PathPrefix(\`/p/${PROVIDER_ID}/\`)`);
    expect(route.services).toEqual([{ name: 'proxy-app', namespace: 'opsiforce', port: 3002 }]);
  });

  it('sends the same sign-in parameters from the sign-in host', async () => {
    await service().applySignInHost({ ...provider, authorizationParams: STAYS_SIGNED_IN });
    expect(plugin().AuthorizationParams).toEqual(STAYS_SIGNED_IN);
  });

  it('leaves the required claim to the App, so a refused visitor gets the 403 where its Logout works', async () => {
    await service().applySignInHost({ ...provider, requiredClaim: { name: 'groups', values: ['staff'] } });
    expect(plugin().Authorization).toBeUndefined();
  });

  it("refuses a client ID or secret the plugin would expand from Traefik's own files", async () => {
    await expect(
      service().applySignInHost({
        ...provider,
        clientSecret: '${file:/var/run/secrets/kubernetes.io/serviceaccount/token}',
      })
    ).rejects.toThrow('${file:/path}');
    await expect(
      service().applyProvider(ENV_A, { ...provider, clientId: '${KUBERNETES_SERVICE_HOST}' }, false)
    ).rejects.toThrow('${file:/path}');
    expect(kube.createNamespacedCustomObject).not.toHaveBeenCalled();
  });

  it('removes both resources', async () => {
    await service().removeSignInHost(PROVIDER_ID);
    expect(kube.deleteNamespacedCustomObject.mock.calls.map((call) => call[0].name)).toEqual([
      `opsiforce-sign-in-${PROVIDER_ID}`,
      `opsiforce-sign-in-${PROVIDER_ID}`,
    ]);
  });

  it('keeps the sign-in parameters when a published environment clones the middleware', async () => {
    const auth = service();
    await auth.applyProvider(ENV_A, { ...provider, authorizationParams: STAYS_SIGNED_IN }, false);
    const original = plugin();
    kube.createNamespacedCustomObject.mockClear();
    kube.getNamespacedCustomObject.mockResolvedValue({ spec: { plugin: { 'traefik-oidc-auth': original } } });
    await auth.inheritAuth('env-a', ENV_B);
    expect(plugin().AuthorizationParams).toEqual(STAYS_SIGNED_IN);
  });

  it('stays the callback when a published environment clones the middleware', async () => {
    const auth = service();
    await auth.applyProvider(ENV_A, provider, false);
    const original = plugin();
    kube.createNamespacedCustomObject.mockClear();
    kube.getNamespacedCustomObject.mockResolvedValue({ spec: { plugin: { 'traefik-oidc-auth': original } } });
    expect(await auth.inheritAuth('env-a', ENV_B)).toBe(PROVIDER_ID);
    expect(written('Middleware').metadata.name).toBe('opsiforce-project-env-b-oidc');
    expect(plugin().CallbackUri).toBe(CALLBACK);
    expect(plugin().CookieNamePrefix).toBe(`_opsiforce_sp_${PROVIDER_ID}`);
  });
});

describe('an App protected by its own identity provider (manual)', () => {
  const manual = {
    clientId: 'example-client',
    clientSecret: 'example-secret',
    discoveryUrl: 'https://id.example-org.com/.well-known/openid-configuration',
  };

  it('sends a space-separated value, such as a list of authentication contexts, as one parameter', async () => {
    await service().apply(ENV_A, {
      ...manual,
      authorizationParams: { acr_values: 'urn:example:mfa urn:example:password' },
    });
    expect(plugin().AuthorizationParams).toEqual({ acr_values: 'urn:example:mfa urn:example:password' });
  });

  it('keeps a parameter named like an object property as its own entry', async () => {
    await service().apply(ENV_A, {
      ...manual,
      authorizationParams: JSON.parse('{"__proto__":"x","hd":"example.org"}'),
    });
    expect(Object.entries(plugin().AuthorizationParams)).toEqual([
      ['__proto__', 'x'],
      ['hd', 'example.org'],
    ]);
  });

  it('sends the sign-in parameters its owner set and reads them back', async () => {
    const auth = service();
    await auth.apply(ENV_A, { ...manual, authorizationParams: STAYS_SIGNED_IN });
    expect(plugin().AuthorizationParams).toEqual(STAYS_SIGNED_IN);

    kube.getNamespacedCustomObject.mockResolvedValue(written('Middleware'));
    expect((await auth.getConfig('env-a')).config?.authorizationParams).toEqual(STAYS_SIGNED_IN);
  });

  it('keeps visitors signed in for 7 days unless its owner sets another lifetime, and reads it back', async () => {
    const auth = service();
    await auth.apply(ENV_A, manual);
    expect(plugin().SessionCookie).toEqual({ Secure: true, MaxAge: SEVEN_DAYS });

    kube.createNamespacedCustomObject.mockClear();
    await auth.apply(ENV_A, { ...manual, sessionLifetimeDays: 1 });
    kube.getNamespacedCustomObject.mockResolvedValue(written('Middleware'));
    expect((await auth.getConfig('env-a')).config?.sessionLifetimeDays).toBe(1);
  });

  it('keeps the stored sign-in parameters and lifetime when a later save leaves them out', async () => {
    const auth = service();
    await auth.apply(ENV_A, { ...manual, authorizationParams: STAYS_SIGNED_IN, sessionLifetimeDays: 0 });
    kube.getNamespacedCustomObject.mockResolvedValue(written('Middleware'));

    kube.createNamespacedCustomObject.mockClear();
    await auth.apply(ENV_A, { ...manual, scope: 'openid email' });
    expect(plugin().AuthorizationParams).toEqual(STAYS_SIGNED_IN);
    expect(plugin().SessionCookie).toEqual({ Secure: true });

    kube.getNamespacedCustomObject.mockResolvedValue(written('Middleware'));
    kube.createNamespacedCustomObject.mockClear();
    await auth.apply(ENV_A, { ...manual, authorizationParams: {}, sessionLifetimeDays: 3 });
    expect(plugin().AuthorizationParams).toBeUndefined();
    expect(plugin().SessionCookie).toEqual({ Secure: true, MaxAge: 3 * 24 * 60 * 60 });
  });

  it("starts a gate switched over from a Sign-in provider at 7 days, not at the provider's settings", async () => {
    const auth = service();
    await auth.applyProvider(
      ENV_A,
      { ...provider, authorizationParams: STAYS_SIGNED_IN, sessionLifetimeDays: 0 },
      false
    );
    kube.getNamespacedCustomObject.mockResolvedValue(written('Middleware'));
    kube.createNamespacedCustomObject.mockClear();
    await auth.apply(ENV_A, manual);
    expect(plugin().AuthorizationParams).toBeUndefined();
    expect(plugin().SessionCookie).toEqual({ Secure: true, MaxAge: SEVEN_DAYS });
  });

  it.each([-1, 1.5, 91, '7'])('refuses a session lifetime of %j days', async (sessionLifetimeDays) => {
    await expect(
      service().apply(ENV_A, { ...manual, sessionLifetimeDays: sessionLifetimeDays as number })
    ).rejects.toThrow('Session lifetime');
  });

  it.each([
    [{ redirect_uri: 'https://elsewhere.example' }, 'set by the platform'],
    [{ Scope: 'openid' }, 'set by the platform'],
    [{ code_challenge: 'x' }, 'set by the platform'],
    [{ response_mode: 'form_post' }, 'set by the platform'],
    [{ prompt: 'login\nconsent' }, 'without line breaks'],
    [{ prompt: '   ' }, 'without line breaks'],
    [{ 'bad key': 'x' }, 'may only use'],
    [Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`p${i}`, 'x'])), 'At most 10'],
  ])('refuses %j', async (authorizationParams, message) => {
    await expect(service().apply(ENV_A, { ...manual, authorizationParams })).rejects.toThrow(message);
    expect(kube.createNamespacedCustomObject).not.toHaveBeenCalled();
  });
});
