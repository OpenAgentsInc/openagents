# OpenAgents `@effect/ui` Web App & Control Plane (`apps/web/`)

Part of the unified root Apache-2.0 TypeScript / Effect v4 / `@effect/ui` / Confect pnpm workspace in `OpenAgentsInc/openagents` (`@openagentsinc/web`).

> **Unified Product UI (`#14260`, `#14277`):** `apps/web/` and `packages/@openagentsinc/*` form the sole canonical frontend and component library for **OpenAgents Desktop** (`apps/desktop/`), **OpenAgents Web** (`apps/web/`), **OpenAgents iOS** (`apps/ios/`), and **OpenAgents Android** (`apps/android/`). Coax UI is scoped strictly to the Game Engine (`metaverse/{engine,worlds,everglade,gamebuilder,rules,web,assets}/`).

This package builds:
1. **OpenAgents Desktop Renderer** (consumed directly by `apps/desktop/` Electron via `apps/web/src/client/entry.bare.ts` + `apps/web/src/styles.bare.css` alongside `@openagentsinc/agent`, `@openagentsinc/ui`, `@openagentsinc/shared`, and `@openagentsinc/voice`)
2. **OpenAgents Web & Self-Hostable Control Plane** (`pnpm --dir apps/web dev`, `pnpm build:web` -> also consumed by thin hosted shell `OpenAgentsInc/openagents.com`)
3. **OpenAgents Mobile WKWebView Bundle** (`pnpm build:mobile` -> consumed directly by `apps/ios/generate.sh`, zero `.wasm`)
4. **Effect MCP 2026 Server, Confect/Convex Schema & Open Sandbox Runtime** (`src/mcp/`, `confect/`, `src/sandbox/`, `Dockerfile.sandbox`)

Shared packages live at the repo root under `packages/` (`@openagentsinc/shared`, `@openagentsinc/ui`, `@openagentsinc/agent`, `@openagentsinc/voice`, `@openagentsinc/effect-acp`, `@openagentsinc/effect-3d`).

## Self-Host Quickstart (Zero Cloud Accounts Required)

```sh
pnpm install               # from repository root
pnpm --dir apps/web dev    # http://127.0.0.1:5173 (local sandbox/opencode + in-memory or self-hosted Convex)
```

## Verification Gates

```sh
pnpm check:packages && pnpm test:packages
pnpm --dir apps/web verify # check + check:ui + check:arch + check:public-boundary + check:native-bridges + test + build + build:mobile
pnpm --dir apps/web eval:ade
```
