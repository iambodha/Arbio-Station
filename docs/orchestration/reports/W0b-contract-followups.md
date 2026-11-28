# W0b - Contract follow-ups

Agent: Codex W0b. Worktree `D:\Arbio-Station\.wt\w0b-contracts`; branch `rb/w0b-contracts`.

## Implementation

- `packages/contracts/src/pagination.ts`: `Page<T>` and `pageOf()` now return `{ data, meta: { nextCursor, limit, hasMore } }`; exported and registered `PageMetaSchema` / `PageMeta`. Limits remain 1-200, default query limit 50. `meta.limit` is the effective requested size; `meta.hasMore` describes whether `meta.nextCursor` exists.
- `packages/contracts/src/api/pages.ts`: all registered list components consume the common envelope. `src/projections/staff.ts`: workspace timeline/evidence previews now also use `pageOf()` (migrate `items` to `data`). The single-resource CaseWorkspace stays a bare object. TurnAck's top-level `nextCursor` is a stream acknowledgement cursor, not list pagination, and stays as is.
- `packages/contracts/src/event-envelope.ts` (new): public producer helpers `eventMetadata(type)` and `eventEnvelope(id, type)` derive resource/action from the dotted type and eventId from id. Shared schema fields and predicates enforce these aliases.
- `packages/contracts/src/events.ts`: all 53 domain variants retain existing fields/data/type/schemaVersion and add required `eventId`, `resource`, `action` envelope fields. Individual schemas and the union reject inconsistent aliases.
- `packages/contracts/src/api/streams.ts`: conversation, agent and guest frame variants, DomainEventFrame, and ChangeNoticeFrame expose aliases. SSE eventId aliases its cursor id; nested domain eventId still aliases the nested event id. Domain frame type must match its nested event. Firehose keeps type `change`, derives resource/action from data.eventType, and adds them to its data payload too. Existing data.eventId remains the domain event id.
- `src/index.ts` exports the helpers; `src/api/conventions.ts` and `src/api/openapi.ts` document envelopes/cursors. `docs/api/openapi.yaml` regenerated from the unchanged generator implementation. No route changes or API source/test edits were needed.
- `docs/adr/0005-api-conventions.md`: appended **Amended (2026-11-28, W0b)** section superseding the old pagination convention, citing S6 sections 2.2/3.5, documenting bare single resources and the event mapping/migration.

## Voice package collision

There is no `apps/voice/packages/contracts/package.json` on this base. This is an alias-only package, not a second pnpm workspace importer. Renamed its effective package identity to `@arbio-station/voice-contracts` without inventing a new manifest/workspace.

- 124 imports in 120 source files under `apps/voice/**` and `apps/web/**` now use `@arbio-station/voice-contracts`; source edits are strictly import-specifier replacements.
- Voice alias configs: `apps/voice/tsconfig.json`, `apps/voice/vitest.config.ts`, `apps/voice/apps/web/vite.config.ts`.
- Web aliases: `apps/web/tsconfig.json`, `apps/web/vite.config.ts`, `apps/web/vitest.config.ts` map canonical `@arbio-station/contracts` to `../../packages/contracts/src/index.ts` and voice-contracts to `../voice/packages/contracts/src/index.ts`.
- The Vitest aliases also needed the rename to keep existing tests resolving the same intended package. Relative imports within voice still resolve its own folder and remain unchanged. Historical graphify artifacts were left intact.
- Audit script compared every changed source file against HEAD plus the exact import rename: **120 files passed**. Regex/rg audit of source imports: **124 new-name imports, zero old-name imports in voice/web source**; canonical name remains only in the three intentional web alias entries (plus a pre-existing descriptive comment).

## Validation

Runtime: Node `v22.23.2` (supported by root >=22.7; contracts still warns about target 24.x), pnpm `10.30.3`. Corepack cache/shims live in TEMP, no tooling/config changes committed.

- `pnpm install`: exit 0, 331 packages installed, lockfile unchanged. Root prepare succeeded. Existing ignored protobufjs build-script warning remains.
- `pnpm --filter @arbio-station/contracts check`: exit 0; both TypeScript configs and Biome pass; **5 files / 52 tests passed**. New `test/envelopes.test.ts` covers terminal/continuing/empty pagination, required metadata/limit bounds, workspace previews, all domain/typed stream variants, frame vs nested event ids, invalid aliases, firehose mapping. Existing event/shape fixtures now use eventEnvelope().
- Standard `pnpm --filter @arbio-station/contracts gen:openapi` could not launch tsx: Windows `os.userInfo()` fails with `uv_os_get_passwd returned ENOMEM`. Confirmed independently via Node. Generated the spec by bundling the SAME generator temporarily using existing esbuild, running it, then removing the bundle:
  ```powershell
  apps/voice/node_modules/.bin/esbuild.cmd packages/contracts/scripts/gen-openapi.ts --bundle --platform=node --format=esm --packages=external --outfile=packages/contracts/scripts/.gen-openapi.mjs
  node packages/contracts/scripts/.gen-openapi.mjs
  Remove-Item -LiteralPath packages/contracts/scripts/.gen-openapi.mjs
  ```
  The existing exact spec-vs-Zod regeneration test passes. No dependency, script, loader or runtime patch was made.
- `git diff --check`: exit 0. No changes under `apps/api/**`; no lockfile changes.
- `pnpm verify`: **exit 0**. Script syntax checks, all six package builds, all six typechecks, and configured lint checks passed. Existing bundle-size / lucide module-directive warnings remain; voice/web still have no configured linter. All tests passed:

  | Package | Test files | Tests |
  | --- | ---: | ---: |
  | tickets | 37 | 265 |
  | api-client | 1 | 5 |
  | contracts | 5 | 52 |
  | web | 22 | 125 |
  | voice | 47 | 453 |
  | API | 22 | 158 |
  | **Total** | **134** | **1,058** |

  API suite duration: 154.84 s; all existing v1 route-registration tests passed without modification.
- Complete command output is retained locally in `%TEMP%/arbio-w0b-verify.log` and `%TEMP%/arbio-w0b-contract-check.log`.

**Outcome:** all requested implementation and validation work is complete. Commit creation remains blocked by Git metadata permissions below.

## Commit blocker / Requests

Staging the proposed first commit failed before any hook ran:

```text
git add packages/contracts docs/api/openapi.yaml docs/adr/0005-api-conventions.md
fatal: Unable to create 'D:/Arbio-Station/integration/.git/worktrees/w0b-contracts/index.lock': Permission denied
```

No commits created; no push or branch changes. Changes remain intact and unstaged. Manager must stage/commit with authorized access to the worktree Git metadata. Suggested split:

1. `feat(contracts): align pagination and event envelopes with Arbio` - packages/contracts, generated spec, ADR amendment.
2. `fix(voice): separate voice and canonical contract aliases` - voice/web import specifiers and six alias configs.

End each commit message with `Co-Authored-By: Codex W0b (via Arbio orchestrator)`.

Other owners must migrate consumers to `page.meta.nextCursor` and workspace preview `.data`, and populate new required event fields (use eventEnvelope). This branch does not implement API services/routes. The local tsx account-query failure is an environment/tooling issue; the generator source is unchanged.
