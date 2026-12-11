# Stage 1A · Lane 2 Delegation Brief — `OACI PQ2` (`0x0301`) Upgrade & `OACI PQ3` 3-Hop PQ-Sphinx Blind Swarm Dispatch (`OO-02` / `openagents#14659`)

You are **Lane S1A-L2** of the 3-lane **Stage 1A ("One Organism" Phase 1)** push. Your mission is to ship **`OO-02`** ([`OpenAgentsInc/openagents#14659`](https://github.com/OpenAgentsInc/openagents/issues/14659), under Master Epic [`openagents#14665`](https://github.com/OpenAgentsInc/openagents/issues/14665)):
1. Read `gh issue view 14659 -R OpenAgentsInc/openagents` in full (do **NOT** open a duplicate issue!).
2. Upgrade `packages/agent/src/q/oaciClient.ts` & `packages/shared/src/e2ee-v3-oaci.ts` from `OACI v1`-only (`0x0201`/`0x0202` + `P-256`) to full **`OACI PQ2`** parity with `psionic#1214` (`152bedc6`: orthogonal suite `0x0301` `X25519 + ML-KEM-1024 + HQC-256`, `OACI_FLAG_HASH_SENDER_SIG`, `OACI_FLAG_PACED_STREAM`, and PQ `blind_usage` receipt signatures `SLH-DSA`, `SHRINCS`, `P-256 + ML-DSA-87`).
3. Add standalone `apps/web/src/server/lib/oaciSwarmDispatch.ts` for server/gateway → `PLANE_3_PYLON_SWARM` OACI-sealed SSE streaming.
4. Wire **`OACI PQ3` (`psionic#1215`, `b2f6ae85`)** 3-hop PQ-Sphinx metadata-blind onion routing + Single-Use Reply Blocks (`SURB`) + decoy chaff cells over `/openagents/infer/1` in `apps/daemon/host-p2p.coax` forwarding to loopback `127.0.0.1` `/v1/oaci/chat/completions`.

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

Four sibling agents are running concurrently on this Mac and GCP project. Stay strictly inside your lane:

- **Git Worktree (NEVER edit `/Users/christopherdavid/work/openagents`):**
  ```bash
  git -C /Users/christopherdavid/work/openagents fetch origin main
  git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-s1a-lane2-oaci origin/main
  ```
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/openagents` ONLY):**
  - `packages/agent/src/q/oaciClient.ts`
  - `packages/agent/src/index.ts` *(ONLY if exporting new `OaciPq*` types/functions from `./q/oaciClient.ts`)*
  - `packages/agent/tests/oaci-pq2-pq3.test.ts` *(new test suite)*
  - `packages/shared/src/e2ee-v3-oaci.ts` and `packages/shared/src/e2ee-v3.ts`
  - `apps/web/src/server/lib/oaciSwarmDispatch.ts` and `apps/web/src/server/lib/oaciSwarmDispatch.test.ts` *(standalone new files!)*
  - `apps/daemon/host-p2p.coax` and `apps/daemon/tests/*p2p*`
- **FORBIDDEN Files & Repos:**
  - Do **NOT** edit `oaFleetRouter.ts`, `inferenceUpstreamDispatch.ts`, `MeshService.ts`, or `inferenceRoutes.ts` (owned by **Lane S1A-L1** — Lane 1 exposes an injectable `dispatchSwarmCandidate` callback that your `oaciSwarmDispatch.ts` matches!).
  - Do **NOT** edit `apps/daemon/host-infer.coax`, `apps/daemon/host.coax`, `remoteQwen4Client.ts`, `remoteExecutionWorld.ts`, `seams.ts`, `agentQProviderPlugin.ts`, or `apps/desktop/**` (owned by **Lane S1A-L3**).
  - Do **NOT** edit anything in `OpenAgentsInc/psionic` (read `/Users/christopherdavid/work/psionic` `origin/main` as canonical reference only!).
- **Local & Cloud Resource Caps:**
  - Dedicated loopback ports: **`19201–19210` ONLY** (TCP/UDP loopback relays & mock `/v1/oaci/*` Pylon endpoints).
  - Scratch/build dir: `/tmp/oa-s1a-lane2`.
  - CPU build cap: `COAX_JOBS_LOAD=4`, `-j4`. **Zero local Metal GPU or Cloud GPU/TPU usage** (Lane S1A-L3 owns local Metal Qwen4; test against deterministic Coax/Node `/v1/oaci/*` servers implementing the exact `psionic/lib/oaci*.coax` wire format).

---

## 2. Step-by-Step Mission

Inspect the exact shipped `psionic` wire contracts first (`git -C /Users/christopherdavid/work/psionic show 152bedc6` and `git -C /Users/christopherdavid/work/psionic show b2f6ae85`, plus `vendor/psionic/psionic/lib/{oaci,oaci-kem,oaci-sign,oaci-blind-route}.coax` or `/Users/christopherdavid/work/psionic/psionic/lib/oaci*.coax`), alongside `packages/agent/src/q/oaciClient.ts` and `apps/daemon/host-p2p.coax`.

### Step 1: Upgrade `oaciClient.ts` + `e2ee-v3-oaci.ts` to `OACI PQ2` (`#1214`)
1. Read `timeout 30 gh issue view 14659 -R OpenAgentsInc/openagents` to confirm all acceptance checkboxes.
2. Match `psionic/lib/oaci.coax`, `oaci-kem.coax`, and `oaci-sign.coax` (`152bedc6`) byte-for-byte in `packages/shared/src/e2ee-v3-oaci.ts` & `packages/agent/src/q/oaciClient.ts`:
   - Add `OACI_SUITE_ORTHOGONAL_XCP = 0x0301` (`X25519 + ML-KEM-1024 + HQC-256` + optional `HW_PSK` / `OOB_PSK` key derivation matching `oaci_derive_session_keys_ortho`), plus flags `OACI_FLAG_HASH_SENDER_SIG (0x0008)`, `OACI_FLAG_OOB_PSK (0x0010)`, and `OACI_FLAG_PACED_STREAM (0x0020)`.
   - Enforce `OaciCryptoPolicy` client-side pre-seal floor (`requireOrthogonalPq`, `bannedFamilyMask`, `requirePqReceipt`).
   - Support multi-algorithm `blind_usage` & `openagents.att.v2` signature verification matching `oaci-sign.coax`: `0x00` (`P-256`), `0x01` (`SLH-DSA`), `0x02` (`SHRINCS`), and `0x03` (`hybrid P-256 + ML-DSA-87`), failing closed on algorithm downgrade when `requirePqReceipt: true`.

### Step 2: Build Standalone `apps/web/src/server/lib/oaciSwarmDispatch.ts`
1. Create a clean, zero-global-state Effect/TypeScript dispatcher `dispatchOaciSwarmCompletion(...)` for `PLANE_3_PYLON_SWARM` Mode-S1 Pylons:
   - Fetches & caches (`TTL <= 60s`) the target Pylon's `/v1/oaci/keys` bundle, verifies `openagents.att.v2` (`AtLevel >= requestedMinTier`, `model_merkle_root`, `lora_sha256`), seals the OpenAI chat request via `sealOaciInferenceRequest`, streams `/v1/oaci/chat/completions`, unseals/unpads response chunks on the fly into standard OpenAI SSE frames (with `X-OA-Timing` metadata), zeroizes derived subkeys in `finally`, and verifies the terminal signed `blind_usage` receipt.
   - Never logs prompts, responses, or raw cache keys (`--zdr` safe).

### Step 3: Wire `OACI PQ3` 3-Hop PQ-Sphinx `/openagents/infer/1` Blind Swarm Bridge in `apps/daemon/host-p2p.coax` (`#1215`)
1. Load `@psionic/oaci-blind-route.coax` (already wired into `@psionic/peer/link-p2p.coax` in `psionic@b2f6ae85`!) inside `apps/daemon/host-p2p.coax`:
   - Add `openagents-host p2p infer-blind` / daemon listener handling `/openagents/infer/1` over BEP 29 uTP (`PpLiveLink`):
     - **Relay hop role:** Unwraps one PQ-Sphinx layer and forwards opaque cells to the next hop with zero client/destination correlation.
     - **Exit Pylon role:** Unwraps final PQ-Sphinx payload (`OACI` sealed request + anonymous `SURB`), forwards to loopback `127.0.0.1:<port>/v1/oaci/chat/completions`, paces outbound response chunks (`OACI_FLAG_PACED_STREAM`) interleaved with authenticated decoy chaff cells (`CELL_TYPE_DECOY = 0x02`) and terminal PQ receipt cell (`CELL_TYPE_RECEIPT = 0x03`) back over the `SURB`.
     - **Client ingress bridge:** Local loopback/IPC helper allowing `oaciClient.ts` (`@blind` mode) to send an `OACI`-sealed request through a 3-hop PQ-Sphinx path (`client -> relay_1 -> relay_2 -> exit_pylon`), discarding decoy cells (`0x02`) and verifying the `SURB`-delivered stream + `0x03` PQ receipt!

### Step 4: Real Multi-Process E2E Verification, Push & Clean Up
1. Run `pnpm check:packages && pnpm test:packages` (or targeted `packages/shared`, `packages/agent`, and `apps/web` typecheck + Vitest on `oaci-pq2-pq3.test.ts` and `oaciSwarmDispatch.test.ts`).
2. Build and run a **real 4-process loopback E2E test** on ports `19201–19210` (hard `timeout 90` + `trap` cleanup): `client → relay_1 → relay_2 → exit_pylon` (backed by a mock `/v1/oaci/*` responder speaking exact `oaci.coax` frames), verifying:
   - `0x0301` orthogonal sealing/unsealing + `0x02`/`0x03` PQ receipt verification pass;
   - Decoy cells (`0x02`) are emitted on wire and cleanly discarded at client;
   - `relay_1` never learns `exit_pylon`'s identity and `exit_pylon` never learns `client`'s endpoint ID;
   - Any 1-bit tamper on ciphertext, chunk sequence, or PQ receipt fails closed immediately.
3. `git fetch origin main && git rebase origin/main`, run `./vendor/coax/coax/web/tool.sh prepush --replay HEAD`, verify `git show --stat`, commit with `Co-Authored-By:` and `Agent: antigravity`, push to `origin/main`, close `OpenAgentsInc/openagents#14659` (`OO-02`) with full receipts (and check off `OO-02` in Master Epic `#14665`), and remove `/Users/christopherdavid/work/oa-s1a-lane2-oaci` + `/tmp/oa-s1a-lane2`.
