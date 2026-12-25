# Themes & Typography

`@openagentsinc/ui` separates structural Effect UI behavior from visual skinning through a registry-driven token architecture (`packages/ui/src/Theme.ts`). Every component, SVG frame, and WebGPU shader reads from one active `UiColorThemeId` (`"psionic" | "darklit" | "arcade"`), updating CSS custom properties, native window chrome, and `<GpuCanvas>` uniform buffers in a single synchronous frame.

## Built-In Color Themes

| Theme ID | Shader Code | Ground & Surface Ladder | Accent & Frame Character | Default Where |
| --- | --- | --- | --- | --- |
| `"psionic"` | `2` | `#000000` void, `#050506`–`#17171b` surfaces, `5–16%` crisp hairlines | `80%+` austere grayscale paired with surgical `#6bc3d8` ice-cyan HUD accents | Coalesce full-stack SSR (`CoalescePage`) & `apps/coalesce-site` |
| `"darklit"` | `0` | `#000000` void, `#09090b`–`#1c1c21` surfaces, `5–16%` white hairlines | Monochrome luminance hierarchy; semantic color appears on `RingGlyph` strokes only | `@openagentsinc/ui` standalone primitives |
| `"arcade"` | `1` | `#030303` obsidian ground, `#07141a`–`#164e63` cyan-tinted surfaces | Electric `#5bc6e0` / `#22d3ee` HUD borders, `SciFiFrame` corner geometry, `#ffbb50` warm accents | Tactical HUD & telemetry views |

Retired or unknown theme identifiers normalize deterministically via `normalizeColorThemeId(raw)` without throwing.

## Typography Contract

`@openagentsinc/ui` ships two self-hosted variable WOFF2 typefaces and forbids third-party CDN fonts or legacy display faces:

- **`Psionic Sans` (`PsionicSans-Variable.woff2`, `--oa-font-sans`):** Used for all UI chrome, navigation rows, buttons, headings, form controls, badges, and prose.
- **`Psionic Mono` (`PsionicMono-Variable.woff2`, `--oa-font-mono`):** Reserved strictly for `CodeBlock`, unified diffs, terminal panes, SQL/trace spans, and raw copied identifiers. Never apply monospace to chrome headers, tabs, or status pills.

Minimum rendered font size across all themes is `12px`. All UI labels, tabs, and headings use sentence case (`"Log in"`, `"API keys"`, `"Recent runs"`—never ALL-CAPS).

## Semantic `--oa-*` Token Ladder

Components never hardcode hex literals. Import token maps from `@openagentsinc/ui/tokens` only when bridging to native host chrome or headless tests; in stylesheets and inline views, reference `--oa-*` variables:

| Token Group | CSS Custom Properties | Usage Rules |
| --- | --- | --- |
| Surfaces | `--oa-void`, `--oa-surface-0` .. `--oa-surface-3` | `#000000` page ground (`--oa-void`), elevated cards (`--oa-surface-1`), active popovers (`--oa-surface-2`). |
| Hairlines | `--oa-hairline-subtle`, `--oa-hairline`, `--oa-hairline-strong` | `1px` structural dividers and control borders. |
| Ink Ladder | `--oa-ink-primary`, `--oa-ink-body`, `--oa-ink-muted`, `--oa-ink-faint` | `--oa-ink-muted` meets WCAG AA contrast on `#000000`. `--oa-ink-faint` is strictly decorative/disabled, never body copy. |
| Semantics | `--oa-sem-ok`, `--oa-sem-alert`, `--oa-sem-warn`, `--oa-sem-info` | Stroke-only status indicators (`#4ade80`, `#f06458`, `#f59e0b`, `#7aa2c4`). |
| Sci-Fi Frames | `--oa-frame-bg`, `--oa-frame-bg-stroke`, `--oa-frame-line`, `--oa-frame-deco` | Drives `SciFiFrame` SVG paths and `<GpuCanvas>` `frameLine` uniforms. |
| Motion | `--oa-ease`, `--oa-dur-fast` (`140ms`), `--oa-dur-base` (`220ms`), `--oa-dur-ring` (`1100ms`) | `cubic-bezier(0.22, 1, 0.36, 1)` with zero bounce and global `prefers-reduced-motion` compliance. |

## Server-Side Theme Rendering & Live Switching

In a Coalesce backend (`CoalesceApp.define`), set `themes: { defaultTheme: "psionic", allowed: ["psionic", "darklit", "arcade"] }` so initial SSR HTML stamps `<html data-color-theme="psionic">` before first paint. On the client, `applyColorTheme` and `ThemeSwitcher` synchronize DOM attributes, `localStorage` (`oa.color.theme.v1`), and the `oa:color-theme-change` custom event consumed by `<GpuCanvas>`.

```ts
import type { Html } from "effect/ui/html"
import {
  applyColorTheme,
  DARKLIT_TOKENS,
  PSIONIC_TOKENS,
  ARCADE_TOKENS,
  ThemeSwitcher,
  type UiColorThemeId
} from "@openagentsinc/ui"

export function bootClientTheme(preferred: UiColorThemeId = "psionic"): void {
  applyColorTheme(preferred, { persist: true })
}

export function resolveNativeStatusBarHex(theme: UiColorThemeId): string {
  switch (theme) {
    case "psionic":
      return PSIONIC_TOKENS.void
    case "arcade":
      return ARCADE_TOKENS.void
    case "darklit":
      return DARKLIT_TOKENS.void
  }
}

export const renderHeaderThemeControl = <Msg>(
  h: Html.H<Msg>,
  activeTheme: UiColorThemeId,
  onSelectTheme: (next: UiColorThemeId) => Msg
) =>
  ThemeSwitcher(h, {
    value: activeTheme,
    size: "sm",
    label: "Color theme",
    syncDocument: true,
    persist: true,
    onChange: onSelectTheme
  })
```

## Layered CSS Entrypoints

Import exactly one entrypoint stylesheet in your client shell to preserve deterministic `@layer` cascade ordering (`oa.reset`, `oa.tokens`, `oa.themes`, `oa.primitives`, `oa.ai`, `oa.composer`, `oa.workbench`, `oa.utilities`, `oa.overrides`):

- `@openagentsinc/ui/styles/app.css` — Standard Coalesce web and Electron desktop applications.
- `@openagentsinc/ui/styles/mobile.css` — Lean iOS/Android `WKWebView` bundle omitting desktop window chrome.
- `@openagentsinc/ui/styles/index.css` — Full workbench and IDE surface stylesheet.

Run `pnpm design:lint:check` to verify cascade order, token purity, and contrast gates. See [Components & Word Budgets](./components.md) for primitive composition rules and [Tier 1 & Tier 2 `<GpuCanvas>`](./gpu-canvas.md) for shader uniform synchronization.
