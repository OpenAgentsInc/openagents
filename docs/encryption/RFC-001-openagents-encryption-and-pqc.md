# RFC-001 · Securing OpenAgents: Post-Quantum Encryption, Encrypted-at-Rest Storage, Cloud KMS & Zero-Knowledge Multi-Device Sync

- **Status:** Open for Public Comment (Human & AI Agent Security Review Welcome)
- **Date:** 2026-12-07
- **Repository:** `https://github.com/OpenAgentsInc/openagents` (core primitives in `https://github.com/OpenAgentsInc/coax`)
- **Companion Specs:** [01 · Assurance Levels & PQC](./01-assurance-levels-and-pqc-architecture.md) · [02 · Cloud KMS & CMEK](./02-cloud-kms-and-cmek-spec.md) · [03 · At-Rest & Synced/Desynced Devices](./03-at-rest-encryption-and-synced-devices.md) · [04 · Implementation Plan](./04-implementation-plan.md) · **[05 · Current Implementation & Source Reference](./05-implementation-reference.md)** · **[RFC-002 · Confidential Inference (`OACI v1`)](./RFC-002-confidential-inference.md)**

---

## 1. Mission & Why We Are Requesting Public Comment

**Our goal is simple and ambitious: we intend to make OpenAgents the most secure AI system in the world for both local and cloud workflows — without punishing users with painful security UX.**

AI agents are rapidly becoming the highest-value targets on any computer or corporate network. They touch source code, credentials, private transcripts, personal memory, browser sessions, internal documents, and cloud sandboxes across laptops, phones, browsers, and servers. Yet most AI tools today treat encryption as an afterthought — relying on generic disk encryption, plaintext databases, classical-only TLS, and opaque "trust us" privacy claims.

We are publishing our full encryption architecture, post-quantum roadmap, Cloud KMS/CMEK design, and multi-device sync protocol in the open **before** locking in final wire formats so that:
1. **Cryptographers and security engineers** can stress-test our threat models, wire formats, KEM combiners, key hierarchies, and recovery flows.
2. **External developers and their AI security agents** can clone this repository, inspect both our `#authority` Coax crypto implementations and our TypeScript/Effect application stack, and tell us where we can tighten the design further.
3. **Users and enterprise teams** can see — in plain language and verifiable code — exactly what is encrypted, where keys live, what OpenAgents servers can and cannot see at each milestone, and how we get to full end-to-end and confidential-compute security.

> [!IMPORTANT]
> **Responsible Disclosure:** For architectural discussion, cryptographic trade-offs, and RFC feedback, please open a public GitHub Issue or Discussion referencing `RFC-001`. If you or your review agent discover an active security vulnerability in live code, **please do not file a public issue** — report it privately via GitHub Private Security Advisories (`https://github.com/OpenAgentsInc/openagents/security/advisories/new`).

---

## 2. Plain-English Primer (For Anyone Tuning In for the First Time)

If you are new to OpenAgents, here is how the system fits together and what this encryption architecture covers:

### 2.1 What OpenAgents Is
OpenAgents is an open-source, unified AI agent platform running across **Desktop (macOS, Windows, Linux via Electron)**, **Web**, **iOS**, **Android**, **CLI**, and **Cloud Sandboxes**. It operates on a **Two-Track Architecture**:
- **Local Track (`\$0.00`, offline-first):** Run local models (via our Psionic inference runtime) or BYO API keys directly on your machine with local SQLite storage and zero cloud egress.
- **Pro Cloud Track (USD credits):** Sync conversations, transcripts, notes, and memory across all your devices via Convex, run remote Cloud Sandboxes / Managed Agents, collaborate in Team Docs & Slack, and connect enterprise tools.

### 2.2 What We Are Building (The 5 Pillars)
1. **Post-Quantum Hybrid Cryptography Everywhere (`L1`–`L3`):**
   - Adversaries can capture encrypted traffic or cloud ciphertexts today and decrypt them later with a cryptographically relevant quantum computer (**Harvest-Now-Decrypt-Later / HNDL**).
   - We use **hybrid constructions** combining proven classical algorithms (`X25519`, `Ed25519`, `P-256`) with NIST-standardized post-quantum algorithms (**FIPS 203 `ML-KEM-768/1024`**, **FIPS 204 `ML-DSA-65/87`**, **FIPS 205 `SLH-DSA`**) across TLS 1.3 (`X25519MLKEM768`), P2P/Cloud GPU tunnels, software updates, device identity proofs, and encrypted envelopes. Security holds as long as *either* the classical or post-quantum assumption holds.
2. **Application-Layer Encryption at Rest on Every Device (Layer 1):**
   - Local storage on Desktop (SQLite databases & JSONL transcripts/memory), Web (IndexedDB), iOS (Secure Enclave + `NSFileProtectionCompleteUnlessOpen`), Android (StrongBox/Keystore), and CLI/Daemon (OS Keychain / TPM2) is encrypted with a hardware-backed **Device Local Master Key (`DLMK`)** that unlocks silently on OS login — working 100% offline with zero user prompts.
3. **Cloud KMS Envelope Encryption & Enterprise BYOK/CMEK (`Tier B`):**
   - For server-managed vaults and Pro Cloud-processed data, raw master keys never live in app env vars or databases. Master Key Encryption Keys (`KEK`) stay inside **GCP Cloud KMS HSMs**, wrapping per-tenant 256-bit Data Encryption Keys (`DEK`) cached briefly in zeroized RAM (~5 min TTL).
   - Enterprise teams can point `cmkKeyId` at a KMS key in **their own cloud account (BYOK/CMEK)** for an instant cryptographic kill-switch and full audit logs.
4. **Zero-Knowledge Post-Quantum Multi-Device Sync (`Tier A` — `openagents.e2ee.v3` / `OA3E`):**
   - Personal synced chats, transcripts, notes, memory, and vaults are encrypted client-side into streaming, key-committing `OA3E` ciphertexts keyed by an **Epoch Account Sync Key (`ASK_epoch`)** wrapped asynchronously via `X25519 + ML-KEM-768/1024` to each of your trusted devices.
   - **Zero onerous day-to-day UX:** Onboarding a new device takes **one Passkey PRF biometric tap** (Face ID / Touch ID / Windows Hello) or a 1-tap Approve from an existing device.
   - **Offline & desynced devices just work:** If your phone is offline for days — even while you revoke a lost laptop and rotate keys (`Epoch N -> N+1`) — when your phone reconnects, it receives `409 EPOCH_STALE`, verifies the dual-signed `EpochDirectory` chain, unwraps `ASK_{N+1}` asynchronously with its own ML-KEM key, silently re-seals its queued offline outbox, and catches up with zero duplicate messages and zero conflict prompts.
5. **Confidential Compute (Attested TEE) & PQ-MLS Teams (`L3` / `Tier C`):**
   - Long-term, Pro Cloud Agent compute runs inside hardware-attested Confidential VMs (**Intel TDX / AMD SEV-SNP / NVIDIA Confidential Computing**) whose hardware quote commits to an ephemeral hybrid PQ key, and shared Team workspaces use **PQ-MLS (RFC 9420)** for `O(log N)` member removal with Post-Compromise Security.

### 2.3 Radical Honesty About Trust Boundaries (Zero Security Theater)
We explicitly refuse to blur the line between **KMS-encrypted cloud** and **zero-knowledge E2EE**. Our policy engine (`runtime/convex-sync/sync-egress-gate.coax`) and UI disclose three distinct tiers:

| Tier | Honest Label Shown to Users | What It Covers | What OpenAgents Servers Can See |
| :--- | :--- | :--- | :--- |
| **Tier A (`e2ee_pq`)** | *End-to-End Post-Quantum Encrypted* | Local-compute synced chats, transcripts, projects, notes, verified memory, sealed vaults, ATIF archives | **Zero plaintext** (opaque `OA3E` ciphertext + routing IDs only; search runs locally on encrypted SQLite FTS5; push notifications use opaque wake pings decrypted on-device) |
| **Tier B (`pro_cloud_cmek`)** | *Cloud-Processed (KMS Encrypted at Rest)* | Cloud Sandboxes, Managed Agents, Pro Cloud LLM turns, Slack Agent, Team Docs (`prosemirror-collab` OT), Hybrid Server RAG | **Server processes plaintext** during active execution/indexing; database at rest is envelope-encrypted via GCP Cloud KMS (or customer BYOK/CMEK) |
| **Tier C (`pro_tee`, Wave E5)** | *Confidential Compute (Hardware-Attested)* | Attested TEE Cloud Agents & Sandboxes + PQ-MLS Teams | **Zero cloud-operator visibility** (keys wrapped strictly to verified hardware enclave quotes) |

---

## 3. Codebase & Specification Map (For Human & AI Agent Reviewers)

Everything below is in the public repository so you — or your AI coding/security review agents — can audit the exact specs alongside the live code.

### 3.1 Architecture Specifications (`docs/encryption/`)
| File | What to Review |
| :--- | :--- |
| [docs/encryption/README.md](./README.md) | High-level design principles, Two-Layer model, and spec index. |
| [docs/encryption/01-assurance-levels-and-pqc-architecture.md](./01-assurance-levels-and-pqc-architecture.md) | `L0`–`L3` Assurance Levels, NIST FIPS 203/204/205 profiles, tunnel/update/device-proof PQ standards, `openagents.e2ee.v3` (`OA3E`) binary wire format, Argon2id/scrypt KDF standard. |
| [docs/encryption/02-cloud-kms-and-cmek-spec.md](./02-cloud-kms-and-cmek-spec.md) | `VaultCryptoV2`, GCP Cloud KMS DEK/KEK envelope flow, RAM cache zeroization, 90-day rotation, Enterprise BYOK/CMEK (`cmkKeyId`) kill-switch, HSM PQ release signing, Confect key tables. |
| [docs/encryption/03-at-rest-encryption-and-synced-devices.md](./03-at-rest-encryption-and-synced-devices.md) | Platform-by-platform Layer 1 storage (Desktop `node:sqlite`/VFS, iOS, Android, Web, CLI/Daemon), Layer 2 PQ multi-device key hierarchy, Passkey PRF/SAS onboarding, all 5 offline/desynced device protocols, Local vs. Pro compatibility matrix. |
| [docs/encryption/04-implementation-plan.md](./04-implementation-plan.md) | 6-wave engineering rollout (`Wave E0` → `Wave E5`), target modules, `#authority` Coax contracts, and real E2E verification drills (including the 3-device offline/desynced rotation drill). |
| [docs/encryption/05-implementation-reference.md](./05-implementation-reference.md) | **Up-to-date implementation status & source map:** Live production matrix, envelope prefix table (`oa_loc1:`, `oa_wloc1:`, `oa_v2:`, `OA3E`), and clickable links to every Coax, TypeScript, Convex, mobile, and UI module + test suite. |

### 3.2 Where the Cryptography & Security Code Lives in the Repo

> **Submodule note for reviewers:** Core Coax language & `#authority` cryptographic libraries live in the `vendor/coax` git submodule (`https://github.com/OpenAgentsInc/coax`). Run `git submodule update --init --depth 1 vendor/coax` after cloning so your agent can inspect the cryptographic primitives directly.

| Domain | Exact Paths in Repository | Notes for Reviewers |
| :--- | :--- | :--- |
| **Post-Quantum & Core Crypto Primitives (Coax `#authority`)** | `vendor/coax/coax/lib/crypto/ml_kem.coax`<br>`vendor/coax/coax/lib/crypto/ml_dsa.coax`<br>`vendor/coax/coax/lib/crypto/slh_dsa.coax`<br>`vendor/coax/coax/lib/crypto/shrincs.coax`<br>`vendor/coax/coax/lib/crypto/pqc_envelope.coax`<br>`vendor/coax/coax/lib/crypto/x25519.coax`<br>`vendor/coax/coax/lib/crypto/xchacha20_poly1305.coax`<br>`vendor/coax/coax/lib/crypto/aes_gcm.coax`<br>`vendor/coax/coax/lib/crypto/hkdf.coax`, `blake3.coax`, `sha3.coax`, `scrypt_nip49.coax`<br>`runtime/crypto/pqc_envelope_v3.coax`<br>`runtime/crypto/argon2id.coax`<br>`runtime/crypto/pq_mls_tree.coax`<br>`vendor/coax/coax/platform/tls-native.c` | `#authority` files enforce mutation testing (`coax mutate`, 0 surviving mutants across `runtime/crypto/{pqc_envelope_v3,argon2id,pq_mls_tree}.coax` and `runtime/convex-sync/sync-egress-gate.coax`: 1,937 mutants, 1,914 killed, 23 equivalent, 0 survived; 266/266 library tests). Inspect `OA3E` (`0x0201`/`0x0202`/`0x0203`), RFC 9106 Argon2id, RFC 9420 PQ-MLS TreeKEM, constant-time arithmetic, zeroization (`secure_zero`), and OpenSSL TLS 1.3 `X25519MLKEM768` group policy. |
| **P2P / Cloud GPU E2EE Tunnels & Hardware TEE Verification** | `vendor/coax/coax/lib/p2p/handshake_pqc.coax`<br>`vendor/coax/coax/lib/p2p/handshake_pqc_kem.coax`<br>`vendor/coax/coax/lib/p2p/transport_utp_e2ee.coax`<br>`apps/daemon/host-tunnel.coax`<br>`apps/daemon/infer-tunnel-relay.coax`<br>`packages/agent/src/q/remoteTunnelTransport.ts`<br>`packages/agent/src/q/remoteTunnelAttestation.ts`<br>`packages/agent/src/q/teeQuoteVerifier.ts`<br>`docs/agent-q/CLOUD_GPU_TUNNEL_SPEC.md` | Hybrid `X25519 + ML-KEM-768` claim-and-pin KEX, `#authority p2p_kex_admit` downgrade policy, directional ChaCha20-Poly1305 framing with 15 min / 1 GiB rekeying, BEP 29 uTP direct-UDP multipath, and fail-closed Intel TDX / AMD SEV-SNP / NVIDIA CC quote verification (`teeQuoteVerifier.ts`). |
| **CLI Sealed Vault & Software Update Verification** | `apps/cli/vault.coax`<br>`runtime/local/vault-wire.coax`<br>`runtime/agent/desktop/update.coax`<br>`apps/daemon/host-update.coax`<br>`apps/daemon/release-host-binary.sh` | Independent 96-byte PQ vault seed + `openagents.sealed-file.v2` chunk AAD; dual-signature `openagents.desktop.update.v2` (`Ed25519 + ML-DSA-65`). |
| **Cloud Auth, Recovery, Custody & Egress Gates (Coax `#authority`)** | `runtime/cloud/auth-device-crypto.coax`<br>`runtime/cloud/auth-recover-crypto.coax`<br>`runtime/cloud/nostr-custody-crypto.coax`<br>`runtime/convex-sync/sync-egress-gate.coax`<br>`runtime/pay/wallet-vault.coax`<br>`protocols/proto/auth/*` | `OA-Device-Proof v2` (`hybrid-p256-mldsa65`), PQ recovery/custody v2 envelopes, fail-closed Two-Track sync egress & `encryptionTier` transition/write gates (`cxs_admit_tier_transition`, `cxs_admit_e2ee_write`), PQ wallet backup authority. |
| **Cloud KMS, Enterprise CMEK & Server Vaults (TypeScript / Effect)** | `apps/web/src/server/crypto/VaultCryptoV2.ts`<br>`apps/web/src/server/crypto/CloudKmsProvider.ts`<br>`apps/web/src/server/crypto/EncryptionKeyService.ts`<br>`apps/web/src/server/routes/encryptionRoutes.ts`<br>`apps/web/src/server/{SessionEventStore,sessionEventCrypto,sessionEventConvex}.ts`<br>`apps/web/src/server/{PlatformV1CoreService,TraceArchiveStore,MemoryLedgerStore,SessionUploadStore}.ts`<br>`apps/web/src/server/Auth.ts`<br>`apps/web/src/server/SyncTokenService.ts`<br>`apps/web/src/server/ProviderVaultCrypto.ts`<br>`apps/web/src/server/BrowserSessionVault.ts`<br>`apps/web/src/mcp/CredentialVault.ts`<br>`apps/web/src/server/GitHubConnectionStore.ts`<br>`apps/web/src/server/connectors/ScopedConnectorStore.ts`<br>`apps/web/src/server/AtifPrivacyService.ts`<br>`apps/web/src/server/secrets/{SecretProvider,OnePasswordSecretProvider}.ts`<br>`apps/web/src/server/routes/secretRoutes.ts` | Live GCP Cloud KMS (`oa_v2:`) + Enterprise BYOK CMEK DEK wrapping with 5-minute zeroized RAM cache and `423 Locked` kill-switch (`/api/encryption/status`, `/api/teams/:teamId/cmk*`), encrypting `SessionEventStore` (`conversations`, `turns`, `turnEvents`), `workspaceFiles`, traces, memories, uploads, and credential vaults; Ed25519 (EdDSA) + optional ML-DSA-65 sync JWTs. |
| **Shared TypeScript E2EE (`OA3E`), Pure-TS PQC, PQ-MLS, CRDT & Outbox Core** | `packages/shared/src/e2ee-v3.ts`<br>`packages/shared/src/e2ee-v3-browser.ts`<br>`packages/shared/src/pqc-{sha3,curve25519,ml-kem,ml-dsa}.ts`<br>`packages/shared/src/e2ee-key-hierarchy.ts`<br>`packages/shared/src/pq-mls-team.ts`<br>`packages/shared/src/e2ee-collab-doc.ts`<br>`packages/shared/src/offline-outbox-core.ts`<br>`packages/shared/src/{mode,sync-digest}.ts` | Streaming key-committing `OA3E` envelopes (`0x0201`/`0x0202`/`0x0203`) with zero-`.wasm` pure-TypeScript browser/mobile `Oa3eCryptoProvider` (NIST ACVP KATs + Node OpenSSL 3.5 interop), 4-level hybrid PQ key hierarchy (`AIK`, `DK`, `ASK_epoch`, `EpochHistoryBox`, signed `EpochDirectory` chain, Passkey PRF & 256-bit Crockford Base32 Recovery Kit), `O(log N)` PQ-MLS team TreeKEM, E2EE CRDT docs, and durable offline outbox state machine. |
| **Multi-Device Sync, Opaque Wake Push, Interactive Security UI & Convex Schemas** | `apps/web/confect/tables/{devices,accountKeyEpochs,deviceKeyBundles,tenantEncryptionKeys,cmkConfigurations,syncOperations,conversations,turnEvents,streamDeltas,workspaceFiles,revokedSessions}.ts`<br>`apps/web/confect/{sync,snapshots,e2eeDevices,notifications,encryptionKeys}.impl.ts`<br>`apps/web/src/client/services/{AppConvexSync,E2eeDeviceManager,E2eeSecurityClient,WebPasskeyPrf,WebLocalCrypto,kmsHydrationBridge,LocalCache,OfflineOutbox,SharedSyncNormalizer}.ts`<br>`packages/ui/src/ai/EncryptionTierBadge.ts`<br>`apps/web/src/client/components/{EncryptionSecuritySection,EncryptionE2eeOnboardingPanel,EncryptionSyncedDevicesPanel,EncryptionTeamCmekPanel}.ts`<br>`apps/web/src/client/commands/EncryptionSecurityCommands.ts`<br>`apps/desktop/src/main/{localEncryptionKeyManager,offlineOutbox,localSyncPromoter}.ts` | Live Convex WS sync with `409 EPOCH_STALE` recovery, `403/401 DEVICE_REVOKED` wipe, permanent `deviceOpSeq` deduplication, zero-plaintext `opaque_wake` APNs/FCM push, interactive Passkey PRF + Recovery Kit + Synced Devices SAS/QR + Team CMEK UI, and `EncryptionTierConsentModal` promotion gates. |
| **Local Storage, Mobile Opaque Push & Hardware Key Custody** | `packages/agent/src/localFieldCipher.ts`<br>`apps/desktop/src/main/{localEncryptionKeyManager,offlineOutbox,storage,localProjectsStore,localTranscriptsStore,mcp/desktopMcpStore,vm/secretMasker}.ts`<br>`packages/agent/src/{agentStores,conversationSearch,verifiedMemory}.ts`<br>`packages/agent/src/q/secretScrubber.ts`<br>`apps/ios/Sources/Platform/{AppAuth,DeviceKey,KitPasskey,OpaqueWakeNotification}.swift`<br>`apps/android/app/src/main/java/com/openagents/app/{MobileAuthManager,MobileCloudSessionBridge,OpaqueWakeHandler,OpenAgentsMessagingService}.kt` | `oa_loc1:` AES-256-GCM field cipher with strict canonical `base64url` validation, `DesktopLocalKeyManager` (`DLMK` in Electron `safeStorage` + HKDF store subkeys), encrypted SQLite/JSONL/IndexedDB at rest, iOS Secure Enclave `OA-Device-Proof v2` + `OpaqueWakeNotification` + Keychain + iOS 18 Passkey PRF, Android Keystore AES-256-GCM + `OpaqueWakeHandler` FCM sanitizer. |
| **Verification & E2E Security Test Suites** | `packages/shared/tests/e2ee-v3-browser-parity.test.ts`<br>`apps/desktop/src/main/localAtRestEncryption.test.ts`<br>`apps/web/src/tests/VaultCryptoV2AndKms.test.ts`<br>`apps/web/src/tests/SessionEventStoreKms.test.ts`<br>`apps/web/src/tests/ProStoresKmsAtRest.test.ts`<br>`apps/web/src/tests/E2eeMultiDeviceDesyncE2E.test.ts`<br>`apps/web/src/tests/E2eeSyncAndOpaquePush.test.ts`<br>`apps/web/src/tests/EncryptionSecurityHardening.test.ts`<br>`apps/web/src/tests/EncryptionTierBadgeUi.play.test.ts`<br>`apps/web/src/tests/EncryptionSecurityInteractiveUi.play.test.ts`<br>`apps/android/app/src/test/java/com/openagents/app/MobileCoreTests.kt` | NIST ACVP PQC KATs & browser/Node `OA3E` parity, raw-disk SQLite/JSONL zero-plaintext drill, Cloud KMS/CMEK `423 Locked` kill-switch + `SessionEventStore` `oa_v2:` round-trip, 6-step 3-device offline/desynced rotation E2E drill, opaque wake push enforcement, and interactive UI play tests. |

### 3.3 Quickstart for Reviewing With Your Own AI Agent

```sh
git clone --depth 1 https://github.com/OpenAgentsInc/openagents.git
cd openagents
git submodule update --init --depth 1 vendor/coax

# Optional: fetch prebuilt Coax compiler to run #authority crypto tests & mutation checks
vendor/coax/coax/build.sh
./vendor/coax/coax/bin/coax test runtime/crypto/pqc_envelope_v3.coax --library
./vendor/coax/coax/bin/coax test runtime/crypto/argon2id.coax --library
./vendor/coax/coax/bin/coax test runtime/crypto/pq_mls_tree.coax --library
./vendor/coax/coax/bin/coax test runtime/convex-sync/sync-egress-gate.coax --library
./vendor/coax/coax/bin/coax test runtime/cloud/auth-device-crypto.coax --library
./vendor/coax/coax/bin/coax test runtime/local/vault-wire.coax --library

# Run TypeScript KMS, E2EE desync, opaque push, UI badge & hardening test suites
pnpm install
pnpm --dir packages/shared test
pnpm --dir apps/web exec vitest run \
  src/tests/VaultCryptoV2AndKms.test.ts \
  src/tests/SessionEventStoreKms.test.ts \
  src/tests/ProStoresKmsAtRest.test.ts \
  src/tests/E2eeMultiDeviceDesyncE2E.test.ts \
  src/tests/E2eeSyncAndOpaquePush.test.ts \
  src/tests/EncryptionTierBadgeUi.play.test.ts \
  src/tests/EncryptionSecurityInteractiveUi.play.test.ts \
  src/tests/EncryptionSecurityHardening.test.ts

# Verify iOS Swift & Android Kotlin opaque wake + DeviceKey v2 modules
swiftc -parse apps/ios/Sources/Platform/OpaqueWakeNotification.swift apps/ios/Sources/Platform/DeviceKey.swift
(cd apps/android && ./gradlew :app:compileDebugKotlin :app:testDebugUnitTest --offline --no-daemon)
```

**Suggested review prompt for your security/cryptography agent:**
> Read `docs/encryption/RFC-001-openagents-encryption-and-pqc.md`, `docs/encryption/RFC-002-confidential-inference.md`, and `docs/encryption/01` through `04`. Cross-check our locked `openagents.e2ee.v3` (`OA3E`) wire format, Cloud KMS envelope design, Passkey PRF onboarding, and offline/desynced key-epoch rotation protocol against `vendor/coax/coax/lib/crypto/`, `apps/web/confect/sync.impl.ts`, and `apps/web/src/client/services/OfflineOutbox.ts`. Identify any subtle cryptographic weaknesses, downgrade vectors, nonce/key-commitment edge cases, or offline-sync race conditions, and stress-test our seven architectural decisions in §4 of RFC-001.

---

## 4. Key Architectural Decisions & Adversarial Review Targets

Rather than leaving foundational choices undecided, we state our concrete engineering position and rationale on each of these seven design points — aligned with our shipped `OA3E`, KMS, and local-encryption implementations — and invite external cryptographers, systems engineers, and AI review agents to challenge any weak assumptions or edge cases:

1. **`OA3E` AEAD & Key Commitment (`Doc 01 §3`):**
   - **Decision:** Keep `XChaCha20-Poly1305` paired with an **explicit 32-byte `BLAKE3-Keyed` header commitment tag (`commit_tag`) and per-chunk derived subkeys** (`0x0201`/`0x0202`), plus optional `AES-256-GCM` (`0x0203`), rather than collapsing to Chan–Rogaway `CTX` over individual AEAD tags alone.
   - **Rationale:** In streaming multi-chunk envelopes (long transcripts, large vaults, and `RFC-002` confidential inference streams), a header-level 32-byte `commit_tag` lets receivers verify full 256-bit key-and-header commitment **at chunk 0 before allocating or streaming gigabytes**, keeps commitment security independent of the underlying 128-bit Poly1305/GHASH tag, and composes identically across cipher suites.
   - **What to stress-test:** Check for any cross-suite confusion, chunk-boundary truncation, or splice attacks across `commit_tag`, `be64(k)`, and `is_final` in `runtime/crypto/pqc_envelope_v3.coax`.

2. **Default Hybrid KEM Level — `ML-KEM-768` (`0x0201`) vs. `ML-KEM-1024` (`0x0202`) (`Doc 01 §2`):**
   - **Decision:** Use **tiered suite selection** — default to **NIST Level 3 `X25519 + ML-KEM-768` (`0x0201`)** for high-frequency interactive sessions, routine multi-device sync, and Tier 1–3 inference (`RFC-002`), and promote directly to **CNSA 2.0 Level 5 `X25519 + ML-KEM-1024 + ML-DSA-87` (`0x0202`)** for long-lived cryptographic roots (`deviceKeyBundles`, Recovery Kits, sealed vaults, and Tier 4 `tee-gpu`/`tee-cloud` enterprise workloads).
   - **Rationale:** Because `deviceKeyBundles` and sealed vaults wrap a single `DEK` once per epoch/device, the `+480 B` capsule overhead of `ML-KEM-1024` is effectively free while buying 20–50 year HNDL headroom; meanwhile `0x0201` keeps high-frequency interactive handshakes and zero-`.wasm` browser/iOS pure-TS operations fast and aligned with TLS 1.3 `X25519MLKEM768` across all `19/19` domains.
   - **What to stress-test:** Verify strict suite-downgrade refusal so a malicious server or relay cannot coerce a `0x0202` vault, key bundle, or Tier 4 session down to `0x0201`.

3. **Passkey PRF & Account Recovery Ergonomics (`Doc 03 §4`):**
   - **Decision:** Keep **Passkey PRF + 256-bit Crockford Base32 Recovery Kit (`OA-XXXXX-...`)** as the primary zero-knowledge recovery foundation (shipped in `e2ee-key-hierarchy.ts`), and pair it with an **optional opt-in Hardware-Attested TEE Recovery Vault (`OPAQUE` + strictly rate-limited 6-digit PIN sealed inside a `NIP-ATT` `tee-cloud` enclave with 5-attempt lockout)** rather than social Shamir recovery by default.
   - **Rationale:** Social Shamir secret sharing creates fragile UX and social-engineering vectors for individual developers, whereas an attested TEE rate-limited escrow (following the Signal SVR / Apple iCloud Keychain Escrow model) keeps recovery material zero-knowledge to OpenAgents operators while preventing permanent lockout if a user loses both their passkey cloud and printed Recovery Kit. Users who want zero cloud escrow simply leave PIN recovery disabled.
   - **What to stress-test:** Enclave rollback resistance for the 5-attempt lockout counter (binding counter state to monotonic hardware/transparency checkpoints under `NIP-ATT`).

4. **Desktop SQLite Encryption Strategy (`Doc 03 §2.2`):**
   - **Decision:** **Stay on Node.js's built-in `node:sqlite` (`DatabaseSync`) with shipped `localFieldCipher.ts` (`oa_loc1:` AES-256-GCM field encryption + encrypted/blind-indexed FTS5 sidecar)** as the production baseline, and **do not adopt `better-sqlite3-multiple-ciphers`**. Defer any Coax-compiled page-level VFS to a future opt-in only if full schema/row-count hiding beyond OS FDE (FileVault / BitLocker / LUKS2) becomes required.
   - **Rationale:** Native third-party SQLite N-API addons (`better-sqlite3-multiple-ciphers`) introduce fragile cross-platform packaging and Electron ABI breaks across macOS universal, Windows x64/ARM64, and Linux AppImage builds. Built-in `node:sqlite` + `oa_loc1:` has zero native addon dependencies, already passes our raw-disk zero-plaintext verification drill (`localAtRestEncryption.test.ts`), and defends sensitive content against unprivileged local malware while the OS volume is unlocked.
   - **What to stress-test:** Confirm zero plaintext residue in SQLite WAL/SHM frames, `PRAGMA temp_store = MEMORY` sort buffers, or unencrypted index/metadata columns.

5. **`EpochHistoryBox` vs. Re-Encryption & Server Rollback Resistance (`Doc 03 §3 & §5`):**
   - **Decision:** **Keep `O(1)` `EpochHistoryBox` as the default device-revocation path (`Epoch N -> N+1`)**, add an **optional user-triggered "Deep Scrub / Re-encrypt Thread" background job** for high-sensitivity conversations, and defend against server-induced device-list forks via **hash-chained, dual-signed (`Ed25519 + ML-DSA-65`) `EpochDirectory` records verified against client-pinned monotonic `(epoch_id, dir_hash)` + optional external transparency/Nostr witnesses**.
   - **Rationale:** Mandatory full-DB re-encryption on every lost device breaks offline/mobile ergonomics, whereas `EpochHistoryBox` excludes the revoked device from `ASK_{N+1}` immediately in `O(1)`. An explicit per-thread Deep Scrub covers the targeted case where an attacker captured both a revoked device and server ciphertexts, and monotonic `(epoch_id, prev_dir_hash)` pinning prevents silent history/device-list forks.
   - **What to stress-test:** Race conditions and deterministic resolution (`409 EPOCH_STALE` in `sync.impl.ts`) when two offline devices simultaneously rotate epochs.

6. **Cloud KMS / Enterprise CMEK Cache TTL (`Doc 02 §2 & §5`):**
   - **Decision:** Enforce a **two-tier zeroized RAM DEK cache TTL** — **5 minutes** for default Pro Cloud KMS (`oa_v2:`), tightened to a **`<= 60-second` hard unwrap TTL + synchronous explicit eviction (`POST /api/teams/:teamId/cmk/evict` + Cloud Audit Log / PubSub revocation hook)** for Enterprise BYOK/CMEK tenants.
   - **Rationale:** Default Pro tenants get minimal KMS latency and API cost, while Enterprise CMEK customers receive a hard `<= 60 s` worst-case cryptographic kill-switch SLA (`423 Locked`) even if they revoke their CMK directly in GCP/AWS IAM without invoking `/evict` — and sub-second revocation when `/evict` is called.
   - **What to stress-test:** Zeroization (`Buffer.fill(0)`) under concurrent in-flight requests and multi-instance Cloud Run eviction fanout.

7. **Hardware-Attested TEE Verification From Browsers & Mobile (`Doc 01 §5`, `Doc 04 Wave E5`, [`RFC-002` §10](./RFC-002-confidential-inference.md#10-zero-wasm-cross-platform-client-verification)):**
   - **Decision:** Run **`#authority` Coax `@coax/att`** natively on Desktop/CLI/Daemon/`OpenAgents OS`, paired with a **zero-`.wasm` pure isomorphic TypeScript verifier (`packages/shared/src/att-verifier.ts`, promoting shipped `packages/agent/src/q/teeQuoteVerifier.ts`)** on Web, iOS `WKWebView`, and Android, differentially KAT-tested bit-for-bit against `@coax/att`.
   - **Rationale:** Eliminates `.wasm` completely on iOS/WKWebView (`AGENTS.md`), avoids browser WASM/CSP friction, leverages hardware-backed WebCrypto + `@noble/curves` P-256/P-384, and lets every browser and phone verify Intel TDX DCAP v4, AMD SEV-SNP v2+, NVIDIA CC SPDM/RIM, Apple App Attest v3, and TPM 2.0 quotes locally with zero trusted attestation proxy.
   - **What to stress-test:** Differential fuzzing of ASN.1 X.509, CBOR, and binary quote parsers between `@coax/att` and `att-verifier.ts`.

---

## 5. Honest Milestone Roadmap (When Each Claim Becomes True)

We hold ourselves to strict truthfulness: we only claim a security property after its implementation and end-to-end verification drill have shipped.

| Milestone | Status | Truthful Security Claim | What Has Shipped |
| :--- | :--- | :--- | :--- |
| **Wave E0** | **Live in Production** | *Application-Layer KMS-Encrypted Cloud (with Enterprise BYOK/CMEK)* | Live GCP Cloud KMS (`oa_v2:`) + least-privilege cryptoKey-scoped IAM on `openagents.com` & `convex.openagents.com`; `VaultCryptoV2`, `CloudKmsProvider`, `EncryptionKeyService`, `SessionEventStore`, `PlatformV1CoreService`, `TraceArchiveStore`, `MemoryLedgerStore`, `SessionUploadStore`, `/api/encryption/status`, `/api/teams/:teamId/cmk*`, and `423 Locked` CMEK kill-switch. |
| **Wave E1** | **Live in Production** | *Post-Quantum Encrypted in Transit + KMS-Encrypted Cloud at Rest* | `19/19` domains on TLS 1.3 `X25519MLKEM768`; hybrid `Ed25519 + ML-DSA-65` release key (`openagents-desktop-2026-v2`); hybrid `X25519+ML-KEM-768` GPU tunnels with 15 min / 1 GiB rekeying; `Ed25519` + optional `ML-DSA-65` JWKS in `SyncTokenService.ts`; `OA-Device-Proof v2` (`P-256 + ML-DSA-65`). |
| **Wave E2** | **Shipped (All Platforms)** | *Full Local Encryption at Rest Across All Devices* | `DesktopLocalKeyManager` + `localFieldCipher.ts` (`oa_loc1:` across all 5 Desktop/Agent SQLite & JSONL stores, verified by raw-disk zero-plaintext drill); Web `SubtleCrypto` + Passkey PRF IndexedDB encryption (`oa_wloc1:`); iOS Data Protection + Keychain; Android Keystore AES-256-GCM. |
| **Waves E3–E4** | **Live on Convex & Web/Desktop** | *Zero-Knowledge Post-Quantum Multi-Device Sync (Personal/Local Data)* | `#authority` Coax `pqc_envelope_v3.coax` (`OA3E`), `argon2id.coax`, and `sync-egress-gate.coax` (`0` surviving mutants) + zero-`.wasm` pure-TS `e2ee-v3-browser.ts` (`100%` KAT parity); live Convex `devices`/`accountKeyEpochs`/`deviceKeyBundles` + `sync.impl.ts` (`409 EPOCH_STALE`, `403 DEVICE_REVOKED`) + opaque wake push; interactive Passkey PRF, 256-bit Recovery Kit, Synced Devices SAS/QR, Team CMEK & `EncryptionTierConsentModal` UI. |
| **Wave E5** | **Core Crypto & Verifiers Shipped** | *End-to-End & Confidential-Compute Encrypted Cloud* | CNSA 2.0 `0x0202` (`ML-KEM-1024` / `ML-DSA-87`) in `pqc_envelope_v3.coax` & `e2ee-v3.ts`; hardware TEE quote verifier (`packages/agent/src/q/teeQuoteVerifier.ts` for Intel TDX / AMD SEV-SNP / NVIDIA CC); `#authority` + TS `O(log N)` PQ-MLS TreeKEM (`runtime/crypto/pq_mls_tree.coax`, `packages/shared/src/pq-mls-team.ts`); E2EE collaborative doc CRDT (`packages/shared/src/e2ee-collab-doc.ts`). Production Confidential VM cluster rollout tracks infrastructure provisioning. |

---

## 6. How to Contribute Feedback

- **RFC Comments, Cryptographic Review & Design Proposals:** Open an Issue or Discussion on `https://github.com/OpenAgentsInc/openagents` with **`[RFC-001]`** in the title (linking the relevant section/question above). Pull requests tightening any spec in `docs/encryption/` are welcome.
- **Security Vulnerabilities in Live Code:** Report privately via **`https://github.com/OpenAgentsInc/openagents/security/advisories/new`** rather than a public issue.
