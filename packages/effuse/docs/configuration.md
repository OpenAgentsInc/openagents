# Configuration & Environment

Effuse replaces scattered `process.env` string lookups with upfront schema-validated configuration injected through Effect `Layer`s at boot (`EffuseApp.define`). Every environment variable is parsed, range-checked, and normalized before the HTTP server binds a port.

## `EffuseAppOptions` Reference

```ts
import type { Layer } from "effect"
import type {
  EffuseAppChannelSurface,
  EffuseAppConfig,
  EffuseAppDbOptions,
  EffuseRouter,
  MiddlewareConfig
} from "@openagentsinc/effuse/server"

export interface EffuseAppDefinitionShape {
  readonly name?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly config?: EffuseAppConfig | undefined
  readonly routes?: ((router: EffuseRouter) => void) | undefined
  readonly channels?: ((channels: EffuseAppChannelSurface) => void) | undefined
  readonly middleware?: MiddlewareConfig | undefined
  readonly db?: EffuseAppDbOptions | undefined
  readonly migrations?: ReadonlyArray<{ readonly id?: string | undefined }> | undefined
  readonly jobs?: ReadonlyArray<{ readonly name: string }> | undefined
  readonly workflows?: ReadonlyArray<{ readonly name: string }> | undefined
  readonly layer?: Layer.Layer<never, never, never> | undefined
  readonly shutdownTimeoutMs?: number | undefined
}
```

## Canonical Environment Variables

| Variable | Default | Required | Purpose & Invariants |
| --- | --- | --- | --- |
| `APP_NAME` | `"effuse-app"` | No | Application identifier emitted in `program` telemetry fields. |
| `APP_ENV` | `"development"` | No | `"development" \| "testing" \| "staging" \| "production"`. Controls debug error rendering and HSTS. |
| `APP_KEY` | — | **Yes** (`production`) | `base64:` or `hex:` 32-byte key driving AES-256-GCM cookies, session MACs, `signedUrl`, and workflow tokens. Supports comma-separated `APP_PREVIOUS_KEYS` for zero-downtime key rotation. |
| `APP_URL` | `"http://localhost:3000"` | Yes | Canonical external origin used for `signedUrl` generation and asset links. |
| `PORT` | `3000` | No | TCP listen port (`1`–`65535`). |
| `TRUSTED_PROXIES` | `""` (none) | No | Comma-separated CIDR list (e.g. `"10.0.0.0/8,fd00::/8"`) or `"*"` behind an isolated VPC load balancer. Untrusted `X-Forwarded-*` headers are ignored. |
| `TRUSTED_HOSTS` | Derived from `APP_URL` | Yes (`production`) | Comma-separated host patterns enforced by `TrustHosts` middleware to prevent Host-header poisoning. |
| `SERVER_BODY_TIMEOUT` | `60000` (`60` s) | No | Maximum milliseconds allowed to receive a complete request body before aborting stalled streams with `408 Request Timeout`. |
| `SERVER_SHUTDOWN_TIMEOUT` | `20000` (`20` s) | No | Maximum milliseconds to drain in-flight HTTP fibers, queue jobs, and workflow steps on `SIGTERM`. |
| `DATABASE_URL` | `"sqlite://database/database.sqlite"` | No | Primary writer DSN (`sqlite://`, `postgres://`, or `mysql://`). Optional `DATABASE_READ_URLS` configures read replicas. |
| `REDIS_URL` | — | When `redis` enabled | Connection URI for Redis queues, rate limits, cache, and distributed locks. |
| `OPENAGENTS_API_BASE` | `"https://openagents.com/api/v1"` | No | Default OpenAgents Cloud `/api/v1` inference gateway when using cloud AI models. |
| `OPENAGENTS_API_KEY` | — | When cloud AI enabled | Bearer credential for `https://openagents.com/api/v1`. Never log or expose to client bundles. |

## Typed Custom Application Config with `Effect.Config`

Define domain-specific settings with Effect `Config` rather than reading `process.env` inside handlers. Pass an explicit `env` map in tests so parallel Vitest workers never contend on process globals:

```ts
import { Config, ConfigProvider, Effect, Layer } from "effect"
import { EffuseApp } from "@openagentsinc/effuse/server"

export interface BillingSettings {
  readonly minTopUpUsdCents: number
  readonly webhookToleranceSec: number
}

export const BillingSettingsConfig: Config.Config<BillingSettings> = Config.all({
  minTopUpUsdCents: Config.int("BILLING_MIN_TOPUP_USD_CENTS").pipe(
    Config.withDefault(1_000) // $10.00 USD
  ),
  webhookToleranceSec: Config.int("BILLING_WEBHOOK_TOLERANCE_SEC").pipe(
    Config.withDefault(300)
  )
})

export const makeTestApp = () =>
  EffuseApp.define({
    name: "billing-test",
    env: {
      APP_ENV: "testing",
      APP_KEY: "base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      APP_URL: "http://localhost:3000",
      TRUSTED_HOSTS: "localhost",
      SERVER_BODY_TIMEOUT: "60000",
      SERVER_SHUTDOWN_TIMEOUT: "20000"
    }
  })

export const loadBillingSettings = (env: Record<string, string>) =>
  BillingSettingsConfig.pipe(
    Effect.provide(Layer.succeed(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(env)))
  )
```

## Aggregated Boot Validation (`EffuseBootValidationError`)

If multiple configuration invariants fail—for example, a malformed `APP_KEY`, an invalid CIDR in `TRUSTED_PROXIES`, and an unknown middleware alias—`EffuseApp` reports every failure together in `EffuseBootValidationError.issues` (`{ path, code, message }[]`) and refuses to bind ports until resolved.

See [Request & App Lifecycle](./lifecycle.md) for boot sequencing and [Deployment](./deployment.md) for production key rotation and proxy setup.
