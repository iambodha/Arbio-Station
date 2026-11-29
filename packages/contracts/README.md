# Shared API contracts

`@arbio-station/contracts` defines the canonical `/v1` language shared by the API, guest portal, staff workspace and voice transport. It is browser-safe: schemas depend on Zod, without Node imports.

The package covers stays, conversations, cases, evidence, actions, actors and scopes; case/action state machines; event envelopes and stream payloads; guest/staff projections; tool definitions; and the HTTP operation catalogue. These contracts let separate entry points participate in one operational workflow without inventing their own case model.

## Develop and verify

Run from the repository root:

```bash
corepack pnpm --filter @arbio-station/contracts check
corepack pnpm --filter @arbio-station/contracts gen:openapi
```

The generator writes [the OpenAPI reference](../../docs/api/openapi.yaml). Change the source schemas and operations before regenerating; do not hand-edit the generated YAML. The type check includes a browser configuration to protect the package's import boundary.

A declared operation describes a contract, not a promise that every handler is complete. Consult the [API README](../../apps/api/README.md) for implemented routes, explicit `501` surfaces, authentication and simulation boundaries.

[Project overview](../../README.md) · [Domain rules](../tickets/README.md)
