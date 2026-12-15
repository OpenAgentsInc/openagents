# Moved

Psionic's design notes now live in [psionic/docs/](../../psionic/docs/README.md),
next to the library and book. Older references, including the signed project
issues, still name the paths below.

| Old path | New path |
| --- | --- |
| `docs/psionic/README.md` | [psionic/docs/README.md](../../psionic/docs/README.md) |
| `docs/psionic/roadmap.md` | [psionic/docs/roadmap.md](../../psionic/docs/roadmap.md) |
| `docs/psionic/architecture.md` | [psionic/docs/architecture.md](../../psionic/docs/architecture.md) |
| `docs/psionic/process.md` | [psionic/docs/process.md](../../psionic/docs/process.md) |
| `docs/psionic/project.md` | [psionic/docs/project.md](../../psionic/docs/project.md) |
| `docs/psionic/research.md` | [psionic/docs/research.md](../../psionic/docs/research.md) |
| `docs/psionic/hybrid-kernels.md` | [psionic/docs/hybrid-kernels.md](../../psionic/docs/hybrid-kernels.md) |
| `docs/psionic/original-bundles.md` | [psionic/docs/original-bundles.md](../../psionic/docs/original-bundles.md) |
| `docs/psionic/model-execution-progress.md` | [psionic/docs/model-execution-progress.md](../../psionic/docs/model-execution-progress.md) |
| `docs/psionic/model-targets.md` | [psionic/docs/targets/model-targets.md](../../psionic/docs/targets/model-targets.md) |
| `docs/psionic/nanochat.md` | [psionic/docs/targets/nanochat.md](../../psionic/docs/targets/nanochat.md) |
| `docs/psionic/nvidia-breadth.md` | [psionic/docs/targets/nvidia-breadth.md](../../psionic/docs/targets/nvidia-breadth.md) |
| `docs/psionic/gpt-oss.md` | [psionic/docs/targets/gpt-oss.md](../../psionic/docs/targets/gpt-oss.md) |
| `docs/psionic/mistral.md` | [psionic/docs/targets/mistral.md](../../psionic/docs/targets/mistral.md) |
| `docs/psionic/deepseek.md` | [psionic/docs/targets/deepseek.md](../../psionic/docs/targets/deepseek.md) |
| `docs/psionic/inference-engineering.md` | [psionic/docs/serving/inference-engineering.md](../../psionic/docs/serving/inference-engineering.md) |
| `docs/psionic/mesh.md` | [psionic/docs/serving/mesh.md](../../psionic/docs/serving/mesh.md) |

## OpenAgents Desktop & Local Model Integration Specs

| Document | Purpose |
| --- | --- |
| [**Psionic Code — PQ4A Loading, PirateFace/NostrFace Swarm, npm Packaging & First-Run Experience Audit (`2026-12-15`)**](./2026-12-15-psionic-code-pq4a-first-run-and-swarm-audit.md) | Forensic audit of conversation `fb3520f0`, every PQ4A binary/model artifact & drift bug, PirateFace + NostrFace NIP-35 BEP 52 torrenting gaps, measured npm `optionalDependencies` binary packaging strategy (`2.72 MB` gzip on `darwin-arm64`), and the local-PQ4A-first onboarding wizard with one-key Cloud skip. |
| [**Constrained Decoding for Psionic, PQ4A & Coax (Research Survey & 4-Tier Architecture)**](./2026-12-14-constrained-decoding-pq4a-and-coax.md) | Forensic audit of Psionic's existing Ch 53 trie masks, Inkling `json-schema.coax`, and PQ4A's `DFlash2 B=8` / `AST N-gram` / scaffold-skip stack, plus a 4-tier GPU/Metal `31 KB` bitmask & Coax syntax/type-constrained decoding blueprint (`grammar.ebnf` + `coax query`, zero `<think>` masking, `OACI IR7` & `--zdr` safe). |
| [Electron Psionic Inkling 2 Mini spec](../desktop/2026-11-30-electron-psionic-inkling-2-mini-spec.md) | Local Inkling 2 Mini sidecar lifecycle, supervision, and Desktop integration. |
| [Hugging Face Model Publishing & Verification Runbook](./huggingface-publishing-runbook.md) | End-to-end `OpenAgents` org & token setup, `hf` CLI (`HF_HUB_DISABLE_XET=1` macOS workaround), checkpoint updates/tags/branches, verified `AutoModelForImageTextToText` PEFT + Qwen4 tokenizer checks, hosted `openagents.com/api/v1` OpenAI SDK smoke tests, and private-to-public launch checklist. |
| [**Zero-Python Cloud TPU Serving (`Qwen4-35B-A3B` at `235–277 tok/s` Live HTTPS SSE)**](./2026-12-13-zero-python-cloud-tpu-qwen4-serving.md) | Architecture deep dive & live `1.00×` wall-clock benchmark receipt covering Coax → StableHLO → `libtpu.so` (`PJRT`), `0 B` HBM `38.15 GiB` host-`mmap` PLE, `TP=8` + `EP=8` ICI sharding, `TP=8` `DFlash2` (`B=8`, `K=7`) parallel block speculation, `[EL=32, Cap, D]` token-compacted MoE, and `WY-64` GDN prefill. |
| [**Zero-Python Confidential Blackwell Serving (`Inkling-2-Mini` at `125–687 tok/s` Live Single-User SSE)**](./2026-12-13-confidential-blackwell-inkling-serving.md) | Live `1.00×` wall-clock video receipt & honest `550+ tok/s` audit on `NVIDIA RTX PRO 6000 Blackwell` (`sm_120a`, `AMD SEV + NVIDIA CC: ON`), separating cold novel code (`124.7 tok/s`), cold single-turn IDE AST patches (`411.4 tok/s`), and warm multi-turn `nb = 32` megagraph sessions (`686.9 tok/s`, `100%` SHA-256 greedy parity). |
| [`Inkling-2-Mini-Base` technical study & action plan](./2026-12-12-inkling-2-mini-base-study-and-roadmap.md) | Exact 1,244-tensor Base vs. Mini diff, existing Psionic/OpenAgents Inkling inventory & gap analysis, 7 high-leverage opportunities (`ΔW` forensics, `Agent Q-Inkling 26B`, `Sarah-Inkling-26B`, Colleague-Mode base, `varloop` + Soft-MTP, `tpu7x` training, native NVFP4 + ViT), and `IB-01`–`IB-07` roadmap. |
| [Unified Zero-Python Psionic Serving (`Qwen4` + `Inkling`) & Hosted Playground Spec](./2026-12-12-unified-psionic-inkling-qwen-serving-and-playground-spec.md) | Zero-Python architecture unifying Qwen4's last-48h Psionic serving stack (`batch-scheduler`, G1/G2 prefix pool, `SGMV` Multi-LoRA, Blackwell `sm_120` NVFP4/MXFP8, ViT I/O, `oa-fleet-router`, `scripts/gcp-confidential-gpu/`) with `Inkling-2-Mini` & `Inkling-2-Mini-Base` to host a Tinker-grade `/playground` (`PI-01`–`PI-09`). |
| [Swarm, PirateFace & Ported GPUtopia Web UI — Audit & Sleek Unification Plan](./2026-12-12-swarm-pirateface-gputopia-sleek-web-ui-plan.md) | Ground-truth audit of our PirateFace BEP 52 engine/pyramid, ported GPUtopia `/mesh` stack, and sleek `/playground` + `1080px` editorial UI, with a 6-phase (`SWUI-01`–`SWUI-06`, [`#14667`–`#14673`](https://github.com/OpenAgentsInc/openagents/issues/14673)) unification plan and [3-lane delegation pack](./delegation/swui-3lanes/README.md). |
| [Effect 3D Inference HUD spec](../desktop/2026-11-30-effect-3d-inference-hud-spec.md) | Live 3D inference telemetry visualization in OpenAgents Desktop & Web. |
| [Qwen4-35B-A3B local acceleration spec](../desktop/2026-12-04-qwen4-psionic-acceleration-spec.md) | Approved 5-phase Qwen4-35B-A3B Desktop, `@openagentsinc/agent`, & Psionic acceleration architecture (`#14357`, `OpenAgentsInc/psionic#1178`, `OpenAgentsInc/coax#4`). |
| [Confidential H100 (`TDX + CC`) concurrency benchmark](./2026-12-10-confidential-h100-concurrency-benchmark.md) | Live `C = 1..64` concurrency, VRAM-per-slot, 2K-prompt ZDR burst, and `$/1M` token scaling receipt on `oa-conf-h100-us-1` (`a3-highgpu-1g`, Intel TDX + H100 CC `ON`, `psionic-qwen4-serve --zdr`). |
| [Psionic & OpenAgents Inference Engineering Strategy (Round 2)](./2026-12-11-inference-engineering-psionic-strategy.md) | Comprehensive Round-2 optimization strategy & execution spec synthesizing Philip Kiely's *Inference Engineering* (Ch. 0–7) onto Psionic H100 CC, RTX PRO 6000, Cloud TPU, Desktop local, and voice stacks (`IE-01`–`IE-20`, `19/20` shipped). |
| [**Psionic Round-3 Roofline Closure Plan (`RC-01`–`RC-12`: `2×–6×` `tok/s`)**](./2026-12-12-round3-roofline-closure-plan.md) | **NEXT-WAVE SPEEDUP SPEC ([`openagents#14686`](https://github.com/OpenAgentsInc/openagents/issues/14686), [`psionic#1244`–`#1254`](https://github.com/OpenAgentsInc/psionic/issues/1244), [`#14685`](https://github.com/OpenAgentsInc/openagents/issues/14685)):** Forensic code audit of the 7 bottlenecks holding Post-Round-2 kernels at `11%–25%` of silicon roofline and the 3-batch zero-collision schedule (`RC-01`–`RC-12`) to `2×–6×` decode & `5×–10×` prefill across CUDA, Cloud TPU, and Metal 4. |
| [Psionic Hybrid Cloud & Swarm Architecture Audit (Pylon Mesh, Tassadar & DiLoCo)](./2026-12-11-distributed-inference-training-mesh-tassadar-audit.md) | Repository & open-issue audit (`IE-01`–`IE-20` + `psionic#1211`–`#1240`), strategic/economic case for combining centralized Cloud (`TPU` + `TEE GPU`) with decentralized Swarm inference & training, physics-sound Pylon serving modes (`S1`–`S4`), 3-loop Tassadar + DiLoCo + TPU Quarantine flywheel, and Wave `D1`–`D4` (`DM-01`–`DM-11`) roadmap. |
| [The "One Organism" Master Roadmap (`OO-01`–`OO-22`)](./2026-12-11-one-organism-unified-roadmap.md) | Definitive unified execution sequence, prerequisite & parallelism DAG (`Stages 0–4`), and complete ready-to-file issue specifications merging Round-2 Inference Engineering (`IE-*`), Distributed Pylon Swarm/Tassadar/DiLoCo (`DM-*`), Surgical LoRA, and Sarah Voice. |
| [**One Organism Full Production-Readiness Audit (`2026-12-12`)**](../audits/2026-12-12-one-organism-production-readiness-audit.md) | **PRODUCTION GAP AUDIT:** Line-by-line code, wire-protocol, submodule, and live GCP/Vercel/Convex audit of `OO-01`–`OO-22`, `SWUI-01`–`SWUI-06`, `PI-01`–`PI-09`, and `RC-01`–`RC-12` documenting every `P0`/`P1` blocker short of 100% end-to-end production readiness. |
| [Master Multi-Wave Delegation Hub (`Waves R1–R5`, All 30 Open Issues)](./delegation/README.md) | **CANONICAL LAUNCH HUB:** 5 dependency-gated zero-collision waves (`18` lanes across `wave-r1-5lanes/`, `wave-r2-4lanes/`, `wave-r3-3lanes/`, `wave-r4-3lanes/`, `wave-r5-3lanes/`) + 1-line copy-paste launch prompts completing 100% of open issues across `openagents` and `psionic`. |
| [Stage 1A ("One Organism" Phase 1) — 3-Lane Delegation Pack](./delegation/stage1a-3lanes/README.md) | **SHIPPED (`826e61947c`, `7e8c72035a`, `b8b6b30137`):** `OO-01` 4-Plane `oa-fleet-router` v2, `OO-02` `OACI PQ2/PQ3` 3-hop blind swarm dispatch, and `OO-03` multi-mesh `host-infer.coax` + `QSplit` + `< 5 ms` owner preemption. |
| [Stage 2A ("One Organism" Swarm, Topologies & Settlement) — 3-Lane Delegation Pack](./delegation/stage2a-swarm-3lanes/README.md) | Zero-collision delegation briefs (`OO-07` live `IR7` + BEP 52 row openings + `NIP-XP` + `OACI` seam, `OO-11` physics-gated `Mode S2` splits & `Mode S3` WAN `mesh-moa`, `OO-17` Dual-Ledger `USD` v1 UI + headless `Spark` N-leg settlement) incorporated as Lanes `R1-L1..L3` of [Wave R1](./delegation/wave-r1-5lanes/README.md). |
| [Wave 1 — 7-Agent Parallel Delegation Pack](./delegation/wave1-7lanes/README.md) | Zero-collision delegation briefs and resource/file/port isolation matrix for running 7 parallel Wave 1 subagent chats simultaneously. |

## Agentic Pre-Training, Evaluation & Swarm Research

| Document | Purpose |
| --- | --- |
| [SWE-PreTrain, AgenticPPL & Pumpkin overview](../research/swe-pretrain/README.md) | Executive synthesis, repo/dataset provenance, and OpenAgents / Psionic / Agent Q takeaways (`22.8M`–`905M` from-scratch `Inkling 2` scaling on 32K coding-agent traces). |
| [01 — AgenticPPL](../research/swe-pretrain/01-agentic-ppl.md) | Why full-trajectory perplexity inverts `Terminal-Bench 2.1` rankings and how 2-bit-capped observation-gain command tokens (`0.30%` of bytes) reach $\rho = +0.92$ dev / $+0.79$ held-out. |
| [02 — SWE-PreTrain benchmark, corpus & metrics](../research/swe-pretrain/02-swe-pretrain-benchmark-data-and-metrics.md) | `1.76M`-session (`254.97 GB`, `64.65B` tok) 21-source corpus, decontamination, `judge.py` anti-cheat checks, 40 open-weight model zero-shot table, and closing-token (`"}}`) logit-shift repair. |
| [03 — Architectures, swarm recipe & kernels](../research/swe-pretrain/03-architectures-recipes-and-kernels.md) | 32-entry `22.8M` architecture shootout (`Inkling 2` vs `GAU++` vs `Qwen3` vs `Olmicro`), `DualSurface` lexical slice sharing, 32K `modded-nanogpt`/`slowrun` transfers, and `1.90×` exact-math Triton/Gluon kernels. |
| [04 — FrontierCS/Pumpkin & the 72-agent git swarm](../research/swe-pretrain/04-pumpkin-and-72-agent-git-swarm.md) | Rust + Starlark capability-confined sandbox orchestrator (`agy`, `claude_code`, `codex` harnesses) and how 72 `Neon`/`Carbon`/`Opus`/`Astra` agents collaborated via Git branches and `git-bug`. |
