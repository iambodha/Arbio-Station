/**
 * Local demo helper: prints sign-in details and the current 2FA code for the demo staff.
 *   pnpm demo:login            (all accounts)
 *   pnpm demo:login jonas      (accounts whose email contains "jonas")
 * Reads apps/api/.env.demo-credentials.json (written by the API with DEMO_MODE + DEMO_CREDENTIALS_FILE).
 */
import { readFileSync } from 'node:fs';
import { totp } from '../apps/api/src/auth/totp.ts';

const file = new URL('../apps/api/.env.demo-credentials.json', import.meta.url);
const { accounts } = JSON.parse(readFileSync(file, 'utf8')) as {
  accounts: { email: string; password: string; team: string; role: string; totpSecret: string | null }[];
};
const filter = process.argv[2] ?? '';
for (const a of accounts.filter((x) => x.email.includes(filter))) {
  const code = a.totpSecret ? totp(a.totpSecret) : '(no 2FA)';
  console.log(`${a.email.padEnd(36)} ${a.team} ${a.role}\n  password: ${a.password}\n  2FA code: ${code}  (valid ~30 s)\n`);
}
