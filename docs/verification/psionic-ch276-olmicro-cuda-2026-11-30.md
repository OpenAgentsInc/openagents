# Psionic Chapter 276: Real `allenai/olmicro-275m-base` execution on NVIDIA RTX 4080 CUDA

2026-11-30, NVIDIA GeForce RTX 4080 (`sm_89`, `76` SMs, `15,937 MiB` total VRAM, CUDA Driver `595.71.05` / `13020`, NVRTC `13.2.51`) on Linux x86_64 (`coderos-4080`, NixOS 6.18.49). Coax compiler `coax0 0.52.0`.

## Scope and honest status

- **Chapter 276 (`Execute Olmicro on CPU, Metal and CUDA`):** promoted to **`implemented`**, `qualified_targets: ["cpu", "metal", "cuda"]`.
  - **Qualified:** Coax `#authority` CPU binary64 reference (`psionic/lib/olmicro-layer.coax`, 396/397 mutants killed, 0 survived), Coax `#authority` device compute kernels (`psionic/lib/device/olmicro-kernels.coax`, 270/271 mutants killed, 0 survived), and real end-to-end execution of `allenai/olmicro-275m-base` (`192` BF16 tensors, `275,493,760` parameters, SHA-256 `bb77306893c698ce69e17d66c6eb855da8766147bf6ecff74f2b5afdbe31ff9d`) on:
    - **CPU** (`coax c` + independent pure-C IEEE-754 binary64 oracle),
    - **Apple M5 Max Metal** (`psionic/platform/olmicro-metal.c`, receipt [psionic-ch276-olmicro-2026-11-30.md](psionic-ch276-olmicro-2026-11-30.md)), and
    - **NVIDIA GeForce RTX 4080 CUDA** (`psionic/platform/olmicro-cuda.c` + `psionic/platform/cuda-host.c`, this receipt).
  - **Honest boundaries:** Real-weight parity is verified on `allenai/olmicro-275m-base`; larger scales (`450M`, `810M`, `1.4B`, `2.7B`) are covered by the verified architectural and residency contract (`psionic/lib/olmicro-config.coax`, `psionic/lib/olmicro-layer.coax`) without downloading multi-gigabyte checkpoints yet. Current projections use Coax's exact scalar `dv_matvec` / `dv_project` (`--fmad=false --prec-div=true --prec-sqrt=true --ftz=false`) and 1-thread-per-head `om_attn_causal_gated` rather than tensor-core GEMM or split-K FlashDecoding.

## Coax CUDA lowering and NVRTC compilation

Command: `psionic/tests/run_olmicro_cuda.sh`

- `project.cu`: `366` lines (`dv_matvec`, `dv_reduce`, `dv_project`)
- `layer.cu`: `720` lines (`dl_conv_state`, `dl_add`, `dl_swiglu`)
- `olmicro-kernels.cu`: `515` lines (`om_embed_norm`, `om_rmsnorm`, `om_gdn_gates`, `om_gdn_qk`, `om_gdn_scan_state`, `om_gdn_gate_norm`, `om_qk_norm_nope`, `om_attn_causal_gated`)
- NVRTC compilation (`compute_89`, `--fmad=false --prec-div=true --prec-sqrt=true --ftz=false`): `6.059 s` cold, `0.007 s` PTX-cached warm load (`0.297 s` total weight load + upload).
- VRAM footprint (`max_seq = 256`): `428.00 MiB` total device delta (`402.66 MiB` BF16 weight arena + F32 norms/conv + GDN FP32 states + NoPE KV + scratch).

## Real `allenai/olmicro-275m-base` CUDA vs. Coax-C CPU vs. binary64 oracle

### Prompt 1: `"Paris is the capital of"` (`[60704, 374, 279, 6864, 315]`)

Command: `OLMICRO_SPEC_CHECK=1 psionic/tests/run_olmicro_cuda.sh 16 60704 374 279 6864 315`

- **Top-5 logits (identical across CUDA step, CUDA batch, Coax-C CPU, Apple M5 Max Metal, and binary64 oracle):**
  `9822 (" France") = 10.7240`, `279 (" the") = 8.8085`, `264 (" a") = 7.6320`, `4606 (" Europe") = 6.8006`, `8753 = 6.7576`
- **Max abs logit diff across all `100,352` vocab logits:**
  - RTX 4080 CUDA (`dv_matvec` step) vs. Coax-C CPU: **`0.000000e+00`** (bit-for-bit identical — and bit-for-bit identical to Apple M5 Max Metal!)
  - RTX 4080 CUDA step vs. single-batch multi-token prefill (`dv_project`): `1.049042e-05`
  - RTX 4080 CUDA vs. independent pure-C IEEE-754 binary64 oracle: `7.525745e-06`
- **Greedy 16-token RTX 4080 CUDA continuation:**
  `' France, and the largest city in the country. It is the seat of the'`
  (`9822 11 323 279 7928 3363 304 279 3224 13 1102 374 279 10954 315 279`)
- **NVIDIA RTX 4080 timings (strict IEEE FP32, `--fmad=false`):**
  - 15 autoregressive decode steps: `16.65 ms/tok` GPU (`60.0 tok/s`), `16.90 ms/tok` wall (`59.2 tok/s`)
  - 5-token prompt single-batch prefill (`dv_project`): `39.51 ms` GPU (`39.53 ms` wall)
  - 5-token prompt token-by-token (`dv_matvec`): `85.01 ms` GPU (`85.07 ms` wall)
- **Live CUDA K=4 speculative GDN rollback check (`OLMICRO_SPEC_CHECK=1`, Ch 284 hardware evidence):**
  - Snapshot all 8 GDN FP32 states + 4-tap conv histories (`8.38 MiB`): `0.934 ms`
  - Batch verify `K = 4` draft with injected mismatch at draft token 2: `38.07 ms`
  - Restore GPU GDN snapshot on rejection: `0.643 ms`
  - Replay accepted prefix + true token vs. clean unspeculated decode across all `100,352` logits: `top_rb = 7928`, `top_ref = 7928`, max abs diff = **`0.000000e+00`** (bit-exact rollback on real GPU!).

### Prompt 2: `"The capital of France is"` (`[791, 6864, 315, 9822, 374]`)

Command: `psionic/tests/run_olmicro_cuda.sh 16 791 6864 315 9822 374`

- **Top-5 logits:**
  `279 (" the") = 9.0724`, `12366 (" Paris") = 8.5090`, `264 (" a") = 8.1538`, `198 ("\n") = 8.0531`, `271 ("\n\n") = 8.0394`
- **Max abs logit diff across all `100,352` vocab logits:**
  - RTX 4080 CUDA vs. Coax-C CPU: **`0.000000e+00`**
  - RTX 4080 CUDA step vs. single-batch prefill: `8.106232e-06`
  - RTX 4080 CUDA vs. independent pure-C IEEE-754 binary64 oracle: `4.724020e-06`
- **Greedy 16-token RTX 4080 CUDA continuation:**
  `' the city of ___, which is located in the ___ region of France.\nA'`
  (`279 3363 315 1328 7022 902 374 7559 304 279 7588 5654 315 9822 627 32`)
- **NVIDIA RTX 4080 timings:**
  - 15 autoregressive decode steps: `16.43 ms/tok` GPU (`60.9 tok/s`), `16.68 ms/tok` wall (`60.0 tok/s`)
  - 5-token prompt single-batch prefill: `39.54 ms` GPU (`39.57 ms` wall)

## Live 64K-context residency and long-context benchmark on RTX 4080 (Ch 279 hardware evidence)

Command: `OLMICRO_MAX_SEQ=65536 OLMICRO_LONG_BENCH=4096 psionic/tests/run_olmicro_cuda.sh 16 60704 374 279 6864 315`

- **Full `65,536`-token VRAM delta on RTX 4080:** **`1,456.00 MiB`** (`1.42 GiB` out of `15,937 MiB` total VRAM!):
  - BF16 weights (`w_arena`): `402.66 MiB`
  - 2 NoPE full-attention layers FP32 KV cache @ `65,536` tokens: `1,024.00 MiB` (`512 MiB` if BF16 KV)
  - All 8 Gated DeltaNet layers FP32 recurrent state + 4-tap conv history: **`8.38 MiB`** (strict `O(1)` regardless of context length)
- **Live 4,096-token chunked prefill (`64`-token chunks):** `13.590 s` GPU (`301.4 tok/s`)
- **Live decode at `pos = 4096` (8 steps):** `298.07 ms/tok` GPU (`3.4 tok/s`)
- **Live decode at `pos = 65,535` (full 64K position, finite logits):** `4,816.20 ms` GPU (`top1 = 315`, `finite = 1`). The `pos = 4096` and `pos = 65,535` single-token decode latency honestly reflects `om_attn_causal_gated` launching 1 thread per head (8 threads total across 76 SMs) for reference parity; split-K FlashDecoding is needed for fast decode beyond 4K tokens.
