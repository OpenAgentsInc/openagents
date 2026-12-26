# `@openagentsinc/ui` Documentation

`@openagentsinc/ui` is the multi-theme, zero-virtual-DOM design system and GPU graphics library for **Coalesce**, **Effuse**, and **Effect 4.2.0** (`effect/ui/html` + `effect/ui/kit`). Every component renders identically across server-side HTML (`CoalescePage` / `EffusePage`), client hydration, Desktop Electron, iOS `WKWebView`, and Android `WebView` with zero `.wasm` and zero rich-text editor bloat in the core bundle.

## Guide Index

### Design System & Primitives
- [Themes & Typography (`themes.md`)](./themes.md) — `psionic`, `darklit`, and `arcade` dark-polarity palettes, `Psionic Sans` and `Psionic Mono` typography, `--oa-*` semantic CSS custom properties, `applyColorTheme`, and `ThemeSwitcher`.
- [Components & Word Budgets (`components.md`)](./components.md) — `RingGlyph`, `InlinePair`, `Row`, `RowList`, `InspectorCard`, `Advanced`, `SciFiFrame`, `WordSwitcher`, `CodeBlock`, and automated word-budget enforcement (`<= 35` words per inspector).

### GPU Graphics & 3D Scenes
- [Tier 1 & Tier 2 `<GpuCanvas>` (`gpu-canvas.md`)](./gpu-canvas.md) — `GpuCanvas`, window-singleton `GpuDeviceService`, `192`-byte `ThemeGpuGlobals`, `GpuGraphLayer` (`50,000`-node topologies), `PresenceOrb`, `VoiceWaveformCanvas`, and `psionic://shm/` zero-JSON binary slots.
- [Tier 3 Pure-GPU 3D Scenes (`pure-gpu-3d.md`)](./pure-gpu-3d.md) — `PureGpuSceneWebHost`, the single-source Coax 4-phase `Slab` engine (`ui3d` / `backend/gpu.coax`), `1:1` native text input airlocks (`InputAirlock` + `A11yAirlock`), subpixel `TextRun.shifted` glyph atlases, and `0` warm-frame heap allocations.

## Companion Framework Documentation

- [Coalesce Layer-2 Documentation (`@openagentsinc/coalesce`)](../../coalesce/docs/documentation.md) — `CoalesceApp.define`, `CoalescePage` SSR, `#authority` Coax, 3-tier `PsionicService` AI, native host bridge (`CSHM`), `PMU1` signed OTA, and `CoalesceTearTestLayer`.
- [Coalesce GPU & 3D Integration (`gpu-and-3d.md`)](../../coalesce/docs/gpu-and-3d.md) — End-to-end guide connecting backend/bridge streams to Tier 1, Tier 2, and Tier 3 GPU surfaces.
- [Effuse Layer-1 Web Documentation (`@openagentsinc/effuse`)](../../effuse/docs/documentation.md) — Full-stack HTTP routing, isomorphic `precognitive` validation, SQLite/PostgreSQL/MySQL `Model`, 5-table durable `Workflow`, and 34-field PII-scrubbed `Telemetry`.

## Core UI Invariants

1. **Dark-Polarity Ground Only:** Every theme (`psionic`, `darklit`, `arcade`) renders over `#000000` or `#030303` obsidian void ground. Light mode does not exist.
2. **Two Typefaces Only:** `Psionic Sans` (`PsionicSans-Variable.woff2`) renders all chrome, headings, controls, and prose. `Psionic Mono` (`PsionicMono-Variable.woff2`) is reserved strictly for code, diffs, terminal output, and raw copied identifiers.
3. **Disciplined Copy & USD Credits:** Labels use sentence case (`"Log in"`, never `"Sign in"`), zero ALL-CAPS chrome badges, zero rest descriptions on rows, `<= 35` visible words per `InspectorCard`, and USD credit formatting (`$10.00`).
4. **Mandatory Reduced-Motion & Non-WebGPU Fallbacks:** Every `<GpuCanvas>` surface provides a theme-tokenized static DOM `fallback` slot and pauses to `0` frames per second (`0` watts) when off-screen or settled.

```ts
import type { Html } from "effect/ui/html"
import { InlinePair, InspectorCard, Row, RowList, ThemeSwitcher } from "@openagentsinc/ui"
import type { UiColorThemeId } from "@openagentsinc/ui"

export interface DashboardViewModel {
  readonly theme: UiColorThemeId
  readonly balanceFormatted: string
}

export type DashboardMsg =
  | { readonly _tag: "SetTheme"; readonly theme: UiColorThemeId }
  | { readonly _tag: "TopUpCredits" }

export const renderAccountSummary = (
  h: Html.H<DashboardMsg>,
  model: DashboardViewModel
) =>
  h.section.class("oa-stack").children(
    ThemeSwitcher(h, {
      value: model.theme,
      syncDocument: true,
      onChange: (theme) => ({ _tag: "SetTheme", theme })
    }),
    RowList(h, {
      label: "Account status",
      children: [
        Row(h, {
          ring: { state: "semantic", tone: "ok" },
          pair: {
            primary: "Cloud balance",
            separator: "·",
            muted: model.balanceFormatted
          }
        })
      ]
    }),
    InspectorCard(h, {
      name: "Usage credits",
      ring: { state: "active" },
      bullets: ["Auto reload off", "Receipt emails active"],
      summary: `Current balance is ${model.balanceFormatted} in USD credits.`,
      action: {
        label: "Add $10.00",
        onPress: { _tag: "TopUpCredits" }
      }
    }),
    InlinePair(h, {
      primary: "Gateway",
      separator: "·",
      muted: "https://openagents.com/api/v1"
    })
  )
```
