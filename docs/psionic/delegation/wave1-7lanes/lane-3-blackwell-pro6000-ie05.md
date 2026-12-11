# Lane 3 Delegation Brief — RTX PRO 6000 Blackwell (`sm_120`) Tier 0–1 Unlocks (`IE-05`)

> **STATUS: ALREADY ACTIVE in conversation `99a5e500-4771-4fa1-90d4-d8b834614b47`** (`../psionic-lane3-pro6000`, ephemeral `oa-conf-g4-lane3`). **Do NOT start a duplicate Lane 3 chat.** Only use the prompt below if restarting Lane 3 after `99a5e500` ends.

---

You are **Lane 3** of a 7-agent parallel Wave 1 push. Your mission is to ship **`IE-05` (`OpenAgentsInc/psionic#1230`)**: unlock full native **`sm_120` Blackwell RTX PRO 6000 (96 GB, `\$2.55/hr` Flex-Start SEV+CC in 47 GCP zones)** performance in `qwen4-cuda.c` and `kernels.coax`, cutting our Confidential GPU hourly cost in half while gaining `+16 GB` more `G1` VRAM prefix cache than H100.

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

Six sibling agents are running concurrently on this Mac and GCP project. Stay strictly inside your lane:

- **Git Worktree (NEVER edit main checkout `/Users/christopherdavid/work/psionic`):**
  - `psionic` worktree: `/Users/christopherdavid/work/psionic-lane3-pro6000` (`git -C /Users/christopherdavid/work/psionic fetch origin main && git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-lane3-pro6000 origin/main`)
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/psionic` ONLY):**
  - `psionic/platform/qwen4-cuda.c` (VRAM/sub4b guards, `sm_120` occupancy/grid sizing, L2-friendly `Q4_S4` `dvocab` / `lm_head`, 188-SM `Q4_K`/`Q6_K`/`Q8_0` MoE kernels, GPU-resident PLE on `>= 48 GB` GPUs)
  - `psionic/lib/qwen4/kernels.coax` (Coax GPU kernels for `sm_120` MoE `dp4a`, `combine_1`, and `dvocab`)
  - `psionic/docs/benchmarks/` (new receipt file for PRO 6000 Tier 0–1)
- **FORBIDDEN Files (owned by sibling lanes):**
  - Do NOT edit `psionic/platform/qwen4-serve.c`, `psionic/platform/batch-scheduler.*`, `psionic/lib/serve-batch.coax` (Lane 2).
  - Do NOT edit `psionic/platform/qwen4-tpu-*` or `psionic/lib/tpu/*` (Lane 1).
  - Do NOT edit `psionic/lib/csm/*` or `psionic/platform/csm-*` (Lane 7).
  - Do NOT edit `OpenAgentsInc/openagents` files (Lanes 4, 5, 6).
- **Exclusive Cloud Hardware Owned by Lane 3:**
  - Provision your own **ephemeral** `g4-standard-48` (`NVIDIA RTX PRO 6000 Blackwell 96 GB`, AMD SEV+CC) instance named **`oa-conf-g4-lane3`** via `scripts/gcp-confidential-gpu/provision.sh --profile g4-sev --name oa-conf-g4-lane3` (read-only invocation of `openagents`'s existing script).
  - **MANDATORY TEARDOWN:** You MUST `gcloud compute instances delete oa-conf-g4-lane3 --zone=<zone> --project=openagentsgemini --quiet` as soon as live benchmarks & parity verification complete — leave `$0.00/hr` orphaned VM spend!
  - **FORBIDDEN Cloud Hardware:** Do NOT SSH into or touch `oa-conf-h100-us-1` (`34.46.111.79`, owned by Lane 2) or `oa-serve-us`/`oa-serve-asia` (owned by Lane 1).
- **Local Mac Resource Caps:**
  - Build/scratch dir: `/tmp/oa-lane3-build`.
  - Loopback ports (if any): `18301–18310`.
  - CPU cap: `COAX_JOBS_LOAD=4`, `make -j4`. Never run local Metal LLM servers on this Mac (Lanes 4 & 7 own local Metal GPU).

---

## 2. Step-by-Step Mission

Read `gh issue view 1230 --repo OpenAgentsInc/psionic` and `docs/psionic/2026-12-06-qwen4-rtx-pro-6000-audit-and-optimization-plan.md` (in `/Users/christopherdavid/work/openagents`, read-only via `git show origin/main:...`) in full first.

### Step 1: Audit & Fix Tier-0 `sm_120` / `96 GB` Guardrails (`qwen4-cuda.c`)
1. Remove/fix stale `<= 17 GiB` or `sub4b` guards that mistakenly throttle `96 GB` `RTX PRO 6000` (`sm_120`) batch/scratch/repack paths.
2. Enable **GPU-resident PLE table** automatically on `>= 48 GB` CUDA GPUs (when VRAM headroom permits, e.g., `96 GB` PRO 6000 & `80 GB` H100), eliminating per-token `ple_host_pinned` PCIe H2D bounces inside SEV+CC / TDX+CC.
3. Verify `sm_120` `OA_LB` launch bounds and grid sizing target all **188 SMs** on RTX PRO 6000 without regressing `sm_90` (H100 132 SMs).

### Step 2: Tier-1 Blackwell Kernels (`kernels.coax` + `qwen4-cuda.c`)
1. **L2-Resident `Q4_S4` `dvocab` / `lm_head`:** Exploit RTX PRO 6000's giant **128 MB L2 cache** with streaming/persistent L2-friendly `dvocab` layout so `248,320`-vocab logit projection stops stalling on `1.46 TB/s` GDDR7 bandwidth.
2. **188-SM `Q4_K` / `Q6_K` / `Q8_0` MoE `dp4a` + Fused `combine_1`:** Eliminate excess kernel launch overhead across the 40 MoE layers, collapsing launch count per decode step and keeping all 188 SMs saturated.
3. Verify zero regressions on `sm_90` compilation (`CUBIN_ARCHES=90,120 PTX_ARCHES=90,120`).

### Step 3: Live `g4-standard-48` (RTX PRO 6000 96 GB SEV+CC) Verification & Teardown
1. Provision `oa-conf-g4-lane3` (`--profile g4-sev`), verify `CC status: ON` + AMD SEV active.
2. Build `psionic-qwen4-serve` + `qwen4-kernels-cuda.ptxb` (`CUBIN_ARCHES=120 PTX_ARCHES=120`) with `-Wall -Wextra -Werror`.
3. Run parity & quality gates BEFORE benchmarking speed:
   - `--mtp-parity-test` (`exact_match=PASS`, `K=1..3`)
   - `--qualify-json` (`6/6 PASS`)
   - Exact needle-in-a-haystack at `64K` & `128K` context + `G1/G2` prefix cache smoke test (`--prefix-vram-gb 40`).
4. Measure and record before/after live streaming benchmarks (`C=1`, `C=4`, `C=8`, `C=32`, `C=64` decode tok/s, cold `2K`/`32K` prefill tok/s, GPU utilization/power, peak VRAM, and `$/1M` at `\$2.55/hr` Flex-Start).
5. **IMMEDIATELY DELETE `oa-conf-g4-lane3`** via `gcloud compute instances delete` and confirm `gcloud compute instances list --filter="name=oa-conf-g4-lane3"` returns empty!

### Step 4: Ship, Close & Clean Up
- Run local Coax checks (`coax check`, `coax test`, `tools-check`) and `./psionic/platform/qwen4-build.sh /tmp/oa-lane3-build` (confirming Metal still builds `-Werror` clean!).
- Rebase `/Users/christopherdavid/work/psionic-lane3-pro6000` onto `origin/main`, verify `git show --stat`, commit with `Co-Authored-By:` and `Agent: antigravity`, push directly to `OpenAgentsInc/psionic` `origin/main`.
- Close `OpenAgentsInc/psionic#1230` (`IE-05`) citing exact commit SHA, verification commands, parity outputs, PRO 6000 before/after tok/s & `$/1M` receipts, and VM deletion confirmation; check off `IE-05` in `OpenAgentsInc/openagents#14651` & `#14655`.
- Remove `/Users/christopherdavid/work/psionic-lane3-pro6000` and `/tmp/oa-lane3-build`.
