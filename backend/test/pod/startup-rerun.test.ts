import type { ConfigService } from '@nestjs/config';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { fetchAsLocalhost, type PodRequestInit } from '../../src/pod/pod-fetch';
import type { PodService } from '../../src/pod/pod.service';
import { StartupRerun } from '../../src/pod/startup-rerun';

const CONTROL_TOKEN = 'control-token';
const CURRENT_IMAGE = 'agent:2';
const servers: Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

async function controlProcess(answer: { status: number; body: object }): Promise<{ port: number; asked: string[] }> {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      asked.push(`${request.method} ${request.url} ${request.headers['x-control-token']} ${body}`);
      response.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port, asked };
}

function rerunOn(
  controlPort: number,
  pod: { image?: string; token?: string; deleted?: boolean; notReady?: boolean } | null
): StartupRerun {
  const config = {
    getOrThrow: (key: string) => ({ agentContainerImage: CURRENT_IMAGE, agentControlPort: controlPort })[key],
  } as unknown as ConfigService;
  const pods = {
    assignedPodName: (id: string) => `pod-${id}`,
    podFetch: (_id: string, port: number, path: string, init?: PodRequestInit) =>
      fetchAsLocalhost(new URL(`http://127.0.0.1:${port}${path}`), init),
    isPodReady: (found: { status: { ready: boolean } }) => found.status.ready,
    getPod: async () =>
      pod && {
        metadata: pod.deleted ? { deletionTimestamp: new Date() } : {},
        status: { ready: !pod.notReady },
        spec: {
          containers: [
            {
              name: 'agent',
              image: pod.image ?? CURRENT_IMAGE,
              env: [{ name: 'OPSIFORCE_CONTROL_TOKEN', value: pod.token ?? CONTROL_TOKEN }],
            },
          ],
        },
      },
  } as unknown as PodService;
  return new StartupRerun(config, pods);
}

describe('Running startup.sh again on a running pod', () => {
  it('asks the pod with its control token and reports the rerun', async () => {
    const control = await controlProcess({ status: 200, body: { rerun: true } });

    expect(await rerunOn(control.port, {}).on('env-1', 'rerun-1')).toBe(true);
    expect(control.asked).toEqual([`POST /rerun-startup ${CONTROL_TOKEN} {"rerun":"rerun-1"}`]);
  });

  it.each([
    ['there is no pod', null],
    ['the pod runs an older image', { image: 'agent:1' }],
    ['the pod is being deleted', { deleted: true }],
    ['the pod is not ready', { notReady: true }],
  ])('leaves the pod alone and reports no rerun when %s', async (_reason, pod) => {
    const control = await controlProcess({ status: 200, body: { rerun: true } });

    expect(await rerunOn(control.port, pod).on('env-1', 'rerun-1')).toBe(false);
    expect(control.asked).toEqual([]);
  });

  it.each([
    ['no startup.sh was running', { status: 200, body: { rerun: false } }],
    ['the pod refuses', { status: 404, body: {} }],
  ])('reports no rerun when %s', async (_reason, answer) => {
    const control = await controlProcess(answer);

    expect(await rerunOn(control.port, {}).on('env-1', 'rerun-1')).toBe(false);
  });
});
