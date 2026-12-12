# Wave R5 (Capstone) — 3-Lane Zero-Collision Delegation Pack (`OO-16`, `IE-20`, `OO-22`)

Launch **Wave R5** once **Wave R4** merges to `origin/main`. Completing Wave R5 closes **100% of remaining open engineering issues and all remaining Master Epics** ([`openagents#14654`](https://github.com/OpenAgentsInc/openagents/issues/14654), [`openagents#14655`](https://github.com/OpenAgentsInc/openagents/issues/14655), and [`openagents#14665`](https://github.com/OpenAgentsInc/openagents/issues/14665)).

---

## 3-Way Concurrent Isolation Matrix (`R5-L1`..`R5-L3`)

| Lane | Delegation Brief | Issues Closed | Git Worktree | Exclusive File Write Scope | Cloud / Local Hardware Lock | Loopback Ports & Scratch |
|---|---|---|---|---|---|---|
| **Lane R5-L1** | [`./lane-1-diloco-byzantine-quarantine-oo16.md`](./lane-1-diloco-byzantine-quarantine-oo16.md) | **`OO-16`** · [`psionic#1243`](https://github.com/OpenAgentsInc/psionic/issues/1243) | `../psionic-r5-lane1-diloco` | `psionic/lib/peer/{train-verify,quarantine-opt,release-promote}.coax`, `psionic/lib/post-train/{nullspace,quarantine-gate}.coax`, **sole `qwen4-tpu-train.cc` & `psionic/check.sh` writer**, `psionic/tests/diloco_w5_quarantine_test.c` | **Sole owner of `oa-serve-asia` (`v6e-8` training + quarantine anchor)** | **`19441–19450`**, `/tmp/oa-r5-lane1` |
| **Lane R5-L2** | [`./lane-2-tpu-v2-zero-flip-daemon-ie20.md`](./lane-2-tpu-v2-zero-flip-daemon-ie20.md) | **`IE-20`** · [`psionic#1240`](https://github.com/OpenAgentsInc/psionic/issues/1240) | `../psionic-r5-lane2-zeroflip` | **Sole `qwen4-tpu-serve.cc` / `tpu-mode-supervisor.cc` / `mode-supervisor-policy.coax` writer** (`psionic/lib/tpu/{mode-supervisor-policy,qwen4-serve-graph}.coax`, `psionic/platform/{qwen4-tpu-serve,tpu-mode-supervisor}.cc`, `psionic/tests/tpu_v2_zero_flip_test.cc`) *(0 `check.sh` edits)* | **Sole owner of `oa-serve-us` (`v5litepod-8`)** | **`19541–19550`**, `/tmp/oa-r5-lane2` |
| **Lane R5-L3** | [`./lane-3-unified-tco-standby-controller-oo22.md`](./lane-3-unified-tco-standby-controller-oo22.md) | **`OO-22` (`IE-16 v2`)** · [`openagents#14664`](https://github.com/OpenAgentsInc/openagents/issues/14664) *(+ closes Epics `#14654`, `#14655`, `#14665`!)* | `../oa-r5-lane3-tco` (`openagents` ONLY) | `runtime/gateway/tco-wakeup-policy.coax`, `apps/web/src/server/lib/fleetTcoWakeupController{,.test}.ts`, `apps/web/src/server/routes/inferenceRoutes.ts`, `scripts/fleet-weekly-tco-report.ts` | Loopback + read-only `/metrics` probes (`0 GB` GPU) | **`19641–19650`**, `/tmp/oa-r5-lane3` |
