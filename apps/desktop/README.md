# OpenAgents Desktop (v1 Bare Coax + `@effect/ui`)

Clean-slate v1 Desktop foundation combining:
- **Coax core (`apps/desktop/core.coax`):** compiled to C11 and statically linked into the native binary.
- **Thin macOS host (`apps/desktop/main.swift`):** frameless AppKit `NSWindow` + `WKWebView` over custom `openagents://app/` URL scheme (zero open localhost ports) using the OpenAgents desktop icon (`resources/OpenAgents.icns`).
- **Bare `@effect/ui` UI (`web/src/client/BareApp.ts`):** Institute Noir monochrome color scheme and a single input bar with a submit button.

## Build & Open

```sh
coax/bin/coax test apps/desktop/core.coax
apps/desktop/build.sh --open
```
