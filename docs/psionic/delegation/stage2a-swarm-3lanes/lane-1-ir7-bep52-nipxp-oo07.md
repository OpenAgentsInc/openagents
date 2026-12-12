# Stage 2A · Lane 1 Delegation Brief — Live `IR7` + BEP 52 Row Openings + Blind Canaries + `NIP-XP` Loop & `OACI` Dispatch Wire-Up (`OO-07` / `openagents#14661`)

You are **Lane R1-L1 (`S2A-L1`)** of the 5-lane **Wave R1 / Stage 2A ("One Organism" Swarm Integrity & Reputation)** push, running alongside active Cloud TPU R12 (`convo 35ba13b3`) and sibling Wave R1 Lanes `R1-L2`..`R1-L5`. Your mission is to ship **`OO-07`** ([`OpenAgentsInc/openagents#14661`](https://github.com/OpenAgentsInc/openagents/issues/14661), under Master Epic [`openagents#14665`](https://github.com/OpenAgentsInc/openagents/issues/14665)):
1. Wire `OO-02`'s newly shipped `dispatchOaciSwarmCompletion` (`apps/web/src/server/lib/oaciSwarmDispatch.ts`, `7e8c72035a`) as the live default `dispatchSwarmCandidate` for `PLANE_3_PYLON_SWARM` (`candidate.plane === 3`) in `apps/web/src/server/lib/inferenceUpstreamDispatch.ts` (`L1120` & `L1155–1164` after `PI-06/07` `f6717878cb`, honoring both `/v1/chat/completions` and `/v1/completions` `endpointPath`).
2. Extend `#authority` `psionic/lib/mesh/pylon-audit.coax` (`#1199`) with zero-Hugging-Face-dependency **VRF-sampled BEP 52 (`#1216` `psionic-tensor-manifest-v1`) Merkle weight-row openings** (`psionic/lib/mesh/bep52-row-audit.coax`).
3. Implement **HMAC-keyed blind canary probes** + live **`PA_VERDICT_PASS` / `PA_VERDICT_STRIKE` → `NIP-XP` (`kind: 3193` awards & `kind: 3194` revocations)** in `SwarmXpRewardsService.ts`.

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

Four sibling agents (`W1-L1`, `W1-L3`, `S2A-L2`, `S2A-L3`) are running concurrently. Stay strictly inside your lane:

- **Git Worktrees (NEVER edit `/Users/christopherdavid/work/openagents` or `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-s2a-lane1-audit origin/main
  git -C /Users/christopherdavid/work/openagents fetch origin main
  git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-s2a-lane1-audit origin/main
  ```
- **Exclusive Allowed File Write Scope:**
  - **`OpenAgentsInc/psionic`:**
    - `psionic/lib/mesh/pylon-audit.coax` and new `psionic/lib/mesh/bep52-row-audit.coax` *(load `bep52-row-audit.coax` from `pylon-audit.coax` so `psionic/check.sh` automatically tests & mutates it — do **NOT** edit `psionic/check.sh`, which is owned by Lane S2A-L2, and do **NOT** edit book-sliced files like `opening.coax` or `witness.coax`!)*
  - **`OpenAgentsInc/openagents`:**
    - `apps/web/src/server/lib/inferenceUpstreamDispatch.ts` and `apps/web/src/server/lib/oaciSwarmDispatch.ts`
    - `apps/web/src/server/SwarmXpRewardsService.ts`, `apps/web/src/server/PylonXpRewardsHelper.ts`, and `apps/web/src/server/routes/swarmXpRoutes.ts`
    - `apps/web/src/tests/PylonXpRewards.test.ts` and new `apps/web/src/tests/PylonIr7AuditLoop.test.ts`
- **FORBIDDEN Files & Hardware:**
  - Do **NOT** edit `oaFleetRouter.ts` or `inferenceRoutes.ts` (owned by **Lane S2A-L2**).
  - Do **NOT** edit `CreditLedgerService.ts`, `MeshService.ts`, `runtime/pay/**`, or `apps/cli/pylon-settle.coax` (owned by **Lane S2A-L3**).
  - Do **NOT** edit `apps/web/convex/` or `apps/web/confect/` (existing `swarmXp` Convex tables already support verified awards & revocations; zero schema drift!).
  - Do **NOT** touch any `psionic/platform/qwen4-*`, `psionic/lib/tpu/*`, or `psionic/lib/qwen4/*` files, and do **NOT** use local Metal GPU or Cloud TPUs/GPUs (`0 GB` GPU).
  - Dedicated loopback ports: **`19401–19410` ONLY** · Scratch dir: `/tmp/oa-s2a-lane1` · CPU cap: `COAX_JOBS_LOAD=4`, `-j4`.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 14661 -R OpenAgentsInc/openagents`, `psionic/lib/mesh/pylon-audit.coax`, `psionic/lib/tensor-manifest.coax` (`a97a81a8`), `apps/web/src/server/lib/{inferenceUpstreamDispatch,oaciSwarmDispatch}.ts`, and `apps/web/src/server/{SwarmXpRewardsService,PylonXpRewardsHelper}.ts` first.

### Step 1: `#authority` BEP 52 VRF Weight-Row Opening Policy (`psionic/lib/mesh/bep52-row-audit.coax` + `pylon-audit.coax`)
1. Create `#authority` `psionic/lib/mesh/bep52-row-audit.coax` (loaded by `pylon-audit.coax`) implementing zero-HF-API commit-llm weight-row spot checks anchored to `psionic-tensor-manifest-v1` (`#1216`):
   - Deterministic post-commit VRF draw (`1-in-N`, default `1-in-10` turns) selecting `k_layers <= 4` × `k_positions <= 4` × `k_tokens <= 4` from `(turn_merkle_root, checker_vrf_seed)` — provider cannot predict drawn `(layer, pos, token)` before committing its response!
   - Verify BEP 52 `16 KiB` SHA-256 Merkle chunk inclusion proof against the pinned `model_merkle_root` (and optional `lora_sha256` delta row) before computing the reference dot-product (`binary64` compensated sum) and checking centered projection tolerance (`PA_VERDICT_PASS` vs. `PA_VERDICT_STRIKE`, fail-closed on forged Merkle proof, wrong tensor offset, or missing opening).
   - Add deterministic `Ch 234` `<exec_call>` span digest check helper (`pa_verify_exec_span_digest`) ready for `OO-06` (`psionic#1241`).
2. Write `#test` + `#forall` checks first; run `./coax/bin/coax test psionic/lib/mesh/pylon-audit.coax` and `./coax/bin/coax mutate psionic/lib/mesh/bep52-row-audit.coax --root-only` + `./coax/bin/coax mutate psionic/lib/mesh/pylon-audit.coax --changed origin/main` to **`0` surviving mutants**, and verify `./vendor/coax/coax/web/tool.sh check-books --check` passes in `psionic`.

### Step 2: Wire `oaciSwarmDispatch` Into `inferenceUpstreamDispatch.ts` (`PLANE_3_PYLON_SWARM` Seam)
1. In `apps/web/src/server/lib/inferenceUpstreamDispatch.ts` (`L1120` & `L1155–1164` post-`f6717878cb`), wire `dispatchOaciSwarmCompletion` from `./oaciSwarmDispatch.ts` as the default `PLANE_3_PYLON_SWARM` (`candidate.plane === 3`) dispatcher when `candidate.backend.oaciKeysUrl` / OACI mode is enabled (preserving caller-injected `dispatchSwarmCandidate` override for unit tests and passing `endpointPath` `/v1/chat/completions` | `/v1/completions` cleanly!).
2. Emit structured post-turn `SwarmAuditEnvelope` metadata (`requestId`, `pylonPubkey`, `atLevel`, `modelMerkleRoot`, `loraSha256`, `blindUsageReceipt`, `logitCommitSha256`) to an optional `onSwarmTurnCompleted` callback (zero prompt/completion text logged!).

### Step 3: Blind Canary Probes & `PA_VERDICT_PASS` / `STRIKE` → `NIP-XP` (`3193`/`3194`) Loop (`SwarmXpRewardsService.ts`)
1. Obey strict Effect v4 + `@effect/tsgo` + Oxlint rules (`0` `console.*`, `0` `Date.now()` — use `Clock`, `0` `*Unsafe`, `0` `new Promise`).
2. Add **HMAC-Keyed Blind Canary Adjudication** in `PylonXpRewardsHelper.ts` / `SwarmXpRewardsService.ts`:
   - Active canary epochs store only `HMAC-SHA256(epochSecret, canonicalPrompt)` digests; `contradicted` (`PA_VERDICT_STRIKE`) requires `>= 2` distinct independent checker operators; epoch retirement reveals `(epochSecret, prompts)` for public replay.
3. Wire verified `IR7` / BEP 52 row / canary verdicts into `SwarmXpRewardsService.ts`:
   - `PA_VERDICT_PASS` (+ valid `OACI` `blind_usage` or `kind: 30211` checker consensus) mints `NIP-XP` `kind: 3193` awards for `pylon-serve`, `pylon-split-stage`, and `pylon-check` multiplied by `RFC-002` `AtLevel` (`1.0×` `open`, `1.5×` `hardened-os`, `2.25×` `measured-bare-metal`, `3.0×` `tee` / `tee-gpu` / `tee-cloud`).
   - Confirmed `PA_VERDICT_STRIKE` emits `kind: 3194` XP revocation + records a 7-day strike cooldown so `oa-fleet-router` (`peer_strikes == 0`) immediately stops routing to the dishonest peer.

### Step 4: Real Multi-Node Loopback E2E (`19401–19410`), Push Both Repos & Clean Up
1. Push `psionic` commit first (`git -C /Users/christopherdavid/work/psionic-s2a-lane1-audit fetch origin main && git rebase origin/main && git push origin HEAD:main`).
2. Run a live 3-endpoint loopback E2E test in `apps/web/src/tests/PylonIr7AuditLoop.test.ts` on ports `19401–19410`:
   - Route a `PLANE_3` request through `inferenceUpstreamDispatch.ts` → `oaciSwarmDispatch.ts` → honest OACI Pylon + Checker → verify `PA_VERDICT_PASS` and `3193` `Pylon XP` (`2.25×` at `measured-bare-metal`) + `Checker XP`.
   - Route against a tampered-weight / forged-logprob Pylon → verify BEP 52 row / `IR7` audit catches the mismatch, emits `PA_VERDICT_STRIKE` + `3194` revocation, and increments `strikes` (`0` subsequent turns routed).
3. Run `pnpm --dir apps/web typecheck` + Vitest on touched suites, rebase `/Users/christopherdavid/work/oa-s2a-lane1-audit` onto `origin/main`, run `./vendor/coax/coax/web/tool.sh prepush --replay HEAD`, push to `origin/main`, close `OpenAgentsInc/openagents#14661` (checking off `OO-07` in `#14665`), and remove both temporary worktrees + `/tmp/oa-s2a-lane1`.
