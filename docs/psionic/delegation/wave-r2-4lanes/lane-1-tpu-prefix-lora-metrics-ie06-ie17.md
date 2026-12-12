# Wave R2 · Lane 1 Delegation Brief — Cloud TPU `G1/G2` Salted Prefix Pool, Per-Slot Dynamic LoRA Bank & Unified `/metrics` (`psionic#1237` + `openagents#14646` → Closes Wave 1 Epic `#14651`)

You are **Lane R2-L1** of the 4-lane **Wave R2** push. Your mission is to finish **100% of Wave 1** by completing and closing:
1. **`IE-17` / `OO-05` ([`OpenAgentsInc/psionic#1237`](https://github.com/OpenAgentsInc/psionic/issues/1237)):** Add a 2-tier `G1` (on-chip TPU HBM ring) + `G2` (`377 GiB` / `1.4 TiB` host RAM LRU) HMAC-salted prefix snapshot pool (`< 2 ms` G1 restore, `< 45 ms` G2 restore on `16K–32K` coding follow-ups, `--zdr` TTL + `explicit_bzero`) AND a zero-reload `TP=8`-sharded per-slot dynamic LoRA cartridge bank (`slot_lora_id: tensor<Bxi32>`, `K_max = 8..16`) in `qwen4-tpu-serve.cc` + `qwen4-serve-graph.coax`.
2. **`IE-06` Remaining Checkbox ([`OpenAgentsInc/openagents#14646`](https://github.com/OpenAgentsInc/openagents/issues/14646)):** Expose Prometheus 0.0.4 `GET /metrics` on `psionic-qwen4-tpu-serve` (`:8080`) + `tpu-mode-supervisor.cc` matching `qwen4-serve.c` (`be1b7d06`), plus ship the repeatable Grafana JSON dashboard + alert rules (`docs/googlecloud/grafana-psionic-inference-dashboard.json`).
3. **`OO-06` Cloud TPU Hook ([`OpenAgentsInc/psionic#1241`](https://github.com/OpenAgentsInc/psionic/issues/1241)):** Include `R3-L1`'s shipped `psionic/platform/psionic-exec-call.{h,c}` inside `qwen4-tpu-serve.cc` (`exec_vm: true` / `--enable-exec-vm` per-slot `SLOT_EXEC_WAIT` pause/resume + `exec_spans[]` receipt output), verify cross-platform `span_sha256` parity on `oa-serve-us`, and close `psionic#1241`!

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

- **Git Worktrees (NEVER edit `/Users/christopherdavid/work/openagents` or `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-r2-lane1-tpu origin/main
  git -C /Users/christopherdavid/work/openagents -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-r2-lane1-metrics origin/main
  ```
- **Exclusive Allowed File Write Scope:**
  - **`OpenAgentsInc/psionic`:** `psionic/lib/tpu/{qwen4-serve-graph,qwen4-serve-policy}.coax`, `psionic/platform/{qwen4-tpu-serve,tpu-mode-supervisor}.cc`, `psionic/tests/qwen4_tpu_serve_test.cc`. *(Do **NOT** edit `psionic/check.sh` — owned by `R2-L3` — or `qwen4-cuda.c` — owned by `R2-L2`.)*
  - **`OpenAgentsInc/openagents`:** `docs/googlecloud/grafana-psionic-inference-dashboard.json`, `docs/psionic/2026-12-11-inference-engineering-psionic-strategy.md` *(Wave 1 status update)*, and `vendor/psionic` bump.
- **Hardware & Port Lock:**
  - **Sole Wave R2 owner of `oa-serve-us` (`v5litepod-8`, `377 GiB` RAM)** for active serving/prefix/LoRA benchmarks (do **NOT** interrupt `oa-serve-asia` training runs owned by `R2-L3`; deploy `GET /metrics` onto `oa-serve-asia` strictly when its training process is idle or after checking `pgrep -fa qwen4-tpu`).
  - Loopback ports: **`19411–19420` ONLY** · Scratch dir: `/tmp/oa-r2-lane1`.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 1237 -R OpenAgentsInc/psionic`, `timeout 30 gh issue view 14646 -R OpenAgentsInc/openagents --comments`, `psionic/lib/tpu/{qwen4-serve-graph,qwen4-serve-policy}.coax` (`0f8a84b4` + R12), and `psionic/platform/{qwen4-tpu-serve.cc,psionic-prefix-pool.h}` first.

### Step 1: `#authority` TPU Prefix & Per-Slot LoRA Policy + StableHLO Bank (`qwen4-serve-policy.coax` + `qwen4-serve-graph.coax`)
1. Extend `#authority` `qwen4-serve-policy.coax` (`#test` + `#forall` + `0` surviving mutants via `./coax/bin/coax mutate psionic/lib/tpu/qwen4-serve-policy.coax --changed origin/main`) with:
   - `64`-token chunk-aligned prefix key admission (`HMAC-SHA256(tenant_salt, tokens[0..n_aligned])`, zero cross-salt reuse, `G1` HBM ring → `G2` host-RAM LRU promotion/eviction, `--zdr` TTL expiry).
   - Per-slot `slot_lora_id` bounds validation (`0 <= slot_lora_id < K_max`, `scale` clamp `[0.0, 2.0]`, `any_nonzero_lora` fast-skip predicate).
2. Add the `TP=8`-sharded HBM cartridge bank `[K_max, R, D]` (`K_max = 8..16` = `~86–172 MiB/chip`) to `qwen4-serve-graph.coax` using `stablehlo.if(any_nonzero_lora)` so `lora_id == 0` slots incur **`0.0 ms`** overhead while mixed-cartridge batches (`slot 0 = flagship`, `slot 1 = Sarah-Soul`, `slot 2 = base`) decode in one PJRT step with greedy token parity.

### Step 2: Two-Tier `G1/G2` Snapshot Pool & Lock-Free Prometheus `/metrics` (`qwen4-tpu-serve.cc`)
1. Snapshot compact `TP=8` slot states (`30` GDN recurrent layers = `3.75 MiB/chip` `O(1)` + `10` QSA KV layers = `11 MiB/chip` per `1K` BF16 tokens) into an on-device `G1` HBM ring (`8–16` hot prefixes, `< 2 ms` device-to-device copy) backed by an async PJRT D2H/H2D `G2` host-RAM LRU pool (`128 GiB` cap on US, `explicit_bzero` on eviction/shutdown).
2. Add lock-free `GET /metrics` (`psionic_requests_total`, `psionic_isl_tokens_bucket`, `psionic_osl_tokens_bucket`, `psionic_ttft_ms_bucket`, `psionic_itl_ms_bucket`, `psionic_e2e_ms_bucket`, `psionic_prefix_cache_tokens_total{tier="g1|g2|miss"}`, `psionic_active_slots`, `psionic_queue_depth`, `psionic_accelerator_mem_used_bytes`, `psionic_g2_ram_used_bytes`, `psionic_tpu_supervisor_mode`, `psionic_tpu_mode_flips_total` — zero PII/prompt leakage) + `docs/googlecloud/grafana-psionic-inference-dashboard.json`.

### Step 3: Live Cloud TPU Verification, Issue Closures & Clean Up
1. Verify locally with `qwen4_tpu_serve_test.cc` (`-Wall -Wextra -Werror`) + `coax mutate`, push `psionic` `HEAD:main`, deploy to `oa-serve-us` (`:8080`), and verify:
   - `16K` and `32K` multi-turn coding follow-ups achieve `>= 90%` prefix hit rate and **`< 45 ms` G2 restore TTFT** (`< 5 ms` G1 restore);
   - `C=16` distinct `X-Psionic-Cache-Salt` tenants have `0` cross-tenant hits;
   - Concurrent mixed-cartridge batch (`3` distinct `slot_lora_id`s) matches standalone fused greedy tokens with `0.0s` reload stall;
   - `GET /metrics` validates cleanly with all 7 Ch. 7.4.3 signals.
2. Bump `vendor/psionic` & push `/Users/christopherdavid/work/oa-r2-lane1-metrics` to `origin/main` (`prepush --replay HEAD`), close **`psionic#1237`**, **`psionic#1241`** (once `psionic-exec-call.h` TPU parity is verified!), **`openagents#14646`**, AND **Wave 1 Epic `openagents#14651`** (all 7 Wave 1 items `[x]`), and remove temporary worktrees + `/tmp/oa-r2-lane1`.
