# Stage 1A · Lane 1 Delegation Brief — Unified 4-Plane `oa-fleet-router` v2 (`OO-01` / `openagents#14658`)

You are **Lane S1A-L1** of the 3-lane **Stage 1A ("One Organism" Phase 1)** push. Your mission is to ship **`OO-01`** ([`OpenAgentsInc/openagents#14658`](https://github.com/OpenAgentsInc/openagents/issues/14658), extending [`openagents#14647`](https://github.com/OpenAgentsInc/openagents/issues/14647) under Master Epic [`openagents#14665`](https://github.com/OpenAgentsInc/openagents/issues/14665)): upgrade `oa-fleet-router` and its `#authority` Coax policy from 3 centralized cloud tiers (`tee_gpu`, `tpu_us`, `tpu_asia`) to **all 4 native OpenAgents compute planes** (`PLANE_0_OWNED`, `PLANE_1_CLOUD_TEE`, `PLANE_2_CLOUD_TPU`, `PLANE_3_PYLON_SWARM` — strictly zero external third-party `Mesh-LLM` integration), wire `MeshService.ts` (`oa_live_...` keys, `minTier`, Pylon inventory, `SignedCacheAffinity` hints) into live routing, and wire `/api/v1/inference` & `/api/mesh/v1/chat/completions` onto the unified router.

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

Four sibling agents are running concurrently on this Mac and GCP project (Wave 1 Lane 1 & Lane 3 in `psionic`, plus Stage 1A Lane 2 & Lane 3 in `openagents`). Stay strictly inside your lane:

- **Git Worktree (NEVER edit `/Users/christopherdavid/work/openagents`):**
  ```bash
  git -C /Users/christopherdavid/work/openagents fetch origin main
  git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-s1a-lane1-router origin/main
  ```
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/openagents` ONLY):**
  - `runtime/gateway/fleet-router-policy.coax`
  - `apps/web/src/server/lib/oaFleetRouter.ts` and `apps/web/src/server/lib/oaFleetRouter.test.ts`
  - `apps/web/src/server/lib/inferenceUpstreamDispatch.ts`
  - `apps/web/src/server/MeshService.ts`
  - `apps/web/src/server/routes/inferenceRoutes.ts`
  - `apps/web/src/tests/InferenceRoute.test.ts` and `apps/web/src/tests/MeshRoutes.test.ts`
- **FORBIDDEN Files & Repos:**
  - Do **NOT** create or edit `apps/web/src/server/lib/oaciSwarmDispatch.ts`, `packages/agent/**`, `packages/shared/**`, or `apps/daemon/host-p2p.coax` (owned by **Lane S1A-L2**).
  - Do **NOT** edit `apps/daemon/host-infer.coax`, `runtime/agent/**`, or `apps/desktop/**` (owned by **Lane S1A-L3**).
  - Do **NOT** edit anything in `OpenAgentsInc/psionic` (owned by active Wave 1 Lanes 1 & 3).
  - Do **NOT** touch `apps/web/convex/` or `apps/web/confect/` (keep Convex schema untouched so zero Convex deploy drift occurs), and do **NOT** touch `apps/web/src/client/**` (v1 UI stays 100% USD credits only).
- **Local & Cloud Resource Caps:**
  - **FORBIDDEN Live Cloud Interference:** Do NOT restart, reconfigure, or load-test `oa-serve-us`, `oa-serve-asia` (Wave 1 Lane 1), `oa-conf-g4-lane3` (Wave 1 Lane 3), or `oa-conf-h100-us-1`. Use local mock HTTP/SSE servers on your assigned ports (plus read-only `GET /health` checks only if needed).
  - Dedicated loopback ports: **`19101–19110` ONLY**.
  - Scratch/build dir: `/tmp/oa-s1a-lane1`.
  - CPU build cap: `COAX_JOBS_LOAD=4`, `-j4`. **Zero local Metal GPU usage.**

---

## 2. Step-by-Step Mission

Read these canonical files in your worktree first:
- `docs/psionic/2026-12-11-one-organism-unified-roadmap.md` (`§2` & `OO-01`)
- `docs/psionic/2026-12-11-distributed-inference-training-mesh-tassadar-audit.md` (`Part V §5.1`)
- `runtime/gateway/fleet-router-policy.coax` and `runtime/local/pylon-route-policy.coax`
- `apps/web/src/server/lib/oaFleetRouter.ts`, `apps/web/src/server/lib/inferenceUpstreamDispatch.ts`, and `apps/web/src/server/MeshService.ts`
- `gh issue view 14658 -R OpenAgentsInc/openagents` and `gh issue view 14647 -R OpenAgentsInc/openagents`

### Step 1: Upgrade `#authority` `runtime/gateway/fleet-router-policy.coax` to All 4 Native Compute Planes
Extend `fleet-router-policy.coax` (keeping existing exports backwards-compatible or cleanly versioned, with `#test` + `#forall` + `0` surviving mutants) to govern all **4 native OpenAgents planes** (strictly zero external `Mesh-LLM` planes):
1. **`FR_PLANE_0_OWNED` (`0`):** Same-owner local / `@private` Tailscale or Ed25519 allowlist (`pylon-route-policy.coax` `@private` / `@incognito`). Admits all privacy tiers for that owner (`local`, `private`, `zdr` owner-only) up to the node's advertised `max_ctx_tokens`; fails closed (`404`/`403`) if `@private` is requested and no listed `PLANE_0_OWNED` node is healthy/capable.
2. **`FR_PLANE_1_CLOUD_TEE` (`1`):** Hardware-attested Confidential Cloud GPUs (`oa-conf-h100-*` `TDX+CC`, `oa-conf-g4-*` `SEV-SNP+CC`). Admits all tiers (`open`..`tee`/`--zdr`) up to `1,048,576` (`1M`) tokens; acts as wake absorber when TPUs are flipping.
3. **`FR_PLANE_2_CLOUD_TPU` (`2` US primary, `3` Asia spillover):** Dual-mode Cloud TPUs (`oa-serve-us` `v5litepod-8`, `oa-serve-asia` `v6e-8`). Admits `open` and standard `private` turns `<= FR_TPU_MAX_CTX` (`32,768`, configurable up to `65,536` for `OO-05`). **Hard Invariant:** NEVER admits `--zdr`, `confidential/psionic-qwen4`, `@private`, or `@tier:{hardened-os,measured-bare-metal,tee-gpu,tee}`.
4. **`FR_PLANE_3_PYLON_SWARM` (`4`):** Verified OpenAgents Pylon Swarm (`NIP-PYLON` peers).
   - **Zero Downgrade Law:** A Pylon with verified `openagents.att.v2` `AtLevel` (`1=open`, `2=hardened-os`, `3=measured-bare-metal`, `4=tee-gpu`) admits a request **if and only if** `peer_at_level >= req_min_at_level`, `!req_is_private`, `estimated_ctx <= peer_max_ctx`, `peer_strikes == 0`, and (for `--zdr` on `PLANE_3`) `peer_at_level >= 4 && peer_zdr_capable`.
   - **Interactive `P0` Latency Guardrail:** Interactive `P0` turns overflow from `PLANE_2_CLOUD_TPU` (when US + Asia load `>= 80%` or unhealthy) onto `PLANE_3_PYLON_SWARM` **only** to `Mode S1` (`remote_whole_request`) Pylons with `pylon_xp_level >= 2`, `0` strikes, matching `model_merkle_root`, and `estimated_ttft_ms <= 600`. `Mode S2` (`dense_split` / `sparse_expert`) and `Mode S3` (`mesh-moa`) admit only when explicitly requested or for `P1`/`P2` async/subagent priorities.

Run:
```bash
./vendor/coax/coax/build.sh
./vendor/coax/coax/bin/coax test runtime/gateway/fleet-router-policy.coax --library
./vendor/coax/coax/bin/coax mutate runtime/gateway/fleet-router-policy.coax --changed origin/main
```
Ensure **`0` surviving mutants** (mark any mathematically unreachable tautology `// mutant: equivalent — <reason>` only if truly equivalent).

### Step 2: Upgrade `oaFleetRouter.ts`, `MeshService.ts` & `inferenceRoutes.ts`
1. Mirror every `#authority` 4-plane rule in `apps/web/src/server/lib/oaFleetRouter.ts`:
   - Parse model selector suffixes (`@private`, `@incognito`, `@tier:open`, `@tier:hardened-os`, `@tier:measured-bare-metal`, `@tier:tee`, `@tier:tee-gpu`) matching `runtime/local/pylon-route-policy.coax`.
   - Accept dynamic `PLANE_0_OWNED` (`DesktopHostHub` connected hosts advertising inference capability) and `PLANE_3_PYLON_SWARM` candidates (`MeshService` registered/healthy Pylons with `atLevel`, `pylonXpLevel`, `strikes`, `maxCtxTokens`, `productMask`, `modelMerkleRoot`, `warmLoras`, and `SignedCacheAffinity` prefix hashes).
   - Score candidates across Planes `0..3` with Rendezvous sticky prefix-hash affinity (`<= 250 ms` wait tolerance), LoRA warmth (`2,150 ms` cold penalty), and token-weighted load `(inflightPrefillTokens + 4 * activeDecodeSlots) / capacity`.
2. Seamlessly prepare `inferenceUpstreamDispatch.ts` for **Lane S1A-L2** (`oaciSwarmDispatch.ts`) without file collision:
   - Add an optional injectable `dispatchSwarmCandidate?: (candidate: SelectedFleetCandidate, reqInit: ...) => Promise<Response>` hook in `inferenceUpstreamDispatch.ts` (falling back to pooled HTTP/SSE upstream fetch with `X-OA-Timing` & `X-Psionic-Cache-Salt` when unset) so Lane 2's `oaciSwarmDispatch` plugs in with a 2-line wire-up later.
3. Wire `MeshService.ts` (`oa_live_...` API key `minTier` enforcement + live Pylon topology snapshot) and `inferenceRoutes.ts` so both `/api/v1/inference` and `/api/mesh/*` chat completions route through the 4-plane `oa-fleet-router` v2 (strictly preserving USD-only fields in all HTTP/API responses).

### Step 3: Comprehensive Multi-Plane E2E Verification (`19101–19110`)
1. Write deterministic Vitest + real loopback HTTP/SSE multi-upstream tests on ports `19101–19110` (with hard timeouts and `afterEach` server cleanup) proving:
   - `--zdr` and `@tier:tee` **never** route to `PLANE_2_CLOUD_TPU` or `AtLevel < 4` `PLANE_3` Pylons (`0` leaks across exhaustive matrix), routing only to `PLANE_1_CLOUD_TEE` or `AtLevel == 4` Pylons (or `@private` `PLANE_0_OWNED`).
   - `@private` routes strictly to matching `PLANE_0_OWNED` hosts and fails closed (`404`/`403`) when offline—never spilling to Cloud TPU/GPU or public Pylons.
   - `@tier:measured-bare-metal` routes directly to `AtLevel >= 3` `PLANE_3_PYLON_SWARM` Pylons, rejecting `AtLevel 1..2` peers.
   - Standard `<= 32K` `P0` traffic routes `oa-serve-us` → `< 35s` `oa-serve-asia` spillover → `NIP-XP Level >= 2` `Mode S1` Pylon overflow (while rejecting `Level < 2` or `Mode S2` high-RTT peers for `P0`), preserving `>= 95%` sticky prefix-cache affinity and emitting `X-OA-Timing` (`plane=0..3,backend=...`).
2. Run `pnpm --dir apps/web typecheck` and targeted Vitest suites (`oaFleetRouter.test.ts`, `InferenceRoute.test.ts`, `MeshRoutes.test.ts`).

### Step 4: Rebase, Push, Update Issue & Clean Up
1. `git fetch origin main && git rebase origin/main` inside `/Users/christopherdavid/work/oa-s1a-lane1-router`.
2. Re-verify `prepush --replay HEAD` (`./vendor/coax/coax/web/tool.sh prepush --replay HEAD`), inspect `git show --stat`, commit with `Co-Authored-By:` and `Agent: antigravity`, and push directly to `origin/main` (`git push origin HEAD:main`).
3. Post full verification & mutation receipts on `OpenAgentsInc/openagents#14658` and **close `#14658`** (check off `OO-01` in Master Epic `#14665`, and post a brief cross-reference comment on `#14647` leaving `#14647` open until Wave 1 Lane 1 releases the TPUs for the live `1.6x` surge benchmark).
4. Remove `/Users/christopherdavid/work/oa-s1a-lane1-router` and `/tmp/oa-s1a-lane1`.
