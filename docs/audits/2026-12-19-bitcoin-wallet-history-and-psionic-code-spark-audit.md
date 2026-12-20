# Audit: Bitcoin Wallet History, Current Repo State, Breez Spark SDK Upgrade (`0.29.0` → `0.32.0`), and Psionic Code Shared-Entropy Integration

- **Date:** 2026-12-19
- **Scope:** Full audit of `origin/main` and git commit history (pre-Nuke `0b401561a0^` through `origin/main`) covering every Bitcoin and Lightning wallet implementation, custody/entropy contract, protocol schema, and Breez Spark SDK integration in `OpenAgentsInc/openagents`, followed by an upgrade assessment (`@breeztech/breez-sdk-spark` `0.29.0` → `0.32.0`) and an architectural plan for integrating a full Breez Spark Bitcoin wallet into **Psionic Code** (`apps/psionic-code/`) using the **same BIP-39 entropy**.
- **Repository baseline:** `origin/main` at `2026-12-19` (`385e6a9d9b` — Psionic Code `v0.4.0-rc.1`, Trace Seller gate postponed to `v0.5.0`).
- **Companion historical docs on `origin/main`:**
  - `docs/audits/2026-12-08-breez-spark-sdk-integration-audit.md`
  - `docs/architecture/2026-12-08-breez-spark-coax-effect-architecture.md`
  - `docs/auth/wallets-and-custody.md`
  - `docs/data/04-psionic-code-trace-broker-mvp-spec.md`

---

## 1. Executive Summary

OpenAgents has built, shipped, audited, and retired **eight distinct Bitcoin/Lightning wallet generations** across three years (December 2023 – December 2026), progressing from hosted Voltage/LNbits/Alby L402 experiments → self-hosted mainnet `bitcoind`/`lnd`/`ldk-server` GCE infrastructure → dual Rust `ldk-node` + `breez-sdk-spark` (`0.26.0`) → pure-Coax Bitcoin/Lightning libraries and macOS/iOS Breez XCFramework → the Coax `#authority` `wallet-core.coax` + Effect v4 `@openagentsinc/wallet` (`0.28.4` → `0.29.0`) stack → Wave 3 monorepo refocus extraction (`fb89358cb6`) → and finally an embedded Effect v4 Breez Spark wallet inside `packages/trace-seller/` (`16d9dbf1be`).

**Four high-signal findings for building the Bitcoin wallet into Psionic Code right now:**

1. **A live Effect v4 Breez Spark wallet + shared BIP-39/NIP-06 entropy stack ALREADY exists on `origin/main` inside `packages/trace-seller/src/wallet/`.**
   - It is pinned to `@breeztech/breez-sdk-spark@0.29.0` (published 2026-11-27) and already wired into `apps/psionic-code/src/capabilities/traceSeller.live.ts`.
   - However, it is currently **trapped behind the `v0.5.0` Trace Seller compile-time gate** (`--conditions=psionic-trace-seller` / `__PSIONIC_FEATURE_TRACE_SELLER__`, postponed from `v0.4.0` in `385e6a9d9b`), and only exposes a narrow payout subset rather than a full Bitcoin wallet.
2. **Breez SDK Spark is now at `0.32.0` (published 2026-12-16) with three breaking API changes that directly hit our `0.29.0` code.**
   - `bolt11Invoice` receive `description` changed from `string` to a tagged `Bolt11InvoiceDescription` (`Memo` / `DescriptionHash`), unreachable operators/LSP now surface typed `NetworkError` with a `.kind` discriminant instead of `SparkError`, and `checkLightningAddressAvailable` renamed `req` → `request`.
3. **Our earlier Wave 2/3 Effect v4 `@openagentsinc/wallet` + `wallet-core.coax` `#authority` spend-policy + Tear MBT/DST test suite was deleted in Wave 3 (`fb89358cb6`), not ported into `packages/trace-seller`.**
   - Extracting a clean `packages/wallet/` (`@openagentsinc/wallet`) package should combine the live `packages/trace-seller/src/wallet/` Effect v4 Spark + NIP-06 + `node:sqlite` compat work with the recovered spend-policy guardrails, idempotency keys, and Tear MBT/DST tests from `664832841f`, `a2deff9691`, `78de94f355`, and `e9f4c85cb7`.
4. **Psionic Code's 5-platform standalone Bun binary (`bun build --compile`) is the single biggest packaging constraint — and it has a clean solution.**
   - `@breeztech/breez-sdk-spark/nodejs` loads a **12.85 MB WASM module** (`breez_sdk_spark_wasm_bg.wasm`) and relies on CJS dynamic `require` storage globals plus a `better-sqlite3` API shim (`nodeSqliteCompat.ts`). Integrating cleanly into Psionic Code requires (a) a `#capabilities/wallet` compile-time boundary that preserves `local-psionic` offline purity, (b) a native `bun:sqlite`-backed Breez `Storage`/`TreeStore` adapter alongside the Node `node:sqlite` shim, and (c) lazy WASM loading so core CLI startup stays sub-50ms.

> **Product UI Boundary Reminder (`AGENTS.md`, owner rule 2026-11-27):** OpenAgents Web and Desktop v1.0 UI remain **USD credits only** (zero `sats`, `Bitcoin`, `Lightning`, or `Wallet` balances in v1.0 web/chat/account UI). Shipping the self-custodial Bitcoin/Spark wallet natively inside **Psionic Code** (CLI, TUI, and policy-gated agent tools) honors that boundary cleanly.

---

## 2. Current State of `origin/main` (2026-12-19 Inventory)

### 2.1 Live Wallet & Identity Code on `origin/main`

| Path | Package / Role | Status on `origin/main` | Notes |
| --- | --- | --- | --- |
| `packages/trace-seller/package.json` | `@openagentsinc/trace-seller@0.5.0-alpha.0` | **Live** | Only workspace package depending on `@breeztech/breez-sdk-spark@0.29.0`. |
| `packages/trace-seller/src/wallet/sparkWallet.ts` | Effect v4 `SparkWalletService` | **Live** | `makeBreezSparkWalletLayer`, `makeSimulatedSparkWalletLayer`, `buildBitcoinOnlySparkConfig`, `DEFAULT_BREEZ_SPARK_API_KEY`, Bitcoin-only config sanitization (blocks stablecoins/tokens). |
| `packages/trace-seller/src/wallet/custody.ts` | Effect v4 `SeedCustody` | **Live** | `makeDiskSeedCustodyLayer`, `makeInMemorySeedCustodyLayer`, AES-256-GCM `EncryptedSeedEnvelopeV1`, macOS Keychain (`com.openagents.app.spark` / `seed-v1`) + Linux `secret-tool` + `0600` file fallback. |
| `packages/trace-seller/src/wallet/bip39Nip06.ts` + `bip39Words.ts` | Pure-TS BIP-39 & NIP-06 crypto | **Live** | Zero third-party crypto deps (`node:crypto` PBKDF2-HMAC-SHA512 + BIP-32 + secp256k1). Exports `entropyToMnemonic12`, `generateBip39Mnemonic12`, `validateBip39Mnemonic`, `mnemonicToSeedBytes`, `deriveNip06AgentIdentity` (`m/44'/1237'/0'/0/0`), and `scrubBip39MnemonicsInText`. |
| `packages/trace-seller/src/wallet/nodeSqliteCompat.ts` | `better-sqlite3` → `node:sqlite` shim | **Live** | `BetterSqlite3OnNodeSqlite` + `installBetterSqliteNodeCompat`; handles nested transaction savepoints, `$param`/`:param` normalization, and `bigint` coercion without native C++ addons. |
| `apps/psionic-code/src/capabilities/traceSeller.live.ts` | Psionic Code capability bridge | **Gated off in v0.4** | Wires `SparkWalletService` + `SeedCustody` into Psionic Code behind `--conditions=psionic-trace-seller` and `__PSIONIC_FEATURE_TRACE_SELLER__` (deferred to `v0.5.0` in `385e6a9d9b`). |
| `apps/psionic-code/src/auth/openagentsAuth.ts` | Psionic Code cloud auth | **Live** | Stores OpenAgents OAuth/API tokens at `~/.openagents/psionic-code/auth.json` (`0600`), fallback `~/.openagents/cli/tokens/default`. Currently **separate** from `~/.openagents/wallet/seed-v1.enc`. |
| `packages/shared/src/sovereign-identity.ts` | Shared Effect Schemas | **Live** | NIP-98 (`kind: 27235`), NIP-AGENT (`kind: 30187`), NIP-ATIF (`kind: 3198/3199`) owner-encrypted bundles. Browser-safe, intentionally excludes payment/Lightning fields. |

### 2.2 Wire Schemas & Third-Party Protos Still on `origin/main`

| Path | Contract / Schema | Purpose |
| --- | --- | --- |
| `protocols/proto/coax-native/wallet-rpc-v1.json` | `openagents.desktop.wallet-rpc.v1` | Loopback wallet RPC status/receipt contract (`ready`, `quoted`, `sent`, `refused_by_user`, `refused_by_policy`, daily limits). Explicitly forbids seeds/private keys on wire. |
| `protocols/proto/nostr/wallet-backup-v1.json` | `openagents.wallet-backup.v1` | NIP-VAULT RFC 8785 (JCS) encrypted seed backup format (`entropy`: 32 or 64 lowercase hex chars = 128-bit or 256-bit BIP-39 entropy; `recovery` + `passkey-prf` + optional `nostr` slots). |
| `protocols/proto/auth/nostr-custody-pq-v2.json` | `openagents.nostr.custody-pq.v2` | Hybrid X25519 + ML-KEM-768 + XChaCha20-Poly1305 outer envelope for NIP-17/NIP-59 custody messages (`#14312`). |
| `protocols/proto/third_party/lightninglabs/` | LND, Loop, Taproot Assets `v0.8.0` `.proto` | Archived Lightning Labs gRPC protobuf definitions (Taproot Assets, Universe, AssetWallet, Mint, RFQ, TapChannel, Loop). |

### 2.3 Extracted / Removed Artifacts (Recoverable via Git History or Sibling Repos)

In Wave 3 of the Psionic Code monorepo refocus (`fb89358cb6`, 2026-12-17, `#14815`), standalone Coax runtimes were extracted to `OpenAgentsInc/coax-runtime`, mobile clients to `OpenAgentsInc/mobile-archive`, and the following wallet trees were removed from `origin/main` (all recoverable via `git show fb89358cb6^:<path>`):

- `packages/wallet/` (`@openagentsinc/wallet` — Effect v4 `WalletService`, `SparkDriver`, `policyWasm.ts`, `custody.ts`, and Tear MBT/DST tests `walletService.tear.ts` / `walletService.dst.ts`).
- `runtime/pay/` (`wallet-core.coax` `#authority` spend-policy kernel + dual wasm32/C11 build + `oa-spark-bridge` CLI + `pylon-settle`).
- `packages/agent/src/wallet/` and `packages/agent/src/sovereign/` (mainnet FROST Spark settlement & NIP-VAULT custody).
- `packages/ui/src/wallet/` (feature-flagged `/mesh/wallet` UI).
- `apps/ios/` (`SparkWallet.swift` + Breez Spark XCFramework) and `apps/android/` (`SparkWallet.kt` + UniFFI).
- Pure-Coax Bitcoin/Lightning reference libraries live in the public `OpenAgentsInc/coax` submodule pinned at `vendor/coax`.

---

## 3. Complete Chronological History of Bitcoin Wallets in OpenAgents

Across pre-Nuke (`0b401561a0^`) and post-Nuke (`0b401561a0..origin/main`) history, OpenAgents has iterated through **eight eras** (416+ wallet/bitcoin/spark/lightning commits post-Nuke alone, plus pre-Nuke Rust/GCE history documented in `135a881319` and `90ae2804bb`):

| Era | Period | Stack / Backend | Key Commits / Issues | Outcome & Key Lessons |
| --- | --- | --- | --- | --- |
| **1. Hosted Lightning** | 2023-12 → 2024-02 | Voltage LND, LNbits, Alby (L402) | Episodes 037, 042, 062–070 | GPUtopia high-frequency payouts overloaded hosted LNbits; proved micro-payouts need off-band batching or Spark-style statechains. |
| **2. Early Breez / Spark (Rust)** | 2024-12 → 2026-05 | Breez SDK + early Spark wallets (Onyx, web wallet, Nexus treasury) | `#845`, `#1016`, Episodes 143–214 | Adopted Spark specifically to avoid managing Lightning liquidity/channels for end users. |
| **3. Self-Hosted Mainnet Nodes + MDK** | 2026-02 → 2026-07 | GCE `oa-bitcoind` (Bitcoin Core 30.2, archival `txindex=1`), `oa-lnd` (v0.20.1-beta), `nexus-ldk-mainnet-1` (LDK Server), Maestro Symphony, MoneyDevKit (`lightning-js`) | `73a084962d`, `#4504`, `135a881319` | `oa-lnd` and `nexus-ldk-mainnet-1` swept & deleted 2026-07-30 after moving treasury to MDK; **`oa-bitcoind` archival mainnet node was kept running** as a synced chain source. Immortal public regtest sandbox (`bitcoind` + CLN) added 2026-08-07. |
| **4. Dual Rust Wallets & Unified 12-Word Seed (`IDR-00`)** | 2026-09 → 2026-10 | `crates/wallet` (`ldk-node` + Esplora) + `crates/spark-wallet` (`breez-sdk-spark` `0.26.0`), `x402_spark.rs` | `135a881319`, `fc539974a8`, `a42b0ed43e`, `90ae2804bb`, `#11995`, `#11999` | Froze the **single 12-word BIP-39 entropy contract (`IDR-00`)** deriving both NIP-06 Nostr identity and Spark wallet. Built `x402_spark` paying (fee cap, invoice-derived idempotency, preimage check). Identified two crucial limits: (1) Spark BOLT11 invoices use the LSP's shared payee node (incompatible with NIP-X402 exclusive-receiver rule), and (2) handing raw mnemonic entropy to linked worker machines also leaks the user's Nostr identity. |
| **5. Post-Nuke Pure-Coax Books & Apple Breez XCFramework** | 2026-10-27 → 2026-11-27 | Coax Bitcoin/Lightning books (BIP-340/341, MuSig2, FROST, Silent Payments, BIP-39+NIP-06 Ch. 121), macOS/iOS `SparkWallet.swift` + Breez XCFramework, `wallet-rpc-v1.json` | `0b401561a0`, `8c263aa6cf`, `0f13d03f06`, `90dd5adb36`, `a11fdbefd7`, `c4ee34190b`, `7e4e03ee4d`, `92fb5163c7` | Implemented first-principles Bitcoin cryptography in Coax (`#authority`), linked native Breez XCFramework on macOS/iOS, fixed Spark `TransferId` UUID normalization. On **2026-11-27** (`92fb5163c7`), owner removed sats/Spark Wallet UI from OpenAgents v1.0 web/iOS/Desktop (USD credits only in v1.0 UI). |
| **6. Coax `#authority` + Effect v4 `@openagentsinc/wallet` Stack** | 2026-12-08 → 2026-12-10 | `wallet-core.coax` (wasm32 + C11) + `@openagentsinc/wallet` (`@breeztech/breez-sdk-spark@0.28.4`) + `oa-spark-bridge` + Tear MBT/DST | `8420f89458`, `a2deff9691`, `664832841f`, `49a7ff67aa`, `df581cc0fa`, `e315f47461`, `e9f4c85cb7` | Unified architecture: pure `#authority` Coax spend policy compiled to wasm32/C11, wrapped by Effect v4 `WalletService` + Node `SparkDriver`, bridged to CLI (`oa-spark-bridge`) and Electron `app.asar`. Tear MBT/DST (`e9f4c85cb7`) caught a real `activeSends` concurrency leak in `makeFakeSparkDriver` where JS `try/finally` missed `Effect.fail`. |
| **7. Sovereign Mainnet Settlement, Spark `0.29.0` Fixes, & Wave 3 Extraction** | 2026-12-15 → 2026-12-17 | Mainnet Spark settlement + NIP-VAULT custody + `breez-sdk-spark@0.29.0` + `node:sqlite` compat → Wave 3 removal | `904441c1b6`, `78de94f355`, `fb89358cb6` | Proved real mainnet Spark/Lightning settlement with idempotent resume and solved the Node 22 `node:sqlite` + `0.29.0` `PaymentRequest` union incompatibilities (`78de94f355`). Two days later, Wave 3 (`fb89358cb6`) removed `packages/wallet`, `runtime/pay`, `apps/ios`, `apps/android`, and `better-sqlite3` to refocus the monorepo on Psionic Code. |
| **8. Trace Seller Embedded Spark Wallet in Psionic Code** | 2026-12-18 → 2026-12-19 | `packages/trace-seller/src/wallet/` (`@breeztech/breez-sdk-spark@0.29.0`) + `apps/psionic-code/src/capabilities/traceSeller.live.ts` | `bed8bef862`, `16d9dbf1be`, `b13ee09c83`, `385e6a9d9b` | Ported the Effect v4 `SparkWalletService`, `SeedCustody`, pure-TS `bip39Nip06.ts`, and `nodeSqliteCompat.ts` back into the monorepo for ATIF v2.0 trace sales. Gated behind `--conditions=psionic-trace-seller` and postponed to Psionic Code `v0.5.0` in `385e6a9d9b`. |

---

## 4. Technical Audit of Current Code (`packages/trace-seller/src/wallet/`)

### 4.1 What Works Well and Should Be Preserved

1. **Zero-dependency BIP-39 & NIP-06 implementation (`bip39Nip06.ts` + `bip39Words.ts`):**
   - Pure TypeScript over `node:crypto` (`pbkdf2Sync(..., 2048, 64, "sha512")`, HMAC-SHA512 BIP-32 child derivation, secp256k1 point multiplication).
   - Derives `Nip06AgentIdentity` at `m/44'/1237'/0'/0/0` from the exact same mnemonic passed into Breez Spark `connect({ seed: { type: "mnemonic", mnemonic, passphrase } })`.
   - Includes `scrubBip39MnemonicsInText` to redact 12/24-word English BIP-39 sequences from logs and outputs (`[REDACTED:bip39_mnemonic]`).
2. **Defense-in-depth Keychain + AES-256-GCM Seed Custody (`custody.ts`):**
   - Effect v4 `Context.Service` (`SeedCustody`) with `makeDiskSeedCustodyLayer` and `makeInMemorySeedCustodyLayer`.
   - Uses macOS Keychain (`security` CLI, service `com.openagents.app.spark`, account `seed-v1`), Linux `secret-tool`, or `0600` machine-key fallback to wrap the AES-256-GCM `EncryptedSeedEnvelopeV1` stored with atomic write-rename (`0700` dir / `0600` file).
   - Reusing the exact Keychain coordinates (`com.openagents.app.spark` / `seed-v1`) and `~/.openagents/wallet/seed-v1.enc` means **existing OpenAgents / Trace Seller seeds unlock automatically with zero migration**.
3. **Bitcoin-Only Config Sanitization (`buildBitcoinOnlySparkConfig` in `sparkWallet.ts`):**
   - Strips token/stablecoin fields so the wallet stays strictly Bitcoin/Lightning/Spark (`AGENTS.md` Bitcoin-only money invariant).
   - Carries the committed `DEFAULT_BREEZ_SPARK_API_KEY` (explicitly permitted in `AGENTS.md` Secrets section).
4. **Effect v4 Layer Abstraction & Deterministic Simulator (`sparkWallet.ts`):**
   - `SparkWalletService` cleanly separates live Breez SDK (`makeBreezSparkWalletLayer`) from in-memory multi-wallet testing (`makeSimulatedSparkHub` + `makeSimulatedSparkWalletLayer`).
5. **Native-Addon-Free SQLite Shim (`nodeSqliteCompat.ts`):**
   - Bridges `@breeztech/breez-sdk-spark`'s internal `better-sqlite3` storage assumptions onto Node's built-in `node:sqlite`, eliminating C++ node-gyp build failures across platforms.

### 4.2 Gaps & Technical Debt Found in Current Code

| # | Gap | Current State in `packages/trace-seller/src/wallet/` | Required Fix for Full Psionic Code Wallet |
| --- | --- | --- | --- |
| 1 | **Outdated Breez SDK (`0.29.0`)** | Pinned to `@breeztech/breez-sdk-spark@0.29.0` (2026-11-27). | Upgrade to **`0.32.0`** (2026-12-16) and adapt breaking API changes (§5). |
| 2 | **Coupled to `trace-seller` & `v0.5.0` gate** | Wallet code lives inside `packages/trace-seller/` and is compiled out of `psionic-code` `v0.4.x`. | Extract to standalone **`packages/wallet/` (`@openagentsinc/wallet`)** consumed by both `apps/psionic-code` and `packages/trace-seller`. |
| 3 | **12-word only entropy helpers** | `bip39Nip06.ts` exports `entropyToMnemonic12` / `generateBip39Mnemonic12` (128-bit) only; no `mnemonicToEntropy` round-trip or 256-bit (24-word) generation. | Add bidirectional `entropyToMnemonic` (128/256-bit) + `mnemonicToEntropy` to support 12- & 24-word imports and lossless `wallet-backup-v1.json` NIP-VAULT backups. |
| 4 | **Narrow payout surface** | Only wraps status, BOLT11 invoice create/pay, Spark address, sync, and basic payment listing. | Expose full Breez Spark capabilities: on-chain Bitcoin deposit address, `listUnclaimedDeposits` / `claimDeposit` / `refundDeposit`, cooperative on-chain withdrawal, Spark-to-Spark send, LNURL-pay/withdraw/auth, Lightning Address check/register, `fetchHtlcPayments`, fiat rates, and `recoverFunds`. |
| 5 | **No spend-policy `#authority` guardrails** | `payBolt11Invoice` has no per-tx cap, rolling daily cap, fee-ratio cap, invoice-derived idempotency store, or interactive human approval gate. | Restore deterministic spend policy (per-tx cap, daily rolling window, max fee sats/bps, invoice-hash idempotency, explicit TTY/TUI approval for agent spends) inspired by `wallet-core.coax` (`a2deff9691`) & `wallet-rpc-v1.json`. |
| 6 | **Missing Tear MBT/DST regression suite** | Only basic Vitest unit tests exist (`packages/trace-seller/tests/trace-seller.test.ts`); `walletService.tear.ts` / `walletService.dst.ts` from `e9f4c85cb7` were deleted in Wave 3. | Restore Tear MBT + DST suites (`failOnLeakedTimers: true`) to prevent concurrent-send/double-spend/timer-leak regressions. |
| 7 | **Bun standalone binary (`--compile`) compatibility unproven** | `nodeSqliteCompat.ts` targets Node 22 `node:sqlite`, and `@breeztech/breez-sdk-spark/nodejs/index.js` dynamically `require()`s `./storage/index.cjs` + loads a 12.85 MB `.wasm` file relative to `__dirname`. | Implement a **`bun:sqlite`-backed custom Breez `Storage`/`TreeStore`** adapter + explicit WASM asset embedding/resolution and smoke-test `bun build --compile` across platforms. |
| 8 | **Split identity files & Windows custody** | `openagentsAuth.ts` lives at `~/.openagents/psionic-code/auth.json`; wallet lives at `~/.openagents/wallet/seed-v1.enc`; `custody.ts` lacks Windows DPAPI wrapping for `win32-x64`. | Unify seed lookup (default `~/.openagents/wallet/seed-v1.enc`, env override `OPENAGENTS_WALLET_DIR`), add Windows DPAPI/Credential Manager wrapper, and integrate `scrubBip39MnemonicsInText` into Psionic Code's global output/ATIF scrubber. |

---

## 5. Breez Spark SDK Upgrade Analysis: `0.29.0` → `0.32.0`

Verified against `npm view @breeztech/breez-sdk-spark` and `github.com/breez/spark-sdk` releases (`0.29.0` on 2026-11-30 → `0.31.0` / `0.32.0` on 2026-12-16).

### 5.1 Breaking Changes Requiring Code Updates

1. **BOLT11 Receive `description` is now a tagged `Bolt11InvoiceDescription` (PR #1408, `0.32.0`):**
   - **Before (`0.29.0`):** `sparkWallet.ts` passes a bare string:
     ```ts
     paymentMethod: {
       type: "bolt11Invoice",
       description: params.description ?? "OpenAgents Trace Seller payout",
       amountSats: params.amountSats,
     }
     ```
   - **After (`0.32.0`):** Wrap plain text descriptions in the `memo` variant (or pass `descriptionHash` for custom LNURL-pay endpoints):
     ```ts
     paymentMethod: {
       type: "bolt11Invoice",
       description: {
         type: "memo",
         description: params.description ?? "OpenAgents payment",
       },
       amountSats: params.amountSats,
     }
     ```
2. **Unreachable Spark Operators / LSP Now Throw `NetworkError` with a `.kind` Discriminant (PR #1463 & #1474, `0.32.0`):**
   - Previously surfaced as generic `SparkError` (often handled via fragile substring checks).
   - **Migration:** Inspect `error.kind` (never match error message text) and map directly into Effect v4 `Data.TaggedError` variants:
     - `SparkNetworkError` (transient — eligible for bounded `Schedule.exponential` retry on read/sync/quote operations, NEVER blind retry on un-keyed sends)
     - `SparkInsufficientFundsError`, `SparkPolicyDeniedError`, `SparkInvalidInputError`, `SparkSdkError` (non-retryable).
3. **`checkLightningAddressAvailable` Parameter Rename (`0.32.0`):**
   - Named parameter changed from `req` to `request` (verify exact TS binding signature in `breez_sdk_spark_wasm.d.ts` after bumping to `0.32.0`).

### 5.2 High-Value Features Gained in `0.29.0` → `0.32.0`

- **Description hash on BOLT11 invoices (`0.32.0`, PR #1408):** Allows Psionic Code / OpenAgents agents to serve spec-compliant LNURL-pay endpoints directly.
- **HTLC payment lookup by payment hash (`fetchHtlcPayments`, `0.29.0`):** Enables conditional escrow and hash-locked agent work settlement.
- **Fixed sats floor in deposit claim fee ceiling (`0.32.0`, PR #1407):** Protects small on-chain UTXO deposits from excessive claim fees.
- **LNURL address ownership verification (`0.32.0`, PR #1368):** Cryptographic proof of Lightning Address control.
- **Self-transfer conversion events, Orchestra token routing & faster Lightning bridge pickup (`0.32.0`, PR #1428/#1450/#1479):** Keep Bitcoin-only enforcement via `buildBitcoinOnlySparkConfig` while benefiting from faster Lightning pickup and cleaner payment-hash tracking (`PR #1455`).
- **Hardened Rust/WASM core (`0.32.0`, PR #1444/#1446/#1448/#1452/#1470):** Type-safe amounts/statuses, leaf-selection parity tests, terminal-offset paging fix, secret redaction in Debug logs, and `boltz-client` removal (`PR #1413`).
- **Passkey user ID on sign-in (`0.32.0`, PR #1389) & Mt Pelerin buy-Bitcoin (`PR #1424`):** Useful future hooks for NIP-VAULT passkey-PRF recovery and optional fiat on-ramp.

### 5.3 Carry-Forward Invariants from `0.28.4` → `0.29.0` (Already Learned in `78de94f355`)

Do **not** regress fixes proven in `78de94f355`:
- Preserve `0.29.0+` `PaymentRequest` tagged union handling on `prepareSendPayment` / `sendPayment`.
- Preserve idempotent mainnet startup/resume (do not fail if Spark storage already exists or operators return already-claimed states).
- Re-verify `nodeSqliteCompat.ts` against `0.32.0`'s WASM storage calls (both Node 22+ and Bun).

---

## 6. Architecture Plan: Building Breez Spark into Psionic Code with Shared Entropy

### 6.1 Package Topology (Zero Duplication)

```text
packages/wallet/                     (@openagentsinc/wallet — new standalone Effect v4 package)
├── src/
│   ├── entropy.ts                   # Pure-TS BIP-39 (128/256-bit), mnemonicToEntropy, NIP-06 (m/44'/1237'/0'/0/0),
│   │                                # HKDF-SHA256 domain-separated subkeys, mnemonic scrubber
│   ├── bip39Words.ts                # 2048-word BIP-39 English wordlist
│   ├── custody.ts                   # SeedCustody Effect Service (macOS Keychain, Linux secret-tool,
│   │                                # Windows DPAPI, AES-256-GCM ~/.openagents/wallet/seed-v1.enc, NIP-VAULT export/import)
│   ├── policy.ts                    # Pure deterministic SpendPolicy kernel (per-tx cap, rolling 24h cap,
│   │                                # max fee sats & %, allowlist, invoice-hash idempotency ledger)
│   ├── sparkDriver.ts               # @breeztech/breez-sdk-spark@0.32.0 adapter (Bolt11InvoiceDescription,
│   │                                # typed .kind error mapping, Bitcoin-only config, full wallet methods)
│   ├── storage/
│   │   ├── nodeSqliteCompat.ts      # Node 22+ built-in node:sqlite bridge
│   │   └── bunSqliteStorage.ts      # Native bun:sqlite Breez Storage + TreeStore for compiled binaries
│   ├── walletService.ts             # High-level Effect v4 WalletService composing Custody + Policy + SparkDriver
│   └── simulator.ts                 # In-memory deterministic SparkHub + FakeSparkDriver for tests & Tear MBT
└── tests/
    ├── entropy.test.ts              # Official BIP-39 + NIP-06 + wallet-backup-v1.vectors.json parity tests
    ├── walletService.tear.ts        # Tear Effect 4 MBT suite (concurrent sends, policy caps, idempotency, retries)
    └── walletService.dst.ts         # Vitest DST export (failOnLeakedTimers: true)

packages/trace-seller/               # Thin consumer of @openagentsinc/wallet (deletes duplicated src/wallet/)
apps/psionic-code/
└── src/
    ├── capabilities/
    │   ├── wallet.types.ts          # #capabilities/wallet contract
    │   ├── wallet.live.ts           # Live @openagentsinc/wallet wiring (CLI, TUI, tools, secret scrubber)
    │   └── wallet.disabled.ts       # Zero-overhead stub for pure-offline local-psionic purity builds
    └── ...
```

### 6.2 Unified "Same Entropy" Key Hierarchy (`IDR-00` Continuity)

One canonical BIP-39 entropy root (`16 bytes` / 12 words by default, or `32 bytes` / 24 words on import) stored **once** in `~/.openagents/wallet/seed-v1.enc` (wrapped via OS Keychain `com.openagents.app.spark` / `seed-v1`):

```text
                      ┌─────────────────────────────────────────┐
                      │  Canonical BIP-39 Entropy (128/256-bit) │
                      │  Stored ONLY in seed-v1.enc (AES-GCM +  │
                      │  OS Keychain); NEVER in env/logs/ATIF   │
                      └───────────────────┬─────────────────────┘
                                          │ PBKDF2-HMAC-SHA512 (2048 rounds)
                                          ▼
                                 64-byte BIP-39 Seed
                   ┌──────────────────────┼──────────────────────┐
                   ▼                      ▼                      ▼
      ┌────────────────────────┐ ┌────────────────────┐ ┌─────────────────────────┐
      │ Breez Spark SDK 0.32.0 │ │ Nostr Identity     │ │ Local Domain Subkeys    │
      │ { type: "mnemonic" }   │ │ NIP-06 BIP-32      │ │ HKDF-SHA256(seed, info) │
      │                        │ │ m/44'/1237'/0'/0/0 │ │                         │
      │ • Spark L2 balance     │ │ • npub1... pubkey  │ │ • NIP-ATIF owner trace  │
      │ • BOLT11 send/receive  │ │ • NIP-98 HTTP auth │ │   encryption            │
      │ • On-chain BTC deposit │ │ • NIP-AGENT 30187  │ │ • NIP-VAULT backup wrap │
      │   & coop withdrawal    │ │ • Trace Seller auth│ │   (wallet-backup-v1)    │
      │ • LNURL / LN Address   │ │                    │ │                         │
      └────────────────────────┘ └────────────────────┘ └─────────────────────────┘
```

**Critical Security & Custody Rules:**
1. **Zero Entropy Duplication:** Psionic Code must **not** generate a second mnemonic at `~/.openagents/psionic-code/`. It resolves `~/.openagents/wallet/seed-v1.enc` (respecting `OPENAGENTS_WALLET_DIR`), so existing Trace Seller / OpenAgents CLI / NIP-06 identities and Spark balances automatically unify.
2. **Never Leak Entropy to Models, Subagents, or ATIF Logs:** Wire `scrubBip39MnemonicsInText` (plus `nsec1...` and hex seed patterns) into Psionic Code's global tool-result and trajectory scrubber. Tool calls never receive or return mnemonics or private keys; recovery phrases are only printed on explicit interactive TTY `psionic-code wallet backup --reveal` with confirmation.
3. **Remote / Headless Worker Isolation (Future Phase 2):** As flagged in the 2026-10-17 audit (`90ae2804bb`), never copy raw root mnemonic entropy onto untrusted remote workers or CI boxes (doing so leaks the user's Nostr identity alongside the wallet). Use Breez SDK `connectWithSigner` / `ExternalSigners` or dedicated sub-account index / scoped spending allowances for remote agent hosts.
4. **Separate SQLite DB per Network:** Keep Breez Spark state under `~/.openagents/wallet/spark-data/<network>/` (`bitcoin` vs `regtest`) so regtest development can never corrupt mainnet state.

### 6.3 Solving Bun Single-File Binary & Purity Constraints in `apps/psionic-code`

Psionic Code ships 5 standalone Bun-compiled binaries (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`) verified by `verify-local-bundle.ts` and `verify-cloud-bundle.ts`:

1. **Compile-Time Capability Gate (`#capabilities/wallet`):**
   - Follow the proven `src/capabilities/{cloud,delegates,tbench,traceSeller}.{types,live,disabled}.ts` pattern in `apps/psionic-code/package.json` `#imports`.
   - `local-psionic` pure-offline builds resolve `#capabilities/wallet` → `wallet.disabled.ts` (zero Breez WASM, zero Spark network endpoints, `verify:purity` passes untouched).
   - Full `psionic-code` builds (and `trace-seller` builds) resolve `#capabilities/wallet` → `wallet.live.ts`.
2. **Lazy Initialization & WASM Packaging (12.85 MB):**
   - Never eagerly import `@breeztech/breez-sdk-spark` at CLI boot — keep `psionic-code --version` / chat startup unaffected (<50ms). Dynamically load the Spark driver only on first wallet command/tool invocation.
   - Because `breez_sdk_spark_wasm_bg.wasm` (12.85 MB) is loaded via `fs.readFileSync(path.join(__dirname, 'breez_sdk_spark_wasm_bg.wasm'))` inside the Node CJS entry, package it explicitly in `apps/psionic-code/scripts/build-npm.ts` either as a Bun embedded asset (`import wasmPath from ".../breez_sdk_spark_wasm_bg.wasm" with { type: "file" }`) or as a co-located file in each platform npm package (`bin/breez_sdk_spark_wasm_bg.wasm`), verified on macOS, Linux, and Windows.
3. **Native `bun:sqlite` Storage Adapter:**
   - Inside compiled Bun binaries, implement Breez SDK's `Storage` and `TreeStore` interfaces directly on Bun's built-in `bun:sqlite` (avoiding `node:sqlite` experimental flag differences and CJS `require('./storage/index.cjs')` bundling quirks in `@breeztech/breez-sdk-spark/nodejs/index.js`). Keep `nodeSqliteCompat.ts` for Node.js workspace tests and non-Bun consumers.

### 6.4 Psionic Code UX Surfaces (CLI, TUI, and Policy-Gated Agent Tools)

1. **CLI Commands (`psionic-code wallet <subcommand>`):**
   - `wallet init [--import]` — initialize or import 12/24-word BIP-39 mnemonic into OS Keychain + `seed-v1.enc`, printing derived `npub` and Spark address (never echoing imported words to history/logs).
   - `wallet status` / `wallet balance` — synced Spark + pending + unclaimed deposit sats, network, `npub`, Spark address, Lightning address, daily policy budget remaining.
   - `wallet receive [--bolt11 --amount-sats N --memo TEXT | --spark | --onchain]` — generate BOLT11 invoice (`Bolt11InvoiceDescription` `memo`), Spark address, or Bitcoin L1 deposit address.
   - `wallet send <destination> [--amount-sats N] [--max-fee-sats F] [--dry-run]` — `prepareSendPayment` quote first, show exact amount + fee sats, require confirmation unless `--yes` within policy cap.
   - `wallet history [--limit N]` — recent sends/receives with payment hash, preimage, fee, status.
   - `wallet deposits` / `wallet claim <txid:vout>` / `wallet refund <txid:vout> <btc-addr>` — manage on-chain BTC deposits cleanly.
   - `wallet backup [--format nip-vault]` — export encrypted `openagents.wallet-backup.v1` JCS blob (or interactive TTY recovery verification).
2. **Interactive TUI Slash Commands:**
   - `/wallet` (concise status summary: balance, `npub`, Spark address, remaining daily spend cap)
   - `/wallet receive [sats] [memo]`
   - `/wallet send <invoice-or-address> [sats]` (triggers interactive approval modal before signing)
   - `/wallet history`
3. **Agent Tools (Dynamic Tool Catalog, Strict Spend Policy):**
   - **Read-only (`auto`-safe):** `wallet_status`, `wallet_receive`, `wallet_history`, `wallet_prepare_send` (quote-only, zero funds moved).
   - **Mutating (`wallet_send`):** Always checks `SpendPolicy`:
     - Default policy: `enabled: false` for autonomous spend until explicitly configured by the user (or interactive approval required for every spend), plus hard `maxPerTxSats`, `maxDailySats`, `maxFeeSats` / `maxFeeBps`, and invoice-hash idempotency (preventing double-pay on LLM retries!).
     - Emits structured receipts matching `protocols/proto/coax-native/wallet-rpc-v1.json`.

---

## 7. Recommended Execution Sequence & Verification Gates

1. **Phase 1 — Extract `@openagentsinc/wallet` & Upgrade Breez SDK `0.29.0` → `0.32.0`:**
   - Move `packages/trace-seller/src/wallet/` into `packages/wallet/`, bump `@breeztech/breez-sdk-spark` to `0.32.0`, update `Bolt11InvoiceDescription` (`memo`/`descriptionHash`), `NetworkError` `.kind` mapping, and `checkLightningAddressAvailable({ request })`.
   - Add 128/256-bit `entropyToMnemonic`/`mnemonicToEntropy`, full wallet operations (`claimDeposit`, `refundDeposit`, on-chain send, LNURL, Lightning Address, `fetchHtlcPayments`), and deterministic `SpendPolicy`.
   - Re-point `packages/trace-seller` to `@openagentsinc/wallet` and verify `pnpm check:packages && pnpm test:packages`.
2. **Phase 2 — Restore Tear MBT/DST + Official Derivation Vectors:**
   - Port and expand `walletService.tear.ts` and `walletService.dst.ts` from `e9f4c85cb7` into `packages/wallet/tests/`, register in `scripts/tear-runner.mjs`, and verify `pnpm test:tear && pnpm test:tear:dst && pnpm test:tear:pins:check`.
   - Verify byte-exact BIP-39 / NIP-06 / `wallet-backup-v1.vectors.json` parity so existing seeds derive identical `npub` and Spark addresses.
3. **Phase 3 — Integrate `#capabilities/wallet` into `apps/psionic-code` & Solve Bun Binary Packaging:**
   - Implement `bunSqliteStorage.ts` + lazy WASM asset loading for `apps/psionic-code/scripts/build-npm.ts`.
   - Wire CLI `psionic-code wallet ...`, TUI `/wallet`, policy-gated agent tools, and `scrubBip39MnemonicsInText` into Psionic Code.
   - Verify `pnpm --dir apps/psionic-code check && pnpm --dir apps/psionic-code test:local && pnpm --dir apps/psionic-code test:cloud && pnpm --dir apps/psionic-code verify:purity`.
4. **Phase 4 — Real End-to-End Regtest & Compiled Binary Verification (Done = Real Thing Works):**
   - Run real Breez SDK `0.32.0` regtest flow from a **compiled `psionic-code` binary** (`wallet init` → `wallet status` → `wallet receive` → fund/pay → `wallet history` → `wallet send` → verify NIP-06 `npub` matches same entropy) before declaring the wallet shipped.
