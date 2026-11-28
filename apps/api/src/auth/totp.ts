import { createHmac } from 'node:crypto';

/**
 * Tiny RFC 6238 (TOTP) / RFC 4226 (HOTP) helper on node:crypto, SHA-1, 6 digits, 30 s.
 * The server never needs it (Better Auth verifies codes); the seed script uses it to finish
 * enrolment and tests use it to act like an authenticator app.
 */

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const base32Decode = (input: string): Buffer => {
  const clean = input.replace(/=+$/, '').replace(/\s+/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) throw new Error('invalid base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
};

export const hotp = (key: Buffer, counter: number, digits = 6): string => {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', key).update(msg).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return (binary % 10 ** digits).toString().padStart(digits, '0');
};

export interface TotpOptions {
  readonly nowMs?: number;
  readonly periodSeconds?: number;
  readonly digits?: number;
}

/** Current TOTP code for a base32 secret (as shown in otpauth:// URIs). */
export const totp = (secretBase32: string, options: TotpOptions = {}): string => {
  const period = (options.periodSeconds ?? 30) * 1000;
  const counter = Math.floor((options.nowMs ?? Date.now()) / period);
  return hotp(base32Decode(secretBase32), counter, options.digits ?? 6);
};

/** The base32 secret from an otpauth://totp/… URI. */
export const secretFromOtpauthUri = (uri: string): string => {
  const secret = new URL(uri).searchParams.get('secret');
  if (!secret) throw new Error('otpauth URI has no secret');
  return secret;
};
