# 04 · Encryption & Post-Quantum Engineering Implementation Plan

This document turns Specifications `01`–`03` into a concrete, dependency-ordered **6-wave engineering rollout (`Wave E0` → `Wave E5`)** with exact target modules, `#authority` Coax contracts, schema changes, and mandatory real end-to-end verification drills.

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
1. **`apps/web/src/server/crypto/VaultCryptoV2.ts` & `CloudKmsProvider.ts`:**
   - Implement `VaultCryptoV2` (HKDF-SHA256 per-table/per-purpose subkeys, `AES-256-GCM` `{ authTagLength: 16 }`, strict 12B IV / 16B tag checks, null-delimited version-bound AAD, zeroized temporary buffers).
   - Implement `GcpCloudKmsAdapter` with a 5-minute LRU RAM DEK cache (zeroized on eviction) + `LocalDevKmsAdapter` (strictly refused in production).
2. **Confect Schema & Migrations (`apps/web/confect/tables/`):**
   - Add `tenantEncryptionKeys.ts` and `cmkConfigurations.ts`.
   - Wire `workspaceFiles.cmkKeyId` (`apps/web/confect/platformApi.impl.ts`) to resolve team CMEK-wrapped DEKs and fail closed with `423 Locked` when a customer revokes their KMS key.
   - Add background cron `rekeyWrappedDeks` (`apps/web/confect/crons.ts`) for zero-downtime 90-day KEK version re-wrapping and active lazy DEK rotation across all encrypted tables (`providerAccountSecrets`, `vaultCredentials`, `browserSessions`, `mcpCredentials`, `oauthConnections`, `githubTokens`, `slackWorkspaces`, `webhookEndpoints`).
3. **HSM-Backed PQ Release Signing:**
   - Provision `oa-release-ed25519-prod` and `oa-release-mldsa65-prod` in GCP Cloud KMS (`openagentsgemini`) + offline `SLH-DSA-SHA2-128s` root backup.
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
1. **Desktop (`apps/desktop/src/main/`, `packages/agent/src/`):**
   - Introduce `DesktopLocalKeyManager` wrapping a 256-bit `DLMK` in Electron `safeStorage` (macOS Keychain / Windows DPAPI / Linux Secret Service; explicit `Argon2id` passphrase prompt on headless Linux).
   - **Step 2A:** Encrypt sensitive columns across `desktop.db`, `projects.sqlite`, `transcripts.sqlite`, `mcp-and-reviews.sqlite`, and `stores/.../index.sqlite`; encrypt `memory/events.jsonl` and transcript `.jsonl` per record; enforce `0700`/`0600` permissions uniformly.
   - **Step 2B:** Integrate page-level encrypted SQLite VFS so `conversations.db` (FTS5) and all SQLite DBs + WAL files are transparently encrypted at the page layer.
2. **iOS (`apps/ios/`):**
   - Add `NSFileProtectionCompleteUnlessOpen` to `OpenAgents.entitlements`.
   - Store all device credentials and tokens exclusively in Keychain (`AfterFirstUnlockThisDeviceOnly`, non-sync).
   - Bridge a Secure Enclave-derived session subkey into `WKWebView` for IndexedDB encryption.
3. **Android (`apps/android/`):**
   - Store all device credentials and tokens in the `AndroidKeyStore` AES-256-GCM vault with StrongBox preference (`setIsStrongBoxBacked(true)` + TEE fallback) and `android:allowBackup="false"`.
   - Bridge an ephemeral session subkey into Chromium WebView for IndexedDB encryption.
4. **Web (`apps/web/src/client/services/LocalCache.ts`, `OfflineOutbox.ts`):**
   - Add `SubtleCrypto` AES-256-GCM encryption layer over `openagents_sync_cache_v1` IndexedDB entries using a non-extractable `CryptoKey` derived from session/Passkey PRF. Keep `localStorage` strictly limited to non-sensitive UI layout/theme hints.
5. **CLI & Daemon (`apps/cli/`, `apps/daemon/`):**
   - Make OS Keychain/Keyring default for CLI tokens, Nostr keys, remote inference grants, and independent PQ vault root seeds; support `systemd-creds` / TPM2 sealing for headless daemon hosts.

### Verification Gate (Wave E2)
- **Raw Disk Inspection Drill:** Write sentinel strings (unique prompt, secret token, transcript phrase) on Mac Desktop, Web Chrome, iOS Simulator, and CLI -> close app -> run `strings` / `hexdump` over `~/.openagents/`, `~/.config/openagents/`, IndexedDB LevelDB files, and iOS app container -> verify **zero plaintext matches**.
- Cold-restart and airplane-mode offline search drill verifying FTS5 search and transcript reads remain < 50 ms with zero UX prompts.

---

## Wave E3 · `openagents.e2ee.v3` (`OA3E`), Unified `devices` & Cross-Platform `OfflineOutbox`

**Objective:** Build the `#authority` streaming key-committing PQ envelope, upgrade the Convex device/key-epoch schema, and ship a durable encrypted `OfflineOutbox` on every client platform.

### Deliverables & Target Modules
1. **Coax `#authority` Crypto Primitives (`vendor/coax/coax/lib/crypto/`):**
   - `pqc_envelope_v3.coax`: Implement `OA3E` (suites `0x0201` ML-KEM-768, `0x0202` ML-KEM-1024, `0x0203` AES-GCM-SIV; 64 KiB streaming chunks; `BLAKE3` key commitment; optional `Ed25519 + ML-DSA-65/87` sender signature). Export C + WASM bindings (`packages/shared/src/e2ee-v3.ts`).
   - `argon2id.coax`: Implement `#authority` RFC 9106 Argon2id (`0` surviving mutants) and graduate `scrypt_nip49.coax` erasure/normalization to production.
   - Migrate `runtime/cloud/{auth-recover-crypto,nostr-custody-crypto}.coax` and `apps/cli/vault.coax` onto `OA3E` for arbitrary-size streaming envelopes and PQ sender signatures.
2. **Convex Schema & Sync Engine (`apps/web/confect/`):**
   - Upgrade `devices.ts` with `kemPublicKeyB64`, `sigPublicKeyB64`, `status`, `approvalSig`, `lastCommittedDeviceOpSeq`, and permanent `revokedAtMs`.
   - Add `accountKeyEpochs.ts` and `deviceKeyBundles.ts`.
   - Update `sync.impl.ts` & `packages/shared/src/sync-digest.ts` (`sync-digest.v2`) to accept `OA3E` ciphertext envelopes, enforce `minWriteEpoch` (`409 EPOCH_STALE`), deduplicate permanently via `lastCommittedDeviceOpSeq`, and support framed `OA3E` `streamDeltas`.
   - Add `encryptionTier: "e2ee_pq" | "pro_cloud_cmek" | "pro_tee"` to `conversations`, `projects`, `packages/shared/src/mode.ts`, and `#authority runtime/convex-sync/sync-egress-gate.coax`.
3. **Cross-Platform Encrypted `OfflineOutbox`:**
   - Extract shared outbox state machine into `packages/shared/src/offline-outbox.ts` backed by encrypted IndexedDB (Web) and encrypted SQLite (Desktop/iOS/Android), sealing each op once and caching exact ciphertext bytes for deterministic retry.

### Verification Gate (Wave E3)
- Cross-host Known-Answer Test (KAT) parity across Coax C, Coax WASM, and TypeScript (`OA3E` round-trip, chunk reorder/truncation rejection, commitment-tag tamper rejection, sender-sig verification).
- Coax `coax mutate --changed` = `0` surviving mutants on `pqc_envelope_v3.coax`, `argon2id.coax`, and `sync-egress-gate.coax`.
- Inspect Convex documents for a Tier A local-compute synced thread to prove zero plaintext in `conversations`, `turns`, `turnEvents`, and `streamDeltas`.

---

## Wave E4 · Passkey PRF Onboarding, Epoch Rotation & Opaque Wake Push

**Objective:** Deliver the complete, zero-friction multi-device E2EE user experience — including seamless new-device onboarding, 1-click device revocation, automatic desynced-device recovery, and E2EE push notifications.

### Deliverables & Target Modules
1. **Device Onboarding (`KitPasskey.swift`, `apps/web/src/client/`, `apps/desktop/src/main/`):**
   - Wire WebAuthn Passkey PRF across iOS, macOS Desktop, Web, and Android to wrap/unwrap `ASK_current + AIK_sk` with one biometric tap.
   - Implement SAS 6-digit / QR device-to-device approval flow for adding devices when a passkey cloud isn't used.
   - Implement optional 24-word Recovery Kit export & optional TEE/HSM-rate-limited 6-digit Recovery PIN.
2. **Automatic Desynced-Device Catchup & Revocation (`AppConvexSync.ts`, `confect/accounts.impl.ts`):**
   - Wire `409 EPOCH_STALE` handler to fetch and verify the signed `EpochDirectory` chain, unwrap `ASK_new`, silently re-seal pending outbox entries, and flush cleanly.
   - Wire 1-click "Remove device" in Settings to atomically tombstone `devices.revokedAtMs`, revoke WorkOS session & `desktopHosts` epoch, rotate `ASK_epoch → epoch + 1`, and wrap exclusively to remaining active devices.
3. **Opaque Wake Push (`confect/notifications.impl.ts`, iOS `NotificationServiceExtension`, Android FCM worker):**
   - Strip message text from APNs/FCM payloads for `e2ee_pq` conversations; send `{ type: "sync_wake", conversationId, eventSeq }` and decrypt the notification preview on-device using hardware-backed `DLMK`/`ASK`.
4. **Honest Workspace Badges (`packages/ui/`):**
   - Display explicit protection tier indicators (`End-to-End Post-Quantum Encrypted` vs. `Cloud-Processed (KMS Encrypted at Rest)`) and consent prompt before promoting an `e2ee_pq` thread to a Pro Cloud Sandbox or Slack bridge.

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

### Deliverables
1. **CNSA 2.0 Profile (`suite_id = 0x0202`):** Enable workspace/enterprise policy switch to `X25519 + ML-KEM-1024`, `ML-DSA-87`, and `SLH-DSA-SHA2-256s`.
2. **Attested Confidential Compute (`pro_tee`):** Deploy Pro inference gateway & Cloud Sandbox runners on Intel TDX / AMD SEV-SNP + NVIDIA CC with PQ-bound hardware quote verification in `remoteTunnelAttestation.ts` and client-side ephemeral `CDEK` wrapping to the attested enclave.
3. **PQ-MLS for Shared Teams (`RFC 9420`):** Implement `#authority` MLS 1.0 TreeKEM with `MLS_256_X25519MLKEM768_CHACHA20POLY1305_SHA512_MLDSA65` for shared Team conversations (`conversations.teamId`), providing `O(log N)` member removal with Post-Compromise Security.
4. **Optional E2EE Collaborative Docs:** Add client-side encrypted Yjs CRDT mode over `OA3E` updates for private E2EE documents alongside server-authority Pro Team Docs.

### Verification Gate (Wave E5)
- Real hardware TDX/SEV-SNP/NVIDIA CC quote verification test against a live Confidential VM with tampered-quote rejection.
- 50-member Team PQ-MLS add/remove drill proving removed member cannot decrypt post-removal turns and `O(log N)` commit size.
