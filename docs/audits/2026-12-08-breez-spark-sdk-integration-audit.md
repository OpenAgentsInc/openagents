# Breez Spark SDK Integration Audit (Historical & Current Repository State)

- **Date:** 2026-12-08
- **Baseline Commit:** `a5638dd202` (`origin/main`)
- **History Scope:** Full repository history across **44,363+ commits** (`37,537` pre-Nuke commits up to `0b401561a0^` + `6,826+` post-Nuke commits through `origin/main`), plus all live files, schemas, policies, and documentation on `origin/main`.
- **Policy Note:** Per `AGENTS.md`, OpenAgents v1.0 product UI is strictly **USD credits only** (owner mandate, 2026-11-27). No secrets, mnemonics, or raw API keys are reproduced in this audit.

---

## 1. Executive Summary

### Current State (`origin/main`)
- **Zero Breez Spark SDK packages, native bindings, or xcframeworks remain shipped** in `apps/desktop/`, `apps/web/`, `apps/ios/`, `apps/android/`, or `packages/@openagentsinc/*`.
- **What DOES remain in `origin/main`:**
  1. **Active, tested `#authority` Coax money policies** in [`runtime/pay/`](../../runtime/pay/INVARIANTS.md) (`wallet.coax`, `wallet-rpc.coax`, `wallet-backup.coax`, `wallet-policy.coax`, `wallet-balance-{policy,wire,profile}.coax`, `wallet-vault{,-store}.coax`, `lnaddr-policy.coax`) and `vendor/psionic/psionic/lib/peer/executor-settlement.coax`. These remain actively maintained—as recently as 2026-12-05 (`cfe4517fa7`), `runtime/pay/wallet-policy.coax` gained `wp_p2mr_sweep` to govern emergency post-quantum BIP-360 `bc1z` sweeps out of Breez Spark exits.
  2. **Partially orphaned CLI & agent-core callers** whose backing Desktop/helper hosts were deleted during the `#14260` cleanup waves (`apps/cli/wallet.coax`, `apps/cli/pylon-settle.coax`, `apps/cli/pylon-onboard.coax`, `runtime/agent/core/{members,wire}.coax`, and `runtime/agent/runtime/oa-worker-tools.coax`).
  3. **Registered protocol contracts & NIPs** (`protocols/proto/coax-native/wallet-rpc-v1.json`, `protocols/proto/openagents/payment/v1alpha1/lightning_address.proto`, `protocols/nostr/nips/openagents/NIP-X402.md` with `openagents:spark-receiver:1`).
  4. **Dormant iOS PRF passkey plumbing** in `apps/ios/Sources/Platform/{AppAuth,KitPasskey}.swift` (left over from `#13217` encrypted wallet backup), while `apps/ios/check.sh` and `apps/ios/generate.sh` explicitly enforce **zero Spark SDK symbols** in the shipped iOS v1.0 Cloud app.
  5. **Extensive documentation**, including [`docs/lightning/`](../lightning/README.md) (now stale past 2026-10-27), [`docs/verification/executor-w43-mainnet-settlement.md`](../verification/executor-w43-mainnet-settlement.md) (verbatim live mainnet record), and [`docs/books/bitcoin/ch123-paying-for-requests.md`](../books/bitcoin/ch123-paying-for-requests.md) (referencing deleted Swift host paths).

### Historical Summary
Across **21 months (March 2025 – December 2026)**, Breez and/or Spark were integrated, shipped, and removed across **9 distinct eras** spanning **5 runtime/binding surfaces** (React Native Liquid, JS/WASM `@buildonspark/spark-sdk` & `@breeztech/breez-sdk-spark`, Rust `breez-sdk-spark`, Swift `breez-sdk-spark-swift` xcframework, and Node.js `@breeztech/breez-sdk-spark/nodejs`).

Spark moved **real Bitcoin mainnet satoshis in four eras**:
1. **Spring 2026:** Nexus treasury paying Pylon compute providers (`breez-sdk-spark` Rust).
2. **June–July 2026:** TypeScript/Bun Pylon backup-receive, MPP Lightning primary issuer, Forum tips, and Tassadar training settlements (`1,005 sats` over native Spark).
3. **September–October 2026:** Mainnet iOS/Android/CLI/Browser Spark wallet (`breez-sdk-spark@0.26.0`), x402 buyer, Pylon 1.0 payouts, and self-hosted `name@openagents.com` Lightning Addresses.
4. **November 2026:** Live 2-device Bitcoin mainnet Executor W4.3 settlement (`200 sats` worker + `50 sats` validator, `0` sat fee) via Swift `BreezSdkSpark@0.27.2` + `#authority` Coax policy, alongside the server-side Cloud Run `oa-spark` sidecar (`@breeztech/breez-sdk-spark@0.26.1`).

Only **one** removal (May 2026) was caused by Spark operational failures (a single hot treasury wallet suffering leaf locks, slow sync, and stale pins). Every other removal came from whole-repo resets, product-scope pivots (such as the v1.0 USD-credits-only cutover), or x402 receiver protocol constraints.

---

## 2. Current Repository Inventory (`origin/main` at `a5638dd202`)

### 2.1 Shipped Product Applications (Zero Breez Spark SDK Dependencies)

| Surface | Path | Current Breez/Spark Status |
| --- | --- | --- |
| **OpenAgents Desktop** (Electron + `@effect/ui`) | `apps/desktop/` | **None.** Zero `breez` or Spark wallet dependencies in `package.json`; does not expose `/v1/wallet/*` RPC. (Note: `dspark` references in `apps/desktop/src/main/psionic/` are for **DSpark**, a speculative decoding MTP draft head—unrelated to Breez Spark.) |
| **OpenAgents Web** (`@effect/ui`) | `apps/web/` | **None.** Strictly USD credits UI per v1.0 rule. |
| **OpenAgents iOS** (SwiftUI + WKWebView SPA) | `apps/ios/` | **Actively stripped & guarded.** `apps/ios/generate.sh` deletes any `Generated/SparkSDK` or `bip39-english.txt`; `apps/ios/check.sh` verifies zero Spark wallet symbols in the binary. Only dormant comments/helpers for passkey PRF evaluation remain in `apps/ios/Sources/Platform/{AppAuth,KitPasskey}.swift` (`#13217`). |
| **OpenAgents Android & Shared Packages** | `apps/android/`, `packages/` | **None.** (`packages/voice/src/contracts.ts` has an unrelated voice tone `"Breezy"`.) |

### 2.2 Active `#authority` Coax Policy & Custody Layer (Intact & Tested)

| File | Role | Status on `origin/main` |
| --- | --- | --- |
| [`runtime/pay/wallet.coax`](../../runtime/pay/wallet.coax) | `#authority` (`#export_c`) payment state machine (`metaverse_wallet_may_send`, `metaverse_wallet_step`), sats↔msat math, LNURL bounds, keypad, fee/expiry warnings, and Bitcoin-only MoonPay (`currencyCode=btc`) / Cash App (`lnbc`) on-ramp validators. | **Active & tested** (0 surviving mutants), though its former Swift callers (`SparkHost.swift`, `SparkWallet.swift`) were deleted. |
| [`runtime/pay/wallet-rpc.coax`](../../runtime/pay/wallet-rpc.coax) | `#authority` local loopback wallet RPC spend-admission, HTTP status mapping, and mandatory refusal receipt policy (`openagents.desktop.wallet-rpc.v1`). | **Active & tested**, though its Swift HTTP host (`Window+WalletRPC.swift`) was deleted. |
| [`runtime/pay/wallet-policy.coax`](../../runtime/pay/wallet-policy.coax) | `#authority` server-side Spark/wallet spend-limit, backup-slot, and credit policy; **extended 2026-12-05 (`cfe4517fa7`)** with `wp_p2mr_sweep` gating emergency post-quantum BIP-360 `bc1z` sweeps from Breez Spark exits (546-sat dust floor, 50% fee cap, mainnet P2MR check) and `WP_FORBIDDEN_NOSTR_SLOT` v2 PQ backup checks. | **Active & recently updated.** |
| [`runtime/pay/wallet-backup.coax`](../../runtime/pay/wallet-backup.coax) | `#authority` backup-card state machine (`VB_*`), rollback epoch monotonicity (`metaverse_backup_newer`), and local daily spend-limit fallback (`metaverse_limit_local`). | **Active & tested.** |
| [`runtime/pay/wallet-balance-policy.coax`](../../runtime/pay/wallet-balance-policy.coax), `wallet-balance-wire.coax`, `wallet-balance-profile.coax` | `#authority` read-only Spark balance observation contract (`openagents.wallet.balance.v1`, 27/27 mutants killed): guarantees missing/locked/unreadable Keychain states (`2..5`, `sats = -1`) never collapse to a fake `0`. | **Active & tested.** |
| [`runtime/pay/wallet-vault.coax`](../../runtime/pay/wallet-vault.coax), `wallet-vault-store.coax` | NIP-VAULT encrypted wallet backup slot validation (v2 PQ-hardened in `cfe4517fa7`). | **Active & tested.** |
| [`runtime/pay/lnaddr-policy.coax`](../../runtime/pay/lnaddr-policy.coax) | `#authority` `name@openagents.com` LNURL-pay destination & claim rules (`LA_NONE`, `LA_SPARK`, `LA_FORWARD`, 24h/72h change timelocks). | **Active & tested.** |
| `vendor/psionic/psionic/lib/peer/executor-settlement.coax` | `#authority` 3-leg (`WORKER` + `VALIDATOR` + `AUTHOR`, 25% royalty cap) Executor settlement policy (101/101 mutants killed), rolling 24h UTC caps, default-OFF mainnet arming, and `es_receipt_truthful` invariant. | **Active & tested** in `vendor/psionic` submodule. |
| [`runtime/pay/INVARIANTS.md`](../../runtime/pay/INVARIANTS.md) | Canonical 6-invariant contract for Keychain custody (`com.openagents.app.spark` / `seed-v1`), `openagents:spark-receiver:1`, and PQ custody. | **Active.** |

### 2.3 Orphaned / Partially Wired CLI & Agent Callers (Active Drift)

These files still compile and pass unit tests on `origin/main`, but their runtime targets were deleted in `#14260`:

| File | What It Does | Missing Runtime Dependency |
| --- | --- | --- |
| [`apps/cli/wallet.coax`](../../apps/cli/wallet.coax) | Implements `openagents wallet status\|receive\|quote\|pay` by reading `~/Library/Application Support/Coder/foreman-control.json` and calling `GET/POST /v1/wallet/{status,receive,quote,pay}`. | Former host `apps/openagents-desktop/Window+WalletRPC.swift` was deleted in `3c29e03815`. Electron `apps/desktop/` does not serve `/v1/wallet/*`. |
| [`apps/cli/pylon-settle.coax`](../../apps/cli/pylon-settle.coax) | Implements `openagents pylon settle` with `--wallet-bridge dry-run\|spark-helper\|desktop-rpc`. | Defaults `spark-helper` to `apps/openagents-desktop/spark-settle-helper.sh` (deleted in `3c29e03815`) unless overridden via `OA_SPARK_HELPER`; `desktop-rpc` hits deleted `/v1/wallet/pay`. `dry-run` still works. |
| [`apps/cli/pylon-onboard.coax`](../../apps/cli/pylon-onboard.coax) | Checks `SPARK_API_KEY` environment variable and prints `pylon settle ... --wallet-bridge spark-helper` as next step. | Points to retired `spark-helper` bridge. |
| [`runtime/agent/core/members.coax`](../../runtime/agent/core/members.coax), `wire.coax`, `agents.coax`, [`runtime/agent/runtime/oa-worker-tools.coax`](../../runtime/agent/runtime/oa-worker-tools.coax) | Defines `OA_PACK_WALLET` member tools (`WalletStatus`, `WalletReceive`, `WalletQuote`, `WalletPay`—proven bypass-immune in `#forall`) that dispatch HTTP calls to `/v1/wallet/*`. | Same retired Desktop loopback RPC server. |

### 2.4 Protocol Contracts, Wire Registry & Documentation

- **Wire / Proto Contracts:**
  - [`protocols/proto/coax-native/wallet-rpc-v1.json`](../../protocols/proto/coax-native/wallet-rpc-v1.json) (`openagents.desktop.wallet-rpc.v1`), `capability-payout-v1.json`, `protocols/proto/registry.json`.
  - [`protocols/proto/openagents/payment/v1alpha1/lightning_address.proto`](../../protocols/proto/openagents/payment/v1alpha1/lightning_address.proto) and `protocols/proto/openagents/api/v1alpha1/lnaddr.proto`.
  - [`protocols/nostr/nips/openagents/NIP-X402.md`](../../protocols/nostr/nips/openagents/NIP-X402.md) (defines `openagents:spark-receiver:1` profile for Spark servers).
- **Documentation Status:**
  - **Accurate historical / verification records:** [`docs/verification/executor-w43-mainnet-settlement.md`](../verification/executor-w43-mainnet-settlement.md), [`docs/audits/2026-12-02-frontend-coax-and-legacy-cleanup-audit.md`](2026-12-02-frontend-coax-and-legacy-cleanup-audit.md), [`docs/web-log-in.md`](../web-log-in.md) (Breez Glow seedless-restore reference).
  - **Stale / drifted docs:**
    - [`docs/lightning/README.md`](../lightning/README.md), `breez-spark.md`, `coax-integration.md`, `history.md`, `testing.md`: written Oct 27–Nov 13, 2026; `history.md` stops at the Nuke (missing the entire Nov–Dec 2026 Desktop/Mainnet/Cloud/Cleanup arc), and `README.md` still states *"Decision: the first wallet is Breez's Spark SDK, on mainnet, inside the iOS app."*
    - [`docs/books/bitcoin/ch123-paying-for-requests.md`](../books/bitcoin/ch123-paying-for-requests.md): still cites deleted paths (`apps/shared/host/apple/SparkWallet.swift`, `apps/openagents-desktop/Window+Wallet*.swift`, `page/walletpane.coax`).
    - [`docs/v1/platform-cloud-auth-money.md`](../v1/platform-cloud-auth-money.md): documents the `oa-spark` Cloud Run service (`inference.credit` in msat via Breez Spark), whose source moved out of this repo in `e1df286519`.
    - [`protocols/nostr/nips/openagents/NIP-HOST.md`](../../protocols/nostr/nips/openagents/NIP-HOST.md): contains a broken relative link to `../../../../docs/breez/spend-protocol.md` (deleted in the Nuke).

---

## 3. Complete Historical Audit (9 Eras, March 2025 – December 2026)

### 3.1 Master Timeline

| Era | Dates | SDK / Package & Pin | Runtime / Surfaces | Mainnet Sats Moved? | Key Commits | How It Ended |
| --- | --- | --- | --- | --- | --- | --- |
| **1. Liquid & Raw Spark** | Mar–Jun 2025 | `@breeztech/react-native-breez-sdk-liquid`, `@breeztech/breez-sdk-liquid@0.8`, `@buildonspark/spark-sdk@0.1.14` | Onyx React Native mobile, Vite web wallet | Mainnet configured (Liquid) | `6ab37ec59a`, `b11f1f317a`, `b8a3aa40df`, `192f1306d2` | Whole-repo reset (`acc72ba4ca`, "Zero base") |
| **2. ADR-0008 Design** | Nov 2025 | Breez Spark SDK (paper decision) | Marketplace payments ADR | No | `8d1f5f0fdd`, `2d93f8943f` | Whole-repo reset (`d6b8ce1bec`, "Nuke") |
| **3. Rust `crates/spark`** | Dec 2025–Feb 2026 | `breez-sdk-spark` git tag `0.6.6` (+ WASM) | Rust CLI, Pylon v0.1 (regtest), Maud/HTMX GUI, `apps/web` `/wallet` | Regtest only | `34251671aa`, `6f8a1fb401`, `6a03ee64d0`, `7c37f594c9`, `378a199122` | Repo prune to `wgpui` (`17aa21b544`) |
| **4. Desktop, Pylon & Nexus Treasury** | Feb–May 2026 | `breez-sdk-spark` `0.6.6` → `0.12.2` → `0.13.6` | Desktop wallet pane, Pylon runtime, `nexus-mainnet-1` treasury | **Yes** (provider payouts; 138,877 sats observed) | `e215fdc8fa`, `811d0537dc`, `1a4ea89607`, `783f33d5ff`, `070d8c223a`, `7679951e05` | **Removed for ops failures** (`#4497`, `#4500`, `#4505`) |
| **5. TypeScript / Bun WASM Rail** | Jun–Jul 2026 | `@breeztech/breez-sdk-spark@^0.15.1` (WASM) | Pylon CLI backup-receive (`#5078`), `mdk-treasury`, MPP Lightning (`#6049`), Forum tips | **Yes** (`1,005 sats` Tassadar; MPP live; `100 sat` live CLI test) | `381c109662`, `be688c6bfe`, `25676f6312`, `cd124687ee`, `96cf04f00f`, `9d64310375` | Product scope cut (`#8795`, `21e82ce829`; ~652 sats left for sweep) & TS root deletion (`d613b8ea22`) |
| **6. `ldk-node` Detour** | Sep 2026 | `ldk-node` (Spark excluded) | `openagents wallet` CLI & Mutinynet phone wallet | Mutinynet | `#9777`, `833528ed81` | Spark lacked exclusive x402 receiver key & description-hash |
| **7. Cross-Device Rust `spark-wallet`** | 2026-09-28 – 10-27 | `breez-sdk-spark@0.26.0` (Rust + WASM) | iOS, Android, CLI, Desktop, `spark-wallet-web`, Pylon 1.0, self-hosted LNURL, x402 buyer | **Yes** (mainnet phone + CLI + Pylon 1.0 + x402) | `7bc872cfed`, `d4310fc4fa`, `c26e37c366`, `631232dee6`, `4b2738fcd1`, `67c75999ee`, `90ae2804bb`, `c720d485bd` | Deleted by the Nuke (`0b401561a0`, 2026-10-27) — **not** a wallet fault |
| **8. Post-Nuke Coax + Swift + Node.js Cloud** | 2026-10-28 – 11-26 | `breez-sdk-spark-swift@0.27.2` (xcframework) & `@breeztech/breez-sdk-spark@0.26.1` (Node.js) | iOS `SparkHost.swift`, Coax Native read-only balance (TF 1069), macOS Desktop (`SparkWallet.swift`, RPC, sidebar), `spark-settle-helper` (Executor W4.3), Cloud Run `oa-spark` | **Yes** (Executor W4.3 live 2-device mainnet: `200+50 sats`, `0` fee; Cloud `oa-spark`) | `2e64322e46`, `c4ee34190b`, `052511d3fd`, `aeb1c6992d`, `7a2ea81220`, `7e4e03ee4d`, `1acfa5d96e`, `ba39743f4c`, `da6ab05135` | v1.0 USD-credits cutover (`#14137`, `92fb5163c7`) & `#14260` legacy cleanup (`3c29e03815`, `f24a4170b7`, `4cabeaffc4`, `e1df286519`) |
| **9. v1.0 Policy Preservation & PQ Custody** | 2026-11-27 – 12-08 | None shipped; `#authority` Coax policies retained | `runtime/pay/*.coax` + `vendor/psionic/` settlement policies | N/A (policy-only) | `0818a5a983`, `ecc6ac22fd`, `656bbef2c0`, `cfe4517fa7` | **Current state** on `origin/main` |

---

### 3.2 Era-by-Era Deep Dive

#### Era 1: Onyx & Web Wallets on Breez Liquid + Raw Lightspark SDK (March–June 2025)
- `6ab37ec59a` (2025-03-22, `#757`) added the Onyx mobile wallet using `@breeztech/react-native-breez-sdk-liquid` on mainnet with an Expo `BREEZ_API_KEY`.
- `b11f1f317a` (2025-04-23, `#892`) added a Vite test web wallet on `@breeztech/breez-sdk-liquid` `0.8`.
- `b8a3aa40df` (2025-05-12, `#898`) and `192f1306d2` (2025-06-20, `#1018`) experimented directly with Lightspark's `@buildonspark/spark-sdk@0.1.14` (Spark without Breez).
- Ended by the "Zero base" repository reset (`acc72ba4ca`, 2025-06-04). Note that Breez **Liquid** is a distinct product from Breez **Spark**.

#### Era 2: ADR-0008 — Breez Spark Chosen on Paper (November 2025)
- `8d1f5f0fdd` and `2d93f8943f` (2025-11-07) authored ADR-0008 (*"Breez Spark SDK for Marketplace Payments"*), recording the owner decision to standardize on Spark via Breez for Bitcoin/Lightning and calling out the two structural dependencies: Breez API key and Spark Operators.
- Ended by the December 2025 repo reset (`d6b8ce1bec`).

#### Era 3: First Rust Integration — `crates/spark` (December 2025–February 2026)
- `34251671aa` (2025-12-22, `#641`) implemented `SparkWallet` wrapping `breez_sdk_spark::connect()` against `breez-sdk-spark` git tag `0.6.6` (`6f8a1fb401`).
- Added BOLT11/Spark sending (`be991b70d2`, `#642`), receiving (`cab256efd8`, `#643`), BIP-39 unified identity derivation (`53e525a33d`, `684636ff85`), NIP-47 NWC (`c149595796`), NIP-57 Zaps (`7b2aa6ba33`, `31c2b57706`), Maud/HTMX GUI (`395541b3ed`), WASM browser wallet (`7c37f594c9`), and `apps/web` `/wallet` (`378a199122`).
- `6a03ee64d0` (2026-01-06) replaced Pylon's Cashu wallet with Spark on regtest (`7077285fd4` disabled real-time sync on regtest because the sync server rejected keyless requests).
- **Friction observed:** Bundled C dependencies forced a temporary stub (`7cf7da4c64`) in one build environment. Pruned in `17aa21b544` (2026-02-25).

#### Era 4: Mainnet Desktop, Pylon & the Nexus Treasury Failure (February–May 2026)
- `e215fdc8fa` (2026-02-25) restored `crates/spark` + Desktop wallet pane (`OPENAGENTS_SPARK_API_KEY`); `811d0537dc` (2026-03-11) switched default network to mainnet; `1a4ea89607` added Pylon's standalone Spark runtime; `783f33d5ff` first embedded a default Breez API key in source.
- The `nexus-mainnet-1` server treasury ran a single long-lived Spark wallet paying many Pylon compute providers on mainnet.
- **What broke (`7679951e05`, LDK treasury transition audit, 2026-05-15):**
  - Funding timeouts of **10, 20, 180, and 600 seconds**.
  - History remaining empty while balances mutated.
  - Leaves stuck as `SplitLocked` or `TransferLocked`.
  - `TreeServiceError(InsufficientFunds)` despite positive nominal balance.
  - Severe pin drift: pinned `0.6.6` reported `0 sats` on a wallet where `0.12.2` read `138,877 sats` (`#4198`).
  - Uncredited on-chain deposit (`#4189`) and background sync poisoning (`#4321`).
- Upgraded to `0.13.6` (`070d8c223a`), then **removed entirely** in `c977306eb9` (`#4497`), `347a46ec02` (`#4500`), and `9bfd9fb1e1` (`#4505`, 2026-05-18). Residual Spark funds were marked unrecoverable via the production runtime.

#### Era 5: TypeScript / Bun WASM Spark Rail (June–July 2026)
- **Why it returned:** MDK recipients cannot receive while offline; Spark recipients can via Lightspark's SSP.
- **SDK:** `@breeztech/breez-sdk-spark@^0.15.1` (WASM build running in-process under Bun).
- **What was built:**
  - `381c109662` (`#5078`, 2026-06-16): `apps/pylon/src/spark-backup-helper.ts` — short-lived `connect -> answer -> disconnect` sessions with mode-`0600` local targets and redacted public output.
  - `40377de97e` & `93130b8585` (`#5166`, `#5404`): embedded Spark WASM binary inside compiled Bun standalone executables (including Windows extraction fixes) and added a stdout guard (`aa161d7774`, `c7887880a8`) because Breez SDK's storage banner corrupted `--json` CLI output.
  - `be688c6bfe` (2026-06-17): `services/mdk-treasury/src/spark-treasury.mjs` + a **1,432-line custom Bun storage adapter** (`spark-bun-storage.ts`) + worker API payout ledger integration.
  - `25676f6312` (`#5185`, 2026-06-17): **First encounter with the `TransferId` UUID bug** — passing `"pylon:spark-backup-send:..."` as the idempotency key triggered `"Invalid TransferId format"`; fixed via `uuidFromStableSeed` + `preferSpark: false` fallback and verified with a live 100-sat mainnet send.
  - `2ff639a3e2`, `cd124687ee`, `58ecf54fec`, `96cf04f00f` (`#6049`, 2026-06-23): Spark made the **primary MPP (Machine Payments Protocol) Lightning issuer** (MDK fallback), with mint timeouts raised to cover real warm Spark invoice minting latency (~3.9s).
  - `9d64310375`: real Tassadar training settlements of `1,005 sats` over native Spark, plus Forum tips (`895c78ef93`, `643b0c55b6`) and Khala M3 verified-work payouts (`00f4de8979`, `5844245c7c`).
- **How it ended:** Product scope cut (`21e82ce829`, `#8795`, 2026-07-14: *"retire money sites and wallet authority"*), leaving ~652 sats documented in `docs/ops/2026-07-14-vp1-treasury-wallet-recovery-runbook.md`, followed by TypeScript root deletion (`d613b8ea22`, `dabc08102f`).

#### Era 6: The `ldk-node` Detour (September 2026)
- `#9777` built `openagents wallet` on `ldk-node` (and Mutinynet phone wallet `833528ed81`) because Spark BOLT11 invoices are signed by Lightspark's shared SSP node and `receive_payment` lacked a `description_hash` parameter, disqualifying Spark from NIP-X402's exclusive-receiver rule.

#### Era 7: Pre-Nuke Peak — Cross-Device Rust `crates/spark-wallet` (2026-09-28 – 2026-10-27)
This was the most feature-complete Spark integration prior to the October 27 Nuke, thoroughly documented in `0b401561a0^:docs/breez/*` and `0b401561a0^:docs/audits/2026-10-17-spark-wallet.md`:
- **Architecture:** Single Rust wrapper crate `crates/spark-wallet` (`openagents-spark`) pinning `breez-sdk-spark` git tag `0.26.0` (`default-features = false`).
  - **SQLite collision workaround:** `ldk-node` pulled `libsqlite3-sys 0.28` while Breez's SQLite feature needed `0.30` (impossible in one Cargo lockfile). Computers therefore implemented Breez's `Storage` trait over a custom JSON store (`crates/spark-wallet/src/store.rs`), while the mobile crate enabled Breez's `sqlite` feature in its own workspace.
  - **Browser WASM:** `crates/spark-wallet-web` compiled `openagents-spark` to `wasm32` (`a6077b636a`).
- **Capabilities shipped:**
  - Mainnet iOS (`7bc872cfed`) and Android (`e56d173480`, `c501fad5d0` Keystore seed migration) wallets with instant cached balance, BOLT11/Spark/Bitcoin receive, confirmed-quote single-shot send with UUIDv4 idempotency keys, automatic deposit claims, MoonPay/Cash App buying, and BIP-177 integer display (`#9881`).
  - Unified 12-word BIP-39 identity (`a42b0ed43e`, `67c75999ee`, `#11995`, `#11999`): same 12 words derived NIP-06 Nostr (`m/44'/1237'/0'/0/0`) and Spark mainnet account 1 (`m/8797555'/1'`).
  - Cross-device sync (`d4310fc4fa`, `315de9957c`, `#10202`): `openagents wallet link` transferred seed entropy to computers over NIP-44 (`link.rs`).
  - Agent Spend Protocol (`c26e37c366`, `#9863`/`#9864`): NIP-HOST `spend.list` / `spend.settle` with per-payment approval sheets on phone, Face ID above ₿1,000, standing grants, and allowance wallets.
  - x402 Buyer (`631232dee6`, `69152fef0d`, `4b2738fcd1`, `crates/openagents-cli/src/x402_spark.rs`): `prefer_spark = false`, fee cap raised after a 3-sat Spark fee blocked a 5-sat call, and typed errors separating `not_sent` from `outcome_unknown`.
  - Pylon 1.0 integration (`dd9457ab7a`, `b86ce5645e`, `#12193`/`#12197`) and self-hosted `name@openagents.com` LNURL server with NIP-57 zaps (`c720d485bd`, `#12307`).
- **2026-10-17 Audit (`90ae2804bb`):** Identified that linking full seed entropy to computers leaked the user's Nostr identity (recommending hardened account-key `m/8797555'/1'` handoff via `DefaultSigner::from_master`), flagged dropped `export_unilateral_exit_state` backups in the mobile rewrite, and noted the wallet used ~1/3 of the SDK's API surface.
- **How it ended:** Deleted wholesale by the Nuke (`0b401561a0`, 2026-10-27) as the repo pivoted to Coax—not because of a Spark failure.

#### Era 8: Post-Nuke Coax `#authority` + Swift & Node.js Cloud Architecture (2026-10-28 – 2026-11-26)
This 4-week post-Nuke arc introduced the strongest security boundary OpenAgents ever built around Breez Spark: **zero secrets ever cross from the host SDK into Coax policy code.**

1. **iOS `SparkHost.swift` + `#authority` `pay/wallet.coax` (Oct 28 – Nov 13, 2026):**
   - Built `SparkHost.swift` importing `BreezSdkSpark` (`breez-sdk-spark-swift@0.27.2`) and `runtime/pay/wallet.coax` (`#authority`, 155/155 mutants killed) compiled to C11 via `--library --header`.
   - Added `name@openagents.com` LNURL-pay server policy (`be79905901`, `ee0e80bc35`, `#13208`/`#13209`), maker tips (`919fb7a795`, `#13210`), NIP-VAULT passkey-encrypted wallet backup (`ca9bb3fa1e`, `ee64a77c17`, `#13217`), and daily spend limits (`#13330`, `#13343`).
   - After the Coax Native iOS rewrite (`269227265a`), `2e64322e46` (Nov 13, TestFlight build 1069) restored a strictly read-only balance bridge (`wallet-balance-policy.coax`, 27/27 mutants killed) reusing the existing `com.openagents.app.spark` / `seed-v1` Keychain item.
   - `da6ab05135` (Nov 26, TestFlight build 1431) briefly restored full Spark Wallet UI (`MobileWalletController.swift`, `WalletView.swift`) alongside Cloud Chat before the v1.0 cutover.

2. **Server-Side Cloud Run `oa-spark` Sidecar (`coax/web/api/spark/wallet.cjs`):**
   - Single Node.js service pinning `@breeztech/breez-sdk-spark@0.26.1` + `better-sqlite3@12.11.1`, running behind IAM-only Cloud Run with `SPARK_MNEMONIC` from Secret Manager (`oa-spark-mnemonic`) and ephemeral `/tmp/spark` SQLite storage.
   - Implemented NIP-X402's **`openagents:spark-receiver:1`** profile (`defaultServerConfig("mainnet")`, `preferSparkOverLightning = false`, cross-chain/stable-balance/real-time-sync explicitly deleted from config).
   - Exposed `POST /invoice`, `POST /paid` (scanning `listPayments` up to offset 1000 to verify invoice + `htlcDetails.preimage`), `GET /rate`, `GET /health`, `POST /quote`, `POST /send` (capped at `SPARK_MAX_PAY_SATS=20000` / `SPARK_DAY_PAY_SATS=60000`), and `POST /sent` for `inference.c` credit top-ups and `makers.c` realm payouts.
   - Moved out of `coax/web/` to `services/` (`3bc785d6f9`) and retired from this repository in `e1df286519` (2026-12-03) when hosted deployment glue moved to `OpenAgentsInc/openagents.com`.

3. **macOS Desktop Spark Wallet, Local Loopback RPC & Live Mainnet Executor Settlement (Nov 20 – Nov 26, 2026):**
   - `#13899` (`c4ee34190b`): Shared Apple Spark module in `apps/shared/host/apple/{SparkWallet,WalletKeychain,BIP39,BreezKey}.swift` + `spark-sdk.sh`, which cached and SHA-256-verified (`b4ce00f4...`) `breez_sdk_sparkFFI.xcframework.zip` (`0.27.2`) + `Swift-BigInt v2.4.0` and compiled `BreezSdkSpark.swiftmodule` for `arm64-apple-macos14.0`.
   - `#13900` (`052511d3fd`): Coax `Settings > Wallet` panel + `Window+Wallet.swift` (`DesktopWalletController`).
   - `#13901` (`aeb1c6992d`): `Window+WalletRPC.swift` exposing authenticated loopback `GET /v1/wallet/status` and `POST /v1/wallet/{receive,quote,pay}`, gated by `#authority` `pay/wallet-rpc.coax` + non-bypassable interactive approval dialog + JSONL receipts (`~/.openagents/wallet/receipts.jsonl`), paired with `apps/cli/wallet.coax`.
   - `#13902` (`7a2ea81220`): Linked `pay/wallet*.coax` into Linux & Windows desktop builds and added `spark-helper-rpc.coax`.
   - `#13922` & `#13961` (`f4d021400b`, `ed2efdc890`, `7e4e03ee4d`, `e622a2550d`): Executor W4.3 2-leg/3-leg settlement via `spark-settle-helper.swift` + `apps/cli/pylon-settle.coax` + `executor-settlement.coax`. **Qualified live on Bitcoin mainnet (2026-11-21):** Apple M5 Max worker + `coderos-4080` Linux x86_64 validator over Tailscale settled `200 sats` worker + `50 sats` validator at **`0` sat fee** (`5,000 -> 4,750` buyer), with verified restart idempotency (`duplicate_legs=2`, `0` double-spend) and NIP-PYLON kind `30201` read-back. Caught and fixed the **second occurrence of the `TransferId` UUID bug** via `OASparkWallet.sparkIdempotencyUUID`.
   - `1acfa5d96e` & `ba39743f4c` (`#14057`, `#14060`, Nov 26): Added Desktop sidebar Spark + read-only NIP-06 pane and `#forall`-verified bypass-immune `WalletPay` agent tool.

#### Era 9: v1.0 USD-Credits-Only Cutover, Legacy Cleanup & Post-Quantum Custody (2026-11-27 – 2026-12-08)
- `7e635f5e1b` (Nov 21) first introduced `--minimal` bundle checks banning `breez_sdk_sparkFFI`.
- `6c70d0d69d` (Nov 26), `0818a5a983` (`#14137`), `ecc6ac22fd` (v1.0 launch spec), and `92fb5163c7` (iOS build 1435, Nov 27) enforced the owner mandate: **OpenAgents v1.0 UI is USD credits only — zero Bitcoin, Lightning, or sats in v1 UI.**
- `#14260` cleanup waves (`3c29e03815`, `f24a4170b7`, `4cabeaffc4`, `de44d5e52f`, Dec 2) deleted `apps/openagents-desktop/`, `apps/shared/host/apple/{SparkWallet,WalletKeychain,BIP39,BreezKey}.swift`, `spark-sdk.sh`, `spark-settle-helper.*`, and the iOS `SparkSDK` package.
- `656bbef2c0` (Dec 3) moved `pay/` into `runtime/pay/`, and `cfe4517fa7` (Dec 5) hardened `runtime/pay/wallet-policy.coax` and `wallet-vault*.coax` with post-quantum v2 slot rules (`WB_PQ_FORBIDDEN_NOSTR`) and the `wp_p2mr_sweep` BIP-360 `bc1z` emergency Spark exit sweep policy.

---

## 4. Technical Architecture & Cross-Era Patterns

### 4.1 SDK Surfaces Used Across History

| Binding | Package / Artifact | Highest Version Used | Where Used | Notes |
| --- | --- | --- | --- | --- |
| **Rust native** | `breez-sdk-spark` (git tag) | `0.26.0` | `crates/spark`, `crates/spark-wallet` (iOS/Android/CLI/Nexus) | Not on crates.io (git forks of `frost-core`, `boltz-client`, `uniffi`). Collides with `ldk-node`'s `libsqlite3-sys` (`0.28` vs `0.30`). |
| **Swift UniFFI** | `breez-sdk-spark-swift` (`breez_sdk_sparkFFI.xcframework`) | `0.27.2` | iOS `SparkHost.swift`, macOS `OASparkWallet` (`SparkWallet.swift`), `spark-settle-helper.swift` | Cleanest Apple integration; requires `Swift-BigInt` (`BigNumber`). Adds multi-MB Rust staticlib to `.app`. |
| **Node.js native/WASM** | `@breeztech/breez-sdk-spark/nodejs` | `0.26.1` | Cloud Run `oa-spark` (`wallet.cjs`) | Paired with `better-sqlite3` and `defaultServerConfig("mainnet")`. Cleanest fit for Electron / Node / Effect v4. |
| **Bun / Browser WASM** | `@breeztech/breez-sdk-spark` & `spark-wallet-web` (`wasm32`) | `^0.15.1` (npm) / `0.26.0` (Rust WASM) | Pylon CLI (`#5078`), `mdk-treasury`, browser wallet (`#12307`) | Needs custom storage adapter under Bun (`1,432` LOC), stdout guard for `--json` CLI output, and explicit WASM extraction in compiled Bun binaries. |
| **React Native (Liquid)** | `@breeztech/react-native-breez-sdk-liquid` | `0.8` era | Onyx (Mar–May 2025) | Legacy Liquid product; unrelated to Spark. |

### 4.2 Custody, Keys & Trust Model
- **Apple Keychain Contract (preserved across rewrites):** Service `com.openagents.app.spark`, account `seed-v1`, `kSecAttrSynchronizable = false`, `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, storing 16 or 32 bytes of raw BIP-39 entropy. `OAWalletKeychain` intentionally omitted update/delete APIs so an existing seed could never be overwritten.
- **One Seed, Separate Paths:** 12 BIP-39 English words (empty passphrase) derived both **NIP-06 Nostr** (`m/44'/1237'/0'/0/0`) and **Spark** (`m/8797555'/{account}'`, account `1` on mainnet, `0` on regtest/signet).
- **Breez API Key:** X.509 client certificate issued to `OpenAgents, Inc.` (valid Nov 2024 – Nov 2034). After Breez confirmed it is a non-secret offline validation certificate that cannot be hidden in client apps, owner decision 2026-09-28 authorized committing it in source (`AGENTS.md`, `BreezKey.swift`, `wallet.cjs`).
- **Bitcoin-Only Hardening:** Every post-Oct-2026 integration explicitly kept `crossChainConfig` (EVM/Solana/Tron USDC/USDT), `stableBalanceConfig` (USDB), and `realTimeSyncServerUrl` unset/deleted, and enforced MoonPay `currencyCode=btc` + Cash App `lnbc`-only validation in `#authority` Coax (`runtime/pay/wallet.coax`).
- **x402 Profile Split:**
  - **Payer:** Works directly via Spark (`preferSpark = false`, fee cap checked, invoice-derived idempotency key, preimage hash verified).
  - **Receiver:** Standard NIP-X402 requires an exclusive payee key + description hash (`ldk-node`); server-side Spark reception uses the relaxed `openagents:spark-receiver:1` profile (`wallet.cjs`), binding requests in Postgres and verifying settlement by scanning `listPayments` for the exact invoice + `htlcDetails.preimage`.

---

## 5. Recurring Pitfalls & Hard-Won Lessons

1. **The Twice-Bitten `TransferId` RFC-4122 UUID Bug (`#5185` in Jun 2026 & `#13922` in Nov 2026):**
   - Breez Spark SDK uses the caller's `idempotencyKey` directly as the on-wire Spark `TransferId`, which **must be a canonical RFC-4122 UUID**.
   - Both the June 2026 TypeScript helper (`"pylon:spark-backup-send:..."`) and the November 2026 Swift settlement helper (`"<64hex-receipt_digest>-worker"`) failed on live mainnet with `Invalid TransferId format`.
   - **Rule:** Always normalize arbitrary idempotency keys deterministically via domain-separated SHA-256 → canonical lowercase RFC-4122 UUIDv5 (passing valid UUIDs through unchanged) before calling `sendPayment`.
2. **Never Use One Hot Spark Wallet as a High-Throughput Treasury:**
   - The May 2026 `nexus-mainnet-1` collapse proved that a single long-lived hot server wallet paying many recipients hits leaf fragmentation (`SplitLocked`/`TransferLocked`), 10–600s timeouts, and `TreeServiceError(InsufficientFunds)` despite a positive balance. Keep Spark off low-latency critical paths; treat balance/history/leaves as eventually consistent.
3. **Never Fall Behind Upstream Tags:**
   - Pin drift (`0.6.6` vs `0.12.2`) caused a `138,877 sat` balance discrepancy (`#4198`). Pin exact releases with SHA-256 checksums, read release notes, and exercise local regtest (`regtest/local/` on a cloud host, never the dev Mac) before bumping.
4. **Separate `not_sent` from `outcome_unknown`:**
   - Timeout, backgrounding, or ambiguous SDK errors after `sendPayment` must transition to `unknown`—never `failed`—and resolve via `getPayment` / `PaymentSucceeded` under the **same** UUID idempotency key. Never retry with a fresh key.
5. **Do Not Hand Full Mnemonic Entropy to Linked Computers:**
   - Once Nostr NIP-06 and Spark share 12 words, handing the seed to a computer leaks the user's Nostr identity. Use hardened Spark account key delegation (`m/8797555'/1'` via `DefaultSigner::from_master`) or separate account numbers.
6. **Plan Unilateral Exit Backups & Retirement Sweeps Before Launch:**
   - Both the May 2026 and July 2026 removals stranded sats. Persist encrypted `exportUnilateralExitState` (or use `recoverFunds` in newer SDK tags) and record a sweep procedure before funding any production wallet.
7. **Keep Policy Pure & Secrets Out of FFI/Coax/JS:**
   - The Era 8 architecture (`runtime/pay/*.coax` `#authority` receiving plain integers/verdicts while a single host file imports the SDK and reads Keychain) eliminated secret exposure and made every spend/limit/fee invariant `#forall`- and mutation-tested (0 survivors).

---

## 6. Actionable Recommendations & Recovery Playbook

### 6.1 Immediate Repo Hygiene Opportunities (Optional Follow-Ups)
1. **Resolve or explicitly fence orphaned CLI/agent callers:** `apps/cli/wallet.coax`, `apps/cli/pylon-settle.coax` (`--wallet-bridge spark-helper|desktop-rpc`), and `runtime/agent/core/{members,wire}.coax` (`OA_PACK_WALLET`) currently target retired `/v1/wallet/*` and `apps/openagents-desktop/spark-settle-helper.sh`. Either mark them explicitly as awaiting an Electron/daemon wallet host or retire the dead helper defaults.
2. **Update stale docs:** Refresh [`docs/lightning/README.md`](../lightning/README.md) and [`docs/lightning/history.md`](../lightning/history.md) to link to this audit and reflect v1.0 USD-credits-only status; fix dead `apps/openagents-desktop/` references in [`docs/books/bitcoin/ch123-paying-for-requests.md`](../books/bitcoin/ch123-paying-for-requests.md) and the broken `docs/breez/spend-protocol.md` link in [`protocols/nostr/nips/openagents/NIP-HOST.md`](../../protocols/nostr/nips/openagents/NIP-HOST.md).

### 6.2 If OpenAgents Re-Integrates Breez Spark Post-v1.0 (Effect v4 / Electron Blueprint)
Because OpenAgents Desktop (`apps/desktop/`) is now Electron + Effect v4 (`@openagentsinc/*`) and iOS (`apps/ios/`) renders the shared `apps/web/` SPA, a future post-v1.0 Spark integration should:
- Wrap **`@breeztech/breez-sdk-spark/nodejs`** (proven in `oa-spark`'s `wallet.cjs`) inside a single Effect `Context.Service` in Electron's main process (or local daemon) — never in the renderer.
- Reuse the already-tested **`runtime/pay/{wallet,wallet-rpc,wallet-backup,wallet-policy,wallet-balance-policy}.coax`** `#authority` policies (compiled to a C library or WASM/N-API boundary) so no policy logic is re-invented in TypeScript.
- Bake in **UUIDv5 idempotency normalization**, **typed `not_sent` vs `unknown` `Data.TaggedError` states**, **Bitcoin-only config stripping** (no `crossChainConfig` / `stableBalanceConfig` / `realTimeSyncServerUrl`), and **platform Keychain custody** (`com.openagents.app.spark` / `seed-v1`) from commit 1.

### 6.3 Exact Git Recovery Commands for Historical Artifacts

Every major historical implementation remains intact in git history and can be inspected without restoring legacy trees:

```sh
# Pre-Nuke Rust cross-device wallet, WASM wallet & 2026-10-17 SDK audit
git show 0b401561a0^:crates/spark-wallet/src/spark.rs
git show 0b401561a0^:crates/spark-wallet/src/store.rs
git show 0b401561a0^:crates/openagents-cli/src/x402_spark.rs
git show 0b401561a0^:docs/audits/2026-10-17-spark-wallet.md
git show 0b401561a0^:docs/breez/spend-protocol.md

# June 2026 TypeScript/Bun WASM Pylon helper & treasury storage adapter
git show 25676f6312:apps/pylon/src/spark-backup-helper.ts
git show be688c6bfe:apps/openagents.com/services/mdk-treasury/src/spark-treasury.mjs
git show be688c6bfe:apps/openagents.com/services/mdk-treasury/src/spark-bun-storage.ts

# Post-Nuke Swift xcframework host, Desktop RPC, and live mainnet Executor bridge
git show 7e4e03ee4d:apps/shared/host/apple/SparkWallet.swift
git show c4ee34190b:apps/shared/host/apple/spark-sdk.sh
git show c4ee34190b:apps/shared/host/apple/WalletKeychain.swift
git show aeb1c6992d:apps/openagents-desktop/Window+WalletRPC.swift
git show 7e4e03ee4d:apps/openagents-desktop/spark-settle-helper.swift

# Post-Nuke Cloud Run Node.js Spark receiver sidecar (openagents:spark-receiver:1)
git show 3bc785d6f9^:coax/web/api/spark/wallet.cjs
git show 3bc785d6f9^:coax/web/api/spark/package.json
```
