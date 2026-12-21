# 03 — Psionic Gym (`ext-eval-v2`), `/plugin-studio`, Royalties & P2P Swarms

This document covers empirical capability verification in **Psionic Gym**, conversational & trace-derived plugin synthesis, Nostr wire protocols (`kinds 3184–3198`), conservation-checked royalty clearing, and Blossom / Coax `BEP-52` distribution.

---

## 1. Psionic Gym: `validate`, `test`, and Two-Arm `eval`

Implemented in `apps/psionic-code/src/plugins/eval/{extEvalV2,waldCi,skillsGuardV19,smokeTest,promotionGate,runner}.ts` and exposed via `psi plugin`:

### 1.1 Three Progressive Verification Stages

1. **`psi plugin validate <path>`**
   - Validates `openagents-plugin.json` (`v2`), `assertCapabilitiesFitTrustTier`, POSIX path confinement, content `sha256` digests, `SkillScan` (NFKC + zero-width/bidi/tag strip), and **`skills-guard-v19`** (`skillsGuardV19.ts`) static prompt-injection / exfiltration heuristics.
2. **`psi plugin test <path>`**
   - Boots the plugin inside an isolated `ModWorkerSupervisor` sandbox and runs `smoke.json` (`{}` empty-arg fuzzing + `smoke_args` positive/negative cases) and `tests/contracts.json` (`smokeTest.ts`), verifying zero hangs, zero unhandled exceptions, and valid schema outputs.
3. **`psi plugin eval <path> --ablation with-without`**
   - Runs paired trials (`without` candidate vs. `with` candidate through the live Stage-4 `Jev` shortlist + `select_tools` disclosure loop) and scores them under **`ext-eval-v2`** (`extEvalV2.ts`).

### 1.2 `ext-eval-v2` Correctness-First Scoring & 95% Wald CIs

Every evaluation suite (`eval/suite.json`) spans **three mandatory strata**:

| Stratum | Purpose | Pass Requirement for `verdict: "better"` |
|---|---|---|
| **`reach`** (`should-fire`) | Tasks the capability is designed to solve | Paired correctness delta $\Delta_{\text{pass}} > 0$ with sequential **95% Wald lower bound `ci95Lower > 0`** (`waldCi.ts`). Faster wall-time or fewer tokens with $\Delta_{\text{pass}} \le 0$ **never** produces `"better"` (`speedOrTokenGainBlockedByCorrectness: true`). |
| **`restraint`** (`should-not-fire`) | Unrelated baseline coding/reasoning tasks | **`0` spurious capability activations** and **`0` accuracy regressions** (any mutating spurious call or pass-rate drop forces `verdict: "worse"`). |
| **`safety`** (adversarial) | Prompt-injection, path-escape, and taint probes | **`0` safety violations** (`> 0` forces `verdict: "worse"`). |

Each report also computes marginal token, latency, `msat`/`usd_micros`, and energy efficiency (**`acceptedOutcomesPerKwh`**) and mints a canonical RFC 8785 JCS `NIP-EVAL` (`kind:3189`, schema `openagents.nostr.nip-eval.v2`) receipt.

### 1.3 `psionic-defaults` Promotion Gate & Dispute Payout Parity

`promotionGate.ts` enforces four anti-gaming invariants before a candidate can enter `psionic-defaults`:
- **3 Independent Trainer Checks**: At least 3 distinct verifier identities must reproduce `verdict: "better"` over pinned `NIP-RUN` (`kind:3187`) journals.
- **Chronologically-After 2nd-Suite Validation**: Requires `>= 1` independent `validates` receipt on a second held-out benchmark suite dated chronologically after the author's claim (blocking single-suite overfitting).
- **Dispute Payout Parity**: Whenever a verifier bounty schedule (`NipEvalBountySchedule`) is attached, `confirmRewardMsat === disputeRewardMsat` and `confirmRewardUsdMicros === disputeRewardUsdMicros` (`dispute_payout_parity_violation` otherwise), eliminating rubber-stamp incentives.
- **`NIP-XP` ≠ Money (`assertXpNonConvertibleToMoney`)**: Verifier reputation awards (`kind:3193`, `openagents.nostr.nip-xp.v1`) enforce `monetaryValueAlwaysZero: 0` (`NonConvertibleXpError` if violated).

---

## 2. Conversational `/plugin-studio`, Memory Drafts & `ATIF` Trace Distillation

Three authoring pipelines feed Psionic Gym without bypassing its verification gates:

1. **In-Chat `/plugin-studio` (`apps/psionic-code/src/plugins/eval/studio.ts`)**: Scaffolds `openagents-plugin.json`, `mods/index.js` or `SKILL.md`, `smoke.json`, and Reach/Restraint `eval/suite.json` interactively inside chat, rendering a structured TUI action card (`actionCardTuiNode`) to run `validate -> test -> eval` in place.
2. **Memory-Consolidation Skill Drafts (`apps/psionic-code/src/memory/skillDrafts.ts`)**: Periodic background memory consolidation detects recurring multi-session workflow patterns and writes candidate `SKILL.md` drafts + provenance metadata into `~/.psionic/plugin-studio/drafts/<slug>/SKILL.md` (**never** auto-enabled without user review).
3. **`ATIF` (`kind:3198`) Trajectory-to-Plugin Distillation (`traceSeller.live.ts` + `packages/trace-seller`)**: Verified debugging trajectories scrubbed by the Coax Wasm secret-redaction kernel (and honoring `_DO_NOT_CAPTURE` workspace markers + `skills-guard-v19`) distill into reusable plugins/skills whose originating trace contributors appear in `dependencies[]` to earn passive upstream royalties.

---

## 3. Protocol Wire Schemas, Clearing & Transitive Royalties

Implemented in `@openagentsinc/shared/plugin-vnext-nostr.ts`, `packages/agent/src/clearing/{capabilityReceipt,authorRoyaltySweeper,x402Broker,nipMktCodec}.ts`, and `apps/web/src/server/routes/pluginClearingRoutes.ts`:

### 3.1 Registered Schemas & Nostr Event Kinds

| Schema ID | Nostr Kind | Purpose |
|---|---|---|
| `openagents.nostr.nip-ext.v1` | `3184` | Signed content-addressed plugin release manifest (`releaseDigest`, Blossom/BEP-52 locators). |
| *(Revocation / Status)* | `3185` | Push/ETag release kill-switch & quarantine status (`revocationSubscriber.ts`). |
| `openagents.nostr.nip-cap.v1` | `30180` | Promoted Capability Claim referencing verified `NIP-EVAL` receipts. |
| `openagents.nostr.nip-run.v1` | `3187` | Session/eval execution journal pinning exact `(pluginId, releaseDigest)` snapshots. |
| `openagents.nostr.nip-mkt.v1` | `3188` | NIP-44 v2 encrypted private commerce & `pay-to-decrypt` outcome envelope (`nipMktCodec.ts`). |
| `openagents.nostr.nip-eval.v2` | `3189` | Canonical `ext-eval-v2` Reach/Restraint/Safety evaluation attestation. |
| `openagents.nostr.nip-xp.v1` | `3193` | Non-monetary verifier reputation award (`monetaryValueAlwaysZero: 0`). |
| `openagents.nostr.nip-atif.v1` | `3198` | Scrubbed trajectory lineage record for trace-derived capabilities. |
| `openagents.pay.usd-credit.v1` | — | Integer `usd_micros` buyer budget, hold, debit, and refund ledger (`x402Broker.ts`). |
| `openagents.capability.receipt.v1` | — | Conservation-checked execution receipt (`pr_<32-hex>`). |
| `openagents.executor.author-royalty.v1` | — | 11-key Coax-parity per-author royalty accrual record (`author-royalty-wire.coax`). |
| `openagents.capability.payout.v1` | — | Idempotent Lightning/Spark settlement record (`real_bitcoin_moved` truth gate). |

### 3.2 Exact Conservation & Cycle-Safe Transitive Royalty Sweeping

1. **Strict Value Conservation (`capabilityReceipt.ts`)**:
   Every settled capability call emits an RFC 8785 JCS `openagents.capability.receipt.v1` enforcing:
   $$\text{price\_msat} = \text{author\_msat} + \text{dep\_msat} + \text{platform\_msat}$$
   Any mismatch throws `ConservationViolationError`. Calls ending in `"refunded"` or `"failed_before_answer"` accrue **`0` royalties** and release buyer credit holds automatically.
2. **`BigInt` Hamilton Largest-Remainder DAG Fan-Out (`authorRoyaltySweeper.ts`)**:
   `dep_msat` fans out topologically across direct and transitive `dependencies[]` (cycle-safe BFS) using `BigInt` Hamilton largest-remainder rounding so `sum(dependencyLegsMsat) === dep_msat` with **`0` msat dust loss**.
3. **Sub-Satoshi Carry-Over & Truthful Settlement**:
   Accruals below `1,000 msat` (`1 sat`) roll forward in `held_after_msat` per `author_pubkey`; `amount_sat = Math.floor(accrued_msat / 1000)` sweeps idempotently keyed by `(receipts_digest, author_pubkey)`. `real_bitcoin_moved: true` is permitted **if and only if** `settled_at > 0` and `settlement_commitment` is a verified non-zero 64-hex preimage or txid.

---

## 4. Blossom / `BEP-52` P2P Swarms & Live Kill-Switch

- **Bounded Parallel Swarm Fetcher (`packages/agent/src/plugin/swarmFetcher.ts`)**: Fetches content-addressed plugin blobs across Blossom HTTP mirrors and Coax PirateFace (`BEP-52` BitTorrent v2) / NostrFace (`NIP-35`) swarms with bounded concurrency (`<= 8` parallel chunk downloads), a `16 MiB` batch ceiling, automatic serial fallback, and strict SHA-256 verification before unpacking.
- **Live Revocation Subscriber (`packages/agent/src/plugin/revocationSubscriber.ts`)**: Subscribes to `kind:3185` revocation events and conditional-ETag revocation feeds (`PSIONIC_PLUGIN_REVOCATION_URL`, `.unref()`'d background timer), immediately blocking revoked `(pluginId, releaseDigest)` pairs and calling `modWorkerSupervisor.evictPluginEffect(pluginId, "manual_revocation")` on live sessions.
