import { STAFF_DIRECTORY } from '@arbio-station/tickets';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  demoStaffSpecs,
  formatCredentials,
  type ProvisionedAccount,
  provisionStaffAccounts,
} from '../src/auth/provision.js';
import { createTestApp, jsonRequest, signInWithTotp, type TestApp } from './helpers/app.js';

describe('demo staff seed', () => {
  it('picks one account per team, the PM leads and the senior, from STAFF_DIRECTORY', () => {
    const specs = demoStaffSpecs();
    const teams = new Set(specs.map((s) => s.team));
    expect(teams).toEqual(new Set(STAFF_DIRECTORY.map((m) => m.team)));
    expect(specs.filter((s) => s.role === 'lead').map((s) => s.staffId)).toEqual([
      'jonas.albrecht',
      'katharina.gruber',
    ]);
    expect(specs.filter((s) => s.senior).map((s) => s.staffId)).toEqual(['senior.manager']);
    for (const s of specs) {
      expect(STAFF_DIRECTORY.some((m) => m.staffId === s.staffId && m.team === s.team)).toBe(true);
      expect(s.email).toBe(`${s.staffId}@arbio-demo.test`);
    }
    expect(specs).toHaveLength(9);
  });

  describe('provisioning', () => {
    let t: TestApp;
    let accounts: ProvisionedAccount[];

    beforeAll(async () => {
      t = await createTestApp();
      accounts = await provisionStaffAccounts(
        { db: t.deps.db, env: t.deps.env, logger: t.deps.logger },
        demoStaffSpecs().slice(0, 2),
      );
    });
    afterAll(() => t.close());

    it('creates enrolled accounts with random passwords and TOTP secrets', () => {
      const [a, b] = accounts;
      expect(a?.password).toMatch(/^[A-Za-z0-9_-]{24}$/);
      expect(a?.password).not.toBe(b?.password);
      expect(a?.totpSecret).toMatch(/^[A-Z2-7]+$/);
      expect(a?.totpUri).toMatch(/^otpauth:\/\/totp\//);
    });

    it('each account can log in with password + TOTP and gets its team and roles', async () => {
      for (const account of accounts) {
        const cookie = await signInWithTotp(t, account);
        const me = (await (await jsonRequest(t, 'GET', '/me', undefined, cookie)).json()) as {
          actor: { staffId: string; team: string };
        };
        expect(me.actor).toMatchObject({ staffId: account.spec.staffId, team: account.spec.team });
      }
    });

    it('prints credentials for stdout but never logs them', () => {
      const text = formatCredentials(accounts);
      for (const a of accounts) {
        expect(text).toContain(a.password);
        expect(text).toContain(a.totpSecret ?? '');
        expect(t.logs.join('\n')).not.toContain(a.password);
        expect(t.logs.join('\n')).not.toContain(a.totpSecret ?? '-');
      }
    });
  });
});
