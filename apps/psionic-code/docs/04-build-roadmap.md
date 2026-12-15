# 04 — Ordered Build Roadmap

Build Psionic Code strictly **bottom-up** so each phase delivers a real, verified, runnable increment without dead code or untestable mega-files. Every phase gates on `pnpm --dir apps/psionic-code check`, `pnpm --dir apps/psionic-code test`, `pnpm effect:diagnostics:psionic-code`, and `pnpm lint`.

---

## Phase 0 — Package Scaffold & Layer 0–1 Contracts _(Complete)_

**Goal:** Register `@openagentsinc/psionic-code` in the root pnpm workspace with clean Effect v4 contracts and a zero-heavy-import CLI entrypoint.

- **Deliverables:**
  - `apps/psionic-code/package.json`, `tsconfig.json`, `vitest.config.ts`, `README.md`, `docs/`
  - [`src/contracts/ids.ts`](../src/contracts/ids.ts) — Branded `SessionId`, `TurnId`, `AgentId`, `ToolCallId`, `TaskId`
  - [`src/contracts/tool.ts`](../src/contracts/tool.ts) — Fail-closed `defineTool()` + cache-stable `assembleToolPool()`
  - [`src/contracts/permission.ts`](../src/contracts/permission.ts) — 6 modes, 11-tag `PermissionDecisionReason`, bypass-immune `evaluatePermission()`
  - [`src/contracts/command.ts`](../src/contracts/command.ts) — `prompt | local | local-tui` command descriptors + `parseSlashCommand()`
  - [`src/cli.ts`](../src/cli.ts) — Instant `--version` / `--help` fast paths
- **Verification:** `pnpm --dir apps/psionic-code check && pnpm --dir apps/psionic-code test` + real CLI subprocess execution.

---

## Phase 1 — Settings Cascade, FileStateCache & Hook Pipeline (Layers 0 & 4)

**Goal:** Lock down configuration, stale-edit safety, and lifecycle interception before connecting a live model.

- **Build:**
  1. `src/config/settings.ts` — Layered Effect `Config` loader (`policy` > `cli` > `.psionic/settings.local.json` > `.psionic/settings.json` > `~/.openagents/psionic-code/settings.json`) with `Schema` decoding.
  2. `src/runtime/fileStateCache.ts` — Path-normalized, byte-bounded LRU cache tracking `mtimeMs` and `isPartialView` (bridging to `@openagentsinc/agent` `editGrounding.ts`).
  3. `src/hooks/hookRunner.ts` — Typed Effect service running `PreToolUse`, `PostToolUse`, `PostToolBatch`, `UserPromptSubmit`, `Stop`, and `PreCompact` hooks with SSRF-guarded HTTP webhooks and fail-closed `onFailure: "block"` support.
  4. `src/tools/builtin.ts` — Core workspace tools (`Read`, `Edit`, `Write`, `Glob`, `Grep`, `Bash`) registered via `defineTool()` with explicit `isReadOnly` / `isConcurrencySafe` flags and `<persisted-output>` disk spilling for oversized outputs.
- **Verification:** Vitest unit tests + `@anomaly/tear` property tests (`@anomaly/tear/pbt/vitest`) verifying permission bypass immunity, `assembleToolPool()` prefix invariance under arbitrary MCP insertions, and `FileStateCache` byte-eviction invariants.

---

## Phase 2 — Agent Engine, Streaming Tool Execution & Headless `-p` Mode (Layers 2 & 8)

**Goal:** Deliver the **first end-to-end working coding agent** over headless CLI (`psionic-code -p "..."`), powered by Psionic and `@openagentsinc/agent`.

- **Build:**
  1. `src/cli/{spec,runtime}.ts` — Upgrade `src/cli.ts` to OpenCode's lazy `effect/cli` `Spec` + `Runtime.handlers` pattern (`() => import(...)` per subcommand), global `--standalone` / `--server` / `--print-logs` flags, `NO_PROXY` loopback guard, and `ShutdownDeadline` finalizers.
  2. `src/engine/toolBatcher.ts` — Concurrent-read / serial-write `StreamingToolExecutor` using Effect `Scope` + `Fiber`, emitting results in strict tool-call arrival order while executing read-only tools as soon as their `tool_use` blocks stream in.
  3. `src/engine/sessionService.ts` & `src/modes/server.ts` — Thin Effect `Context.Service` wrapping `@openagentsinc/agent` (`OpenAgentsEngine.ts`, `psionicProviderPlugin.ts`, `prefixStability.ts`, `loopBreaker.ts`, `streamLoopGuard.ts`) into a clean `Stream<TurnEvent, TurnError>` with explicit `TurnTerminal` reasons, plus managed-daemon / `--standalone` / `--server` connection resolution so Layer 7 stays a strict thin client.
  4. `src/runtime/transcript.ts` — Append-only JSONL session persistence (`~/.openagents/psionic-code/sessions/<id>.jsonl`) recording `parentUuid` chains and exact prompt/tool snapshots for cache-preserving `--resume`.
  5. `src/modes/headless.ts` — Wire `-p` / `--print` with plain text and `--output-format stream-json` NDJSON streaming (`control_request` / `control_response` / `stream_event`).
- **Verification:**
  - `@anomaly/tear` model test driving `toolBatcher` + `sessionService` across concurrent rounds, aborts, and hook rewrites.
  - **Real E2E:** Run `psionic-code -p "inspect package.json and summarize scripts"` against a live Psionic (or configured cloud) endpoint in a scratch repo and verify streaming output, tool execution, JSONL persistence, and `--resume`.

---

## Phase 3 — Context Survival, Memory, MCP, LSP & Subagents (Layers 3, 5 & 6)

**Goal:** Make Psionic Code hold up on long-horizon, multi-hour engineering sessions.

- **Build:**
  1. **Compaction pipeline** (`src/engine/compaction.ts`) — Wire tool-result disk spill → history snip → microcompact → `@openagentsinc/agent` `speculativeCompaction.ts` / `compactionBuilder.ts` with a 3-failure circuit breaker and idle-cache compaction before TTL expiry.
  2. **Memory & rules** (`src/runtime/memory.ts`) — Discover hierarchical `AGENTS.md` / `CLAUDE.md` files (loaded lazily when subdirectories are read/edited) + `@openagentsinc/agent` `verifiedMemory.ts` with latency-hiding prefetch during LLM streaming.
  3. **Dynamic capabilities** (`src/integrations/mcp.ts`, `lsp.ts`, `skills.ts`) — Wire `@openagentsinc/agent` `mcp/` + `lspNamespace.ts`, add `ToolSearch` deferred schema loading (`shouldDefer: true`), and load Markdown skills from `.psionic/skills/`.
  4. **Tasks, forked subagents & worktrees** (`src/agents/subagent.ts`, `src/agents/taskRuntime.ts`) — Unified Effect-scoped background task registry with disk-tailed output offsets, cache-sharing forked subagents (freezing `renderedSystemPrompt`), and Git worktree isolation for parallel edits.
- **Verification:** `@anomaly/tear` concurrency test for background task teardown (zero leaked child processes on `Scope` close) + live E2E test spawning a forked subagent and triggering `/compact` and `/rewind`.

---

## Phase 4 — Zero-React `@opentui/core` Terminal UI & Interactive REPL (Layer 7)

**Goal:** Deliver the signature interactive terminal experience—fast, flicker-free, keyboard-first, and native-scrollback friendly—adapting the strongest patterns from `anomalyco/opencode` ([05-opencode-study-and-adaptations.md](05-opencode-study-and-adaptations.md)).

- **Build (Phase 4a — Split-Footer Native Scrollback, zero JSX):**
  1. `src/tui/theme.ts` & `src/tui/keymap.ts` — Effect `Schema` semantic theme tokens (`text.feedback`, `formfield`, `action`, `diff`, `markdown`, `syntax`, `surface`) with OKLCH helpers and auto light/dark palette detection, plus declarative `@opentui/keymap` layers (`global`, `composer`, `permission`, `dialog`).
  2. `src/tui/lifecycle.ts` & `src/tui/scrollback.ts` — `@opentui/core` `CliRenderer` in `screenMode: "split-footer"`, deferred paint-before-connect entry splash, `ScrollbackSurface` with streaming `MarkdownRenderable` + Tree-sitter `CodeRenderable` (`commitRows()` into native terminal scrollback), and ordered shutdown (`passthrough` → `main-screen` → `destroy`).
  3. `src/tui/footer/` — Sticky interactive footer panels: multi-line composer with slash-command & `@file` autocomplete, inline permission approval bar (Allow Once / Allow Always / Deny / Edit Mode), subagent selector, status line (active model, Psionic backend, context %, prompt-cache hit rate, USD credit cost), and pure-functional Vim motion state machine (`src/tui/vim.ts`).
  4. `src/tui/repl.ts` & `src/tui/storybook/` — Thin TUI client subscribed to `PsionicSessionService` over SSE/RPC, queued prompts during active turns, two-press Ctrl-C abort-draft-vs-exit choreography, all built-in slash commands (`/model`, `/compact`, `/permissions`, `/resume`, `/rewind`, `/mcp`, `/usage`, `/status`), and fixture-driven `PSIONIC_STORY=<id>` live Storybook stories.
- **Build (Phase 4b — Optional Fullscreen Alt-Screen):** 5. `/tui fullscreen` shell with multi-tab sessions, resizable split panes, copy-on-select, OSC link clicks, and slot-based TUI plugin mounts (using `@opentui/core` renderables or package-scoped `@opentui/solid` JSX).
- **Verification:**
  - Headless TUI simulation tests (deterministic fixture recording/replay covering narrow `80×24` and wide `140×40` layouts, streaming markdown commits, permission footer flows, and Vim motions) + live Storybook inspection.
  - **Real E2E:** Drive the real interactive binary inside a PTY (`node-pty` / `script`), exercising deferred paint-before-connect boot, typing, slash autocomplete, streaming turn, permission keypress, resize (`SIGWINCH`), and clean exit with restored terminal state.

---

## Phase 5 — ACP/MCP Server Modes, Workflows & Code Mode (Layers 5, 6 & 8)

**Goal:** Turn Psionic Code into a composable platform for editors, CI runners, and multi-agent workflows.

- **Build:**
  1. `src/modes/acp.ts` — Expose Psionic Code over `@openagentsinc/effect-acp` (stdio/HTTP/WS) so IDEs and OpenAgents Desktop can drive it natively.
  2. `src/modes/mcpServer.ts` — Run `psionic-code mcp serve` to expose Psionic Code's tools and subagents to external MCP clients.
  3. `src/workflows/` — Deterministic replayable multi-agent workflows (`agent` / `parallel` / `pipeline` / `phase` + `journal.jsonl` replay on resume).
  4. `src/codemode/` — Opt-in Code Mode via `@opencode/codemode`, routing every scripted inner tool call back through `evaluatePermission()` and `hookRunner`.
- **Verification:** ACP TCK conformance tests via `@openagentsinc/effect-acp`, live MCP client round-trip test, and resumable workflow journal replay test.
