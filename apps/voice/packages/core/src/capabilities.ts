import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Role } from '@arbio-station/voice-contracts';

/** 32 random bytes → 43 base64url chars (256 bits of entropy). */
export const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function createCapabilityToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

export function randomId(prefix: string): string {
  return `${prefix}_${randomBytes(12).toString('base64url')}`;
}

export function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

export function isWellFormedToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_PATTERN.test(value);
}

/** Tokens are stored only as SHA-256 digests; raw tokens never persist. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  if (left.length !== right.length || left.length === 0) return false;
  return timingSafeEqual(left, right);
}

export type TokenHashes = Record<Role, string>;

/** Derives the role from the token alone. Returns null on any mismatch. */
export function roleForToken(hashes: TokenHashes, token: unknown): Role | null {
  if (!isWellFormedToken(token)) return null;
  const digest = hashToken(token);
  let found: Role | null = null;
  // Compare against every role so timing does not reveal which role matched.
  for (const role of ['guest', 'human', 'operator'] as const) {
    if (constantTimeEqualHex(hashes[role], digest)) found = role;
  }
  return found;
}

/** Parses `Authorization: Bearer <token>`; rejects anything else. */
export function parseBearer(header: unknown): string | null {
  if (typeof header !== 'string' || header.length > 300) return null;
  const match = /^Bearer ([A-Za-z0-9_-]{16,256})$/.exec(header);
  return match?.[1] ?? null;
}

export const ROLE_PERMISSIONS = {
  viewGuidance: ['human', 'operator'],
  export: ['human', 'operator'],
  listDocuments: ['human', 'operator'],
  mutateDocuments: ['operator'],
  changeMode: ['operator'],
  endSession: ['guest', 'human', 'operator'],
  stopSpeaking: ['guest', 'human', 'operator'],
  sendAudio: ['guest', 'human'],
  signal: ['guest', 'human'],
  typeText: ['guest', 'human'],
  mute: ['guest', 'human']
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof ROLE_PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (ROLE_PERMISSIONS[permission] as readonly Role[]).includes(role);
}
