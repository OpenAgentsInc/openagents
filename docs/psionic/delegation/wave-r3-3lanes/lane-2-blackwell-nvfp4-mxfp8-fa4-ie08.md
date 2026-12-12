# Wave R3 · Lane 2 Delegation Brief — Blackwell `sm_120` Native `NVFP4 (block-16)` + `MXFP8` + PDL (`griddepcontrol`) & FlashAttention-4 (`psionic#1232` / `IE-08` → Closes Wave 2 Epic `#14652`)

You are **Lane R3-L2** of the 3-lane **Wave R3** push. Your mission is to ship **`IE-08`** ([`OpenAgentsInc/psionic#1232`](https://github.com/OpenAgentsInc/psionic/issues/1232)) on our RTX PRO 6000 Blackwell (`g4-standard-48`, `96 GB` GDDR7 ECC + SEV-SNP + NVIDIA CC, `sm_120`), closing **Wave 2 Epic [`openagents#14652`](https://github.com/OpenAgentsInc/openagents/issues/14652)**:
1. **Native `sm_120` Block-Scaled `NVFP4 (E2M1 + E4M3/16)` & `MXFP8 (E4M3 + UE8M0/32)` Tensor Core `mma.sync.aligned.block_scale` Kernels (`psionic/lib/qwen4/kernels-sm120-nvfp4.coax`):** Build directly on `W1-L3` (`96585bea`: 80 MiB L2 persistence, VRAM PLE, coop decode) + `PI-04` (`4e09cfc9`: `inkling-safetensors.{h,c}` `L0..19 NVFP4` / `L20..23 MXFP8` loader) so **both** `Qwen4-35B-A3B` (`NVFP4`) and `Inkling-2-Mini` (`NVFP4`+`MXFP8`) execute native hardware block-scaled 4-bit/8-bit Tensor Core matmuls instead of dequant-to-FP16 fallback!
2. **Programmatic Dependent Launch (`cudaLaunchAttributeProgrammaticStreamSerialization` / `griddepcontrol.launch_dependents` + `griddepcontrol.wait`):** Overlap preamble/router/norm epilogues across dependent kernels on `sm_120`, eliminating inter-kernel tail drain bubbles at `T = 1..8`.
3. **Blackwell FlashAttention-4 (`sm_120`):** Software-emulated fast exp2 polynomial + asynchronous warp-group KV staging + FP8/BF16 KV support across `Qwen4` `QSA` & `Inkling` GQA layers.

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

- **Git Worktree (`OpenAgentsInc/psionic` ONLY — NEVER edit `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-r3-lane2-sm120 origin/main
  ```
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/psionic` ONLY):**
  - New `psionic/lib/qwen4/kernels-sm120-nvfp4.coax` *(loaded from `psionic/lib/qwen4/kernels-cuda.coax` — **0** `psionic/check.sh` edits!)*
  - `psionic/lib/mxfp4.coax`, `psionic/platform/{qwen4-cuda.c,qwen4-cuda-build.sh,inkling-cuda.c,inkling-cuda-build.sh,psionic-cuda-common.h}`
  - `psionic/tests/sm120_nvfp4_fa4_test.c` and `psionic/docs/serving/blackwell-sm120-nvfp4-fa4-benchmarks.md`
  - Do **NOT** edit `qwen4-serve.c` or `qwen4-tpu-serve.cc` (owned by **Lane R3-L1**) or `dflash.coax` / `psionic-dflash2.*` (`R3-L3`).
- **Hardware & Port Lock:**
  - **Sole Wave R3 owner of RTX PRO 6000 Blackwell (`g4-standard-48`, `sm_120a`)**. Do **NOT** touch `oa-conf-h100-us-1` (`R3-L3`) or `oa-serve-us` (`R3-L1`).
  - Loopback ports: **`19521–19530` ONLY** · Scratch dir: `/tmp/oa-r3-lane2`.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 1232 -R OpenAgentsInc/psionic`, `psionic/lib/mxfp4.coax`, `psionic/lib/post-train/qual-gate-3tier.coax`, `psionic/platform/{inkling-safetensors.h,inkling-cuda.c,qwen4-cuda.c,psionic-cuda-common.h}` (`96585bea`, `4e09cfc9`), and `R2-L2`'s `kernels-sm90-fp8.coax` first.

### Step 1: `sm_120a` `NVFP4` & `MXFP8` Block-Scaled Tensor Core Kernels + PDL (`kernels-sm120-nvfp4.coax`)
1. Add `-arch=sm_120a` PTX compilation in `qwen4-cuda-build.sh` and `inkling-cuda-build.sh` (`0` register spills, guarding `sm_120` `ptxas` CSE quirks documented in `96585bea`!).
2. Implement native `mma.sync.aligned.m16n8k64.row.col.f32.e2m1.e2m1.f32.ue4m3` (`NVFP4` 16-element `E4M3` block scale + FP32 tensor scale) and `MXFP8` (`E4M3` + `UE8M0/32` scale) kernels for both `Qwen4` (`NVFP4` trunk + grouped-MoE) and `Inkling-2-Mini` (`L0..19 NVFP4` + `L20..23 MXFP8` from `inkling-safetensors.c`), preserving dynamic `PsSlotLoraTable` SGMV additive deltas.
3. Wire `griddepcontrol.launch_dependents` (after GEMM mainloop writeback) + `griddepcontrol.wait` (before dependent consumer load) under `cudaLaunchAttributeProgrammaticStreamSerialization` inside `psionic-cuda-common.h`'s CUDA Graph capture buckets.

### Step 2: Blackwell FlashAttention-4 & 3-Tier Quality Gate Verification
1. Implement `sm_120a` FA4 (`head_dim = 256` & `128`) with fast polynomial `exp2` emulation freeing SFU/Tensor Core issue slots, verifying `< 1e-3` max abs diff vs. FP32 reference.
2. Benchmark on `g4-standard-48` (`RTX PRO 6000 96 GB` SEV+CC) across `Qwen4-35B-A3B NVFP4` and `Inkling-2-Mini NVFP4/MXFP8`:
   - Record `T=1` decode `tok/s`, `B=8..32` batched decode `tok/s`, `4K/16K/32K` prefill `tok/s`, PDL on-vs-off latency delta, and full `#authority` `qual-gate-3tier.coax` (`kl_nats`, `ReasonParity`, `GPQA` canary) pass in `psionic/docs/serving/blackwell-sm120-nvfp4-fa4-benchmarks.md`.

### Step 3: Push & Close Both `psionic#1232` and Wave 2 Epic `openagents#14652`
1. Verify clean build & tests on `sm_90a` and `sm_120a`, rebase `/Users/christopherdavid/work/psionic-r3-lane2-sm120` onto `origin/main`, push `HEAD:main`, close **`OpenAgentsInc/psionic#1232`**, check off `IE-08` and close **Wave 2 Epic `OpenAgentsInc/openagents#14652`** (all 3 Wave 2 items `IE-07`, `IE-08`, `IE-09` complete!), and remove `/Users/christopherdavid/work/psionic-r3-lane2-sm120` + `/tmp/oa-r3-lane2`.
