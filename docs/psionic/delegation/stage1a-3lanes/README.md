# Stage 1A ("One Organism" Phase 1) — 3-Lane Zero-Collision Delegation Pack (`OO-01`–`OO-03`)

Three self-contained, copy-paste-ready delegation prompts for **Stage 1A** of [The "One Organism" Master Roadmap](../../2026-12-11-one-organism-unified-roadmap.md) (Master Epic [`openagents#14665`](https://github.com/OpenAgentsInc/openagents/issues/14665)).

> **COORDINATOR ISOLATION GUARANTEE:**
> All three Stage 1A lanes (`S1A-L1`, `S1A-L2`, `S1A-L3`) are engineered to launch **immediately and concurrently**—even while Wave 1 **Lane 1** (`../psionic-r11` & `../oa-r11`, `convo 35ba13b3`) and Wave 1 **Lane 3** (`../psionic-lane3-pro6000`, `convo 99a5e500`) finish in the background:
> - **Zero repo collision with active Wave 1:** All three Stage 1A lanes edit **`OpenAgentsInc/openagents` ONLY** (zero edits to `OpenAgentsInc/psionic`, where `psionic#1213`–`#1216`, `#1227`, and `#1229` are already merged on `main`).
> - **Zero file overlap across all 5 concurrent agents** (`W1-L1`, `W1-L3`, `S1A-L1`, `S1A-L2`, `S1A-L3`).
> - **Zero cloud hardware collisions:** None of `S1A-L1..L3` restart, deploy, or load-test `oa-serve-us`, `oa-serve-asia` (owned by `W1-L1`), `oa-conf-g4-lane3` (owned by `W1-L3`), or `oa-conf-h100-us-1` (read-only `GET /health` probes only).
> - **Zero external third-party mesh dependencies:** `100%` native OpenAgents 4-Plane architecture (`PLANE_0_OWNED`, `PLANE_1_CLOUD_TEE`, `PLANE_2_CLOUD_TPU`, `PLANE_3_PYLON_SWARM` — no external `Mesh-LLM` integration).

---

## Resource, File, Port & Hardware Isolation Matrix

| Lane | Delegation Prompt | Deliverable & Issue | Git Worktree | Exclusive Allowed Write Scope (`openagents` ONLY) | Cloud Hardware Lock | Local Mac Ports, Scratch & GPU Cap |
|---|---|---|---|---|---|---|
| **Lane S1A-L1** | [lane-1-four-plane-fleet-router-oo01.md](./lane-1-four-plane-fleet-router-oo01.md) | **`OO-01`** · [`openagents#14658`](https://github.com/OpenAgentsInc/openagents/issues/14658) *(+ `#14647`)* | `../oa-s1a-lane1-router` | `runtime/gateway/fleet-router-policy.coax`, `apps/web/src/server/lib/{oaFleetRouter,oaFleetRouter.test,inferenceUpstreamDispatch}.ts`, `apps/web/src/server/MeshService.ts`, `apps/web/src/server/routes/inferenceRoutes.ts`, `apps/web/src/tests/{InferenceRoute,MeshRoutes}.test.ts` | None *(read-only `/health` max; mock HTTP upstreams for tests)* | Ports **`19101–19110`**, `/tmp/oa-s1a-lane1`, `-j4`, **0 GB local GPU** |
| **Lane S1A-L2** | [lane-2-oaci-pq-swarm-dispatch-oo02.md](./lane-2-oaci-pq-swarm-dispatch-oo02.md) | **`OO-02`** · [`openagents#14659`](https://github.com/OpenAgentsInc/openagents/issues/14659) (`OACI PQ2 0x0301 + PQ3 3-Hop Blind Swarm Dispatch`) | `../oa-s1a-lane2-oaci` | `packages/agent/src/q/oaciClient.ts`, `packages/agent/src/index.ts` *(OACI exports only)*, `packages/agent/tests/oaci-pq2-pq3.test.ts`, `packages/shared/src/{e2ee-v3-oaci,e2ee-v3}.ts`, `apps/web/src/server/lib/oaciSwarmDispatch{,.test}.ts`, `apps/daemon/host-p2p.coax` | None | Ports **`19201–19210`**, `/tmp/oa-s1a-lane2`, `-j4`, **0 GB local GPU** *(CPU/mock OACI endpoint tests)* |
| **Lane S1A-L3** | [lane-3-host-infer-qsplit-pylon-oo03.md](./lane-3-host-infer-qsplit-pylon-oo03.md) | **`OO-03`** · [`openagents#14660`](https://github.com/OpenAgentsInc/openagents/issues/14660) (`Multi-Mesh host-infer.coax + QSplit + <5ms Mode-S1 Pylon`) | `../oa-s1a-lane3-pylon` | `apps/daemon/{host-infer,host}.coax`, `apps/daemon/tests/*infer*`, `runtime/agent/q_split_routing.coax`, `packages/agent/src/q/{remoteQwen4Client,remoteExecutionWorld,seams}.ts`, `packages/agent/src/agentQProviderPlugin.ts`, `apps/desktop/src/main/psionic/{desktopHostSwarmSync,qwen4-server-args}.ts` | None | Ports **`19301–19310`**, `/tmp/oa-s1a-lane3`, `-j4`, **Sole Stage 1A Local Metal Qwen4 (`~22 GB` on `:19301`, killed on exit)** |

### Exact Seam Contracts Between the 3 Lanes (So They Compose Cleanly at Merge)
1. **Lane 1 (`oaFleetRouter.ts` / `inferenceUpstreamDispatch.ts`) ↔ Lane 2 (`oaciSwarmDispatch.ts`):**
   - Lane 2 creates standalone `apps/web/src/server/lib/oaciSwarmDispatch.ts` exporting a clean function `dispatchOaciSwarmCompletion(candidate, reqBody, options): Promise<Response>` without editing `oaFleetRouter.ts` or `inferenceRoutes.ts`.
   - Lane 1 implements `PLANE_3_PYLON_SWARM` candidate selection (`SelectedFleetCandidate` carrying `backend.oaciKeysUrl`, `servedTier`, `modelMerkleRoot`, `loraSha256`) in `oaFleetRouter.ts` and calls an injectable `swarmDispatcher` callback in `inferenceUpstreamDispatch.ts` (defaulting to standard upstream fetch or `oaciSwarmDispatch` once merged). Zero merge conflict!
2. **Lane 2 (`host-p2p.coax` + `oaciClient.ts`) ↔ Lane 3 (`host-infer.coax` + `remoteQwen4Client.ts`):**
   - Lane 2 owns `apps/daemon/host-p2p.coax` (`/openagents/infer/1` PQ-Sphinx cell transport) and `packages/agent/src/q/oaciClient.ts`.
   - Lane 3 owns `apps/daemon/host-infer.coax` (`:47110` Tailscale + local/shared `X-Psionic-Request-Tier` supervision) and `packages/agent/src/q/remoteQwen4Client.ts`. Zero shared files!

---

## Coordinator Checklist & Next Gate (`Stage 1B`)

- [ ] Launch **Lane S1A-L1** (`OO-01`), **Lane S1A-L2** (`OO-02`), and **Lane S1A-L3** (`OO-03`) in three separate chats by pasting their respective delegation briefs.
- [ ] Once Wave 1 **Lane 1** (`psionic#1238` / `v15_L11_24`) and **Lane 3** (`psionic#1230` `IE-05`) finish and merge to `psionic` `main`, immediately issue the **Stage 1B Delegation Pack** (`OO-04` pre-merged `v15` `#1216` root + CUDA `SGMV`, `OO-05` TPU `G1/G2` prefix pool + per-slot LoRAs + `/metrics`, and `OO-06` in-engine Tassadar `exec-vm-v1` `<exec_call>`).
