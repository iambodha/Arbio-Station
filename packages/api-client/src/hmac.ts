/**
 * Intake webhook signing (apps/api/src/security/hmac.ts):
 *   x-arbio-timestamp: <unix seconds>   (±300 s)
 *   x-arbio-signature: sha256=<hex HMAC-SHA256(secret, timestamp + "." + rawBody)>
 * Web Crypto only, so it runs in Node 24 and browsers. Never ship the secret to a browser:
 * only server-side callers (apps/voice, the e2e script) sign intake requests.
 */

const toHex = (buf: ArrayBuffer): string =>
  Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

export const hmacSha256Hex = async (secret: string, message: string): Promise<string> => {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return toHex(await globalThis.crypto.subtle.sign('HMAC', key, enc.encode(message)));
};

export interface SignedHeaders {
  readonly 'x-arbio-timestamp': string;
  readonly 'x-arbio-signature': string;
}

/** Headers for one signed request over exactly `rawBody`. */
export const signIntake = async (
  secret: string,
  rawBody: string,
  nowMs: number = Date.now(),
): Promise<SignedHeaders> => {
  const timestamp = String(Math.floor(nowMs / 1000));
  const hex = await hmacSha256Hex(secret, `${timestamp}.${rawBody}`);
  return { 'x-arbio-timestamp': timestamp, 'x-arbio-signature': `sha256=${hex}` };
};
