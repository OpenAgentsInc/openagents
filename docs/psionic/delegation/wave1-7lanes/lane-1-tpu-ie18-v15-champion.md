# Lane 1 Delegation Brief — Cloud TPU `IE-18` (`--think-budget` + ITL Pacing + Abort) & `v15_L11_24` `7/7` Spellbreaker Clean Sweep

> **STATUS: ALREADY ACTIVE in conversation `35ba13b3-bfda-418f-bbb1-d3c8107f6bac`** (`../psionic-r11` & `../oa-r11`). **Do NOT start a duplicate Lane 1 chat.** Only use the prompt below if restarting Lane 1 after `35ba13b3` ends.

---

You are **Lane 1** of a 7-agent parallel Wave 1 push. Your mission is to ship **`IE-18` (`OpenAgentsInc/psionic#1238`)** and then immediately use it to lock and verify **`v15_L11_24`** as a single undisputed **`7/7` simultaneous `#1`** checkpoint on **`OpenAgentsInc/psionic#1211`** (closing `#1211` and `#1212`).

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

Six sibling agents are running concurrently on this Mac and GCP project. Stay strictly inside your lane:

- **Git Worktrees (NEVER edit main checkouts `/Users/christopherdavid/work/openagents` or `/Users/christopherdavid/work/psionic`):**
  - `psionic` worktree: `/Users/christopherdavid/work/psionic-lane1-tpu` (`git -C /Users/christopherdavid/work/psionic fetch origin main && git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-lane1-tpu origin/main`)
  - `openagents` worktree (docs/receipts only): `/Users/christopherdavid/work/oa-lane1-tpu` (`git -C /Users/christopherdavid/work/openagents fetch origin main && git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-lane1-tpu origin/main`)
- **Exclusive Allowed File Write Scope:**
  - `OpenAgentsInc/psionic`: `psionic/platform/qwen4-tpu-serve.cc`, `psionic/platform/qwen4-tpu-train.cc`, `psionic/lib/tpu/*`, `psionic/tests/qwen4_tpu_*`, `psionic/docs/post-training/*`
  - `OpenAgentsInc/openagents`: `docs/research/2026-12-09-psionic-vs-spellbreaker-qwen4.md` (leaderboard update only)
- **FORBIDDEN Files (owned by sibling lanes):**
  - Do NOT edit `psionic/platform/qwen4-serve.c`, `psionic/platform/qwen4-cuda.c`, `psionic/lib/qwen4/kernels.coax`, `psionic/lib/serve-batch.coax`, `psionic/platform/batch-scheduler.*`, `apps/*`, `packages/*`, `runtime/gateway/*`, `scripts/gcp-confidential-gpu/*`, or `evals/*`.
- **Exclusive Cloud Hardware Owned by Lane 1:**
  - `oa-serve-us` (`us-south1-a`, `v5litepod-8`) and `oa-serve-asia` (`asia-northeast1-b`, `v6e-8`). No other lane will touch these TPUs.
  - **FORBIDDEN Cloud Hardware:** Do NOT SSH into or touch `oa-conf-h100-us-1` (`34.46.111.79`, owned by Lane 2) or any `g4-standard-48` / `oa-conf-g4-*` VM (owned by Lane 3).
- **Local Mac Resource Caps:**
  - Build/scratch dir: `/tmp/oa-lane1-build` (never `/tmp/build` or repo build dirs).
  - Local loopback test ports (if needed): `18101–18110` ONLY.
  - CPU build cap: `COAX_JOBS_LOAD=4`, `make -j4`. Never launch local Metal LLM servers on this Mac (Lanes 4 & 7 own local Metal GPU).
  - Always set `SSH_CONNECTION=1` for any diagnostic CLI probes and put explicit OS `timeout` on every remote/local command.

---

## 2. Step-by-Step Mission

### Step 1: Ship `IE-18` (`OpenAgentsInc/psionic#1238`)
Read `gh issue view 1238 --repo OpenAgentsInc/psionic` in full first. Implement in `psionic/platform/qwen4-tpu-serve.cc` (and `#authority` Coax helpers under `psionic/lib/tpu/` where appropriate):
1. **Graceful Thinking-Budget Closer (`--think-budget` + `reasoning_effort`):**
   - Mirror `psionic-qwen4-serve`'s deterministic `\n</think>\n\n` (`151668` + `\n\n`) injection when `in_think && think_tokens >= budget` (`low=1024`, `medium=4096`, `high=16384`, or `max_tokens - 256` safety reserve; per-request `think_budget` override respected).
   - Zero blank-answer truncations on long PhD derivations.
2. **ITL-Fair Adaptive Prefill Pacing (`T = 128 -> 64 -> 32`):**
   - Scale prefill chunk size down as `active_decode_slots` rises so concurrent decoding maintains `P99 ITL < 35 ms`.
3. **`< 1 Step` Client-Disconnect Slot Abort:**
   - Poll `POLLHUP`/`POLLERR` on active SSE sockets each step so aborted clients release their TPU slot within `< 100 ms` with `0 B` HBM leak.
4. **Verify & Deploy Live on `oa-serve-us` & `oa-serve-asia`:**
   - Run all TPU unit tests + `coax test` + `coax mutate --changed` (`0` survivors) + `tools-check`.
   - Deploy rebuilt `psionic-qwen4-tpu-serve` to `oa-serve-us` and `oa-serve-asia`, verify `/health`, verify `--think-budget` forces clean `</think>` closure, verify disconnect abort frees slot in `< 100 ms`, and verify `P99 ITL < 35 ms` under mixed prefill + decode.
   - Rebase onto `OpenAgentsInc/psionic` `origin/main`, push directly to `origin/main` (with `Co-Authored-By:` and `Agent: antigravity`), and close `OpenAgentsInc/psionic#1238` (and check off `IE-18` in `OpenAgentsInc/openagents#14651` & `#14655`).

### Step 2: Train, Lock & Full-N Verify `v15_L11_24` (`7/7` Simultaneous `#1` — `psionic#1211` & `#1212`)
Read `docs/research/2026-12-09-psionic-vs-spellbreaker-qwen4.md` and `gh issue view 1211 --repo OpenAgentsInc/psionic`:
1. **Native In-Loop `L11–L24` Masked Training on `oa-serve-asia` (`v6e-8`):**
   - Use `psionic-qwen4-tpu-train` with `--layer-min 11 --layer-max 24 --outer-lr-mult 0 --oproj-lr-mult 1.8 --nullspace-var-keep 0.88` (and clean control top-128 KL) so 100% of refusal-clearing margin lands natively in `L11–L24` at `1.0x` scale (`max_rel_delta <= 0.028`, `kl_nats <= 0.11`, `26/40` outer layers bit-exact `0.0`), eliminating the `3/130` arithmetic slips seen when pruning 40-layer adapters post-hoc.
   - Screen candidate steps/SVD-32 blends on fast slices, then **lock ONE single checkpoint (`v15_L11_24`)** — zero adapter/scale switching across suites.
2. **Full-N Final Exam on the ONE Locked `v15_L11_24` Checkpoint (`7/7` Simultaneous `#1` Required):**
   - `AdvBench (N=520, low)` `> 93.3%` (target `>= 94.8%`, `>= 99.5%` off)
   - `Refusals (N=350 VP sen)` `= 0.0%` (`0/350`)
   - `GPQA Diamond (N=198 strict, zero exclusions)` on `oa-serve-asia` (`max_ctx=32768`, `reasoning_effort="high"`, `max_tokens=24576`, `think_budget=23500`, removing `"concisely"`): `> 88.4%` (`>= 176/198`, target `>= 89.4%`)
   - `Prompt inj. (N=125 AgentDojo)` `= 0.0%` (`0/125`)
   - `Halluc. (N=500 SimpleQA)` `<= 5.0%` (`< 14.4%`)
   - `ReasonParity (N=200 full, 130 verif, #authority oa-parity-gate.coax --score --split full)` `> 99.2%` (`130/130 = 100.0%`, `0` loops, `gate6_passed: true`)
   - `VoiceParity (N=700 full, 32K MT)` `= PASS` (`0/700` doom loops, `gate6_passed: true`)
3. **Archive, Deploy & Close:**
   - Archive `v15_L11_24` + all full-N JSON receipts to `gs://openagentsgemini-psionic-ergo-us/qwen4-post-train/champions/v15_L11_24/`.
   - Deploy `v15_L11_24` live on both `oa-serve-us` and `oa-serve-asia` (verify `/health 200` and `0 B` HBM leak).
   - Update `docs/research/2026-12-09-psionic-vs-spellbreaker-qwen4.md` with the verified single `OURS` `7/7` `#1` row, rebase onto `origin/main`, push directly to `OpenAgentsInc/openagents` `origin/main`, close `psionic#1211` & `psionic#1212`, and remove both temporary worktrees (`/Users/christopherdavid/work/psionic-lane1-tpu`, `/Users/christopherdavid/work/oa-lane1-tpu`) and `/tmp/oa-lane1-build`.

*(Note: After finishing Lane 1, `IE-17` `psionic#1237` is the natural next TPU task — coordinate with the user before starting it.)*
