import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { SMTPServer } from 'smtp-server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createSmtpNotifier,
  disabledNotifier,
  notifierFromEnv,
  type OutboundMessage,
  parseSmtpUrl,
} from '../src/index.js';

interface Received {
  readonly from: string | undefined;
  readonly to: readonly string[];
  readonly raw: string;
}

/** A tiny in-process SMTP sink. `rejectRcpt` answers 550 for that address. */
const startSink = async (opts: { rejectRcpt?: string; failData?: number } = {}) => {
  const received: Received[] = [];
  const server = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    logger: false,
    onRcptTo(address, _session, cb) {
      if (address.address === opts.rejectRcpt) {
        const err = Object.assign(new Error('No such user'), { responseCode: 550 });
        cb(err);
        return;
      }
      cb();
    },
    onData(stream, session, cb) {
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('end', () => {
        if (opts.failData) {
          cb(Object.assign(new Error('Try later'), { responseCode: opts.failData }));
          return;
        }
        received.push({
          from: session.envelope.mailFrom ? session.envelope.mailFrom.address : undefined,
          to: session.envelope.rcptTo.map((r) => r.address),
          raw: Buffer.concat(chunks).toString('utf8'),
        });
        cb();
      });
    },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.server.address() as AddressInfo;
  return {
    url: `smtp://127.0.0.1:${port}`,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

const message = (over: Partial<OutboundMessage> = {}): OutboundMessage => ({
  id: 'notif-1',
  kind: 'guest_status_changed',
  to: { email: 'guest@example.com', name: 'Anna Guest' },
  locale: 'en',
  subject: 'Your request is in progress',
  text: 'Our team is on it.',
  link: 'https://station.example.com/s/res-1',
  ticketId: 'tkt-1',
  ...over,
});

describe('createSmtpNotifier', () => {
  let sink: Awaited<ReturnType<typeof startSink>>;
  beforeEach(async () => {
    sink = await startSink();
  });
  afterEach(async () => {
    await sink.close();
  });

  it('delivers a plain-text email with the link and reports the provider id', async () => {
    const notifier = createSmtpNotifier({
      url: sink.url,
      from: 'Arbio Station <station@example.com>',
    });
    expect(notifier.channel).toBe('smtp');
    const result = await notifier.send(message());
    expect(result).toMatchObject({ delivered: true, channel: 'smtp' });
    expect(result.delivered && result.providerId).toBe('<notif-1@example.com>');
    expect(sink.received).toHaveLength(1);
    const mail = sink.received[0];
    expect(mail?.from).toBe('station@example.com');
    expect(mail?.to).toEqual(['guest@example.com']);
    expect(mail?.raw).toContain('Subject: Your request is in progress');
    expect(mail?.raw).toContain('Our team is on it.');
    expect(mail?.raw).toContain('https://station.example.com/s/res-1');
    expect(mail?.raw).toContain('X-Arbio-Notification: guest_status_changed');
  });

  it('is idempotent by message id, including concurrent sends', async () => {
    const notifier = createSmtpNotifier({ url: sink.url, from: 'station@example.com' });
    const [a, b] = await Promise.all([notifier.send(message()), notifier.send(message())]);
    const c = await notifier.send(message());
    expect(a.delivered && b.delivered && c.delivered).toBe(true);
    expect(sink.received).toHaveLength(1);
    await notifier.send(message({ id: 'notif-2' }));
    expect(sink.received).toHaveLength(2);
  });

  it('reports a rejected recipient as rejected, without the address', async () => {
    await sink.close();
    sink = await startSink({ rejectRcpt: 'nobody@example.com' });
    const notifier = createSmtpNotifier({ url: sink.url, from: 'station@example.com' });
    const result = await notifier.send(message({ to: { email: 'nobody@example.com' } }));
    expect(result.delivered).toBe(false);
    expect(result).toMatchObject({ channel: 'smtp', reason: 'rejected' });
    expect(JSON.stringify(result)).not.toContain('nobody@example.com');
    expect(sink.received).toHaveLength(0);
  });

  it('reports a temporary failure as error and allows a retry of the same id', async () => {
    await sink.close();
    const behaviour: { failData?: number } = { failData: 451 };
    sink = await startSink(behaviour);
    const notifier = createSmtpNotifier({ url: sink.url, from: 'station@example.com' });
    const first = await notifier.send(message());
    expect(first).toMatchObject({ delivered: false, reason: 'error', detail: 'smtp_451' });
    behaviour.failData = undefined;
    const again = await notifier.send(message());
    expect(again.delivered).toBe(true);
    expect(sink.received).toHaveLength(1);
  });

  it('rejects an invalid recipient address before connecting', async () => {
    const notifier = createSmtpNotifier({ url: sink.url, from: 'station@example.com' });
    const result = await notifier.send(message({ to: { email: 'not-an-address' } }));
    expect(result).toMatchObject({
      delivered: false,
      reason: 'rejected',
      detail: 'invalid_recipient',
    });
  });
});

describe('timeouts and unreachable servers', () => {
  const listen = async (server: Server): Promise<number> => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return (server.address() as AddressInfo).port;
  };
  const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));

  it('gives up on a server that never greets', async () => {
    const sockets = new Set<Socket>();
    const silent = createServer((socket) => {
      sockets.add(socket); // accept and say nothing
    });
    const port = await listen(silent);
    const notifier = createSmtpNotifier({
      url: `smtp://127.0.0.1:${port}`,
      from: 'station@example.com',
      timeoutMs: 300,
    });
    const started = Date.now();
    const result = await notifier.send(message());
    expect(result).toMatchObject({ delivered: false, channel: 'smtp', reason: 'error' });
    expect(Date.now() - started).toBeLessThan(3_000);
    for (const s of sockets) s.destroy();
    await close(silent);
  });

  it('reports a refused connection as error', async () => {
    const probe = createServer();
    const port = await listen(probe);
    await close(probe);
    const notifier = createSmtpNotifier({
      url: `smtp://127.0.0.1:${port}`,
      from: 'station@example.com',
      timeoutMs: 1_000,
    });
    const result = await notifier.send(message());
    expect(result).toMatchObject({ delivered: false, reason: 'error' });
  });
});

describe('notifierFromEnv', () => {
  it('is disabled without SMTP_URL or SMTP_FROM', async () => {
    expect(notifierFromEnv({})).toBe(disabledNotifier);
    expect(notifierFromEnv({ SMTP_URL: 'smtp://localhost:25' })).toBe(disabledNotifier);
    expect(notifierFromEnv({ SMTP_FROM: 'a@example.com', SMTP_URL: ' ' })).toBe(disabledNotifier);
    expect(await disabledNotifier.send(message())).toEqual({
      delivered: false,
      channel: 'none',
      reason: 'not_configured',
    });
  });

  it('returns the SMTP notifier when both are set', () => {
    const notifier = notifierFromEnv({
      SMTP_URL: 'smtp://user:pass@localhost:2525',
      SMTP_FROM: 'Arbio <station@example.com>',
    });
    expect(notifier.channel).toBe('smtp');
  });

  it('fails fast on a malformed URL or sender, without echoing the secret', () => {
    expect(() =>
      notifierFromEnv({ SMTP_URL: 'http://user:s3cret@host', SMTP_FROM: 'a@example.com' }),
    ).toThrow(/smtp:\/\//);
    try {
      parseSmtpUrl('::not a url s3cret');
    } catch (err) {
      expect(String(err)).not.toContain('s3cret');
    }
    expect(() =>
      notifierFromEnv({ SMTP_URL: 'smtp://localhost:25', SMTP_FROM: 'not an address' }),
    ).toThrow(/SMTP_FROM/);
  });
});
