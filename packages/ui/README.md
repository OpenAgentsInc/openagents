# `@openagentsinc/ui`

Apache-2.0 Design System & Agent UI component library for Effect v4 (`effect/ui`) shared across OpenAgents Web (`apps/web`), Electron Desktop (`apps/desktop`), iOS (`apps/ios`), Android (`apps/android`), and standalone examples.

## Subpath Exports

| Subpath | Contents | Bundle Invariants |
| --- | --- | --- |
| `@openagentsinc/ui` | Root barrel (`contracts`, `tokens`, `icons`, `dom`, `primitives`, `ai`, `workbench`) | **Zero `.wasm`, zero ProseMirror** |
| `@openagentsinc/ui/contracts` | Pure view schemas & UI types (`UiSlot`, `UiChild`, `UiColorThemeId`, wire/composer view types) | Zero DOM, zero WASM |
| `@openagentsinc/ui/tokens` | All 8 workspace color themes (`institute-noir` default), `applyColorTheme`, `AppearanceThemeSection`, `buildThemedHtmlDocument`, `buildThemedBaseStyleTag` | Zero WASM |
| `@openagentsinc/ui/icons` | Vector `Icon` component, `IconName` registry, and brand marks (`OpenAgentsMark`, `GoogleMark`, `AppleMark`) | Zero WASM |
| `@openagentsinc/ui/dom` | `autoResizeTextarea`, `streamingMarkdown`, `outsidePressGuard`, `spinnerEpoch`, `scrollFadeMask`, `codeTokenizerPort`, `httpTransport`, `storageAdapter` | Zero WASM |
| `@openagentsinc/ui/primitives` | 40 foundational controls (`Button`, `Input`, `Select`, `Dialog`, `Menu`, `Popover`, `Tabs`, `Toast`, `CodeBlock`, `ScrollArea`, etc.) | Zero WASM, zero ProseMirror |
| `@openagentsinc/ui/ai` | Agent conversation, `Transcript`, `MessageRow`, `ApprovalCardView`, `ErrorBanner`, `TodosPanel`, `UsageStrip`, `ActivityGroup`, `ModelPicker`, `WorkingDirPicker` | **Zero WASM, zero ProseMirror** |
| `@openagentsinc/ui/composer` | `ComposerBar`, `ComposerStashMenu`, `ComposerEditorPort`, `textareaAdapter`, `eventBus` | **Zero ProseMirror**, zero WASM |
| `@openagentsinc/ui/composer/prosemirror` | Isolated headless ProseMirror `OAComposer` adapter & plugins | Optional rich-text adapter |
| `@openagentsinc/ui/workbench` | `Sidebar`, `DiffView`, `FileEditor`, `GitActionsBar`, `RightPanelTabs`, `PullRequestReviewPane`, `IssuesInboxPane`, `WorkflowRunsPanel`, `MruThreadSwitcher`, `ProjectArtifactViewer`, `ProjectConnectorsPanel`, `ProjectTriageCard`, `WorkspaceBanner` | Zero WASM, zero ProseMirror |
| `@openagentsinc/ui/desktop-kit` | `DesktopFrame`, `DesktopArtifactPane`, `DesktopMcpPanel`, `DesktopMessages`, `DesktopOverlays` | Zero WASM |
| `@openagentsinc/ui/terminal` | `TerminalLazy`, `TerminalMount`, `TerminalWorkspace`, Ghostty WASM runtime (`ghostty-vt.wasm`) | **Strictly isolated `.wasm` subpath** |
| `@openagentsinc/ui/showcase` | Interactive component galleries (`UiShowcase`, `UiComposerPage`, `UiDesktopKitPage`, `UiSidebarShowcase`) | Gallery / dev routes |

## Layered CSS Entrypoints

- `@openagentsinc/ui/styles/layers.css` — Single-source `@layer oa.reset, oa.tokens, oa.themes, oa.primitives, oa.ai, oa.composer, oa.workbench, oa.utilities, ..., oa.overrides;`
- `@openagentsinc/ui/styles/index.css` — Full Web + IDE stylesheet
- `@openagentsinc/ui/styles/app.css` — Canonical OpenAgents App stylesheet (Desktop & Web App; `styles/bare.css` is a backwards-compatible alias)
- `@openagentsinc/ui/styles/mobile.css` — Lean iOS/Android WKWebView stylesheet (excludes `desktop-kit`, `ide-workbench`, and Electron drag chrome)
- `@openagentsinc/ui/styles/tokens-standalone.css` — Zero-Tailwind semantic Institute Noir CSS custom properties for standalone HTML, React examples, and Wasm hosts

## Verification

```sh
pnpm --dir packages/ui check
pnpm --dir packages/ui test
pnpm --dir packages/ui build
pnpm --dir packages/ui pack:check
```
