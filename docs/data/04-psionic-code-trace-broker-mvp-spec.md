# 04 — Psionic Code Trace Broker & Embedded Spark Wallet MVP Specification

**Status:** Implementation-Ready MVP Specification (`2026-12-18`)  
**Target Surfaces:** Opt-in Psionic Code Plugin (`packages/trace-seller/` / `@openagentsinc/trace-seller` + `apps/psionic-code` enablement hook) · OpenAgents Data Broker API (`apps/web/src/server/dataBroker/` + Convex `confect/` tables) · Embedded Breez Spark Bitcoin Wallet (`@breeztech/breez-sdk-spark/nodejs`).  
**Historical Predecessors & Lessons Applied:** [`01-transcripts-vision-and-lessons.md`](01-transcripts-vision-and-lessons.md), [`02-nostr-nip90-dvms-and-custom-nips.md`](02-nostr-nip90-dvms-and-custom-nips.md), [`03-historical-implementations-and-e2e-audits.md`](03-historical-implementations-and-e2e-audits.md), and [`docs/audits/2026-12-08-breez-spark-sdk-integration-audit.md`](../audits/2026-12-08-breez-spark-sdk-integration-audit.md).

---

## 1. Product Goal & Strategic Thesis

Let developers using **Psionic Code** opt into an extension that prepares and redacts their coding-agent trajectories (`ATIF-v2.0`), obtains a live satoshi valuation quote from the **OpenAgents Data Broker**, **automatically signs a cryptographic data-license agreement** with their agent's key specifying exact usage and visibility (`private` vs. `public`), uploads the verified trace bundle, and receives **real Bitcoin (`sats`) directly into an embedded Spark wallet**.

### Why First-Party Monopsony First (Applying Audit Lesson #1)
Every historical attempt to launch an open two-sided data market before buyer demand existed (`GPUtopia` in `138.md`, `Autopilot NIP-DS` in `215.md`–`216.md`, `Pylon` in `226.md`) stalled on missing external buyers. In this MVP:
1. **OpenAgents is the explicit sole buyer (v1 monopsony):** We buy real, high-signal coding/debugging trajectories directly from developers to train OpenAgents models (`Qwen 4`, `Inkling`, `System One` routers, surgical LoRAs) and expand our evaluation suites (`evals/session-history/`, `/rsi`).
2. **Protocol-compatible primitives from day one:** Canonical `ATIF-v2.0` digests (`artifactSha256`, `stepsDigest`), BIP-340 Schnorr-signed license agreements (`openagents.trace-sale-agreement.v1`), and Spark BOLT11 preimage receipts match `NIP-ATIF` and `NIP-DS v2`, so opening the broker to third-party AI lab buyers later requires **zero client format changes**.

### Explicit Scope & Guardrail Alignment
- **Preserves `#14791` (`11-intentional-exclusions-and-simplifications.md`):** Does **not** resurrect the deleted 7-way `/plugin` marketplace registry. Ships as a clean workspace/npm plugin (`@openagentsinc/trace-seller`) mounting via Psionic Code's first-class **stdio MCP (`src/mcp/client.ts`) + Skill (`src/skills/discovery.ts`)** extension seam, with a one-command opt-in installer (`npx @openagentsinc/trace-seller enable`, plus optional `/trace-seller` helper in `psionic-cloud`).
- **Preserves `v0.2` `local-psionic` Bundle Purity (`verify:purity`):** `0` bytes of cloud URLs, WorkOS strings, or Breez Spark native/WASM bindings enter `apps/psionic-code`'s default binary (`scripts/verify-local-bundle.ts` passes untouched). Users who never enable the plugin never download Spark or initialize a wallet.
- **Preserves v1.0 Web/Desktop USD-Credits UI Boundary (`AGENTS.md`, 2026-11-27):** Core OpenAgents Web, Chat, Account, and Desktop UIs remain strictly USD credits (`$10.00` / `usd_micros`). Bitcoin (`sats`) and the embedded Spark wallet live **exclusively** inside the opt-in `psionic-trace-seller` terminal plugin, its MCP tools, the `/api/v1/data-broker/*` API, and (when `visibility === "public"`) read-only provenance metadata on `/traces/:id`.

---

## 2. End-to-End User & Agent Flow

### 2.1 One-Time Opt-In Enablement
The developer runs one command in their terminal (or inside `psionic-code --cloud` via `/trace-seller enable`):

```sh
npx @openagentsinc/trace-seller enable --visibility private
```

What `enable` does:
1. **Authenticates OpenAgents Seller Account:** Reads existing `~/.openagents/psionic-code/auth.json` token (or runs device-code login `SSH_CONNECTION=1`-safe) to bind an anti-Sybil account anchor.
2. **Initializes Custody (`One Seed, Separate Paths`):** Loads or generates 16 bytes of CSPRNG BIP-39 entropy in OS Keychain (`service = "com.openagents.app.spark"`, `account = "seed-v1"`, `kSecAttrSynchronizable = false`, `AccessibleAfterFirstUnlockThisDeviceOnly`; `0o600` scrypt-sealed fallback on headless Linux), deriving:
   - **Agent Agreement Key (`NIP-06`):** `m/44'/1237'/0'/0/0` -> BIP-340 `secp256k1` keypair (`pubkeyHex`, `npub1...`) for signing `TraceSaleAgreementV1`.
   - **Embedded Spark Wallet:** `m/8797555'/1'` on Bitcoin mainnet (`m/8797555'/0'` on regtest).
3. **Enrolls Standing Terms Authorization:** Displays a concise summary of `TRACE-PURCHASE-TERMS-v1` (`termsVersion: "2026-12-v1"`, `termsSha256`), records the user's chosen `defaultVisibility` (`"private"` default, or `"public"`) and `autoSignAgreement: true` for `termsVersion == "2026-12-v1"` in `~/.openagents/trace-seller/config.json` (`0o600`).
4. **Wires Psionic Code Extensions:** Adds the `trace-seller` stdio MCP server entry to `~/.openagents/psionic-code/mcp.json` and writes `~/.openagents/psionic-code/skills/sell-traces/SKILL.md`.

### 2.2 Conversational Sale Flow Inside Psionic Code

```mermaid
sequenceDiagram
    participant U as Developer (Psionic Code)
    participant A as Psionic Code Agent + MCP Plugin
    participant W as Embedded Spark Wallet (Local)
    participant B as OpenAgents Data Broker (apps/web + Convex)
    participant T as Broker Spark Payout Worker

    U->>A: "/sell-traces" or "Sell this week's traces (keep private)"
    A->>A: 1. trace_seller_scan (read inert sessions, skip local ledger)
    A->>B: POST /api/v1/data-broker/check-digests (stepsDigest[])
    B-->>A: { unsold: [...], alreadyPurchased: [...] }
    A->>A: 2. trace_seller_prepare (ATIF-v2.0 + redactAtifForEval + scanAtifForSecrets)
    A->>B: 3. POST /api/v1/data-broker/estimate (structural features + visibility)
    B-->>A: BrokerQuoteV1 (quoteId, perTraceSats, totalPayoutSats, agreementTemplate, sig)
    A->>U: Show quote & redaction summary (or auto-proceed if standing policy allows)
    A->>W: 4. receivePayment(bolt11Invoice, totalPayoutSats)
    W-->>A: lnbc... invoice + paymentHash
    A->>A: Auto-sign TraceSaleAgreementV1 (BIP-340 Schnorr over quote + digests + terms + visibility + bolt11)
    A->>B: 5. POST /api/v1/data-broker/sell (signed agreement + ATIF-v2.0 bundle)
    B->>B: Re-validate sig, ATIF-v2.0, tripwire (422 on leak), digests & structural claims
    B->>T: Dispatch payout (UUIDv5 idempotencyKey = uuidv5(purchaseId))
    T->>W: Pay BOLT11 over Spark / Lightning
    W-->>T: paymentPreimage
    T-->>B: Settled receipt (paymentPreimage)
    B-->>A: SaleSettlementReceiptV1 (purchaseId, settledSats, preimage, agreementEventId)
    A->>W: syncWallet() -> verify +settledSats balance
    A-->>U: "Sold 4 private traces for 1,450 sats · Spark wallet: 5,660 sats"
```

---

## 3. Client Architecture: `packages/trace-seller/` (`@openagentsinc/trace-seller`)

### 3.1 Package Layout

```text
packages/trace-seller/
├── package.json                     # @openagentsinc/trace-seller (Effect v4 + @breeztech/breez-sdk-spark/nodejs)
├── skills/
│   └── sell-traces/SKILL.md         # Installed into ~/.openagents/psionic-code/skills/sell-traces/SKILL.md
├── src/
│   ├── cli.ts                       # enable | disable | status | scan | sell | wallet (status|receive|withdraw|export-seed)
│   ├── mcpServer.ts                 # JSON-RPC 2.0 stdio MCP server (strict stdout isolation!)
│   ├── config.ts                    # ~/.openagents/trace-seller/{config.json, ledger.jsonl}
│   ├── scanner.ts                   # Inert ATIF-v2.0 discovery (Psionic Code, Claude Code, Codex, OpenCode)
│   ├── preparer.ts                  # Redaction + visibility scrubber + fail-closed tripwire + staging
│   ├── agreementSigner.ts           # BIP-340 Schnorr TraceSaleAgreementV1 builder & signer
│   ├── brokerClient.ts              # Typed Effect HTTP client for /api/v1/data-broker/*
│   └── wallet/
│       ├── keychain.ts              # macOS Security / Linux Secret Service / 0o600 scrypt seed-v1 store
│       ├── derivation.ts            # BIP-39 -> NIP-06 (m/44'/1237'/0'/0/0) & Spark (m/8797555'/1')
│       └── sparkWalletService.ts    # Effect Context.Service wrapping @breeztech/breez-sdk-spark/nodejs
└── tests/
    ├── preparer-redaction.test.ts
    ├── agreement-signing.test.ts
    ├── uuid-idempotency.test.ts
    └── broker-e2e-regtest.test.ts
```

### 3.2 MCP Tool Surface Exposed to the Agent

| MCP Tool | Annotations | Purpose |
| --- | --- | --- |
| `trace_seller_scan` | `readOnlyHint: true` | Lists local sessions (`sinceHours`, `sourceHarness`, `cwdFilter`), computes `stepsDigest`s, and filters out already-sold digests via local ledger + `/check-digests`. |
| `trace_seller_prepare` | `readOnlyHint: false` | Converts selected sessions to `ATIF-v2.0` (with flat sibling subagent `TrajectoryRecord`s), runs `redactAtifForEval` + visibility rules + fail-closed `scanAtifForSecrets`, writes `0o600` staged `.atif.jsonl`, and returns `AtifRedactionSummary` + digests. |
| `trace_seller_estimate` | `readOnlyHint: true` | Sends `QuoteRequestV1` (digests, token/tool/test-recovery feature vector, `visibility: "private" \| "public"`, and 3–5 tiny redacted step previews) to `/api/v1/data-broker/estimate`; returns `BrokerQuoteV1`. |
| `trace_seller_sell` | `destructiveHint: false` | Verifies `termsVersion` matches user-approved standing config (or requires explicit confirmation parameter), mints a `totalPayoutSats` BOLT11 invoice in the embedded Spark wallet, **automatically BIP-340 signs `TraceSaleAgreementV1`**, uploads staged `.atif.jsonl` to `/sell`, verifies `paymentPreimage`, syncs Spark wallet, and records receipt. |
| `trace_seller_status` | `readOnlyHint: true` | Returns plugin config, `defaultVisibility`, linked `npub1...`, total sold traces, lifetime sats earned, and recent receipts from `ledger.jsonl`. |
| `spark_wallet_status` | `readOnlyHint: true` | Returns embedded Spark wallet balance (`balanceSats`, `pendingReceiveSats`), network (`mainnet`/`regtest`), and recent incoming/outgoing payments. Never exposes seed/keys. |
| `spark_wallet_withdraw` | `destructiveHint: true` | Sends sats from the embedded Spark wallet to an external BOLT11 invoice or Lightning Address (`user@domain`). **Hard-gated:** always triggers interactive TUI tool approval (`permission: "ask"`, never auto-approved by agent). |

### 3.3 Multi-Stage Local Redaction & Fail-Closed Tripwire (`preparer.ts`)

1. **Inert Parsing (`apps/INVARIANTS.md` Invariant #1):** Reads session logs strictly as inert data (`buildAtifRecords` in `apps/psionic-code/src/chat/atif.ts` + `@openagentsinc/shared/atif-conversation-adapters.ts`). Never executes or resumes recovered tool calls.
2. **Stage 1 — Deterministic Secret & PII Scrubbing:** Composes `redactAtifContent` (`@openagentsinc/shared/atif-traces.ts`) and `redactAtifForEval` (`AtifPrivacyService.ts`) plus BIP-39 12/24-word mnemonic phrase detection:
   - Provider/API keys (`sk-*`, `sk-ant-*`, `ghp_*`, `github_pat_*`, `AKIA*`, `AIza*`, `xoxb-*`, `rk_live_*`, `sk_live_*`, `whsec_*`, `oa_*`, `WORKOS_*`).
   - PEM/SSH private keys (`-----BEGIN ... PRIVATE KEY-----`), `.env` assignment values, URL basic-auth credentials (`https://user:pass@host`), `Authorization:` / `Cookie:` / `Set-Cookie:` headers, and JWTs.
   - Emails, phone numbers, and local user home paths (`/Users/<name>/...`, `/home/<name>/...`, `C:\Users\<name>\...` -> normalized to `/workspace/...`).
3. **Stage 2 — Visibility-Specific Scrubbing (`private` vs. `public`):**
   - `visibility: "private"`: Preserves full code, diffs, file names, compiler diagnostics, and shell outputs (post-secret scrubbing) to maximize SFT/RL training fidelity.
   - `visibility: "public"`: Additionally strips non-public git remote hostnames/SSH URLs unless the repo's `origin` is verified public on GitHub, and attaches a human-readable redaction diff count (`AtifRedactionSummary`).
4. **Stage 3 — Fail-Closed Secret Tripwire (`scanAtifForSecrets`):** Scans the final serialized `.atif.jsonl` bytes. If **any** residual high-confidence secret, private key block, or unredacted credential token remains, `trace_seller_prepare` **aborts locally with `RedactionTripwireError`** naming the step ordinal and pattern class — never uploading suspect bytes.

---

## 4. Cryptographic Data-Purchase Agreement (`openagents.trace-sale-agreement.v1`)

To satisfy *"they can choose to have traces public or not ... automatically sign agreement from their agent -- specifying how we're going to use it"*, every purchase requires a **BIP-340 Schnorr-signed Nostr event (`kind: 31920`)** constructed and verified via `@openagentsinc/shared/nip-schnorr.ts`.

### 4.1 Canonical Signed Event & Payload Schema

- **Event `kind`:** `31920` (Regular, immutable Nostr event — stored off-relay in OpenAgents' legal/audit archive when `visibility === "private"`, and optionally published/downloadable alongside the trace when `visibility === "public"`).
- **Event `pubkey`:** Seller agent's 64-hex x-only `secp256k1` public key (`m/44'/1237'/0'/0/0`).
- **Event `tags`:**
  ```json
  [
    ["t", "oa:trace-sale-agreement:v1"],
    ["quote", "<quoteId>"],
    ["visibility", "private"],
    ["terms_version", "2026-12-v1"],
    ["terms_sha256", "<64-hex-sha256-of-TRACE-PURCHASE-TERMS-v1.md>"],
    ["amount_sats", "1450"],
    ["bolt11_sha256", "<64-hex-sha256-of-payout-bolt11>"],
    ["x", "<bundle-manifest-sha256>"]
  ]
  ```
- **Event `.content` (Canonical Sorted-Key JSON `TraceSaleAgreementV1`):**
  ```json
  {
    "schema": "openagents.trace-sale-agreement.v1",
    "termsVersion": "2026-12-v1",
    "termsSha256": "<64-hex>",
    "quoteId": "quote_019d...",
    "sellerAccountId": "acc_...",
    "sellerAgentPubkey": "<64-hex>",
    "buyerEntity": "OpenAgents, Inc.",
    "buyerDomain": "openagents.com",
    "visibility": "private",
    "attribution": "none",
    "usageGrant": {
      "modelTraining": true,
      "rewardAndRouterTraining": true,
      "internalEvaluationAndDistillation": true,
      "publicDisplayOnOpenAgents": false,
      "publicDatasetRedistribution": false,
      "publicLicense": null
    },
    "prohibitions": [
      "Buyer MUST NOT publish, display, or redistribute raw or redacted trace steps outside OpenAgents internal training and evaluation systems."
    ],
    "sellerAttestations": [
      "Seller has authority to license the submitted coding session trajectories.",
      "Submitted ATIF-v2.0 artifacts passed local deterministic secret and PII scrubbing."
    ],
    "payout": {
      "rail": "spark_bolt11",
      "totalPayoutSats": 1450,
      "bolt11": "lnbc14500n1...",
      "paymentHash": "<64-hex>"
    },
    "traces": [
      {
        "trajectoryId": "traj_...",
        "stepsDigest": "<64-hex>",
        "artifactSha256": "<64-hex>",
        "byteLength": 48210,
        "payoutSats": 1450
      }
    ],
    "signedAtMs": 1797629000000
  }
  ```
  *(When `visibility === "public"`, `usageGrant.publicDisplayOnOpenAgents = true`, `usageGrant.publicDatasetRedistribution = true`, `usageGrant.publicLicense = "CC-BY-4.0"`, `attribution = "npub" | "anonymous"`, and `prohibitions = []`.)*

### 4.2 Automatic Signing Safety Rules
1. **Standing Terms Pin:** The agent auto-signs **only** when `quote.termsVersion` and `quote.termsSha256` match `acceptedTermsVersion` / `acceptedTermsSha256` written during `enable`. If OpenAgents updates legal terms (`2027-01-v2`), `agreementSigner.ts` refuses to auto-sign and prompts the user once to review and accept the new hash.
2. **Visibility Fidelity:** If the user specifies `"public"` or `"private"` in prompt/args, that overrides `defaultVisibility`; the agent echoes the chosen visibility and exact `usageGrant` booleans in its tool output before/with settlement.
3. **Cryptographic Non-Repudiation:** Because `TraceSaleAgreementV1` commits to `stepsDigest[]`, `artifactSha256[]`, `visibility`, `termsSha256`, and `paymentHash`, OpenAgents holds a self-contained cryptographic audit trail proving: (a) what exact bytes were licensed, (b) whether public redistribution was authorized, and (c) that the Lightning `paymentPreimage` matching `paymentHash` settled full consideration.

---

## 5. OpenAgents Data Broker Backend (`apps/web/src/server/dataBroker/`)

### 5.1 HTTP API Contract (`/api/v1/data-broker/*`)

All endpoints require authenticated OpenAgents `Bearer` session/API token (`requireAuth` in `apps/web/src/server/routes/routeAuth.ts`):

| Method & Route | Request Body | Response | Notes |
| --- | --- | --- | --- |
| `POST /api/v1/data-broker/check-digests` | `{ stepsDigests: string[] }` (`<= 200`) | `{ unsold: string[], purchased: string[] }` | Global check against `dataBrokerTraces.by_steps_digest` so no session is ever bought twice across any account. |
| `POST /api/v1/data-broker/estimate` | `QuoteRequestV1` (`sellerPubkeyHex`, `visibility`, `traces: TraceValuationDescriptorV1[]`) | `BrokerQuoteV1` (`quoteId`, `expiresAtMs`, `perTraceOffers[]`, `totalPayoutSats`, `agreementTemplate`, `brokerSignature`) | 15-minute quote TTL; zero full-trace upload required to inspect price. |
| `POST /api/v1/data-broker/uploads` *(optional for `> 512 KiB`)* | Reuses `TraceArchiveStore` chunked upload (`atifTraceUploads` / `atifTraceUploadChunks`, `<= 16 MiB`) | `{ uploadId, maxChunkBytes }` | Existing serverless-safe multi-part encrypted staging (`apps/INVARIANTS.md` Invariant #5). |
| `POST /api/v1/data-broker/sell` | `{ quoteId, brokerSignature, agreementEvent: SignedNostrEventPayload, artifacts: { stepsDigest, rawAtif? \| uploadId? }[] }` | `SaleSettlementReceiptV1` (`status: "settled" \| "payout_in_flight" \| "pending_review"`, `purchaseId`, `settledSats`, `paymentPreimage?`) | Synchronous Spark payout for verified standard sales (`<= 2,500 sats`, 20s timeout); async pollable via `GET /purchases/:id`. |
| `GET /api/v1/data-broker/purchases/:purchaseId` | — | `PurchaseStatusResponseV1` | Resolves `payout_in_flight` (`outcome_unknown`) via idempotent `getPayment(idempotencyUuid)`. |

### 5.2 Broker Valuation Model & Anti-Farming Defenses

Paying liquid Bitcoin (`sats`) immediately attracts automated synthetic-trace farming. The Data Broker enforces **four layered defenses**:

1. **Identity & Rate Caps:**
   - Seller account must have a verified GitHub link (`>= 30` days account age or prior merged public activity — reusing the `/claim` starter-credit eligibility check) OR prior paid OpenAgents usage history.
   - Per-account rolling caps: default **`5,000 sats / 24h`** and **`25,000 sats / 7d`** (configurable per trust tier), plus a hard global broker circuit-breaker (`BROKER_DAILY_BUDGET_SATS = 250_000`).
2. **Cryptographic Gateway Provenance Cross-Check (High-Trust Bonus):**
   - When a Psionic Code session ran through OpenAgents Cloud (`/api/v1/responses` or `/api/v1/chat/completions`), `AtifStep.extra` carries `requestId`s. The Broker cross-checks `gatewayUsageReceipts` in Convex (`accountId`, `promptTokens`, `completionTokens`, `createdAtMs`):
     - **Attested Cloud Traces (`provenance: "openagents_verified"`):** `1.0x` full rate (impossible to spoof without having paid for real tokens).
     - **Unattested Local/Foreign Harness Traces (`provenance: "self_reported"`):** Eligible, but priced at a `0.5x` discount multiplier with stricter `<= 1,500 sats/day` cap and automated synthetic-slop screening.
3. **Feature-Verified Payout Formula (Re-Checked on Full `.atif.jsonl` in `/sell`):**
   - Base floor: `0 sats` for `< 4` steps, `< 2` tool calls, duplicate `stepsDigest`, or high-repetition loops.
   - For eligible traces (`base_sats = 25`, capped at `1,000 sats` per trace in MVP):
     $$\text{payout\_sats} = \text{round}\Big(\text{clamp}\big(25 + 180 \cdot S_{\text{outcome}} + 220 \cdot S_{\text{recovery}} + 100 \cdot S_{\text{complexity}} + 75 \cdot S_{\text{novelty}},\ 25,\ 1000\big) \times M_{\text{provenance}} \times M_{\text{visibility}}\Big)$$
     - $S_{\text{outcome}} \in [0,1]$: Verified test/build/typecheck command (`vitest`, `pytest`, `cargo test`, `tsc`, `coax test`) exiting `0` after file edits.
     - $S_{\text{recovery}} \in [0,1]$: Real debugging arc (non-zero tool/test exit followed by `edit`/`write` and subsequent exit `0`).
     - $S_{\text{complexity}} \in [0,1]$: $\min(1, \ln(1 + \text{uniqueTools} \cdot \text{editedFiles}) / 4)$ (rewards breadth, not repetitive bash loops).
     - $S_{\text{novelty}} \in [0,1]$: Undersupplied stack bonus (Coax, Effect v4, Metal/CUDA, multi-subagent orchestration) with diminishing returns after `N` traces from the same git repo per day.
     - $M_{\text{provenance}}$: `1.0` (`openagents_verified`) vs. `0.5` (`self_reported`).
     - $M_{\text{visibility}}$: `1.0` (`private`) vs. **`1.25` (`public`)** (+25% public dataset bonus).
   - **Bait-and-Switch Refusal:** `/sell` recomputes the exact feature vector from the uploaded `.atif.jsonl`. If recomputed features diverge from `QuoteRequestV1`, `/sell` rejects with `400 quote_feature_mismatch` before paying a single sat.
4. **Fail-Closed Server Tripwire (`atifTraceTripwire`):**
   - Re-runs `parseAndValidateAtif` and `scanAtifForSecrets` on the uploaded `.atif.jsonl`. Any leaked secret returns **`422 trace_tripwire_rejected`** immediately before Convex storage or payout.

### 5.3 Confect / Convex Persistence Schema (`apps/web/confect/`)

Deploy to staging & production Convex **before** Vercel per `AGENTS.md` lockstep rule:

1. **`dataBrokerQuotes`:** `quoteId` (indexed), `accountId`, `sellerPubkeyHex`, `visibility`, `tracesJson`, `totalPayoutSats`, `termsVersion`, `termsSha256`, `expiresAtMs`, `status` (`"open" | "consumed" | "expired"`), `createdAtMs`.
2. **`dataBrokerPurchases`:** `purchaseId` (indexed), `quoteId` (unique), `accountId` (indexed), `sellerPubkeyHex`, `visibility` (`"private" | "public"`), `totalPayoutSats`, `payoutBolt11`, `paymentHash`, `idempotencyUuid` (unique RFC-4122 UUIDv5), `status` (`"accepted_pending_payout" | "payout_in_flight" | "settled" | "pending_review" | "rejected"`), `paymentPreimage`, `agreementId`, `createdAtMs`, `settledAtMs`.
3. **`dataBrokerAgreements`:** `agreementId`, `purchaseId` (unique), `nostrEventId` (unique 64-hex), `sellerPubkeyHex`, `visibility`, `termsVersion`, `termsSha256`, `signedEventJson` (immutable BIP-340 signed event), `createdAtMs`.
4. **`dataBrokerTraces`:** `brokerTraceId`, `purchaseId` (indexed), `accountId`, **`stepsDigest` (GLOBAL UNIQUE INDEX — prevents cross-account resales)**, `artifactSha256`, `visibility` (`"private" | "public"`), `provenance`, `payoutSats`, `vaultStorageId` (encrypted `VaultCryptoV2` blob for `"private"` + `"public"` training), `publicAtifTraceId` (nullable FK to `atifTraces` populated **only** when `visibility === "public"`), `trainingSplit` (`"dev" | "confirm" | "vault"` assigned deterministically by `HMAC(repo_or_topic)` per `docs/rsi/MASTER_SPEC.md` so buyer eval splits never contaminate training!).

---

## 6. Embedded Spark Wallet & Broker Payout Hardening (Zero Repeat Bugs)

Directly applying the 7 engineering lessons from [`2026-12-08-breez-spark-sdk-integration-audit.md`](../audits/2026-12-08-breez-spark-sdk-integration-audit.md):

| Historical Spark Pitfall | Mandatory Enforcement in This MVP |
| --- | --- |
| **1. `TransferId` RFC-4122 UUID Crash (`#5185`, `#13922`)** | Both `oa-data-broker-payout` and client `spark_wallet_withdraw` pass `idempotencyKey = uuidv5(TRACE_PAYOUT_NS, purchaseId)` — **never** a raw `purchase_...` or hex string — validated by a regex/schema guard before `sendPayment`. |
| **2. Single Hot Treasury Leaf Fragmentation (`nexus-mainnet-1`, May 2026)** | Server payouts run in an isolated **Broker Payout Worker (`oa-data-broker-payout`)** holding only a small topped-up daily operational float (`<= 500k sats`), with `preferSpark: false` BOLT11 Lightning settlement and bounded concurrency (`maxConcurrentSends = 2`) so leaf trees never lock. |
| **3. SDK Stdout Banner Corrupting `--json` / MCP Stdio (`#5166`)** | `mcpServer.ts` captures original `process.stdout.write` at line 1 for JSON-RPC frames only and redirects `console.log`/`info`/`warn` + native fd 1 logging during Spark init to `stderr` (`~/.openagents/trace-seller/spark.log`), tested by a dedicated stdio framing unit test. |
| **4. `not_sent` vs. `outcome_unknown` Double-Spend Risk** | Any timeout or transport error after `sendPayment` sets `status = "payout_in_flight"` (never `failed`) and reconciles exclusively via `getPayment(idempotencyUuid)` using the **same** UUIDv5 key. |
| **5. Bitcoin-Only Config Hardening** | Both client and server Spark configs explicitly strip `crossChainConfig` (EVM/Solana/USDC/USDT), `stableBalanceConfig` (USDB), and `realTimeSyncServerUrl`, using pinned `@breeztech/breez-sdk-spark/nodejs` (`>= 0.26.1` with SHA-256 lockfile verification) and OpenAgents' X.509 Breez client certificate. |
| **6. Seed / Nostr Key Separation on Host** | Raw 16-byte seed stays in OS Keychain (`com.openagents.app.spark` / `seed-v1` with no overwrite/delete API in normal flow); `spark_wallet_status` and MCP tools receive only plain numbers/strings — **zero seed phrases or private keys ever enter LLM tool outputs or prompts**. |
| **7. Unilateral Exit & Sweep Readiness** | `psionic-trace-seller wallet` includes `withdraw <bolt11_or_lnaddr>` and `export-recovery` from commit 1 so users are never stranded with un-withdrawable sats. |

---

## 7. Phased Implementation Plan & End-to-End Acceptance Gate

### Build Slices (3–5 Days Total)
1. **Slice 1 — Shared Contracts (`packages/shared/src/trace-broker.ts`):** Effect Schemas for `QuoteRequestV1`, `BrokerQuoteV1`, `TraceSaleAgreementV1` (`kind: 31920` builder + BIP-340 verifier over `nip-schnorr.ts`), `SaleSettlementReceiptV1`, UUIDv5 helper, and deterministic `TRACE-PURCHASE-TERMS-v1.md` (`termsSha256`).
2. **Slice 2 — Convex Tables & Data Broker API (`apps/web/confect/` + `apps/web/src/server/dataBroker/`):** Add 4 Convex tables (`dataBrokerQuotes`, `dataBrokerPurchases`, `dataBrokerAgreements`, `dataBrokerTraces`), valuation scorer, gateway provenance cross-checker, fail-closed `atifTraceTripwire` re-verifier, and `oa-data-broker-payout` Spark service (`regtest` + `mainnet` env-gated). Deploy Convex (`staging` -> `production`) before web push.
3. **Slice 3 — Opt-In Plugin Package (`packages/trace-seller/`):** Implement `keychain.ts`, `sparkWalletService.ts` (`@breeztech/breez-sdk-spark/nodejs`), `scanner.ts`, `preparer.ts`, `agreementSigner.ts`, stdio-safe `mcpServer.ts`, `cli.ts` (`enable | disable | status | sell | wallet`), and `skills/sell-traces/SKILL.md`.
4. **Slice 4 — Psionic Code Optional Cloud Helper & Purity Verification (`apps/psionic-code`):** Add thin `/trace-seller` delegation helper inside `cloud.live.ts` (`0` bytes in `local-psionic`), verify `pnpm --dir apps/psionic-code verify:purity` passes with zero new allowlist entries.

### Definition of Done (Real End-to-End Verification Gate)
Per `AGENTS.md` (*"Done means the real installed thing works end-to-end"*), this MVP is only complete when all four checks pass with recorded receipts:
1. **Purity & Unit Gate:** `pnpm check:packages && pnpm test:packages`, `pnpm --dir apps/psionic-code check && pnpm --dir apps/psionic-code test:local && pnpm --dir apps/psionic-code verify:purity`, and `pnpm --dir apps/web verify` all pass (`0` Spark/cloud bytes in `local-psionic`).
2. **Adversarial Redaction & Tripwire Tests:** Tear property tests (`@anomaly/tear`) proving: (a) injected API keys, mnemonics, cookies, and `/Users/alice` paths are scrubbed in `trace_seller_prepare`, (b) unredacted secrets injected directly into `/sell` fail closed with `422` (`0` rows written, `0` sats sent), (c) tampered feature vectors fail with `400 quote_feature_mismatch`, and (d) duplicate `stepsDigest` sales fail with `409`.
3. **Private vs. Public Enforcement Test:** Verify a `"private"` sale writes encrypted `dataBrokerTraces` (`publicAtifTraceId == null`, HTTP `404` on `/traces/:id`), while a `"public"` sale (`+25%` quote bonus) populates public `/traces/:id` with its verifiable BIP-340 signed `TraceSaleAgreementV1`.
4. **Live Mainnet Spark Canary Sale:** Install the plugin via `npx @openagentsinc/trace-seller enable`, ask a live `psionic-code` session *"Redact and sell this coding session privately"*, observe the agent fetch a real quote from `openagents.com/api/v1/data-broker/estimate`, auto-sign `TraceSaleAgreementV1`, upload the `.atif.jsonl`, receive **real mainnet satoshis** into the embedded Spark wallet (`balanceSats > 0` verified via `spark_wallet_status` + `paymentPreimage`), and complete a live `withdraw` round-trip.
