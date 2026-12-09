# 03 — What Psionic Should Adapt from Halo (and What to Leave Out)

Clean-room engineering recommendations derived from auditing `whitecircle/halo` (`v1.3.1`, `b83f48e1`) against `OpenAgentsInc/psionic` (`5abe8cbd`). Because Halo carries the **Halo License** (US \$20M TaaS cap + attribution requirement), every recommendation below is a **clean-room algorithmic or architectural adoption** to be implemented natively in pure Coax / StableHLO / CUDA / Metal under Apache 2.0—never copied code.

---

## Tier 1 — Highest Immediate ROI for Psionic's Active Post-Training Roadmap

These directly strengthen Psionic's live `Qwen4-35B-A3B` / `Inkling 2` / `DeepSeek-V4.1` Cloud TPU and surgical-LoRA pipelines with minimal architectural friction:

### 1. Soft-MTP KL Distillation in Stage-6 MTP Realignment
- **Halo insight (`agent-docs/optimization/mtp-heads.md`):** Training a model's released MTP head against hard gold tokens degrades held-out speculative acceptance on an already-trained release head, whereas **Soft-MTP** (distilling the trunk's next-token probability distribution via KL) consistently improves acceptance (`0.819 → 0.826` on Qwen3.6-35B) and runs in `head_only` mode at `0.37×` full-step cost.
- **Psionic target:** Extend `psionic/lib/post-train/distill.coax` and `psionic/lib/tpu/qwen4-train-graph.coax` Stage-6 `blk.40.nextn` MTP realignment with a `soft_mtp_kl` objective (reusing the trunk's already-computed logits or top-128 distribution with `stop_gradient` on the trunk) alongside the existing Gate 2 `>= 0.72` acceptance check in `quarantine-gate.coax`.

### 2. RL Stability Upgrades in `psionic/lib/post-train/gspo-mopd.coax`
Add four lightweight, high-leverage `#authority` mechanisms already proven in Halo v1.3.x:
- **Forced-reasoning-close masking:** When a rollout server hits `--max-think-budget` and injects `</think>` (or family close tokens), explicitly zero the policy-gradient ratio on those injected tokens without shrinking the sequence/token normalizer so RL never biases the model's natural stop-thinking probability.
- **Trust-region batch breaker (`skip_update_masked_frac`):** If `TIS` / `OPSM` / staleness masking drops more than `30–50%` of trajectories or tokens in a round, zero the step's gradients and skip the update rather than training on a selection-biased survivor subset.
- **MaxRL advantage option (`A = (r - r̂) / r̂`):** Add `use_maxrl` alongside Dr.GRPO/GSPO normalization for binary pass/fail coding-agent RLVR (where 1 pass in 16 attempts on hard `Terminal-Bench` / `oa-desktop-bench` tasks deserves higher signal than flat mean-centering).
- **Score Centering over top-`K` rollout candidates:** Psionic already captures top-128 logits/logprobs for MOPD (`768 B/tok`) and Pylon audits (`#1199`)! Extending `gspo-mopd.coax` to optionally run Score Centering (`w_y · logπ(y) - Σ_{v∈H} c_v · logπ(v)`) over those exact top-`K` candidates from quantized (`Q4_K_M` / `FP8`) rollout servers directly cancels quantized-sampler-vs-BF16-trainer gradient drift.

### 3. SFT / Distillation Tree Packing for Shared-Prefix Coding Trajectories
- **Halo insight (`agent-docs/optimization/tree-packing.md`):** Multi-turn agentic trajectories, repo-context SFT rows, and multi-sample distillation rollouts share long identical prefixes (system prompt, tool schema, repo tree, earlier turns). Tree packing deduplicates shared prefixes into tree nodes (`~1.7×` fewer tokens/rows at `1.00×` memory) while preserving exact equivalence across **GatedDeltaNet recurrences** (depth-permuted state passing) and **sparse attention pools**.
- **Psionic target:** Extend `psionic/lib/post-train/pack-doc.coax` with an optional `pack_tree` mode emitting `(parent_node, depth, pos_in_path, state_reset)` alongside `segment_id`, and emit depth-ordered GDN state-passing + masked QSA prefix attention in `psionic/lib/tpu/qwen4-train-graph.coax`. Because Psionic's TPU compiles fixed sequence bins (`32k`/`64k`), cutting redundant prefix tokens by `~1.7×` translates directly into lower Spot TPU bill per epoch.

### 4. Deterministic `6 B/param` BF16+SR Optimizer + Zero-Sync Device Step Skip
- **Halo insight (`agent-docs/optimization/bf16-optimizer.md`, `halo/optimizers/step_skip.py`):** Keeping weights and both moments in BF16 with deterministic counter-based Philox stochastic rounding on weights **and `exp_avg_sq`** (nearest rounding on `exp_avg`) halves state memory (`6 B/param` vs `12 B/param`), matches FP32 master-weight convergence to `~8e-5`, stays bit-identical across replicas/resume without checkpointing RNG state, and skips non-finite gradient-norm steps entirely on-device without a host sync stall.
- **Psionic target:** Add an `#authority` deterministic counter-RNG BF16+SR AdamW profile in `psionic/lib/optim/adamw.coax` (using Psionic's existing `counter-rng.coax`!) and an on-device `is_finite(global_gnorm)` predicated `stablehlo.select` step-skip in `psionic/lib/tpu/qwen4-train-graph.coax` (zero host round-trip per TPU step). This unlocks full-parameter (not just LoRA) BF16 fine-tuning of `35B–122B` MoEs on smaller TPU slices (`v6e-8` / `v5p-8`) and future CUDA nodes.

### 5. Construction-Time Refusal Matrices & Enforced Import Layering
- **Halo insight (`test_import_layering.py`, `parallelism_rules.py`, `trainer_rules.py`, `disk_budget.py`):** Halo achieves extraordinary reliability across 13 trainers × 10 parallelism modes × 25 families because every unsupported combination is rejected in pure, side-effect-free validation functions *before any weight loads*, and a unit test enforces an exact acyclic module layer table.
- **Psionic target:** Formalize a machine-checked `#load` DAG layer check for `psionic/lib/` (especially `post-train/`, `tpu/`, `mesh/`, `peer/`) and add pre-load disk/GCS-scratch budget admission alongside `tpu/qwen4-train-admit.coax`'s existing 90%-HBM admission gate.

---

## Tier 2 — Strategic Expansion (Multi-GPU CUDA & Horizontal RL Scale)

Pursue once Cloud TPU `Qwen4-35B-A3B` and surgical LoRA milestones are locked in:

1. **Pluggable Remote Sandbox Backends behind `sandbox-pool.coax`:**
   Keep Psionic's `#authority` `sandbox-pool.coax` (`< 150 ms` reset SLA, strict `unscorable_dead` classification) as the single policy seam, and add thin C/HTTP host drivers for **Bubblewrap** (Linux namespace confinement for untrusted RL code), **Daytona**, and **Modal** sandboxes so horizontal agentic RL rollouts aren't bottlenecked by single-host container capacity.
2. **Chunked Live Full-Weight Sync for Async RL:**
   Psionic already shipped live `/v1/lora` hot-swap (`#1208`) for LoRA harvest. For full-FT async RL (e.g., Spot TPU trainer ↔ TPU/GPU/Pylon rollout fleet), adopt Halo's byte-bounded chunked streaming design (`HALO_WEIGHT_SYNC_CHUNK_MB`) with a bit-identical post-sync parity probe (`parity_probe.py`) and optional FP8 block-weight transfer to rollout workers.
3. **Multi-GPU NVIDIA CUDA Training Parallelism (when needed):**
   If OpenAgents targets multi-node NVIDIA B200/B300/H200 clusters for training (rather than reserving CUDA mainly for serving/Pylon and using Cloud TPUs for training), elevate `psionic/lib/{fully-sharded,data-parallel,tensor-parallel,expert-mesh}.coax` from logical CPU `#authority` plans to live NCCL/NVSHMEM CUDA executors with FSDP2 + EP + Ulysses CP + PP. Prioritize **PP across slow links / Pylon WANs** (Halo measured `13.8×` over DP16 on plain TCP sockets—directly validating Psionic's Ch 186–198 stage-split architecture!).
4. **Offline Adapter/Checkpoint Merging Utilities:**
   Extend Psionic's fp64 single-rounding LoRA merger (`#1209`) with TIES / task-arithmetic checkpoint merging across specialist LoRAs (complementing 3-specialist MOPD distillation).

---

## Tier 3 — Developer & Coding-Agent Ergonomics

1. **Dual `human-docs/` vs. `agent-docs/` + Machine-Checked Doc Invariants:**
   Halo's strict separation between concise task guides (`human-docs/`, `6.7k` LOC) and exhaustive code-checked technical contracts (`agent-docs/`, `31.2k` LOC, where unit tests assert that architecture tables match code) prevents doc drift and lets coding agents debug distributed runs without re-reading tens of thousands of lines of code. Psionic's Book already enforces runnable chapters; applying the same machine-checked contract style to `psionic/docs/post-training/` and `psionic/docs/serving/` would accelerate agent-assisted development.
2. **`doctor` / `probe` Preflight UX:**
   Borrow `whitehalo doctor` / `whitehalo probe-server`'s ergonomics for `psionic` CLI tooling: one command checking Metal/CUDA/libtpu versions, VRAM/HBM headroom, disk/ramdisk budget, GCS/peer reachability, and server logprob-parity before launching a paid cloud run.

---

## What Psionic Should Deliberately NOT Copy

1. **Do NOT adopt Python / PyTorch / Transformers / TRL / Accelerate / Ray in Psionic's shipped runtime.** Psionic's zero-Python Coax → C/Metal/CUDA/StableHLO architecture is its core moat—enabling unified Apple Silicon + TPU + CUDA execution, tiny single binaries, deterministic `#authority` mutation proofs, and Pylon/OACI security guarantees that a Python container stack cannot match.
2. **Do NOT decouple training and serving into separate third-party engine containers (vLLM / SGLang).** Halo *must* maintain 4 fragile pinned Docker images, source patches, and NCCL ABI overrides because it has no serving engine of its own. Psionic **owns** its inference/serving engine natively (`psionic-qwen4-serve`, `ergo-tpu-serve`, `deepseek-tpu-serve`); keeping train and serve numerically aligned inside one Coax codebase is a permanent structural advantage.
3. **Do NOT chase 25+ shallow model integrations before deepening flagship open-weight models.** Halo's `< 90`-LOC EP wrapper strategy works because `transformers` carries the forward pass. In pure Coax, every model family requires verified forward/backward/quant kernels; Psionic's focused `family-registry.coax` roster (Qwen4, Inkling 2, DeepSeek-V4.1, Ergo, GPT-OSS) delivers far higher inference speed, quantization quality, and reliability per engineering hour.
4. **Do NOT copy any source code from `whitecircle/halo`.** Halo's Supplemental Terms impose a US \$20M TaaS cap and attribution trigger that conflict with OpenAgents / Psionic's clean Apache 2.0 licensing. Keep all adoptions strictly clean-room from published papers and high-level design insights.
