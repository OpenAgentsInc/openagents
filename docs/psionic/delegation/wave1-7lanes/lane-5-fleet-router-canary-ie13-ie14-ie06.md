# Lane 5 Delegation Brief — Unified Fleet Router v0 (`IE-13`), Gateway Keep-Alive/Timing (`IE-06` Part 2) & Self-Healing GPU Fleet (`IE-14`)

> **STATUS: ALREADY ACTIVE in conversation `9f3aa259-9ba5-4e89-83b0-525e6194cc69`** (`../oa-lane5-fleet`). **Do NOT start a duplicate Lane 5 chat.** Only use the prompt below if restarting Lane 5 after `9f3aa259` ends.

---

You are **Lane 5** of a 7-agent parallel Wave 1 push. Your mission is to ship three tightly coupled gateway & fleet-infra deliverables in `OpenAgentsInc/openagents`:
1. **Gateway HTTP/2 Keep-Alive + `X-OA-Timing` half of `IE-06` (`OpenAgentsInc/openagents#14646`)** (Lane 2 owns the Psionic C `/metrics` server half).
2. **Thin v0 Unified `oa-fleet-router` (`IE-13`, `OpenAgentsInc/openagents#14647`)** routing `--zdr`/TEE/`> 32K` traffic to Confidential GPUs (with sticky KV-prefix affinity) and standard non-TEE `<= 32K` traffic to `oa-serve-us` (`\$1.64/1M` TPU) with `< 35s` `oa-serve-asia` spillover.
3. **Self-Healing Multi-Zone Confidential GPU Fleet (`IE-14`, `OpenAgentsInc/openagents#14648`)**: automated Day-5.5 Flex-Start renewal, regional GCS model/`.ptxb` mirrors (`< 45s` cold start), and 4-step Canary deploy automation.

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

Six sibling agents are running concurrently on this Mac and GCP project. Stay strictly inside your lane:

- **Git Worktree (NEVER edit main checkout `/Users/christopherdavid/work/openagents`):**
  - `openagents` worktree: `/Users/christopherdavid/work/oa-lane5-fleet` (`git -C /Users/christopherdavid/work/openagents fetch origin main && git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-lane5-fleet origin/main`)
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/openagents` ONLY):**
  - `apps/web/src/server/routes/inferenceRoutes.ts` and `apps/web/src/server/lib/**` (gateway pooling, `X-OA-Timing`, v0 fleet routing)
  - `runtime/gateway/**` (Coax `#authority` routing policy if applicable)
  - `scripts/gcp-confidential-gpu/**` (Day-5.5 Flex-Start renewal, regional GCS mirrors, 4-step Canary script)
  - `docs/googlecloud/**` (runbook updates for renewal/canary)
- **FORBIDDEN Files (owned by sibling lanes):**
  - Do NOT edit `packages/agent/**`, `apps/desktop/**`, or `apps/web/src/client/**` (Lane 4).
  - Do NOT edit `evals/**` or `scripts/bench/**` (Lane 6).
  - Do NOT edit `packages/voice/**` (Lane 7).
  - Do NOT edit anything in `OpenAgentsInc/psionic` (Lanes 1, 2, 3, 7).
  - **Convex rule:** Do NOT modify `apps/web/convex/` or `apps/web/confect/` unless strictly necessary; if untouched, zero Convex deploy risk.
- **Cloud & Local Resource Caps:**
  - **FORBIDDEN Live Cloud Nodes:** Do NOT restart, reconfigure, or load-test `oa-conf-h100-us-1` (Lane 2), `oa-serve-us` / `oa-serve-asia` (Lane 1), or `oa-conf-g4-lane3` (Lane 3). Read-only `GET /health` probes or local mock HTTP upstreams ONLY during development/testing!
  - If verifying `IE-14` GCS mirror staging, use GCS buckets (`gs://openagentsgemini-psionic-ergo-us/` or dedicated regional mirror buckets) and `--dry-run` / unit tests; if you spin up a canary test VM, name it `oa-conf-canary-lane5` and DELETE it immediately on exit.
  - Local Mac build/scratch dir: `/tmp/oa-lane5-build`.
  - Loopback test ports: `18501–18510` ONLY.
  - CPU cap: `COAX_JOBS_LOAD=4`, `-j4`. Zero local GPU usage.

---

## 2. Step-by-Step Mission

Read `gh issue view 14646`, `14647`, and `14648` in `OpenAgentsInc/openagents` in full first.

### Step 1: Gateway Keep-Alive Audit & `X-OA-Timing` (`IE-06` Part 2, `apps/web/src/server/routes/inferenceRoutes.ts`)
1. Audit upstream `fetch` / HTTP agent pooling from `apps/web/src/server/routes/inferenceRoutes.ts` to Confidential Cloud (`OA_CONFIDENTIAL_QWEN4_URL`) and Cloud TPU upstreams (`OA_TPU_US_URL`, `OA_TPU_ASIA_URL`):
   - Enforce persistent HTTP/1.1 keep-alive / HTTP/2 pooling (`undici` `Agent` with `keepAliveTimeout`, `connections`, zero cold TLS handshake per turn).
   - Emit `X-OA-Timing: gateway=<ms>,upstream_connect=<ms>,ttft=<ms>,itl_p50=<ms>,itl_p99=<ms>,backend=<id>` response headers/structured logs (strictly zero prompt content for `--zdr`).
   - Forward `X-Psionic-Cache-Salt` cleanly (derived from authenticated user/session ID, never spoofable cross-tenant).
2. Add Vitest unit + loopback mock-upstream tests on ports `18501–18505` proving connection reuse (`1` TCP socket across `10` sequential requests) and accurate `X-OA-Timing` emission.

### Step 2: Unified `oa-fleet-router` v0 (`IE-13`, `openagents#14647`)
1. Implement deterministic `#authority` / TypeScript routing table (cleanly testable in Vitest and/or `runtime/gateway/*.coax` with `0` surviving mutants):
   - **Hard Privacy & Context Rule:** Any `--zdr` / Confidential Cloud model request (`confidential/psionic-qwen4`) OR prompt `> 32,768` tokens routes **strictly** to Confidential GPU nodes (`oa-conf-h100-*`, `oa-conf-g4-*`) — NEVER leaks to non-TEE Cloud TPU.
   - **Standard Non-TEE Traffic (`<= 32K`):** Routes to `oa-serve-us` (`v5litepod-8`, `\$1.64/1M`) with automatic spillover to `oa-serve-asia` (`v6e-8`, `< 35s` mode flip) when `active_slots / max_slots >= 0.85` or `queue_depth > threshold`.
   - **Sticky Prefix-Hash Affinity:** Hash `(salt_id, prefix_block_0..3)` via consistent hashing so multi-turn conversations stay glued to the same warm `G1` VRAM node (critical because `IE-01` measured H100 CC `G1` restore at `1.9 ms` vs. `G2` at `82.7 ms`!).
   - **Token-Weighted Queue Backpressure:** Score candidate backends by `(inflight_prefill_tokens + 4 * active_decode_slots) / capacity`, failing over cleanly on `503 engine_busy` or health-check failure.
2. Verify with comprehensive Vitest multi-upstream mock simulation (ports `18506–18510`): prove `0` TEE leaks to TPU, `>= 95%` sticky session affinity across 50 multi-turn chats, and clean spillover + failover when a backend returns `503` or drops.

### Step 3: Self-Healing Multi-Zone Confidential GPU Fleet (`IE-14`, `openagents#14648`)
1. Add `scripts/gcp-confidential-gpu/renew.sh` (Day-5.5 automated zero-downtime Flex-Start renewal: provisions `name-next`, runs `verify.sh`, validates `/health` + TEE quote + 1 smoke turn, swaps gateway target / prints cutover command, and drains/deletes old node).
2. Add `scripts/gcp-confidential-gpu/sync-gcs-mirrors.sh` (regional GCS mirrors for Qwen4 GGUF shards, MTP, LoRA, and prebuilt `sm_90`/`sm_120` `.ptxb` bundles so `bootstrap.sh` pulls from regional GCS at `> 2 GB/s` for `< 45s` cold start instead of slow HuggingFace pulls).
3. Add `scripts/gcp-confidential-gpu/canary-deploy.sh` (4-step Canary: `5% → 25% → 50% → 100%` with automatic rollback on `HTTP 5xx > 1%`, `P99 ITL > 50 ms`, or `/health` failure).
4. Validate `bash -n` and `--dry-run` on all scripts + test unit logic cleanly.

### Step 4: Verify, Push & Clean Up
- Run `pnpm --dir apps/web verify` (or targeted `typecheck` + Vitest on touched server routes) and `coax test`/`mutate` on any touched `runtime/gateway/*.coax`.
- Rebase `/Users/christopherdavid/work/oa-lane5-fleet` onto `origin/main`, verify `git show --stat`, commit with `Co-Authored-By:` and `Agent: antigravity`, push directly to `OpenAgentsInc/openagents` `origin/main`.
- Update `openagents#14646` (`IE-06` — close if Lane 2 has already shipped `/metrics`, otherwise note gateway half shipped!), `#14647` (`IE-13`), and `#14648` (`IE-14`) with exact verification receipts (and check off completed items in `#14651`, `#14654`, `#14655`).
- Remove `/Users/christopherdavid/work/oa-lane5-fleet` and `/tmp/oa-lane5-build`.
