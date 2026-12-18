# Code & E2E Execution Audit: Implementations Across All Five Repository Eras

**Scope:** Forensic audit of actual source code, database migrations, Protobuf/JSON schemas, CLI commands, UI panes, and recorded E2E verification receipts across every codebase era from December 2025 through `origin/main` (`7b29cdc9ac`, `2026-12-18`).

---

## 1. Era 1 (Dec 2025 – Feb 2026): Early `crates/nostr` DVMs & `crates/marketplace`

### 1.1 Early `crates/nostr` NIP-90 Core, Bazaar Coding Jobs, RLM & Swarm Embeddings
- **NIP-90 Core & Client (`937b6c51cc`, `2025-12-10`):** `crates/nostr/core/src/nip90.rs` and `crates/nostr/client/src/dvm.rs` (`docs/logs/20251210/1500-nip90-implementation.md`) implemented `JobRequest` (`5000–5999`), `JobResult` (`6000–6999`), and `JobFeedback` (`7000`) with 35 unit/integration tests across standard text/summarization/translation/STT/image kinds (`5000`, `5001`, `5002`, `5050`, `5100`, `5250`).
- **Bazaar Agentic Coding DVMs (`2f79b307d6`, `ca98714560`, `3732ba598d`, `2025-12-31`):** Wired custom NIP-90 kinds **`5930` (`SandboxRun`)**, **`5931` (`RepoIndex`)**, **`5932` (`PatchGen`)**, and **`5933` (`CodeReview`)** into `crates/compute/src/services/dvm_service.rs` and `crates/web/client/src/nostr.rs`, routing jobs through `AgentRegistry` -> `ClaudeCodeBackend` (with `local | container | gvisor` isolation) and advertising them via `NIP-89` (`31990`).
- **RLM & Swarm Embeddings (`e71358a39e`, `074320b10b`, `2026-01-07`–`01-09`):** Added `5940 -> 6940` (`KIND_JOB_RLM_SUBQUERY` for `pylon rlm`) and `5103 -> 6103` (`oa.embeddings.v1` in `crates/protocol/src/jobs/embeddings.rs`, dispatched by `SwarmDispatcher::dispatch_embeddings` for `SemanticIndex::embed_swarm`).
- **CEP MVP-1 Credit Envelopes (`4a7023a406`, `2026-02-24`):** `apps/runtime/src/credit/` (`2,599` LOC + `0004_runtime_credit_envelopes.sql`) implemented signed `CreditScopeTypeV1::Nip90` outcome-scoped credit envelopes (`Offered -> Accepted -> Settled | Defaulted | Revoked` with `max_sats` and `fee_bps`).

### 1.2 Forensic Dissection of `crates/marketplace` at Peak (`b8de3c5181`, `2026-01-11`)
Before its deletion on `2026-01-12` (`d58fda3075`, *Prune autopilot MVP workspace*), `crates/marketplace/` contained **96 Rust files** spanning Skills, Agents, Compute, Coalitions, Data, Trajectories, Reputation, Sybil Defense, Disputes, and Payments:

- **Data Submodule Reality Check (`src/data/`):**
  - `src/data/discover.rs`, `src/data_consumer.rs`, `src/data_contribution.rs`, and `src/cli/data.rs` (`Browse`, `Search`, `Show`, `List`, `Purchase`, `Download`, `Publish`) defined rich models (`DatasetCategory`, `DataListingType::{Premium, Standard, Aggregated}`, `DataContributionType::{SessionTrace, WorkflowPattern, OutcomeSignal, Preference}`).
  - `tests/data_e2e.rs` proved discovery over a real local `nostr_relay::RelayServer` using **NIP-89 `kind:31990`** (`["handler", "data"]`, `["capability", "training-data"]`, `["price_sats", "50000"]`) alongside **NIP-94 `kind:1063`** `DatasetListing::from_file_metadata`.
  - **Stubs:** `src/data/publish.rs`, `src/data/purchase.rs`, and `src/data/serve.rs` were **literally 1-line stub comments** (`//! Publish module`, `//! Purchase module`, `//! Serve module`).
- **Trajectory Collection, Quality Formula & NIP-SA Publication (`src/trajectories/`):**
  - Collected developer logs from `TrajectorySource::{Codex, Cursor}` (`~/.codex/logs`, `~/.cursor/logs`, `docs/logs/`).
  - **`TrajectoryValidator` (`validate.rs`, `TRAJECTORY_QUALITY.md`):**
    $$\text{quality\_score} = 0.4 \cdot \text{completeness} + 0.3 \cdot \text{complexity} + 0.3 \cdot \text{reward\_signal}$$
    - `completeness`: initial git commit (`0.4`) + final git commit (`0.4`) + session end timestamp (`0.2`); `< 0.3` rejected (`"Missing git commit correlation"`).
    - `complexity`: token tiers (`>100`, `>500`, `>2000`) + tool-call tiers (`>3`, `>10`, `>20`); `< 0.2` rejected (`"Trajectory too simple"`).
    - `reward_signal`: CI/test verification (`cargo test`, `npm test`, `pytest` exit `0` -> `1.0`; failing tests -> `0.3`; none -> `0.0`).
  - **Rewards & Revenue Splits (`rewards.rs`, `core/revenue.rs`):** `100` sats base + `50` sats/quality point + `200` sats CI bonus + `10` sats/1k tokens + `5` sats/tool call; **`TrajectoryRevenueSplit` = `90%` contributor / `10%` platform** (vs. general marketplace split **`55%` creator / `25%` compute / `12%` platform / `8%` referrer**).
  - **Relay Carriage (`tests/trajectory_e2e.rs`):** Published `NIP-SA` `kind:39230` (`KIND_TRAJECTORY_SESSION`, migrated from `38xxx` in `ca0755cb1e` to avoid NIP-87 Ecash Mint `38000`) and `kind:39231` (`KIND_TRAJECTORY_EVENT`).
- **Redaction, Sybil, Disputes & Spark Regtest Payments:**
  - `redaction.rs` & `trajectories/{redact,anonymize}.rs`: `RedactionLevel::{Standard, Strict, Paranoid}` blocking unredacted `ApiKey`, `Password`, `PrivateKey`, `CreditCard`, `SocialSecurity`, plus `Email`, `PhoneNumber`, `IpAddress`, and `FilePath`.
  - `sybil.rs` & `disputes.rs`: Stake/SHA-256 PoW anti-abuse (`FraudDetected` 100% slash, `PolicyViolation` 75%, `DisputeLoss` 50%, `RepeatedFailures` 25%) and `RefundTrigger` workflows.
  - `PAYMENT_INTEGRATION.md` & `tests/real_payments_e2e.rs` (`d76b05aba0`, `6031fa189c`): Hold-invoice `PaymentManager` + opt-in `SparkWallet` regtest faucet E2E.

---

## 2. Era 2 (March – May 2026): Five-Markets Kernel, NIP-90 Ledgers & Relay-Only `NIP-DS` Data Market

### 2.1 Five-Markets Kernel & NIP-90 Payment Fact Ledgers (`2026-03-06` – `2026-03-14`)
- **Kernel Gap Audits (`2026-03-06*`, `2026-03-07*`):** Confirmed `crates/openagents-kernel-core` and `apps/nexus-control` exposed authenticated in-memory HTTP starter slices for all five markets (**Compute, Data, Labor, Liquidity, Risk**), plus `/v1/kernel/compute/synthetic*` (`ComputeSyntheticDataJob` bound to `verification_eval_run_id`), while only Compute had a desktop UI.
- **NIP-90 Payment Fact & Buyer Attempt Ledgers (`2ad57cf10b`..`47ce0f095a`):**
  - `apps/autopilot-desktop/src/state/nip90_payment_facts.rs` (`stream.nip90_payment_facts.v1`): Deduplicated multi-relay Nostr + Spark Lightning hops (`RequestPublished -> ResultObserved -> InvoiceObserved -> BuyerPaymentPending -> BuyerWalletSettled -> SellerSettlementObserved -> SellerWalletSettled | Failed`).
  - `nip90_buyer_payment_attempts.rs` + `panes/nip90_sent_payments.rs`: Buyer outbound payment ledger exposed in UI and `autopilotctl`.

### 2.2 The 6-Day Autopilot Data Market Architecture Evolution (`2026-03-17` – `2026-03-22`)
Across **43 commits** (`cdf3635d5d` through `1e3869f710`), `apps/autopilot-desktop` built and verified a complete conversational, CLI, headless, and desktop Data Market in four rapid architectural stages:

1. **Stage A — Kernel-Backed Conversational Seller MVP (`cdf3635d5d`..`3a43b950c0`, March 17–18):**
   - Added `Data Market` read pane (`panes/data_market.rs`), `Data Seller` Codex authoring pane (`panes/data_seller.rs`, pinned to `skills/autopilot-data-seller/SKILL.md`), `Data Buyer` pane (`panes/data_buyer.rs`), `proto/openagents/data/v1/data.proto`, 12 typed dynamic tools (`openagents.data_market.*`), and 18 `autopilotctl data-market` subcommands, enforcing a mandatory **Draft -> Exact Preview -> Explicit Confirm -> Publish** human/CLI gate.
2. **Stage B — NIP-90 Data Vending Profile + Spark Pay-Before-Delivery (`983d9dbd3e`..`9c1394157e`, March 17–19):**
   - Added `crates/nostr/core/src/nip90/data_vending.rs` (`openagents.data-vending.v1`, kinds `5960`/`6960`/`7000` + NIP-89 `31990`), deterministic `scripts/autopilot/data_market_package.py` (`38a290cd9e`), Codex rollout redaction packager `package_codex_conversations.sh` (`fe6f33719e`), no-window `autopilot_headless_data_market` (`7dd5a81173`), and fixed 6 live Spark payment watchdog/race bugs in `9c1394157e`.
3. **Stage C — `NIP-DS` (`openagents.ds-dvm.v1`) & Storefront/Chat Wrappers (`5587292826`..`7a1db3a88a`, March 21–22):**
   - Shipped `crates/nostr/nips/DS.md` and `crates/nostr/core/src/nip_ds.rs` (`30404` Listing, `30405` Draft, `30406` Offer, `30407` Access Contract), upgraded `5960`/`6960` to `openagents.ds-dvm.v1` (`091e32125e`), and added optional `NIP-99` (`30402`), `NIP-28` (`40`/`41`), and `NIP-15` (`30017`/`30018`) wrappers.
4. **Stage D — 100% Relay-Only Projection & Retirement of Central HTTP Routes (`43e6144101`..`1e3869f710`, March 22):**
   - Persisted `data-market-relay-replica.json` (`43e6144101`), synthesized buyer `consume-delivery` directly from `kind:6960` + `kind:30407` with NIP-44 `oa.data_market.encrypted_pointer.v1` decryption and SHA-256 verification (`60393f090a`), switched panes to `relay.ds_market.v1` (`e1481fc7ef`), and **deleted ~1,031 LOC of `/v1/kernel/data/*` routes from `nexus-control` (`1e3869f710`)**.

### 2.3 Audited Live E2E Verification Receipts (March 18–22, 2026)

| Audit Receipt (in Git History) | Relays & Money Rail | Dataset Sold | Verified Result & Recorded Limits |
| --- | --- | --- | --- |
| `2026-03-18-psionic-intro-data-market-sale-audit.md` (`072114df71`) | Local relay + Spark BOLT11 | `psionic-intro-v0.2` (6 files, `7,859 B`, `5 sats`) | Packaged, listed, discovered, requested (`5960`), and quoted real `5 sat` Spark BOLT11 invoice (stopped pre-settlement before `9c1394157e` fixes). |
| `2026-03-18-public-relay-data-market-publish-consume-audit.md` (`2b11ff5f9e`) | **Live `wss://relay.damus.io` + `wss://relay.primal.net`** | Packaged bundle (free transport proof) | Live `5960` (`38a334fe...`) + `31990` published to Damus & Primal -> live seller ingest -> `6960` (`ae75aa2c...`) -> byte-verified buyer consume. |
| `2026-03-18-data-market-paid-buyer-access-audit.md` (`9c1394157e`) | Local relay + **live Spark mainnet sats** | `Headless_Dummy_Dataset_Live6` (`conversation_bundle`) | **First real-Bitcoin E2E dataset sale (`live6`):** Buyer paid `7000` BOLT11 invoice (`019d0488-c8f6...`), seller watchdog auto-detected settlement, issued `6960` (`f93a429a...`), buyer verified SHA-256 bytes. |
| `2026-03-21-data-seller-one-sentence-prompt-paid-flow-audit.md` (`827f2e51ce`) | Local relay + Codex `seller-prompt` + **live Spark mainnet** | `UI Audit Example Dataset` (`5 sats`) | 1-sentence English prompt drove Codex seller thread (~74s) -> confirm gate -> real Spark payment (`019d0f2d...`) -> `6960` -> byte-identical consume. |
| `2026-03-21-ds-first-headless-data-market-paid-e2e-audit.md` (`d2c78d8b38`) | Local relay + `NIP-DS` + **live Spark mainnet** | DS-first packaged bundle | Full `30404` + `30406` + `5960` + Spark payment + `6960` E2E passed (noted Damus intermittent HTTP `503` on addressable publish). |
| `2026-03-22-relay-only-headless-data-market-paid-e2e-audit.md` (`0e4e077de6`) | **100% Relay-Only** (zero `nexus-control`) + **live Spark mainnet** | `30404` + `30406` + `30407` + `5960` + `6960` | **Zero-server paid E2E:** Buyer synthesized delivery from relay events alone and verified SHA-256 payload; automated Blossom blob hosting & cryptographic dispute escrow remained out of scope. |

*(Deprecation: `apps/autopilot-desktop` was archived on `2026-04-19` in `081a843f76` and removed in the `2026-06-09` Bun/Effect rebuild `f5919c7669`.)*

---

## 3. Era 3 (June – Oct 27, 2026): Effect/Workers Monorepo, Khala Trace Market & Pre-Nuke Rust NIPs

### 3.1 `@openagentsinc/nip90`, Scoped Cloudflare Market Relay, Pylon Loops & Open-Markets Surface
- **Shared Package & Relay (`ec5beb6779`, `06da343329`, `2026-06-10`):** Exposed `@openagentsinc/nip90` (wrapping `nostr-effect` `Nip90.js` + `NIP-DS` helpers) and deployed `apps/nostr-relay` (`NostrRelayDO` on Cloudflare SQLite admitting **only** `5000–5999`, `6000–6999`, `7000`, `30404`, `30406`, `31989`, `31990` with 64 KiB cap & 24 events/60s rate limit), verified by `apps/openagents.com/scripts/nip-ds.ts`.
- **Pylon NIP-90 Compute & `NIP-LBR` Labor (`68ce01dd9c`, `3cae2a2a7c`, `d5b7164d1d`, `db135e787a`):** Shipped `provider-nip90.ts` (`5050` Apple FM inference), `labor-market.ts` (`5934` ref-only Claude Agent SDK verified workspace jobs — settling 1-sat credit-ledger job `#4777` to turn `labor.nostr_negotiation_market.v1` `GREEN`), and `GET /api/public/nip90-market/receipts/{ref}` + `/api/public/pylon-stats`.
- **Six-Market Projection (`fffc641f37`, `2026-06-19`):** `GET /api/public/markets/open-markets` honestly graded `labor` & `verification` (`run.tassadar.executor.20260615`, `1,020` real Spark sats across 5 contributors) as `live_scoped`, `compute` & `data` as `shipped_not_broadly_live`, and `liquidity` & `risk` as `inert: true` skeletons (`settledTransactionCount: 0`).

### 3.2 Khala Authenticated Trace-Upload Data Market & Free-Tier Disclosure (`db7094b34d`, `2026-06-24`–`06-30`)
- **Endpoints & Dual Auth (`trace-store-routes.ts`):** `POST /api/traces`, `POST /api/traces/upload` (idempotent via `Idempotency-Key`), `GET /api/traces`, and `GET /api/traces/{uuid}` (`/trace/{uuid}`), accepting either agent `Bearer` tokens or browser sessions.
- **Fail-Closed Validation (`@openagentsinc/atif`):** Enforced `ATIF-v1.7` schema + **`atifTraceTripwire`**: any unredacted secret, API key, BIP-39 mnemonic, PII, local filesystem path, or raw upstream model ID triggered a **hard HTTP `422 TraceTripwireRejected` refusal before persistence** (never silently scrubbed server-side).
- **D1 + R2 Storage (`0229_agent_trace_data_market.sql`):** Stored structured ATIF in D1 `agent_traces` and multimodal blobs in R2, enforcing `training_consent DEFAULT 0`, `UNIQUE (owner_user_id, content_digest)` (`409 trace_duplicate`), and `120` uploads/hour (`429 trace_rate_limited`).
- **Payout Reality & Retirement:** `TRACE_DATA_MARKET_REWARD_ENABLED` defaulted `OFF`, `reward_amount_sats` remained `NULL` (`status: 'tbd'`), the RL-7 trace-plugin precedent table (`khala_code_trace_plugin_revenue_share_precedents`) held `0` rows, and `pylon.data_trace_revenue.v1` **never cleared `settled_trace_sale_missing`** before retirement on `2026-07-08` (`97b600f4d7`) and deletion on `2026-08-28` (`d613b8ea22`).

### 3.3 Immortal `/demo` UI (`5a10e90483`) & Pre-Nuke Rust 149-NIP Conformance (`0b401561a0^`)
- **`/demo` Swap Walkthrough (`5a10e90483`, `2026-08-04`):** Compiled `1,181` LOC of Rust WebGPU WASM rendering `DEMO`-badged `NIP-MKT v0.1` (`39600–39610`) RFQ/quote/verify-before-fund flows plus a live `NIP-11` probe of `relay.openagents.com`.
- **Pre-Nuke Rust (`2026-09-18` – `2026-10-27`, `0b401561a0^`):** Rebuilt `crates/nostr` validating ~85–90% of `149` pinned NIPs (including `#9524` `domain/vending.rs` NIP-90 proof, live `NIP-CJ`/`NIP-DEC` `RelayDoor`, `crates/atif-nostr` `3198`/`3199`, `crates/plugin-registry`, `crates/oa-att` Intel TDX + H100 verifier, Signet-tested `crates/x402`, and synthetic/fake-fund `crates/coder-labor` `NIP-MKT v1`), while **`NIP-DS v2` pay-to-decrypt (`951d2ac1e0`, `2026-10-13`) remained unimplemented design prose** when the Coax Nuke (`0b401561a0`) landed on `2026-10-27`.

---

## 4. Era 4 (Oct 27 – Dec 16, 2026): Post-Nuke Coax `#authority` Nostr Book, Native Pylon & ZDR

1. **104-Chapter *Nostr From Scratch* Book (`7a16617b4e^`, Extracted to `OpenAgentsInc/coax-nostr`):**
   - Implemented pure Coax `#authority` codecs mutated to **zero surviving mutants** with runnable example fixtures:
     - **Ch 57 (`nip94.coax`, `nipb7.coax`):** SHA-256 verified NIP-94 file metadata & Blossom blob fetch/auth.
     - **Ch 65 (`nip90.coax`, `ecbc007083`):** `822` LOC, `793/793` mutants killed, `491` checks — NIP-44 v2 only (refuses NIP-04), embedded-request Schnorr anti-swap check, BOLT11 amount/bid cap enforcement, single-provider lock.
     - **Ch 66 (`nip99.coax`, `nip69.coax`, `nip15.coax`, `b2e1c09c9c`):** `1,356/1,356` combined mutants killed — BTC/sats-only classifieds, mainnet `onchain | lightning | spark` P2P orders, Cashu/fiat checkout refusal (reinforced by **Ch 74** `ecash-excluded.coax`).
     - **Ch 69 (`nip35.coax`):** `kind:2003` torrent infohash & deterministic magnet builder.
     - **Ch 78, 80, 83, 84 (`run/journal.coax`, `cj/result.coax`, `mkt/order.coax`, `att.coax`, `vault.coax`, `kb/entry.coax`):** Ordered `NIP-ATIF` chunk verification; 4-party (`buyer`, `provider`, `worker`, `reviewer`) `NIP-MKT` + `NIP-LAB` + `NIP-CJ` BOLT11 preimage state machine; 4-tier `NIP-ATT` + chunked `AES-256-GCM` `NIP-VAULT`; equivocation-refusing `NIP-KB`.
2. **Live Cloud GPT-OSS-20B NIP-90 Text Pylon & Gateway Buyer (`598d0677ee`, `4d6138a340`, Oct 30–31, 2026):**
   - `psionic/lib/pylon/text.coax` (`406/406` mutants killed) served `openai/gpt-oss-20b` MXFP4 on `psionic-rtx6000-pylon` over `wss://relay.openagents.com` via a bounded free `5050/6050/7000` (`bid=0`) profile (`525–907 ms` E2E), paired with `coax/lib/gateway/pylon.coax` (`264/264` mutants killed).
3. **Consent/Memory Hash-Chained Ledgers & 3-Layer ZDR (`4e8ff27cb4^`, `7a16617b4e^`):**
   - `consent-gate.coax` recorded content-free SHA-256 outbound consent (`grant | revoke | send | refuse` across `call | delegate | compute | train`), while `06-zero-data-retention-zdr.md` codified `OA3E` PQ transit E2EE + `psionic-qwen4-serve --zdr` (`ps_zero_slot_kv_and_act` GPU VRAM zeroing, fatal exit on `--capture-jsonl`) + Intel TDX / H100 CC attestation.

---

## 5. Era 5 (Dec 13 – Dec 18, 2026): Sovereign FROSTR DVM, Dec 17 Refocus & Live `HEAD` State

### 5.1 Pre-Refocus December Additions (`f8241e4b2e`, `321c356084`, `523455934d`, `a57f8b5da2`)
- **Darklit v2 `/markets` & Gateway Convex Receipts (`f8241e4b2e`, Dec 13):** Built `MarketsPage.ts` (live `/api/v1/models` inference & ZDR pricing comparison, not a user dataset store) + 6 Convex tables (`gatewayUsageReceipts` metadata-only USD receipts, `gatewayAutoRecharge`, `gatewayTaskBudgets`, `gatewayExperiments`, `gatewayFeedback`, `pylonSellerEarnings`).
- **Sovereign 2-of-3 FROSTR Bifrost & Paid NIP-90 Compute DVM (`321c356084` Dec 14, `523455934d` Dec 15):** Compiled `#authority` `sovereign-bounds.coax` (`56/56` mutants killed) + `sovereign-core.wasm` (2-of-3 BIP-445 FROST DKG, BIP-340/341 signing, threshold ECDH over `3188` Bifrost relays) powering `packages/agent/src/sovereign/nip90ComputeDvm.ts` (`5050` req -> `7000` `payment-required` -> `9736` co-signed Taproot spend-intent proof -> live `Inkling-2-Mini` `6050` result) and peer FROST Spark bounties (`thresholdSparkVault.ts`).
- **Psionic Code Plugin Marketplace (`a57f8b5da2` Dec 16 -> deleted `fecef1c5bc` Dec 17):** Free git/HTTP `marketplace.json` skill/plugin loader removed 12 hours later (`#14791`) to avoid 7-way merge complexity.

### 5.2 Dec 17, 2026 Monorepo Refocus (`#14812`–`#14816`) & Live `origin/main` (`7b29cdc9ac`)
Waves 1–4 (`4e8ff27cb4`, `7a16617b4e`, `fb89358cb6`, `27b29f2e38`, `0f3810787f`) pruned `>2.1M` LOC of pre-pivot sprawl, extracted `OpenAgentsInc/{coax-nostr,coax-bitcoin,coax-coder,coax-runtime,worlds}`, removed unmounted `packages/agent/src/sovereign/`, retired `MarketsPage.ts` and `pylonSellerEarnings` (retaining `gatewayUsageReceipts`, `gatewayAutoRecharge`, `gatewayTaskBudgets`), and anchored v1.0 strictly on **USD credits (`usd_micros`)** plus four live production data/swarm pillars on `HEAD`:

1. **Sovereign Data Rights & Owner-Encrypted `NIP-ATIF` (`apps/web/src/server/{AtifPrivacyService,NostrIdentityService}.ts`, `routes/nostrIdentityRoutes.ts`):** Live `/api/auth/nostr/nip98`, `/api/identity/data-rights` (`ownerEncryptedDefault: true`, `allowRedactedEvalSharing: false`), `/api/identity/nip-agent/{export,import}` (`30187`), and `/api/identity/atif/export` (`3198`/`3199` `AES-256-GCM` owner-encrypted by default; redacted eval export fails closed without opt-in).
2. **Encrypted `ATIF-v2.0` Archive & Local Sanitizer (`TraceArchiveStore.ts`, `apps/psionic-code/src/chat/atif.ts`, `runtime/local/session-history/`, `evals/session-history/`):** KMS/VaultCryptoV2 encrypted `/api/v1/traces/*` (`atifTraces` Convex tables), Psionic Code `/export --atif`, `#authority` `redact-trajectory.coax` (default-OFF dual consent + fail-closed secret scanner), `27` hermetic trajectory evals (`sh_001`..`sh_027`), and Psionic Code `/rsi` (`rsiMode.ts`).
3. **`openagents-swarm` BEP-52 BitTorrent + PirateFace + NostrFace (`NIP-35`) (`runtime/local/*`, `packages/agent/src/sidecars/`, `apps/{psionic-code,desktop,web}`):** Bundled native Coax BEP-52 + HTTP Range engine resolving `kind:2003` (`"model" | "dataset"`), `kind:2005` health, and `kind:30200` `NIP-PYLON` beacons across CLI, Desktop, and `/swarm` + `/mesh`.
4. **Confidential `--zdr` Dispatch & USD LoRA Author Royalties (`oaciSwarmDispatch.ts`, `swarmDualLedgerSettlement.ts`):** `OA3E` PQ-E2EE + `openagents.att.v2` TEE verification + `--zdr` VRAM zeroing, with integer `usd_micros` conservation paying **`<= 2500 bps` (`25%`) royalties to `lora_author`** on verified passes.
