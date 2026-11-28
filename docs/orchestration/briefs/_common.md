# Common context for every Arbio Station agent

You are one of several AI coding agents working in parallel on **Arbio Station**, managed by an
integration manager (Claude). Repo: `iambodha/Arbio-Station` (pnpm monorepo, TypeScript, Node 24 target,
Node 22 installed locally). You are working in your OWN git worktree; other agents work in other worktrees.

## The product direction (read this)
Arbio Station is being rebuilt from "an AI ticketing platform" into an **AI-native hospitality operations
workspace**. The full blueprint is at `D:\Arbio-Station\orchestration\blueprint.md` (read the sections
relevant to your task; checklist IDs like A-001, V-002 come from it).

Four layers:
- **Experience layer**: voice, guest portal, employee operations table, employee 3-panel case workspace.
  Voice is ONLY communication/interface — it must not plan, own tickets, or learn context.
- **Intelligence layer**: context engine (retrieval + provenance), history/memory engine, ONE central
  planner (used by voice, web, background jobs and staff copilot alike), evaluation.
- **Operations layer**: case/problem/incident state machine, policy & permission engine, approvals,
  durable job/scheduler, typed tool registry, external adapters (simulation | sandbox | live).
- **Evidence layer**: PostgreSQL operational state, historical conversations/repairs/resolutions,
  policies, source provenance, immutable event/audit history.

## Rules
- Stay inside your worktree. Do not touch other folders under `D:\Arbio-Station` unless your brief says so.
- Do NOT push to GitHub and do NOT change branches other than your own. The manager integrates.
- Commit your work on your own branch in small, meaningful commits (unless the brief says read-only).
  End commit messages with: `Co-Authored-By: <your agent name> (via Arbio orchestrator)`
- Never print or commit secrets. Never fake success: if something can't be done, say so in the report.
- If a `graphify-out/graph.json` exists, you may use `graphify explain "X"` / `graphify path "A" "B"` to navigate.
- Finish by writing your report to the exact path in your brief. The report is what the manager reads —
  make it specific: file paths, function names, what works, what's broken, evidence (command output).
