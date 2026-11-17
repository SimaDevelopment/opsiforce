import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';

type MailgunReply = 'sent' | 'rate-limited' | 'rejected' | 'server-error' | 'timeout';
export type FakeMailgunAnswer = MailgunReply | 'refused';

export interface ReceivedMail {
  domain: string;
  to: string;
  from: string;
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
  variables: Record<string, string>;
  options: Record<string, string>;
  bcc: string;
  answer: MailgunReply;
}

export interface FakeMailgun {
  url: string;
  env: Record<string, string>;
  received: ReceivedMail[];
  sent: ReceivedMail[];
  answer: (answer: FakeMailgunAnswer, options?: { delayMs?: number }) => Promise<void>;
  reset: () => Promise<void>;
  close: () => Promise<void>;
}

export const FAKE_MAILGUN_DOMAIN = 'mail.example-org.com';
export const FAKE_MAILGUN_SENDER = 'Opsiforce <apps@mail.example-org.com>';

const STATUS: Record<Exclude<MailgunReply, 'sent' | 'timeout'>, [number, string]> = {
  'rate-limited': [429, 'Too many requests'],
  rejected: [400, "'to' parameter is not a valid address. please check documentation"],
  'server-error': [500, 'mail is down'],
};

const JSON_CLOSE = { 'content-type': 'application/json', connection: 'close' };

function prefixed(form: FormData, prefix: string): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const [key, value] of form) {
    if (key.startsWith(prefix) && typeof value === 'string') picked[key.slice(prefix.length)] = value;
  }
  return picked;
}

async function parse(req: IncomingMessage): Promise<Omit<ReceivedMail, 'answer'>> {
  const form = await new Request('http://fake-mailgun', {
    method: 'POST',
    headers: { 'content-type': req.headers['content-type'] ?? '' },
    body: await buffer(req),
  }).formData();
  const field = (name: string) =>
    form
      .getAll(name)
      .filter((value) => typeof value === 'string')
      .join(', ');
  return {
    domain: /^\/v3\/([^/]+)\/messages/.exec(req.url ?? '')?.[1] ?? '',
    to: field('to'),
    from: field('from'),
    subject: field('subject'),
    text: field('text'),
    html: field('html'),
    headers: prefixed(form, 'h:'),
    variables: prefixed(form, 'v:'),
    options: prefixed(form, 'o:'),
    bcc: field('bcc'),
  };
}

export async function startFakeMailgun(): Promise<FakeMailgun> {
  let reply: MailgunReply = 'sent';
  let refusing = false;
  let delayMs = 0;
  let sequence = 0;
  const received: ReceivedMail[] = [];
  const sent: ReceivedMail[] = [];
  const hanging = new Set<ServerResponse>();

  const server = createServer((req, res) => {
    void (async () => {
      const mail = await parse(req);
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      const answer = reply;
      const mailWithAnswer = { ...mail, answer };
      received.push(mailWithAnswer);
      if (answer === 'timeout') {
        hanging.add(res);
        return;
      }
      if (answer === 'sent') {
        sent.push(mailWithAnswer);
        sequence += 1;
        const id = `<fake-${sequence}@${mail.domain}>`;
        res.writeHead(200, JSON_CLOSE).end(JSON.stringify({ id, message: 'Queued' }));
        return;
      }
      const [status, message] = STATUS[answer];
      res.writeHead(status, JSON_CLOSE).end(JSON.stringify({ message }));
    })();
  });

  const listen = (port: number) => new Promise<void>((resolve) => server.listen(port, '127.0.0.1', () => resolve()));
  const stop = () =>
    new Promise<void>((resolve) => {
      for (const res of hanging) res.destroy();
      hanging.clear();
      server.closeAllConnections();
      server.close(() => resolve());
    });

  await listen(0);
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;

  const answer = async (next: FakeMailgunAnswer, options: { delayMs?: number } = {}) => {
    delayMs = options.delayMs ?? 0;
    if (next === 'refused') {
      if (!refusing) await stop();
      refusing = true;
      return;
    }
    reply = next;
    if (refusing) await listen(port);
    refusing = false;
  };

  return {
    url,
    env: {
      MAILGUN_API_KEY: 'key-test',
      MAILGUN_DOMAIN: FAKE_MAILGUN_DOMAIN,
      MAILGUN_SENDER: FAKE_MAILGUN_SENDER,
      MAILGUN_URL: url,
    },
    received,
    sent,
    answer,
    reset: async () => {
      await answer('sent');
      for (const res of hanging) res.destroy();
      hanging.clear();
      received.length = 0;
      sent.length = 0;
    },
    close: async () => {
      if (!refusing) await stop();
    },
  };
}
