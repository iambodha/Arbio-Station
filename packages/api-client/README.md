# Typed API clients

`@arbio-station/api-client` provides fetch clients for staff, guests and server-side intake callers, plus HTTP, HMAC and SSE helpers. Its existing ticket-facing types come from `@arbio-station/tickets`.

| Export | Purpose |
|---|---|
| `createStaffClient` | Staff session/authentication and supported operational requests |
| `createGuestClient` | Requests scoped by a guest bearer token |
| `createIntakeClient` | Signed server-to-server intake |
| HTTP and SSE helpers | Shared request handling and streaming utilities |

The package includes legacy ticket surfaces and is not a generated client for every central `/v1` operation. For new central integrations, use [the shared contracts](../contracts/README.md), [OpenAPI](../../docs/api/openapi.yaml) and the current [API documentation](../../apps/api/README.md). Check the actual exported method before choosing a route.

## Authentication boundary

Staff browsers use their authenticated session and required second factor. Guests use the stay-scoped token issued by an authorised staff member. Intake signing belongs on a trusted server or device gateway: never bundle an intake secret into guest JavaScript or expose it in a URL. The current API also enforces caller identity, scope and replay controls; a valid signature is not permission to execute arbitrary actions.

## Validate

```bash
corepack pnpm --filter @arbio-station/api-client check
```

[Project overview](../../README.md) · [Guest and staff application](../../apps/web/README.md)
