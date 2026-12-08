# 02 · Cloud KMS Envelope Encryption & Enterprise BYOK/CMEK Specification

This specification defines OpenAgents' server-side **Cloud KMS Envelope Encryption** architecture (`VaultCryptoV2` + GCP Cloud KMS) for all server-managed credentials, Pro Cloud workspaces, and Enterprise Customer-Managed Encryption Keys (**CMEK / BYOK**). For live production status and clickable links to all `oa_v2:` stores and routes, see **[05 · Current Encryption Implementation & Source Reference](./05-implementation-reference.md)**.

---

## 1. Why Cloud KMS Envelope Encryption

Server-side application encryption using static environment variables creates operational and security ceilings: rotating keys requires coordinated redeploys across Cloud Run and Vercel, a leaked runtime environment exposes raw master key bytes, and Enterprise customers cannot independently revoke access to their data.

**GCP Cloud KMS** (`OA_KMS_KEY_RESOURCE` in OpenAgents' dedicated production KMS key ring) solves all three with **zero user-facing UX friction**:

- **Non-exportable hardware-backed KEKs:** Master Key Encryption Keys (`KEK`) live inside GCP Cloud KMS HSMs and never enter application server memory, env vars, or logs.
- **Database dump immunity:** A compromised Convex snapshot or backup contains only AEAD ciphertexts and KMS-wrapped DEKs — unreadable without live GCP IAM credentials to call `kms.decrypt`.
- **Automatic 90-day rotation:** GCP Cloud KMS rotates KEK versions automatically without downtime; old wrapped DEKs unwrap cleanly while new writes adopt the active KEK version.
- **Full audit trail:** Every `kms.encrypt` / `kms.decrypt` call is recorded in GCP Cloud Audit Logs (caller service account, timestamp, key version, tenant key ID).
- **Enterprise BYOK / CMEK kill-switch:** Customers can bind their workspace (`cmkKeyId`) to a KMS key in *their own* GCP/AWS account and revoke OpenAgents' access within 5 minutes simply by disabling that key.
- **Quantum resistance:** Cloud KMS symmetric AES-256 KEKs retain ~128-bit quantum security under Grover's algorithm, KMS API endpoints negotiate hybrid PQ TLS 1.3 (`X25519MLKEM768`), and Cloud KMS supports HSM-backed FIPS 204 **ML-DSA-65** / FIPS 205 **SLH-DSA** keys for software release signing.

---

## 2. Two-Layer Envelope Architecture (Zero Hot-Path Latency)

Application code **never** sends user records or OAuth tokens to Cloud KMS over the network. Instead, KMS only wraps and unwraps 32-byte Data Encryption Keys (`DEK`), while all data encryption runs locally on CPU in microseconds:

```mermaid
flowchart LR
    subgraph KMS["GCP Cloud KMS (HSM Boundary)"]
        OA_KEK["OpenAgents Default KEK\n(AES-256, 90-day auto-rotate)"]
        CUST_KEK["Enterprise Customer CMEK\n(Customer GCP/AWS KMS)"]
    end

    subgraph App["Cloud Run / Web API Server"]
        Cache["In-Memory DEK Cache\n(5-min TTL, LRU cap,\nzeroized on eviction)"]
        Crypto["VaultCryptoV2\n(HKDF-SHA256 subkeys +\nAES-256-GCM / XChaCha20-Poly1305)"]
    end

    subgraph Convex["Convex DB + Object Storage"]
        Keys["tenantEncryptionKeys\n(wrappedDek, kmsKeyVersion,\nkeyEpoch, cmkKeyId)"]
        Data["Encrypted Records\n(vaults, OAuth tokens, Pro chats,\nworkspaceFiles, uploads)"]
    end

    OA_KEK <-->|"Wrap / Unwrap 32 B DEK\n(~1 call per tenant per 5 min)"| Cache
    CUST_KEK <-->|"Enterprise BYOK Wrap / Unwrap"| Cache
    Cache -->|"Raw 32 B DEK (RAM only)"| Crypto
    Crypto <-->|"Encrypt / Decrypt locally (~10 us)"| Data
    Keys <-->|"Fetch / Store wrappedDek"| Cache
```

### 2.1 Cost & Latency Budget
- **GCP Cloud KMS pricing:** ~\$0.06 per active key version/month + ~\$0.03 per 10,000 crypto operations.
- **With a 5-minute RAM DEK cache per `(tenantId, keyEpoch)`:**
  - Steady-state hot path = **0 KMS network calls** (~5–20 µs local CPU AEAD).
  - Cold cache miss = 1 KMS unwrap (~8–15 ms within `us-central1`).
  - At 10,000 active daily tenants, total KMS API cost is **< \$5/month**.

---

## 3. Canonical Server Primitive: `VaultCryptoV2`

All server-side encrypted stores (`ProviderAccountService`, `ProGovernanceService`, `PlatformV1CoreService`, `SlackAgentStore`, `BrowserSessionVault`, `CredentialVault`, `ScopedConnectorStore`, `GitHubConnectionStore`, `ConsumerOAuthService`, `AgentRuntimeStore`, and Pro Cloud workspace/file encryption) share **one single audited primitive** in `packages/shared/` + `apps/web/src/server/crypto/VaultCryptoV2.ts`.

### 3.1 Key Derivation & Domain Separation
Never use a raw `DEK` directly across multiple tables or purposes (e.g., never reuse an encryption key as an HMAC signing key):

```text
table_aead_key = HKDF-SHA256(
  ikm  = tenant_dek_32b,
  salt = utf8(keyEpoch || ":" || kmsKeyVersion),
  info = utf8("openagents.vault.v2:aead:" || tableName || ":" || purpose),
  len  = 32
)

table_mac_key  = HKDF-SHA256(
  ikm  = tenant_dek_32b,
  salt = utf8(keyEpoch || ":" || kmsKeyVersion),
  info = utf8("openagents.vault.v2:hmac:" || tableName || ":" || purpose),
  len  = 32
)
```

### 3.2 Ciphertext Envelope & Strict Validation Rules
- **Cipher:** `AES-256-GCM` with explicit `{ authTagLength: 16 }` (or `XChaCha20-Poly1305` for high-volume non-HSM streaming).
- **Nonce / IV:** 12-byte CSPRNG (`crypto.randomBytes(12)`) per write, paired with a mandatory **per-DEK write counter / 90-day DEK rotation ceiling** well below `2^32` messages (~`2^28` max writes per DEK epoch).
- **Envelope Format:** `oa_v2:${keyEpoch}:${ivB64Url}:${tagB64Url}:${ctB64Url}`
- **Canonical AAD (mandatory on every encrypt & decrypt):**
  `utf8(tableName + "\0" + tenantScope + "\0" + tenantId + "\0" + recordId + "\0" + keyEpoch)`
  Null-delimited (rejecting any field containing `\0` or empty strings) so `keyEpoch`, tenant, table, and record ID are cryptographically bound into the GCM tag.
- **Strict Decrypt Guards:**
  1. Verify exact `iv.length === 12` and `tag.length === 16` before invoking `createDecipheriv`.
  2. Always pass `{ authTagLength: 16 }` to `createDecipheriv`.
  3. Zeroize temporary derived subkey buffers (`Buffer.fill(0)`) in `finally` blocks.

### 3.3 Fail-Closed Key Provider Policy
- **Production (`NODE_ENV === "production"` || `VERCEL_ENV === "production"` || `K_SERVICE`):**
  - Requires live Cloud KMS provider (`OA_KMS_KEY_RESOURCE`) or validated hardware/secret-manager key ring (`OA_ENCRYPTION_KEYS`).
  - Fails closed at boot if KMS or encryption key ring credentials are unavailable or malformed.
- **Local Development / Unit Tests:**
  - Uses an explicit `LocalDevKmsAdapter` (in-memory deterministic test key or explicit `OA_ALLOW_INSECURE_DEV_KEYS=1` in non-production environments only).

---

## 4. Confect Schema Additions & Rotation Lifecycle

### 4.1 New Convex Tables (`apps/web/confect/tables/`)

```ts
// apps/web/confect/tables/tenantEncryptionKeys.ts
export const TenantEncryptionKeysFields = {
  tenantScope: Schema.Literal("account", "team", "workspace"),
  tenantId: Schema.String,
  keyEpoch: Schema.Number,               // monotonic 1, 2, 3...
  kmsProvider: Schema.Literal("gcp_kms", "aws_kms", "local_dev"),
  kmsKeyResource: Schema.String,         // e.g. projects/.../cryptoKeys/oa-prod-kek
  kmsKeyVersion: Schema.String,          // exact KMS version that wrapped this DEK
  wrappedDekB64: Schema.String,          // KMS ciphertext of 32-byte DEK
  cmkConfigId: Schema.optional(Schema.String), // set when using Enterprise BYOK/CMEK
  status: Schema.Literal("active", "decrypt_only", "revoked"),
  writeCountEstimate: Schema.Number,     // triggers rotation before 2^28 writes
  createdMs: Schema.Number,
  rotatedAtMs: Schema.optional(Schema.Number),
  revokedAtMs: Schema.optional(Schema.Number),
}
```

```ts
// apps/web/confect/tables/cmkConfigurations.ts
export const CmkConfigurationsFields = {
  teamId: Schema.String,
  cmkKeyId: Schema.String,               // referenced by workspaceFiles.cmkKeyId & teams
  kmsProvider: Schema.Literal("gcp_kms", "aws_kms"),
  kmsKeyResource: Schema.String,         // customer-owned key URI
  serviceAccountEmail: Schema.String,    // dedicated OpenAgents IAM principal granted Encrypter/Decrypter
  status: Schema.Literal("pending_verify", "active", "key_unavailable", "revoked"),
  lastVerifiedMs: Schema.Number,
  createdMs: Schema.Number,
}
```

### 4.2 Zero-Downtime Rotation Flow
1. **KEK Rotation (Automated every 90 days in GCP Cloud KMS):**
   - Cloud KMS creates a new primary KEK version (`v2`).
   - Background cron (`rekeyWrappedDeks`) iterates `tenantEncryptionKeys` rows whose `kmsKeyVersion !== primaryVersion`, calls `kms.decrypt` -> `kms.encrypt` on the 32-byte `wrappedDek` (never touching user data rows!), and updates `kmsKeyVersion`.
2. **DEK Rotation (Every 180 days, on incident, or approaching `2^28` writes):**
   - Inserts a new `tenantEncryptionKeys` row with `keyEpoch + 1` (`status: "active"`), marks `keyEpoch` as `status: "decrypt_only"`.
   - All new writes use `keyEpoch + 1`.
   - Reads of older rows transparently call `decryptAndLazyRotate`, re-encrypting under `keyEpoch + 1` and writing back asynchronously; a low-priority sweeper finishes cold rows so `keyEpoch` can be retired.

---

## 5. Enterprise BYOK / CMEK (Wiring `workspaceFiles.cmkKeyId`)

OpenAgents' `workspaceFiles` table already defines `cmkKeyId` (`apps/web/confect/tables/workspaceFiles.ts:27`). Cloud KMS turns this into a real Enterprise security boundary:

1. **Setup:** Customer creates a symmetric AES-256 key in their own GCP Cloud KMS (or AWS KMS) and grants `roles/cloudkms.cryptoKeyEncrypterDecrypter` ONLY to OpenAgents' dedicated per-tenant/CMEK service account.
2. **Verification Handshake:** Customer enters `kmsKeyResource` in Team Security Settings -> OpenAgents runs a round-trip test wrap/unwrap of a random 32-byte probe -> activates `cmkConfigurations` and creates a fresh tenant `DEK` wrapped exclusively under the customer's CMEK.
3. **Scope Covered:** All Team workspace files (`workspaceFiles` blobs + `extractedText`), Team vaults (`vaultCredentials`), Slack bindings, connector tokens, and Pro Cloud conversation snapshots for that team encrypt under the CMEK-wrapped `DEK`.
4. **Instant Cryptographic Kill-Switch:**
   - If the customer disables or destroys their KMS key (or revokes IAM access), the next KMS unwrap fails with `PERMISSION_DENIED` / `FAILED_PRECONDITION`.
   - OpenAgents immediately evicts & zeroizes that tenant's cached DEK from RAM, marks `cmkConfigurations.status = "key_unavailable"`, fails closed on all reads/writes with `423 Locked (CMEK Unavailable)`, and emits an audit event.
   - Maximum window from customer key revocation to total cryptographic lockout: **<= 5 minutes** (DEK RAM TTL; instant if the customer triggers the webhook/API eviction endpoint).

---

## 6. HSM-Backed Post-Quantum Release Signing

Beyond symmetric data encryption, GCP Cloud KMS also hosts non-exportable asymmetric HSM keys, including **FIPS 204 `ML-DSA-65`** and **FIPS 205 `SLH-DSA`** alongside **`Ed25519`**:

- **Goal:** Eliminate raw release signing seeds on developer Macs or CI boxes for `openagents-host` and OpenAgents Desktop manifests (`openagents.desktop.update.v2`).
- **Signing Flow:**
  1. `apps/daemon/release-host-binary.sh` computes the canonical v2 manifest signing payload (`"openagents.desktop.update.v2\n" || alg || "\n" || key_id || "\n" || raw_payload_bytes`).
  2. Calls GCP Cloud KMS `asymmetricSign` against two IAM-protected release keys:
     - `oa-release-ed25519-prod` (classical Ed25519)
     - `oa-release-mldsa65-prod` (FIPS 204 ML-DSA-65)
  3. Bundles both signatures into the `openagents.desktop.update.v2` manifest and publishes the immutable public keys pinned in `runtime/agent/desktop/update.coax`.
  4. An offline air-gapped **SLH-DSA-SHA2-128s** root key signs key-rotation notices if release keys ever need to rotate.

---

## 7. Honest Security Boundary: Cloud KMS vs. Zero-Knowledge E2EE

| Threat Scenario | Cloud KMS Envelope Encryption (`pro_cloud_cmek`) | Client-Side PQ E2EE (`e2ee_pq`, Doc 03) |
| :--- | :---: | :---: |
| Stolen Convex DB dump / backup | **Protected** | **Protected** |
| Leaked app env vars / container config | **Protected** (no raw KEK in env) | **Protected** |
| Enterprise instant kill-switch (BYOK) | **Protected** (disable customer KMS key) | **Protected** (user owns keys) |
| Zero extra login steps on any browser | **Yes (0 friction)** | Requires 1 Passkey PRF tap or Approve |
| Server-side Pro Cloud Agents / Sandboxes / Slack / Team Docs OT | **Full support** | Requires Attested TEE or client CRDT |
| Compromised live production API server / cloud operator subpoena | **Not protected** (server has KMS IAM) | **Protected** (server never holds keys) |

Using **Cloud KMS** as the baseline for all server-managed and Pro Cloud data and **Client-Side PQ E2EE** (Doc 03) for personal/local synced data gives OpenAgents both zero-friction enterprise compliance and true post-quantum zero-knowledge privacy.
