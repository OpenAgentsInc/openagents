# Wave R2 · Lane 2 Delegation Brief — Hopper `sm_90` Native `FP8 (E4M3)` `wgmma` + TMA Grouped-MoE & FlashAttention-3 (`psionic#1231` / `IE-07`)

You are **Lane R2-L2** of the 4-lane **Wave R2** push. Your mission is to ship **`IE-07`** ([`OpenAgentsInc/psionic#1231`](https://github.com/OpenAgentsInc/psionic/issues/1231), under Wave 2 Epic [`openagents#14652`](https://github.com/OpenAgentsInc/openagents/issues/14652)) on Confidential H100 (`oa-conf-h100-us-1`, `sm_90`):
1. **Hopper `sm_90a` Native `FP8 (E4M3)` `wgmma.mma_async` + TMA (`cp.async.bulk.tensor`) Grouped-MoE & Dense Trunk Kernels (`psionic/lib/qwen4/kernels-sm90-fp8.coax`):** Unlock H100's `1,979 TFLOPS` FP8 Tensor Core roofline for `T >= 16` chunked prefill, multi-slot decode (`B >= 8`), and MTP verification.
2. **Warp-Specialized FlashAttention-3 (`sm_90a`):** Asynchronous TMA producer warps + `wgmma` consumer warps with ping-pong tile scheduling and online softmax rescaling across `Qwen4`'s `10` full-attention `QSA` layers (`head_dim = 256` / `128`).
3. **3-Tier `#authority` Quality Gate Verification (`psionic#1233` `qual-gate-3tier.coax`):** Prove `FP8 E4M3` block/channel-scaled trunk + MoE passes Psionic's shipped 3-tier quality gate (`kl_nats`, `ReasonParity`, `GPQA` canary) with zero NaN/Inf under 32K context.

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

- **Git Worktree (`OpenAgentsInc/psionic` ONLY — NEVER edit `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-r2-lane2-sm90 origin/main
  ```
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/psionic` ONLY):**
  - New `psionic/lib/qwen4/kernels-sm90-fp8.coax` *(loaded via `#load` in `psionic/lib/qwen4/kernels-cuda.coax` — do **NOT** edit `psionic/check.sh`, which is owned by `R2-L3`!)*
  - `psionic/lib/fp8.coax`, `psionic/platform/{qwen4-cuda.c,qwen4-cuda-build.sh}`, `psionic/tests/sm90_fp8_wgmma_test.c`, and `psionic/docs/serving/hopper-sm90-fp8-fa3-benchmarks.md`.
  - Do **NOT** edit `qwen4-tpu-serve.cc` (`R2-L1`), `family-registry.coax` (`R2-L3`), or `cohere-asr.c` / `csm-serve.c` (`R2-L4`).
- **Hardware & Port Lock:**
  - **Sole Wave R2 owner of Confidential H100 `oa-conf-h100-us-1` (`sm_90a`, TDX + H100 CC)**. Always restore the production `psionic-qwen4-serve` systemd service and verify `:8093/health 200` before finishing!
  - Loopback ports: **`19511–19520` ONLY** · Scratch dir: `/tmp/oa-r2-lane2` · `0 GB` local Mac GPU.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 1231 -R OpenAgentsInc/psionic`, `psionic/lib/fp8.coax`, `psionic/lib/post-train/qual-gate-3tier.coax` (`22489e95`), `psionic/lib/qwen4/kernels-cuda.coax` (`96585bea`), and `psionic/platform/{qwen4-cuda.c,qwen4-cuda-build.sh}` first.

### Step 1: `sm_90a` `wgmma.mma_async` + TMA Grouped-MoE & Trunk Kernels (`kernels-sm90-fp8.coax`)
1. Compile `sm_90a` PTX/SASS cleanly via `qwen4-cuda-build.sh` (`-arch=sm_90a` target alongside `sm_89`/`sm_120` fatbin targets with `0` register spills!).
2. Implement TMA descriptor setup (`cuTensorMapEncodeTiled`) + `mbarrier` async double-buffering + `wgmma.mma_async.sync.aligned.m64n128k32.f32.e4m3.e4m3` for:
   - Dense `QKV` / `O` / `GDN` linear projections at `T >= 16`, and
   - Token-sorted grouped-MoE (`512` routed experts, top-`8` + shared expert) so prefill and multi-slot decode hit Hopper Tensor Core throughput instead of `dp4a` / scalar memory bottlenecks.
3. Preserve dynamic `PsSlotLoraTable` SGMV additive composition (`R1-L4`) right on top of the `FP8` base matmul output (`Y = W_fp8 * X + scale * B * (A * X)`).

### Step 2: Warp-Specialized FlashAttention-3 (`sm_90a`) & 3-Tier Quality Gate
1. Implement `sm_90a` warp-specialized FA3 for `Qwen4` `QSA` (`GQA` `16Q : 2KV`, `head_dim = 256` & `128`) overlapping TMA KV tile loads with `wgmma` `Q*K^T` and `P*V` and register-level softmax rescaling (`< 1e-3` max abs error vs. FP32 reference).
2. Run `sm90_fp8_wgmma_test.c` + `#authority` `qual-gate-3tier.coax` on `oa-conf-h100-us-1`, recording prefill `tok/s` at `ISL = 4K, 16K, 32K` (`>= 1.8×–2.5×` speedup over `Q8S`/`BF16`), multi-slot `B = 8, 16, 32` decode `tok/s`, and 3-tier KL/accuracy gate pass in `psionic/docs/serving/hopper-sm90-fp8-fa3-benchmarks.md`.

### Step 3: Verify Production Health, Push & Close `psionic#1231`
1. Run `./coax/bin/coax check` & `./coax/bin/coax test` on touched `.coax` roots, verify `0` PTXAS spills on `sm_90a`, confirm `oa-conf-h100-us-1` `:8093/health` returns `200 OK`, rebase `/Users/christopherdavid/work/psionic-r2-lane2-sm90` onto `origin/main`, push `HEAD:main`, close `OpenAgentsInc/psionic#1231` (checking off `IE-07` in `openagents#14652` & `#14655`), and remove `/Users/christopherdavid/work/psionic-r2-lane2-sm90` + `/tmp/oa-r2-lane2`.
