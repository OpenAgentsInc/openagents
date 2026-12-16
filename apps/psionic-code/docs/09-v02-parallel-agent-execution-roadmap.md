# 09 — Psionic Code v0.2 Max-Parallelization Multi-Agent Execution Roadmap

> **Purpose:** Turn [07-round-2-parity-gap-analysis.md](07-round-2-parity-gap-analysis.md) and [08-v02-local-only-audit.md](08-v02-local-only-audit.md) into a **zero-collision, maximum-parallelism swarm schedule** so up to **10 autonomous agents** can close every v0.2 gap ASAP without stepping on each other's files or drowning in rebase conflicts.
> **Release Target:** **Psionic Code `v0.2.0`** — **Psionic-only local model inference**, **zero OpenAgents Cloud / BYOK / OTLP / Updater / Ollama / LM Studio / dev-only `tbench` shipped in npm binaries** (all preserved in-tree for `v0.3+` and dev builds), **no bash sandboxes**, and **full internet access** for `bash`, `webfetch`, `websearch`, MCP (stdio + HTTP/SSE + OAuth), HTTP hooks, and Hugging Face / PirateFace / NostrFace / Swarm / GitHub Release local Psionic downloads.

---

## 1. Concurrency Strategy: Why 5 Waves Beat 33 Sequential PRs

Almost every merge conflict in `apps/psionic-code` comes from **4 hot hub files**:
1. `src/tui/chatApp.ts`
2. `src/chat/session.ts`
3. `src/chat/commandRegistry.ts` (+ `src/contracts/command.ts`)
4. `src/cli.ts`

If 10 agents edit those 4 files concurrently, 9 of them waste cycles rebasing. Instead, this roadmap uses a **Build-Leaves-Then-Wire** DAG:
- **Wave 0 (1 agent — ~20 min):** Lands `R2-00` (v0.2 feature-flag DCE boundary + purity gate) AND defines clean leaf-module contracts (`modalPrimitives.ts`, `toolRenderers.ts`, `toastQueue.ts`) so Wave 1 agents never touch any hub file.
- **Wave 1 (10 parallel agents — ZERO shared files!):** Builds every P0/P1 engine, tool, diff, protocol, Vim, renderer, modal, LSP, MCP, hook, and diagnostics module as self-contained, unit-tested leaves.
- **Wave 2 (3 parallel hub integrators — ZERO shared files!):** Wires Wave 1 leaves cleanly into the 4 hub files (`2A` owns `cli.ts`, `2B` owns `session.ts` + `commandRegistry.ts`, `2C` owns `chatApp.ts`). **After Wave 2, v0.2 is already shippable as a rock-solid P0 daily driver!**
- **Wave 3 (8 parallel agents — ZERO shared files!):** Builds all remaining P1/P2 interactive modals, local Metal `/voice`, IDE companion bridge, ghost text/palettes, bundled skills, Task DAG, and notebooks as standalone leaf modules.
- **Wave 4 (2 parallel agents → Ship Gate):** Wires Wave 3 leaves + P3 polish (`4A`) and executes the real PTY + compiled-binary v0.2 Ship Gate (`4B`).

```mermaid
flowchart TD
  W0["Wave 0 (1 agent): W0 — v0.2 DCE Boundary, Purity Gate & Leaf Contracts"]

  subgraph W1 ["Wave 1 — 10 Parallel Leaf Agents (0% File Overlap)"]
    A1A["1A: Compaction, Failover & Microcompact"]
    A1B["1B: Bash CWD/AST, Image Read, Grep, Glob"]
    A1C["1C: Myers+Word Inline Diffs & Replay"]
    A1D["1D: Headless Bidirectional NDJSON"]
    A1E["1E: Vim, Kill-Ring, Pills, Autocomplete, History"]
    A1F["1F: Protocols, OSC 0/8/9/9;4, HUD, Themes"]
    A1G["1G: Tool Renderers, Bash Tail, Bursts, Toasts"]
    A1H["1H: Approval, Trust, Rewind, Plan, Question"]
    A1I["1I: MCP CLI/Resources + Stdio JSON-RPC LSP"]
    A1J["1J: Hooks, Worktree/TaskOut/Web + Context/Doctor"]
  end

  subgraph W2 ["Wave 2 — 3 Parallel Hub Integrators (Disjoint Hubs)"]
    A2A["2A: Hub cli.ts + settingsCascade.ts"]
    A2B["2B: Hub session.ts + commandRegistry.ts"]
    A2C["2C: Hub chatApp.ts (All P0 TUI Wiring)"]
  end

  subgraph W3 ["Wave 3 — 8 Parallel P1/P2 Leaf Agents (0% File Overlap)"]
    A3A["3A: /config 3-Tab, /model Slider, /perms, /tasks, /diff, /copy, /resume"]
    A3B["3B: /context, /doctor, ? Help, /btw, statusLine, /mcp Modal"]
    A3C["3C: OpenTUI Onboarding + Plugin CLI"]
    A3D["3D: P2 Modals + Safety Guards + Welcome Card"]
    A3E["3E: Local Metal /voice Push-to-Talk"]
    A3F["3F: IDE Companion Lockfile WS Bridge"]
    A3G["3G: Ghost Text, Palettes, Memory LLM, Bundled Skills"]
    A3H["3H: Task DAG, Teams, Notebooks, /stats, Completions"]
  end

  subgraph W4 ["Wave 4 — Final Wiring & v0.2 Ship Gate"]
    A4A["4A: Wave-3 Hub Wiring + P3 Polish"]
    A4B["4B: Live PTY E2E + Purity Receipt + v0.2 Release Gate"]
  end

  W0 --> W1
  W1 --> W2
  W2 --> W3
  W3 --> A4A
  A4A --> A4B
```

---

## 2. Hard Coordination Rules for Every Agent

1. **Isolated worktree per agent:** Each agent runs in its own worktree (`git worktree add ../oa-r2-<agent-id> origin/main`), never editing `/Users/christopherdavid/work/openagents`.
2. **Strict file-ownership lock:** An agent may ONLY edit files listed in its **Exclusive Owned Files** column plus new test files `tests/<agent-id>-*.test.ts`. Touching any file outside your ownership list (especially `chatApp.ts`, `session.ts`, `commandRegistry.ts`, `cli.ts` during Wave 1 or Wave 3) is forbidden.
3. **Zero-cloud & Psionic-only discipline:** Follow [08-v02-local-only-audit.md](08-v02-local-only-audit.md) strictly:
   - Never add static `import` edges to cloud/remote/otel/updater/`tbench` modules.
   - Keep `hostShellSandboxEnabled` default `false` (no forced bash sandbox); keep `webfetch`, `websearch`, MCP HTTP/OAuth, HTTP hooks, and HF/PirateFace/NostrFace/Swarm downloads enabled.
   - Keep inference strictly local Psionic (`assertLocalPsionicEndpointUrl()` — no Ollama/LM Studio/BYOK/Cloud).
4. **Fast per-agent verification before pushing to `origin/main`:**
   ```sh
   pnpm --dir apps/psionic-code check
   pnpm --dir apps/psionic-code exec vitest run --maxWorkers=4 tests/<your-tests>.test.ts
   ```
   Wave 0, Wave 2, and Wave 4 agents additionally run `test:local`, `test:cloud`, and `build:npm` (which runs the 4-layer purity gate).
5. **Commit directly to `origin/main` as each wave lands:** Rebase onto `origin/main`, commit with `Co-Authored-By:` + `Agent: <id>` trailers, push `HEAD:main`, and remove your temporary worktree.

---

## 3. Wave-by-Wave Agent Assignments & Exclusive File Manifests

### Wave 0 — Foundation & Hub-Decoupling (1 Agent — Run First)

| Agent ID | Mission & Gap Coverage | Exclusive Owned Files | Done Criteria |
| :--- | :--- | :--- | :--- |
| **`W0`** | **v0.2 Local-Psionic DCE Boundary (`R2-00`) + Wave-1 Leaf Contracts**<br>1. Add `src/features.d.ts`, `src/features.ts`, `src/runtime/loopback.ts`, `src/runtime/localInferenceGuard.ts`.<br>2. Split `src/chat/rsiCloud.ts` out of `rsiMode.ts`; inline 2 dynamic-tool constants in `toolSurface.ts` (severs `githubTools.ts`).<br>3. Add `src/capabilities/{cloud.types,cloud.disabled,cloud.live,tbench.types,tbench.disabled,tbench.live}.ts` and `#capabilities/cloud` + `#capabilities/tbench` in `package.json`.<br>4. Rewire `cli.ts`, `session.ts`, `provider.ts`, `commandRegistry.ts`, `contracts/command.ts`, `chatApp.ts`, `setupCli.ts`, `policy/managedPolicy.ts`, `costLedger.ts`, `subagent.ts`, `subagentSummary.ts`, `decisionGate.ts`, `daemon/{server,client}.ts`, `index.ts`/`index.cloud.ts` so v0.2 ships **Psionic-only local inference**, drops Ollama/LM Studio/BYOK/Cloud/OTLP/Updater/`tbench`, fixes `"https://openagents.com/api/v1"` fallbacks & `LOCAL_PROVIDERS`, and keeps HF/Swarm downloads + full-access bash + `webfetch`/`websearch`/MCP/HTTP hooks intact.<br>5. Add `vitest.{local,cloud,dev}.config.ts` + `scripts/verify-local-bundle.ts` wired into `build-npm.ts` & `publish-npm.ts`.<br>6. Scaffold empty typed interface contracts `src/tui/modalPrimitives.ts` (`TabbedModalFrame`, `ModalOverlayDescriptor`) so Wave 1 & 3 modals build against stable types. | `package.json`, `vitest*.config.ts`, `scripts/{build-npm,publish-npm,verify-local-bundle}.ts`, `src/features.{d.ts,ts}`, `src/runtime/{loopback,localInferenceGuard}.ts`, `src/capabilities/*`, `src/chat/rsiCloud.ts`, `src/index{,.cloud}.ts`, `src/tui/modalPrimitives.ts` + initial v0.2 boundary rewiring across hub files | `check`, `test:local`, `test:cloud`, `test:dev`, and `build:npm` all pass; `dist/npm/purity-receipt.json` reports **0 forbidden modules, 0 forbidden strings, 4/4 smoke tests passed**. |

---

### Wave 1 — Maximum Parallelization: 10 Simultaneous Leaf Agents (ZERO Hub Edits, ZERO Collisions)

Launch all **10 agents concurrently** the instant `W0` pushes to `origin/main`:

| Agent ID | Roadmap IDs | Exclusive Owned Files (No Other Wave-1 Agent Touches These) | Concrete Deliverables & Unit Tests |
| :--- | :--- | :--- | :--- |
| **`1A`** | `R2-01`, `R2-20` *(engine)* | `src/chat/compaction.ts`, `src/chat/provider.ts`, `src/chat/microCompact.ts` *(new)*, `src/chat/attachments.ts` *(new)*, `tests/w1a-*.test.ts` | 1. Pure `buildPostCompactionRestorationMessages()` restoring top-5 recently read files (50K cap), active todos, active plan, `<invoked_skills>`, and MCP instructions for both manual & auto/reactive compaction.<br>2. Local Psionic `fallbackEndpoints` failover option + non-streaming SSE 529 fallback + 0-retry cap helper for background side-inference.<br>3. Partial aborted-turn history commit helper (synthesizing interrupted `tool_result` blocks for dangling `tool_use`).<br>4. Layer-1/2 prefix-preserving `microCompact.ts` + turn-start `attachments.ts` (external file-modified mtime diff, todo idle nag, plan/date/MCP-delta reminders). |
| **`1B`** | `R2-02`, `R2-28` *(`glob`)* | `packages/agent/src/tools/workspaceTools.ts`, `src/contracts/permission.ts`, `tests/w1b-*.test.ts` | 1. Persistent session `cwd` across `bash` calls via atomic `O_NOFOLLOW` pwd file + optional startup login-shell env snapshot; raise max timeout to 600s; keep `bash` **unsandboxed / full-access by default**.<br>2. Compound-command AST/lexer splitter in `permission.ts` (`&&`, `||`, `;`, `|`, subshells, redirects, heredocs) requiring **every** subcommand to match allow rules.<br>3. Host `read` detects PNG/JPEG/GIF/WebP and returns downscaled multimodal image blocks (`<5MB` / `<=2000px`) instead of rejecting NUL bytes.<br>4. Full `grep` (`output_mode`: `files_with_matches`/`content`/`count`, `-A/-B/-C`, `multiline`, `--type`, `head_limit` 250, `offset`; remove `--max-count 5`).<br>5. Upgrade `glob` to ripgrep `--files` honoring `.gitignore`, sorted by mtime descending. |
| **`1C`** | `R2-03` | `src/tui/diff.ts`, `src/chat/transcript.ts`, `tests/w1c-*.test.ts` | 1. Real Myers unified hunk diffing in `diff.ts` (3 context lines, `...` hunk separators, right-aligned `selectable: false` line-number gutters, paired-line word-level intra-line highlight when edit ratio `< 0.4`, syntax tinting, `"Added N lines, removed M lines"`).<br>2. Persist compact diff metadata & compaction boundary markers on `RestoredToolCall` / `RestoredSessionTurn` in `transcript.ts` so inline diffs & compaction dividers survive virtualization & `/resume`. |
| **`1D`** | `R2-06` | `src/modes/headless.ts`, `tests/w1d-*.test.ts` | 1. Bidirectional `--input-format=stream-json` stdin reader supporting multi-turn user prompts and `control_request`/`control_response` (`interrupt`, `can_use_tool`, `set_model`, `set_permission_mode`, `mcp_status`, `rewind_files`).<br>2. Emit `hook_*`, `compact_boundary`, `task_*`, `api_retry`, `rate_limit` NDJSON events; support `--include-partial-messages` & `--include-hook-events`.<br>3. Non-TTY piped stdin auto-print (`3000ms` peek readiness) + headless `-p "/..."` non-interactive slash command & skill dispatch. |
| **`1E`** | `R2-07`, `R2-21`, `R2-14` *(keymap)* | `src/tui/vim.ts`, `src/tui/composerHelpers.ts`, `src/tui/autocomplete.ts`, `src/tui/promptQueue.ts`, `src/tui/keymap.ts`, `src/chat/history.ts`, `tests/w1e-*.test.ts` | 1. Move global picker chords off `ctrl+k` → `ctrl+x` (unblocking readline `Ctrl+K`), expand keymap contexts + `command:<slashName>` bindings + reserved-shortcut validation.<br>2. Complete Vim engine: `Ctrl+[`, insert-mode key recording for dot-repeat (`.`), post-operator & multiplicative counts (`d2w`, `2d3w`), `W/B/E`, `gj/gk`, `f/F/t/T/;/,` + operator-find, `Y`/`r`/`>>`/`<<`/`~`/`J`, all 14 missing text objects, persist register/`lastEdit` across turns.<br>3. 10-slot kill-ring (`Ctrl+Y`/`Alt+Y`), `Ctrl+_` debounced undo snapshotting pills, `$EDITOR` GUI `-w`/`--wait` + paste-pill expand/re-collapse.<br>4. Atomic `[Pasted text #N]`/`[Image #N]` pill spans, content-addressed `paste-cache`, multi-format image downsampling + Windows PowerShell + empty `Cmd+V`, drag-and-drop path unescaping/auto-attach.<br>5. Cursor-relative `@file`/`@dir/`/`@agent`/`@mcp-resource` autocomplete (quoted spaces, Unicode, `.ignore`/`.rgignore`, `.git/index` mtime, lift 2,500 cap, LCP Tab) + fixed-width `/command` popup w/ progressive arg hints.<br>6. Preserve `images` + `displayUserText` in `PromptQueue` & auto-restoring `PromptStash`; lock-safe append-only project-scoped JSONL history. |
| **`1F`** | `R2-08`, `R2-16` *(protocols/HUD)*, `R2-26` *(themes/MD)* | `src/tui/terminalProtocol.ts`, `src/runtime/shutdown.ts`, `src/chat/preferences.ts`, `src/tui/layout.ts`, `src/tui/theme.ts`, `src/tui/markdown.ts`, `src/tui/thinkingBlock.ts`, `tests/w1f-*.test.ts` | 1. Consolidate `screenMode` → canonical `tuiScreenMode` + sync `tmux display-message` control-mode probe.<br>2. OSC 0 dynamic title controller, multiplexer-safe OSC 9/99/777/BEL desktop notifier, OSC 9;4 tab progress controller (skipping `WT_SESSION`), Kitty allowlist + `modifyOtherKeys` (`>4;2m`), `XTVERSION`+`DA1` probe, unified clipboard (`!SSH_CONNECTION` + `tmux load-buffer` + OSC 52), expanded `restoreTerminalSync()` + non-blocking `/dev/tty` drain.<br>3. Color-coded `StyledText` mode pills (including bright red `bypassPermissions`!), live context-window meter (`ctx %` → `until auto-compact` → `Context low`), `Xm Ys` duration formatter, responsive `<80`-col footer helper, and `!bash` border/glyph helpers.<br>4. Add `dark-daltonized`, `light-daltonized`, `dark-ansi`, `light-ansi` themes + selection colors + TMUX 256-color clamp.<br>5. Wire native OpenTUI `TextChunk.link` OSC 8 hyperlinks + narrow vertical key-value table fallback + XML tag strip in `markdown.ts`; add live elapsed timer, reasoning token count, and redacted-thinking placeholder in `thinkingBlock.ts`. |
| **`1G`** | `R2-09`, `R2-29` *(renderers)* | `src/tui/toolRenderers.ts` *(new)*, `src/tui/toastQueue.ts` *(new)*, `src/tui/transcriptWindow.ts`, `tests/w1g-*.test.ts` | 1. Full per-tool renderer registry (`Read`, `Edit`, `Write` syntax preview, `Bash` 5-line rolling live tail + 3-line stdout/red stderr truncation + `… +N lines (ctrl+o to expand)`, `Glob`/`Grep`, inline `Agent` `├─`/`└─` tree, `WebFetch`, `WebSearch`, `MCP` progress/KV/10k-token warning, `LSP`, `Plan`, `AskUserQuestion`, silent `todowrite`/`get_dynamic_tools`, blinking active `⏺`, semantic warning/error/muted badges).<br>2. `CollapsedReadSearchGroup` (700ms debounced active target, `Ctrl+O` expansion).<br>3. `VirtualizedTranscriptWindow.remountVisible()` (true `Ctrl+O` verbose toggle) + upward `loadEarlier()` `scrollTop` preservation.<br>4. Non-blocking 4-tier `ToastQueueController` with `key` dedupe/fold & auto-dismiss timers. |
| **`1H`** | `R2-10` | `src/tui/approvalPanel.ts`, `src/tui/trustDialog.ts` *(new)*, `src/tui/rewindModal.ts` *(new)*, `src/tui/planApprovalModal.ts` *(new)*, `src/tui/questionModal.ts` *(new)*, `src/tools/planTools.ts` *(new)*, `src/tools/askUserQuestionTool.ts` *(new)*, `src/chat/planStore.ts` *(new)*, `src/chat/permissions.ts`, `src/chat/turnSnapshots.ts`, `tests/w1h-*.test.ts` | 1. Structured `ToolApprovalDecision` (`{ kind, feedback?, permissionUpdates?, updatedInput? }`) + rich per-tool `approvalPanel` (`Tab` amend on BOTH `Yes` & `No`, editable persistent prefix rules, `Shift+Tab` auto-accept edits, syntax diffs, AST subcommand + destructive warnings, `Ctrl+E` explainer, `Ctrl+D` debug).<br>2. Blocking OpenTUI `TrustDialog` listing detected `.mcp.json`/settings/hooks.<br>3. 2-step `RewindModal` (`Esc+Esc` / `/rewind`) with `getDiffStatsSinceTurn()` (`+N -M`), 4 restore modes, and `"Summarize from here"`.<br>4. Full Plan Mode (`planStore.ts`, `enter_plan_mode`, `exit_plan_mode`, scrollable Markdown `PlanApprovalModal` w/ sticky footer, `Ctrl+G` `$EDITOR` live-reload, `"Clear context & auto-accept"`).<br>5. `ask_user_question` tool + tabbed 1–4 `QuestionModal` (radio, multi-select `Space`, 50/50 Markdown `PreviewBox`, inline `"Other"` + `Ctrl+G`, final review tab). |
| **`1I`** | `R2-05`, `R2-17`, `R2-18` *(backends)* | `src/modes/mcpCli.ts` *(new)*, `src/mcp/client.ts`, `src/tools/mcpResourceTools.ts` *(new)*, `src/tools/lspStdioClient.ts` *(new)*, `src/tools/lspTools.ts`, `src/plugins/loader.ts`, `tests/w1i-*.test.ts` | 1. CLI `mcp add|add-json|remove|list|get|reset-project-choices` + `--mcp-config`/`--strict-mcp-config` loader.<br>2. Full MCP `resources/list`, `resources/read` (w/ blob spill), `prompts/list`/`get`, and elicitation handler + `list_mcp_resources`/`read_mcp_resource` tools (stdio + HTTP/SSE + OAuth all enabled!).<br>3. Real stdio JSON-RPC 2.0 `LspStdioClient` + 5 missing LSP ops (`hover`, `goToImplementation`, `prepareCallHierarchy`, `incomingCalls`, `outgoingCalls`) + auto-spawning `plugin.json` `lspServers` + strict `plugin:command` namespacing. |
| **`1J`** | `R2-11` *(backends)*, `R2-19`, `R2-20` *(hooks)* | `src/hooks/{schema,runner,asyncRegistry}.ts`, `src/tools/{worktreeTools,taskTools,extraTools,webSearchTool}.ts`, `src/chat/contextBreakdown.ts` *(new)*, `src/modes/doctorCli.ts` *(new)*, `tests/w1j-*.test.ts` | 1. `agent` hook backend, `async: true` non-blocking hooks (`AsyncHookRegistry`) + 12 missing lifecycle events + hook dry-run helper (keeping `command`, `prompt`, and `http` hooks all enabled).<br>2. Main-session `enter_worktree`/`exit_worktree` (w/ dirty safety check) + blocking `task_output` tool.<br>3. `WebFetch` secondary-model `prompt` extraction + 15-min URL LRU cache + cross-host redirect re-approval; `WebSearch` `allowed_domains`/`blocked_domains` filters.<br>4. `/context` token-budget breakdown calculator (`contextBreakdown.ts`) + `/doctor` health-check engine (`doctorCli.ts` verifying local Psionic binaries/ports/Decision-8B/ripgrep/git/settings/keybindings/MCP/plugins/instruction sizes). |

---

### Wave 2 — Disjoint Hub Integration (3 Parallel Agents — ZERO Collisions!)

The instant Wave 1 completes, launch all **3 hub integrators simultaneously** (each owns completely disjoint hub files):

| Agent ID | Roadmap IDs | Exclusive Owned Files | Concrete Wiring Tasks |
| :--- | :--- | :--- | :--- |
| **`2A`** | `R2-04`, `R2-05` *(CLI)*, `R2-11` *(CLI)* | `src/cli.ts`, `src/runtime/settingsCascade.ts`, `tests/w2a-cli-*.test.ts` | Wire ALL P0/P1 CLI flags & subcommands: fix `--permission-mode` dropped in TUI & `--resume` dropped in `-p`; add `-c`/`--continue`, `-r`, `--fork-session`, `--session-id`, `-n`/`--name`, `--no-session-persistence`, `--system-prompt`, `--append-system-prompt`, `--system-prompt-file`, `--append-system-prompt-file`, `--allowedTools`, `--disallowedTools`, `--tools`, `--dangerously-skip-permissions`, `--allow-dangerously-skip-permissions`, `--permission-prompt-tool`, `--mcp-config`, `--strict-mcp-config`, `--add-dir`, `--agents`, `--agent`, `--plugin-dir`, `--settings`, `--setting-sources`, `-w`/`--worktree`, `--tmux`, `--verbose`, `-d`/`--debug` + `--debug-file`, true `--bare` isolation, `PSIONIC_CONFIG_DIR`/`MODEL`/`EFFORT_LEVEL`/`API_TIMEOUT_MS`; wire `mcp <subcmd>` & `doctor` CLI; pass `promptForWorkspaceTrust` into TUI launch! |
| **`2B`** | `R2-01` *(wire)*, `R2-10` *(tools)*, `R2-15` *(cmds)* | `src/chat/session.ts`, `src/chat/commandRegistry.ts`, `src/contracts/command.ts`, `tests/w2b-session-*.test.ts` | Wire Wave-1 runtime engines into `ChatSession`: post-compaction restoration (both manual & auto/reactive), local Psionic failover `retryOptions`, aborted-turn partial commit, microcompact, mid-turn attachments, streaming Bash chunks (`ToolCallProgress`) + `fullOutput`/`exitCode`/`stderr` on `ToolCallResult`, structured `ToolApprovalDecision.feedback` injected into `tool_result` on both `Yes` & `No`, new tools (`enter/exit_plan_mode`, `ask_user_question`, `enter/exit_worktree`, `task_output`, `list/read_mcp_resource`), and new slash commands (`/plan`, `/context`, `/doctor`, `/init`, `/btw`, `/cost` [local tokens/cache/duration/LOC], `/files`, `/rename`, `/add-dir`, `/review`, `/security-review`, `/copy`, `/keybindings`, `/plugin`) + clean modal registration dispatch hook. |
| **`2C`** | `R2-07..10` *(TUI wire)*, `R2-16` *(wire)* | `src/tui/chatApp.ts`, `tests/w2c-chatapp-*.test.ts` | Single clean pass wiring ALL Wave-1 TUI modules into `chatApp.ts`: `Ctrl+K` / `\`+Enter / wrapped `visualCursor` `Up-Down` / `$EDITOR` `renderer.suspend()` / Vim `Ctrl+[` + insert-key `.` + DECSCUSR `cursorStyle` / lift `turnGuard` blocks during streaming / `!bash` immediate escape mode / pre-TTFT `Esc` restore; `split-footer` `writeToScrollback()`, `Ctrl+Z`/`SIGCONT`, `renderer.on("resize")`, alt-screen selection + copy-on-select + selection-aware `Ctrl+C`, OSC 0/9/9;4/8 + `getLinkAt()`, live `theme_mode` + mounted-transcript repaint, colored mode pills + context meter + git branch/BG bash/MCP badges + `StickyPromptHeader` + `"Jump to bottom"` pill; `toolRenderers` + `CollapsedReadSearchGroup` + true `Ctrl+O` + `ToastQueueController` + stalled/retry countdown; unified modal stack (`TrustDialog`, rich `approvalPanel`, `RewindModal` on `Esc+Esc`, `PlanApprovalModal`, `QuestionModal`)! |

> [!TIP]
> **Checkpoint Milestone after Wave 2:** Every P0 gap, every verified wiring bug, the v0.2 Psionic-only purity gate, streaming Bash, `Ctrl+O`, real inline diffs, `!bash`, rich approvals, Workspace Trust, Visual Rewind, Plan Mode, `AskUserQuestion`, LSP, MCP resources, and full CLI parity are **100% live on `origin/main`**!

---

### Wave 3 — Maximum Parallelization: 8 Simultaneous P1/P2 Polish & Modal Agents (ZERO Collisions)

Launch all **8 agents concurrently** once Wave 2 lands:

| Agent ID | Roadmap IDs | Exclusive Owned Files | Concrete Deliverables & Unit Tests |
| :--- | :--- | :--- | :--- |
| **`3A`** | `R2-12`, `R2-13` | `src/tui/interactivePickers.ts`, `src/tui/permissionsModal.ts` *(new)*, `src/tui/tasksModal.ts` *(new)*, `src/tui/diffModal.ts` *(new)*, `src/tui/copyPicker.ts` *(new)*, `src/tui/resumePicker.ts`, `tests/w3a-*.test.ts` | Unified 3-tab `/config` (`Status \| Config \| Usage`, 20+ settings, revert-on-Esc), `/model` inline `←/→` effort slider (usable mid-stream), 5-tab `/permissions` rule/workspace manager, `/tasks` live output tail & `x`/`k` kill, `/diff` file & per-turn diff viewer, `/copy` response & fenced code-block picker, and `/resume` deep-body search + `Ctrl+B`/`Ctrl+W`/`Ctrl+R` inline rename. |
| **`3B`** | `R2-11` *(UI)*, `R2-14` *(UI)*, `R2-15` *(UI)*, `R2-18` *(UI)* | `src/tui/contextModal.ts` *(new)*, `src/tui/doctorModal.ts` *(new)*, `src/tui/helpOverlay.ts` *(new)*, `src/tui/btwModal.ts` *(new)*, `src/tui/statusLine.ts` *(new)*, `src/tui/mcpManagerModal.ts` *(new)*, `src/tui/elicitationModal.ts` *(new)*, `tests/w3b-*.test.ts` | `/context` 10×10 colored token-budget grid, `/doctor` pass/warn/fail screen, `?` instant shortcut overlay + 3-tab `/help`, `/btw` ephemeral side-question overlay, custom shell-script `statusLine` HUD, multi-level `/mcp` server/tool/resource/OAuth manager, and MCP JSON-schema/URL `ElicitationModal`. |
| **`3C`** | `R2-22` | `src/modes/setupCli.ts`, `src/modes/pluginCli.ts` *(new)*, `src/plugins/marketplace.ts` *(new)*, `tests/w3c-*.test.ts` | OpenTUI arrow-key first-run onboarding wizard (keeping full HF/PirateFace/NostrFace/Swarm/GitHub downloads, adding Theme live preview & terminal check, zero Cloud login step); `psionic-code plugin validate\|list\|install\|uninstall\|enable\|disable\|update` CLI + marketplace registry. |
| **`3D`** | `R2-23`, `R2-26` *(welcome)* | `src/tui/modals/{pluginsModal,hooksModal,agentsModal,skillsModal,memoryModal,sandboxModal,teamModal,exportModal,safetyGuards}.ts` *(new)*, `src/tui/welcomeCard.ts` *(new)*, `tests/w3d-*.test.ts` | All remaining management modals (`/plugins`, `/hooks` CRUD, `/agents` + Create-Agent wizard, `/skills`, `/memory` `$EDITOR` hierarchy, `/sandbox`, `/team`, `/export`), core 4 safety guard dialogs (`BypassPermissions`, `InvalidSettings`, `MCPServerMultiselect`, `WorktreeExit`), and responsive 2-column `WelcomeCard` with recent sessions & startup `StatusNotices`. |
| **`3E`** | `R2-24` | `src/voice/{pushToTalk,audioCapture,streamStt,waveformHud}.ts` *(new)*, `tests/w3e-*.test.ts` | Hold-spacebar push-to-talk dictation (`/voice`), wired directly into `@openagentsinc/voice` + `runtime/dictation/` (local Metal Whisper/Parakeet), animated 8-level waveform cursor (`▁▂▃▄▅▆▇█`), recording/processing HUD, mic preflight & 23-language normalization. |
| **`3F`** | `R2-25` | `src/ide/{lockfileDiscovery,ideBridgeClient,ideAttachments}.ts` *(new)*, `src/tui/idePickerModal.ts` *(new)*, `tests/w3f-*.test.ts` | Local IDE companion lockfile discovery (PID liveness + workspace match), loopback WS/SSE MCP bridge to VS Code/Cursor/JetBrains/Antigravity, active selection & live diagnostics attachments, native `openDiff` preview, and `/ide` picker. |
| **`3G`** | `R2-27`, `R2-29` *(memory/skills)* | `src/tui/{ghostSuggestions,globalSearchModal,historySearchModal}.ts` *(new)*, `src/memory/{extraction,consolidation}.ts`, `src/skills/discovery.ts`, `src/skills/bundled/*` *(new)*, `tests/w3g-*.test.ts` | Next-prompt & mid-input `/cmd`/bash-history ghost text, unified `GlobalSearchModal` palette, fuzzy `HistorySearchModal` with timestamps, optional local-LLM auto-memory extraction/consolidation pass + legacy memory read-compat, `fs.watch` `SKILL.md` hot-reload, and curated bundled skills (`verify`, `simplify`, `debug`, `batch`, `loop`). |
| **`3H`** | `R2-28`, `R2-30` | `src/tools/{taskDagTools,notebookTool,teamTools}.ts`, `src/tui/{statsModal,terminalSetupModal}.ts` *(new)*, `src/modes/completionCli.ts` *(new)*, `tests/w3h-*.test.ts` | Multi-agent Task DAG (`task_create`/`update`/`get`/`list`), explicit `team_create`/`team_delete`, `.ipynb` cell reading + `notebook_edit` tool, `synthetic_output` tool, `/stats` cross-session heatmap/sparklines modal, `/terminal-setup` wizard, and `completion bash\|zsh\|fish`. |

---

### Wave 4 — Final Wiring, P3 Polish & Real v0.2 Ship Gate (2 Agents)

| Agent ID | Mission | Exclusive Owned Files | Verification & Ship Gate |
| :--- | :--- | :--- | :--- |
| **`4A`** | **Wave-3 Leaf Registration + P3 Long-Tail Polish (`R2-31`, `R2-32`)**<br>Register all Wave-3 modals, `/voice`, `/ide`, ghost text, search palettes, Task DAG, notebooks, `/stats`, `/terminal-setup`, and `completion` into `chatApp.ts`, `session.ts`, `commandRegistry.ts`, and `cli.ts`; add `/version`, `/release-notes` + "What's new", `/feedback`, `/color`, `/output-style` picker, `config` tool, `prefersReducedMotion`, and CJK IME cursor parking. | `src/tui/chatApp.ts`, `src/chat/session.ts`, `src/chat/commandRegistry.ts`, `src/contracts/command.ts`, `src/cli.ts`, `src/tools/configTool.ts` *(new)* | `pnpm --dir apps/psionic-code check && test:local && test:cloud && test:dev` all green. |
| **`4B`** | **Real End-to-End PTY Verification & `v0.2.0` Release Gate**<br>1. Run full `pnpm --dir apps/psionic-code build:npm` and assert `dist/npm/purity-receipt.json` has **0 forbidden modules, 0 forbidden strings, 4/4 binary smoke tests passed**.<br>2. Execute real live PTY interactive tests against local `psionic-qwen4-serve` verifying: cold boot (zero cloud calls), streaming Bash 5-line tail + `Ctrl+O` expand, Myers+word inline diffs surviving scroll & `/resume`, `!bash` escape, `Esc+Esc` Rewind modal, approval feedback reaching the model, Plan Mode `ExitPlanMode` modal, `AskUserQuestion`, `webfetch`/`websearch`, unsandboxed full-access `bash`, and HF/Swarm model pack resolution.<br>3. Bump version to `0.2.0` when ready to cut release. | `tests/e2e-v02-ship-gate.test.ts` *(new)* | Zero test failures, verified live PTY transcript + passing `purity-receipt.json`. |

---

## 4. Swarm Dispatch Quick-Start (Copy-Paste Coordinator Prompt)

To kick off execution immediately via `/teamwork` or a swarm coordinator:
1. **Launch `W0` solo** with brief: *"Implement Wave 0 (`W0`) from `apps/psionic-code/docs/09-v02-parallel-agent-execution-roadmap.md` and `08-v02-local-only-audit.md` in a fresh worktree off `origin/main`, verify `check` + `test:local` + `test:cloud` + `build:npm` + `purity-receipt.json`, and push to `origin/main`."*
2. **Once `W0` pushes, fan out all 10 Wave-1 agents (`1A`–`1J`) in parallel** — each assigned its exact row from Section 3 (strictly enforcing its Exclusive Owned Files list).
3. **Once Wave 1 pushes, fan out `2A`, `2B`, `2C` in parallel** (zero shared hub files!).
4. **Once Wave 2 pushes, fan out all 8 Wave-3 agents (`3A`–`3H`) in parallel**, followed by **`4A` → `4B`** to verify and ship `v0.2.0`.
