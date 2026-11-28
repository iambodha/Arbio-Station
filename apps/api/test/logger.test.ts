import { describe, expect, it } from 'vitest';
import { createLogger, memorySink } from '../src/logging/logger.js';
import { isSensitiveKey, REDACTED, redact, redactString } from '../src/logging/redact.js';

const logOnce = (msg: string, fields?: Record<string, unknown>) => {
  const { lines, sink } = memorySink();
  createLogger({ sink, now: () => new Date('2026-11-28T10:00:00Z') }).info(msg, fields);
  return JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
};

describe('structured logger with redaction', () => {
  it('writes one JSON line with level, time and message', () => {
    expect(logOnce('api listening', { port: 8787 })).toEqual({
      level: 'info',
      time: '2026-11-28T10:00:00.000Z',
      msg: 'api listening',
      port: 8787,
    });
  });

  it('redacts values of sensitive keys at any depth', () => {
    const entry = logOnce('login', {
      password: 'hunter2hunter2',
      user: { email: 'sarah@example.com', apiKey: 'k', guestName: 'Sarah Klein' },
      headers: { authorization: 'Bearer abc', cookie: 'arbio.session_token=xyz' },
      lock: { code: 4471, pin: '1234', wifiPassword: 'Gartenhof-5520', backupCodes: ['1', '2'] },
      secret: 's',
      totpURI: 'otpauth://totp/...',
      token: 't',
      errorCode: 'UNAUTHENTICATED',
      statusCode: 401,
    });
    expect(entry).toMatchObject({
      password: REDACTED,
      user: { email: REDACTED, apiKey: REDACTED, guestName: REDACTED },
      headers: { authorization: REDACTED, cookie: REDACTED },
      lock: { code: REDACTED, pin: REDACTED, wifiPassword: REDACTED, backupCodes: REDACTED },
      secret: REDACTED,
      token: REDACTED,
      errorCode: 'UNAUTHENTICATED',
      statusCode: 401,
    });
    expect(entry.totpURI).toBe(REDACTED);
    expect(JSON.stringify(entry)).not.toMatch(/hunter2|sarah@|Sarah Klein|4471|1234|5520/);
  });

  it('masks emails, phone numbers, tokens and 4–8 digit codes inside strings', () => {
    const entry = logOnce(
      'guest sarah.klein@example.com called from +49 171 39200 55 about code 4471',
      { note: 'Wifi: Lindenhof-02 / Gartenhof-5520, key box 7392, call 030 23125724' },
    );
    expect(entry.msg).toBe('guest [EMAIL] called from [PHONE] about code [CODE]');
    expect(entry.note).toBe('Wifi: Lindenhof-02 / Gartenhof-[CODE], key box [CODE], call [PHONE]');
    expect(redactString('Authorization: Bearer abcdefghijkl.mnop')).toBe(
      'Authorization: Bearer [TOKEN]',
    );
    expect(redactString('t=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJyc3YifQ.c2lnbmF0dXJl')).toBe(
      't=[TOKEN]',
    );
  });

  it('keeps timestamps, ids, ports and small numbers readable', () => {
    const text =
      'at 2026-11-28T07:48:00+01:00 case cas-00000000000a unit unt-a80ad179fd0b on localhost:8787 F.28 Top 12';
    expect(redactString(text)).toBe(text);
  });

  it('redacts errors to name + message (no stack) and survives cycles', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    const error = new Error('failed for anna@example.org');
    expect(redact({ error, cyclic })).toEqual({
      error: { name: 'Error', message: 'failed for [EMAIL]' },
      cyclic: { a: 1, self: '[Circular]' },
    });
  });

  it('classifies keys by their words', () => {
    for (const k of ['password', 'newPassword', 'access_token', 'x-arbio-signature', 'keyBoxCode'])
      expect(isSensitiveKey(k)).toBe(true);
    for (const k of ['sessionId', 'reservationId', 'durationMs', 'errorCode', 'name', 'path'])
      expect(isSensitiveKey(k)).toBe(false);
  });

  it('respects the level threshold', () => {
    const { lines, sink } = memorySink();
    const logger = createLogger({ sink, level: 'warn' });
    logger.info('hidden');
    logger.child({ requestId: 'r1' }).error('shown');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ level: 'error', requestId: 'r1' });
  });
});
