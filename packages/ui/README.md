# `@openagentsinc/ui`

Apache-2.0 Design System & Agent UI component library for Effect v4 (`effect/ui`) shared across OpenAgents Web (`apps/web`), Electron Desktop (`apps/desktop`), iOS (`apps/ios`), Android (`apps/android`), and standalone examples.

## Darklit

The kit has one look, Darklit. There is no light mode and no theme picker. The spec is in [`docs/design/`](../../docs/design/DESIGN-BIBLE.md), and `pnpm design:lint:check` keeps the counts from rising.

- **Colour:** Use the `--oa-*` tokens: surfaces `--oa-void` to `--oa-surface-3`, hairlines, and the ink ladder (`--oa-ink-primary`, `-body`, `-muted`). `--oa-ink-faint` is for decoration and disabled states, never for text. A semantic colour (`--oa-sem-ok`, `-alert`, `-info`, `-warn`) is a ring or icon stroke, never a fill.
- **Depth:** No drop shadows and no blur. A floating surface is `--oa-surface-1` with a hairline. An overlay dims the page to `--oa-dim`.
- **Type:** Inter on chrome. Monospace only in code, diffs, terminals and raw values you copy. Nothing renders under 12px. Labels use sentence case.
- **Shape:** Radii are 0, 8, 12, 18 to 20 and the pill.
- **Motion:** `--oa-ease` at 140ms, 220ms and 1100ms. No bounce, no shimmer. One `prefers-reduced-motion` rule covers every animation.
- **Controls:** `Badge` has one look: no fill, a hairline, body ink. `Alert` is a ring plus one line. `Button` has four looks: primary (inverted ink, one per view), neutral (hairline), ghost and danger (ghost with alert text). Old `variant` and `color` props still compile and map onto these. Icon buttons are 36px, with a 44px hit area on touch.
- **Scrolling:** `ScrollArea` takes `edgeFade` to fade the last `--oa-fade` of an overflowing edge.

Browse every primitive at `/library` in the web dev server.

## Subpath Exports

| Subpath | Contents | Bundle Invariants |
| --- | --- | --- |
| `@openagentsinc/ui` | Root barrel (`contracts`, `tokens`, `icons`, `dom`, `primitives`, `ai`, `workbench`) | **Zero `.wasm`, zero ProseMirror** |
| `@openagentsinc/ui/contracts` | Pure view schemas & UI types (`UiSlot`, `UiChild`, `UiColorThemeId`, wire/composer view types) | Zero DOM, zero WASM |
| `@openagentsinc/ui/tokens` | The one theme, Darklit (`DARKLIT_TOKENS`; old theme ids resolve to it), `applyColorTheme`, `buildThemedHtmlDocument`, `buildThemedBaseStyleTag` | Zero WASM |
| `@openagentsinc/ui/icons` | Vector `Icon` component, `IconName` registry, and brand marks (`OpenAgentsMark`, `GoogleMark`, `AppleMark`) | Zero WASM |
| `@openagentsinc/ui/dom` | `autoResizeTextarea`, `streamingMarkdown`, `outsidePressGuard`, `scrollFadeMask`, `codeTokenizerPort`, `httpTransport`, `storageAdapter` | Zero WASM |
| `@openagentsinc/ui/primitives` | 40 foundational controls (`Button`, `Input`, `Select`, `Dialog`, `Menu`, `Popover`, `Tabs`, `Toast`, `CodeBlock`, `ScrollArea`, etc.) | Zero WASM, zero ProseMirror |
| `@openagentsinc/ui/ai` | Agent conversation, `Transcript`, `MessageRow`, `ApprovalCardView`, `ErrorBanner`, `TodosPanel`, `UsageStrip`, `ActivityGroup`, `ModelPicker`, `WorkingDirPicker` | **Zero WASM, zero ProseMirror** |
| `@openagentsinc/ui/composer` | `ComposerStashMenu`, `ComposerEditorPort`, `textareaAdapter`, `eventBus` | **Zero ProseMirror**, zero WASM |
| `@openagentsinc/ui/composer/prosemirror` | Isolated headless ProseMirror `OAComposer` adapter & plugins | Optional rich-text adapter |
| `@openagentsinc/ui/workbench` | `Sidebar`, `DiffView`, `FileEditor`, `GitActionsBar`, `RightPanelTabs`, `PullRequestReviewPane`, `IssuesInboxPane`, `WorkflowRunsPanel`, `MruThreadSwitcher`, `ProjectArtifactViewer`, `ProjectConnectorsPanel`, `ProjectTriageCard`, `WorkspaceBanner` | Zero WASM, zero ProseMirror |
| `@openagentsinc/ui/desktop-kit` | `DesktopFrame`, `DesktopArtifactPane`, `DesktopMcpPanel`, `DesktopMessages`, `DesktopOverlays` | Zero WASM |
| `@openagentsinc/ui/terminal` | `TerminalLazy`, `TerminalMount`, `TerminalWorkspace`, Ghostty WASM runtime (`ghostty-vt.wasm`) | **Strictly isolated `.wasm` subpath** |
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
