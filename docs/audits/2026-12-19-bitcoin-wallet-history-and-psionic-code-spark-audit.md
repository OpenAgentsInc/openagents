# Audit: Bitcoin Wallet History, Current Repo State, Breez Spark SDK Upgrade (`0.29.0` → `0.32.0`), and Psionic Code Shared-Entropy Integration

- **Date:** 2026-12-19 (revised with `OpenAgentsInc/nostr-effect` reuse audit)
- **Scope:** Full audit of `origin/main`, git commit history (pre-Nuke `0b401561a0^` through `origin/main`), and `OpenAgentsInc/nostr-effect` (`~/work/nostr-effect`, `origin/main` @ `46548d3`), covering every Bitcoin and Lightning wallet implementation, custody/entropy contract, Nostr NIP-06/signer stack, protocol schema, and Breez Spark SDK integration, followed by an upgrade assessment (`@breeztech/breez-sdk-spark` `0.29.0` → `0.32.0`) and a revised architectural plan for integrating a full Breez Spark Bitcoin wallet into **Psionic Code** (`apps/psionic-code/`) using the **same BIP-39 entropy**.
- **Repository baseline:** `origin/main` at `2026-12-19` (`385e6a9d9b` — Psionic Code `v0.4.0-rc.1`, Trace Seller gate postponed to `v0.5.0`).
- **Companion historical docs on `origin/main`:**
  - `docs/audits/2026-12-08-breez-spark-sdk-integration-audit.md`
  - `docs/architecture/2026-12-08-breez-spark-coax-effect-architecture.md`
  - `docs/auth/wallets-and-custody.md`
  - `docs/data/04-psionic-code-trace-broker-mvp-spec.md`

---

## 1. Executive Summary

OpenAgents has built, shipped, audited, and retired **eight distinct Bitcoin/Lightning wallet generations** across three years (December 2023 – December 2026), progressing from hosted Voltage/LNbits/Alby L402 experiments → self-hosted mainnet `bitcoind`/`lnd`/`ldk-server` GCE infrastructure → dual Rust `ldk-node` + `breez-sdk-spark` (`0.26.0`) → pure-Coax Bitcoin/Lightning libraries and macOS/iOS Breez XCFramework → the Coax `#authority` `wallet-core.coax` + Effect v4 `@openagentsinc/wallet` (`0.28.4` → `0.29.0`) stack → Wave 3 monorepo refocus extraction (`fb89358cb6`) → and finally an embedded Effect v4 Breez Spark wallet inside `packages/trace-seller/` (`16d9dbf1be`).

**Five high-signal findings for building the Bitcoin wallet into Psionic Code right now:**

1. **A live Effect v4 Breez Spark wallet + shared BIP-39/NIP-06 entropy stack ALREADY exists on `origin/main` inside `packages/trace-seller/src/wallet/`.**
   - It is pinned to `@breeztech/breez-sdk-spark@0.29.0` (published 2026-11-27) and already wired into `apps/psionic-code/src/capabilities/traceSeller.live.ts`.
   - However, it is currently **trapped behind the `v0.5.0` Trace Seller compile-time gate** (`--conditions=psionic-trace-seller` / `__PSIONIC_FEATURE_TRACE_SELLER__`, postponed from `v0.4.0` in `385e6a9d9b`), and only exposes a narrow payout subset rather than a full Bitcoin wallet.
2. **Breez SDK Spark is now at `0.32.0` (published 2026-12-16) with three breaking API changes that directly hit our `0.29.0` code.**
   - `bolt11Invoice` receive `description` changed from `string` to a tagged `Bolt11InvoiceDescription` (`Memo` / `DescriptionHash`), unreachable operators/LSP now surface typed `NetworkError` with a `.kind` discriminant instead of `SparkError`, and `checkLightningAddressAvailable` renamed `req` → `request`.
3. **Our earlier Wave 2/3 Effect v4 `@openagentsinc/wallet` + `wallet-core.coax` `#authority` spend-policy + Tear MBT/DST test suite was deleted in Wave 3 (`fb89358cb6`), not ported into `packages/trace-seller`.**
   - Extracting a clean `packages/wallet/` (`@openagentsinc/wallet`) package should combine the live `packages/trace-seller/src/wallet/` Effect v4 Spark + NIP-06 + `node:sqlite` compat work with the recovered spend-policy guardrails, idempotency keys, and Tear MBT/DST tests from `664832841f`, `a2deff9691`, `78de94f355`, and `e9f4c85cb7`.
4. **Psionic Code's 5-platform standalone Bun binary (`bun build --compile`) is the single biggest packaging constraint — and it has a clean solution.**
   - `@breeztech/breez-sdk-spark/nodejs` loads a **12.85 MB WASM module** (`breez_sdk_spark_wasm_bg.wasm`) and relies on CJS dynamic `require` storage globals plus a `better-sqlite3` API shim (`nodeSqliteCompat.ts`). Integrating cleanly into Psionic Code requires (a) a `#capabilities/wallet` compile-time boundary that preserves `local-psionic` offline purity, (b) a native `bun:sqlite`-backed Breez `Storage`/`TreeStore` adapter alongside the Node `node:sqlite` shim, and (c) lazy WASM loading so core CLI startup stays sub-50ms.
5. **`OpenAgentsInc/nostr-effect` ALREADY implements OpenAgents' `#9092` NIP-06 identity + zero-leak `LocalSignerPort` — do not reinvent it, modernize and pull it in.**
   - Inspected `~/work/nostr-effect` (`origin/main` @ `46548d3`, 2026-08-04; npm `0.0.13` published 2026-07-20): `nostr-effect/nip06` and `nostr-effect/identity` already export `OPENAGENTS_LEGACY_IDENTITY_PROFILE` (`openagents.legacy_unified_nostr_spark.v1`), `NIP06_ACCOUNT_PATH` (`m/44'/1237'/0'/0/0`), `deriveOpenAgentsLegacyNostrAccount`, `IdentityKeys`, and `LocalKeySigner` (`LocalSignerPort` with NIP-01 signing, NIP-44 encrypt/decrypt, NIP-98 HTTP auth, buffer zeroing, and zero raw-key exposure) built on audited `@scure/bip39`, `@scure/bip32`, and `@noble/curves`.
   - Pulling it in lets us **delete the hand-rolled BIP-39/BIP-32/Bech32 implementation** (`packages/trace-seller/src/wallet/bip39Nip06.ts` + 2048-word `bip39Words.ts`), after a targeted refresh in `nostr-effect` (`effect@4.0.0-beta.94` → `^4.2.0`, moving server-only `postgres` out of mandatory root dependencies, exposing `mnemonicToEntropy`/`entropyToMnemonic`, and cutting `0.1.0`). Explicitly **exclude** `nostr-effect`'s `CashuWalletService` (Cashu violates OpenAgents' Bitcoin-only money rail rule).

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

## 6. `OpenAgentsInc/nostr-effect` Reuse & Modernization Audit (`~/work/nostr-effect`)

Before building new BIP-39 / NIP-06 / Nostr signer / encryption code inside `packages/wallet/`, we audited `https://github.com/OpenAgentsInc/nostr-effect` (`~/work/nostr-effect`, `origin/main` at `46548d3`, last commit `2026-08-04`; latest npm release `nostr-effect@0.0.13` published `2026-07-20`, with **11 unreleased commits** on `origin/main`).

### 6.1 What Already Exists and Should Be Reused (Do Not Reinvent)

| `nostr-effect` Export / File | Capabilities Already Built & Tested | Replaces / Unlocks in `@openagentsinc/wallet` & Psionic Code |
| --- | --- | --- |
| `nostr-effect/nip06` (`src/core/Nip06.ts`) | Wraps audited `@scure/bip39@1.5.4` + `@scure/bip32@1.6.2` + `@noble/curves@1.8.1`. Exports `DERIVATION_PATH` (`m/44'/1237'`), `NIP06_ACCOUNT_PATH` (`m/44'/1237'/0'/0/0`), `OPENAGENTS_LEGACY_IDENTITY_PROFILE` (`openagents.legacy_unified_nostr_spark.v1`), `generateSeedWords(128 \| 256)`, `validateWords`, `normalizeMnemonic`, `privateKeyFromSeedWords`, `accountFromSeedWords`, `deriveOpenAgentsLegacyNostrAccount`, `extendedKeysFromSeedWords`, `accountFromExtendedKey`. | **Replaces hand-rolled BIP-39/BIP-32/secp256k1 in `packages/trace-seller/src/wallet/bip39Nip06.ts` and the duplicated 2048-word `bip39Words.ts`.** Zero Effect runtime imports in this subpath. |
| `nostr-effect/identity` & `nostr-effect/signer` (`src/core/IdentityKeys.ts`, `src/core/LocalSigner.ts`) | Built explicitly for OpenAgents `#9092` sovereign identity: `IdentityKeys.fromOpenAgentsLegacyMnemonic`, `IdentityKeys.fromMnemonic`, `IdentityKeys.generate`, `LocalKeySigner` with private `#secretKey`, caller buffer `.fill(0)` zeroing, `dispose()`, and narrow `LocalSignerPort` (`getPublicKey`, `signEvent`, `nip44Encrypt`, `nip44Decrypt`, `createHttpAuthToken`, `toPublicManifest`) that **never exposes mnemonic/nsec/seed**. | Gives Psionic Code and Trace Seller a clean, zero-leak Nostr signing capability from the **exact same mnemonic entropy** as Breez Spark. |
| `nostr-effect/nip19` | Bech32 `npub` / `nsec` / `nprofile` / `nevent` encoding & decoding. | Replaces hand-rolled bech32 encoder in `bip39Nip06.ts`. |
| `nostr-effect/nip44` + `src/services/Nip44Service.ts` | Spec-verified NIP-44 v2 encryption (tested against official `src/services/nip44.vectors.json`). | Self-encryption / peer-encryption for `openagents.wallet-backup.v1` NIP-VAULT relay backups and encrypted agent messages. |
| `nostr-effect/nip98` (`src/core/Nip98.ts`) | NIP-98 HTTP Auth header signing (already integrated into `LocalSignerPort.createHttpAuthToken`). | Replaces bespoke HTTP auth signing for Trace Seller and OpenAgents relay/API endpoints. |
| `nostr-effect/nip49` (`src/core/Nip49.ts`) | Password-encrypted private key export/import (`ncryptsec1...`). | Optional secondary Nostr key export format without writing scrypt/XChaCha20 crypto by hand. |
| `nostr-effect/nip59` (`src/core/Nip59.ts`, hardened in `c71647f` & `46548d3`) | Gift-wrapped private envelopes with verified unwrap provenance (on `origin/main`, unreleased in `0.0.13`). | Private payment receipts / agent-to-agent messages. |
| `nostr-effect/nip47` & `nostr-effect/nip57` | Nostr Wallet Connect (NWC) client/protocol types & Lightning Zap event builders. | Future Phase 2+ interoperability (expose Psionic Code Spark wallet over NWC or send/verify Zaps) without reinventing event schemas. |
| `nostr-effect/openagents-drafts` | OpenAgents NIP-SA / NIP-AC / NIP-SKL / NIP-TRN kind constants. | Shared Nostr kind constants across OpenAgents packages. |

### 6.2 What Is Outdated or Must Be Fixed Before Pulling Into `openagents`

`nostr-effect` has not been touched since **2026-08-04** (~4.5 months old). Pulling `nostr-effect@0.0.13` verbatim has four concrete issues we should resolve first:

1. **Effect v4 Beta Drift (`4.0.0-beta.94` vs `openagents`'s `4.2.0`):**
   - `nostr-effect` pins `"effect": "4.0.0-beta.94"` (and `typescript@6.0.3`, `vite-plus@0.2.4`), whereas `openagents` locks `effect: 4.2.0` via root `pnpm-workspace.yaml` `overrides` (with `typescript@^5.9.0`, `vite-plus@1.10.0`).
   - While pure crypto subpaths (`nostr-effect/nip06`, `nostr-effect/identity`, `nostr-effect/signer`, `nostr-effect/nip19`, `nostr-effect/nip44`, `nostr-effect/nip49`, `nostr-effect/nip98`) have **zero `effect` imports** and work immediately, the Effect services (`src/services/*`, `src/client/*`, `src/core/Errors.ts`) need a dependency bump to `effect: ^4.2.0` and full `pnpm run verify` check in `nostr-effect`.
2. **Server-Only Dependencies in Root `dependencies` (`postgres`, `ws`):**
   - `nostr-effect/package.json` lists `"postgres": "3.4.9"` and `"ws": "8.21.1"` as mandatory root `dependencies` (added in July 2026 for its Cloud Run Postgres relay host) and publishes raw `.ts` source files (`"main": "src/index.ts"`).
   - Pulling `postgres` into `packages/wallet` and `apps/psionic-code` is unnecessary bloat and risks bundler issues in standalone Bun binaries. Move `postgres` (and relay-only server deps) to `optionalDependencies` or a separate package/subpath boundary in `nostr-effect`.
3. **Missing Raw Entropy Round-Trip (`mnemonicToEntropy` / `entropyToMnemonic`):**
   - `src/core/Nip06.ts` already imports `@scure/bip39`, but only exports `generateSeedWords`, `validateWords`, and seed derivation — not `mnemonicToEntropy` / `entropyToMnemonic` (needed for lossless 128/256-bit `openagents.wallet-backup.v1` NIP-VAULT envelopes) or HKDF-SHA256 domain subkeys.
   - Add `mnemonicToEntropy` and `entropyToMnemonic` to `nostr-effect/nip06` (5 lines wrapping `@scure/bip39`), and keep OpenAgents-specific HKDF domain subkeys + `scrubBip39MnemonicsInText` (reusing `@scure/bip39/wordlists/english` instead of a 2048-word copy) inside `@openagentsinc/wallet`.
4. **Unreleased Hardening + Explicitly Excluded Modules:**
   - The 11 commits after `0.0.13` include important NIP-59 gift-wrap verification hardening (`c71647f`, `46548d3`), so cut a new release (`nostr-effect@0.1.0` or `0.0.14`) after the Effect 4.2 + `postgres` cleanup rather than pinning stale `0.0.13`.
   - **Explicitly exclude:** `src/client/CashuWalletService.ts` (Cashu ecash is forbidden by `AGENTS.md` — OpenAgents uses Bitcoin/Lightning/Spark only) and `src/relay/*` (server-side relay).

---

## 7. Revised Architecture Plan: Building Breez Spark into Psionic Code with Shared Entropy

### 7.1 Package Topology (Zero Duplication, Reusing `nostr-effect`)

```text
OpenAgentsInc/nostr-effect (refreshed → 0.1.0, effect@^4.2.0, postgres optional)
  ├── nostr-effect/nip06             # Canonical BIP-39 / BIP-32 / NIP-06 + mnemonicToEntropy / entropyToMnemonic
  ├── nostr-effect/identity          # IdentityKeys (OPENAGENTS_LEGACY_IDENTITY_PROFILE)
  ├── nostr-effect/signer            # LocalSignerPort / LocalKeySigner (NIP-01, NIP-44, NIP-98, buffer zeroing)
  └── nostr-effect/{nip19,nip44,nip49,nip59,nip47,nip57}

packages/wallet/                     (@openagentsinc/wallet — new standalone Effect v4 package)
├── src/
│   ├── entropy.ts                   # Thin adapter over nostr-effect/{nip06,identity,signer} +
│   │                                # HKDF-SHA256 domain-separated subkeys + mnemonic scrubber
│   │                                # (uses @scure/bip39 English wordlist; deletes hand-rolled bip39Nip06.ts)
│   ├── custody.ts                   # SeedCustody Effect Service (macOS Keychain, Linux secret-tool,
│   │                                # Windows DPAPI, AES-256-GCM ~/.openagents/wallet/seed-v1.enc,
│   │                                # openagents.wallet-backup.v1 NIP-VAULT export/import via nostr-effect/nip44)
│   ├── policy.ts                    # Pure deterministic SpendPolicy kernel (per-tx cap, rolling 24h cap,
│   │                                # max fee sats & %, allowlist, invoice-hash idempotency ledger)
│   ├── sparkDriver.ts               # @breeztech/breez-sdk-spark@0.32.0 adapter (Bolt11InvoiceDescription,
│   │                                # typed .kind error mapping, Bitcoin-only config, full wallet methods)
│   ├── storage/
│   │   ├── nodeSqliteCompat.ts      # Node 22+ built-in node:sqlite bridge
│   │   └── bunSqliteStorage.ts      # Native bun:sqlite Breez Storage + TreeStore for compiled binaries
│   ├── walletService.ts             # High-level Effect v4 WalletService composing Custody + Policy +
│   │                                # SparkDriver + nostr-effect LocalSignerPort
│   └── simulator.ts                 # In-memory deterministic SparkHub + FakeSparkDriver for tests & Tear MBT
└── tests/
    ├── entropy.test.ts              # Byte-exact parity: nostr-effect NIP-06 === legacy bip39Nip06.ts +
    │                                # official BIP-39 & wallet-backup-v1.vectors.json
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

### 7.2 Unified "Same Entropy" Key Hierarchy (`IDR-00` Continuity)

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
      │ Breez Spark SDK 0.32.0 │ │ nostr-effect       │ │ Local Domain Subkeys    │
      │ { type: "mnemonic" }   │ │ IdentityKeys       │ │ HKDF-SHA256(seed, info) │
      │                        │ │ m/44'/1237'/0'/0/0 │ │                         │
      │ • Spark L2 balance     │ │ • npub1... pubkey  │ │ • NIP-ATIF owner trace  │
      │ • BOLT11 send/receive  │ │ • LocalSignerPort  │ │   encryption            │
      │ • On-chain BTC deposit │ │ • NIP-44 / NIP-98  │ │ • NIP-VAULT backup wrap │
      │   & coop withdrawal    │ │ • NIP-59 / NIP-47  │ │   (wallet-backup-v1)    │
      │ • LNURL / LN Address   │ │ • Trace Seller auth│ │                         │
      └────────────────────────┘ └────────────────────┘ └─────────────────────────┘
```

**Critical Security & Custody Rules:**
1. **Zero Entropy Duplication:** Psionic Code must **not** generate a second mnemonic at `~/.openagents/psionic-code/`. It resolves `~/.openagents/wallet/seed-v1.enc` (respecting `OPENAGENTS_WALLET_DIR`), so existing Trace Seller / OpenAgents CLI / NIP-06 identities and Spark balances automatically unify.
2. **Never Leak Entropy to Models, Subagents, or ATIF Logs:** Pass callers the narrow `LocalSignerPort` from `nostr-effect/identity` (which zeroes caller key buffers and never exposes `mnemonic`/`nsec`), and wire `scrubBip39MnemonicsInText` (plus `nsec1...` and hex seed patterns) into Psionic Code's global tool-result and trajectory scrubber. Recovery phrases are only printed on explicit interactive TTY `psionic-code wallet backup --reveal` with confirmation.
3. **Remote / Headless Worker Isolation (Future Phase 2):** As flagged in the 2026-10-17 audit (`90ae2804bb`), never copy raw root mnemonic entropy onto untrusted remote workers or CI boxes (doing so leaks the user's Nostr identity alongside the wallet). Use Breez SDK `connectWithSigner` / `ExternalSigners` or dedicated sub-account index / scoped spending allowances for remote agent hosts.
4. **Separate SQLite DB per Network:** Keep Breez Spark state under `~/.openagents/wallet/spark-data/<network>/` (`bitcoin` vs `regtest`) so regtest development can never corrupt mainnet state.

### 7.3 Solving Bun Single-File Binary & Purity Constraints in `apps/psionic-code`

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

### 7.4 Psionic Code UX Surfaces (CLI, TUI, and Policy-Gated Agent Tools)

1. **CLI Commands (`psionic-code wallet <subcommand>`):**
   - `wallet init [--import]` — initialize or import 12/24-word BIP-39 mnemonic into OS Keychain + `seed-v1.enc`, printing derived `npub` and Spark address (never echoing imported words to history/logs).
   - `wallet status` / `wallet balance` — synced Spark + pending + unclaimed deposit sats, network, `npub`, Spark address, Lightning address, daily policy budget remaining.
   - `wallet receive [--bolt11 --amount-sats N --memo TEXT | --spark | --onchain]` — generate BOLT11 invoice (`Bolt11InvoiceDescription` `memo`), Spark address, or Bitcoin L1 deposit address.
   - `wallet send <destination> [--amount-sats N] [--max-fee-sats F] [--dry-run]` — `prepareSendPayment` quote first, show exact amount + fee sats, require confirmation unless `--yes` within policy cap.
   - `wallet history [--limit N]` — recent sends/receives with payment hash, preimage, fee, status.
   - `wallet deposits` / `wallet claim <txid:vout>` / `wallet refund <txid:vout> <btc-addr>` — manage on-chain BTC deposits cleanly.
   - `wallet backup [--format nip-vault]` — export encrypted `openagents.wallet-backup.v1` JCS blob (using `nostr-effect/nip44`, or interactive TTY recovery verification).
2. **Interactive TUI Under-Rail Balance & `/wallet` Screen:**
   - **Under-rail sats balance indicator:** Replace the duplicate `"enter steer · opt+enter queue"` hint in the right slot under the composer rail (`apps/psionic-code/src/tui/layout.ts` `footerRightText`, which duplicated `BUSY_COMPOSER_PLACEHOLDER` inside the composer input box) with a compact clickable Bitcoin sats balance badge (`₿ 12,500 sats` / `₿ 0 sats` / `₿ wallet` when uninitialized).
   - **Click or `/wallet` to open the interactive Wallet modal (`apps/psionic-code/src/tui/modals/walletModal.ts`):** Clicking directly on the under-rail sats badge (`onMouseDown`) or running `/wallet` opens the full tabbed Wallet screen (`Overview | Receive | Send | History | Policy`), supporting:
     - Wallet initialization / 12-word mnemonic import & backup view, instant cached balance display + live Spark sync
     - **Receive:** BOLT11 Lightning invoice (with amount + memo), Spark address, and Bitcoin on-chain deposit address (`bc1...`) with one-key clipboard copy
     - **Send / Withdraw:** BOLT11 Lightning invoice, Lightning Address / LNURL-pay, Spark address, and **Bitcoin on-chain withdrawals** (`bc1...` / `1...` / `3...`) with confirmation speed selector (`fast | medium | slow`), live fee quote preview (`prepareSendPayment`) before confirmation, and deterministic idempotency
     - **History & Deposits:** Scrollable transaction list (Lightning, Spark, On-chain Deposits & Withdrawals) plus unclaimed on-chain deposit claiming
     - **Policy:** User-configurable agentic spend guardrails (`autoApproveMaxSats`, `maxSingleSendSats`, `dailySpendLimitSats`, `allowOnchainWithdraw`)
   - **Headless / inline slash subcommands:** `/wallet`, `/wallet balance`, `/wallet receive [lightning|spark|onchain] [sats] [memo]`, `/wallet send <destination> [sats]`, `/wallet history`, `/wallet init`.
3. **Agent Tools (Dynamic Tool Catalog, Strict Spend Policy):**
   - **Read-only (`auto`-safe):** `wallet_balance`, `wallet_receive`, `wallet_history`, `wallet_claim_deposits` (and `wallet_send` with `dry_run: true` for quote-only fee preview, zero funds moved).
   - **Mutating (`wallet_send`):** Always enforces `SpendPolicy` (`maxSingleSendSats`, `dailySpendLimitSats`, `allowOnchainWithdraw`, deterministic idempotency) and requires interactive human approval when `amountSats > autoApproveMaxSats` (default `0` sats = always ask!), refreshing the TUI under-rail balance immediately upon settlement.

---

## 8. Revised Execution Sequence & Verification Gates

0. **Phase 0 — Modernize & Release `OpenAgentsInc/nostr-effect` (`0.0.13` → `0.1.0`):**
   - In `~/work/nostr-effect`: upgrade `effect` (`4.0.0-beta.94` → `^4.2.0`), move server-only `postgres` (and relay server deps) out of mandatory root `dependencies` into `optionalDependencies`, export `mnemonicToEntropy` / `entropyToMnemonic` from `src/core/Nip06.ts` & `src/wrappers/nip06.ts`, verify `pnpm run verify` passes, and publish `nostr-effect@0.1.0` (including the 11 unreleased `origin/main` commits).
1. **Phase 1 — Extract `@openagentsinc/wallet` & Upgrade Breez SDK `0.29.0` → `0.32.0`:**
   - Move `packages/trace-seller/src/wallet/` into `packages/wallet/`, depend on `nostr-effect@0.1.0` and `@breeztech/breez-sdk-spark@0.32.0`.
   - Replace hand-rolled `bip39Nip06.ts` + `bip39Words.ts` with `nostr-effect/nip06`, `nostr-effect/identity`, `nostr-effect/signer`, `nostr-effect/nip19`, `nostr-effect/nip44`, and `nostr-effect/nip98`, proving byte-exact parity against existing `deriveNip06AgentIdentity` test vectors before removing the old file.
   - Update Breez Spark driver for `0.32.0`: `Bolt11InvoiceDescription` (`memo`/`descriptionHash`), `NetworkError` `.kind` mapping, `checkLightningAddressAvailable({ request })`, plus full wallet operations (`claimDeposit`, `refundDeposit`, on-chain send, LNURL, Lightning Address, `fetchHtlcPayments`) and deterministic `SpendPolicy`.
   - Re-point `packages/trace-seller` to `@openagentsinc/wallet` and verify `pnpm check:packages && pnpm test:packages`.
2. **Phase 2 — Restore Tear MBT/DST + Official Derivation Vectors:**
   - Port and expand `walletService.tear.ts` and `walletService.dst.ts` from `e9f4c85cb7` into `packages/wallet/tests/`, register in `scripts/tear-runner.mjs`, and verify `pnpm test:tear && pnpm test:tear:dst && pnpm test:tear:pins:check`.
   - Verify byte-exact BIP-39 / NIP-06 (`nostr-effect/nip06`) / `wallet-backup-v1.vectors.json` parity so existing seeds derive identical `npub` and Spark addresses.
3. **Phase 3 — Integrate `#capabilities/wallet` into `apps/psionic-code` & Solve Bun Binary Packaging:**
   - Implement `bunSqliteStorage.ts` + lazy WASM asset loading for `apps/psionic-code/scripts/build-npm.ts`.
   - Wire CLI `psionic-code wallet ...`, TUI `/wallet`, policy-gated agent tools, `LocalSignerPort`, and `scrubBip39MnemonicsInText` into Psionic Code.
   - Verify `pnpm --dir apps/psionic-code check && pnpm --dir apps/psionic-code test:local && pnpm --dir apps/psionic-code test:cloud && pnpm --dir apps/psionic-code verify:purity`.
4. **Phase 4 — Psionic Code Terminal UI Wiring (Under-Rail Sats Balance + `/wallet` Modal):**
   - Replace the duplicate `"enter steer · opt+enter queue"` footer right-slot text under the composer rail with a clickable `₿ <amount> sats` balance badge (`footerRightText` / `walletBalanceText` with `onMouseDown` → open `/wallet`).
   - Ship the tabbed `/wallet` interactive TUI modal (`Overview | Receive | Send | History | Policy`) wired through `modalDispatcher.ts` and `commandRegistry.ts` supporting Lightning invoices, Spark addresses, and on-chain Bitcoin deposits & withdrawals (`fast`/`medium`/`slow` fee quotes + explicit send confirmation).
   - Keep Frame #1 startup latency unaffected by reading cached `~/.openagents/wallet/state.json` synchronously on boot and lazy-syncing Breez Spark in the background.
5. **Phase 5 — Programmatic Agentic Chat Wallet Tools (`wallet_balance`, `wallet_receive`, `wallet_send`, `wallet_history`, `wallet_claim_deposits`):**
   - Register deferred built-in wallet tools in `toolSurfaceAssembler.ts` + `systemone/toolSurface.ts` + `tui/renderers/` with `SpendPolicy` guardrails and interactive approval gating for money-moving `wallet_send` calls, refreshing the TUI under-rail sats badge immediately after settlement.
6. **Phase 6 — Real End-to-End Verification (Done = Real Thing Works):**
   - Verify real Breez Spark SDK wallet creation, Spark/on-chain address & BOLT11 generation, policy enforcement, TUI under-rail sats badge & click-to-open `/wallet` modal flows, and programmatic agent tool execution across `packages/wallet` and `apps/psionic-code`.
