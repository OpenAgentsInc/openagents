# Psionic Code Desktop (`@openagentsinc/psionic-desktop`)

Coalesce **Tier-3 Pure-GPU** native desktop application for **Psionic Code** on **macOS (Metal + CoreText + AppKit)** and **Linux (SDL3 Wayland/X11 + OpenGL 3.3 Core + FreeType2 + libcurl)** — zero Electron, zero `WKWebView`/`WebKitGTK`, zero `JavaScriptCore`, and zero DOM layout.

Every frame renders in **3 GPU draw calls** (3 Metal passes on macOS; 3 OpenGL 3.3 Core passes on Linux):
1. **Pass 1 (`cui3dBgVertex` / `cui3dBgFragment`):** Theme-responsive 3D perspective horizon grid, structural dot lattice, and electrochromic sweep (`Psionic` default, plus `Darklit` and `Arcade`), or the full-screen Zeratul Onboarding hero backdrop.
2. **Pass 2 (`cui3dSlabVertex` / `cui3dSlabFragment`):** Single instanced draw call rendering 45-degree chamfered 3D glass cards, recessed code/input wells, 3D bevel buttons with Coax damped springs, animated SDF `RingGlyph`s (`Active`, `Ready`, `Warn`, `Alert`), SDF `Copy -> Checkmark` morphs, analytic SDF action icons, Psionic Code brand emblem, onboarding checklist states, and a 16-bar `120 Hz` voice/telemetry spectrum ribbon.
3. **Pass 3 (`cui3dGlyphVertex` / `cui3dGlyphFragment`):** Single instanced draw call sampling a persistent `1024×1024` `R8` shelf-packed glyph atlas (CoreText on macOS, FreeType2 on Linux) rasterized from bundled `PsionicSans-Variable.ttf` and `PsionicMono-Variable.ttf`.

## Cross-Platform Law: Single-Source Coax & Effect First (NO Fat Swift or C++)

`apps/psionic-desktop` is a **cross-platform** Coalesce Tier-3 Pure-GPU application (`macOS`, `Linux`, and future `Windows`). **Do NOT write UI layout, popover/clip math, hit-testing, theme tokens, widget geometry, plugin registries, slash-command parsers, budget/profile/approval state machines, or daemon JSON business reducers in `macos/Sources/*.swift` or `linux/src/*.cpp`.**

- **Put ALL Pure-GPU UI geometry, popovers, widgets, tokens, hit-testing, FSMs, and multi-target shaders in single-source Coax (`runtime/local/ui/ui3d/*.coax` + `runtime/local/mobile/coalesce-ui3d-demo.coax`)** so macOS, Linux, Windows, iOS, and Android compile from ONE source with `#test` + `#authority` mutation checks.
- **Put ALL domain, daemon, plugin catalog, slash-command, auth, and budget logic in Effect `4.2.0` TypeScript (`packages/@openagentsinc/*` + `apps/psionic-code/`)**.
- **Keep `macos/Sources/*.swift` and `linux/src/*.cpp` strictly as thin OS hardware/windowing effects** (`NSWindow`/SDL3 window lifecycle, Metal/OpenGL swapchain + 3-pass draw-call submission of Coax instance buffers, CoreText/FreeType2 `R8` glyph atlas rasterization, native IME `InputAirlock`/clipboard/`A11yAirlock`, OS Keychain). Existing large Swift (`22.1k` LOC) and C++ (`7.3k` LOC) files are **legacy extraction debt — NEVER copy their pattern or add net-new feature logic to them**.

## `#authority` Coax C11 Kernel + Native Input

- **Coax C11 Kernel (`runtime/local/mobile/coalesce-ui3d-demo.coax`):** Compiled to C11 during `build.sh` on both macOS and Linux with compile-time `_Static_assert` ABI layout verification (`ThemeGpuGlobals == 192 B`, `Ui3dInstance == 96 B`, `GlyphQuadInstance == 64 B`, `GpuDrawSlabHeader == 64 B`), driving spring physics (`cui3d_spring_step`), token fade/lift (`cui3d_stream_token_alpha` / `cui3d_stream_token_lift_pt`), `O(log N)` Fenwick virtual-list prefix heights (`cui3d_zeratul_fenwick_prefix`), tail-follow FSM (`cui3d_scroll_follow_next`), and single-winner tool approval admission (`cui3d_admit_approval`).
- **Native Input & Accessibility:** Transparent frameless `NSTextField` `InputAirlock` + `NSAccessibilityElement` mirror on macOS; native SDL3 Wayland/X11 IME, clipboard, cursor, and HiDPI input on Linux.
- **Default Permission Mode:** Starts in `bypassPermissions` (`Allow all`) out of the box per OpenAgents governance.

## Commands

```sh
# Build native Pure-GPU app (macOS -> build/PsionicCodeDesktop.app, Linux -> build/linux/PsionicCodeDesktop)
pnpm --dir apps/psionic-desktop build

# Install desktop launcher & ~/.local/bin/psionic-desktop on Linux (Wayland/Hyprland/Omarchy)
bash apps/psionic-desktop/linux/install-linux.sh

# Launch interactive window
open apps/psionic-desktop/build/PsionicCodeDesktop.app           # macOS
./apps/psionic-desktop/build/linux/PsionicCodeDesktop           # Linux

# Feature-flag launch on a specific screen & mode (CLI args or PSIONIC_DESKTOP_SCREEN / PSIONIC_DESKTOP_MODE)
./apps/psionic-desktop/build/linux/PsionicCodeDesktop --screen onboarding --mode live
./apps/psionic-desktop/build/linux/PsionicCodeDesktop --screen chat --mode live
./apps/psionic-desktop/build/linux/PsionicCodeDesktop --screen workbench --mode demo

# Headless offscreen GPU render + synthetic interaction self-test (0 focus steal)
pnpm --dir apps/psionic-desktop self-test

# Live local Zeratul / CUDA end-to-end turn check
./apps/psionic-desktop/build/linux/PsionicCodeDesktop --live-zeratul-check --out-png ./build/live-zeratul.png

# Typecheck & run Vitest E2E verification suite
pnpm --dir apps/psionic-desktop check && pnpm --dir apps/psionic-desktop test
```
