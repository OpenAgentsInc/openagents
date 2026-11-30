# OpenAgents Desktop (Electron + `@effect/ui` + OpenCode v2 Effect SDK + Neon + WorkOS + Convex)

Cross-platform Electron desktop coding agent modeled on OpenCode's Electron setup (`electron-vite`, `electron-builder`, `electron-updater`, window-first lazy boot, privileged custom `openagents://` protocol, and Electron security fuses), preserving OpenAgents' Institute Noir monochrome aesthetic (`#09090a`), logo/icon set, WorkOS authentication, and Convex live sync:

- **Unified Agent Backend (`@opencode/sdk/effect` + `@opencode/plugin/effect` in `web/src/opencode/`):** replaces `oa-worker` with OpenCode v2's Effect-native embedded engine (`OpenCode.layer`, durable SQLite event store via `node:sqlite`, `steer`/`queue` inbox, restart recovery, MCP, skills, subagents, worktrees, and OpenCode's native security/permission handling).
- **Gemini 4 Neon Provider Plugin (`openagents.provider.neon`):** routes default inference (`google/gemini-4-neon`) to OpenAgents Cloud `POST /api/v1/inference` with live WorkOS Bearer auth (strictly refusing unauthenticated inference).
- **Convex Sync & Conversation Mapping (`openagents.convex-sync` + `web/src/client/services/BareConvexSync.ts`):** preserves WorkOS login gate, Team/Project scoping, recent chats sidebar, image attachments, and cross-device conversation hydration across Desktop, Web, and iOS TestFlight.
- **Single Cross-Platform Electron Host (`apps/desktop/src/`):** replaces separate Swift (`macos/`), GTK4 C (`linux/`), and Win32 C (`windows/`) WebView hosts with one TypeScript Electron shell compiling `web/src/client/entry.bare.ts` + `web/src/styles.bare.css` directly into `out/renderer/`.
- **Multi-Channel Packaging (`electron-builder.config.ts`):** supports `dev` (`com.openagents.desktop.dev`), `beta` (`com.openagents.desktop.beta`), and `prod` (`com.openagents.desktop`) channels with macOS `.dmg`/`.zip` (`OpenAgents.icns`), Windows NSIS (`icon.ico` + `installer.nsh`), and Linux `AppImage`/`.deb`/`.rpm` (hicolor PNGs + AppStream metainfo).

## Build, Run & Package

```sh
# Development with Vite HMR:
pnpm --dir apps/desktop dev

# Typecheck & test:
pnpm --dir apps/desktop typecheck
pnpm --dir apps/desktop test

# Build & package unpacked app for current OS (+ launch):
apps/desktop/build.sh --open

# Package installers (DMG/ZIP on macOS, NSIS on Windows, AppImage/deb/rpm on Linux):
OA_CHANNEL=prod apps/desktop/build.sh --installer
```
