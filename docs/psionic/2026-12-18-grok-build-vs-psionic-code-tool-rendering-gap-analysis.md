# `grok-build` vs. `Psionic Code` — Tool Call Rendering Architecture & Gap Analysis (`2026-12-18`)

> **Audited Repositories & Pinned Revisions**
> - **`xai-org/grok-build`:** `2bdd1d6a` (`2026-09-29`, cloned at `~/work/projects/repos/grok-build`) — Rust / `ratatui` TUI pager (`crates/codegen/xai-grok-pager/` + native-scrollback frontend `crates/codegen/xai-grok-pager-minimal/`).
> - **`OpenAgentsInc/openagents` (`Psionic Code` `v0.3.1`):** `origin/main` at `0f2c8f4432` (`apps/psionic-code/src/tui/` — TypeScript / Effect v4 / `@opentui/core@0.9.18`, fullscreen + `split-footer` modes).

---

## Executive Summary

Both `grok-build` and `Psionic Code` solve the same core terminal UX problem: turning a noisy stream of concurrent, multi-round agent tool calls (`Read`, `Search`, `Edit`, `Write`, `Bash`, `WebSearch`, `MCP`, subagents) into a scannable, low-jitter transcript that preserves native copy-paste ergonomics while allowing deep inspection on demand.

Comparing the two implementations side by side reveals **two complementary sets of strengths**:

1. **`grok-build` excels at visual hierarchy, progressive disclosure, and scrollback polish.** Its `ratatui` pipeline (`xai-grok-pager`) separates typed tool blocks (`ToolCallBlock` enum), two-layer automatic collapsing (`VerbGroup` + `CollapsedGroup`), per-entry and per-group expand/collapse state (`EntryId`-keyed), settled-entry visual muting (`mute_when_collapsed`), human-friendly `Execute` headers (`description` title + `$ command` + `cd <cwd> &&` stripping), ANSI-aware shell output rendering, and width-keyed line caching — plus a clean committed-vs-live split in its native-scrollback minimal mode (`xai-grok-pager-minimal`).
2. **`Psionic Code` excels at tool-surface breadth, copy-safe OpenTUI primitives, lossless Effect state projection, and large-diff scalability.** Its `apps/psionic-code/src/tui/` stack already covers specialized renderers `grok-build` lacks (`LSP`, `MCP` with progress bars & token warnings, inline `Agent` `├─`/`└─` subagent trees, `Notebook`, `Cron`, `Worktree`, `AskUserQuestion`, silent-at-rest tools), enforces `selectable: false` gutters + OSC-8 clickable `file://`/`https://` links, projects turns losslessly from an Effect `SubscriptionRef<TuiSessionState>` (`TurnPart[]`), debounces active read-burst targets (`700ms`), and virtualizes `3,000+` line diffs in `128`-line native `DiffRenderable` chunks.

Closing the **8 targeted gaps (`GB-01`–`GB-08`)** documented below will give `Psionic Code` `grok-build`'s visual calm, per-block/per-group folding, ANSI-faithful `Bash` UX, and zero-flicker update efficiency without sacrificing any of `Psionic Code`'s existing strengths.

---

### Executive Scorecard Across 14 Tool-Rendering Dimensions

| Dimension | `grok-build` (`2bdd1d6a`) | `Psionic Code` (`0f2c8f4432`) | Lead & Strategic Takeaway |
| :--- | :--- | :--- | :--- |
| **State Model & Replay** | `acp::tracker::SessionTracker` → `ScrollbackState` (`Vec<ScrollbackEntry>` keyed by `EntryId` & `ToolCallId`) | Effect `SubscriptionRef<TuiSessionState>` + immutable `TurnPart[]` (`sessionStore.ts`) | **Psionic Code leads** — lossless multi-round replay across `--resume`, `/rewind`, and `Ctrl+O` |
| **Tool Coverage & Registry** | Closed 8-variant `ToolCallBlock` enum (`Read`, `Edit`, `Execute`, `Search`, `WebSearch`, `WebFetch`, `Todo`, `Other`) | Extensible `ToolRendererRegistry` (exact + prefix matchers; 16+ specialized renderers incl. `Agent`, `LSP`, `MCP`, `Notebook`, `Cron`, `Worktree`) | **Psionic Code leads** — keep extensible registry |
| **Consecutive Burst Grouping** | Two-layer grouping: `VerbGroup` (categorized reads/searches/web with `ExpandedByVerb`) + outer `CollapsedGroup` across *any* settled tool run (`has_live` auto-open) | Single-layer `CollapsedReadSearchGroup` (`read`/`search`/`list`/`lsp` only; 700ms debounced active target) | **`grok-build` leads on grouping breadth** — **Take (`GB-01`):** generalize grouping + settled-run collapsing while keeping 700ms debounce |
| **Expand / Collapse Granularity** | Per-entry (`EntryId`), per-group (`expanded_groups: HashSet<EntryId>`), 3-state (`Collapsed`/`Preview`/`Expanded`), keyboard focus & mouse toggle | Global `Ctrl+O` verbose toggle + mouse click on single truncated tool cards (`expandedToolIds`); burst groups cannot be toggled individually; no keyboard block focus | **`grok-build` leads decisively** — **Take (`GB-02`):** per-group toggle + keyboard block focus + 3-state expansion |
| **Visual Hierarchy & Settled Muting** | 3-tier shading (`panel_bg` vs semantic `bg` vs `mute_when_collapsed`), vertical rail + gutter connectors; completed tools visually recede behind active work & prose | Uniform `● Name(args)` header weight for active and settled calls; no dimmed settled-tool mode | **`grok-build` leads** — **Take (`GB-03`):** subtle settled-tool muting & cleaner visual hierarchy |
| **Shell (`Bash` / `Execute`) Header UX** | `ExecuteHeaderStyle::Label` (`Run <desc>` + `$ <cmd>`) vs `Shell`, hides `$ cmd` when collapsed w/ description, strips redundant `cd <cwd> &&` via `header_display` | Always renders `Bash(<raw truncated command>)`; ignores `description` arg for title; no `cd <cwd> &&` stripping | **`grok-build` leads** — **Take (`GB-04`):** description-first header + `$ cmd` subline + `cd <cwd> &&` normalization |
| **Shell (`Bash` / `Execute`) Output & ANSI** | Preserves ANSI SGR colors in output, handles `\r` progress overwrites, structured exit-code & duration footer, head/tail preview panel | `BashTailBuffer` (5-line rolling live tail, 3-line settled stdout + red 3-line stderr); strips trailing `\r` only; does **not** render ANSI SGR spans or collapse `\r` progress bars | **`grok-build` leads on ANSI & `\r`** — **Take (`GB-05`):** ANSI SGR parser + `\r` progress collapsing + richer settled footer |
| **File Diffs (`Edit` / `Write`)** | `edit.rs` (`3,182` LOC): multi-edit coalescing, create/delete/rename variants, word diff, syntax-highlighted diff lines, unified/split modes, rich match-failure banners | `diff.ts` (`1,013` LOC): Myers `O(ND)`, `< 0.4` word diff, native `DiffRenderable` (`width > 120` split + `VirtualPatchDiff` 128-line chunks for `3k+` lines), real `startLine` lookup | **Complementary — Take (`GB-06`):** same-file multi-edit coalescing, explicit create/delete badges, and better edit-failure diagnostics |
| **Syntax Highlighting in `Read` / Previews** | `syntect` / tree-sitter highlighting for `Read` previews and diff hunks | Native tree-sitter in `DiffRenderable`/`MarkdownRenderable`, but `renderReadTool` uses lightweight regex `buildSyntaxTintedLine` | **Near parity** — upgrade `renderReadTool` verbose view to tree-sitter `CodeRenderable` when available |
| **Copy-Paste & Hyperlinks** | Custom selection/copy extraction over ratatui cell buffer; no native `selectable: false` layout primitive | Native OpenTUI `selectable: false` on all gutters (`● `, `  └  `, line numbers) + OSC-8 clickable `file://` and `https://` links | **Psionic Code leads** — preserve strict `selectable: false` gutter contract |
| **Native Scrollback Mode** | `xai-grok-pager-minimal`: crisp committed-once (`commit.rs`, decorative bg stripped) vs live bottom region (`live.rs`) | `splitFooter/scrollbackStream.ts`: progressive block-safe `ScrollbackSurface` commits (`commitRows`) | **Complementary — Take (`GB-07`):** enforce live-region-until-settled commit contract for tool bursts & decorative-bg stripping in `split-footer` |
| **Render Caching & Tick Cost** | Width-keyed `DisplayLine` cache per entry (`(width, expansion, theme_gen, version)`); spinner tick touches active entries only | `VirtualizedTranscriptWindow` evicts offscreen turns, but `500ms` blink & streaming updates rebuild whole wrapper `BoxRenderable` subtrees (`RenderSlot` + `destroyRecursively`) | **`grok-build` leads on incremental updates** — **Take (`GB-08`):** mutate dot `TextRenderable` in place on blink ticks & memoize `ToolRenderPlan` by `(width, verbose, input_ref)` |
| **Search & Web Result Formatting** | Grouped file hits, clean range pills (`path:10–45`), structured citation cards | Summary counts + truncated raw lines + clickable URLs in `WebSearch`/`WebFetch` | **Complementary** — group `Grep` preview hits by file when collapsed |
| **Accessibility & Motion Hygiene** | Standard spinner frames | Explicit `prefersReducedMotion` support (holds solid accent dot, disables 500ms blink) + single-column universal glyph table (`PSIONIC_GLYPHS`) | **Psionic Code leads** |

---

## Part I — How `grok-build` Renders Tool Calls (Architecture Reference)

`grok-build` routes every tool call through a strict 5-stage pipeline inside `crates/codegen/xai-grok-pager/` (plus its alternate native-scrollback frontend `crates/codegen/xai-grok-pager-minimal/`):

```text
ACP ToolCall / ToolCallUpdate
  └─► acp/tracker.rs (SessionTracker)
        • Maps ToolCallId -> EntryId, normalizes raw args & streaming chunks
        • Constructs/mutates typed ToolCallBlock variants
  └─► scrollback/state/ (ScrollbackState)
        • Appends/updates ScrollbackEntry
        • Passes 1 & 2: verb_group.rs (VerbGroup) -> groups.rs (CollapsedGroup)
        • Tracks per-entry & per-group expanded IDs + focused entry
  └─► scrollback/blocks/tool/ (BlockContent trait impls)
        • mod.rs (ToolCallBlock dispatcher + shared ToolHeader/status chrome)
        • execute.rs | edit.rs | read.rs | search.rs | web_search.rs | other.rs
        • Emits StyledRow / DisplayLine sequences for Collapsed, Preview, or Expanded
  └─► scrollback/wrappers/entry_renderer.rs (EntryRenderer)
        • Wraps rows with left rail, vertical connectors, margins, semantic vs panel bg
        • Caches rendered DisplayLines keyed by (width, expansion, version)
  └─► Terminal Frontend
        • Fullscreen alt-screen pager (xai-grok-pager)
        • OR native-scrollback minimal mode (xai-grok-pager-minimal: live.rs -> commit.rs)
```

### Key Architectural Mechanics in `grok-build`

1. **Typed `ToolCallBlock` Variants (`scrollback/blocks/tool/mod.rs`):** Every tool call is parsed into a strongly typed Rust struct implementing `BlockContent` (`ExecuteToolCallBlock`, `EditToolCallBlock`, `ReadToolCallBlock`, `SearchToolCallBlock`, `WebSearchToolCallBlock`, `WebFetchToolCallBlock`, `OtherToolCallBlock`). Each variant owns its own structured state (command, description, `header_display`, ANSI-parsed output lines, exit code, diff hunks, error text) rather than passing a flat bag of strings.
2. **Two-Pass Grouping (`scrollback/state/verb_group.rs` & `groups.rs`):**
   - **Pass 1 (`VerbGroup`):** Coalesces adjacent exploratory calls (`Read`, `List`, `Search`, `WebSearch`, `WebFetch`) into a single verb-aware summary (`Explored 3 files, 2 searches`) that supports an intermediate `ExpandedByVerb` view showing sub-headers per verb.
   - **Pass 2 (`CollapsedGroup`):** Collapses consecutive settled tool entries across *any* tool types into a compact group summary once no entry in the run is live (`has_live == false`). Users can expand any individual group via its first `EntryId` (`expanded_groups: HashSet<EntryId>`).
3. **3-Tier Shading & Settled Muting (`scrollback/types.rs`):**
   - `with_panel_background` marks decorative preview boxes so minimal/transparent terminal modes can suppress them cleanly.
   - `with_background` marks semantic shading (diff green/red tints) that is always preserved.
   - `mute_when_collapsed` dims completed, collapsed tool rows so the user's eye naturally lands on assistant prose, active spinners, and failed tools.
4. **Human-First `Execute` Headers (`scrollback/blocks/tool/execute.rs`):**
   - Supports `ExecuteHeaderStyle::Label` (`Run <description>` + `$ <command>`) and `ExecuteHeaderStyle::Shell` (`<description>` + `$ <command>`).
   - Strips redundant leading `"Run "` / `"Running "` from the model's `description` so `Label` mode never reads `"Run Run the tests"`.
   - When collapsed and a `description` is present, hides the noisy `$ <command>` line completely (`collapsed_header_with_description_hides_command`).
   - Uses `header_display` to strip boilerplate `cd /workspace &&` prefixes in the header while retaining the exact full `command` for expansion/copy.
5. **Minimal Native-Scrollback Split (`xai-grok-pager-minimal/{live.rs,commit.rs}`):**
   - Active/streaming tool calls stay in the bottom live viewport (`live.rs`) so spinners, live bash output, and growing read groups update smoothly in place.
   - Only settled blocks flush once into native terminal scrollback (`commit.rs`), with decorative panel fills suppressed so committed scrollback matches the host terminal's background.

---

## Part II — How `Psionic Code` Renders Tool Calls Today

`Psionic Code` implements a clean, modular Layer 7 pipeline under `apps/psionic-code/src/tui/`:

```text
Agent Tool Events / Persisted JSONL Transcript
  └─► tui/state/sessionStore.ts (TuiSessionStore)
        • Effect SubscriptionRef<TuiSessionState>
        • Immutable TurnRecord { parts: TurnPart[] } (thinking | prose | tool | notice | metrics)
  └─► tui/transcriptController.ts (ChatAppToolStreamManager)
        • Routes live tool calls -> BashTailBuffer (5-line rolling tail) or CollapsedReadSearchGroup (700ms debounce)
        • Mounts into BoxRenderable wrappers managed by RenderSlot (destroyRecursively on repaint)
        • Tracks expandedToolIds: Set<string> (single-tool click expand) + global Ctrl+O verbose flag
  └─► tui/renderers/ (ToolRendererRegistry -> ToolRenderPlan)
        • registry.ts: exact + prefix matchers (16+ specialized renderers)
        • shellRenderers.ts | fileDiffRenderers.ts | webAndMcpRenderers.ts
        • agentAndTaskRenderers.ts | planAndQuestionRenderers.ts | renderShared.ts
        • Pure function: (ToolRenderInput, ToolRenderContext) => ToolRenderPlan
  └─► tui/renderers/burstAndRenderables.ts + tui/diff.ts
        • createToolCallRenderable / createCollapsedReadSearchGroupRenderable
        • OpenTUI BoxRenderable + TextRenderable (selectable: false gutters, OSC-8 link())
        • DiffRenderable (Myers O(ND), < 0.4 word diff, width > 120 split, VirtualPatchDiff 128-line chunks)
  └─► Terminal Frontend
        • Fullscreen ScrollBoxRenderable + VirtualizedTranscriptWindow (transcriptWindow.ts)
        • OR split-footer progressive ScrollbackSurface (splitFooter/scrollbackStream.ts)
```

### Strengths We Must Preserve

- **Pure, testable `ToolRenderPlan` layer:** Every per-tool renderer is a pure function `(ToolRenderInput, ToolRenderContext) => ToolRenderPlan`, making unit tests, snapshot tests, and `@anomaly/tear` state-machine verification fast and deterministic.
- **`selectable: false` gutter contract:** Drag-selecting text in `Psionic Code` copies clean commands, paths, code, and diff lines without `● `, `  └  `, or line-number gutters.
- **OSC-8 hyperlinks:** File paths and URLs are natively clickable in supporting terminals (`Ghostty`, `iTerm2`, `WezTerm`, `Kitty`, `VS Code`).
- **Broadest tool specialization:** Native renderers for `Agent` inline subagent trees (`├─`/`└─` with recent child tools, token counts, effort, model), `MCP` progress bars & `>10k` token warnings, `LSP`, `Notebook`, `Cron`, `Worktree`, `AskUserQuestion`, and silent-at-rest tools (`TodoWrite`, `ToolSearch`).
- **700ms debounced active target in `CollapsedReadSearchGroup`:** Eliminates rapid target-line flicker during parallel file-read bursts.
- **`VirtualPatchDiff`:** Handles `3,000+` line diffs smoothly without stalling the TUI event loop.

---

## Part III — Detailed Gap Analysis & Concrete Engineering Takeaways (`GB-01`–`GB-08`)

### `GB-01` (`P0`) — Generalize Tool Grouping & Add Settled-Run Auto-Collapsing

- **Current State in `Psionic Code`:** `partitionToolCallsWithBursts` and `CollapsedReadSearchGroup` (`apps/psionic-code/src/tui/renderers/burstAndRenderables.ts`) only coalesce consecutive `read | search | list | lsp` calls. Multi-step mixed sequences (e.g., 8 consecutive `Bash` + `Read` + `Grep` + `WebFetch` calls inside one turn) remain expanded as 8 stacked tool cards, consuming vertical viewport space even after they settle. Also, `WebSearch`/`WebFetch` are excluded from exploratory bursts.
- **What `grok-build` Does Better:** Two-pass grouping (`verb_group.rs` + `groups.rs`):
  1. Exploratory bursts include `Read`, `List`, `Search`, `WebSearch`, `WebFetch` and support an `ExpandedByVerb` middle tier (`Read 4 files` / `Searched 3 patterns` sub-headers).
  2. An outer settled-run pass collapses long runs of completed tools into a concise summary row once `has_live === false`, while keeping any run containing an active or failed tool automatically open.
- **Proposed Change in `Psionic Code`:**
  - Extend `ReadSearchBurstCategory` in `burstAndRenderables.ts` to optionally include `"web"` (`WebSearch`/`WebFetch`) and add a `"verb-grouped"` intermediate view.
  - Add a pure `partitionSettledToolRuns()` helper for completed turns (and completed pre-prose steps) that summarizes `>= 4` consecutive *successful* non-edit tools into a single expandable group row (`Ran 6 tools · 3 reads, 2 searches, 1 bash (click or ctrl+o)`), while **never** hiding errors, warnings, `Edit`/`Write` diffs, or currently running tools.

### `GB-02` (`P0`) — Per-Group & Keyboard-Driven Expand/Collapse (`EntryId` Focus Model)

- **Current State in `Psionic Code`:** Single truncated tool cards support mouse click-to-expand via `expandedToolIds: Set<string>` (`transcriptController.ts:84`, `burstAndRenderables.ts:406-437`), **but**:
  - `CollapsedReadSearchGroup` renderables (`createCollapsedReadSearchGroupRenderable`) have **no `onToggleExpand` handler** — the only way to inspect a collapsed read burst is global `Ctrl+O`, which explodes *every* thinking block, burst, and tool output across the entire transcript at once.
  - There is no keyboard focus / navigation between tool blocks (e.g. `Tab`/`Shift+Tab` or `j`/`k` in transcript focus mode + `Enter`/`Space` to toggle one block or group).
- **What `grok-build` Does Better:** Tracks `expanded_entries: HashSet<EntryId>` and `expanded_groups: HashSet<EntryId>` independently, supports 3-state expansion (`Collapsed` → `Preview` → `Expanded`), and lets keyboard-only users jump between tool entries/groups and toggle them locally.
- **Proposed Change in `Psionic Code`:**
  - Add `expandedGroupIds: Set<string>` alongside `expandedToolIds` in `ChatAppToolStreamManager` / `TuiSessionState`, and wire `onToggleExpand` on `createCollapsedReadSearchGroupRenderable` (matching `createToolCallRenderable`).
  - Support a 3-state expansion cycle (`collapsed` → `preview` → `expanded`) on `ToolRenderContext` (`expansionMode: "collapsed" | "preview" | "expanded"`), keeping `Ctrl+O` as the global override.
  - Add keyboard focus cycling for tool cards/groups when the transcript pane has focus (`Enter` / `Space` toggles the focused tool or burst group).

### `GB-03` (`P1`) — Visual Hierarchy & Settled-Tool Muting

- **Current State in `Psionic Code`:** Every completed tool call renders its header in bold `theme.text.primary` (`createToolCallRenderable`, `burstAndRenderables.ts:449`) at the exact same typographic weight as currently running tools and assistant prose. In a turn with 10 tool calls, the transcript becomes visually flat.
- **What `grok-build` Does Better:** `mute_when_collapsed` (`scrollback/types.rs:136`) dims completed, collapsed tool headers and detail lines (while preserving full accent/error contrast on running, awaiting-approval, warning, and error states). It also distinguishes decorative panel fills (`with_panel_background`) from semantic shading (`with_background`, such as diff tints).
- **Proposed Change in `Psionic Code`:**
  - In `createToolCallRenderable`, render settled + collapsed `success` tool headers with slightly softened weight/color (`theme.text.secondary` name, `theme.text.muted` args) while keeping `running`, `awaiting-approval`, `error`, `warning`, and `expanded` tools at full `bold(fg(theme.text.primary))` prominence.
  - Gate behind a theme token (`theme.tool.settledHeaderFg`) so light, dark, and mono themes stay legible and WCAG-clean.

### `GB-04` (`P0`) — Description-First `Bash` Headers & `cd <cwd> &&` Normalization

- **Current State in `Psionic Code`:** `renderBashTool` (`apps/psionic-code/src/tui/renderers/shellRenderers.ts:143-146`) ignores any `description` argument and always formats `Bash(<first 100 chars of raw command>)`. Long compound commands (`cd /Users/.../work/openagents && pnpm --dir apps/psionic-code test:local 2>&1 | tail -n 40`) truncate before the interesting part.
- **What `grok-build` Does Better:** `ExecuteToolCallBlock` (`execute.rs:791-866`) implements:
  1. `header_display` normalization that strips redundant leading `cd <workspace_cwd> &&` prefixes in the header while keeping the verbatim command for expansion.
  2. When a human `description` is present (e.g. `"Run unit test suite"`), renders the description as the primary header (stripping duplicate leading `"Run "` / `"Running "` words), hides the raw `$ command` line while collapsed, and displays `$ <command>` cleanly as a second line when running or expanded.
- **Proposed Change in `Psionic Code`:**
  - Add a pure `formatBashHeaderDisplay(command: string, cwd?: string)` helper in `shellRenderers.ts` that strips redundant `cd <cwd> &&` / `cd "<cwd>" &&` prefixes for display only.
  - Support optional `description` arg in `renderBashTool`: when collapsed & settled, show `Bash(Run unit tests)` (or `Run unit tests`); when running or expanded (`ctx.verbose` / `isExpanded`), render `$ <full command>` on the first detail row before stdout/stderr.

### `GB-05` (`P0`) — ANSI SGR Color Preservation & `\r` Progress Collapsing in `BashTailBuffer`

- **Current State in `Psionic Code`:** `BashTailBuffer.pushLine` (`shellRenderers.ts:54-62`) strips only a single trailing `\r` (`text.endsWith("\r") ? text.slice(0, -1) : text`) and emits plain strings (`makeLine(gutter, entry.text, "secondary")`). Two real-world artifacts occur:
  1. Raw ANSI escape codes (e.g. `\x1b[32mPASS\x1b[0m` from `vitest`, `cargo`, `pytest`, `rg --color=always`) either render as garbled escape text or must be stripped to monochrome.
  2. Carriage-return progress updates (`Downloading 10%\rDownloading 20%\rDownloading 100%`) pollute the line buffer instead of overwriting the active line cleanly.
- **What `grok-build` Does Better:** Parses ANSI SGR sequences into styled terminal spans and simulates `\r` line-overwrite semantics before committing rows, so test suites, build bars, and colored compiler diagnostics look native inside tool cards.
- **Proposed Change in `Psionic Code`:**
  - Add a bounded, zero-dependency `parseAnsiSgrToStyledText(line: string, fallbackFg: string, theme: PsionicThemeTokens): StyledText` converter (handling standard 16-color, 256-color, 24-bit RGB, bold/dim/italic/underline/reset, and safely stripping non-SGR CSI/OSC control sequences so untrusted tool output can never spoof terminal escape sequences!).
  - Teach `BashTailBuffer.append` to interpret bare `\r` (not followed by `\n`) as overwriting the current partial line in place, preventing progress-bar spam while preserving exact byte stats.
  - Add a concise settled footer line when a command produces output or non-zero exit (e.g. `Exit 1 · 2.4s · +42 lines (click or ctrl+o to expand)`).

### `GB-06` (`P1`) — Multi-Edit Coalescing, File-Lifecycle Badges & Match-Failure Context

- **Current State in `Psionic Code`:** `diff.ts` already provides Myers `O(ND)`, `< 0.4` word diffing, `width > 120` split diffs, and `VirtualPatchDiff`. However, when an agent runs 4 sequential `edit` calls on the same file, `Psionic Code` renders 4 separate `Edit(foo.ts)` cards with repeated headers, and failed `edit` calls (`oldString not found`) render raw error text without showing the attempted snippet or nearby context.
- **What `grok-build` Does Better:** `edit.rs` distinguishes `Create` / `Modify` / `Delete` / `Rename` operations visually, renders multi-hunk edits against the same file cleanly, and formats match-failure diagnostics clearly inside the block.
- **Proposed Change in `Psionic Code`:**
  - Add semantic badges on `renderWriteTool` / `renderEditTool` (`Created`, `Overwritten`, `Multi-replace`) and optional coalescing of adjacent successful `edit` calls to the same `filePath` when collapsed (showing combined `+N / -M` stats and expanding into all hunks).
  - Upgrade `renderReadTool` verbose code output (`fileDiffRenderers.ts:189-206`) to optionally use OpenTUI's tree-sitter `CodeRenderable` (matching `diff.ts` & `markdown.ts`) with `buildSyntaxTintedLine` kept as the zero-latency fallback.

### `GB-07` (`P1`) — Tighten `split-footer` Native Scrollback Tool Commit Lifecycle

- **Current State in `Psionic Code`:** `apps/psionic-code/src/tui/splitFooter/scrollbackStream.ts` maintains a single active `ScrollbackSurface` and commits progressive rows for markdown, text, and tool streams. However, tool cards that start as `running` (e.g. a streaming `Bash` tail or a growing `CollapsedReadSearchGroup`) need strict separation between transient live chrome (500ms blink dot, `(ctrl+b to run in background)`, rolling tail) and the immutable final row written into native terminal scrollback.
- **What `grok-build` Does Better:** `xai-grok-pager-minimal` separates `live.rs` (bottom ephemeral viewport) from `commit.rs` (append-only native scrollback), guarantees a tool block is committed *at most once* after settlement, and automatically strips decorative panel backgrounds (`with_panel_background`) on commit so native scrollback blends seamlessly with the user's terminal theme.
- **Proposed Change in `Psionic Code`:**
  - Audit and enforce the single-commit invariant in `splitFooter/scrollbackStream.ts` for `tool-result` and `tool-group` commits: keep active `Bash` tails and active `CollapsedReadSearchGroup`s in the live surface/footer, commit the settled representation once upon completion/burst-flush, and strip any decorative box fills in `split-footer` mode while keeping semantic diff tints.

### `GB-08` (`P1`) — Zero-Rebuild Blink Ticks & Width-Keyed `ToolRenderPlan` Memoization

- **Current State in `Psionic Code`:** Every 500ms tick of `BlinkingIndicatorController` (`renderShared.ts:625`) or incremental `Bash` stdout chunk triggers `paintSingleWrapper` / `paintBurstWrapper` in `transcriptController.ts`, which destroys the entire `BoxRenderable` subtree via `RenderSlot` (`destroyRecursively()`) and rebuilds every child `TextRenderable` from scratch.
- **What `grok-build` Does Better:** Caches rendered `DisplayLine` rows per entry keyed by `(width, expansion, theme_gen, content_version)` (`entry_renderer.rs`). Animation ticks only re-style the active indicator cell; terminal resizes only re-wrap visible entries on demand.
- **Proposed Change in `Psionic Code`:**
  - Keep a direct reference to the header dot `TextRenderable` (matching the existing `ToolTreeRow` pattern at `transcriptController.ts:51`) so `BlinkingIndicatorController` ticks mutate `dot.fg = nextColor` in `O(1)` with **zero** subtree destruction/recreation.
  - Memoize `renderToolCall(input, ctx)` results by `(input, ctx.verbose, ctx.maxWidth, ctx.theme)` via a `WeakMap<ToolRenderInput, CachedPlan>` so resize/scroll/toggle repaints skip recomputing Myers diffs and syntax tokenization for unchanged completed tools.

---

## Part IV — Prioritized Implementation Roadmap (Epic [`#14865`](https://github.com/OpenAgentsInc/openagents/issues/14865))

| ID | Issue | Priority | Scope & Target Files (`apps/psionic-code/src/tui/`) | Est. Effort | Verification Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`GB-04`** | [`#14860`](https://github.com/OpenAgentsInc/openagents/issues/14860) | **P0** | Description-first `Bash` header + `cd <cwd> &&` stripping (`renderers/shellRenderers.ts`) | Small (`~0.5d`) | Unit tests for header normalization, collapsed-with-desc vs expanded, multiline flattening |
| **`GB-05`** | [`#14861`](https://github.com/OpenAgentsInc/openagents/issues/14861) | **P0** | Safe ANSI SGR → `StyledText` parser + `\r` overwrite handling in `BashTailBuffer` (`renderers/shellRenderers.ts`, `renderers/ansiSgr.ts`) | Medium (`~1d`) | Unit + PBT tests (no control-seq injection, `\r` progress collapse, 16/256/RGB SGR fidelity) |
| **`GB-02`** | [`#14858`](https://github.com/OpenAgentsInc/openagents/issues/14858) | **P0** | Per-group `expandedGroupIds` click toggle + 3-state expansion + keyboard focus navigation (`transcriptController.ts`, `renderers/burstAndRenderables.ts`, `keymap.ts`) | Medium (`~1.5d`) | Interactive TUI + Tear state-machine test verifying per-group toggle independent of `Ctrl+O` |
| **`GB-01`** | [`#14857`](https://github.com/OpenAgentsInc/openagents/issues/14857) | **P0** | Generalize burst grouping (`web` category, `ExpandedByVerb`) + `partitionSettledToolRuns()` for long completed non-edit tool sequences (`renderers/burstAndRenderables.ts`) | Medium (`~1.5d`) | Unit + Tear PBT verifying errors/edits/running calls are never hidden |
| **`GB-08`** | [`#14864`](https://github.com/OpenAgentsInc/openagents/issues/14864) | **P1** | `O(1)` in-place blink dot updates + `WeakMap` `ToolRenderPlan` cache (`transcriptController.ts`, `renderers/registry.ts`) | Small (`~0.5d`) | Benchmark + leak test verifying zero `destroyRecursively` calls on 500ms blink ticks |
| **`GB-03`** | [`#14859`](https://github.com/OpenAgentsInc/openagents/issues/14859) | **P1** | Settled-tool visual muting tokens (`theme.ts`, `renderers/burstAndRenderables.ts`) | Small (`~0.5d`) | Theme contrast check across dark/light/mono themes + visual TUI snapshot |
| **`GB-06`** | [`#14862`](https://github.com/OpenAgentsInc/openagents/issues/14862) | **P1** | Same-file multi-edit coalescing, create/delete badges & optional tree-sitter `Read` verbose view (`renderers/fileDiffRenderers.ts`, `diff.ts`) | Medium (`~1d`) | Unit tests on multi-edit sequences, failed-match banners, and `Read` verbose rendering |
| **`GB-07`** | [`#14863`](https://github.com/OpenAgentsInc/openagents/issues/14863) | **P1** | Single-commit `split-footer` tool lifecycle + decorative-bg stripping (`splitFooter/scrollbackStream.ts`) | Medium (`~1d`) | Split-footer PTY test verifying zero duplicate headers/rows across live → settled transitions |

### Recommended Execution Order

1. **Wave 1 (Immediate UX Win, Zero Risk):** `GB-04` (description-first `Bash` headers) + `GB-05` (ANSI SGR & `\r` handling) + `GB-08` (`O(1)` blink dot mutation + `ToolRenderPlan` memoization). These directly eliminate the highest-frequency visual annoyances in real coding sessions (`vitest`/`cargo` monochrome/garbled output, truncated `cd ... &&` bash headers, and 500ms tree churn).
2. **Wave 2 (Progressive Disclosure & Calm Transcript):** `GB-02` (per-group toggle + keyboard block focus) + `GB-01` (generalized burst & settled-run collapsing) + `GB-03` (settled-tool visual muting). Together, these deliver `grok-build`'s signature scannable transcript density.
3. **Wave 3 (Diff & Native-Scrollback Polish):** `GB-06` (multi-edit coalescing + tree-sitter `Read`) + `GB-07` (`split-footer` single-commit tool hardening).
