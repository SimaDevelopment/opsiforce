import type { ModuleMetadata } from '@nestjs/common';
import { createPublicApiTestApp } from '../../public-api/support/app';
import { createProject, createTenant, serviceKeyFor, type TenantFixture } from '../../support/project-fixtures';
import { WebSearchModule } from '../../../src/web-search/web-search.module';
import type { FakeExaMcp } from './fake-exa-mcp';

export interface SearchingProject {
  gatewayKey: string;
  tenant: TenantFixture;
  tenantId: string;
  projectId: string;
}

export type SearchApp = Awaited<ReturnType<typeof startSearchApp>>;

export async function startSearchApp(
  exa: FakeExaMcp,
  env: Record<string, string> = {},
  modules: NonNullable<ModuleMetadata['imports']> = []
) {
  const harness = await createPublicApiTestApp(
    { EXA_MCP_URL: exa.url, EXA_API_KEY: '', WEB_SEARCH_PRICE_PER_1000_USD: '', ...env },
    [WebSearchModule, ...modules]
  );
  const { app } = harness;

  async function createGatewayKey(tenant?: TenantFixture): Promise<SearchingProject> {
    const owner = tenant ?? (await createTenant(app));
    const projectId = await createProject(app, owner);
    return {
      gatewayKey: await serviceKeyFor(app, owner, projectId),
      tenant: owner,
      tenantId: owner.tenantId,
      projectId,
    };
  }

  function search(gatewayKey: string | null, body: unknown) {
    return app.inject({
      method: 'POST',
      url: '/api/gateway/agent/websearch',
      headers: gatewayKey === null ? {} : { authorization: `Bearer ${gatewayKey}` },
      payload: body as object,
    });
  }

  return { harness, app, createGatewayKey, search };
}
