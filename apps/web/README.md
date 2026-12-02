# OpenAgents `@effect/ui` Frontend, Protocol SDKs & Control Plane (`web/`)

Bounded TypeScript / Effect v4 / `@effect/ui` / Confect workspace inside `OpenAgentsInc/openagents` (Apache 2.0).

> **Unified Product UI (`#14260`):** `web/` is the sole canonical frontend and component library for **OpenAgents Desktop** (`apps/desktop/`), **OpenAgents Web**, **OpenAgents iOS** (`apps/openagents-ios/`), and **OpenAgents Android** (`apps/openagents-android/`). Coax UI is scoped strictly to the Game Engine (`metaverse-engine/`, `metaverse/`, `everglade/`, `gamebuilder/`, `apps/metaverse-web/`).

This workspace builds:
1. **OpenAgents Desktop Renderer & Agent Backend** (consumed directly by `apps/desktop/` Electron via `web/src/client/entry.bare.ts` + `web/src/opencode/` `@opencode/sdk/effect`)
2. **OpenAgents Web & Self-Hostable Control Plane** (`pnpm dev`, `pnpm build` -> also consumed by thin hosted shell `OpenAgentsInc/openagents.com`)
3. **OpenAgents Mobile WKWebView Bundle** (`pnpm build:mobile` -> consumed directly by `apps/openagents-ios/generate.sh`, zero `.wasm`)
4. **Standalone Packages** (`packages/effect-acp`, `packages/effect-3d`, `src/mcp/`, `src/ui/`, `src/shared/`, `confect/`, `src/sandbox/`)

## Self-Host Quickstart (Zero Cloud Accounts Required)

```sh
cd web
pnpm install
pnpm dev              # http://127.0.0.1:5173 (local sandbox/opencode + in-memory or self-hosted Convex)
```

## Verification Gates

```sh
pnpm --dir web verify       # check + check:ui + check:arch + check:public-boundary + check:native-bridges + effect-acp + effect-3d + test + build + build:mobile
pnpm --dir web eval:ade     # deterministic held-out 4-dimension ADE scorecard
```
