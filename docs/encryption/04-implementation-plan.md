# 04 · Encryption & Post-Quantum Engineering Implementation Plan

This document turns Specifications `01`–`03` into a concrete, dependency-ordered **6-wave engineering rollout (`Wave E0` → `Wave E5`)** with exact target modules, `#authority` Coax contracts, schema changes, and mandatory real end-to-end verification drills. See **[05 · Current Encryption Implementation & Source Reference](./05-implementation-reference.md)** for the live production status matrix and clickable source links.

---

## Implementation Status Snapshot

| Wave | Status | Shipped Modules & Verification Suites |
| :--- | :--- | :--- |
| **Wave E0 · Cloud KMS & CMEK** | **Live in Production** | `apps/web/src/server/crypto/{VaultCryptoV2,CloudKmsProvider,EncryptionKeyService}.ts`, `apps/web/src/server/{SessionEventStore,sessionEventCrypto,sessionEventConvex,PlatformV1CoreService,TraceArchiveStore,MemoryLedgerStore,SessionUploadStore}.ts`, `apps/web/src/server/routes/encryptionRoutes.ts`, `apps/web/confect/tables/{tenantEncryptionKeys,cmkConfigurations}.ts`, `apps/web/src/tests/{VaultCryptoV2AndKms,SessionEventStoreKms,ProStoresKmsAtRest}.test.ts` |
| **Wave E1 · PQ Transport, Tunnels & Identity** | **Live in Production** | `19/19` domains on TLS 1.3 `X25519MLKEM768`, `openagents-desktop-2026-v2` (`Ed25519 + ML-DSA-65`), `apps/daemon/host-tunnel.coax`, `packages/agent/src/q/{remoteTunnelTransport,remoteTunnelAttestation}.ts`, `apps/web/src/server/SyncTokenService.ts`, `runtime/cloud/auth-device-crypto.coax`, `apps/ios/Sources/Platform/DeviceKey.swift` |
| **Wave E2 · Layer 1 Local At-Rest** | **Shipped (All Platforms)** | `packages/agent/src/localFieldCipher.ts`, `apps/desktop/src/main/{localEncryptionKeyManager,offlineOutbox,localAtRestEncryption.test}.ts`, `apps/web/src/client/services/{WebLocalCrypto,WebPasskeyPrf,LocalCache,OfflineOutbox}.ts`, iOS Data Protection + Keychain, Android Keystore AES-256-GCM |
| **Wave E3 · `OA3E` (`#authority`), Pure-TS PQC & E2EE Sync** | **Live (`0` Surviving Mutants)** | `runtime/crypto/{pqc_envelope_v3,argon2id}.coax`, `runtime/convex-sync/sync-egress-gate.coax`, `packages/shared/src/{e2ee-v3,e2ee-v3-browser,pqc-sha3,pqc-curve25519,pqc-ml-kem,pqc-ml-dsa,offline-outbox-core,mode,sync-digest}.ts`, `apps/web/confect/tables/{devices,accountKeyEpochs,deviceKeyBundles}.ts`, `packages/shared/tests/e2ee-v3-browser-parity.test.ts`, `apps/web/src/tests/E2eeSyncAndOpaquePush.test.ts` |
| **Wave E4 · Onboarding, Desync Recovery, Opaque Push & Interactive UI** | **Live on Convex & Web/Desktop** | `packages/shared/src/e2ee-key-hierarchy.ts`, `apps/web/src/client/services/{E2eeDeviceManager,E2eeSecurityClient}.ts`, `apps/web/src/client/components/{EncryptionSecuritySection,EncryptionE2eeOnboardingPanel,EncryptionSyncedDevicesPanel,EncryptionTeamCmekPanel}.ts`, `packages/ui/src/ai/EncryptionTierBadge.ts`, `apps/ios/Sources/Platform/OpaqueWakeNotification.swift`, `apps/android/app/src/main/java/com/openagents/app/OpaqueWakeHandler.kt`, `apps/web/src/tests/{E2eeMultiDeviceDesyncE2E,EncryptionTierBadgeUi.play,EncryptionSecurityInteractiveUi.play}.test.ts` |
| **Wave E5 · Level 3 (CNSA 2.0, TEE Verifier, PQ-MLS, E2EE CRDT)** | **Core Crypto & Verifiers Shipped** | `runtime/crypto/pq_mls_tree.coax`, `packages/shared/src/{pq-mls-team,e2ee-collab-doc}.ts`, `packages/agent/src/q/teeQuoteVerifier.ts` (Intel TDX / AMD SEV-SNP / NVIDIA CC quote verification) |

### Live Public Verification Commands

```sh
# 1. Coax #authority crypto unit tests (OA3E, Argon2id, PQ-MLS, sync egress, device proofs)
./vendor/coax/coax/bin/coax test runtime/crypto/pqc_envelope_v3.coax --library
./vendor/coax/coax/bin/coax test runtime/crypto/argon2id.coax --library
./vendor/coax/coax/bin/coax test runtime/crypto/pq_mls_tree.coax --library
./vendor/coax/coax/bin/coax test runtime/convex-sync/sync-egress-gate.coax --library
./vendor/coax/coax/bin/coax test runtime/cloud/auth-device-crypto.coax --library

# 2. TypeScript KMS/CMEK, 3-device E2EE desync drill, opaque wake push, UI badge & hardening tests
pnpm --dir apps/web exec vitest run \
  src/tests/VaultCryptoV2AndKms.test.ts \
  src/tests/E2eeMultiDeviceDesyncE2E.test.ts \
  src/tests/E2eeSyncAndOpaquePush.test.ts \
  src/tests/EncryptionTierBadgeUi.play.test.ts \
  src/tests/EncryptionSecurityHardening.test.ts

# 3. Mobile parsers & hybrid DeviceKey v2 checks
swiftc -parse apps/ios/Sources/Platform/OpaqueWakeNotification.swift apps/ios/Sources/Platform/DeviceKey.swift
(cd apps/android && ./gradlew :app:compileDebugKotlin :app:testDebugUnitTest --offline --no-daemon)
```

---

## Rollout Overview

```mermaid
flowchart LR
    E0["Wave E0\nVaultCryptoV2 +\nGCP Cloud KMS +\nHSM PQ Release Keys"]
    E1["Wave E1\n100% Hybrid-PQ TLS,\nDefault-On PQ Tunnels\n& Device Proof v2"]
    E2["Wave E2\nLayer 1 Local At-Rest\n(Desktop SQLite, iOS,\nAndroid, Web, CLI)"]
    E3["Wave E3\nopenagents.e2ee.v3 (OA3E)\n+ Unified devices Table\n+ All-Platform OfflineOutbox"]
    E4["Wave E4\nPasskey PRF + SAS Enrollment,\nEpoch Rotation & Opaque Push"]
    E5["Wave E5\nLevel 3: CNSA 2.0 (ML-KEM-1024),\nAttested TEE Pro & PQ-MLS Teams"]

    E0 --> E1 --> E2 --> E3 --> E4 --> E5
```

---

## Wave E0 · Unified `VaultCryptoV2`, GCP Cloud KMS & Enterprise CMEK

**Objective:** Consolidate all server-side encryption onto one audited primitive backed by GCP Cloud KMS HSM keys, enable Enterprise BYOK/CMEK (`cmkKeyId`), and move release signing into Cloud KMS.

### Deliverables & Target Modules
1. **`apps/web/src/server/crypto/VaultCryptoV2.ts`, `CloudKmsProvider.ts` & `EncryptionKeyService.ts` (Shipped):**
   - `VaultCryptoV2` (HKDF-SHA256 per-table/per-purpose subkeys, `AES-256-GCM` `{ authTagLength: 16 }`, strict 12B IV / 16B tag checks, null-delimited version-bound AAD, zeroized temporary buffers).
   - `GcpCloudKmsAdapter` with a 5-minute LRU RAM DEK cache (zeroized on eviction) + `LocalDevKmsAdapter` (strictly refused in production) + `EncryptionKeyService` and HTTP routes (`apps/web/src/server/routes/encryptionRoutes.ts`).
2. **Confect Schema & Migrations (`apps/web/confect/tables/`, Shipped):**
   - `tenantEncryptionKeys.ts` and `cmkConfigurations.ts`.
   - Wired `workspaceFiles.cmkKeyId` to resolve team CMEK-wrapped DEKs and fail closed with `423 Locked` when a customer revokes their KMS key.
   - Lazy DEK rotation and KEK re-wrapping across encrypted credential and workspace tables, verified by `apps/web/src/tests/VaultCryptoV2AndKms.test.ts`.
3. **HSM-Backed PQ Release Signing:**
   - Provision `oa-release-ed25519-prod` and `oa-release-mldsa65-prod` in GCP Cloud KMS + offline `SLH-DSA-SHA2-128s` root backup.
   - Update `apps/daemon/release-host-binary.sh` to sign `openagents.desktop.update.v2` via Cloud KMS and pin the production hybrid public keys in `runtime/agent/desktop/update.coax`.

### Verification Gate (Wave E0)
- Unit + negative tests for `VaultCryptoV2` (cross-tenant AAD rejection, cross-epoch rejection, invalid/short tag rejection, key zeroization, prod fail-closed).
- Live staging **CMEK Kill-Switch Drill**: create a test CMEK in GCP KMS -> encrypt workspace file & vault credential -> disable KMS key -> confirm `423 Locked` and unreadable ciphertext after cache eviction -> re-enable key -> confirm clean recovery.
- Live staging dual-signed `openagents-host` release verification passing `DC_POLICY_REQUIRE_HYBRID_V2`.

---

## Wave E1 · 100% Hybrid-PQ Transport, Tunnels & Identity

**Objective:** Close all remaining classical-only transport and identity surfaces so HNDL protection is on by default everywhere.

### Deliverables & Target Modules
1. **Edge TLS 1.3 Completion:**
   - Redeploy `relay.openagents.com` / `relay-coax.openagents.com` (`protocols/nostr/relay` linked with OpenSSL 3.5+/4.x and `vendor/coax/coax/platform/tls-native.c`).
   - Upgrade Caddy `>= 2.10` (Go 1.24+) on `room.openagents.com` / `room-staging.openagents.com`.
   - Update `apps/web/src/server/SarahTlsProbe.ts` to validate FIPS 203 groups strictly (`0x11ec`/`0x11eb`/`0x11ed`), detect `HelloRetryRequest`, and probe all DNS records.
2. **Cloud GPU E2EE Tunnel Hardening (`apps/daemon/host-tunnel.coax`, `vendor/coax/coax/lib/p2p/handshake_pqc.coax`, `packages/agent/src/q/remoteTunnelTransport.ts`, `remoteTunnelAttestation.ts`):**
   - Make `pqc_enabled = true` and `require_pqc = true` default on host, CLI (`scripts/cloud-gpu-share.sh`), and TS client.
   - Upgrade `p2p_hybrid_derive_keys` (`#authority`) to bind `SHA-256(host_mlkem_ek) || SHA-256(mlkem_ct)` in HKDF `info` (0 surviving mutants).
   - Upgrade TEE `report_data` to bind `SHA-256(host_mlkem_ek)` alongside `host_pk || sid_hex`.
   - Add 15-minute / 1 GiB directional AEAD session rekeying and upgrade `/v2/relay` auth to hybrid `Ed25519 + ML-DSA-65`.
3. **Hardware-Backed Hybrid Device Proofs (`runtime/cloud/auth-device-crypto.coax`, `apps/ios/Sources/Platform/DeviceKey.swift`, `apps/android/`):**
   - Wire `OA-Device-Proof v2` (`hybrid-p256-mldsa65`) across iOS (Secure Enclave P-256 + Keychain-sealed ML-DSA-65 seed), Android (AndroidKeyStore P-256 + ML-DSA-65 seed), and Desktop.
4. **Sync Token Upgrade (`apps/web/src/server/SyncTokenService.ts`):**
   - Migrate `SyncTokenService` from RSA-2048 (`RS256`) to `Ed25519` JWKS (plus optional sidecar `ML-DSA-65` header verification) with fail-closed production key checks and durable revocation.

### Verification Gate (Wave E1)
- Live TLS probe confirming `19/19` OpenAgents domains negotiate `X25519MLKEM768`.
- Live Cloud GPU tunnel E2E test confirming hybrid `0x13` handshake by default, active v1 downgrade refusal on both host and client, mid-session rekey continuity, and direct-UDP replay resistance.
- Coax `coax test` + `coax mutate --changed` = `0` surviving mutants on `handshake_pqc.coax` and `auth-device-crypto.coax`.

---

## Wave E2 · Layer 1 Local Device Encryption at Rest (All 6 Platforms)

**Objective:** Encrypt every local database, transcript, memory ledger, cache, and credential store on disk across Desktop, iOS, Android, Web, CLI, and Daemon — working 100% offline with zero day-to-day user prompts.

### Deliverables & Target Modules
1. **Desktop (`apps/desktop/src/main/localEncryptionKeyManager.ts`, `apps/desktop/src/main/offlineOutbox.ts`, `packages/agent/src/` — Shipped):**
   - `DesktopLocalKeyManager` wrapping a 256-bit `DLMK` in Electron `safeStorage` (macOS Keychain / Windows DPAPI / Linux Secret Service; explicit passphrase fallback on headless Linux) with `0700`/`0600` permissions and RAM zeroization on dispose.
   - Encrypted SQLite `OfflineOutbox` (`PRAGMA secure_delete = ON`) and encrypted local stores across Desktop and Agent stores.
2. **iOS (`apps/ios/`):**
   - `NSFileProtectionCompleteUnlessOpen` in `OpenAgents.entitlements` and App Store provisioning.
   - Device credentials and tokens in Keychain (`AfterFirstUnlockThisDeviceOnly`, non-sync) plus Secure Enclave-derived WebView subkey.
3. **Android (`apps/android/`):**
   - Device credentials and tokens in `AndroidKeyStore` AES-256-GCM vault with StrongBox preference and `android:allowBackup="false"`, plus ephemeral WebView session subkey.
4. **Web (`apps/web/src/client/services/WebLocalCrypto.ts`, `LocalCache.ts`, `OfflineOutbox.ts` — Shipped):**
   - `SubtleCrypto` AES-256-GCM encryption layer over IndexedDB cache and offline outbox entries.
5. **CLI & Daemon (`apps/cli/`, `apps/daemon/`):**
   - OS Keychain/Keyring default for CLI tokens, Nostr keys, remote inference grants, and independent PQ vault root seeds; `systemd-creds` / TPM2 sealing for headless daemon hosts.

### Verification Gate (Wave E2)
- **Raw Disk Inspection Drill:** Write sentinel strings (unique prompt, secret token, transcript phrase) on Mac Desktop, Web Chrome, iOS Simulator, and CLI -> close app -> run `strings` / `hexdump` over `~/.openagents/`, `~/.config/openagents/`, IndexedDB LevelDB files, and iOS app container -> verify **zero plaintext matches**.
- Cold-restart and airplane-mode offline search drill verifying FTS5 search and transcript reads remain < 50 ms with zero UX prompts.

---

## Wave E3 · `openagents.e2ee.v3` (`OA3E`), Unified `devices` & Cross-Platform `OfflineOutbox`

**Objective:** Build the `#authority` streaming key-committing PQ envelope, upgrade the Convex device/key-epoch schema, and ship a durable encrypted `OfflineOutbox` on every client platform.

### Deliverables & Target Modules
1. **Coax `#authority` Crypto Primitives (`runtime/crypto/` — Shipped, `0` Surviving Mutants):**
   - `runtime/crypto/pqc_envelope_v3.coax`: `OA3E` (suites `0x0201` ML-KEM-768+XCP, `0x0202` CNSA 2.0 ML-KEM-1024+XCP, `0x0203` ML-KEM-768+AES-256-GCM; 64 KiB streaming chunks; `BLAKE3-Keyed` commitment tag; optional `Ed25519 + ML-DSA-65/87` sender signature), paired with TypeScript parity in `packages/shared/src/e2ee-v3.ts`.
   - `runtime/crypto/argon2id.coax`: `#authority` RFC 9106 Argon2id v1.3 with Interactive/Archive admission policies (`0` surviving mutants).
2. **Convex Schema & Sync Engine (`apps/web/confect/` — Shipped):**
   - Upgraded `devices.ts` with `kemPublicKeyB64`, `sigPublicKeyB64`, `status`, `approvalSig`, `lastCommittedDeviceOpSeq`, and permanent `revokedAtMs`.
   - Added `accountKeyEpochs.ts` and `deviceKeyBundles.ts`.
   - Updated `sync.impl.ts` & `packages/shared/src/sync-digest.ts` (`sync-digest.v2`) to accept `OA3E` ciphertext envelopes, enforce `minWriteEpoch` (`409 EPOCH_STALE`), deduplicate permanently via `lastCommittedDeviceOpSeq`, and support framed `OA3E` `streamDeltas`.
   - Added `encryptionTier: "e2ee_pq" | "pro_cloud_cmek" | "pro_tee"` across `conversations`, `projects`, `packages/shared/src/mode.ts`, and `#authority runtime/convex-sync/sync-egress-gate.coax`.
3. **Cross-Platform Encrypted `OfflineOutbox` (Shipped):**
   - Shared outbox state machine in `packages/shared/src/offline-outbox-core.ts` backed by encrypted IndexedDB (`apps/web/src/client/services/OfflineOutbox.ts`) and encrypted SQLite (`apps/desktop/src/main/offlineOutbox.ts`), sealing each op once and caching exact ciphertext bytes for deterministic retry.

### Verification Gate (Wave E3)
- Cross-host Known-Answer Test (KAT) parity across Coax C, Coax WASM, and TypeScript (`OA3E` round-trip, chunk reorder/truncation rejection, commitment-tag tamper rejection, sender-sig verification).
- Coax `coax mutate --changed` = `0` surviving mutants on `pqc_envelope_v3.coax`, `argon2id.coax`, and `sync-egress-gate.coax`.
- Inspect Convex documents for a Tier A local-compute synced thread to prove zero plaintext in `conversations`, `turns`, `turnEvents`, and `streamDeltas`.

---

## Wave E4 · Passkey PRF Onboarding, Epoch Rotation & Opaque Wake Push

**Objective:** Deliver the complete, zero-friction multi-device E2EE user experience — including seamless new-device onboarding, 1-click device revocation, automatic desynced-device recovery, and E2EE push notifications.

### Deliverables & Target Modules (Shipped & Verified by `E2eeMultiDeviceDesyncE2E.test.ts`)
1. **Device Onboarding (`packages/shared/src/e2ee-key-hierarchy.ts`, `apps/web/src/client/services/E2eeDeviceManager.ts`, `apps/ios/Sources/Platform/KitPasskey.swift`):**
   - 4-level hybrid PQ key hierarchy (`AIK`, `DK`, `ASK_epoch`, `EpochHistoryBox`, signed `EpochDirectory` chain) with WebAuthn Passkey PRF slot wrapping, 6-digit SAS / signed QR device approval, and 256-bit Recovery Kit export.
2. **Automatic Desynced-Device Catchup & Revocation (`apps/web/src/client/services/{AppConvexSync,E2eeDeviceManager}.ts`):**
   - `409 EPOCH_STALE` handler verifies the signed `EpochDirectory` chain, unwraps `ASK_new`, silently re-seals pending outbox entries, and flushes cleanly; `401 DEVICE_REVOKED` immediately wipes cached key material.
   - 1-click device revocation tombstones `devices.revokedAtMs`, rotates `ASK_epoch → epoch + 1`, and wraps exclusively to remaining active devices.
3. **Opaque Wake Push (`apps/web/confect/notifications.impl.ts`, `apps/ios/Sources/Platform/OpaqueWakeNotification.swift`, `apps/android/app/src/main/java/com/openagents/app/OpaqueWakeHandler.kt`):**
   - Strips message text from APNs/FCM payloads for `e2ee_pq` conversations; sends `{ mode: "opaque_wake", conversationId, eventSeq, triggerKind }` and sanitizes/dispatches on iOS and Android before local decryption (`apps/web/src/tests/E2eeSyncAndOpaquePush.test.ts`, `MobileCoreTests.kt`).
4. **Honest Workspace Badges (`packages/ui/src/ai/EncryptionTierBadge.ts`, `apps/web/src/client/components/EncryptionSecuritySection.ts`, `apps/web/src/client/pages/SettingsPage.ts`):**
   - Explicit protection tier indicators (`End-to-End Post-Quantum Encrypted`, `Cloud-Processed (KMS Encrypted at Rest)`, `Confidential Compute (Hardware-Attested)`) wired into Settings (`GET /api/encryption/status` with `ModeState` fallback) plus `EncryptionTierConsentModal` (`apps/web/src/tests/EncryptionTierBadgeUi.play.test.ts`).

### Verification Gate (Wave E4 — Mandatory 3-Device Desync Drill)
Run an automated end-to-end drill with **3 real clients (Desktop A + Web B + iOS Simulator C)** synced to the same account:
1. Sync 10 turns across A, B, and C -> confirm bit-for-bit convergence and zero plaintext in Convex.
2. Take **iOS C completely offline**; queue 5 new messages on iOS C, 5 on Desktop A, and 2 on Web B.
3. On Desktop A, click **Remove Device -> Web B** (triggers `Epoch 1 → Epoch 2` rotation + WorkOS/Convex revocation).
4. Attempt sync from **Web B** -> assert `401 DEVICE_REVOKED`, zero access to `deviceKeyBundles(2)`, and mathematical inability to decrypt Epoch 2 turns even if given raw Convex DB rows.
5. Bring **iOS C** back online -> assert automatic `409 EPOCH_STALE` handling -> `EpochDirectory(2)` dual-sig verification -> `ASK_2` decapsulation -> silent re-sealing & flushing of its 5 queued messages with **zero duplicate events** and **zero user prompts** -> verify Desktop A and iOS C converge identically across both Epoch 1 and Epoch 2 history.
6. Simulate **45-day offline replay** of an already-committed `deviceOpSeq` -> assert zero duplicate turns created.

---

## Wave E5 · Level 3: CNSA 2.0, Attested TEE Pro Compute & PQ-MLS Teams

**Objective:** Extend zero-operator-visibility security into Pro Cloud compute and large multiplayer Team workspaces.

### Deliverables (Core Crypto & Verifiers Shipped)
1. **CNSA 2.0 Profile (`suite_id = 0x0202` — Shipped in `runtime/crypto/pqc_envelope_v3.coax` & `packages/shared/src/e2ee-v3.ts`):** Policy switch to `X25519 + ML-KEM-1024`, `ML-DSA-87`, and `SLH-DSA-SHA2-256s`.
2. **Attested Confidential Compute (`pro_tee` — Verifier Shipped in `packages/agent/src/q/teeQuoteVerifier.ts` & `remoteTunnelAttestation.ts`):** Fail-closed Intel TDX DCAP Quote v4, AMD SEV-SNP Attestation Report v2, and NVIDIA CC RIM/SPDM hardware quote verification wired into tunnel attestation; production Confidential VM fleet rollout tracks infrastructure deployment.
3. **PQ-MLS for Shared Teams (`RFC 9420` — Shipped in `runtime/crypto/pq_mls_tree.coax` & `packages/shared/src/pq-mls-team.ts`):** `#authority` + TypeScript MLS 1.0 TreeKEM with `MLS_256_X25519MLKEM768_CHACHA20POLY1305_SHA512_MLDSA65` for shared Team conversations, verified with a 50-member `O(log N)` PCS drill.
4. **Optional E2EE Collaborative Docs (Shipped in `packages/shared/src/e2ee-collab-doc.ts`):** Client-side encrypted CRDT mode over `OA3E` update frames and compacted snapshots alongside server-authority Pro Team Docs.

### Verification Gate (Wave E5)
- Real hardware TDX/SEV-SNP/NVIDIA CC quote verification test against a live Confidential VM with tampered-quote rejection.
- 50-member Team PQ-MLS add/remove drill proving removed member cannot decrypt post-removal turns and `O(log N)` commit size.
