# OpenAgents `@effect/ui` Frontend, Protocol SDKs & Control Plane (`web/`)

Bounded TypeScript / Effect v4 / `@effect/ui` / Confect workspace inside `OpenAgentsInc/openagents` (Apache 2.0).

> **v1 Focus:** OpenAgents v1 rolls out piecemeal starting with **OpenAgents Desktop** (`apps/openagents-desktop/`) focused on the **coding agent** — combining this `@effect/ui` frontend (`pnpm --dir web build:desktop` → `Contents/Resources/WebUI/`) with compiled **Coax** runtimes (`oa-worker`, `openagents/core/`, `openagents/daemon/host.coax`, `gitguard`, Psionic Metal).

This workspace builds:
1. **OpenAgents Desktop WKWebView Bundle (v1 Primary Target)** (`pnpm build:desktop` -> consumed directly by `apps/openagents-desktop/build.sh`)
2. **OpenAgents Web & Self-Hostable Control Plane** (`pnpm dev`, `pnpm build` -> also consumed by thin hosted shell `OpenAgentsInc/openagents.com`)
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
