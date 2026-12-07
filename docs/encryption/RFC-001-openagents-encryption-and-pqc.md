# RFC-001 · Securing OpenAgents: Post-Quantum Encryption, Encrypted-at-Rest Storage, Cloud KMS & Zero-Knowledge Multi-Device Sync

- **Status:** Open for Public Comment (Human & AI Agent Security Review Welcome)
- **Date:** 2026-12-07
- **Repository:** `https://github.com/OpenAgentsInc/openagents` (core primitives in `https://github.com/OpenAgentsInc/coax`)
- **Companion Specs:** [01 · Assurance Levels & PQC](./01-assurance-levels-and-pqc-architecture.md) · [02 · Cloud KMS & CMEK](./02-cloud-kms-and-cmek-spec.md) · [03 · At-Rest & Synced/Desynced Devices](./03-at-rest-encryption-and-synced-devices.md) · [04 · Implementation Plan](./04-implementation-plan.md)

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

### 3.2 Where the Cryptography & Security Code Lives in the Repo

> **Submodule note for reviewers:** Core Coax language & `#authority` cryptographic libraries live in the `vendor/coax` git submodule (`https://github.com/OpenAgentsInc/coax`). Run `git submodule update --init --depth 1 vendor/coax` after cloning so your agent can inspect the cryptographic primitives directly.

| Domain | Exact Paths in Repository | Notes for Reviewers |
| :--- | :--- | :--- |
| **Post-Quantum & Core Crypto Primitives (Coax `#authority`)** | `vendor/coax/coax/lib/crypto/ml_kem.coax`<br>`vendor/coax/coax/lib/crypto/ml_dsa.coax`<br>`vendor/coax/coax/lib/crypto/slh_dsa.coax`<br>`vendor/coax/coax/lib/crypto/shrincs.coax`<br>`vendor/coax/coax/lib/crypto/pqc_envelope.coax`<br>`vendor/coax/coax/lib/crypto/x25519.coax`<br>`vendor/coax/coax/lib/crypto/xchacha20_poly1305.coax`<br>`vendor/coax/coax/lib/crypto/aes_gcm.coax`<br>`vendor/coax/coax/lib/crypto/hkdf.coax`, `blake3.coax`, `sha3.coax`, `scrypt_nip49.coax`<br>`vendor/coax/coax/platform/tls-native.c` | `#authority` files enforce mutation testing (`coax mutate`, targeting 0 surviving mutants). Inspect constant-time arithmetic, zeroization (`secure_zero`), transcript hashes, and OpenSSL TLS 1.3 `X25519MLKEM768` group policy. |
| **P2P / Cloud GPU E2EE Tunnels** | `vendor/coax/coax/lib/p2p/handshake_pqc.coax`<br>`vendor/coax/coax/lib/p2p/handshake_pqc_kem.coax`<br>`vendor/coax/coax/lib/p2p/transport_utp_e2ee.coax`<br>`apps/daemon/host-tunnel.coax`<br>`apps/daemon/infer-tunnel-relay.coax`<br>`packages/agent/src/q/remoteTunnelTransport.ts`<br>`packages/agent/src/q/remoteTunnelAttestation.ts`<br>`docs/agent-q/CLOUD_GPU_TUNNEL_SPEC.md` | Hybrid `X25519 + ML-KEM-768` claim-and-pin KEX, `#authority p2p_kex_admit` downgrade policy, ChaCha20-Poly1305 framing, BEP 29 uTP direct-UDP multipath, TEE attestation hooks. |
| **CLI Sealed Vault & Software Update Verification** | `apps/cli/vault.coax`<br>`runtime/local/vault-wire.coax`<br>`runtime/agent/desktop/update.coax`<br>`apps/daemon/host-update.coax`<br>`apps/daemon/release-host-binary.sh` | Independent 96-byte PQ vault seed + `openagents.sealed-file.v2` chunk AAD; dual-signature `openagents.desktop.update.v2` (`Ed25519 + ML-DSA-65`). |
| **Cloud Auth, Recovery, Custody & Egress Gates (Coax `#authority`)** | `runtime/cloud/auth-device-crypto.coax`<br>`runtime/cloud/auth-recover-crypto.coax`<br>`runtime/cloud/nostr-custody-crypto.coax`<br>`runtime/convex-sync/sync-egress-gate.coax`<br>`runtime/pay/wallet-vault.coax`<br>`protocols/proto/auth/*` | `OA-Device-Proof v2` (`hybrid-p256-mldsa65`), PQ recovery/custody v2 envelopes, fail-closed Two-Track sync egress & promotion gate, PQ wallet backup authority. |
| **Server Auth, Vaults & Secret Management (TypeScript / Effect)** | `apps/web/src/server/Auth.ts`<br>`apps/web/src/server/SyncTokenService.ts`<br>`apps/web/src/server/ProviderVaultCrypto.ts`<br>`apps/web/src/server/BrowserSessionVault.ts`<br>`apps/web/src/mcp/CredentialVault.ts`<br>`apps/web/src/server/GitHubConnectionStore.ts`<br>`apps/web/src/server/connectors/ScopedConnectorStore.ts`<br>`apps/web/src/server/AtifPrivacyService.ts`<br>`apps/web/src/server/secrets/{SecretProvider,OnePasswordSecretProvider}.ts`<br>`apps/web/src/server/routes/secretRoutes.ts`<br>`apps/web/src/tests/EncryptionSecurityHardening.test.ts` | Domain-separated session/access/refresh/OAuth tokens, AES-256-GCM vault encryption & AAD binding, RS256 sync JWTs, 1Password scoping, owner-encrypted ATIF export. |
| **Multi-Device Sync, Offline Outbox & Convex Schemas** | `apps/web/confect/tables/` (all 93 tables, notably `devices.ts`, `syncOperations.ts`, `conversations.ts`, `turnEvents.ts`, `streamDeltas.ts`, `workspaceFiles.ts`, `revokedSessions.ts`)<br>`apps/web/confect/sync.impl.ts`<br>`apps/web/src/client/services/{AppConvexSync,LocalCache,OfflineOutbox,SharedSyncNormalizer}.ts`<br>`packages/shared/src/{mode,sync-digest}.ts`<br>`apps/desktop/src/main/localSyncPromoter.ts` | Two-Track Local vs. Pro contract, idempotent sync digest (`canonicalSyncDigest`), reactive Convex WS sync, IndexedDB `OfflineOutbox`, selective Local → Pro promotion. |
| **Local Storage & Hardware Key Custody (Desktop / Mobile / Agent)** | `apps/desktop/src/main/{storage,localProjectsStore,localTranscriptsStore,mcp/desktopMcpStore,vm/secretMasker}.ts`<br>`packages/agent/src/{agentStores,conversationSearch,verifiedMemory}.ts`<br>`packages/agent/src/q/secretScrubber.ts`<br>`apps/ios/Sources/Platform/{AppAuth,DeviceKey,KitPasskey}.swift`<br>`apps/android/app/src/main/java/com/openagents/app/{MobileAuthManager,MobileCloudSessionBridge}.kt` | Built-in `node:sqlite` stores + Electron `safeStorage`, FTS5 search, iOS Secure Enclave + Keychain + iOS 18 WebAuthn PRF plumbing, Android Keystore AES-256-GCM. |

### 3.3 Quickstart for Reviewing With Your Own AI Agent

```sh
git clone --depth 1 https://github.com/OpenAgentsInc/openagents.git
cd openagents
git submodule update --init --depth 1 vendor/coax

# Optional: fetch prebuilt Coax compiler to run #authority crypto tests & mutation checks
vendor/coax/coax/build.sh
./vendor/coax/coax/bin/coax test vendor/coax/coax/lib/crypto/pqc_envelope.coax --library
./vendor/coax/coax/bin/coax test runtime/local/vault-wire.coax --library

# Run TypeScript security hardening test suite
pnpm install
pnpm --dir apps/web exec vitest run src/tests/EncryptionSecurityHardening.test.ts
```

**Suggested review prompt for your security/cryptography agent:**
> Read `docs/encryption/RFC-001-openagents-encryption-and-pqc.md` and `docs/encryption/01` through `04`. Cross-check the proposed `openagents.e2ee.v3` (`OA3E`) wire format, Cloud KMS envelope design, Passkey PRF onboarding, and offline/desynced key-epoch rotation protocol against `vendor/coax/coax/lib/crypto/`, `apps/web/confect/sync.impl.ts`, and `apps/web/src/client/services/OfflineOutbox.ts`. Identify any subtle cryptographic weaknesses, downgrade vectors, nonce/key-commitment edge cases, or offline-sync race conditions, and answer the Open Questions in §4 of RFC-001.

---

## 4. Open Questions for Public Comment

We specifically invite external cryptographers, systems engineers, and AI review agents to challenge us on these seven design decisions before we freeze the `OA3E` wire format and Confect key tables:

1. **`OA3E` AEAD & Key Commitment (`Doc 01 §3`):**
   - We propose `XChaCha20-Poly1305` paired with a 32-byte `BLAKE3-Keyed` commitment tag (`commit_tag`) and per-chunk derived keys, alongside an optional `AES-256-GCM-SIV` suite (`0x0203`).
   - *Question:* Should we adopt a standard `CTX` tag construction (Chan & Rogaway) directly over the AEAD tag instead of an explicit 32-byte `commit_tag`, or is the explicit `BLAKE3` commitment + per-chunk key derivation strictly cleaner for streaming verification?
2. **Default Hybrid KEM Level — `ML-KEM-768` vs. `ML-KEM-1024` (`Doc 01 §2`):**
   - Because `OA3E` wraps a single 32-byte `DEK` per device (rather than per chunk), upgrading from `X25519 + ML-KEM-768` (`1,131 B` capsule) to `X25519 + ML-KEM-1024` (`1,611 B` capsule) adds only **480 bytes per device key-bundle** — zero per-message overhead.
   - *Question:* Given that `vendor/coax/coax/lib/crypto/ml_kem.coax` already implements `ML-KEM-1024`, should `OA3E` default directly to NIST Level 5 (`ML-KEM-1024`) for `deviceKeyBundles` and sealed vaults, or stay on `ML-KEM-768` (`0x0201`) for ecosystem alignment with TLS 1.3 `X25519MLKEM768`?
3. **Passkey PRF & Account Recovery Ergonomics (`Doc 03 §4`):**
   - Passkey PRF enables zero-seed-phrase 1-tap onboarding on new devices, backed by an optional 24-word Recovery Kit or optional hardware-rate-limited 6-digit Recovery PIN.
   - *Question:* For users who do **not** save a 24-word key and lose access to their Apple/Google passkey cloud, what is the cleanest verifiable HSM/TEE protocol (e.g., OPAQUE + hardware-attested rate limiter vs. Shamir threshold across trusted contacts/devices) that minimizes lockouts without weakening zero-knowledge guarantees?
4. **Desktop SQLite Encryption Strategy (`Doc 03 §2.2`):**
   - Desktop uses Node.js's built-in `node:sqlite` (`DatabaseSync`), which does not ship SQLCipher natively.
   - *Question:* What are the operational and cross-platform packaging trade-offs (macOS universal, Windows ARM64/x64, Linux AppImage) between shipping a tiny Coax-compiled page-level SQLite encryption VFS vs. `better-sqlite3-multiple-ciphers` vs. keeping built-in `node:sqlite` with encrypted columns + encrypted FTS5 sidecar?
5. **`EpochHistoryBox` vs. Re-Encryption & Server Rollback Resistance (`Doc 03 §3 & §5`):**
   - When a lost device is revoked (`Epoch N -> N+1`), wrapping prior `{ ASK_1..ASK_N }` inside `EpochHistoryBox` lets newly enrolled or catching-up trusted devices decrypt old history in `O(1)` without bulk DB re-encryption, while the revoked device is excluded from `ASK_{N+1}`.
   - *Question:* Should we add a user-facing "Deep Scrub / Re-encrypt History" background job for high-sensitivity threads, and are there edge cases in verifying the signed `EpochDirectory` hash chain when a client was offline across a device-list fork caused by a malicious server?
6. **Cloud KMS / Enterprise CMEK Cache TTL (`Doc 02 §2 & §5`):**
   - We propose a 5-minute zeroized RAM DEK cache to keep KMS latency off the hot path and costs minimal.
   - *Question:* For Enterprise BYOK/CMEK kill-switch SLAs, is a 5-minute cache + explicit webhook/API cache-eviction trigger sufficient, or do enterprise compliance teams expect <= 60-second unwrap TTLs?
7. **Hardware-Attested TEE Verification From Browsers & Mobile (`Doc 01 §5`, `Doc 04 Wave E5`):**
   - Verifying Intel TDX / AMD SEV-SNP / NVIDIA CC quote chains directly inside Web/iOS/Android clients requires compact certificate-chain verification and freshness nonces.
   - *Question:* What is the cleanest minimal verifier architecture (e.g., compiling a `#authority` Coax TDX/SEV-SNP verifier to WASM alongside `ml_kem.coax`) so browsers and phones verify enclave quotes locally without trusting an intermediate attestation proxy?

---

## 5. Honest Milestone Roadmap (When Each Claim Becomes True)

We hold ourselves to strict truthfulness: we only claim a security property after its implementation and end-to-end verification drill have shipped.

| Milestone | Truthful Security Claim | What Has Shipped |
| :--- | :--- | :--- |
| **Wave E0** | *Application-Layer KMS-Encrypted Cloud (with Enterprise BYOK/CMEK)* | Unified `VaultCryptoV2` + GCP Cloud KMS HSM DEK/KEK envelope encryption across vaults & Pro user-data tables; live `cmkKeyId` kill-switch; HSM-backed PQ release signing. |
| **Wave E1** | *Post-Quantum Encrypted in Transit + KMS-Encrypted Cloud at Rest* | 100% `X25519MLKEM768` TLS across all endpoints; mandatory hybrid PQ GPU tunnels with PQ-bound TEE quotes; `OA-Device-Proof v2` (`P-256 + ML-DSA-65`); upgraded sync JWTs. |
| **Wave E2** | *Full Local Encryption at Rest Across All Devices* | Layer 1 hardware-backed encrypted SQLite, JSONL transcripts/memory, IndexedDB, and OS Keychain/Secure Enclave/Keystore custody on Desktop, Web, iOS, Android, CLI, and Daemon. |
| **Waves E3–E4** | *Zero-Knowledge Post-Quantum Multi-Device Sync (Personal/Local Data)* | `openagents.e2ee.v3` (`OA3E`) live in Convex; Passkey PRF & SAS onboarding; silent offline/desynced outbox & epoch rotation; permanent device revocation; opaque wake push notifications; explicit Tier A vs. Tier B badges. |
| **Wave E5** | *End-to-End & Confidential-Compute Encrypted Cloud* | Optional CNSA 2.0 (`ML-KEM-1024` / `ML-DSA-87` / `SLH-DSA-256s`); hardware-attested TEE execution for Pro Cloud Agents/Sandboxes; PQ-MLS (`RFC 9420`) for shared Team workspaces; optional E2EE Yjs collaborative docs. |

---

## 6. How to Contribute Feedback

- **RFC Comments, Cryptographic Review & Design Proposals:** Open an Issue or Discussion on `https://github.com/OpenAgentsInc/openagents` with **`[RFC-001]`** in the title (linking the relevant section/question above). Pull requests tightening any spec in `docs/encryption/` are welcome.
- **Security Vulnerabilities in Live Code:** Report privately via **`https://github.com/OpenAgentsInc/openagents/security/advisories/new`** rather than a public issue.
