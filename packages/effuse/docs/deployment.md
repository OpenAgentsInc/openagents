# Deployment

Effuse applications deploy as self-contained Node 24+ / container services paired with optional hashed Vite static client assets.

## Production Verification & Build Pipeline

Run strict typechecking, test verification, and client/server subpath checks during CI/CD image creation:

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm test
```

Ensure browser entrypoints import only `@openagentsinc/effuse` and `@openagentsinc/effuse/page`, keeping **`0` bytes** of `@openagentsinc/effuse/server`, `node:*`, SQL, or Redis modules out of client bundles.

## Pre-Traffic Forward-Only Migration Sequence

Always execute forward-only SQL migrations **before** shifting load-balancer traffic to a new revision:

```sh
# Preview planned migrations
effuse migrate --pretend --json

# Apply forward-only SQL migrations under advisory writer lock
effuse migrate --json
```

Because Effuse migrations are strictly forward-only, existing replicas continue serving clean requests while additive schema changes complete.

## Production Environment Checklist

| Setting | Production Requirement |
| --- | --- |
| `APP_ENV=production` | Disables interactive debug stack frames; enforces HSTS and `Secure` cookies. |
| `DATABASE_URL` + `requirePersistentDbInProduction: true` | Set `requirePersistentDbInProduction: true` in `EffuseApp.define(...)` so staging/production boot fails closed (`EffuseBootValidationError`) if `db.writeUrl` / `DATABASE_URL` is missing or points to ephemeral `:memory:` / `sqlite::memory:`. |
| `APP_KEY` & `APP_PREVIOUS_KEYS` | Provision a high-entropy 32-byte `base64:...` key. When rotating keys, move the retiring key into `APP_PREVIOUS_KEYS` for one session TTL so active cookies and `signedUrl` tokens stay valid without logging users out. |
| `TRUSTED_HOSTS` | Explicit comma-separated production hostnames (for example `"app.example.com,api.example.com"`). |
| `TRUSTED_PROXIES` | Exact ingress load-balancer CIDRs so client IP rate limiting (`normalizeRateLimitIp`) cannot be spoofed. |
| `SERVER_BODY_TIMEOUT` | `60000` ms (`60` s) at ingress and app kernel. |
| `SERVER_SHUTDOWN_TIMEOUT` | `20000` ms (`20` s); set container `terminationGracePeriodSeconds >= 25` so `SIGTERM` finishes draining HTTP fibers, `afterResponse` callbacks, and queue/workflow steps before `SIGKILL`. |
| `OPENAGENTS_API_BASE` | `https://openagents.com/api/v1` when cloud AI inference is enabled (store `OPENAGENTS_API_KEY` in your secret manager, never committed). |

## Health Probes & Zero-Downtime Rollouts

Configure orchestrator liveness and readiness probes against `router.health("/up")`:
- Returns `200 OK` while healthy with zero session or database query overhead.
- Transitions immediately to `503 Service Unavailable` upon `SIGTERM` while `HttpKernel`, `Queue` workers, and `Workflow` steps drain within `SERVER_SHUTDOWN_TIMEOUT`.

```ts
import { Effect } from "effect"
import { app } from "./bootstrap/app.js"

const startServer = Effect.gen(function* () {
  const server = yield* app.listen({
    host: "0.0.0.0",
    port: Number(process.env["PORT"] ?? "3000"),
    installSignalHandlers: true
  })
  yield* Effect.logInfo(`Effuse production server ready at ${server.url}`)
})

void Effect.runPromise(startServer)
```

See [Configuration](./configuration.md) for environment variable defaults and [Upgrade Guide](./upgrade.md) for rolling version upgrades.
