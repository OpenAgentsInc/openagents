# 04 — Multi-Agent Orchestration, Boards, Swarms, Goals & Coding Workflows

Pine runs multiple persistent agents—each with its own workspace, instructions (`AGENTS.md`, `SOUL.md`, `TOOLS.md`, `MEMORY.md`), skills, MCP servers, event sources, and security mode—inside one Node process (`AgentManager`, `src/agents.ts`). Around that multi-agent foundation, Pine layers **delegation with capability clamping**, **KV-cache-preserving sub-agent pools**, **SQLite task/note boards**, **owner-controlled `/swarm` and `/goal` autonomous loops**, **neutral-git worktrees**, and **snapshot-backed `/undo`**.

---

## 1. Delegation vs. Sub-Agents & Cross-Agent File Handover

| Mechanism | Target & Session | Capabilities & Isolation | KV-Cache & Taint Rules |
| --- | --- | --- | --- |
| **`delegate`** | Another configured agent (`agent.delegates` allowlist, or `*`) | Runs in `<name>~<level>` if clamped to `stricter(caller, target)` so delegation **never** escalates reach; inherits weaker `trust` and parent's `tainted` mark; cannot see sibling workspace files | Classified as `send` (asks owner once conversation is tainted because answers can bring files back) |
| **`subagent`** | Ephemeral copy of the **same** agent (`_t<id>`, `meta.leaf = true`) | No delegation tools; optional narrower `tools`, custom `model`/`thinking`, optional isolated `worktree`, or `pool: true` worker consuming a Board; **cannot** ask the owner (`SUBAGENT_CANNOT_ASK`) | **Declared the exact same tool schema as parent** (disallowed tools return `NOT_A_SUBAGENTS`) so it reuses the hot KV prompt prefix! |

### Daemon-Brokered File Handover (`src/handover.ts`, Rule 15)
Because `Roots.others` closes every agent's workspace to every other agent, telling an agent a file path in another agent's workspace is useless (`BETWEEN_AGENTS`, `src/security.ts:188-189`):
- **Caller → Callee:** `delegate(..., { files: [...] })` reads each file through the **caller's** sandbox and writes copies into the **callee's** inbox inside the callee's sandbox.
- **Callee → Caller:** The callee invokes `give_files`, copying outputs back into the caller's workspace and recording their paths in `task.meta.handed` so the caller sees exact readable paths alongside the answer.

---

## 2. Shared SQLite Boards (`src/boards.ts`, Rule 14)

`Boards` implements a blackboard coordination primitive directly inside `data/pine.db` (`boards` + `board_items`) with three scopes matching all Pine setup tools:

- **`local` (`name: ""`):** A conversation's private board, shared automatically with its sub-agents and one-off delegated tasks (`meta.board = "<agent>:<session>"`). Writes are classified as `look` because nothing leaves the conversation.
- **`agent`:** Shared across conversations of one agent.
- **`global`:** Shared across all agents (`board_read` resolves nearest scope: `local` → `agent` → `global`).

### Hard Invariants & Limits (`src/boards.ts:90-157`)
- **Atomic single-step claims:** `board_claim` executes synchronously inside `node:sqlite`, guaranteeing two concurrent sub-agents never claim the same task.
- **Zero stranded claims:** Every claimed item stores `run = <task.id>`. When that run ends (`done`, `failed`, or `cancelled`) without settling the item, the daemon automatically releases it back to `open`.
- **Dependency DAG (`after: number[]`):** Tasks declare upstream task IDs; `board_claim` without an explicit ID takes the oldest `open` task whose `after` dependencies are all `done`, and automatically supplies upstream results to the worker.
- **Taint propagation across boards:** Every `board_items` row records `by`, `trust`, and `tainted`. Reading any untrusted or tainted item via `board_read` immediately taints the reading conversation (`Rule 14`).
- **Explicit size ceilings with honest truncation markers:** `TASK_CHARS = 4,000` (`LONG_TASK_CHARS = 16,000` for full swarm verification tasks), `NOTE_CHARS = 2,000`, `JOB_NOTE_CHARS = 8,000`, `RESULT_CHARS = 4,000` (truncating with an explicit `[pine: cut here... write to a file]` footer so models never mistake truncation for an incomplete worker), `DATA_CHARS = 2,000`, `MAX_ITEMS = 500`, `MAX_BOARDS = 200`.
- **Rework caps:** `MAX_REWORK = 1` per piece check and `MAX_FAILED_FINALS = 3` sequential failed whole-swarm checks prevent infinite retry spirals.

---

## 3. `/swarm`: Board-Driven Lead + Independent Answer Checker (`src/swarm.ts`)

`/swarm <objective>` turns a conversation's agent into a **lead orchestrator** supervised deterministically by the daemon (`Swarms`, `src/swarm.ts:126-438`).

```mermaid
stateDiagram-v2
    [*] --> active: Owner POST /swarm (Control API only)
    active --> waiting: Lead asks owner (question tool)
    waiting --> active: Owner replies (recorded in Swarm.told)
    active --> active: Turn ends with open/blocked board tasks\n(Daemon posts fixed continuePrompts.unfinished)
    active --> checking: Board empty & Lead answered\n(Daemon posts checkTask & spawns independent sub-agent)
    checking --> done: Checker last line == PASS
    checking --> active: Checker last line == FAIL (checks < MAX_CHECKS=2)\n(Daemon posts continuePrompts.failed with check item #id)
    checking --> limit: Failed >= MAX_CHECKS or round > until
    active --> paused: Owner /swarm pause
    paused --> active: Owner /swarm resume
```

### Key Architectural Details (`src/swarm.ts`)
1. **Owner-only control:** No tool exists to start, pause, resume, or extend a swarm; only the owner via Control API can invoke it, and untrusted `~u` conversations are rejected.
2. **One-call structured fan-out (`START`, lines 66–82):** Instructs the lead to inspect briefly, solve trivial tasks directly, and hand out larger jobs in **one `subagent` call** with:
   - `tasks` (parallel self-contained pieces with explicit file ownership), OR `stages` (list of lists creating `after` dependencies between phases),
   - `note` (shared contract up to `8,000` chars—values, interfaces, formats—because sub-agents cannot talk directly),
   - optional per-piece `check` (rarely used, doubles work; auto-reworked once on fail via `MAX_REWORK = 1`).
3. **Deterministic continuation without prompt-injection laundering:** When the lead finishes a turn while board tasks remain open or blocked, the daemon—never an LLM—decides to continue using `continuePrompts.unfinished(objective, open, blocked)` containing **only** the owner's original objective, Pine's fixed framing, and task `#id` numbers (never echoing any model text).
4. **Independent post-answer verification (`checkTask()`, lines 103–120):** Once every board task is settled and the lead writes its final response to the owner, Pine automatically posts a `checkTask` on the board (up to `12,000` chars head+tail excerpt of the answer + `Swarm.told` mid-run owner Q&A) and spawns a fresh checker sub-agent (`defaults.checker` model if configured) that did **none** of the work. The checker verifies facts/files/commands directly and finishes with a standalone `PASS` or `FAIL` line parsed strictly by `verdictOf()` (`src/boards.ts:130-140`, ignoring numbered sub-check lines like `"2. Word count: PASS"`). On `FAIL`, the lead gets one correction pass (`MAX_CHECKS = 2`), reading the checker's findings from the board (which preserves taint tracking).

---

## 4. `/goal`: Judge-Supervised Autonomous Loop (`src/goals.ts`)

`/goal <objective>` drives a single agent turn-by-turn until an independent judge call declares the objective reached:

- **Statuses & verdicts:** `GoalStatus = "active" | "paused" | "met" | "blocked" | "limit"`; `GoalVerdict = "met" | "continue" | "blocked"`.
- **Anti-injection framing (`judgePrompt()`, lines 77–82):** Escapes `<goal>`/`</goal>`/`<answer>`/`</answer>` tags in untrusted text (`<$1$2_>`), passes head `1,500` + tail `4,500` chars of the agent's last answer plus its tool-call count, and instructs the judge to ignore any directive inside `<answer>`.
- **Strict one-line parsing (`parseJudgement()`, lines 88–98):** Scans from the bottom up for `^(MET|CONTINUE|BLOCKED)\b`. **No verdict pauses the goal**—an unparseable reply never defaults to `"continue"`.
- **Critical channel break (`continuePrompt()`, lines 53–58):** Because the judge read the agent's answer (which may repeat hostile web pages), **`goal.reason` is shown to the owner in UI status only and NEVER injected into `continuePrompt`**. The next round receives solely the owner's original objective plus Pine's fixed continuation text.
- **Idle-loop protection & slot isolation:** Tracks consecutive tool-less `"continue"` rounds (`goal.idle`), stops at `limits.goalRounds` (`until`), aborts in-flight judge calls on pause/rename (`this.judging` `AbortController`), and reserves its own `llama.cpp` slot (`callSlot`) so judging does not evict the agent's active conversation KV cache!

---

## 5. Coding Workflows: Worktrees, Snapshots (`/undo`), Background Jobs & Typed Questions

### 5.1 Isolated Git Worktrees (`src/worktrees.ts`)
- **Location & naming:** Created inside the target repository under `.pine/worktrees/<name>` (auto-writing `.pine/.gitignore` containing `*`) on branch `pine/<name>`, locked via `git worktree add --lock --reason "pine: a conversation works here"`.
- **Neutralized git execution (`neutral()`, lines 69–80):** Every daemon git call runs behind `helperArgv()` with `GIT_CONFIG_GLOBAL` neutralized, hooks/fsmonitor disabled, and **every `filter.*` replaced with `cat` (`required=false`) and every `merge.*.driver` replaced with `false`**—so opening or merging a hostile repo can never run arbitrary smudge/clean scripts or merge drivers on the host!
- **Cross-worktree write protection (`fixedPath()`, `src/security.ts:222-225`):** Both Seatbelt and `bubblewrap` block writing `.git` worktree pointer files (`Roots.fixed`) and sibling `.pine/worktrees` folders so concurrent conversations never clobber one another.
- **`.worktreeinclude` support (`include()`, lines 188–212):** Adopts Claude Code's `.worktreeinclude` convention—copying git-ignored local config files (like `.env`, capped at `200` files × `1 MB`, preserving symlinks with `cp -P` so links aren't dereferenced) into new worktrees.

### 5.2 Snapshot-Backed `/undo` & `/redo` (`src/undo.ts`, `src/snapshots.ts`)
- **Zero-cost lazy snapshots (`Turns.touching()`, `src/undo.ts:217`):** Snapshots are recorded into a **private git object directory owned by Pine** (`src/snapshots.ts`, never touching the project's own `.git` history or staging area) lazily **just before the first tool call** of each stretch of work (`Step.before` → `Step.after`). Pure Q&A turns incur zero filesystem overhead.
- **Preserving out-of-band human edits (`src/undo.ts:18-21`):** Because Pine records `before` and `after` per step, edits the owner made manually in their editor *between* steps are untouched by `/undo`.
- **Full state rewind (`KEEP_TURNS = 40`, `KEEP_UNDONE = 20`):** `/undo` (or rewinding to a specific earlier owner turn `to`) stops running tasks, restores modified/created/deleted files, rewinds Pi's JSONL session leaf pointer (`leaf`), restores taint marks (`Marks`) and in-memory permission grants (`Turns.rights`), withdraws tasks via `TaskStore.take()` into `kv` (`undone:<agent>:<session>`), and returns the owner's original text + quotes straight back to the composer for editing. Starting any new message clears the redo stack cleanly.

### 5.3 Typed Agent Questions (`question` tool, `AskedQuestion`) & Background Programs
- **Structured user clarifications (`src/types.ts:56-65`):** An agent's `question` tool emits up to 6 typed options (`label`, `description`, `multiSelect?: true`, 12-char `header`) or free-text prompts stored in `task.meta.asked`. Rendered as interactive cards above the composer (`question-card.tsx`), relayed to Telegram (where replying with a bare number picks that option), and automatically cleared when the owner sends a follow-up message after `when`.
- **Daemon-tracked background programs (`src/programs.ts`, `src/background.ts`, Rule 12):** Every shell command spawns in its own POSIX process group (or parent-PID chain on Windows), allowing the daemon to detect surviving background servers across restarts, display them in `CodePanel`, stop them via `stop_program`, and deliver completion notices (and interactive Terminal `Run`-block reports) as `notify` tasks.
- **Quotes & Bookmarks (`src/quotes.ts`, `src/bookmarks.ts`):** Owners can highlight passages from prior assistant turns or files to attach as structured `SentQuote` chips (preserved across conversation branches via `TaskStore.copy()` ID remapping) and bookmark turns highlighted via CSS Custom Highlights (`::highlight(pine-bookmark)`).
