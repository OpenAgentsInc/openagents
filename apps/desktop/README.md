# OpenAgents Desktop (v1 Bare Coax + `@effect/ui` + Neon)

Clean-slate v1 Desktop coding-agent foundation combining:
- **Coax core & runtime (`apps/desktop/core.coax` + bundled `openagents/runtime/oa-worker.coax`):** compiled to native binaries running `google/gemini-4-neon` with full permissions (`bypass`) and the minimal basic toolset (`Read`, `Edit`, `Write`, `Bash`, `Glob`, `Grep` — zero legacy desktop RPCs, wallet, memory, subagents, web, or MCP).
- **Thin macOS host (`apps/desktop/main.swift`):** frameless AppKit `NSWindow` + `WKWebView` over custom `openagents://app/` URL scheme (zero open localhost ports) using `resources/OpenAgents.icns`.
- **Bare `@effect/ui` UI (`web/src/client/BareApp.ts`):** Institute Noir monochrome color scheme, single input bar + submit/stop button, streaming Markdown replies, collapsible thinking, and inline tool-call rows with expandable output.

## Build & Open

```sh
coax/bin/coax test apps/desktop/core.coax
apps/desktop/build.sh --open
```
