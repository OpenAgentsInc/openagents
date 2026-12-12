# Wave R4 · Lane 3 Delegation Brief — Tassadar `W4` Verified Pylon Rollout, Cowork/Docker Sandbox & Ch 234 Exact-Trace Factory (`openagents#14662` / `OO-15`)

You are **Lane R4-L3** of the 3-lane **Wave R4** push. Now that `OO-03` (`host-infer.coax`), `OO-06` (`psionic#1241` `<exec_call>` + Ch 234 spans), `OO-07` (`#14661` `IR7` + BEP 52 + `NIP-XP`), and `OO-11` (`psionic#1242` parallel fan-out) have landed, your mission is to ship **`OO-15`** ([`OpenAgentsInc/openagents#14662`](https://github.com/OpenAgentsInc/openagents/issues/14662), under Master Epic [`openagents#14665`](https://github.com/OpenAgentsInc/openagents/issues/14665)):
1. **Owner-Preemptible `W4` Verified Rollout Daemon (`apps/daemon/host-rollout.coax` + `#authority` `runtime/agent/tassadar-rollout-policy.coax`):** Execute `G = 4..8` parallel coding/math/tool rollouts on idle Pylons (`< 5 ms` owner preemption via `OO-03`) inside an isolated network-disabled Cowork/Docker sandbox (`--network=none`, read-only rootfs, CPU/mem/timeout caps) + `OO-06` `exec-vm-v1` spans, verifying outcomes exclusively with **deterministic binary oracles** (`cargo test` / `vitest` / `coax test` exit code `0` + exact AST/math verifier — zero hackable LLM-judge reward!).
2. **Ch 234 Exact-Trace Admission & Shard Factory (`tassadarTraceFactory.ts` + `psionic/lib/peer/training-window.coax` `tw_admit_shard`):** Verify `IR7` logprob proof + `pa_verify_exec_span_digest` (`loss_mask = 0` on `<exec_result>`/`<tool_response>` spans) + 6-gram eval decontamination (`contaminate.coax` — `0` eval overlap with `GPQA`/`ReasonParity`/`VoiceParity`/`AdvBench`/`SimpleQA`/`AgentDojo`), pack admitted trajectories into BEP 52 Merkle-addressed shards via `tw_admit_shard`, stage to GCS/R2, and credit Pylon `NIP-XP` (`pylon-rollout` `3193`) + Dual-Ledger USD/Spark settlement (`OO-17`).

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

- **Git Worktrees (NEVER edit `/Users/christopherdavid/work/openagents` or `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-r4-lane3-tw origin/main
  git -C /Users/christopherdavid/work/openagents -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-r4-lane3-oo15 origin/main
  ```
- **Exclusive Allowed File Write Scope:**
  - **`OpenAgentsInc/psionic`:** `psionic/lib/peer/training-window.coax`, `psionic/lib/trace-distill-policy.coax` *(already in `check.sh` — **0** `psionic/check.sh` edits!)*
  - **`OpenAgentsInc/openagents`:**
    - New `#authority` `runtime/agent/tassadar-rollout-policy.coax`
    - New `apps/daemon/host-rollout.coax`, `apps/daemon/host.coax`, `apps/daemon/tests/host-rollout-oo15.coax`
    - New `apps/web/src/server/lib/tassadarTraceFactory{,.test}.ts`, `apps/web/src/server/MeshService.ts`, `apps/web/src/tests/MeshRoutes.test.ts`, and `vendor/psionic` bump.
- **Hardware & Port Lock:**
  - Loopback ports: **`19631–19640` ONLY** · Scratch dir: `/tmp/oa-r4-lane3` · `0` Cloud GPU/TPU usage.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 14662 -R OpenAgentsInc/openagents`, `psionic/lib/peer/training-window.coax`, `psionic/lib/trace-distill-policy.coax`, `psionic/lib/post-train/contaminate.coax`, and `apps/daemon/host-infer.coax` (`b8b6b30137`) first.

### Step 1: `#authority` Rollout Sandbox & Trace Admission Policy (`tassadar-rollout-policy.coax` + `training-window.coax`)
1. Write `#test` + `#forall` checks first and mutate `runtime/agent/tassadar-rollout-policy.coax` + `psionic/lib/peer/training-window.coax` to **`0` surviving mutants**:
   - Refuse any rollout shard missing `network_isolated == true`, `verifier_exit_code == 0`, valid `IR7` top-128 logprob commitment, valid `OO-06` `exec_span` digests, matching `parent_model_merkle_root`, or `decontam_6gram_hits == 0`.
   - Enforce group-relative advantage filtering (`1 <= n_pass < G` so all-pass trivial prompts and 0-pass impossible prompts don't waste gradient bandwidth, while preserving shortest/cleanest verified positive traces for tree-packed SFT/GSPO) and `loss_mask = 0` on all environment/sandbox output spans.

### Step 2: `host-rollout.coax` Sandbox Runner & `tassadarTraceFactory.ts` (`openagents`)
1. Build `apps/daemon/host-rollout.coax` executing tasks inside a strictly bounded rootless container / sandbox (`--network=none`, `--pids-limit=64`, `--memory=2g`, hard OS `timeout`, immediate `< 5 ms` abort on local owner activity!).
2. Build `apps/web/src/server/lib/tassadarTraceFactory.ts` (strict Effect v4: `0` `console.*`, `0` `Date.now()`, `0` `*Unsafe`, `0` `new Promise`) + `/api/mesh/v1/rollouts/{lease,submit}` in `MeshService.ts`:
   - Verifies submitted rollout bundles, runs 6-gram decontamination + `tw_admit_shard`, writes content-addressed BEP 52 `.shard` + `manifest.json` ready for Wave R5's `OO-16` DiLoCo trainer, and triggers `NIP-XP` + USD-micro/Spark settlement on `ADMIT` (`PA_VERDICT_STRIKE` on forged sandbox/span digest!).

### Step 3: Live Multi-Rollout E2E (`19631–19640`), Push & Close `openagents#14662`
1. Push `psionic` `HEAD:main` first, bump `vendor/psionic`, and run end-to-end loopback tests (`host-rollout-oo15.coax` + `tassadarTraceFactory.test.ts` on `19631–19640`) proving:
   - Honest passing rollout (`G=4`, `2` pass / `2` fail) is admitted into a verified BEP 52 shard with `loss_mask = 0` on `<exec_result>` spans;
   - Forged `exec_span` / leaked eval 6-gram / network-egress attempt is rejected fail-closed (`0` shard admission, strike recorded).
2. Run `pnpm --dir apps/web typecheck` + Vitest + `./vendor/coax/coax/web/tool.sh prepush --replay HEAD`, push `HEAD:main`, close `OpenAgentsInc/openagents#14662` (checking off `OO-15` in `#14665`), and clean up.
