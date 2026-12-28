---
name: coalesce-ui-and-gpu
description: Build React-free CoalescePage SSR/SPA views and Tier 1–3 GPU surfaces with effect/ui/html and @openagentsinc/ui using the Psionic default theme.
---

# Coalesce UI & GPU Surfaces

Read the bundled UI and GPU guides first:

```sh
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --ui documentation
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --ui themes
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --ui components
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --ui gpu-canvas
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --ui pure-gpu-3d
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs gpu-and-3d
```

## Theme & Typography Contract

- **Default theme is `psionic`** (`data-color-theme="psionic"`), with runtime switching across `"psionic" | "darklit" | "arcade"` via `applyColorTheme` and `ThemeSwitcher`.
- **Fonts**: `Psionic Sans` (`PsionicSans-Variable.woff2`) for all UI chrome, headings, labels, and navigation; `Psionic Mono` (`PsionicMono-Variable.woff2`) strictly for code, diffs, and terminals.
- **Crisp Copy Budgets**:
  - `Button` / CTA `<= 3` words (`"Log in"`, never `"Sign in"`).
  - `Heading` `<= 4` words; `Label` / `Tab` `<= 4` words; `Placeholder` `<= 5` words.
  - `<= 35` visible words per inspector card; `0` ALL-CAPS UI labels; `0` rest descriptions on rows (use `HintTriad` hover/focus hints).
  - Display monetary balances in USD credits (`$10.00`).

## Primitives & `CoalescePage`

- Compose views using `RingGlyph`, `InlinePair`, `Row`, `RowList`, `InspectorCard`, `Advanced`, `WordSwitcher`, and `CodeBlock` from `@openagentsinc/ui` with `Html` from `effect/ui/html`.
- Define full-stack pages with `CoalescePage.define({ component, propsSchema, render })`:
  - Initial GET renders `<!doctype html>` SSR with `data-color-theme="psionic"` and `<script id="__COALESCE_PAGE__" type="application/json">`.
  - Subsequent `X-Coalesce: true` visits exchange typed JSON envelopes, supporting `X-Coalesce-Partial-Data` partial reloads, `deferred` props, and `409` `X-Coalesce-Location` reload on asset/OTA version change.

## 3-Tier GPU Surfaces

- **Tier 1 (WebGPU / Canvas2D fallback)**: `<GpuCanvas>`, `GpuDeviceService`, `PresenceOrb`, `VoiceWaveformCanvas`, `SplineGraph`, `DataflowGraph`.
- **Tier 2 (Native Host Lease)**: `CoalesceSurfacePort` + `CoalesceBinaryPort` (`psionic://shm/` zero-copy `CSHM` ring slots) leased to Metal/Vulkan native views.
- **Tier 3 (Pure GPU 3D — Cross-Platform Coax First, ZERO Fat Swift/Kotlin/C++):** Author **ALL** Pure-GPU Desktop & Mobile layout, geometry, popover/clip math, hit-testing, theme tokens, composer/sidebar/activity/diff/palette widgets, UI/budget/profile/approval FSMs, and shaders ONCE in **single-source Coax (`runtime/local/ui/ui3d/*.coax` + `runtime/local/mobile/coalesce-ui3d-demo.coax`)** compiled to C11 + `.wgsl`/`.metal`/`.spv` with `0` warm-frame heap allocations. Platform `.swift`/`.kt`/`.c`/`.cpp` host shells are strictly thin OS hardware/windowing/swapchain/glyph-atlas/IME-airlock shims (`<= 3,000` LOC/OS target) — **never** write net-new UI layout, state machines, plugin registries, slash-command tables, or daemon business reducers in Swift, Kotlin, or C++ (existing large files under `apps/psionic-desktop/{macos,linux}` and `apps/psionic-mobile/{ios,android}` are legacy extraction debt, not a pattern to copy).
