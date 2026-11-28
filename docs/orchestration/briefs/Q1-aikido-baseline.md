# Brief Q1 — Aikido baseline security scan — READ-ONLY

Worktree: `D:\Arbio-Station\.wt\survey-core` (detached at origin/integration c3401bf). Do not edit source, do not commit.

## Goal
Produce the BEFORE security baseline of the current code with the **Aikido MCP server** (configured in your Codex
MCP servers as `aikido`: Aikido Code + Secrets scan).

Note from the manager: a previous attempt was blocked by approval policy; this run pre-approves
`aikido_scan_paths`, `aikido_oss_dependency_scan`, `aikido_full_scan`, `aikido_issues_list`. Workspace listing requires a
paid plan (known) — record any other "paid subscription" errors you hit. Also run `aikido_oss_dependency_scan` on the
root `package.json` + `pnpm-lock.yaml` (dependency CVEs).

## Do
1. List the Aikido MCP tools available to you and call the scan tool(s) on this repository's source
   (`apps/`, `packages/`, `scripts/`; skip `node_modules`, `graphify-out`, lockfiles, binary/PDF, `arbio_data` JSON is synthetic
   but DO note if it contains access codes/passwords as secrets findings). If the tool scans per file or per snippet,
   batch over the source files sensibly (prioritise `apps/api/src`, `apps/voice/apps/server/src`, `apps/voice/packages`,
   `apps/web/src`, `packages/*/src`).
2. If the first call returns **sign-in links instead of results**, STOP scanning and put the links (as given) at the top
   of your report under "ACTION NEEDED: Aikido sign-in" — do not try to authenticate yourself.
3. Never print secret values in the report — reference file:line and the secret type only.

## Report → `D:\Arbio-Station\orchestration\reports\Q1-aikido-baseline.md`
Tools used · coverage (files scanned) · findings table (severity | rule | file:line | short description | blueprint ID if
relevant, e.g. SEC-003/SEC-005/G-004) · counts by severity · top 10 to fix in the rebuild · anything Aikido could not do
(e.g. features that require a paid plan / dashboard-only).
