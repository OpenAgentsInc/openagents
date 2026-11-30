# OpenAgents Desktop (Cross-Platform Coax + `@effect/ui` + Neon)

Clean-slate cross-platform Desktop coding-agent foundation combining:
- **Shared Coax core & runtime (`apps/desktop/core.coax`, `apps/desktop/Bridge.h`, bundled `openagents/runtime/oa-worker.coax`):** compiled to native binaries running `google/gemini-4-neon` with full permissions (`bypass`), minimal basic toolset (`Read`, `Edit`, `Write`, `Bash`, `Glob`, `Grep` — zero legacy desktop RPCs, wallet, memory, subagents, web, or MCP), strict file-tool working-directory confinement, and OS workspace-write `Bash` sandboxing (macOS Seatbelt `sandbox-exec`, Linux `bwrap`).
- **Shared desktop state:** persisted atomically as `$XDG_CONFIG_HOME/openagents/desktop-state.json` (fallback `~/.config/openagents/desktop-state.json` on macOS/Linux, `%APPDATA%\openagents\desktop-state.json` on Windows) with schema `{"cwd": "...", "recentCwds": ["..."]}`. Resolution priority on launch is `--cwd`/`--folder` → `OA_DESKTOP_CWD` → saved `cwd` → first still-existing entry in `recentCwds` → user home directory; saves merge existing on-disk `recentCwds` across concurrent windows, and hosts inject `window.__oaBareInitialCwd` at `DOCUMENT_START` so the WebView restores immediately without startup races.
- **Native macOS host (`apps/desktop/macos/`):** AppKit `NSWindow` + `WKWebView` over custom `openagents://app/` scheme using `resources/OpenAgents.icns`.
- **Native Linux host (`apps/desktop/linux/`):** GTK 4 + WebKitGTK 6.0 over custom `openagents://app/` scheme using `resources/OpenAgents.png` and `GtkFileDialog`, with CoderOS / NixOS Wayland support.
- **Shared `@effect/ui` UI (`web/src/client/BareApp.ts`):** Institute Noir monochrome theme, bottom-anchored composer + selectable working directory picker, block-paced streaming Markdown, unified activity tree, and cross-platform native bridge (`window.webkit.messageHandlers.oaDesktop` on macOS/Linux, `window.chrome.webview` ready for Windows WebView2).

## Build & Run

```sh
coax/bin/coax test apps/desktop/core.coax
apps/desktop/build.sh --open
# Linux (CoderOS / desktop launcher install):
apps/desktop/build.sh --install --open
```
