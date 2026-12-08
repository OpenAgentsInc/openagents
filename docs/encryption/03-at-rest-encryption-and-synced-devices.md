# 03 · Encryption at Rest & How It Works With Synced and Offline/Desynced Devices

This specification defines how OpenAgents encrypts user data **at rest on every device and in the cloud**, while preserving fast offline-first UX, seamless multi-device sync, and automatic recovery for **offline / desynced devices** under the Two-Track Local (`\$0.00`) vs. Pro architecture. For live implementation status and clickable source links across Desktop, Web, iOS, Android, CLI, and Convex, see **[05 · Current Encryption Implementation & Source Reference](./05-implementation-reference.md)**.

---

## 1. Two-Layer Architecture: Local At-Rest vs. Cross-Device Sync E2EE

Separating **Layer 1 (Local Device At-Rest)** from **Layer 2 (Cross-Device Sync E2EE)** ensures that local disk encryption works 100% offline with zero user friction on every device, without coupling disk storage to cloud accounts or sync state.

```mermaid
flowchart LR
    subgraph DeviceA["Device A (Desktop / iOS / Android / Web / CLI)"]
        AppA["App Process\n(Plaintext in RAM only)"]
        LocalDB_A["Layer 1: Local At-Rest Store\n(Encrypted SQLite / Encrypted IndexedDB)\nKeyed by Device Local Master Key (DLMK)\nin Hardware Keychain / SE / DPAPI / Keystore"]
        OutboxA["Durable Encrypted OfflineOutbox\n(Seals ops ONCE under Epoch CDEK;\ncaches OA3E ciphertext for idempotent retry)"]
        AppA <--> LocalDB_A
        AppA --> OutboxA
    end

    subgraph Cloud["Convex / Object Storage (Zero-Knowledge Sync Relay for Tier A)"]
        KeyBundles["accountKeyEpochs + deviceKeyBundles\n(Signed EpochDirectory + ASK_epoch wrapped\nvia X25519+ML-KEM-768 per trusted device)"]
        CipherTables["Encrypted Sync Tables\n(conversations, turnEvents, memory,\ntranscripts, blobs — opaque OA3E ciphertext)"]
    end

    subgraph DeviceB["Device B (Synced OR Offline/Desynced Rejoining)"]
        OutboxB["Durable Encrypted OfflineOutbox"]
        LocalDB_B["Layer 1: Local At-Rest Store\n(Device B Hardware DLMK)"]
        AppB["App Process"]
        OutboxB <--> AppB
        AppB <--> LocalDB_B
    end

    OutboxA -->|"Layer 2: OA3E Ciphertext"| CipherTables
    CipherTables -->|"Layer 2: Pull afterSeq + keyEpoch"| AppB
    DeviceA <-->|"Signed EpochDirectory + PQ Key Wraps"| KeyBundles
    KeyBundles <-->|"Unwrap ASK_epoch on rejoin"| DeviceB
```

---

## 2. Layer 1: Local Device At-Rest Encryption (All 6 Platforms)

### 2.1 Current Local Storage Footprint & Target Encryption Design

| Platform | Local Storage Engines & Paths | Target Layer 1 At-Rest Mechanism | Device Local Master Key (`DLMK`) Custody | UX Impact |
| :--- | :--- | :--- | :--- | :--- |
| **Desktop (macOS / Win / Linux)** | Built-in `node:sqlite` DBs (`desktop.db`, `projects.sqlite`, `transcripts.sqlite`, `mcp-and-reviews.sqlite`, `conversations.db` FTS5, `stores/.../index.sqlite`) + JSONL (`memory/events.jsonl`, `transcripts/*.jsonl`) | **Page-level SQLite Encryption VFS** (preferred — transparently encrypts tables, B-trees, WAL, and FTS5 index via AES-256-GCM / XChaCha20-Poly1305) **OR** transitional `node:sqlite` AEAD column encryption (`OA3E`) + RAM-rebuilt/encrypted FTS5; JSONL encrypted per record with file-derived subkey; `0700` dirs / `0600` files everywhere. | 256-bit `DLMK` wrapped by OS hardware keychain via Electron `safeStorage` (macOS Keychain / Windows DPAPI / Linux `libsecret`). On headless Linux without a keyring daemon, prompt once for a session passphrase (`Argon2id`) held in RAM only. | **Zero** (unlocks silently on OS login) |
| **iOS** | Keychain + Secure Enclave + `WKWebView` IndexedDB + local transcripts | Hardware Keychain for all device credentials and tokens; **`NSFileProtectionCompleteUnlessOpen`** in `OpenAgents.entitlements`; Secure Enclave-wrapped `DLMK` (`AfterFirstUnlockThisDeviceOnly`, non-sync); inject ephemeral session subkey into `WKWebView` via native bridge so WebView IndexedDB is AEAD-encrypted at rest. | iOS Secure Enclave (`kSecAttrTokenIDSecureEnclave`) + Keychain. | **Zero** (unlocks silently with Face ID / device unlock) |
| **Android** | `AndroidKeyStore` AES-256-GCM + Chromium WebView IndexedDB | Store all device credentials and tokens inside the `AndroidKeyStore` AES-256-GCM vault; enable `setIsStrongBoxBacked(true)` with hardware TEE fallback; preserve `android:allowBackup="false"`; inject ephemeral session subkey to WebView IndexedDB layer; add hardware-backed device signing key matching iOS `DeviceKey.swift`. | Android Keystore (StrongBox / TEE). | **Zero** (unlocks silently with device unlock) |
| **Web (Browser)** | IndexedDB (`openagents_sync_cache_v1` for `LocalCache` & `OfflineOutbox`) + `localStorage` (UI hints only) | Encrypt all IndexedDB entries using WebCrypto `SubtleCrypto` (`AES-256-GCM`, non-extractable `CryptoKey` in RAM). Never store conversation content or secrets in `localStorage`. Wipe decrypted memory cache on logout / tab close. | Derived from WebAuthn Passkey PRF (`navigator.credentials.get({ extensions: { prf } })`) or unwrapped session `ASK` held as non-extractable `CryptoKey`. | **Zero day-to-day** (1 Passkey tap on fresh browser) |
| **CLI & Daemon** | `~/.openagents/{cli,coder,desktop,vault}/` | Store WorkOS tokens, Nostr keys, remote inference grants, and PQ vault seeds in OS Keychain / Credential Manager / `libsecret` by default. On headless Linux servers/daemons, seal `host/key` and daemon secrets via `systemd-creds` / TPM2 / KMS machine key instead of raw files. | OS Keychain / TPM2 / `systemd-creds`. | **Zero** |

### 2.2 Desktop SQLite Strategy (`node:sqlite` Compatibility)
Because OpenAgents Desktop currently uses Node.js's built-in `node:sqlite` (`DatabaseSync`), which does not ship with SQLCipher compiled in, Layer 1 rolls out cleanly in two non-breaking steps:
1. **Step 1A (Immediate, zero native build risk):** Keep `node:sqlite` and encrypt sensitive payload columns (`content`, `text`, `snapshot`, `toolArgs`, `diff`, `metadata`, `secrets`) with `DLMK`-derived per-table AEAD keys (`XChaCha20-Poly1305` / `AES-256-GCM`), enforce `0700`/`0600` permissions on all SQLite files, and store encrypted JSONL lines for `memory/events.jsonl` and transcripts.
2. **Step 1B (Whole-DB + FTS5 Encryption):** Adopt a page-level encrypted SQLite VFS (SQLCipher / `sqlite3mc` / Coax-compiled encrypted VFS) so **entire database files, WAL journals, and FTS5 inverted search indexes** (`~/.openagents/search/conversations.db`) are opaque ciphertext on disk with zero application query changes.

---

## 3. Layer 2: Hybrid Post-Quantum Multi-Device Key Hierarchy

To encrypt synced data at rest in Convex while allowing fast sync across up to 20 devices per user (Desktop, iOS, Android, Web, CLI) without re-encrypting every message per device, OpenAgents uses a **4-level key hierarchy**:

```mermaid
flowchart TD
    RK["Recovery Root (256-bit)\nPasskey PRF Slot + Optional 24-Word Recovery Kit\n(or Optional Hardware-Rate-Limited 6-Digit PIN)"]
    AIK["Account Identity Keypair (AIK)\nEd25519 + ML-DSA-65\n(Roots Trust Chain for Device Approvals & Epochs)"]

    subgraph Devices["Registered Trusted Devices (Upgraded `devices` Table)"]
        D1["Device 1 (MacBook)\nDK1_kem: X25519 + ML-KEM-768\nDK1_sig: Ed25519 + ML-DSA-65"]
        D2["Device 2 (iPhone)\nDK2_kem: X25519 + ML-KEM-768\nDK2_sig: SE P-256 + ML-DSA-65"]
        D3["Device 3 (Web / CLI)\nDK3_kem: X25519 + ML-KEM-768\nDK3_sig: Ed25519 + ML-DSA-65"]
    end

    ASK["Epoch Account Sync Key (ASK_e, 256-bit)\nRotated on device revocation or 180-day schedule"]
    EHB["Encrypted EpochHistoryBox\nOA3E(ASK_e, { ASK_1 .. ASK_{e-1} })\n(O(1) historical readability — no bulk DB re-encryption)"]

    CDEK["Per-Conversation / Collection DEK\nCDEK(convId, e) = HKDF(ASK_e, 'oa.conv.v3:' || convId || e)"]
    MSG["Per-Event / Per-Chunk Key\nBLAKE3-DeriveKey(CDEK, header_hash || chunk_idx)\n-> OA3E Ciphertext in Convex"]

    RK -->|"Wraps backup slot"| ASK
    RK -->|"Wraps backup slot"| AIK
    AIK -->|"Dual-signs EpochDirectory"| D1 & D2 & D3
    ASK -->|"Hybrid X25519+ML-KEM-768 wrap (~1.2 KiB)"| D1 & D2 & D3
    ASK --> EHB
    ASK --> CDEK --> MSG
```

### 3.1 Cryptographic Schema Additions in Convex (`apps/web/confect/tables/`)

1. **`devices` (upgraded canonical device registry):**
   - `accountId`, `deviceId`, `name`, `platform` (`desktop_mac | desktop_win | desktop_linux | ios | android | web | cli`)
   - `kemPublicKeyB64` (`1,216 B`: `X25519_pk || ML-KEM-768_ek`, or `1,600 B` for `ML-KEM-1024`)
   - `sigPublicKeyB64` (`Ed25519/P-256 || ML-DSA-65`)
   - `status: "pending" | "active" | "revoked"`
   - `approvedByDeviceId`, `approvalSig` (hybrid `Ed25519/P-256 + ML-DSA-65`)
   - `lastCommittedDeviceOpSeq: number` (**permanent monotonic watermark** — prevents replay duplication even after >30 days offline!)
   - `revokedAtMs` (**permanent tombstone — never purged**)
2. **`accountKeyEpochs` (new):**
   - `accountId`, `epoch: number` (`1, 2, 3...`), `minWriteEpoch: number`
   - `prevEpochHash: string` (hash chain preventing silent server rollback)
   - `epochDirectoryJson`: canonical sorted list of active `(deviceId, kemPubHash, sigPubHash)` for `epoch`
   - `epochHistoryBoxEnc`: `OA3E` ciphertext of prior `{ epoch -> ASK_prev }` encrypted under `ASK_epoch`
   - `directorySig`: hybrid `Ed25519 + ML-DSA-65` signature by an active trusted device (or `AIK`) over `(accountId, epoch, prevEpochHash, epochDirectoryJson)`
   - **Anti-injection guarantee:** Clients **refuse** to wrap `ASK` to any device not authenticated by a verified `EpochDirectory` chain, preventing a compromised server from silently injecting a rogue device key.
3. **`deviceKeyBundles` (new):**
   - Keyed by `(accountId, epoch, targetId)`:
     - `targetId = "dev:<deviceId>"`: `ASK_epoch` wrapped via hybrid `X25519 + ML-KEM-768` (`~1.2 KiB`) to that device's `kemPublicKeyB64`.
     - `targetId = "prf:<credentialId>"`: `ASK_epoch + AIK_sk` wrapped under WebAuthn Passkey PRF key.
     - `targetId = "recovery_kit"`: `ASK_epoch + AIK_sk` wrapped under the user's optional 256-bit Recovery Key (or hardware-rate-limited recovery PIN).

---

## 4. Device Enrollment & Onboarding UX (Minimizing User Friction)

The **only** moment zero-knowledge E2EE ever interacts with the user is signing into a brand-new device. OpenAgents supports three seamless onboarding paths (in priority order):

### Path A: Passkey PRF (Default — One Biometric Tap, Zero Seed Phrases)
- Builds directly on iOS 18's WebAuthn PRF plumbing already present in `apps/ios/Sources/Platform/KitPasskey.swift`, extended to Web, macOS Desktop, and Android.
- **First-time setup:** User taps Face ID / Touch ID / Windows Hello once -> passkey syncs silently via iCloud Keychain / Google Password Manager / 1Password -> client derives `PRF_KEK = HKDF(prf_output, "oa.e2ee.prf.v1:" || accountId)` and uploads `Wrap(PRF_KEK, ASK_1 + AIK_sk)` to `deviceKeyBundles`.
- **New device / fresh browser:** User signs in with WorkOS + **one Face ID / Touch ID tap** -> derives `PRF_KEK` -> unwraps `ASK_current + AIK_sk` -> generates hardware `DK_new`, self-signs `EpochDirectory` adding `DK_new`, and syncs immediately. Works even when all other devices are offline!

### Path B: Existing-Device Approve (Signal / Apple Style)
- New device signs in via WorkOS, generates hardware `(DK_new_kem, DK_new_sig)`, and registers `status: "pending"`.
- Existing online device (e.g., Mac) pops a notification: **"Approve new iPhone? Match code: 482-917"** (or scans QR).
- On tap, Mac signs `EpochDirectory` adding `DK_new`, wraps `ASK_current` to `DK_new_kem` via `X25519 + ML-KEM-768`, and uploads to `deviceKeyBundles`. iPhone unwraps and syncs automatically.

### Path C: Recovery Fallback (When All Devices & Passkey Cloud Are Lost)
- Optional **24-word Recovery Kit** (for power users / 1Password storage) or an optional **TEE/HSM-rate-limited 6-digit Recovery PIN** (5-attempt hardware lockout, matching Apple iCloud / WhatsApp backup UX).
- **Local-to-Pro Promotion (`POST /api/sync/promote`):** A user starting on the `\$0.00` Local track uses Layer 1 (`DLMK`) silently from Day 1. When they later upgrade to Pro and promote local projects/transcripts/memory, Desktop initializes `ASK_1` + Passkey PRF, decrypts selected records from Layer 1, runs client-side secret scanning, re-seals as `OA3E` under Layer 2, and syncs ciphertext to Convex.

---

## 5. How Offline & Desynced Devices Work (All 5 Hard Scenarios)

Everything below executes **100% silently in the background** — zero user prompts, zero manual conflict resolution, and zero lost edits.

### Scenario 1: Device Edits Offline and Reconnects (Same Key Epoch)
- **Unified Encrypted `OfflineOutbox` on Every Platform:** Wire a persistent encrypted outbox across Web (IndexedDB), Desktop (SQLite), iOS, and Android (not just Web).
- **Deterministic Ciphertext Retry (`sync-digest.v2`):**
  - When a device queues a mutation offline (e.g., `app-u:<convId>:<turnId>`), it seals the payload **once** into `OA3E` ciphertext with a fresh random `object_id` and persists those exact ciphertext bytes in the outbox.
  - `canonicalSyncDigest` hashes the immutable ciphertext envelope + routing header (`operation, conversation, turn, keyEpoch, ciphertextSha256, aadSha256, compute`).
  - Retries after flaky networks send byte-identical ciphertext -> identical digest -> Convex `applySync` returns idempotent `replayed: true` with zero `SyncConflictError`.
- **Interleaved Concurrent Edits:** Server assigns monotonic `turnEvents.sequence`; each encrypted event embeds `clientCreatedMs`, `deviceId`, and `parentTurnId` inside the ciphertext so clients render deterministic thread order without leaking timestamps to the server.

### Scenario 2: Device Is Offline/Desynced Across a Key Rotation (`Epoch N → N+1`)

```mermaid
sequenceDiagram
    participant Mac as MacBook (Online, Trusted)
    participant Srv as Convex Sync Relay
    participant Phone as iPhone (Offline / Desynced at Epoch N)
    participant Lost as Lost Laptop (Revoked at Epoch N)

    Note over Mac,Lost: User clicks "Remove device" on Lost Laptop while iPhone is on a flight
    Mac->>Srv: Rotate Epoch N -> N+1 (signed EpochDirectory excluding Lost)
    Mac->>Srv: Upload Wrap(DK_Mac, ASK_{N+1}), Wrap(DK_iPhone, ASK_{N+1}), EpochHistoryBox(ASK_N)
    Mac->>Srv: Set Lost status="revoked" (permanent tombstone) + revoke WorkOS sid

    Note over Lost: Lost Laptop reconnects later
    Lost->>Srv: Attempt sync with old sid or Epoch N
    Srv-->>Lost: 401 DEVICE_REVOKED (+ WipeDirective)
    Note over Lost: Excluded from deviceKeyBundles(N+1); zero access to any >= N+1 ciphertext

    Note over Phone: iPhone lands 3 days later with 12 queued Epoch-N outbox ops
    Phone->>Srv: Flush outbox op #1 (keyEpoch: N)
    Srv-->>Phone: 409 EPOCH_STALE { minWriteEpoch: N+1, currentEpoch: N+1 }
    Phone->>Srv: Fetch EpochDirectory chain (N -> N+1) + deviceKeyBundle(DK_iPhone, N+1)
    Phone->>Phone: Verify Mac's hybrid Ed25519+ML-DSA-65 sig on EpochDirectory(N+1)
    Phone->>Phone: Decapsulate Wrap(DK_iPhone, ASK_{N+1}) via X25519+ML-KEM-768
    Phone->>Phone: Re-seal 12 pending outbox ops from Epoch N -> N+1 (preserving opIds)
    Phone->>Srv: Flush 12 ops (keyEpoch: N+1) -> 200 OK
    Phone->>Srv: Pull missed turnEvents (afterSeq) spanning Epochs N & N+1
    Phone->>Phone: Decrypt Epoch N events with ASK_N & Epoch N+1 events with ASK_{N+1}
```

- **Asynchronous wrapping requires zero online round-trip:** Because Mac wraps `ASK_{N+1}` to iPhone's registered `DK_iPhone_kem` (`X25519 + ML-KEM-768`) asynchronously, iPhone can stay offline for days or weeks and catch up across 1 or 10 missed rotations (`N → N+10`) silently by verifying the signed `EpochDirectory` hash chain and unwrapping `ASK_{N+10}`.
- **Zero bulk DB re-encryption:** Historical events keep their `keyEpoch` tag and decrypt via `EpochHistoryBox` (`OA3E(ASK_{N+1}, { ASK_1..ASK_N })`), so rotating keys takes milliseconds regardless of history size.

### Scenario 3: Device Is Offline > 30 Days (Past `syncOperations` Retention)
- `syncOperations` receipts are pruned after 30 days. To prevent a 45-day-offline device from duplicating encrypted turns on replay:
  1. Every outbox op carries `(deviceId, deviceOpSeq)` using a monotonic counter per device.
  2. Convex permanently stores `devices.lastCommittedDeviceOpSeq` (8 bytes per device, never pruned) and idempotently skips any op with `deviceOpSeq <= lastCommittedDeviceOpSeq`.
  3. Server-to-client catchup lifts fixed page caps and supports optional client-encrypted periodic snapshot checkpoints so long-desynced devices jump straight to recent state and backfill older pages on demand.

### Scenario 4: Live Streaming `streamDeltas` Under E2EE
- Because AEAD ciphertexts cannot be string-concatenated server-side:
  1. The authoring client buffers streaming tokens locally for `200–350 ms` and publishes each batch as an independent framed `OA3E` ciphertext in `streamDeltas` (`deltaSeq: 1, 2, 3...`), keyed by `HKDF(CDEK, "oa.stream.v3:" || turnId)`.
  2. Subscribed devices decrypt frames in real time over the Convex WebSocket.
  3. On turn completion, the authoring device commits one canonical `OA3E` `turnEvent` and Convex deletes the ephemeral `streamDeltas` rows.

### Scenario 5: Device Revocation & Physical Theft
- One click ("Remove device") executes atomically:
  1. Marks `devices.status = "revoked"` and `revokedAtMs = now` permanently (never purged).
  2. Revokes the device's WorkOS session + `revokedSessions` entry + increments `desktopHosts.epoch += 1` (invalidating all remote exec grants) + unregisters `mobilePushDevices`.
  3. Rotates `epoch N → N+1` wrapping `ASK_{N+1}` exclusively to remaining active devices + recovery slots.
- **Post-Compromise Security guarantee:** Even if the stolen device later obtains a full Convex database dump, every turn written from `epoch N+1` onward is mathematically unreadable. Meanwhile, Layer 1 hardware-backed encryption (`NSFileProtectionCompleteUnlessOpen` / FileVault / StrongBox) protects cached historical data against locked physical theft.

---

## 6. Two-Track Compatibility Matrix: E2EE (`e2ee_pq`) vs. Pro Cloud KMS (`pro_cloud_cmek`)

OpenAgents maps each feature honestly onto the strongest protection tier physically compatible with its compute model, enforced by `#authority runtime/convex-sync/sync-egress-gate.coax`:

| Feature / Data Class | Tier A: Zero-Knowledge PQ E2EE (`e2ee_pq`) | Tier B: Pro Cloud KMS / CMEK (`pro_cloud_cmek`) | Tier C: Attested TEE (`pro_tee`, L3) | Architectural Notes |
| :--- | :---: | :---: | :---: | :--- |
| **Local-Compute Chats & Turns** (`compute: "local"`, Psionic / BYOK-local) | **Default** | Optional | N/A | Encrypted with `CDEK` -> opaque `OA3E` in Convex (`costMsat === 0`). |
| **Local Transcripts, Projects, Notes, Verified Memory** | **Default** | Optional | N/A | Layer 1 encrypted SQLite locally; Layer 2 `OA3E` synced across user's devices. |
| **CLI/Desktop Sealed Vault & ATIF Trace Archives** | **Default** | N/A | N/A | `OA3E` streaming PQ envelopes; zero server visibility. |
| **Full-Text & Semantic Search** | **Client-Side (Encrypted FTS5 + Local Embeddings)** | Convex BM25 + 1536-d Vector | TEE-hosted index | Tier A indexes locally inside encrypted SQLite FTS5 (`conversations.db`) + local embeddings (`Olmicro`/`Q-Inkling`) — instant & works offline. |
| **Mobile Push Notifications** | **Opaque Wake Push + On-Device Decrypt** | Standard preview | Opaque wake push | Server sends `{ type: "sync_wake", conversationId, eventSeq }` with zero message text; iOS `UNNotificationServiceExtension` / Android FCM worker fetches & decrypts locally before rendering the banner. |
| **Cloud Sandboxes, Managed Agents & Pro Cloud LLM Turns** | Requires TEE | **Default** | **Target L3** | Server executes LLM/sandbox & meters USD credits at the inference gateway; explicitly badged `Cloud-Processed (KMS Encrypted at Rest)`. |
| **Team Docs (`prosemirror-collab` OT)** | Optional future Yjs E2EE mode | **Default** | Optional | Server-authority OT parses ProseMirror steps in Convex; stays in Tier B until optional Private E2EE Docs (client-side Yjs CRDT over `OA3E` updates) ship. |
| **Multiplayer `@OpenAgents` Slack Agent & ExternalSessionSync** | N/A (external API boundary) | **Default** | Optional | Third-party Slack/Devin APIs handle plaintext at the integration boundary; stored in Convex under Cloud KMS / CMEK. |
| **Pre-Egress Secret Scanning** | **Client-side** (`localSyncPromoter.ts`) | Client + Server | Client + TEE | Runs locally before sealing `OA3E` so secrets never leave the device even in ciphertext. |
