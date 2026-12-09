# Microsoft FreeHand Evaluation & OpenAgents Gap Analysis

**Date:** 2026-12-09  
**Audited Repository:** [`microsoft/FreeHand`](https://github.com/microsoft/FreeHand) @ `ee2e106` (`v0.1.5`, MIT License, paper [arXiv:2612.02442](https://arxiv.org/abs/2612.02442), *Freehand: The Bitter Lesson Comes to Agent Harnesses*)  
**Local Clone Evaluated:** `~/work/projects/repos/FreeHand` (static source & documentation audit only; zero scripts executed from cloned repository)  
**OpenAgents Baseline:** `OpenAgentsInc/openagents` `origin/main` @ `936cb1ab6f`  
**Related OpenAgents Research:**
- [`docs/research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md`](2026-12-01-small-model-harness-control-and-coding-agent-architecture.md)
- [`evals/paper-lab/opencode-v2-ablation-report.md`](../../evals/paper-lab/opencode-v2-ablation-report.md)
- [`docs/REPO-MAP.md`](../REPO-MAP.md)

---

## 1. Executive Summary & Core Verdict

**FreeHand** (part of Microsoft Research's AgentOpt series alongside SkillLens, SkillOpt, Resource2Skill, EnvOpt, and EvalOpt) is a clean, opinionated, ~21.7K-LOC Python coding-agent harness + TUI + local Web/Electron workbench built around a single Bitter Lesson thesis:

> **Give a frontier model a ~200-word descriptive runtime prompt (~0.35K tokens), one `bash` tool (with model-controlled `timeout_s`), direct write access to its own provider-native `transcript.json`, and a 1-line per-turn telemetry meter (`turn | context | cached | cost | elapsed`) — and let the model decide everything else.**

Across 11 frontier benchmark settings (Terminal-Bench 4, Terminal-Bench Science, Agents' Last Exam, OSWorld 2.1, and AutomationBench on GPT-6-astra, Claude Opus 5.5, and Gemini 4 Carbon), FreeHand reports **+5.1 percentage points higher mean score**, **45% lower mean cost**, and **17–62% faster wall-clock time** than Codex, Claude Code, Gemini CLI, OpenCode, Pi, DeepSeek Harness, and `mini-swe-agent`.

**Crucial empirical boundary condition (acknowledged by FreeHand itself):** With weaker or mid-tier models, **the order reverses**. On Terminal-Bench 4, first-party harnesses outperform FreeHand on GPT-6 Sol (`34.9%` vs `29.2%`), Claude Sonnet 5.5 (`41.6%` vs `34.9%`), and DeepSeek V4.1 Flash (`28.9%` vs `23.8%`).

### Strategic Verdict for OpenAgents

OpenAgents and FreeHand occupy complementary poles of the coding-agent design space:

1. **FreeHand proves OpenAgents is likely over-constraining frontier cloud models (`Gemini 4 Neon`, `Claude Opus 5.5`, `GPT-6-astra`)** in `@openagentsinc/agent`. Our own leave-one-out ablations (`evals/paper-lab/opencode-v2-ablation-report.md`) already showed that removing unverified harness scaffolding (session-start workspace maps, static MCP tool dumps) cuts `effectiveCostTokens` by `23–69%`. Yet `resolveAgentCapabilityProfile()` in `packages/agent/src/harness/systemPrompt.ts` still ships an ~8–10 KiB prescriptive system prompt, 10–12 static Tier-1 tools, harness-owned compaction/masking, and zero model-visible cost/context meter on frontier models.
2. **OpenAgents is decisively ahead on everything required for real multi-surface production and local sovereign models**: sandboxing and permission boundaries (FreeHand explicitly has **no sandbox and no approval prompts**), 16K–32K local model reliability (`vendor/psionic`, Inkling 2 Mini, Qwen4, Agent Q, `FireLoopMonitor`, `SingleMessageLoopDetector`, `FaithCheck`, Compact-Bench + MemTrace), high-fanout MCP batching (`@opencode/codemode` `execute_batch`), multi-surface Desktop/Web/iOS/Android + Convex sync + WorkOS + USD billing, voice/dictation, Pylon/PirateFace swarms, and `ATIF-v1.8` trajectory mining.
3. **FreeHand contains 7 concrete, immediately portable engineering gems on the human/runtime boundary** that do *not* conflict with OpenAgents' security or small-model invariants:
   - **Private-alternates 3-way merge per-turn undo (`snapshots.py`)** with non-blocking async pre-turn snapshotting (`tools_gate`) and cross-session overlap refusal.
   - **Per-turn model-visible telemetry meter (`status_line`)** so models can self-regulate exploration budget, cache efficiency, and context pressure.
   - **Opt-in `frontier_freehand` capability profile + paired ablation arm** (testing minimal prompt + lean tool surface + optional model-editable context pruning with last-good rollback).
   - **Out-of-band content-addressed lossless call trace (`calltrace.py`)** storing every exact wire payload and context edit outside the model's workspace.
   - **ACP v1/v2 stdio server mode (`openagents acp`)** leveraging our existing `@openagentsinc/effect-acp` SDK so Zed, JetBrains, and Chrome ACP can drive OpenAgents directly.
   - **Zero-kill rolling daemon upgrades (`daemon.py`)** that keep an active older daemon alive while `busy === true` and swap transparently once idle.
   - **Human-facing `bash.description` progress summaries + bounded silence reminders (`progress.py`)** and **origin-isolated local Web Preview**.

---

## 2. Deep-Dive Evaluation of `microsoft/FreeHand`

### 2.1 Codebase & Packaging Footprint

FreeHand is remarkably compact and disciplined (~21,720 LOC of Python in `src/freehand/`, 492 LOC in `desktop/main.js`, vanilla JS/CSS in `src/freehand/web/`, and 130+ test files under `tests/`):

| Subsystem | Files | Key Design Characteristics |
| --- | --- | --- |
| **Core Runtime** (`src/freehand/runtime/`) | `agent.py` (1,885 LOC), `providers.py` (1,809 LOC), `compaction.py` (261 LOC), `wsclient.py` (210 LOC), `calltrace.py` (182 LOC), `progress.py` (52 LOC), `shellenv.py` (43 LOC), `auth.py`, `copilot.py` | **Pure Python 3.9 stdlib** (except optional `anthropic` SDK when Anthropic provider is selected). Copies directly into Harbor/Docker task containers with zero pip installs. |
| **System Prompt** | `src/freehand/prompt.md` (7 lines, ~175 words) | Purely descriptive: names `bash`, `{transcript_path}`, `{image_part}`, and the per-turn status line. Zero workflow rules or prescriptions. |
| **CLI, TUI & Meter** | `cli.py` (1,371 LOC), `tui.py` (1,777 LOC), `ui.py` (3,344 LOC), `meter.py` (333 LOC), `session.py` (1,090 LOC), `control.py` (1,134 LOC) | Interactive `prompt_toolkit` + `rich` TUI with 60 fps OKLCH context-bar "slam" animation when the model shrinks its own context; headless `freehand -p`; `/model`, `/undo`, `/context`, `/new`. |
| **Web Server & Workbench** | `server.py` (1,289 LOC), `workbench.py` (774 LOC), `workbench_state.py` (89 LOC), `daemon.py` (170 LOC), `terminals.py` (108 LOC), `src/freehand/web/*.{js,css}` | Loopback HTTP/SSE server (`127.0.0.1` + bearer token), SQLite draft/UI state (`~/.freehand/workbench.sqlite3`), custom zero-dep PTY renderer (`terminal.js`), Files/Changes/Git/Worktree/Preview side panel. |
| **Desktop Shell** | `desktop/main.js` (492 LOC), `preload.js`, `recovery.js`, `updates.js`, `notice.js` | Thin Electron wrapper with zero agent logic; spawns `freehand web --background` and loads its loopback URL. Background server outlives window close and auto-exits after 600s idle. |
| **Snapshots & Undo** | `snapshots.py` (610 LOC), `gitflow.py` (230 LOC) | Shared per-folder private git repo under `~/.freehand/snapshots/` using `objects/info/alternates`; async pre-turn checkpoint gated by `tools_gate`; 3-way `git merge-file` undo preserving user edits. |
| **MCP & ACP** | `mcp.py` (526 LOC), `acp.py` (459 LOC), `acp_mcp.py` (336 LOC) | MCP accessed purely via bash CLI (`freehand mcp tools/call`, zero tool schema injection); `freehand acp` exposes ACP v1 over stdio with session-scoped stdio/Streamable-HTTP MCP isolation. |
| **Hooks & Benchmarks** | `hooks.py` (113 LOC), `integrations/harbor.py` (232 LOC) | User-only JSON-stdin lifecycle hooks (`on_session_start`, `pre_bash` blocking, `post_bash`, `post_turn`); Harbor `BaseAgent` adapter (`SUPPORTS_ATIF = False`). |

### 2.2 The Four Core Runtime Mechanisms

1. **Purely Descriptive Minimal Prompt (`src/freehand/prompt.md`)**  
   Seven lines total (~0.35K tokens including the single `bash` schema). Interactive sessions append only a 2-line `INTERACTIVE_NOTE`, and Web/Desktop sessions append a 4-line `DISPLAY_NOTE` for Markdown image links. No coding-style heuristics, no tool-routing checklists, no planning mandates.

2. **Single `bash` Tool with Model-Controlled Timeout & Human Description (`runtime/agent.py:273–318`)**  
   - Schema parameters: `command` (required), `timeout_s` (optional integer `1..86400`, default `120s`), and `description` (required in interactive/progress mode: a 5–10 word plain-language active-voice summary for the human UI, explicitly forbidden from echoing raw flags/paths).
   - Runs `bash -lc` in its own process group (`start_new_session=True`), killed cleanly via `os.killpg(..., SIGKILL)` on timeout or cancel.
   - Full stdout+stderr written to `log/outputs/tNNN_cK.txt`; transcript receives middle-truncated output (`40,000` chars default) with the exact file path to the full output.
   - Detached jobs are explicitly documented in the tool description (`nohup CMD > LOG 2>&1 &`).

3. **Model-Editable Provider-Native Context (`transcript.json` + `.state/transcript.last_good.json`)**  
   - After every turn, the runtime writes the exact API input array (`{"items": [...]}`) to `<session>/transcript.json` in the active provider's native format (OpenAI Responses, Anthropic Messages, or OpenAI Chat Completions).
   - Both mid-turn (after tool calls) and before the next model call, `load_transcript_if_edited()` hashes `transcript.json`. If modified by the model via `bash`, FreeHand adopts the edited list, preserves the current turn's tail items, logs a diff to the out-of-band `calltrace`, and sets `edited_pending = True`.
   - **Safety net:** If the provider API rejects the edited transcript (HTTP 400, schema 422, or stream validation error for unpaired tool IDs), FreeHand automatically restores `.state/transcript.last_good.json` and appends a `[harness]` error note explaining why the edit failed.
   - **Multimodal via transcript edit:** To view an image, the model inserts a provider-native image part directly into `transcript.json`; `viewed_images()` distinguishes pure image-view edits from context pruning.
   - **Opt-in rolling compaction (`runtime/compaction.py`):** Adapted from `pi-mono`, **off by default** (`enabled: false`), acting only as a last-resort overflow fallback when the window is exceeded. Preserves recent native turns verbatim without round-tripping.

4. **Per-Turn Self-Awareness Meter (`runtime/agent.py:1592–1598`)**  
   Appends a single developer/note line after every turn:
   ```text
   [harness] turn 12 | context 48,210 / 272,000 tokens | total in 214,800 (cached 162,400) out 9,320 | $0.84 | 3.4 min elapsed
   ```
   This gives frontier models direct feedback on context fill, prompt-cache hit ratio, dollar spend, and elapsed wall-clock time without imposing hard heuristic cutoffs.

### 2.3 Published Benchmark Results & Model-Tier Reversal

From `README.md` (5 benchmarks, 11 frontier settings vs. first-party harnesses):

| Benchmark | Model | FreeHand (Score / Cost) | First-Party Harness (Score / Cost) | Delta |
| --- | --- | --- | --- | --- |
| Terminal-Bench 4 | GPT-6-astra | **57.1%** / **$3.34** | Codex 54.6% / $6.13 | +2.5 pts / -45.5% cost |
| Terminal-Bench 4 | Claude Opus 5.5 | **61.9%** / **$3.38** | Claude Code 54.9% / $4.91 | +7.0 pts / -31.2% cost |
| Terminal-Bench 4 | Gemini 4 Carbon | **57.1%** / **$8.76** | Gemini CLI 49.5% / $13.72 | +7.6 pts / -36.2% cost |
| Terminal-Bench Science | GPT-6-astra | **63.8%** / **$8.54** | Codex 58.1% / $12.99 | +5.7 pts / -34.3% cost |
| Terminal-Bench Science | Claude Opus 5.5 | **55.2%** / **$8.16** | Claude Code 54.3% / $12.86 | +0.9 pts / -36.5% cost |
| Agents' Last Exam | GPT-6-astra | **67.5%** / **$2.06** | Codex 63.6% / $4.64 | +3.9 pts / -55.6% cost |
| Agents' Last Exam | Claude Opus 5.5 | **66.5%** / **$1.20** | Claude Code 62.2% / $2.29 | +4.3 pts / -47.6% cost |
| OSWorld 2.1 | GPT-6-astra | **76.2%** / **$4.51** | Codex 68.3% / $15.33 | +7.9 pts / -70.6% cost |
| OSWorld 2.1 | Claude Opus 5.5 | **80.1%** / **$2.09** | Claude Code 74.9% / $4.47 | +5.2 pts / -53.2% cost |
| AutomationBench | GPT-6-astra | **49.5%** / **$0.61** | Codex 44.8% / $0.89 | +4.7 pts / -31.5% cost |
| AutomationBench | Claude Opus 5.5 | **54.4%** / **$0.19** | Claude Code 47.9% / $0.27 | +6.5 pts / -29.6% cost |

**Lower-tier reversal on Terminal-Bench 4:**

| Model | FreeHand | First-Party Harness | Delta |
| --- | --- | --- | --- |
| GPT-6 Sol | 29.2% | **Codex 34.9%** | **-5.7 pts** |
| Claude Sonnet 5.5 | 34.9% | **Claude Code 41.6%** | **-6.7 pts** |
| DeepSeek V4.1 Flash | 23.8% | **DeepSeek Harness 28.9%** | **-5.1 pts** |

This reversal directly corroborates OpenAgents' own finding in [`docs/research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md`](2026-12-01-small-model-harness-control-and-coding-agent-architecture.md): smaller and mid-tier models *need* deterministic Layer-1 guardrails, whereas frontier models pay an unnecessary tax when forced through rigid harness crutches.

---

## 3. Side-by-Side Architecture & Capability Matrix

| Dimension | Microsoft FreeHand (`v0.1.5`) | OpenAgents (`origin/main` @ `936cb1ab6f`) | Advantage |
| --- | --- | --- | --- |
| **Core Stack** | Python 3.10+ (3.9 stdlib runtime), vanilla JS/CSS Web UI, thin Electron wrapper (`desktop/main.js`) | Root Effect v4 / TypeScript pnpm workspace (`packages/@openagentsinc/*`, `apps/{desktop,web,ios,android}`) + `@opencode/sdk/effect` + Coax (`apps/{cli,daemon}`, `runtime/*`, `protocols/*`, `vendor/{coax,psionic}`) | Split (FreeHand: simplicity & container portability; OpenAgents: full product platform) |
| **Harness Philosophy** | Single Bitter Lesson mode: minimal prompt, 1 tool, model-managed memory & timeouts | Multi-profile Three-Layer Control Plane (`resolveAgentCapabilityProfile`): frontier cloud + constrained 16K/32K local Psionic + Agent Q + subagent archetypes | Split (OpenAgents handles local/small models; FreeHand wins frontier minimalism) |
| **System Prompt Size** | ~200 words (~0.35K tokens incl. tool spec) | ~8–10 KiB (`buildHillclimbedCodingSystemPrompt` cloud), 1.4–2.2 KiB (`buildCompactLocalCodingSystemPrompt` Psionic), 3.2 KiB scouts | **FreeHand** (for frontier models) |
| **Tool Surface** | 1 tool (`bash` with `command`, `timeout_s`, `description`) | Tier-1 static core (<= 5K tok: `read`, `edit`/`patch`, `write`, `glob`, `grep`, `shell`, `question`, `ack_notification`, `get_dynamic_tools`, `call_dynamic_tool`) + Tier-2 dynamic namespaces (`openagents`, `swarm`, `rsi`, `automation`, `mcp`, `lsp`, `artifact`, `external_agents`) + `execute_batch` (`@opencode/codemode`) | Split (FreeHand: zero schema tax; OpenAgents: structured edits, safety gating, `-57%` batch fanout cost) |
| **MCP Integration** | CLI-over-bash (`freehand mcp tools/call`); 0 static schema tokens; session-scoped MCP daemon for ACP; user-only config | Tier-2 dynamic MCP catalog (`get_dynamic_tools` / `call_dynamic_tool`), disk schema projection (`projectMcpCatalogToDisk`), Two-Step Smart Mode approval on mutating calls, `execute_batch`, Effect MCP 2026 server + MCP Apps UI | **OpenAgents** (safety, batching, MCP Apps), with FreeHand simpler for pure-CLI zero-token discovery |
| **Context Management** | Model-editable `transcript.json` + automatic `.state/transcript.last_good.json` rollback; opt-in pi-mono compaction (off by default, overflow fallback only) | Harness-owned Compact-Bench structured compaction (`compactionBuilder.ts`), MemTrace, working-set restore, sticky break-even obs-masking, `SummarizationGrowthGuard`, role-spoofing sanitizer, Agent Q epoch symbolic ledger | Split (OpenAgents: vastly safer for local/long/untrusted runs; FreeHand: frontier self-pruning agency) |
| **Model-Facing Meter** | 1-line per-turn `status_line` (turn, context/window, total in/cached/out, USD cost, elapsed min) | No per-turn token/cache/cost/time meter injected to model; has `context_delta` + `LongReasoningReminder` | **FreeHand** |
| **Loop & Runaway Guards** | `max_turns`, `max_cost_usd`, 3x empty-reply retry, classifier refusal hard-stop | `FireLoopMonitor`, in-stream `SingleMessageLoopDetector`, read-only spin cap, `FaithCheck` receipt grounding, sampler repetition penalties, `FileOperationLockManager`, `thinkingCap` | **OpenAgents** |
| **Undo & Snapshots** | Private per-folder git repo under `~/.freehand/snapshots/` using `objects/info/alternates`; works on non-git folders; async pre-turn `tools_gate`; 3-way `git merge-file` undo preserving user edits + overlap refusal | `packages/agent/src/checkpoints/gitCheckpointer.ts`: writes `refs/openagents-checkpoints/<id>` into project's `.git/` using temp `GIT_INDEX_FILE`; requires git repo with root commit; whole-tree restore | **FreeHand** |
| **Transport & Steering** | Stdlib RFC 6455 WebSocket (`wsclient.py`) for live Responses mid-turn steering + HTTPS fallback; `prompt_cache_key` + Claude 3-point sliding cache; `/model` cross-API transcript conversion (`switch_api`); unbounded connection retry; image/reasoning auto-strip recovery | `@opencode/sdk/effect` streaming, `< 400 ms` mid-thinking steer preemption, queue/steer inbox, `prefixFreeze` (`+25.9 pp` cache hit, `-22.4%` cost), Zstd >= 32 KiB uplink compression, BYOK/Neon/Psionic/Fireworks/Agent Q plugins | Split (OpenAgents: Zstd, `prefixFreeze`, multi-engine; FreeHand: stdlib WS, cross-API live switch, self-healing strip) |
| **ACP Protocol** | **ACP v1 stdio server** (`freehand acp`) for Zed, JetBrains, Chrome ACP with session MCP injection; no ACP client, no v2, no HTTP/WS | Full **Effect v4 ACP v1 & v2 SDK** (`@openagentsinc/effect-acp`, Stdio/HTTP/WS/In-Memory + TCK) used as **client** (Antigravity `agy`, P2P `/openagents/acp/1`); **no standalone `openagents acp` server** | Split (OpenAgents has stronger SDK; FreeHand ships usable editor-facing server) |
| **Surfaces & Daemon** | CLI/TUI + local Web + thin Electron Desktop sharing `~/.freehand/` via auto-idle daemon with **zero-kill stale-build drain** (`daemon.py`) | Electron Desktop + Web SSR/SPA + iOS (SwiftUI + WKWebView) + Android + Coax CLI + Coax `openagents-host` daemon + Convex live cross-device sync | **OpenAgents** (surface breadth & sync), **FreeHand** (rolling daemon swap & lightweight CLI/TUI) |
| **Workbench UX** | Files, Changes (side-by-side + diff comments to composer), Git, Worktrees, multi-tab PTY terminal (`terminal.js`), **origin-isolated local Web Preview**, Service Health, Trash | `@effect/ui` Darklit workbench, DiffView, FileEditor, GitActionsBar, ExecutionRail, EnvironmentsTopologyMap, Surgery Studio, Qwen4 Viz, Swarm Inspector, Voice, Artifacts, Governance Approvals | Split (OpenAgents: broader product views; FreeHand: tighter diff-comment + isolated local preview + zero-config PTY) |
| **Security & Sandbox** | **Explicitly NO sandbox and NO approval prompts**; commands run as host user and can read `~/.freehand/auth.json`; folder trust only gates `AGENTS.md`/skills; user-only `pre_bash` hook & `shell_environment_policy` | OpenCode interactive approvals, Two-Step Smart Mode MCP gating, macOS TCC + workspace confinement (`tccAndOutput.ts`, `worktreeConfinement.ts`, `git-guard.coax`), prompt-injection sanitization, local at-rest encryption (`localFieldCipher.ts`), `Dockerfile.sandbox`, `#authority` mutation-tested rules (`coax mutate`) | **OpenAgents (Decisive)** |
| **Local ML & Multi-Agent** | None (BYOK/cloud/OpenAI-compat local endpoints only; single-agent loop) | `vendor/psionic` pure-Coax Metal/CUDA inference (Inkling, Qwen4, Ergo, Olmicro), Pylon P2P mesh, PirateFace BitTorrent model swarm, subagent archetypes, sovereign Claude/Antigravity delegates, `/rsi` autonomous hillclimbing | **OpenAgents (Decisive)** |
| **Observability & Traces** | Out-of-band content-addressed `calltrace.py` (`blobs.jsonl` + prefix-delta `requests.jsonl` with HTTP SHA verification); `journal.jsonl`; **no ATIF export** | `ATIF-v1.8` trajectory pipeline (`evals/session-history/`), SQLite FTS5 cross-session search (`conversationSearch.ts`), `opencode.db`, friction hillclimbing; lacks content-addressed exact-HTTP delta trace | Split |
| **Benchmarks & UI Tests** | Harbor `BaseAgent` (zero-dep stdlib copied into container); 130+ tests incl. hit-testable Chrome `browser_ui.py` + 42-step seeded UI fuzz journeys | `evals/paper-lab/` paired ablations, `evals/terminal-bench/` (Coax `flawed_agent.py` + `openagents_coax_agent.py`), `evals/company-agent-bench/`, `evals/fastpath-bench/`, `apps/web` `shots` + `check:ui` + `eval:ade` | Split (OpenAgents: richer eval suites; FreeHand: hit-testable UI fuzzing & zero-dep container runner) |

---

## 4. Detailed Gap Analysis — Where FreeHand Is Ahead of OpenAgents

### Gap 1 (P0): No Frontier-Minimal ("Freehand") Capability Profile or Paired Ablation Arm
- **What FreeHand does:** Eliminates strategy rules, multi-tool boilerplate, and forced auto-compaction for frontier models (`GPT-6-astra`, `Claude Opus 5.5`, `Gemini 4 Carbon`), yielding `+5.1 pts` accuracy and `-45%` cost over structured first-party harnesses.
- **What OpenAgents does today:** `resolveAgentCapabilityProfile()` (`packages/agent/src/harness/systemPrompt.ts:386–556`) distinguishes `cloud_frontier_standard`, `cloud_patch_family`, `local_psionic_medium`, `local_psionic_constrained`, `fast_subagent_scout`, and `coordinator_leader`. On frontier cloud models, `buildHillclimbedCodingSystemPrompt()` still injects ~8–10 KiB of prescriptive tool-routing, workflow, and efficiency prose plus 10–12 static Tier-1 tool schemas.
- **Why this matters:** Our own Wave 1–3 ablations in `evals/paper-lab/opencode-v2-ablation-report.md` proved that *removing* unnecessary prompt/schema weight consistently helps `google/gemini-4-neon`, yet we have never tested an extreme minimal baseline (`frontier_freehand`) against our full hillclimbed harness on `evals/paper-lab/` or Terminal-Bench 4!
- **Gap:** We do not know empirically which parts of our 10 KiB cloud prompt and 10+ Tier-1 tools still earn their keep on `Gemini 4 Neon` / `Claude Opus 5.5` / `GPT-6-astra` versus acting as a Bitter Lesson cage.

### Gap 2 (P0): No Model-Visible Per-Turn Telemetry Meter (`status_line`) or Self-Managed Context Pruning
- **What FreeHand does:**
  1. Appends a single-line meter after every turn (`turn | context / window | total in (cached) out | cost | elapsed`), giving the model live visibility into context saturation, cache efficiency, and spend.
  2. Exposes `transcript.json` as an editable artifact so frontier models can prune stale logs, superseded file reads, and old screenshots on their own schedule — backed by `.state/transcript.last_good.json` automatic rollback on API schema rejection.
- **What OpenAgents does today:** Tracks token usage, cache hits, and spend in UI/telemetry, and appends `<context_delta>` / `LongReasoningReminder` notes, but **never shows the model its own context fill, cache hit ratio, cost, or elapsed time**, and gives the model **zero direct control** to evict stale tool outputs or prune completed sub-tasks from its own context (relying exclusively on harness-triggered observation masking or auto-compaction).
- **Important nuance:** Giving raw filesystem write access to the live OpenCode SQLite DB would violate OpenAgents' prompt-injection and role-spoofing invariants (`sanitizeNonUserTextForCompaction` in `compactionBuilder.ts`). The OpenAgents-native adaptation is:
  - Always inject a **1-line `<meter>` trailer** on cloud/frontier profiles (zero security risk, ~25 tokens/turn, preserves prefix cache because it appends at the tail).
  - Expose a **constrained, schema-validated `prune_context` / `compact_range` tool** (or opt-in sandboxed transcript view in `frontier_freehand` benchmark mode) that preserves immutable user-goal / security constraints while letting frontier models drop stale tool outputs or fold completed subtasks by turn/tool ID.

### Gap 3 (P0): In-Repo Whole-File Git Checkpoints vs. Private-Alternates 3-Way Merge Undo & Async `tools_gate`
- **What FreeHand does (`src/freehand/snapshots.py`, 610 LOC):**
  - Stores checkpoints in a **private git repository** under `~/.freehand/snapshots/<name>-<hash>` that borrows the project's existing objects via `objects/info/alternates` — **zero writes to the user's `.git/refs` or `.git/index`**, and **works seamlessly even in non-git folders** or unborn repositories!
  - Runs the pre-turn checkpoint **asynchronously on a background thread (`checkpoint_async`)** so turn-1 time-to-first-token is never blocked; `Agent.tools_gate` blocks only the first `bash` call if the snapshot hasn't finished yet.
  - Records **both turn-start and turn-end commits**, enabling **`git merge-file` 3-way reverse-merge undo**: if the user edited other lines of a file after the agent finished, undo reverts *only* the agent's lines and keeps the user's edits ("Keeps your changes"). If the user edited the *same* lines, undo pauses with a conflict preview ("Overwrites your changes") and saves a restore snapshot ("Put them back") if forced.
  - Detects **cross-session temporal overlap** in the same directory and refuses ambiguous one-click undo rather than silently clobbering another chat's edits.
  - Excludes `> 1 MB` files and build caches (`node_modules`, `.venv`, etc.) permanently per session so snapshots stay fast, and guards against nested git repos (`_check_restore`) and WSL/macOS case-insensitive filesystems (`ignores_case`).
- **What OpenAgents does today (`packages/agent/src/checkpoints/gitCheckpointer.ts`):**
  - Safely uses a temporary `GIT_INDEX_FILE` and checks rebase/merge/unmerged states (`checkGitBusyState`), which is solid.
  - **Gaps vs. FreeHand:**
    1. Fails on non-git folders and unborn repos (`HEAD^{commit}` required).
    2. Writes `refs/openagents-checkpoints/<id>` into the user's own `.git/`.
    3. Restores whole files from the checkpoint tree rather than performing 3-way line-level reverse-merge around subsequent human edits.
    4. No non-blocking `tools_gate` async checkpoint overlap with turn-1 LLM prefill.
    5. No cross-session overlap guard when two chats touch the same folder without worktrees.

### Gap 4 (P1): Lossless, Content-Addressed Out-of-Band Call Trace (`calltrace.py`)
- **What FreeHand does (`src/freehand/runtime/calltrace.py`, 182 LOC):**
  - Stores every model request and context edit outside the session directory (`$FREEHAND_HOME/trace/<id>`) in two append-only files: `blobs.jsonl` (SHA-256 content-addressed unique JSON items) and `requests.jsonl` (storing only `keep` prefix length + `add` hashes + `cache_points` + exact wire `sha` of the sent HTTP payload).
  - Reconstructs any historical wire request byte-for-byte (`Reader.body(n)`) and verifies `Reader.check(n)` against the recorded SHA, at near-zero disk cost even across 200-turn sessions.
- **What OpenAgents does today:** Stores sessions in `opencode.db` and exports `ATIF-v1.8` trajectories (`evals/session-history/`), which is great for friction mining and replay, **but** does not keep a lightweight content-addressed exact-wire-request + prefix-delta audit log capable of proving exact prompt-cache prefix invariance and exact HTTP bytes sent per turn across retries and compactions.

### Gap 5 (P1): Exposing OpenAgents as an ACP Server (`openagents acp`) for External Editors
- **What FreeHand does (`acp.py`, `acp_mcp.py`, `docs/acp.md`):** Ships `freehand acp`, a turnkey ACP v1 stdio server allowing Zed, JetBrains AI Assistant, and Chrome ACP to launch FreeHand as a custom agent, stream text/reasoning/tool output, cancel cleanly, reload saved sessions, and inject session-local stdio or Streamable-HTTP MCP servers with fail-closed credential isolation.
- **What OpenAgents does today:** OpenAgents built a **stronger** standalone protocol SDK — `@openagentsinc/effect-acp` (`packages/effect-acp/`, pure Effect v4, ACP v1 & v2, Stdio/HTTP/WS/In-Memory transports, TCK tests) — and uses it as a **client** to drive Antigravity (`antigravityAcpRunner.ts`) and P2P `/openagents/acp/1`. Yet OpenAgents does **not** ship a user-facing `openagents acp` stdio server command so Zed, JetBrains, or Neovim users can run OpenAgents / Agent Q / Psionic directly inside their editor.

### Gap 6 (P1): Zero-Kill Rolling Daemon Upgrades & Seamless CLI ↔ Web ↔ Desktop Session Continuity
- **What FreeHand does (`src/freehand/daemon.py`, `desktop/main.js`, `agent.py:sync`):**
  - Computes a content hash `build_id()` across installed package files. When a newer CLI/Desktop starts while an older background server is still running a turn (`busy === true`), it marks the connection `stale: true`, displays a non-intrusive banner, keeps using the old daemon until all active turns finish, and replaces it cleanly once `busy === false`.
  - Uses per-session `flock` advisory locks (`session.lock`) + `sync()` via `transcript_sha` so CLI, Web, Desktop, and ACP share `~/.freehand/sessions/` cleanly without corrupting active turns.
- **What OpenAgents does today:** `apps/desktop/` embeds `@openagentsinc/agent` directly inside the Electron main process (closing/updating Desktop stops in-process runs unless offloaded to Cloud Sandbox or `openagents-host` daemon), and `apps/cli/` (`openagents` in Coax) does not share a single live session directory/lock protocol with Desktop's embedded OpenCode engine.

### Gap 7 (P1): Progress-Update Ergonomics (`bash.description` + Bounded Silence Budget) & Workbench Micro-UX
- **What FreeHand does well on human-facing UX:**
  - **Human-readable step titles (`bash.description`) without leaking raw chain-of-thought:** Web/Desktop hides raw intermediate reasoning summaries by default and renders each bash step's concise plain-language `description` as the live activity status and collapsed timeline row (auto-expanding only on failure).
  - **Bounded silence reminders (`runtime/progress.py`, 52 LOC):** If the model goes silent for 5 responses or 60s without a user-facing sentence, injects a single short reminder (capped at `MAX_REMINDERS = 3`, re-armed per reminder) riding on the existing request.
  - **Origin-isolated local Web Preview:** Serves embedded dev-server preview via a distinct loopback hostname so the app's cookies/storage can never leak to user dev servers, with desktop/mobile width toggles.
  - **Diff-review-to-composer commenting:** Click/select lines in the Changes/Git diff panel to attach structured file+line review comments directly to the composer draft without auto-sending.
  - **Hit-testable Chrome UI interaction contract & seeded fuzz suite (`tests/browser_ui.py`):** Tests real pointer hit-testing (catching occluded buttons that `.click()` misses) and runs a 42-action seeded daily-journey sequence checking menu/focus/draft invariants.
- **What OpenAgents does today:** OpenAgents has strong UI gates (`pnpm --dir apps/web shots`, `check:ui` control inventory + duplicate-action check, `eval:ade`), `DiffView`, `ExecutionRail`, and `LongReasoningReminder`, **but** lacks: (a) a separate-origin loopback web preview panel in Desktop/Web workbench, (b) inline diff-line comment chips into the composer, (c) explicit hit-testable seeded UI interaction fuzzing, and (d) bounded silence-budget user progress reminders separate from internal reasoning.

### Gap 8 (P2): Zero-Dep Container Harbor Adapter for `@openagentsinc/agent` & Cross-API Self-Healing
- **What FreeHand does:**
  - `integrations/harbor.py` copies pure-stdlib `src/freehand/runtime/` straight into any Harbor container (auto-bootstrapping distro `python3` if absent and handling non-root `USER` staging cleanly).
  - `switch_api()` converts live `transcript.json` seamlessly across OpenAI Responses ↔ Anthropic Messages ↔ OpenAI Chat Completions when the user runs `/model` mid-session, automatically stripping unverified encrypted reasoning blocks.
  - Self-healing API recovery automatically strips poisoned images (`image_input_error`), strips rejected reasoning signatures, repairs unpaired tool calls after crashes, retries empty replies 3x without polluting history, and waits unboundedly for dropped network connections (`unbounded_connection_retries`) without failing a long session.
- **What OpenAgents does today:** `evals/terminal-bench/harbor_adapter/` has adapters for Coax Flawed (`flawed_agent.py`) and Coax/AGY (`openagents_coax_agent.py`), **but no Harbor adapter running our flagship `@openagentsinc/agent` (`OpenAgentsEngine`) harness on Terminal-Bench 4** to directly benchmark OpenAgents Desktop's real engine against FreeHand.

---

## 5. Where OpenAgents Is Decisively Ahead of FreeHand (Do Not Regress)

Any adoption of FreeHand ideas **must preserve** the structural advantages where OpenAgents is far ahead:

1. **Defense-in-Depth Security & Enterprise Boundaries:** FreeHand's security model is explicitly *"no sandbox, no approval prompt; any bash command can read `~/.freehand/auth.json` and exfiltrate SSH/cloud keys."* OpenAgents has interactive permission gates, Two-Step Smart Mode MCP mutation approvals (`formatMcpTwoStepEscalationReminder`), macOS TCC & workspace-confinement guards (`tccAndOutput.ts`, `worktreeConfinement.ts`, `git-guard.coax`), prompt-injection role-spoofing sanitization (`sanitizeNonUserTextForCompaction`), local at-rest encryption (`localFieldCipher.ts`), `Dockerfile.sandbox`, and mutation-tested `#authority` policies (`coax mutate` to zero surviving mutants).
2. **Local & Constrained-Model Reliability (`vendor/psionic` + Layer-1/2 Control):** FreeHand fails badly on mid/small models (`-5.1` to `-6.7 pts` on TB-4 even on Sonnet 5.5 / GPT-6 Sol / DeepSeek V4.1 Flash) and has no local inference stack. OpenAgents runs sovereign local models natively on Metal/CUDA (`vendor/psionic`: Inkling 2 Mini, Qwen4 35B-A3B, Ergo, Olmicro) and protects them with `FireLoopMonitor`, `SingleMessageLoopDetector`, `FaithCheck`, Compact-Bench + MemTrace, sampler repetition penalties, and Agent Q's epoch-compiled symbolic ledger.
3. **High-Fanout MCP & Programmatic Batching (`@opencode/codemode`):** FreeHand's CLI-via-bash MCP model requires sequential shell round-trips or ad-hoc bash scripting for multi-page API pagination. OpenAgents' scoped Tier-2 `openagents.execute_batch` collapsed 21 paginated MCP calls into 1 confined batch (`-69.5%` prompt tokens, `-57.0%` effective cost, `-42.5%` wall time) with zero static Tier-1 schema overhead.
4. **True Multi-Surface Platform & Cloud Sync:** FreeHand is a local single-machine developer tool (macOS/Linux/WSL2; no native Windows, no mobile, no cloud sync). OpenAgents ships unified `@effect/ui` across Electron Desktop (macOS/Windows/Linux), Web SSR/SPA, iOS (SwiftUI + WKWebView), Android, Coax CLI, and `openagents-host` daemon, with WorkOS auth, Convex live cross-device sync, USD credits billing, and Gemini Live voice/dictation.
5. **Multi-Agent Orchestration, P2P Swarms & RSI:** FreeHand is strictly a single-loop agent. OpenAgents supports parallel specialist subagents (`explore`, `past_chat`, `verify`, `coordinator`), sovereign external delegates (Antigravity ACP, Claude Agent SDK), Pylon P2P compute mesh, PirateFace BitTorrent model distribution, and `/rsi` autonomous hillclimbing.
6. **Standardized Trajectory Mining (`ATIF-v1.8`):** FreeHand sets `SUPPORTS_ATIF = False` in Harbor. OpenAgents natively produces and mines `ATIF-v1.8` trajectories (`evals/session-history/`), paired live ablations (`evals/paper-lab/`), and friction hillclimbing scorecards.

---

## 6. Prioritized Adaptation Roadmap for OpenAgents

Every runtime change below must clear the falsification criteria from [`evals/paper-lab/opencode-v2-ablation-report.md`](../../evals/paper-lab/opencode-v2-ablation-report.md) (`Rescued - Damaged >= 0`, measured `effectiveCostTokens` / wall-time improvement, and zero security regressions).

| Priority | Initiative | OpenAgents Target Files | Concrete Scope & Acceptance Gate |
| --- | --- | --- | --- |
| **P0-1** | **Per-Turn Model-Visible `<meter>` Trailer** | `packages/agent/src/plugin/promptAndContextHooks.ts`, `packages/agent/src/oaHarnessCore.ts` | Append a 1-line tail status (`turn \| context / window \| total in (cached) out \| $cost \| elapsed min`) on cloud/frontier profiles without invalidating prefix caches (`prefixInvalidations == 0`). Ablate in `evals/paper-lab/` across `dep_sync`, `anti_spiral`, `compaction`, `prefix_cache`. |
| **P0-2** | **Upgrade `gitCheckpointer.ts` to Private-Alternates 3-Way Merge Undo + Async `tools_gate`** | `packages/agent/src/checkpoints/gitCheckpointer.ts`, `packages/agent/src/checkpoints/checkpointLane.ts` | (1) Move checkpoint store out of user `.git/refs` into `~/.openagents/snapshots/<workspace-hash>` using `objects/info/alternates` (so non-git and unborn repos work too); (2) record turn-start + turn-end commits; (3) implement `git merge-file` 3-way reverse-merge undo with conflict preview & post-turn user-edit preservation; (4) run pre-turn checkpoint asynchronously behind a first-tool-call gate (`tools_gate`) so turn-1 latency is `0 ms`; (5) detect concurrent session overlap. |
| **P0-3** | **Paired `frontier_freehand` Ablation Profile & Harbor Adapter for `@openagentsinc/agent`** | `packages/agent/src/harness/systemPrompt.ts`, `evals/paper-lab/`, `evals/terminal-bench/harbor_adapter/` | Add an experimental `frontier_freehand` capability profile (ultra-minimal ~0.4K-token descriptive prompt + `<meter>` + bash-first or lean 4-tool core + opt-in model-invoked `prune_context` tool) and a Harbor adapter for `@openagentsinc/agent`. Run head-to-head paired ablations (`frontier_freehand` vs `cloud_frontier_standard`) on `evals/paper-lab/` and a Terminal-Bench 4 subset with `Gemini 4 Neon` and `Claude Opus 5.5` before changing any production default. |
| **P1-1** | **Ship `openagents acp` Stdio Server** | `packages/effect-acp/`, `apps/cli/` (or `packages/agent/` bin entrypoint) | Expose OpenAgents / Agent Q / Psionic over ACP v1/v2 stdio using our existing `@openagentsinc/effect-acp` SDK, supporting `initialize`, `session/new`, `session/prompt`, `session/cancel`, `session/load`, and session-scoped MCP server injection (preserving OpenAgents' permission/Smart-Mode boundary rather than FreeHand's unsandboxed pass-through). Verify against Zed and the ACP TCK. |
| **P1-2** | **Lossless Content-Addressed Wire Call Trace** | `packages/agent/src/engine/`, `evals/session-history/` | Add an opt-in (default-on in evals/dev) out-of-band `blobs.jsonl` + prefix-delta `requests.jsonl` recorder storing exact wire frames, cache breakpoints, context edits, and SHA-256 verification outside the agent's workspace for zero-overhead prompt-cache & compaction debugging. |
| **P1-3** | **Bounded User Progress Reminders & Plain-Language Step Titles** | `packages/agent/src/plugin/promptAndContextHooks.ts`, `packages/agent/src/dynamicTools.ts`, `apps/web/src/client/` | Add an optional bounded silence-budget reminder (e.g., after 5 silent tool turns or 60s, max 3 per turn, riding on existing calls) and require/prefer concise active-voice `description` strings on `shell` calls for collapsed Desktop/Web timeline rows. |
| **P1-4** | **Origin-Isolated Local Web Preview & Diff-Line Review Comments** | `apps/desktop/src/main/`, `apps/web/src/client/`, `packages/ui/src/DiffView.ts` | Add a distinct-loopback-hostname preview pane (preventing app cookie/storage leakage and blocking top-level navigation) and click-to-comment line selection in `DiffView` that appends structured file+line references to the composer draft. |
| **P2-1** | **Cross-Provider Live Session Self-Healing & Zero-Kill Daemon Drain** | `packages/agent/src/engine/`, `apps/daemon/host-daemon.coax`, `apps/desktop/src/main/` | Port FreeHand's automatic poisoned-image strip, invalid-reasoning-signature strip on mid-session `/model` provider switch, unbounded offline-recovery backoff for long sessions, and `stale`/`busy` drain semantics for `openagents-host` upgrades. |

### Explicit "Do NOT Adopt" List

- **Do NOT drop OpenAgents' permission prompts, TCC guards, or sandbox boundaries** to mimic FreeHand's unsandboxed default. FreeHand itself warns users to wrap it in a Docker container for untrusted code; OpenAgents' desktop/enterprise users rely on built-in confinement.
- **Do NOT remove Layer-1 deterministic guardrails (`FireLoopMonitor`, `SingleMessageLoopDetector`, `FaithCheck`, Compact-Bench + MemTrace)** from local Psionic, Agent Q, or mid-tier model profiles — FreeHand's own Terminal-Bench 4 data proves minimal harnesses regress `-5.1` to `-6.7 pts` below the frontier tier.
- **Do NOT replace `openagents.execute_batch` (`@opencode/codemode`) with pure-bash MCP loops** — our paired `p_dt_03` ablation already proved `execute_batch` saves `57.0%` effective cost on high-fanout MCP workloads with `0` static overhead on normal coding turns.
- **Do NOT expose raw database/transcript files for unvalidated agent filesystem edits** outside an explicitly sandboxed benchmark arm; keep user-goal immutability and `sanitizeNonUserTextForCompaction` intact.
