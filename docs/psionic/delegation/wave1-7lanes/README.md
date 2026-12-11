# Wave 1 — 7-Agent Parallel Delegation Pack

Seven self-contained, zero-collision delegation prompts designed for **7 simultaneous Wave 1 chats**.

> **ACTIVE LANE NOTICE:**
> - **Lane 1 is already running** in conversation `35ba13b3-bfda-418f-bbb1-d3c8107f6bac` (worktrees `../psionic-r11` & `../oa-r11`, owning `oa-serve-us` & `oa-serve-asia`).
> - **Lane 2 is COMPLETED & SHIPPED (`psionic@be1b7d06`)** in conversation `0f0000a1-043a-4f11-8abe-7e45d9fd6865` (`IE-04` adaptive ITL scheduler + `< 5 ms` steer abort + `IE-06` Part 1 Psionic `/metrics` live on `oa-conf-h100-us-1`, closing `psionic#1229`).
> - **Lane 3 is already running** in conversation `99a5e500-4771-4fa1-90d4-d8b834614b47` (worktree `../psionic-lane3-pro6000`, owning ephemeral `oa-conf-g4-lane3` & `IE-05` RTX PRO 6000 `sm_120`).
> - **Lane 4 is COMPLETED & SHIPPED (`2254454cf9`)** in conversation `6fbea517-80bd-4435-88ab-573187a41c97` (`IE-02` 100% byte-identical `Snapshot A+B` prefix canonicalization + `confidential/psionic-qwen4` `reasoning_content`/`X-Psionic-Cache-Salt` fix + Desktop `68.14 MiB` `QW4PMMAP` Snapshot A `--prefix-snapshot-load` `97 ms` Cold Turn-1 TTFT, closing `openagents#14645`).
> - **Lane 5 is COMPLETED & SHIPPED (`550ba1bda5`)** in conversation `9f3aa259-9ba5-4e89-83b0-525e6194cc69` (`IE-13` v0 + `IE-06` gateway + `IE-14`).
> - **Lane 6 is COMPLETED & SHIPPED (`psionic@22489e95`, `openagents@499e7e3f21`)** in conversation `4de23635-1678-4f0d-898b-732d403503f3` (`IE-09` 3-tier quality gate + `IE-16` `psionic-bench` & TCO report).
> - **Lane 7 is COMPLETED & SHIPPED (`psionic@0da01330`)** in conversation `bbb30851-de8a-480e-8a50-2116c7d57837` (`psionic-csm-serve` + `@openagentsinc/voice/psionic-csm`, closing `openagents#14638`).
> - **All 7 Wave 1 lanes (Lanes 1–7) are claimed (Lanes 1, 3 active; Lanes 2, 4, 5, 6, 7 shipped)** — do NOT launch duplicate Wave 1 lane chats.

Every lane is isolated across **five axes**: git worktrees, file write scope, cloud hardware, local Mac Unified Memory / Metal GPU, and loopback ports / temp build directories.

---

## Resource & Conflict Isolation Matrix

| Lane | Delegation Prompt | Issues Owned | Git Worktree(s) | Exclusive File Scope | Cloud Hardware Lock | Local Mac Ports & RAM Cap |
|---|---|---|---|---|---|---|
| **Lane 1 *(ACTIVE in `35ba13b3`)*** | [lane-1-tpu-ie18-v15-champion.md](./lane-1-tpu-ie18-v15-champion.md) | `psionic#1238` (`IE-18`) → `psionic#1211`, `#1212` (`v15_L11_24` `7/7`) | `../psionic-r11`, `../oa-r11` *(active)* | `psionic/platform/qwen4-tpu-*`, `psionic/lib/tpu/*`, `docs/research/2026-12-09-psionic-vs-spellbreaker-qwen4.md` | **Exclusive:** `oa-serve-us`, `oa-serve-asia` (Cloud TPUs) | Ports `18101–18110` (for final M5 Max canary check), `/tmp/oa-lane1-build`, `-j4` |
| **Lane 2 *(SHIPPED `be1b7d06`)*** | [lane-2-cuda-sched-ie04-metrics.md](./lane-2-cuda-sched-ie04-metrics.md) | `psionic#1229` *(closed)* + Psionic `/metrics` (`IE-06` part 1) | `../psionic-lane2-sched` *(done, removed)* | `psionic/lib/serve-batch.coax`, `batch-scheduler.{h,c}`, `qwen4-serve.c`, `ie04_itl_abort_metrics_test.c` | **Exclusive:** `oa-conf-h100-us-1` (`34.46.111.79`, live `be1b7d06`) | Ports `18201–18210`, `/tmp/oa-lane2-build`, `-j4`, **no local GPU** |
| **Lane 3 *(ACTIVE in `99a5e500`)*** | [lane-3-blackwell-pro6000-ie05.md](./lane-3-blackwell-pro6000-ie05.md) | `psionic#1230` (`IE-05` RTX PRO 6000 `sm_120`) | `../psionic-lane3-pro6000` *(active)* | `psionic/platform/qwen4-cuda.c`, `psionic/lib/qwen4/kernels.coax`, `psionic/docs/benchmarks/` | **Exclusive ephemeral:** `oa-conf-g4-lane3` (`g4-standard-48`, deleted on exit) | Ports `18301–18310`, `/tmp/oa-lane3-build`, `-j4`, **no local GPU** |
| **Lane 4 *(SHIPPED `2254454cf9`)*** | [lane-4-harness-prefix-desktop-ie02.md](./lane-4-harness-prefix-desktop-ie02.md) | `openagents#14645` *(closed)* (`IE-02` Harness Prefix + Snapshot A Prewarm) | `../oa-lane4-harness` *(done, removed)* | `packages/agent/**`, `apps/desktop/**`, `packages/shared/**` | None | **Local Metal Qwen4 (`~22 GB`)**, `97 ms` Cold Turn-1 `mmap` TTFT, `98.88%` Turn-1 & `98.32%` Turns 2–5 cache hit |
| **Lane 5 *(SHIPPED `550ba1bda5`)*** | [lane-5-fleet-router-canary-ie13-ie14-ie06.md](./lane-5-fleet-router-canary-ie13-ie14-ie06.md) | `openagents#14647` (`IE-13` v0) + `openagents#14646` (`IE-06` part 2) + `openagents#14648` (`IE-14`) | `../oa-lane5-fleet` *(done, removed)* | `apps/web/src/server/**`, `runtime/gateway/**`, `scripts/gcp-confidential-gpu/**`, `docs/googlecloud/**` | Read-only `/health` + GCS mirrors + optional ephemeral `oa-conf-canary-lane5` (deleted on exit) | Ports `18501–18510`, `/tmp/oa-lane5-build`, `-j4`, **no local GPU** |
| **Lane 6 *(SHIPPED `22489e95` / `499e7e3f21`)*** | [lane-6-qual-gate-bench-tco-ie09-ie16.md](./lane-6-qual-gate-bench-tco-ie09-ie16.md) | `psionic#1233` (`IE-09`) + `openagents#14650` (`IE-16`) | `../psionic-lane6-gate`, `../oa-lane6-bench` *(done, removed)* | `evals/inference-bench/**`, `scripts/bench/**`, `psionic/tools/oa-qual-gate*`, `psionic/lib/post-train/qual-gate-3tier.coax` | None during parallel batch (validates against realistic mock SSE + `/metrics`) | Ports `18601–18610`, `/tmp/oa-lane6-build`, `-j4`, **no local GPU** |
| **Lane 7 *(SHIPPED `0da01330`)*** | [lane-7-sarah-local-voice-csm.md](./lane-7-sarah-local-voice-csm.md) | `openagents#14638` *(closed)* (`psionic-csm-serve` → `#14635`/`#14637`) | `../psionic-lane7-voice`, `../oa-lane7-voice` *(done, removed)* | `psionic/lib/csm/**`, `psionic/platform/csm-*`, `packages/voice/**`, `docs/research/sarah/**` | None | **Local Metal Voice (`~2.2 GB` GPU)**, `144.8 ms` `TTFA`, `0.455` `RTF`, `0.000` `WER` |

### Why All 7 Run Cleanly Together
- **Zero file overlap:** `IE-06` is intentionally split cleanly across the repo boundary — Lane 2 owns Psionic's C `/metrics` endpoint (`qwen4-serve.c`), while Lane 5 owns `apps/web/src/server/routes/inferenceRoutes.ts` (keep-alive + `X-OA-Timing` + `IE-13` v0 router).
- **Zero cloud hardware collisions:** Lane 1 owns `oa-serve-us` / `oa-serve-asia` (TPUs), Lane 2 owns `oa-conf-h100-us-1` (H100), and Lane 3 provisions & destroys its own ephemeral `oa-conf-g4-lane3` (PRO 6000).
- **Safe local Mac budget (`~39–61 GB` peak on `128 GB` M5 Max):** Only Lane 4 (`~22 GB` Qwen4), Lane 7 (`~5 GB` CSM-1B/Mimi), and Lane 1's brief final M5 Max `--qz-eval` / 32K MT canary check (`~22 GB` on port `18101`) use the local Metal GPU; all 7 lanes cap builds at `-j4` / `COAX_JOBS_LOAD=4` and use disjoint `/tmp/oa-laneN-build` dirs and `18N01–18N10` loopback ports.
- **Zero git checkout clobbers:** Every lane operates exclusively inside its named sibling worktree and rebases onto `origin/main` before pushing directly to `origin/main`.

### Next Serialized Wave After Batch 1 Finishes
- **After Lane 1:** `IE-17` (`psionic#1237` TPU `s8` `G1/G2` prefix pool + `32K–64K` `oa-serve-us`) → `IE-19` (`#1239`) → `IE-20` (`#1240`).
- **After Lane 1 + Lane 3:** `IE-03` (`psionic#1228` fuse locked `v15_L11_24` + SGMV LoRA graph replay) → `IE-07` (`#1231` Hopper FP8 prefill + FA-3) → `IE-08` (`#1232` Blackwell NVFP4 + FA-4).
- **After Lane 2:** `IE-10` (`psionic#1234`) + `IE-11` (`#1235`) → `IE-12` (`#1236` DFlash2 `B=8`).
