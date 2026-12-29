# 01 — Intelligence & Sovereign Execution: `Zeratul`, System One & `Fenix × Tassadar`

**Core Objective:** Build a vertically co-designed coding agent (**Psionic Agent `Zeratul`**, `/agent zeratul`) that beats standalone frontier cloud agents on **every dimension simultaneously** — Accuracy, Wall-Clock Speed, Published Vendor GA API Cost, and Context Efficiency — both on **Terminal-Bench 4.1** and on **real daily founder engineering (`DayToDay-24`)**.

---

## 1. The Paradigm Flip: Breaking the Tyranny of the KV Cache

Conventional coding agents treat an append-only conversation transcript as their working memory to preserve cloud KV-cache prefix hits. That single design choice causes six compounding pathologies: compaction amnesia, raw file/log bloat, high cloud token burn, inability to scan large repos without expensive LLM sub-calls, silent arithmetic/offset hallucinations, and brittle single-shot edits.

**Zeratul flips the architecture upside down:**

| Dimension | Monolithic Frontier Agent (`Neon` / `Carbon` Direct) | **Psionic Agent `Zeratul` (System-One-First)** |
| :--- | :--- | :--- |
| **Working memory** | Append-only LLM prompt transcript | Deterministic **External Working Memory + `RLM` Environment** (`recall`, AST/compiler intel, typed evidence graph, `ATIF-v2.0` trace) |
| **Per-call context** | Multi-100K raw history + lossy periodic compaction | **Ephemeral, manually crafted `1K–4K` micro-contexts** compiled in `< 5 ms` by System One |
| **Context selection & safety** | Frontier LLM spends reasoning tokens reading junk | **`Zealot-96M`/`350M` + stackable `ZCT1` cartridges** (`~2 ms` Metal 4 single-pass probes; `4,418+/s` packed; `15K–35K lines/s` RLM map/reduce) |
| **Exact math, offsets, diffs, binary** | Frontier LLM guesses in prose | **`Fenix × Tassadar` (`FTE-v1.1`)** — `/dev/tassadar` in-weights & C11 exact VM (`640/640 = 100.0%` bit-exact) over `<1 ms` forkable `cowfs` |
| **Mechanical work (summarize, apply, draft)** | Frontier LLM burns expensive output tokens | **Narrow `Dragoon-300M` specialists** (`DFlash2` drafter, `Compact`, `Apply`, `Think`, `Repair`, `Eval`, `UI-Jarvis`) |
| **Quality amplification** | Single-shot generation | **Best-of-N (`K=4/8`) local candidates** forked in `<1 ms` `cowfs`, verified by real compilers/tests & reranked by **`Zealot-PRM`** |
| **Deep System Two reasoning** | Used for 100% of turns (even trivial lookups) | **Proactive 4-way hybrid escalation** (`oa.zealot.route-agy` → `$0` local fast path, S1 pre-survey + lean `< 6K` packet to `Neon`, immediate `Carbon` deep handoff, or multi-worktree epic fan-out) |

---

## 2. The Five-Layer `Zeratul` Stack (`ZeratulStackPin`)

Every Zeratul release is pinned as a single co-designed bundle (`ZeratulStackPin`), updated only after passing `< 20 s` `StackQuarantineGate` and blind paired ABBA evals:

```mermaid
flowchart TD
    L0["Layer 0: Deterministic #authority Harness (Coax C11)<br/>Safety · Permissions (bypassPermissions) · Egress · Budgets · Real Compiler/Test Oracles"]
    WM["External Working Memory + RLM Environment<br/>OARP1 Repo Index · AST/Compiler Intel · Evidence Graph · ATIF-v2.0 Trace"]
    L0 --> WM

    subgraph T1["Tier 1: System One Reflex Encoders (95-350 MB · 1-5 ms · $0)"]
        Z96["Zealot-96M FeQ8 (2.18 ms M5 Max Metal 4 · 400+/s single · 4,418+/s packed)"]
        ZCT["Orthogonal ZCT1 Cartridges (89-90 deg Null(U) Superposition)<br/>Evidence · Flag-Sec · MetaAttn · Verify · Route · Route-Agy · UI-Nav · Dictation-Clean"]
        Z350["Zealot-Large-350M (Conformal Abstention Tier) + Zealot-PRM v4.10/v4.11 Critic"]
        Z96 <--> ZCT
        Z96 -. "conformal abstain" .-> Z350
    end

    subgraph T2["Tier 2: Exact Computation & Capability Sandbox (Fenix x Tassadar FTE-v1.1)"]
        FNX["FenixNS Plan 9 Namespace (~6.1 MiB OARP1 Single-HTTP Sync + <1 ms K=8 cowfs)"]
        TAS["/dev/tassadar (exec-vm-v1 + Class-E Wasm Cartridges + Dragoon-Tassadar-300M v6.3)"]
        FNX <--> TAS
    end

    subgraph T3["Tier 3: Mechanical Micro-Dragoons (220-305 MB DQ8)"]
        DFL["Dragoon-Draft (DFlash2 B=8..16 · -30% live wall-clock)"]
        DCO["Dragoon-Compact v6.2 (2048ctx) · Dragoon-Apply v4.3/v4.5 (2048ctx)"]
        DTH["Dragoon-Think v5.2/v6.1 · Dragoon-Repair v5.2 · Dragoon-Eval v2 · UI-Jarvis v1.12"]
    end

    subgraph T4["Tier 4: Local Executor + Heterogeneous System Two Federation"]
        PQ4A["Local Default: PQ4A (Qwen4-35B-A3B + Surgical LoRA v61-v68 + DFlash2)"]
        S2["System Two Escalation: OpenAgents API Neon/Carbon · Pylon Swarm · ACP Subagents"]
    end

    WM --> T1
    T1 --> T2
    T2 --> T3
    T3 --> T4
    T4 -. "zeratul.trace.v1 failure attribution -> next Ironwood/DiLoCo wave" .-> T1
```

### 2.1 Stackable Orthogonal `ZCT1` Cartridges & Narrow-Scope `Q4C1` MoE Carving
- **Orthogonal `ZCT1` System-One Cartridges (Primary Reflex Layer):** Training each `ZCT1` LoRA cartridge inside the benign nullspace `Null(U_benign)` produces **89°–90° orthogonal weight updates** across cartridge pairs (cosine similarity `-0.0008` to `+0.0169`). Multiple reflex checks — `Route`, `Flag-Sec`, `MetaAttn`, `Verify`, `Evidence` — execute in **superposition inside one `~2 ms` Metal 4 pass** without catastrophic interference, and swap cleanly as `~1.75 MB` verified cartridges.
- **Zero-SGD Programmable MoE Carving (`Q4C1` — Strictly Scoped to Two Niches, Demoted Behind `ZCT1` & Full `PQ4A 35B`):** Phase 2 E2E on `thelio-mira` showed carved `6B` `Q4C1` (`6b_py_rs_dagger`) hits `5/12` under strict EOS + token-ID `248069` `</think>` (`6b_base` `0/12`, `6b_py_rs` `1/12`), well below full `35B` `PQ4A` (`v67`/`v68`) + Ironwood `ZCT1` (`96M`). Accordingly, **`Q4C1` is NOT a general replacement for `ZCT1` or full `PQ4A` on `>= 32 GB` Macs, Mira, or Cloud TEEs** — keep `Q4C1` strictly in its two proven high-leverage roles ([q4c1-cartridges-and-probe0p5-gate.md](../psionic/2026-12-26-q4c1-cartridges-and-probe0p5-gate.md)):
  1. **`probe_0p5` 6-second pre-TPU feasibility screening** (`replayOptimizer.ts`, `AUROC 0.8625` separable vs. `0.4837` XOR) before spending Ironwood TPU hours on a new `ZCT1` cartridge; and
  2. **`16 GB` memory-constrained laptop tier** (`~2.4 GB` `6B` specialist + zero-FLOP `dropped_route_mass` empty-shelf abort → full `35B` Pylon or OpenAgents Cloud escalation).

### 2.2 Sealed Two-Stage Self-Evolution & Anti-Overfit Discipline
Every closed-loop update (`zeratul.trace.v1` → Ironwood TPU7x / `W5 DiLoCo` → `ZeratulStackPin`) follows a **sealed two-stage verification protocol** under our Ch. 247 blind firewall: strict Visible / Selection / Confirmation split separation, SHA-256 commitment hashes, pre-freeze leak scans (including 6-word n-gram disjointness across both prompts and teacher responses), content-placebo ablation controls, and balanced paired AB/BA confirmation gates so zero hillclimbed gains are task-overfit.
- **Small-Corpus Anti-Overfit Rule (Empirical Lesson from `Dragoon-Think v6.0`):** Never promote fixed-step SFT checkpoints on `< 10K` unique turns without periodic held-out **chat-ID- or task-ID-stratified** validation evaluation and best-val checkpointing. Running `2,400` steps with `3×` upsampling on `2,203` Antigravity turns drove `Think v6.0` to `trainLoss = 0.0040` but overfit held-out chats (`valLoss = 3.9985` / `valPpl = 54.5`), whereas `450` steps at `1×` + `5,500` real-repo anchors (`v6.1`) cut val perplexity **`3.15×`** (`valLoss = 2.8522` / `valPpl = 17.325`).

### 2.3 `Fenix × Tassadar` (`FTE-v1.1`): Deterministic Computation Inside the Agent Loop
`FTE-v1.1` fuses three previously separate subsystems into one cross-platform execution substrate (iOS, macOS/Linux Desktop, OpenTUI CLI, Cloud):
- **Fenix (`OARP1` + `FenixNS`):** Packs `~2,100` repo files into a `~6.1 MiB` single-frame `zstd -19` snapshot mapped read-only at `~0 MiB` dirty Jetsam RAM, with 1-HTTP GitHub sync, deny-by-default Plan 9 capability mounts (`FenixNS`), `< 1 ms` in-memory `cowfs` `K=8` speculative branching, and Wanix-style `HTTPFS` tar-patch sync.
- **Tassadar (`/dev/tassadar`):** Single-source Coax C11 `exec-vm-v1` + Class-E `wasm-exec-v1` exact verifier cores bound directly to Fenix files, diff hunks, binary headers, and SQLite pages (`66/66` Swift == C11 == TS bit-exact `vm_commit_sha256` parity, Ch. 234 replay receipts, `loss_mask = 0` on injected `<exec_result>`).
- **Neural Compiler (`Dragoon-Tassadar-300M v6.3-Crypto-Sys`):** A `220 MB` CPU-only (`half_1408`) / `305 MB` (`full_2816`) specialist that emits exact `<exec_call>` programs autoregressively — achieving **`640 / 640 (100.00%)` bit-exact and zero-trap live C11-VM execution** across **all 20 unseen domains** (`mod26_keystream_cipher`, `binary_hdr_pack_le`, `multihunk_diff_recalc`, `knapsack_milp_slack`, `Tassadar-Hard-100 v2`, and `120` unseen Fenix `/bind` primitives).
- **Explicit Scope Boundary:** `Tassadar` (`PSEC_EV_VALUE_MAX = 2^26` exact arithmetic/offset/cipher/diff/SQLite/binary VM + bounded WASI cartridges) eliminates silent LLM math/offset hallucinations — it does **not** replace general-purpose bash/Docker/compiler toolchains for arbitrary native builds, dynamic linking, or full integration test suites.

### 2.4 Native DSPy-Inspired Declarative Optimization (`DecisionSettings`, `$0` `ReAnchor` CV & Calibrated Cascades)
Four eras of DSPy / Jev engineering in this repository ([docs/research/dspy-jev/README.md](../research/dspy-jev/README.md)) established both **what works natively** and **what to leave dead**:

- **What We Ported Natively Into Effect `4.2.0` + Coax (Zero Python Bridge):**
  1. **Typed Declarative Signatures (`Effect.Schema`):** Every decision, routing, curation, and verification boundary is a typed `Effect.Schema` contract (`Inputs -> Outputs`), treating prompts, models, cartridges, and code as swappable implementation tactics behind the contract.
  2. **Separated `DecisionSettings` (`openagents.decision.settings.v1`) & `$0.00` `ReAnchor` 5-Fold Group-CV (`packages/shared/src/{decision-settings,reanchor,decision-calibration}.ts`):** `splitQuestionSettings` strips numeric `decision` thresholds, cuts, and choice weights (`1/16..16`) before hashing (`questionSetDigest`) or calling a model. Because recorded answers stay valid across threshold changes, **`replayOptimizer.ts`** (`apps/psionic-code/src/systemone/replayOptimizer.ts`) refits routing, escalation, stall, and wake cutoffs across thousands of `ATIF-v2.0` traces at **`$0.00` API cost**, gated by deterministic 5-fold SHA-256 group-CV (strictly grouped by `chatId` on `agy-daytoday-v2` and by task slug on `ATIF-v2.0` — never by turn), task-cluster bootstrap 95% CIs, and per-model `BinnedCalibrationMapV1` (ECE/Brier).
  3. **Mandatory Ordering & Feature-Completeness Discipline:** Always run `auditPostNullspaceBiasCalibration` (`donorBias = mean(postProjectionLogits)`) **immediately after FP64 `Null(U_benign)` projection and BEFORE `ReAnchor` binning** so Brier/cutoffs do not chase a shifted logit mean. Likewise, `ReAnchor` optimizes numeric thresholds over an informative score distribution — when a router misses context features (e.g., short mid-chat `"continue"` follow-ups), fix the input encoding (`v4` compact numeric suffix) first, then run `$0` `ReAnchor`.
  4. **Calibrated Confidence Cascades:** Decompose fast triggers, file curation (`omit | one_line | excerpt | full`), and verifier grading into 3-stage cascades (`#authority` deterministic → `~2 ms` local `Zealot`/`PRM` → cloud frontier only in the uncertain confidence band), fitting asymmetric cost-weighted `expected_loss` (`fpCost`/`fnCost`) via `ReAnchor`.
  5. **Compiled Typed Step-Algebra Pipelines & Signed `NIP-OPT` (`openagents.agent-q.nip-opt.v1`):** Instead of arbitrary Python codegen, RSI composes typed `Operation` / `Judgment` / `Session` / `Controller` graphs selecting `(cartridgeId, loraSha, classESet, budgetProfile)` via post-quantum signed `NIP-OPT` receipts (`protocols/proto/coder/agent-q-nip-opt-v1.json`).
- **Historical Discipline (`9/9` Free-Text Prompt Post-Mortem):** Nine historical attempts at standalone free-text prompt optimization produced zero verified wins (`b3662b64d6`). Our optimization hierarchy therefore runs **`$0.00` `ReAnchor` numeric threshold & calibration fitting FIRST**, then escalates directly to structural levers (**`L-C` harness code, `L-E` `#authority`/Tassadar exact verifiers, and `L-F` `ZCT1`/`PQ4A` weights**) under sealed holdouts — never shipping a Python DSPy/GEPA runtime bridge and never letting unverified probabilities bypass `#authority` walls.

---

## 3. Verified Dual-Ironwood TPU7x (`336h`) & Silicon Receipts

Our non-preemptible 2× 7-day Ironwood TPU7x fleet (`oa-rsi-tpu7x-1t-s-168h-my0wv0ak` + `oa-tpu7x-2nd-168h-cuxlvo`, `384 GiB HBM3E` combined, `~$2,030` total compute) and Blackwell/Apple Silicon verification runs have already produced the following archived, SHA-256-verified champions:

| Component | Champion Artifact / Commit | Verified Metric | Status |
| :--- | :--- | :--- | :--- |
| **`Dragoon-Tassadar-300M`** | `v6.3-Crypto-Sys` (Chip #1 Wave 70 & 72) | **`640/640 (100.00%)`** live autoregressive C11-VM bit-exact & zero-trap across `20` unseen domains (`full_2816` + `half_1408` `~220 MB` CPU) | Archived in GCS; wiring into `#15125` |
| **`Zealot-PRM` Critic** | `v4.10-True2048-CalBest` (Chip #1 Wave 73; `v4.11-R19` live) | **First-ever `> +20.0 pp`** single-model unseen Best-of-K lift (**`+20.02 pp` @ step 2000**, `AUC = 0.8782`, `Brier = 0.1204`; `+20.14 pp` @ step 3200); `v4.9` **`47/80` `r3_80` Bo8 record** | `v4.10` archived (`58300dde...`); `v4.11` live on `52,060` execs |
| **`PQ4A` Local Executor** | `v61` / `v67-2048ctx-R18` (Chip #2 Wave 35; **`Round 19` DONE** → `v68` live) | **`110/200`** (`v66s16_v67best_50_50`), **`28/40 (70.0%)` `r6_40`** all-time tie; **`62/80 (77.5%)` `orig80`** (`v61`); **`Round 19` record `755` passes (`234` 2-turn repairs) → `52,060`** cumulative verified execs across `4,560` problems | `Round 19` archived; `PQ4A v68` (`2,759` pairs) live |
| **`Dragoon-Think` / `Repair`** | `Think v5.2` (code champion) · `Think v6.1-DayToDay` · `Repair v5.2` | `Think v5.2`: all-time **`val_code = 1.2469` / `78.67%` `valTokAcc`** · `Think v6.1-DayToDay` (`75e8ba07...`): cut `v6.0`'s overfit (`valLoss 3.9985` — rejected!) by `3.15×` to **`valLoss 2.8522` (`valPpl 17.325`)** · `Repair v5.2`: `89.63%` `valTokAcc` | `v5.2` + `v6.1` archived |
| **`Dragoon-Compact` / `Apply` / `Eval`** | `Compact v6.2` · `Apply v4.3` (`v4.5` queued) · `Eval v2` (`2048ctx`) | `Compact v6.2` `98.92%` `valTokAcc` (`0` hallucinations) · `Apply v4.3` `96.87%` (`v4.4` killed after mining `0` repairs due to key mismatch; **`v4.5`** queued on `11 MB` real `R15..R19` 2-turn repair diffs) · `Eval v2` wired non-blocking | `#15072` Mira hardware gates in progress |
| **Voice & 3D UI Control** | `oa.zealot.ui-nav.v1.zct1` + `UI-Jarvis v1.12` (`#15092`) · `dictation-clean.v1` (`#15075`) | `ui-nav`: **`98.55%`** acc, **`0.00%`** coding false-trigger, **`1.843 ms`** Metal 4 p95 · `UI-Jarvis`: **`98.00%`** state-equiv, `269.8 MB` RSS, `150.1 ms` CPU | **`#15092` & `#15075` CLOSED** |
| **Mobile On-Device Voice** | Parakeet 110M `.pq8` (V2) & Nemotron Streaming (V4) (`c1f2cb4185`) | Physical **`iPhone 17 Pro Max` (A19 Pro Metal)**: Wave V2 **`63.53 ms`** (`< 100 ms`), Wave V4 **`20.19 ms`** per `160 ms` chunk (`< 40 ms`), **`13/13`** causal parity | iOS verified; Android `adb` in `NEEDS_OWNER.md` |
| **Blackwell & `PPLX-Decider` Silicon** | `ZP-08` `sm_120a` (`psionic#1305`/`#15030`) · `PD-02..04` (`psionic#1307..1309`) | Dual-Scale `"4/6"` `NVFP4` fwd + stochastic `MXFP8` bwd on real `sm_120a` Tensor Cores · Live `POST /v1/systemone` JSON+protobuf on Metal 4 S2 (`< 4 GiB`), Blackwell CUDA (`4B`/`27B`), & Ironwood TPU7x | **ALL CLOSED (`psionic` = `0` open issues)** |
| **Day-to-Day 4-Way Router** | `oa.zealot.route-agy.v2.zct1` (champion, `c72d86f6...`) · `v3` ablation (`e0d6d723...`) | **`v2`**: **`76.07%`** S1-vs-S2 binary acc, **`85.81%`** heavy-S2 recall, **`41.07%`** 4-way acc on `280` unseen chats (`75.63%` on `850d758c`). **`v3`** (160-char prefix) raised `heavyS2Recall` (`86.49%` / `76.32%`) but hurt `acc4Way` (`35.36%`) via 384-tok truncation | `v2` champion; `v4` will append 6-tok numeric suffix + `$0` `ReAnchor` |

---

## 4. Dual North-Star Benchmarks (Strict GA Vendor List Pricing)

### 4.1 Terminal-Bench 4.1 ("Babe Ruth" Trajectory under Ch. 247 Blind Firewall)
- **Clean-Room Integrity Gate (2026-12-28, `DEAD-TB-022`):** An audit uncovered Dec 25 harness commits (`1b0ac8bd65` / `d8582d1a89`) that injected four `tb41_dev_canary8` solution hints into `controller.ts` / `promptGate.ts` without task slugs. All hints were purged on 2026-12-28 and permanently blocked by `scripts/ci/check-zeratul-cleanroom.mjs`, and all post-`1b0ac8bd65` TB 4.1 harness rows in `experiment_ledger.jsonl` are quarantined pending a clean-room Thelio Mira re-baseline. *(All Dual-Ironwood ML model receipts — `PQ4A`, `Zealot-PRM`, `Dragoon-Tassadar`, `ZCT1`, `Dragoon-*` — and `DayToDay-24` are 100% clean.)*
- **Measured `TB 2.0 Core-12` Regression Gate:** **`12/12 (100.0%)`** accuracy, **`#1` context footprint (`662K` local tok vs `983K–2.47M` rivals)**, with target `< 450K` tok, `< $0.10` GA API cost (`10–12/12` solved locally at `$0.00`), and `< 500 s` serial wall-clock via `DFlash2` + `PQ4A v68+`.
- **TB 4.1 Trajectory (Snorkel-scaled GA list rates):**
  1. **Verified Clean-Room Re-Baseline (`#15163`, `2026-12-28`, `1c97fb840f`, `0` hints, `PSIONIC_CODE_DISABLE_MEMORY=1`):** Authoritative `23`-task `tb41_dev` `--hybrid` baseline on Thelio Mira (`exp-20261228-cleanroom-15163-tb41-dev-hybrid`, SHA-256 `b674cbc5...`, `0` infra faults, `1` GPU-skip) achieved **`5/23 (21.7%)` binary `Pass@1`**, **`435/499 (87.2%)` verifier sub-criteria** (`12/23 = 52.2%` within `<= 1` check), `4.91` mean turns, `271.5 s` mean `T_agent`, `45.7%` prefix cache, and **`$13.1116`** published Google GA list USD (`$0.5701/task`; `Neon $3.00/$0.15/$15.00`). Companion clean-room `#15070` paired ABBA (`85a717f2...`) passed Rung 1 (`+16.77%` wall-time savings, `promotionCriteriaMet = true`). *(Prior post-`1b0ac8bd65` rows remain quarantined.)*
  2. **Near-Term Integration (`PQ4A v68+` + `DFlash2` + `PRM v4.11` + `Tassadar v6.4` + clean hybrid harness):** **`52%–65%`** at **`~$300–$500`** (`4×–10×` cheaper than frontier).
  3. **Full Co-Design Target (End of Dual-Ironwood + `W4`/`W5 DiLoCo` Swarm):** **`74%–86%` → pushing toward `100%`** above the current `~70–71%` frontier ceiling at **`~$200–$450`** (`5×–15×` cheaper than frontier) — aiming to hold **`#1` simultaneously on Accuracy, Speed, GA Cost, and Context Efficiency**.

### 4.2 Day-to-Day Antigravity Replacement (`DayToDay-24`, Commits `1f76eef064` & `b71f015b28`)
To switch daily engineering from Antigravity to **Zeratul** ASAP, we mined **359 real December Antigravity conversations (`2,666` turns)** into a representative benchmark ([evals/day-to-day/](../../evals/day-to-day/daytoday-24.json)) and discovered the exact workload anatomy:

- **Ground-Truth 4-Way Turn Split:**
  - `0 = S1_LOCAL_FAST` (`PQ4A + Zealot + Tassadar`, `$0.00`): **`14.7%`** overall (**`20.2%`** in `850d758c`)
  - `1 = S1_SURVEY_THEN_S2_NEON`: **`40.3%`** overall (**`47.9%`** in `850d758c`)
  - `2 = S2_CARBON_DEEP`: **`38.4%`** overall (**`30.3%`** in `850d758c`)
  - `3 = S2_MULTI_WORKTREE_EPIC`: **`6.6%`** overall (**`1.7%`** in `850d758c`)
- **Live Canary-6 Proof (`b71f015b28`, Shipped & Verified on `origin/main`):**
  - **Before fix (`escalateHarness = "psionic-local"` lockout, `s2 = 0`):** Zeratul timed out on hard `850d758c` forensics and multi-language epics, while bare `google/gemini-4-neon` solved `6/6` (`100%`) at **`$5.0836`** published Google GA list cost (`$2.6101` on `chat850d-vigenere-loop-forensics` alone from uncompacted file reads).
  - **After fix (`b71f015b28` — cloud-authenticated default `Neon (high)` + `Carbon (high)` deep tier, proactive 1–2 round S1 pre-survey, `maxEscalationsPerTurn: 3`, `max_turns: 80`, `600s` budget, and direct verbatim read-only S2 pass-through):** Zeratul (`psionic/zeratul --hybrid`) jumped to **`6/6 (100.0%, 34/34 checks)`** at **`$1.1128`** published Google GA list cost (**`4.57×` cheaper, `-78.1%`** vs. bare Neon!), solving `chat850d-vigenere-loop-forensics` **`34 s` faster and `8.75×` cheaper (`$0.2984` vs. `$2.6101`)** and routing `epic-coupled-coax-and-ts-fix` automatically to `google/gemini-4-carbon` (`$0.2189` vs. `$0.4704`).
- **Full `DayToDay-24` Promotion Gate PASSED (`1647f27266`, Shipped & Verified on `origin/main`):**
  1. Shipped Desktop-first optional **`psionic/oa-daytoday-dev`** plugin suite (`oa-daytoday-dev`, `oa-issue-closer`, `oa-chat-forensics`, `oa-fleet-ops`; [06-daytoday-zeratul-dev-plugins-spec.md](../plugins/06-daytoday-zeratul-dev-plugins-spec.md)) with `Frugal`/`Balanced`/`Max-Speed` profiles and live published-GA cost telemetry.
  2. **Measured Full-24 Result (`100%` clean-room):** `psionic/zeratul --hybrid` scored **`22/24 (91.7%, 107/109 = 98.2% checks, 0 timeouts)`** at **`$4.2202`** total published Google GA list cost (`$0.176/task`) — beating bare `google/gemini-4-neon` (`21/24 = 87.5%` at `$15.7256` GA) by **`+4.2 pp` accuracy and `3.73×` lower published GA cost (`-73.2%`)**.
