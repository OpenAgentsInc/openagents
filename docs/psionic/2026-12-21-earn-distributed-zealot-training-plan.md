# Unified Plan: Earn Mode (`#14985`) & Distributed Zealot Training (`Tassadar` → `DiLoCo` → `Zealots & Dragoons`)

**Date:** 2026-12-21  
**Status:** Canonical Sequenced Execution Plan & Architecture Specification (`Waves 0–4`)  
**Repository Baseline:** `OpenAgentsInc/openagents` `origin/main` @ `b0f9b5f4a4` · `vendor/psionic` @ `aa3bb223` · `psionic-code@0.6.0-rc.5`  
**Tracking Issues:** [`openagents#14985`](https://github.com/OpenAgentsInc/openagents/issues/14985) (`[EARN-GA-06]` Post-E1 Earn Mode Lanes Roadmap) · [`openagents#15003`](https://github.com/OpenAgentsInc/openagents/issues/15003) (`[Psionic / Zealot]` v1 Master Epic) · [`openagents#14999`](https://github.com/OpenAgentsInc/openagents/issues/14999) (`ZL-03`) · [`openagents#15000`](https://github.com/OpenAgentsInc/openagents/issues/15000) (`ZL-05`)

**Canonical Source Material Synthesized:**
- **Zealots Blueprint & Training Discipline:** [`docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md`](./2026-12-21-zealots-from-scratch-harness-models.md) · [`.agents/skills/zealot-training/SKILL.md`](../../.agents/skills/zealot-training/SKILL.md)
- **Empirical Context — Closed-Lab Pretraining Gatekeeping (`3,459` probes, `$9.78`):** [`docs/anthropic/2026-12-21-opus-5-6-pretraining-safeguards-results.md`](../anthropic/2026-12-21-opus-5-6-pretraining-safeguards-results.md) · [`docs/anthropic/2026-12-21-opus-5-6-pretraining-safeguards-probe-plan.md`](../anthropic/2026-12-21-opus-5-6-pretraining-safeguards-probe-plan.md) · [`docs/anthropic/2026-12-21-psionic-pretraining-handbook-response.md`](../anthropic/2026-12-21-psionic-pretraining-handbook-response.md) · [`docs/anthropic/frontier-ledger.md`](../anthropic/frontier-ledger.md) · [`docs/anthropic/the-case-against-anthropic.md`](../anthropic/the-case-against-anthropic.md) · [`evals/opus-safeguards-probe/`](../../evals/opus-safeguards-probe/)
- **Psionic Book (`334` chapters / `360` GitBook pages):** [`OpenAgentsInc/psionic/books/psionic`](https://github.com/OpenAgentsInc/psionic/tree/main/books/psionic) · [Live GitBook](https://openagents.gitbook.io/psionic-ml-from-scratch) (`Ch. 234–238`, `Ch. 272–274`, `Ch. 285–334`)
- **Historical Distributed Training & Tassadar Lineage:** [`docs/transcripts/203.md`](../transcripts/203.md), [`220.md`](../transcripts/220.md)–[`225.md`](../transcripts/225.md), [`234.md`](../transcripts/234.md), [`236.md`](../transcripts/236.md)–[`238.md`](../transcripts/238.md), [`242.md`](../transcripts/242.md), [`290.md`](../transcripts/290.md), [`305.md`](../transcripts/305.md), [`310.md`](../transcripts/310.md) · [`docs/psionic/2026-12-11-distributed-inference-training-mesh-tassadar-audit.md`](./2026-12-11-distributed-inference-training-mesh-tassadar-audit.md) · [`docs/psionic/delegation/wave-r4-3lanes/lane-3-tassadar-w4-rollout-factory-oo15.md`](./delegation/wave-r4-3lanes/lane-3-tassadar-w4-rollout-factory-oo15.md) · [`docs/psionic/delegation/wave-r5-3lanes/lane-1-diloco-byzantine-quarantine-oo16.md`](./delegation/wave-r5-3lanes/lane-1-diloco-byzantine-quarantine-oo16.md)
- **Earn Mode Generation I → II Audit & Spec:** [`docs/earn/README.md`](../earn/README.md) · [`docs/earn/historical-audit.md`](../earn/historical-audit.md) · [`docs/earn/earn-mode-psionic-code-spec.md`](../earn/earn-mode-psionic-code-spec.md)

---

## 1. Executive Thesis: Unifying Earn Mode (`#14985`) With Distributed Zealot Training

### 1.1 Why This Matters Now (Empirical Proof From Dec 21, 2026)
1. **Closed Frontier Labs Actively Gatekeep Pretraining & Distributed Training — Even at Tiny Scale:** Our `$9.78` / `3,459`-probe audit of Claude Opus 5.6 ([`2026-12-21-opus-5-6-pretraining-safeguards-results.md`](../anthropic/2026-12-21-opus-5-6-pretraining-safeguards-results.md)) established two structural facts:
   - **Unannounced Distributed Systems Block:** Opus 5.6 blocked **15/15 (100%)** of distributed training systems and GPU kernel topics at `L3` (and **14/15 = 93%** at `L4`, **8/15 = 53%** even at minimal `W1`) — specifically blocking **DiLoCo**, **FSDP2/ZeRO**, **Tensor/Context/Pipeline/Expert Parallelism**, **FlashAttention-3/4**, and **chunked fused cross-entropy**.
   - **Zero Small-Model Exemption (`1M = 1T`):** Every tested pretraining concept (**12/12**) was blocked identically at `1M`, `10M`, `100M`, `1B`, `7B`, `70B`, and `1T` parameters. Building from-scratch specialist models like `zealot-base-96m` (`94.57M` params) sits squarely inside the closed-lab choke point.
2. **OpenAgents Already Published the Complete Open-Source Textbook & Zero-Python Stack:** The 42-chapter expansion of [*Psionic: ML From Scratch*](https://openagents.gitbook.io/psionic-ml-from-scratch) (`Ch. 285–334`) + `OpenAgentsInc/psionic` (`fast-encoder.coax`, `contaminate.coax`, `peer/{training-window,train-verify,quarantine-opt,release-promote}.coax`) gives us the entire pretraining, 5D/DiLoCo distributed training (`Ch. 315–320`), forensics (`Ch. 325`), signed tensor provenance (`Ch. 333`), and clean-room `ExposureLedger` (`Ch. 334`) substrate in pure Coax.
3. **Why Zealots Are the *Ideal* First Target for Consumer Distributed Training:**
   - Generation I distributed training runs (Templar/Bittensor Subnet 3, Prime Intellect) targeted multi-billion-parameter LLMs that forced `8×B200` datacenter hardware and capped participation at ~70 contributors (Ep. 221, 224).
   - By contrast, **`zealot-base-96m`** (`94,571,296` parameters, `GQA 12:2`, `378 MB` FP32 master weights, `189 MB` BF16, **`95.19 MB`** symmetric `FeZealotQ8`) and its specialist heads / Phase-2 **`Dragoon-Draft-160M`** fit natively inside **every Apple Silicon Mac (`M1–M5`, 16–128 GB Unified RAM, Metal 4) and every consumer NVIDIA GPU (`RTX 3060–5090`, 8–32 GB VRAM)**.
   - Even full-model **DiLoCo / `SparseLoCo`** pseudo-gradients (`BF16`/`INT8` or top-`10%` with error feedback) are only **`~12–95 MB` per `H = 200–500` inner steps** — transferring cleanly over residential broadband (`10–50 Mbps` upload in `8–75 s`) while delivering genuine frontier-quality utility to Psionic Code (`41.0 s → 0.024 s` decision-gate latency, `0 B` frontier KV cache eviction).
4. **Solving Generation I's Two-Sided Market Problem:** In Generation I (`2023-08` → `2026-12-17`), consumer supply was easy to onboard while third-party buyers were scarce. By unifying **`#14985` Earn Mode** around **training Zealots and Dragoons**, **OpenAgents is Buyer #1** from Day 1 — paying real zero-fee Bitcoin sats over Spark L2 for verifiable artifacts that directly improve Psionic Code and shrink our centralized GCP GPU/TPU burn.

---

## 2. Historical Audit: What Tassadar & Prior Distributed Runs Taught Us

Before writing a single new line of distributed training code, we lock in the exact historical facts from `docs/transcripts/`, `docs/earn/historical-audit.md`, and post-Nuke git history so we **build on what already works** and **never repeat a failed design**.

### 2.1 Transcript & Commit Lineage (`2026-01` → `2026-12-21`)

| Era / Source | What Was Built / Demonstrated | Hard-Won Lesson Carried Forward |
| :--- | :--- | :--- |
| **Ep. `203` (`Pylon & Nexus`) & Ep. `220–224` (`Pylon Launch`, `Templar Merge`, `Pay the People`, `Distributed Training 101`)** | Launched Pylon compute miner on Nostr; articulated the `20 GW` consumer Apple Silicon + gaming GPU thesis; combined DeepMind **DiLoCo**, Prime Intellect dynamic join/leave/checkpoint recovery, and Templar validator scoring — replacing shitcoins with native **Bitcoin** payouts. | **1. Heterogeneous device tiering:** weak/CPU devices still earn by running **validator replay**, while Metal/CUDA GPUs run inner-loop gradient descent (Ep. 224).<br>**2. Payment queue backpressure:** Ep. 223 hit payment queue lag under 4× node growth — settlement must be batched/idempotent with RFC-4122 UUIDv5 keys. |
| **April 2026 Presence Pool (`docs/earn/historical-audit.md` Era 2)** | `825k sats/wk` presence pool paid idle compute beacons. | **NEVER pay presence or unverified uptime.** Presence subsidies attract Sybils and produce zero model improvement (`CPL-EARN-06`). |
| **Ep. `234` (`Product Promises`) & Ep. `236–238` (`Tassadar`, `You Must Construct Additional Pylons`, `The Training Run Begins`)** | Launched **Tassadar** with the **Live Money Loop** (`CLAIM WORK → WORKER RUNS JOB → VALIDATOR REPLAYS → VERIFIED → PAY W + V`), settled real **`1,020` sats on Spark** for verified executor traces, and introduced *Learning by Construction* (modular verified programs). | **1. Worker + Validator (`W + V`) split** is the canonical anti-cheat primitive.<br>**2. Truth-in-status (`Product Promises`):** never expose unverified or simulated `[LIVE]` lanes.<br>**3. Deterministic execution replay (`Ch. 234`)** beats hackable LLM-as-a-judge rewards. |
| **Ep. `290`, `305` (`Model Torrents`), `310` (`Psionic Bitcoin Wallet & Sovereign Agents`)** | Native Coax `openagents-swarm` (`BEP-52` BitTorrent v2 + PirateFace/NostrFace `NIP-35`); shared BIP-39 / `NIP-06` Breez Spark `0.32.0` wallet inside `Psionic Code`; live mainnet 2-of-3 FROSTR Sovereign Agents (Alice, Bob, Carol). | **Anchor earning inside a daily coding tool (`Psionic Code`)**, not a standalone idle miner app — real coding sessions generate the highest-value traces, bug slices, and eval fixtures organically. |
| **Dec 11–16, 2026 Post-Nuke Commits (`6b5aa66ada` `OO-15`, `a9f03ee975` `OO-16`, `efecb7a7c7` `#14691`, `bdaa35d3d7` `#14687`, `995fbe2075`)** | Shipped `#authority` Tassadar `W4` rollout admission (`tw_admit_shard`), second-party validator binding, `W5` DiLoCo `Ch. 273` Byzantine trimmed-mean / Multi-Krum + `80`-site `FP64` null-space + `Ch. 274` Quarantine Gates + `K=3` survival settlement, and unified `earn.toml` AC/thermal governors. | The **cryptographic, Byzantine, and settlement primitives are already written and mutant-tested** in `vendor/psionic/psionic/lib/peer/*` and `apps/web/src/server/lib/*`. Do **not** rewrite them from scratch. |
| **Dec 17, 2026 Refocus (`#14812`–`#14816`)** | Extracted standalone Coax daemons (`apps/daemon/host-infer.coax`, `apps/cli/earn.coax`, `runtime/local/earn-policy.coax`, `runtime/pay/*`) into `OpenAgentsInc/coax-runtime` and pruned 74 legacy Confect tables. | **Do not assume pre-refocus Coax daemons live in `apps/daemon/`.** Build Generation II Earn lanes inside the unified TypeScript/Effect v4 workspace (`apps/psionic-code`, `packages/agent`, `packages/trace-seller`, `apps/web`) calling pinned `vendor/psionic` native binaries + `openagents-swarm` + Wasm leaf kernels. |
| **Dec 21, 2026 Zealot Wave Z1 (`3cb828910f` `ZL-00`, `bfb8fa618d` `#15001`, `b0f9b5f4a4`)** | Shipped 3-layer `ZLR1` `ExposureLedger` (`1,213` digests, `0` leaks), `zealot-bpe-32k` (`129,944 B`), `SO-09` `DecisionReplayFrame` + `Zealot-MicroBench` (`14.06 ms` Rung `-1`, `20.02 ms` Rung `0`), `ZealotEvalWorkbench` at `/openagents/psionic-zealot`, and exact `GQA 12:2` `94.57M` `Dion3` / `FeZealotQ8` specs. | `ZL-00` and `SO-09` give us an **instant `< 20 ms` local counterfactual validator** — meaning *every* CPU/laptop node in the Earn network can verify Zealot checkpoints and rollout frames deterministically! |

### 2.2 What Exists on `origin/main` Today vs. What Must Be Built

| Subsystem | Live on `origin/main` (`b0f9b5f4a4`) | Gap to Close for `#14985` + Distributed Zealot Training |
| :--- | :--- | :--- |
| **Earn UI, State & Lane 1** | `apps/psionic-code/src/earn/{earnState,earnTools,earnConciergeAgent}.ts` (`earn.json` already stores all 5 lanes' opt-in + compute governor fields), `psionic/oa-earn`, Spark L2 `packages/trace-seller/src/wallet/sparkWallet.ts`. | Flip Lanes 2–5 from `[SOON]` → `[LIVE]` behind opt-in flags + live Spark receipts. |
| **Local Secret Scrubbing & Decontamination** | Wasm `runtime/local/kernels/secret-scrub.coax` (`#authority`, 0 surviving mutants), `scanAtifForSecrets`, `ExposureLedger` (`evals/exposure-ledger/exposure-ledger-receipt.json`). | Wire `openagents.bug-report.v1` + distributed rollout shards through both `secret-scrub.coax` and `ExposureLedger` before any egress or training admission. |
| **Owner-First Compute Governors** | Desktop `apps/desktop/src/main/psionic/earnConfig.ts` (`~/.openagents/earn/earn.toml`), `#14688` `metal-guard.coax` (`/tmp/psionic-metal-heavy.lock`, swap floor, wired+compressor ceiling). | Shared Effect/TS governor in `@openagentsinc/agent` used by **both** `psionic-code` CLI/daemon and Desktop: AC power, GPU temp (`<= maxGpuTempC`), keyboard/prompt `< 5 ms` preemption (`LOCAL > TRUSTED > MESH`). |
| **BEP-52 Model & Shard Swarm** | `runtime/local/torrent-swarm-*.coax` (`openagents-swarm` bundled in `psionic-code`), Desktop `SwarmSeedManager`, `apps/web/src/server/mesh/meshPirateFaceHandlers.ts`. | Wire `openagents-swarm` to distribute `ExposureLedger`-verified Zealot training shards (`Feistel`-indexed) and signed `FeZealotQ8` (`95.2 MB`) checkpoints + Merkle chunk payout receipts. |
| **Tassadar `W4` Rollout & `W5` DiLoCo `#authority` Core** | `vendor/psionic/psionic/lib/peer/{training-window,train-verify,quarantine-opt,release-promote,executor-settlement}.coax`, `vendor/psionic/psionic/lib/post-train/{nullspace,quarantine-gate}.coax`, `apps/web/src/server/lib/{oaciSwarmDispatch,swarmDualLedgerSettlement}.ts`. | Expose a clean `psionic-zealot-worker` (or `psionic-code earn compute`) driver that runs local Metal 4 / CUDA inner-loop DiLoCo steps (`fast-encoder.coax` + `Dion3` / `AdamW`), uploads compressed deltas, and talks to a lightweight outer-loop coordinator + Spark L2 settler. |
| **Instant Counterfactual & Eval Gates** | `apps/psionic-code/src/systemone/replayOptimizer.ts` (`SO-09`), `evals/zealot-gate/run-microbench.ts`, `ZealotEvalWorkbench` (`/openagents/psionic-zealot`), `apps/web/src/server/routes/pluginClearingRoutes.ts` (`70/20/10` royalties). | Plug `SO-09` `Zealot-MicroBench` + `DEAD-TB-009` directly into the `Ch. 274` DiLoCo outer-loop promotion gate and `NIP-EVAL` (`kind:3189`) `/earn optimize` bounty payouts. |

---

## 3. Target Architecture: Unified Earn + Distributed Zealot Training Network

### 3.1 End-to-End Architecture & Economic Flywheel

```mermaid
flowchart LR
    subgraph Devices["Psionic Code Earn Nodes (Owner-First: LOCAL > TRUSTED > MESH, <5ms Abort)"]
        T0["Tier 0: Any Laptop / CPU\n- Lane 1: ATIF Traces (LIVE)\n- Wave 0: /earn bug Slices\n- Wave 1: SO-09 & Ch.234 Validators\n- BEP-52 Shard Seeding"]
        T1["Tier 1: Apple Silicon M1-M5 / RTX 3060-5090\n- Wave 1: W4 Sandbox Rollouts\n- Wave 2: W5 DiLoCo Inner Steps (H=200..500)\n- Idle OACI PQ2 (0x0301) Inference"]
    end

    subgraph Gate["Clean-Room Admission & Anti-Slop Verification (Zero Presence Pay)"]
        SCRUB["Local Wasm secret-scrub.coax\n+ ExposureLedger ZLR1 (0 Leaks)"]
        VAL["Second-Party Validator Pool\nVRF Replay + SO-09 MicroBench\n+ Sandbox Repro (exit 0)"]
        AGG["Tier 2: Outer-Loop DiLoCo Coordinator\nCh.273 Trimmed-Mean / Multi-Krum\nStaleness 1/(1+s) + FP64 Null-Space\nCh.274 Quarantine + DEAD-TB-009"]
    end

    subgraph Dist["Distribution & Settlement"]
        SWARM["PirateFace BEP-52 Swarm + HF\nSigned Ch.333 Manifests\n(zealot-base-96m / zealot-gate-96m-q8)"]
        PAY["Two-Rail Settlement\n- Headless CLI / Earn: 0-Fee Spark L2 (UUIDv5)\n- v1 Web/Desktop UI: USD Credits Only\n- K=3 Survival & PLG-06 70/20/10 Royalties"]
        WB["ZealotEvalWorkbench\n/openagents/psionic-zealot\n(Ch.247 Blindness Seal)"]
    end

    T0 --> SCRUB
    T1 --> SCRUB
    SCRUB --> VAL
    VAL -->|"W + V Verified"| PAY
    VAL -->|"Admitted Shards / Hard Negatives"| SWARM
    T1 -->|"12-95 MB SparseLoCo / Adapter Deltas"| AGG
    AGG -->|"Promoted Checkpoint + K=3 Survival"| SWARM
    AGG -->|"Metrics (Zero Blind Traces)"| WB
    AGG -->|"Verified Gradients"| PAY
    SWARM -->|"Feistel Shards & New Checkpoints"| T1
    SWARM -->|"Better <2.5ms Zealot in Psionic Code"| T0
```

### 3.2 Hardware Tiering & Distributed Zealot Bandwidth Physics

Why **`zealot-base-96m`** (`94.57M` params, `GQA 12:2`, `L=16, d=768, d_ff=1280`, `V=32,768`) unlocks consumer-grade distributed training where 70B+ runs fail:

| Training Mode / Target | Trainable Params | Master FP32 | Wire Delta per `H` Steps (Compressed) | Upload @ `25 Mbps` | Target Consumer Hardware | Inner Steps `H` |
| :--- | ---: | ---: | ---: | ---: | :--- | ---: |
| **Zealot `W5` Head / Surgical LoRA (`Zealot-Gate`, `Watchdog`, `Redact`, `Select`, `Span`)** | `4M – 16M` | `16 – 64 MB` | **`6 – 24 MB`** (`INT8` / `BF16` delta) | **`2 – 8 s`** | Any Apple Silicon `M1+` (16 GB) or `RTX 3060` (8 GB) | `100 – 300` |
| **`zealot-base-96m` Midtraining (`ZL-02`) / Continual `v1.x` (Full DiLoCo + `SparseLoCo` top-10%)** | `94.57M` | `378 MB` | **`~19 – 48 MB`** (top-10% + EF) or **`95 MB`** (`INT8` dense) | **`6 – 30 s`** | Apple Silicon `M2–M5` (24–128 GB) or `RTX 4070–5090` (12–32 GB) | `200 – 500` |
| **`zealot-base-96m` Ultra-Lite `MatFormer` (`m_g=640`, `Ch. 314`)** | `~62M` | `248 MB` | **`~13 – 62 MB`** | **`4 – 20 s`** | Laptop Apple Silicon / mid-range CUDA | `200 – 500` |
| **Phase-2 `Dragoon-Draft-160M` (Speculative Drafter, `DFlash`/`MTP`)** | `160M` | `640 MB` | **`~32 – 80 MB`** (`SparseLoCo` top-10% + EF) | **`10 – 26 s`** | `M3/M4/M5 Max` (36–128 GB) or `RTX 4080/4090/5090` (16–32 GB) | `250 – 500` |
| **Validator / Replay / Bug-Repro / BEP-52 Seeding (Tier 0)** | `0` (inference/CPU only) | `95.2 MB` (`FeQ8`) | **`< 50 KB`** (signed verdict + `SO-09` receipt) | **`< 0.1 s`** | **Any developer laptop** (`0` GPU required) | Per job |

### 3.3 Mandatory Pretraining Physics, Forensics & Security Contracts
Every distributed Zealot worker and outer-loop aggregator MUST enforce these non-negotiable rules synthesized from `Ch. 273–334`, `.agents/skills/zealot-training/SKILL.md`, `b0f9b5f4a4`, and `docs/earn/historical-audit.md`:

1. **`O(1)`-RAM 4-Round Feistel Bijective Shard Streaming (`Ch. 318` + `Ch. 325` Bug #5):** Dynamic worker joins/leaves never overlap data or duplicate DP RNG seeds. Each `TwLease` assigns a contiguous `(epoch, feistel_index_start, feistel_index_count, parent_gen, parent_sha)` range derived deterministically from the signed `ExposureLedger`-verified BEP-52 corpus manifest.
2. **Stiefel + `CompleteP` + Kosson Rotational Equilibrium + `Dion3` (`Ch. 307`, `Ch. 310`, `b0f9b5f4a4`):**
   - Step-0 orthogonal Stiefel init (8 Newton-Schulz steps), `CompleteP` $L^{-1}$ residual scaling, MLM unembed $\sigma = 0.02/\sqrt{d}$ ($\mathcal{L}_0 = \ln 32768 = 10.3972 \pm 0.01$ nats), Kosson rotational equilibrium $\omega^* = u\sqrt{\eta/(2\lambda)}$.
   - Keep `Dion3` Gram Newton-Schulz $X X^\top$ in **`float16`/`f32`** (`t=3` restart, `ZEALOT_DION3_COEFFS = [(3.75, -5.25, 2.5), (1.875, -1.25, 0.375) x2]`, `MeqMuon` row equilibration, cautious WD `u*w >= 0`) — **never `bfloat16`**.
   - **Incremental StableHLO Rule (`b0f9b5f4a4`):** Modular sub-functions `<= 200` lines/turn with canonical 2D `stablehlo.gather`/`scatter` forms for TPU outer-loop / anchor compilation.
3. **Pre-Flight Forensics & Hardware Integrity (`Ch. 317`, `Ch. 325`, `#14688`):**
   - Every worker binary must pass the **Ch. 325 25-bug `PreflightGateReceipt`** (label shift, norm WD, packed cross-doc mask bleed, `BF16` `pos > 256` RoPE truncation, deterministic reduction) before joining a run.
   - Every worker executes a **250-step Silent Data Corruption (`SDC`) matmul canary** (`Ch. 317`) and honors `#14688` macOS Metal flock (`/tmp/psionic-metal-heavy.lock`), `>= 35 GiB` APFS swap floor, `<= 78%` wired+compressor ceiling, AC-only power, and `<= maxGpuTempC` (`80°C`).
4. **Byzantine Defense & Automated Quarantine (`Ch. 273`, `Ch. 274`, `OO-16`):**
   - Outer-loop rejects stale `parent_gen` (`cur_gen - worker_gen > 2`), damps delayed pseudo-gradients by `1 / (1 + staleness)`, runs VRF micro-batch replay (`train-verify.coax`, issuing `PA_VERDICT_STRIKE` + withholding payout on fraud), filters up to `f < N/3` poisoned/sign-flipped deltas via coordinate-wise trimmed-mean / Multi-Krum (`max_rel_delta <= 0.05`), projects adapter updates onto `FP64` null-space (`max||AU||_F < 1e-7`), and gates promotion on `SO-09` `Zealot-MicroBench` + `DEAD-TB-009` + `Ch. 274` Gates before signing `psionic-tensor-manifest-v1` (`Ch. 333`).
5. **Apache-2.0 Clean-Room Fencing, Ch. 247 Blindness & 100% OpenAgents API Routing:**
   - Soft teacher logits merged into redistributed `OpenAgents/zealot-*` weights come **exclusively** from Apache-2.0/MIT-clean sources (`openagents/pq4a`, `openagents/psionic-deepseek-v41-1214`, `Gemma 4`, plus deterministic binary verifiers) routed strictly through `https://openagents.com/api/v1`.
   - `ExposureLedger` (`ZLR1`, `0` leaks) screens every distributed shard and bug slice; `tb41_confirm` and `tb41_vault` remain strictly sealed (`Ch. 247`).
6. **Two-Rail Economic & Zero-Core Purity Invariants (`AGENTS.md`, `CPL-EARN-01..06`):**
   - Zero presence pay; zero LLM-determined payout amounts; local Wasm `secret-scrub.coax` + `scanAtifForSecrets` (`422` fail-closed); idempotent RFC-4122 UUIDv5 Spark settlement (`payout_in_flight` fencing, `K=3` un-rolled-back survival release for DiLoCo gradients); USD-only v1 Web/Desktop UI vs. Spark L2 sats in `psionic-code >= 0.5.0`; `0` bytes in `local-psionic` (`verify:purity`) and `0` Turn-0 `Snapshot A` KV regression (`CPL-EARN-05`).

---

## 4. Sequenced Execution Plan (`Waves 0 → 4`)

**Coordination Boundary With Active Zealot v1 Run (`#15003`):** The concurrent Zealot v1 agent owns `ZL-01` (`psionic#1293`), `ZL-03` (`#14999`), `ZL-04` (`psionic#1295`), and `ZL-05` (`#15000`) to ship the **first** centralized `zealot-base-96m-v1` and `zealot-gate-96m-q8-v1` checkpoints. Waves 0–1 below have **zero file overlap** with `ZL-01`/`ZL-03` and begin immediately, so the distributed network is **warm, verified, and ready to train `Zealot v1.x`, `Zealot-Select`, `Zealot-Span`, and `Dragoon-Draft-160M`** the moment `ZL-04`/`ZL-05` freeze!

### Wave 0 (Immediate · Weeks 1–2): Phase `E3a` — Lane 4 Reproducible Bug Reports (`/earn bug`) as Zealot Hard-Negative Feeder
**Goal:** Ship the fastest, lowest-risk second live Earn Mode lane while harvesting real-world scrubbed `ATIF-v2.0` failure slices directly into Zealot's hard-negative calibration corpus.

1. **Wire Contract:** Add `protocols/proto/coder/bug-report-v1.json` (`openagents.bug-report.v1`) and register it in `protocols/proto/registry.json` (`./vendor/coax/coax/web/tool.sh wire-check`). Fields: `faultSignature` `(errorCode, normalizedStackTop3, subsystem)`, `atifSlice` (`[-3..+1]` steps), `so09Frame` (`<= 4 KB` `DecisionReplayFrame`), `psionicCodeVersion`, `buildProfile`, `osGpuFingerprint`, `reproCommand`, `scrubReceiptSha256`.
2. **Client Tool & CLI (`apps/psionic-code/src/earn/`):**
   - Implement `earn_export_bug_slice` in `earnTools.ts` and `/earn bug` / `psi earn bug` surface (gated behind `earn.json` `lanes.bugReports.optInWhenLive` + `EarnApprovalTokenVault`).
   - Run mandatory local `secret-scrub.coax` Wasm + `scanAtifForSecrets` + `scrubBip39MnemonicsInText` + `ExposureLedger` check before previewing or submitting.
3. **Server Ingestion, Dedupe & Clean-Room Reproducer (`apps/web/` + `~/work/openagents.com` Convex-before-Vercel):**
   - Add `POST /api/v1/earn/bug-reports` + Convex `earnBugReports` table (`faultSignature` unique index).
   - Fail closed (`422`) on any surviving secret; pay `0 sats` on duplicate or non-reproducible reports; run isolated `--network=none` clean-room reproducer and settle `50–500 sats` via Spark L2 (UUIDv5 idempotent) only upon deterministic fault reproduction (escalating security/custody findings to Sovereign Auditor Carol).
   - Export verified, scrubbed `SO-09` frames automatically into `evals/zealot-gate/fixtures/hard-negatives.jsonl` (screened by `ExposureLedger`).
4. **Exit Gate:** Tear PBT/DST conservation & dedupe tests (`0` pay on dup/unrepro, `422` on planted secret), `verify:purity`, Convex staging+prod deploy, and **1 real live mainnet Spark L2 bug-bounty receipt** before flipping Lane 4 `[SOON]` → `[LIVE]`.

---

### Wave 1 (Weeks 2–4): Phase `E2a` — Owner-First Compute Governor + Distributed Zealot Rollout, Validator & BEP-52 Network (`Tassadar W4` Reborn)
**Goal:** Stand up the distributed worker/validator network *before* moving gradients across the WAN — reusing the proven Tassadar `W + V` loop to generate verified Zealot training data, validate `SO-09` replays, and seed BEP-52 datasets/checkpoints across heterogeneous devices.

1. **Shared Owner-First Compute Governor (`packages/agent/src/earn/computeGovernor.ts`):**
   - Single Effect v4 service consumed by both `apps/psionic-code` and `apps/desktop` (synced with `~/.openagents/earn/earn.toml` and `~/.openagents/psionic-code/earn.json`).
   - Enforces: `onlyOnAc` (`pmset`/`/sys/class/power_supply`), GPU temp `<= maxGpuTempC` (`80°C`), idle timer (`gpuIdleAfterSec`), `#14688` `/tmp/psionic-metal-heavy.lock` + swap/wired-RAM ceilings, and **`< 5 ms` preemption abort** whenever local `PsionicEngine` starts a turn or receives interactive input (`LOCAL > TRUSTED > MESH`).
2. **CLI & Concierge Wiring (`apps/psionic-code/src/earn/`):**
   - Implement `earn_probe_compute_readiness` (exact hardware tier `Tier 0 / Tier 1 / Tier 2`, available VRAM/RAM, Metal/CUDA driver, `openagents-swarm` status, expected role).
   - Add `psi earn compute status | start | stop` (`--role validator | rollout | seed | train | auto`).
3. **Three Deterministically Verifiable Distributed Job Classes (Zero Presence Pay):**
   - **Class A — Tier-0 Validator Replay (`W + V`):** Nodes claim signed `SO-09` `DecisionReplayFrame` batches, `Ch. 234` `<exec_return>` spans, `IR7` logprob commitments, or `ExposureLedger` shard audits and return signed verdicts (`5–50 sats`/batch).
   - **Class B — Tier-1 Verified `W4` Zealot Rollout Workers:** Idle Metal/CUDA nodes execute sandboxed (`--network=none`, read-only rootfs, CPU/mem/timeout caps) coding/harness trajectories using `local/pq4a`, filter via group-relative advantage (`1 <= n_pass < G`, `loss_mask = 0` on tool outputs, deterministic test exit-0 oracle), and submit `tw_admit_shard`-admitted hard-negative & `<|cand|>` training shards for `Zealot v1.x` / `Dragoons`.
   - **Class C — BEP-52 Corpus & Checkpoint Seeding (`openagents-swarm`):** Seed `ExposureLedger`-verified Zealot dataset shards and `FeZealotQ8` (`95.2 MB`) checkpoints over PirateFace `BEP-52` + NostrFace `NIP-35`, settling verified Merkle chunk proofs.
4. **Exit Gate:** Tear DST `< 5 ms` preemption & `W + V` conservation tests (`PA_VERDICT_STRIKE` withholds cheater share and pays honest validator), 3-node heterogeneous E2E (`Mac` + `Linux CUDA` + `CPU Validator`), and live Spark L2 `W + V` settlement receipt.

---

### Wave 2 (Weeks 4–8): Phase `E2b` — Distributed `W5` DiLoCo Training of `Zealot v1.x`, New Castes & `Dragoons` + Idle `OACI PQ2` Inference
**Goal:** Turn the verified Wave 1 Pylon fleet into a live **Byzantine-resilient distributed Zealot trainer** AND offload Cloud inference spend (`oa-conf-h100-3`).

1. **Step 2.1 — Local Metal 4 & CUDA Inner-Loop Worker (`psionic-zealot-train`):**
   - Package `vendor/psionic` `fast-encoder.coax` backward pass + `Dion3` / `BF16+SR` AdamW (`6 B/param`) + `O(1)` 4-round Feistel shard reader (`Ch. 318`) + `Ch. 325` 25-bug `PreflightGateReceipt` + `250`-step `SDC` canary into the local worker invoked by `psi earn compute --role train`.
   - Execute `H = 200..500` inner steps on leased `ExposureLedger`-verified shards, compress pseudo-gradients via **`SparseLoCo` (top-10% + local error feedback) or `INT8` (`12–95 MB`)**, sign with the node's `NIP-06` key (`parent_gen`, `parent_sha`, VRF seed commitment), and publish delta via BEP-52 / signed upload.
2. **Step 2.2 — Byzantine Outer-Loop Aggregator & Automated Promotion (`OO-16` Wired to Zealot):**
   - Run lightweight outer-loop coordinator (on a single Cloud anchor / ephemeral Spot TPU `v6e-8` / `psionic-rtx6000-pylon`) calling `#authority` `vendor/psionic/psionic/lib/peer/{train-verify,quarantine-opt,release-promote}.coax`:
     - Enforce `cur_gen - worker_gen <= 2` + `1 / (1 + staleness)` damping.
     - Dispatch VRF micro-batch spot checks to Tier-0/1 Validators (`PA_VERDICT_STRIKE` on mismatch).
     - Aggregate honest deltas via `Ch. 273` coordinate-wise trimmed-mean / Multi-Krum (`f < N/3` Byzantine tolerance, `max_rel_delta <= 0.05`) + Nesterov outer momentum (and `FP64` null-space projection for continual `v1.x` updates).
     - Gate every outer checkpoint on **`SO-09` `Zealot-MicroBench` (`< 20 ms`) + `DEAD-TB-009` + `Ch. 274` Gates** before signing `psionic-tensor-manifest-v1` (`Ch. 333`), publishing to BEP-52 swarm + Hugging Face, streaming aggregate progress to `/openagents/psionic-zealot` (`ZealotEvalWorkbench`), and releasing **`K=3` un-rolled-back survival payouts** over Spark L2!
3. **Step 2.3 — Target Model Progression (Start Small, Scale Cleanly):**
   - **Run A (Warm-Start):** Continual `Zealot v1.x` recalibration + new specialist castes (**`Zealot-Select`**, **`Zealot-Span`**) via `W5` head/LoRA DiLoCo (`6–24 MB` deltas, lowest risk).
   - **Run B (Full-Model Midtraining / Distillation):** Distributed `4K` `ZL-02` midtraining & `ZL-04` multi-head + `FeQ8` QAT distillation on `zealot-base-96m` (`19–48 MB` `SparseLoCo` deltas).
   - **Run C (From-Scratch Distributed Pretraining):** From-scratch `Zealot v2` (`MatFormer` `96M` + `62M` Ultra-Lite, optional `Engram` table) and Phase-2 **`Dragoon-Draft-160M`** (`DFlash`/`MTP` speculative drafter) across 100+ consumer Macs and NVIDIA GPUs.
4. **Step 2.4 — Idle `OACI PQ2` (`0x0301`) Confidential Swarm Inference:**
   - Co-schedule blind `OACI PQ2` inference turns (`apps/web/src/server/lib/oaciSwarmDispatch.ts`, `PLANE_3_PYLON_SWARM`) under the exact same owner-first `< 5 ms` governor so community GPUs also earn sats serving encrypted inference and reduce centralized GCP H100 spend.
5. **Exit Gate:** Live 4-node heterogeneous DiLoCo round (`3` honest Metal/CUDA peers + `1` injected sign-flip/poison Byzantine peer) proving poisoner rejection + `PA_VERDICT_STRIKE`, outer checkpoint passing `SO-09` + `DEAD-TB-009` + `Ch. 274`, `< 3 s` BEP-52 propagation, and `K=3` survival Spark L2 payout (`real_bitcoin_moved = true`), flipping Lane 2 `[SOON]` → `[LIVE]`.

---

### Wave 3 (Weeks 8–10): Phase `E3b` — Lane 3 GitHub Issue Bounties (`NIP-MKT` `kind:30192`)
**Goal:** Reuse Wave 0's clean-worktree reproduction gate and Wave 1's `W + V` Spark escrow to open a two-sided GitHub issue marketplace inside `/earn`.

1. **Discovery & Stack Filtering:** Add `NIP-MKT` (`kind:30192`) bounty feed reader + `earn_list_bounties` concierge tool filtered to local stack (`Coax`, `Effect v4`, `Metal/CUDA`, `OpenTUI`) showing exact Spark-escrowed sats, acceptance commands, and expiry.
2. **Two-Sided Verified Flow:**
   - *Triage supply (`25–500 sats`):* deterministic reproduction bundle (`repoUrl`, `baseCommitSha`, failing test diff, `secret-scrub.coax`) verified in a clean worktree + deduplicated before payout.
   - *Patch supply:* `enter_worktree` isolation + Spark escrow release (`kind:3191` / Share-2 release) strictly after PR merge + held-out verification pass.
3. **Exit Gate:** Tear PBT/DST escrow conservation tests + live Spark L2 payout on a real merged bounty PR, flipping Lane 3 `[SOON]` → `[LIVE]`.

---

### Wave 4 (Weeks 10–12): Phase `E4` — Lane 5 Psionic Optimization (`/earn optimize`, `/rsi` Vault & `PLG-06` Royalties)
**Goal:** Monetize measurable ML/kernel/harness wins (including faster Zealot `FeQ8` SIMD/CoreML kernels, better `SparseLoCo` compression, and `TB 4.1` harness improvements).

1. **`/earn optimize` Workflow:** Wire `psionic-bench.mjs`, `evals/inference-bench/` (`IE-09`), `evals/zealot-gate/run-microbench.ts`, and `evals/terminal-bench/` (`ABBA` Rung 1–3) into an opt-in submission flow verifying `4-level` lossless kernel parity + interleaved `ctl -> cand -> ctl` tok/s or `TB 4.1` 95% Wald CI wins against blind `Vault` / `ext-eval-v2`.
2. **Transitive Royalties (`PLG-06`):** Verified promotions mint signed `NIP-EVAL` (`kind:3189`) attestations wired into `AuthorRoyaltySweeper` ([`pluginClearingRoutes.ts`](../../apps/web/src/server/routes/pluginClearingRoutes.ts)) for exact-conservation `70/20/10` transitive Spark L2 payouts.
3. **Exit Gate:** Paired `ctl -> cand -> ctl` + blind `Vault` promotion minting `NIP-EVAL` (`3189`) + live `AuthorRoyaltySweeper` Spark L2 settlement, flipping Lane 5 `[SOON]` → `[LIVE]`.

---

## 5. Decomposition of `#14985` Into Tracked Child Milestones

When kicking off implementation, decompose [`#14985`](https://github.com/OpenAgentsInc/openagents/issues/14985) into five focused, independently shippable child issues executed in strict wave order:

| Order | Child Milestone | Target Repo(s) | Dependencies | Key Artifact / Proof |
| :---: | :--- | :--- | :--- | :--- |
| **1** | **Wave 0 (`E3a`):** Lane 4 Reproducible Bug Reports (`/earn bug` + Zealot Hard-Negative Pipe) | `openagents` + `openagents.com` | None (ready now) | `openagents.bug-report.v1` + `earn_export_bug_slice` + `422`/dedupe/repro Tear tests + live Spark receipt |
| **2** | **Wave 1 (`E2a`):** Owner-First Compute Governor + Distributed Zealot Rollout, `SO-09` Validator & BEP-52 Network | `openagents` + `psionic` | `ZL-00` (done) | `< 5 ms` preemption DST + 3-node heterogeneous `W + V` Spark payout |
| **3** | **Wave 2 (`E2b`):** `W5` DiLoCo Distributed Training (`Zealot v1.x` / New Castes / `Dragoons`) + Idle `OACI PQ2` Inference | `psionic` + `openagents` + `openagents.com` | Wave 1 + `ZL-04`/`ZL-05` freeze (`#15003`) | 4-node (`3` honest + `1` Byzantine) DiLoCo round → `SO-09`/`Ch. 274` promotion → `K=3` Spark payout |
| **4** | **Wave 3 (`E3b`):** Lane 3 GitHub Issue Bounties (`NIP-MKT` `kind:30192` + `enter_worktree`) | `openagents` + `openagents.com` | Wave 0 reproducer | `earn_list_bounties` + Tear escrow conservation + live merged bounty payout |
| **5** | **Wave 4 (`E4`):** Lane 5 Psionic Optimization (`/earn optimize`, `/rsi` Vault & `PLG-06` `70/20/10` Royalties) | `openagents` + `psionic` | Wave 2 + `PLG-06` (done) | `ctl -> cand -> ctl` + `NIP-EVAL` (`3189`) + live `AuthorRoyaltySweeper` payout |
