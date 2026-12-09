# 01 — What `whitecircle/halo` Is

Audit of [whitecircle/halo](https://github.com/whitecircle/halo) at commit `b83f48e1` (tag `v1.3.1`, 2026-12-09), cloned at `~/work/projects/repos/halo`.

## 1. Identity, Scale & History

Halo ("Frontier-Lab Training for Everyone") is an open-source PyTorch / HuggingFace framework built by **White Circle, PBC** for pre-training, post-training, and asynchronous multi-turn reinforcement learning of large language and multimodal models on NVIDIA GPU clusters (primary target: Blackwell B200/B300; secondary: Hopper H100/H200).

| Metric | Observed Value (`b83f48e1`) |
| --- | --- |
| Release timeline | `v1.0.0` (2026-08-20) → `v1.1.0` (2026-10-11) → `v1.2.0` (2026-11-04) → `v1.3.0` (2026-12-01) → `v1.3.1` (2026-12-09) |
| Git history | `208` commits; lead author Sergei Bratchikov (`92` commits), Kevin Li (`24`), Konstantin Korolev (`23`), ~15 active contributors |
| Core Python (`halo/`) | `128,074` lines across `607` files |
| Host launcher SDK (`packages/whitehalo/`) | `10,454` lines across `27` files (published to PyPI as `whitehalo`) |
| Entry/tool scripts (`scripts/`) | `22,432` lines across `186` files |
| Test suite (`tests/`) | `413,442` lines across `1,922` files (CPU convention/unit tier + manifest-driven multi-GPU tier) |
| Container & patch infra (`docker/`) | `4,688` lines across `45` files (`Dockerfile`, `Dockerfile.vllm`, `Dockerfile.sglang`, EFA, NCCL pin, engine patches) |
| Documentation (`agent-docs/` + `human-docs/`) | `31,233` lines (`250` files) in `agent-docs/` + `6,748` lines (`47` files) in `human-docs/` |
| Examples (`examples/`) | `11,743` lines across `147` YAML recipes |
| Agent skills (`skills/`) | `4,235` lines across `27` files (`12` coding-agent skills linked from `.claude/skills` and `.agents/skills`) |
| Runtime pins (`v1.3.1`) | Python `3.12`, PyTorch `2.11.0+cu130`, Transformers `5.26.0`, TRL `1.14.2`, Accelerate `1.11.0`, PEFT `0.22.0`, Liger `0.8.4`, FA4 `4.0.0b37`, FLA `0.6.0`, Ray `2.58.x`, NCCL `2.31.2`, cuBLAS `13.8.0.4`, vLLM `0.32.0` (+ Inkling 2 build `0.34.0rc1.dev1133`), SGLang `0.5.22` |
| License | **Halo License** (`LICENSE`): Apache 2.0 + Supplemental Terms (US \$20M 12-month Training-as-a-Service commercial threshold; attribution required for > US \$20M annual revenue orgs deploying trained models) |

Halo is explicitly developed with heavy AI-agent participation (PI-Agent, Claude Code, Codex) and ships dual documentation (`human-docs/` for task guides; `agent-docs/` as the exhaustive machine-checked technical contract) plus 12 repo-native coding-agent skills (`launch`, `parallelism`, `debug`, `add-model`, `checkpoints`, `data`, `optimize`, `rl-setup`, `write-tests`, `docs`, `voice`, `visuals`).

---

## 2. Core Architectural Thesis & Acyclic Layering

Halo refuses to fork HuggingFace model definitions or adopt Megatron-Core's `torch_dist` checkpoint format. Instead:

1. **In-place parallelism injection:** Models load as standard `transformers` `AutoModel*` classes. EP swaps only the MoE blocks (`EPMoELayerBase` subclasses); CP wraps attention (`UlyssesModel`); TP shards weights in place via PyTorch `DTensor` / `DeviceMesh`; PP partitions decoder layers via `torch.distributed.pipelining`. Default checkpoints remain standard HuggingFace SafeTensors loadable by `from_pretrained`.
2. **Mixin-based trainer composition:** Every trainer uses multiple inheritance—a TRL, Transformers, or SentenceTransformers base trainer plus `DistributedTrainerMixin` (`halo/trainers/distributed_trainer.py`), which composes focused concern mixins (`AcceleratorMixin`, `ModeSetupMixin`, `EPLayersMixin`, `GradientSyncMixin`, `GradientClippingMixin`, `PipelineTrainerMixin`, `CheckpointingMixin`, `DataParallelLoaderMixin`, `EvaluationMixin`, `TokenMetricsMixin`, `NonFiniteStepGuardMixin`, `TPLeaderBroadcastMixin`).
3. **Strict 11-layer acyclic import graph:** Enforced by `tests/cpu/conventions/test_import_layering.py` (which asserts the code matches `agent-docs/reference/architecture.md`):

```text
L0  env
L1  log
L2  hardware, config_validation, subclass_registry, cli
L3  runtime, kernels, inference, checkpoint.model_free
L4  models, diagnostics, rewards
L5  model_loading, optimizers, weight_sync
L6  checkpoint.model_aware, data
L7  distributed, environments
L8  model_loading.parallel, checkpoint.parallel, callbacks, configs
L9  trainers
L10 entrypoints
```

4. **Fail-closed construction-time refusal matrices:** Invalid axis pairings, unsupported family/engine pairs, missing chat-template reasoning markers, incompatible optimizers, non-finite gradients, disk-budget overflows (`halo/checkpoint/parallel/disk_budget.py`), and cross-rank configuration mismatches (`halo/runtime/consensus.py`) are refused deterministically across all ranks before model loading or stepping.
5. **Subclass-tree auto-registration:** `halo/subclass_registry.py` discovers EP layers and CP wrappers by walking subclass trees; duplicate claims raise immediately.

---

## 3. Complete Inventory of Training Methods (`halo/trainers/`, `scripts/training/`)

Halo ships **13 distributed trainers** over the shared distributed/checkpointing spine:

| Method | Trainer Class & Base | Parallelism Axes | Vision (VLM) | Highlights |
| --- | --- | --- | :---: | --- |
| **SFT & Pre-training / CPT** | `DistributedSFTTrainer` (`trl.SFTTrainer`) | DP/FSDP2, HSDP, EP, TP, ETP, CP, PP | Yes (padded) | `init_from_scratch` deterministic keyed init; datatrove token folders; padding-free `cu_seq_lens`; **tree packing**; **MTP head training** (`hard`/`soft`, `joint`/`detached`/`head_only`) |
| **SMPO** (reference-free preference) | `SMPOTrainer` (`transformers.Trainer`) | DP/FSDP2, EP, TP, ETP, CP, PP | Yes (`DataCollatorForVLMSMPO`) | Halo-unique reference-free preference optimization; zero frozen reference model overhead |
| **DPO** | `DistributedDPOTrainer` (`trl.DPOTrainer`) | DP/FSDP2, EP, TP, ETP, PP (precompute) | Yes | FP32 log-prob rebinds, `ChunkedDPOScoringMixin` bounded head memory, precomputed reference log-probs persisted as atomic sidecars (`ReferenceLogpsMixin`), `sigmoid`/`hinge`/`ipo` |
| **KTO** | `DistributedKTOTrainer` (`trl.KTOTrainer`) | DP/FSDP2, EP, TP, PP (`apo_zero_unpaired`) | Yes | Unpaired preference optimization with precomputed reference log-probs |
| **Reward Modeling** | `DistributedRewardTrainer` (`trl.RewardTrainer`) | DP/FSDP2, EP, TP, ETP, PP | Yes (score-headed families) | Bradley-Terry pairwise reward modeling; adds missing upstream sequence-classification heads for Gemma 4, Qwen3.5/3.6 MoE, Muse Glimmer (`seq_cls_heads.py`) |
| **Classification** | `ClassificationTrainer` (`transformers.Trainer`) | DP/FSDP2, EP, TP, ETP, PP | Text only | Multi-class / binary sequence classification on causal backbones |
| **Offline GRPO** | `OfflineGRPOTrainer` (`transformers.Trainer`) | DP/FSDP2, EP, TP, ETP, CP (full FT), PP (full FT) | Yes (prompt images) | Pre-scored completion groups (`MultiGroupSampler`), memory-mapped ragged reference-score cache (`reference_cache.py`), no rollout server needed |
| **Online GRPO (RLVR)** | `DistributedOnlineGRPOTrainer` (`trl.GRPOTrainer`) | DP/FSDP2, EP, TP, ETP | Text only | Single-turn verifiable RL against isolated vLLM container via `TrlVLLMClient` + NCCL weight sync; MaxRL advantages; FP8 rollouts |
| **Online SDPG** | `DistributedSDPGTrainer` (subclasses Online GRPO) | DP/FSDP2, EP, TP, ETP | Text only | Self-Distilled Policy Gradient (arXiv:2606.04036) with privileged teacher prompt rows |
| **Async Environmental GRPO** | `DistributedAsyncEnvironmentalGRPOTrainer` (`trl.GRPOTrainer`) | DP/FSDP2, EP, TP, ETP | Text only | Multi-turn agentic RL over Ray actors + vLLM or SGLang pool, prefetch overlap, full off-policy stability stack (see §6) |
| **Teacher Distillation** | `DistributedTeacherDistillationTrainer` (`transformers.Trainer`) | DP/FSDP2, EP, TP, ETP | Yes | Forward/reverse/JS/ULD/OPD divergences (`halo/trainers/distillation/`), chunked distillation losses (v1.3.0), low-precision QAT on student |
| **Self-Distillation** | `DistributedSelfDistillationTrainer` (`DistributedSFTTrainer`) | DP/FSDP2, EP, TP, ETP | Yes | Offline privileged-hint self-distillation |
| **Embedding** | `EmbeddingTrainer` (`SentenceTransformerTrainer`) | DP/FSDP2, EP, TP | Text only | Contrastive/dense embedding training with injected LoRA support |

---

## 4. Parallelism Stack & Model Family Coverage

### 4.1 5D Parallelism (`halo/distributed/`, `73` files)

Every axis is configured independently via `ParallelismConfig` (`parallelism_config.py`) and validated against an explicit allowlist (`parallelism_rules.py`):

- **FSDP2 & HSDP (`fsdp.py`, `mesh.py`):** PyTorch `fully_shard` over `DeviceMesh`; `use_hsdp: true` adds cross-node replication; under ZeRO-2 each shard group bundles two decoder layers. For `ep_size == 1`, FSDP2 manages experts by default (`fsdp_shard_ep1_experts: true`).
- **Expert Parallelism — EP (`expert_parallel/`):** Built on **DeepEP V2** (NCCL Gin backend) for intra-node NVLink and cross-node (RDMA / AWS EFA) all-to-all token dispatch/combine, with sync-free MoE routing sort (`moe_route_sort.py`), custom permute kernels (`moe_permute.py`), and `F.grouped_mm` / DeepGEMM expert execution. Multi-group EP across replicas defers cross-replica expert/router averaging into one bucketed post-backward sweep (`grad_reduce.py`). Supports **aux-loss-free DeepSeek-V3-style router bias balancing** (`BalancingBiasCallback`) as well as router aux loss.
- **Context Parallelism — CP (`context_parallel/`):** **Ulysses sequence parallelism** (one all-to-all per exchange) for SFT, SMPO, and Offline GRPO full fine-tuning, including hybrid CP2 support for Qwen3.5/3.6/3.8-27B dense models.
- **Tensor Parallelism — TP (`tensor_parallel/`):** PyTorch `DTensor` sharding; dense models leverage HF `base_model_tp_plan`, while MoE models shard attention only (`parallelize_attention.py`). Uses custom **local-shard linears** (`local_linears.py`) replacing DTensor dispatch overhead with explicit c10d collectives.
- **Expert Tensor Parallelism — ETP (experimental):** Shards individual expert MLPs across an NVLink-local subgroup (`expert_tp_size`), combinable with EP (`EP+ETP`) or standalone (`pure ETP`).
- **Pipeline Parallelism — PP (`pipeline_parallel/`):** Wraps `torch.distributed.pipelining` for registered families across NVLink domains (stages are whole multiples of NVLink domains). Supports `PP`, `PP+EP`, and experimental `PP+ETP` (full fine-tuning only; no LoRA/QLoRA/GRPO/compilation). Beats DP16 by **13.8×** on plain TCP sockets (`15,414` vs `1,117 tok/s/GPU` on Qwen3-8B PP2).
- **NVL72 / MNNVL fabric awareness:** `NVLINK_DOMAIN_SIZE` + `validate_nvlink_domain_against_fabric` checks hardware fabric cliques before building groups.
- **Allowed combinations:** `EP`, `CP`, `TP`, `ETP`, `PP`, `EP+CP`, `EP+TP`, `EP+ETP`, `PP+EP`, `PP+ETP` (all composed orthogonally with DP/FSDP2). Any three-axis pairing or disallowed pair (`TP+CP`, `TP+ETP`, `ETP+CP`, `PP+TP`, `PP+CP`) is rejected at config validation.

### 4.2 Model Families & Low Integration Cost (`halo/models/`, `70` files)

Any `AutoModelForCausalLM` works under plain FSDP2. Halo ships dedicated EP/CP/PP/kernel support for **25+ families** (20 MoE families with EP layers):

- **Qwen lineage:** Qwen3 (dense, MoE, VL), Qwen3.5 / Qwen3.6 (dense, MoE, VL), Qwen3-Next, Qwen3.8-27B, Qwen3.8-Flash-Next (experimental, `95 GiB` host-RAM n-gram table), **Qwen4-35B-A3B** (experimental, `38 GiB` host-RAM n-gram table, text + image SFT, vLLM & SGLang GRPO).
- **Open-weight frontier MoEs & hybrids:** GPT-OSS (trainable attention sinks, MXFP4 lazy decode), DeepSeek-V4 (hyper-connections, eager), GLM-4 MoE Lite, GLM-5 Next / GLM-5.3-Flash (DSA attention + hyper-connections), Gemma 2/3/4 (dense & MoE, FlexAttention sliding windows, softcapping), Nemotron-H (Nemotron 3.5 Super VL & Lightning, Mamba/SSM scan), Step-3.7 Flash, Mistral4 MoE & Ministral 3, Laguna S/XS 2.1, Bailing / Ling 2.0 / Ling 3.0 / Ring, LFM-2 MoE & LFM2-VL, Command A+ (Cohere2 MoE), Zaya (ZAYA1), PaliGemma 1/2.
- **Inkling & Muse families:** Inkling-Small, **Inkling-2-Small** (compiled relative FlexAttention + LoRA over frozen NVFP4/MXFP8 expert banks + vLLM adapter sync), **Inkling-2-Mini** (first **looped** model Halo trains, looping layers 6–17 three times per forward), **Muse Glimmer 30B** (dense VLM), **Muse Spark Open** (residual gates, EP8 BF16 & EP4 frozen NVFP4 LoRA).
- **Integration cost:** Every EP layer file except Muse Spark (`92` LOC) and GPT-OSS (`168` LOC) is **`< 90` lines**; shared layouts drop to `12–25` lines (e.g., Qwen3.8-Flash-Next + Qwen4 share a `12`-line EP layer subclassing Qwen3-Next).

---

## 5. Kernels, Optimizers & Memory Engineering

### 5.1 Attention & Specialized Kernels (`halo/kernels/`, `28` files)

- **Automatic attention routing:** FA4 on Blackwell (`sm_100`/`sm_103`), FA3 on Hopper (`sm_90`), FA2 on Ampere/Ada, SDPA/FlexAttention fallback, with per-family overrides (e.g., `inkling2_relative_flex`, Gemma 3/4 FlexAttention sliding windows, Qwen3.5/3.6 packed FA2 default).
- **Fused ops:** Liger Kernel (fused linear cross-entropy, SwiGLU, RMSNorm), fused GLU (`fused_glu.py`), grouped GEMM (`grouped_mm.py`, `expert_gemm.py` — `2.45–4.10×` speedup on Qwen3-30B-A3B), chunked FP32 log-probs (`head_logprobs.py`, `logprobs.py`), sync-free MoE routing sort (`moe_route_sort.py`) and permute (`moe_permute.py`).
- **Family-specific custom kernels:**
  - `HALO_DSA_MATMUL` (`masked_softmax.py`): GLM-5 Next DeepSeek Sparse Attention backward on Blackwell.
  - `HALO_HC_KERNELS` (`hyper_connection.py`): Hyper-connections for GLM-5 Next & DeepSeek-V4 (`2.2–2.7×` speedup on GLM-5.3-Flash LoRA).
  - `HALO_QSA_KERNEL` (`block_sparse_attention.py`) & `HALO_GATED_RESIDUAL_KERNELS` (`gated_residual.py`): Qwen3.8-Flash-Next & Qwen4-35B-A3B block-sparse attention and gated residuals.
  - `gated_delta_backward.py` & `fla_launch.py`: Flash Linear Attention / Gated DeltaNet chunk backward fixes for Hopper Triton 3.4–3.7.
  - `frozen_bank.py` & `dequant_triton.py`: Single-kernel Triton dequantization of frozen NVFP4/MXFP8 expert banks (Inkling 2, Muse Spark).

### 5.2 Optimizers (`halo/optimizers/`, `8` files)

- **`AdamWBF16` with Stochastic Rounding (default under `bf16: true`):** Keeps weights (`2 B`) + first moment (`2 B`, nearest rounding) + second moment (`2 B`, **stochastic rounding** to prevent `1 - beta2` variance stall) in **`6 B/param`** vs `12+2 B/param` for FP32 master weights.
  - Deterministic Philox `tl.randint4x` seeding hashed from `(optimizer_key, param_name, step, shard_offset)` keeps replicas bit-identical across HSDP/DDP/EP/ETP and exact across checkpoint resume with zero RNG state checkpointing.
  - **Fused multi-tensor launch on Blackwell (`sm_100`/`sm_103`):** Batches up to **256 bf16 parameters per Triton launch** via a fixed-width device table + binary search, capped at 32 registers, cutting step time `-49%` vs `adamw_torch_fused` (`31.8 ms` vs `62.0 ms` on GPT-OSS-20B, `6.5 TB/s` effective bandwidth).
  - **Deferred gradient scaling (`defer_grad_scale`):** Fuses EP clip scaling into the optimizer read pass.
  - **Zero-sync device step skip (`DeviceStepSkipMixin`):** Non-finite global grad norms set a 0-dim device boolean; the Triton kernel skips writes with no host sync stall, copying the verdict asynchronously to pinned memory for late logging/rollback.
- **Additional optimizers:** **Muon** (with `gram-newton-schulz` / Quack Blackwell kernels + device step skip) and **FlashAdamW** (`flashoptim`, quantized optimizer states).
- **Precision knobs:** `fp32_non_ep_params`, `fp32_router`, `fp32_experts`, and `fp32_grad_reduce` (bucketed FP32 all-reduce across FSDP2/EP/TP/QLoRA).

### 5.3 Low-Precision Compute, Packing, MTP Heads & PEFT

- **FP8 / FP4 QAT & Export (`halo/kernels/lowp/`):** Simulated block-scaled fake-quant (`mxfp8`, `mxfp4`, `nvfp4`) with per-step `weight._version`-cached compiled quantization + fused Triton activation round-trip kernels (`0.93–0.99×` BF16 on H200 for MXFP4); opt-in native **DeepGEMM** (`lowp_backend: native`) for `fp8`/`mxfp4` experts on Blackwell; `quantize-to-lowp` exports `compressed-tensors` for vLLM. Halo explicitly keeps BF16 as the production default because no low-precision path has yet beaten BF16 on whole-step throughput across its benchmark suite.
- **SFT Tree Packing (`halo/data/collators/tree_packing.py`, `halo/models/attention/tree*.py`):** Deduplicates shared prefixes (instructions/documents) across branches inside a packed row (`~1.7×` fewer rows on shared-doc corpora, `1.00×` peak memory). Supports sliding-window attention, FA4 `split` (rectangular prefix pass merged via LSE with gradient), FA2/FA4 `gather`, depth-permuted GatedDeltaNet/KDA state-passing recurrence, and GLM-5 Next DSA sparse pools—verified to `100%` bit-identical argmax on Qwen3-30B-A3B `gather` and `99.5%` on `split`.
- **MTP Head Training (`halo/models/mtp/`):** Trains native released Multi-Token Prediction heads (Qwen3.5/3.6/3.8/Next, GLM-4 MoE Lite, Nemotron-H) under FSDP2/EP/ETP with `hard` (gold token CE) or **`soft` (Soft-MTP KL to trunk distribution, arXiv:2610.38331)** losses in `joint` (`1.06–1.07×` step cost), `detached`, or `head_only` (`0.37×` step cost, `25.3 GiB` vs `85.8 GiB`) scopes, gated by an automated held-out acceptance callback (`eval_mtp_acceptance_tv`).
- **PEFT:** Standard PEFT LoRA, **native EP expert LoRA** (runs inside grouped GEMM with `merge_expert_lora_on_save`), LoRA over frozen NVFP4/MXFP8 expert banks, and QLoRA (bitsandbytes 4-bit on DDP/FSDP/dense-CP).

---

## 6. Async Multi-Turn RL, Environments, Sandboxes, Rewards & Weight Sync

Halo's RL stack (`halo/environments/` 59 files, `halo/weight_sync/` 28 files, `halo/rewards/` 13 files) is one of its strongest engineering differentiators—built directly on Transformers/TRL without Megatron or veRL:

### 6.1 Decoupled Rollout Engines & NCCL Weight Sync

- **Container isolation:** vLLM (`0.32.0`, Model Runner V2 + `vllm-0.34` Inkling 2 build) and SGLang (`0.5.22`) run in separate Docker containers (`Dockerfile.vllm`, `Dockerfile.sglang`) with pinned matching `nvidia-nccl-cu13==2.31.2` and patched server code (`docker/{vllm,sglang}/patches/`).
- **Chunked GPU-to-GPU NCCL weight sync (`halo/weight_sync/`):** Gathers sharded weights from any parallel layout (DP/FSDP2/EP/TP/ETP/HSDP) on the forwarding rank in byte-bounded chunks (`HALO_WEIGHT_SYNC_CHUNK_MB=1024`, never touching host RAM) and broadcasts over `pynccl` (vLLM) or `c10d` (SGLang). Supports **single-group broadcast** (`rollout_sync_topology: single_group`) across multiple rollout servers, **FP8 block-weight rollouts** (`rollout_weight_precision: fp8_block` on Qwen3.5/3.6 MoE), and **disk/wire LoRA adapter sync** (`rollout_adapter_sync`, used for Inkling 2 over frozen quantized experts). Bit-identical weight-push verification (`parity_probe.py`) passes on almost every supported family.
- **Async prefetching:** Ray actors (`ray_actors.py`, `rollout_pool.py`) run episodes concurrently against 1+ rollout servers with configurable `prefetch_depth` (overlapping generation with gradient updates at bounded staleness).

### 6.2 Off-Policy & Hybrid-RL Stability Mechanisms (`agent-docs/training-methods/async-grpo/objective.md`)

- **Sampled-token training (`train_on_sampled_tokens`):** Trains directly on engine-returned prompt + completion token IDs to eliminate re-tokenization drift across tool calls and reasoning blocks.
- **Untrainable turn tagging:** Truncated, empty, or rejected-tool-call turns stay in context for subsequent turns but train only as negative-advantage penalties.
- **Forced reasoning-close masking:** Detects engine-forced `</think>` / `<|end_message|>` / Harmony close tokens (sampling log-prob `== 0.0`) and zeros their importance ratio while preserving the DAPO denominator.
- **Importance-sampling correction & Trust-Region Masks:** Token-level truncated IS (`token_truncate`), composable trajectory-level masks—geometric band (`isr_geo_band_min/max`), per-token veto (`isr_veto_min`), and DeepSeek-V3.2 off-policy negative-advantage sequence masking (`isr_opsm_delta`)—plus a **trust-region breaker** (`skip_update_masked_frac`) that drops gradients if too many trajectories mask out.
- **Engine-reference rescoring (`isr_engine_reference`):** Optionally re-scores rows on the rollout engine to separate trainer-vs-engine numerical noise from true policy lag.
- **Score Centering (arXiv:2609.20807):** Uses SGLang's top-`K` candidate log-probs (`score_centering_top_k`) to subtract the importance-weighted score-function mean and cancel sampler-vs-trainer drift on constant rewards.
- **Advantage Estimators:** `batch` std, `none` (Dr.GRPO), `group` std + `scale_rewards_std_floor`, **MaxRL** (`A = (r - r̂) / r̂`, arXiv:2602.02710, upweighting hard prompts), `drop_degenerate_groups`, and `balance_token_mass`.
- **Routing Replay (`routing_replay: rollout | recompute`):** Replays MoE router choices to shrink trainer-vs-engine log-prob divergence (`1.2×–2.5×` mean gap reduction on GPT-OSS / Qwen3.6 / GLM-4.7-Flash).
- **Reasoning effort budgets & caps:** Per-effort (`low`/`medium`/`high`/`xhigh`/`random`) chat-template enforcement, per-turn thinking caps, free reasoning budgets, over-budget price per 1k tokens, and failed-episode under-reasoning floors.

### 6.3 Built-in Environments, Sandboxes & Composable Rewards

- **Environments (`halo/environments/`):** `react_math`, `react_search`, `native_math`, `native_coding`, `native_combined`, `qa_search`, `exam_qa`, `swe` (edit-run-test workspace loop), `code_contests`, `codeforces`, and `mcp` (arbitrary MCP server tool exposure), plus `eval-env` and trajectory re-grading (`regrade_trajectories.py`) and Gradio playgrounds.
- **6 Sandbox backends (`halo/environments/sandbox/`):** `local` (unconfined), `bubblewrap` (Linux namespace jail), `remote`, `modal` (Modal Sandboxes), `daytona` (Daytona sandboxes, v1.3.1), and `baseten`, plus a persistent `repl` / `program_runner` protocol.
- **Composable Rewards (`halo/rewards/`):** Declarative `rewards:` YAML list composing `environment` (RLVR/verifiable test/math graders), `judge` (OpenAI/OpenRouter generative judge—both scalar scoring and **veto/audit judge** that strips credit for hacks/tool misuse), `reward_model` (served RM), and `whitecircle` (White Circle policy API scorer).

---

## 7. Data, Checkpoints, Packaging & Benchmarks

- **Data pipeline (`halo/data/`, `54` files):** Map-style HF/local/`s3://` datasets with crash-safe local cache locking (`dataset_cache.py`), offline Rust-accelerated (`gigatoken`) tokenization/packing/sharding (`prepare-dataset`), datatrove token folders, FAISS/embedding semantic deduplication (`deduplication.py`), and shared text/VLM conversation renderers. No infinite online streaming.
- **Checkpoints (`halo/checkpoint/`, `44` files):** Atomic staged writes + `fsync`, disk-budget preflight check before training starts, streaming gathered SafeTensors saves (with multi-writer per-node EP funnel), opt-in `save_sharded_ep` for global EP + streaming `merge-ep-shards`, per-rank optimizer shards gated by topology fingerprint for exact resume (no elastic resharding), and offline CLI tools (`merge-peft-adapters`, `merge-models` incl. TIES/task arithmetic, `merge-pp-stages`, `convert-to-bf16`, `quantize-to-lowp`, `export-engine-adapter`, `reattach-vision-tower`, `patch-vocab`, `expert-unfuse`, `deepseek-v4-dequant`, `fp8-dequant`).
- **Packaging & Orchestration:** Architecture-specific Docker images on Amazon ECR Public (`halo:blackwell-1.3.1`, `halo:hopper-1.3.1`, `halo:vllm-0.32.0-1.3.1`, `halo:sglang-0.5.22-1.3.1`), host-side **`whitehalo`** PyPI launcher & typed `msgspec` Python SDK (`doctor`, `setup`, `launch`, `run`, `probe-server`, `shell`, supporting Docker and rootless Podman with zero host Torch/CUDA), plus Accelerate, SkyPilot (AWS/Nebius), and Nomad cluster configs.
- **Repo-reported benchmarks (8× B300, Halo 1.2.0/1.3.0; not independently reproduced):**
  - *SFT 64k/128k packed:* `Qwen3.6-35B-A3B` at `23,637 / 23,647 tok/s/GPU` (`1.10–1.12×` Megatron Bridge, `1.47×` TRL 1.17.1, `1.9–2.0×` NeMo AutoModel 0.7.0); `Qwen3.5-122B-A10B` at `8,933 / 8,943 tok/s/GPU` (`1.87×` Megatron Bridge at 64k where Megatron OOMs at 128k); dense `Qwen3.5-9B` trails Megatron Bridge by `11.5%` at 64k (`17,206` vs `19,431`).
  - *On-policy GRPO (two 8× B300 nodes, Qwen3.5-35B-A3B, GSM8K):* `0.137 s / 1k` response tokens vs Miles v0.1.3 `0.176` (`-22%`), `63 GiB` vs `109 GiB` trainer peak; overlapped `0.102` vs `0.111`.

## 8. Explicit Limits of Halo

From `human-docs/supported-matrix.md` and `agent-docs/reference/scale-and-limitations.md`:

- **Hardware lock-in:** x86\_64 Linux + NVIDIA Blackwell/Hopper datacenter GPUs only. No Apple Silicon / Metal, no Cloud TPU, no AMD ROCm, no ARM64 (even NVIDIA GB200/GB300 NVL72 Grace hosts lack images).
- **No inference/serving engine of its own:** Depends on external vLLM/SGLang containers; no local desktop/edge serving, no GGUF export/quantization, no confidential inference, no P2P/mesh serving.
- **Synchronous checkpoints & rigid resume topology:** No async checkpoint saves; exact optimizer resume requires identical world size and parallelism layout; dense FSDP2 loads full model per GPU before sharding.
- **Heavy Python/CUDA/Ray stack:** 30+ pinned Python dependencies, custom C++/CUDA builds (`DeepEP`, `FA4`, `DeepGEMM`), strict container-version coupling across 4 Docker images.
- **No training UI, no hyperparameter search, no streaming datasets, no VLM packing/online-VLM-RL.**
- **Commercial TaaS license restriction:** US \$20M 12-month TaaS revenue cap + attribution requirement.
