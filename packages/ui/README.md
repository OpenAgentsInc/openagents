# `@openagentsinc/ui`

Apache-2.0 Design System & Agent UI component library for Effect v4 (`effect/ui`) shared across OpenAgents Web (`apps/web`), Electron Desktop (`apps/desktop`), iOS (`apps/ios`), and Android (`apps/android`).

## Subpath Exports

| Subpath | Contents | Bundle Invariants |
| --- | --- | --- |
| `@openagentsinc/ui` | Root barrel (`contracts`, `tokens`, `icons`, `dom`, `primitives`, `ai`, `workbench`) | Zero `.wasm` |
| `@openagentsinc/ui/contracts` | Pure view schemas & UI types (`UiSlot`, `UiChild`, `UiColorThemeId`, wire/composer view types) | Zero DOM, zero WASM |
| `@openagentsinc/ui/tokens` | All 8 workspace color themes (`institute-noir` default), `applyColorTheme`, `AppearanceThemeSection` | Zero WASM |
| `@openagentsinc/ui/icons` | Vector `Icon` component & `IconName` registry | Zero WASM |
| `@openagentsinc/ui/dom` | `autoResizeTextarea`, `streamingMarkdown`, `outsidePressGuard`, `spinnerEpoch`, `scrollFadeMask`, `codeTokenizerPort` | Zero WASM |
| `@openagentsinc/ui/primitives` | 40 foundational controls (`Button`, `Input`, `Select`, `Dialog`, `Menu`, `Popover`, `Tabs`, `Toast`, etc.) | Zero WASM, zero ProseMirror |
| `@openagentsinc/ui/ai` | Agent conversation, transcript, tool-call, approval, and picker components | Zero WASM |
| `@openagentsinc/ui/composer` | `OAComposer`, `ComposerStashMenu`, `ComposerEditorPort`, `textareaAdapter` | **Zero ProseMirror**, zero WASM |
| `@openagentsinc/ui/composer/prosemirror` | Isolated headless ProseMirror composer adapter & plugins | Optional rich-text adapter |
| `@openagentsinc/ui/workbench` | `Sidebar`, `DiffView`, `FileEditor`, `GitActionsBar`, `RightPanelTabs`, `PullRequestReviewPane`, `IssuesInboxPane`, `WorkflowRunsPanel` | Zero WASM |
| `@openagentsinc/ui/desktop-kit` | `DesktopFrame`, `DesktopArtifactPane`, `DesktopMcpPanel`, `DesktopMessages`, `DesktopOverlays` | Zero WASM |
| `@openagentsinc/ui/terminal` | `TerminalLazy`, `TerminalMount`, `TerminalWorkspace` (`ghostty-vt.wasm`) | **Strictly isolated `.wasm` subpath** |

## Layered CSS Entrypoints

- `@openagentsinc/ui/styles/layers.css` — Single-source 9-layer `@layer oa.reset, oa.tokens, oa.themes, oa.primitives, oa.ai, oa.composer, oa.workbench, oa.utilities, oa.overrides;`
- `@openagentsinc/ui/styles/index.css` — Full Web + Desktop IDE stylesheet
- `@openagentsinc/ui/styles/bare.css` — Lean Electron Desktop BareApp stylesheet (excludes marketing/countdown styles)
- `@openagentsinc/ui/styles/mobile.css` — Lean iOS/Android WKWebView stylesheet (excludes desktop-kit/workbench/drag chrome)

## Verification

```sh
pnpm --dir packages/ui check
pnpm --dir packages/ui test
```
