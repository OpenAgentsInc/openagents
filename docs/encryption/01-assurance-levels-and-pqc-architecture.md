# 01 · Cryptographic Assurance Levels & Post-Quantum Architecture

This specification defines OpenAgents' **4-Level Cryptographic Assurance Model (`L0` → `L3`)**, the post-quantum algorithm profiles built on `vendor/coax/coax/lib/crypto/`, and the **`openagents.e2ee.v3` (`OA3E`)** envelope wire format designed for at-rest storage, large files, and multi-device sync. For live production status and exact source links, see **[05 · Current Encryption Implementation & Source Reference](./05-implementation-reference.md)**.

---

## 1. The Four Assurance Levels (`L0` → `L3`)

```mermaid
flowchart TD
    L0["Level 0: Hardened Classical & KMS Baseline\nUnified VaultCryptoV2 (AES-256-GCM + HKDF-SHA256),\nGCP Cloud KMS Envelope KEK, Strict Auth Domain Separation,\nOS Hardware Credential Custody on All Clients"]
    L1["Level 1: Hybrid-PQ Transport & Identity Everywhere\n100% TLS 1.3 X25519MLKEM768, Mandatory Hybrid PQ GPU Tunnels,\nDual Ed25519/P-256 + ML-DSA-65 Updates, Device Proofs & Tokens,\nIndependent PQ Vault Root Keys"]
    L2["Level 2: At-Rest Encryption & Synced Multi-Device E2EE\nLayer 1 Local Encrypted SQLite / IndexedDB Across All Platforms,\nLayer 2 openagents.e2ee.v3 (OA3E) Streaming Key-Committing Envelopes,\nPasskey PRF + Hybrid PQ Multi-Device Key Hierarchy"]
    L3["Level 3: Maximum Assurance (CNSA 2.0, TEE & PQ-MLS)\nML-KEM-1024 + ML-DSA-87 / SLH-DSA-256s Profile,\nHardware-Attested TDX / SEV-SNP / NVIDIA CC Pro Compute,\nPQ-MLS Group Ratcheting for Shared Team Workspaces"]

    L0 --> L1 --> L2 --> L3
```

| Level | Primary Threat Class Mitigated | Core Cryptographic Suite | User UX Impact |
| :--- | :--- | :--- | :--- |
| **L0 — Hardened KMS Baseline** | Credential theft, database dump exfiltration, cross-context token replay, key sprawl | `AES-256-GCM` (12B IV, 16B tag, version-bound AAD), `HKDF-SHA256`, GCP Cloud KMS envelope KEK, OS Keychain/Keystore | **Zero** (100% transparent) |
| **L1 — Hybrid-PQ Transport & Identity** | Harvest-Now-Decrypt-Later (HNDL) traffic capture; future quantum forgery of updates, sessions, and device proofs | TLS 1.3 `X25519MLKEM768`, `X25519 + ML-KEM-768` tunnel KEX, `Ed25519/P-256 + ML-DSA-65` dual signatures | **Zero** (100% transparent) |
| **L2 — At-Rest & Synced E2EE** | Physical device theft, local disk snooping, compromised cloud DB or infrastructure operator access | Encrypted SQLite VFS / WebCrypto IndexedDB, `openagents.e2ee.v3` (`X25519+ML-KEM-768` + key-committing AEAD + `BLAKE3`), `Argon2id` / `scrypt(2^17)` | **Zero day-to-day**; 1 Passkey PRF tap (or existing-device Approve) on a brand-new device |
| **L3 — CNSA 2.0, TEE & PQ-MLS** | High-assurance NIST Level 5 requirements, cloud host inspection of Pro LLM prompts/RAG, post-compromise team membership changes | `X25519 + ML-KEM-1024`, `ML-DSA-87`, `SLH-DSA-SHA2-256s`, TDX/SEV-SNP/NVIDIA CC PQ-bound attestation, `PQ-MLS` (RFC 9420) | **Zero day-to-day**; Enterprise policy & opt-in workspace badge |

---

## 2. Post-Quantum Standards & Algorithm Profiles

OpenAgents standardizes on **hybrid classical + NIST FIPS post-quantum** constructions everywhere so security holds as long as *either* the classical or post-quantum assumption remains unbroken.

### 2.1 Approved Algorithm Profiles

| Function | Standard Profile (NIST Level 3 — Default `L1`/`L2`) | High-Assurance Profile (CNSA 2.0 / NIST Level 5 — `L3`) | Coax `#authority` Source |
| :--- | :--- | :--- | :--- |
| **TLS 1.3 Key Exchange** | `X25519MLKEM768` (`0x11ec`), fallback `SecP256r1MLKEM768` (`0x11eb`) | `SecP384r1MLKEM1024` (`0x11ed`) | `vendor/coax/coax/platform/tls-native.c` |
| **Hybrid KEM** | `X25519 + ML-KEM-768` (FIPS 203; 1,216 B pk / 1,120 B ct) | `X25519 + ML-KEM-1024` (FIPS 203; 1,600 B pk / 1,600 B ct) | `vendor/coax/coax/lib/crypto/{x25519,ml_kem}.coax` |
| **Hybrid Digital Signatures** | `Ed25519 + ML-DSA-65` (or `P-256 + ML-DSA-65` on Secure Enclave / Android Keystore) | `Ed25519 + ML-DSA-87` (FIPS 204) | `vendor/coax/coax/lib/crypto/{ed25519,p256_ecdsa,ml_dsa}.coax` |
| **Long-Lived Root Trust Anchor** | `SLH-DSA-SHA2-128s` (FIPS 205 stateless hash-based) | `SLH-DSA-SHA2-256s` (FIPS 205) | `vendor/coax/coax/lib/crypto/slh_dsa.coax` |
| **Symmetric AEAD (256-bit, Grover-resistant)** | `XChaCha20-Poly1305` (with key commitment) or `AES-256-GCM` (strict 12B IV / 16B tag) | `XChaCha20-Poly1305-CTX` or `AES-256-GCM-SIV` | `vendor/coax/coax/lib/crypto/{xchacha20_poly1305,aes_gcm}.coax` |
| **Hash & Key Derivation** | `SHA-256` / `SHA3-256` / `BLAKE3` + `HKDF-SHA256` | `SHA-384` / `SHA3-256` / `BLAKE3` + `HKDF-SHA384` | `vendor/coax/coax/lib/crypto/{sha256,sha3,blake3,hkdf}.coax` |
| **Password / Passphrase KDF** | `Argon2id` (`m=64 MiB, t=3, p=1`) or `scrypt` (`N=2^17, r=8, p=1`) | `Argon2id` (`m=256 MiB, t=4, p=1`) | `vendor/coax/coax/lib/crypto/scrypt_nip49.coax` (+ new `#authority argon2id.coax`) |

### 2.2 Subsystem PQ Target Requirements

1. **Edge & Internal TLS 1.3:**
   - All public endpoints (web, API, Convex, auth, voice, Nostr relay, rooms) negotiate TLS 1.3 with `X25519MLKEM768` preferred (`CXTLS_DEFAULT_GROUPS`).
   - Service-to-service links under OpenAgents control enforce TLS 1.3 with `CXTLS_PQ_ONLY_GROUPS` (rejecting classical downgrade).
2. **Cloud GPU & P2P E2EE Tunnels (`@coax/p2p`, `host-tunnel.coax`, `remoteTunnelTransport.ts`):**
   - Hybrid `X25519 + ML-KEM-768` (`0x13`) is mandatory by default on both host and client (`#authority p2p_kex_admit` refuses v1 downgrade).
   - **X-Wing-aligned KEM Combiner:** HKDF `info` binds `SHA-256(host_mlkem_ek) || SHA-256(mlkem_ct)` alongside `sid_hex || host_pk || client_pk || client_eph_pk` for full IND-CCA2 combiner binding independent of invite secret secrecy.
   - **PQ-Bound Hardware TEE Attestation:** Enclave `report_data` commits to `SHA-256("oa-infer-tunnel-v2:tee:" || host_pk || sid_hex || SHA-256(host_mlkem_ek))` so hardware quotes (Intel TDX, AMD SEV-SNP, NVIDIA CC) bind both classical and PQ public keys.
   - **Periodic Session Rekeying:** Ratchet directional `(c2h_key, h2c_key)` via `HKDF-SHA256` every 15 minutes or 1 GiB transferred, zeroizing prior keys immediately.
   - **Replay Protection Invariant:** Sequence watermarks and peer endpoint state advance *strictly after* AEAD tag authentication succeeds.
   - **Relay v2 Auth:** Authenticate `/v2/relay` control sessions using hybrid `Ed25519 + ML-DSA-65`.
3. **Software & Binary Update Verification (`update.coax`, `host-update.coax`, `release-host-binary.sh`):**
   - Dual-signed `openagents.desktop.update.v2` (`Ed25519 + ML-DSA-65`), signed via HSM-backed Cloud KMS keys (see [Doc 02 §6](./02-cloud-kms-and-cmek-spec.md#6-hsm-backed-post-quantum-release-signing)) with a `SLH-DSA` offline root backup.
   - Release pipeline defaults to hybrid v2 (`USE_V2=1`), and clients enforce `DC_POLICY_REQUIRE_HYBRID_V2` with pinned production public keys.
4. **Device Identity Proofs & Sync Tokens:**
   - Native clients (iOS Secure Enclave, Android Keystore, Desktop, CLI) issue `OA-Device-Proof v2` (`hybrid-p256-mldsa65` via `runtime/cloud/auth-device-crypto.coax`) binding refresh/session proofs to hardware-backed device keys.
   - Sync JWTs (`SyncTokenService`) transition from RS256 to `Ed25519` JWKS (short-term) and dual `Ed25519 + ML-DSA-65` verification for PQ session token authenticity.
5. **Independent PQ Root Seeds:**
   - Every PQ encryption identity (CLI sealed vaults, account sync keys, wallet backups) derives from a dedicated 256-bit / 768-bit OS-CSPRNG root seed — **never** derived from a classical elliptic-curve identity key whose public key is published on-chain or on relays.

---

## 3. `openagents.e2ee.v3` (`OA3E`) — Streaming, Key-Committing, Multi-Recipient PQ Envelope

To support arbitrary payload sizes (from 100-byte chat turns to 500 MB workspace uploads), O(1) multi-device sync encryption, key-committing AEAD security, and optional PQ sender authentication, OpenAgents introduces **`openagents.e2ee.v3` (`OA3E`)** as a `#authority` Coax library (`vendor/coax/coax/lib/crypto/pqc_envelope_v3.coax`) compiled to native C, WASM, and TypeScript bindings.

### 3.1 Binary Wire Format

```text
+-----------------------------------------------------------------------------+
| Fixed Header (unencrypted, bound into header_hash & every chunk AAD)        |
|   magic:        [4] u8   = "OA3E" (0x4f, 0x41, 0x33, 0x45)                  |
|   version:      u8       = 3                                                |
|   suite_id:     u16be                                                       |
|                   0x0201 = X25519+ML-KEM-768  + XChaCha20-Poly1305-CTX      |
|                   0x0202 = X25519+ML-KEM-1024 + XChaCha20-Poly1305-CTX      |
|                   0x0203 = X25519+ML-KEM-768  + AES-256-GCM-SIV             |
|   epoch_id:     u64be    (account or group key epoch; 0 for standalone)     |
|   object_id:    [16] u8  (UUIDv7 / deterministic idempotency salt)          |
|   chunk_size:   u32be    (default 65,536 B = 64 KiB; range 4 KiB..1 MiB)    |
|   flags:        u16be    (bit0 = pq_sender_sig, bit1 = epoch_derived_dek)   |
|   n_recipients: u16be    (0 when flags.bit1=1; 1..64 for inline KEM wraps)  |
+-----------------------------------------------------------------------------+
| Recipient Key Wraps (n_recipients entries, omitted when flags.bit1 = 1)     |
|   For each recipient i in 0..<n_recipients:                                 |
|     recipient_kid: [8] u8     = SHA3-256(dk_pub_i)[0..8]                    |
|     kem_capsule:   [1131|1611] u8 (X25519_eph || ML-KEM-{768|1024}_ct)      |
|     wrapped_dek:   [48] u8    = XChaCha20-Poly1305(kek_i, dek_32, tag_16)   |
+-----------------------------------------------------------------------------+
| Key Commitment Tag (32 B — prevents multi-key / invisible-salamander bugs)  |
|   header_hash = BLAKE3("oa.e2ee.v3.hdr" || header_bytes || recipient_bytes) |
|   commit_tag  = BLAKE3-Keyed(dek_32, "oa.e2ee.v3.commit" || header_hash)    |
+-----------------------------------------------------------------------------+
| Chunked Authenticated Stream (k = 0 .. M-1; supports 0-byte to multi-GB)    |
|   chunk_key_k = BLAKE3-DeriveKey(dek_32,                                    |
|                   "oa.e2ee.v3.chunk" || header_hash || be64(k) || is_final) |
|   nonce_k     = [0; 16] || be64(k)   (fresh key per chunk; zero reuse risk) |
|   aad_k       = header_hash || be64(k) || is_final || BLAKE3(caller_aad)    |
|   ct_k        = AEAD_Seal(chunk_key_k, nonce_k, aad_k, pt_k)                |
+-----------------------------------------------------------------------------+
| Optional Post-Quantum Sender Signature (when flags.bit0 = 1)                |
|   sender_kid:  [8] u8                                                       |
|   ed25519_sig: [64] u8                                                      |
|   mldsa_sig:   [3309|4627] u8 (ML-DSA-65 for 0x0201/0x0203; ML-DSA-87 0202) |
|   Signed over: "oa.e2ee.v3.sig" || header_hash || commit_tag ||             |
|                BLAKE3_MerkleRoot(tag_0 .. tag_{M-1})                        |
+-----------------------------------------------------------------------------+
```

### 3.2 Cryptographic Properties of `OA3E`

1. **Zero payload size ceiling:** Supports arbitrary streaming payloads — encrypting small chat events (single chunk, ~85 B total overhead when `flags.bit1 = 1` using an epoch-derived DEK) and 500 MB file blobs (64 KiB streaming chunks) with the exact same primitive.
2. **O(1) multi-device cost:** Encrypts the payload **once** under a 256-bit `dek_32`. Synced personal data derives `dek_32` from the account's current Epoch Sync Key (`ASK_epoch`) with zero per-message KEM overhead; direct file shares and key bundles wrap `dek_32` once per recipient device (`~1.2 KiB` per device).
3. **Truncation & reordering immunity:** Every chunk binds its 64-bit monotonic index `k` and `is_final` flag (`0` for intermediate chunks, `1` for the final chunk) into both `chunk_key_k` derivation and `aad_k`. Dropping, duplicating, swapping, or truncating any chunk fails AEAD authentication.
4. **Key-committing AEAD:** Standard Poly1305 and AES-GCM are not key-committing. Binding `commit_tag = BLAKE3-Keyed(dek_32, ...)` and deriving per-chunk keys from `header_hash` guarantees that a ciphertext opens to at most one `(dek, header, aad)` tuple.
5. **Sender authenticity (optional `flags.bit0`):** Recovery notices, key-epoch directories, and cross-user custody messages include a dual `Ed25519 + ML-DSA-65/87` signature over the header + commitment + chunk-tag Merkle root, preventing quantum forgery.

---

## 4. Password & Passphrase KDF Standard

Whenever a human-chosen passphrase or recovery PIN is converted into a key (offline vault exports, ATIF encrypted archives, headless Linux unlock, optional recovery passphrase slot):

- **Primary KDF:** **Argon2id** (RFC 9106)
  - Interactive device unlock: `m = 64 MiB`, `t = 3`, `p = 1`, 16-byte CSPRNG salt, 32-byte output.
  - Offline backup / archive export (e.g., `AtifPrivacyService`, CLI vault export): `m = 256 MiB`, `t = 4`, `p = 1`, 16-byte CSPRNG salt, 32-byte output.
- **Secondary KDF (for Web/NIP-49 interoperability):** **`scrypt`** with `N >= 2^17` (131,072), `r = 8`, `p = 1`, 16-byte CSPRNG salt.
- **Policy Rule:** Fast non-memory-hard KDFs (`HKDF-SHA256`, `SHA-256`, `PBKDF2`) are **strictly reserved for high-entropy 256-bit cryptographic keys**, never for human passphrases.

---

## 5. Level 3 Preview: Attested TEE Pro Compute & PQ-MLS Teams

1. **Attested Confidential Compute (`pro_tee`):**
   - Pro Cloud Agents, Cloud Sandboxes, and Managed Inference proxies run inside hardware-attested Confidential VMs (Intel TDX / AMD SEV-SNP + NVIDIA Confidential Computing).
   - Clients verify the hardware quote (which commits to the enclave's ephemeral `X25519 + ML-KEM-1024` public key) and wrap the conversation's `CDEK` exclusively to that enclave for the duration of the turn. Neither Convex nor the cloud host OS can inspect prompts or context.
2. **PQ-MLS for Shared Team Workspaces (`RFC 9420`):**
   - Personal multi-device sync (<= 20 devices) uses the lightweight Epoch Account Sync Key hierarchy specified in [Doc 03](./03-at-rest-encryption-and-synced-devices.md).
   - Shared Team conversations (`conversations.teamId`, 10–1,000+ members with frequent joins/removals) adopt **MLS 1.0** with hybrid PQ ciphersuite `MLS_256_X25519MLKEM768_CHACHA20POLY1305_SHA512_MLDSA65` for `O(log N)` TreeKEM rekeying and Post-Compromise Security (PCS) whenever a team member is removed.
