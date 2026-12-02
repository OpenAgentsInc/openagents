---
trigger: glob
globs: "apps/desktop/**, apps/openagents-ios/**, apps/openagents-android/**, web/**"
description: OpenAgents Desktop (Electron + @effect/ui + @opencode/sdk/effect) build, verification, and mobile/web UI rules.
---

# OpenAgents Desktop, Mobile & Web UI Rules

- **One UI stack (`@effect/ui` in `web/`):** All OpenAgents Desktop, Web, iOS, and Android UI and components live in `web/` (`@effect/ui` + Effect v4). Do not add new frontend Coax UI outside the Game Engine (`metaverse-engine/`, `metaverse/`, `everglade/`, `gamebuilder/`, `apps/metaverse-web/`).
- **Canonical Desktop app is `apps/desktop/` (Electron):** Built with `electron-vite`, `electron-builder`, and `electron-updater`, rendering `web/src/client/entry.bare.ts` + `web/src/styles.bare.css` over the embedded `@opencode/sdk/effect` + `@opencode/plugin/effect` engine (`web/src/opencode/`), Gemini 4 Neon via `/api/v1/inference`, WorkOS auth, and Convex live sync. (Legacy `apps/openagents-desktop/`, `apps/openagents-macos/`, `components/`, and `apps/shared/` are retired.)
- **Canonical verification commands:**
  - Desktop: `pnpm --dir apps/desktop typecheck`, `pnpm --dir apps/desktop test`, and `apps/desktop/build.sh [--open|--installer]`.
  - Web & shared UI/packages: `pnpm --dir web verify` (covers typecheck, UI/arch/boundary/native-bridge checks, `effect-acp`, `effect-3d`, unit/play tests, web build, and mobile WebUI build).
  - iOS: `apps/openagents-ios/generate.sh`, `apps/openagents-ios/build.sh`, and `apps/openagents-ios/check.sh` (verifies zero `.wasm` / Metal / legacy symbols).
- **Mandatory live E2E verification before claiming done:**
  - UI/input/focus/layout changes: verify real clicks, keyboard navigation, and rendering in Electron / browser (not just unit tests or static PNGs).
  - Agent/streaming/auth/sync changes: verify real WorkOS session handling, live streaming turns, and Convex hydration with explicit hard timeouts.
  - Never run diagnostic `agy` / OAuth CLI commands without `SSH_CONNECTION=1`.
- **USD credits only in v1 UI & zero third-party branding leaks:** Show USD credits only (no Bitcoin/Lightning/sats/Wallet UI in OpenAgents v1.0 web/desktop/mobile UI) and never surface retired/third-party names or logos (`Zeron`, Anthropic logo next to Inkling).
- **For the step-by-step release/verify checklist**, load the `desktop-ship-verify` skill.
