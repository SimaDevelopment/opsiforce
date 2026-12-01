import { Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { configuration } from '../src/config/configuration';
import { MailModule } from '../src/mail/mail.module';
import { Mailer } from '../src/mail/mailer';
import { FAKE_MAILGUN_DOMAIN, FAKE_MAILGUN_SENDER, startFakeMailgun, type FakeMailgun } from './support/fake-mailgun';

async function bootMailer(env: Record<string, string>): Promise<Mailer> {
  Object.assign(process.env, env);
  try {
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, load: [configuration], ignoreEnvFile: true }), MailModule],
    }).compile();
    return moduleRef.get(Mailer);
  } finally {
    for (const name of Object.keys(env)) delete process.env[name];
  }
}

const MESSAGE = {
  to: 'ada@example-org.com',
  subject: '"Equipment Monitor" is out of budget',
  text: 'The chat budget is used up.',
  html: '<p>The chat budget is used up.</p>',
  tags: { 'notification-id': 'row-1' },
};

let mailgun: FakeMailgun;
let mailer: Mailer;

beforeAll(async () => {
  mailgun = await startFakeMailgun();
  mailer = await bootMailer({ ...mailgun.env, MAILGUN_TIMEOUT_MS: '300' });
});

afterEach(() => mailgun.reset());

afterAll(() => mailgun.close());

describe('The Mailer over Mailgun', () => {
  it('sends the message from the configured sender and answers with Mailgun’s id', async () => {
    expect(mailer.enabled).toBe(true);

    const result = await mailer.send(MESSAGE);

    const [mail] = mailgun.sent;
    expect(result).toEqual({ kind: 'sent', id: `<fake-1@${FAKE_MAILGUN_DOMAIN}>` });
    expect(mail).toMatchObject({
      domain: FAKE_MAILGUN_DOMAIN,
      from: FAKE_MAILGUN_SENDER,
      to: MESSAGE.to,
      subject: MESSAGE.subject,
      text: MESSAGE.text,
      html: MESSAGE.html,
      variables: { 'notification-id': 'row-1' },
    });
  });

  it('answers a rate limit as a rejection worth retrying', async () => {
    await mailgun.answer('rate-limited');

    expect(await mailer.send(MESSAGE)).toMatchObject({ kind: 'rejected', retryable: true });
  });

  it('answers a refused connection as a rejection worth retrying', async () => {
    await mailgun.answer('refused');

    expect(await mailer.send(MESSAGE)).toMatchObject({ kind: 'rejected', retryable: true });
  });

  it('answers any other client error as a rejection not worth retrying', async () => {
    await mailgun.answer('rejected');

    expect(await mailer.send(MESSAGE)).toMatchObject({ kind: 'rejected', retryable: false });
  });

  it('answers a server error as unknown, since the email may have gone out', async () => {
    await mailgun.answer('server-error');

    expect(await mailer.send(MESSAGE)).toMatchObject({ kind: 'unknown' });
    expect(mailgun.received).toHaveLength(1);
  });

  it('answers a send Mailgun received but never answered as unknown', async () => {
    await mailgun.answer('timeout');

    expect(await mailer.send(MESSAGE)).toMatchObject({ kind: 'unknown' });
    expect(mailgun.received).toHaveLength(1);
  });
});

describe('The Mailer without Mailgun', () => {
  it('is disabled and warns once at startup that no emails are sent', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const unconfigured = await bootMailer({ MAILGUN_API_KEY: 'key-test', MAILGUN_DOMAIN: FAKE_MAILGUN_DOMAIN });

    expect(unconfigured.enabled).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no emails are sent'));
    warn.mockRestore();
  });
});
