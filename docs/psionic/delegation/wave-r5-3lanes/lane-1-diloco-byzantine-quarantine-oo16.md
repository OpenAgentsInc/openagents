# Wave R5 · Lane 1 Delegation Brief — End-to-End Hybrid `W5` DiLoCo `86 MiB` Adapter Swarm + `oa-serve-asia` Ch 273 Byzantine, 80-Site Null-Space & Ch 274 Quarantine Anchor (`psionic#1243` / `OO-16`)

You are **Lane R5-L1** of the 3-lane **Wave R5 Capstone** push. With `OO-04` (`psionic#1228` SGMV), `OO-05` (`psionic#1237` TPU `slot_lora_id` cartridge bank), and `OO-15` (`openagents#14662` `tw_admit_shard` verified rollout shards) complete, your mission is to ship **`OO-16`** ([`OpenAgentsInc/psionic#1243`](https://github.com/OpenAgentsInc/psionic/issues/1243), under Master Epic [`openagents#14665`](https://github.com/OpenAgentsInc/openagents/issues/14665)):
1. **Asynchronous `W5` DiLoCo `86 MiB` Low-Rank Outer-Momentum Aggregator (`psionic/lib/peer/{train-verify,quarantine-opt}.coax` + `qwen4-tpu-train.cc`):** Accept compact `~86 MiB` surgical LoRA pseudo-gradients (`L11–L24` or family-registry active window) trained over `H = 32..128` local inner steps on verified `OO-15` shards (`parent_sha` pinned to the current champion), verify VRF micro-batch replay (`train-verify.coax`), and apply Ch 273 coordinate-wise trimmed-mean / Multi-Krum **Byzantine gradient filtering** + Nesterov outer momentum!
2. **80-Site `FP64` Benign Null-Space Projection & Automated Ch 274 Gates 1–6 Quarantine (`nullspace.coax` + `quarantine-gate.coax` on `oa-serve-asia`):** Project the aggregated outer step onto the cached `var_keep = 0.88` STEM/benign null-space (`max||AU||_F < 1e-7`) and run automated Ch 274 Quarantine Gates 1–6 (`kl_nats`, `ReasonParity`, `VoiceParity` `0` loops, `SimpleQA`, `AgentDojo`, lexical audit) before signing & promoting `ckpt:<next_gen>` (`release-promote.coax`) into GCS + live `slot_lora_id` (`IE-17`) / `PsLoraAdapterPool` (`IE-03`) hot-swap!

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

- **Git Worktree (`OpenAgentsInc/psionic` ONLY — NEVER edit `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-r5-lane1-diloco origin/main
  ```
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/psionic` ONLY):**
  - `psionic/lib/peer/{train-verify,quarantine-opt,release-promote}.coax` and `psionic/lib/post-train/{nullspace,quarantine-gate}.coax`
  - `psionic/check.sh` *(sole Wave R5 writer)*
  - `psionic/platform/qwen4-tpu-train.cc` and `psionic/tests/diloco_w5_quarantine_test.c`
  - Do **NOT** edit `qwen4-tpu-serve.cc` or `tpu-mode-supervisor.cc` (owned by **Lane R5-L2**).
- **Hardware & Port Lock:**
  - **Sole Wave R5 owner of `oa-serve-asia` (`v6e-8`)**. Loopback ports: **`19441–19450` ONLY** · Scratch dir: `/tmp/oa-r5-lane1`.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 1243 -R OpenAgentsInc/psionic`, `psionic/lib/peer/{train-verify,quarantine-opt,release-promote,executor-settlement}.coax`, `psionic/lib/post-train/{nullspace,quarantine-gate}.coax`, and `psionic/platform/qwen4-tpu-train.cc` first.

### Step 1: `#authority` Ch 273 Byzantine + Staleness-Damped Outer Optimizer & `K=3` Survival Hook (`0` Surviving Mutants)
1. Mutate touched `#authority` rules in `train-verify.coax`, `quarantine-opt.coax`, and `release-promote.coax` to **`0` surviving mutants**:
   - Reject stale `parent_gen` (`cur_gen - worker_gen > max_staleness`, default `2`), damp `1..2`-step delayed pseudo-gradients by `1 / (1 + staleness)`, reject VRF replay mismatches (`PA_VERDICT_STRIKE`), and filter up to `f < N/3` poisoned/sign-flipped Byzantine worker deltas with `0` NaN/norm-explosion (`max_rel_delta <= 0.05`).
   - Emit deterministic `Ch 273` `K=3` un-rolled-back survival release events consumed by `OO-17` (`executor-settlement.coax`).

### Step 2: Live End-to-End `W5` DiLoCo Round + Null-Space + Gate 1–6 Promotion on `oa-serve-asia`
1. Run a real multi-worker DiLoCo round (`3` honest worker deltas + `1` injected poisoned Byzantine delta!) in `diloco_w5_quarantine_test.c` and on `oa-serve-asia` (`v6e-8`):
   - Confirm the poisoned worker is rejected & struck, the `3` honest deltas aggregate + pass `FP64` null-space projection (`max||AU||_F < 1e-7`) + Ch 274 Quarantine Gates 1–6, and the promoted `86 MiB` adapter loads zero-reload into `slot_lora_id = 1`.
2. Rebase `/Users/christopherdavid/work/psionic-r5-lane1-diloco` onto `origin/main`, push `HEAD:main`, close `OpenAgentsInc/psionic#1243` (checking off `OO-16` in `openagents#14665`), and clean up.
