import { PGlite } from '@electric-sql/pglite';
import { betterAuth } from 'better-auth';
import { twoFactor } from 'better-auth/plugins';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { jwtVerify, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';

describe('pinned dependencies load under this Node version', () => {
  it('PGlite + Drizzle run a query', async () => {
    const client = new PGlite();
    const db = drizzle(client);
    const rows = await db.execute(sql`select 1 + 1 as two`);
    expect(rows.rows[0]).toEqual({ two: 2 });
    await client.close();
  });

  it('jose signs and verifies', async () => {
    const key = new TextEncoder().encode('x'.repeat(32));
    const token = await new SignJWT({ r: 'rsv-1' }).setProtectedHeader({ alg: 'HS256' }).sign(key);
    expect((await jwtVerify(token, key)).payload.r).toBe('rsv-1');
  });

  it('better-auth and its two-factor plugin import', () => {
    expect(typeof betterAuth).toBe('function');
    expect(typeof twoFactor).toBe('function');
  });
});
