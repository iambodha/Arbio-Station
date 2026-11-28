# Orchestration context

This folder mirrors the integration manager's working files so every teammate can see what the AI agents are doing.

- `AGENTS_LOG.md` â€” chronological history: which agent did what, results, decisions (start here).
- `ARCHITECTURE_PLAN.md` â€” target four-layer architecture, branch strategy (`main` is canonical), merge gate.
- `briefs/` â€” the exact task given to each agent. `reports/` â€” each agent's report (surveys S1â€“S7, workstreams W*,
  reviews R-*, Aikido gates Q-*).

Merge gate for every branch into `main`: cross-vendor code review + Aikido diff scan (no NEW finding scored >= 70).
