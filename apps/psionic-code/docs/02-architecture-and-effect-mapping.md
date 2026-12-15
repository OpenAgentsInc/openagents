# 02 — Architecture & Effect v4 Mapping

Psionic Code adopts the same **9-layer bottom-up dependency discipline** proven in production coding agents—where lower layers hold stable data contracts and upper layers hold replaceable policies and UI—expressed natively in **Effect v4**.

---

## 1. The Nine-Layer Stack

```text
+-----------------------------------------------------------------------------+
| LAYER 8: CLI ENTRYPOINTS, COLD START & WIRE PROTOCOLS                       |
| src/cli.ts (zero-heavy-import --version/--help) -> dynamic mode dispatch    |
| Interactive TUI REPL | Headless Print/NDJSON (-p) | ACP & MCP Server Modes  |
+-----------------------------------------------------------------------------+
| LAYER 7: ZERO-REACT EFFECT TERMINAL UI & INPUT ENGINE                       |
| 2D Cell Screen Buffer + ANSI Diff Flush | Scrollback Virtualization         |
| Streaming Markdown/Diffs | Tool Timelines | Permission Modals | Keybindings |
+-----------------------------------------------------------------------------+
| LAYER 6: CONCURRENCY, BACKGROUND TASKS, SUBAGENTS & WORKFLOWS               |
| Scoped Effect Fibers | Disk-Tailed Task Outputs | Cache-Sharing Fork Agents |
| Git Worktree Isolation | Cross-Session Messaging | Deterministic Workflows  |
+-----------------------------------------------------------------------------+
| LAYER 5: DYNAMIC CAPABILITIES & INTEGRATIONS                                |
| MCP Clients (stdio/HTTP/WS) | Deferred ToolSearch | Skills & Plugins | LSP  |
+-----------------------------------------------------------------------------+
| LAYER 4: SAFETY, PERMISSIONS, SANDBOX & LIFECYCLE HOOKS                     |
| Closed 11-Tag PermissionDecisionReason | Bypass-Immune Rule Evaluation      |
| OS Sandbox + Shell AST Checks | Ordered Hooks (shell/HTTP/prompt/function)  |
+-----------------------------------------------------------------------------+
| LAYER 3: LONG-HORIZON CONTEXT & MEMORY                                      |
| Multi-Stage Compaction (spill -> snip -> microcompact -> summary + 3x CB)   |
| AGENTS.md / Project Rules | Verified Auto-Memory | Idle/Speculative Compact |
+-----------------------------------------------------------------------------+
| LAYER 2: THE AGENT ENGINE (PROMPT -> STREAM -> TOOLS -> LOOP)               |
| Session Envelope + Effect Stream Turn State Machine                         |
| Static/Dynamic Cache Boundary | StreamingToolExecutor (read|| / write seq)  |
+-----------------------------------------------------------------------------+
| LAYER 1: CORE CAPABILITY & INPUT CONTRACTS                                  |
| Fail-Closed ToolContract + Partitioned Tool Pool | Command (prompt/local/ui)|
+-----------------------------------------------------------------------------+
| LAYER 0: LEAF ATOMS & EFFECT PRIMITIVES                                     |
| Branded Schema IDs | SubscriptionRef State | Effect Cache | FileStateCache  |
+-----------------------------------------------------------------------------+
```

---

## 2. Durable Seams Worth Preserving (Effect v4 Crosswalk)

Eight months of production evolution in modern coding agents showed that **data contracts** survive while policies and placements move. Psionic Code locks down those exact seams in Effect v4:

| Durable Seam                                | Imperative Pattern                                                                                                       | Psionic Code Effect v4 Implementation                                                                                                                                                      |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Branded Identity**                        | Manual TypeScript brand helpers                                                                                          | `Schema.NonEmptyString.pipe(Schema.brand("SessionId"))` ([`src/contracts/ids.ts`](../src/contracts/ids.ts))                                                                                |
| **Fail-Closed Tool Contract**               | `buildTool()` defaulting `isConcurrencySafe=false`, `isReadOnly=false`, `backgrounding="never"`, `remoteExecution=false` | `defineTool()` + `ToolContract` with Effect `Schema` inputs (zero Zod) ([`src/contracts/tool.ts`](../src/contracts/tool.ts))                                                               |
| **Cache-Stable Tool Pool**                  | Separate lexicographic sort of built-in vs. MCP tools                                                                    | `assembleToolPool()` disjoint partitions ([`src/contracts/tool.ts`](../src/contracts/tool.ts))                                                                                             |
| **Static/Dynamic Prompt Split**             | Explicit dynamic boundary marker + memoized static prefix                                                                | `@openagentsinc/agent` [`prefixStability.ts`](../../../packages/agent/src/harness/prefixStability.ts) + [`prefixFingerprint.ts`](../../../packages/agent/src/harness/prefixFingerprint.ts) |
| **Streaming Turn Loop**                     | `AsyncGenerator<Event, Terminal>` + manual `AbortController`                                                             | `Stream.Stream<TurnEvent, TurnError>` + `Data.TaggedEnum` `TurnTerminal` + `Scope`/`Fiber` interruption                                                                                    |
| **Concurrent-Read / Serial-Write Batching** | Hand-rolled `all(maxConcurrency)` generator mux + ordered context replay                                                 | `Effect.forEach(..., { concurrency })` for read-only batches, sequential `Effect.forEach` for mutating calls, pure ordered state fold                                                      |
| **Retries & Fallbacks**                     | Imperative `withRetry` loop + nested catch blocks                                                                        | `Effect.retry` with `Schedule.exponential` + jitter + `Schema.TaggedError` provider fallback chain                                                                                         |
| **Process / Session / Turn State**          | `bootstrap/state.ts` + custom 34-line store + mutable loop state                                                         | Scoped `Context.Service` / `Layer` (process), `SubscriptionRef` (session/TUI), immutable per-turn fiber state                                                                              |
| **Bypass-Immune Permissions**               | 11-tag `PermissionDecisionReason`, explicit deny > mode                                                                  | `Schema.TaggedUnion` `PermissionDecisionReason` + `evaluatePermission()` ([`src/contracts/permission.ts`](../src/contracts/permission.ts))                                                 |
| **Lifecycle & Cleanup**                     | Global `cleanupRegistry` array                                                                                           | `Effect.acquireRelease` tied to `Scope` so child PTYs, worktrees, and MCP transports cannot leak                                                                                           |
| **Concurrency Verification**                | Manual integration runs                                                                                                  | `@anomaly/tear` property + deterministic fiber-schedule model tests                                                                                                                        |

---

## 3. Terminal UI Architecture (Layer 7): Zero-React Effect TUI

### Why NOT React/Ink Inside This Monorepo

- Root [`vite.config.ts`](../../../vite.config.ts) intentionally strips React/JSX lint plugins because OpenAgents standardizes on pure TypeScript / Effect v4 without React.
- Pulling React + `react-reconciler` + a forked Ink runtime adds ~90+ files of reconciliation complexity, memoization traps, and cold-start overhead.

### Recommended Psionic Code TUI Architecture

Build a lean, purpose-built **Effect-native ANSI cell renderer** (`src/tui/`):

1. **State source:** A single `SubscriptionRef<ReplViewState>` updated by the turn `Stream`, background task registry, and terminal input fiber.
2. **2D Cell Screen Buffer (`src/tui/screen.ts`):** Pure-TS `Screen` (`width × height` cells with graphemes, wide-char width, fg/bg RGB/ANSI styles) + double-buffered diff emitter that writes minimal synchronized-output (`CSI ? 2026 h/l`) ANSI patches at ≤60 FPS (coalescing streaming text deltas every 33–100 ms to avoid CPU burn).
3. **Alt-Screen + Classic Modes:** Fullscreen flicker-free alt-screen with virtualized scrollback by default, with a `--classic` / `/tui classic` fallback for dumb terminals or piped sessions.
4. **Input Engine (`src/tui/input.ts`):** Raw-mode stdin parser handling CSI/SS3/Kitty keyboard protocols, bracketed paste, mouse wheel/selection, contextual keybindings, and a pure-functional Vim motion state machine (`src/tui/vim.ts`).
5. **Layout & Styling:** Clean monochrome/darklit terminal aesthetic matching Psionic Code's high-contrast palette (`#000000` / terminal native background, crisp borders, dim metadata, semantic diff greens/reds, compact tool-call rows, zero third-party branding).

If full flexbox layout ever proves necessary beyond vertical/split panes, pure-TS box constraints (flex-column, fixed header/footer, weighted split panes) cover 100% of a coding agent TUI in <300 lines without needing Yoga WASM.
