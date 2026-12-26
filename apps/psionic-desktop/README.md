# Psionic Code Desktop (`@openagentsinc/psionic-desktop`)

Coalesce **Tier-3 Pure-GPU** native macOS application for **Psionic Code** — zero Electron, zero `WKWebView`, zero `JavaScriptCore`, and zero DOM layout.

Every frame renders in **3 Metal draw calls** inside a single `MTLCommandBuffer`:
1. **Pass 1 (`cui3dBgVertex` / `cui3dBgFragment`):** Theme-responsive 3D perspective horizon grid, structural dot lattice, and electrochromic sweep (`Psionic` default, plus `Darklit` and `Arcade`).
2. **Pass 2 (`cui3dSlabVertex` / `cui3dSlabFragment`):** Single instanced draw call rendering 45-degree chamfered 3D glass cards, recessed code/input wells, 3D bevel buttons with Coax damped springs, animated SDF `RingGlyph`s (`Active`, `Ready`, `Warn`, `Alert`), SDF `Copy -> Checkmark` morphs, analytic SDF action icons, and a 16-bar `120 Hz` voice/telemetry spectrum ribbon.
3. **Pass 3 (`cui3dGlyphVertex` / `cui3dGlyphFragment`):** Single instanced draw call sampling a persistent `1024×1024` `.r8Unorm` CoreText shelf-packed glyph atlas rasterized from bundled `PsionicSans-Variable.ttf` and `PsionicMono-Variable.ttf`.

## `#authority` Coax C11 Kernel + Native Input Airlock

- **Coax C11 Kernel (`runtime/local/mobile/coalesce-ui3d-demo.coax`):** Compiled to C11 during `build.sh` with compile-time `_Static_assert` ABI layout verification (`ThemeGpuGlobals == 192 B`, `Ui3dInstance == 96 B`, `GlyphQuadInstance == 64 B`, `GpuDrawSlabHeader == 64 B`), driving spring physics (`cui3d_spring_step`), token fade/lift (`cui3d_stream_token_alpha` / `cui3d_stream_token_lift_pt`), `O(log N)` Fenwick virtual-list prefix heights (`cui3d_zeratul_fenwick_prefix`), tail-follow FSM (`cui3d_scroll_follow_next`), and single-winner tool approval admission (`cui3d_admit_approval`).
- **Native macOS `InputAirlock` & Accessibility:** A transparent frameless `NSTextField` sits 1:1 over the 3D composer well for native macOS IME, clipboard (`Cmd+C`/`Cmd+V`/`Cmd+A`), Undo, and `Return` submission, paired with live `NSAccessibilityElement` children mirrored from the GPU hit map.
- **Default Permission Mode:** Starts in `bypassPermissions` (`Allow all`) out of the box per OpenAgents governance.

## Commands

```sh
# Build PsionicCodeDesktop.app into apps/psionic-desktop/build/
pnpm --dir apps/psionic-desktop build

# Launch interactive macOS Pure-GPU window
open apps/psionic-desktop/build/PsionicCodeDesktop.app

# Feature-flag launch on a specific screen & mode (CLI args or PSIONIC_DESKTOP_SCREEN / PSIONIC_DESKTOP_MODE)
open -n apps/psionic-desktop/build/PsionicCodeDesktop.app --args --screen onboarding --mode demo
open -n apps/psionic-desktop/build/PsionicCodeDesktop.app --args --screen onboarding --mode live
PSIONIC_DESKTOP_SCREEN=onboarding PSIONIC_DESKTOP_MODE=demo ./apps/psionic-desktop/build/PsionicCodeDesktop.app/Contents/MacOS/PsionicCodeDesktop

# Headless offscreen Metal GPU render + synthetic interaction self-test (0 focus steal)
pnpm --dir apps/psionic-desktop self-test

# Typecheck & run Vitest E2E verification suite
pnpm --dir apps/psionic-desktop check && pnpm --dir apps/psionic-desktop test
```
