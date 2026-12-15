# Constrained Decoding for Psionic, PQ4A, and Coax: Research Survey, Gap Audit, and Implementation Architecture

> **Date:** 2026-12-14  
> **Codebase baseline:** `OpenAgentsInc/psionic@bbc3e5d1` · `OpenAgentsInc/openagents@06be372cd2` · `OpenAgentsInc/coax` (`vendor/coax`)  
> **Target models & engines:** **PQ4A** (`Qwen4-35B-A3B` + `v24_L11_24` surgical LoRA on Metal 4, CUDA `sm_89`/`sm_90a`/`sm_120a`, and Cloud TPU `v6e-8`), **Inkling 2 Mini**, and **Coax** coding agents (`Agent Q`, `RsiLlmPrincipalEngine`)

---

## 1. Executive Summary & Honest Verdict

### The Catalyst Thesis ("Veklet")

The premise behind Veklet—*"Let the LLM make the decisions that require intelligence; let the compiler make every decision that can be determined mathematically"*—combines **three distinct mechanisms** that are often conflated in social posts:

1. **Compact language design** (emitting a high-level DSL instead of verbose raw x86-64 assembly).
2. **Syntactic and semantic constrained decoding** (masking invalid next tokens from the logit vector before sampling, using a live parser and type/symbol environment).
3. **Deterministic fast-forwarding / jump-forward** (skipping GPU decode passes whenever the grammar or compiler dictates a unique continuation, such as keywords, punctuation, or fixed boilerplate).

> **Honest framing of headline benchmarks (`-92.6%` output tokens vs x86-64 assembly):**  
> Most of a `90%+` single-sample output token reduction against x86-64 assembly comes from **language density (DSL vs assembly)**, not from logit masking itself. Constrained decoding on an existing language like **Coax**, **TypeScript**, or **JSON** does not compress one valid program by `13×`. Instead, its real-world wins for local and fast-cloud models like **PQ4A** are:
> - **Eliminating compile-retry turns** (huge *end-to-end trajectory* token and wall-clock savings when a local 35B-A3B model otherwise burns 2–5 extra turns fixing hallucinated Coax syntax, wrong struct field names, missing enum cases, or broken JSON tool arguments).
> - **Zero-FLOP jump-forward on deterministic spans** (compounding directly with Psionic's existing `DFlash2 B=8` and `AST N-gram` speculative decode loops).
> - **100% schema reliability** for structured tool calls, `response_format: json_schema`, and autonomous `RsiLlmPrincipalEngine` JSON proposals/judgments.

### Bottom-Line Recommendation for Psionic + PQ4A

**Yes — we should build constrained decoding into Psionic for PQ4A and Coax, as a 4-tier hybrid stack**, but **not** by copying naive CPU-bound grammar engines or inventing a new assembly DSL:

1. **Psionic is already halfway there.** Inkling 2 Mini already ships a zero-alloc `#authority`-style JSON Schema pushdown automaton (`psionic/lib/inkling/json-schema.coax`) that constrains channel-2 output while leaving `<|content_thinking|>` unconstrained, and PQ4A already ships the *jump-forward* half (`q4_plan_unified_scaffold_tokens`, `0.014 µs` `#authority q4_ngram_propose` workspace AST drafting, and `#authority q4_dflash_plan_ngram_hybrid` prefix clamping into `DFlash2 B=8`).
2. **PQ4A currently has a glaring gap:** `qwen4-serve.c`, `qwen4-cuda.c`, and `qwen4-metal.c` have **zero logit-level constrained decoding** today—neither for OpenAI `response_format: json_schema` / strict `<tool_call>` schemas nor for code generation.
3. **Coax is an unusually strong target for semantic ("code mode") constrained decoding.** Unlike C++, Rust, or TypeScript, Coax has a compact `13.5 KB` formal grammar (`coax/grammar.ebnf`), zero preprocessor macros, no variable shadowing, explicit types, exhaustive `enum`/`union` `switch` blocks, and a SHA-256-cached compiler symbol index (`coax/src/query.cpp`).
4. **The critical engineering constraint in Psionic:** We must **never** regress PQ4A's hard-won `RC-01`–`RC-09` rooflines by downloading `248,320` FP32 logits (`993 KB`/step, or `8 MB` for `DFlash2 B=8`) back to the CPU. Constrained decoding in Psionic must upload a **`31.04 KB` GPU/Metal bitmask (`[7,760]u32`)** computed asynchronously on the host and apply it in a `< 15 µs` fused device kernel directly ahead of `q4_spec_reject_s1/s2`, while feeding zero-entropy forced spans directly into `q4_dflash_plan_ngram_hybrid`.

---

## 2. Forensic Audit: What Psionic & OpenAgents Already Built

Recent work across `OpenAgentsInc/psionic` (`bbc3e5d1`) and `OpenAgentsInc/openagents` (`06be372cd2`) has aggressively optimized coding-agent latency, throughput, and autonomous self-improvement around **PQ4A (`Qwen4-35B-A3B` + `v24_L11_24` surgical LoRA)** and **Inkling 2 Mini**. The table below maps what already exists vs. where constrained decoding is missing.

| Subsystem | Repo & Canonical Path (Commit) | What It Does Today | Constrained Decoding Relevance / Gap |
| --- | --- | --- | --- |
| **Ch 53 Sampler & Byte-DFA Trie Masks** | `psionic/lib/next-token.coax`<br>`psionic/lib/next-token-schema.coax`<br>`psionic/lib/next-token-trie.coax`<br>(`books/psionic/ch053-choosing-the-next-token.md`) | `#authority` model-independent sampler (`splitmix64-top53-v1`), byte-level DFA (`<= 4,096` states), bounded JSON Schema → DFA compiler, and single-walk vocabulary trie masking (`nt_mask`). | Proves `#authority` trie-walk masking in Coax, but **CPU-only**, capped at DFA (non-recursive), and not wired into `248,320`-vocab Qwen4 or GPU/Metal kernels. |
| **Ch 77–78 Tool Schema Masking** | `psionic/lib/gptoss/tool-schema.coax`<br>`psionic/lib/device-tools.coax` | Masks gpt-oss-20b logits to a bounded root-object JSON schema enum before sampling. | Downloads `804,352` bytes/token to host CPU; chapter explicitly leaves *"a device mask kernel, Metal and the streamed server path"* open. |
| **Inkling 2 Mini JSON Schema PDA** | `psionic/lib/inkling/json-schema.coax`<br>`psionic/platform/inkling-serve.c` (`js_sample_constrained`, `ink_plan_scaffold_skip`) | Zero-alloc byte-level JSON Schema pushdown automaton (`JS_MAX_NODES=64`, `JS_MAX_DEPTH=16`) supporting objects, `required`, `additionalProperties`, duplicate-key prevention, enums, RFC 8259 escapes, and UTF-8. Enforces constraints on **channel-2 (`<|content_text|>`) only**, leaving **channel-1 (`<|content_thinking|>`) unconstrained**. | Uses an **optimistic argmax → top-64 → full-vocab fallback** fast path and deterministic scaffold skip (`psionic_rc10_scaffold_skip_*`). Still operates on host-visible logits and is **not wired into `qwen4-serve.c`**. |
| **PQ4A XML Tool Parser & Unified Scaffold Skip** | `psionic/lib/qwen4/tool-parse.coax`<br>`psionic/platform/qwen4-serve.c` (`q4_plan_unified_scaffold_tokens`)<br>`psionic/platform/qwen4-metal.c` (`qwen4_metal_plan_scaffold_tokens`) | Post-hoc streaming parser for `<think>` + XML `<tool_call>` + JSON-Schema coercion; **deterministic jump-forward** of fixed `<tool_call>` / `<exec_call>` boilerplate (`accept_rate == 1.0`, `0` draft FLOPs). | **Zero logit masking** if PQ4A hallucinates an invalid tool name, missing required parameter, or broken JSON argument value. Already has the jump-forward injection hook! |
| **PQ4A `0.014 µs` AST N-Gram Drafter & `<exec_call>` Truncation** | `psionic/lib/qwen4/ngram-ast-draft.coax` (`b525f62c`)<br>`packages/agent/src/providers/qwen4WorkspaceContext.ts` (`20143079a2`) | `#authority` 3-tier (`n=3..5`) open-addressed rolling-hash suffix drafter (`<= 2 MiB` host, `0 VRAM`) over session + workspace AST snippets (`prediction <= 64 KiB`, `spec_context_snippets <= 48 KiB`, `<= 6` git-tracked files, strict `--zdr` wipe) + lossless `</exec_call>` truncation (`q4_spec_exec_truncate`). | Delivers massive coding speedups (`760–1,128 tok/s` on Inkling Blackwell ZDR edits; `350+ tok/s` target on PQ4A M5 Max), and already establishes the **request-scoped workspace context channel** needed for Type/Symbol-Constrained Coax decoding! |
| **PQ4A `DFlash2 B=8` + Hybrid Prefix Clamping + GPU Philox** | `psionic/lib/qwen4/dflash.coax` (`7b6b62b2`)<br>`psionic/platform/qwen4-cuda.c` (`q4_spec_reject_s1/s2`)<br>`psionic/platform/qwen4-metal.c` | `#authority q4_dflash_plan_ngram_hybrid` clamps `1..B-2` deterministic/N-gram prefix tokens (`point-mass q=1.0`) into `df_in[1..m]` while `DFlash2 B=8` predicts `m+1..B-1` in parallel; GPU-resident `Philox-4x32-10` Gumbel-Max rejection eliminates `8 MB` `(K+1) × 248,320` host logit downloads; `40,960`-row `dvocab` fits in GPU L2 / M5 Max `96 MB` SLC. | **Architectural jackpot:** Grammar jump-forward spans plug straight into `q4_dflash_plan_ngram_hybrid` as clamped prefix tokens (`df_in[1..m]`), turning constrained decoding into a speculative accelerator. |
| **OACI IR7 Verifiable Inference** | `psionic/lib/mesh/pylon-audit.coax` (`7b6b62b2`, `ffb3c86b`) | `#authority` hardware tolerance profiles (`SM90_FP8_E4M3`, `SM120_NVFP4`, `SPEC_MTP_DFLASH2`) verifying top-128 logit commitments and speculative witness integrity. | Must commit **pre-mask top-128 logits** (plus `#authority` grammar state hash) so constrained decoding never breaks decentralized Pylon auditability. |
| **RSI-as-a-Service & Coding Harness on PQ4A** | `apps/web/src/server/RsiLlmPrincipalEngine.ts` (`d91e430321`)<br>`apps/web/src/server/BehavioralSurgeryMarketplaceService.ts` (`06be372cd2`)<br>`docs/research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md`<br>`docs/research/2026-11-13-compiler-aware-runs.md` | Runs PQ4A as P1 Explorer, P2 Proposer (L-A/L-B), and P3 Canary Judge in autonomous self-improvement shifts; forges `L11–L24` PQ4A LoRAs; previously tested read-only `coax query` compiler tools in Microcoder/RLM. | `2026-12-01` harness architecture explicitly names **Role 5: Grammar-Constrained Decode** as a missing Layer-2 control. `2026-11-13` runs showed read-only compiler queries alone still left edit/syntax failures on the table. |

---

## 3. State of the Art in Constrained Decoding (2024–2026)

Modern constrained decoding has evolved through **three capability tiers**, each with sharply different latency, accuracy, and engineering tradeoffs:

### 3.1 Taxonomy of Constraint Strength

| Level | Formalism | Representative Systems | What It Guarantees | Typical CPU Overhead / Token | Key Blind Spot |
| --- | --- | --- | --- | --- | --- |
| **Level 0: Regular (FSM/DFA)** | Regex / finite-state automaton | Outlines, Psionic Ch 53 `NxGrammar` (`<= 4,096` states) | Flat structured formats, enums, fixed-depth JSON | `< 5 µs` (O(1) table lookup) | Cannot express recursive nesting (arbitrary JSON objects, parenthesized expressions, nested `{}` code blocks). |
| **Level 1: Syntactic (CFG/PDA)** | Context-Free Grammar / Pushdown Automaton / Earley / LALR | **XGrammar** (Dong et al.), **LLGuidance** (Microsoft), **SynCode** (Ugare et al.), Psionic `inkling/json-schema.coax` | **100% parseable** JSON Schema, XML tool calls, or programming-language syntax (e.g. `coax/grammar.ebnf`) | `10–50 µs` (with precompiled context-independent masks & trie cache) | Still allows undefined identifiers, wrong struct fields, type mismatches, non-exhaustive `switch`, and wrong argument counts (**60–80% of real compiler errors** in statically typed languages). |
| **Level 2: Semantic / Type-Constrained** | Prefix PDA + incremental symbol table & type environment | **Type-Constrained Code Generation** (Mündler et al., PLDI 2025), IterGen, Veklet-style compiler coupling | **100% parseable + well-scoped + type-valid** identifier, field, enum, and call-site completions | `50–500 µs` (fast when scoped to symbol/field/enum sites; `1–10+ ms` if running full generic unification per token) | Cannot guarantee algorithmic correctness, termination, memory/borrow safety invariants beyond local types, or passing `#test`/`#forall`/`#authority` mutation checks. |

### 3.2 Breakthroughs That Make Level 1 & Level 2 Fast on Production GPUs

1. **Vocabulary Partitioning (XGrammar):**  
   For any grammar state (top of PDA stack), roughly **99%** of a `248,320`-token vocabulary is **context-independent**—validity depends *only* on the current grammar rule and can be precomputed into a static bitmask at grammar-compile time. Only the tiny ~1% **context-dependent** subset (tokens that cross rule boundaries, e.g. `}` followed by `,` or `;`) is checked dynamically against the PDA stack. Combined with an adaptive stack-state bitmask cache, per-step mask construction drops below `40 µs` on CPU—**fully hidden behind a `2–6 ms` GPU forward pass**.
2. **Jump-Forward / Fast-Forward Decoding (SGLang, LLGuidance):**  
   Whenever the automaton enters a deterministic state where only one continuation byte sequence is legal (e.g. `"\n<function=edit_file>\n<parameter=path>"`, `":= struct {\n"`, or `"case Q4Status."`), the engine skips autoregressive decode steps, injects the forced tokens directly, and prefills/verifies them in one pass.
3. **BPE Subword Trie Alignment (SynCode, XGrammar, Psionic `next-token-trie.coax`):**  
   Qwen4's `248,320`-token byte-BPE vocabulary heavily merges whitespace, delimiters, and keywords (`":= "`, `") -> "`, `"\n    return "`, `".{"`, `"..<"`). Any mask engine that matches lexer terminals at token boundaries fails catastrophically on BPE models. Masks **must** walk the byte-level tokenizer trie through the lexer/parser automaton (exactly the trie pattern Psionic already proved in `psionic/lib/next-token-trie.coax`).
4. **Optimistic Speculation + Grammar Pre-Filtering:**  
   Inkling's `js_sample_constrained` already uses an optimistic fast path (test unconstrained argmax first before scanning the vocabulary). Extended to **speculative decoding (`DFlash2 B=8` / `MTP` / `AST N-gram`)**, the host validates the `K` drafted tokens against the automaton in `< 5 µs` *before* GPU verification, clamping illegal draft suffixes or prepending zero-entropy jump-forward tokens into `df_in[1..m]`.

### 3.3 Five Real Failure Modes & Engineering Caveats

Any honest design for Psionic must confront five well-documented failure modes:

1. **Reasoning Degradation (*Let Me Speak Freely*, Tam et al., 2024):**  
   Forcing strict grammar constraints onto reasoning tokens measurably hurts math and coding accuracy because the model cannot use scratchpad prose to plan.  
   - **Rule for Psionic:** **Never constrain `<think>...</think>`.** Follow Inkling's two-channel contract: keep reasoning 100% unconstrained and activate constraints strictly on explicit mode transitions (`<tool_call>`, `response_format`, or ```` ```coax ```` / file-edit payloads).
2. **Distribution Distortion & Greedy Traps (*Grammar-Aligned Decoding*, Park et al., NeurIPS 2024):**  
   Locally masking logits computes $P_{\text{local}}(t_i \mid t_{<i}, t_i \in \text{Valid})$, which is **not** equal to the true global conditional distribution $P(t \mid t \in L)$. If the model starts an expression whose only grammar-valid continuation is awkward or dead-ended, local masking forces a low-probability recovery.  
   - **Rule for Psionic:** Keep code grammars idiomatic (allow normal formatting/comments/whitespace), avoid over-constraining open-ended expressions where multiple valid AST shapes exist, and treat constrained decoding as an **opt-in mode** (never silently distorting base completions or RL/post-training logprobs unless explicitly requested).
3. **Host-Device Synchronization Killer (`8 MB` Logit Transfers):**  
   PQ4A's vocabulary is `248,320` (`993 KB` per FP32 logit row; `7.95 MB` for `DFlash2 B=8`). In `7b6b62b2` (`RC-05`), Psionic eliminated that `8 MB` download via GPU-resident `Philox-4x32-10` Gumbel-Max rejection (`q4_spec_reject_s1/s2`), returning only `8` bytes (`accepted_count`, `bonus_token`).  
   - **Rule for Psionic:** **Never download logits to CPU to mask them.** Compute a compact **`31.04 KB` bitmask (`248,320 / 32 = 7,760` `u32` words)** on CPU overlapped with GPU layer execution, DMA it asynchronously to GPU/unified memory (`32×` smaller than downloading 1 logit row; `256×` smaller than `B=8` logits), and apply it inside a fused device kernel (`if (!bit) logit = -INF`).
4. **Interaction with PQ4A's `40,960`-Row `dvocab` Subset Head:**  
   Both `qwen4-metal.c` (`~80 MB` `Q8S4` in M5 Max `96 MB` SLC) and `qwen4-cuda.c` (L2-pinned `dvocab_head`) project `40,960` priority tokens first and fall back to the full `248,320` `w_output` head when needed. Under a tight semantic mask (e.g., an uncommon workspace identifier or Coax struct name not in `dvocab`), all `40,960` `dvocab` tokens may be masked out!  
   - **Rule for Psionic:** Maintain a `40,960`-bit (`5.12 KB`) shadow mask indexed by `dvocab` slot; if `popcount(dvocab_mask) == 0` (or if the semantic symbol table injects an identifier whose token ID is outside `dvocab`), bypass `dvocab` directly to the full `248,320` head for that step.
5. **Interaction with `OACI IR7` Top-128 Logit Commitments:**  
   In decentralized Pylon serving (`psionic/lib/mesh/pylon-audit.coax`), verifiers re-execute selected positions and compare raw top-128 logits against the prover's commitment. Applying a grammar mask *before* recording IR7 commitments would make masked positions look like forged weights unless the verifier also reconstructs the exact grammar state.  
   - **Rule for Psionic:** Always capture IR7 top-128 commitments **before** `apply_vocab_mask`, and include the `#authority` grammar state digest (`grammar_id`, `state_hash`) in the request receipt.

---

## 4. Why Coax Is an Unusually Strong Target for Semantic Constrained Decoding

The user's intuition—*"if it goes into code mode for a particular syntax like Coax, maybe it can only predict things that it knows are correct"*—is **uniquely well matched to Coax's language design**. Most general-purpose languages are miserable targets for semantic constrained decoding: C++ has undecidable preprocessor/template parsing; Rust has complex lifetime/trait resolution; Python has indentation-sensitive layouts; TypeScript has structural typing and massive union-type inference overhead.

**Coax (`vendor/coax/coax/`) removes almost every one of those obstacles by design:**

| Coax Property (Verified in `grammar.ebnf`, `src/*.cpp`) | Why It Makes Prefix Constrained Decoding Fast & High-Yield |
| --- | --- |
| **Compact, explicit `13.5 KB` EBNF (`grammar.ebnf`)** | Zero preprocessor macros, zero layout/indentation ambiguity, explicit semicolons and braces, unambiguous declaration forms (`name :: (...) -> Type { ... }`, `name :: struct { ... }`, `name :: enum u8 { ... }`). Compiles cleanly to a compact PDA. |
| **Lexical disambiguation built in** | Float literals forbid trailing dot (`"1."` is illegal so `0..<n` ranges never collide with floats); `const` is contextual strictly after `[]`; unary minus is a distinct token. Tiny deterministic lexer DFA. |
| **No variable shadowing & single namespace per module** | Once an identifier is bound in scope, it can be masked out of new `:=` binding positions immediately, preventing `E0105`/shadowing errors at token time. |
| **Explicit struct literals (`StructName.{ field = expr }`)** | As soon as `StructName.{` is emitted, the set of valid next identifiers is the **exact finite set of unset fields of `StructName`**, and after each field name `" = "` (or unit-sum separator) is deterministically jump-forwarded! |
| **Exhaustive `switch` with no `default`/wildcard/fallthrough** | Inside `switch expr { ... }` on an `enum` or `union`, each `case` can only name an **unvisited variant/member** (`case Q4Status.ok`), and `}` is masked out until **100% of variants are covered**—guaranteeing exhaustiveness by construction! |
| **Explicit `#effects(...)` / `#pure` & `#authority` annotations** | Capability names inside `#effects(...)` come from a tiny fixed enum; `#authority` rules and directives (`#load`, `#test`, `#forall`, `#assert`, `#export_c`, `#inline`) form a closed finite vocabulary. |
| **Warm SHA-256-cached `coax query` symbol index (`src/query.cpp`)** | `coax.query-index.v2` already indexes every top-level declaration and resolved reference across the `#load` graph (`QueryDecl`, `QueryRef`), verified by source SHA-256 with **zero front-end re-parse on cache hit**. When PQ4A emits `alias.`, the valid continuation set is already sitting in memory! |
| **Exact error classes PQ4A actually hits in Coax** | Because Coax is a young, private/niche language compared to Python/TS in Qwen4's pretraining corpus, **PQ4A makes far more Coax syntax/dialect mistakes** (writing Rust `fn`/`let mut`, Go `:=` in struct fields, C `for (int i=0;...)`, wrong `cast(T)` syntax, hallucinated `@coax/*` helper names) than it does in Python. Constrained decoding has **maximum leverage precisely on low-resource / custom languages like Coax**! |

### What Semantic Constrained Decoding *Cannot* Do for Coax (Realistic Boundary)

To avoid over-engineering and latency blowups, **do not** attempt to run full `coax/src/verify.cpp` (`148 KB` borrow/lifetime verifier), `$T` generic unification, or `#run` compile-time execution inside the per-token sampling loop:

- **Inside the token loop (`< 50 µs` budget):** Syntax (`grammar.ebnf`), lexical rules, `#effects` capability vocabulary, qualified module exports (`alias.Name` from `QueryIndex`), struct literal fields (`Type.{ field =`), exhaustive `switch` variants, and known-receiver field access (`x.field`).
- **Outside the token loop (post-block / tool boundary):** Full `coax check`, `coax test`, `#forall`, and `coax mutate` remain the ground-truth compiler verifier. Constrained decoding's job is to drive **first-shot `coax check` syntax & symbol errors toward zero**, saving 2–5 full inference turns per task.

---

## 5. Proposed 4-Tier Architecture for Psionic (`PQ4A` + `Inkling` + `Coax`)

```mermaid
flowchart LR
    T["Unconstrained Reasoning\n<think> ... </think>"] --> R["Mode Trigger Router\n(<tool_call>, response_format, ```coax)"]
    R -->|"Prose / Think"| U["Standard Unconstrained\nDFlash2 / MTP / T=1 Decode"]
    R -->|"Constrained Mode Active"| A["#authority Grammar + Semantic PDA\n(Host CPU, Overlapped w/ GPU Layer Pass)"]
    WS["Request Workspace Context\n(spec_context_snippets + coax QueryIndex, --zdr)"] -.-> A
    A -->|"Zero-Entropy Span\n(K_forced >= 1)"| JF["q4_dflash_plan_ngram_hybrid\nClamp df_in[1..m] (q = 1.0)"]
    A -->|"31.04 KB Bitmask\n[7,760]u32 + 5.12 KB dvocab"| DMA["Async Pinned DMA\n(CPU -> GPU/Metal L2/SLC)"]
    JF --> DF["DFlash2 B=8 / MTP Verify\n(Prefix-Filtered Drafts)"]
    DMA --> MK["Fused Device Kernel (<15 us)\nq4_apply_vocab_mask_f32 / Metal 4"]
    DF --> MK
    MK -->|"Pre-Mask Top-128\n-> OACI IR7 Witness"| REJ["GPU Philox-4x32-10\nq4_spec_reject_s1/s2 (8 B Return)"]
    REJ -->|"Committed Tokens"| A
```

### Tier 1 (Immediate, Highest ROI — 1–2 Weeks): Unified GPU/Metal Bitmask Engine for PQ4A JSON Schema & Strict `<tool_call>`

**Goal:** Give PQ4A (`qwen4-serve.c`, `qwen4-cuda.c`, `qwen4-metal.c`) zero-regression, zero-host-download constrained decoding for OpenAI `response_format: json_schema`, strict XML `<tool_call>` schemas, and `RsiLlmPrincipalEngine` structured JSON verdicts.

1. **Unified `#authority` Bitmask Engine (`psionic/lib/grammar/bitmask-engine.coax`):**
   - Combine the byte-trie traversal of `psionic/lib/next-token-trie.coax` with the pushdown JSON Schema automaton of `psionic/lib/inkling/json-schema.coax` (upgraded to `JS_MAX_NODES = 256`, `JS_MAX_DEPTH = 32`, supporting Qwen4's XML `<tool_call>\n<function=NAME>\n<parameter=KEY>VAL</parameter>\n</function>\n</tool_call>` wrapper as a first-class grammar!).
   - Adopt XGrammar's **context-independent / context-dependent split** over Qwen4's `248,320` BPE vocabulary: precompute static `[7,760]u32` (`31.04 KB`) bitmasks for common JSON/XML lexical states at server startup or schema-compile time, and resolve stack-dependent boundary tokens via a bounded LRU cache.
   - Expose **generalized zero-entropy jump-forward**: whenever the automaton has a single deterministic byte sequence (`|next_bytes| == 1` across `>= 1` BPE tokens), emit `forced_tokens[0..m]` directly into `q4_plan_unified_scaffold_tokens` → `q4_dflash_plan_ngram_hybrid`.
2. **Fused Device Mask Kernel (`psionic/lib/qwen4/kernels-cuda.coax`, `kernels.coax`):**
   - Add `q4_apply_vocab_mask_f32` (CUDA `sm_89`/`sm_90a`/`sm_120a`) and `q4k_apply_vocab_mask` (Metal 4): applies the `31.04 KB` `[7,760]u32` bitmask across `B = 1..8` logit rows in-place (`logit = bit ? logit : -INFINITY`) directly before `q4_spec_reject_s1/s2` or argmax.
   - Add `5.12 KB` `dvocab` shadow mask check: if `popcount(dvocab_mask) == 0`, seamlessly fall back to the `248,320`-row `w_output` head.
   - Preserve `OACI IR7`: record pre-mask top-128 logits before running `q4_apply_vocab_mask_f32`.
3. **API Wiring (`psionic/platform/qwen4-serve.c`):**
   - Wire OpenAI `response_format: { type: "json_schema" | "json_object" }` and `tools[*].function.strict = true`.
   - Enforce Inkling's two-channel rule: **never mask during `Q4P_PHASE_THINK`** (`<think>...</think>`).
   - Expose Prometheus counters: `psionic_grammar_mask_us`, `psionic_grammar_jump_forward_tokens_total`, `psionic_grammar_dvocab_fallback_total`.

### Tier 2 (Short-Term — 2–4 Weeks): Coax Syntactic "Code Mode" (`grammar.ebnf` CFG)

**Goal:** Enable `"code mode"` for Coax so PQ4A produces **100% syntactically valid Coax** inside ```` ```coax ```` blocks, `write_file`/`edit_file` tool arguments targeting `*.coax`, or explicit `response_format: { type: "grammar", grammar: "coax-v1" }`.

1. **Coax Grammar Compiler (`psionic/lib/grammar/coax-cfg.coax`):**
   - Compile `vendor/coax/coax/grammar.ebnf` into an `#authority` incremental prefix recognizer (Earley or LALR(1)/LL(*) PDA + deterministic Coax lexer DFA).
   - Precompute context-independent `[7,760]u32` masks for all Coax non-terminals and lexer states once at `psionic-qwen4-serve` boot (cached in a tiny `< 4 MB` immutable table shared across all concurrent slots).
   - Support **partial-file / edit-hunk entry points** (`start_symbol = file | declaration | statement_list | expression`) so `edit_file` patches that replace a single Coax procedure or `#test` block are constrained just as cleanly as whole-file writes!
2. **Speculative Draft Pre-Filtering (`DFlash2 B=8` + `AST N-gram`):**
   - Before launching GPU `T=1..8` verify on a `DFlash2` or `AST N-gram` draft `d_1..d_K`, walk the Coax PDA over `d_1..d_K` on CPU (`< 5 µs`).
   - Truncate the draft strictly before the first grammar-illegal token `j` (so GPU verify never burns compute verifying guaranteed-rejected suffix tokens), and clamp any unique grammar continuation via `q4_dflash_plan_ngram_hybrid`.
3. **Mode-Trigger Integration:**
   - Unconstrained prose + `<think>` → detects opening ```` ```coax\n ```` or `<tool_call>` targeting a `.coax` path → activates Coax PDA until closing ```` ``` ```` or `</parameter>` → returns to unconstrained decoding.

### Tier 3 (Medium-Term — 4–8 Weeks): Type- & Symbol-Constrained Coax Decoding (`coax query` + Prefix Checker)

**Goal:** Eliminate the **60–80% of compile errors that survive syntax-only CFGs** (undefined identifiers, hallucinated struct fields, non-exhaustive `switch` blocks, wrong module exports, invalid `#effects`) while staying under a `50 µs` CPU mask budget.

1. **Request-Scoped Symbol Snapshot (Reusing `--zdr` Workspace Channel):**
   - Extend `packages/agent/src/providers/qwen4WorkspaceContext.ts` (which already ships `prediction` and `spec_context_snippets` to Psionic with strict `--zdr` wipe) with an optional `coax_symbol_env` payload extracted in `< 5 ms` from `coax query`'s warm SHA-256-cached `QueryIndex` (`coax/src/query.cpp`):
     - Imported module aliases → exported proc/struct/enum/const names (`alias.Name`)
     - Struct definitions → ordered field names & types
     - Enum & union definitions → exact member/variant names
     - In-scope procedure signatures (parameter count & named types)
2. **Dynamic Semantic Intersections at the 4 Highest-Yield AST Sites:**
   - **Site 1 — Qualified module lookup (`alias.`):** Intersect the CFG's `identifier` token mask with the exact trie of `exports[alias]`.
   - **Site 2 — Struct literals (`TypeName.{`):** Track already-assigned fields on the PDA frame; constrain field identifiers to `fields[TypeName] \ assigned`, and jump-forward ` = ` for non-unit fields.
   - **Site 3 — Exhaustive `switch` (`switch x { case ... }`):** Track covered variants on the PDA frame; constrain `case` targets to `variants[type(x)] \ covered`, and mask out `}` until `covered == variants[type(x)]`.
   - **Site 4 — Lexical scope & `#effects(...)`:** Track local bindings declared in the current procedure/block (banning re-declaration/shadowing) and restrict `#effects(...)` arguments to the closed capability set.
3. **Hard Latency Circuit-Breaker:**
   - If any dynamic semantic intersection exceeds a strict budget (e.g., `150 µs` wall time or complex generic `$T` receiver whose type cannot be resolved from the local symbol table), **fail gracefully back to Tier 2 (pure Coax CFG)** for that token rather than stalling the GPU decode pipeline.

### Tier 4 (Research Frontier — Autonomous RSI & PQ4A Surgical LoRA Flywheel)

Once Tiers 1–3 are running in `psionic`, they unlock a **compounding training-time flywheel** with OpenAgents' newly shipped RSI-as-a-Service stack (`RsiLlmPrincipalEngine` + durable PQ4A `L11–L24` LoRA factory in `06be372cd2`):

1. **Constrained-Rollout Distillation into PQ4A LoRA Cartridges:**  
   Run PQ4A with Tier 2+3 Coax constrained decoding inside `RsiLlmPrincipalEngine` shifts to harvest **100% syntax- and symbol-valid, `coax test` + `coax mutate`-passing Coax trajectories**, then fine-tune a specialized `L11–L24` Coax surgical LoRA on those traces. Result: even *unconstrained* PQ4A internalizes Coax idioms, driving `DFlash2 B=8` acceptance rates sharply higher while keeping base weights bit-exact on `26/40` outer layers.
2. **Grammar-Masked `DFlash2` Drafting:**  
   Apply the same `[7,760]u32` (or `5.12 KB` `dvocab`) bitmask inside `DFlash2`'s parallel draft head for slot `m+1` (immediately following any clamped prefix), preventing the drafter from proposing tokens the target verifier is guaranteed to reject.

---

## 6. Non-Goals & Anti-Patterns to Avoid

1. **Do NOT invent a new Veklet-style assembly language for LLMs.** OpenAgents already owns and evolves **Coax**, which lowers deterministically to C, Metal, CUDA, SPIR-V, and TPU StableHLO with built-in `#test`, `#forall`, `#authority`, and mutation testing. Coupling Psionic's decoder to Coax captures the entire compiler-guided upside on our real production codebase.
2. **Do NOT constrain `<think>` reasoning tokens.** Constraining chain-of-thought degrades problem solving; keep reasoning free-form and activate constraints strictly at structured output or code-block boundaries.
3. **Do NOT download full `248,320`-vocab logits to CPU.** Always push the `31.04 KB` bitmask down to the GPU/Metal kernel and keep `q4_spec_reject_s1/s2` device-resident.
4. **Do NOT replace `coax check` / `coax test` / `coax mutate`.** Constrained decoding prevents malformed syntax and hallucinated symbols; it does not prove semantic correctness, algorithmic optimality, or zero surviving mutants.
5. **Do NOT leak workspace symbols across tenants.** Any `coax_symbol_env` passed for Tier 3 must honor the exact same request-scoped lifetime and `psionic_secure_zero` `--zdr` wipe policy already enforced on `prediction` and `spec_context_snippets`.

---

## 7. Verification & Benchmarking Plan

Every tier must pass real end-to-end hardware verification on **Apple M5 Max (Metal 4)**, **NVIDIA H100 CC (`sm_90a`)**, and **RTX PRO 6000 Blackwell (`sm_120a`)** before promotion:

| Tier | Required `#authority` & Unit Gates | End-to-End Performance & Quality Gates (PQ4A `Qwen4-35B-A3B`) |
| --- | --- | --- |
| **Tier 1 (JSON Schema + `<tool_call>`)** | `coax test` + `coax mutate --changed` (`0` surviving mutants) on `psionic/lib/grammar/bitmask-engine.coax`; bit-exact parity vs `next-token-trie.coax` and `inkling/json-schema.coax`; `OACI IR7` pre-mask top-128 parity test. | `<= 40 µs` CPU mask build (overlapped); `<= 15 µs` GPU/Metal bitmask kernel; `<= 3%` worst-case `T=1` decode overhead; **net `>= 1.05×` wall-clock speedup** on strict JSON/XML tool turns via jump-forward; **`100%` schema pass rate** (`0` parse failures across `500` tool-call & `RsiLlmPrincipalEngine` JSON prompts). |
| **Tier 2 (Coax CFG Code Mode)** | `0` surviving mutants on `psionic/lib/grammar/coax-cfg.coax`; differential corpus test proving 100% of `psionic/lib/**/*.coax` and `runtime/**/*.coax` files are accepted by the Coax PDA (`0` false rejections of valid Coax!). | **`100%` parseable Coax** on a 50-task Coax benchmark (`psionic/lib/` + `runtime/` tasks); measure `DFlash2 B=8` acceptance delta (target `>= 0%` regression with prefix pre-filtering) and net reduction in total tokens-to-green-`coax test`. |
| **Tier 3 (Coax Type/Symbol Mode)** | `0` surviving mutants on symbol-intersection policy; strict `--zdr` memory-wipe ASan/UBSan test; `< 150 µs` circuit-breaker fallback test. | Head-to-head A/B/C/D ablation on the 50-task Coax suite: **(A)** Unconstrained PQ4A vs **(B)** PQ4A + `coax query` tool vs **(C)** Tier 2 CFG vs **(D)** Tier 3 Type/Symbol. Ship Tier 3 only if **(D)** cuts compile-retry turns and total tokens-to-green-`coax test` by `>= 25%` over **(A)** without hurting pass@1 logic accuracy. |

---

## 8. References & Grounded Codebase Links

### External Research
- **XGrammar:** Yixin Dong et al., *"XGrammar: Flexible and Efficient Structured Generation Engine for Large Language Models"* (MLSys / arXiv 2411.15100).
- **Type-Constrained Code Generation:** Niels Mündler, Jingxuan He, Hao Wang, Koushik Sen, Dawn Song, Martin Vechev, *"Type-Constrained Code Generation with Language Models"* (PLDI 2025).
- **SynCode:** Shubham Ugare et al., *"SynCode: LLM Generation with Grammar Augmentation"* (arXiv 2403.01632).
- **Grammar-Aligned Decoding:** Kanghee Park, Jiayu Wang, Taylor Berg-Kirkpatrick, Nadia Polikarpova, Loris D'Antoni, *"Grammar-Aligned Decoding"* (NeurIPS 2024).
- **LLGuidance:** Microsoft Guidance AI, lazy Earley + lexer DFA constrained decoding with fast-forward tokens.
- **SGLang Jump-Forward:** Lianmin Zheng et al., *"SGLang: Efficient Execution of Structured Language Model Programs"* (NeurIPS 2024).
- **Reasoning Degradation Under Constraints:** Zhi Rui Tam et al., *"Let Me Speak Freely? A Study on the Impact of Format Restrictions on Performance of Large Language Models"* (EMNLP 2024 Industry Track).

### OpenAgents, Psionic & Coax Codebase Anchors
- `OpenAgentsInc/psionic`:
  - `psionic/lib/next-token.coax`, `psionic/lib/next-token-schema.coax`, `psionic/lib/next-token-trie.coax` (`books/psionic/ch053-choosing-the-next-token.md`)
  - `psionic/lib/inkling/json-schema.coax` & `psionic/platform/inkling-serve.c` (`js_sample_constrained`, `ink_plan_scaffold_skip`)
  - `psionic/lib/qwen4/tool-parse.coax`, `psionic/lib/qwen4/ngram-ast-draft.coax` (`b525f62c`), `psionic/lib/qwen4/dflash.coax` (`7b6b62b2`)
  - `psionic/platform/qwen4-serve.c`, `psionic/platform/qwen4-cuda.c`, `psionic/platform/qwen4-metal.c`
  - `psionic/lib/mesh/pylon-audit.coax` (`IR7` top-128 & `pylon_ir7_verify_spec_witness`)
- `OpenAgentsInc/openagents`:
  - `packages/agent/src/providers/qwen4WorkspaceContext.ts` (`20143079a2`)
  - `apps/web/src/server/RsiLlmPrincipalEngine.ts` (`d91e430321`), `apps/web/src/server/BehavioralSurgeryMarketplaceService.ts` (`06be372cd2`)
  - `docs/research/2026-11-13-compiler-aware-runs.md`
  - `docs/research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md`
- `OpenAgentsInc/coax` (`vendor/coax/coax/`):
  - `grammar.ebnf`, `src/lex.cpp`, `src/parse.cpp`, `src/check.cpp`, `src/query.cpp`, `src/serve.cpp`
