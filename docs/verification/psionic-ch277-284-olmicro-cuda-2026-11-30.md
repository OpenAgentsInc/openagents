# Psionic Chapters 277–284: Live NVIDIA RTX 4080 CUDA Training, Tailscale DiLoCo Swarm, and Zero-SFT GRPO RLVR

2026-11-30, NVIDIA GeForce RTX 4080 (`sm_89`, `76` SMs, `15,937 MiB` total VRAM, CUDA Driver `595.71.05` / `13020`, NVRTC `13.2.51`, Linux x86_64 NixOS `coderos-4080`) paired over Tailscale with Apple M5 Max (macOS arm64 `macbook-pro-m5`, `128 GiB` unified memory). Coax compiler `coax0 0.52.0`.

## Scope and honest status

All six chapters below add live NVIDIA RTX 4080 CUDA qualification (`qualified_targets: ["cpu", "cuda"]`) backed by Coax-generated `#authority` compute kernels (`psionic/lib/device/olmicro-train-kernels.coax`, `930/934` mutants killed, `0` survived, `4` marked equivalent; emitting `1,239` lines of CUDA C and `2,867` lines of Metal Shading Language cleanly) while honestly remaining **`partly implemented`** because full 422.5B Dolma 3 `.npy` HSDP pretraining, 100B Stage 2/3 midtraining + 9-bundle evals, 275M-scale WAN/1F1B swarms, 400-step MATH-500/AIME/Coax-compiler RLVR on 275M–2.7B, and OpenAgents Desktop shipping remain open promotion gates.

## Mutation-test receipt (`#authority;` GPU training kernels)

- `psionic/lib/device/olmicro-train-kernels.coax`: `./coax/bin/coax mutate psionic/lib/device/olmicro-train-kernels.coax --root-only` -> **`934` mutants, `930` killed, `0` survived, `4` marked equivalent**.
- Zero GPU atomics: every forward, backward, loss, GRPO, and AdamW kernel writes each output element from exactly one work item, compiling with NVRTC `--fmad=false --prec-div=true --prec-sqrt=true --ftz=false`.

## Chapter 277: Full 5-layer hybrid Olmicro CUDA backward parity

Command: `psionic/tests/run_olmicro_train_cuda.sh parity psionic/lib/olmicro-config.coax` (and `OLMICRO_TRAIN_SCALE=medium`)

Both scales build a 5-layer 4:1 hybrid Olmicro (`4` `allow_neg_eigval` rectangular `dv = 2*dk` Gated DeltaNet layers + `1` NoPE gated 2:1 GQA attention layer, 4 peri-norms/layer, scaled/normed embeddings, SwiGLU, untied `lm_head`, CE + z-loss `1e-5`):

| Scale | Params | VRAM delta | Loss diff (CUDA vs. CPU) | Max abs grad diff (all params) | Max rel err (16 GPU FD probes) | GPU step |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `small` (`d=64, dk=8, dv=16`) | `288,256` | `8.00 MiB` | `0.000e+00` | **`0.000000e+00`** | `6.544e-03` | `83.88 ms` |
| `medium` (`d=128, dk=16, dv=32`) | `1,108,960` | `32.00 MiB` | `0.000e+00` | **`0.000000e+00`** | `9.688e-03` | `243.49 ms` |

All 16 parameter-class finite-difference probes (including `embed_w`, `embed_norm`, `gdn0.b_proj` `2*sigmoid`, `gdn0.conv_w`, `gdn0.a_log`, `gdn0.dt_bias`, `gdn0.o_norm`, `attn4.q_proj`, `attn4.attn_gate`, `attn4.q_norm`, `attn4.k_norm`, and `lm_head`) agree within `< 1e-2` on live RTX 4080 FP32 forward passes while matching Coax-C CPU bit-for-bit (`0.000000e+00`).

## Chapter 278: Real RTX 4080 from-scratch hybrid pretraining, NaN-safe `SkipStepAdamW`, and bit-exact resume

Command: `psionic/tests/run_olmicro_train_cuda.sh pretrain psionic/lib/olmicro-config.coax 120` (and `OLMICRO_TRAIN_SCALE=medium ... 40`)

Trained from scratch on real Coax source code (`psionic/lib/olmicro-config.coax`, 80/20 train/held-out split) with Coax `#authority` `olmicro_lr_at_step` (3-phase warmup/cosine/linear schedule), `olmicro_skip_admit` (`SkipStepAdamW`), decoupled weight decay (`0.0` embeddings, `0.1` non-embeddings), deliberate `NaN` gradient injection, and mid-run checkpoint save/reload replay:

| Scale | Steps | Tokens | Train loss | Held-out val loss | Injected NaN skip | Applied steps | Resume max diff | RTX 4080 tok/s |
| --- | ---: | ---: | --- | --- | --- | ---: | ---: | ---: |
| `small` (`288K`) | `120` | `30,720` | `4.8905 -> 2.3088` | **`4.9022 -> 2.2897`** | Step `30`: skipped cleanly (`nf=1`) | `118 / 120` (1 natural spike) | **`0.000000e+00`** | `847.7 tok/s` |
| `medium` (`1.11M`) | `40` | `10,240` | `4.8917 -> 2.0814` | **`4.8829 -> 2.9555`** | Step `10`: skipped cleanly (`nf=1`) | `39 / 40` | **`0.000000e+00`** | `275.6 tok/s` |

Zero 129-step window poisoning occurred after the injected `NaN` step (the immediately following step applied cleanly in both runs), and reloading the midpoint checkpoint (`params`, `m`, `v`, skip window) into fresh device memory reproduced final weights bit-for-bit (`0.000000e+00`).

## Chapter 280: Live heterogeneous Apple M5 Max + NVIDIA RTX 4080 Tailscale DiLoCo swarm

Command: `psionic/tests/run_olmicro_diloco_tailscale.sh`

Three live outer DiLoCo rounds across Tailscale (`macbook-pro-m5` ARM64 Coax-C <-> `coderos-4080` NVIDIA RTX 4080 CUDA), `288,256`-parameter 5-layer hybrid Olmicro (`1,153,024 B` = `1.10 MiB` checkpoint), `H = 30` inner steps per worker, `4` honest heterogeneous workers (`2` RTX 4080 CUDA on shards 0/2 + `2` Apple M5 Max on shards 1/3) plus `1` active Byzantine 1000x sign-flip attacker aggregated via Coax `#authority` `olmicro_trimmed_mean_nesterov` (`n_peers = 5`, `trim_f = 1`, `outer_lr = 0.7`, `outer_mu = 0.5`):

| Outer round | Honest peer pseudo-grad L2 | Byzantine attacker L2 | Outer update L2 | Held-out val loss (RTX 4080) |
| ---: | --- | ---: | ---: | ---: |
| `0` (init) | — (Mac CPU & RTX 4080 exact match) | — | — | `4.912816` |
| `1` | `11.52–11.73` | `29,149.05` (trimmed) | `8.3763` | `3.273313` |
| `2` | `10.75–11.06` | `29,021.99` (trimmed) | `8.3980` | `2.993461` |
| `3` | `10.21–10.38` | `28,946.54` (trimmed) | `8.0106` | **`2.776835`** |

Total Tailscale WAN traffic across all 3 rounds: **`11.00 MiB`** (`-2.135981` nats held-out loss drop under active 1000x Byzantine attack every round).

## Chapter 281: Live RTX 4080 zero-SFT GRPO RLVR

Command: `psionic/tests/run_olmicro_train_cuda.sh rlvr 300`

Verifiable in-context key-value associative recall (`"K:a0b1?b=" -> '1'`, `192` train / `48` strictly unseen held-out prompts) on the `288,256`-parameter 5-layer hybrid Olmicro starting from a format-only base warmstart (50/50 random bit prior after `'='`, zero task SFT), running `300` on-policy GRPO steps (`G = 4` rollouts/prompt, zero-variance group skipping, Schulman `k3` KL `beta = 0.05`, `169` applied updates, `27.62 s` wall on RTX 4080):

- **Train accuracy:** `93/192 (48.4%) -> 143/192 (74.5%)`
- **Strictly unseen held-out accuracy:** `27/48 (56.2%) -> 37/48 (77.1%)` (peaking at `39/48 = 81.2%` at steps `75`, `150`, and `225`)
- **FP32 rollout-vs-trainer logprob drift:** `2.374e-07` (well below the `1e-3` refusal bound)
- **Schulman `k3` KL:** `0.1673` (step 75) -> `0.2688` (step 300)

## Chapters 279 & 284 hardware receipts on real `allenai/olmicro-275m-base`

Recorded in [psionic-ch276-olmicro-cuda-2026-11-30.md](psionic-ch276-olmicro-cuda-2026-11-30.md) on the same RTX 4080:
- **Ch 279 (`OLMICRO_MAX_SEQ=65536 OLMICRO_LONG_BENCH=4096`):** full `65,536`-token residency consumes `1,456.00 MiB` VRAM (`1,024.00 MiB` FP32 KV + `8.38 MiB` O(1) FP32 GDN state), `4,096`-token prefill runs at `301.4 tok/s`, and live decode at `pos = 65,535` completes with finite logits (`4,816 ms` with 1-thread-per-head scalar reference attention).
- **Ch 284 (`OLMICRO_SPEC_CHECK=1`):** `K = 4` speculative verification with injected rejection at index 2 snapshots all 8 FP32 GDN states in `0.934 ms`, restores in `0.643 ms`, and recovers **`0.000000e+00`** bit-exact logits across all `100,352` vocab entries.
