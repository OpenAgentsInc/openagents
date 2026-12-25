# Deployment

Coalesce applications deploy as self-contained Node 22+ / container services paired with static Vite Plus (`vp`) assets and optional signed `PMU1` mobile/desktop OTA bundles.

## Production Build & Bundle Purity Gate

Run the production build and structural verification pipeline during CI/CD image creation:

```sh
pnpm install --frozen-lockfile
coalesce build
coalesce bridge:check
```

`coalesce build` compiles server TypeScript, runs Vite Plus (`vp build`) to emit hashed client JS/CSS/WOFF2 bundles (`PsionicSans-Variable.woff2` + `PsionicMono-Variable.woff2`) and the SSR asset manifest, and **verifies that `0` bytes of `@openagentsinc/coalesce/server`, `node:*`, SQL, or Redis modules appear in client chunks**.

## Pre-Traffic Migration & `coax compat` Sequence

Always execute forward-only migrations and `#persisted` compatibility checks **before** shifting load-balancer traffic to a new revision:

```sh
# 1. Verify persisted Coax binary/checkpoint structs remain rolling-upgrade compatible
./vendor/coax/coax/bin/coax compat runtime/local/coalesce/ota-surface.compat runtime/local/coalesce/ota-pmu1.coax

# 2. Apply forward-only SQL migrations under advisory writer lock
coalesce migrate --json
```

Because Coalesce migrations are strictly forward-only, older replicas continue serving clean requests while additive migrations complete.

## Production Environment Checklist

| Setting | Production Requirement |
| --- | --- |
| `APP_ENV=production` | Disables interactive debug stack frames; enforces HSTS and `Secure` cookies. |
| `APP_KEY` & `APP_PREVIOUS_KEYS` | Provision a high-entropy 32-byte `base64:...` key. When rotating keys, move the retiring key into `APP_PREVIOUS_KEYS` for one session TTL so active cookies and `signedUrl` tokens stay valid without logging users out. |
| `TRUSTED_HOSTS` | Explicit comma-separated production hostnames (for example `"app.example.com,api.example.com"`). |
| `TRUSTED_PROXIES` | Exact ingress load-balancer CIDRs so client IP rate limiting (`normalizeRateLimitIp`) cannot be spoofed. |
| `SERVER_BODY_TIMEOUT` | `60000` ms (`60` s) at ingress and app kernel. |
| `SERVER_SHUTDOWN_TIMEOUT` | `20000` ms (`20` s); set Kubernetes `terminationGracePeriodSeconds >= 25` so `SIGTERM` finishes draining fibers and queue steps before `SIGKILL`. |
| `OPENAGENTS_API_BASE` | `https://openagents.com/api/v1` (with `OPENAGENTS_API_KEY` stored in your secret manager, never committed). |

## Health Probes & Zero-Downtime Rollouts

Configure orchestrator liveness and readiness probes against `router.health("/up")`:
- Returns `200 OK` while healthy with zero session or database query overhead.
- Transitions immediately to `503 Service Unavailable` upon `SIGTERM` while `HttpKernel`, `Queue` workers, and `Workflow` steps drain within `SERVER_SHUTDOWN_TIMEOUT`.

## Signing & Publishing `PMU1` Mobile/Desktop OTA Bundles

For hybrid iOS/Android/Desktop shells, sign verified JS/CSS/WGSL asset bundles with your pinned Ed25519 release key:

```sh
coalesce ota:sign --bundle dist/client --channel prod --out dist/ota/pmu1-manifest.json --json
```

`ota-pmu1.coax` rejects any archive containing native executable magic (`Mach-O`, `ELF`, `DEX`, `.wasm`) at staging time and protects end-user devices with `PSB1` safe-boundary state continuation and automatic 2-strike (`30,000` ms) rollback.

See [Configuration](./configuration.md) for environment variable defaults and [Upgrade Guide](./upgrade.md) for rolling version upgrades.
