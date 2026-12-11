# Lane 2 Delegation Brief — CUDA/Metal Adaptive ITL Scheduler, `< 5 ms` Steer Abort (`IE-04`) & Psionic `/metrics` (`IE-06` Part 1)

> **STATUS: COMPLETED & SHIPPED (`psionic@be1b7d06`) in conversation `0f0000a1-043a-4f11-8abe-7e45d9fd6865`** (live on `oa-conf-h100-us-1`, `psionic#1229` closed, `openagents#14646` Part 1 verified). **Do NOT start a duplicate Lane 2 chat.**

---

You are **Lane 2** of a 7-agent parallel Wave 1 push. Your mission is to ship **`IE-04` (`OpenAgentsInc/psionic#1229`)** and the **Psionic server Prometheus `/metrics` half of `IE-06` (`OpenAgentsInc/openagents#14646`)** cleanly in `OpenAgentsInc/psionic` and verify live on `oa-conf-h100-us-1`.

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

Six sibling agents are running concurrently on this Mac and GCP project. Stay strictly inside your lane:

- **Git Worktree (NEVER edit main checkout `/Users/christopherdavid/work/psionic`):**
  - `psionic` worktree: `/Users/christopherdavid/work/psionic-lane2-sched` (`git -C /Users/christopherdavid/work/psionic fetch origin main && git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-lane2-sched origin/main`)
  - Do NOT create an `openagents` worktree — Lane 5 owns `apps/web/src/server/routes/inferenceRoutes.ts` and the gateway half of `IE-06`.
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/psionic` ONLY):**
  - `psionic/lib/serve-batch.coax` (`#authority`)
  - `psionic/platform/batch-scheduler.h`, `psionic/platform/batch-scheduler.c`
  - `psionic/platform/qwen4-serve.c` (scheduler pacing, steer-abort polling, `/metrics` Prometheus exporter)
  - `psionic/tests/qwen4_serve_p0b_test.c` (and/or a new test file `psionic/tests/ie04_itl_abort_metrics_test.c`)
- **FORBIDDEN Files (owned by sibling lanes):**
  - Do NOT edit `psionic/platform/qwen4-cuda.c` or `psionic/lib/qwen4/kernels.coax` (owned by Lane 3).
  - Do NOT edit `psionic/platform/qwen4-tpu-*` or `psionic/lib/tpu/*` (owned by Lane 1).
  - Do NOT edit `psionic/lib/csm/*` or `psionic/platform/csm-*` (owned by Lane 7).
  - Do NOT edit any file in `OpenAgentsInc/openagents` (Lanes 4, 5, 6 own `apps/`, `packages/`, `runtime/`, `evals/`, `scripts/`).
- **Exclusive Cloud Hardware Owned by Lane 2:**
  - `oa-conf-h100-us-1` (`34.46.111.79`, direct SSH: `ssh -i ~/.ssh/google_compute_engine -o BatchMode=yes -o StrictHostKeyChecking=no christopherdavid@34.46.111.79`).
  - Use `oa-conf-h100-us-1` ONLY for building/verifying `IE-04` + `/metrics`, and ALWAYS restore `psionic-qwen4-conf.service` to healthy `active (running)` on `127.0.0.1:8093` (syncing `/mnt/nvme/src/psionic` to your pushed `origin/main` commit) when finished!
  - **FORBIDDEN Cloud Hardware:** Do NOT touch `oa-serve-us`, `oa-serve-asia` (Lane 1), or any `g4-standard-48` VM (Lane 3).
- **Local Mac Resource Caps:**
  - Build/scratch dir: `/tmp/oa-lane2-build` (pass `/tmp/oa-lane2-build` to `./psionic/platform/qwen4-build.sh`).
  - Loopback test ports: `18201–18210` ONLY.
  - CPU cap: `COAX_JOBS_LOAD=4`, `make -j4`. Never load real 20 GB Qwen4 weights locally on Metal (use mock ASan/UBSan C tests locally + `oa-conf-h100-us-1` for live GPU verification).

---

## 2. Step-by-Step Mission

Read `gh issue view 1229 --repo OpenAgentsInc/psionic` and `gh issue view 14646 --repo OpenAgentsInc/openagents` in full first.

### Step 1: `#authority` Adaptive `prefill_chunk(n_dec)` Policy (`psionic/lib/serve-batch.coax`)
- Add `#authority` pure policy function computing dynamic `prefill_chunk` from active decoding slots `n_dec` and ITL target:
  - `n_dec == 0` → `1024` (maximum cold TTFT throughput when idle)
  - `1 <= n_dec <= 3` → `512`
  - `4 <= n_dec <= 15` → `256`
  - `n_dec >= 16` → `128` (protects `P99 ITL <= 35 ms` against incoming `32K–128K` prefills!)
- Write `#test` and `#forall` checks first; verify `./coax/bin/coax test psionic/lib/serve-batch.coax` and `COAX_JOBS_LOAD=4 ./coax/bin/coax mutate psionic/lib/serve-batch.coax --changed origin/main` reach **0 surviving mutants**.

### Step 2: `< 5 ms` Mid-Stream Steer Abort & Adaptive Pacing (`batch-scheduler.{h,c}`, `qwen4-serve.c`)
- Wire the `#authority` `prefill_chunk(n_dec)` schedule into `ps_batch_step` / `qwen4-serve.c` batched prefill loop so every step recalculates chunk size from current active decode slots.
- Implement non-blocking `POLLHUP`/`POLLERR` + explicit cancel checks **between every prefill chunk and every decode step** in `qwen4-serve.c` / `batch-scheduler.c`, ensuring aborted requests release their batch slot (and run `ps_zero_slot_kv_and_act` under `--zdr`) in **`< 5 ms`** (no waiting for remaining `max_tokens` or queued chunks).
- Preserve partial prefix cache retention safely when a mid-prefill abort happens cleanly without corrupting active slots.

### Step 3: Zero-PII Prometheus `/metrics` Endpoint (`qwen4-serve.c`, `IE-06` Part 1)
- Add lock-free `GET /metrics` (Prometheus text exposition format `text/plain; version=0.0.4`, strictly loopback/authenticated, **zero prompt text / zero tenant PII** for `--zdr` compliance) exposing:
  - `psionic_requests_total{status,model,backend}`
  - `psionic_isl_tokens_bucket`, `psionic_osl_tokens_bucket`
  - `psionic_ttft_ms_bucket`, `psionic_itl_ms_bucket`, `psionic_e2e_ms_bucket`
  - `psionic_prefix_cache_tokens_total{tier="g1|g2|miss"}`
  - `psionic_active_slots`, `psionic_queue_depth`, `psionic_prefill_chunk_tokens`, `psionic_spec_accept_rate`
  - `psionic_accelerator_mem_used_bytes`, `psionic_g1_used_bytes`, `psionic_g2_used_bytes`, `psionic_zdr_zeroings_total`, `psionic_aborted_requests_total`
- Add lock-free atomic histogram accumulators so `/metrics` responds in `< 2 ms` even while `sv->mu` is held under heavy prefill.

### Step 4: Verify Locally + Live on `oa-conf-h100-us-1`
1. **Local checks:**
   - `./coax/bin/coax test psionic/lib/serve-batch.coax` & `coax mutate --changed` (`0` survivors)
   - `./coax/web/tool.sh tools-check`
   - `./psionic/platform/qwen4-build.sh /tmp/oa-lane2-build` (`-Wall -Wextra -Werror`)
   - Build and run `qwen4_serve_p0b_test`, `ir1_qwen4_security_test`, and `oaci_tier1_and_request_tiers_test` with `-Wall -Wextra -Werror -fsanitize=address,undefined` (covering adaptive chunk sizing, `< 5 ms` mid-prefill/mid-decode abort, and `/metrics` Prometheus scraping).
2. **Live H100 verification (`oa-conf-h100-us-1`):**
   - Build with `qwen4-cuda-build.sh` on H100 (`sm_90`), restart `psionic-qwen4-conf.service`.
   - **Mixed-load ITL stress test:** Run `8` concurrent decoding streams (`max_tokens=256`) while firing `3` concurrent cold `32K`-token prefills (`X-Psionic-Cache-Salt` distinct) → verify decoding **`P99 ITL <= 35 ms`** (compare before/after!).
   - **Steer-abort latency test:** Fire a `64K` cold prefill and disconnect mid-flight → verify server cancels and frees slot in **`< 5 ms`** (measured via server/client timing + `/metrics` `psionic_aborted_requests_total` + `psionic_active_slots == 0`).
   - **Prometheus scrape test:** `curl -fsS http://127.0.0.1:8093/metrics` returns valid Prometheus metrics in `< 5 ms` with zero prompt content.

### Step 5: Ship, Close & Clean Up
- Rebase `/Users/christopherdavid/work/psionic-lane2-sched` onto `origin/main`, verify `git show --stat`, commit with `Co-Authored-By:` and `Agent: antigravity`, push directly to `OpenAgentsInc/psionic` `origin/main`.
- Sync `/mnt/nvme/src/psionic` on `oa-conf-h100-us-1` to the pushed commit, confirm `psionic-qwen4-conf.service` is `active` and healthy.
- Close `OpenAgentsInc/psionic#1229` (`IE-04`) with exact commands + measured numbers, check off `IE-04` in `OpenAgentsInc/openagents#14651` & `#14655`, and comment on `OpenAgentsInc/openagents#14646` (`IE-06`) noting that the Psionic `/metrics` server half is live on `origin/main` for Lane 5 to wire up.
- Remove `/Users/christopherdavid/work/psionic-lane2-sched` and `/tmp/oa-lane2-build`.
