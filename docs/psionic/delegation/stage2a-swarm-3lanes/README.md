# Stage 2A ("One Organism" Swarm, Topologies & Settlement) — 3-Lane Zero-Collision Delegation Pack (`OO-07`, `OO-11`, `OO-17`)

Three self-contained, copy-paste-ready delegation briefs designed to run **immediately and concurrently** while Wave 1 **Lane 1** (`35ba13b3` — R11 `7/7` `v15_L11_24` + `IE-18`) and Wave 1 **Lane 3** (`99a5e500` — RTX PRO 6000 `IE-05`) finish in `psionic`.

> **PREREQUISITE BASELINE (VERIFIED SHIPPED ON `origin/main`):**
> All three Stage 1A lanes are live on `OpenAgentsInc/openagents` `main`:
> - **`OO-01` (`826e61947c`):** 4-Plane `#authority` `fleet-router-policy.coax` + `oaFleetRouter.ts` + `MeshService.ts` + `dispatchSwarmCandidate` seam in `inferenceUpstreamDispatch.ts`.
> - **`OO-02` (`7e8c72035a`):** `OACI PQ2` (`0x0301` + PQ receipts) + standalone `oaciSwarmDispatch.ts` + `OACI PQ3` 3-hop PQ-Sphinx `/openagents/infer/1` in `host-p2p.coax`.
> - **`OO-03` (`b8b6b30137`):** Multi-mesh Mode-S1 Pylon `host-infer.coax` (`LOCAL > TRUSTED > MESH`, `35%` `LOCAL` KV reserve + `QW4PMMAP`, `< 5 ms` owner preemption) + `QSplitSessionBinding`.

---

## 5-Way Concurrent Isolation Matrix (`W1-L1` + `W1-L3` + `S2A-L1..L3`)

| Lane | Delegation Prompt | Issue(s) Owned | Git Worktree(s) | Exclusive Allowed Write Scope | Cloud / Local GPU Lock | Loopback Ports & Scratch |
|---|---|---|---|---|---|---|
| *Active `W1-L1`* | *(running in `35ba13b3`)* | `psionic#1238`, `#1211`, `#1212` | `../psionic-r11`, `../oa-r11` | `psionic/platform/qwen4-tpu-*`, `psionic/lib/tpu/*`, `docs/research/*spellbreaker*` | **Exclusive:** `oa-serve-us`, `oa-serve-asia` | `18101–18110`, `/tmp/oa-lane1-build` |
| *Active `W1-L3`* | *(running in `99a5e500`)* | `psionic#1230` (`IE-05`) | `../psionic-lane3-pro6000` | `psionic/lib/qwen4/kernels-cuda.coax`, `psionic/platform/{cuda-host.*,qwen4-cuda*,qwen4-gguf.c}`, `psionic/docs/benchmarks/` | **Exclusive:** `oa-conf-g4-lane3` | `18301–18310`, `/tmp/oa-lane3-build` |
| **Lane S2A-L1** | [lane-1-ir7-bep52-nipxp-oo07.md](./lane-1-ir7-bep52-nipxp-oo07.md) | **`OO-07`** · [`openagents#14661`](https://github.com/OpenAgentsInc/openagents/issues/14661) *(+ `OO-01`↔`OO-02` seam)* | `../psionic-s2a-lane1-audit`, `../oa-s2a-lane1-audit` | **`psionic`:** `psionic/lib/mesh/{pylon-audit,bep52-row-audit}.coax` *(no `psionic/check.sh` edit — `#load` inside `pylon-audit.coax`!)*<br>**`oa`:** `apps/web/src/server/lib/{inferenceUpstreamDispatch,oaciSwarmDispatch}.ts`, `apps/web/src/server/{SwarmXpRewardsService,PylonXpRewardsHelper}.ts`, `apps/web/src/server/routes/swarmXpRoutes.ts`, `apps/web/src/tests/{PylonXpRewards,PylonIr7AuditLoop}.test.ts` | **0 GB GPU** · No Cloud VMs | **`19401–19410`**, `/tmp/oa-s2a-lane1`, `-j4` |
| **Lane S2A-L2** | [lane-2-split-and-wan-moa-oo11.md](./lane-2-split-and-wan-moa-oo11.md) | **`OO-11`** · [`psionic#1242`](https://github.com/OpenAgentsInc/psionic/issues/1242) (`Mode S2` Split + `Mode S3` `mesh-moa`) | `../psionic-s2a-lane2-split`, `../oa-s2a-lane2-split` | **`psionic`:** `psionic/lib/mesh/hybrid-split-moa.coax`, `psionic/tests/hybrid_split_moa_test.c`, `psionic/check.sh` *(sole `check.sh` writer!)*<br>**`oa`:** `apps/web/src/server/lib/{oaFleetRouter,oaFleetRouter.test,meshMoaCoordinator,meshMoaCoordinator.test}.ts`, `apps/web/src/server/routes/inferenceRoutes.ts` | **0 GB GPU** · No Cloud VMs | **`19501–19510`**, `/tmp/oa-s2a-lane2`, `-j4` |
| **Lane S2A-L3** | [lane-3-dual-ledger-settlement-oo17.md](./lane-3-dual-ledger-settlement-oo17.md) | **`OO-17`** · [`openagents#14663`](https://github.com/OpenAgentsInc/openagents/issues/14663) (`USD` v1 UI + `Spark` N-Leg Settle) | `../oa-s2a-lane3-settle` *(`openagents` ONLY)* | **`oa` ONLY:** `apps/cli/pylon-settle.coax`, `apps/cli/tests/*settle*`, `runtime/pay/**`, `apps/web/src/server/{CreditLedgerService,MeshService}.ts`, `apps/web/src/server/lib/swarmDualLedgerSettlement{,.test}.ts`, `scripts/oa-spark-bridge.sh` | **0 GB GPU** · No Cloud VMs | **`19601–19610`**, `/tmp/oa-s2a-lane3`, `-j4` |

### Why Zero Collisions Occur Across All 5 Lanes
1. **`psionic/check.sh` & Book-Marker Protection:** Neither `S2A-L1` nor `S2A-L2` edits any book-sliced file (`stage-run.coax`, `stage-plan.coax`, `route.coax`, `opening.coax` stay untouched so `check-books.sh --check` passes 100%). `S2A-L1` loads its new `bep52-row-audit.coax` directly inside already-registered `pylon-audit.coax`, leaving `S2A-L2` as the sole Stage 2A writer of `psionic/check.sh`.
2. **`apps/web/src/server/` Clean Split:**
   - `S2A-L1` owns `inferenceUpstreamDispatch.ts`, `oaciSwarmDispatch.ts`, and `SwarmXpRewardsService.ts`.
   - `S2A-L2` owns `oaFleetRouter.ts`, `meshMoaCoordinator.ts`, and `inferenceRoutes.ts`.
   - `S2A-L3` owns `CreditLedgerService.ts`, `MeshService.ts`, and `swarmDualLedgerSettlement.ts` (consuming a clean `SwarmVerdictSettlementInput` struct that plugs into `S2A-L1`'s `PA_VERDICT_PASS`/`STRIKE` output with zero file overlap!).
3. **Strict Post-`0a295fcf44` Toolchain Gate:** All `openagents` TypeScript edits must obey the upgraded `@effect/tsgo` + anti-slop Oxlint ratchet (`0` `console.*`, `0` `Date.now()`, `0` `*Unsafe`, `0` `new Promise`, `0` crypto strings in v1 UI).

---

## Next Gate After `W1-L1` (`7/7`) + `W1-L3` (`PRO 6000`) Merge (`Stage 1B`)
- Immediately launch **`OO-04`** (`psionic#1228` pre-merged `v15` `#1216` canonical root + CUDA `SGMV`), **`OO-05`** (`psionic#1237` + `openagents#14646` TPU `G1/G2` prefix pool + per-slot LoRAs + `/metrics`), and **`OO-06`** (`psionic#1241` in-engine Tassadar `exec-vm-v1` `<exec_call>` loop).
