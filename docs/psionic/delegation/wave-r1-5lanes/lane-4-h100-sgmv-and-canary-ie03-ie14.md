# Wave R1 · Lane 4 Delegation Brief — Pre-Merged Flagship Checkpoint, CUDA-Graph Dynamic SGMV LoRA & Live H100 Day-5.5 Canary Cutover (`psionic#1228` + `openagents#14648`)

You are **Lane R1-L4** of the 5-lane **Wave R1** execution push, running concurrently alongside `convo 35ba13b3` (Cloud TPU R12) and sibling lanes `R1-L1`..`R1-L3`, `R1-L5`. Your mission is to complete and close **both**:
1. **`IE-03` / `OO-04` ([`OpenAgentsInc/psionic#1228`](https://github.com/OpenAgentsInc/psionic/issues/1228)):** Pre-merge the production Surgical LoRA flagship checkpoint (`v15_L11_24` at `gs://openagentsgemini-psionic-ergo-us/qwen4-post-train/champions/v15_L11_24/`, `sha256: 470dd872...`, or newer `v16` champion if already promoted in `champions/`) into a single-rounding `fp64` `--protect-edited` `Q4_K_M` GGUF + BEP 52 `psionic-tensor-manifest-v1` root (`#1216`), AND wire `PI-03`'s newly shipped `psionic-sgmv-lora.{h,c}` (`psionic@4e09cfc9`: `PsLoraAdapterPool` + `PsSlotLoraTable`) **inside captured `qwen4-cuda.c` CUDA Graphs** (`cudaGraphLaunch` active with `n_lora_binds > 0` and `< 3%` decode overhead!).
2. **`IE-14` ([`OpenAgentsInc/openagents#14648`](https://github.com/OpenAgentsInc/openagents/issues/14648)):** Execute the live zero-downtime replacement + 4-step Canary rollout (`5% -> 25% -> 50% -> 100%`) on Confidential H100 `oa-conf-h100-us-1` using `scripts/gcp-confidential-gpu/{sync-gcs-mirrors,renew,canary-deploy,verify}.sh` (`550ba1bda5` + `f6717878cb`), staging the pre-merged flagship GGUF + `.ptxb` into the regional GCS mirror (`< 45s` cold start).

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

- **Git Worktrees (NEVER edit `/Users/christopherdavid/work/openagents` or `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-r1-lane4-sgmv origin/main
  git -C /Users/christopherdavid/work/openagents -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-r1-lane4-canary origin/main
  ```
- **Exclusive Allowed File Write Scope:**
  - **`OpenAgentsInc/psionic`:**
    - `psionic/platform/{qwen4-cuda.c,qwen4-cuda-build.sh,qwen4-serve.c,psionic-sgmv-lora.h,psionic-sgmv-lora.c}`
    - `psionic/lib/qwen4/kernels-cuda.coax` *(SGMV batched rank-32 LoRA kernel only)* and `psionic/tests/*sgmv*`
    - Do **NOT** edit `psionic/check.sh` (owned by **Lane R1-L2**) or any `psionic/lib/tpu/*` / `qwen4-tpu-*` files (`convo 35ba13b3`).
  - **`OpenAgentsInc/openagents`:**
    - `scripts/gcp-confidential-gpu/**`, `docs/googlecloud/confidential-h100-tdx-psionic-runbook.md`, and `vendor/psionic` submodule pointer bump.
    - Do **NOT** edit `oaFleetRouter.ts` or `inferenceRoutes.ts` (owned by **Lane R1-L2**), `inferenceUpstreamDispatch.ts` (`R1-L1`), or `CreditLedgerService.ts` / `MeshService.ts` (`R1-L3`).
- **Hardware & Port Lock:**
  - **Sole Wave R1 owner of Confidential H100 `oa-conf-h100-us-1`** (`us-central1` `a3-highgpu-1g` TDX + H100 CC). Do **NOT** touch `oa-serve-us` or `oa-serve-asia`.
  - Loopback ports: **`19701–19710` ONLY** · Scratch dir: `/tmp/oa-r1-lane4` · `0 GB` local Mac Metal GPU.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 1228 -R OpenAgentsInc/psionic`, `timeout 30 gh issue view 14648 -R OpenAgentsInc/openagents --comments`, `psionic/platform/psionic-sgmv-lora.{h,c}` (`4e09cfc9`), `psionic/platform/qwen4-cuda.c`, `psionic/lib/post-train/distill.coax`, and `scripts/gcp-confidential-gpu/{sync-gcs-mirrors,renew,canary-deploy,verify}.sh` first.

### Step 1: CUDA-Graph-Safe Dynamic SGMV Multi-LoRA in `qwen4-cuda.c` (`psionic#1228`)
1. Reuse `PsLoraAdapterPool` (64-entry LRU) + `PsSlotLoraTable` (device-resident 32-slot descriptor table `[32]` with `lora_id`, `scale`, `A_ptr`, `B_ptr` from `psionic-sgmv-lora.{h,c}`) — **never hand-roll a second pool**.
2. Replace any host-branching `if (n_lora_binds > 0)` graph-bypass in `qwen4-cuda.c` with a fixed-topology device-table SGMV kernel (`q4_sgmv_lora_rank32` in `kernels-cuda.coax` / `qwen4-cuda.c`) captured **inside** the multi-slot `qwen4_step_slots` CUDA Graph (`ee597617` / `psionic-cuda-common.h`):
   - Slots with `slot_lora_id == 0` exit in 1 warp predicate (`< 1%` no-op cost; `< 3%` active SGMV overhead vs. unadapted base!).
   - Updating a slot's cartridge via `POST /v1/lora` or per-request `model: "ckpt:<id>"` updates the device `PsSlotLoraTable` entry via async `cuMemcpyHtoDAsync` **without invalidating or recapturing CUDA Graphs** (`cuda_graph_launches_total` continues incrementing!).
3. Add a deterministic mixed-batch GPU verification test (`slot 0 = base`, `slot 1 = flagship LoRA`, `slot 2 = secondary cartridge`) proving **zero cross-slot contamination** and greedy token / logit parity vs. ungraphed reference.

### Step 2: Pre-Merge Flagship Surgical Checkpoint (`--protect-edited`) & Stage Regional GCS Mirror
1. Merge the canonical GCS champion (`v15_L11_24` `sha256: 470dd872...`, or newer `v16` if staged in `gs://openagentsgemini-psionic-ergo-us/qwen4-post-train/champions/`) into `Qwen4-35B-A3B` via `psionic-lora-merge --protect-edited` (`fp64` single-rounding on the `14` active `L11–L24` layers; `26/40` outer layers bit-exact stock!) so `lora_id = 0` serves the flagship uncensored model at **100% unadapted bare-metal speed (`0.0 ms` LoRA cost)**, and emit its signed `#1216` `psionic-tensor-manifest-v1` Merkle root.
2. Run `scripts/gcp-confidential-gpu/sync-gcs-mirrors.sh` to stage the merged flagship GGUF, MTP weights, and precompiled `sm_90` `.ptxb` into the regional GCS mirror with `SHA256SUMS` verification.

### Step 3: Live Zero-Downtime Replacement & 4-Step Canary Cutover (`openagents#14648`)
1. Rebase & push `/Users/christopherdavid/work/psionic-r1-lane4-sgmv` to `OpenAgentsInc/psionic` `origin/main` first.
2. Execute the live Confidential H100 replacement + `canary-deploy.sh` (`5% -> 25% -> 50% -> 100%`) against `oa-conf-h100-us-1` → successor VM, recording real cold-start pull + boot time (`< 45s` from regional GCS mirror), TDX + H100 CC attestation `verify.sh` pass, `/metrics` `P99 ITL <= 50 ms` & `0` dropped SSE streams during drain, and live graphed SGMV decode `tok/s` receipt (`< 3%` delta vs. base).
3. Bump `vendor/psionic` in `/Users/christopherdavid/work/oa-r1-lane4-canary`, update `docs/googlecloud/confidential-h100-tdx-psionic-runbook.md` with the live receipts, rebase onto `origin/main`, pass `./vendor/coax/coax/web/tool.sh prepush --replay HEAD`, push `HEAD:main`, close **both** `OpenAgentsInc/psionic#1228` and `OpenAgentsInc/openagents#14648` (checking off `IE-03` in `#14651` & `IE-14` in `#14654`/`#14655`), and remove both worktrees + `/tmp/oa-r1-lane4`.
