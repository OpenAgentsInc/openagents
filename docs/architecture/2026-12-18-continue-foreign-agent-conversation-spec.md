# Continuing Conversations from Foreign Coding Agents (Antigravity First)

- **Date:** 2026-12-18
- **Status:** Draft Specification
- **Baseline Audited:** `origin/main` @ `782ea90fca` · Reference study: `xai-org/grok-build` (`xai-grok-foreign-sessions` + `xai-grok-pager`)
- **Scope:** `packages/agent/`, `apps/psionic-code/`, `apps/desktop/`
- **Primary Target (Phase 1):** Google Antigravity (`antigravity-cli` / Antigravity IDE brain transcripts)
- **Follow-on Targets (Phase 2):** Claude Code, Codex, Cursor, OpenCode

---

## 1. Problem & Goal

Developers frequently switch between coding agents mid-task — for example, starting an investigation or refactor in **Google Antigravity** and wanting to pick up the exact same thread in **Psionic Code** or **OpenAgents Desktop** without manually re-explaining the context, touched files, or current plan.

This specification defines a **Foreign Session Continuation** architecture for OpenAgents:

1. **Antigravity First (Phase 1):** Discover recent Antigravity conversations for the active workspace (`cwd`), surface them natively inside Psionic Code's `/resume` picker, Welcome screen hint, CLI flags, and Desktop sidebar, and continue them seamlessly in a fresh Psionic Code / OpenAgents session.
2. **Adapter-Extensible (Phase 2):** Use a single `ForeignSessionAdapter` contract so Claude Code, Codex, Cursor, and OpenCode plug in without changing UI, picker, or continuation plumbing.

---

## 2. Reference Architecture Review: How `xai-org/grok-build` Does It

Auditing `xai-org/grok-build` (`crates/codegen/xai-grok-foreign-sessions` and `crates/codegen/xai-grok-pager/src/app/foreign_sessions.rs`) reveals four high-leverage design choices worth adopting directly:

| Concern | How `grok-build` Solves It | Why It Works |
| :--- | :--- | :--- |
| **1. Discovery** | Dedicated `xai-grok-foreign-sessions` crate performs **bounded, metadata-only scanning** (`MAX_SESSIONS_PER_TOOL = 50`, `MAX_SESSION_AGE = 30d`, `MAX_TITLE_CHARS = 200`, `MAX_FUTURE_SKEW = 5m`) with canonicalized `cwd` matching and symlink-safe `ApprovedRoot` checks. | Fast startup, zero runaway disk walks, safe against symlinks and network mounts. |
| **2. Welcome Hint** | `most_recent_foreign_session(cwd, enabled, within = 10min)` runs asynchronously on a pristine Welcome screen (`ForeignResumeLaunch` with generation token to prevent races) and surfaces a one-step resume hint if the user just left another agent. | Zero-friction handoff when switching tools mid-flow; automatically invalidated if the user starts typing or changes `cwd`. |
| **3. Unified Picker** | `map_summary()` merges `ForeignSessionSummary` entries directly into the native `SessionPickerEntry` list with a source badge (`claude`, `codex`, `cursor`), coordinated by `ForeignScanCoordinator` (single-flight semaphore + abort handle for stale requests). | One mental model (`/resume`) instead of separate hidden commands. |
| **4. Continuation Mechanism** | **Skill-driven fresh session (`DeferredSessionStartup::ForeignResume`)** instead of raw wire-history synthesis: selecting a foreign session creates a fresh native session and sends `/resume-<tool> <native_id>` as its first prompt. Sources are gated on whether the matching `SKILL.md` exists. | Avoids brittle LLM wire-format translation (mismatched tool-call IDs, provider-specific thinking signatures, broken prompt caching, incompatible tool schemas). |

### Key Improvement for OpenAgents
`grok-build`'s skill-driven handoff is the right core mechanism, and we can make it even faster and more reliable by pairing it with a **structured, bounded Antigravity transcript reader** in `@openagentsinc/agent` (TypeScript port of our battle-tested `runtime/local/session-history/antigravity.coax` parser). That gives us:
- Instant **`Ctrl+V` inline preview** in `/resume` before committing to continue.
- Deterministic, token-budgeted **Handoff Packet** extraction (original user goal, key decisions, modified files, last tool outputs, unresolved errors/next step) instead of forcing the model to shell out and `cat` multi-megabyte raw JSONL logs.

---

## 3. Antigravity Storage & Transcript Contract (Phase 1)

Grounded in our existing `runtime/local/session-history/antigravity.coax` parser and `apps/psionic-code/src/delegates/antigravityRuntime.ts`:

### 3.1 Discovery Roots (Read-Only)
1. **Primary (`antigravity-cli`):**
   `~/.gemini/antigravity-cli/brain/<conversation_id>/.system_generated/logs/transcript.jsonl`
2. **Secondary (Antigravity IDE / Desktop, if present):**
   `~/.gemini/antigravity/brain/<conversation_id>/.system_generated/logs/transcript.jsonl`
3. **Optional Override:** `ANTIGRAVITY_BRAIN_DIR` (for tests and isolated profiles).

> **Safety Invariant:** Never invoke `agy` CLI subprocesses during passive session discovery (avoids OAuth/browser side effects and subprocess latency). Discovery is strictly read-only filesystem inspection under approved roots with `fs.realpathSync` containment checks.

### 3.2 Transcript Record Schema (`transcript.jsonl`)
Each line is a JSON object representing one step:

| `type` | Key Fields | Meaning |
| :--- | :--- | :--- |
| `USER_INPUT` | `content`, `created_at`, `status` | User prompt wrapped in `<USER_REQUEST>...</USER_REQUEST>`. Also embeds model selection (`\`Model Selection\` from X to MODEL.`) and workspace hints (`Active Workspaces:\n- /path`). |
| `PLANNER_RESPONSE` | `content`, `thinking`, `tool_calls[]`, `input_tokens`, `cache_read_tokens`, `output_tokens`, `status`, `error` | Model turn. `tool_calls` contains `{ name, args }` where `args` values are JSON-encoded strings (e.g., `CommandLine`, `Path`, `TargetFile`, `AbsolutePath`, `Query`). |
| `GENERIC` | `content`, `created_at`, `status` | Tool execution result (e.g., `Command exited with code 0...`, `Command Working Directory: /path`). |
| `SYSTEM_MESSAGE` | `content`, `created_at` | System/environment annotations. |

### 3.3 Workspace (`cwd`) Matching
Antigravity transcripts do not always store a top-level `cwd` field on every line. The scanner extracts `cwd` in priority order (scanning only the first 64 KB of `transcript.jsonl` during metadata listing):
1. Top-level JSON `"cwd"` starting with `/`.
2. `"Command Working Directory: <path>"` inside `content`.
3. `"Active Workspaces:\n- <path>"` inside `content`.

Both the extracted `cwd` and the active workspace `cwd` are canonicalized (`fs.realpathSync`) before comparison. Git worktrees sharing the same repo root are matched when the `/resume` picker scope is set to `worktree` or `all`.

---

## 4. Architecture & Module Design

### 4.1 Shared Core (`packages/agent/src/foreignSessions/`)
Implemented as an Effect v4 service so **Psionic Code** and **OpenAgents Desktop** share 100% of discovery, parsing, and handoff logic:

```ts
export type ForeignAgentTool = "antigravity" | "claude" | "codex" | "cursor" | "opencode"

export interface ForeignSessionSummary {
  readonly tool: ForeignAgentTool
  readonly source: "antigravity-cli" | "antigravity-ide" | string
  readonly nativeId: string
  readonly title: string           // First <USER_REQUEST>, normalized & capped at 200 chars
  readonly cwd: string             // Canonicalized workspace path
  readonly updatedAt: number       // Epoch ms (mtime / last step created_at)
  readonly branch?: string         // Best-effort git branch if recorded
  readonly model?: string          // Last detected Model Selection
  readonly stepCount?: number      // Estimated turns/steps
  readonly transcriptPath: string  // Canonical path under approved root
}

export interface ForeignSessionHandoff {
  readonly summary: ForeignSessionSummary
  readonly recentTurns: ReadonlyArray<{
    readonly role: "user" | "assistant" | "tool"
    readonly text: string
    readonly toolName?: string
    readonly toolArg?: string
    readonly error?: string
  }>
  readonly touchedFiles: ReadonlyArray<string>
  readonly lastStatus: "completed" | "in_progress" | "error"
  readonly truncated: boolean
  readonly rawTranscriptPath: string
}

export interface ForeignSessionAdapter {
  readonly tool: ForeignAgentTool
  readonly displayLabel: string
  readonly skillName: string       // e.g. "resume-antigravity"
  scan(cwd: string, opts: ScanOptions): Effect.Effect<ReadonlyArray<ForeignSessionSummary>>
  mostRecent(cwd: string, withinMs: number): Effect.Effect<ForeignSessionSummary | null>
  buildHandoff(nativeId: string, budgetChars?: number): Effect.Effect<ForeignSessionHandoff>
}
```

### 4.2 Bounds & Guardrails (Adopted from `grok-build`)
- `MAX_SESSIONS_PER_TOOL = 50` (sorted by `updatedAt` desc).
- `MAX_SESSION_AGE_MS = 30 * 24 * 60 * 60 * 1000` (30 days).
- `WELCOME_HINT_WINDOW_MS = 10 * 60 * 1000` (10 minutes).
- `MAX_HEADER_SCAN_BYTES = 64 * 1024` per transcript for metadata listing.
- `MAX_HANDOFF_BUDGET_CHARS = 24_000` (keeps head user request + touched files + tail turns within a deterministic token budget; if the model needs deeper detail, the handoff includes `rawTranscriptPath` so it can `read` specific ranges).
- **Single-flight cancellation:** `ForeignScanCoordinator` aborts stale scans when `cwd` or picker scope changes.
- **Symlink containment:** Every resolved `transcriptPath` must remain inside its approved brain root after `fs.realpathSync`.

---

## 5. Continuation Flow (How a Conversation Actually Continues)

When the user selects an Antigravity conversation (via `/resume`, Welcome hint, CLI, or Desktop):

1. **Create a fresh native Psionic Code / OpenAgents session** in the target `cwd` (recording `continuedFrom: { tool: "antigravity", nativeId, transcriptPath }` in session metadata for provenance and UI badging).
2. **Build the structured `ForeignSessionHandoff`** via `AntigravityAdapter.buildHandoff(nativeId)`:
   - Extracts the initial `<USER_REQUEST>` (original objective).
   - Extracts the list of files read/edited/targeted from `PLANNER_RESPONSE.tool_calls`.
   - Extracts the most recent turns (user requests, assistant conclusions, tool errors) up to `MAX_HANDOFF_BUDGET_CHARS`, stripping `<USER_REQUEST>` boilerplate and noisy tool output dumps.
   - Records `lastStatus` (`completed`, `in_progress`, or `error`).
3. **Dispatch the bundled `/resume-antigravity <native_id>` skill** (in `apps/psionic-code/src/skills/bundled/resumeAntigravity.ts`):
   - Injects the structured `<foreign_session_handoff source="antigravity" id="...">` context block into the first turn.
   - Instructs the agent to:
     1. Briefly summarize where Antigravity left off (objective, completed work, current state/blockers) in 3–5 bullet points.
     2. Verify git status / modified files against the handoff before making assumptions.
     3. Ask the user how they want to proceed — **or**, if the user passed an explicit follow-up prompt (e.g. `psionic-code --continue-from antigravity:<id> "finish the tests"`), execute it immediately with full context.

### Why Hybrid (Structured Handoff + Bundled Skill) Beats Pure Raw Replay
- **Zero wire-schema fragility:** Works identically whether the user continues on `google/gemini-4-neon`, `google/gemini-4-carbon`, `google/gemini-4-helium`, or local `PQ4A`.
- **Cache-friendly:** Starts with a clean native system prompt and tool definitions, preserving prompt-cache hits on subsequent turns.
- **Fast & cheap:** Avoids replaying 100k+ tokens of stale Antigravity tool logs on every turn while still letting the agent inspect `rawTranscriptPath` on demand if it needs an exact earlier snippet.

---

## 6. User Experience Across OpenAgents Surfaces

### 6.1 Psionic Code TUI (`apps/psionic-code`)
1. **Unified `/resume` Picker (`src/tui/resumePicker.ts`):**
   - Merges Antigravity sessions alongside native Psionic Code sessions, sorted by `updatedAt` desc.
   - Displays a compact source badge (`antigravity`) next to the session title and relative timestamp.
   - Supports existing live search, `Ctrl+A` (cwd / worktree / all projects), and `Ctrl+V` inline preview (rendered from `buildHandoff()`).
   - Pressing `Enter` on an Antigravity row starts the continuation flow.
2. **Welcome Screen Hint:**
   - On a pristine Welcome screen, if `mostRecent(cwd, 10m)` finds an Antigravity session, display a subtle one-line hint:
     `Recent Antigravity session (3m ago): "<title>" — press Ctrl+R or /resume-antigravity <id>`
   - Immediately cleared if the user starts typing, switches `cwd`, or passes an explicit CLI prompt.
3. **Slash Command & Bundled Skill:**
   - `/resume-antigravity [id]` — with no `id`, continues the most recent Antigravity session for `cwd`; with an `id`, continues that specific conversation.
4. **CLI Flags (`src/cliArgs.ts`):**
   - `psionic-code --continue-from antigravity` (most recent in `cwd`)
   - `psionic-code --continue-from antigravity:<id> [optional follow-up prompt]`
   - Works in both interactive TUI and headless (`-p`) modes.

### 6.2 OpenAgents Desktop (`apps/desktop`)
- Reuses the exact same `ForeignSessionDiscovery` service from `@openagentsinc/agent`.
- Adds a **"Continue from Antigravity"** section/filter in the session picker and a subtle badge on continued threads (`Continued from Antigravity`).
- Conforms strictly to `DESIGN-BIBLE.md` (pure `#000000` ground, `Psionic Sans`, `<= 35` words per view, zero ALL-CAPS badges).

### 6.3 Configuration
Opt-in/out per tool in `~/.openagents/psionic-code/config.json` (all default `true` when the corresponding bundled skill is present):
```json
{
  "foreignSessions": {
    "antigravity": true,
    "claude": false,
    "codex": false,
    "cursor": false
  }
}
```

---

## 7. Phased Rollout & Verification Plan

### Phase 1 — Antigravity Continuation (MVP)
1. **`packages/agent/src/foreignSessions/`:**
   - `types.ts` (`ForeignSessionAdapter`, `ForeignSessionSummary`, `ForeignSessionHandoff`)
   - `antigravity.ts` (TypeScript port of `antigravity.coax` step parser + bounded scanner + handoff builder)
   - `service.ts` (Effect v4 `ForeignSessions` service + `ForeignScanCoordinator`)
   - Unit tests covering: `<USER_REQUEST>` extraction, `cwd` fallback order, truncated JSONL lines at EOF, symlink escape rejection, 30-day age cutoff, and 24k-char handoff budgeting.
2. **`apps/psionic-code/`:**
   - Bundled skill `src/skills/bundled/resumeAntigravity.ts` (`/resume-antigravity`).
   - `/resume` picker integration (`src/tui/resumePicker.ts`) with `antigravity` badge and `Ctrl+V` preview.
   - Welcome hint + `--continue-from antigravity[:<id>]` CLI flag.
   - End-to-end test: fixture Antigravity brain directory → `psionic-code --continue-from antigravity:<id> -p "summarize"` → verify live streaming turn accurately reflects fixture context.
3. **`apps/desktop/`:**
   - Wire `ForeignSessions` service into Desktop session picker.

### Phase 2 — Additional Foreign Agents
- Add `claude.ts` (`~/.claude/projects/` JSONL), `codex.ts` (`~/.codex/` SQLite/files), and `cursor.ts` adapters implementing `ForeignSessionAdapter`, plus `/resume-claude`, `/resume-codex`, `/resume-cursor` bundled skills.
