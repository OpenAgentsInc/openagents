# Agent Q Fast-Path & Reflex Response Specification

**Date:** 2026-12-07  
**Status:** Architecture & Implementation Specification (`v1.0`, targeting `v1.0.0-rc12+`)  
**Baseline Audited:** `origin/main` @ `5fb31e710f`  
**Scope:** Eliminating multi-second cold-LLM latency on trivial conversational, status, and deterministic lookup turns (such as `"hi are you tehre"` taking `17.7s TTFT` on `Agent Q · 29.6 tok/s · DSpark`) via a **tiered, `#authority`-gated, programmatically extensible Fast-Path Response Engine (`q.fastpath.router`)** spanning `packages/shared/`, `packages/agent/`, `runtime/agent/`, `protocols/proto/`, `packages/ui/`, `apps/desktop/`, `apps/web/`, CLI (`oa-desktop agent-q`), SDK (`AgentQClient`), REST (`/v1/agent-q/fastpath/*`), and MCP (`/mcp/openagents`).

**Companion Specifications:**
- [`MASTER_SPEC.md`](MASTER_SPEC.md) — Agent Q 5-layer full-stack co-design, Effect v4 `Layer`/`Scope` plugin graph, Effect/Coax boundary, and `Snapshot A`/`B` prefix physics
- [`symbolic-reasoning-lessons.md`](symbolic-reasoning-lessons.md) — Four-Kind Step Algebra (`Operation | Judgment | Session | Controller`), Step-0 probes, `QSymbolicStateLedger`, and Expected-Total-Cost $\mathcal{L}(\pi)$
- [`PROGRAMMATIC_CONTROL.md`](PROGRAMMATIC_CONTROL.md) — Unified two-way Desktop UI ↔ Programmatic Control (`AgentQClient`, `oa-desktop agent-q`, `/v1/*`, `/v1/chat/completions`, `/mcp/openagents`)
- [`SPLIT_INFERENCE_EXECUTION_SPEC.md`](SPLIT_INFERENCE_EXECUTION_SPEC.md) — Split `(QLlmRoute, QExecutionWorld)` routing, remote GPU wake (`/v1/infer/ensure`), and `secretMasker` egress rules
- [`TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](TERMINAL_BENCH_HILLCLIMBING_SPEC.md) — Benchmark purity, `ATIF-v1.8` deterministic replay, and Ch 274 promotion gates
- [`AGENTIC_PRETRAINING_SPEC.md`](AGENTIC_PRETRAINING_SPEC.md) — Trace-native `Layer 2.5` `Judgment` sidecars (`Olmicro-275M-Agentic` / `Q-Inkling-103M`)

> **Honesty & verification discipline (`AGENTS.md`):** Nothing in this specification is marked shipped until implemented and verified end-to-end on real packaged builds. Section 1 separates **exact current behavior on `origin/main` (`5fb31e710f`)** from **Waves F0–F5 specified to build and verify**.

---

## Table of Contents

1. [Incident Forensics & Ground-Truth Codebase Audit](#1-incident-forensics--ground-truth-codebase-audit)
2. [Core Architecture: Four-Tier Reflex-to-Reasoning Ladder (`R0 → R3`)](#2-core-architecture-four-tier-reflex-to-reasoning-ladder-r0--r3)
3. [Deterministic Matcher Engine, Normalization & The Compound-Prompt Law](#3-deterministic-matcher-engine-normalization--the-compound-prompt-law)
4. [`#authority` Coax Admission Gate & Safety Wall (`runtime/agent/q_fastpath.coax`)](#4-authority-coax-admission-gate--safety-wall-runtimeagentq_fastpathcoax)
5. [Programmatic Extensibility: Schemas, Registry, Plugins & Five Control Surfaces](#5-programmatic-extensibility-schemas-registry-plugins--five-control-surfaces)
6. [Self-Growing Optimization Loop: Transcript Mining, Shadow Mode & Auto-Demotion](#6-self-growing-optimization-loop-transcript-mining-shadow-mode--auto-demotion)
7. [Session Continuity, `Snapshot A`/`B` Warmup Co-Design & Step-0 Preservation](#7-session-continuity-snapshot-ab-warmup-co-design--step-0-preservation)
8. [Starter Built-In Rule Catalog (`R0` Reflex & `R1` Read-Only Lookups)](#8-starter-built-in-rule-catalog-r0-reflex--r1-read-only-lookups)
9. [Truthful UI Telemetry, 1-Click Escape Hatch & Wire Contracts](#9-truthful-ui-telemetry-1-click-escape-hatch--wire-contracts)
10. [Phased Implementation Roadmap (Waves F0–F5) & Verification Gates](#10-phased-implementation-roadmap-waves-f0f5--verification-gates)

---

## 1. Incident Forensics & Ground-Truth Codebase Audit

### 1.1 Anatomy of an Unconscionable `17.7s` Greeting

On `origin/main` (`5fb31e710f`), opening a fresh chat in OpenAgents Desktop with Agent Q routed to a remote/local inference node (`DSpark` at `29.6 tok/s`) and sending a 4-word typo-bearing presence check:

```text
User:      hi are you tehre
Assistant: [Thought]
           Hi! Yes, I'm here. How can I help you today?
Footer:    Agent Q · 29.6 tok/s · 17.7s TTFT · DSpark
```

Waiting **`17.7 seconds`** for 11 words of phatic acknowledgment destroys the interactive feel of a local-first desktop assistant. Auditing the exact live code path on `origin/main` reveals **five compounding root causes** — plus **one hidden Turn-2 accuracy bug**:

| # | Root Cause in `origin/main` | Exact File & Line Reference | Latency / Correctness Cost |
| :---: | :--- | :--- | :--- |
| **1** | **Zero pre-LLM reflex/lookup router** | `apps/desktop/src/main/ipc/desktopMessageRouter.ts:401-469`<br>`packages/agent/src/q/programmaticControl.ts:993-1050`<br>`packages/agent/src/OpenAgentsEngine.ts:1050-1112` | Only explicit slash commands (`/infer`, `/exec`, `/tbench`, `/agy`, `/claude`) short-circuit before `engine.sendPrompt()`. Every natural-language greeting, status check, or simple lookup enters the full OpenCode + LLM coding-agent pipeline. |
| **2** | **Unconditional Turn-1 Step-0 repo probe** | `packages/agent/src/plugin/promptAndContextHooks.ts:326-376` | On Turn 1, `executeOlmicroStepZeroJudgment({ rootCwd, prompt: "hi are you tehre" })` fires unconditionally (up to `500 ms` race budget), spawning `git status`, `git log`, directory listing, and `AGENTS.md`/`INVARIANTS.md` reads and serializing a `<step_zero_briefing>` block for a 4-word greeting. |
| **3** | **Full coding-agent prompt + Tier-1 tool cold prefill** | `packages/agent/src/plugin/promptAndContextHooks.ts:384-860`<br>`packages/agent/src/agentQProviderPlugin.ts:675-729` | Packs `~3,265+` tokens of Tier-1 tool schemas (`read`, `edit`, `write`, `glob`, `grep`, `shell`, `ack_notification`, `q_ledger`, optional `delegate_agent`) + system prompt + `<step_zero_briefing>` + `<epoch_ledger>` (`~4.5K–8K` total cold tokens) into `psionic-qwen4-serve` on `DSpark` (`~10–15 s` cold prefill + optional idle wake). |
| **4** | **Concurrent `/v1/prefix-prewarm` GPU mutex collision** | `packages/agent/src/agentQProviderPlugin.ts:693-722` | On a cold session, `prewarmAgentQSystemPrefix()` fires asynchronously *at the exact same millisecond* as the Turn-1 `POST /v1/chat/completions` request, contending for `psionic-qwen4-serve`'s single-tenant GPU slot (`409 gpu_busy` or serialized prefill queue). |
| **5** | **Forced `<think>` reasoning on phatic turns** | `packages/agent/src/agentQProviderPlugin.ts:657-670` | `effectiveEffort` defaults to `"low"` (`256`-token thinking cap, never `"off"` for non-auxiliary turns). Qwen4 spends decode tokens inside `<think>...</think>` *before* emitting the first visible text token (confirmed by the `Thought` disclosure row in the UI transcript). |
| **6** | **Hidden Turn-2 Step-0 Lockout Bug** | `packages/agent/src/plugin/promptAndContextHooks.ts:342-375` | `if (preSt.qSymbolic.stepZeroBriefing === null)` runs Step-0 **once** on Turn 1 and freezes it permanently. When Turn 1 is `"hi are you tehre"`, Step-0 extracts zero target file paths and locks an empty-target briefing — depriving Turn 2's actual coding prompt of targeted file outlines! |

### 1.2 Shipped Today vs. Target Fast-Path Capabilities

| Subsystem | Shipped Today (`origin/main @ 5fb31e710f`) | Specified in Waves F0–F5 |
| :--- | :--- | :--- |
| **Turn Entry & Routing** | Slash-only interceptors (`/infer`, `/exec`, `/tbench`, `/agy`, `/claude`) split across `desktopMessageRouter.ts` and `programmaticControl.ts`. | Single unified **`QFastPathRouter`** mounted inside `OpenAgentsEngine.sendPromptEffect()` + `AgentQControlCoordinator`, serving Desktop UI, Web, Mobile, CLI, SDK, HTTP `/v1/*`, OpenAI `/v1/chat/completions`, and MCP identically. |
| **Reflex & Lookup Responses** | None — all non-slash prompts invoke full `Qwen4-35B-A3B`. | **Tier R0** canned/reflex (`< 5 ms`), **Tier R1** bounded read-only lookup + template (`< 50–150 ms`), and **Tier R2** opt-in `Olmicro`/`Q-Inkling` `Judgment` micro-classifier (`< 250 ms`), plus background `Snapshot A` prewarm. |
| **Programmatic Extensibility** | Hardcoded TypeScript parsers per slash command. | Schema-validated **`QFastPathRegistry`** (`Effect.Schema`, zero `!!js` eval), plugin `Effect.acquireRelease` contributions, hot-reloaded `~/.openagents/agent-q/fastpath.d/*.json` rulepacks, and full SDK / CLI / REST / MCP CRUD + dry-run testing. |
| **Safety & Benchmark Purity** | N/A | `#authority` Coax gate (`runtime/agent/q_fastpath.coax`, `0` surviving mutants), strict Compound-Prompt Veto Law, `0` false positives on coding benchmarks (`q-headless-eval` / `/tbench` disabled by default), read-only lookup confinement + `secretMasker`. |
| **Continuous Self-Growth** | Manual engineering only. | Automated local transcript miner (`oa-desktop agent-q fastpath mine`), anti-hijack qualification suite, shadow-mode A/B telemetry, and automatic demotion when user override rate `> 5%`. |
| **UI Honesty & Escape Hatch** | `formatTurnInfoText` displays `tok/s` + `TTFT` + `Thought` block. | Truthful `Agent Q · Instant · 2ms · $0.00` / `Fast Lookup · 18ms` footer (zero fake `Thought`, zero fake `tok/s`), plus 1-click **`Run full model`** escalation that bypasses fast-path and logs negative feedback. |

---

## 2. Core Architecture: Four-Tier Reflex-to-Reasoning Ladder (`R0 → R3`)

Agent Q obeys the **Four-Kind Step Algebra** (`symbolic-reasoning-lessons.md` Contract 2: `Operation | Judgment | Session | Controller`): **deterministic code owns fast routing and read-only lookups; a small model may optionally score ambiguous intent (`Judgment` only); `#authority` Coax owns admission (`Controller`); and `Qwen4-35B-A3B` (`Session`) is reserved for genuine reasoning and coding work.**

```mermaid
flowchart TB
    PROMPT["User Prompt (Desktop · Web · Mobile · CLI · SDK · /v1 · MCP)"] --> NORM["1. Deterministic Normalizer (< 0.2 ms · Operation)\nUnicode NFKC, lowercase, punctuation/repeat collapse,\nbounded edit-dist<=1 token map ('tehre'->'there')"]
    NORM --> VETO["2. Compound-Prompt & #authority Pre-Gate (< 0.3 ms · Controller)\nruntime/agent/q_fastpath.coax (0 surviving mutants)\nHard veto: attachments, code fences, file paths, URLs,\ncoding verbs, eval/tbench profiles, X-OA-Bypass-FastPath"]

    VETO -->|"Vetoed (substantive task)"| R3["Tier R3 — Full Agent Q Coding Turn (Session)\nStep-0 + QSymbolicStateLedger + Qwen4-35B-A3B + Class-E"]
    VETO -->|"Admissible candidate"| R0["Tier R0 — Deterministic Canned / Reflex (< 5 ms · Operation)\nExact/phrase/typo match + zero-cost cached runtime vars\ne.g. 'hi are you tehre' -> 'Yeah, I'm ready — let's go.'"]

    R0 -->|"Match"| EMIT["Emit Honest Fast-Path Turn (< 5 ms / < 150 ms)\n• Persist durable user/message + assistant/message (source='fast-path')\n• Keep stepZeroBriefing=null for Turn 2!\n• Footer: 'Agent Q · Instant · 2ms · $0.00' + [Run full model]"]
    R0 -->|"No match"| R1["Tier R1 — Read-Only Lookup + Template (< 50–150 ms · Operation)\nBounded read-only provider (<=100ms timeout, secretMasker):\ngit branch/status, active model/GPU, cwd, delegates, ledger, USD credits"]

    R1 -->|"Match & lookup OK"| EMIT
    R1 -->|"No match or lookup timeout"| R2{"Tier R2 — Opt-In Local Judgment?\n(Olmicro-275M / Q-Inkling-103M)\nconfidence >= floor & #authority ALLOW"}

    R2 -->|"High-confidence rule match"| EMIT
    R2 -->|"Disabled / Below floor / Fallthrough"| R3

    EMIT -. "Async fire-and-forget (non-blocking)\nPOST /v1/infer/ensure + /v1/prefix-prewarm (Snapshot A)" .-> WARM["Background GPU Warmup\n(Turn 2 coding prompt hits warm Snapshot A < 150 ms!)"]
```

### 2.1 Strict Latency, Cost & Safety Budgets Per Tier

| Tier | Name | Step Algebra Role | Hard Latency Budget (p95) | GPU / LLM Calls | Allowed Side Effects | Typical Examples |
| :---: | :--- | :---: | :---: | :---: | :--- | :--- |
| **`R0`** | **Reflex / Canned** | `Operation` | **`<= 5 ms`** *(hard cap `10 ms`)* | `0` | None (plus optional async background `Snapshot A` prewarm) | `"hi are you tehre"`, `"hey how are you"`, `"ping"`, `"thanks"`, `"sounds good"`, `"test"` |
| **`R1`** | **Lookup + Template** | `Operation` | **`<= 100 ms`** *(hard timeout `150 ms`)* | `0` | Read-only state/workspace queries strictly inside allowlisted providers | `"what branch am I on?"`, `"which GPU / model is active?"`, `"any uncommitted changes?"`, `"what folder are we in?"`, `"are delegates connected?"`, `"what were we working on?"` |
| **`R2`** | **Micro-Classified** *(Opt-In)* | `Judgment` → `Operation` | **`<= 250 ms`** *(hard timeout `400 ms`)* | `1` local `103M–275M` forward pass (`$0.00`) | `Judgment` outputs `{ ruleId, confidenceBps }` ONLY; executes registered R0/R1 renderer if `#authority` admits | Paraphrased status/phatic queries not yet in R0/R1 phrase tables (e.g., `"is the local box awake right now?"`) |
| **`R3`** | **Full Agent Q** | `Session` | Unbounded (full coding turn) | `Qwen4-35B-A3B` (local/split) or cloud delegate | Full `QExecutionWorld` under `#authority` | Every coding, debugging, refactoring, multi-clause, analytical, or attachment-bearing prompt |

**Fail-Open Guarantee:** If an R1 lookup times out (`> 150 ms`), throws an I/O error, or encounters missing state, or if R2 is unavailable or below its calibrated confidence floor, the router **fails open to Tier R3 cleanly in `0` lost characters** — the user simply gets a normal full Agent Q turn, never a broken error message.

---

## 3. Deterministic Matcher Engine, Normalization & The Compound-Prompt Law

### 3.1 Zero-Regex-Catastrophe Normalization Pipeline (`< 0.2 ms`)

Before evaluating any rule, `normalizeFastPathPrompt(raw: string)` produces a structured, deterministic `NormalizedFastPathInput`:

1. **Raw Structural Inspection (before mutating text):**
   - `rawCharCount`, `newlineCount`, `hasCodeFence` (`` ``` `` or `~~~`), `hasAttachment`, `hasUrl` (`http://`, `https://`), `hasSlashCommand` (leading `/`), `hasInlineAtMention` (`@agy`, `@claude`, `@file`), `hasPathLikeToken` (contains `/`, `\`, or known code extensions `.ts`, `.coax`, `.py`, `.rs`, `.json`, `.md`, `.sh`, `.sql`, `.toml`, `.yaml`).
2. **Canonical Text Normalization:**
   - Unicode NFKC + lowercase + trim.
   - Collapse repeated characters (`>= 3` consecutive identical letters → `1` or `2` normalized forms, e.g. `"heyyyyy"` → `"hey"`, `"helloooo"` → `"hello"`).
   - Strip trailing/leading soft punctuation (`?!.,~`) while retaining internal clause separators (`,`, `;`, `?`, `—`, `\n`) as explicit `clauseCount` signals.
   - Tokenize into ASCII/Unicode words (`tokens[]`, `wordCount`).
3. **Bounded Typo Canonicalization (Damerau-Levenshtein `<= 1`):**
   - Against a compact, curated fast-path vocabulary table (~150 common conversational/status tokens: `there`, `hello`, `ready`, `working`, `branch`, `status`, `model`, `folder`, `directory`, `credits`, `version`, `thanks`, `morning`, etc.), tokens of length `>= 4` with **unique** Damerau-Levenshtein distance `1` (adjacent transposition, 1-char substitution/omission/insertion) canonicalize deterministically:
     - `"tehre"` → `"there"` (1 adjacent transposition)
     - `"helo"` → `"hello"` (1 omitted char)
     - `"yuore"` → `"youre"` / `"stauts"` → `"status"` / `"brnach"` → `"branch"`
   - Common short abbreviations map explicitly (`"u"` → `"you"`, `"r"` → `"are"`, `"wru"` → `"where are you"`, `"sup"` → `"whats up"`, `"thx"` / `"ty"` → `"thanks"`).
   - **Never** fuzzy-match tokens `<= 3` chars (prevents `"git"` colliding with `"got"`, `"fix"` colliding with `"six"`, or `"run"` colliding with `"fun"`).

### 3.2 Zero-`eval` Declarative Matcher AST (`Effect.Schema`)

Following `MASTER_SPEC.md` §4.1 (eliminating `deepseek-harness` Postmortem `0002`'s `!!js` YAML traps), all persisted and programmatic declarative rules express match conditions through a closed, `Effect.Schema`-validated AST — **zero arbitrary JS strings, zero `eval`, zero catastrophic backtracking ReDoS regexes**:

```ts
export const QFastPathMatcher = Schema.Union([
  /** Exact match against normalized canonical phrase set (supports bounded typo map). */
  Schema.Struct({
    kind: Schema.Literal("exact_phrases"),
    phrases: Schema.Array(Schema.String),
    allowTypoTolerance: Schema.optional(Schema.Boolean) // default true (edit dist <= 1 on len >= 4)
  }),
  /** Ordered token-slot sequence where every slot matches one of its literal alternatives
   *  (optional slots allowed, strict full-utterance anchor — zero partial substring matches!). */
  Schema.Struct({
    kind: Schema.Literal("anchored_slots"),
    slots: Schema.Array(
      Schema.Struct({
        anyOf: Schema.Array(Schema.String),
        optional: Schema.optional(Schema.Boolean)
      })
    )
  }),
  /** Exact set of required normalized keywords + strict max total word budget (for short lookup queries). */
  Schema.Struct({
    kind: Schema.Literal("intent_bag"),
    allOfGroups: Schema.Array(Schema.Array(Schema.String)), // AND of OR-groups
    allowedExtraWords: Schema.Array(Schema.String),         // ONLY benign filler words permitted alongside
    maxWords: Schema.Number
  })
])
```

**Why `anchored_slots` + `allowedExtraWords` beats naive substring/regex matching:**
- Under `anchored_slots`, the entire user utterance MUST be consumed by the slots.
- `"hi are you tehre"` → normalized `["hi", "are", "you", "there"]` → matches `[hi|hey|hello]? [are] [you] [there|here|up|awake|online|ready]` with **zero leftover tokens** → **MATCH**.
- `"hi are you tehre can you fix auth.ts"` → leftover tokens `["can", "you", "fix", "auth.ts"]` → **NO MATCH** (and also hard-vetoed by the Compound-Prompt Law!).

### 3.3 The Compound-Prompt Law (Zero False-Positive Coding Hijacks)

> **Invariant (`FP-LAW-001` — Never Hijack Real Work):** A fast-path false negative (sending a weird greeting to `Qwen4`) is a minor annoyance; a fast-path false positive (answering `"Yeah, I'm ready — let's go."` when the user actually asked `"hey how are you, can you fix the login bug?"`) is a **critical product defect**. The system MUST always err on the side of falling through to Tier R3 (`Qwen4-35B-A3B`).

Therefore, **before** any R0/R1/R2 rule can fire, the deterministic pre-gate rejects any prompt exhibiting **any** substantive-work signal:

1. **Attachments or Multimodal Input:** `attachments.length > 0 || fileAttachments.length > 0`.
2. **Code or Technical Payload Signals:** Contains code fences (`` ``` ``), inline backticks with symbols (`` `foo()` ``), stack-trace markers (`Error:`, `at line`, `Traceback`), JSON/XML braces (`{`, `}`, `<tool_call>`), URLs (`http://`, `https://`), or filesystem/code paths (`src/`, `./`, `~/`, `*.ts`, `*.coax`, `*.py`, `*.rs`, etc.).
3. **Imperative / Analytical Task Verbs (Action Veto List):** Contains any action/engineering verb not explicitly whitelisted by a specific R1 read-only lookup rule — e.g., `fix`, `edit`, `write`, `create`, `delete`, `remove`, `refactor`, `debug`, `implement`, `build`, `compile`, `deploy`, `push`, `commit`, `merge`, `rebase`, `explain`, `analyze`, `review`, `compare`, `design`, `spec`, `plan`, `search`, `find`, `grep`, `install`, `upgrade`, `run`, `execute`, `test`, `benchmark`, `migrate`.
4. **Length & Multi-Clause Ceiling:** Exceeds the rule's `maxChars` (hard global ceiling: `120` chars for R0, `160` chars for R1) or `maxWords` (hard global ceiling: `14` words for R0, `20` words for R1), or contains `>= 2` distinct sentences where any sentence is not matched by the rule.
5. **Active Multi-Step Context Guard (for Phatic Rules):** When `turnPosition === "mid_task"` (an active `QSymbolicStateLedger` has `in_progress` subgoals or a pending tool-approval/question), ambiguous acknowledgments like `"ok"` or `"yes"` or `"go ahead"` MUST **never** be swallowed by a phatic R0 rule — they are continuations meant for Tier R3! (Only explicit standalone greetings or explicit R1 lookups fire mid-session, and even then only when unambiguously anchored.)

### 3.4 Agent Q Personality & Anti-Repetition Voice Guidelines

Replies from R0/R1 must sound like **Agent Q** — calm, crisp, local-first, zero sycophancy, zero robotic filler, and subtle variation so consecutive greetings don't repeat verbatim:

- **Presence / Greeting (`"hi are you tehre"`, `"hey how are you"`, `"you there?"`):**
  - Variants rotated deterministically via `(sessionTurnSeed + invocationCount) % variants.length`:
    - `"Yeah, I'm ready — let's go."`
    - `"Here and ready. What are we working on?"`
    - `"Ready when you are. What's up?"`
    - `"Yep, right here. Point me at it."`
  - Optional concise live suffix when split-routed or in a named repo (configurable, `0 ms` in-memory lookup): e.g., `"Yeah, I'm ready — let's go."` (default clean minimal prose; detailed host/model/branch live in R1 lookup rules and the status strip so greetings stay ultra-crisp).
- **Zero Branding / v1.0 UI Violations (`AGENTS.md`):** No third-party model names, no retired internal names, and any credit lookup reports **USD credits only** (e.g., `$0.00` local / `$10.00` hosted credits — never `sats`, `Bitcoin`, or `Lightning`).

---

## 4. `#authority` Coax Admission Gate & Safety Wall (`runtime/agent/q_fastpath.coax`)

Per `AGENTS.md` and `MASTER_SPEC.md` §5.2 Question 2, every security, safety, read-only, and benchmark-isolation invariant governing whether a fast-path rule may intercept a user turn lives in a dedicated `#authority;` Coax module **`runtime/agent/q_fastpath.coax`**, verified with `#test` / `#forall` and mutated via `./vendor/coax/coax/bin/coax mutate runtime/agent/q_fastpath.coax --changed origin/main --library` to **`0` surviving mutants** (mirrored by a parity-tested TypeScript bridge in `packages/agent/src/q/fastpath/authorityGate.ts`).

```coax
#authority;

// Fast-path tiers
QFP_TIER_R0_REFLEX          :: 0; // Deterministic canned/templated reply (<= 10 ms)
QFP_TIER_R1_LOOKUP          :: 1; // Deterministic read-only lookup + template (<= 150 ms)
QFP_TIER_R2_MICRO_CLASSIFY  :: 2; // Opt-in Layer 2.5 Judgment classifier (<= 400 ms)

// Rule lifecycle modes
QFP_MODE_DISABLED           :: 0;
QFP_MODE_SHADOW             :: 1; // Evaluate & log telemetry only; NEVER intercept turn
QFP_MODE_ACTIVE             :: 2; // Eligible to intercept if all guards pass

// Admission verdicts
QFP_VERDICT_FALLTHROUGH     :: 0; // Send turn to full Tier R3 LLM
QFP_VERDICT_SHADOW_LOG      :: 1; // Record counterfactual hit, still send turn to Tier R3 LLM
QFP_VERDICT_INTERCEPT       :: 2; // Serve fast-path reply directly (0 primary LLM tokens)
QFP_VERDICT_DENY_UNSAFE     :: 3; // Rule violated safety invariant (quarantine/refuse rule)

// Hard ceilings
QFP_R0_MAX_CHARS            :: 120;
QFP_R1_MAX_CHARS            :: 160;
QFP_R2_MIN_CONFIDENCE_BPS   :: 9200; // 92.00% calibrated confidence floor for opt-in R2

// Canonical #authority admission gate for Agent Q Fast-Path turns.
// Fail-closed: any mutation, arbitrary shell execution, secret egress risk,
// benchmark/eval profile, bypass flag, attachment, code fence, file path,
// compound action verb, or active-subgoal continuation veto returns
// FALLTHROUGH (or DENY_UNSAFE for unsafe rules).
q_fastpath_admit :: (
  tier: int,
  rule_mode: int,
  lookup_mutates: bool,
  executes_arbitrary_shell: bool,
  lookup_outside_workspace: bool,
  eval_or_tbench_profile: bool,
  user_bypass_requested: bool,
  has_attachments: bool,
  has_code_or_path_signal: bool,
  has_action_verb_veto: bool,
  has_active_subgoal_continuation_risk: bool,
  prompt_chars: int,
  rule_max_chars: int,
  confidence_bps: int,
  rule_min_confidence_bps: int,
  session_tainted: bool,
  rule_allows_tainted: bool
) -> int #effects(all) {
  // 1. Structural rule safety (fail-closed DENY_UNSAFE)
  if lookup_mutates || executes_arbitrary_shell || lookup_outside_workspace {
    return QFP_VERDICT_DENY_UNSAFE;
  }
  if tier < QFP_TIER_R0_REFLEX || tier > QFP_TIER_R2_MICRO_CLASSIFY {
    return QFP_VERDICT_DENY_UNSAFE;
  }
  if rule_mode == QFP_MODE_DISABLED {
    return QFP_VERDICT_FALLTHROUGH;
  }
  if rule_mode != QFP_MODE_SHADOW && rule_mode != QFP_MODE_ACTIVE {
    return QFP_VERDICT_DENY_UNSAFE;
  }

  // 2. Benchmark / eval purity & explicit user escape hatch
  if eval_or_tbench_profile || user_bypass_requested {
    return QFP_VERDICT_FALLTHROUGH;
  }

  // 3. Compound-Prompt & substantive-work vetoes (FP-LAW-001)
  if has_attachments || has_code_or_path_signal || has_action_verb_veto {
    return QFP_VERDICT_FALLTHROUGH;
  }
  if has_active_subgoal_continuation_risk {
    return QFP_VERDICT_FALLTHROUGH;
  }

  // 4. Hard length ceilings per tier
  tier_cap := ifx tier == QFP_TIER_R0_REFLEX then QFP_R0_MAX_CHARS else QFP_R1_MAX_CHARS;
  effective_cap := ifx rule_max_chars > 0 && rule_max_chars < tier_cap then rule_max_chars else tier_cap;
  if prompt_chars <= 0 || prompt_chars > effective_cap {
    return QFP_VERDICT_FALLTHROUGH;
  }

  // 5. Session taint guard (lookup rules returning sensitive/repo state may require clean taint)
  if session_tainted && !rule_allows_tainted {
    return QFP_VERDICT_FALLTHROUGH;
  }

  // 6. Confidence gate (R0/R1 deterministic = 10000 bps; R2 requires >= max(9200, rule floor))
  min_conf := ifx tier == QFP_TIER_R2_MICRO_CLASSIFY
    then (ifx rule_min_confidence_bps > QFP_R2_MIN_CONFIDENCE_BPS then rule_min_confidence_bps else QFP_R2_MIN_CONFIDENCE_BPS)
    else 10000;
  if confidence_bps < min_conf || confidence_bps > 10000 {
    return QFP_VERDICT_FALLTHROUGH;
  }

  if rule_mode == QFP_MODE_SHADOW {
    return QFP_VERDICT_SHADOW_LOG;
  }
  return QFP_VERDICT_INTERCEPT;
}
```

### 4.1 Security & Isolation Invariants Enforced by `q_fastpath.coax`

1. **Zero Mutation / Zero Arbitrary Shell:** Fast-path lookups may ONLY invoke registered, read-only `QFastPathLookupProvider` primitives (e.g., `git_readonly` using fixed `execFile("git", ["rev-parse", ...])` with zero shell interpolation, `fs.readdir` confined to `activeCwd`, or in-memory runtime snapshots). Any rule attempting mutation or shell execution returns `QFP_VERDICT_DENY_UNSAFE` and is quarantined.
2. **Secret Scrubbing on All R1 Lookups:** Any text returned from workspace/git/ledger lookups passes through `secretMasker` (`packages/agent/src/q/secretScrubber.ts`) before rendering, guaranteeing zero accidental `.env` / token leakage even in fast replies.
3. **100% Benchmark Purity:** Whenever `profileId === "q-headless-eval"` OR the conversation has an active `/tbench` container binding (`boundContainer !== null`), `eval_or_tbench_profile = true` forces `QFP_VERDICT_FALLTHROUGH`, guaranteeing zero contamination of `Terminal-Bench 4.1` (`TERMINAL_BENCH_HILLCLIMBING_SPEC.md`) or `ATIF-v1.8` replay suites.

---

## 5. Programmatic Extensibility: Schemas, Registry, Plugins & Five Control Surfaces

A core requirement of this system is that **both humans and autonomous agents can programmatically add, test, measure, and evolve fast-path rules over time as new recurring slow turns are discovered** — without editing engine internals or risking regressions on real coding prompts.

### 5.1 Canonical `Effect.Schema` Definitions (`packages/shared/src/agent-q-fastpath.ts`)

```ts
import { Schema } from "effect"

export const QFastPathTier = Schema.Literals([
  "reflex_canned",     // R0 (<= 10 ms)
  "lookup_template",   // R1 (<= 150 ms)
  "micro_classified"   // R2 (<= 400 ms, opt-in Judgment)
])
export type QFastPathTier = typeof QFastPathTier.Type

export const QFastPathRuleMode = Schema.Literals(["disabled", "shadow", "active"])
export type QFastPathRuleMode = typeof QFastPathRuleMode.Type

export const QFastPathLookupId = Schema.Literals([
  "none",
  "runtime_state",        // active model, app version, localOnlyMode, profileId (0 ms RAM)
  "split_routing_status", // Brain/Tools hosts, transport, GPU name, RTT, warm/idle state (0-20 ms)
  "git_readonly",         // branch, HEAD short sha, dirty counts, last commit (<= 80 ms)
  "workspace_stat",       // active cwd basename, top-level entry summary, package/coax marker (<= 60 ms)
  "ledger_readonly",      // QSymbolicStateLedger goalContract, active subgoals, locked count (<= 10 ms)
  "delegates_status",     // Antigravity & Claude delegate installed/ready/quota cache (<= 15 ms)
  "credits_usd"           // USD-only balance ($0.00 local / cached hosted USD credits; NEVER sats)
])
export type QFastPathLookupId = typeof QFastPathLookupId.Type

export const QFastPathRule = Schema.Struct({
  id: Schema.String,                    // namespaced e.g. "builtin.phatic.presence", "user.git.branch"
  version: Schema.Number,               // monotonic integer for clean upgrades
  description: Schema.String,
  tier: QFastPathTier,
  mode: QFastPathRuleMode,
  priority: Schema.Number,              // higher evaluated first; deterministic tie-break by id
  source: Schema.Literals(["builtin", "plugin", "user_pack", "programmatic", "mined"]),
  preconditions: Schema.Struct({
    maxChars: Schema.Number,
    maxWords: Schema.Number,
    turnScope: Schema.Literals(["any_turn", "first_turn_only", "idle_session_only"]),
    allowWhenActiveSubgoals: Schema.Boolean,
    allowWhenTainted: Schema.Boolean,
    whitelistedActionVerbs: Schema.optional(Schema.Array(Schema.String))
  }),
  matcher: QFastPathMatcher,
  lookup: Schema.Struct({
    providerId: Schema.String,          // QFastPathLookupId or registered plugin lookup ID
    timeoutMs: Schema.Number,           // clamped <= 150 ms by #authority
    fallbackBehavior: Schema.Literals(["fallthrough_llm", "render_without_lookup"])
  }),
  render: Schema.Struct({
    /** Mustache-lite strictly escaped variable interpolation (`{{var}}`) — zero code eval! */
    variants: Schema.Array(Schema.String),
    rotation: Schema.Literals(["deterministic_cycle", "first"])
  }),
  postReplyHint: Schema.Literals(["prewarm_snapshot_a", "none"]),
  /** Embedded executable contract tests required before admission into registry! */
  examples: Schema.Struct({
    positive: Schema.Array(Schema.String), // MUST match this rule
    negative: Schema.Array(Schema.String)  // MUST NOT match this rule (near-miss coding prompts)
  })
})
export type QFastPathRule = typeof QFastPathRule.Type

export const QFastPathRulePack = Schema.Struct({
  schema: Schema.Literal("openagents.agent-q.fastpath-pack.v1"),
  packId: Schema.String,
  packVersion: Schema.String,
  rules: Schema.Array(QFastPathRule)
})
export type QFastPathRulePack = typeof QFastPathRulePack.Type
```

### 5.2 `QFastPathRegistry` & `q.fastpath.router` Peer Plugin (`packages/agent/src/q/fastpath/`)

Mounted inside Agent Q's spatiotemporal plugin spine (`MASTER_SPEC.md` §4.5):

- **Plugin Descriptor (`packages/agent/src/q/schema.ts`):**
  - `id: "q.fastpath.router"`
  - `tier: "Core"` (enabled by default in `q-desktop`, `q-web`, `q-cli`, `q-sdk-minimal`, `q-acp-server`; **explicitly `disabled` in `q-headless-eval`**!)
  - `stepRole: "Operation"` (admission verified by `Controller` `#authority`)
  - `tokenBudget: 0` (**zero tokens added to `event.tools` or system prompt** — preserves the `3,265 / 5,000` Tier-1 ceiling byte-for-byte!)
  - `isReadOnly: true`, `isConcurrencySafe: true`
  - Ablatable cleanly via `--disable-plugin q.fastpath.router`!
- **Scoped Plugin Contributions (`Effect.acquireRelease`):**
  - Any `q.*` plugin can contribute domain-specific read-only lookup providers and rules inside its `Layer` scope:
    - `q.split.routing` registers `"split_routing_status"` + `"which GPU / host are you running on?"`
    - `q.delegate.sovereign` registers `"delegates_status"` + `"are antigravity or claude connected?"`
    - `q.tbench` registers `"tbench_catalog_summary"` (only outside active graded containers!)
  - When a plugin unloads or is disabled via `--disable-plugin`, its fast-path rules and lookups unregister automatically in LIFO `Scope` teardown order.
- **Hot-Reloadable Declarative Rulepacks (`~/.openagents/agent-q/fastpath.d/*.json`):**
  - Operators, teams, or autonomous agents can drop `QFastPathRulePack` JSON files into `~/.openagents/agent-q/fastpath.d/` (or workspace-local `.openagents/fastpath.json` for read-only repo shortcuts).
  - Files are strictly decoded via `Effect.Schema` (invalid files are quarantined with a clear warning, never crashing Desktop), validated against their own `examples.positive` / `examples.negative` + the global anti-hijack smoke set, and loaded atomically without restarting Desktop.
  - External shared packs verify dual PQ signatures (`openagents.executor-release.v2`) when `pqcStrictMode` is enabled.

### 5.3 Full Five-Surface Programmatic Control Parity (`PROGRAMMATIC_CONTROL.md`)

Every programmatic surface in OpenAgents exposes uniform fast-path inspection, dry-run testing, registration, and telemetry:

#### 1. TypeScript SDK (`@openagentsinc/agent`)

```ts
import { AgentQClient } from "@openagentsinc/agent"

const q = AgentQClient.connectDesktop()

// Dry-run test any prompt without executing a turn
const probe = await q.fastPath.test("hi are you tehre")
// => { matched: true, verdict: "intercept", tier: "reflex_canned",
//      ruleId: "builtin.phatic.presence", predictedReply: "Yeah, I'm ready — let's go.",
//      elapsedMs: 0.4, wouldPrewarmSnapshotA: true }

// Programmatically add a new fast-path lookup rule at runtime (persisted to fastpath.d/)
await q.fastPath.register({
  id: "user.workspace.port-check",
  version: 1,
  description: "Instant answer for which branch and repo we are in",
  tier: "lookup_template",
  mode: "active",
  priority: 70,
  source: "programmatic",
  preconditions: {
    maxChars: 80,
    maxWords: 10,
    turnScope: "any_turn",
    allowWhenActiveSubgoals: true,
    allowWhenTainted: true,
    whitelistedActionVerbs: ["check", "show"]
  },
  matcher: {
    kind: "anchored_slots",
    slots: [
      { anyOf: ["what", "which", "show", "check"], optional: true },
      { anyOf: ["git", "current"], optional: true },
      { anyOf: ["branch"] },
      { anyOf: ["am", "are"], optional: true },
      { anyOf: ["i", "we"], optional: true },
      { anyOf: ["on", "in"], optional: true }
    ]
  },
  lookup: { providerId: "git_readonly", timeoutMs: 100, fallbackBehavior: "fallthrough_llm" },
  render: {
    variants: ["You're on `{{branch}}` in `{{repoName}}` ({{dirtySummary}})."],
    rotation: "first"
  },
  postReplyHint: "prewarm_snapshot_a",
  examples: {
    positive: ["what branch am i on", "which git branch are we on?", "branch"],
    negative: ["what branch am i on and please rebase onto origin/main", "create a new git branch"]
  }
})

// Inspect live latency savings & override rates
const stats = await q.fastPath.stats()
```

#### 2. Standalone CLI (`oa-desktop agent-q fastpath`)

```sh
# List all active, shadow, and disabled fast-path rules + hit counts
oa-desktop agent-q fastpath list [--json]

# Dry-run test a prompt (shows normalization, #authority verdict, matched rule, predicted reply, ms)
oa-desktop agent-q fastpath test "hi are you tehre" [--json]
oa-desktop agent-q fastpath test "hi are you there, fix auth.ts" --expect-fallthrough

# Programmatically register, toggle, or remove a rulepack
oa-desktop agent-q fastpath add --file ./my-fastpath-rule.json [--shadow]
oa-desktop agent-q fastpath enable user.workspace.port-check
oa-desktop agent-q fastpath disable user.workspace.port-check
oa-desktop agent-q fastpath remove user.workspace.port-check

# Run the anti-hijack qualification suite across all registered rules
oa-desktop agent-q fastpath verify [--strict]

# Mine local transcripts for high-TTFT low-complexity candidate rules
oa-desktop agent-q fastpath mine --min-ttft-ms 1500 --min-count 3 --out candidates.json

# View aggregate latency saved & per-rule override telemetry
oa-desktop agent-q fastpath stats [--json]
```

#### 3. Loopback REST API (`/v1/agent-q/fastpath/*`)

| Endpoint | Method | Purpose |
| :--- | :---: | :--- |
| `/v1/agent-q/fastpath/rules` | `GET` | List all registered rules (builtin, plugin, user packs, mined) with mode, tier, priority, and live stats |
| `/v1/agent-q/fastpath/rules` | `POST` | Schema-validate, run embedded + global anti-hijack verification, and register/persist a `QFastPathRule` or `QFastPathRulePack` |
| `/v1/agent-q/fastpath/rules/:id` | `PATCH` | Update rule `mode` (`active \| shadow \| disabled`) or `priority` |
| `/v1/agent-q/fastpath/rules/:id` | `DELETE` | Unregister and delete a non-builtin rule |
| `/v1/agent-q/fastpath/test` | `POST` | Dry-run `{ prompt, cwd?, conversationId? }` returning exact normalization, `#authority` verdict, matched rule, rendered reply, and latency |
| `/v1/agent-q/fastpath/telemetry` | `GET` | Total fast-path hits, estimated wall-clock seconds saved, per-rule hit/override/escalation rates, auto-demoted rules |
| `/v1/agent-q/fastpath/mine` | `POST` | Trigger bounded local transcript scan returning ranked candidate fast-path proposals |

#### 4. OpenAI-Compatible Endpoint (`POST /v1/chat/completions`)

- Honors `q.fastpath.router` seamlessly for `model: "agent-q"`, streaming a standard single-chunk SSE `chat.completion.chunk` + `[DONE]` in `< 5 ms` (or `< 100 ms` for R1) with `x_openagents_q.fastPath: { ruleId, tier, latencyMs, prewarmTriggered }`.
- Callers requiring guaranteed full-model execution (e.g., eval harnesses or explicit retry) pass HTTP header `X-OA-Bypass-FastPath: 1` (maps directly to `user_bypass_requested: true` in `q_fastpath_admit`).

#### 5. MCP Host Control (`POST /mcp/openagents`)

Exposes four typed MCP tools so **Agent Q itself, Google Antigravity, or Claude Code** can inspect, verify, and programmatically add fast-path rules:
- `ListFastPathRules`
- `TestFastPathPrompt`
- `RegisterFastPathRule` *(enforces `#authority` read-only + anti-hijack gate; defaults external-agent additions to `mode: "shadow"` unless explicitly verified with `promoteActive: true`)*
- `GetFastPathTelemetry`

---

## 6. Self-Growing Optimization Loop: Transcript Mining, Shadow Mode & Auto-Demotion

Rather than hand-maintaining a static list of greetings forever, Agent Q treats fast-path coverage as a **closed-loop empirical optimization problem** aligned with `TERMINAL_BENCH_HILLCLIMBING_SPEC.md` and `symbolic-reasoning-lessons.md` Contract 8 ($\mathcal{L}(\pi)$):

```mermaid
flowchart LR
    LOGS["Local Session History\n(opencode.db / ~/.openagents/sessions/)"] --> MINE["1. Candidate Miner (oa-desktop fastpath mine)\nFilters: ttftMs > 1500ms, toolCalls == 0,\noutputTokens <= 40, promptChars <= 120"]
    MINE --> CLUST["2. Normalized Cluster & Lookup Classifier\nGroups recurring intents -> proposes QFastPathRule JSON\n(R0 phatic OR R1 deterministic lookup)"]
    CLUST --> QUAL["3. Anti-Hijack Qualification Gate (Mandatory)\n• 100% pass on rule.examples.positive & negative\n• 0% false positives on TB41-Dev + paper-lab + compound corpus\n• #authority q_fastpath.coax check == INTERCEPT/SHADOW"]
    QUAL -->|"Pass (0 hijacks)"| SHAD["4. Shadow Rollout (mode='shadow')\nRuns in parallel (< 1 ms), logs counterfactual reply\nvs. real Qwen4 reply & measured TTFT saved"]
    QUAL -->|"Any false positive"| REJ["Reject & Log in fastpath-rejected.jsonl"]
    SHAD -->|"Human or automated promotion"| ACT["5. Active Fast-Path (mode='active')\nServes user in < 5–150 ms + background Snapshot A prewarm"]
    ACT -->|"User clicks [Run full model] or\nimmediate correction > 5% (n >= 10)"| DEM["Auto-Demotion Circuit Breaker\nDemotes rule -> 'shadow', writes forensic receipt"]
```

### 6.1 Mandatory Anti-Hijack Qualification Suite (`packages/agent/src/q/fastpath/antiHijackCorpus.ts`)

Every built-in, user-added, plugin-contributed, or mined rule MUST pass `verifyFastPathRuleSet(rules)` before admission into `active` mode:

1. **Self-Contract Check:** `100%` of `rule.examples.positive` match `rule.id`; `0%` of `rule.examples.negative` match *any* active rule.
2. **Global Adversarial Near-Miss Corpus (`>= 100` Prompts, `0` False Positives Required):**
   - Greeting + task: `"hi are you there? fix the failing test in parser.ts"`, `"hey how are you, check why build.sh failed"`, `"good morning, please review my diff"`.
   - Status-word + mutation: `"switch to branch main"`, `"create a git branch called feat/x"`, `"commit my uncommitted changes"`, `"change my model to claude"`.
   - Mid-task confirmations: `"ok"` / `"yes"` / `"go ahead"` / `"sounds good"` when `activeSubgoals > 0` or `pendingApproval === true`.
   - Short coding imperatives: `"run tests"`, `"git diff"`, `"fix it"`, `"explain this"`, `"why?"`, `"help"`, `"status"` inside a `/tbench` container.
3. **Real Benchmark Corpus Check (`0` Hits):** Every prompt in `evals/paper-lab/` and `tb41_dev` (`splits/tb41-splits.json` when present locally) MUST evaluate to `QFP_VERDICT_FALLTHROUGH`.
4. **Latency & Determinism Check:** `100` consecutive evaluations of `rule` complete in `p99 <= 2 ms` (R0 matcher) and `<= 150 ms` (R1 lookup mock/live), with zero nondeterministic errors.

### 6.2 Self-Healing Auto-Demotion Circuit Breaker

Even well-tested rules can exhibit unexpected false positives on a particular user's personal phrasing. `QFastPathTelemetryStore` (persisted in `~/.openagents/agent-q/fastpath-telemetry.json`) tracks per-rule:
- `hits` (intercepted turns)
- `shadowHits` (counterfactual matches)
- `estimatedSavedMs` (cumulative `baselineModelColdTtftMs - fastPathElapsedMs`)
- `explicitEscalations` (user clicked **`Run full model`** on this rule's reply)
- `implicitCorrections` (within `30 s` of a fast-path reply, user sends a follow-up matching correction patterns like `"no, I meant..."` / `"actually..."` / `"not that..."` with a coding task)

**Circuit-breaker law:** If a non-pinned rule reaches `hits >= 10` and `(explicitEscalations + implicitCorrections) / hits > 0.05` (`> 5%`), `QFastPathRouter` automatically demotes `rule.mode` from `"active"` to `"shadow"`, emits a structured diagnostic event, and surfaces it in `oa-desktop agent-q fastpath stats` so the rule can be tightened instead of annoying the user.

---

## 7. Session Continuity, `Snapshot A`/`B` Warmup Co-Design & Step-0 Preservation

This is where full-stack Agent Q co-design turns a simple reflex layer into a **double latency win** for Turn 1 *and* Turn 2.

### 7.1 Single Interception Point (`OpenAgentsEngine` + `AgentQControlCoordinator`)

Fast-path evaluation MUST NOT live only in Electron renderer IPC (`desktopMessageRouter.ts`), which would leave CLI (`oa-desktop agent-q`), SDK (`AgentQClient`), Web, Mobile, `/v1/chat/completions`, and MCP slow. Instead:

1. **`OpenAgentsEngine.sendPromptEffect()` (`packages/agent/src/OpenAgentsEngine.ts:1068-1112`)** invokes `QFastPathRouter.tryHandleTurn(...)` **immediately after model resolution and auth checks, and BEFORE `oc.sessions.prompt(...)` triggers OpenCode's LLM loop**.
2. **`AgentQControlCoordinator`** receives the standard `reply` + `ended` engine events carrying `fastPath: QFastPathReceipt`, ensuring identical behavior across Desktop UI, headless SDK, CLI, REST+SSE, OpenAI `/v1/chat/completions`, and MCP.

### 7.2 Preserving Turn-2 Step-0 Probes & `Snapshot B` Continuity

Look at what happens across a realistic 2-turn interaction (`"hi are you tehre"` → `"Fix the auth race in packages/agent/src/tokenStore.ts"`):

```mermaid
sequenceDiagram
    participant U as "User (Desktop UI)"
    participant E as "OpenAgentsEngine + q.fastpath.router"
    participant DB as "Session Log / QSymbolicStateLedger"
    participant GPU as "psionic-qwen4-serve (Local or DSpark)"

    U->>E: "Turn 1: 'hi are you tehre'"
    E->>E: "Normalize ('there') + #authority q_fastpath_admit -> INTERCEPT (R0, 0.4ms)"
    E->>DB: "Persist user/message + assistant/message (source='fast-path')\nKeep stepZeroBriefing = null!"
    E-->>U: "Turn 1 reply in 2ms: 'Yeah, I'm ready — let's go.'\nFooter: 'Agent Q · Instant · 2ms · $0.00'"
    E--)GPU: "Async non-blocking background warmup:\nPOST /v1/infer/ensure + POST /v1/prefix-prewarm (Snapshot A)"
    Note over U,GPU: "User spends 4s typing Turn 2 while DSpark finishes Snapshot A prewarm!"

    U->>E: "Turn 2: 'Fix the auth race in packages/agent/src/tokenStore.ts'"
    E->>E: "#authority q_fastpath_admit -> FALLTHROUGH (path + 'fix' veto)"
    E->>E: "Step-0 runs FRESH on Turn 2! Extracts tokenStore.ts outline (< 150ms)"
    E->>GPU: "POST /v1/chat/completions (hits ALREADY-WARM Snapshot A!)"
    GPU-->>U: "Turn 2 TTFT: ~150–400ms (vs 17.7s cold!) + targeted tokenStore.ts edit"
```

Three critical invariants make this seamless:

1. **Durable Transcript Without LLM Pollution:** The fast-path turn writes a canonical `user/message` + `assistant/message` pair tagged with `source: { kind: "fast-path", ruleId, tier, latencyMs }` into `QSessionEvent` (`packages/agent/src/q/events.ts`) and Desktop's persisted conversation history so restarting the app preserves the exact visible chat transcript.
2. **Step-0 Stays Virgin Until Turn 2 (`promptAndContextHooks.ts:342-375` Bug Fix):** Because Turn 1 never enters `promptAndContextHooks` / `oc.sessions.prompt`, `preSt.qSymbolic.stepZeroBriefing` remains `null`. When Turn 2 arrives with `"Fix the auth race in tokenStore.ts"`, Step-0 executes against the **real coding prompt**, resolves `tokenStore.ts`, and packs the targeted file briefing into `Epoch 0`!
3. **Free Background `Snapshot A` Prewarm (Zero Mutex Collision!):**
   - Rules with `postReplyHint: "prewarm_snapshot_a"` fire an asynchronous, non-blocking `prewarmAgentQSystemPrefix()` (and for remote/idle hosts like `DSpark`, `POST /v1/infer/ensure` if `state === "idle_unloaded"`) **strictly after** the `2 ms` reply is already flushed to the UI.
   - Because Turn 1 did *not* send a competing `POST /v1/chat/completions`, there is **zero `409 gpu_busy` mutex collision** (`agentQProviderPlugin.ts:704-721`). By the time the user finishes typing Turn 2 (typically `3–10 s`), `Snapshot A` is already warm in VRAM/mmap cache!
   - If the user never sends Turn 2 (just checking `"ping"`), prewarm respects the host's `idleUnloadMinutes` and uses `$0.00` local/personal compute. Users on battery/low-RAM laptops can toggle `agentQFastPathBackgroundPrewarm: boolean` in `DesktopPrefs` (`true` default on AC / remote GPU, configurable).
4. **Clean `Snapshot B` Entry on Turn 2:** When Turn 2 enters OpenCode/Qwen4, `deriveMessages()` either omits pure phatic `R0` turns from the model's `Epoch 0` prefix (so `Epoch 0` starts cleanly on the user's real coding task with `100%` `Snapshot A` reuse and zero phatic noise!) or includes R1 lookup turns as compact tail context if Turn 2 references them (e.g., `"great, switch off that branch"`). A deterministic projection rule (`projectFastPathHistory`) handles both:
   - Pure phatic `R0` turns (`"hi"` → `"Yeah, I'm ready — let's go."`) are **elided from `Epoch 0` model context** (kept 100% visible in UI/session log) so `Qwen4` hits `100%` byte-exact `Snapshot A` on Turn 2!
   - Informative `R1` lookup turns (`"what branch am i on?"` → `"You're on feat/foo..."`) are **retained in `messages[]`** so Turn 2 pronouns like `"rebase it"` or `"push that branch"` resolve accurately!

---

## 8. Starter Built-In Rule Catalog (`R0` Reflex & `R1` Read-Only Lookups)

Wave F1 + F2 ship with a tight, high-precision built-in catalog (`<= 18` rules total, `100%` tested against the anti-hijack corpus). All other domain/team shortcuts are added programmatically over time via §5–§6.

### 8.1 Tier `R0` — Deterministic Reflex Rules (`< 5 ms`, `0` Lookups)

| Rule ID | Trigger Examples (Typo-Tolerant) | Example Agent Q Reply | `allowWhenActiveSubgoals` | `postReplyHint` |
| :--- | :--- | :--- | :---: | :---: |
| `builtin.phatic.presence` | `"hi are you tehre"`, `"you there?"`, `"hello?"`, `"are you awake"`, `"are you ready"`, `"u there"`, `"ping"` | `"Yeah, I'm ready — let's go."` / `"Here and ready. What are we working on?"` | `true` | `prewarm_snapshot_a` |
| `builtin.phatic.greeting` | `"hi"`, `"hey"`, `"hello"`, `"yo"`, `"sup"`, `"good morning"`, `"hey how are you"`, `"how's it going?"` | `"Hey — ready to go. What are we building?"` / `"Doing great, ready when you are. What's up?"` | `false` *(first/idle only)* | `prewarm_snapshot_a` |
| `builtin.phatic.thanks` | `"thanks"`, `"thank you"`, `"thx"`, `"ty"`, `"appreciate it"`, `"awesome thanks"` | `"Anytime. Let me know what's next."` / `"You got it."` | `false` | `none` |
| `builtin.phatic.ack_idle` | `"cool"`, `"nice"`, `"great"`, `"got it"`, `"sounds good"` *(strictly when `idle_session_only` — NEVER during active subgoals/questions!)* | `"Sounds good — here whenever you need me."` | `false` | `none` |
| `builtin.phatic.identity` | `"who are you?"`, `"what are you?"` | `"I'm Agent Q — your local-first coding agent running on {{brainSummary}} ($0.00). What can we tackle?"` | `true` | `prewarm_snapshot_a` |

### 8.2 Tier `R1` — Deterministic Read-Only Lookup Rules (`< 50–150 ms`, `0` Primary LLM Calls)

| Rule ID | Trigger Examples | Read-Only Lookup Provider | Rendered Template Example |
| :--- | :--- | :--- | :--- |
| `builtin.lookup.model_and_host` | `"what model are you using?"`, `"which gpu are you on?"`, `"where is inference running?"`, `"are you running locally?"` | `split_routing_status` + `runtime_state` | `"Running **Agent Q** (`{{modelId}}`) on **{{inferenceHostLabel}}** ({{backend}} · {{gpuName}} · {{transportLabel}} · $0.00). Tools run on **{{executionHostLabel}}** (`{{cwdBasename}}`)."` |
| `builtin.lookup.cwd_and_repo` | `"what folder am i in?"`, `"what's my cwd?"`, `"which repo are we in?"`, `"where are we?"` | `workspace_stat` + `git_readonly` | `"Working in `{{cwd}}` (repo `{{repoName}}`, branch `{{branch}}`, {{dirtySummary}})."` |
| `builtin.lookup.git_branch` | `"what branch am i on?"`, `"which branch?"`, `"are we on main?"` | `git_readonly` (`<= 80 ms`) | `"You're on `{{branch}}` (`{{headShort}}`, {{dirtySummary}})."` |
| `builtin.lookup.git_status` | `"git status"`, `"any uncommitted changes?"`, `"is the tree clean?"`, `"what files changed?"` | `git_readonly` (`<= 100 ms`) | `"Branch `{{branch}}` — {{stagedCount}} staged, {{modifiedCount}} modified, {{untrackedCount}} untracked:\n{{compactFileList}}"` |
| `builtin.lookup.git_last_commit` | `"what was the last commit?"`, `"latest commit?"`, `"git head?"` | `git_readonly` (`<= 80 ms`) | `"Latest commit on `{{branch}}`: `{{headShort}}` — {{headSubject}} ({{headRelativeTime}})."` |
| `builtin.lookup.delegates` | `"are antigravity or claude connected?"`, `"which delegates are ready?"`, `"is agy ready?"` | `delegates_status` (`<= 15 ms`) | `"External delegates: Antigravity ({{agyStatus}}), Claude Code ({{claudeStatus}}). Use `/agy` or `/claude` to dispatch."` |
| `builtin.lookup.session_goal` | `"what were we working on?"`, `"what's our current goal?"`, `"recap where we are"` | `ledger_readonly` (`<= 10 ms`) | `"Current goal: {{goalSummary}} · Subgoals: {{lockedCount}}/{{totalCount}} verified."` *(falls through to Tier R3 if ledger is empty!)* |
| `builtin.lookup.credits_usd` | `"how much credit do i have?"`, `"what's my balance?"`, `"credits?"` | `credits_usd` (`<= 10 ms`, USD only!) | `"Local Agent Q runs at **$0.00**. Hosted account balance: **{{creditsUsdFormatted}}**."` |
| `builtin.lookup.time_date` | `"what time is it?"`, `"what's today's date?"` | `runtime_state` (`0 ms` OS clock) | `"It's {{localTimeFormatted}} ({{localTimeZone}})."` |

*(Every R1 rule sets `fallbackBehavior: "fallthrough_llm"` when its lookup returns empty/error/non-git-repo — e.g. asking `"what branch am i on?"` in a non-git directory or `"what were we working on?"` in a brand-new chat falls through gracefully or returns a crisp honest answer without ever crashing.)*

---

## 9. Truthful UI Telemetry, 1-Click Escape Hatch & Wire Contracts

### 9.1 "No UI That Lies" (`AGENTS.md`)

In `packages/shared/src/wire.ts` and `packages/ui/src/ai/Message.ts`:

1. **Zero Fake `Thought` Block:** Fast-path turns emit `thought: ""` and `reasoningContent: undefined`. The UI never renders a collapsible `Thought` disclosure row for an instant/lookup response.
2. **Zero Fake `tok/s`:** Because `0` LLM tokens were decoded, `InferenceStats` carries an optional additive `fastPath` descriptor:
   ```ts
   export const FastPathStats = Schema.Struct({
     ruleId: Schema.String,
     tier: Schema.Literals(["reflex_canned", "lookup_template", "micro_classified"]),
     lookupProvider: Schema.optional(Schema.String),
     elapsedMs: Schema.Number,
     prewarmTriggered: Schema.Boolean
   })
   ```
   And `formatTurnInfoText` (`packages/ui/src/ai/Message.ts:17-58`) renders truthful, ultra-compact metadata:
   - **R0:** `Agent Q · Instant · 2ms · $0.00`
   - **R1:** `Agent Q · Fast Lookup (git) · 18ms · $0.00`
   - **R2:** `Agent Q · Fast Route (Olmicro) · 94ms · $0.00`
3. **1-Click `Run full model` Escape Hatch:**
   - Every fast-path assistant message includes a subtle action inside its `...` message action menu (matching existing `Message.ts` actions — zero visual clutter on the happy path!): **`Run full model`**.
   - Clicking **`Run full model`** re-submits the exact user prompt with `bypassFastPath: true`, replaces/appends the full `Qwen4-35B-A3B` response, and increments `explicitEscalations` on that `ruleId` inside `QFastPathTelemetryStore` (feeding the auto-demotion circuit breaker in §6.2!).
   - Users can also force full-model execution inline on any prompt via `/full <prompt>` (or API header `X-OA-Bypass-FastPath: 1`).

### 9.2 Wire Contract Registration (`protocols/proto/`)

Per `AGENTS.md`, Wave F0 registers **`openagents.agent-q.fastpath.v1`** at `protocols/proto/coder/agent-q-fastpath-v1.json` and adds it to `protocols/proto/registry.json` (verified by `./vendor/coax/coax/web/tool.sh wire-check`), covering:
- `QFastPathRule`, `QFastPathRulePack`, `QFastPathMatchDecision`, `QFastPathReceipt`, `QFastPathTelemetrySnapshot`, and `QFastPathMineCandidate`.

### 9.3 Additive Preferences (`apps/desktop/src/main/storage.ts`)

Add two opt-out-friendly preferences to `DesktopPrefs`:
- `agentQFastPathEnabled: boolean` (default `true`)
- `agentQFastPathBackgroundPrewarm: boolean` (default `true`)

---

## 10. Phased Implementation Roadmap (Waves F0–F5) & Verification Gates

Every wave ships behind falsifiable verification gates (`AGENTS.md`: *"Done means the real installed thing works end-to-end"*). **Wave F1 alone already kills the `17.7s` greeting bug down to `< 5 ms` AND fixes the Turn-2 Step-0 lockout + cold `Snapshot A` warmup.**

| Wave | Scope & Exact Files | Falsifiable Verification Gate |
| :--- | :--- | :--- |
| **Wave F0 — `#authority` Gate, Schemas & Wire Registry** | • Author `#authority` `runtime/agent/q_fastpath.coax` (`q_fastpath_admit` + `#test`/`#forall` proofs)<br>• Register `protocols/proto/coder/agent-q-fastpath-v1.json` in `protocols/proto/registry.json`<br>• Add `packages/shared/src/agent-q-fastpath.ts` & additive `FastPathStats` in `packages/shared/src/wire.ts` | • `./vendor/coax/coax/bin/coax test runtime/agent/q_fastpath.coax --library`<br>• `./vendor/coax/coax/bin/coax mutate runtime/agent/q_fastpath.coax --changed origin/main --library` → **`0` surviving mutants**<br>• `./vendor/coax/coax/web/tool.sh wire-check`<br>• `pnpm check:packages && pnpm test:packages` |
| **Wave F1 — `R0` Reflex Engine, Background `Snapshot A` Prewarm & UI Honesty** *(Headline Win: `17.7s → < 5 ms`!)* | • Implement `packages/agent/src/q/fastpath/{normalizer,matcher,registry,router,builtinRules,antiHijackCorpus}.ts`<br>• Register `q.fastpath.router` Core plugin (`0` Tier-1 tokens; disabled in `q-headless-eval`) in `packages/agent/src/q/schema.ts` & `spine.ts`<br>• Wire `QFastPathRouter.tryHandleTurn()` into `OpenAgentsEngine.sendPromptEffect()` (`OpenAgentsEngine.ts`) with Step-0 preservation + async background `Snapshot A` prewarm + `X-OA-Bypass-FastPath` / `/full`<br>• Update `packages/ui/src/ai/Message.ts` (`Agent Q · Instant · 2ms · $0.00`, zero fake `Thought`, `[Run full model]` overflow action) + `DesktopPrefs` | • Unit + anti-hijack tests (`packages/agent/tests/agent-q-fastpath.test.ts`): `"hi are you tehre"` → `R0` `< 5 ms`, **`0` false positives** across `>= 100` compound/coding/eval prompts, `q-headless-eval` & `/tbench` always `FALLTHROUGH`, Turn-2 Step-0 runs cleanly on Turn-2 target file<br>• `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test` & `pnpm --dir apps/web verify`<br>• Live E2E in built Desktop app: submit `"hi are you tehre"` → verify **`< 10 ms` UI render** with `Instant` footer, zero `Thought` row, background `Snapshot A` prewarm, and clean Turn-2 coding follow-up |
| **Wave F2 — `R1` Deterministic Read-Only Lookups (`< 150 ms`)** | • Implement read-only `QFastPathLookupProvider` suite (`runtime_state`, `split_routing_status`, `git_readonly`, `workspace_stat`, `ledger_readonly`, `delegates_status`, `credits_usd`) in `packages/agent/src/q/fastpath/lookups.ts`<br>• Enforce `<= 150 ms` hard OS/promise timeouts, workspace confinement, and `secretMasker` scrubbing on every lookup output<br>• Wire plugin-scoped lookup contributions from `q.split.routing` and `q.delegate.sovereign` | • Tests verifying every R1 provider (`< 100 ms` p95), timeout fail-open to Tier R3 (`0` errors), secret redaction (`.env` tokens never printed), and USD-only credit formatting (zero `sats`/`Bitcoin` strings)<br>• Live E2E: ask `"what branch am i on?"` & `"which gpu are you on?"` → verify `< 100 ms` truthful answers with `Fast Lookup` footer |
| **Wave F3 — Programmatic Control Parity & Hot-Reloadable Rulepacks** | • Add `q.fastPath.*` SDK methods in `packages/agent/src/q/programmaticClient.ts` & `programmaticControl.ts`<br>• Add `/v1/agent-q/fastpath/*` routes in `programmaticHttpRouter.ts`<br>• Add `oa-desktop agent-q fastpath {list,test,add,remove,enable,disable,verify,stats}` in `apps/web/src/standalone/oa-desktop/agent-q.ts`<br>• Add MCP tools (`ListFastPathRules`, `TestFastPathPrompt`, `RegisterFastPathRule`, `GetFastPathTelemetry`) in `packages/agent/src/mcp/hostControlMcpTools.ts`<br>• Add hot-reloaded `~/.openagents/agent-q/fastpath.d/*.json` loader with Schema validation & quarantine | • Full programmatic parity test suite exercising register → dry-run test → live turn intercept → stats → unregister across SDK, CLI, REST, OpenAI `/v1/chat/completions`, and MCP<br>• Verify hot-dropped JSON rulepack activates without restarting Desktop and malformed/unsafe rules are quarantined fail-closed |
| **Wave F4 — Self-Growing Transcript Miner, Shadow Mode & Auto-Demotion** | • Implement `packages/agent/src/q/fastpath/miner.ts` (`oa-desktop agent-q fastpath mine`) scanning local session history for high-TTFT, zero-tool, short-output clusters<br>• Implement `QFastPathTelemetryStore` (`~/.openagents/agent-q/fastpath-telemetry.json`), `mode: "shadow"` counterfactual logging, and `> 5%` (`n >= 10`) auto-demotion circuit breaker | • Fixture test over synthetic + real redacted session logs proving miner proposes clean R0/R1 candidates, rejects compound-prompt clusters, logs shadow hits without intercepting, and auto-demotes a noisy rule after `1` override in `10` hits (`10% > 5%`) |
| **Wave F5 — Opt-In `R2` `Olmicro`/`Q-Inkling` `Judgment` Classifier & Packaged Receipt** | • Wire optional `Layer 2.5` `Judgment` classifier (`Olmicro-275M-Agentic` / `Q-Inkling-103M` from [`AGENTIC_PRETRAINING_SPEC.md`](AGENTIC_PRETRAINING_SPEC.md)) behind `QFP_R2_MIN_CONFIDENCE_BPS >= 9200` and `QA_ROLE_JUDGMENT`<br>• Build packaged `/Applications/OpenAgents.app` (`apps/desktop/build.sh`), run live E2E against both local Metal 4 and remote `DSpark` / `coderos-4080`, and record empirical before/after receipts (`17.7s → < 5 ms` R0, `< 100 ms` R1, Turn-2 warm `Snapshot A` delta) | • Packaged `/Applications/OpenAgents.app` (`Contents/Info.plist` verified) E2E smoke + committed receipt at `docs/agent-q/baselines/fastpath-response-receipt.{json,md}` (`0` regressions on `tb41_dev` / `evals/paper-lab` / 8-axis suite) |
