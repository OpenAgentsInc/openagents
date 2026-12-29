# Zeratul Constrained Tool Selection & Classifier-First Action Architecture — Forensic Audit & Implementation Blueprint

- **Date:** `2026-12-29`
- **Status:** Forensic Engineering Audit & Two-Phase Implementation Blueprint
- **Baseline:** `OpenAgentsInc/openagents` `origin/main` (`c6672b3324`), `OpenAgentsInc/psionic` (`vendor/psionic`)
- **Primary Trigger:** Live physical iPhone standalone Zeratul (`apps/psionic-mobile`, S2 `Qwen3-1.7B-Q4_0` Metal) hallucinated nonexistent tool names (`repo_peek`, `repo_let`) via unconstrained free-form `<tool_call>` JSON text and terminated with `"(No output generated)"`.
- **Companion Specifications:**
  - [Psionic Agent `Zeratul`: System-One-First Co-Designed Coding Agent Spec](./2026-12-23-zeratul-system-one-agent-spec.md)
  - [Zeratul Standalone on iOS Spec (`Waves Z1–Z6`)](../mobile/2026-12-26-zeratul-standalone-ios-spec.md)
  - [Constrained Decoding for Psionic, PQ4A & Coax](./2026-12-14-constrained-decoding-pq4a-and-coax.md)
  - [Small-Model Control Planes & Harness Co-Design](../research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md)
  - [Zeratul Regex & Negative-Rule Clean-Room Audit (`#15161`)](./2026-12-28-zeratul-regex-audit-15161.md)

---

## 1. Executive Summary & Core Verdict

**Owner's thesis — verified 100% by the codebase:** Letting an unconstrained small generative LLM (`Qwen3-1.7B-Q4_0`) free-generate `<tool_call>` tool names over a `151,936`-token vocabulary is an architectural anti-pattern that violates Zeratul's own System-One-first design.

Next-action selection over a finite tool set is a **closed-enum classification problem**, not an open-ended prose generation problem. Under Zeratul, a model should **never** be allowed to invent a tool name:

1. **Action selection must be deterministic / classifier-first (or logit-masked over the closed legal action enum `{ANSWER, repo_map, repo_log, read, grep, glob, edit, ...}`)** *before* asking S2 for arguments or prose.
2. **Argument emission must be grammar-locked to ONLY the chosen tool's schema** — with deterministic jump-forward of the `<tool_call>` envelope and repo-grounded path constraints drawn from S1 `select` / `OARP1` active paths.
3. **Final synthesis must be structurally guaranteed** (`FORCE_ANSWER` mode masking out `<tool_call>` on round/context ceilings) so `"(No output generated)"` is mathematically unreachable.

### State of the Codebase Across All Three Zeratul Surfaces

| Surface | Tool-Name Enforcement Today | Argument Schema Enforcement | Forced Final Synthesis | S1 Next-Action / Tool Selection |
| :--- | :--- | :--- | :--- | :--- |
| **iOS On-Device Standalone** (`ZeratulLocalDaemonHost.swift` + `pmc_qwen3.c`) | **None** — unconstrained `151,936`-vocab sampling (`temp=0.25/0.4`, `top_k=40`, `repeat_penalty=1.08`) | **None** — regex/JSON post-hoc parse only | **Missing** — breaks on `round == maxRounds - 1`, strips XML → `"(No output generated)"` | **Passive prose only** — S1 `route`/`select` interpolated as prompt text; all 13 tools dumped every round |
| **iOS Cloud PQ4A Path** (`ZeratulLocalDaemonHost.swift:272-434`) | **Unconstrained `tool_choice: "auto"`** — `fenix_tassadar_zeratul_tool_schemas_json()` sets `"strict": true` on `0/16` tools | **None** (no `strict: true` or `structural_tag`) | **Missing** — returns `.unavailable` after `6` rounds and silently falls back to local 1.7B | **None** — all 16 tools sent every round |
| **Desktop / Daemon Zeratul** (`packages/agent/src/psionic-engine/zeratul/` + `psionic-qwen4-serve`) | **Engine-ready (`Q4ToolTagSchema`)** when `strict_tools` is negotiated on `qwen4-serve.c`; unconstrained otherwise | **Engine-ready** (`Q4_CD_TOOL_TAG_XML` + `Q4_CD_STRUCTURAL_TAG` + `q4_cd_plan_jump_forward`) | **Present** in `sessionTurnDriver.ts:1109-1129` (`forceZeratulSynthesis` → `tools: []`, `toolChoice: "none"`) | **Partial** — `selectToolsForZeratulPhase` (`contextCompiler.ts:161-218`) is a static core-tool filter, not S1 `Zealot-Select` or closed-enum action classification |

**Key discovery:** We do **not** need to invent a constrained decoding engine from scratch. `OpenAgentsInc/psionic` (`vendor/psionic/psionic/lib/qwen4/constrained-decode.coax` + `vendor/psionic/psionic/lib/inkling/json-schema.coax`) **already ships** a zero-allocation, `#authority`-verified C11 byte-level grammar automaton (`Q4ToolTagSchema` / `Q4ToolTagState` + `JsSchema` + `q4_tt_jump_forward`), and `pmc_qwen3_metal.m:1045, 1501` **already exposes** unified-memory FP32 logits (`MTLResourceStorageModeShared`) on CPU alongside exact KV-cache prefix reuse (`pmc_qwen3.c:908-919`). The failure on iOS happened solely because `pmc_qwen3.c` and `ZeratulLocalDaemonHost.swift` never wired those primitives in.

---

## 2. Forensic Root-Cause Trace: How `repo_peek`, `repo_let`, and `(No output generated)` Happen on iPhone

Tracing a single standalone iOS Zeratul turn end-to-end exposes **six compounding defects**.

### Defect 1 — Unconstrained `151,936`-Token Sampling + `repeat_penalty = 1.08` Actively Induces `repo_*` Hallucinations
- **Files:**
  - [`apps/psionic-mobile/native-qwen3/pmc_qwen3.c:757-842, 973-988`](../../apps/psionic-mobile/native-qwen3/pmc_qwen3.c)
  - [`apps/psionic-mobile/ios/Sources/OnDeviceQwen3Host.swift:338-344`](../../apps/psionic-mobile/ios/Sources/OnDeviceQwen3Host.swift)
  - [`apps/psionic-mobile/ios/Sources/ZeratulLocalDaemonHost.swift:587-592`](../../apps/psionic-mobile/ios/Sources/ZeratulLocalDaemonHost.swift)
  - [`apps/psionic-mobile/ios/Sources/ZeratulMobileToolRuntime.swift:227-250`](../../apps/psionic-mobile/ios/Sources/ZeratulMobileToolRuntime.swift)
- **Mechanism:**
  1. `ZeratulMobileToolRuntime.qwen3ToolCatalogPrompt(hasRepoPack: true)` (`lines 227-250`) injects 13 raw JSON tool declarations into `<tools>`, four of which share the `repo_` prefix (`repo_map`, `repo_log`, `repo_diff`, `repo_reset`).
  2. `ZeratulLocalDaemonHost.runBundledZeratul3TierAgentLoop` calls `onDeviceModel.generateChatML` with `temperature: round == 0 ? 0.25 : 0.4` (`line 591`). `OnDeviceQwen3Host.swift:338-344` hardcodes `top_p: 0.9` and `repeat_penalty: 1.08`.
  3. Inside `pmc_qwen3.c:757-842`, `sample_logits` has **zero mask parameter** — it considers all `151,936` vocabulary tokens (`TOP_K = 40` + nucleus `top_p = 0.9`).
  4. Critically, `pmc_qwen3.c:795-802` applies `repeat_penalty = 1.08` unconditionally to the last `64` generated tokens (`recent[64]`), **including inside `<tool_call>` JSON envelopes**. As soon as `repo_map` or `repo_log` (or JSON delimiters `"`, `{`, `name`, `arguments`, `path`) appears in `recent`, valid completions (`map`, `log`, `diff`, `reset`) are penalized while plausible-sounding neighboring subwords after `repo_` (`peek`, `let`, `list`, `info`) are left unpenalized and sampled at `temp = 0.4`.

### Defect 2 — Post-Hoc Parser Accepts Arbitrary Names & Runtime Lies About "Paired Mac"
- **Files:**
  - [`apps/psionic-mobile/ios/Sources/ZeratulLocalDaemonHost.swift:444-489, 650-695`](../../apps/psionic-mobile/ios/Sources/ZeratulLocalDaemonHost.swift)
  - [`apps/psionic-mobile/ios/Sources/ZeratulMobileToolRuntime.swift:123-195`](../../apps/psionic-mobile/ios/Sources/ZeratulMobileToolRuntime.swift)
  - Contrast desktop: [`packages/agent/src/psionic-engine/turnLoopToolExecutor.ts:520-535`](../../packages/agent/src/psionic-engine/turnLoopToolExecutor.ts)
- **Mechanism:**
  1. `ZeratulLocalDaemonHost.parseToolCalls(from:)` (`lines 444-489`) extracts `<tool_call>...</tool_call>` and accepts **any** non-empty string for `obj["name"]` (`lines 474-476`), with zero validation against the active tool catalog.
  2. `ZeratulMobileToolRuntime.execute(...)` (`lines 192-194`) handles unknown names via:
     ```swift
     default:
         return ToolResult(ok: false, preview: "Unsupported on-device tool '\(name)'",
                           content: "Tool '\(name)' requires a paired Mac.", filePath: nil)
     ```
  3. Rather than reporting valid tool names (like desktop `turnLoopToolExecutor.ts:527`: `"Error: Unknown tool '...'. Available tools: ..."`), the iOS runtime tells the 1.7B model that `'repo_peek'` is a real tool requiring a paired Mac! That bogus `<tool_response>` is appended to `chatml` (`ZeratulLocalDaemonHost.swift:692-694`), causing the model to guess *another* `repo_*` name (`repo_let`) on the next round.

### Defect 3 — Missing Forced Synthesis + Regex XML Stripping Produces Literal `"(No output generated)"`
- **Files:**
  - [`apps/psionic-mobile/ios/Sources/ZeratulLocalDaemonHost.swift:491-494, 536-585, 643-648, 725`](../../apps/psionic-mobile/ios/Sources/ZeratulLocalDaemonHost.swift)
- **Mechanism:** Look at lines `643-648`:
  ```swift
  let toolCalls = Self.parseToolCalls(from: res.text)
  if toolCalls.isEmpty || round == maxRounds - 1 {
      let cleaned = Self.stripToolCallMarkup(res.text)
      finalAssistantText = cleaned.isEmpty ? "(No output generated)" : cleaned
      break
  }
  ```
  Two distinct failure paths terminate straight in `"(No output generated)"`:
  - **Path A (Round exhaustion):** Every round `0..4` (`maxRounds = 5`) emits `<tool_call>...</tool_call>` (especially after hallucinated-tool error loops). On `round == 4`, the `if` trips **before executing the tool call and without running a tool-free final synthesis pass**. `stripToolCallMarkup` (`lines 491-494`) deletes the entire `<tool_call>...</tool_call>` text, leaving `cleaned == ""` → `"(No output generated)"`.
  - **Path B (Truncated / malformed tool JSON):** If the model emits an unclosed `<tool_call>{"name": "repo_...` (e.g., hitting `max_tokens` or `room = ctx->cfg.max_ctx - pos` at `pmc_qwen3.c:970-971`), `decodeToolCallJson` returns `nil` (`toolCalls.isEmpty == true`). `stripToolCallMarkup` matches `<tool_call>[\s\S]*$` and erases the entire output → `"(No output generated)"`.
  - Simultaneously, `RoundStreamGate` (`lines 552-584`) suppresses all tokens starting with `<tool_call`, so the UI shows an empty streaming state and then snaps directly to `"(No output generated)"`.

### Defect 4 — Append-Only ChatML Blows Past iPhone `max_ctx` (`512`–`2048`) and Triggers Silent Tail Truncation
- **Files:**
  - [`apps/psionic-mobile/ios/Sources/OnDeviceQwen3Host.swift:172-174`](../../apps/psionic-mobile/ios/Sources/OnDeviceQwen3Host.swift)
  - [`apps/psionic-mobile/native-qwen3/pmc_qwen3.c:884-901, 970-971`](../../apps/psionic-mobile/native-qwen3/pmc_qwen3.c)
  - [`apps/psionic-mobile/ios/Sources/ZeratulLocalDaemonHost.swift:521-527, 652, 690-694`](../../apps/psionic-mobile/ios/Sources/ZeratulLocalDaemonHost.swift)
- **Mechanism:**
  - `OnDeviceQwen3Host.swift:174` sizes `max_ctx` by Jetsam headroom: `2048` (`>= 1200 MB`), `1024` (`>= 700 MB`), or `512` (`< 700 MB`).
  - `pmc_qwen3.c:884-885` reserves `384` (or `192`) tokens for generation, leaving `max_prompt = 1664` (at `2048`) or `832` (at `1024`).
  - Yet `ZeratulLocalDaemonHost.swift` does **not** compile an ephemeral Zeratul micro-context (Wave Z4 `runtime/local/mobile/zeratul-local-loop.coax` has not been authored yet; `runtime/local/mobile/` has no `zeratul-local-loop.coax`). Instead it appends:
    - System prompt + all 13 tool JSON schemas (`~600` tokens),
    - Up to `6` prior turns (`6 × 700` chars ≈ `1,050` tokens),
    - Every round's raw `<tool_call>` + up to `4 × 1,600` chars of `<tool_response>` (`~1,600` tokens/round).
  - By Round 1–2, `n_prompt >= max_prompt` trips `pmc_qwen3.c:891-901`, silently slicing off the latest `<tool_response>` and overwriting the tail with `<|im_end|>\n<|im_start|>assistant...`, starving the 1.7B model of the very tool result it just requested.

### Defect 5 — S1 Zealot Runs Every Turn, Then Its Output Is Thrown Away Into Passive Prompt Prose
- **Files:**
  - [`apps/psionic-mobile/ios/Sources/ZealotGymHost.swift:1217-1309`](../../apps/psionic-mobile/ios/Sources/ZealotGymHost.swift)
  - [`apps/psionic-mobile/ios/Sources/ZeratulLocalDaemonHost.swift:159-190, 506-518`](../../apps/psionic-mobile/ios/Sources/ZeratulLocalDaemonHost.swift)
  - [`apps/psionic-mobile/native-zealot/pmc_zealot_cartridge.h:12-23, 741-920`](../../apps/psionic-mobile/native-zealot/pmc_zealot_cartridge.h)
  - [`apps/psionic-mobile/ios/build.sh:110-125`](../../apps/psionic-mobile/ios/build.sh) & [`packages/agent/src/sidecars/catalog.ts:1314-1365`](../../packages/agent/src/sidecars/catalog.ts)
- **Mechanism:**
  - iOS bundles all 8 `ZCT1` v3.4c cartridges (`route.v3.4c`, `verify.v3.4`, `flag-sec.v3.3`, `flag-bug.v3.3`, `evidence.v3`, `meta-attn.v3`, `exec-route.v3`, `select.v3`).
  - `runS1PreTurn` (`ZealotGymHost.swift:1217-1309`) executes `oa.zealot.route.v3.4c` (which only classifies 3 coarse compute tiers: `FAST_LOCAL`, `MEDIUM_EDIT`, `DEEP_FRONTIER`) and `oa.zealot.select.v3` (which scores only the first `16` of `160` file paths via `cand_binary`, `line 1254`).
  - **Neither signal drives control flow:** `ZeratulLocalDaemonHost.swift:509, 513` only prints `route=\(s1Pre.routeVerdict)` and `(S1 selected: \(selectedStr))` as prose inside the system prompt. S1 never selects tools, never classifies `ANSWER` vs tool, and never constrains file-path arguments — directly contradicting both [`2026-12-23-zeratul-system-one-agent-spec.md:117, 166`](./2026-12-23-zeratul-system-one-agent-spec.md) and [`2026-12-26-zeratul-standalone-ios-spec.md:174-182`](../mobile/2026-12-26-zeratul-standalone-ios-spec.md).

### Defect 6 — Tool-Catalog Drift & Blind Unit-Test Assertions
- **Files:**
  - [`runtime/local/fenix/fenix-tassadar-bridge.c:1451-1470`](../../runtime/local/fenix/fenix-tassadar-bridge.c) (`16` tools, `0` `"strict": true`)
  - [`apps/psionic-mobile/ios/Sources/ZeratulMobileToolRuntime.swift:130-195, 206-250`](../../apps/psionic-mobile/ios/Sources/ZeratulMobileToolRuntime.swift) (`13` tools in `hasRepoPack: true` prompt — omits `delete`, `device_status`, `web_fetch`; `8` tools in `!hasRepoPack`; `35+` ad-hoc aliases in `execute()`)
  - [`apps/psionic-mobile/ios/Tests/ZeratulPureGpuTests.swift:310-350`](../../apps/psionic-mobile/ios/Tests/ZeratulPureGpuTests.swift)
- **Why tests missed it:** `ZeratulPureGpuTests.swift:318-349` tested only the 2-file fallback workspace (`!hasRepoPack`, where `repo_*` tools are absent!) and asserted only `XCTAssertFalse(seenToolCalls.isEmpty)` — never asserting that every emitted tool name belongs to the legal tool set or that `reply != "(No output generated)"`.

---

## 3. Existing Constrained-Decoding & System-One Assets Already in This Repo

Before proposing new code, here is what **already exists and is verified** across `vendor/psionic`, `packages/agent`, and `apps/psionic-mobile`:

| Asset | Canonical File & Lines | Proven Capabilities | Current Gap vs. iOS & Desktop Zeratul |
| :--- | :--- | :--- | :--- |
| **`#authority` `Q4ToolTagSchema` / `Q4ToolTagState`** | `vendor/psionic/psionic/lib/qwen4/constrained-decode.coax:1648-2460` (`#test` `3576-3650`) | Zero-alloc byte-level FSM compiled to C11 (`#export_c`). Supports both Qwen4 XML (`Q4TT_KIND_XML`) **and arbitrary `structural_tag` (`Q4TT_KIND_STRUCT_TAG` with `begin`/`schema`/`end` triggers!)**, `tool_choice` (`auto` / `required` / `named`), `parallel_tool_calls`, duplicate-param prevention, per-param JSON Schema (`JsSchema`), `<think>` unconstrained bypass, and deterministic `q4_tt_jump_forward`. | Compiled into `psionic-qwen4-serve` (Desktop/Cloud), **not linked into `apps/psionic-mobile` (`pmc_qwen3.c`)**. |
| **`#authority` `JsSchema` Byte-Level JSON Schema PDA** | `vendor/psionic/psionic/lib/inkling/json-schema.coax` (`q4_js_jump_forward` at `constrained-decode.coax:109-150`) | Zero-alloc JSON Schema PDA supporting objects, `required`, `additionalProperties: false`, string `enum`s, integers, booleans, RFC 8259 escapes, and zero-entropy jump-forward. | Not linked into `pmc_qwen3.c`. |
| **Ch. 53 Byte-DFA & Vocab Trie Masking** | `vendor/psionic/psionic/lib/next-token-trie.coax`, `next-token-schema.coax`, `hybrid-exec.coax:729-755` | Proven `#authority` single-walk BPE vocab-trie masking over DFA/schema grammars. | Not wired into `pmc_qwen3.c`. |
| **`psionic-qwen4-serve` Constrained Sampler** | `vendor/psionic/psionic/platform/qwen4-serve.c:4980-5440` | Optimistic argmax fast-path (`< 1 µs`) → filtered top-k → full-vocab masked fallback (`q4_sample_constrained`), `q4_cd_plan_jump_forward`, and `Q4CdEosResolve` EOS safety. | Desktop `TurnLoopService.ts:719` passes `input.strictTools` through `resolveEffectiveLocalConstrainedDecoding` (`localPsionicWireHelpers.ts:392-432`), which enables strict tools when `/server_info` reports `strict_tools: true`; iOS Cloud PQ4A (`ZeratulLocalDaemonHost.swift:312-318`) omits `strict: true` on all 16 tools. |
| **iOS Zero-Copy Shared-Memory Logits + KV Prefix Cache** | `apps/psionic-mobile/native-qwen3/pmc_qwen3_metal.m:1045, 1501`; `pmc_qwen3.c:122-159, 908-919` | `buf_logits` is already `MTLResourceStorageModeShared` (0-copy CPU access to all `151,936` FP32 logits); `pmc_qwen3.c` already maintains `cached_ids`/`cached_len` KV-prefix reuse and `ctx->vocab[]` + `ctx->id_tool_open`/`id_tool_close`. | `sample_logits` (`pmc_qwen3.c:757-842`) ignores all constraints; no choice-scoring or constrained-generate C API exists yet. |
| **iOS S1 Zealot `cand_binary` Scorer (`~11 ms` Metal)** | `apps/psionic-mobile/native-zealot/pmc_zealot_cartridge.h:741-920` | Already scores up to `128` `<|cand|>` candidates in a single `state_sees_no_questions` forward pass with shuffle invariance (`~11.1 ms` on iPhone Metal, `~1.4 ms` on Mac M5 Max). | Currently only scores `16` file names (`oa.zealot.select.v3`); no trained `oa.zealot.action.v1` next-action cartridge yet. |
| **Desktop Zeratul Forced Synthesis** | `apps/psionic-code/src/chat/turn/sessionTurnDriver.ts:1109-1129`, `packages/agent/src/psionic-engine/zeratul/turnLoopHooks.ts:113, 226` | Strips `tools: []` and forces `toolChoice: "none"` on post-escalation / hard synthesis rounds. | Missing in `ZeratulLocalDaemonHost.swift` and `TurnLoopService.ts` round-exhaustion path. |

---

## 4. Target Architecture: Deterministic / Classifier-First Action Selection + Grammar-Locked Execution

To align with both Zeratul's System-One-first spec ([`2026-12-23`](./2026-12-23-zeratul-system-one-agent-spec.md)) and our Switch / Decision-Model control-plane architecture ([`2026-12-01` §3.1](../research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md): *"Code enumerates the legal control actions; the model only picks among them"*), every Zeratul round — on iOS, Android, Desktop, and Cloud — splits into **three strict micro-stages governed by `#authority` Coax**:

```mermaid
flowchart TD
    S0["Stage 0: #authority Round Gate (zeratul-local-loop.coax)\nCheck round budget, ctx_room, error streak, safety dominance"] -->|"round == maxRounds-1 OR\nctx_room < 256 OR\nconsec_errors >= 2"| C["Stage C: FORCE_ANSWER\nMask out <tool_call> token;\nstream grounded prose reply"]
    S0 -->|"tools permitted"| A["Stage A: Closed-Enum Action Selection\nLegal set A = {ANSWER, t_1, ..., t_k}"]
    A -->|"Phase 2 (Fast Path, ~11ms):\nS1 oa.zealot.action.v1 (ZCT1)"| CONF{"Conformal\nconfidence >= tau?"}
    CONF -->|"High conf: ANSWER"| C
    CONF -->|"High conf: tool t*"| B["Stage B: Grammar-Locked Arg Emission\n1. Jump-forward '<tool_call>{\"name\":\"t*\",\"arguments\":{' (0 GPU steps)\n2. Constrain ONLY t*'s JsSchema (paths locked to repo trie / S1 select)\n3. repeat_penalty OFF inside JSON schema spans"]
    CONF -->|"Abstain / Phase 1 (0 new weights):\nLogit-masked S2 choice over A\n(1 forward pass, KV prefix reused)"| PICK{"Selected a in A"}
    PICK -->|"a == ANSWER"| C
    PICK -->|"a == tool t*"| B
    B --> EXEC["Deterministic Tool Execution\n+ S1.5 Dragoon / MetaAttn Pruning\n+ Ephemeral Micro-Context Recompile"]
    EXEC --> S0
```

### Why This Solves Every Failure Mode Mathematically

1. **Zero hallucinated tool names (`0%` possible by construction):** Neither Stage A nor Stage B ever allows unconstrained token generation in a tool-name slot. In Phase 1, Stage A scores only the exact BPE token sequences of the closed legal enum `A` over `pmc_q3_metal_prefill_chunk`'s shared-memory logits (with `temperature = 0`, `repeat_penalty = 1.0`). In Phase 2, S1 `oa.zealot.action.v1` selects `a ∈ A` in `~11 ms` without running S2 at all for `ANSWER` or high-confidence tool calls.
2. **Zero prompt-token waste from irrelevant tool schemas:** In Stage B, once action `t*` is selected, the harness jump-forwards `<tool_call>\n{"name":"<t*>","arguments":{` in **0 GPU decode steps** and constrains decoding strictly to `t*`'s single parameter schema (`JsSchema`). Even in Phase 1 (before S1 action-selection), Stage A needs only a compact 1-line-per-tool action menu (`~160` tokens total instead of `~600` tokens of full JSON schemas!).
3. **Repo-grounded path arguments:** For path-accepting tools (`read`, `edit`, `delete`, `repo_diff`, `repo_reset`), `#authority` populates the `path` field's `JsSchema` `enum` with the valid candidate paths from S1 `oa.zealot.select.v3` / `oa.zealot.evidence.v3` + paths observed in prior `repo_map` / `glob` / `grep` results (with optional fallback to an `OARP1` active-path prefix trie), preventing hallucinated file paths like `OpenAgentsInc/opensources` (`ZeratulPureGpuTests.swift:352`).
4. **Zero `"(No output generated)"` turns:** Stage 0 deterministically forces Stage C (`FORCE_ANSWER`) on the final round, on low context headroom, or after `>= 2` consecutive tool errors. Stage C masks out `ctx->id_tool_open` (`<tool_call>`) at logit time, guaranteeing visible prose output every turn.
5. **Cross-Platform Stack Law compliance (`AGENTS.md`):** The entire round FSM, closed tool registry, context-budget math, and schema-constraint compilation live in **single-source `#authority` Coax** (`runtime/local/mobile/zeratul-local-loop.coax` + `vendor/psionic/psionic/lib/qwen4/constrained-decode.coax`) and **Effect 4.2.0 TS** (`packages/agent/src/psionic-engine/zeratul/`). Swift (`ZeratulLocalDaemonHost.swift`, `OnDeviceQwen3Host.swift`) and Kotlin stay thin C-ABI call-throughs — shrinking legacy Swift debt instead of adding to it.

---

## 5. Concrete Step-by-Step Implementation Blueprint

### Phase 1 — Immediate Fix (Zero New Model Weights, Eliminates `repo_peek`/`repo_let`/`(No output generated)` 100%)

#### Step 1.1 — Author `#authority` `runtime/local/mobile/zeratul-local-loop.coax` (Single-Source FSM & Tool Registry)
- **Target file:** `runtime/local/mobile/zeratul-local-loop.coax` (compiled to `Generated/zeratul_local_loop.c` in `apps/psionic-mobile/ios/project.yml` and Android CMake).
- **Exports (`#export_c`, `#authority`, `0` surviving mutants via `coax mutate`):**
  1. **Single canonical tool registry (`ZllToolId` enum `0..16`):** `ANSWER (0)`, `repo_map`, `repo_log`, `list_dir`, `glob`, `read`, `grep`, `write`, `edit`, `delete`, `repo_diff`, `repo_reset`, `github_sync`, `exec_vm`, `js_eval`, `device_status`, `web_fetch` — replaces the drifted 8 / 13 / 16 tool lists across `ZeratulMobileToolRuntime.swift` and `fenix-tassadar-bridge.c`.
  2. **Round admission & mode FSM (`zll_plan_round`):** Inputs `(round_idx, max_rounds, max_ctx, prompt_est_tokens, consec_tool_errors, has_repo_pack, s1_route_class, s1_action_id, s1_action_conf_q15)` → outputs `{ mode: SELECT_ACTION | FORCED_TOOL | FORCE_ANSWER, allowed_tool_mask: u32, max_gen_tokens: i32, compact_budget_chars: i32 }`.
     - Enforces hard invariant: `round_idx + 1 >= max_rounds || consec_tool_errors >= 2 || (max_ctx - prompt_est_tokens) < 256` ⇒ `mode = FORCE_ANSWER` (`allowed_tool_mask = 0`).
  3. **Duplicate-call & cycle breaker (`zll_admit_tool_call`):** Blocks identical `(tool_id, args_hash)` repeats in the same edit epoch (porting the desktop `controllerGates.ts` invariant to Coax for iOS/Android) and forces `FORCE_ANSWER` if a tool repeats with zero new evidence.

#### Step 1.2 — Link `#authority` `constrained-decode.coax` (`Q4ToolTagSchema` + `JsSchema`) Into `pmc_qwen3.{h,c}`
- **Target files:**
  - `apps/psionic-mobile/ios/project.yml` & `build.sh` (emit `Generated/qwen4_constrained_decode.c` from `vendor/psionic/psionic/lib/qwen4/constrained-decode.coax`, matching `zealot_gym_bundle.c` & `fenix_wasm_cartridge.c`).
  - `apps/psionic-mobile/native-qwen3/pmc_qwen3.h` & `pmc_qwen3.c`.
- **Two surgical C11 additions to `pmc_qwen3` (zero Metal shader changes required because `buf_logits` is already `MTLResourceStorageModeShared`!):**
  1. **`pmc_qwen3_score_choices` (Stage A closed-enum action selector):**
     ```c
     // Evaluates log-probability of each candidate string in `choices[0..n_choices-1]`
     // immediately after `prompt_chatml`, reusing KV-cache prefix `ctx->cached_ids`.
     // Returns winning index in [0, n_choices-1] (or -1 on error/abort).
     int32_t pmc_qwen3_score_choices(
         pmc_qwen3_ctx_t *ctx,
         const char *prompt_chatml,
         const char *const *choices,
         int32_t n_choices,
         float *out_logprobs,
         char *err_buf,
         size_t err_cap
     );
     ```
     - **Fast path:** Encode each legal action label as a single-token menu key (e.g., `0`=`ANSWER`, `1`=`repo_map`, `2`=`repo_log`, `3`=`read`, …) OR exact multi-token prefix-trie scoring over the legal tool names. With single-token menu keys (`A`..`Q` or `0`..`16`), Stage A is **literally ONE forward pass (`0` extra decode steps!)**: read `logits[tok_id[k]]` directly from `buf_logits.contents`, pick `argmax_k` (zero sampling noise, zero `repeat_penalty`).
     - Because `ctx->cached_ids` preserves the prefilled prefix up to `<|im_start|>assistant\n<think>\n\n</think>\n\n`, transitioning straight into Stage B or Stage C pays **zero** redundant prefill!
  2. **`pmc_qwen3_generate_constrained` (Stage B grammar-locked args & Stage C `FORCE_ANSWER`):**
     ```c
     typedef struct {
         pmc_qwen3_gen_opts_t base;
         const char *forced_prefix;     // e.g. "<tool_call>\n{\"name\":\"read\",\"arguments\":" (prefilled in 0 decode steps!)
         const char *json_schema;       // Optional JsSchema JSON for Stage B arguments (NULL in prose mode)
         const char *stop_suffix;       // e.g. "}\n</tool_call>"
         bool        forbid_tool_open;  // true in Stage C (FORCE_ANSWER): masks out ctx->id_tool_open!
     } pmc_qwen3_constrained_opts_t;
     ```
     - **Optimistic fast path (matching `qwen4-serve.c:5252-5390`):**
       1. When `forbid_tool_open == true`: set `logits[ctx->id_tool_open] = -INFINITY` (and suppress literal `"<tool_call"` prefix tokens) before `sample_logits`.
       2. When `json_schema != NULL`: compile once into `JsSchema` (`ink_js_compile`); before each decode step call `q4_js_jump_forward` to batch-prefill deterministic JSON keys/punctuation (`0` decode steps); test unconstrained argmax first (`< 1 µs` via pre-decoded vocab byte table cached at `pmc_qwen3_load`), falling back to masked scan over `151,936` vocab entries (`~1.5 ms` worst-case on iPhone P-core, hidden inside `~20–35 ms` Metal token time); **disable `repeat_penalty` (`1.0f`) while `json_schema != NULL`** so valid JSON keys/quotes/tool prefixes are never penalized!
       3. Append `stop_suffix` cleanly as soon as `ink_js_is_done` returns `1`.

#### Step 1.3 — Replace Append-Only ChatML With Ephemeral Crafted Micro-Context in `ZeratulLocalDaemonHost.swift`
- **Target files:** `apps/psionic-mobile/ios/Sources/OnDeviceQwen3Host.swift`, `ZeratulLocalDaemonHost.swift`, `ZeratulMobileToolRuntime.swift`.
- **Changes (thin Swift call-throughs to `zeratul_local_loop.c` + `pmc_qwen3.c`):**
  1. **Per-round ephemeral micro-context (`<= 1,350` tokens at `max_ctx = 2048`, `<= 700` tokens at `max_ctx = 1024`):** Instead of `chatml += ...` across rounds (`ZeratulLocalDaemonHost.swift:652, 694`), recompile each round cleanly:
     - `[GoalSpec]` (user prompt, compact repo summary, S1 selected files),
     - `[WorkingMemory]` (compact receipts of completed tool calls in this turn — pruned via `S1.5 Dragoon-Compact-300M` or `S1 MetaAttn` when long — never raw `1,600`-char dumps from 3 rounds ago),
     - `[Action Menu]` (compact 1-line-per-legal-tool list for Stage A) → Stage B injects **only** the chosen tool's JSON schema + dynamic valid-path enum!
  2. **Stage A → Stage B → Stage C execution loop:**
     - Call `zll_plan_round(...)`.
     - If `FORCE_ANSWER`: call `generateConstrained(forbidToolOpen: true)` → stream live into `PureGpuZeratulViewController` → emit `Done` (guaranteed non-empty!).
     - Else run `scoreChoices(...)` over `A = [ANSWER, <legal tools>]`:
       - If `ANSWER` wins → `generateConstrained(forbidToolOpen: true)`.
       - If tool `t*` wins → build `t*`'s parameter `JsSchema` (injecting S1 `selectedFiles` + observed repo paths as `path` `enum` when appropriate) → call `generateConstrained(forcedPrefix: ..., jsonSchema: ..., stopSuffix: ...)` → execute `t*` directly (`0%` possibility of unknown tool name!).
  3. **Fix Cloud PQ4A & Error Message Drift:**
     - In [`runtime/local/fenix/fenix-tassadar-bridge.c:1451-1470`](../../runtime/local/fenix/fenix-tassadar-bridge.c): add `"strict": true` and `"additionalProperties": false` to every tool definition so Cloud PQ4A (`qwen4-serve.c`) engages `Q4_CD_TOOL_TAG_XML` automatically.
     - In [`ZeratulMobileToolRuntime.swift:192-194`](../../apps/psionic-mobile/ios/Sources/ZeratulMobileToolRuntime.swift): change fallback message from `"Tool '\(name)' requires a paired Mac."` to `"Unknown tool '\(name)'. Legal on-device tools: <canonical list>."`.
     - In `runCloudPq4aToolLoop` (`ZeratulLocalDaemonHost.swift:307-434`): on the final round (`round == 5`), send `"tool_choice": "none"` (no `tools`) so Cloud PQ4A always finishes with a grounded synthesis instead of silently falling back to 1.7B.

#### Step 1.4 — Phase 1 Verification Gates
1. `./vendor/coax/coax/bin/coax test runtime/local/mobile/zeratul-local-loop.coax` and `coax mutate runtime/local/mobile/zeratul-local-loop.coax --changed origin/main` → **`0` surviving mutants**.
2. C11 unit harness on `pmc_qwen3_score_choices` + `pmc_qwen3_generate_constrained` proving:
   - `100%` of tool calls match `ZllToolId` closed enum (`0` `repo_peek` / `repo_let` possible),
   - `100%` of generated argument JSON parses cleanly and satisfies `JsSchema`,
   - `forbid_tool_open == true` emits `0` `<tool_call>` tokens and non-empty prose.
3. Extend [`apps/psionic-mobile/ios/Tests/ZeratulPureGpuTests.swift`](../../apps/psionic-mobile/ios/Tests/ZeratulPureGpuTests.swift) with a **mounted `OARP1` repo-pack** test suite (`20` multi-round coding prompts including `"Show recent commits"`, `"Peek at AGENTS.md"`, `"Inspect repo architecture"`, and forced `maxRounds = 2` ceiling) verifying:
   - `0` unknown tool names,
   - `0` `"(No output generated)"` responses,
   - Real physical iPhone E2E turn receipt on airplane mode.

---

### Phase 2 — S1 Zealot Action-Classifier Cartridge (`oa.zealot.action.v1`) & Unified Mobile + Desktop Grammar Plane

#### Step 2.1 — Train & Ship `oa.zealot.action.v1` (`ZCT1`, `1.75 MB`, Zero C Runtime Changes!)
- **Why zero C changes on iOS or Desktop:** `pmc_zealot_cartridge.h:741-769, 900-920` and `psionic-zealot-gate-serve` **already execute** `head_topo == "cand_binary"` cartridges (`state_sees_no_questions` `<|cand|>` slot scoring) in **`~11 ms` on iPhone Metal** and **`~1.4 ms` on Apple M5 Max**.
- **Formulation:**
  - **State prefix (`[CLS] ... [SEP]`):** `[GoalSpec] + [RoundState: round, editEpoch, consecReadOnly, lastToolOk, hasRepoPack] + [WorkingMemory summary]`.
  - **Candidates (`<|cand|> ... <|cand_end|>`):**
    - Slot `0`: `ANSWER — Synthesize final grounded answer directly from existing evidence (no more tool calls)`
    - Slots `1..K`: `<tool_name>: <1-line description>` for each active tool in the current environment (`mobile` 16-tool set OR `desktop` core + plugin set).
  - **Why `cand_binary` beats a fixed `cls_K` head:** Because candidate descriptions are scored dynamically at inference time, **one single `1.75 MB` `oa.zealot.action.v1` cartridge generalizes across iOS (`repo_map`, `repo_log`, `js_eval`, `exec_vm`), Desktop (`bash`, `read`, `edit`, `daytoday_*`), and dynamic MCP/plugin tools** without retraining when a tool is added!
- **Training & Promotion (Ironwood TPU7x, reusing `zealot-training` skill):**
  - Harvest `(state, gold_next_action=+, distractor_tools + ANSWER=-)` triplets from real passing `zeratul.trace.v1` / `ATIF-v2.0` trajectories (`TB 2.0`, `TB 4.1`, `DayToDay-24`, iOS `OARP1` turns) + hard negatives (`ANSWER` before reading target file; redundant `repo_map` after `repo_map` already succeeded).
  - Train surgical `L04..L14` Q/O LoRA in `Null(U_benign ∪ U_peers)` (`|cos| < 0.02`), calibrate `t_cal` and conformal threshold `q_alpha`, and clear `< 20s` `StackQuarantineGate` (`MM-05`).
- **Conformal Three-Zone Control Law (Shared in `#authority` Coax & `packages/agent/src/psionic-engine/zeratul/controller.ts`):**
  - **Zone 1 (`p(ANSWER) >= τ_high`):** Skip S2 tool schemas completely; run Stage C (`tool_choice: "none"` / `forbid_tool_open: true`). Saves `~500–1,500` prompt tokens and eliminates premature tool-thrash.
  - **Zone 2 (`p(t*) >= τ_high` with margin `p(t*) - p(t_2) >= Δ`):** Lock S2 directly to `t*`:
    - **iOS (`pmc_qwen3.c`):** Skip Stage A completely; jump-forward `<tool_call>\n{"name":"<t*>","arguments":{` and constrain strictly to `t*`'s `JsSchema`!
    - **Desktop (`psionic-qwen4-serve`):** Send `tool_choice: { type: "function", function: { name: t* } }` (`Q4TT_TC_NAMED` in `qwen4-serve.c:5031`) + `strict: true` and pass ONLY `t*` in `tools`!
  - **Zone 3 (Conformal abstention — uncertain top-2/top-3):** Shortlist ONLY the top-3 candidate actions `{ANSWER, t_1, t_2}` (realizing `Zealot-Select`'s `3–6` tool spec!) and let Phase 1's logit-masked S2 selector break the tie.

#### Step 2.2 — Desktop Zeratul Parity & Hardening (`packages/agent/src/psionic-engine/`)
1. **Default-ON `strictTools` for Zeratul local PQ4A:** In [`packages/agent/src/psionic-engine/TurnLoopService.ts:719`](../../packages/agent/src/psionic-engine/TurnLoopService.ts) and [`localPsionicWireHelpers.ts:392-432`](../../packages/agent/src/psionic-engine/providers/localPsionicWireHelpers.ts), confirm `/server_info` capability probe runs before Round 0 (already done in `turnLoopHooks.ts:266-275`) so `Q4_CD_TOOL_TAG_XML` is active on **every** local Zeratul round unless explicitly disabled (`PSIONIC_STRICT_TOOLS=0`), eliminating hallucinated tool names and malformed parameters on Desktop `PQ4A` as well.
2. **Replace static `selectToolsForZeratulPhase` (`contextCompiler.ts:161-218`) with S1 `oa.zealot.action.v1` + `oa.zealot.select.v3`:** Keep Layer-1 core tools available under abstention while pruning irrelevant plugin/MCP tools when S1 confidence is high.
3. **Unify round-exhaustion forced synthesis in `TurnLoopService.ts`:** Mirror `sessionTurnDriver.ts:1109-1129` (`forceZeratulSynthesis` → `tools: []`, `toolChoice: "none"`) inside `TurnLoopService.ts` on `round == effectiveMaxRounds - 1` so direct `PsionicEngine` callers never terminate on an unexecuted final-round tool call.
4. **Upgrade iOS S1 `select` candidate coverage (`ZealotGymHost.swift:1254`):** Raise candidate window from `16` to `64` (well inside `PMC_ZG_MAX_SLOTS = 128` at `pmc_zealot_cartridge.h:10`) and feed the top-K paths directly into Stage B's `path` schema `enum` / `OARP1` prefix trie.

---

## 6. Summary Decision Matrix

| Failure Mode Observed on iPhone | Root Cause (Exact Code Location) | Closed By |
| :--- | :--- | :--- |
| Hallucinated tool names (`repo_peek`, `repo_let`) | Unconstrained `151,936`-vocab `sample_logits` (`pmc_qwen3.c:757-842`) + `repeat_penalty=1.08` penalizing valid `repo_*` suffixes + unvalidated `parseToolCalls` (`ZeratulLocalDaemonHost.swift:444-489`) | **Phase 1.1–1.2:** Closed-enum Stage A (`pmc_qwen3_score_choices`) + jump-forward + `Q4ToolTagSchema`/`JsSchema` Stage B (`repeat_penalty=1.0` inside JSON) + **Phase 2.1:** S1 `oa.zealot.action.v1` |
| Misleading `"requires a paired Mac"` loop poisoning | `ZeratulMobileToolRuntime.swift:192-194` `default:` branch | **Phase 1.3:** Unreachable under Stage A/B; fix fallback text to report legal tool list |
| Blank bubble settling to `"(No output generated)"` | No forced synthesis on `round == maxRounds - 1` + `stripToolCallMarkup` erasing entire output (`ZeratulLocalDaemonHost.swift:491-494, 643-648, 725`) + append-only `chatml` overflowing `max_ctx` (`pmc_qwen3.c:891-901`) | **Phase 1.1–1.3:** `#authority` `FORCE_ANSWER` mode masking `id_tool_open` + ephemeral `<= 1,350`-tok crafted micro-context |
| S1 Zealot 96M wasted as passive prose | `ZeratulLocalDaemonHost.swift:509, 513` interpolates `route`/`select` as strings only | **Phase 1.3 + 2.1:** S1 `select` drives Stage B valid-path `enum`; S1 `oa.zealot.action.v1` drives Stage A closed-enum action selection |
| Cloud PQ4A & Desktop unconstrained fallback | `fenix-tassadar-bridge.c:1451-1470` omits `"strict": true`; `TurnLoopService.ts` lacks final-round forced synthesis | **Phase 1.3 + 2.2:** Add `"strict": true` to all 16 Fenix tool schemas + unify `FORCE_ANSWER` across `TurnLoopService.ts`, `sessionTurnDriver.ts`, and `zeratul-local-loop.coax` |
