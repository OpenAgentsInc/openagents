# OpenAgents Web, Control Plane & Shared `@effect/ui` App (`web/`)

Bounded TypeScript / Effect v4 / `@effect/ui` / Confect workspace inside `OpenAgentsInc/openagents` (Apache 2.0).

This single workspace builds:
1. **OpenAgents Web & Self-Hostable Control Plane** (`pnpm dev`, `pnpm build`)
2. **OpenAgents Desktop WKWebView Bundle** (`pnpm build:desktop` -> consumed directly by `apps/openagents-desktop/build.sh`)
3. **OpenAgents iOS WKWebView Bundle** (`pnpm build:mobile` -> consumed directly by `apps/openagents-ios/generate.sh`)
4. **Standalone Protocol Packages** (`packages/effect-acp`, `src/mcp/`, `src/ui/`, `src/shared/`, `confect/`, `src/sandbox/`)

## Self-Host Quickstart (Zero Cloud Accounts Required)

```sh
cd web
pnpm install
pnpm dev              # http://127.0.0.1:5173 (local oa-worker + in-memory or self-hosted Convex)
```

## Verification Gates

```sh
pnpm --dir web verify       # check + check:ui + check:arch + check:public-boundary + test + build + build:desktop + build:mobile
pnpm --dir web eval:ade     # deterministic held-out 4-dimension ADE scorecard
```
