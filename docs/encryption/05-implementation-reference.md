# 05 · Current Encryption Implementation & Source Reference

- **Last Verified Against `main`:** 2026-12-08
- **Companion Docs:** [README](./README.md) · [RFC-001](./RFC-001-openagents-encryption-and-pqc.md) · [01 · Assurance Levels & PQC](./01-assurance-levels-and-pqc-architecture.md) · [02 · Cloud KMS & CMEK](./02-cloud-kms-and-cmek-spec.md) · [03 · At-Rest & Synced Devices](./03-at-rest-encryption-and-synced-devices.md) · [04 · Implementation Plan](./04-implementation-plan.md)

This document is the **up-to-date implementation reference** for OpenAgents' encryption, post-quantum cryptography (PQC), key custody, multi-device zero-knowledge sync, and Enterprise BYOK/CMEK stack. Every section distinguishes what is **live in production today**, what is **shipped in repository code**, and where the exact implementation and verification tests live.

---

## 1. Live Status Matrix

| Layer / Subsystem | Status | Active Algorithms & Wire Prefix | Primary Entrypoints |
| :--- | :--- | :--- | :--- |
| **Edge TLS 1.3** | **Live in Production (19/19 domains)** | Hybrid `X25519MLKEM768` (`0x11ec`) + TLS 1.3 AEAD | [SarahTlsProbe.ts](../../apps/web/src/server/SarahTlsProbe.ts), `vendor/coax/coax/platform/tls-native.c` |
| **P2P & Cloud GPU Tunnels** | **Live / Default-On** | Hybrid `X25519 + ML-KEM-768` (`0x13`), directional ChaCha20-Poly1305 (15 min / 1 GiB rekey), `Ed25519 + ML-DSA-65` relay auth | [host-tunnel.coax](../../apps/daemon/host-tunnel.coax), [remoteTunnelTransport.ts](../../packages/agent/src/q/remoteTunnelTransport.ts), [remoteTunnelAttestation.ts](../../packages/agent/src/q/remoteTunnelAttestation.ts) |
| **Release & Update Signing** | **Live (`openagents-desktop-2026-v2`)** | Dual `Ed25519 + ML-DSA-65` (`openagents.desktop.update.v2`) | [update.coax](../../runtime/agent/desktop/update.coax), [host-update.coax](../../apps/daemon/host-update.coax), [release-host-binary.sh](../../apps/daemon/release-host-binary.sh) |
| **Device Identity & Sync JWTs** | **Live in Production** | `OA-Device-Proof v2` (`P-256 + ML-DSA-65`), `Ed25519` (EdDSA) + optional `ML-DSA-65` JWKS | [auth-device-crypto.coax](../../runtime/cloud/auth-device-crypto.coax), [DeviceKey.swift](../../apps/ios/Sources/Platform/DeviceKey.swift), [SyncTokenService.ts](../../apps/web/src/server/SyncTokenService.ts) |
| **Layer 1 · Desktop Local At-Rest** | **Shipped** | `oa_loc1:` (`AES-256-GCM`, 12B IV, 16B tag, canonical `base64url`, HKDF-SHA256 store subkeys from OS Keychain `safeStorage` or `scrypt(N=131072, r=8, p=1)`) | [localEncryptionKeyManager.ts](../../apps/desktop/src/main/localEncryptionKeyManager.ts), [localFieldCipher.ts](../../packages/agent/src/localFieldCipher.ts), [offlineOutbox.ts](../../apps/desktop/src/main/offlineOutbox.ts) |
| **Layer 1 · Browser / Mobile Local At-Rest** | **Shipped** | `oa_wloc1:` (non-extractable WebCrypto `AES-256-GCM` + WebAuthn CTAP2 `prf`), iOS Secure Enclave / Keychain (`CompleteUnlessOpen`), Android Keystore / StrongBox `AES-256-GCM` | [WebLocalCrypto.ts](../../apps/web/src/client/services/WebLocalCrypto.ts), [WebPasskeyPrf.ts](../../apps/web/src/client/services/WebPasskeyPrf.ts), [LocalCache.ts](../../apps/web/src/client/services/LocalCache.ts), [MobileAuthManager.kt](../../apps/android/app/src/main/java/com/openagents/app/MobileAuthManager.kt) |
| **Layer 1 · CLI Sealed Vault** | **Shipped** | `openagents.sealed-file.v2` (`X25519 + ML-KEM-768` + chunk-indexed AEAD) | [vault.coax](../../apps/cli/vault.coax), [vault-wire.coax](../../runtime/local/vault-wire.coax) |
| **Layer 2 Tier B · Cloud KMS & BYOK/CMEK (`pro_cloud_cmek`)** | **Live in Production** | `oa_v2:` (`VaultCryptoV2` HKDF-SHA256 + `AES-256-GCM` bound to tenant/table/record/epoch AAD; 32B DEKs wrapped by GCP Cloud KMS symmetric `AES-256` KEK; 5-min zeroized RAM LRU; `423 Locked` CMEK kill-switch) | [VaultCryptoV2.ts](../../apps/web/src/server/crypto/VaultCryptoV2.ts), [CloudKmsProvider.ts](../../apps/web/src/server/crypto/CloudKmsProvider.ts), [EncryptionKeyService.ts](../../apps/web/src/server/crypto/EncryptionKeyService.ts), [SessionEventStore.ts](../../apps/web/src/server/SessionEventStore.ts), [encryptionRoutes.ts](../../apps/web/src/server/routes/encryptionRoutes.ts) |
| **Layer 2 Tier A · Zero-Knowledge PQ Sync (`e2ee_pq`)** | **Live on Convex & Web/Desktop** | `OA3E` (`openagents.e2ee.v3`): Suite `0x0201` (`X25519 + ML-KEM-768`, `Ed25519 + ML-DSA-65`, `AES-256-GCM`, `BLAKE3` key commitment) & Suite `0x0202` (`ML-KEM-1024 + ML-DSA-87`); zero `.wasm` pure-TS browser/mobile parity | [pqc_envelope_v3.coax](../../runtime/crypto/pqc_envelope_v3.coax), [e2ee-v3.ts](../../packages/shared/src/e2ee-v3.ts), [e2ee-v3-browser.ts](../../packages/shared/src/e2ee-v3-browser.ts), [e2ee-key-hierarchy.ts](../../packages/shared/src/e2ee-key-hierarchy.ts), [sync.impl.ts](../../apps/web/confect/sync.impl.ts) |
| **Synced Devices, Passkey PRF, SAS/QR & Opaque Push** | **Live** | Passkey PRF (`oa-e2ee-prf-v1`), 256-bit Crockford Base32 Recovery Kit (`OA-...`), 6-digit SAS + `oa-pair-v1:` signed QR, `409 EPOCH_STALE` re-seal, `403/401 DEVICE_REVOKED` wipe, zero-plaintext `opaque_wake` APNs/FCM | [E2eeDeviceManager.ts](../../apps/web/src/client/services/E2eeDeviceManager.ts), [E2eeSecurityClient.ts](../../apps/web/src/client/services/E2eeSecurityClient.ts), [notifications.impl.ts](../../apps/web/confect/notifications.impl.ts), [OpaqueWakeNotification.swift](../../apps/ios/Sources/Platform/OpaqueWakeNotification.swift), [OpaqueWakeHandler.kt](../../apps/android/app/src/main/java/com/openagents/app/OpaqueWakeHandler.kt) |
| **Team PQ-MLS & E2EE CRDT Docs** | **Shipped (Code & 50-Member Drill)** | RFC 9420 TreeKEM over `X25519 + ML-KEM-768` (`O(log N)` member removal + PCS) + `OA3E`-sealed CRDT ops/compaction | [pq_mls_tree.coax](../../runtime/crypto/pq_mls_tree.coax), [pq-mls-team.ts](../../packages/shared/src/pq-mls-team.ts), [e2ee-collab-doc.ts](../../packages/shared/src/e2ee-collab-doc.ts) |
| **Layer 2 Tier C · Confidential Compute (`pro_tee`)** | **Verifier & UI Shipped; Fleet Pending** | Fail-closed Intel TDX / AMD SEV-SNP / NVIDIA CC quote verification binding `SHA-256(host_mlkem_ek)` | [teeQuoteVerifier.ts](../../packages/agent/src/q/teeQuoteVerifier.ts), [EncryptionTierBadge.ts](../../packages/ui/src/ai/EncryptionTierBadge.ts) |

---

## 2. End-to-End Data & Key Custody Flow

```mermaid
flowchart TB
    subgraph Client["Client Device (Desktop / Web / iOS / Android)"]
        Plain["In-Memory Session & Workspace State"]
        L1["Layer 1 Local At-Rest\nDesktop: oa_loc1: (Keychain/DPAPI/SecretService DLMK)\nWeb/Mobile: oa_wloc1: (WebCrypto + Passkey PRF / SE / Keystore)"]
        E2EE["Tier A Zero-Knowledge PQ Engine (e2ee_pq)\nOA3E (X25519 + ML-KEM-768 + Ed25519 + ML-DSA-65)\nPasskey PRF / Recovery Kit / 6-Digit SAS"]
        Consent["EncryptionTierConsentModal\n(Explicit user gate before promoting e2ee_pq -> Cloud)"]

        Plain <--> L1
        Plain --> E2EE
        Plain --> Consent
    end

    subgraph ControlPlane["OpenAgents Web / API Server (Pro Cloud Tier B)"]
        RamDek["TenantDekManager\n5-min LRU RAM Cache (Buffer.fill(0) on evict)"]
        VaultV2["VaultCryptoV2 (oa_v2:)\nHKDF-SHA256 + AES-256-GCM + Tenant/Table/Record/Epoch AAD"]
        RamDek --> VaultV2
    end

    subgraph KMS["Hardware KMS Boundary"]
        ProdKek["GCP Cloud KMS Default KEK\n(OA_KMS_KEY_RESOURCE, 90d rotation,\nleast-privilege cryptoKey IAM)"]
        TeamCmek["Enterprise Customer BYOK / CMEK\n(POST /api/teams/:teamId/cmk + /evict\nFails closed with HTTP 423 Locked)"]
    end

    subgraph Convex["Self-Hosted Convex Storage"]
        OpaqueRows["Opaque E2EE Tables\n(accountKeyEpochs, deviceKeyBundles,\ndevices, OA3E conversations/turnEvents)"]
        KmsRows["KMS Envelope Tables\n(tenantEncryptionKeys, cmkConfigurations,\noa_v2: conversations/turns/turnEvents/files/vaults)"]
    end

    E2EE -->|"Opaque OA3E Ciphertext\n(Zero server plaintext)"| OpaqueRows
    Consent -->|"HTTPS TLS 1.3 X25519MLKEM768"| VaultV2
    ProdKek <-->|"Wrap / Unwrap 32B DEK"| RamDek
    TeamCmek <-->|"Wrap / Unwrap 32B Team DEK"| RamDek
    VaultV2 <-->|"oa_v2: Ciphertext"| KmsRows
```

---

## 3. Envelope & Wire Formats Quick Reference

| Prefix / Magic | Layer & Tier | Format & Cryptographic Construction | Implementation |
| :--- | :--- | :--- | :--- |
| `oa_loc1:` | Layer 1 (Desktop & Agent Local Disk) | `oa_loc1:<ivB64Url>:<tagB64Url>:<ctB64Url>` — `AES-256-GCM` (`12B` IV, `16B` tag, strict canonical `base64url` round-trip check) keyed by `HKDF-SHA256(dlmk, "oa.local-at-rest.v1", storeName)` with UTF-8 table/record AAD. | [localFieldCipher.ts](../../packages/agent/src/localFieldCipher.ts), [localEncryptionKeyManager.ts](../../apps/desktop/src/main/localEncryptionKeyManager.ts) |
| `oa_wloc1:` | Layer 1 (Browser / Mobile IndexedDB) | `oa_wloc1:<ivB64>:<ctAndTagB64>` — WebCrypto `AES-256-GCM` with non-extractable `CryptoKey` (or Passkey PRF HKDF subkey) and record-scoped AAD. | [WebLocalCrypto.ts](../../apps/web/src/client/services/WebLocalCrypto.ts) |
| `oa_v2:` | Layer 2 Tier B (`pro_cloud_cmek`) | `oa_v2:<keyEpoch>:<ivB64Url>:<tagB64Url>:<ctB64Url>` — `AES-256-GCM` (`12B` CSPRNG IV, `16B` tag) under `HKDF-SHA256(dek, salt, "oa.vault.v2\0" + tableName + "\0" + subPurpose)` with length-prefixed AAD `(version, tableName, tenantScope, tenantId, recordId, keyEpoch)`. | [VaultCryptoV2.ts](../../apps/web/src/server/crypto/VaultCryptoV2.ts) |
| `OA3E` (`0x4f 0x41 0x33 0x45`) | Layer 2 Tier A (`e2ee_pq`) | Binary `openagents.e2ee.v3` streaming envelope: suite `0x0201` (`X25519 + ML-KEM-768` + `Ed25519 + ML-DSA-65`) or `0x0202` (`ML-KEM-1024 + ML-DSA-87`), `BLAKE3` key-commitment tag, `64 KiB` chunked `AES-256-GCM` with monotonic chunk index + final-chunk flag preventing truncation/splice. | [pqc_envelope_v3.coax](../../runtime/crypto/pqc_envelope_v3.coax), [e2ee-v3.ts](../../packages/shared/src/e2ee-v3.ts), [e2ee-v3-browser.ts](../../packages/shared/src/e2ee-v3-browser.ts) |
| `OA-XXXXX-...` | Tier A Recovery Kit | 256-bit entropy + 16-bit SHA-256 checksum encoded as 11×5-character Crockford Base32 groups (55 chars, strict zero trailing-padding-bit validation); derives `KEK_recovery` via `HKDF-SHA256` to wrap `{ AIK_priv, ASK_latest }`. | [e2ee-key-hierarchy.ts](../../packages/shared/src/e2ee-key-hierarchy.ts) |
| `oa-pair-v1:` | Tier A Device Pairing | Base64url JSON QR payload carrying candidate `{ accountId, deviceId, kemPublicKeyB64, sigPublicKeyB64, sasCode }` dual-signed by candidate `Ed25519 + ML-DSA-65` device key. | [e2ee-key-hierarchy.ts](../../packages/shared/src/e2ee-key-hierarchy.ts), [E2eeSecurityClient.ts](../../apps/web/src/client/services/E2eeSecurityClient.ts) |

---

## 4. Detailed Subsystem Implementation & Source Map

### 4.1 Post-Quantum Primitives (`#authority` Coax + Isomorphic Zero-`.wasm` TypeScript)
- **Coax `#authority` Primitives (`0` surviving mutants):**
  - `vendor/coax/coax/lib/crypto/{ml_kem,ml_dsa,slh_dsa,x25519,aes_gcm,xchacha20_poly1305,hkdf,blake3,sha3}.coax` — constant-time lattice/elliptic-curve/AEAD implementations in `OpenAgentsInc/coax`.
  - [pqc_envelope_v3.coax](../../runtime/crypto/pqc_envelope_v3.coax) — `#authority` reference implementation of `OA3E` (`0x0201`, `0x0202`, `0x0203`).
  - [argon2id.coax](../../runtime/crypto/argon2id.coax) — `#authority` RFC 9106 Argon2id KDF.
  - [pq_mls_tree.coax](../../runtime/crypto/pq_mls_tree.coax) — `#authority` RFC 9420 TreeKEM group ratcheting.
  - [sync-egress-gate.coax](../../runtime/convex-sync/sync-egress-gate.coax) — `#authority` Two-Track egress & `encryptionTier` downgrade refusal policy (`cxs_admit_tier_transition`, `cxs_admit_e2ee_write`).
- **Shared TypeScript (`@openagentsinc/shared`, Node + Browser + Mobile WKWebView with zero `.wasm`):**
  - [e2ee-v3.ts](../../packages/shared/src/e2ee-v3.ts) — Node OpenSSL 3.5+ `OA3E` provider + pluggable `Oa3eCryptoProvider` registry.
  - [e2ee-v3-browser.ts](../../packages/shared/src/e2ee-v3-browser.ts) — Pure-TypeScript browser/mobile `Oa3eCryptoProvider` (`browserOa3eCryptoProvider`, `installBrowserOa3eCryptoProvider`) satisfying iOS `apps/ios/check.sh` zero-`.wasm` invariants while maintaining byte-for-byte interop with Node and Coax.
  - [pqc-sha3.ts](../../packages/shared/src/pqc-sha3.ts) — FIPS 202 Keccak-f[1600] (`SHA3-256`, `SHA3-512`, `SHAKE128`, `SHAKE256` incremental XOF).
  - [pqc-curve25519.ts](../../packages/shared/src/pqc-curve25519.ts) — RFC 7748 `X25519` (rejecting low-order points) & RFC 8032 `Ed25519` (canonical `S < L` enforcement).
  - [pqc-ml-kem.ts](../../packages/shared/src/pqc-ml-kem.ts) — FIPS 203 `ML-KEM-512`, `ML-KEM-768`, and `ML-KEM-1024` (`KeyGen`, `Encaps`, `Decaps` with Fujisaki–Okamoto implicit rejection & modulus validation).
  - [pqc-ml-dsa.ts](../../packages/shared/src/pqc-ml-dsa.ts) — FIPS 204 `ML-DSA-44`, `ML-DSA-65`, and `ML-DSA-87` (`KeyGen`, hedged/deterministic `Sign`, `Verify` with infinity-norm and hint monotonicity checks).

### 4.2 Cloud KMS Envelope Encryption & Enterprise BYOK/CMEK (`apps/web/src/server/`)
- **Core KMS & Vault Engine:**
  - [VaultCryptoV2.ts](../../apps/web/src/server/crypto/VaultCryptoV2.ts) — `oa_v2:` AEAD seal/open, HKDF subkeys, legacy `v1:` transparent decryption, and strict AAD checks.
  - [CloudKmsProvider.ts](../../apps/web/src/server/crypto/CloudKmsProvider.ts) — `GcpCloudKmsAdapter` (pure `node:crypto` RS256 service-account JWT exchange via `OA_GCP_SERVICE_ACCOUNT_JSON` or metadata server; `OA_KMS_KEY_RESOURCE` KEK URI), `LocalDevKmsAdapter` (hard-blocked when `isProductionEnvironment` is true), `TenantDekManager` (5-minute RAM DEK cache zeroized on TTL/LRU/eviction), and `CmekUnavailableError` (`HTTP 423 Locked`).
  - [EncryptionKeyService.ts](../../apps/web/src/server/crypto/EncryptionKeyService.ts) — Effect v4 service backed by Convex `tenantEncryptionKeys` and `cmkConfigurations`.
  - [encryptionRoutes.ts](../../apps/web/src/server/routes/encryptionRoutes.ts) — `GET /api/encryption/status`, `POST /api/teams/:teamId/cmk`, and `POST /api/teams/:teamId/cmk/evict`.
- **Pro Cloud Stores Encrypted at Rest (`oa_v2:`):**
  - [SessionEventStore.ts](../../apps/web/src/server/SessionEventStore.ts), [sessionEventCrypto.ts](../../apps/web/src/server/sessionEventCrypto.ts), [sessionEventConvex.ts](../../apps/web/src/server/sessionEventConvex.ts), [sessionEventCompaction.ts](../../apps/web/src/server/sessionEventCompaction.ts), [sessionEventBackfill.ts](../../apps/web/src/server/sessionEventBackfill.ts), [ProjectWorkspaceStore.ts](../../apps/web/src/server/ProjectWorkspaceStore.ts), [WorkspaceQueries.ts](../../apps/web/src/client/queries/WorkspaceQueries.ts), and [kmsHydrationBridge.ts](../../apps/web/src/client/services/kmsHydrationBridge.ts) — envelope-encrypts Pro Cloud `conversations.{title,triageSummary,blockedQuestion}`, `turns.{request,workspace,snapshot,error}`, and `turnEvents.{text,toolArgs,diff}` before writing to Convex while leaving `e2ee_pq` `OA3E` envelopes untouched. All pre-cutover historical Convex rows have been backfilled to `oa_v2:` via [backfill-session-events-kms.ts](../../apps/web/scripts/backfill-session-events-kms.ts) (`pnpm --dir apps/web run backfill:kms`).
  - [PlatformV1CoreService.ts](../../apps/web/src/server/PlatformV1CoreService.ts) — `workspaceFiles` encryption with team `cmkKeyId` and `423 Locked` enforcement.
  - [TraceArchiveStore.ts](../../apps/web/src/server/TraceArchiveStore.ts), [MemoryLedgerStore.ts](../../apps/web/src/server/MemoryLedgerStore.ts), [SessionUploadStore.ts](../../apps/web/src/server/SessionUploadStore.ts) — KMS-backed encryption for ATIF trace archives, durable memory facts, and session uploads.
  - Credential & token vaults: [ProviderVaultCrypto.ts](../../apps/web/src/server/ProviderVaultCrypto.ts), [BrowserSessionVault.ts](../../apps/web/src/server/BrowserSessionVault.ts), [CredentialVault.ts](../../apps/web/src/mcp/CredentialVault.ts), [GitHubConnectionStore.ts](../../apps/web/src/server/GitHubConnectionStore.ts), [ScopedConnectorStore.ts](../../apps/web/src/server/connectors/ScopedConnectorStore.ts), [AtifPrivacyService.ts](../../apps/web/src/server/AtifPrivacyService.ts).

### 4.3 Multi-Device PQ Sync, Offline Outbox & Opaque Push
- **Key Hierarchy & Device Lifecycle:**
  - [e2ee-key-hierarchy.ts](../../packages/shared/src/e2ee-key-hierarchy.ts) — Account Identity Key (`AIK`), Device Keypair (`DK`), Epoch Account Sync Key (`ASK_epoch`), `EpochHistoryBox`, dual-signed hash-chained `EpochDirectory`, 6-digit `computeDeviceSasCode`, Passkey PRF wrapping (`oa-e2ee-prf-v1`), and 256-bit Crockford Base32 Recovery Kit.
  - [offline-outbox-core.ts](../../packages/shared/src/offline-outbox-core.ts), [OfflineOutbox.ts](../../apps/web/src/client/services/OfflineOutbox.ts), [offlineOutbox.ts](../../apps/desktop/src/main/offlineOutbox.ts) — seals queued mutations once with stable `(deviceId, deviceOpSeq)` and automatically re-seals under `ASK_{epoch+1}` upon `409 EPOCH_STALE`.
  - [E2eeDeviceManager.ts](../../apps/web/src/client/services/E2eeDeviceManager.ts) & [E2eeSecurityClient.ts](../../apps/web/src/client/services/E2eeSecurityClient.ts) — browser/desktop coordinator for Passkey PRF onboarding, Recovery Kit export/unlock, SAS/QR device approval, and 1-click device revocation (`Epoch N -> N+1`).
- **Convex Tables & Sync Handlers (`apps/web/confect/`):**
  - Tables: [devices.ts](../../apps/web/confect/tables/devices.ts), [accountKeyEpochs.ts](../../apps/web/confect/tables/accountKeyEpochs.ts), [deviceKeyBundles.ts](../../apps/web/confect/tables/deviceKeyBundles.ts), [tenantEncryptionKeys.ts](../../apps/web/confect/tables/tenantEncryptionKeys.ts), [cmkConfigurations.ts](../../apps/web/confect/tables/cmkConfigurations.ts), [conversations.ts](../../apps/web/confect/tables/conversations.ts), [turnEvents.ts](../../apps/web/confect/tables/turnEvents.ts), [streamDeltas.ts](../../apps/web/confect/tables/streamDeltas.ts).
  - Handlers: [e2eeDevices.impl.ts](../../apps/web/confect/e2eeDevices.impl.ts), [encryptionKeys.impl.ts](../../apps/web/confect/encryptionKeys.impl.ts), [sync.impl.ts](../../apps/web/confect/sync.impl.ts), [snapshots.impl.ts](../../apps/web/confect/snapshots.impl.ts), [notifications.impl.ts](../../apps/web/confect/notifications.impl.ts).
- **Mobile Opaque Wake Push:**
  - [OpaqueWakeNotification.swift](../../apps/ios/Sources/Platform/OpaqueWakeNotification.swift) (iOS Notification Service Extension decrypting previews locally on-device) and [OpaqueWakeHandler.kt](../../apps/android/app/src/main/java/com/openagents/app/OpaqueWakeHandler.kt) (Android FCM opaque wake handler).

### 4.4 Interactive Security UI & Promotion Consent Gates
- **Settings → Encryption, Synced Devices & Enterprise CMEK (`apps/web/src/client/`):**
  - [EncryptionSecuritySection.ts](../../apps/web/src/client/components/EncryptionSecuritySection.ts) & [EncryptionSecurityCommands.ts](../../apps/web/src/client/commands/EncryptionSecurityCommands.ts) — main Settings security controller wired into [SettingsPage.ts](../../apps/web/src/client/pages/SettingsPage.ts).
  - [EncryptionE2eeOnboardingPanel.ts](../../apps/web/src/client/components/EncryptionE2eeOnboardingPanel.ts) — 1-tap Passkey PRF enable, 256-bit Recovery Kit dialog, and 3-tab device unlock (`Passkey` / `Recovery` / `SAS`).
  - [EncryptionSyncedDevicesPanel.ts](../../apps/web/src/client/components/EncryptionSyncedDevicesPanel.ts) — live device table, 6-digit SAS + signed QR approval modal, and 1-click `Remove` with epoch rotation.
  - [EncryptionTeamCmekPanel.ts](../../apps/web/src/client/components/EncryptionTeamCmekPanel.ts) — Enterprise BYOK/CMEK URI configuration, live wrap/unwrap probe, and instant RAM DEK cache eviction.
- **Shared Badges & Honest Promotion Consent (`@openagentsinc/ui`):**
  - [EncryptionTierBadge.ts](../../packages/ui/src/ai/EncryptionTierBadge.ts) — `EncryptionTierBadge` + `EncryptionTierConsentModal`, gating `e2ee_pq -> pro_cloud_cmek` promotion in Settings, [mobileTargetStripView.ts](../../apps/web/src/client/app/views/mobileTargetStripView.ts), and [TeamSlackAgentHost.ts](../../apps/web/src/client/components/TeamSlackAgentHost.ts).

---

## 5. Automated Verification Suites

Run all encryption, PQC KAT, KMS/CMEK, multi-device desync, local disk raw-inspection, and interactive UI tests locally:

```sh
# 1. Shared PQC KATs (NIST ACVP ML-KEM-512/768/1024 + ML-DSA-44/65/87), OA3E browser<->Node interop, key hierarchy & 50-member PQ-MLS drill
pnpm --dir packages/shared test

# 2. UI tier badges & consent modal tests
pnpm --dir packages/ui test tests/encryption-tier-badge.test.ts

# 3. Desktop Layer 1 raw-disk inspection drill (SQLite + JSONL zero-plaintext check, safeStorage/scrypt, AAD & canonical base64url tamper rejection)
pnpm --dir apps/desktop test src/main/localAtRestEncryption.test.ts

# 4. Web KMS/CMEK kill-switch, SessionEventStore + Pro stores oa_v2: at-rest, 3-device offline desync rotation, opaque push & interactive UI play tests
pnpm --dir apps/web exec vitest run \
  src/tests/VaultCryptoV2AndKms.test.ts \
  src/tests/SessionEventStoreKms.test.ts \
  src/tests/SessionEventBackfillKms.test.ts \
  src/tests/ProStoresKmsAtRest.test.ts \
  src/tests/E2eeMultiDeviceDesyncE2E.test.ts \
  src/tests/E2eeSyncAndOpaquePush.test.ts \
  src/tests/EncryptionSecurityHardening.test.ts \
  src/tests/EncryptionTierBadgeUi.play.test.ts \
  src/tests/EncryptionSecurityInteractiveUi.play.test.ts

# 5. Coax #authority crypto & sync-egress suites (requires vendor/coax initialized)
./vendor/coax/coax/bin/coax test runtime/crypto/pqc_envelope_v3.coax --library
./vendor/coax/coax/bin/coax test runtime/crypto/argon2id.coax --library
./vendor/coax/coax/bin/coax test runtime/crypto/pq_mls_tree.coax --library
./vendor/coax/coax/bin/coax test runtime/convex-sync/sync-egress-gate.coax --library
./vendor/coax/coax/bin/coax test runtime/cloud/auth-device-crypto.coax --library
```

---

## 6. Completed Migrations & Remaining Optional Horizons

- **Historical Pre-Cutover Convex Backfill (Completed Live):** 100% of historical Pro Cloud `conversations`, `turns`, and `turnEvents` rows in production and staging Convex have been re-sealed in place under `oa_v2:` via [backfill-session-events-kms.ts](../../apps/web/scripts/backfill-session-events-kms.ts) with cold-instance SHA-256 hydration verification and `0` remaining plaintext rows.

### Optional Future Horizons
1. **Production Confidential Compute (`pro_tee`) Hardware Cluster:** Enclave quote verification ([teeQuoteVerifier.ts](../../packages/agent/src/q/teeQuoteVerifier.ts)) and UI tier disclosure ([EncryptionTierBadge.ts](../../packages/ui/src/ai/EncryptionTierBadge.ts)) are shipped; live `pro_tee` execution awaits dedicated Intel TDX / AMD SEV-SNP / NVIDIA CC cluster provisioning.
2. **AWS KMS BYOK Adapter Transport:** `KmsProvider` and team CMEK schemas already model `aws_kms` alongside `gcp_kms`; adding AWS KMS SigV4 `Encrypt`/`Decrypt` transport in [CloudKmsProvider.ts](../../apps/web/src/server/crypto/CloudKmsProvider.ts) will enable cross-cloud AWS BYOK tenants.
