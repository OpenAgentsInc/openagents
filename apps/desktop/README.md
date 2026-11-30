# OpenAgents Desktop (Cross-Platform Coax + `@effect/ui` + WorkOS + Convex)

Clean-slate cross-platform Desktop coding-agent foundation combining:
- **Shared Coax core & runtime (`apps/desktop/core.coax`, `apps/desktop/Bridge.h`, bundled `openagents/runtime/oa-worker.coax`):** compiled to native binaries running `google/gemini-4-neon` with full permissions (`bypass`), minimal basic toolset (`Read`, `Edit`, `Write`, `Bash`, `Glob`, `Grep`), strict file-tool working-directory confinement, OS workspace-write `Bash` sandboxing (macOS Seatbelt `sandbox-exec`, Linux `bwrap`), and `OA_AGENT_REQUIRE_AUTH=1` server-verified account gating (refuses inference without a valid WorkOS account session).
- **WorkOS Auth & Convex Account Persistence:** forces WorkOS login/sign-up (Google OAuth, Apple OAuth, or 6-digit Magic Auth email code) before any chat or inference runs, stores `0600` session tokens in `~/.config/openagents/desktop-auth.json` beside `~/.config/openagents/desktop-state.json`, mints short-lived RS256 Sync JWTs via `POST /api/auth/sync-token`, and saves/hydrates conversations & turns to the user's account in Convex (`sync:applySync`, `conversations:list`, `events:listEvents`).
- **Native macOS host (`apps/desktop/macos/`):** AppKit `NSWindow` + `WKWebView` + `ASWebAuthenticationSession` over custom `openagents://app/` scheme.
- **Native Linux host (`apps/desktop/linux/`):** GTK 4 + WebKitGTK 6.0 + `libsoup-3.0` + `openagents://auth/callback` scheme handler with CoderOS / NixOS Wayland support.
- **Shared `@effect/ui` UI (`web/src/client/BareApp.ts`, `web/src/client/services/BareConvexSync.ts`):** canonical WorkOS Login Gate, Institute Noir monochrome chat, bottom-anchored composer + working directory picker, block-paced streaming Markdown, unified activity tree, and cross-platform native bridge (`window.webkit.messageHandlers.oaDesktop` on macOS/Linux, `window.chrome.webview` ready for Windows WebView2).

## Build & Run

```sh
coax/bin/coax test apps/desktop/core.coax
apps/desktop/build.sh --open
# Linux (CoderOS / desktop launcher + openagents:// URI handler install):
apps/desktop/build.sh --install --open
# Windows, cross-built with zig from Linux / WSL / macOS (pinned WebView2 SDK is fetched once):
apps/desktop/windows/build.sh --out /mnt/c/Users/$USER/OpenAgents --open   # from WSL
```
