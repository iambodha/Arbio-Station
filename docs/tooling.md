# Local development and verification

Use Node 24 (the version pinned in `.nvmrc`) and pnpm 10.30.3. Node >=22.7 is also
supported locally; the Windows verification was run with Node 22.23.2.

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm verify
```

`verify` first runs `verify:scripts` to syntax-check the dev, environment checker
and local e2e scripts, then runs every workspace package's build, typecheck, lint
and test scripts in dependency order, including the web production build. New workspace packages such
as `@arbio-station/contracts` are included automatically. Each package should
provide these four scripts. Voice and web currently have placeholder lint scripts;
their TypeScript checks and tests run, but they do not yet have lint rules.
Browser e2e and billable provider smoke tests are separate, opt-in commands.

Copy `apps/api/.env.example` to `apps/api/.env` and generate three separate secrets
of at least 32 bytes for authentication, guest tokens and signed intake. Copy
`apps/voice/.env.example` to `apps/voice/.env.local` for voice provider settings.
Optional public web settings go in `apps/web/.env.local`. The root `.env.example`
is the complete variable inventory, not a shared config file: the API defaults to
port 8787 and voice to 3001. Keep credentials out of `VITE_` variables, which are
embedded in browser bundles. Production secrets belong in deployment secret storage.

```sh
pnpm check:env apps/api/.env --app api
pnpm check:env apps/voice/.env.local --app voice
pnpm check:env apps/web/.env.local --app web
pnpm dev
```

`check:env` rejects undocumented variable names and runs the selected app's
configuration validation without logging values. Voice validation covers documented
key names and server/provider configuration; it does not validate the API intake
integration or MCP role settings. It validates the file alone,
without inheriting shell credentials. Blank optional entries can differ from
absent entries: omit optional values when unused. Provider credentials may be
absent in local voice simulation; this check does not verify provider access or
implement a production runtime-mode policy.

`dev` starts API, web and voice server together with prefixed output; Ctrl+C stops
their process trees, forcing termination after a five-second grace period if
needed. API and voice load their own env files. The integrated web UI
is on port 5174; the separate voice console remains available via `pnpm --filter
@arbio-station/voice dev:web` on port 5173.

`pnpm e2e:local` starts an isolated demo API, runs the HTTP workflow checks, and
removes its temporary credential file after stopping the API. No provider smoke
tests are enabled by `verify` or CI. CI runs install and verify on Node 24 for
pushes and pull requests targeting `main` and `rebuild`.
