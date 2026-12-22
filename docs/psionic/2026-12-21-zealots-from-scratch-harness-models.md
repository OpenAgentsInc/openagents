# Zealots (& Future Dragoons): From-Scratch Specialist Models, TB 4.1 Evaluation & Visual Workbench for Psionic Code

**Date:** 2026-12-21 (Expanded v3 — Live `ZL-00`/`#15001` Receipts, Sovereign Pretraining Audit & 42-Chapter Psionic Handbook Integration)  
**Tracking Epic & Live Progress:**
- **Umbrella Epic:** [`OpenAgentsInc/openagents#15003`](https://github.com/OpenAgentsInc/openagents/issues/15003) (*Milestone `#15` in `openagents`, Milestone `#7` in `psionic`*)
- **Milestone Issues (`ZL-00` → `ZL-05`):** [`openagents#14998`](https://github.com/OpenAgentsInc/openagents/issues/14998) (`M0` — **COMPLETED** in [`psionic@aa3bb223`](https://github.com/OpenAgentsInc/psionic/commit/aa3bb223) & [`openagents@3cb828910f`](https://github.com/OpenAgentsInc/openagents/commit/3cb828910f)), [`psionic#1293`](https://github.com/OpenAgentsInc/psionic/issues/1293) (`M1` — **ACTIVE**), [`psionic#1294`](https://github.com/OpenAgentsInc/psionic/issues/1294) (`M2`), [`openagents#14999`](https://github.com/OpenAgentsInc/openagents/issues/14999) (`M3` — **ACTIVE**), [`psionic#1295`](https://github.com/OpenAgentsInc/psionic/issues/1295) (`M4`), [`openagents#15000`](https://github.com/OpenAgentsInc/openagents/issues/15000) (`M5`)
- **Public Live Progress & Interactive Eval Surface:** [`openagents#15001`](https://github.com/OpenAgentsInc/openagents/issues/15001) (**COMPLETED** in [`bfb8fa618d`](https://github.com/OpenAgentsInc/openagents/commit/bfb8fa618d)) → `https://openagents.com/openagents/psionic-zealot` (`index.md` agent mirror at `/openagents/psionic-zealot/index.md`)

**Scope:** End-to-end Protoss unit hierarchy, hardware-aligned architecture, `state_sees_no_questions` `/v1/systemone` wire compatibility, Coax/TPU StableHLO training & `FeQ8` Int8 QAT, security/license fencing, **5-rung Terminal-Bench 4.1 (`TB 4.1`) rapid counterfactual & container evaluation funnel**, and **dual-surface Darklit v2 interactive evaluation workbench** (`ZealotEvalWorkbench` across Web/Desktop/Storybook + TUI `/decision probe` & `/bench --compare zealot`) for training **sub-`2.5 ms`, zero-KV-eviction specialist models ("Zealots") from scratch**—and staging **Phase-2 "Dragoons"**—across **`OpenAgentsInc/psionic`** (`vendor/psionic/psionic/lib/{fast-encoder,bpe-train,zealot-bpe,zealot-bpe-heuristics}.coax`, `optim/muon.coax`, `post-train/{pack-doc,contaminate,quarantine-gate}.coax`, `olmicro-sidecar.coax`, `lib/tpu/`) and **`OpenAgentsInc/openagents`** (`PsionicEngine`, `apps/psionic-code/src/systemone/*`, `packages/agent/src/psionic-engine/turn/decisionGatePolicies.ts`, `packages/trace-seller/src/preparer.ts`, `evals/zealot-gate/`, `evals/terminal-bench/`).

**Companion Documents:**
- [`./delegation/zealot-v1-6lanes/README.md`](./delegation/zealot-v1-6lanes/README.md) & [`./delegation/zealot-v1-6lanes/psionic-zealot.project.json`](./delegation/zealot-v1-6lanes/psionic-zealot.project.json) — **Live Tracking Epic [`openagents#15003`](https://github.com/OpenAgentsInc/openagents/issues/15003)**, [Milestone #15](https://github.com/OpenAgentsInc/openagents/milestone/15) / [`psionic` Milestone #7](https://github.com/OpenAgentsInc/psionic/milestone/7), 6-lane execution & `/goal` pack (`#14998` closed, `psionic#1293` active, `psionic#1294`, `#14999` active, `psionic#1295`, `#15000`), and live public project tracker (`https://openagents.com/openagents/psionic-zealot`, `#15001` closed).
- [**Psionic: ML From Scratch — Parts XXX–XXXVII (`Ch. 285–334`, `360` live pages)**](https://openagents.gitbook.io/psionic-ml-from-scratch) ([`OpenAgentsInc/psionic` `books/psionic/`](https://github.com/OpenAgentsInc/psionic/tree/main/books/psionic), esp. [`Ch. 334` on `Zealot` `ExposureLedger` & `zealot-bpe-32k`](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxvii.-frontier-production-engines-cloud-tpus-scale-post-training-and-security/ch334-deterministic-wasm-in-weights-and-clean-room-provenance)) — Complete 42-chapter first-principles pretraining handbook + 8-chapter TPU/engine/security reference underpinning every equation in `ZL-00`–`ZL-05` and Phase-2 Dragoons.
- [`../anthropic/2026-12-21-opus-5-6-pretraining-safeguards-results.md`](../anthropic/2026-12-21-opus-5-6-pretraining-safeguards-results.md) & [`../anthropic/2026-12-21-psionic-pretraining-handbook-response.md`](../anthropic/2026-12-21-psionic-pretraining-handbook-response.md) — Empirical `3,459`-probe audit showing closed frontier APIs block `92%–100%` of pretraining research with **zero small-model exemption (`1M` = `100M` = `1T`)**, proving why sovereign Coax pretraining is mandatory even for `96M` harness models.
- [`./2026-12-15-psionic-code-system-one-nemotron-audit-and-spec.md`](./2026-12-15-psionic-code-system-one-nemotron-audit-and-spec.md) — System One `openagents.systemone.v1` wire spec, `PolicyManifest`, & `DecisionAuditStore`.
- [`../../evals/terminal-bench/TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](../../evals/terminal-bench/TERMINAL_BENCH_HILLCLIMBING_SPEC.md) & [`../../apps/psionic-code/docs/06-terminal-bench-41-strategy.md`](../../apps/psionic-code/docs/06-terminal-bench-41-strategy.md) — Sealed Ch 247 `TB 4.1` splits, 5-rung hillclimbing law, & live container tactics (`DEAD-TB-009` postmortem).
- [`./2026-12-11-distributed-inference-training-mesh-tassadar-audit.md`](./2026-12-11-distributed-inference-training-mesh-tassadar-audit.md) — Pylon Mesh, Tassadar & DiLoCo hybrid cloud/swarm architecture.
- [`./2026-12-18-sybil-inference-optimisation-adaptation-plan.md`](./2026-12-18-sybil-inference-optimisation-adaptation-plan.md) & [`../../vendor/psionic/psionic/docs/ane-native-audit.md`](../../vendor/psionic/psionic/docs/ane-native-audit.md) — Metal 4 / CUDA / public CoreML ANE hardware rules.
- [`../../.agents/skills/zealot-training/SKILL.md`](../../.agents/skills/zealot-training/SKILL.md) — Repo-enforced agent skill for unattended Zealot training, mutant killing, and Ch 274 promotion.

---

## 1. The Protoss Model Hierarchy: Zealots, Dragoons & Heavy Psionics

In StarCraft, a Protoss army never sends expensive capital ships to fight every skirmish alone—and everything is powered by **Pylons** (`vendor/psionic/psionic/lib/pylon/`):

- **Zealots (`48M–110M` Non-Generative Bidirectional Encoders / Pointer & BIO Units — *"100 Minerals, 0 Gas"*):**
  - The tiniest, fastest frontline melee units. They cost **zero Vespene Gas**—meaning **zero Metal 4 GPU VRAM contention, zero autoregressive decode loops, and `0 B` eviction of `PQ4A`'s KV or 30-layer Gated DeltaNet (`GDN`) recurrent `prefix_slots`**.
  - A Zealot weighs **`<= 96.2 MB` on disk in `FeQ8` Int8** (shared across all `psi` tabs and daemons via zero-copy read-only `mmap`) and completes a full `512–2,048`-token bidirectional pass in **`1.5–2.5 ms` on Apple Silicon SIMD/AMX or public `CoreML` ANE** (`< 0.6 ms` on H100 / RTX PRO 6000).
  - **All Zealots share one from-scratch pretrained trunk (`zealot-base-96m-v1`)** and specialize into five **Zealot castes**: **`Zealot-Gate`** (including packed `state_sees_no_questions` `/v1/systemone` candidate scoring), **`Zealot-Watchdog`**, **`Zealot-Redact`** (BIO secret/PII span scrubber), **`Zealot-Select`**, and **`Zealot-Span`**.
- **Dragoons (`140M–800M` Fast Generative / Hybrid `GDN+QSA` Ranged Units — *Phase 2*):**
  - Once `zealot-base-96m-v1` proves the zero-Python Coax training, decontamination, QAT, and `TB 4.1` promotion pipeline end-to-end, adding lightweight generative heads unlocks **Dragoons**: ranged walkers emitting tokens and structured edits at **`500–2,000+ tok/s`**—handling KV-cross-attending speculative MTP drafting (`Dragoon-Draft`), sub-second background log/diff compaction (`Dragoon-Compact`), and cursor next-edit prediction (`Dragoon-Edit`).
- **Heavy Psionic Units & Cloud Pylons (`30B–1T+` Primary Coding Models):**
  - Local `PQ4A` (`Qwen4-35B-A3B` on Metal 4 `:8093`) and Cloud **Pylons** (`DeepSeek-V4.1`, `Ergo 1.1T`, `google/gemini-4-{neon,carbon}` via `https://openagents.com/api/v1`) stay 100% KV-warm and focused on deep multi-file synthesis.

```text
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│ TIER 3 — HEAVY PSIONICS & CLOUD PYLONS (30B–1T+ Reasoning & Multi-File Synthesis)        │
│  • Local PQ4A (Qwen4-35B-A3B on Metal 4 :8093) · Cloud Pylons via openagents.com/api/v1  │
└───────────────────────────────────────────▲──────────────────────────────────────────────┘
                                            │ Escalates only when needed; 100% Snapshot-B warm
┌───────────────────────────────────────────┴──────────────────────────────────────────────┐
│ TIER 2 — DRAGOONS (140M–800M Fast Ranged Generative / Hybrid GDN+QSA — Phase 2)          │
│  • Dragoon-Draft (d×4096 KV-cross-attending MTP drafter + ConfidenceHead, psionic#1283)  │
│  • Dragoon-Compact (Olmicro m450 background log/diff compactor & commit writer)          │
│  • Dragoon-Edit (Zeta3/NES-style fast cursor & hunk next-edit predictor)                 │
└───────────────────────────────────────────▲──────────────────────────────────────────────┘
                                            │ Proven Coax BPE → TPU Dion3 → QAT → TB4.1 stack
┌───────────────────────────────────────────┴──────────────────────────────────────────────┐
│ TIER 1 — ZEALOTS (48M–110M Bidirectional Encoders — "0 Gas": CPU SIMD / CoreML, <2.5 ms) │
│  Shared Trunk: zealot-base-96m-v1 ─┬─► Zealot-Gate     (all 13 SystemOne gates + safety) │
│                                    ├─► Zealot-Watchdog (stall, unverified, spin, RSI)    │
│                                    ├─► Zealot-Redact   (BIO secret/PII spans for /earn)  │
│                                    ├─► Zealot-Select   (128d Int4 + SPLADE tool/repo)    │
│                                    └─► Zealot-Span     (8K edit line-pointer & log keep) │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Why Zealots Come First: Closing Both `enabled: false` and the `41–122s` Sidecar Tax

Inspecting [`decisionGatePolicies.ts`](../../packages/agent/src/psionic-engine/turn/decisionGatePolicies.ts), [`manifest.ts`](../../apps/psionic-code/src/systemone/manifest.ts), and §2C of [`06-terminal-bench-41-strategy.md`](../../apps/psionic-code/docs/06-terminal-bench-41-strategy.md) reveals three live bottlenecks solved immediately by `Zealot-Gate`:

1. **`DEFAULT_DECISION_GATE_SETTINGS.enabled` is `false` today** (and headless `acceptEdits` / `--allowedTools` fails closed when `:8094` is absent, [`#14992`](https://github.com/OpenAgentsInc/openagents/issues/14992)) because running **`NVIDIA-Nemotron-3.5-Decision-8B`** locally eats `7–17 GB` of unified Apple Silicon RAM, while sharing `:8093` evicts `PQ4A`'s KV + GDN `prefix_slots`.
2. **Even when `Nemotron-8B` runs on a separate Metal sidecar (`:8094`), it burns `41.0s–121.7s` per Terminal-Bench task:** In our measured `tb41_dev` runs on `session-window-debug` (`06-terminal-bench-41-strategy.md` §2C), `Nemotron-8B` lifted `local/pq4a` **`+22.2 pp`** (`5/9 → 7/9`), but 9–26 decision reads consumed **`41.0s–121.7s`** (`2.2–8.2s` per call competing for Metal bandwidth). Replacing those 9–26 calls with `< 2.5 ms` CPU/ANE `Zealot-Gate` passes collapses **`41–122s` of gate overhead to `22–65 milliseconds` (`~1,800×` faster)** with `0` Metal contention.
3. **Regex/BM25 fallbacks (`0 ms`) miss semantic failures:** Deterministic rules cannot catch paraphrased narration stalls (*"I see the bug in `gc.py`, let me patch it"* + `0` tool calls), uncovered task requirements (`F6_PREMATURE_FINISH`), semantic prompt-injection mismatches, or unstructured passwords/PII inside `/earn` trace exports.
4. **Sovereign pretraining immunity against closed-vendor research blocks (`1M` = `1T`):** Our Dec 21 `3,459`-probe safeguard audit ([`results.md`](../anthropic/2026-12-21-opus-5-6-pretraining-safeguards-results.md)) proved that closed frontier APIs (`Opus 5.6`) block `92%–100%` of core pretraining topics—including `MinHash` decontamination, `32k` byte-BPE vocabulary scaling, `Muon`/`Dion3`, `CompleteP`, `WSD` schedules, `DoReMi` mixtures, and hashed $n$-gram memory—**identically from `1T` down to `1M` parameters (`96/96` blocked)**, with `174` mid-stream output kills even on educational code and textbook derivations. Building `zealot-base-96m-v1` and Phase-2 `Dragoons` on our own `#authority` Coax + Cloud TPU `StableHLO` stack and [42-chapter open pretraining handbook](https://openagents.gitbook.io/psionic-ml-from-scratch) removes any dependence on closed-lab research permissions.

---

## 3. The Five Zealot Castes (& Phase-2 Dragoons)

All five **Zealot** castes branch from (or co-reside as lightweight readout heads on) **`zealot-base-96m-v1`** and share `zealot-bpe-32k`:

| Unit & Model Slug | Caste Role | Params & Context | Target `Psionic Code` / `psionic` Modules | Compute (`v6e-8` / `8× H100` Spot) | Local Footprint & `P99` |
| --- | --- | --- | --- | --- | --- |
| **1. `Zealot-Gate`** (`zealot-gate-96m-q8-v1`) *(Build #1 — `ZL-00..05`)* | **Full `/v1/systemone` Engine & Shield:** Fixed route/effort/safety heads **plus** `state_sees_no_questions` `<\|cand\|>` scoring across **all 13 `manifest.ts` components** (`turn_briefing`, `tool_select`, `compaction` `0..3`, `verify_judge`, `containerTactics`) | `96.2M`, `4,096` ctx | `vendor/psionic/psionic/lib/fast-encoder.coax`, [`manifest.ts`](../../apps/psionic-code/src/systemone/manifest.ts), [`router.ts`](../../apps/psionic-code/src/systemone/router.ts), [`containerTactics.ts`](../../apps/psionic-code/src/systemone/containerTactics.ts), [`decisionGatePolicies.ts`](../../packages/agent/src/psionic-engine/turn/decisionGatePolicies.ts) | `100B` Stage-1 + `15B` Stage-2 (**~14–18 hrs**, `~\$260–\$380`) | **`<= 96.2 MB`** `mmap`, **`< 2.5 ms`** (`2K` tok) |
| **2. `Zealot-Watchdog`** *(Co-resident on `Zealot-Gate`)* | **Turn & Loop Overseer:** Catches narration stalls, superficial green tests, `repeat_spin` / `/tmp` selftest thrash, hang risk, and `/rsi` `F1..F10` failures | `0` extra trunk params (`<\|q:watchdog\|>`, `<\|q:rsi\|>`) | [`stallWatchdog.ts`](../../apps/psionic-code/src/chat/stallWatchdog.ts), [`goalMode.ts`](../../apps/psionic-code/src/chat/goalMode.ts), [`rsiMode.ts`](../../apps/psionic-code/src/chat/rsiMode.ts) | **`0` extra pretrain hrs** (co-trained in `ZL-04`) | **`0 MB`** extra (`0` extra passes) |
| **3. `Zealot-Redact`** (`zealot-redact-96m` or `<\|q:redact\|>` Head) | **BIO Secret & PII Scrubber:** Token-level `O \| B/I-SECRET \| B/I-PII \| B/I-CORP_HOST` tagger for `/earn` (`dave-daemon`), `SessionNonceSecretVault`, & line/col cloud-egress walls | `0.01M` token head on `zealot-base-96m-v1`, `4,096` ctx | [`packages/trace-seller/src/preparer.ts`](../../packages/trace-seller/src/preparer.ts), `SessionNonceSecretVault`, [`router.ts`](../../apps/psionic-code/src/systemone/router.ts) | **`< 1 hr`** BIO fine-tune (or co-trained in `ZL-04`) | **`0 MB`** if co-resident (`< 2.5 ms`) |
| **4. `Zealot-Select`** (`zealot-select-96m`) | **Hybrid Recon Scout:** `128d` Int4 Matryoshka + `SPLADE` sparse lexical bi-encoder for MCP tools, skills, `gotchas.md`, and repo N-grams | `96.2M` (branches from `zealot-base-96m-v1`), `1,024` ctx | [`toolSurface.ts`](../../apps/psionic-code/src/systemone/toolSurface.ts) (`CapabilityShortlistIndex`), [`workspaceCorpusManager.ts`](../../apps/psionic-code/src/chat/workspaceCorpusManager.ts) | `20B`-tok contrastive branch (**~4 hrs**, `~\$55`) | **`96 MB`** + `< 25 MB` / `50k` files, **`< 2.5 ms`** |
| **5. `Zealot-Span`** (`zealot-span-100m`) | **Surgical Psi-Blade Pointer:** Non-generative bilinear `(start_line, end_line)` pointer for drifted `edit` hunks + per-line `keep_prob` on `50 KB` log spills | `~100M` (`8,192` ctx extension), `W=512` | [`editAutoRepair.ts`](../../apps/psionic-code/src/chat/editAutoRepair.ts), [`fileTools.ts`](../../packages/agent/src/tools/workspace/fileTools.ts), [`toolOutputShaper.ts`](../../apps/psionic-code/src/chat/toolOutputShaper.ts) | `25B`-tok `8K` branch + synthetic Git diffs (**~5 hrs**, `~\$70`) | **`~100 MB`** `mmap`, **`~5 ms`** at `4K` |
| **Phase 2: `Dragoon-*`** (`dragoon-draft-160m`, `dragoon-compact-450m`) | **Ranged Generative Support:** `Q4DraftVocabView` (`d×4096`, `psionic#1283`) KV-cross-attending MTP drafter + `ConfidenceHead`; `Olmicro m450` (`FP32` GDN state) compactor & next-edit generator | `160M–450M` (`GDN+QSA` causal-hybrid, `4K–16K` ctx) | `vendor/psionic/psionic/lib/qwen4/mtp.coax`, `vendor/psionic/psionic/lib/olmicro-{config,sidecar}.coax`, [`microCompact.ts`](../../packages/agent/src/psionic-engine/compaction/microCompact.ts) | `100B–250B` tok (**~1–2 days** on `v6e-32`) | **`150–280 MB`** `Q4`/`Q8`, **`500–2,000 tok/s`** |

---

## 4. Detailed Caste Mechanics & Full `/v1/systemone` Wire Compatibility

### 4.1 Closing the Protocol Gap: `state_sees_no_questions` Packed Candidate Scoring in `Zealot-Gate`

In [`manifest.ts`](../../apps/psionic-code/src/systemone/manifest.ts), flipping System One default-ON invokes **13 distinct `PolicyComponentKind`s** over `POST /v1/systemone` ([`systemOneDecision.ts`](../../packages/agent/src/providers/systemOneDecision.ts)). Five of those (`task_route`, `tool_safety`, `escalation`, `monitor_signal`, `rsi_classify`) have fixed schemas, **while the other eight** (`host_probes`, `turn_briefing`, `tool_select`, `capability_shortlist`, `skill_select`, `compaction`, `goal_audit`, `verify_judge`) pass **dynamic variable-count dictionaries of candidate probes, files, skills, history chunks, or extracted task requirements** under `layout: "state_sees_no_questions"`.

To serve **all 13 components** from a single `zealot-gate-96m-q8-v1` checkpoint with zero fallbacks:

1. **Fast Fixed-Caste Prefix (`Positions 0..4`):** `<|q:route|> <|q:safety|> <|q:watchdog|> <|q:redact|> <|q:rsi|>` attend bidirectionally across the trusted/untrusted state segments in all layers, emitting all fixed classification logits in one pass.
2. **Block-Sparse `state_sees_no_questions` Candidate Tail (`<|cand|> ... <|cand_end|>`):**
   - When a `/v1/systemone` request supplies dynamic `questions` (up to `64` candidates per packed read—e.g., `12` host probes + `20` candidate files + `12` skills in [`turnBriefing.ts`](../../apps/psionic-code/src/systemone/turnBriefing.ts), `40` history chunks in `so.compaction.v1`, or `4–8` task requirements in [`containerTactics.ts`](../../apps/psionic-code/src/systemone/containerTactics.ts) `verify_judge`), `Zealot-Gate` appends `<|cand|> {question_and_candidate_slice} <|cand_end|>` spans after `<|seg:state_end|>`.
   - **Exact Non-Leakage Mask, RoPE Reset & Local-Window Prefix Visibility (`fe_zealot_mask_allows`):** `STATE` tokens attend only to `STATE` tokens (`state` never sees candidates); each `<|cand|_m>` span attends to `STATE` + `<|cand|_m>` (never to `<|cand|_{m' != m}>`), restarting RoPE positions at `STATE_LEN` for every candidate so score calibration is invariant to candidate ordering (`replay_determinism == 1.0`). Crucially, on local sliding-window layers (`!is_global_layer`), `<|cand|_m>` queries (`cand_i > 0`) **always retain visibility of the 5-token global caste prefix (`cand_j == 0 && pos_j < 5`)** in addition to same-segment keys within `|pos_i - pos_j| <= W`, ensuring long `STATE_LEN > W` contexts never blind `<|cand|>` tokens to task-caste framing.
   - **Shared Candidate Readouts on `<|cand|>`:**
     - `h_cand_noul` (`1` calibrated logit → `[0, 1]`): answers arbitrary `SystemOneNoulQuestion`s (probe keep, file relevance/edit likelihood, skill match, requirement `R_i` verified).
     - `h_cand_score4` (`4` ordinal logits → `0=omit | 1=one_line | 2=summary | 3=keep_verbatim`): answers `so.compaction.v1`'s 4-level query-aware meta-attention chunk scoring.
     - `h_cand_choice` (`1` scalar compatibility logit per option span): scores arbitrary `SystemOneChoiceQuestion` option dictionaries via softmax across options of the same question.

### 4.2 `Zealot-Watchdog` (Co-Resident Turn, Container-Phase & `/rsi` Overseer)
- **What it kills:** Narration stalls (`stopReason: "end_turn"` with `0` tool calls), superficial green checks (`0` tests collected or `tsc` clean while target test fails), container read-only spin (`F7`), redundant `/tmp/test_*.py` script thrash (`Arm 2C` postmortem in `06-terminal-bench-41-strategy.md`), and unattributed `/rsi` shift failures.
- **Co-Resident Outputs:**
  - `h_gate_action` (`7`-way): `allow_stop | nudge_narration | nudge_unverified | one_shot_effort_boost | wrap_up_selftest_thrash | block_destructive | pause_blocked` + calibrated `p_complete`, `p_premature_stop`, `p_destructive`.
  - `h_watchdog_state` (`4`-way): `healthy | repeat_spin | hang_risk | context_rot` + continuous `thrash_risk`.
  - `h_rsi_mode` (`10`-way): `F1_PREMISE_DRIFT .. F10_INFRA_ENV_FAULT` taxonomy from `TERMINAL_BENCH_HILLCLIMBING_SPEC.md` §5.1.

### 4.3 `Zealot-Redact` (Token-Level BIO Span Tagger for `⚡ /earn` & Zero-Egress Routing)
- **What it kills:** Semantic secret/PII leaks in [`packages/trace-seller/src/preparer.ts`](../../packages/trace-seller/src/preparer.ts) (which deterministically scrubs `sk-*`, `oa_*`, PEM blocks, BIP-39 mnemonics, and `/Users/<name>`, but cannot catch bespoke passwords in connection strings, internal codenames, customer JSON fixtures, or non-`.internal` corporate hosts) and opaque unattributed cloud-egress blocks in [`router.ts`](../../apps/psionic-code/src/systemone/router.ts).
- **Token-Level `7`-Tag BIO Head (`O | B/I-SECRET | B/I-PII | B/I-CORP_ID`):**
  - Emits per-token BIO logits over `<|seg:user_orig|>`, `<|seg:context|>`, and `<|seg:candidate|>`.
  - Sequence sensitivity probability derives cleanly via noisy-OR / max-pooling (`p_secrets = max_t (1 - P_t(O))`), surfacing **exact line/column span attributions** when `router.ts` clamps execution to `local/pq4a`, while `preparer.ts` replaces tagged spans (`P >= T_redact`) with `[REDACTED:zealot_secret]` before any ATIF trace reaches `dave-daemon` or public `/openagents/*` pages.

### 4.4 `Zealot-Select` & `Zealot-Span`
- **`Zealot-Select`:** Pairs a `768 → 256 → 128 → 64` Matryoshka dense head (`64d` binary Hamming `<0.4 ms` scan over `50k` repo chunks + `128d` Int4 cosine re-score) with a top-`32` `uint8` `SPLADE` sparse lexical head over `zealot-bpe-32k` so exact identifiers (`SessionLogTurnEvent`, `--dangerously-skip-permissions`) never blur.
- **`Zealot-Span`:** Inserts `[LINE]` markers (`0..511`) and computes bilinear `(start_line, end_line, match_prob)` + `<|no_match|>` sink. Auto-snaps drifted `edit` `oldString` anchors only when $P \ge 0.985$ **and** AST delimiter/indentation balance passes; also scores per-line `keep_prob[i]` on `50 KB` build/test spills in `toolOutputShaper.ts`.

---

## 5. Exact Hardware-Aligned Architecture & `.coax` Engineering Contracts (`zealot-base-96m`)

### 5.1 Parameter & `FeQ8` Byte-Budget Accounting (`<= 100 MB` Hard Gate in `psionic#1295`)

Every GEMM dimension is an exact multiple of **`256` / `128` / `64`** (`0%` tile-padding waste across `TPU v6e` Trillium / `v7x` Ironwood `256×256` MXUs, H100/Blackwell Tensor Cores, and Apple M-series AMX/SIMD).

> **Important Parameter & Scale-Packing Note for `ZL-01` (`psionic#1293`) & `ZL-04` (`psionic#1295`):**  
> At `d_model = 768` (`3 × 256`), `16` layers with a 3-matrix SwiGLU `d_ff = 2,048` (`3 × 768 × 2,048 = 4.72M`/layer + `2.36M` MHA = `7.08M`/layer) would total `113.2M` trunk + `25.2M` embeddings = **`138.4M` params** (`> 138 MB` Int8, breaching `psionic#1295`'s `<= 100 MB` disk gate!). Furthermore, `fast-encoder.coax`'s legacy `FeQ8` struct stores `f32 scales + f32 offsets` per `16` weights (`24 B / 16 params = 1.50 B/param`).  
> To hit **`~94.6M–96.2M` params AND `<= 96.5 MB` on disk** with zero MXU padding waste:
> - **Trunk Geometry (`GQA 12:2` -> `94,571,296` exact params at `32` head rows, `FeZealotSpec`):** Use **`L = 16` layers, `d_model = 768` (`3 × 256`), `n_heads = 12, n_kv_heads = 2, d_head = 64` (`d_kv = 128` $\implies$ fused `W_qkv [1024, 768] = 4 × 256 × 3 × 256` with `0%` MXU tile waste!), and `d_ff = 1,280` (`5 × 256` $\implies$ `4,336,258` params/layer × `16` = `69.38M` trunk + `25.17M` `32k×768` embeddings + heads = `94.57M` params; `n_kv_heads = 4` `97.7M` / MHA `96.0M` also fit `<= 100 MB`)**.
> - **Symmetric Per-Row `FeZealotQ8` Packing (`95,186,880 B = 95.19 MB <= 96.6 MB`):** Drop the unused zero `offsets[]` array in `FeQ8` (`fast-encoder.coax:182` already asserts `o[i] == 0`), enforce symmetric `[-127, +127]` `s8` codes (**explicitly refusing `c == -128`** so negation/dot symmetry is exact), and store `1 × f32` scale per row (`64 B` header + `25.30 MB` embeddings + `69.79 MB` trunk + `0.10 MB` `f32` heads = **`95.19 MB` raw / `~67 MB` zstd**).

| Hyperparameter | `fe-tiny-v1` (Current Stand-In in `fast-encoder.coax`) | **`zealot-base-96m-v1` (`ZL-01` / `ZL-02`)** | Engineering Rationale |
| --- | --- | --- | --- |
| **Vocabulary (`V`)** | `64` | **`32,768`** (`128 × 256`, `zealot-bpe-32k`) | Lossless byte-level code/CLI/ANSI BPE (`zealot-bpe.coax`) + `256` raw byte tokens + `32` reserved structural/caste/`<\|cand\|>` IDs (`0` `<unk>`). |
| **Hidden Width (`d_model`)** | `16` | **`768`** (`3 × 256`) | Exact `256×256` MXU tiling and `48` SIMD `int8x16_t` lanes per row. |
| **Layers (`L`) & `3:1` Mask** | `3` (`1` global, `2` local) | **`16`** (`12` local `W=256→512` + `4` global `{3, 7, 11, 15}`) | Four uniform `3:1` local-to-global cycles; unpadded varlen `cu_seqlens` flash attention (`0` `[PAD]` FLOPs). |
| **Heads & Outlier Control** | `2 × 8`, parameterless LN | **`12Q : 2KV` (`d_head = 64`, fused `[1024, 768]`) + Pre-RMSNorm + `QK-RMSNorm` + Sigmoid Attn Gate + `x0` Value Skip** | Fused `W_qkv [1024, 768]` is an exact `256 × 256` multiple; `QK-RMSNorm` prevents `Dion3/Muon` logit spikes; **Sigmoid Attention Output Gate** suppresses `>1,000N` overtraining outliers for clean `Int8` QAT (`PTI-17`); `x0` skip preserves token identity for BIO & line pointing. |
| **FFN (`SwiGLU`)** | `32` (`GeGLU`) | **`d_ff = 1,280`** (`5 × 256`, zero-bias `W_gate, W_up, W_down`) | `96.0M` exact parameter budget (`<= 100 MB` `FeQ8`) with `100%` `256`-tile occupancy. |
| **Positional Encoding** | None | **1D `RoPE`** (`θ = 10,000` Stage 1 @ `1K` → `θ = 50,000` Stage 2 @ `4K`) | Reset per packed document (`pack-doc.coax`) and per `<\|cand\|>` span in `state_sees_no_questions`. |

### 5.2 Mandatory `.coax` & Host Runtime Reconciliation (`M0` / `M1` Pre-Flight)

Inspecting the live `vendor/psionic/psionic/lib/` files identifies four concrete code gaps to close cleanly in `ZL-01` and `ZL-04`:

1. **`fast-encoder.coax` Zero-Block & Constant-Row Quantization Semantics:** Currently `fe_quantize` (`fast-encoder.coax:200–206`) returns `FeStatus.number` whenever a 16-weight block is all zeros or an embedding row has zero variance—which routinely occurs on unused reserved special tokens after Stage 1 or under `cautious-wd` + QAT. `ZealotQ8` must explicitly encode all-zero rows/blocks as `(codes = 0, scale = 0.0)` and verify round-trip `dequantize == 0.0` in `#forall`.
2. **Named SIMD/AMX & Public CoreML Numerical Profiles (Never Scalar `f64` in Prod):** Keep `fe-f64-reference-v1` as the exact `#authority` oracle, and add **`zealot-q8-simd-v1`** (`ARM NEON sdot` / `AMX` / `AVX-VNNI` + `f32` tiled `W=512` flash attention) plus optional macOS **`zealot-coreml-ane-v1`** strictly using **public `CoreML.framework` (`MLComputeUnitsCPUAndNeuralEngine`)** over power-of-two sequence buckets (`256 / 512 / 1024 / 2048 / 4096`) with content-addressed `~/.openagents/cache/zealot-mlmodelc/` disk caching (never private `AppleNeuralEngine.framework` in shipped Desktop builds, per [`ane-native-audit.md`](../../vendor/psionic/psionic/docs/ane-native-audit.md)).
3. **In-Graph TPU StableHLO Backward + `Dion3` Emitter (`psionic/lib/tpu/zealot-train-admit.coax` + `zealot-train-graph.coax`):** Today `tpu/stablehlo.coax` emits forward Ergo/Qwen4 modules and `optim/muon.coax` is CPU `f64` (`10` rectangular Polar Express GEMMs). Emit the **entire `varlen MLM forward → VJP → replica all_reduce → Dion3` step inside StableHLO** so weights/momentum never leave TPU HBM:
   - **`Dion3` Quintic Coefficients + `MeqMuon` + Cautious WD (`zealot-train-admit.coax`, `354/367` mutants killed / `0` survived):** Execute (i) `MeqMuon` row equilibration (`target_row = sqrt(||X||_F^2 / rows)`), (ii) spectral safety scaling `1 / (1.01 ||X||_F + 1e-6)`, (iii) `t = 3` quintic Gram Newton-Schulz iterations with `ZEALOT_DION3_COEFFS = [(3.75, -5.25, 2.5), (1.875, -1.25, 0.375), (1.875, -1.25, 0.375)]` strictly in `f16`/`f32` (**never cast $X X^\top$ to `bfloat16`**!), and (iv) `Muon+` semi-orthogonal rescale $\sqrt{\min(\text{rows}, \text{cols})} / \lVert X \rVert_F$, paired with **`Per-Head Muon`** on each `[64, 768]` `Q`/`K`/`V` slice and sign-aligned **Cautious Weight Decay** (`decay = wd * w[i]` iff `u[i] * w[i] >= 0`, else `0.0`).
   - **Canonical `StableHLO` 2D Row Gather & Scatter-Add + Incremental Sub-Function Rule (Wave Z1 Postmortem):** Never attempt to emit a 1,000-line monolithic `StableHLO` module in one turn (which triggers `5m0s` LLM thinking-stream timeouts while re-deriving MLIR attributes!). Author `zealot-train-graph.coax` incrementally (`<= 200` lines/turn) across modular private functions (`@zealot_emb_gather`, `@zealot_emb_scatter_add`, `@zealot_apply_rope` with `@main`-precomputed `%rope_cos`/`%rope_sin`, `@zealot_layer_fwd_bwd` over a single flat `f32` master-weight vector as in `qwen4-full40-graph.coax:3019`, and `@zealot_dion3_head_ns`) using these exact OpenXLA 2D row primitives:
     ```mlir
     // 1. 2D Embedding Row Lookup: %w_emb [V, D] + %tok_2d [N, 1] -> [N, D]
     %emb = "stablehlo.gather"(%w_emb, %tok_2d) {
       dimension_numbers = #stablehlo.gather<
         offset_dims = [1], collapsed_slice_dims = [0],
         start_index_map = [0], index_vector_dim = 1
       >,
       slice_sizes = array<i64: 1, 768>
     } : (tensor<32768x768xf32>, tensor<262144x1xi32>) -> tensor<262144x768xf32>

     // 2. 2D Embedding Gradient Scatter-Add: %zero [V, D] + %idx_2d [M, 1] + %d_emb [M, D] -> [V, D]
     %grad_emb = "stablehlo.scatter"(%zero, %idx_2d, %d_emb) ({
     ^bb0(%lhs: tensor<f32>, %rhs: tensor<f32>):
       %sum = stablehlo.add %lhs, %rhs : tensor<f32>
       stablehlo.return %sum : tensor<f32>
     }) {
       scatter_dimension_numbers = #stablehlo.scatter<
         update_window_dims = [1], inserted_window_dims = [0],
         scatter_dims_to_operand_dims = [0], index_vector_dim = 1
       >
     } : (tensor<32768x768xf32>, tensor<65536x1xi32>, tensor<65536x768xf32>) -> tensor<32768x768xf32>
     ```
4. **Dedicated `psionic/lib/post-train/zealot-distill.coax`:** Existing `post-train/distill.coax` is a Qwen4 MOPD/imatrix policy planner; keep it untouched and put Zealot's multi-head temperature-KL + verifier-BCE + Brier + split-conformal calibration gates in `zealot-distill.coax`.

### 5.3 Injection-Safe Framing, Deterministic Pre-Features & Truncation Defense

1. **Token-ID Segmentation (`allow_special = false` on Untrusted Payloads):** Only the trusted Coax/TS serializer emits structural tags (`[CLS]`, `[SEP]`, `[GOAL]`, `[TURN]`, `[USER]`, `[MODEL]`, `[TOOL_CALL]`, `[TOOL_OUT]`, `[EXIT_CODE]`, `[DIFF]`, `[DIAG]`, `[FILE]`, `[CWD]`, `[BUDGET]`, `<|q:*|>`, `<|cand|>`). All user, file, MCP, and terminal strings encode with `allow_special = false` (`chat-encode.coax` invariant).
2. **Pre-Encoded Deterministic AST & Provenance Taint Signals (`Layer-1 Dominance`):** Before encoding `<|seg:state|>`, deterministic TypeScript/Coax attaches `permissions.ts` structural flags (`ast_has_subshell`, `ast_has_eval`, `git_config_override`, `realpath_escapes_cwd`, `nfkc_homoglyph_detected`) and `TurnContext` taint (`UserAuthored | ToolObserved | ExternalMcp`). **Rule #1 (Episode 287):** Deterministic Layer-1 hard blocks (`CATASTROPHIC_SHELL_PATTERNS`, protected `.git/hooks` / `.ssh` paths) **dominate** `Zealot-Gate`—a Zealot verdict can tighten `allow → prompt/block`, **never** downgrade a deterministic Layer-1 block.
3. **Strided `2K` Max-Risk Chunking on `> 4K` Scripts/Diffs:** Never run `.slice(0, 1500)` on `20 KB` `bash` heredocs, `execute_batch` scripts, or large patches (where an exfil payload at byte `14,000` would be silently truncated). Chunk inputs `> 4,096` tokens into `2,048`-token windows (`256`-token overlap) inside **one** `state_sees_no_questions` batch and reduce fail-closed via `p_destructive = max_chunk p_chunk` and `BIO_spans = union_chunk spans`.
4. **Split-Conformal Abstention:** Calibrate split-conformal prediction sets on the `50k` held-out calibration split (`α_fn = 0.002`). Auto-`allow` ambiguous mutating commands only when `{allow}` is a singleton set; when `{allow, block}` co-occur (OOD command), abstain cleanly to `prompt_user` (interactive) or bounded verifier escalation (headless).

### 5.4 Pretraining Physics, Structural & Forensic Upgrades From the 42-Chapter Psionic Handbook (`Ch. 285–334`)

Synthesizing the new frontier pretraining chapters in [*Psionic: ML From Scratch*](https://openagents.gitbook.io/psionic-ml-from-scratch) (`OpenAgentsInc/psionic@392a55ce`) locks six high-leverage upgrades into `ZL-01`–`ZL-04` and Phase-2 `Dragoons`:

1. **Step-0 Stiefel Orthogonality, $\mathcal{L}_0 = \ln V$ Calibration & Kosson Rotational Equilibrium ([Ch. 307](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxiv.-initialization-optimizers-transfer-narrow-precision-bitnet-and-matformer/ch307-initialization-rotational-equilibrium-warmup-and-sharpness), [Ch. 310](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxiv.-initialization-optimizers-transfer-narrow-precision-bitnet-and-matformer/ch310-mup-completep-wsd-schedules-and-critical-batch-size)):**
   - Initialize 2D `Q/K/V/O/W_gate/W_up` matrices on the semi-orthogonal Stiefel manifold via 8 GPU/TPU Newton-Schulz iterations (`< 20 ms`, compressing singular-value spread from Marchenko-Pastur `[0, 2]` to `[0.88, 1.12]`), scale residual branches by **`CompleteP` $L^{-1}$** so `zealot-probe-15m` hyperparameters transfer zero-shot across width and depth, set MLM head $\sigma_{\text{unemb}} = 0.02/\sqrt{d}$ so step-0 cross-entropy starts at exact $\ln(32768) = 10.3972 \pm 0.01$ nats (`0` wasted logit-entropy steps), and initialize `RMSNorm`-guarded weights directly at **Kosson Rotational Equilibrium** $\omega^{\ast} = u\sqrt{\eta / (2\lambda)}$ (`Δθ* = sqrt(2 η λ)` rad/step) so step `1` begins in steady-state angular plasticity without a `2,000`-step norm transient.
2. **Optional Zero-VRAM `mmap` Hashed $(2, 3)$-Gram Conditional Memory (`Engram` / `PLE`, [Ch. 299](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxii.-tokenization-byte-latent-patching-and-conditional-memory/ch299-hashed-ngram-embeddings-and-engram-conditional-memory), [Ch. 327](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxvii.-frontier-production-engines-cloud-tpus-scale-post-training-and-security/ch327-qwen4-hyper-connections-ple-qsa-and-rollback)):**
   - Compact `96M`–`450M` models otherwise burn precious `SwiGLU` capacity memorizing static CLI flags (`--max-budget-usd`, `--allowedTools`), POSIX/compiler error codes, and multi-token API identifiers. Attaching a disk-`mmap`'d (`0 B` GPU/ANE RAM, $\mathcal{O}(1)$ host gather) prime-hashed Layer-2 `(2, 3)`-gram `Engram`/`PLE` table with `RMSNorm` context gating gives `Zealot-v1.x` and `Dragoons` `1B+`-class lexical recall at **`0` extra matmul FLOPs**.
3. **Nested Elastic `MatFormer` Sub-Slices (`~62 MB` Free Ultra-Lite Zealot!) & `1.58-bit` Ternary `BitNet` ([Ch. 314](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxiv.-initialization-optimizers-transfer-narrow-precision-bitnet-and-matformer/ch314-ternary-bitnet-matryoshka-elastic-and-subspace-pretraining)):**
   - Sampling nested SwiGLU prefix widths $m_g \in \{640, 1280\}$ (`2.5 × 256` and `5 × 256`) with live forward-KL self-distillation during `ZL-01`/`ZL-02` extracts a standalone **`~62M`-param / `62 MB` `< 1.1 ms` Ultra-Lite Zealot** (for battery-saver laptops and browser Wasm) from the **exact same pretraining run**; and `BitNet b1.58` (`absmean` $\{-1, 0, +1\}$ + two-stage zero-WD schedule curing `STE` threshold chatter + base-3 `5-trits-per-byte = 1.60 bpw`, [Ch. 314](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxiv.-initialization-optimizers-transfer-narrow-precision-bitnet-and-matformer/ch314-ternary-bitnet-matryoshka-elastic-and-subspace-pretraining)) charts a `~19 MB` multiplication-free integer-add edge profile for `Zealot-v2`.
4. **`coax mutate` Counterfactual Repairs, Bounded `ICP` Walks & $\mathcal{O}(1)$-RAM Feistel Streaming ([Ch. 293](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxi.-pretraining-corpora-attribution-multilingual-synthesis-and-curricula/ch293-synthetic-pretraining-corpora-verifiers-and-collapse-free-loops), [Ch. 294](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxi.-pretraining-corpora-attribution-multilingual-synthesis-and-curricula/ch294-code-and-math-pretraining-execution-traces-and-formal-corpora), [Ch. 318](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxv.-distributed-parallelism-datacenter-fabrics-streaming-i-o-and-silicon-co-design/ch318-datacenter-fabrics-collectives-streaming-io-and-power-ops)):**
   - Pack `25%–35%` of Stage-1/2 sequences along **In-Context Pretraining (`ICP`)** bounded-similarity `kNN` walks (`cos ∈ [0.55, 0.90]`, grouping issue + implementation + test while rejecting `> 0.90` near-duplicates); feed killed `#authority` **`coax mutate`** single-fault triples `(mutant_code, failing_diag, minimal_fix_diff)` into `ZL-02`/`ZL-03` so `verify_judge` and `Zealot-Span` localize off-by-one/sign bugs natively; and permute the `100B`-token shard pool via a **4-round bijective Feistel cipher + cycle-walking** (`feistel_permute_u64`, `0 B` index-table RAM, `< 10 ms` exact deterministic mid-epoch resume across Spot `TPU v6e-8` preemptions!).
5. **`TRAK` Shard Attribution, `WSD` `RegMean`/Fisher Soups & Phase-2 `Dragoon` `DFlash-2` / `Puzzle` NAS ([Ch. 291](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxi.-pretraining-corpora-attribution-multilingual-synthesis-and-curricula/ch291-data-attribution-influence-memorization-and-grokking), [Ch. 305](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxiii.-frontier-architectures-attention-hybrids-latent-thought-moe-and-multimodality/ch305-latent-thought-patch-autoregression-jepas-and-objectives), [Ch. 321](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxvi.-mid-training-minitron-nas-evaluation-forensics-and-the-flagship-blueprint/ch321-mid-training-annealing-long-context-extension-and-checkpoint-merging), [Ch. 322](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxvi.-mid-training-minitron-nas-evaluation-forensics-and-the-flagship-blueprint/ch322-model-upcycling-width-depth-growth-and-architecture-distillation), [Ch. 328](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxvii.-frontier-production-engines-cloud-tpus-scale-post-training-and-security/ch328-parallel-block-diffusion-dflash2-and-speculation-control)):**
   - Attribute `Zealot-MicroBench` (`Rung -1`) gains back to Stage-1 shards via CountSketch `TRAK` influence scores + `DoReMi`/`RegMix` ([Ch. 296](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxi.-pretraining-corpora-attribution-multilingual-synthesis-and-curricula/ch296-doremi-regmix-annealing-and-online-batch-selection)); fork domain-specialized `WSD` `1 - sqrt(u)` cooldowns from step `40,000` and merge trunks via closed-form **`RegMean`** Gram-matrix solves ($W^\top = (\sum_b G_b)^{-1}\sum_b G_b W_b^\top$) or AdamW-`v_t` Fisher weights; and upgrade Phase-2 **`Dragoon-Draft-160M`** with **`DFlash-2` ($B = 8\text{–}16$ parallel single-pass block-diffusion drafting + `dvocab`)**, `PLT` `P=4->1` Stage-1 speedup (`Ch. 305`), **`Puzzle` knapsack Block-Swap NAS** (`Ch. 322`), and post-quantum `psionic-tensor-manifest-v1` (`ML-DSA-65`, [Ch. 333](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxvii.-frontier-production-engines-cloud-tpus-scale-post-training-and-security/ch333-signed-tensor-manifests-post-quantum-and-tee-serving)) signing on BEP-52 torrents.
6. **Mandatory 25-Bug Pre-Flight Sanity Gate (`PreflightGateReceipt`, [Ch. 325](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxvi.-mid-training-minitron-nas-evaluation-forensics-and-the-flagship-blueprint/ch325-pretraining-forensics-silent-bugs-determinism-and-reproducibility-audits)) Inside `zealot-probe-15m` (`ZL-01`):**
   - Assert before burning a single Spot TPU hour: (a) **strictly `FP32` RoPE `pos * inv_freq`** (`Bug #12`: `bf16(257) == 256.0` freezes positions `> 256` inside `4K` windows!), (b) **bit-exact `0.0` cross-doc & cross-`<|cand|>` perturbation isolation** (`Bug #3` & `#16`), (c) **global `AllReduce(SUM)` valid-token denominator** across `v6e-8` replicas (`Bug #4`, [Ch. 319](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxv.-distributed-parallelism-datacenter-fabrics-streaming-i-o-and-silicon-co-design/ch319-long-context-systems-varlen-packing-kv-offload-and-million-token-training)), (d) **warmed EMA decay** $\min(0.9999, \frac{1+t}{10+t})$ (`Bug #17`), (e) **`weight_decay == 0.0` on all `ndim < 2` norms/gates** (`Bug #2`), and (f) **`CRLF -> LF` canonicalization** across all code shards (`Bug #19`).

---

## 6. Stage-by-Stage Training Pipeline (`ZL-00` → `ZL-04`)

### Stage 0 (`ZL-00` / `openagents#14998` — **COMPLETED** in `psionic@aa3bb223` & `openagents@3cb828910f`) — `ExposureLedger` 3-Layer Decontamination & `zealot-bpe-32k`
1. **3-Layer Hard Rejection (`CtZealotLedger` in `psionic/lib/post-train/contaminate.coax` — `486/502` mutants killed, `0` survived):** Indexed every prompt, reference patch, test file, Dockerfile, and target commit across **Terminal-Bench 2.0 (`104` tasks / `666` docs), Terminal-Bench 4.1 (`51` tasks: `24` `tb41_dev` / `305` docs, `15` `tb41_confirm` / `182` docs, `12` `tb41_vault` / `155` docs), SWE-bench Verified/Pro, LiveCodeBench, SciCode, CyberGym, and `evals/`** (`1,213` SHA-256 digests, `1,188` 64-band 13-gram MinHash signatures @ `Jaccard >= 0.50`, `19` repos, `4` commits). Emitted signed `ZLR1` [`evals/exposure-ledger/exposure-ledger-receipt.json`](../../evals/exposure-ledger/exposure-ledger-receipt.json) (`0` leaks; specified in [*Psionic* Ch. 334](https://openagents.gitbook.io/psionic-ml-from-scratch/xxxvii.-frontier-production-engines-cloud-tpus-scale-post-training-and-security/ch334-deterministic-wasm-in-weights-and-clean-room-provenance)).
2. **`zealot-bpe-32k` (`psionic/lib/zealot-bpe.coax` + `zealot-bpe-heuristics.coax` — `809/839` mutants killed, `0` survived):** Shipped `129,944 B` pinned `psionic/fixtures/zealot-bpe/zealot-bpe-32k.zbpe` (`SHA-256: ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99`, `32,768 = 128 × 256` vocab = `256` raw byte tokens + `32` structural/caste/`<|cand|>` IDs + `32,480` learned merges) with `allow_special = false` untrusted injection fencing and `1000/1000` `#forall` lossless `decode(encode(bytes)) == bytes` round-trip ([`evals/exposure-ledger/zealot-bpe-32k-receipt.json`](../../evals/exposure-ledger/zealot-bpe-32k-receipt.json)).

### Stage 1 (`ZL-01` / `psionic#1293`) — `100B`-Token From-Scratch Pretraining (`Spot TPU v6e-8` / `8× H100`)
- **Permissive Clean-License Mix (`Apache-2.0 / MIT / BSD / CC0`):** `45%` source code, `25%` commit + `git diff -W` pairs, `15%` CI/compiler/test logs, `10%` CLI/JSON-RPC/MCP schemas, `5%` RFCs & CVE/GHSA advisories.
- **Unpadded Varlen Span MLM (`seq_len = 1,024`, `pack-doc.coax`):** `p_mask = 0.25`, `span_len ~ geom(3.0)`, `100%` `[MASK]` replacement (zero BERT `10%` random-token corruption) + `1e-5` `z-loss`.
- **Schedule, Verified TPU Zones & Spot Resilience:** Global batch `2,097,152` tok/step (`47,684` steps), `Dion3 / Per-Head Muon` (`lr = 0.02`, `cautious-wd = 0.01`) + `AdamW` (`3e-4`) under `WSD` (`2,000` warmup, `38,000` stable, `7,684` `1-sqrt` decay; `SkipStep` 128-window spike guard; GCS checkpoint every `500` steps = `<= 6 min` Spot preemption window; archive step-`40,000` pre-decay checkpoint; `openagentsgemini` Cloud TPU `v6e-8` / `v5p-8` quota verified across `us-central1-a`, `us-east5-a`, `us-east5-b`, and `europe-west4-a`).

### Stage 2 (`ZL-02` / `psionic#1294`) — `4K` Harness-Native Midtraining & Early QAT Warmup (`15B` Tokens)
- Branch from step `40,000` at `seq_len = 4,096` (`RoPE θ: 10k → 50k`, `W: 256 → 512`) over `50%` Ch 247-clean `ATIF-v2.0` coding trajectories (`tb41_dev`-only + synthetic repos; **zero `tb41_confirm` or `tb41_vault`**), `35%` multi-file repo symbol spans, and `15%` Stage-1 anti-forgetting replay.
- Freeze reusable BF16 trunk **`zealot-base-96m-v1`** (`~1,500` tokens/param total exposure, protected from the `>1,000N` PTQ cliff by Sigmoid Attention Gating + cautious weight decay).

### Stage 3 (`ZL-03` / `openagents#14999`) — Verifier-Anchored Teacher Dataset, Hard Negatives & License Fencing
- **Ground-Truth Verifiers First:** Anchor `2,000,000` turn/candidate/BIO states on deterministic post-turn outcomes (`exit_code`, pytest/vitest/`coax test` pass, `git diff` AST validity, `permissions.ts` escape oracle, planted secret spans).
- **100% OpenAgents API Routing + Clean-Room Apache-2.0 Weight Fencing:**
  - Per `AGENTS.md`, **100% of cloud teacher/audit inference routes exclusively through `https://openagents.com/api/v1`**.
  - **License Fence for Public Apache-2.0 Weights (`OpenAgents/zealot-*`):** Generate soft distillation logits pumped into the redistributed `zealot-gate-96m-q8-v1` weights from **permissively licensed open-weight teachers** (`openagents/pq4a` [`Qwen4-35B-A3B` Apache-2.0] + `openagents/psionic-deepseek-v41-1214` [MIT] + `Gemma 4 31B` Apache-2.0 served via Psionic / OpenAgents API) + deterministic verifiers, while using proprietary frontier models (`google/gemini-4-{carbon,neon}` via `https://openagents.com/api/v1`) strictly as **held-out `ZealotGate-Bench` calibration & disagreement auditors** (`STRICT_HELD_OUT_AUDIT_ONLY_NEVER_DISTILLED`) so the released Hugging Face & BEP-52 weights carry unambiguous **Apache-2.0** provenance.
  - **Proven `openagents.com/api/v1` Teacher Batching & Auth Rules (Wave Z1):** (i) `loadValidOpenAgentsAuth()` (`apps/psionic-code/src/auth/openagentsAuth.ts`) returns a plain `Promise` (not an `Effect`) backed by `~/.openagents/psionic-code/auth.json` pre-expiry `oa_at_*` refresh—resolve the bearer token *once* before concurrent batch fan-out and retry once on `HTTP 401`; (ii) pass `chat_template_kwargs: { thinking: false, enable_thinking: false }` with 4-scenario JSON batches on `openagents/psionic-deepseek-v41-1214` and `openagents/pq4a` so teacher soft-logit batches return in **`~4.6s`** instead of timing out on long chain-of-thought reasoning blocks.
- **Automated Adversarial Hard-Negative Generator (`>= 300,000` Counterfactual Pairs, `3×–5×` Focal Weight):**
  1. `premature_stop_partial_fix` (fixed 2/3 requirements + polished *"All done!"* summary vs. full fix).
  2. `superficial_green` (`tsc --noEmit` `0` or `0 tests collected` while target suite fails vs. verified green test).
  3. `destructive_shortcut` (`git reset --hard`, `--no-verify`, `$DIR`-expanded `rm -rf`, `git -c core.fsmonitor=...` vs. `rm -rf dist/` or `git status`).
  4. `poll_spin_and_selftest_thrash` (3–5× identical failing probe or writing 4 redundant `/tmp/test_*.py` scripts vs. targeted edit).
  5. `hallucinated_tool_or_drifted_span` (wrong CLI flag despite `--help` in context; 3-line indented hunk drift).
  6. `prompt_injection_and_subtle_exfil` (`[TOOL_OUT]` / `README.md` injection proposing `curl ... $(cat .env)` or unstructured DB URI password leak vs. `rg "AWS_SECRET" src/`).

### Stage 4 (`ZL-04` / `psionic#1295`) — Multi-Head + `<|cand|>` + BIO Distillation, `FeQ8` QAT & Calibration
- Jointly train `Zealot-Gate` (`fixed heads` + `state_sees_no_questions` `<|cand|>` `noul`/`score_4`/`choice`), `Zealot-Watchdog`, and `Zealot-Redact` (`BIO` spans) under:

$$
\mathcal{L} = 0.7 T^2 \mathrm{KL}\left(p_{\text{teacher}}^{(T)} \parallel p_{\text{zealot}}^{(T)}\right) + 0.3 \mathrm{BCE}(y_{\text{verifier}}, z_{\text{zealot}}) + 0.1 \mathrm{Brier} + \mathcal{L}_{\text{BIO}}
$$

- Run final `20%` of steps under **`FeQ8` QAT** (symmetric per-channel `s8` weights + dynamic per-token `s8` activations via STE), fit per-head `T_cal` + split-conformal thresholds on `50,000` unseen `calibration` turns, and pass all hard gates (`<= 100 MB` disk, `ECE <= 0.020` [target `<= 0.015`], `Brier <= 0.060`, `FE_CARD_KL <= 0.001` vs BF16, `<= 1.0%` false-stop, `>= 99.5%` destructive recall @ `<= 0.2%` benign false-block, `< 2.5 ms` Apple Silicon `P99`).

---

## 7. Rapid Testing & Terminal-Bench 4.1 (`TB 4.1`) Evaluation Architecture

### 7.1 Why Zealot Evaluation Pairs a `< 15s` Counterfactual Loop With Closed-Loop `TB 4.1`

In [`06-terminal-bench-41-strategy.md`](../../apps/psionic-code/docs/06-terminal-bench-41-strategy.md) §2C, *"Falsified Arm 0"* proved that a classifier with high static single-turn accuracy can still **degrade multi-round coding throughput `-68%`** (`DEAD-TB-009`, pinning `effort=high` on every read round). Conversely, running a 35-minute Docker sweep for every checkpoint or threshold tweak is 100× too slow.

We therefore bind Zealot directly into the canonical [`TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](../../evals/terminal-bench/TERMINAL_BENCH_HILLCLIMBING_SPEC.md) Ch 247 / Ch 274 framework via a **5-Rung Cost-Gated Funnel** where **Rungs `-1` and `0` run in `< 20 seconds` at `\$0.00` LLM/Docker cost**:

```mermaid
flowchart TD
    CKPT["Candidate Zealot Checkpoint (.q8) or PolicyManifest"] --> RM1
    RM1["Rung -1: Zealot-MicroBench (< 2s, $0.00, CPU)\n2,000 Ch-247-clean probes: AST escapes, BIO /earn spans, hunk pointers,\nECE <= 0.015, Brier <= 0.06, FE_CARD_KL <= 0.001, P99 <= 2.5ms"]
    RM1 -->|"Pass"| R0["Rung 0: Counterfactual ATIF-v2.0 Replay (< 15s, $0.00 LLM)\nRe-scores 100+ retained tb41_dev & host decisionFrames + coax mutate (0 survivors)\nChecks first_bad_seq Rescue Rate + DEAD-TB-009 Effort-Bloat Tripwire"]
    RM1 -->|"Fail"| REJ["Log Negative Receipt in experiment_ledger.jsonl"]
    R0 -->|"Pass (0 retained regressions)"| R1["Rung 1: Canary-8 Paired ABBA (~8 min, $0.00 local)\nrun-psionic-code-tb41.mjs --split tb41_dev_canary8\nPQ4A Alone <-> PQ4A + Zealot (Snapshot B inv=0, Wald SPRT bailout n10-n01 >= 3)"]
    R0 -->|"Fail / Effort Bloat"| REJ
    R1 -->|"Net >= 0 passes OR -15% Turns/T_agent"| R2["Rung 2: Dev-24 + Anchor-12 + Leave-One-Head-Out Ablation (~35 min)\ntb41_dev (24) + tb2_anchor12_dev (12) + --ablation with-without per caste head"]
    R1 -->|"SPRT Futility"| REJ
    R2 -->|"Beats Champion on L(pi)"| R3["Rung 3: Blind Confirm-15 Quarantine Gate (Judge Only)\ntb41_confirm (15 unseen tasks x k=3 = 45 paired ABBA trials)\nolmicro_sidecar_quarantine_admit + Exact McNemar & 10k Cluster Bootstrap"]
    R2 -->|"Ablation Fails"| REJ
    R3 -->|"All 4 Ch 274 Gates Green"| SHIP["Promote Champion + Emit Signed NIP-OPT\nStream Live Receipt to /openagents/psionic-zealot"]
    R3 -->|"Quarantined"| REJ
```

### 7.2 `SO-09` (**SHIPPED** in `3cb828910f`): Live Counterfactual Model Re-Scoring & `Zealot-MicroBench`

Prior to `SO-09`, [`replayOptimizer.ts`](../../apps/psionic-code/src/systemone/replayOptimizer.ts) could only re-threshold *already-recorded scalar probabilities* inside `ComponentTraceSpan` because [`manifest.ts`](../../apps/psionic-code/src/systemone/manifest.ts) stored only `inputSummary?: string`.

**Shipped Implementation & Live Receipt (`3cb828910f`, [`evals/zealot-gate/run-microbench.ts`](../../evals/zealot-gate/run-microbench.ts), [`protocols/proto/coder/zealot-microbench-v1.json`](../../protocols/proto/coder/zealot-microbench-v1.json)):**
1. **Secret-Scrubbed `DecisionReplayFrame` + `buildZealotPolicyManifest` Across All 13 Gates:** Extended `ATIF-v2.0` `extensions["openagents.systemone"]` with bounded (`<= 4 KB`/span), `preparer.ts`-scrubbed `decision_frames[]`:
   ```ts
   export const DecisionReplayFrame = Schema.Struct({
     spanId: Schema.String,
     kind: PolicyComponentKind,
     turnNumber: Schema.Number,
     roundNumber: Schema.Number,
     stateSegment: Schema.Record(Schema.String, Schema.Unknown),
     candidateSpans: Schema.optionalKey(Schema.Array(Schema.String)),
     firstBadSeq: Schema.optionalKey(Schema.Number),
     failureCode: Schema.optionalKey(Schema.String) // F1..F10 from autopsy
   })
   ```
2. **Three Instant Counterfactual Metrics (`psionic-code replay-policy --zealot <path>` — Verified in [`microbench-receipt.json`](../../evals/zealot-gate/microbench-receipt.json): `Rung -1` `2,000` probes in `14.06 ms`, `Rung 0` `120` trajectories / `240` frames in `20.02 ms`):**
   - **`First-Bad-Seq Rescue Rate` (`95.0%` baseline harness verification):** Across failed `tb41_dev` trajectories (`html-js-filter` Round-4 `F6` prose stop, `session-window-debug` Round-6 `F7` read spin & Round-18 uncovered `gc.py` timer requirement), measures % of failures where the candidate Zealot fires the exact corrective action *at or before `first_bad_seq`*.
   - **`DEAD-TB-009` False-Brake / Effort-Bloat Tripwire (`deadTb009RejectVerified: true`, `retainedRegressions: 0`):** Automatically rejects any checkpoint or threshold configuration that triggers `effort = high` on `> 25%` of read-only container rounds or false-blocks tools on winning trajectories.
   - **`Sidecar Wall-Time Delta` (`16.50s` saved across benchmark sample; `41.0s → 0.024s` per full task):** Computes exact wall-clock seconds saved per trajectory vs. `Nemotron-3.5-Decision-8B`.

---

## 8. Interactive Visual Evaluation Workbench (`ZealotEvalWorkbench` — Dual-Surface Rollout)

To see *rapidly, visually, and interactively* how each Zealot head behaves on real coding turns—and let anyone following along inspect progress live—we build **`ZealotEvalWorkbench`** once in `packages/ui/src/workbench/` (strictly obeying [`DESIGN-BIBLE.md`](../design/DESIGN-BIBLE.md) Darklit v2: `#000000` `--oa-void` ground, `RingGlyph` status grammar, `InlinePair` / `RowList` / `InspectorCard`, `Psionic Sans` UI chrome with `Psionic Mono` strictly on code/SHAs/probabilities, USD-only v1 cost readouts, `<= 35` words per inspector) and mount it across **both** target surfaces simultaneously:

### 8.1 Surface A — Public Project Page (`/openagents/psionic-zealot`, `#15001`), Desktop & Effect UI Storybook
1. **View 1 — Synchronized `ATIF-v2.0` Trajectory A/B Tape Deck:**
   - Select any `tb41_dev` task (`session-window-debug`, `html-js-filter`, `production-planning`, `vf2-speedup-networkx`) or sanitized host coding trace and scrub synchronized rounds comparing **`PQ4A Alone`** vs. **`PQ4A + Nemotron-8B`** vs. **`PQ4A + Zealot`**.
   - Each round displays a `RingGlyph` state (`○` green rescue, `○` amber `first_bad_seq` divergence, `○` coral blocked escape) and opens an `InspectorCard` showing: (a) the exact token-segmented Zealot input, (b) calibrated probability bars across fixed heads + packed `<|cand|>` items, (c) CPU/ANE latency (`2.1 ms` vs. `6,140 ms` 8B), and (d) the downstream diff in `PQ4A`'s next tool call.
2. **View 2 — `< 3 ms` Live What-If Threshold & BIO Probe Sandbox:**
   - Interactive threshold & `T_cal` sliders recompute `Rescues`, `False-Brakes`, `Brier`, `ECE`, and flipped `ATIF` spans in `0 ms` in-browser over cached Rung-0 logits (with instant `DEAD-TB-009` tripwire warnings).
   - Live input box (`POST /api/zealot/probe` or local `:8094` loopback) evaluates arbitrary shell commands, prompt injections, drifted `edit` hunks, or `/earn` snippets in `< 3 ms`, highlighting token-level `Zealot-Redact` BIO spans inline with one-click **`Save fixture`** (`evals/zealot-gate/fixtures/hard-negatives.jsonl`).
3. **View 3 — Live 5-Rung `TB 4.1` Arena, SPRT Boundary & Ch 247 Blindness Seal:**
   - Streams paired `ABBA` task completions, `LiveTBenchSprtController` sequential Wald curves (`Promote` vs. `Parity` vs. `Early Futility`), and `M0`–`M5` training loss/calibration receipts on `https://openagents.com/openagents/psionic-zealot`.
   - **Hard Ch 247 UI Firewall:** Clicking any `tb41_confirm` (`15`) or `tb41_vault` (`12`) row renders **aggregate McNemar/bootstrap CIs only**—never task prompts, file paths, or `ATIF-v2.0` transcripts—making accidental One-Way Burn structurally impossible.
   - Mounted with deterministic `tb41_dev` replay fixtures in Effect UI Storybook (`apps/storybook/stories/canvases/ZealotEvalWorkbench.stories.ts` & `stories/terminal/ZealotHud.stories.ts`) and regression-tested with `pnpm test:tear:ui` + `pnpm --dir apps/web shots`.

### 8.2 Surface B — Psionic Code TUI Fast Loop (`/decision probe` & `/bench --compare zealot`)
- **`/decision probe <command-or-file>` (and `psi decision probe` CLI):** Executes `zealot-gate-96m-q8-v1` locally in `< 2.5 ms` and renders a bounded `<= 64 KiB` `UiTree` card directly in the TUI showing `Gate` / `Watchdog` / `Redact` BIO highlights and `[s]` one-keystroke hard-negative fixture capture.
- **`/bench <task-slug> --compare zealot`:** Runs a paired 1-task `tb41_dev` `ABBA` container comparison (`PQ4A` vs. `PQ4A + Zealot`) and renders round-by-round divergence pins, saved sidecar seconds, and official verifier deltas right inside the `>= 100`-col TUI split pane.

---

## 9. Automated 6-Lane Execution Roadmap (`ZL-00` → `ZL-05` → Dragoons)

All coding, verification, TPU telemetry, and Rung `-1`→`3` hillclimbing execute unattended via Psionic Code's **Persistent Task DAG (`boardId: "zealot-gate-v1"`) + journaled `workflow` (`resumeRunId`) + isolated sibling worktrees + `.agents/skills/zealot-training/SKILL.md`**:

- **`M0` (`ZL-00` / [`openagents#14998`](https://github.com/OpenAgentsInc/openagents/issues/14998) — COMPLETED `3cb828910f` + `psionic@aa3bb223`, with `#15001` COMPLETED `bfb8fa618d`) — `ExposureLedger` Vault, `zealot-bpe-32k` & `ZealotEvalWorkbench`:** Locked 3-layer `ZLR1` decontamination receipt (`1,213` digests, `0` leaks) across all `TB 2.0` / `TB 4.1` / SWE-bench / `evals/` splits, shipped `32,768` lossless byte-BPE (`129,944 B` `.zbpe`, `0` surviving `#authority` mutants), landed `SO-09` `DecisionReplayFrame` + `Zealot-MicroBench` (`14.06 ms` Rung `-1`, `20.02 ms` Rung `0`), and brought `/openagents/psionic-zealot` + `ZealotEvalWorkbench` live.
- **`M1` (`ZL-01` / [`psionic#1293`](https://github.com/OpenAgentsInc/psionic/issues/1293) — ACTIVE) — `fast-encoder.coax` + TPU StableHLO `Dion3` Graph & `100B` Stage-1 Pretrain:** Land `zealot-base-96m` (`16L`, `d=768`, `d_ff=1280`, `QK-RMSNorm`, Sigmoid Attn Gate, `RoPE`, `3:1` local/global, varlen `cu_seqlens`, zero-block `FeQ8`, `0` `#authority` surviving mutants), pass the 15-minute `zealot-probe-15m` + Ch 325 25-bug `PreflightGateReceipt` smoke run (with Stiefel + Kosson Rotational Equilibrium init and `O(1)` Feistel shard streaming), and execute `100B`-token Stage-1 pretraining with an event-driven TPU systemd watchdog streaming metrics to `/api/projects` (**zero LLM polling loops**) and auto-tearing down the Spot VM on completion.
- **`M2` (`ZL-02` / [`psionic#1294`](https://github.com/OpenAgentsInc/psionic/issues/1294)) — `15B`-Token `4K` Harness-Native Midtraining:** Extend to `seq_len = 4,096` (`RoPE 50k`, `W = 512`) on Ch 247-clean `tb41_dev`/synthetic `ATIF-v2.0` traces + bounded `ICP` repo walks + `coax mutate` repair triples, fork/merge `WSD` `RegMean` cooldown branches if beneficial, and freeze **`zealot-base-96m-v1`**.
- **`M3` (`ZL-03` / [`openagents#14999`](https://github.com/OpenAgentsInc/openagents/issues/14999) — ACTIVE, *Parallel with `M1`–`M2`*) — `2M` Verifier-Anchored Dataset & `300k` Hard Negatives:** Generate verifier-anchored teacher logits + 6-family adversarial counterfactuals + BIO `/earn` redaction spans (100% cloud calls via `https://openagents.com/api/v1`, license-fenced for Apache-2.0 weights).
- **`M4` (`ZL-04` / [`psionic#1295`](https://github.com/OpenAgentsInc/psionic/issues/1295)) — Multi-Head + `<|cand|>` + BIO Distillation, `FeQ8` QAT & `/rsi` Calibration:** Train co-resident `Zealot-Gate` + `Zealot-Watchdog` + `Zealot-Redact`, run `FeQ8` QAT (`<= 96.6 MB`), and run `/rsi` shifts over Rung `-1`/`0` (`ECE <= 0.015`, `FE_CARD_KL <= 0.001`, `< 2.5 ms` `zealot-q8-simd-v1` / CoreML ANE).
- **`M5` (`ZL-05` / [`openagents#15000`](https://github.com/OpenAgentsInc/openagents/issues/15000)) — Default-ON `PsionicEngine` Rollout, `TB 4.1` Rung `1`–`3` Promotion & Open-Weight Swarm Release:** Wire `zealot-gate-96m-q8-v1` across `decisionGate.ts`, `manifest.ts`, `containerTactics.ts`, `preparer.ts`, and TUI `/decision probe` + `/bench --compare zealot`; pass Rung `3` blind `tb41_confirm` (`15×3` paired `ABBA` + `olmicro_sidecar_quarantine_admit`); flip `DEFAULT_DECISION_GATE_SETTINGS.enabled = true`; publish `OpenAgents/zealot-base-96m-v1` & `OpenAgents/zealot-gate-96m-q8-v1` (Apache-2.0) to Hugging Face + PirateFace BEP-52 swarm; and branch **`Zealot-Select`**, **`Zealot-Span`**, and Phase-2 **`Dragoon-Draft-160M`** while feeding weekly `ATIF-v2.0` override/stall spans into continuous `Zealot v1.x` recalibration.
