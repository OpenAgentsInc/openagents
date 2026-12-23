# `@openagentsinc/ui`

MITNC-1.0 Design System & Agent UI component library for Effect v4 (`effect/ui`) shared across OpenAgents Web (`apps/web`), Electron Desktop (`apps/desktop`), iOS (`apps/ios`), Android (`apps/android`), and standalone examples.

## Themes (`Darklit` & `Arcade`)

`@openagentsinc/ui` ships two dark-polarity color themes (`UiColorThemeId = "darklit" | "arcade"`, default `"darklit"`), switched live via `applyColorTheme`, `ThemeSwitcher`, and `ColorThemeSubscription` (there is no light mode; retired legacy IDs normalize safely to `"darklit"`). The Darklit v2 baseline lives in [`docs/design/`](../../docs/design/DESIGN-BIBLE.md), and `pnpm design:lint:check` keeps regression counts from rising.

- **Color:** Use the `--oa-*` tokens: surfaces `--oa-void` to `--oa-surface-3`, hairlines, and the ink ladder (`--oa-ink-primary`, `-body`, `-muted`). `--oa-ink-faint` is for decoration and disabled states, never for text. Under `[data-color-theme="arcade"]`, `--oa-*`, `--oa-frame-*`, and `--oa-arcade-*` adopt the `#030303` obsidian ground and electric cyan HUD palette.
- **Depth:** Darklit uses `--oa-surface-1` with a hairline and `--oa-dim` veil; Arcade components layer tactical cyan frames (`ArcadeFrame`, `SciFiFrame`) and Canvas/backdrop effects (`ArcadeSpotlight`, `ArcadeBlurredPopup`).
- **Type:** `Psionic Sans` (`PsionicSans-Variable.woff2`) on chrome and body; `Psionic Mono` (`PsionicMono-Variable.woff2`) strictly in code, diffs, terminals, and raw copied values; self-hosted `Protomolecule` (`Protomolecule.otf`, `--oa-font-accent`) strictly for occasional Arcade display/wordmark accents. Nothing renders under 12px. Labels use sentence case.
- **Shape:** Radii are 0, 8, 12, 18 to 20 and the pill.
- **Motion:** `--oa-ease` at 140ms, 220ms and 1100ms. No bounce, no shimmer. One `prefers-reduced-motion` rule covers every animation.
- **Controls:** `Badge` has one look: no fill, a hairline, body ink. `Alert` is a ring plus one line. `Button` has four looks: primary (inverted ink, one per view), neutral (hairline), ghost and danger (ghost with alert text). Old `variant` and `color` props still compile and map onto these. Icon buttons are 36px, with a 44px hit area on touch.
- **Scrolling:** `ScrollArea` takes `edgeFade` to fade the last `--oa-fade` of an overflowing edge.

Browse every primitive at `/library` in the web dev server.

## Subpath Exports

| Subpath | Contents | Bundle Invariants |
| --- | --- | --- |
| `@openagentsinc/ui` | Root barrel (`contracts`, `tokens`, `icons`, `dom`, `primitives`, `arcade`, `ai`, `workbench`) | **Zero `.wasm`, zero ProseMirror** |
| `@openagentsinc/ui/arcade` | Full Effect v4 UI port of Arcade HUD frames, Canvas/spring animations, backdrops, gestures, Faerie AI, controls, and USD market primitives | Zero React, zero Skia, zero WASM |
| `@openagentsinc/ui/contracts` | Pure view schemas & UI types (`UiSlot`, `UiChild`, `UiColorThemeId`, wire/composer view types) | Zero DOM, zero WASM |
| `@openagentsinc/ui/tokens` | Multi-theme tokens (`DARKLIT_TOKENS`, `ARCADE_TOKENS`, `UI_COLOR_THEMES`; retired IDs normalize to `"darklit"`), `applyColorTheme`, `ColorThemeSubscription`, `buildThemedHtmlDocument` | Zero WASM |
| `@openagentsinc/ui/icons` | Vector `Icon` component, `IconName` registry, and brand marks (`OpenAgentsMark`, `GoogleMark`, `AppleMark`) | Zero WASM |
| `@openagentsinc/ui/dom` | `autoResizeTextarea`, `streamingMarkdown`, `outsidePressGuard`, `scrollFadeMask`, `codeTokenizerPort`, `httpTransport`, `storageAdapter` | Zero WASM |
| `@openagentsinc/ui/primitives` | 40 foundational controls (`Button`, `Input`, `Select`, `Dialog`, `Menu`, `Popover`, `Tabs`, `Toast`, `CodeBlock`, `ScrollArea`, etc.) | Zero WASM, zero ProseMirror |
| `@openagentsinc/ui/ai` | Agent conversation, `Transcript`, `MessageRow`, `ApprovalCardView`, `ErrorBanner`, `TodosPanel`, `UsageStrip`, `ActivityGroup`, `ModelPicker`, `WorkingDirPicker` | **Zero WASM, zero ProseMirror** |
| `@openagentsinc/ui/composer` | `OAComposer`, `ComposerEditorPort`, `textareaAdapter`, `eventBus` | **Zero ProseMirror**, zero WASM |
| `@openagentsinc/ui/workbench` | `Sidebar`, `ChatInfoSidebar`, `DiffView`, `FileEditor`, `GitActionsBar`, `PreviewPane`, `WorkspaceBanner` | Zero WASM, zero ProseMirror |
| `@openagentsinc/ui/desktop-kit` | `DesktopFrame`, `DesktopArtifactPane`, `DesktopMcpPanel`, `DesktopMessages`, `DesktopOverlays` | Zero WASM |
| `@openagentsinc/ui/showcase` | Interactive component galleries (`UiShowcase`, `UiComposerPage`, `UiDesktopKitPage`, `UiSidebarShowcase`) | Gallery / dev routes |

## Layered CSS Entrypoints

- `@openagentsinc/ui/styles/layers.css` — Single-source `@layer oa.reset, oa.tokens, oa.themes, oa.primitives, oa.ai, oa.composer, oa.workbench, oa.utilities, ..., oa.overrides;`
- `@openagentsinc/ui/styles/index.css` — Full Web + IDE stylesheet

Every entry point imports its sheets in one order: tokens, reset, primitives, components, shell. `index.css` states the rules. `node scripts/css-audit.mjs --check` (part of `pnpm design:lint:check`) fails on a sheet out of order, a rule no source file can produce, a selector styled in both a Darklit sheet and an older sheet, and a token declared again after the token sheets.
- `@openagentsinc/ui/styles/app.css` — Canonical OpenAgents App stylesheet (Desktop & Web App; `styles/bare.css` is a backwards-compatible alias)
- `@openagentsinc/ui/styles/mobile.css` — Lean iOS/Android WKWebView stylesheet (excludes `desktop-kit`, `ide-workbench`, and Electron drag chrome)
- `@openagentsinc/ui/styles/tokens-standalone.css` — Zero-Tailwind Darklit CSS custom properties for standalone HTML, React examples, and Wasm hosts

## Verification

```sh
pnpm --dir packages/ui check
pnpm --dir packages/ui test
pnpm --dir packages/ui build
pnpm --dir packages/ui pack:check
```
