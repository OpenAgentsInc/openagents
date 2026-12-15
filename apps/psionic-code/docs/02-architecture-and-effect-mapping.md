# 02 — Architecture & Effect v4 Mapping

Psionic Code adopts the same **9-layer bottom-up dependency discipline** proven in production coding agents—where lower layers hold stable data contracts and upper layers hold replaceable policies and UI—expressed natively in **Effect v4**.

---

## 1. The Nine-Layer Stack

```text
+-----------------------------------------------------------------------------+
| LAYER 8: CLI ENTRYPOINTS, COLD START & WIRE PROTOCOLS                       |
| effect/cli Spec + Lazy Dynamic Handlers (instant --version/--help)          |
| Managed Server / --standalone / --server | Headless (-p) | ACP & MCP Server |
+-----------------------------------------------------------------------------+
| LAYER 7: ZERO-REACT OPENTUI TERMINAL UI & INPUT ENGINE                      |
| @opentui/core split-footer (native scrollback + sticky interactive footer)  |
| Optional Fullscreen Alt-Screen | @opentui/keymap Layers | Effect Theme API  |
| Streaming Markdown/Tree-Sitter Diffs | Permission Footer | Live Storybook   |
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

## 3. Terminal UI Architecture (Layer 7): Zero-React `@opentui/core` + Effect v4

_(Updated after studying `anomalyco/opencode` — full analysis in [05-opencode-study-and-adaptations.md](05-opencode-study-and-adaptations.md).)_

### Why NOT React/Ink Inside This Monorepo

- Root [`vite.config.ts`](../../../vite.config.ts) intentionally strips React/JSX lint plugins because OpenAgents standardizes on pure TypeScript / Effect v4 without React.
- Pulling React + `react-reconciler` + a forked Ink runtime adds ~90+ files of reconciliation complexity, memoization traps, and cold-start overhead.

### Recommended Psionic Code TUI Architecture (`@opentui/core` + Effect)

Rather than hand-rolling a 2D cell buffer, wide-Unicode width engine, Kitty keyboard parser, and Tree-sitter syntax renderer from scratch, adopt **`@opentui/core`** and **`@opentui/keymap`** (MIT, proven in `anomalyco/opencode`) driven by our Effect v4 runtime:

1. **Thin Client / Managed Server Boundary:** Following OpenCode's strict DAG (`Schema` → `Core`/`Protocol` → `Server`; `Client` depends only on `Schema` & `Protocol`), the TUI never imports engine internals directly. It connects to a local managed server (`--standalone` for private runs, `--server <url>` for remote attach) over typed Effect RPC / ACP / SSE, with transparent reconnect.
2. **Primary Mode — Native-Scrollback Split-Footer (`screenMode: "split-footer"`):**
   - Uses `@opentui/core`'s `ScrollbackSurface`, `MarkdownRenderable`, `CodeRenderable` (Tree-sitter), and `ImageRenderable` so completed markdown blocks and tool outputs commit straight into the terminal's **native scrollback** (`commitRows()`), preserving native copy/paste and scrollback search.
   - Keeps a live sticky interactive footer (`prompt`, `permission`, `command` autocomplete, `form`, `subagent` picker) pinned to the bottom rows.
   - Uses **deferred paint-before-connect boot**: renders the entry splash and ready composer immediately while resolving the session, model catalog, and Psionic backend asynchronously.
   - Works in plain `.ts` with **zero JSX** required.
3. **Secondary Mode — Fullscreen Alt-Screen (`/tui fullscreen`):**
   - Optional multi-tab sessions, mouse-draggable split panes, and command palette built with `@opentui/core` renderables (or package-scoped `@opentui/solid` JSX isolated to `apps/psionic-code/tsconfig.json`, still zero React).
4. **Effect-Schema Semantic Theme Tokens & Layered Keymaps:**
   - Define themes in Effect `Schema` by semantic role (`text.feedback`, `background.feedback`, `formfield`, `action`, `diff`, `markdown`, `syntax`, `surface`) with OKLCH helpers and automatic light/dark palette detection — zero raw color literals in components.
   - Manage keyboard shortcuts as declarative `@opentui/keymap` layers (`global`, `composer`, `permission`, `dialog`) that auto-populate the help overlay and command palette.
5. **Live TUI Storybook & Headless Simulation:**
   - Ship fixture-driven `PSIONIC_STORY=<id>` stories rendering real production components plus a deterministic headless simulation harness alongside `@anomaly/tear` model tests.
