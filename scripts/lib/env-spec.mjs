// What each app's env file must contain (CONTRACTS.md §8, ARCHITECTURE.md §3/§5/§6).
// Pure functions: they return problems as `NAME: what is wrong` and never include values.
// The apps still validate their own configuration at startup; this is the early, offline check.

export const MIN_SECRET_BYTES = 32;

/** Secrets shared between apps must match where both files are given. */
export const SHARED_SECRETS = ['INTAKE_WEBHOOK_SECRET', 'VOICE_GRANT_SECRET'];

const API_SECRETS = ['BETTER_AUTH_SECRET', 'GUEST_TOKEN_SECRET', 'INTAKE_WEBHOOK_SECRET', 'VOICE_GRANT_SECRET'];

/** Public browser config: anything VITE_ ends up in the bundle, so only these are allowed. */
export const PUBLIC_VITE_VARS = ['VITE_API_URL', 'VITE_VOICE_URL'];

const present = (v) => typeof v === 'string' && v.trim() !== '';

const parseUrl = (v) => {
  try {
    return new URL(v);
  } catch {
    return null;
  }
};

const EMAIL = /^[^\s@<>,]+@[^\s@<>,]+\.[^\s@<>,]+$/;
const emailOf = (v) => {
  const angle = /<([^<>]+)>\s*$/.exec(v);
  return (angle?.[1] ?? v).trim();
};

function rules(env, problems) {
  const isProd = env.NODE_ENV === 'production';
  const r = {
    isProd,
    required(name, why = 'required') {
      if (!present(env[name])) problems.push(`${name}: ${why}`);
    },
    secret(name, { required = true } = {}) {
      if (!present(env[name])) {
        if (required) problems.push(`${name}: required (at least ${MIN_SECRET_BYTES} bytes; openssl rand -base64 32)`);
        return;
      }
      if (Buffer.byteLength(env[name], 'utf8') < MIN_SECRET_BYTES) {
        problems.push(`${name}: must be at least ${MIN_SECRET_BYTES} bytes`);
      }
    },
    distinct(names) {
      const set = names.filter((n) => present(env[n]));
      const seen = new Map();
      for (const n of set) {
        const other = seen.get(env[n]);
        if (other) problems.push(`${n}: must differ from ${other} (one secret per purpose)`);
        else seen.set(env[n], n);
      }
    },
    url(name, { protocols = ['http:', 'https:'], https = false, origin = false } = {}) {
      if (!present(env[name])) return;
      const u = parseUrl(env[name].trim());
      if (!u || !protocols.includes(u.protocol)) {
        problems.push(`${name}: must be a ${protocols.map((p) => p.replace(':', '://')).join(' or ')} URL`);
        return;
      }
      if (https && u.protocol !== 'https:') problems.push(`${name}: must be https:// in production`);
      if (origin && u.origin !== env[name].trim()) {
        problems.push(`${name}: must be an origin like https://host[:port] (no path, no trailing slash)`);
      }
    },
    origins(name, { https = false } = {}) {
      if (!present(env[name])) return;
      for (const o of env[name].split(',').map((s) => s.trim()).filter(Boolean)) {
        const u = parseUrl(o);
        if (!u || !['http:', 'https:'].includes(u.protocol) || u.origin !== o) {
          problems.push(`${name}: each entry must be an origin like https://host[:port]`);
          return;
        }
        if (https && u.protocol !== 'https:') {
          problems.push(`${name}: origins must be https:// in production`);
          return;
        }
      }
    },
    emails(name) {
      if (!present(env[name])) return;
      if (!env[name].split(',').map((s) => s.trim()).filter(Boolean).every((e) => EMAIL.test(e))) {
        problems.push(`${name}: must be a comma-separated list of email addresses`);
      }
    },
    sender(name) {
      if (present(env[name]) && !EMAIL.test(emailOf(env[name]))) {
        problems.push(`${name}: must be an email address, optionally "Name <addr>"`);
      }
    },
    port(name) {
      if (!present(env[name])) return;
      const n = Number(env[name]);
      if (!Number.isInteger(n) || n < 1 || n > 65_535) problems.push(`${name}: must be a TCP port (1-65535)`);
    },
    oneOf(name, values) {
      if (present(env[name]) && !values.includes(env[name].trim())) {
        problems.push(`${name}: must be one of ${values.join(', ')}`);
      }
    },
    bool(name) {
      r.oneOf(name, ['true', 'false', '1', '0']);
    },
    both(a, b) {
      if (present(env[a]) !== present(env[b])) problems.push(`${a}, ${b}: set both or neither`);
    },
    path(name) {
      if (env[name] !== undefined && !present(env[name])) problems.push(`${name}: empty; omit it to use the default`);
    },
  };
  return r;
}

const validators = {
  api(env, problems) {
    const r = rules(env, problems);
    r.oneOf('NODE_ENV', ['development', 'test', 'production']);
    r.port('PORT');
    for (const s of API_SECRETS) r.secret(s);
    r.distinct(API_SECRETS);
    r.url('DATABASE_URL', { protocols: ['postgres:', 'postgresql:'] });
    if (present(env.DATABASE_URL) && present(env.PGLITE_DIR)) {
      problems.push('PGLITE_DIR: set either DATABASE_URL or PGLITE_DIR, not both');
    }
    r.path('PGLITE_DIR');
    r.path('ATTACHMENTS_DIR');
    r.path('ARBIO_DATA_DIR');
    r.url('BETTER_AUTH_URL', { https: r.isProd });
    r.url('PUBLIC_BASE_URL', { https: r.isProd, origin: true });
    r.origins('ALLOWED_ORIGINS', { https: r.isProd });
    r.url('SMTP_URL', { protocols: ['smtp:', 'smtps:'] });
    r.sender('SMTP_FROM');
    r.both('SMTP_URL', 'SMTP_FROM');
    r.emails('STAFF_ALERT_EMAILS');
    r.oneOf('LOG_LEVEL', ['debug', 'info', 'warn', 'error']);
    r.bool('TRUST_PROXY');
    r.bool('AIKIDO_BLOCK');
    if (r.isProd) {
      r.required('DATABASE_URL', 'required in production (Postgres)');
      r.required('BETTER_AUTH_URL', 'required in production (https://<domain>/api)');
      r.required('PUBLIC_BASE_URL', 'required in production (https://<domain>)');
      r.required('ALLOWED_ORIGINS', 'required in production (https://<domain>)');
    }
  },
  voice(env, problems) {
    const r = rules(env, problems);
    r.port('PORT');
    r.required('ARBIO_API_URL', 'required (the API is the system of record, e.g. http://127.0.0.1:8787)');
    r.url('ARBIO_API_URL');
    r.secret('INTAKE_WEBHOOK_SECRET');
    r.secret('VOICE_GRANT_SECRET');
    r.distinct(SHARED_SECRETS);
    r.url('WEB_ORIGIN', { origin: true });
    r.url('PUBLIC_BASE_URL', { origin: true });
    r.url('GRADIUM_API_URL', { protocols: ['wss:', 'ws:', 'https:', 'http:'] });
    r.url('SYSTEM_ONE_URL');
    r.oneOf('SYSTEM_ONE_BACKEND', ['auto', 'systemone-http', 'gemini-fast', 'deterministic']);
    r.oneOf('GEMINI_LIVE_API_VERSION', ['v1alpha', 'v1beta']);
    r.bool('RECORD_SESSIONS');
    r.bool('VOICE_EXTENDED_TOOLS');
    r.bool('ALLOW_LIVE_SMOKE_TESTS');
    r.path('DATA_DIR');
    r.path('OUTBOX_DIR');
  },
  web(env, problems) {
    for (const name of PUBLIC_VITE_VARS) {
      const v = env[name];
      if (!present(v)) continue;
      const t = v.trim();
      const u = parseUrl(t);
      const ok = (t.startsWith('/') && !t.startsWith('//')) || (u && ['http:', 'https:'].includes(u.protocol));
      if (!ok) problems.push(`${name}: must be a path like /api or an http(s) URL`);
    }
    for (const name of Object.keys(env)) {
      if (name.startsWith('VITE_') && !PUBLIC_VITE_VARS.includes(name)) {
        problems.push(`${name}: not an allowed public VITE_ variable (everything VITE_ ships to the browser)`);
      }
    }
  },
  compose(env, problems) {
    const r = rules(env, problems);
    r.required('DOMAIN', 'required (the public hostname, e.g. station.arbio.com)');
    if (present(env.DOMAIN) && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(env.DOMAIN.trim())) {
      if (env.DOMAIN.trim() !== 'localhost') problems.push('DOMAIN: must be a hostname without scheme or path');
    }
    r.sender('ACME_EMAIL');
    r.required('POSTGRES_PASSWORD');
    if (present(env.POSTGRES_PASSWORD) && env.POSTGRES_PASSWORD.length < 16) {
      problems.push('POSTGRES_PASSWORD: use at least 16 characters');
    }
    if (present(env.POSTGRES_PASSWORD) && /[@:/?#%\s]/.test(env.POSTGRES_PASSWORD)) {
      problems.push('POSTGRES_PASSWORD: avoid @ : / ? # % and spaces (it is embedded in DATABASE_URL); openssl rand -hex 24');
    }
    for (const s of API_SECRETS) r.secret(s);
    r.distinct([...API_SECRETS, 'POSTGRES_PASSWORD']);
    r.url('SMTP_URL', { protocols: ['smtp:', 'smtps:'] });
    r.sender('SMTP_FROM');
    r.both('SMTP_URL', 'SMTP_FROM');
    r.emails('STAFF_ALERT_EMAILS');
    r.oneOf('LOG_LEVEL', ['debug', 'info', 'warn', 'error']);
    r.bool('AIKIDO_BLOCK');
  },
};
validators.guest = validators.web;
validators.ops = validators.web;

export const APPS = Object.keys(validators);

/** Validates one app's env record. Returns a list of problems (empty = OK), never values. */
export function validateApp(app, env) {
  const fn = validators[app];
  if (!fn) throw new Error(`unknown app ${app}`);
  const problems = [];
  fn(env, problems);
  return problems;
}

/** Variable names documented in an .env.example text (commented-out entries count). */
export function documentedNames(exampleText) {
  return new Set([...exampleText.matchAll(/^\s*(?:#\s*)?([A-Z][A-Z0-9_]*)\s*=/gm)].map((m) => m[1]));
}

/** Shared secrets that differ between the api and voice files (names only). */
export function crossCheck(apiEnv, voiceEnv) {
  const problems = [];
  for (const name of SHARED_SECRETS) {
    if (present(apiEnv[name]) && present(voiceEnv[name]) && apiEnv[name] !== voiceEnv[name]) {
      problems.push(`${name}: differs between the api and voice files (must be the same value)`);
    }
  }
  return problems;
}
