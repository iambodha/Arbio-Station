// Env spec + the check:env CLI. Run: pnpm test:scripts
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crossCheck, documentedNames, validateApp } from '../lib/env-spec.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const secret = () => randomBytes(32).toString('base64');
const apiEnv = (over = {}) => ({
  NODE_ENV: 'development',
  PORT: '8787',
  BETTER_AUTH_SECRET: secret(),
  GUEST_TOKEN_SECRET: secret(),
  INTAKE_WEBHOOK_SECRET: secret(),
  VOICE_GRANT_SECRET: secret(),
  PUBLIC_BASE_URL: 'http://localhost:4000',
  BETTER_AUTH_URL: 'http://localhost:4000/api',
  ALLOWED_ORIGINS: 'http://localhost:4000',
  ...over,
});

describe('validateApp: api', () => {
  it('accepts a complete dev file', () => {
    assert.deepEqual(validateApp('api', apiEnv()), []);
  });
  it('requires the four secrets, ≥ 32 bytes, all different', () => {
    const shared = secret();
    const problems = validateApp(
      'api',
      apiEnv({ BETTER_AUTH_SECRET: undefined, GUEST_TOKEN_SECRET: 'short', INTAKE_WEBHOOK_SECRET: shared, VOICE_GRANT_SECRET: shared }),
    );
    assert.ok(problems.some((p) => p.startsWith('BETTER_AUTH_SECRET: required')));
    assert.ok(problems.some((p) => p.startsWith('GUEST_TOKEN_SECRET: must be at least 32 bytes')));
    assert.ok(problems.some((p) => p.startsWith('VOICE_GRANT_SECRET: must differ from INTAKE_WEBHOOK_SECRET')));
  });
  it('checks URLs, SMTP pairs and e-mail lists', () => {
    const problems = validateApp(
      'api',
      apiEnv({
        PUBLIC_BASE_URL: 'http://localhost:4000/path',
        DATABASE_URL: 'mysql://x',
        SMTP_URL: 'http://mail',
        STAFF_ALERT_EMAILS: 'a@example.com, nope',
        ALLOWED_ORIGINS: 'http://localhost:4000/',
      }),
    );
    for (const name of ['PUBLIC_BASE_URL', 'DATABASE_URL', 'SMTP_URL', 'STAFF_ALERT_EMAILS', 'ALLOWED_ORIGINS']) {
      assert.ok(problems.some((p) => p.startsWith(`${name}:`)), name);
    }
    assert.ok(problems.some((p) => p.startsWith('SMTP_URL, SMTP_FROM: set both')));
  });
  it('enforces production rules', () => {
    const problems = validateApp('api', apiEnv({ NODE_ENV: 'production' }));
    assert.ok(problems.some((p) => p.startsWith('DATABASE_URL: required in production')));
    assert.ok(problems.some((p) => p.startsWith('PUBLIC_BASE_URL: must be https://')));
    assert.ok(problems.some((p) => p.startsWith('ALLOWED_ORIGINS: origins must be https://')));
  });
  it('never puts a value into a problem', () => {
    const value = `leak-${secret()}`;
    const problems = validateApp('api', apiEnv({ GUEST_TOKEN_SECRET: 'x', DATABASE_URL: value, SMTP_URL: value }));
    assert.ok(problems.length > 0);
    assert.ok(problems.every((p) => !p.includes(value) && !p.includes('leak-')));
  });
});

describe('validateApp: voice, web, compose', () => {
  it('voice needs the API URL and both shared secrets', () => {
    const problems = validateApp('voice', {});
    assert.deepEqual(
      problems.map((p) => p.split(':')[0]),
      ['ARBIO_API_URL', 'INTAKE_WEBHOOK_SECRET', 'VOICE_GRANT_SECRET'],
    );
    assert.deepEqual(
      validateApp('voice', { ARBIO_API_URL: 'http://127.0.0.1:8787', INTAKE_WEBHOOK_SECRET: secret(), VOICE_GRANT_SECRET: secret() }),
      [],
    );
  });
  it('web allows only the public VITE_ variables, as paths or URLs', () => {
    assert.deepEqual(validateApp('guest', { VITE_API_URL: '/api', VITE_VOICE_URL: 'https://x.example/voice' }), []);
    const problems = validateApp('ops', { VITE_API_URL: 'javascript:alert(1)', VITE_SECRET_KEY: 'x' });
    assert.equal(problems.length, 2);
  });
  it('compose needs DOMAIN, POSTGRES_PASSWORD and the secrets', () => {
    const problems = validateApp('compose', { DOMAIN: 'https://station.example.com/' });
    for (const name of ['DOMAIN', 'POSTGRES_PASSWORD', 'BETTER_AUTH_SECRET', 'VOICE_GRANT_SECRET']) {
      assert.ok(problems.some((p) => p.startsWith(`${name}:`)), name);
    }
  });
  it('crossCheck flags differing shared secrets by name only', () => {
    const a = secret();
    const problems = crossCheck({ INTAKE_WEBHOOK_SECRET: a, VOICE_GRANT_SECRET: a }, { INTAKE_WEBHOOK_SECRET: secret(), VOICE_GRANT_SECRET: a });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /^INTAKE_WEBHOOK_SECRET: differs/);
    assert.ok(!problems[0].includes(a));
  });
});

describe('.env.example files', () => {
  const cases = [
    ['api', 'apps/api/.env.example'],
    ['voice', 'apps/voice/.env.example'],
    ['guest', 'apps/guest/.env.example'],
    ['ops', 'apps/ops/.env.example'],
    ['compose', '.env.example'],
  ];
  for (const [app, file] of cases) {
    it(`${file} documents every variable its validator knows and holds no secret values`, () => {
      const text = readFileSync(join(root, file), 'utf8');
      const names = documentedNames(text);
      assert.ok(names.size > 0);
      for (const banned of ['OPENAI_API_KEY', 'ELEVENLABS_API_KEY', 'ANTHROPIC_API_KEY', 'DEMO_MODE', 'VITE_DEMO_NOW']) {
        assert.ok(!names.has(banned), `${file} still lists ${banned}`);
      }
      for (const line of text.split('\n')) {
        const m = /^([A-Z0-9_]*(SECRET|PASSWORD|API_KEY|TOKEN))=(.*)$/.exec(line);
        if (m) assert.equal(m[3], '', `${file}: ${m[1]} must be empty in the template`);
      }
      if (app === 'guest' || app === 'ops') assert.deepEqual([...names].sort(), ['VITE_API_URL', 'VITE_VOICE_URL']);
    });
  }
});

describe('pnpm check:env (CLI)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'arbio-env-test-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name, env) => {
    const path = join(dir, name);
    writeFileSync(path, Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n'));
    return path;
  };
  const run = (...args) =>
    spawnSync(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', join(root, 'scripts/check-env.ts'), ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
    });

  it('passes matching api + voice files and never prints values', () => {
    const api = apiEnv();
    const voice = {
      ARBIO_API_URL: 'http://127.0.0.1:8787',
      INTAKE_WEBHOOK_SECRET: api.INTAKE_WEBHOOK_SECRET,
      VOICE_GRANT_SECRET: api.VOICE_GRANT_SECRET,
      WEB_ORIGIN: 'http://localhost:4000',
    };
    const res = run('--api', write('api.env', api), '--voice', write('voice.env', voice));
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /shared secrets match/);
    for (const v of Object.values(api)) if (v.length > 20) assert.ok(!(res.stdout + res.stderr).includes(v));
  });

  it('fails on mismatched shared secrets and undocumented names', () => {
    const api = apiEnv({ DEMO_MODE: 'true' });
    const voice = { ARBIO_API_URL: 'http://127.0.0.1:8787', INTAKE_WEBHOOK_SECRET: secret(), VOICE_GRANT_SECRET: api.VOICE_GRANT_SECRET };
    const res = run('--api', write('api2.env', api), '--voice', write('voice2.env', voice));
    assert.equal(res.status, 1);
    assert.match(res.stderr, /DEMO_MODE: not documented/);
    assert.match(res.stderr, /INTAKE_WEBHOOK_SECRET: differs between the api and voice files/);
    assert.ok(!res.stderr.includes(voice.INTAKE_WEBHOOK_SECRET));
  });

  it('supports the older FILE --app form', () => {
    const res = run(write('api3.env', apiEnv()), '--app', 'api');
    assert.equal(res.status, 0, res.stderr);
  });
});
