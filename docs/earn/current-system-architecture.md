# OpenAgents Earn System — Current System Architecture & Forensic Codebase Reference

- **Audit Baseline:** `OpenAgentsInc/openagents` `origin/main` @ `c5242965c5` (`2026-12-21`), `apps/psionic-code` @ `0.5.2-rc.1`, `vendor/coax` @ `27c56f6b01`, `vendor/psionic` @ `df9eb332b0`
- **Companion Docs:** [README.md](README.md) · [earn-mode-psionic-code-spec.md](earn-mode-psionic-code-spec.md) · [historical-audit.md](historical-audit.md)

---

## 1. Self-Custodial Wallet & Shared Entropy Foundation (`@openagentsinc/wallet`)

Every Bitcoin-settled earning flow in Psionic Code (`>= 0.5.0`) builds on a single local self-custodial wallet and identity root.

### 1.1 Package & File Map
- **Core Package (`packages/wallet/`):**
  - `src/sparkWallet.ts`: Effect v4 `SparkWalletService` wrapping `@breeztech/breez-sdk-spark@0.32.0` (`makeBreezSparkWalletLayer` + deterministic in-memory `makeSimulatedSparkWalletLayer`). `buildBitcoinOnlySparkConfig` strips non-Bitcoin token/stablecoin surfaces and uses `DEFAULT_BREEZ_SPARK_API_KEY`.
  - `src/custody.ts`: Effect v4 `SeedCustody` (`AES-256-GCM` `EncryptedSeedEnvelopeV1` at `~/.openagents/wallet/seed-v1.enc`, `0700` dir / `0600` file, wrapped by macOS Keychain `com.openagents.app.spark` / `seed-v1`, Linux `secret-tool`, or `0600` machine key). Scrubs BIP-39 mnemonics across `WalletCustodyError` messages (`#14938`).
  - `src/bip39Nip06.ts` & `src/bip39Words.ts`: Zero-dependency `node:crypto` BIP-39 (12/24-word) + BIP-32 + `NIP-06` (`m/44'/1237'/0'/0/0`) derivation + `scrubBip39MnemonicsInText`. One 12-word seed unlocks both the Breez Spark wallet and the agent's Nostr `npub`.
  - `src/policy.ts`: Persistent `WalletPolicyFile` (`schemaVersion: 1`) enforcing `DEFAULT_WALLET_SPEND_POLICY`:
    - `autoApproveMaxSats: 0` (every agent-initiated `wallet_send` requires interactive human approval unless explicitly raised by the user)
    - `maxSingleSendSats: 100_000`
    - `dailySpendLimitSats: 250_000` (rolling `86,400,000 ms` window; ambiguous `pending_unknown` timeouts still count against the cap until reconciled by `idempotencyUuid`)
    - `allowOnchainWithdraw: true`
  - `src/nodeSqliteCompat.ts`: Bridges Breez Spark's SQLite storage onto built-in `node:sqlite` / `bun:sqlite` with savepoint and `$param`/`:param` normalization (zero native C++ addon builds).
  - **Verification:** `packages/wallet/tests/{wallet.test.ts,wallet.tear.ts,wallet.dst.test.ts}`.
- **Psionic Code & UI Surfaces:**
  - Compile-time gate (`apps/psionic-code/package.json`, `scripts/build-npm.ts:276-286`, `scripts/verify-cloud-bundle.ts`): `#capabilities/wallet` resolves to `wallet.live.ts` strictly when `isPsionicVersionAtLeast05(version)` is `true` (`0.5.2-rc.1` today) and compiles to `wallet.disabled.ts` (`0` bytes) in `local-psionic` (`0.2`) and `<0.5.0` profiles.
  - CLI & TUI: `apps/psionic-code/src/modes/walletCli.ts` (`psi wallet status | receive | send | history | policy`), `src/tui/modals/walletModal.ts` + `walletQr.ts` (`/wallet` modal + clickable sats rail pill + Unicode QR codes), `src/wallet/{walletRuntime,walletTools}.ts` (daemon wallet proxy + policy-gated agent tools), and shared Darklit v2 components in `packages/ui/src/wallet/*`.

---

## 2. Trajectory / Data Earning: Trace Seller & Sovereign Agent #4 ("Dave")

Developers earn Bitcoin sats by licensing redacted `ATIF-v2.0` coding trajectories from local sessions (`Psionic Code`, `Claude Code`, `Codex`, `Cursor`, `Antigravity`). Two buyer rails share the exact same valuation, redaction, and `kind:31920` cryptographic agreement schemas in `@openagentsinc/shared/trace-broker.ts`.

### 2.1 End-to-End Architecture & Plugin Packaging
- **Seller Plugin (`apps/psionic-code/plugins/first-party/oa-trace-seller/` + `packages/trace-seller/`):**
  - Packaged as toggleable Zero-Core v2 plugin `psionic/oa-trace-seller` (`ZC-08`, `trustTier: "sandboxed-mod"`, `defaultEnabled: false`, gated behind `#capabilities/trace-seller` for `>= 0.5.0`).
  - Slash commands: `/dave`, `/sell-traces`, `/broker`, `/trace-seller` (`apps/psionic-code/src/traceSeller/daveSlashCommands.ts`).
  - Agent/MCP tools (`7` tools mounted only after explicit standing consent): `dave_discover`, `dave_negotiate`, `dave_sell`, `trace_seller_status`, `trace_seller_scan`, `trace_seller_estimate`, `trace_seller_sell` (+ `spark_wallet_*`).
- **Dual Fail-Closed Secret & PII Scrubbing:**
  1. **Local Pre-Upload Redaction:** Freestanding zero-import `#authority` Coax Wasm leaf kernel `runtime/local/kernels/secret-scrub.coax` (`0` surviving mutants, differential Tear MBT/PBT parity in `coaxLeafKernels.tear.ts` & `coax-leaf-kernels.pbt.test.ts`), paired with `runtime/local/session-history/redact-trajectory.coax` and `packages/trace-seller/src/preparer.ts` (scrubbing provider keys, checksummed 12/24-word BIP-39 mnemonics, emails, home paths, and honoring `_DO_NOT_CAPTURE`).
  2. **Client + Buyer Tripwire (`scanAtifForSecrets`):** Executed on both seller client before transmission and buyer (`Dave` Share 2 co-signer & `DataBrokerService`) before payout; any surviving secret aborts with `422`.
- **Deterministic Valuation Formula (`scoreTraceValuation` in `packages/shared/src/trace-broker.ts:655-716`):**
  - **Minimum Admission Floor:** Rejects trajectories with `stepCount < 4` or `toolCallCount < 2` (`too_short_minimum_4_steps_and_2_tool_calls`, `0 sats`).
  - **Component Scores (`[0..1]`):**
    - `outcomeScore`: `1.0` if `hasVerifiedPassAfterEdit` (`vitest`/`pytest`/`cargo test`/`pnpm test|check|verify`/`coax test|check|mutate` exit `0` after file edit), `0.45` if `editedFileCount > 0`, else `0.15`.
    - `recoveryScore`: `1.0` if `hasErrorRecoveryArc` (failed verification → subsequent edit → passing verification), `0.4` if `failedToolCallCount > 0 && editedFileCount > 0`, else `0`.
    - `complexityScore`: $\min\!\big(1,\; \ln(1 + \max(1, \text{uniqueTools}) \cdot \max(1, \text{editedFiles})) / 4\big)$.
    - `noveltyScore`: $\min(1,\; 0.35 \times |\text{noveltySignals}|)$ across `coax`, `effect-v4`, `gpu-kernels`, and `subagent-orchestration`.
  - **Base & Multipliers:**
    $$\text{clampedBase} = \text{clamp}_{[25,\,1000]}\!\big(25 + 180\cdot\text{outcome} + 220\cdot\text{recovery} + 100\cdot\text{complexity} + 75\cdot\text{novelty}\big)$$
    $$\text{payoutSats} = \max\!\big(10,\; \text{round}(\text{clampedBase} \times M_{\text{prov}} \times M_{\text{vis}})\big)$$
    where $M_{\text{prov}} = 1.0$ (`openagents_verified` cloud request IDs) or $0.5$ (`self_reported`), and $M_{\text{vis}} = 1.25$ (`public` `CC-BY-4.0` redistribution) or $1.0$ (`private` internal training/eval only), yielding **`13`–`1,250 sats` per accepted trace** (floor `10 sats`).
- **Cryptographic Sale Agreement (`kind: 31920`, `openagents.trace-sale-agreement.v1`):**
  - Binds `quoteId`, `termsVersion: "2026-12-v1"`, `termsSha256` (`docs/data/TRACE-PURCHASE-TERMS-v1.md`), `visibility`, `attribution` (`none | anonymous | npub`), `traces[]` (`stepsDigest`, `artifactSha256`, `payoutSats`), and `payout` (`rail: "spark_l2"` with `sparkAddress` or `rail: "spark_bolt11"` with `bolt11` + `paymentHash`) under the seller's BIP-340 Schnorr signature.

### 2.2 Buyer Rail A — Sovereign Agent #4 ("Dave", Live on Public Nostr + Mainnet Spark L2)
- **Implementation:** `packages/agent/src/sovereign/daveTraceBroker.ts` + `packages/trace-seller/src/daveNostrClient.ts`.
- **Discovery & Transport:** Discovered across operator-diverse `NIP-65` public relays (`wss://offchain.pub`, `wss://relay.primal.net`, `wss://bitcoiner.social`, `wss://nos.lol`, `wss://nostr.oxtr.dev`, `wss://relay.openagents.com`) via `NIP-SOV` (`38000`/`38004`), `NIP-89` (`31990`), `NIP-CAP` (`30180`), and `NIP-MKT` (`3192`/`30192`); negotiates inside encrypted `NIP-44 v2` (`kind: 3188`, `#t: oa:dave-trace-market:v1`) envelopes.
- **Prompt-Injection & Share-2 Co-Signer Isolation:**
  - `scanTraceNegotiationInjection` scans seller messages and `ATIF` previews for instruction overrides, key-exfiltration prompts, role spoofing, and payout-override strings; any hit sets `injectionDetected: true`, forces `appliedBonusBps = 0`, and quarantines LLM copy generation.
  - Dave's `google/gemini-4-carbon` conversational layer (routed strictly via `https://openagents.com/api/v1`) has **zero raw spending authority**. Dave's independent Share 2 `PolicyTreasurySigner` (`customSpendValidator`) re-verifies `verifyTraceSaleAgreement`, `parseAndValidateAtif`, `scanAtifForSecrets`, and `featuresMatchDescriptor` before co-signing the 2-of-3 FROST Spark L2 transfer (`0` fee).

### 2.3 Buyer Rail B — Hosted HTTP Data Broker (`/api/v1/data-broker/*`)
- **Implementation:** `apps/web/src/server/routes/dataBrokerRoutes.ts` & `apps/web/src/server/dataBroker/DataBrokerService.ts`.
- **Routes:** `POST /api/v1/data-broker/check-digests`, `/estimate`, `/sell`, `GET /api/v1/data-broker/purchases/:id`.
- **Current Gate Posture:** Intentionally returns `404` unless `OA_DATA_BROKER_V04_ENABLED=1` and rejects `X-Psionic-Code-Version < 0.5.0` (`403 psionic_v05_required`); live BOLT11 settlement requires `OA_DATA_BROKER_SPARK_PAYOUT_URL` (`BrokerSparkPayoutDriver`), persisting `202 payout_in_flight` on transport timeouts and reconciling via `normalizeSparkTransferId` before retry.

---

## 3. Plugin, Skill & Distilled-Trace Royalties (`PLG-05` & `PLG-06`)

Developers and upstream trace contributors earn per-call usage royalties when capabilities pass empirical **Psionic Gym** verification and clear through `NIP-X402` or `NIP-MKT v1`.

### 3.1 Psionic Gym (`PLG-05`) & Non-Monetary `NIP-XP`
- **Paths:** `apps/psionic-code/src/plugins/eval/{extEvalV2,waldCi,skillsGuardV19,smokeTest,promotionGate,runner,studio}.ts`.
- **Three-Stage Pipeline:** `psi plugin validate` (`openagents-plugin.json` v2 + `skills-guard-v19`) → `psi plugin test` (`ModWorkerSupervisor` `< 250ms` SAB watchdog + `smoke.json` + `tests/contracts.json`) → `psi plugin eval --ablation with-without` (`ext-eval-v2` Reach 95% Wald `ci95Lower > 0`, Restraint `0` spurious fires, Safety `0` violations → `NIP-EVAL` `kind:3189`).
- **Anti-Gaming Promotion Gates (`promotionGate.ts`):**
  1. `>= 3` independent trainer reproductions over pinned `NIP-RUN` (`kind:3187`) journals.
  2. `>= 1` independent `validates` receipt on a chronologically later disjoint 2nd suite (`eval/heldout-suite.json`).
  3. **Dispute Payout Parity:** `confirmRewardMsat === disputeRewardMsat` and `confirmRewardUsdMicros === disputeRewardUsdMicros` (`dispute_payout_parity_violation` otherwise).
  4. **Non-Convertible `NIP-XP` (`kind:3193`):** `assertXpNonConvertibleToMoney` enforces `monetaryValueAlwaysZero: 0`.

### 3.2 Dual-Rail Clearing, Conservation & Transitive Royalties (`PLG-06`)
- **Paths:** `packages/agent/src/clearing/{capabilityReceipt,authorRoyaltySweeper,x402Broker,nipMktCodec}.ts`, `apps/web/src/server/routes/pluginClearingRoutes.ts` (`/api/v1/plugins/clearing/{quote,x402/settle,x402/refund,receipts/:id,royalties/sweep,nip-mkt/envelope}`), `apps/web/src/mcp/GatewayClearingHelpers.ts`.
- **Exact Two-Branch Conservation (`capabilityReceipt.ts`):**
  - On `outcome === "served"`: `price_msat === author_msat + dep_msat + platform_msat`, `buyer_refund_msat === 0`, `debit_usd_micros === hold_usd_micros`.
  - On `outcome === "refunded" | "failed_before_answer"`: `author_msat === 0`, `dep_msat === 0`, `platform_msat === 0`, `buyer_refund_msat === price_msat`, `refund_usd_micros === hold_usd_micros` (buyer never pays for failed capability calls).
  - Buyer UI chrome stays strictly USD-only (`formatUsdMicrosExact`, e.g. `$0.006000`), backed by `CreditLedgerService` in cloud mode (`local_mode_spend_forbidden` in local-only mode).
- **Transitive Dependency & `ATIF` (`kind:3198`) Trace Contributor Fan-Out (`authorRoyaltySweeper.ts`):**
  - Cycle-safe topological BFS distributes `dep_msat` across direct and transitive `dependencies[]` (including `atif/*` source trajectories from which a plugin/skill was distilled) via **`BigInt` Hamilton largest-remainder rounding** (`0` msat dust loss; verified by Tear model test `packages/agent/src/clearing/__tests__/royaltyConservation.tear.ts`).
  - Sub-satoshi balances (`< 1,000 msat`) carry forward in `held_after_msat` per `author_pubkey`; whole satoshis sweep idempotently keyed by `(receipts_digest, author_pubkey)` with `real_bitcoin_moved: true` allowed **iff** `settled_at > 0` and `settlement_commitment` is a verified non-zero 64-hex preimage/txid.
- **Encrypted `NIP-MKT v1` & `NIP-DS v2` Pay-to-Decrypt (`nipMktCodec.ts`):**
  - `assertCommercialEventNotFrozenNip90` explicitly rejects deprecated public `NIP-90` (`5000–7000`) commercial events; `unlockPayToDecryptBundle` verifies the BOLT11 preimage against `paymentHash` to release symmetric decryption keys.

### 3.3 Shipped Paid v2 Reference Plugins (`apps/psionic-code/plugins/reference/`, `#14959`)

| Plugin ID | Mode | `priceUsdMicros` | `priceMsat` | `depShareBps` | `platformShareBps` | Upstream `dependencies[]` Royalty Recipients |
| :--- | :--- | ---: | ---: | ---: | ---: | :--- |
| `openagents/deep-research-x402` | `per-call` | `6,000` (`$0.006`) | `6,000` | `5,000` (50%) | `1,667` (16.67%) | `openagents/citation-graph-index` (`6667 bps`) + `atif/trace-distill-root` (`3333 bps`) |
| `openagents/postgres-k8s-ops` | `per-call` | `2,500` (`$0.0025`) | `2,500` | `0` | `1,000` (10%) | Direct author (`90%`) + platform (`10%`) |
| `openagents/linear-github-ops` | `per-call` | `2,000` (`$0.002`) | `2,000` | `0` | `1,000` (10%) | Direct author (`90%`) + platform (`10%`) |
| `openagents/browser-cdp` | `per-call` | `1,500` (`$0.0015`) | `1,500` | `0` | `1,000` (10%) | Direct author (`90%`) + platform (`10%`) |
| `openagents/citation-graph-index` | `per-call` | `1,000` (`$0.001`) | `1,000` | `5,000` (50%) | `1,000` (10%) | `atif/trace-citation-synthesis` (`5000 bps` trace contributor) |
| `openagents/omni-channel-bridge` | `per-call` | `1,000` (`$0.001`) | `1,000` | `0` | `1,000` (10%) | Direct author (`90%`) + platform (`10%`) |

---

## 4. Sovereign Agents & Multi-Agent Threshold Commerce (`psionic/oa-sovereign`)

- **Paths:** `packages/agent/src/sovereign/*`, `runtime/local/sovereign/{sovereign-core,sovereign-bounds}.coax` → `packages/agent/generated/sovereign-core.wasm`, `apps/psionic-code/plugins/first-party/oa-sovereign/` (`ZC-07`).
- **Custody & Safety Invariants:**
  - **2-of-3 FROSTR / Bifrost (`bifrostNode.ts`, `relayDkgAndReshare.ts`, `thresholdSparkVault.ts`):** Dealerless 3-party Pedersen DKG + key resharing over `MultiRelayPool`; single host compromise never exposes a full schnorr/Taproot/Spark key.
  - **Share 2 `PolicyTreasurySigner` (`policyTreasurySigner.ts`):** Enforces monotonic `state_version` anti-rollback fencing on `kind:38001` checkpoints (preventing partition-lag nonce reuse), deterministic transcript-bound FROST nonces, non-widening child `SpendPolicy` inheritance (`openagents.sovereign-lineage.v1`), and `nip_vault_public_egress_forbidden` (`0` `kind:38005` `NIP-VAULT` events ever published to public relays).
- **Earning & Spending Mechanics:**
  - **Peer Audit / Spec Bounties (`multiAgentTrio.ts`, `mainnetTrioCoordinator.ts`):** Sovereign agents pay and earn zero-fee mainnet Spark L2 bounties attested via `kind:3191` receipts and `kind:38004` treasury statements (verified across **Alice**, **Bob**, **Carol**, and **Dave** in `docs/sovereign-agents/log/001` & `002`).
  - **`X402ComputeBroker` (`x402ComputeBroker.ts`):** Metered `HTTP 402` + `NIP-98` (`kind:27235`) + 2-of-3 FROST Spark settlement for agent LLM turns (routing `google/gemini-4-carbon` strictly through `https://openagents.com/api/v1`).
  - **Legacy Inbound DVM Bridge (`nip90ComputeDvm.ts`):** Read-only inbound compatibility adapter for external `NIP-90` (`kind:5050`) callers (explicitly rejecting legacy `NIP-04` `?iv=` payloads).

---

## 5. BEP-52 Swarms, Model Mesh & Dual-Ledger USD Settlement

### 5.1 `openagents-swarm` (`BEP-52` + PirateFace + NostrFace `NIP-35`)
- **Paths:** `runtime/local/{torrent-swarm-agent,torrent-swarm-engine,torrent-co-scheduler,torrent-gguf-gate,torrent-index-mirror,torrent-telemetry-policy,pirateface*,nostrface-*}.coax`, `runtime/local/swarm-native.{c,h}`, `runtime/local/swarm-build.sh`, `packages/agent/src/sidecars/{swarmSeedManager,swarmOperations,piratefaceClient}.ts`, `packages/agent/src/plugin/swarmFetcher.ts`.
- **Live Role (`#14680` Protected):** Bundled in all 5 `psionic-code` npm platform tarballs and Electron Desktop (`localModelSeedSwarm = true` default). Seeds and fetches Merkle-verified model weights (`PQ4A v24_L11_24`, `DFlash2`, `Muse Glimmer 1.5`, `Mistral 5 Nano`, `Inkling 2 Mini`), datasets, and plugin bundles across PirateFace (`PACKING_SPEC v1` hybrid `BEP 47 + BEP 52`) and NostrFace (`NIP-35` `kind:2003` / `2005`), with automatic 0-peer / slow-swarm HTTP Range handoff and clean `.part` unlinking.

### 5.2 Model Mesh Control Plane & USD N-Leg Settlement (`apps/web/src/server/`)
- **Active Confect Tables (`apps/web/confect/tables/`):** `meshApiKeys.ts`, `meshSwarmPylons.ts`, `meshCacheAffinities.ts` (backed by `confect/shared/meshSettlementAndPylons.ts`).
- **Active HTTP Routes (`meshRoutes.ts`):**
  - `GET /api/mesh/overview` (public + authenticated account credit/host summary)
  - `GET /api/mesh/topology` (4-plane `oa-fleet-router`: Plane 0 Paired Devices, Plane 1 Confidential GPU TEE, Plane 2 Cloud TPU Fleet, Plane 3 Community Pylons + PirateFace categories)
  - `GET/POST/PATCH/DELETE /api/mesh/api-keys*` (`oa_live_...` bearer keys)
  - `GET /api/mesh/pirateface/{pyramid,search,by-sha256}` & `POST /api/mesh/pirateface/by-sha256`
  - `POST /api/mesh/swarm/control` (remote desktop torrent seed/pause/remove)
  - `POST /api/mesh/v1/pylons/announce`, `DELETE /api/mesh/v1/pylons/:id`, `POST /api/mesh/v1/pylons/cache-affinity`
- **Atomic USD N-Leg Settlement (`swarmDualLedgerSettlement.ts`):**
  - Schema `openagents.pay.usd-credit.v1`: splits `totalBuyerDebitMicros` across `1..8` `weightBytes`-weighted `worker` stages + `coordinator` (`500 bps` default) + `validator` (`500 bps` default) + `lora_author` (hard-capped at `<= 2,500 bps` / `25%`) + `platform` (`1,000 bps` default), assigning remainder dust deterministically to `stage_0`.
  - On `verdict === "strike"`, withholds worker, coordinator, LoRA author, and platform legs (`buyerRefundMicros`) while **still crediting the honest validator leg** that caught the bad output.
- **`vendor/psionic` `#authority` Peer Modules (`vendor/psionic/psionic/lib/peer/`):**
  - `executor-settlement.coax`, `author-royalty-wire.coax`, `executor-audit.coax`, `quarantine-opt.coax`, `train-verify.coax`, `training-window.coax`, `meshllm.coax`, `pay.coax`, `policy.coax`, `trust.coax` remain canonical in `OpenAgentsInc/psionic`.

---

## 6. v1.0 USD Credits, Starter Grants & Promo Ledgers

Implemented in `packages/shared/src/credits.ts` and `apps/web/src/server/CreditLedgerService.ts` (`1 USD = 1,000,000 usd_micros`):
- **GitHub Starter Grant (`github_starter_10`):** `$10.00` (`10_000_000 micros`), requires GitHub account age `>= 30 days`, 30-day expiry (`STARTER_MAX_CLAIMS = 50` cap).
- **Agent GitHub Onboarding (`agent_github_onboarding_5`):** `$5.00` (`5_000_000 micros`), 30-day expiry.
- **Launch v1 Starter (`launch_v1_starter_5`):** `$5.00` (`5_000_000 micros`) on Google/Apple/GitHub third-party link, 90-day expiry.
- **Model-Scoped Helium Promo Credits:** `$50.00` 3-day credits scoped to `google/gemini-helium` under a `$1,000/day` (`1_000_000_000 micros`) global daily network circuit breaker.
- **Team Billing Isolation:** Team requests bill `team:<teamId>`, strictly disjoint from personal `wos_*` / `acct_*` / `npub*` accounts.

---

## 7. Canonical Nostr Event Kinds & Wire Schemas on `origin/main`

| Kind / Wire ID | Schema / Tag | Role in Current Earn & Commerce Stack |
| :--- | :--- | :--- |
| `kind: 2003` / `2005` | `NIP-35` (`nostrface-nip35.coax`) | Content-addressed `btmh` model/dataset torrent announcements & swarm health. |
| `kind: 3184` / `3185` | `openagents.nostr.nip-ext.v1` | Signed v2 plugin release manifest & live push kill-switch (`PluginRevocationSubscriber`). |
| `kind: 3187` | `openagents.nostr.nip-run.v1` | Reproducible session/eval execution journal pinning `(pluginId, releaseDigest)`. |
| `kind: 3188` | `openagents.nostr.nip-mkt.v1` | `NIP-44 v2` encrypted private negotiation (`Dave` trace quotes, `NIP-DS v2` `pay-to-decrypt`). |
| `kind: 3189` | `openagents.nostr.nip-eval.v2` | Psionic Gym `ext-eval-v2` Reach/Restraint/Safety 95% Wald CI attestation. |
| `kind: 3191` | Settlement / Bounty Attestation | Mainnet Spark L2 bounty & seed-grant settlement attestation (`Log #001` / `Log #002`). |
| `kind: 3192` / `30192` | `NIP-MKT v1` Standing Offers | Public market standing buy/sell offer discovery (`Dave` trace standing order). |
| `kind: 3193` / `3194` | `openagents.nostr.nip-xp.v1` | Non-monetary reputation award (`monetaryValueAlwaysZero: 0`) & strike revocation. |
| `kind: 3198` / `3199` | `openagents.nostr.nip-atif.v1` | Owner-encrypted `ATIF-v2.0` archive export & trace-distilled plugin lineage. |
| `kind: 10002` | `NIP-65` (`MultiRelayPool`) | Operator-diverse outbox/inbox relay list for partition-tolerant FROSTR & discovery. |
| `kind: 27235` | `NIP-98` HTTP Auth | Cryptographic caller binding on `X402ComputeBroker` (`HTTP 402`) requests. |
| `kind: 30180` | `openagents.nostr.nip-cap.v1` | Promoted capability head referencing verified `NIP-EVAL` receipts. |
| `kind: 30200` / `31991` | `NIP-PYLON` / `pylon-wakeup-beacon-v1` | Plane 3 Pylon capability beacons (`meshSwarmPylons`) & signed demand-wakeup triggers. |
| `kind: 31920` | `openagents.trace-sale-agreement.v1` | Seller BIP-340 signed `ATIF-v2.0` license & `spark_l2` / `spark_bolt11` payout contract. |
| `kind: 31990` | `NIP-89` App Handler | Sovereign agent / service handler discovery across public relays. |
| `kind: 38000`–`38004` | `NIP-SOV` (`sovereign-lineage-v1`) | Sovereign agent profile (`38000`), monotonic state (`38001`), & treasury statement (`38004`). |
| `kind: 38005` | `openagents.wallet-backup.v1` | Encrypted `NIP-VAULT` seed backup — **hard-blocked from public relay egress**. |

---

## 8. Post-Refocus Residual Seams & Cleanup Inventory

To keep engineering ground truth 100% transparent, the following files contain **dormant or half-pruned Generation I Earn shims** left behind by the Dec 17 `#14815`–`#14816` refocus:

1. **Retired Web `/mesh` Earn UI & Unreachable Client Commands:**
   - `apps/web/src/client/pages/MeshPage.ts:294-305` marks `SettledEarnStatus`, `ClickedToggleEarning`, `ToggledEarnClass`, `SettledEarnPrefs`, and `ClickedClaimRewards` as `// --- Earn (retired in v1) ---` no-ops, and `MeshSlice.ts:93-120` maps `/earn` (`AppRoute.Earn`) and `/mesh/earn` to `tab = "network"`.
   - However, `MeshSlice.ts:329-410` still exports `FetchMeshEarnStatusCmd` (`GET /api/mesh/earn/status`), `UpdateMeshEarnPrefsCmd` (`POST /api/mesh/earn/preferences`), and `ClaimMeshSwarmXpCmd` (`POST /api/xp/swarm/claim`) — endpoints whose server routes were deleted in `#14816` — and `packages/ui/src/desktop-kit/meshWorkspaceSupplyTabs.ts:130` still retains `renderEarnView` for Storybook/component tests.
   - `apps/web/src/client/content/swarm.json:101, 140-143` still contains marketing copy referencing `"Owner-first Earn Mode"` and `"five classes"` (currently gated from public web traffic by `isSimpleDec14AllowedPath` in `apps/web/src/server/chatAuthGuard.ts`).
2. **One-Sided Desktop `earn.toml` & `mesh_earn_preferences` Sync:**
   - `apps/desktop/src/main/psionic/earnConfig.ts`, `runtimeFactory.ts:120-129`, and `desktopHostSwarmSync.ts:810-850` still read/write `~/.openagents/earn/earn.toml` (`0600`) and listen for `manifest.kind === "mesh_earn_preferences"` on `/api/desktop/hosts/:id/poll`.
   - Local `earn.toml` overrides still work if edited on disk, **but** the two upstream writers (`openagents earn` CLI in `apps/cli/earn.coax` and `MeshService.updateEarnPreferences` on Web) were extracted to `OpenAgentsInc/coax-runtime` (`#14815`) and pruned (`#14816`), so `mesh_earn_preferences` is never emitted in production today.
3. **Dual Trace-Broker Buyer Posture (Live Nostr Dave vs. Gated HTTP `/api/v1/data-broker/*`):**
   - Selling traces to **Dave (`psionic/oa-trace-seller` `/dave`)** over public Nostr relays + zero-fee Spark L2 is **live and mainnet-verified** (`Log #002`).
   - Selling traces to the centralized HTTP broker (`/api/v1/data-broker/*`) remains **off by default** unless server env `OA_DATA_BROKER_V04_ENABLED=1` and `OA_DATA_BROKER_SPARK_PAYOUT_URL` are explicitly configured.
