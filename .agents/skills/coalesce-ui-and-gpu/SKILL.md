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

## Apple Silicon AGX Metal Baseline & Surface Memory Policy

- **Empirical `293.5 MiB` Rule:** On Apple Silicon, every separate macOS process that instantiates an `MTLDevice` incurs a `293.5 MiB` (`AGX_METAL_PER_PROCESS_MIB :: 294`) AGX Metal driver dirty footprint baseline before drawing a frame (measured in Anomaly `isocast/blood/chat-hud`).
- **Canonical `#authority` Policy (`runtime/local/coalesce/surface-memory-policy.coax`):** Gate surface backend selection with `surface_select_backend` and RSS audits with `surface_admit_footprint`:
  - **Primary windows (`SURFACE_ROLE_PRIMARY_WINDOW`) & compute daemons (`SURFACE_ROLE_COMPUTE_DAEMON`)** receive `SURFACE_BACKEND_FULL_GPU` (`0`).
  - **Standalone companion processes** (`SURFACE_ROLE_COMPANION_HUD`, `SURFACE_ROLE_MENUBAR_POPOVER`, `SURFACE_ROLE_VOICE_PILL` with `is_separate_process != 0`, area `<= 400,000 pt^2` / `~632×632 pt`) **MUST NOT** instantiate a fresh `MTLDevice` — use `SURFACE_BACKEND_FLAT_2D_CG` (`2`, CoreGraphics/AppKit flat 2D, `<= 25 MiB` RSS budget). Requesting a 3D shader fails closed (`refused_standalone_metal`); observing `>= 294 MiB` RSS flags `agx_leak_detected`.
  - **In-process companions** inside the main desktop process (`is_separate_process == 0` with `has_shared_device != 0`) may reuse the existing `MTLDevice` via `SURFACE_BACKEND_SHARED_DEVICE` (`1`, `0 MiB` extra AGX baseline).
