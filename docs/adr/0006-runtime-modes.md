# ADR 0006: Runtime modes and adapter status

- Status: accepted (W0)
- Date: 2026-11-28
- Blueprint: R-006, R-007, I-011, I-012, E-009
- Contracts: `RuntimeMode`, `AdapterMode`, `AdapterHealth`, `AdapterStatus`, `ALLOWED_ADAPTER_MODES`, `SystemRuntime`

## Context

Mocks and live paths are mixed: the web silently falls back to mock services, voice falls back to a
scripted client, and "executed" actions had no adapter at all. A demo can present simulation as reality.

## Decision

- One deployment-wide **runtime mode**, fixed at startup from validated config:
  `simulation` (all adapters simulated), `sandbox` (provider sandboxes, simulators allowed and labelled),
  `live` (real providers only). `demo` (simulated clock + scripted situations) implies `simulation`.
- Every adapter has a **mode** (`simulated | sandbox | live`) and a **health** (`operational | degraded |
  unavailable | unconfigured`). `ALLOWED_ADAPTER_MODES` restricts modes per runtime mode; startup fails
  if a `live` runtime would need a simulator or lacks credentials (R-007).
- **No silent fallback.** A failing live adapter is reported `degraded`/`unavailable`; its actions end
  `execution_failed` or `execution_unknown`. Nothing is re-routed to a simulator.
- Every `ToolReceipt` records `adapterMode`; timelines, approval cards and guest views can always tell a
  simulated outcome from a real one.
- Visibility: `GET /v1/system/health` (public) returns `runtimeMode` and `demo`; `GET /v1/integrations`
  lists every adapter with its single UI badge `simulated | sandbox | live | degraded` (I-011). Web and
  voice show a persistent simulation banner whenever the mode is not `live`.
- Missing provider authorization (I-012) is reported as `unconfigured`, never faked.

## Consequences

- W3 builds the adapter registry in `apps/api/src/integrations` with a simulator per capability first.
- Web guest "mock when no token" and voice "scripted mock on failure" are replaced by an explicit
  simulation surface chosen before adapters are constructed (S3).
