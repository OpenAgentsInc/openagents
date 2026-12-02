# Apple Neural Engine via `ane-native`: Psionic Architecture & Target Audit

**Date:** 2026-12-01  
**Status:** Read-only comparative technical audit  
**Scope & Hygiene:** The sibling checkout at `~/work/ane-native` was inspected read-only; no scripts, CMake builds, benchmarks, or diagnostic executables from that repository were run on this machine (per `AGENTS.md` untrusted-repo policy).

## Source pins

| Source | Revision / identifier | License / notes |
| --- | --- | --- |
| External repository | [`paoloanzn/ane-native`](https://github.com/paoloanzn/ane-native) at `c05cf9f5ba0221e8b86b169046c006ea36a4e622` (`v0.1.0`) | **No `LICENSE` file in repository** (all-rights-reserved by default; do **not** copy or vendor code). Inspected read-only at `~/work/ane-native`. Upstream verified host: Apple M4, macOS 26.7.1 (`25G241`), Apple clang 21.0.0. |
| Psionic / OpenAgents baseline | `origin/main` at `5113fd80a6` | Post-Cloud TPU Milestone 1 live hardware gate ([`targets/tpu.md`](targets/tpu.md)), Metal 4 Neural Accelerator Inkling Sprints 1–72 ([`targets/inkling-metal-report.md`](targets/inkling-metal-report.md)), Parakeet Metal ([`ch153`](../book/ch153-transcribe-with-parakeet.md)), GR00T Metal ([`ch169`](../book/ch169-execute-a-groot-policy.md)), and `apple-fm` bridge ([`psionic/apple-fm/`](../apple-fm/README.md)). |

---

## Executive summary

`ane-native` is a clean, minimal (~1,440 LOC core; ~5,561 LOC total including tests, examples, benchmarks, and hardware diagnostics) C and header-only C++17 SDK that compiles and executes MIL (Model Intermediate Language) programs directly on the Apple Neural Engine via macOS's private `AppleNeuralEngine.framework`, bypassing Core ML's `MLModel` wrapper. Its upstream MobileNetV2 benchmark on Apple M4 reports **0.395 ms/image** vs. **0.573 ms/image** for Core ML (`MLComputeUnitsCPUAndNeuralEngine`, ~1.45× faster) and **1.842 ms/image** for Core ML CPU (~4.66× faster).

Audited against Psionic's book, invariants, and current Apple Silicon + Cloud TPU backends, four conclusions stand out:

1. **Do not adopt or vendor `ane-native`, and do not move LLM/MoE inference off Metal 4.** First, `ane-native` has **no license** and implements graph lowering in C++ (violating Psionic's Coax-first boundary). Second, on Apple Silicon M5+, Psionic already compiles single-source Coax kernels directly onto GPU **Metal 4 Neural Accelerators** (`MetalPerformancePrimitives::matmul2d` in [`coax/lib/compute/apple.coax`](../../coax/lib/compute/apple.coax)), hitting **2,326.9 tok/s prefill** and **81–130 tok/s decode** on Inkling 2 Mini with zero-copy `mmap`, `IQ4_NL`/`Q4S`/`NVFP4`/`MXFP8` weights, dynamic top-8 MoE routing, variable KV contexts, and public App-Store-safe APIs. ANE's fixed-shape `[1, C, H, W]` FP16/Int8 graph model, 256 MiB surface/weight envelope, and lack of custom 4-bit register dequantization make it a poor fit for Psionic's autoregressive LLM and training stacks.
2. **ANE's real niche in Psionic is heterogeneous offload for small, fixed-shape encoders.** Vision encoders ([Ch. 142](../book/ch142-pixels-convolutions-and-patches.md), [Ch. 144 C-RADIO](../book/ch144-see-with-c-radio.md), [Ch. 169 GR00T vision tower](../book/ch169-execute-a-groot-policy.md)), fixed-window audio encoders ([Ch. 153 Parakeet](../book/ch153-transcribe-with-parakeet.md), [Whisper](transcribe.md)), and millisecond decision/routing encoders ([Ch. 222 `s1-llm-auto-router`](../book/ch222-a-decision-in-milliseconds.md), [Ch. 284 Olmicro routers](../book/ch284-ship-local-olmicro-specialists-and-drafters.md)) match ANE's hardware strengths and can run **concurrently** with the GPU (freeing Metal for rendering or Inkling decode) at low power.
3. **Psionic's Cloud TPU backend (`psionic/lib/tpu/` + `psionic/platform/tpu-host.{h,c}`) already defines the exact Coax-first pattern for an ANE backend if we ever build one.** Both TPU and ANE are whole-program fixed-shape graph compilers fed textual IR (StableHLO MLIR vs. Core ML MIL) over a thin `dlopen` C11 host with strict ABI checks and no silent CPU fallback.
4. **Before choosing private `AppleNeuralEngine.framework` over public `CoreML.framework`, weigh the actual delta.** `ane-native`'s own benchmark puts the Core ML wrapper overhead at **~0.18 ms per evaluation** (`0.573` vs. `0.395 ms` on M4 MobileNetV2). That matters for sub-millisecond routers or high-FPS vision encoders, whereas on 20–200 ms speech/ViT encoders the overhead is <1% and public Core ML avoids macOS point-release breakage and iOS/App Store prohibition.

---

## 1. Technical anatomy of `ane-native`

### 1.1 Public API & implementation (`include/ane/ane.{h,hpp}`, `src/ane.cpp`)

`ane-native` exposes a C ABI (`include/ane/ane.h`, 180 lines) with a header-only C++17 RAII/exception wrapper (`include/ane/ane.hpp`, 155 lines), backed by one 1,105-line C++17 source file (`src/ane.cpp`):

- **Zero Objective-C source files in the library:** Dynamically opens `/System/Library/PrivateFrameworks/AppleNeuralEngine.framework/Versions/A/AppleNeuralEngine` via `dlopen(RTLD_LOCAL | RTLD_NOW)` and calls Objective-C selectors directly via typed `objc_msgSend` casts.
- **Strict runtime ABI verification (`abi()`):** Before first execution, checks `method_getTypeEncoding` against hardcoded arm64 ObjC type strings for every selector on `_ANEInMemoryModelDescriptor`, `_ANEInMemoryModel`, `_ANEDeviceInfo`, `_ANEIOSurfaceObject`, and `_ANERequest`. Any OS drift fails deterministically with `ANE_ABI` rather than invoking an incompatible selector.
- **Offline envelope preflight (`ane_preflight`):** Validates UTF-8 MIL text (`<= 16 MiB`, printable ASCII/UTF-8, no binary control bytes) and up to 32 canonical little-endian **MILBlob v2** weight files (`<= 256 MiB` total, version `2`, `0xdeadbeef` 64-byte-aligned record headers, FP16/FP32/signed Int8 payloads only, unique case-insensitive ASCII basenames).
- **Staging, compilation & layout binding (`ane_open`):**
  1. Instantiates `_ANEInMemoryModelDescriptor` (`modelWithMILText:weights:optionsPlist:`) and `_ANEInMemoryModel` (`inMemoryModelWithDescriptor:`).
  2. Reads `hexStringIdentifier` and stages `model.mil` + `weights/<name>` into `$DARWIN_USER_TEMP_DIR/<hexStringIdentifier>` via non-overwriting `mkdir(..., 0700)` and `O_CREAT | O_EXCL | O_NOFOLLOW`.
  3. Calls synchronous `compileWithQoS:options:error:` and `loadWithQoS:options:error:` (`QOS_CLASS_DEFAULT`), recording compile/load nanoseconds separately.
  4. Parses `modelAttributes` (`NetworkStatusList`, `ANEFModelDescription`, `ANEFModelProcedures`, `kANEFModelProcedureNameToIDMapKey`) to bind up to 32 procedures and up to 32 inputs/outputs per procedure, extracting exact `Channels`, `Height`, `Width`, `RowStride`, `PlaneStride`, and `BatchStride`. Refuses non-planar layouts or `Batches != 1` / `Depth != 1` / `Interleave != 1`, and caps total session surface bytes at 256 MiB.
  5. Allocates 1D byte-sized `IOSurfaceRef` backing buffers wrapped with `_ANEIOSurfaceObject` and builds a persistent `_ANERequest` per procedure.
- **Dual authoring surface:**
  - **FP16 Graph Builder (`ane_graph` / `ane::graph`):** Builds a single-procedure fixed-shape `[1, C, H, W]` FP16 DAG without writing MIL: `input`, `constant`/`constant_f16`, `matmul`, `matmul_by_rows` (emits MIL `split` + per-block `matmul` + `concat`, up to 32 blocks), axis-broadcasting `add`/`mul`, `relu`, and `output`. Caps: 1,024 values, 32 inputs, 32 outputs, extents `1..4096`, `M × N × K <= 2^28`, 256 MiB per tensor/packed weights/I/O surfaces. Lowers to `program(1.3) { func main<ios18>(...) }` plus one packed `graph.bin` MILBlob v2 file.
  - **Raw MIL + weights (`ane_open`):** Accepts arbitrary MIL text and MILBlob v2 weights (demonstrated in examples for `max_pool`, `reduce_sum`, `conv`, and in diagnostics for `quantize`/`dequantize`, `constexpr_affine_dequantize`, `sigmoid`, and multi-procedure models).
- **Host I/O & zero-copy linking:**
  - `ane_write`/`ane_read` copy dense host `float` arrays in `C,H,W` order into/out of strided `IOSurface` memory (converting to/from `_Float16` per row); `ane_write_f16`/`ane_read_f16` transfer raw `uint16_t` IEEE binary16 words directly.
  - `ane_evaluate_linked` substitutes ready output `_ANEIOSurfaceObject` handles from another procedure or session directly into a consumer's `_ANERequest` without host staging, enforcing exact dtype, shape, and stride equality.

### 1.2 Upstream MobileNetV2 benchmark (`benchmarks/`)

`benchmarks/workload.py` pins PyTorch 2.7.0 / `torchvision` MobileNetV2 weights and three images by SHA-256, exports a checksum-pinned FP16 `.mlpackage` (`coremltools==9.0`, `macOS15` deployment target), and streams 3 warm-up + 31 measured 224×224 crops plus FP32 PyTorch reference logits to `benchmarks/mobilenet_v2.mm`. The harness interleaves implementations and rejects any result with max logit error `> 0.25`, RMS error `> 0.05`, or top-1 gap `> 0.1`:

| Implementation | Upstream median latency (Apple M4, macOS 26.7.1 / `25G241`, batch 1) | Relative speed |
| --- | ---: | ---: |
| Core ML CPU (`MLComputeUnitsCPUOnly`) | `1.842 ms/image` | `1.00×` |
| Core ML CPU + ANE (`MLComputeUnitsCPUAndNeuralEngine`) | `0.573 ms/image` | `3.21×` |
| `ane-native` (direct MIL + `AppleNeuralEngine.framework`) | `0.395 ms/image` | `4.66×` (`1.45×` vs. Core ML CPU+ANE) |

*Scope note (per Psionic [Ch. 17](../book/ch017-qualify-honestly.md) & [Ch. 172](../book/ch172-benchmark-a-service-not-a-kernel.md)):* These are upstream single-host numbers for one batch-1 FP16 vision CNN, not Psionic measurements. They measure normalized-tensor-to-logits latency only (excluding decode/resize and model compile/load time).

### 1.3 Hardware & compiler diagnostics (`diagnostics/`, ~40% of the repo)

Gated behind `-DANE_BUILD_DIAGNOSTICS=ON` and hard-pinned to Apple M4 (`H16G`) / macOS build `25G241` (exit `77` skip elsewhere):

- **`compiler_plans.cpp` (1,163 lines):** Calls private `ANECompiler.framework` (`ANECCreateCompilerInputDictionary`, `ANECCompile`) offline and parses emitted Mach-O-like HWX binaries (`0xbeefface` header, `__TEXT,__text` task streams, `__DATA,__bss` virtual scratch, STABS `N_LSYM` local tensor symbols). Documents:
  - Compiler plist options (`L2CacheMode`, `L2Size`, `DRAMLimit`, `BSSLimit`, `DisableRegisterPacking`, `DisableMergeActivation`, sigmoid flags) and target-key case sensitivity (`h16g` vs. `H16G`).
  - Exact single-byte ALU op selectors (`add=0x00`, `mul=0x04`, `maximum=0x08`, `minimum=0x0c`) and single-bit conv+ReLU epilogue fusion (`0x174` bit 16).
  - Concrete L2-spill behavior: an unpartitioned `[1, 32, 256, 256]` two-conv chain spills `4 MiB` into `__DATA,__bss` (`12,604,260 B` compiler DRAM estimate), whereas an 8-way row-split (`split` + per-strip conv pair + `concat`) eliminates virtual BSS scratch (`8,415,388 B` estimate) and passes a 10 MiB live `DRAMLimit` gate where the whole graph is refused.
- **`runtime_characterization.cpp` (1,048 lines):** Live hardware experiments documenting:
  - **Accumulation precision (`accumulation_survey`):** Across K-axis reorderings (`K ∈ {32, 128, 256}`) with `±2048` cancellation terms where serial FP16 loses precision, M4 FP16 matmul returns exact integer sums independent of K ordering (confirming wider-than-FP16 internal accumulation).
  - **W8A8 quantization semantics (`quantized_test`):** Tests `constexpr_affine_dequantize` (Int8 weights) + `quantize`/`dequantize` (Int8 activations) and verifies ties round **away from zero** (`std::round`), not round-to-nearest-even.
  - **Weight/operand rounding (`weight_sweep` / `weight-control`):** Isolates a 1-ULP rounding shift on constant conv weights and dynamic matmul operands vs. exact pass-through on positive ReLU.
  - **Chained linear SGD (`linear_training_test`):** Runs 4 steps of exact closed-form `1/2 ||XW - T||^2` SGD (`32×16×32` Hadamard design) across four sessions (`fwd`, `err`, `dw`, `dx`) chained zero-copy via `ane_evaluate_linked`.
  - **Optional `IOReport` telemetry (`energy_test`, `weight-traffic`, `graph-traffic`, `spill-traffic`):** Weak-links `libIOReport` to sample system-wide ANE power (`Energy Model` / `ANE` in `mJ`) and DRAM fabric read/write counters (`AMC Stats` / `Perf Counters`: `ANE NRT AF RD/WR`, `ANE DCS RD/WR`).

---

## 2. How `ane-native` maps to Psionic's book, docs, and code

### 2.1 Current Psionic Apple Silicon & accelerator landscape

Psionic currently models four execution devices across its core placement, IR, and serving capability layers — **CPU, CUDA, Metal, and Cloud TPU** — with no `ane` backend anywhere in `psionic/lib/` or `psionic/platform/`:

| Psionic layer / file | Current devices / mechanism | Notes relative to ANE |
| --- | --- | --- |
| [`psionic/lib/tensor-placement.coax`](../lib/tensor-placement.coax) ([Ch. 6](../book/ch006-one-tensor-several-devices-and-dtypes.md)) | `TdDevice :: {cpu; cuda; metal; tpu}` | Owns `f32`/`f16`/`bf16` allocations, strided views, explicit refusal (`absent`) with zero CPU fallback. Legacy imperative C runners refuse `tpu` until whole-program execution is qualified. |
| [`psionic/lib/tensor-ir.coax`](../lib/tensor-ir.coax) ([Ch. 38](../book/ch038-a-tensor-program-becomes-an-execution-plan.md)) | `TiPlacement :: {target; cpu; cuda; metal; tpu}`, `f32` only, ≤ 32 nodes | Straight-line SSA graph (`matmul`, `add`, `multiply`, `relu`, `sum`, `layernorm`, `view`, `reshape`, `gather`, plus CPU-only `conv2d`/`avgpool2d`/`maxpool2d`). Structurally closer to `ane_graph` than imperative kernels, but currently `f32`-only and CPU/GPU-oriented. |
| [`psionic/lib/serve-capability.coax`](../lib/serve-capability.coax) ([Ch. 173](../book/ch173-serve-a-model-with-an-honest-capability.md)) | `CpBackend :: {none; cpu; cuda; metal; tpu}` | Qualification gate binds `(digest, backend, numerical_profile)` to Ch. 17 evidence; an ANE engine would require its own `CpBackend` variant and named numerical profile. |
| [`coax/lib/compute/apple.coax`](../../coax/lib/compute/apple.coax) + [`psionic/platform/metal-host.{h,m}`](../platform/metal-host.h) ([Ch. 47](../book/ch047-elephant-on-metal.md), [Ch. 269](../book/ch269-inkling-2-mini-on-metal.md)) | Single-source Coax → MSL + Metal 4 `MetalPerformancePrimitives::matmul2d` | Directly drives Apple M5 GPU **Neural Accelerators**, zero-copy `mmap` (`pm_wrap`), double-buffered async tickets (`pm_submit_async`), 2-in-flight GPU chaining (`pm_submit_async_after`), and `MTLBinaryArchive` disk caching — all over **public Apple Metal APIs**. |
| [`psionic/lib/tpu/`](../lib/tpu/types.coax) + [`psionic/platform/tpu-host.{h,c}`](../platform/tpu-host.h) ([`targets/tpu.md`](targets/tpu.md)) | Coax `#authority` admission + deterministic textual **StableHLO MLIR** emitter + thin C11 `dlopen("libtpu.so")` PJRT host | **Direct architectural template for any future ANE backend:** whole-program compiled accelerator, textual IR emitted from Coax, `dlopen` host with strict ABI checks (`PT_ABI`/`PT_ABSENT`), disk executable cache, and async event handles. |
| [`psionic/apple-fm/`](../apple-fm/README.md) + [`psionic/lib/apple-fm.coax`](../lib/apple-fm.coax) | Out-of-process Swift bridge to public macOS 26 `FoundationModels` | Deliberately quarantined to non-critical Coder UI recaps; exposes no logits, probabilities, or deterministic replay. |

### 2.2 Side-by-side comparison: `ane-native` vs. Psionic host & backend invariants

| Dimension | `ane-native` (`v0.1.0`) | Psionic Metal 4 (`metal-host.m` + `inkling-metal.c`) | Psionic Cloud TPU (`lib/tpu/` + `tpu-host.c`) | Audit finding |
| --- | --- | --- | --- | --- |
| **Where graph / IR logic lives** | C++17 inside `src/ane.cpp` (`ane_graph` lowering + MILBlob v2 packer) | Coax (`psionic/lib/inkling/kernels.coax`, `coax/lib/compute/apple.coax`) | Coax (`psionic/lib/tpu/{types,admit,stablehlo}.coax`) | Adopting `ane-native`'s C++ graph builder would violate `AGENTS.md` ("Coax first") and [`architecture.md`](architecture.md). Coax should own MIL emission and MILBlob v2 packing. |
| **Host ABI & language** | C ABI backed by C++17 (`libc++` required even for C clients) | Pure ObjC/C11 (`metal-host.m`, zero `libc++`) | Pure C11 (`tpu-host.c`, zero `libc++`, vendored Apache-2.0 `pjrt_c_api.h`) | Psionic's thin C11 host boundary is cleaner and lighter. |
| **Runtime ABI guard & fallback policy** | `dlopen` + exact `method_getTypeEncoding` checks → `ANE_ABI` / `ANE_UNAVAILABLE`; **no silent CPU fallback** | Explicit `PM_ABSENT` / `PM_CHECK`; **no silent CPU fallback** | `dlopen` + `struct_size` / `major_version` checks → `PT_ABSENT` / `PT_ABI`; **no silent CPU fallback** | **Strong philosophical match.** `ane-native`'s selector-encoding check is the right safety standard for any dynamic private-framework shim. |
| **API stability & distribution** | Private `AppleNeuralEngine.framework` (verified on one OS build: M4 / `25G241`); **prohibited on iOS & Mac App Store** | Public Metal 3/4 (`MTLDevice`, `MTL4CommandBuffer`, MPP); safe for macOS notarized Desktop and iOS | Official OpenXLA PJRT C API (`libtpu.so`) on Linux Cloud TPU VMs | Private-framework fragility blocks making ANE a default path in shipped OpenAgents Desktop or iOS apps. |
| **Weight loading & memory cap** | Copies MIL + MILBlob v2 files to `$DARWIN_USER_TEMP_DIR/<hex>`; **256 MiB** weight & surface caps; FP16/FP32/Int8 only | Zero-copy `mmap` → `newBufferWithBytesNoCopy` (17.6 GB GGUF, `IQ4_NL`/`Q4S`/`Q8_0`/`NVFP4`/`MXFP8`) | Streaming safetensors shards → HBM (up to 626 GB packed MXFP4 across TP slices) | `ane-native` staging copies weights to disk and cannot touch multi-GB LLMs or custom 4-bit formats. |
| **Concurrent opens & caching** | Refuses second active open of identical model (`mkdir` collision on `<hexStringIdentifier>`); no compiled disk cache; crashed process leaves stale dir | Concurrent sessions supported; `MTLBinaryArchive` disk pipeline cache (`0.22–0.40 s` warm start) | `PJRT_Executable_Serialize` / `DeserializeAndLoad` disk cache (`<1 ms` warm load) | Stale temp-dir lockout and missing compiled-artifact reuse are real operational gaps in `ane-native`. |
| **Execution concurrency** | Synchronous only (`ane_evaluate` / `ane_evaluate_linked`); zero-copy `IOSurface` link across ANE sessions | Async double-buffered command buffers (`pm_submit_async`), 2-in-flight GPU chaining, concurrent compute encoders | Non-blocking `pt_execute_async` + per-device `PtEvent` handles | ANE lacks async host/device pipelining in `ane-native` and exposes no `IOSurface`↔`MTLBuffer`/`MTLTexture` handoff to Metal. |
| **Numerical profile & verifiability** | Opaque Apple `ANECompiler` HWX scheduling; FP16 wide-ish matmul accum + 1-ULP conv/matmul shifts; W8A8 ties-away-from-zero | Named profiles (`APPLE-FF-v1` float-float bit-checked; Metal 4 BF16 `2^-20` bound; `0.00e+00` grouped-MoE parity) | Named BF16/F32 XLA profiles verified against CPU F32 oracles (`max_abs` gates) | Compatible with Psionic **only** as an explicitly named approximate profile (Ch. 17/219), never as an exact replay class (Ch. 234). |

---

## 3. Workload-by-workload fit across Psionic's targets

Not all Psionic workloads look like MobileNetV2. Mapping ANE's physical and compiler constraints against Psionic's actual book targets clarifies where ANE helps and where Metal 4 already dominates.

### 3.1 Poor fit — Metal 4 wins decisively (do not target ANE)

| Psionic target / chapters | Why ANE is a mismatch | What Psionic already has |
| --- | --- | --- |
| **Inkling 2 Mini** ([Ch. 266–271](../book/ch269-inkling-2-mini-on-metal.md), [`targets/inkling-metal-report.md`](targets/inkling-metal-report.md)) | 26.4B total / 3.4B active looped MoE (`17.6 GB` `IQ4_NL` / `19.5 GB` `NVFP4+MXFP8`): exceeds ANE memory/staging limits by ~70×, requires custom 4-bit register dequantization, dynamic top-8-of-128 expert routing, variable KV lengths, SWA-1024 ring wrap, and `B=2..8` speculative verification with rollback. | Coax → Metal 4 Neural Accelerators hit **2,326.9 tok/s prefill** and **81–130 tok/s decode** on M5 Max with `0.00e+00` grouped-MoE DSpark verification and zero-copy `mmap`. |
| **gpt-oss-20b / 120b, DeepSeek V2-Lite / V4.1 Flash, Mammoth, Ergo 1.1T** ([Ch. 64–102](../book/ch072-gpt-oss-on-metal.md), [`targets/ergo.md`](targets/ergo.md)) | Multi-GB to 626 GB checkpoints, MXFP4/FP8/BF16 block scales, sparse MoE routing, paged/compressed KV caches, dynamic decode shapes. | Native Metal 4 (Mac), CUDA streaming/NVLink (NVIDIA), and Cloud TPU PJRT (`targets/tpu.md`). |
| **General training & autodiff** ([Ch. 103–137](../book/ch118-one-trainer-for-every-model.md), [Ch. 277–281](../book/ch277-differentiate-gated-deltanet-and-nope-blocks.md)) | `ane-native`'s `linear_training_test` only chains fixed `32×16×32` FP16 matmuls; real training requires F32/BF16/F64 master state (Ch. 124 AdamW/Muon), arbitrary backward ops, and dynamic microbatches without per-shape recompilation. | CPU/CUDA/Metal autodiff and compiled trainers (`psionic/lib/trainer-compiled.coax`, `olmicro-train-cuda.c`). |
| **Compiled exact cores / Executor Network** ([Ch. 226–238](../book/ch234-exact-replay-as-a-verification-class.md), [Ch. 283](../book/ch283-exact-cores-and-weight-space-surgery-on-olmicro.md)) | Requires deterministic exact replay and bit-verifiable traces; ANE HWX schedules vary by chip/OS build and exhibit opaque FP16/1-ULP rounding behavior. | CPU/CUDA/Metal exact-profile execution (`APPLE-FF-v1`, `CPU-f32-wide-v1`). |

### 3.2 Plausible high-leverage niches on Apple Silicon

Where ANE *does* provide value that even Metal 4 cannot replicate is **low-power concurrent execution alongside an already-busy Apple GPU** (e.g., while OpenAgents Desktop is running Inkling 2 Mini on Metal or rendering the Metaverse/Everglade scene):

| Psionic target / chapters | Shape & weight profile | Why ANE is compelling | Key hurdle to verify |
| --- | --- | --- | --- |
| **Millisecond decision routers** ([Ch. 222 `fe-tiny-v1` / `s1-llm-auto-router`](../book/ch222-a-decision-in-milliseconds.md), [Ch. 223 distilled Elephant router](../book/ch223-distill-elephant-into-a-small-router.md), [Ch. 284 Olmicro 275M/450M router](../book/ch284-ship-local-olmicro-specialists-and-drafters.md)) | Small dense encoder (e.g., mmBERT-small ~119M params, Int8/FP16 < 150 MiB) at fixed bucketed lengths (`128` / `512` tokens), single forward pass, no autoregressive KV loop. | Sub-5 ms routing at ~1–2 W **in parallel** with a large LLM resident on the Metal GPU (the Apple-Silicon equivalent of Ch. 47's Mac-router + 4080-generator split). Here `ane-native`'s ~0.18 ms dispatch savings over Core ML actually matter. | FP16/W8A8 logit distance must pass Ch. 219 centered log-space bounds and Ch. 50 quality cards (note Ch. 284's strict rule refusing narrow FP16 SSM state on Olmicro GDN layers — GDN recurrence would stay FP32 or on Metal/CPU). |
| **Vision encoders & CNNs** ([Ch. 142 `conv2d`/`pool`](../book/ch142-pixels-convolutions-and-patches.md), [Ch. 144 C-RADIO](../book/ch144-see-with-c-radio.md), [Ch. 169 GR00T camera tower](../book/ch169-execute-a-groot-policy.md)) | Fixed `[1, 3, H, W]` RGB inputs, dense conv/ViT patch blocks (`224×224`–`518×518`). Note `ch142`'s `conv2d` & pooling are still CPU-only in `tensor-ir.coax`! | Exact match for ANE's strongest hardware unit (as MobileNetV2 `0.395 ms` demonstrates). Offloads camera encoding in robotics loops ([Ch. 170](../book/ch170-close-the-simulated-control-loop.md)) and screenshot/multimodal encoding in Desktop without stealing GPU cycles. | Check FP16/Int8 tolerance vs. frozen C-RADIO and GR00T LIBERO action-endpoint bounds (GR00T's existing Metal profile uses F32 activations + float-float normalization). |
| **Speech encoders** ([Ch. 152–153 Parakeet FastConformer](../book/ch153-transcribe-with-parakeet.md), [Whisper encoder](transcribe.md)) | Fixed-window log-mel spectrograms (`<= 20.47 s` bounded utterances in Parakeet; 30 s chunks in Whisper). | Offloads hold-to-talk dictation encoding off the GPU and reduces laptop battery draw; TDT/Whisper decoding stays on CPU/Coax. | Parakeet's `model.safetensors` is `2.51 GB` F32 (~1.25 GB FP16 / ~625 MB Int8) — larger than `ane-native`'s 256 MiB cap; would require Int8/FP16 sharding across linked procedures or testing native ANE ceiling. At 50–150 ms utterance latency, Core ML's 0.18 ms overhead is negligible (<0.4%), making public Core ML strongly preferable to private APIs here. |

---

## 4. Critical risks, licensing, and invariant blockers

1. **Unlicensed external code (`No LICENSE file`):** `paoloanzn/ane-native` at `c05cf9f` ships no `LICENSE` file or license headers anywhere in the tree. Psionic **must not copy, vendor, or derive code** from `ane-native`. Any future ANE support in Psionic must be clean-room Coax + C11 (or use Apple's public `CoreML.framework`).
2. **Private macOS framework instability & platform restrictions:**
   - `AppleNeuralEngine.framework`, `ANECompiler.framework`, and `IOReport` are undocumented private Apple frameworks. Selector encodings, `modelAttributes` dictionary keys, and HWX/compiler behavior can break on any macOS point update.
   - Private frameworks are disallowed on iOS (`apps/openagents-ios/`) and Mac App Store distribution, and add support risk for notarized OpenAgents Desktop (`apps/openagents-desktop/`).
   - Apple's public **Metal 4 Neural Accelerators** (M5+) and public **Core ML (`MLComputeUnitsCPUAndNeuralEngine`)** provide official, forward-compatible access to Apple's matrix and ANE hardware.
3. **Operational traps observed in `ane-native` (to avoid in any clean-room design):**
   - **Global temp-dir collision on `hexStringIdentifier`:** Staging directly into `$DARWIN_USER_TEMP_DIR/<hex>` forbids two concurrent sessions of the same model and leaves wedged directories after a `SIGKILL`/crash. A clean-room host should isolate per-session staging or use deterministic content-addressed disk caches with flock/atomic rename (matching `psionic/lib/pylon/generation.coax` and `tpu-host.c`).
   - **No compiled-model caching:** Cold-compiling MIL on every open incurs multi-hundred-millisecond to multi-second latency on larger graphs.
   - **Missing Metal↔ANE zero-copy bridge:** Because `ane-native` owns private `IOSurfaceRef`s and copies through host `float`/`uint16_t` buffers, chaining an ANE encoder into a Metal decoder pays a host copy unless the `IOSurface` is shared directly with Metal (`newBufferWithBytesNoCopy` / `newTextureWithDescriptor:iosurface:`).

---

## 5. Concrete recommendations for Psionic

### 5.1 What Psionic should do

1. **Keep Metal 4 (`coax metal-compute` + `coax/lib/compute/apple.coax`) as the sole primary Apple Silicon backend for LLMs, MoE, and training.** Do not spend engineering cycles porting Inkling 2 Mini, Olmicro GDN, gpt-oss, or DeepSeek decode to ANE.
2. **If/when Psionic builds an opt-in Apple ANE backend for fixed-shape encoders (Ch. 222 routers, Ch. 142/144 vision, Ch. 153 speech), mirror `psionic/lib/tpu/` — not `ane-native`:**
   - **Coax owns the policy and IR (`psionic/lib/ane/`):**
     - `types.coax`: explicit ANE device/shape/precision types (`APPLE-ANE-FP16-v1`, `APPLE-ANE-W8A8-v1`).
     - `admit.coax` (`#authority`, zero surviving mutants): enforces `[1, C, H, W]` layout, memory/work budgets, supported op sets, and refuses unsupported shapes/dtypes before any platform effect.
     - `mil.coax` & `milblob.coax`: deterministic textual Core ML MIL (`program(1.3)`) emission and canonical MILBlob v2 packing directly from Coax (just as `psionic/lib/tpu/stablehlo.coax` emits textual StableHLO MLIR).
   - **Thin C11/ObjC host (`psionic/platform/ane-host.{h,c}`):**
     - First benchmark **public `CoreML.framework` (`MLComputeUnitsCPUAndNeuralEngine`)** on the actual Psionic target (e.g., Ch. 222 mmBERT-small router or Ch. 144 C-RADIO). Only introduce an opt-in private `AppleNeuralEngine.framework` path if measured end-to-end latency proves Core ML's ~0.18 ms overhead is material for that target.
     - Preserve strict `PA_ABSENT` / `PA_ABI` refusal contracts (runtime `method_getTypeEncoding` verification if private, zero silent CPU fallback), clean per-session temp/cache hygiene, and optional `IOSurface`↔Metal zero-copy sharing.
   - **Register explicitly in enums & capability cards:** Extend `TdDevice`, `TiPlacement`, `CpBackend`, and `PaDevice` with `ane` only when a live hardware gate passes, keeping legacy imperative CUDA/Metal runners returning `absent` for `ane` (the exact invariant landed for `tpu` in [`psionic/INVARIANTS.md`](../INVARIANTS.md)).
3. **Adopt three clean-room verification & diagnostic techniques inspired by `ane-native`'s test methodology:**
   - **K-axis cancellation & ordering probes (`accumulation_survey` pattern):** Add a K-reordering cancellation witness to Psionic's Metal 4 / CUDA / TPU matrix qualification tests (`ch047`, `ch269`) to bound internal accumulator width explicitly rather than inferring it from random inputs.
   - **Quantization tie-breaking & 1-ULP basis-impulse probes (`quantized_test` / `weight-control` pattern):** Use signed-impulse basis inputs and exact midpoint inputs when qualifying new quantized paths (`NVFP4`, `MXFP8`, `Q8_0`, `W8A8`) across Metal 4, CUDA, and TPU so hardware rounding conventions are documented empirically.
   - **Opt-in `IOReport` energy & DRAM traffic diagnostic (macOS dev-only, never shipped):** Weak-linking `libIOReport` inside an opt-in Psionic benchmark harness (outside shipped Desktop binaries) would add measured **watts / mJ per token** and **real fabric DRAM bytes read** alongside `tok/s` and RSS in [`targets/inkling-metal-report.md`](targets/inkling-metal-report.md) and [Ch. 33](../book/ch033-measure-the-work-and-plan-the-memory.md).

### 5.2 What Psionic explicitly does not adopt

- **Zero code copied or vendored from `paoloanzn/ane-native`** (missing license; C++ graph builder conflicts with Coax-first).
- **No private Apple frameworks in default shipped Desktop/iOS binaries** (`AppleNeuralEngine.framework`, `ANECompiler.framework`, `IOReport`).
- **No silent CPU fallback or profile mixing:** Any ANE execution must carry its own named numerical profile and Ch. 17/219 qualification receipt, never substituting for CPU exact profiles, Metal `APPLE-FF-v1`, or Ch. 234 exact replay.
- **No upstream M4 MobileNetV2 latency claims reused as Psionic results:** Any future Psionic ANE target must earn its own end-to-end benchmark and parity receipt on Psionic workloads.
