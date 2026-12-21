import { readFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';

export const RECORDED_SEARCH_RESPONSE = readFileSync(join(__dirname, 'exa-mcp-response.txt'), 'utf8');

export interface ExaMcpRequest {
  path: string;
  accept: string | undefined;
  contentType: string | undefined;
  body: unknown;
}

export interface ExaMcpAnswer {
  status?: number;
  headers?: Record<string, string>;
  body: string;
  afterBody?: 'end' | 'stall' | 'repeat';
}

export interface FakeExaMcp {
  url: string;
  received: ExaMcpRequest[];
  answer: (answer: ExaMcpAnswer) => void;
  reset: () => void;
  close: () => Promise<void>;
}

const RECORDED: ExaMcpAnswer = {
  headers: { 'content-type': 'text/event-stream' },
  body: RECORDED_SEARCH_RESPONSE,
};

export async function startFakeExaMcp(): Promise<FakeExaMcp> {
  const received: ExaMcpRequest[] = [];
  let next = RECORDED;
  const server = createServer(async (req, res) => {
    received.push({
      path: req.url ?? '',
      accept: req.headers.accept,
      contentType: req.headers['content-type'],
      body: JSON.parse(await text(req)),
    });
    res.writeHead(next.status ?? 200, { connection: 'close', ...next.headers });
    if (next.afterBody === 'stall') res.write(next.body);
    else if (next.afterBody === 'repeat') repeat(res, next.body);
    else res.end(next.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    received,
    answer: (answer) => {
      next = answer;
    },
    reset: () => {
      received.length = 0;
      next = RECORDED;
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

function repeat(res: ServerResponse, body: string): void {
  while (!res.destroyed && res.write(body));
  if (!res.destroyed) res.once('drain', () => repeat(res, body));
}
