# Stage 1A · Lane 3 Delegation Brief — Multi-Mesh Shared Pylon (`host-infer.coax`), `< 5 ms` Owner Preemption & Live `QSplit` E2E (`OO-03` / `openagents#14660`)

You are **Lane S1A-L3** of the 3-lane **Stage 1A ("One Organism" Phase 1)** push. Your mission is to ship **`OO-03`** ([`OpenAgentsInc/openagents#14660`](https://github.com/OpenAgentsInc/openagents/issues/14660), under Master Epic [`openagents#14665`](https://github.com/OpenAgentsInc/openagents/issues/14665)):
1. Read `gh issue view 14660 -R OpenAgentsInc/openagents` in full (do **NOT** open a duplicate issue!).
2. Upgrade `apps/daemon/host-infer.coax` (`#14390`) from single-scope same-owner Tailscale serving to **single-model multi-mesh shared serving**: one resident loopback `psionic-qwen4-serve` instance simultaneously serves `LOCAL` (this computer), `TRUSTED` (`@private` Tailscale `HA_INFER` / team allowlist), and `MESH` (public `Earn Mode` `Mode S1: remote_whole_request` `/v1/oaci/*`), enforcing `psionic#1213`'s `LOCAL > TRUSTED > MESH` KV reservation, `IE-02`'s (`2254454cf9`) `68 MiB` `QW4PMMAP` `Snapshot A` boot prewarm, and `IE-04`'s (`psionic@be1b7d06`) **`< 5 ms` mid-step `MESH` preemption** the instant the human owner submits a `LOCAL`/`TRUSTED` turn.
3. Complete end-to-end **`QSplitSessionBinding` (`QLlmRoute ⊥ QExecutionWorld`)** wiring and live Metal 4 qualification across `seams.ts`, `agentQProviderPlugin.ts`, `remoteQwen4Client.ts`, `remoteExecutionWorld.ts`, and `desktopHostSwarmSync.ts`.

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

Four sibling agents are running concurrently on this Mac and GCP project. Stay strictly inside your lane:

- **Git Worktree (NEVER edit `/Users/christopherdavid/work/openagents`):**
  ```bash
  git -C /Users/christopherdavid/work/openagents fetch origin main
  git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-s1a-lane3-pylon origin/main
  ```
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/openagents` ONLY):**
  - `apps/daemon/host-infer.coax`, `apps/daemon/host.coax`, and `apps/daemon/tests/*infer*`
  - `runtime/agent/q_split_routing.coax`
  - `packages/agent/src/q/remoteQwen4Client.ts`, `packages/agent/src/q/remoteExecutionWorld.ts`, `packages/agent/src/q/seams.ts`, and `packages/agent/tests/*qsplit*`
  - `packages/agent/src/agentQProviderPlugin.ts`
  - `apps/desktop/src/main/psionic/desktopHostSwarmSync.ts` and `apps/desktop/src/main/psionic/qwen4-server-args.ts`
- **FORBIDDEN Files & Repos:**
  - Do **NOT** edit `runtime/gateway/**`, `apps/web/src/server/**`, or `apps/web/src/client/**` (owned by **Lane S1A-L1** & **Lane S1A-L2**).
  - Do **NOT** edit `packages/agent/src/q/oaciClient.ts`, `packages/shared/src/e2ee-v3*.ts`, or `apps/daemon/host-p2p.coax` (owned by **Lane S1A-L2**).
  - Do **NOT** edit anything in `OpenAgentsInc/psionic` (Wave 1 Lanes 1 & 3 are active in `psionic`; use the already-installed/built `psionic-qwen4-serve` binary or build from `/Users/christopherdavid/work/psionic` `origin/main` into `/tmp/oa-s1a-lane3/bin` read-only!).
- **Exclusive Stage 1A Local Metal GPU Ownership & Port Budget:**
  - You are the **sole Stage 1A owner of local Metal `psionic-qwen4-serve` (`~22 GB` Unified Memory)** on this M5 Max.
  - Dedicated loopback ports: **`19301–19310` ONLY** (e.g., `psionic-qwen4-serve` on `19301`, `host-infer` test gateway on `19302` — **NEVER** bind `8091`, `8093`, `47110`, or `18101`). Always wrap live server tests in `timeout 180` + `trap 'kill ...' EXIT` so zero orphaned GPU processes remain!
  - Scratch/build dir: `/tmp/oa-s1a-lane3`.
  - CPU build cap: `COAX_JOBS_LOAD=4`, `-j4`. **Zero Cloud GPU/TPU usage.**

---

## 2. Step-by-Step Mission

Read these canonical files first:
- `docs/psionic/2026-12-11-one-organism-unified-roadmap.md` (`OO-03`)
- `docs/agent-q/SPLIT_INFERENCE_EXECUTION_SPEC.md` (`§2–§8`)
- `apps/daemon/host-infer.coax` and `runtime/agent/q_split_routing.coax`
- `packages/agent/src/q/{remoteQwen4Client,remoteExecutionWorld,seams}.ts` and `apps/desktop/src/main/psionic/{qwen4-server-args,desktopHostSwarmSync}.ts`
- Inspect `psionic@fc71ba49` (`#1213` Request Tiers CLI/header flags in `qwen4-serve.c`) and `psionic@be1b7d06` (`#1229` `IE-04` adaptive ITL + `< 5 ms` abort in `qwen4-serve.c`).

### Step 1: Upgrade `host-infer.coax` + `qwen4-server-args.ts` for Owner-First Multi-Mesh Serving
1. Read `timeout 30 gh issue view 14660 -R OpenAgentsInc/openagents` to confirm all acceptance checkboxes.
2. Wire `psionic#1213` (`fc71ba49`), `IE-02` (`2254454cf9`), and `IE-04` (`be1b7d06`) end-to-end through `qwen4-server-args.ts` and `apps/daemon/host-infer.coax`:
   - Pass `--local-kv-reserve-pct 35` (configurable in `HiConfig`, default `35%`) and `--prefix-snapshot-load` (`QW4PMMAP` `Snapshot A` from `~/.openagents/cache/psionic/prefix-*.bin` when present) whenever `host-infer.coax` or Desktop spawns `psionic-qwen4-serve`.
   - **Non-Spoofable Tier & Scope Stamping in `host-infer.coax`:** Strip any client-supplied tier/scope headers and stamp authoritative upstream headers onto loopback `127.0.0.1:<upstream_port>` requests:
     - Owner loopback turns → `X-Psionic-Request-Tier: local`, `X-Psionic-Membership-Scope: local-owner`
     - Same-owner Tailscale `HA_INFER` / `@private` allowlist turns → `X-Psionic-Request-Tier: trusted`, `X-Psionic-Membership-Scope: tailnet-<owner_hash>`
     - Public `Earn Mode` `Mode S1` (`remote_whole_request`, `/v1/oaci/*` ONLY — plain cleartext `/v1/chat/completions` refused for `mesh` peers!) → `X-Psionic-Request-Tier: mesh`, `X-Psionic-Membership-Scope: public-pylon-mesh`
   - **Owner-First `< 5 ms` Preemption & AC/Pause Guards:** When `LOCAL` or `TRUSTED` requests arrive while `MESH` streams are active (and free slots == 0 or `only_on_ac` / `paused` toggles fire), `host-infer.coax` immediately gates new `MESH` admissions (`503 pylon_owner_busy`) and aborts/yields lowest-priority `MESH` prefill/decode sockets so `psionic-qwen4-serve`'s `IE-04` `< 5 ms` poll frees GPU compute within 1 decode step while preserving the owner's `35%` `LOCAL` KV reserve!
3. Add `#test` / `#forall` checks on any new `#authority` admission/tier logic in `runtime/agent/q_split_routing.coax` (`0` surviving mutants via `coax mutate --changed origin/main`).

### Step 2: Complete `QSplitSessionBinding` (`Q-Remote-Brain` & `Q-Remote-Hands`) + Swarm Presence Sync
1. Audit and wire `QSplitSessionBinding` across `packages/agent/src/q/seams.ts`, `remoteQwen4Client.ts`, `remoteExecutionWorld.ts`, and `agentQProviderPlugin.ts`:
   - Ensure `Q-Remote-Brain` (remote `host-infer.coax` on `:19302` / `:47110` + local `world.local-host` repo tools) preserves `IE-02` 100% byte-identical `Snapshot A + B` prefixes, pushes secret-scrubbed (`secretScrubber.ts`) `<= 64 KiB` `/v1/workspace-context` snippets asynchronously after local `read`/`edit`/`write`, and triggers `< 20 ms` remote `/v1/infer/cancel` on mid-turn `steer`.
   - Ensure switching `execution` host emits the `<context_delta kind="execution_host_changed">` boundary and re-runs `StepZeroProbe` on the target host.
2. Update `desktopHostSwarmSync.ts` so `DesktopHostPresence` truthfully reports Mode-S1 Pylon readiness (`localKvReservePct`, `activeTierCounts`, `oaciReady`, `measuredTokPerSec`, `ctxTokens`).

### Step 3: Live Metal 4 Owner-Preemption & `QSplit` E2E Verification (`19301–19310`)
1. Run `pnpm check:packages && pnpm test:packages` (or targeted `packages/agent` & `apps/desktop` typecheck + Vitest) and `./vendor/coax/coax/bin/coax test` on `apps/daemon` / `runtime/agent/q_split_routing.coax`.
2. Run a **real live Metal 4 E2E test** (`timeout 180`, `psionic-qwen4-serve` on `127.0.0.1:19301` + `host-infer` gateway on `127.0.0.1:19302`, `trap` cleanup):
   - Launch `C = 4` concurrent background `MESH`-tier `/v1/oaci/chat/completions` streams (`max_tokens: 256`).
   - Mid-flight, fire a `Q-Remote-Brain` (`TRUSTED`/`LOCAL` tier) Agent Q turn through `host-infer:19302` that executes a real local `read` + `shell` tool call in a temp git repo.
   - Verify and record exact measured metrics: `LOCAL` KV evictions == `0`, `MESH` preemption/throttle latency, warm `LOCAL`/`TRUSTED` Turn-1 TTFT (`< 120 ms` with `QW4PMMAP`), Turn-2 tool-loop prefix cache hit `>= 95%`, and mid-stream `/v1/infer/cancel` abort `< 20 ms`.

### Step 4: Rebase, Push, Close `#14660` & Clean Up
1. Confirm `ps aux | grep 19301` shows **zero** lingering `psionic-qwen4-serve` processes.
2. `git fetch origin main && git rebase origin/main`, run `./vendor/coax/coax/web/tool.sh prepush --replay HEAD`, verify `git show --stat`, commit with `Co-Authored-By:` and `Agent: antigravity`, push directly to `origin/main`, close `OpenAgentsInc/openagents#14660` (`OO-03`) with measured Metal 4 + `QSplit` receipts (and check off `OO-03` in Master Epic `#14665`), and remove `/Users/christopherdavid/work/oa-s1a-lane3-pylon` + `/tmp/oa-s1a-lane3`.
