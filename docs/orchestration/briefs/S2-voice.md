# Brief S2 — Survey: voice stack across branches — READ-ONLY

Worktree: `D:\Arbio-Station\.wt\survey-voice` (detached at origin/integration c3401bf). Do not commit.
Graphify graphs exist in `D:\Arbio-Station\voice\graphify-out` and `D:\Arbio-Station\voice-v2t\graphify-out`
(read-only; use `graphify explain/path --graph <that>/graph.json`).

Some git output is precomputed in `D:\Arbio-Station\orchestration\reports\inputs\`:
`voice-v2t-unique.diff` (feat/voice-to-ticket changes since its merge-base with integration — note v2t keeps
voice at the repo root while integration has it under `apps/voice/`), `voice-v2t-unique.stat.txt`,
`voice-v2t-unmerged-commits.txt`, `integration-voice-commits.stat.txt` (bcf9851/1e66648 in integration),
`voice-branch-files.txt` + `voice-branch-log.txt` (origin/voice). The `origin/voice` branch is checked out
read-only at `D:\Arbio-Station\voice`, and feat/voice-to-ticket at `D:\Arbio-Station\voice-v2t`.

## Goal
Understand everything the voice work has built across branches, and draw the line between what is
pure communication/interface (keep in voice) and what is thinking/planning/context/ticket ownership
(must move to the central intelligence + operations layers).

## Investigate
1. `apps/voice` in integration: server (`apps/voice/apps/server`), packages (`core`, `v2t-tickets`, etc.),
   Gemini Live transport, Gradium/TTS, triage/extraction, local ticket store, `arbio/bridge.ts`
   (central forwarding), kb-loop, concierge/Tavily search, session tokens, reservation linking.
2. Branch differences: `origin/voice` (original Bipo stack) and `origin/feat/voice-to-ticket`.
   feat/voice-to-ticket has 2 commits NOT in integration: f146619 (concierge Tavily search, companion cards,
   stay actions) and 1ef290b (dropped-turn fixes: START_SENSITIVITY_HIGH, mid-speech guidance deferral,
   Gradium dead-air rescue). Note integration has bcf9851/1e66648 with the same titles — determine whether
   they are duplicates (rebased) or contain different code. `git diff origin/integration origin/feat/voice-to-ticket -- apps/voice`.
3. Find every place voice: creates/dedupes tickets locally, classifies with regex, holds memory/learning,
   reports "submitted" even when the central forward failed (blueprint V-001, V-002, V-009).

## Report → `D:\Arbio-Station\orchestration\reports\S2-voice.md`
Sections: Inventory with paths · Call flow (audio in → transcript → ... → central API) · KEEP in voice
(transport, barge-in, TTS, session) vs MOVE to central (list each module/function and its destination
layer) · Defects with file:line mapped to V-* IDs · Branch diff verdict for the 2 unmerged commits ·
The minimal contract voice needs from the central API (endpoints, payloads, streaming status back).
