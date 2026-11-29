import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync } from 'node:crypto';
import { type Actor, actorRefOf, hasScopes, type RequestContext } from '@arbio-station/contracts';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { type AccessSecretKind, accessSecrets } from './evidence-schema.js';

/**
 * The access-secret vault (SEC-005). Door / keybox / locker codes, smart-lock PINs and wifi
 * passwords are stored only here, AES-256-GCM encrypted with a key from the environment
 * (`ACCESS_SECRETS_KEY`, 32 bytes, base64). Everything else in the database holds a typed
 * placeholder `⟦secret:<kind>:<sec_id>⟧`.
 *
 * - `revealAccessSecret` / `revealAccessSecrets` are the ONLY functions that return a plaintext.
 *   They go through the SQL function `reveal_access_secret()` (the app role cannot SELECT the
 *   ciphertext column), which writes an append-only `access_secret_reads` row per read.
 * - Encryption is deterministic per (secret id, value): the IV is an HMAC of both, so re-running
 *   the importer produces identical rows (idempotent) without ever reusing an IV for a different
 *   plaintext. The secret id is the GCM associated data, so ciphertexts cannot be swapped.
 * - `fingerprint` is a keyed HMAC (blind index) for de-duplication: without the key it does not
 *   reveal a 4-6 digit code by brute force (a plain sha256 would).
 */

export const ACCESS_SECRETS_KEY_ENV = 'ACCESS_SECRETS_KEY';

const PLACEHOLDER_RE = /⟦secret:([a-z_]+):(sec_[0-9a-f]{32})⟧/g;

/** Typed placeholder that replaces a secret value in every stored text. */
export const secretPlaceholder = (kind: AccessSecretKind, secretId: string): string =>
  `⟦secret:${kind}:${secretId}⟧`;

/** A fresh global regex for placeholders (group 1 = kind, group 2 = secret id). */
export const placeholderPattern = (): RegExp => new RegExp(PLACEHOLDER_RE.source, 'g');

export const secretIdsIn = (text: string): string[] =>
  [...text.matchAll(placeholderPattern())].map((m) => m[2] as string);

export class AccessSecretsKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccessSecretsKeyError';
  }
}

/** Parses the env value (base64 or base64url of exactly 32 random bytes). Never echoes it. */
export const parseAccessSecretsKey = (raw: string | undefined | null): Buffer => {
  if (!raw || raw.trim().length === 0) {
    throw new AccessSecretsKeyError(`${ACCESS_SECRETS_KEY_ENV} is not set`);
  }
  const trimmed = raw.trim();
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(trimmed)) {
    throw new AccessSecretsKeyError(`${ACCESS_SECRETS_KEY_ENV} must be base64`);
  }
  const key = Buffer.from(trimmed.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (key.length !== 32) {
    throw new AccessSecretsKeyError(`${ACCESS_SECRETS_KEY_ENV} must decode to 32 bytes`);
  }
  return key;
};

export interface AccessSecretCipher {
  readonly keyVersion: number;
  /** `v1.<base64url(iv | ciphertext | tag)>`. */
  seal(secretId: string, plaintext: string): string;
  open(secretId: string, sealed: string): string;
  /** Keyed blind index of a value within a tenant. */
  fingerprint(tenantId: string, value: string): string;
}

const b64url = (buf: Buffer): string => buf.toString('base64url');

export const createAccessSecretCipher = (
  masterKey: Uint8Array,
  keyVersion = 1,
): AccessSecretCipher => {
  if (masterKey.length !== 32) throw new AccessSecretsKeyError('vault key must be 32 bytes');
  const derive = (info: string) =>
    Buffer.from(hkdfSync('sha256', masterKey, 'arbio-station/access-secrets', info, 32));
  const encKey = derive(`enc:v${keyVersion}`);
  const macKey = derive(`mac:v${keyVersion}`);
  const mac = (data: string) => createHmac('sha256', macKey).update(data, 'utf8').digest();
  return {
    keyVersion,
    seal: (secretId, plaintext) => {
      const iv = mac(`iv|${secretId}|${plaintext}`).subarray(0, 12);
      const cipher = createCipheriv('aes-256-gcm', encKey, iv);
      cipher.setAAD(Buffer.from(secretId, 'utf8'));
      const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return `v1.${b64url(Buffer.concat([iv, body, cipher.getAuthTag()]))}`;
    },
    open: (secretId, sealed) => {
      if (!sealed.startsWith('v1.')) throw new Error('unsupported ciphertext version');
      const raw = Buffer.from(sealed.slice(3), 'base64url');
      const iv = raw.subarray(0, 12);
      const tag = raw.subarray(raw.length - 16);
      const decipher = createDecipheriv('aes-256-gcm', encKey, iv);
      decipher.setAAD(Buffer.from(secretId, 'utf8'));
      decipher.setAuthTag(tag);
      return Buffer.concat([
        decipher.update(raw.subarray(12, raw.length - 16)),
        decipher.final(),
      ]).toString('utf8');
    },
    fingerprint: (tenantId, value) => mac(`fp|${tenantId}|${value}`).toString('hex'),
  };
};

/** Cipher from `process.env.ACCESS_SECRETS_KEY` (scripts and the runtime wiring). */
export const accessSecretCipherFromEnv = (env: NodeJS.ProcessEnv = process.env) =>
  createAccessSecretCipher(parseAccessSecretsKey(env[ACCESS_SECRETS_KEY_ENV]));

/** Deterministic vault id: `sec_` + 32 hex of sha256(tenant | identity). */
export const accessSecretId = (tenantId: string, identity: string): string =>
  `sec_${createHash('sha256').update(`${tenantId}|${identity}`, 'utf8').digest('hex').slice(0, 32)}`;

export class AccessSecretDenied extends Error {
  constructor(readonly reason: 'insufficient_scope' | 'wrong_reservation' | 'tenant_mismatch') {
    super(`access secret read denied: ${reason}`);
    this.name = 'AccessSecretDenied';
  }
}

/**
 * Who may read a plaintext: a guest of the secret's own reservation with `guest:access:reveal`,
 * a non-guest principal holding `guest:access:reveal` (e.g. the backup-code release job), or a
 * `system` component (importer / legacy compatibility source). Everything else is refused.
 */
const assertMayReveal = (
  ctx: RequestContext,
  tenantId: string,
  secretReservationIds: readonly (string | null)[],
): void => {
  if (ctx.tenantId !== tenantId) throw new AccessSecretDenied('tenant_mismatch');
  const actor: Actor = ctx.actor;
  if (actor.kind === 'system') return;
  if (!hasScopes(ctx, ['guest:access:reveal'])) throw new AccessSecretDenied('insufficient_scope');
  if (actor.kind === 'guest') {
    for (const r of secretReservationIds) {
      if (r !== actor.reservationId) throw new AccessSecretDenied('wrong_reservation');
    }
  }
};

export interface RevealedSecret {
  readonly id: string;
  readonly kind: AccessSecretKind;
  readonly value: string;
}

/**
 * Reads plaintexts for the given ids (audited, one `access_secret_reads` row per id). Unknown
 * ids are skipped. `purpose` is free text for the audit log (e.g. "backup code release").
 */
export const revealAccessSecrets = async (
  db: Db,
  cipher: AccessSecretCipher,
  ctx: RequestContext,
  secretIds: readonly string[],
  purpose: string,
): Promise<RevealedSecret[]> => {
  if (secretIds.length === 0) return [];
  const meta = await db
    .select({
      id: accessSecrets.id,
      kind: accessSecrets.kind,
      reservationId: accessSecrets.reservationId,
    })
    .from(accessSecrets)
    .where(
      and(eq(accessSecrets.tenantId, ctx.tenantId), inArray(accessSecrets.id, [...secretIds])),
    );
  assertMayReveal(
    ctx,
    ctx.tenantId,
    meta.map((m) => m.reservationId),
  );
  const actor = JSON.stringify(actorRefOf(ctx.actor));
  const out: RevealedSecret[] = [];
  for (const m of meta) {
    const rows = await db.execute(
      sql`select reveal_access_secret(${ctx.tenantId}, ${m.id}, ${actor}::jsonb, ${purpose}, ${ctx.correlationId}) as ciphertext`,
    );
    const ciphertext = rowsOf<{ ciphertext: string | null }>(rows)[0]?.ciphertext ?? null;
    if (ciphertext === null) continue;
    out.push({ id: m.id, kind: m.kind as AccessSecretKind, value: cipher.open(m.id, ciphertext) });
  }
  return out;
};

/** Reads one plaintext (audited). null when the id does not exist in the tenant. */
export const revealAccessSecret = async (
  db: Db,
  cipher: AccessSecretCipher,
  ctx: RequestContext,
  secretId: string,
  purpose: string,
): Promise<string | null> =>
  (await revealAccessSecrets(db, cipher, ctx, [secretId], purpose))[0]?.value ?? null;

/** Replaces placeholders with revealed values; unknown placeholders stay as they are. */
export const rehydratePlaceholders = (text: string, values: ReadonlyMap<string, string>): string =>
  text.replace(placeholderPattern(), (whole, _kind, id: string) => values.get(id) ?? whole);

/** postgres.js returns an array, PGlite `{ rows }`. */
export const rowsOf = <T>(result: unknown): T[] =>
  Array.isArray(result) ? (result as T[]) : ((result as { rows?: T[] }).rows ?? []);
