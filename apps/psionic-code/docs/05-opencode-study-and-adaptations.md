# 05 — OpenCode Study & Adaptations (`anomalyco/opencode`)

This document captures architectural findings from studying `~/work/projects/repos/opencode` (**MIT licensed**, `@anomalyco/opencode` v2.2.5) and specifies exactly what **Psionic Code** should adopt, adapt, and avoid.

Note that `@openagentsinc/agent` already depends on `@opencode/sdk`, `@opencode/client`, `@opencode/schema`, `@opencode/plugin`, and `@opencode/codemode` (`2.4.3`), making OpenCode's patterns directly compatible with our Effect v4 workspace.

---

## 1. How OpenCode Actually Combines Effect v4 and TUI

A key architectural discovery from reading `packages/cli/`, `packages/tui/`, and `packages/theme/`:

- **Effect v4 owns the CLI, process lifecycle, server connection, configuration, schemas, and core engine** (`effect/cli`, `@effect/platform-node`, `Effect`, `Layer`, `Schema`, `Queue`, `Semaphore`, `Schedule`, `Scope`, `Latch`).
- **The TUI renderer itself is `@opentui/core` (MIT) + `@opentui/solid` (SolidJS fine-grained signals, zero React) + `@opentui/keymap`** — NOT React/Ink and NOT a hand-rolled ANSI engine.
- OpenCode ships **two distinct TUI modes** on top of `@opentui/core`:
  1. **Native-Scrollback Split-Footer Mode (`opencode mini`, `packages/tui/src/mini/`)**:
     - Configures `CliRenderer` in `screenMode: "split-footer"` with `ScrollbackSurface`, `MarkdownRenderable`, `CodeRenderable` (Tree-sitter via `getTreeSitterClient()`), and `ImageRenderable`.
     - As streaming markdown blocks and tool outputs complete, `commitRows()` flushes them directly into the terminal's **native scrollback** (so native terminal scrolling, copy/paste, and search work effortlessly), while the bottom 4+ rows stay a live sticky interactive footer (`footer.prompt`, `footer.permission`, `footer.command`, `footer.form`, `footer.menu`, `footer.subagent`).
     - Uses **deferred paint-before-connect boot** (`runInteractiveDeferredMode`): paints the entry splash and live composer _immediately_ while resolving the session, model catalog, and server connection asynchronously.
  2. **Fullscreen Alt-Screen TUI (`packages/tui/src/app.tsx`)**:
     - Multi-tab sessions (`SessionTabs` vertical/horizontal), mouse-draggable split panes (`PaneResizeHandle`), copy-on-select, OSC clickable links, command palette, dialogs, and a slot-based plugin system (`<Slot path="app" />`, `PluginRoute`).

---

## 2. Six Patterns Worth Adopting Directly for Psionic Code

### 1. `@opentui/core` Split-Footer First (Instead of Hand-Rolling an ANSI Engine)

Hand-rolling a 2D cell buffer, wide-Unicode grapheme measurer, Kitty keyboard decoder, Tree-sitter highlighter, and incremental markdown block committer from scratch would consume weeks of Layer 7 work.

- **Recommendation:** Adopt **`@opentui/core` + `@opentui/keymap`** (MIT).
- **Phase 4a (Split-Footer Native Scrollback, zero JSX):** Ship the primary Claude-Code-style inline experience first using `@opentui/core`'s `screenMode: "split-footer"` + `ScrollbackSurface` + `MarkdownRenderable` + `CodeRenderable` + sticky footer (`prompt` / `permission` / `command` / `subagent`). Because `@opentui/core` exposes imperative renderables in plain `.ts`, this works cleanly with zero JSX changes to root `vite.config.ts`.
- **Phase 4b (Optional Fullscreen Alt-Screen):** Add `/tui fullscreen` (multi-tab sessions, resizable panes, command palette) using either direct `@opentui/core` renderables or package-scoped `@opentui/solid` JSX (`"jsxImportSource": "@opentui/solid"` isolated to `apps/psionic-code/tsconfig.json`, keeping zero React in the monorepo).

### 2. Lazy `effect/cli` `Spec` + `Runtime.handlers` Cold-Start Framework

In `packages/cli/src/framework/{spec,runtime}.ts` and `packages/cli/src/index.ts`, OpenCode declares the entire CLI tree purely declaratively with Effect v4's `effect/cli` (`Command`, `Flag`, `Argument`, `GlobalFlag`), while binding every command handler to a lazy dynamic `() => import("./commands/handlers/...")` loader.

- **Why adopt:** Preserves near-zero cold-start latency for `--version`, `--help`, and lightweight subcommands while giving us typed Effect CLI parsing, auto-generated help, global flags (`--standalone`, `--server`, `--print-logs`), aliases, and `Effect.addFinalizer` + `ShutdownDeadline` teardown for free.
- **Startup hygiene to copy:** Force `127.0.0.1,localhost,::1` into both `NO_PROXY` and `no_proxy` before any local server connection, and keep `Effect.runPromiseWith(context)` at the single UI adapter boundary.

### 3. Thin TUI Client / Managed Background Server Split

OpenCode enforces a strict dependency DAG:

```text
Schema -> Core & Protocol -> Server
Schema & Protocol -> Client   (Client NEVER imports Core or Server)
SDK = Client + Core + Server
```

The CLI resolves a server via `ServerConnection.resolve({ server, standalone, mismatch: "replace" })`:

- Default: attach to a local managed background daemon (auto-restarting on version mismatch, transparently reconnecting on drop).
- `--standalone`: spawn a private ephemeral server for isolated runs or CI.
- `--server <url>`: attach the local TUI to a remote Psionic Code server.

- **Why adopt for Psionic Code:** OpenAgents already has `@openagentsinc/agent`, `@openagentsinc/effect-acp`, and `apps/daemon/`. Keeping the Psionic Code TUI strictly a **thin client** over typed Effect RPC / ACP / HTTP-SSE means the terminal TUI, OpenAgents Desktop, and remote `--server` clients can attach to the exact same live Psionic session without duplicating engine state.

### 4. Semantic Theme Tokens Modeled in Effect `Schema` (`@opencode/theme`)

OpenCode models TUI themes with Effect `Schema` (`ThemeDocument`, `ResolvedThemeTokens`) strictly by **semantic role**—never raw hex/hue values inside components:

- `text.feedback` / `background.feedback` (errors, warnings, success, info)
- `formfield` states (focused, blurred, selected, ordinals)
- `action` states (primary, secondary, destructive)
- `diff`, `markdown`, `syntax`, `dialog`, `surface`
- Automatic light/dark terminal palette detection + OKLCH perceptual color helpers + custom-theme fallback.

- **Why adopt:** Keeps Psionic Code's terminal styling clean, themeable, and aligned with our Darklit v2 monochrome/high-contrast defaults without hardcoded ANSI escapes scattered through components.

### 5. Layered Keymaps (`@opentui/keymap`) & Command Palette

Instead of global `switch` statements that collide with modals, OpenCode registers declarative keymap layers (`mode: "global"` vs. modal/dialog/composer layers). Active layers automatically drive both keyboard dispatch and the searchable Command Palette / help footer.

### 6. Fixture-Driven Live TUI Storybook & Headless Simulation

OpenCode solves the hardest problem in TUI engineering—testing layout, streaming, resize, and edge cases without hitting live LLMs—with two complementary tools:

- **Live TUI Storybook (`packages/tui/src/feature-plugins/system/storybook/`):** Renders _real_ production TUI components against local fixtures (`PSIONIC_STORY=<id>`), with `StoryFooter` keybindings to toggle states and test narrow/wide terminal widths.
- **Headless Simulation (`packages/simulation/`):** Control-server + deterministic recording/replay of TUI sessions, which pairs naturally with our existing **`@anomaly/tear`** fiber-schedule model tests.

---

## 3. What NOT to Adopt From OpenCode

| OpenCode Pattern                                                   | Why Psionic Code Should Skip or Adapt It                                                                                                                                                                                                              |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Bun-only runtime APIs** (`Bun.file()`, `bun:sqlite`, `bun test`) | This monorepo targets **Node `>=24` + pnpm + `vite-plus` + Vitest**. Use `@effect/platform-node` (`FileSystem`, `Path`, `Command`) and standard Node 24 APIs; only add `#imports` `.node.ts`/`.bun.ts` splits if Bun binary packaging is added later. |
| **Drizzle SQLite as a parallel session store**                     | Keep session/transcript/checkpoint persistence unified with `@openagentsinc/agent` so Psionic Code CLI and OpenAgents Desktop share one canonical session format.                                                                                     |
| **Star-import ban conflict**                                       | OpenCode bans `import * as Effect`, whereas our root `tsconfig.base.json` sets `"namespaceImportPackages": ["effect", "@effect/*"]`. Follow OpenAgents' root `tsconfig.base.json` and `pnpm lint` rules.                                              |
| **Heavy Desktop/Web cross-package bloat**                          | Psionic Code only needs `@opentui/core`, `@opentui/keymap` (and optionally `@opentui/solid` in Phase 4b), plus our existing `@openagentsinc/*` workspace packages.                                                                                    |
