# Cross-Platform Breez Spark Integration Architecture (Coax + EffectTS)

- **Date:** 2026-12-08
- **Baselines Inspected:**
  - `openagents`: `00428666f1` (`origin/main`)
  - `coax` (`~/work/coax` / `vendor/coax`): `168fcf1`
  - `psionic` (`~/work/psionic` / `vendor/psionic`): `3f6fa462`
- **Companion Historical Audit:** [`docs/audits/2026-12-08-breez-spark-sdk-integration-audit.md`](../audits/2026-12-08-breez-spark-sdk-integration-audit.md)
- **v1.0 UI Boundary (`AGENTS.md`):** OpenAgents v1.0 product UI remains strictly **USD credits only** (owner mandate, 2026-11-27). Phases 0–3 of this architecture (Coax policy compilation, `@openagentsinc/wallet` Effect package, headless Pylon/CLI/daemon settlement, and loopback RPC) ship cleanly with zero v1.0 UI exposure; user-facing wallet UI mounts only after an explicit post-v1.0 owner unlock.

---

## 1. Executive Decision

**Architecture: One Coax `#authority` Policy Brain, One Effect v4 Package (`@openagentsinc/wallet`), Thin Platform-Native Breez Spark Drivers.**

Instead of re-implementing wallet rules in TypeScript, Swift, and Kotlin—or coupling our apps directly to Breez's Rust/UniFFI/Node types—we split the wallet into **four strict layers**:

1. **Layer 1 — Unified Coax `#authority` Policy Core (`runtime/pay/wallet-core.coax`):** Aggregates our already-verified money, BOLT11, x402, PQ custody, and Psionic 3-leg settlement policies into **one** Coax umbrella compiled from a single source to **two** zero-dependency artifacts:
   - **`wallet-policy.wasm` (`wasm32`)** for Node.js, Electron Main (macOS/Linux/Windows), Web/PWA, and Cloud servers—eliminating native N-API C++ build pain across OSes.
   - **`liboa_wallet_policy.a` + `wallet-policy.h` (C11)** for iOS (`apps/ios/ios-app.coax`), Android NDK/JNI (`liboa_wallet_policy.so`), `apps/cli/`, `apps/daemon/`, and native Psionic binaries.
2. **Layer 2 — Platform-Native Breez Spark Drivers (exactly ONE file per runtime imports the SDK):**
   - **macOS, Linux, Windows Desktop (Electron Main) + CLI + Daemon + Pylon + Cloud Server:** `@breeztech/breez-sdk-spark/nodejs` (`v0.26.1+`). One cross-platform Node driver replaces four retired implementations (`SparkWallet.swift`, `spark-sdk.sh`, `spark-settle-helper.swift`, and `coax/web/api/spark/wallet.cjs`).
   - **iOS:** `breez-sdk-spark-swift` xcframework behind `SparkBridgeHost.swift` wired into `MobileBridgeHost.swift` (`oa.mobile.bridge.v1`).
   - **Android:** Breez Kotlin/KMP `breez-sdk-spark` AAR behind `SparkBridgeHost.kt` wired into `MobileBridgeHost.kt` (`oa.mobile.bridge.v1`).
   - **Web (opt-in browser wallet):** `@breeztech/breez-sdk-spark/web` WASM (initialized via `await init()`).
3. **Layer 3 — `@openagentsinc/wallet` (New Shared Effect v4 Workspace Package):** Defines the `Context.Service` ports (`SparkDriver`, `WalletPolicy`, `SeedCustody`, `WalletLedger`), `Schema.TaggedError` taxonomy, deterministic UUIDv5 `TransferId` normalizer, single-flight payment semaphore, and Effect `Layer` implementations.
4. **Layer 4 — Shared `@effect/ui` Views & Loopback/Bridge Consumers:** One UI (`apps/web/` + `packages/ui/`) talks to a single Effect `WalletClient` service over Electron IPC (Desktop), `oa.mobile.bridge.v1` (iOS/Android), or in-tab WASM (Web). Electron Main also restores authenticated loopback `/v1/wallet/*` RPC (`openagents.desktop.wallet-rpc.v1`), immediately un-orphaning `apps/cli/wallet.coax`, `apps/cli/pylon-settle.coax`, and the bypass-immune `OA_PACK_WALLET` agent tools.

### Why Breez Spark Is a Swappable `Layer` (Not a Permanent Lock-In)
Our pure-Coax Bitcoin/Lightning libraries (`coax/lib/bitcoin/`, `coax/lib/crypto/`, `coax/lib/lightning/` — 56,490+ LOC of checked Coax) provide verified cryptography, script, Taproot, BIP-360 P2MR, BOLT 1–12 codecs, and FROST/MuSig2, **not yet** a mainnet-qualified node/LSP (see [`docs/research/bitcoin/2026-11-11-build-everything-audit.md`](../research/bitcoin/2026-11-11-build-everything-audit.md): mainnet storage engine, worker threads, channel crash safety, and penalty txs are still ahead). Putting Breez Spark strictly behind the Effect `SparkDriver` port means **swapping to our own Coax node later replaces one `Layer` (`SparkDriverLive` → `CoaxNodeDriverLive`) with zero changes to policy, UI, CLI, or Psionic settlement.**

---

## 2. Existing Primitives Reused Across All Three Repositories

| Repository | Existing Modules Reused Directly | Role in This Architecture |
| --- | --- | --- |
| **`openagents`** (`runtime/pay/`) | `wallet.coax`, `wallet-rpc.coax`, `wallet-policy.coax` (`wp_p2mr_sweep`), `wallet-backup.coax`, `wallet-balance-policy.coax`, `wallet-vault*.coax`, `lnaddr-policy.coax` | Send state machine (`Pay`), fee/limit gating, loopback RPC admission, Bitcoin-only MoonPay/Cash App checks, missing-Keychain non-zero balance codes, LNURL rules, and PQ BIP-360 `bc1z` exit sweep policy. |
| **`openagents`** (`protocols/bitcoin/`, `protocols/proto/`) | `protocols/bitcoin/explorer/quantum-exposure.coax`, `protocols/proto/coax-native/wallet-rpc-v1.json`, `protocols/nostr/nips/openagents/NIP-X402.md` | ECC-free PQ exposure classification (`QX_*`), registered loopback RPC wire schema, and `openagents:spark-receiver:1` x402 contract. |
| **`coax`** (`~/work/coax` / `vendor/coax`) | `coax/lib/lightning/invoice.coax` (`#authority`), `coax/lib/bitcoin/oneseed.coax`, `coax/lib/bitcoin/p2mr.coax`, `coax/lib/x402/x402.coax`, `coax/lib/nostr/vault-wallet-pq.coax`, `coax/web/wasm.sh` | **Independent Coax BOLT11 second-opinion parser & signature recovery** (`invoice.coax`), constant-time unified BIP-39 → NIP-06/BIP-84/BIP-86 derivation (`oneseed.coax`), BIP-360 `bc1z` encoding (`p2mr.coax`), zero-alloc x402 v2 codec (`x402.coax`), PQ backup slots, and C11→`wasm32` toolchain. |
| **`psionic`** (`~/work/psionic` / `vendor/psionic`) | `psionic/lib/peer/executor-settlement.coax` (101/101 mutants), `psionic/lib/peer/pay.coax` (438/438 mutants), `psionic/lib/peer/settled-feed.coax` (581/581 mutants) | Verdict-gated 3-leg (`WORKER` + `VALIDATOR` + `AUTHOR`, 25% royalty cap) escrow, rolling 24h UTC caps, default-OFF mainnet arming, `es_receipt_truthful`, and zero-secret NIP-PYLON kind `30201` reconciled feeds (`openagents.pylon-settlement.v1:` commitments). |
| **`openagents`** (EffectTS workspace) | `apps/desktop/src/main/{effectServices,effectErrors,localEncryptionKeyManager}.ts`, `apps/desktop/src/main/ipc/openagentsOsIpc.ts`, `apps/ios/Sources/MobileBridgeHost.swift`, `apps/android/.../MobileBridgeHost.kt` | Scoped `Context.Service` + `Layer.effect` + `Effect.acquireRelease`, `Schema.TaggedError` IPC serialization, cross-platform Electron `safeStorage` + HKDF-SHA256 encryption, `oa-signer` Unix socket, and 1:1 iOS/Android `oa.mobile.bridge.v1` RPC channel. |

---

## 3. The 4-Layer Cross-Platform Architecture

```text
┌─────────────────────────────────────────────────────────────────────────────┐
│  Layer 4: Shared UI & Callers (Zero SDK Imports, Zero Keys, Zero Policy)    │
│  • @effect/ui Wallet views (apps/web + packages/ui; post-v1 feature gate)   │
│  • apps/cli/wallet.coax & apps/cli/pylon-settle.coax                        │
│  • runtime/agent OA_PACK_WALLET (WalletStatus/Receive/Quote/Pay)            │
│  • Psionic Pylon workers & validators (cross-platform Linux/macOS/Windows)  │
└──────────────────┬─────────────────────────────┬────────────────────────────┘
                   │ Effect Schema RPC           │ Loopback Bearer HTTP
                   │ • Electron IPC (Desktop)    │ /v1/wallet/{status,receive,
                   │ • oa.mobile.bridge.v1       │   quote,pay} or CLI stdin/
                   │   (iOS & Android WebView)   │   stdout JSON (oa-spark-bridge)
┌──────────────────▼─────────────────────────────▼────────────────────────────┐
│  Layer 3: @openagentsinc/wallet (Shared Effect v4 Package)                  │
│  Services (Context.Service):                                                │
│  • WalletPolicy   — calls Layer 1 Coax #authority (WASM or C11)             │
│  • SparkDriver    — wraps Layer 2 platform Breez SDK (swappable Layer)      │
│  • SeedCustody    — platform Keychain / Keystore / safeStorage / SecretMgr  │
│  • WalletLedger   — append-only receipts + unknown-outcome reconciliation   │
│  Built-in Invariants:                                                       │
│  • Deterministic UUIDv5 TransferId normalizer (fixes #5185/#13922 forever)  │
│  • Single-flight send Semaphore(1) (prevents SplitLocked/TransferLocked)    │
│  • Second-opinion Coax BOLT11 verification (invoice.coax) before send       │
│  • Strict Bitcoin-only config builder (strips crossChain/USDB/rtSync)       │
└──────────────────┬───────────────────────────────────┬──────────────────────┘
                   │ Plain integers, enums,            │ Platform-native
                   │ public BOLT11 strings             │ Breez Spark SDK
                   │ (ZERO SECRETS CROSS BOUNDARY)     │ (1 file per OS)
┌──────────────────▼──────────────────┐  ┌─────────────▼──────────────────────┐
│  Layer 1: Coax #authority Core      │  │  Layer 2: Platform Spark Drivers   │
│  `runtime/pay/wallet-core.coax`     │  │                                    │
│  (#loads runtime/pay/*,             │  │  • Desktop (mac/lin/win) + CLI +   │
│   @coax/lightning/invoice.coax,     │  │    Pylon + Cloud Server:           │
│   @coax/bitcoin/p2mr.coax,          │  │    `@breeztech/breez-sdk-spark     │
│   @coax/x402/x402.coax,             │  │     /nodejs` (v0.26.1+)            │
│   @psionic/peer/{executor-          │  │  • iOS: `breez-sdk-spark-swift`    │
│    settlement,pay,settled-feed})    │  │    xcframework + `SparkBridgeHost` │
│                                     │  │  • Android: `breez-sdk-spark` KMP  │
│  Compiled from ONE source to:       │  │    AAR + `SparkBridgeHost.kt`      │
│  1. `wallet-policy.wasm` (wasm32)   │  │  • Web (opt-in):                   │
│     → Node / Electron / Web / Cloud │  │    `@breeztech/breez-sdk-spark/web`│
│  2. `liboa_wallet_policy.a` + `.h`  │  └────────────────────────────────────┘
│     → iOS / Android JNI / CLI /     │
│       Daemon / Psionic native       │
└─────────────────────────────────────┘
```

---

### 3.1 Layer 1: Unified Coax `#authority` Policy Core (`runtime/pay/wallet-core.coax`)

Create one thin umbrella `#authority` root (`runtime/pay/wallet-core.coax`) that `#load`s our existing tested Coax files and exports a stable, flat C ABI (`#export_c`) using only scalars, enum codes, and caller-owned byte slices (zero heap allocation, zero sockets, zero secrets):

| Exported Domain | Underlying Coax Module | Key `#export_c` Operations |
| --- | --- | --- |
| **Send & Buy State Machine** | `runtime/pay/wallet.coax` | `metaverse_wallet_may_send`, `metaverse_wallet_step`, `metaverse_wallet_sat_to_msat`, `metaverse_wallet_msat_up/down`, `metaverse_wallet_moonpay_page`, `metaverse_wallet_cashapp_page` |
| **Loopback RPC & Receipts** | `runtime/pay/wallet-rpc.coax` | `wallet_rpc_admit`, `wallet_rpc_http_status`, `wallet_rpc_writes_receipt`, `wallet_rpc_schema_version` |
| **Balance Observation** | `runtime/pay/wallet-balance-policy.coax` | `wb_admit_observation` (preserves distinct missing/locked/unreadable codes `2..5`, never collapses to `0`) |
| **Limits, Backup & PQ Sweep** | `runtime/pay/wallet-policy.coax`, `wallet-backup.coax`, `@coax/bitcoin/p2mr.coax` | `wp_store`, `wp_p2mr_sweep`, `metaverse_backup_card`, `metaverse_limit_local`, `p2mr_is_vartime` |
| **BOLT11 Second-Opinion Check** | `@coax/lightning/invoice.coax` | `oa_wallet_verify_bolt11` — independently parses Bech32 HRP (`INV_MAINNET`), amount in msat, expiry timestamp, payment hash, and recovers/verifies signature before any send proceeds |
| **x402 v2 Codec** | `@coax/x402/x402.coax` | `x402_read_required`, `x402_signature`, `x402_read_response` (`X402_MAINNET`, `X402_SPARK_PROFILE`) |
| **Psionic 3-Leg Settlement** | `@psionic/peer/{executor-settlement,pay,settled-feed}.coax` | `es_admit_payout`, `es_roll_period`, `es_admit_three_leg_split`, `es_receipt_truthful`, `vp_hold`, `vp_release` |

#### Dual-Target Build Pipeline (Zero Policy Drift)
1. **WASM Target (`packages/wallet/generated/wallet-policy.wasm`):**
   - Built via `coax c runtime/pay/wallet-core.coax --library --header` → `clang --target=wasm32-wasi -O2 -nostdlib -Wl,--no-entry -Wl,--export-dynamic` (using the exact LLVM + `wasm-ld` toolchain already provisioned by `vendor/coax/coax/web/toolchain.sh`).
   - Instantiated synchronously in `@openagentsinc/wallet` via standard `new WebAssembly.Instance(module)` with a tiny static linear-memory scratch region for string/byte views.
   - **Why WASM instead of N-API for Node/Electron?** Zero C++ compiler / `node-gyp` / ABI-mismatch pain across macOS arm64, Linux x64/arm64, and Windows x64; byte-identical artifact runs in Electron Main, Node CLI, Browser/PWA, and Cloud Run; sub-microsecond call latency.
2. **Native C11 Target (`liboa_wallet_policy.a` + `wallet-policy.h`):**
   - Linked into `apps/ios/ios-app.coax` (identical to how `apps/ios/generate.sh` already builds `Generated/gallery.{c,h}`), Android NDK (`liboa_wallet_policy.so` via a ~120-line JNI wrapper), `apps/cli/`, `apps/daemon/`, and native Psionic binaries.

---

### 3.2 Layer 2: Platform-Native Breez Spark Drivers

| Target Platform | Breez SDK Package | Host Runtime | Seed Custody Backend | Policy Artifact |
| --- | --- | --- | --- | --- |
| **macOS Desktop** (Electron) | `@breeztech/breez-sdk-spark/nodejs` (`v0.26.1+`) | Electron Main (`Node v22+`) | macOS Keychain (`com.openagents.app.spark` / `seed-v1` compat) or `DesktopLocalKeyManager` (`safeStorage`) | `wallet-policy.wasm` |
| **Linux Desktop** (Electron) | `@breeztech/breez-sdk-spark/nodejs` (`v0.26.1+`) | Electron Main (`Node v22+`) | `DesktopLocalKeyManager` (`safeStorage` libsecret/kwallet + HKDF-SHA256) or `oa-signer` Unix socket | `wallet-policy.wasm` |
| **Windows Desktop** (Electron) | `@breeztech/breez-sdk-spark/nodejs` (`v0.26.1+`) | Electron Main (`Node v22+`) | `DesktopLocalKeyManager` (`safeStorage` DPAPI + HKDF-SHA256) | `wallet-policy.wasm` |
| **iOS** (SwiftUI + WKWebView) | `breez-sdk-spark-swift` (`xcframework`, pinned exact tag + SHA-256) | `SparkBridgeHost.swift` → `MobileBridgeHost.swift` | iOS Keychain (`com.openagents.app.spark` / `seed-v1`, `AfterFirstUnlockThisDeviceOnly`, read/add-only) | `liboa_wallet_policy.a` |
| **Android** (Kotlin + WebView) | `breez-sdk-spark` Kotlin/KMP AAR (pinned exact version) | `SparkBridgeHost.kt` → `MobileBridgeHost.kt` | Android Keystore hardware AES-256-GCM (migrates `AndroidRetiredSparkSeed` if present) | `liboa_wallet_policy.so` (JNI) |
| **Web / PWA** (opt-in) | `@breeztech/breez-sdk-spark/web` (WASM) | Browser Web Worker | WebAuthn PRF / Breez Glow seedless-restore (`docs/web-log-in.md`) or phone-approved spend relay | `wallet-policy.wasm` |
| **CLI / Pylon / Cloud Server** | `@breeztech/breez-sdk-spark/nodejs` (`v0.26.1+`) | `oa-spark-bridge` (Node/Effect CLI) or Cloud Run `oa-spark` | Secret Manager / `OA_SPARK_MNEMONIC` env (in-memory only); `--ephemeral` allowed on `regtest`/`signet` only | `wallet-policy.wasm` |

#### Mandatory Config Invariants Enforced in Every Driver
Every driver constructs its SDK config through one shared helper that unconditionally enforces:
- **Bitcoin-only stripping:** `delete config.crossChainConfig`, `delete config.stableBalanceConfig`, `delete config.realTimeSyncServerUrl`.
- **x402 & Lightning correctness:** `preferSparkOverLightning = false` for x402 payers and server receivers (`defaultServerConfig("mainnet")` for servers; `defaultConfig("mainnet")` for user devices).
- **Deposit claim fee:** `networkRecommended + 1 sat/vB` (never unbounded).
- **Committed validation key:** Uses the owner-authorized Breez X.509 client validation certificate (`AGENTS.md`, Secrets), overridable via `BREEZ_API_KEY` / `SPARK_API_KEY` env for testing.
- **No SDK type leakage:** Raw Breez SDK objects (`Payment`, `PrepareSendPaymentResponse`, `SdkError`) NEVER cross out of Layer 2; they are mapped immediately into `Effect.Schema` domain records and `Schema.TaggedError` failures.

---

### 3.3 Layer 3: `@openagentsinc/wallet` (New Shared Effect v4 Package)

Following our repository conventions (`packages/@openagentsinc/*`, `effect@4.2.0`, `Context.Service`, `Layer.effect`, `Effect.acquireRelease`, `Schema.TaggedError`), add **`packages/wallet/` (`@openagentsinc/wallet`)**:

#### Core Effect Services & Error Contracts

```ts
import { Context, Effect, Schema } from "effect"

// 1. Typed Errors (strictly separating not-sent from outcome-unknown)
export class WalletNotSentError extends Schema.TaggedError<WalletNotSentError>()(
  "WalletNotSentError",
  { code: Schema.String, message: Schema.String, retryable: Schema.Boolean }
) {}

export class WalletOutcomeUnknownError extends Schema.TaggedError<WalletOutcomeUnknownError>()(
  "WalletOutcomeUnknownError",
  { idempotencyUuid: Schema.String, message: Schema.String }
) {}

export class WalletPolicyRefusedError extends Schema.TaggedError<WalletPolicyRefusedError>()(
  "WalletPolicyRefusedError",
  { verdict: Schema.String, httpStatus: Schema.Number, message: Schema.String }
) {}

export class WalletSeedCustodyError extends Schema.TaggedError<WalletSeedCustodyError>()(
  "WalletSeedCustodyError",
  { status: Schema.Literals(["missing", "locked", "unreadable", "unavailable"]), message: Schema.String }
) {}

// 2. Coax #authority Policy Port (backed by wallet-policy.wasm or native C11)
export class WalletPolicy extends Context.Service<
  WalletPolicy,
  {
    readonly verifyBolt11: (invoice: string) => Effect.Effect<VerifiedBolt11, WalletPolicyRefusedError>
    readonly maySend: (input: MaySendInput) => Effect.Effect<void, WalletPolicyRefusedError>
    readonly stepState: (state: PayState, event: PayEvent) => Effect.Effect<PayState>
    readonly admitRpcSpend: (req: RpcSpendCheck) => Effect.Effect<void, WalletPolicyRefusedError>
    readonly admitExecutorLeg: (req: ExecutorLegCheck) => Effect.Effect<ExecutorVerdict>
    readonly verifyP2mrSweep: (input: P2mrSweepInput) => Effect.Effect<void, WalletPolicyRefusedError>
  }
>()("@openagentsinc/wallet/WalletPolicy") {}

// 3. Swappable L2 Driver Port (Breez Spark today; Coax Node tomorrow)
export class SparkDriver extends Context.Service<
  SparkDriver,
  {
    readonly getBalance: () => Effect.Effect<BalanceObservation, WalletSeedCustodyError | WalletNotSentError>
    readonly sync: () => Effect.Effect<SyncSummary, WalletNotSentError>
    readonly receive: (req: ReceiveRequest) => Effect.Effect<ReceiveInvoice, WalletNotSentError>
    readonly prepareSend: (req: PrepareSendRequest) => Effect.Effect<PreparedQuote, WalletNotSentError>
    readonly sendPrepared: (
      quoteId: string,
      idempotencyUuid: string
    ) => Effect.Effect<SettledPayment, WalletNotSentError | WalletOutcomeUnknownError>
    readonly getPaymentByIdempotencyKey: (
      idempotencyUuid: string
    ) => Effect.Effect<PaymentLookupResult, WalletNotSentError>
    readonly exportExitState: () => Effect.Effect<Uint8Array, WalletNotSentError>
  }
>()("@openagentsinc/wallet/SparkDriver") {}
```

#### Five Hard-Won Guardrails Baked Into `@openagentsinc/wallet`
1. **Deterministic RFC-4122 UUIDv5 `TransferId` Normalizer (Permanently Fixes `#5185` & `#13922`):**
   - `normalizeSparkTransferId(raw: string): string` passes valid RFC-4122 UUIDs through unchanged and deterministically hashes any other string via `SHA-256("openagents.spark-idempotency.v1:" + raw)` into canonical lowercase UUIDv5 (`version = 5`, `variant = 0b10`).
   - Enforced at the `WalletService` boundary so no caller can ever trigger `SdkError.Generic("Invalid TransferId format")`.
2. **Single-Flight Send Semaphore (`Effect.makeSemaphore(1)`) + Leaf-Lock Protection:**
   - Every `prepareSend → sendPrepared` sequence acquires a per-wallet `Semaphore(1)` permit and enforces an explicit `Effect.timeoutFail` deadline (e.g., 45s) transitioning on timeout to `WalletOutcomeUnknownError` (`Pay.unknown`).
   - Prevents concurrent leaf selection storms (`SplitLocked` / `TransferLocked`, `TreeServiceError(InsufficientFunds)`).
3. **Unknown-Outcome Reconciliation Before Retry:**
   - Before calling `sendPrepared`, `WalletLedger` durably records `{ quoteId, idempotencyUuid, state: "sending", amountSats, feeSats }`.
   - On restart or timeout, `WalletService` resolves `Pay.unknown` strictly via `getPaymentByIdempotencyKey(idempotencyUuid)` or `PaymentSucceeded` events—**never** minting a second UUID or reporting failure prematurely.
4. **Coax BOLT11 Second-Opinion Verification:**
   - For every BOLT11 destination, `WalletPolicy.verifyBolt11(invoice)` (running `@coax/lightning/invoice.coax` inside `wallet-policy.wasm`) verifies mainnet `lnbc` HRP, exact millisatoshi amount, expiry, and payment hash independently of Breez's `parse()` before `WalletPolicy.maySend` admits the quote.
5. **Lifecycle Scoping (`Effect.acquireRelease`):**
   - `SparkDriverNodeLive` acquires the SDK connection inside `Layer.scoped` / `Effect.acquireRelease` and guarantees `sdk.disconnect()` + clean SQLite flush on app quit, Electron window close, or SIGTERM/SIGINT.

---

### 3.4 Layer 4: Cross-Platform Bridges, CLI, Agent Tools & Psionic Pylon Settlement

#### A. Electron Desktop (`apps/desktop/`)
- Register `WalletServiceLive` in `apps/desktop/src/main/effectServices.ts` (parallel to `DesktopLocalKeyManagerService` and `DesktopAuthManagerService`).
- Expose typed `wallet:*` handlers over Electron IPC (`serializeDesktopIpcError` in `apps/desktop/src/main/effectErrors.ts`).
- **Restore Loopback Wallet RPC (`openagents.desktop.wallet-rpc.v1`):** Serve authenticated `GET /v1/wallet/status` and `POST /v1/wallet/{receive,quote,pay}` on Desktop's loopback control server (`~/Library/Application Support/Coder/foreman-control.json` / XDG config path on Linux / `%APPDATA%` on Windows), gated by `WalletPolicy.admitRpcSpend` (`runtime/pay/wallet-rpc.coax`) + non-bypassable native Electron approval dialog (`dialog.showMessageBox` / approval sheet) + append-only JSONL receipts (`~/.openagents/wallet/receipts.jsonl`).
- **Immediate payoff:** Automatically un-orphans `apps/cli/wallet.coax` (`openagents wallet status|receive|quote|pay`) and `runtime/agent/core/{members,wire}.coax` (`OA_PACK_WALLET` bypass-immune `WalletPay`) across **macOS, Linux, and Windows**!

#### B. iOS & Android (`apps/ios/` & `apps/android/`)
- Both apps already render the shared `@effect/ui` SPA (`apps/web/`) over the 1:1 `oa.mobile.bridge.v1` JSON-RPC + event bus (`MobileBridgeHost.swift` and `MobileBridgeHost.kt`).
- Add one symmetric namespace—`wallet.status`, `wallet.receive`, `wallet.quote`, `wallet.pay`, `wallet.history`, `wallet.backupStatus`, `wallet.exportExit`—plus pushed `wallet.synced` / `wallet.paymentUpdated` events to both `MobileBridgeHost` implementations.
- **iOS (`SparkBridgeHost.swift`):** Imports `BreezSdkSpark` (`breez-sdk-spark-swift`), calls `liboa_wallet_policy.a` (built alongside `apps/ios/ios-app.coax`), reads existing `com.openagents.app.spark` / `seed-v1` Keychain entropy, and runs `exportUnilateralExitState` encrypted after each sync.
- **Android (`SparkBridgeHost.kt`):** Imports Breez's Kotlin/KMP AAR, calls `liboa_wallet_policy.so` via thin JNI, wraps entropy in Android Keystore hardware AES-256-GCM, and disconnects cleanly on `Lifecycle.Event.ON_STOP`.
- **Result:** One `@effect/ui` wallet UI in `packages/ui` + `apps/web` runs identically on macOS, Linux, Windows, iOS, Android, and Web!

#### C. Cross-Platform Psionic Executor Settlement (`oa-spark-bridge`)
- Replace the deleted macOS-only `apps/openagents-desktop/spark-settle-helper.swift` with **`packages/wallet/bin/oa-spark-bridge.ts`** (packaged as a small Node/Effect CLI helper staged alongside `openagents-swarm` / `psionic` via `apps/desktop/script/` or invoked by `apps/cli/pylon-settle.coax --wallet-bridge spark-helper`).
- Uses `@openagentsinc/wallet` (`SparkDriverNodeLive` + `wallet-policy.wasm` carrying `@psionic/peer/{executor-settlement,pay,settled-feed}.coax`).
- **Why this is a huge upgrade over Era 8:**
  - Runs natively on **Linux x86_64/arm64 (CUDA RTX 4080 / A100 Pylon nodes), macOS Apple Silicon, and Windows**—not macOS-only!
  - Preserves every Executor W4.3 mainnet safety invariant: default-OFF mainnet arming (`--arm-mainnet` **and** `OA_EXECUTOR_MAINNET_ARMED=1`), `OA_SPARK_MNEMONIC` in-memory only, `--ephemeral` refused on mainnet, rolling 24h UTC caps, 25% author royalty cap (`#13961`), UUIDv5 `TransferId` normalization, and zero-secret sanitized JSON output (`SHA-256("openagents.pylon-settlement.v1:<NET>:<PAYMENT_HASH>")`).
  - Uses **isolated per-pool Spark account numbers** (e.g., `account = 2+` or dedicated pool seed, never the user's personal spending wallet and never one overloaded global hot treasury!).

#### D. Server-Side x402 Receiver (`oa-spark`) & `name@openagents.com` LNURL
- Hosted server wallets (in `OpenAgentsInc/openagents.com` Cloud Run) consume the exact same `@openagentsinc/wallet` package with `SparkDriverNodeLive({ serverMode: true })` (`defaultServerConfig("mainnet")`, `preferSparkOverLightning = false`) and `wallet-policy.wasm` (`@coax/x402/x402.coax`, `runtime/pay/lnaddr-policy.coax`, `runtime/pay/wallet-policy.coax`).
- Standard exclusive-payee x402 sellers (where description-hash binding + exclusive node pubkey are required) remain on a dedicated LN node (`ldk-node` today, Coax LN node once qualified).

---

## 4. Seed Custody, Key Delegation & Post-Quantum Escape Hatch

### 4.1 Cross-Platform Seed Storage Contract

| Platform | Storage Mechanism | Key / Account Identifier | Backwards-Compatible? |
| --- | --- | --- | --- |
| **iOS** | Apple Keychain (`kSecClassGenericPassword`, `ThisDeviceOnly`, non-sync) | Service `com.openagents.app.spark`, Account `seed-v1` (16 or 32B BIP-39 entropy; read/add-only, zero overwrite) | **Yes** (100% compatible with Eras 7–8) |
| **macOS Desktop** | macOS Keychain via tiny Security.framework helper (for existing `seed-v1` reads) + Electron `DesktopLocalKeyManager` (`safeStorage` + HKDF-SHA256 `oa.wallet-seed.v1` subkey) | Reads `com.openagents.app.spark` / `seed-v1` first; stores new Desktop seeds wrapped under `~/.config/openagents/wallet-seed.enc` (`0600` atomic write) | **Yes** |
| **Linux / Windows Desktop** | `DesktopLocalKeyManager` (`apps/desktop/src/main/localEncryptionKeyManager.ts`: Electron `safeStorage` → libsecret/kwallet/DPAPI, or `scryptSync` headless fallback); `oa-signer` Unix socket on OpenAgents OS | `~/.config/openagents/wallet-seed.enc` (`0600`, AES-256-GCM under DLMK HKDF subkey `oa.wallet-seed.v1`) | Fresh cross-platform standard |
| **Android** | Android Keystore hardware-backed AES-256-GCM wrapping entropy in app-private storage (`0600`) | Alias `com.openagents.app.spark.seed-v1` (migrates `AndroidRetiredSparkSeed` once if found) | **Yes** |
| **Headless Pylon / Cloud** | Secret Manager / `OA_SPARK_MNEMONIC` env var (read once into memory, never logged or written to disk) | Per-pool / per-service secret | **Yes** |

### 4.2 Hardened Account Key Delegation (Zero Nostr Key Leakage)
Because OpenAgents derives both NIP-06 Nostr (`m/44'/1237'/0'/0/0`, `@coax/bitcoin/oneseed.coax`) and Spark (`m/8797555'/{account}'`) from the same 12 BIP-39 words:
- **Never transfer full 12-word mnemonic entropy to linked computers or agent runners.**
- Linked computers receive ONLY the hardened Spark account key `m/8797555'/1'` (via `connectWithSigner` / `DefaultSigner::from_master`) or an isolated sub-account (`account >= 2`) with a strict spend ceiling—so a compromised computer cannot sign Nostr events or touch the root seed.

### 4.3 Unilateral Exit Backups & Post-Quantum BIP-360 `bc1z` Sweeps
- After every successful `sync()`, persist encrypted `exportUnilateralExitState` (and surface `recoverableFundsSats` / `recoverFunds` as Breez ships them in newer tags) using NIP-VAULT v2 PQ-hardened backup slots (`runtime/pay/wallet-vault.coax`, `WB_PQ_FORBIDDEN_NOSTR`).
- Emergency unilateral/cooperative exits sweeping on-chain route through `WalletPolicy.verifyP2mrSweep` (`runtime/pay/wallet-policy.coax` `wp_p2mr_sweep` + `@coax/bitcoin/p2mr.coax`), enforcing the 546-sat dust floor, 50% emergency fee cap ceiling, and mainnet BIP-360 `bc1z` destination validation.

---

## 5. Phased Implementation & Verification Plan

| Phase | Deliverables | Verification Gate (Before Moving On) |
| --- | --- | --- |
| **Phase 0: Coax Policy Umbrella & Dual Build** | Add `runtime/pay/wallet-core.coax` + build script producing `wallet-policy.wasm` (`wasm32`) and `liboa_wallet_policy.a` (C11). Wire `@coax/lightning/invoice.coax` second-opinion BOLT11 check. | `coax test` + `coax mutate --root-only` (**0 surviving mutants**); Node parity test asserting `wallet-policy.wasm` matches native C11 binary bit-for-bit across all edge vectors. |
| **Phase 1: `@openagentsinc/wallet` Effect Package** | Create `packages/wallet/` with `WalletPolicyWasmLive`, `SparkDriverNodeLive` (`@breeztech/breez-sdk-spark/nodejs`), `WalletLedger`, `normalizeSparkTransferId`, single-flight `Semaphore(1)`, and `FakeSparkDriver` test layer. | `@effect/vitest` fault-injection suite covering: non-UUID idempotency keys → UUIDv5, timeout → `Pay.unknown` + zero double-spend on retry, concurrent send serialization, bad/testnet BOLT11 refused by Coax `invoice.coax`, Bitcoin-only config assertion, and `MoonPay`/`CashApp` URL guards. |
| **Phase 2: Cross-Platform `oa-spark-bridge` & Psionic W4.3** | Ship `packages/wallet/bin/oa-spark-bridge.ts`; update `apps/cli/pylon-settle.coax` to resolve `oa-spark-bridge` on macOS/Linux/Windows. | Full Breez `regtest/local/` suite on a cloud GCE host (BOLT11, Spark transfer, deposit claim/refund, interrupted send resume, burst of 50 small payments recording sync latency), followed by live throwaway-seed Bitcoin mainnet 2-leg settlement smoke on Linux + macOS (`0` double-spend across restarts). |
| **Phase 3: Electron Desktop Loopback RPC & Custody** | Wire `WalletServiceLive` into `apps/desktop/src/main/effectServices.ts`, `DesktopLocalKeyManager` seed wrapping (plus macOS Keychain `seed-v1` read compat), and authenticated loopback `/v1/wallet/*` RPC with non-bypassable approval dialog. | End-to-end tests driving `apps/cli/wallet.coax` (`openagents wallet status\|receive\|quote\|pay`) and `OA_PACK_WALLET` (`WalletPay` bypass-immunity verified) against packaged Electron Desktop on macOS, Linux, and Windows. Zero Bitcoin/sats UI visible in v1.0 renderer. |
| **Phase 4: Mobile Native Drivers & Post-v1 UI Unlock** | Add `SparkBridgeHost.swift` (`apps/ios`) and `SparkBridgeHost.kt` (`apps/android`) on `oa.mobile.bridge.v1`; build shared `@effect/ui` Wallet surface in `packages/ui` + `apps/web` behind post-v1 owner feature flag. | iOS & Android unit/bridge tests with fake drivers, Keychain/Keystore read-without-overwrite tests, throwaway mainnet send/receive/background-receive/restore smoke on physical devices, and verified exit-state export. |
