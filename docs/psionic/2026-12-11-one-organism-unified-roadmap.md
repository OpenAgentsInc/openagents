# The "One Organism" Master Roadmap: Unified Execution Order, Parallelism DAG & Complete Issue Specifications (`OO-01`–`OO-22`)

**Date:** 2026-12-11  
**Status:** Canonical Unified Execution Plan & Tracked GitHub Issue Specifications  
**Master Program Tracking Epic:** [`OpenAgentsInc/openagents#14665`](https://github.com/OpenAgentsInc/openagents/issues/14665) *(paired with Round-2 Inference Epic [`openagents#14655`](https://github.com/OpenAgentsInc/openagents/issues/14655))*  
**Supersedes / Unifies:** Sequences all remaining items from [Round-2 Inference Engineering (`IE-01..IE-20`)](./2026-12-11-inference-engineering-psionic-strategy.md), [Hybrid Cloud & Swarm Audit (`DM-01..DM-11`)](./2026-12-11-distributed-inference-training-mesh-tassadar-audit.md), Surgical LoRA (`psionic#1211`, `#1212`), and Sarah Local/Cloud Voice (`openagents#14635`, `#14637`, `#14639`, `#14649`) into **one single dependency-ordered, collision-free program** (100% native OpenAgents `@coax/p2p` + `OACI` + `NIP-PYLON` stack; zero direct external `Mesh-LLM` integration).  
**Stage 1A Delegation Pack (COMPLETED & SHIPPED `826e61947c`, `7e8c72035a`, `b8b6b30137`):** [`docs/psionic/delegation/stage1a-3lanes/README.md`](./delegation/stage1a-3lanes/README.md) ([`#14658`](https://github.com/OpenAgentsInc/openagents/issues/14658), [`#14659`](https://github.com/OpenAgentsInc/openagents/issues/14659), [`#14660`](https://github.com/OpenAgentsInc/openagents/issues/14660) — all closed)  
**Complete Multi-Wave Delegation Hub (`Waves R1–R5`, All 30 Open Issues & 18 Launch Prompts):** [`docs/psionic/delegation/README.md`](./delegation/README.md) ([`Wave R1`](./delegation/wave-r1-5lanes/README.md) · [`Wave R2`](./delegation/wave-r2-4lanes/README.md) · [`Wave R3`](./delegation/wave-r3-3lanes/README.md) · [`Wave R4`](./delegation/wave-r4-3lanes/README.md) · [`Wave R5`](./delegation/wave-r5-3lanes/README.md))  
**Stage 2A Swarm Delegation Pack (Wave R1 Lanes `R1-L1..L3`):** [`docs/psionic/delegation/stage2a-swarm-3lanes/README.md`](./delegation/stage2a-swarm-3lanes/README.md) ([`oa#14661`](https://github.com/OpenAgentsInc/openagents/issues/14661) `OO-07`, [`psionic#1242`](https://github.com/OpenAgentsInc/psionic/issues/1242) `OO-11`, [`oa#14663`](https://github.com/OpenAgentsInc/openagents/issues/14663) `OO-17`)  
**Baselines:** `OpenAgentsInc/openagents` `origin/main` @ `25175238fe` · `OpenAgentsInc/psionic` `origin/main` @ `4e09cfc9`

> [!IMPORTANT]
> **Executive Scheduling Verdict — When Does "One Organism" Work Start?**
> **Immediately (Stage 1A starts *now*, parallel to the final 2 active Wave 1 lanes; Stage 1B fires the hour Wave 1 finishes) — NOT after Wave 4.**
>
> Waiting until after Waves 2–4 to integrate Distributed Swarm Inference, `OACI PQ1–PQ3`, `QSplit`, and Tassadar/DiLoCo would force us to rewrite `oa-fleet-router` (`IE-13`), `pylon-audit.coax` (`IR7`), and `<tool_call>` grammar skip (`IE-11`) twice, while leaving consumer Mac/RTX Pylons idle during kernel work. Instead:
> 1. **Start Now (`Stage 1A`: `OO-01..OO-03`):** All `psionic` crypto/tier prerequisites (`#1213`–`#1216`, `#1227`, `#1229`, `#14555`, `#14645`) are **already merged on `main`**, and `OO-01..OO-03` touch `openagents` gateway/agent/daemon files with **0% overlap** against active Wave 1 Lane 1 (`qwen4-tpu-*`) and Lane 3 (`qwen4-cuda.c`).
> 2. **Lock the Canonical Spine Immediately Post-Wave-1 (`Stage 1B`: `OO-04..OO-06`):** As soon as Lane 1 (`v15_L11_24`) and Lane 3 (`IE-05`) merge, we bake the canonical `v15` `psionic-tensor-manifest-v1` base checkpoint (`OO-04`), enable CUDA `SGMV` + TPU `G1/G2` per-slot LoRAs (`OO-04`, `OO-05`), and wire in-engine Tassadar `<exec_call>` `exec-vm-v1` (`OO-06`) **before** Wave 2 Tensor Core kernels and Wave 3 Speculation build on top of them.
> 3. **Run Cloud Silicon Kernels & Swarm/Tassadar/DiLoCo in Lockstep Parallel (`Stages 2–4`):** Every subsequent stage runs `5–6` zero-collision parallel lanes pairing datacenter `FP8`/`NVFP4`/`DFlash2`/`TPU` engineering with Swarm `IR7` + `NIP-XP`, W4 Rollouts, W5 DiLoCo → `oa-serve-asia` Quarantine, and Dual-Ledger (`USD` v1 UI / headless `Spark`) settlement.

---

## 1. Six Hard Prerequisite & Parallelism Laws

Every ordering decision in `OO-01..OO-22` obeys six non-negotiable engineering dependencies:

1. **Law 1 — Lock One Canonical `v15` Merkle Root (`OO-04`) Before Wave 2 Kernels, Regional Mirrors & DiLoCo:**
   `OO-04` (`psionic#1228` `IE-03` + `#1216` manifest) must wait for Stage 0 Lane 1 (`v15_L11_24` `7/7` Spellbreaker) + Lane 3 (`IE-05`) and **must precede** `OO-08` (`FP8`), `OO-09` (`NVFP4`), `OO-10` (regional GCS mirrors), and `OO-16` (DiLoCo `parent_sha`). Every Cloud replica, `OACI` `openagents.att.v2` quote, `IR7` weight-row check, and DiLoCo worker lease must anchor to the exact same `model_merkle_root`.
2. **Law 2 — Control Plane, `OACI` Envelopes & Pylon Daemons Run 100% Parallel to GPU/TPU Kernel Lanes:**
   Router policy (`runtime/gateway/`, `oaFleetRouter.ts`), client/gateway `OACI` sealing (`packages/agent/`), Tailscale/Pylon `host-infer.coax` (`apps/daemon/`), `NIP-XP` reputation (`SwarmXpRewardsService.ts`), W4 rollout harvesting (`apps/cli/pylon-executor.coax`), and Spark/USD settlement (`runtime/pay/`, `pylon-settle.coax`) touch **zero** lines of `qwen4-cuda.c` or `qwen4-tpu-serve.cc`. Running them in parallel cuts total program calendar time in half.
3. **Law 3 — Land In-Engine Tassadar `<exec_call>` (`OO-06`) *Before* Wave 3 `<tool_call>` Skip (`OO-12`) & W4 Rollouts (`OO-15`):**
   Installing the `<exec_call>...<exec_return>` inline `exec-vm-v1` decode hook (`OO-06`) right after Stage 0 lets `OO-12` (`IE-11` deterministic XML scaffolding skip + N-gram drafter) accelerate **both** `<tool_call>` and `<exec_call>` tags in one unified pass, and ensures W4 Pylon rollouts (`OO-15`) emit real `Ch 234`-replayable `<exec_return>` spans from Day 1.
4. **Law 4 — Every New Low-Precision (`FP8`/`NVFP4`) or Speculative Fast Path Must Calibrate `IR7` Before Swarm Admission:**
   `OO-07` activates live `IR7` (`pylon-audit.coax`) + `NIP-XP` (`3193`/`3194`) immediately on already-calibrated `Q4_K_M`, `Q8_0`, and TPU `s8` backends. When `OO-08` (`Hopper FP8`), `OO-09` (`Blackwell NVFP4`), and `OO-13`/`OO-20` (`MTP`/`DFlash2`) land, each PR must record its `IR7` top-128 tolerance profile (and hash target-verifier logits during speculative verify) before `FP8`/`NVFP4` Pylons admit onto `PLANE_3_PYLON_SWARM`—preventing false `PA_VERDICT_STRIKE` slashes on `RTX 5090` / `PRO 6000` Pylons.
5. **Law 5 — Strict Single-Writer Discipline on `qwen4-cuda.c` and `qwen4-tpu-serve.cc`:**
   - **CUDA spine:** `Stage 0 Lane 3 (IE-05)` → `OO-04 (IE-03 SGMV)` → `OO-08 (IE-07 sm_90 FP8 in isolated qwen4-cuda-fp8-sm90.cu)` + `OO-09 (IE-08 sm_120 NVFP4 in isolated qwen4-cuda-nvfp4-sm120.cu)` → `OO-13 (IE-10 K(C) & multi-slot MTP)` → `OO-20 (IE-12 DFlash2 B=8)`.
   - **TPU spine:** `Stage 0 Lane 1 (IE-18)` → `OO-05 (IE-17 G1/G2 + per-slot LoRA + /metrics)` → `OO-14 (IE-19 B<=4 MTP + N-gram)` → `OO-21 (IE-20 V2 0.0s zero-flip daemon)`.
6. **Law 6 — Launch Cloud+Swarm DiLoCo (`OO-16`) on the Shipped V1 `< 35s` TPU Supervisor First; Do V2 `0.0s` Daemon (`OO-21`) Last:**
   `oa-serve-asia` (`v6e-8`) already runs 24/7 `TRAIN_PRIMARY` with verified `33.3s` spillover flips (`psionic@9b32a83b`). Wiring Pylon W5 DiLoCo deltas → `Ch 273` Byzantine trimmed-mean → `80`-site `FP64` null-space → `B=128` `IE-09` gate → `Ch 274` Quarantine (`OO-16`) on V1 delivers the complete self-improving loop in Stage 3 without blocking on `IE-20`; `OO-21` (`IE-20`) then drops reload overhead `21.3s → 0.0s` cleanly once all TPU serving & training graphs are frozen.

---

## 2. Unified Dependency DAG & Master Execution Matrix (`OO-01`–`OO-22`)

```mermaid
flowchart TD
    subgraph S0 ["Stage 0 — Active Wave 1 Finishers (In Flight Now)"]
        S0A["#0A: Lane 1 (psionic#1238 IE-18 + #1211/#1212 v15_L11_24)"]
        S0B["#0B: Lane 3 (psionic#1230 IE-05 RTX PRO 6000 Tier 0-1)"]
    end

    subgraph S1 ["Stage 1 — The One-Organism Spine (1A Starts NOW; 1B Starts Hour S0 Merges)"]
        OO01["OO-01 (1A): 4-Plane oa-fleet-router v2 (#14647)"]
        OO02["OO-02 (1A): OACI PQ2/PQ3 Upgrade & 3-Hop Blind Swarm Dispatch"]
        OO03["OO-03 (1A): Multi-Mesh host-infer.coax + QSplit + <5ms Pylon"]
        OO04["OO-04 (1B): Pre-Merged v15 Root + #1216 Manifest + CUDA SGMV (#1228)"]
        OO05["OO-05 (1B): TPU G1/G2 Prefix Pool + Per-Slot LoRA + /metrics (#1237, #14646)"]
        OO06["OO-06 (1B): In-Engine Tassadar exec-vm-v1 <exec_call> Loop"]
    end

    subgraph S2 ["Stage 2 — Tensor Core Roofline + Verified Public Mesh & Multi-Zone Fleet"]
        OO07["OO-07: Live IR7 Audit + BEP 52 Row Open + Canaries + NIP-XP (3193/3194)"]
        OO08["OO-08: Hopper sm_90 FP8 wgmma/TMA + FA-3 + FP8 IR7 Calib (#1231)"]
        OO09["OO-09: Blackwell sm_120 NVFP4/MXFP8/PDL + FA-4 + NVFP4 IR7 Calib (#1232)"]
        OO10["OO-10: Live Multi-Zone Self-Healing GPU Fleet & <45s GCS Mirrors (#14648)"]
        OO11["OO-11: Mode S2 Low-RTT >=70B Splits & Mode S3 WAN mesh-moa"]
    end

    subgraph S3 ["Stage 3 — Speculation + Distributed W4 Rollouts, W5 DiLoCo & Dual-Ledger Money"]
        OO12["OO-12: Zero-Model N-Gram/AST + <tool_call>/<exec_call> Skip (#1235)"]
        OO13["OO-13: Batch-Adaptive K(C) & Multi-Slot (C=2..4) CUDA MTP (#1234)"]
        OO14["OO-14: Cloud TPU B<=4 MTP + N-Gram Speculation (#1239)"]
        OO15["OO-15: Pylon W4 Sandboxed Rollout & Tassadar Ch 234 Trace Factory"]
        OO16["OO-16: Hybrid W5 DiLoCo Swarm + oa-serve-asia Null-Space & Ch 274 Quarantine"]
        OO17["OO-17: Live Dual-Ledger Settlement (v1 USD Credits + Headless Spark N-Leg)"]
    end

    subgraph S4 ["Stage 4 — Apex Throughput, Zero-Flip TPU Daemon, Multimodal Voice & TCO"]
        OO18["OO-18: Sarah CSM-1B Prosody Surgery & Persona Vectors (#14637, #14635, #14639)"]
        OO19["OO-19: Co-Located GCP WebSocket Voice Cluster & VLM Prefix Cache (#14649)"]
        OO20["OO-20: DFlash2 B=8 Parallel Drafter + Warp-Ballot MoE Dedup (#1236)"]
        OO21["OO-21: V2 Single-Process 0.0s Zero-Flip TPU Daemon (#1240)"]
        OO22["OO-22: Unified Cloud+Swarm Weekly TCO & Standby Wakeup Controller"]
    end

    S0A --> OO04 & OO05 & OO06
    S0B --> OO04 & OO06
    OO01 & OO02 & OO03 --> OO07 & OO11
    OO04 --> OO07 & OO08 & OO09 & OO10 & OO16
    OO05 --> OO14 & OO16
    OO06 --> OO12 & OO15
    OO08 & OO09 --> OO10 & OO13
    OO11 & OO07 --> OO15 & OO17
    OO15 --> OO16
    OO12 & OO13 --> OO20
    OO14 & OO16 --> OO21
    OO01 & OO10 & OO16 & OO17 --> OO22
```

### Master Ordered Execution Table (`#0A/#0B` + `OO-01`..`OO-22`)

| Order | Stage & Timing | Parallel Lane | Repo | GitHub Issue | Deliverable Title | Hard Prerequisites | Exclusive Write / Hardware Scope |
|---:|---|---|---|---|---|---|---|
| **`#0A`** | **Stage 0** *(Active Now)* | W1-L1 | `psionic` + `oa` | `psionic#1238`, `#1211`, `#1212` | Cloud TPU `--think-budget`, ITL prefill, disconnect abort & `v15_L11_24` `7/7` champion | None *(running in `35ba13b3`)* | `qwen4-tpu-*`, `lib/tpu/*`, `oa-serve-us/asia` |
| **`#0B`** | **Stage 0** *(Active Now)* | W1-L3 | `psionic` | `psionic#1230` (`IE-05`) | RTX PRO 6000 (`sm_120`) Tier 0–1 unlocks (`L2 dvocab` + `188`-SM MoE `dp4a`) | None *(running in `99a5e500`)* | `qwen4-cuda.c`, `qwen4/kernels.coax`, `oa-conf-g4-lane3` |
| **`OO-01`** | **Stage 1A** *(Start NOW)* | S1A-L1 | `openagents` | [`oa#14658`](https://github.com/OpenAgentsInc/openagents/issues/14658) *(+ `oa#14647`)* | Unified 4-Plane `oa-fleet-router` v2 (`OWNED`, `CLOUD_TEE`, `CLOUD_TPU`, `PYLON_SWARM`) & `MeshService` integration | Shipped `550ba1bda5` + `#14555` | `runtime/gateway/fleet-router-policy.coax`, `oaFleetRouter.ts`, `MeshService.ts`, `inferenceRoutes.ts` |
| **`OO-02`** | **Stage 1A** *(Start NOW)* | S1A-L2 | `openagents` | [`oa#14659`](https://github.com/OpenAgentsInc/openagents/issues/14659) (`DM-02`) | Upgrade `oaciClient.ts` to `OACI PQ2` (`0x0301`) & wire `PQ3` 3-hop PQ-Sphinx `/openagents/infer/1` blind swarm dispatch | Shipped `psionic#1213`–`#1215` | `packages/agent/src/q/oaciClient.ts`, `e2ee-v3-oaci.ts`, `oaciSwarmDispatch.ts`, `apps/daemon/host-p2p.coax` |
| **`OO-03`** | **Stage 1A** *(Start NOW)* | S1A-L3 | `openagents` | [`oa#14660`](https://github.com/OpenAgentsInc/openagents/issues/14660) (`DM-03`) | Multi-mesh shared Pylon in `host-infer.coax` (`LOCAL > TRUSTED > MESH` + `< 5 ms` preemption + `QW4PMMAP`) & `QSplit` E2E | Shipped `#1213`, `IE-02`, `IE-04` | `apps/daemon/host-infer.coax`, `remoteQwen4Client.ts`, `seams.ts`, `desktopHostSwarmSync.ts` |
| **`OO-04`** | **Stage 1B** *(Post-S0 Hour 1)* | S1-L4 | `psionic` | [`psionic#1228`](https://github.com/OpenAgentsInc/psionic/issues/1228) *(+ `#1216` root)* | Pre-merged `v15_L11_24` flagship checkpoint, canonical `#1216` tensor-manifest root & CUDA-Graph `SGMV` multi-LoRA | `#0A`, `#0B` | `qwen4-cuda.c`, `psionic-manifest.c`, `oa-conf-h100-us-1` |
| **`OO-05`** | **Stage 1B** *(Post-S0 Hour 1)* | S1-L5 | `psionic` + `oa` | [`psionic#1237`](https://github.com/OpenAgentsInc/psionic/issues/1237) + [`oa#14646`](https://github.com/OpenAgentsInc/openagents/issues/14646) | Cloud TPU `G1/G2` (`377 GiB`/`1.4 TiB`) salted prefix pool, dynamic per-slot LoRA bank & unified TPU `/metrics` | `#0A` | `qwen4-tpu-serve.cc`, `lib/tpu/qwen4-serve-graph.coax`, `oa-serve-us/asia` |
| **`OO-06`** | **Stage 1B** *(Post-S0 Day 2)* | S1-L6 | `psionic` | [`psionic#1241`](https://github.com/OpenAgentsInc/psionic/issues/1241) (`DM-06`) | In-engine Tassadar `exec-vm-v1` exact-core decode loop (`<exec_call>` zero-round-trip + `Ch 234` receipt spans) | `#0A`, `#0B` | `psionic/lib/peer/executor-audit.coax`, `qwen4-serve.c`, `qwen4-tpu-serve.cc` *(post-`OO-05`)* |
| **`OO-07`** | **Stage 2** *(Weeks 2–3)* | S2-L1 | `psionic` + `oa` | [`oa#14661`](https://github.com/OpenAgentsInc/openagents/issues/14661) (`DM-05a`) | Live `IR7` top-128 Proof-of-Inference, BEP 52 VRF weight-row openings, blind canaries & `NIP-XP` (`3193`/`3194`) loop | `OO-01`..`OO-04` | `psionic/lib/mesh/pylon-audit.coax`, `SwarmXpRewardsService.ts`, `swarmXp.impl.ts` |
| **`OO-08`** | **Stage 2** *(Weeks 2–3)* | S2-L2 | `psionic` | [`psionic#1231`](https://github.com/OpenAgentsInc/psionic/issues/1231) (`IE-07` + `FP8` `IR7`) | Hopper `sm_90` native `FP8 (E4M3)` `wgmma` + TMA grouped-MoE, FlashAttention-3 & `FP8` `IR7` audit profile | `OO-04` | `qwen4-cuda-fp8-sm90.cu`, `qwen4-cuda.c` (`sm_90` dispatch), `oa-conf-h100-us-1` |
| **`OO-09`** | **Stage 2** *(Weeks 2–3)* | S2-L3 | `psionic` | [`psionic#1232`](https://github.com/OpenAgentsInc/psionic/issues/1232) (`IE-08` + `NVFP4` `IR7`) | Blackwell `sm_120`/`sm_100` native `NVFP4` + `MXFP8` + PDL, FlashAttention-4 & `NVFP4` `IR7` audit profile | `OO-04` | `qwen4-cuda-nvfp4-sm120.cu`, ephemeral `g4-standard-48` + consumer `RTX 5090` |
| **`OO-10`** | **Stage 2** *(Week 3)* | S2-L4 | `openagents` | [`oa#14648`](https://github.com/OpenAgentsInc/openagents/issues/14648) + [`oa#14647`](https://github.com/OpenAgentsInc/openagents/issues/14647) | Multi-zone active-active Confidential GPU fleet (`us-central1` + `us-south1` + `eu`), `< 45s` GCS mirrors & Day-5.5 Canary | `OO-01`, `OO-04` *(adopts `FP8`/`NVFP4` post-`OO-08/09`)* | `scripts/gcp-confidential-gpu/`, live GCP Confidential MIG/Flex fleet |
| **`OO-11`** | **Stage 2** *(Weeks 2–3)* | S2-L5 | `psionic` + `oa` | [`psionic#1242`](https://github.com/OpenAgentsInc/psionic/issues/1242) (`DM-04`) | Physics-gated multi-node serving: `Mode S2` low-RTT (`< 15–80 ms`) `>= 70B` stage/expert splits & `Mode S3` WAN `mesh-moa` | `OO-01`, `OO-02` | `psionic/lib/ergo/stage-run.coax`, `psionic/lib/route.coax`, `oaFleetRouter.ts` |
| **`OO-12`** | **Stage 3** *(Weeks 3–5)* | S3-L1 | `psionic` | [`psionic#1235`](https://github.com/OpenAgentsInc/psionic/issues/1235) (`IE-11` + `<exec_call>`) | Zero-model N-gram + workspace AST drafter & deterministic `<tool_call>` + `<exec_call>` scaffolding skip | `OO-06` | `psionic/lib/qwen4/ngram-ast-draft.coax`, `qwen4-serve.c` |
| **`OO-13`** | **Stage 3** *(Weeks 3–5)* | S3-L2 | `psionic` | [`psionic#1234`](https://github.com/OpenAgentsInc/psionic/issues/1234) (`IE-10` + `IR7` hook) | Batch-adaptive speculation `K(C, accept_rate)` & multi-slot (`C=2..4`) CUDA MTP with `IR7` verifier-logit binding | `OO-08`, `OO-09` | `qwen4-cuda.c`, `batch-scheduler.c`, `pylon-audit.coax` |
| **`OO-14`** | **Stage 3** *(Weeks 3–5)* | S3-L3 | `psionic` | [`psionic#1239`](https://github.com/OpenAgentsInc/psionic/issues/1239) (`IE-19`) | Cloud TPU batch-adaptive `blk.40` MTP (`K=2..3`) + N-gram / `<tool_call>` speculation at `B <= 4` | `OO-05`, `OO-06` | `lib/tpu/qwen4-serve-graph.coax`, `qwen4-tpu-serve.cc`, `oa-serve-us/asia` |
| **`OO-15`** | **Stage 3** *(Weeks 3–5)* | S3-L4 | `openagents` + `psionic` | [`oa#14662`](https://github.com/OpenAgentsInc/openagents/issues/14662) (`DM-07`) | Pylon W4 Verified Rollout, Cowork/Docker Sandbox & Tassadar `Ch 234` Trace Factory (`tw_admit_shard` → GCS/BEP 52) | `OO-03`, `OO-06`, `OO-07`, `OO-11` | `apps/cli/pylon-executor.coax`, `psionic/lib/pylon/executor-selfcheck.coax`, `training-window.coax` |
| **`OO-16`** | **Stage 3–4** *(Weeks 4–6)* | S3-L5 | `psionic` + `oa` | [`psionic#1243`](https://github.com/OpenAgentsInc/psionic/issues/1243) *(closes `#1212`)* | End-to-end Hybrid W5 DiLoCo Swarm Worker (`86.28 MiB` LoRA / `<exec_call>` router) + `oa-serve-asia` `80`-site Null-Space & `Ch 274` Quarantine | `OO-04`, `OO-05`, `OO-15` | `psionic/lib/peer/{train-verify,quarantine-opt}.coax`, `apps/cli/pylon.coax`, `BehavioralSurgeryMarketplaceService.ts` |
| **`OO-17`** | **Stage 3–4** *(Weeks 4–6)* | S3-L6 | `openagents` + `psionic` | [`oa#14663`](https://github.com/OpenAgentsInc/openagents/issues/14663) (`DM-10`) | Live Dual-Ledger Settlement: v1.0 UI Convex USD Credits + Headless Breez Spark / Lightning N-Leg Conservation (`c93b2e1d`) | `OO-01`, `OO-07` | `apps/cli/pylon-settle.coax`, `runtime/pay/`, `MeshService.ts`, `CreditLedgerService.ts` |
| **`OO-18`** | **Stage 4** *(Weeks 5–7)* | S4-L1 | `openagents` + `psionic` | [`oa#14637`](https://github.com/OpenAgentsInc/openagents/issues/14637), `#14635`, `#14639` | Sarah Voice Dataset & `CSM-1B` Behavioral Surgery (`zerosft-voice-prosody-ipo-nullspace-v1` + residual persona vectors) | Shipped `#14638` + `#0A` `family-registry.coax` | `psionic/lib/csm/`, `packages/voice/`, `docs/research/sarah/` |
| **`OO-19`** | **Stage 4** *(Weeks 5–7)* | S4-L2 | `openagents` | [`oa#14649`](https://github.com/OpenAgentsInc/openagents/issues/14649) (`IE-15`) | Co-located GCP WebSocket Voice cluster (`< 200 ms` STT, `< 150 ms` `FP8` Orpheus/Kokoro/CSM, `15 ms` SNAC) & VLM prefix cache | `OO-01`, `OO-18` *(optional)* | `apps/web/src/server/routes/`, GCP `L4` / `MIG` voice pool |
| **`OO-20`** | **Stage 4** *(Weeks 6–8)* | S4-L3 | `psionic` | [`psionic#1236`](https://github.com/OpenAgentsInc/psionic/issues/1236) (`IE-12`) | `DFlash2 B=8` parallel block drafter with warp-ballot `T=1..8` MoE expert dedup & `EAGLE-3` head-to-head | `OO-12`, `OO-13` | `qwen4-cuda.c`, `psionic/lib/qwen4/` |
| **`OO-21`** | **Stage 4** *(Weeks 6–8)* | S4-L4 | `psionic` | [`psionic#1240`](https://github.com/OpenAgentsInc/psionic/issues/1240) (`IE-20`) | V2 single-process zero-flip TPU daemon (`0.0s` `SERVE <-> TRAIN` & DiLoCo outer-step interleaving on `v6e-8` & `tpu7x`) | `OO-05`, `OO-14`, `OO-16` | `psionic/platform/qwen4-tpu-daemon.cc`, `lib/tpu/`, `oa-serve-asia` |
| **`OO-22`** | **Stage 4** *(SHIPPED — R5-L3)* | S4-L5 | `openagents` | [`oa#14664`](https://github.com/OpenAgentsInc/openagents/issues/14664) (`DM-11`, **CLOSED**) | Unified Cloud+Swarm Weekly TCO & `Standby` Pylon demand-wakeup controller (`IE-16` v2) | `OO-01`, `OO-10`, `OO-16`, `OO-17` | `runtime/gateway/tco-wakeup-policy.coax`, `fleetTcoWakeupController.ts`, `inferenceRoutes.ts`, `scripts/fleet-weekly-tco-report.ts` |

> **100% Tracked GitHub Issue Accounting (`36` Open Issues Across Both Repos — Zero Orphans):**
> - **Master & Wave Epics (`6`):** [`openagents#14665`](https://github.com/OpenAgentsInc/openagents/issues/14665) (One Organism Master Epic), `#14655` (Round-2 Inference Master), `#14651`–`#14654` (Waves 1–4).
> - **Prior Open `openagents` Issues (`7`):** `#14647` → `OO-01`/`OO-10`; `#14646` → `OO-05`; `#14648` → `OO-10`; `#14637`, `#14635`, `#14639` → `OO-18`; `#14649` → `OO-19`.
> - **Prior Open `psionic` Issues (`13`):** `#1238`, `#1211`, `#1212` → `#0A` (+ `OO-16` closes `#1212`); `#1230` → `#0B`; `#1228` → `OO-04`; `#1237` → `OO-05`; `#1231` → `OO-08`; `#1232` → `OO-09`; `#1235` → `OO-12`; `#1234` → `OO-13`; `#1239` → `OO-14`; `#1236` → `OO-20`; `#1240` → `OO-21`.
> - **Newly Minted One Organism Leaf Issues (`10`):** `openagents#14658` (`OO-01`), `#14659` (`OO-02`), `#14660` (`OO-03`), `psionic#1241` (`OO-06`), `openagents#14661` (`OO-07`), `psionic#1242` (`OO-11`), `openagents#14662` (`OO-15`), `psionic#1243` (`OO-16`), `openagents#14663` (`OO-17`), and `openagents#14664` (`OO-22`).

---

## 3. Complete Issue Specifications ("Blurbs") in Exact Execution Order

Every blurb below is self-contained and ready to paste directly into GitHub Issues or an agent delegation prompt.

---

### Stage 0 — Active Wave 1 Finishers *(Already Running — Let Finish Without Collision)*

- **`#0A` (`psionic#1238` + `#1211` + `#1212`, Active in `35ba13b3`):** Finishes Cloud TPU `--think-budget` `</think>` injection, ITL-fair `T=32/64/128` prefill pacing, `< 1 step` HTTP disconnect slot abort, and locks the `v15_L11_24` `7/7` Spellbreaker Surgical LoRA champion + `family-registry.coax`.
- **`#0B` (`psionic#1230` `IE-05`, Active in `99a5e500`):** Finishes RTX PRO 6000 (`sm_120`) Tier 0–1 unlocks (`Q4_S4` `dvocab` in `128 MB` L2 cache + `188`-SM `Q4_K`/`Q6_K`/`Q8_0` MoE `dp4a`, collapsing `755 → < 160` launches/step).

---

### Stage 1 — The "One Organism" Spine *(1A Starts Immediately; 1B Starts Hour Stage 0 Merges)*

#### `OO-01` · `[Stage 1A · Lane S1A-L1]` Unified 4-Plane `oa-fleet-router` v2 & Live Multi-Region Cutover
- **Repo & Issue:** `OpenAgentsInc/openagents` — [`openagents#14658`](https://github.com/OpenAgentsInc/openagents/issues/14658) *(extends [`openagents#14647`](https://github.com/OpenAgentsInc/openagents/issues/14647))* · **Delegation Brief:** [`lane-1-four-plane-fleet-router-oo01.md`](./delegation/stage1a-3lanes/lane-1-four-plane-fleet-router-oo01.md)
- **Timing & Dependencies:** **Start Immediately** (depends only on shipped `550ba1bda5` + `#14555`; **0% overlap** with `#0A`/`#0B`) · **Unblocks:** `OO-07`, `OO-10`, `OO-11`, `OO-17`, `OO-22`
- **Exclusive Scope:** `runtime/gateway/fleet-router-policy.coax`, `apps/web/src/server/lib/oaFleetRouter.ts`, `apps/web/src/server/lib/inferenceUpstreamDispatch.ts`, `apps/web/src/server/MeshService.ts`, `apps/web/src/server/routes/inferenceRoutes.ts`
- **Blurb / Specification:**
  - **Problem:** `oa-fleet-router` v0 (`550ba1bda5`) models only 3 centralized cloud tiers (`tee_gpu`, `tpu_us`, `tpu_asia`), leaving personal/team `@private` Tailscale nodes (`PLANE_0_OWNED`) and verified public OpenAgents Pylons (`PLANE_3_PYLON_SWARM`) disconnected from `/v1/chat/completions` and `/api/mesh/*`.
  - **Deliverables:**
    1. Upgrade `#authority` `runtime/gateway/fleet-router-policy.coax` (`0` surviving mutants, `#forall` exhaustive proof) from 3 tiers to **4 native OpenAgents compute planes**: `PLANE_0_OWNED` (local / `@private` Ed25519 & Tailscale), `PLANE_1_CLOUD_TEE` (`H100 TDX+CC`, `PRO 6000 SEV+CC`), `PLANE_2_CLOUD_TPU` (`oa-serve-us` primary + `< 35s` `oa-serve-asia` spillover), and `PLANE_3_PYLON_SWARM` (verified `NIP-PYLON` Mode-S1..S3 peers — zero external Mesh-LLM bridges).
    2. Enforce the **Zero Downgrade Law**: `--zdr`, `confidential/psionic-qwen4`, `> 32,768`-token prompts (`> 65,536` post-`OO-05`), and `@tier:tee` (`AtLevel == 4`) never admit onto `PLANE_2_CLOUD_TPU` or unattested `PLANE_3` peers.
    3. Wire `MeshService.ts` (`oa_live_...` API keys, `minTier`, Pylon registry, `SignedCacheAffinity` hints from `pylon-route-policy.coax`) directly into `oaFleetRouter.ts` Rendezvous prefix-affinity + LoRA-affinity + token-weighted queue scoring, routing `P1`/`P2` overflow when `oa-serve-us >= 80%` load to `oa-serve-asia` + `NIP-XP Level >= 2` Mode-S1 Pylons.
    4. Wire production `openagents.com` `/api/v1/inference` & `/api/mesh/v1/chat/completions` onto `oa-fleet-router` v2.
  - **Verification Gate:** `coax mutate runtime/gateway/fleet-router-policy.coax --changed origin/main` (`0` survivors); live/mock multi-upstream HTTP streaming E2E across `--zdr` (`→ H100 CC`), standard `< 32K` (`→ oa-serve-us` + saturation spillover), `@private` (`→ PLANE_0` or fail-closed `404`), and `@tier:bare-metal` (`→ PLANE_3` attested peer).

---

#### `OO-02` · `[Stage 1A · Lane S1A-L2]` `OACI PQ2` (`0x0301`) Upgrade & `OACI PQ3` 3-Hop PQ-Sphinx Blind Swarm Dispatch
- **Repo & Issue:** `OpenAgentsInc/openagents` — [`openagents#14659`](https://github.com/OpenAgentsInc/openagents/issues/14659) · **Delegation Brief:** [`lane-2-oaci-pq-swarm-dispatch-oo02.md`](./delegation/stage1a-3lanes/lane-2-oaci-pq-swarm-dispatch-oo02.md)
- **Timing & Dependencies:** **Start Immediately** (depends on shipped `psionic#1213`–`#1215` `oaci*.coax` + existing `packages/agent/src/q/oaciClient.ts`) · **Unblocks:** `OO-07`, `OO-11`, `OO-17`
- **Exclusive Scope:** `packages/agent/src/q/oaciClient.ts`, `packages/shared/src/e2ee-v3-oaci.ts`, `packages/shared/src/e2ee-v3.ts`, `apps/web/src/server/lib/oaciSwarmDispatch.ts`, `apps/daemon/host-p2p.coax`
- **Blurb / Specification:**
  - **Problem:** `packages/agent/src/q/oaciClient.ts` currently implements `OACI v1` (`0x0201`/`0x0202` + `P-256` receipts) only, whereas `psionic` `main` (`#1214`–`#1215`) already shipped **`OACI PQ2`** (orthogonal `0x0301` `X25519 + ML-KEM-1024 + HQC-256` + `SLH-DSA`/`SHRINCS`/`ML-DSA-87` receipts) and **`OACI PQ3`** (3-hop PQ-Sphinx + SURB + decoy-cell metadata-blind streaming over `/openagents/infer/1`), and the web server lacks `oaciSwarmDispatch.ts` for `PLANE_3` Pylons.
  - **Deliverables:**
    1. Upgrade `oaciClient.ts` & `e2ee-v3-oaci.ts` to support `OACI PQ2` (`0x0301` orthogonal KEM, `OACI_FLAG_HASH_SENDER_SIG`, `OACI_FLAG_PACED_STREAM`, and PQ `blind_usage` signature verification across `P-256`, `SLH-DSA`, `SHRINCS`, and `P-256 + ML-DSA-87`), plus add standalone `apps/web/src/server/lib/oaciSwarmDispatch.ts` for gateway → `PLANE_3` Pylon OACI streaming.
    2. Wire **Metadata-Blind Mode (`@blind` / `OACI PQ3`)** in `apps/daemon/host-p2p.coax` + `oaciClient.ts` wrapping OACI requests in 3-hop PQ-Sphinx packets with Single-Use Reply Blocks (`SURB`) and authenticated decoy chaff (`CELL_TYPE_DECOY = 0x02`) over `/openagents/infer/1` forwarding to loopback `127.0.0.1` `/v1/oaci/chat/completions`—ensuring zero coordinator or relay sees `(client_ip, pylon_id)`.
  - **Verification Gate:** Live 4-process loopback E2E (`client → relay_1 → relay_2 → host-p2p/Pylon`): stream a multi-chunk response over 3-hop PQ-Sphinx SURBs with decoy chaff discard, confirm zero client/destination linkability on relays, and verify PQ `blind_usage` terminal receipt (`CELL_TYPE_RECEIPT = 0x03`).

---

#### `OO-03` · `[Stage 1A · Lane S1A-L3]` Multi-Mesh Shared Pylon in `host-infer.coax`, `QSplit` E2E & `< 5 ms` Owner-First Preemption
- **Repo & Issue:** `OpenAgentsInc/openagents` — [`openagents#14660`](https://github.com/OpenAgentsInc/openagents/issues/14660) · **Delegation Brief:** [`lane-3-host-infer-qsplit-pylon-oo03.md`](./delegation/stage1a-3lanes/lane-3-host-infer-qsplit-pylon-oo03.md)
- **Timing & Dependencies:** **Start Immediately** (depends on shipped `apps/daemon/host-infer.coax` `#14390`, `psionic#1213`, `openagents#14645` `IE-02`, `psionic#1229` `IE-04`) · **Unblocks:** `OO-07`, `OO-15`, `OO-16`
- **Exclusive Scope:** `apps/daemon/host-infer.coax`, `apps/daemon/host.coax`, `runtime/agent/q_split_routing.coax`, `packages/agent/src/q/remoteQwen4Client.ts`, `packages/agent/src/q/remoteExecutionWorld.ts`, `packages/agent/src/q/seams.ts`, `packages/agent/src/agentQProviderPlugin.ts`, `apps/desktop/src/main/psionic/desktopHostSwarmSync.ts`, `apps/desktop/src/main/psionic/qwen4-server-args.ts`
- **Blurb / Specification:**
  - **Problem:** `apps/daemon/host-infer.coax` (`#14390`) already exposes loopback `psionic-qwen4-serve` over same-owner Tailscale (`:47110`, `HA_INFER`), but it cannot yet attach that **same single loaded GPU model** simultaneously to public/trusted `Earn Mode` (`Mode S1: remote_whole_request`) using `psionic#1213`'s `LOCAL > TRUSTED > MESH` request tiers, `IE-02`'s `68 MiB` `QW4PMMAP` `Snapshot A` boot prewarm, and `IE-04`'s `< 5 ms` mid-step preemption when the machine's owner starts typing.
  - **Deliverables:**
    1. Upgrade `apps/daemon/host-infer.coax` & `qwen4-server-args.ts` for **single-model multi-mesh shared serving**: stamp non-spoofable `X-Psionic-Request-Tier` (`local` for local loopback, `trusted` for `HA_INFER` Tailnet/team, `mesh` for public `OACI` `/v1/oaci/*` Pylon ingress) + `X-Psionic-Membership-Scope`, configure `--local-kv-reserve-pct 35` + `--prefix-snapshot-load` (`QW4PMMAP`), and trigger immediate `< 5 ms` `MESH` prefill throttling / cancel yield whenever a `LOCAL` or `TRUSTED` owner turn arrives.
    2. Complete end-to-end `QSplitSessionBinding` (`Q-Remote-Brain` + `Q-Remote-Hands`) wiring across `seams.ts`, `agentQProviderPlugin.ts`, and `desktopHostSwarmSync.ts` (preserving `IE-02` byte-stable `Snapshot A+B`, scrubbed `<= 64 KiB` `/v1/workspace-context`, `< 20 ms` `/v1/infer/cancel`, and Step-0 epoch probe on execution-host switch).
  - **Verification Gate:** Live Metal 4 `psionic-qwen4-serve` E2E on dedicated port `19301` (`trap` cleanup): saturate `host-infer` with `C=4` concurrent `MESH` streams while firing an owner `LOCAL` / `Q-Remote-Brain` Agent Q turn executing `read`/`edit`/`shell` in a local repo; verify `< 5 ms` `MESH` yield, `0` `LOCAL` KV evictions, `< 120 ms` warm `LOCAL` Turn-1 TTFT, and `$0.00` cost.

---

#### `OO-04` · `[Stage 1B · Lane S1-L4]` Pre-Merged `v15` Canonical Checkpoint, `#1216` Tensor-Manifest Root & CUDA-Graph-Safe `SGMV` Multi-LoRA
- **Repo & Issue:** `OpenAgentsInc/psionic` — Expand & close [`psionic#1228`](https://github.com/OpenAgentsInc/psionic/issues/1228) (`IE-03` + `#1216` canonical swarm manifest)
- **Timing & Dependencies:** **Hour 1 after `#0A` + `#0B` merge** *(Law 1 Hard Prerequisite!)* · **Unblocks:** `OO-07`, `OO-08`, `OO-09`, `OO-10`, `OO-16`
- **Exclusive Scope:** `psionic/platform/qwen4-cuda.c`, `psionic/platform/psionic-manifest.c`, `oa-conf-h100-us-1`
- **Blurb / Specification:**
  - **Problem:** Runtime `--lora` on CUDA currently sets `n_lora_binds > 0`, disabling CUDA Graphs & fused QKV (`-15–25%` decode TPS on `oa-conf-h100-us-1`), and the network lacks one single PQ-signed base `model_merkle_root` uniting Cloud GPUs, Cloud TPUs, Desktop, and Swarm Pylons.
  - **Deliverables:**
    1. Merge the locked `#0A` `v15_L11_24` (`7/7` Spellbreaker, `0` MT loops, `0.00%` `AgentDojo` ASR) cartridge offline (`fp64` single-rounding merger `#1209`) into canonical `Qwen4-35B-A3B-v15-Abliterated` Safetensors + tiered `Q4_K_M`/`Q8_0` GGUFs, sign with `psionic-tensor-manifest-v1` + PQ signature (`#1216`), and deploy to `oa-conf-h100-us-1` (`n_lora_binds = 0` → immediate `150–185+ tok/s` `C=1` with CUDA Graphs + MTP active).
    2. Implement fixed-shape indirect-pointer **segmented `SGMV` dynamic multi-LoRA** (`d_slot_lora_desc[PS_BATCH_MAX_SLOTS]`) *inside* captured multi-slot CUDA Graphs (`qwen4-cuda.c`), with fast zero-op exit when `scale == 0.0f`—enabling `base v15` + `10+` custom Behavioral Surgery / Tassadar cartridges in one continuous batch with `0` graph invalidations.
  - **Verification Gate:** `IE-09` 3-tier `run-qual-gate.mjs` `PASS` on merged `v15`; live `Profile E` multi-LoRA benchmark on `oa-conf-h100-us-1` confirming `>= 155 tok/s` `C=1` and `0` CUDA Graph recaptures or cross-slot leaks across 3 interleaved cartridges.

---

#### `OO-05` · `[Stage 1B · Lane S1-L5]` Cloud TPU `G1/G2` Salted Prefix Pool (`32K–64K`), Dynamic Per-Slot LoRA Bank & Unified `/metrics`
- **Repo & Issue:** `OpenAgentsInc/psionic` + `openagents` — Close [`psionic#1237`](https://github.com/OpenAgentsInc/psionic/issues/1237) (`IE-17`) and close [`openagents#14646`](https://github.com/OpenAgentsInc/openagents/issues/14646) (`IE-06` TPU half)
- **Timing & Dependencies:** **Hour 1 after `#0A` merges** (runs 100% in parallel with `OO-04`!) · **Unblocks:** `OO-14`, `OO-16`, `OO-21`
- **Exclusive Scope:** `psionic/platform/qwen4-tpu-serve.cc`, `psionic/lib/tpu/qwen4-serve-graph.coax`, `oa-serve-us`, `oa-serve-asia`
- **Blurb / Specification:**
  - **Problem:** `oa-serve-us` (`377 GiB` host RAM) and `oa-serve-asia` (`1.4 TiB` host RAM) currently recompute cold multi-turn prefixes, reload `/v1/lora` globally (`2.15s`) rather than per batch slot, and do not yet emit the Prometheus `/metrics` endpoint added to CUDA/Metal in `be1b7d06`.
  - **Deliverables:**
    1. Build two-tier `G1` (TPU HBM) + `G2` (host RAM) `64`-token-aligned prefix snapshot pool keyed by `HMAC-SHA256(tenant_salt, prefix_tokens)` (`X-Psionic-Cache-Salt`) with `--zdr` TTL + `explicit_bzero`, raising `oa-serve-us` context ceiling to `32K–64K` (`< 45 ms` `32K` PJRT restore vs. `700 ms` cold prefill).
    2. Add `slot_lora_id[B]` per-slot dynamic LoRA indexing (`0 = fused v15`, `1..15 = TP=8 sharded marketplace/DiLoCo cartridges in HBM`) for `0.0s` multi-tenant cartridge batching.
    3. Expose `/metrics` from `psionic-qwen4-tpu-serve` matching `qwen4-serve.c`'s exact metric names (`psionic_ttft_ms_bucket`, `psionic_itl_ms_bucket`, `psionic_prefix_cache_tokens_total`, `psionic_tpu_supervisor_mode`).
  - **Verification Gate:** Live `Profile B` & `Profile E` `psionic-bench.mjs` runs on `oa-serve-us` verifying `>= 90%` multi-turn cache hit at `32K`, `< 45 ms` `G2` restore, `0` cross-tenant leakage, `0.0s` per-slot LoRA switching, and live `/metrics` scrape in `oa-fleet-router`.

---

#### `OO-06` · `[Stage 1B · Lane S1-L6]` In-Engine Tassadar `exec-vm-v1` Exact-Core Decode Loop (`<exec_call>` Zero-Round-Trip)
- **Repo & Issue:** `OpenAgentsInc/psionic` — [`psionic#1241`](https://github.com/OpenAgentsInc/psionic/issues/1241)
- **Timing & Dependencies:** **After `#0A` + `#0B` (and sequenced cleanly with `OO-04`/`OO-05` serve hooks)** *(Law 3 Prerequisite!)* · **Unblocks:** `OO-12`, `OO-15`, `OO-16`
- **Exclusive Scope:** `psionic/lib/peer/executor-audit.coax`, `psionic/platform/qwen4-exec-hook.h`, `qwen4-serve.c`, `qwen4-tpu-serve.cc`
- **Blurb / Specification:**
  - **Problem:** Today `<exec_call>` (`oa-exec-diff-verify`, `edit-anchor`, `regex-nfa`, `conf-lint`, `msat-conserve`) stops the HTTP SSE stream and round-trips to the TypeScript client. Embedding deterministic `exec-vm-v1` (`binary64` exact, zero FS/net effects, hard gas bound) directly inside the C/Coax decode loop eliminates a full network round-trip and makes every structured/math step bit-exact replayable by public mesh checkers (`Ch 234`).
  - **Deliverables:**
    1. Add `#authority` inline `<exec_call>...</exec_call>` token detector + digest-pinned `exec-vm-v1` / `module-v2` dispatch inside `qwen4-serve.c` and `qwen4-tpu-serve.cc` (`< 0.5 ms` host execution, bounded gas, typed `<exec_refuse>` on out-of-domain inputs).
    2. Inject `<exec_return>...</exec_return>` directly into the active slot's KV sequence (`1` micro-prefill `< 8 ms`, `100%` `Snapshot B` continuity) while streaming SSE seamlessly.
    3. Emit `Ch 234` `(module_sha256, input_digest, output_digest, gas_used)` spans inside `OACI` / `IR7` turn receipts so any validator verifies exactness in `< 50 µs` on CPU.
  - **Verification Gate:** `coax mutate` (`0` survivors) on `executor-audit.coax` hook; live coding + msat-accounting SSE turn completing `<exec_call> → <exec_return> → answer` inside **one** HTTP request (`< 10 ms` inline pause, `100%` `Ch 234` CPU replay match, `0` arithmetic hallucinations).

---

### Stage 2 — Tensor Core Roofline + Verified Public Mesh & Multi-Zone Fleet *(5 Parallel Lanes)*

#### `OO-07` · `[Stage 2 · Lane S2-L1]` Live `IR7` Proof-of-Inference, BEP 52 VRF Row Openings, Blind Canaries & `NIP-XP` (`3193`/`3194`)
- **Repo & Issue:** `OpenAgentsInc/openagents` + `psionic` — [`openagents#14661`](https://github.com/OpenAgentsInc/openagents/issues/14661)
- **Timing & Dependencies:** Depends on `OO-01`..`OO-04` (runs 100% in parallel with `OO-08` & `OO-09`!) · **Unblocks:** `OO-15`, `OO-17`
- **Exclusive Scope:** `psionic/lib/mesh/pylon-audit.coax`, `apps/web/src/server/SwarmXpRewardsService.ts`, `apps/web/confect/swarmXp.impl.ts`
- **Blurb / Specification:**
  - **Problem:** Public Pylons (`PLANE_3`) need automated, zero-Hugging-Face-dependency fraud detection and Sybil-resistant cross-node reputation before handling paid burst traffic and W4/W5 training windows.
  - **Deliverables:**
    1. Extend `#authority` `pylon-audit.coax` (`#1199`) with VRF-sampled (`1-in-10`) commit-llm layer/row openings verified by range-fetching signed `#1216` BEP 52 Merkle tensor chunks (zero HF API dependency!) plus `Ch 234` `<exec_call>` span verification.
    2. Add stealth HMAC-keyed blind canary probes (`temperature: 0`, `>= 2` independent adjudicators; key + prompts published on epoch retirement).
    3. Wire `PA_VERDICT_PASS` → `NIP-XP` `kind: 3193` awards (`pylon-serve`, `pylon-split-stage`, `pylon-check`) scaled by `RFC-002` hardware tier (`1.0×` `open`, `1.5×` `hardened-os`, `2.25×` `bare-metal`, `3.0×` `tee-gpu`), and `PA_VERDICT_STRIKE` → automatic `kind: 3194` revocation + 7-day block + Convex sync (`pnpm convex:deploy:staging && pnpm convex:deploy:production && pnpm convex:check:production` lockstep if schema changes!).
  - **Verification Gate:** Live 3-node (`Metal 4` Pylon + `CUDA` Pylon + Checker) E2E: honest turns mint verified `3193` XP; a deliberately weight-perturbed Pylon triggers `PA_VERDICT_STRIKE`, `3194` revocation, and immediate `oa-fleet-router` eviction.

---

#### `OO-08` · `[Stage 2 · Lane S2-L2]` Hopper `sm_90` Native `FP8 (E4M3)` `wgmma` + TMA Grouped-MoE, FlashAttention-3 & `FP8` `IR7` Calibration
- **Repo & Issue:** `OpenAgentsInc/psionic` — [`psionic#1231`](https://github.com/OpenAgentsInc/psionic/issues/1231) (`IE-07` + Law 4 `FP8` `IR7` profile)
- **Timing & Dependencies:** Depends on `OO-04` · **Unblocks:** `OO-10`, `OO-13`, `OO-20`
- **Exclusive Scope:** `psionic/platform/qwen4-cuda-fp8-sm90.cu`, `qwen4-cuda.c` (`sm_90` dispatch hooks), `oa-conf-h100-us-1`
- **Blurb / Specification:**
  - **Problem:** `oa-conf-h100-us-1` currently uses `Q4_K_M` GGUF (`~1,270–3,900 tok/s` prefill, `221 tok/s` peak aggregate = `$6.57/1M`), utilizing `< 15%` of Hopper's `1,979 TFLOPS` dense `FP8` Tensor Cores.
  - **Deliverables:**
    1. Build native `sm_90` `FP8 E4M3` (`wgmma` + async `TMA`) persistent **grouped-MoE GEMM** (`DeepGEMM` bucketed `(token, expert_id)` tiles) + dense `QKV`/`O`/`GDN` projections, keeping embeddings/`LMHead`/router in `BF16`, softmax/GDN evolution in `FP32`/`BF16`, and QSA KV in paged `FP8`/`kv_q8`.
    2. Upgrade the 10 QSA attention layers to warp-specialized **FlashAttention-3** over paged KV blocks.
    3. Gate on `IE-09` `strict_fp8` (`ΔPPL <= 0.005`, `ΔAgenticPPL <= 0.005`, `ReasonParity >= 99.5%`) **and** commit calibrated `sm_90_fp8_e4m3` top-128 logit bounds into `pylon-audit.coax` (`Law 4`).
  - **Verification Gate:** `nsys`/`ncu` roofline receipt + live 5-profile `psionic-bench.mjs` on `oa-conf-h100-us-1` reaching **`>= 20,000 tok/s` prefill** and **`700–1,200 tok/s` aggregate decode (`~$1.20–$2.10 / 1M`)** with `IE-09` + `IR7` `PASS`.

---

#### `OO-09` · `[Stage 2 · Lane S2-L3]` Blackwell `sm_120`/`sm_100` Native `NVFP4` + `MXFP8` + PDL, FlashAttention-4 & `NVFP4` `IR7` Calibration
- **Repo & Issue:** `OpenAgentsInc/psionic` — [`psionic#1232`](https://github.com/OpenAgentsInc/psionic/issues/1232) (`IE-08` + Law 4 `NVFP4` `IR7` profile)
- **Timing & Dependencies:** Depends on `OO-04` (runs parallel to `OO-08` in separate `.cu` compilation unit!) · **Unblocks:** `OO-10`, `OO-13`, `OO-20`
- **Exclusive Scope:** `psionic/platform/qwen4-cuda-nvfp4-sm120.cu`, ephemeral `g4-standard-48` (`RTX PRO 6000 96 GB`) & consumer `RTX 5090` (`32 GB`)
- **Blurb / Specification:**
  - **Problem:** Blackwell (`RTX PRO 6000` `$2.55/hr` in 47 GCP zones, `B200`, and consumer `RTX 5080`/`5090` Swarm Pylons) features native hardware block-16 `NVFP4` (`E2M1` + `FP8` scale + `FP32` global scale) and `MXFP8` Tensor Cores that cut `Qwen4-35B-A3B` weights to `~17 GB`—fitting comfortably on `24–32 GB` consumer GPUs while doubling memory-bandwidth ceiling.
  - **Deliverables:**
    1. Implement `sm_120`/`sm_100` `NVFP4` routed MoE + `MXFP8` dense trunk kernels with Blackwell **Programmatic Dependent Launch (`griddepcontrol` / PDL)** epilogue/prologue overlap, `128 MB` L2 `dvocab`/GDN residency, and **FlashAttention-4**.
    2. Validate via `IE-09` `quant_4bit` 3-tier gate (`25/25` `<tool_call>` schemas, `100%` `32K–256K` needles, `0` refusals/loops) **and** register calibrated `sm_120_nvfp4` `IR7` tolerances in `pylon-audit.coax` so `RTX 5090` Pylons pass public mesh audits cleanly.
  - **Verification Gate:** Live benchmark on `g4-standard-48` (`SEV+CC`) hitting **`480–620 tok/s` `C=1` decode** and **`15,000–25,000 tok/s` prefill** (`< $1.00 / 1M` blended!), passing `run-qual-gate.mjs` and `IR7` cross-verification.

---

#### `OO-10` · `[Stage 2 · Lane S2-L4]` Live Multi-Zone Self-Healing Confidential GPU Fleet, `< 45s` GCS Mirrors & Automated Canary Controller
- **Repo & Issue:** `OpenAgentsInc/openagents` — Close [`openagents#14648`](https://github.com/OpenAgentsInc/openagents/issues/14648) (`IE-14` production deployment)
- **Timing & Dependencies:** Depends on `OO-01` + `OO-04` (promotes `FP8`/`NVFP4` bundles as `OO-08`/`OO-09` finish) · **Unblocks:** `OO-22`
- **Exclusive Scope:** `scripts/gcp-confidential-gpu/`, Cloud Scheduler / systemd lifecycle units, regional GCS buckets (`us-central1`, `us-south1`, `europe-west4`)
- **Blurb / Specification:**
  - **Problem:** `renew.sh`, `sync-gcs-mirrors.sh`, and `canary-deploy.sh` landed in `550ba1bda5`, but Confidential Cloud still runs on a single `oa-conf-h100-us-1` instance without active-active multi-zone redundancy (`1 failure / 50,000 GPU-hrs` law) or EU data-residency endpoints.
  - **Deliverables:**
    1. Populate regional GCS mirrors (`us-central1`, `us-south1`, `europe-west4`) with canonical `v15` (`OO-04`) + `FP8`/`NVFP4` (`OO-08`/`OO-09`) weights and prebuilt `.ptxb` bundles, verifying `< 45s` cold-start `/health 200` + `G1` `Snapshot A` prewarm.
    2. Stand up active-active Confidential GPU coverage across `>= 2` zones (pairing `H100 TDX+CC` with `$2.55/hr` `g4-sev` `RTX PRO 6000` replicas) and enable automated Day-5.5 `FLEX_START` replacement + Xid/ECC auto-cordon + 4-step Canary (`5% → 25% → 50% → 100%`) in production.
  - **Verification Gate:** Live Canary cutover + forced node drain simulation under continuous `psionic-bench.mjs` SSE load: `0` dropped streams, `< 45s` replacement boot, verified TDX/SEV hardware attestation quotes, and `P99` within SLO.

---

#### `OO-11` · `[Stage 2 · Lane S2-L5]` Physics-Gated Multi-Node Topologies: Low-RTT `>= 70B` Splits (`Mode S2`) & High-RTT WAN `mesh-moa` (`Mode S3`)
- **Repo & Issue:** `OpenAgentsInc/psionic` + `openagents` — [`psionic#1242`](https://github.com/OpenAgentsInc/psionic/issues/1242)
- **Timing & Dependencies:** Depends on `OO-01` + `OO-02` · **Unblocks:** `OO-15`, `OO-17`
- **Exclusive Scope:** `psionic/lib/ergo/stage-run.coax`, `psionic/lib/route.coax`, `apps/web/src/server/lib/oaFleetRouter.ts`
- **Blurb / Specification:**
  - **Problem:** Models exceeding 1 consumer Pylon (`DeepSeek V4.1`, `Mistral Large 4`, `Qwen4-235B+`) need `Ch 186–193` splits over fast LAN/Thunderbolt, whereas global home-WAN Pylons (`RTT >= 80 ms`) stall fatally on token pipelines and need parallel `mesh-moa` synthesis instead.
  - **Deliverables:**
    1. **Mode S2 (`dense_split` & `sparse_expert`, `#authority` `rtt_ms < 15 ms` interactive / `< 80 ms` batch gate):** Wire downstream-first stage readiness, generation fencing (`Ch 190`), per-stage `#1216` tensor slice fetch, and typed hybrid activation wire frames (`[T, D]` residual + shared-KV sidebands with `Ch 193` exact compression, keeping `O(1)` GDN recurrent state strictly stage-local!).
    2. **Mode S3 (`model: "mesh-moa"`, `RTT >= 80 ms` WAN):** Fan out whole-request turns in parallel across `N = 3..8` Mode-S1 Pylons, run a deterministic Tassadar `exec-vm-v1` / compiler / Ch 24 decision-model arbiter (short-circuiting on consensus), and escalate conflicts to a hedged Cloud TPU or top-XP Pylon reducer.
  - **Verification Gate:** (1) 2-node LAN/TB5 split matches whole-model greedy output `32/32` tokens bit-exact (`Ch 186` Law 1); (2) `rtt = 150 ms` WAN `dense_split` refuses `P0` interactive admission fail-closed while `mesh-moa` completes a 3-Pylon coding fan-out with `0` per-token WAN stalls.

---

### Stage 3 — Coding Speculation + Distributed W4 Rollouts, W5 DiLoCo & Dual-Ledger Money *(6 Parallel Lanes)*

#### `OO-12` · `[Stage 3 · Lane S3-L1]` Zero-Model N-Gram + Workspace AST Speculative Drafter & Deterministic `<tool_call>` + `<exec_call>` Skip
- **Repo & Issue:** `OpenAgentsInc/psionic` — [`psionic#1235`](https://github.com/OpenAgentsInc/psionic/issues/1235) (`IE-11` + Tassadar `<exec_call>` skip)
- **Timing & Dependencies:** Depends on `OO-06` *(Law 3)* · **Unblocks:** `OO-20`
- **Exclusive Scope:** `psionic/lib/qwen4/ngram-ast-draft.coax`, `psionic/platform/qwen4-serve.c` (`/v1/workspace-context` drafter integration)
- **Blurb / Specification:**
  - **Problem:** Coding edits, patches, and tool/executor invocations overlap heavily with prompt and workspace tokens; running a neural draft head on predictable code spans and XML tags wastes FLOPs when an `O(1)` rolling suffix table proposes `8–12` exact tokens for free.
  - **Deliverables:**
    1. Build an `#authority` `O(1)` rolling 3/4-gram suffix hash table populated during prefill + session-scoped `/v1/workspace-context` AST file spans (`< 5 µs` lookup), proposing `K = 8..12` draft tokens whenever match confidence holds and falling back seamlessly to MTP when absent.
    2. Add grammar-constrained **deterministic XML scaffolding skip** for both `<tool_call>\n<function=...` and `<exec_call name=...>` (`12–22` deterministic wrapper tokens verified/emitted in 1 pass!).
  - **Verification Gate:** Live Agent Q `Profile B` multi-file edit benchmark on Metal 4 (`M5 Max`), H100 CC, and Tailscale `QSplit` achieving `>= 2.0×` effective TPS uplift on code-patch turns with `100%` greedy token parity.

---

#### `OO-13` · `[Stage 3 · Lane S3-L2]` Batch-Adaptive Speculation Controller `K(C, accept_rate)` & Multi-Slot (`C=2..4`) CUDA MTP
- **Repo & Issue:** `OpenAgentsInc/psionic` — [`psionic#1234`](https://github.com/OpenAgentsInc/psionic/issues/1234) (`IE-10` + `IR7` verifier-logit binding)
- **Timing & Dependencies:** Depends on `OO-08` + `OO-09` *(calibrates against real `FP8`/`NVFP4` step curves)* · **Unblocks:** `OO-20`
- **Exclusive Scope:** `psionic/platform/qwen4-cuda.c`, `psionic/platform/batch-scheduler.c`, `psionic/lib/mesh/pylon-audit.coax`
- **Blurb / Specification:**
  - **Problem:** Speculative decoding accelerates `C = 1..4` (especially on consumer Pylons!) but degrades throughput at `C >= 6` when Tensor Cores saturate; currently `qwen4_step_mtp()` is disabled for `n_dec >= 2` and uses hardcoded RTX 4080 constants.
  - **Deliverables:**
    1. Implement boot-time `< 200 ms` hardware cost-curve calibration + dynamic `K(C_dec, ewma_accept_rate, temperature)` controller (`K = 3..5` at `C=1`, `K = 2` at `C=2..4` when `α >= 0.55`, hard `K = 0` at `C >= 6` or low `α`).
    2. Extend captured multi-slot CUDA Graphs so `qwen4_step_mtp()` runs across `C = 2..4` concurrent slots.
    3. Bind `IR7` (`pylon-audit.coax`) witness hashing directly to the `1..K+1` accepted target-verifier logit slices computed during verification (`0` extra passes, `100%` Swarm audit compatibility).
  - **Verification Gate:** `psionic-bench.mjs` sweep (`C = 1, 2, 4, 8, 16, 32`) on `oa-conf-h100-us-1` and `RTX 5090`/`PRO 6000`: `1.6×–2.2×` TPS gain at `C = 2..4`, automatic `K = 0` switchover at `C >= 6` (`0%` high-batch regression), and `100%` `IR7` audit `PASS`.

---

#### `OO-14` · `[Stage 3 · Lane S3-L3]` Cloud TPU Batch-Adaptive `blk.40` MTP (`K=2..3`) + Zero-Model N-Gram Speculation at `B <= 4`
- **Repo & Issue:** `OpenAgentsInc/psionic` — [`psionic#1239`](https://github.com/OpenAgentsInc/psionic/issues/1239) (`IE-19`)
- **Timing & Dependencies:** Depends on `OO-05` + `OO-06` · **Unblocks:** `OO-21`
- **Exclusive Scope:** `psionic/lib/tpu/qwen4-serve-graph.coax`, `psionic/platform/qwen4-tpu-serve.cc`, `oa-serve-us`, `oa-serve-asia`
- **Blurb / Specification:**
  - **Problem:** At `B = 1..4`, Cloud TPU decode (`105.6 tok/s` US / `142.8 tok/s` Asia) is strictly HBM-bandwidth-bound while `128×128` / `256×256` MXU systolic arrays sit idle and `blk.40` MTP weights are already staged on `/mnt/q4/model`.
  - **Deliverables:**
    1. Compile `TP=8` StableHLO `q4s_mtp_draft` + `q4s_verify_b{1,4}_k{2,3}` committing exact `st_gdn_s` recurrent state `s_{n_accept + 1}`, fused with host OpenMP 4-gram suffix lookup + `<tool_call>`/`<exec_call>` tag skip.
    2. Enforce `#authority` batch cutoff: auto-enable at `active_slots <= 4` and hard-disable (`K = 0`) at `B >= 8` so `B = 64..128` (`$1.64/1M`) never regresses.
  - **Verification Gate:** Live TPU benchmark lifting `B = 1` decode from `105.6 → 220–260+ tok/s` (`oa-serve-us`) and `142.8 → 260–320+ tok/s` (`oa-serve-asia`), `--verify-parity` exact greedy match, and `0.0%` regression at `B = 128`.

---

#### `OO-15` · `[Stage 3 · Lane S3-L4]` Pylon W4 Verified Rollout, Sandbox & Tassadar `Ch 234` Trace Factory
- **Repo & Issue:** `OpenAgentsInc/openagents` + `psionic` — [`openagents#14662`](https://github.com/OpenAgentsInc/openagents/issues/14662)
- **Timing & Dependencies:** Depends on `OO-03`, `OO-06`, `OO-07`, `OO-11` *(100% parallel to Wave 3 speculation `OO-12..14`!)* · **Unblocks:** `OO-16`
- **Exclusive Scope:** `apps/cli/pylon-executor.coax`, `psionic/lib/pylon/executor-selfcheck.coax`, `psionic/lib/peer/training-window.coax`, `apps/web/src/server/rsiShiftStages.ts`
- **Blurb / Specification:**
  - **Problem:** `85%+` of post-training compute is forward rollout generation + Docker/VM test execution (`Terminal-Bench`, `SWE-PreTrain`, `Spellbreaker`, `Tassadar` exact programs). Running those sandboxes on `$25.92/hr` TPU hosts or `$5.23/hr` H100s wastes datacenter HBM while thousands of consumer Macs & RTX PCs have idle forward TPS + local `Virtualization.framework`/Docker CPUs.
  - **Deliverables:**
    1. Add `pylon/rollout-harvest` & `pylon/executor-trace` lanes to `openagents pylon` (`pylon-executor.coax`), gated on `Ch 218` `executor-selfcheck.coax` hardware digest admission and non-repeating `(program_hash, input_hash)` open-window deduplication.
    2. Execute sandboxed Agent Q / `Terminal-Bench` / `Tassadar` `<exec_call>` trajectories on idle Pylons (`Cowork` Linux micro-VM / Docker), verify outcomes on **distinct** validator devices (`Ch 234` exact replay + `IR7` + unit-test exit receipts, never LLM self-grading!), scrub secrets/PII, and admit immutable content-addressed shards via `#authority` `tw_admit_shard` (`quarantined_rows == 0`, `exposure_overlap == 0`) into GCS (`gs://.../tpu-fleet/shards/`) + BEP 52.
  - **Verification Gate:** Live 3-device E2E (`Mac Pylon` + `Linux CUDA Pylon` + `Independent Validator`): generate, cross-verify, and admit 50 real coding/Tassadar trajectories; confirm poisoned, unredacted-PII, and eval-overlapping rows fail closed at `tw_admit_shard`.

---

#### `OO-16` · `[Stage 3–4 · Lane S3-L5]` End-to-End Hybrid W5 DiLoCo Swarm + `oa-serve-asia` `80`-Site Null-Space & `Ch 274` Quarantine Loop
- **Repo & Issue:** `OpenAgentsInc/psionic` + `openagents` — [`psionic#1243`](https://github.com/OpenAgentsInc/psionic/issues/1243) *(closing [`psionic#1212`](https://github.com/OpenAgentsInc/psionic/issues/1212))*
- **Timing & Dependencies:** Depends on `OO-04`, `OO-05`, `OO-15` *(runs on existing V1 `< 35s` `oa-tpu-mode-supervisor` — Law 6!)* · **Unblocks:** `OO-21`, `OO-22`
- **Exclusive Scope:** `psionic/lib/peer/{train-verify,quarantine-opt}.coax`, `psionic/lib/post-train/nullspace.coax`, `apps/cli/pylon.coax`, `apps/web/src/server/BehavioralSurgeryMarketplaceService.ts`
- **Blurb / Specification:**
  - **Problem:** `training-window.coax`, `train-verify.coax`, `quarantine-opt.coax`, `6 B/param` `BF16+SR` AdamW (`#1220`), `#1216` tensor delta sync, and `oa-serve-asia`'s `80`-site `FP64` null-space + `B=128` `IE-09` scorer all exist individually—wiring them together closes the world's first verifiable Cloud+Swarm continuous post-training flywheel.
  - **Deliverables:**
    1. **Swarm Inner Loop (`openagents pylon train`):** Qualified `32–128 GB` Apple Silicon & `24–96 GB` CUDA Pylons lease verified shards (`TwLease`, `H = 100..500`, `TTL <= 3600s`), train compact `<= 86.28 MiB` `L11–L24` Surgical LoRA / Tassadar rank-8 `<exec_call>` router / `Olmicro` sidecar adapters using `adamw-bf16-sr.coax` (`#1220`) + shared-prefix tree packing (`#1219`), and upload PQ-signed `#1216` pseudo-gradients (`< 15s` over home uplink).
    2. **Cloud TPU Outer Quarantine Anchor (`oa-serve-asia` `v6e-8`):** Ingest cohort deltas, enforce all 7 `Ch 273` Byzantine checks + coordinate-wise trimmed mean (`train-verify.coax`), apply outer Nesterov momentum + **`80`-site `FP64` benign null-space SVD projection (`#1207`)**, score candidate in `qo_stage_quarantine` via `90s` `B=128` `IE-09` 3-tier gate + 4 `Ch 274` gates (`+2σ` gain, non-worse logloss/KL, `100%` `<exec_refuse>`/`<tool_call>`, latency/mem cap), and on `promoted` auto-publish PQ-signed `#1216` deltas to `oa-serve-us` (`slot_lora_id`), `oa-conf-h100` (`SGMV`), and BEP 52 Pirate seeders!
  - **Verification Gate:** Live 4-Pylon (`3` honest + `1` Byzantine sign/backdoor poisoner) + `oa-serve-asia` E2E round: poisoner rejected, null-space outer step passes `IE-09` + `Ch 274` in `< 120s`, promotes atomically without mutating prior canonical on failure, hot-loads on Cloud in `< 2.5s`, and syncs to Pylons over BEP 52 in `< 3s`.

---

#### `OO-17` · `[Stage 3–4 · Lane S3-L6]` Live Dual-Ledger Settlement: v1.0 UI Convex USD Credits + Headless Breez Spark / Lightning N-Leg Conservation
- **Repo & Issue:** `OpenAgentsInc/openagents` + `psionic` — [`openagents#14663`](https://github.com/OpenAgentsInc/openagents/issues/14663)
- **Timing & Dependencies:** Depends on `OO-01` + `OO-07` · **Unblocks:** `OO-22`
- **Exclusive Scope:** `apps/cli/pylon-settle.coax`, `runtime/pay/`, `apps/web/src/server/MeshService.ts`, `apps/web/src/server/CreditLedgerService.ts`
- **Blurb / Specification:**
  - **Problem:** `psionic@c93b2e1d` shipped `#authority` N-leg exact-msat conservation (`stage_0..k` + `coordinator` + `validator` + `lora_author <= 2500 bps`), cold-buyer deposits, warm-buyer standing, and `PA_VERDICT_STRIKE` withholding, but it is not yet connected to live Convex USD credits (v1.0 UI) or `@openagentsinc/wallet` Breez Spark (`oa-spark-bridge`).
  - **Deliverables:**
    1. **Ledger 2A (v1.0 UI — Strictly USD Credits Only):** Atomic Convex `CreditLedgerService` buyer debit + Pylon/LoRA-author USD-micro payout upon verified `OACI` `blind_usage` + `IR7`/`Ch 274` receipt (`0` Bitcoin/Lightning/sats strings in `apps/{desktop,web,ios,android}` — gated by `pnpm design:lint:check` & Convex staging→prod lockstep).
    2. **Ledger 2B (Headless CLI / `NIP-X402` / Agent-to-Agent):** Wire `apps/cli/pylon-settle.coax` to `oa-spark-bridge` for instant zero-fee 1-sat Spark transfers + Lightning BOLT11/BOLT12 interop, enforcing `c93b2e1d` N-leg conservation, `PA_VERDICT_STRIKE` worker withhold (while still paying the catching validator!), and `Ch 273` `K=3` DiLoCo survival bonus release.
  - **Verification Gate:** `coax mutate` (`0` survivors) on touched `runtime/pay/` units; `pnpm audit:wordiness:check && pnpm design:lint:check` `PASS`; live CLI Spark settlement across `2` split stages + `1` validator + `1` LoRA author (`sum(legs) == total_bill_msat`, `real_bitcoin_moved = true`).

---

### Stage 4 — Apex Speculation, Zero-Flip TPU Daemon, Multimodal Voice & Global TCO *(5 Parallel Lanes)*

#### `OO-18` · `[Stage 4 · Lane S4-L1]` Sarah Voice Dataset & Local/Swarm `CSM-1B` Behavioral Surgery (`zerosft-voice-prosody-ipo-nullspace-v1`)
- **Repo & Issue:** `OpenAgentsInc/openagents` + `psionic` — Close [`openagents#14639`](https://github.com/OpenAgentsInc/openagents/issues/14639), [`openagents#14637`](https://github.com/OpenAgentsInc/openagents/issues/14637), and [`openagents#14635`](https://github.com/OpenAgentsInc/openagents/issues/14635)
- **Timing & Dependencies:** Studio capture (`#14639`) runs anytime in parallel; surgery (`#14637`, `#14635`) builds on shipped `#14638` (`psionic-csm-serve`) + `#0A` `family-registry.coax`
- **Exclusive Scope:** `psionic/lib/csm/`, `psionic/platform/csm-*`, `packages/voice/`, `docs/research/sarah/`
- **Blurb / Specification:**
  - **Problem:** `psionic-csm-serve` (`0da01330`) already streams `CSM-1B + Mimi 24kHz` locally at `144.8 ms` TTFA, `< 5 ms` barge-in, and `0.000` WER with `/v1/lora` support; next is training and shipping Sarah's expressive Maya/Dessa-grade voice prosody & residual-stream persona vectors without degrading `0%` WER intelligibility.
  - **Deliverables:**
    1. Ingest sample-locked 5–8 hr dual-track unscripted studio dataset (`#14639`), register `CSM-1B` in `family-registry.coax`, and train `Sarah-Soul` prosody/persona LoRA + residual steering vectors using Bounded-IPO + acoustic null-space projection (`#14637`, `#14635`).
    2. Distribute via PQ-signed `#1216` tensor manifests so both local Desktop (`@openagentsinc/voice`) and Cloud/Swarm voice nodes hot-load Sarah in `< 1s`.
  - **Verification Gate:** Live full-duplex Desktop voice conversation with Sarah (`TTFA < 150 ms`, barge-in `< 5 ms`, `WER <= baseline`, MOS/prosody blind A/B win, `0` acoustic loop regressions).

---

#### `OO-19` · `[Stage 4 · Lane S4-L2]` Co-Located Production WebSocket Voice Cluster & VLM Screenshot Prefix Cache
- **Repo & Issue:** `OpenAgentsInc/openagents` — Close [`openagents#14649`](https://github.com/OpenAgentsInc/openagents/issues/14649) (`IE-15`)
- **Timing & Dependencies:** Depends on `OO-01` (`oa-fleet-router` v2)
- **Exclusive Scope:** `apps/web/src/server/routes/`, GCP co-located `L4` / `H100 MIG` voice deployment, VLM token-budget & prefix-cache hooks
- **Blurb / Specification:**
  - **Problem:** Production Web & Mobile voice callers need co-located (`< 10 ms` intra-region) WebSocket `VAD → Cohere STT → Qwen4 LLM → Orpheus/Kokoro/CSM TTS` pipelines with strict stream-count == batch-size admission locks so audio never jitters under burst load.
  - **Deliverables:**
    1. Deploy `psionic-transcribe-serve` (`< 200 ms` P95 chunk latency + WPM/compression hallucination retry) and `FP8` `Orpheus-3B`/`Kokoro-82M`/`psionic-csm-serve` (`< 150 ms` P95 TTFB + `15 ms` dynamic-batched `SNAC 24kHz` decoder) on co-located GCP `L4` / `MIG` instances with hard WebSocket concurrency == verified real-time batch cap (`>= 90 tok/s/stream`) + horizontal autoscaling.
    2. Add VLM screenshot resolution budgeting (`256–512` visual tokens) and multi-turn image KV prefix caching across Desktop/Web UI debugging sessions.
  - **Verification Gate:** Live concurrent WebSocket stress test at `100%` replica cap + `+1` autoscale spillover confirming `P95 STT < 200 ms`, `P95 TTS TTFB < 150 ms`, `0` audio underruns, and `>= 90%` turn-2 screenshot prefix cache hit.

---

#### `OO-20` · `[Stage 4 · Lane S4-L3]` `DFlash2 B=8` Parallel Block Drafter with Warp-Ballot `T=1..8` MoE Expert Dedup & `EAGLE-3` Head-to-Head
- **Repo & Issue:** `OpenAgentsInc/psionic` — Close [`psionic#1236`](https://github.com/OpenAgentsInc/psionic/issues/1236) (`IE-12`)
- **Timing & Dependencies:** Depends on `OO-12` + `OO-13` *(final consumer on the `qwen4-cuda.c` single-writer chain — Law 5!)*
- **Exclusive Scope:** `psionic/platform/qwen4-cuda.c`, `psionic/lib/qwen4/`
- **Blurb / Specification:**
  - **Problem:** Pushing single-user and low-batch (`C = 1..2`) coding decode to its physical ceiling (`350–500+ tok/s` on H100 CC and `1,150–1,600+ tok/s` on Blackwell `RTX PRO 6000` / `RTX 5090` Pylons) requires verifying `8` draft tokens per target read while loading overlapping MoE experts only once.
  - **Deliverables:**
    1. Deploy the `DFlash2 B=8` parallel block drafter (`4.6–5.4` expected accepted tokens/pass) with CUDA warp-ballot `T = 1..8` MoE expert deduplication integrated under `OO-13`'s `K(C)` batch-adaptive controller and `IR7` target-verifier witness hook.
    2. Run a controlled head-to-head benchmark (`DFlash2 B=8` vs. `blk.40` MTP `K=3` vs. `EAGLE-3` + `OO-12` N-gram fusion) across real Agent Q Terminal-Bench traces and `<think>` turns, shipping the empirical winner.
  - **Verification Gate:** Live H100 CC & Blackwell `Profile A` + `Profile B` receipts demonstrating **`>= 350 tok/s` (H100)** and **`>= 1,150 tok/s` (Blackwell)** on coding turns, `IE-09` `PASS`, and `IR7` audit `PASS`.

---

#### `OO-21` · `[Stage 4 · Lane S4-L4]` V2 Single-Process Zero-Flip TPU Daemon (`0.0s` `SERVE <-> TRAIN` & DiLoCo Outer-Step Interleaving)
- **Repo & Issue:** `OpenAgentsInc/psionic` — Close [`psionic#1240`](https://github.com/OpenAgentsInc/psionic/issues/1240) (`IE-20`)
- **Timing & Dependencies:** Depends on `OO-05`, `OO-14`, `OO-16` *(all TPU serving, speculation & DiLoCo outer-step graphs locked — Law 6!)*
- **Exclusive Scope:** `psionic/platform/qwen4-tpu-daemon.cc`, `psionic/lib/tpu/`, `oa-serve-asia` (`v6e-8` / `tpu7x`)
- **Blurb / Specification:**
  - **Problem:** V1 `oa-tpu-mode-supervisor` switches `TRAIN_PRIMARY <-> SERVE_SPILLOVER` in `33.3s` (`12.0s` step finish + `21.3s` HBM weight reload). Because `v6e-8` (`31.25 GiB/chip`) and `tpu7x` (`96–192 GiB/chip`) easily fit both frozen `TP=8` base weights (`11.09 GiB/chip`) and `258 MiB` Surgical LoRA / DiLoCo outer-optimizer state simultaneously in HBM, weight reload time can be driven to **exact `0.0s`**.
  - **Deliverables:**
    1. Build unified single-process `psionic-qwen4-tpu-daemon` holding `libtpu.so` permanently open with resident base weights, `G1/G2` prefix pool (`OO-05`), `B <= 4` MTP (`OO-14`), and `OO-16`'s DiLoCo / Surgical LoRA micro-step + `80`-site null-space graphs.
    2. Interleave `1` training or DiLoCo Quarantine micro-step (`~7.76s`) whenever `active_decode_slots == 0 && prefill_queue == 0`, yielding back to `SERVE_SPILLOVER` at the immediate micro-step boundary (`0.0s` reload, `~99%` effective TPU utilization).
  - **Verification Gate:** Live 1-hour mixed spillover + DiLoCo chaos run on `oa-serve-asia`: `0.0s` weight reload between training micro-steps and HTTP serving bursts, `+0.0000 GiB` HBM leak across 500 interleaved transitions, and `0` lost training steps.

---

#### `OO-22` · `[Stage 4 · Lane S4-L5 / R5-L3]` Unified Cloud + Swarm Weekly TCO & `Standby` Pylon Demand-Wakeup Controller (`IE-16` v2 — **SHIPPED**)
- **Repo & Issue:** `OpenAgentsInc/openagents` — [`openagents#14664`](https://github.com/OpenAgentsInc/openagents/issues/14664) *(CLOSED)*
- **Timing & Dependencies:** Depends on `OO-01`, `OO-10`, `OO-17` *(TPU-free `openagents`-only controller; `V2` TPU offset credit supported natively)*
- **Shipped Scope:** `runtime/gateway/tco-wakeup-policy.coax` (`#authority`, `0` surviving mutants), `apps/web/src/server/lib/fleetTcoWakeupController{,.test}.ts`, `apps/web/src/server/routes/inferenceRoutes.ts` (`GET /api/internal/inference/tco-wakeup`, `POST /api/internal/inference/tco-wakeup/evaluate`, strictly USD-only), `scripts/fleet-weekly-tco-report.ts`
- **Blurb / Specification:**
  - **Problem:** Once Cloud TPUs, Confidential GPUs, and Swarm Pylons run as one organism, weekly unit-economics governance and capacity wakeup control must optimize blended spend across all 4 native OpenAgents planes rather than datacenter nodes alone.
  - **Deliverables:**
    1. `#authority` 4-plane integer `USD-micros` TCO ledger (`PLANE_0_OWNED` `$0.00`, `PLANE_1_CLOUD_TEE`, `PLANE_2_CLOUD_TPU` net of `<= 100%` V2 training credit, `PLANE_3_PYLON_SWARM` `$0/hr` idle floor + W4/W5 cartridge cost attribution) + Ch. 5.4/5.5 Scale Gates (`100M tok/day`) + `scripts/fleet-weekly-tco-report.ts` scraping Prometheus `/metrics` (`IE-06`) and `CreditLedgerService` (`OO-17`).
    2. Schmitt-trigger `Standby` Pylon demand-wakeup controller (`NIP-89` / `kind: 31991` signed capacity beacons, arm `>= 75%` or queue spike, `min_hold_sec = 180`, disarm `<= 55%`), SLA guardrail on `oa-fleet-router` `tpu_overflow_pct`, and fail-closed Flex-Start gate ensuring Standby Pylon wakeup precedes paid Flex-Start burst provisioning.
  - **Verification Gate (PASSED):** `coax mutate runtime/gateway/tco-wakeup-policy.coax` (`0` survivors), `fleetTcoWakeupController.test.ts` & `InferenceRoute.test.ts` (live 4-plane loopback `/metrics` + `CreditLedgerService` + `75% -> 85% -> 50%` hysteresis + USD-only boundary), and `scripts/fleet-weekly-tco-report.ts --simulate-wakeup`.
