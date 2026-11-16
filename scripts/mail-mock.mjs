#!/usr/bin/env node
import { createServer } from 'node:http';
import { buffer } from 'node:stream/consumers';

const PORT = Number.parseInt(process.env.MAIL_MOCK_PORT ?? '8089', 10);
const MAILPIT_URL = process.env.MAILPIT_URL ?? 'http://localhost:8025';
const MESSAGES_PATH = /^\/v3\/[^/]+\/messages\/?$/;

function splitAddresses(list) {
  const entries = [];
  let current = '';
  let quoted = false;
  let angled = false;
  for (const char of list) {
    if (char === '"') quoted = !quoted;
    else if (char === '<' && !quoted) angled = true;
    else if (char === '>' && !quoted) angled = false;
    if (char === ',' && !quoted && !angled) {
      entries.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  entries.push(current);
  return entries.map((entry) => entry.trim()).filter(Boolean);
}

function address(entry) {
  const match = /^(.*?)\s*<([^>]+)>$/.exec(entry);
  if (!match) return { Name: '', Email: entry };
  return { Name: match[1].trim().replace(/^"(.*)"$/, '$1'), Email: match[2].trim() };
}

const strings = (form, name) => form.getAll(name).filter((value) => typeof value === 'string');
const addresses = (form, name) => strings(form, name).flatMap(splitAddresses).map(address);

async function attachments(form) {
  const files = [];
  for (const [name, value] of form) {
    if ((name !== 'attachment' && name !== 'inline') || typeof value === 'string') continue;
    files.push({
      Content: Buffer.from(await value.arrayBuffer()).toString('base64'),
      Filename: value.name,
      ContentType: value.type,
      ...(name === 'inline' ? { ContentID: value.name } : {}),
    });
  }
  return files;
}

async function mailpitMessage(form) {
  const headers = {};
  const variables = {};
  for (const [name, value] of form) {
    if (typeof value !== 'string') continue;
    if (name.startsWith('h:') && name !== 'h:Reply-To') headers[name.slice(2)] = value;
    if (name.startsWith('v:')) variables[name.slice(2)] = value;
  }
  if (Object.keys(variables).length) headers['X-Mailgun-Variables'] = JSON.stringify(variables);
  const [from] = addresses(form, 'from');
  return {
    From: from ?? { Name: '', Email: '' },
    To: addresses(form, 'to'),
    Cc: addresses(form, 'cc'),
    Bcc: addresses(form, 'bcc').map((entry) => entry.Email),
    ReplyTo: addresses(form, 'h:Reply-To'),
    Subject: strings(form, 'subject').join(' '),
    Text: strings(form, 'text').join('\n'),
    HTML: strings(form, 'html').join('\n'),
    Tags: strings(form, 'o:tag'),
    Headers: headers,
    Attachments: await attachments(form),
  };
}

function answer(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function forward(req, res) {
  const form = await new Request('http://mail-mock', {
    method: 'POST',
    headers: { 'content-type': req.headers['content-type'] ?? '' },
    body: await buffer(req),
  }).formData();
  const message = await mailpitMessage(form);
  let sent;
  try {
    sent = await fetch(new URL('/api/v1/send', MAILPIT_URL), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(message),
    });
  } catch (error) {
    process.stderr.write(`[mail-mock] Mailpit at ${MAILPIT_URL} is unreachable: ${error.message}\n`);
    answer(res, 502, { message: `Mailpit at ${MAILPIT_URL} is unreachable` });
    return;
  }
  const reply = await sent.json().catch(() => ({}));
  if (!sent.ok) {
    process.stderr.write(`[mail-mock] Mailpit refused "${message.Subject}": ${reply.Error ?? sent.status}\n`);
    answer(res, sent.status, { message: reply.Error ?? `Mailpit answered ${sent.status}` });
    return;
  }
  const recipients = message.To.map((entry) => entry.Email).join(', ');
  process.stdout.write(`[mail-mock] "${message.Subject}" to ${recipients} → Mailpit ${reply.ID}\n`);
  answer(res, 200, { id: `<${reply.ID}@mailpit>`, message: 'Queued. Thank you.' });
}

const server = createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://mail-mock').pathname;
  if (req.method === 'GET' && path === '/healthz') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
    return;
  }
  if (req.method !== 'POST' || !MESSAGES_PATH.test(path)) {
    answer(res, 404, { message: `The mail mock only takes POST /v3/<domain>/messages, not ${req.method} ${path}` });
    return;
  }
  forward(req, res).catch((error) => {
    process.stderr.write(`[mail-mock] ${error.stack ?? error.message}\n`);
    answer(res, 400, { message: error.message });
  });
});

server.on('error', (error) => {
  process.stderr.write(`mail mock failed to start on :${PORT} — ${error.message}\n`);
  process.exitCode = 1;
});

server.listen(PORT, () => {
  process.stdout.write(`mail mock listening on :${PORT}, forwarding every Mailgun send to Mailpit at ${MAILPIT_URL}\n`);
});
