# Psionic Chapters 275–276: Olmicro pin contract and real 275M-base Metal/CPU parity

2026-11-30, Apple M5 Max (128 GiB unified memory, `MTLGPUFamilyApple10`, `107.52 GiB` recommended GPU working set) / Darwin arm64. Coax compiler `coax0 0.52.0` (release `e185415f9f5d`).

## Scope and honest status

- **Chapter 275 (`Olmicro architecture, pins and tokenizer`):** `implemented`, `qualified_targets: ["cpu"]`. All five Olmicro scales (`275M`, `450M`, `810M`, `1.4B`, `2.7B`), exact 64K context accounting, three-stage token budgets, and OLMo 3 tokenizer digit-splitting canary verified by Coax `#authority` checks, zero surviving mutants, and independent Python oracle `psionic/tests/olmicro_pin_oracle.py`.
- **Chapter 276 (`Execute Olmicro on CPU, Metal and CUDA`):** `partly implemented`, `qualified_targets: ["cpu", "metal"]`.
  - **Qualified:** Coax `#authority` CPU binary64 reference (`psionic/lib/olmicro-layer.coax`), Coax `#authority` Metal/CUDA compute kernels (`psionic/lib/device/olmicro-kernels.coax`), offline example `psionic/examples/olmicro-forward.coax` (debug & release match fixture byte-for-byte), and real end-to-end execution of `allenai/olmicro-275m-base` (`275,493,760` BF16 parameters across 192 tensors, 8 Gated DeltaNet + 2 NoPE gated attention layers + 100,352-row `lm_head`) on Apple M5 Max Metal GPU (`coax metal-compute`) vs. Coax-C CPU (`coax c`) vs. independent pure-C IEEE-754 binary64 oracle.
  - **Not yet qualified:** Execution on an NVIDIA GPU host (`cuda` target). `./coax/bin/coax cuda psionic/lib/device/olmicro-kernels.coax --release` emits 515 lines of CUDA C cleanly; executing and verifying `olmicro-275m-base` on an NVIDIA GPU remains open and is why Chapter 276 stays `partly implemented` with `qualified_targets: ["cpu", "metal"]`.

## Pinned upstream artifact digests (`allenai/olmicro-275m-base`)

Downloaded read-only to `~/.openagents/models/olmicro-275m-base/` (not committed to git) and verified against official Hugging Face `SHA256SUMS`:

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| `config.json` | 1,297 | `1900e8c4d0650adc1a522f3f1267f33dc3bab0c1dd3bd35e8d8e967861593b45` |
| `tokenizer.json` | 6,784,580 | `18e309ad7f9c60037eaf26aca401a96128187cad2bdfa01a508dca7526bf6300` |
| `model.safetensors` | 551,009,096 | `bb77306893c698ce69e17d66c6eb855da8766147bf6ecff74f2b5afdbe31ff9d` |

`model.safetensors` verified by `psionic/platform/olmicro-metal.c`: `192` tensors, all `BF16`, `275,493,760` exact parameters (`550,987,520` weight bytes + `21,568` header bytes + `8` length bytes).

## Mutation-test receipts (`#authority;` Coax libraries)

All four Chapter 275–276 `#authority` libraries reached **zero surviving mutants** under `./coax/bin/coax mutate FILE --root-only`:

| File | Mutants | Killed | Survived | Marked equivalent |
| --- | ---: | ---: | ---: | ---: |
| `psionic/lib/olmicro-config.coax` | 298 | 298 | 0 | 0 |
| `psionic/lib/olmicro-tokens.coax` | 55 | 54 | 0 | 1 |
| `psionic/lib/olmicro-layer.coax` | 397 | 396 | 0 | 1 |
| `psionic/lib/device/olmicro-kernels.coax` | 271 | 270 | 0 | 1 |
| **Total** | **1,021** | **1,018** | **0** | **3** |

## Coax Metal & CUDA lowering

Command: `psionic/tests/run_olmicro_metal.sh`

- `project.metal`: 808 lines (`dv_matvec`, `dv_reduce`, `dv_project`)
- `layer.metal`: 1,693 lines (`dl_conv_state`, `dl_add`, `dl_swiglu`)
- `olmicro-kernels.metal`: 1,211 lines (`om_embed_norm`, `om_rmsnorm`, `om_gdn_gates`, `om_gdn_qk`, `om_gdn_scan_state`, `om_gdn_gate_norm`, `om_qk_norm_nope`, `om_attn_causal_gated`)
- `olmicro-kernels.cu`: 515 lines (CUDA C emission verified; NVIDIA GPU execution pending)

All three Metal modules compiled with `pm_compile` (fast math OFF, `DEVICE-F32-CHUNKED-v1` / `APPLE-FF-v1`).

## Real `allenai/olmicro-275m-base` Metal vs. Coax-C CPU vs. binary64 oracle

### Prompt 1: `"Paris is the capital of"` (`[60704, 374, 279, 6864, 315]`)

Command: `timeout 120 psionic/tests/run_olmicro_metal.sh 16 60704 374 279 6864 315`

- **Top-5 logits (all 4 runs identical to 4 decimal places):**
  `9822 (" France") = 10.7240`, `279 (" the") = 8.8085`, `264 (" a") = 7.6320`, `4606 (" Europe") = 6.8006`, `8753 = 6.7576`
- **Max abs logit diff across all `100,352` vocab logits:**
  - Metal GPU (`dv_matvec` step) vs. Coax-C CPU: **`0.000000e+00`** (bit-for-bit identical!)
  - Metal GPU step (`dv_matvec`) vs. Metal GPU single-batch prefill (`dv_project`): `1.096725e-05`
  - Metal GPU vs. independent pure-C IEEE-754 `double` oracle: `7.525745e-06`
- **Greedy 16-token Metal continuation:**
  `' France, and the largest city in the country. It is the seat of the'`
  (`9822 11 323 279 7928 3363 304 279 3224 13 1102 374 279 10954 315 279`)
- **Apple M5 Max timings (scalar `dv_matvec` + 1-item `om_rmsnorm`, fast math OFF):**
  - 15 autoregressive decode steps: `19.36 ms/tok` GPU (`51.6 tok/s`), `19.86 ms/tok` wall (`50.4 tok/s`)
  - 5-token prompt via sequential `dv_matvec`: `100.77 ms` GPU (`114.78 ms` wall)
  - 5-token prompt via single-batch `dv_project` (`slices=1`): `360.58 ms` GPU (`360.85 ms` wall)
  - 5-token prompt on CPU: `0.338 s` (Coax-C), `0.374 s` (independent binary64 oracle)

### Prompt 2: `"The capital of France is"` (`[791, 6864, 315, 9822, 374]`)

Command: `timeout 120 psionic/tests/run_olmicro_metal.sh 16 791 6864 315 9822 374`

- **Top-5 logits:**
  - Metal step / Metal batch / Coax-C CPU: `279 (" the") = 9.0724`, `12366 (" Paris") = 8.5090`, `264 (" a") = 8.1538`, `198 ("\n") = 8.0531`, `271 ("\n\n") = 8.0394`
  - Independent binary64 oracle: `279 = 9.0724`, `12366 = 8.5091`, `264 = 8.1539`, `198 = 8.0531`, `271 = 8.0394`
- **Max abs logit diff across all `100,352` vocab logits:**
  - Metal GPU vs. Coax-C CPU: **`0.000000e+00`** (bit-for-bit identical!)
  - Metal GPU step vs. Metal GPU single-batch prefill: `8.106232e-06`
  - Metal GPU vs. independent pure-C IEEE-754 `double` oracle: `4.724020e-06`
- **Greedy 16-token Metal continuation:**
  `' the city of ___, which is located in the ___ region of France.\nA'`
  (`279 3363 315 1328 7022 902 374 7559 304 279 7588 5654 315 9822 627 32`)
- **Apple M5 Max timings:**
  - 15 autoregressive decode steps: `19.71 ms/tok` GPU (`50.7 tok/s`), `21.35 ms/tok` wall (`46.8 tok/s`)
