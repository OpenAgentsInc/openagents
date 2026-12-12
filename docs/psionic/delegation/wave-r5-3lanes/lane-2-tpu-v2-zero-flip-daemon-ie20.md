# Wave R5 · Lane 2 Delegation Brief — V2 Single-Process Zero-Flip TPU Daemon (`0.0s` `SERVE <-> TRAIN` Micro-Step Interleaving on `v6e-8` & `tpu7x`) (`psionic#1240` / `IE-20`)

You are **Lane R5-L2** of the 3-lane **Wave R5 Capstone** push. Building on M2 `mode-supervisor-policy.coax` (`9b32a83b`), `IE-18` (`0f8a84b4` adaptive pacing), `IE-17` (`R2-L1` `G1/G2` prefix + per-slot `slot_lora_id`), and `IE-19` (`R4-L2` `blk.40` MTP), your mission is to ship **`IE-20`** ([`OpenAgentsInc/psionic#1240`](https://github.com/OpenAgentsInc/psionic/issues/1240), under Wave 4 Epic [`openagents#14654`](https://github.com/OpenAgentsInc/openagents/issues/14654)):
1. **Single-Process Co-Resident `SERVE + TRAIN` PJRT Buffer Sharing (`qwen4-tpu-serve.cc`):** Hold the frozen `Qwen4-35B-A3B` trunk weights **once** in TPU HBM (`~6.2 GiB/chip` at `TP=8` INT8-MoE/BF16-trunk!) while co-residing both the compiled `q4s_*` serving executables AND the compact `L11–L24` surgical LoRA `q4t_step` training + AdamW state (`~0.45 GiB/chip`!) in the **same PJRT client process** — reducing `SERVE <-> TRAIN` mode-switch latency from `~30s` process restart to **`0.0 ms` (`0` PJRT teardown, `0` weight reload, `0` `G1/G2` prefix loss!)**!
2. **`#authority` Idle-Gap Background Training Interleaver (`mode-supervisor-policy.coax`):** Execute `1` micro-step of background surgical/DiLoCo training strictly when `active_serve_slots == 0 && pending_http_queue == 0` (or bounded off-peak slack), yielding back to incoming HTTP inference requests in `< 1` step (`< 150 ms` worst-case TTFT bump; `0.0 ms` ITL impact whenever `active_serve_slots >= 1` because training never fires mid-stream!).

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

- **Git Worktree (`OpenAgentsInc/psionic` ONLY — NEVER edit `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-r5-lane2-zeroflip origin/main
  ```
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/psionic` ONLY):**
  - `psionic/lib/tpu/{mode-supervisor-policy,qwen4-serve-graph}.coax` *(already in `check.sh` — **0** `psionic/check.sh` edits!)*
  - `psionic/platform/{qwen4-tpu-serve,tpu-mode-supervisor}.cc` and `psionic/tests/tpu_v2_zero_flip_test.cc`
  - Do **NOT** edit `qwen4-tpu-train.cc` or `psionic/lib/peer/*` (owned by **Lane R5-L1**).
- **Hardware & Port Lock:**
  - **Sole Wave R5 owner of `oa-serve-us` (`v5litepod-8`)**. Loopback ports: **`19541–19550` ONLY** · Scratch dir: `/tmp/oa-r5-lane2`.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 1240 -R OpenAgentsInc/psionic`, `docs/research/2026-12-10-psionic-tpu-fleet-dual-mode-scheduling-spec.md` (§3 V2 Horizon), `psionic/lib/tpu/mode-supervisor-policy.coax` (`9b32a83b`), and `psionic/platform/qwen4-tpu-serve.cc` first.

### Step 1: `#authority` Zero-Flip V2 Interleave Policy (`mode-supervisor-policy.coax`)
1. Extend `#authority` `mode-supervisor-policy.coax` (`#test` + `#forall` + `0` surviving mutants via `./coax/bin/coax mutate psionic/lib/tpu/mode-supervisor-policy.coax --changed origin/main`):
   - **Zero-Starvation & Zero-ITL-Regression Law:** Forbid launching a train micro-step whenever `active_serve_slots > 0`, `queued_serve_reqs > 0`, `chip_hbm_free_bytes < hbm_safety_floor`, or within `cooldown_ms` (default `250 ms`) of the most recent serve turn!
   - **Weight Isolation Law:** Training mutates **only** staging cartridge slot `K_train` (`lora_staging`), never live serving slots `0..K_train-1`, until Quarantine Gate promotion atomically flips the active cartridge index!

### Step 2: Co-Resident PJRT Trunk Sharing & Live `oa-serve-us` Verification
1. Wire `--enable-v2-interleave` in `qwen4-tpu-serve.cc` sharing the immutable `TP=8` trunk PJRT buffers between `q4s_*` serve executables and the `L11–L24` LoRA train step executable, exporting `psionic_tpu_v2_train_steps_total` and `psionic_tpu_mode_flips_total` (`0` process restarts!) on `GET /metrics`.
2. Verify on `oa-serve-us` (`v5litepod-8`) under bursty synthetic HTTP traffic (`5s` idle -> `16`-stream SSE burst -> `5s` idle):
   - Train steps advance automatically during idle windows (`0 B` HBM leak across `100` idle->burst->idle transitions!);
   - `G1/G2` prefix cache entries survive `100%` intact across train micro-steps (`0.0s` mode flip!);
   - Active SSE burst `P99 ITL` remains `< 35 ms` with `0` base-model logit drift until explicit atomic cartridge promotion.
3. Rebase `/Users/christopherdavid/work/psionic-r5-lane2-zeroflip` onto `origin/main`, push `HEAD:main`, close `OpenAgentsInc/psionic#1240` (checking off `IE-20` in `openagents#14654` & `#14655`), and clean up.
