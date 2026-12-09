# RFC-003 · Post-Lattice Sovereign Meeting Spaces (`OASM v1`): Orthogonal PQC, Blinded Routing, Oblivious Relays & Hash-Based ZK Membership

- **Status:** Normative Draft — Decisive Specification Ready for Adversarial Security Review (Human & AI Agents Welcome)
- **Date:** 2026-12-09
- **Extends:** [`RFC-001 · Securing OpenAgents`](./RFC-001-openagents-encryption-and-pqc.md) (at-rest, KMS & multi-device sync) and [`RFC-002 · Confidential Inference (OACI v1)`](./RFC-002-confidential-inference.md) (data-in-use private inference)
- **Repositories:** `OpenAgentsInc/openagents` · `OpenAgentsInc/coax` · `OpenAgentsInc/psionic`
- **Tracking Issues:** `OpenAgentsInc/openagents#14617` (Master) · `coax#14`, `#15`, `#16` · `psionic#1214`, `#1215` · `openagents#14614`, `#14615`, `#14616`
- **Companion Specs:**
  - [`RFC-001 · Securing OpenAgents`](./RFC-001-openagents-encryption-and-pqc.md) · [`RFC-002 · Confidential Inference (OACI v1)`](./RFC-002-confidential-inference.md) · [`01 · Assurance Levels & PQC`](./01-assurance-levels-and-pqc-architecture.md) · [`05 · Current Implementation Reference`](./05-implementation-reference.md)
  - [`NIP-OBLIVIOUS`](../../protocols/nostr/nips/openagents/NIP-OBLIVIOUS.md) · [`NIP-ATT`](../../protocols/nostr/nips/openagents/NIP-ATT.md) · [`NIP-POL`](../../protocols/nostr/nips/openagents/NIP-POL.md) · [`NIP-PYLON`](../../protocols/nostr/nips/openagents/NIP-PYLON.md) · [`NIP-XP`](../../protocols/nostr/nips/openagents/NIP-XP.md) · [`CLOUD_GPU_TUNNEL_SPEC.md`](../agent-q/CLOUD_GPU_TUNNEL_SPEC.md)

---

## 1. Strategic Motivation & Post-Lattice Threat Model

[`RFC-001`](./RFC-001-openagents-encryption-and-pqc.md) secured **data at rest, transport, and multi-device sync** (`oa_loc1:`, `oa_wloc1:`, `oa_v2:`, `OA3E`), and [`RFC-002`](./RFC-002-confidential-inference.md) secured **data in use during AI inference (`OACI v1`)**. **RFC-003 specifies Post-Lattice Sovereign Meeting Spaces (`OASM v1`)** — resilient, metadata-blind communication and collaborative compute spaces for humans and confidential AI agents designed to survive both **cryptographic family erosion** and **AI-scale traffic analysis**.

### 1.1 Three Converging Signals (December 2026)

1. **ONCD / NSA / CISA Joint Statement (December 2, 2026):** Frontier AI systems are accelerating mathematical and cryptanalytic discovery, compressing legacy RSA/ECC migration margins (`EO 14412`) and invalidating the assumption that cryptographic family breaks arrive with decade-long warning windows.
2. **CIRG Statement 1 (`https://cirg.org/statements/1/`) & `anthropics/formal-math/lattices` (`https://github.com/anthropics/formal-math/tree/main/lattices`):** An AI-discovered, Lean 4–verified (132 theorems) quasi-polynomial quantum algorithm (*Paper 1: Galactic Quasi-Polynomial Quantum Algorithms for Integral and Module Lattices*) exploits the algebraic cyclotomic-ring structure underlying **structured module lattices** (`ML-KEM` / `ML-DSA`). Although asymptotic ("galactic") and not a practical break of fixed-$n=256$ standards today, it establishes an unmistakable **confidence asymmetry** against structured-lattice monocultures — while companion *Papers 2–4* simultaneously **strengthen worst-case-to-average-case reductions for unstructured plain LWE** (`GapSVP` / `SIVP` ↔ `LWE`, the hardness assumption behind `FrodoKEM`).
3. **Metadata & Social-Graph Exposure Beyond Payload Ciphers:** Even with unbreakable payload encryption, conventional internet messaging and agent orchestration still leak IP/DNS locators, Nostr `p`/`h` routing tags, persistent author pubkeys, packet sizes, streaming LLM token cadences, and classical `secp256k1` / `P-256` relay auth and usage receipts.

### 1.2 Four Architectural Pillars of `OASM v1`

| Pillar | Normative Mechanism | Residual Threat Eliminated |
| :--- | :--- | :--- |
| **1. Orthogonal Mathematical Hedging** | Multi-family KEM combiner (`oa.multikem.v1`) combining `X25519` + `ML-KEM-1024` + unstructured plain LWE (`FrodoKEM-1344`) and/or code-based KEM (`HQC-256` / `Classic McEliece`) + optional 256-bit OOB PSK, paired with hash-only root signatures (`SLH-DSA` / `SHRINCS`). | Single-family algebraic collapse (classical ECC OR structured module lattices OR even all public-key assumptions when OOB PSK is active). |
| **2. One-Epoch Math-Family Kill Switch** | `#authority` `banned_family_mask` policy enforced in `pq_mls_admit_commit`, `sync-egress-gate.coax`, `p2p_kex_admit`, and `oaci.coax` with monotonic enforcement and strict downgrade refusal. | Multi-year protocol redesign delays when a primitive family loses confidence; ejects an entire math family on the very next room epoch. |
| **3. Identity–Locator Separation & Metadata Immunity** | Narrow-waist fixed-size **`PQ-Sphinx`** cells (`1024 B` / `2048 B`), SURB blinded return paths, Poisson cover-traffic pacing, **`NIP-OBLIVIOUS`** epoch-rotated opaque mailboxes (`4 KiB / 16 KiB / 64 KiB` buckets, zero `p`-tags or `secp256k1` auth), and **`OACI_FLAG_PACED_STREAM`** decoy cells. | Global passive observers, malicious relays, Pylon↔client correlation, packet-length fingerprinting, and streaming token-cadence inference. |
| **4. Hash-Only PQ ZK Admission (`PQ-RLN`)** | Pure-hash Merkle membership + rate-limit nullifiers (`BLAKE3` / FRI-STARK; zero `BLS12-381`/`BN254` pairings) for anonymous room admission, Sybil resistance (`NIP-XP`), and double-signal spam slashing. | Relay roster reconstruction, classical pairing-curve quantum breaks, and anonymous spam/DoS without identity deanonymization. |

### 1.3 End-to-End Sovereign Meeting Space Architecture

```mermaid
flowchart TD
    subgraph Client["Human / Agent Endpoint (Desktop / Web / iOS / Android / CLI)"]
        ROOT["Hash-Only Identity Root<br/>(SLH-DSA-SHAKE-256s / SHRINCS)"]
        MLS["PQ-MLS Suite 0xF003 + OOB PSK<br/>(Multi-KEM TreeKEM + banned_family_mask)"]
        RLN["PQ-RLN Hash-Only ZK Prover<br/>(Merkle Root R + Epoch Nullifier)"]
        SPH["PQ-Sphinx Cell & SURB Builder<br/>(1024 B / 2048 B + Poisson Cover Pacing)"]
        ROOT --> MLS --> SPH
        RLN --> SPH
    end

    subgraph Mix["Narrow-Waist Blinded Transport (Underlay-Agnostic)"]
        H1["Hop 1 (uTP / QUIC / TCP / Mesh)"]
        H2["Hop 2 (Per-Hop Symmetric Ratchet)"]
        H3["Hop 3 (SURB Blinded Return)"]
        H1 --> H2 --> H3
    end

    subgraph Relay["NIP-OBLIVIOUS Relay (relay_oblivious.coax)"]
        MB["Opaque Epoch Mailboxes<br/>(m-tag = BLAKE3-DeriveKey(exporter, epoch || room_id))"]
        BKT["Fixed Buckets (4 / 16 / 64 KiB)<br/>Zero p-tags, Zero secp256k1 Auth"]
        ZKV["#authority pq_zk_admit_signal<br/>(Nullifier Replay & Slash Gate)"]
        MB --- BKT --- ZKV
    end

    subgraph Agent["Confidential AI Agent (Psionic OACI v1 + PQ2/PQ3)"]
        OACI["OA3E 0x0202 / 0x0301 + HW-PSK<br/>(Paced Stream + Authenticated Decoy Cells)"]
        RCPT["PQ / Hash-Signed blind_usage Receipt<br/>(SLH-DSA / SHRINCS / P-256+ML-DSA-87)"]
        OACI --> RCPT
    end

    SPH -->|"Fixed-Size PQ-Sphinx Cells"| H1
    H3 -->|"kind 3206 / 24300 + PQ-RLN Proof"| MB
    H3 -->|"Blinded OACI Request + SURBs"| OACI
    RCPT -->|"SURB Paced Return Cells"| H3
```

---

## 2. Canonical Cryptographic Family Bitmask & CBOM Model

Every cryptographic suite, handshake mode, attestation verifier, and `#authority` policy gate across `OpenAgentsInc/coax`, `OpenAgentsInc/psionic`, and `OpenAgentsInc/openagents` MUST use the following identical 8-bit **Cryptographic Family Bitmask**:

| Canonical Constant | Coax Constant | Bit Value | Mathematical Assumption & Covered Primitives |
| :--- | :--- | :---: | :--- |
| `CLASSICAL_ECC` | `CRYPTO_FAMILY_CLASSICAL_ECC` | `0x01` | Elliptic-curve discrete logarithm / Diffie-Hellman: `X25519`, `Ed25519`, `P-256`, `secp256k1`. |
| `STRUCTURED_LATTICE` | `CRYPTO_FAMILY_STRUCTURED_LATTICE` | `0x02` | Structured Module-LWE / Module-SIS over cyclotomic rings ($n=256$): `ML-KEM-768`, `ML-KEM-1024`, `ML-DSA-65`, `ML-DSA-87`. |
| `UNSTRUCTURED_LATTICE` | `CRYPTO_FAMILY_UNSTRUCTURED_LATTICE` | `0x04` | Unstructured plain LWE (no algebraic ring/module structure): `FrodoKEM-976-SHAKE`, `FrodoKEM-1344-SHAKE`. |
| `CODE_BASED` | `CRYPTO_FAMILY_CODE_BASED` | `0x08` | Error-correcting codes (syndrome decoding / binary Goppa / quasi-cyclic): `HQC-192`, `HQC-256`, `Classic McEliece` (`mceliece6688128f`, `mceliece8192128f`). |
| `HASH_SYMMETRIC` | `CRYPTO_FAMILY_HASH_SYMMETRIC` | `0x10` | Collision/preimage-resistant hashes, symmetric AEAD, and high-entropy OOB PSKs: `SLH-DSA`, `SHRINCS`, `SHA-3`/`SHAKE`, `BLAKE3`, `XChaCha20-Poly1305`, `AES-256-GCM`, 256-bit `OOB_PSK`. |

Bits `0x20`, `0x40`, and `0x80` are reserved and MUST be `0` in `OASM v1` (unknown set bits in `banned_family_mask` fail closed).

### 2.1 Normative Survival & Orthogonality Predicates (`#authority`)

Let `kem_family_mask: u8` denote the bitmask of independent KEM/PSK secrets contributing to a key establishment, `sig_family_mask: u8` denote the bitmask of signature families authenticating an identity/commit/receipt, and `banned_family_mask: u8` denote the active policy ban mask:

1. **Key-Establishment Survival Invariant:** A KEM/handshake is **admissible** under `banned_family_mask` iff the surviving non-banned post-quantum or symmetric/PSK mask is non-empty:
   ```text
   surviving_pq_kem = (kem_family_mask & ~CLASSICAL_ECC) & ~banned_family_mask
   admissible_kem   = (surviving_pq_kem != 0)
   ```
   When `require_orthogonal_pq == true`, **at least two distinct bits** in `surviving_pq_kem` MUST be set (e.g., `STRUCTURED_LATTICE | UNSTRUCTURED_LATTICE`, `STRUCTURED_LATTICE | CODE_BASED`, `UNSTRUCTURED_LATTICE | CODE_BASED`, or any PQ KEM + `HASH_SYMMETRIC` OOB PSK).
2. **Signature Survival Invariant:** A signature bundle is **admissible** under `banned_family_mask` iff:
   ```text
   surviving_pq_sig = (sig_family_mask & ~CLASSICAL_ECC) & ~banned_family_mask
   admissible_sig   = (surviving_pq_sig != 0)
   ```
   When `require_hash_root == true`, `(sig_family_mask & HASH_SYMMETRIC) != 0` MUST hold (`SLH-DSA` or `SHRINCS`).
3. **Cryptographic Bill of Materials (CBOM):** Every `OASM v1` room checkpoint (`kind: 30206`), `NIP-ATT` endpoint (`kind: 30203`), and Desktop/Web Encryption Status panel MUST expose its exact `(kem_family_mask, sig_family_mask, banned_family_mask)` so humans and automated security auditors can verify live family diversity at a glance.

---

## 3. Multi-Family KEM + PSK Combiner (`oa.multikem.v1`)

Implemented in `#authority` `coax/lib/crypto/multi_kem.coax` (`OpenAgentsInc/coax#15`), consuming `coax/lib/crypto/frodokem.coax` (`coax#14`) and `coax/lib/crypto/hqc.coax` / `mceliece.coax` (`coax#15`).

### 3.1 Canonical Derivation Formula

Given a 16-bit `suite_id`, $m \in \{2, 3, 4\}$ constituent KEM shared secrets $\text{ss}_1, \dots, \text{ss}_m$ (each exactly 32 bytes), an optional 32-byte pre-shared key `psk_opt`, and canonical ciphertexts/public keys $(\text{ct}_1, \dots, \text{ct}_m)$ and $(\text{pk}_1, \dots, \text{pk}_m)$ in fixed suite order:

```text
transcript_hash32 = SHA3-256(
    "oa.multikem.th.v1" ||     // 17 bytes ASCII domain separator
    be16(suite_id)      ||     // 2 bytes big-endian suite_id
    u8(ss_count)        ||     // 1 byte (2..4)
    be32(len(ct_1)) || ct_1 || ... || be32(len(ct_m)) || ct_m ||
    be32(len(pk_1)) || pk_1 || ... || be32(len(pk_m)) || pk_m
)

ss_combined = SHA3-256(
    "oa.multikem.v1"  ||       // 14 bytes ASCII domain separator
    be16(suite_id)    ||       // 2 bytes big-endian suite_id
    u8(ss_count)      ||       // 1 byte (2..4)
    u8(has_psk)       ||       // 1 byte (0x00 if absent, 0x01 if 32-byte psk_opt present)
    ss_concat         ||       // 32 * ss_count bytes: ss_1 || ss_2 || ... || ss_m
    psk_opt           ||       // 0 bytes when has_psk == 0x00; 32 bytes when has_psk == 0x01
    transcript_hash32          // 32 bytes
)
```

### 3.2 Normative Security Requirements

1. **Strict Input Bounds:** Implementations MUST fail closed if `ss_count < 2 || ss_count > 4`, if `has_psk > 1`, if any `len(ss_i) != 32`, if `has_psk == 1 && len(psk_opt) != 32`, or if any classical component (`X25519` / `P-256`) produces an all-zero shared secret or invalid/small-order point.
2. **Implicit Rejection Preservation:** Constituent PQ KEMs (`ML-KEM`, `FrodoKEM`, `HQC`, `Classic McEliece`) MUST execute Fujisaki–Okamoto implicit rejection in constant time (`secret-flow.coax`: zero secret-dependent branches or memory indexing) and feed the resulting pseudorandom key directly into `ss_concat` without short-circuiting on a single constituent's failure.
3. **IND-CCA2 & Symmetric-Barrier Preservation:** Under the Random Oracle Model for `SHA3-256`, `ss_combined` retains IND-CCA2 security if **any one** constituent KEM remains IND-CCA2 secure, and retains 256-bit confidentiality if `has_psk == 1` with a high-entropy out-of-band PSK — **even if every public-key primitive in `ss_concat` is completely broken**.
4. **Zeroization:** `ss_concat`, `psk_opt`, and stack buffers MUST be cleared with `secure_zero` + `#assert crypto_zeroed(...)` on every exit path.

### 3.3 Registered `oa.multikem.v1` Suite Table

| `suite_id` | Canonical Profile Name | Constituent KEMs (in `ss_concat` order) | `kem_family_mask` (without PSK) | Notes |
| :---: | :--- | :--- | :---: | :--- |
| `0x0301` | `MULTI_KEM_X25519_MLKEM1024_FRODO1344` | `X25519` + `ML-KEM-1024` + `FrodoKEM-1344-SHAKE` | `0x07` (`0x01\|0x02\|0x04`) | Default orthogonal `OASM v1` room & vault profile (~23.2 KiB capsule). |
| `0x0302` | `MULTI_KEM_X25519_MLKEM1024_HQC256` | `X25519` + `ML-KEM-1024` + `HQC-256` | `0x0B` (`0x01\|0x02\|0x08`) | Compact code-based orthogonal hedge (~16.0 KiB capsule). |
| `0x0303` | `MULTI_KEM_X25519_MLKEM1024_MCELIECE8192` | `X25519` + `ML-KEM-1024` + `mceliece8192128f` | `0x0B` (`0x01\|0x02\|0x08`) | Ultra-compact ciphertext (~1.84 KiB capsule) for cached persistent room roots (~1.35 MiB PK out-of-band). |
| `0x0304` | `MULTI_KEM_X25519_FRODO1344_HQC256` | `X25519` + `FrodoKEM-1344-SHAKE` + `HQC-256` | `0x0D` (`0x01\|0x04\|0x08`) | **Zero-structured-lattice** cutover profile (survives `STRUCTURED_LATTICE` ban). |
| `0x0305` | `MULTI_KEM_X25519_HQC256_PSK` | `X25519` + `HQC-256` (+ mandatory `has_psk = 1`) | `0x19` (`0x01\|0x08\|0x10`) | **Zero-lattice** emergency fallback profile (survives simultaneous `0x02\|0x04` ban). |

*(Adding `has_psk = 1` sets `HASH_SYMMETRIC (0x10)` in the effective `kem_family_mask` for any profile above.)*

---

## 4. `OA3E` Suite `0x0301` — Orthogonal Post-Quantum Envelopes

Extends `openagents.e2ee.v3` (`OA3E`) in `runtime/crypto/pqc_envelope_v3.coax` and `packages/shared/src/e2ee-v3*.ts` (`OpenAgentsInc/openagents#14614`), preserving the exact 39-byte header layout and 32-byte `BLAKE3-Keyed` header commitment tag defined in [`RFC-001`](./RFC-001-openagents-encryption-and-pqc.md) and [`01 · Assurance Levels & PQC`](./01-assurance-levels-and-pqc-architecture.md).

### 4.1 Suite & Flag Extensions

| Constant | Value | Meaning |
| :--- | :---: | :--- |
| `OA3E_SUITE_MLKEM768_XCP` | `0x0201` | Existing: `X25519 + ML-KEM-768 + XChaCha20-Poly1305-CTX` (family mask `0x03`). |
| `OA3E_SUITE_MLKEM1024_XCP` | `0x0202` | Existing (promoted to default for `AtLevel >= hardened-os` & roots): `X25519 + ML-KEM-1024 + XChaCha20-Poly1305-CTX` (family mask `0x03`). |
| `OA3E_SUITE_MLKEM768_AESGCM` | `0x0203` | Existing: `X25519 + ML-KEM-768 + AES-256-GCM` (family mask `0x03`). |
| **`OA3E_SUITE_ORTHOGONAL_XCP`** | **`0x0301`** | **New (`RFC-003`):** Orthogonal PQ suite using `oa.multikem.v1` (`X25519 + ML-KEM-1024 + FrodoKEM-1344 / HQC-256 / McEliece` + optional PSK) + `BLAKE3-Keyed` 32 B commitment + `XChaCha20-Poly1305-CTX`. |
| `OA3E_FLAG_PQ_SENDER_SIG` | `0x0001` | Existing: hybrid `Ed25519 + ML-DSA-65/87` sender signature trailer. |
| `OA3E_FLAG_EPOCH_DERIVED` | `0x0002` | Existing: DEK derived from epoch sync key (`ASK_epoch`). |
| `OA3E_FLAG_HW_PSK` | `0x0004` | Existing (`RFC-002`): 65-byte ephemeral P-256 SEC1 key mixed with hardware-resident SE/TPM2/TEE `hw_psk_pk`. |
| **`OA3E_FLAG_HASH_SENDER_SIG`** | **`0x0008`** | **New (`RFC-003`):** Hash-only sender signature trailer (`SLH-DSA-SHAKE-256s` or `SHRINCS`). May be combined with `0x0001` for dual-family signing or used standalone for zero-lattice signing. |
| **`OA3E_FLAG_OOB_PSK`** | **`0x0010`** | **New (`RFC-003`):** 256-bit out-of-band PSK mixed into `oa.multikem.v1` (`has_psk = 1`). When combined with `0x0004` (`HW_PSK`), `psk_opt = BLAKE3-DeriveKey("oa.oaci.psk-mix.v1", oob_psk || z_hw)`. |
| **`OA3E_FLAG_PACED_STREAM`** | **`0x0020`** | **New (`RFC-003` / `OACI PQ3`):** Enables constant-rate / Poisson-paced fixed-size streaming with authenticated decoy cells (§6.3). |
| `OA3E_FLAGS_KNOWN_MASK` | `0x003F` | Expanded known-flag admission mask (unknown flag bits MUST fail closed). |

### 4.2 `0x0301` Recipient Entry & Hash-Signature Trailer Format

Each recipient entry in an `OA3E` `0x0301` envelope has a self-delimiting canonical binary encoding:

```text
recipient_0301 =
    kid[8]              ||  // 8-byte recipient key identifier
    u16_be(mk_suite_id) ||  // 2-byte oa.multikem.v1 suite_id (0x0301..0x0305)
    u32_be(capsule_len) ||  // 4-byte length of concatenated KEM ciphertexts
    capsule[capsule_len]||  // ct_1 || ... || ct_m in mk_suite_id order (exact fixed size per mk_suite_id)
    hw_eph_p256[0|65]   ||  // 65 bytes iff flags & OA3E_FLAG_HW_PSK != 0, else 0 bytes
    wrapped_dek[48]         // XChaCha20-Poly1305(key = K_wrap, nonce = 0^24, aad = header || kid || mk_suite_id, pt = DEK[32])
```

where `K_wrap = BLAKE3-DeriveKey("oa.oa3e.wrap.v3", ss_combined)` (32 B). Receivers MUST validate `capsule_len` equals the exact canonical ciphertext length of `mk_suite_id` before decapsulating and MUST check `mk_suite_id` against `banned_family_mask` before admitting the envelope.

When `flags & OA3E_FLAG_HASH_SENDER_SIG != 0`, the envelope appends a hash-only signature trailer over `BLAKE3-DeriveKey("oa.oa3e.hashsig.v1", header || commit_tag || all_chunks_hash32)`:

```text
hash_sig_trailer =
    u8(hash_sig_alg)    ||  // 0x01 = SLH-DSA-SHAKE-256s, 0x02 = SHRINCS
    u16_be(sig_len)     ||  // exact canonical signature length (SLH-DSA-SHAKE-256s: 29792 B; SHRINCS: stateful/stateless compact)
    sig_bytes[sig_len]
```

---

## 5. `PQ-MLS` Suite `0xF003`, Hash-Based Roots, OOB PSK & One-Epoch Kill Switch

Extends `runtime/crypto/pq_mls_tree.coax` and `packages/shared/src/pq-mls-team.ts` (`OpenAgentsInc/openagents#14614`) from `0xF001`/`0xF002` to post-lattice sovereign group rooms.

### 5.1 Suite Registry

| Suite ID | Constant | TreeKEM KEM | Leaf / Commit Signatures | Root Anchor | Default `kem_family_mask` |
| :---: | :--- | :--- | :--- | :--- | :---: |
| `0xF001` | `PQ_MLS_SUITE_HYBRID_768` | `X25519 + ML-KEM-768` | `Ed25519 + ML-DSA-65` | `Ed25519 + ML-DSA-65` | `0x03` |
| `0xF002` | `PQ_MLS_SUITE_HYBRID_1024` | `X25519 + ML-KEM-1024` | `Ed25519 + ML-DSA-87` | `Ed25519 + ML-DSA-87` | `0x03` |
| **`0xF003`** | **`PQ_MLS_SUITE_ORTHOGONAL_V3`** | **`oa.multikem.v1` (`0x0301`–`0x0305`)** | **`SLH-DSA` / `SHRINCS` (or hybrid `ML-DSA-87 + SLH-DSA`)** | **Mandatory `SLH-DSA` / `SHRINCS`** | **`0x07` / `0x0B` / `0x0D` (+ `0x10` OOB PSK)** |

### 5.2 Hash-Only Root Identity Anchors (`SLH-DSA` / `SHRINCS`)

Every `0xF003` sovereign room is rooted at a **self-certifying hash-only root identity** (`@coax/crypto/slh_dsa.coax` or `shrincs.coax`):

```text
room_id = BLAKE3("oa.room.id.v1" || u8(hash_sig_alg) || hash_root_pk)   // 32 bytes
```

- **Room Genesis, `EpochDirectory` & Device Pairing (`oa-pair-v1:`):** Room genesis metadata, key-epoch directories, `banned_family_mask` upgrades, and cross-device pairing anchors (`oa-pair-v1:`) MUST be signed by `hash_root_pk` (`SLH-DSA-SHAKE-256s` or `SHRINCS`).
- **Performance Split:** High-frequency per-message sender authentication inside an epoch MAY use symmetric MLS sender-data / AEAD ratchets (or hybrid `ML-DSA-87 + SHRINCS`), while infrequent room-epoch root checkpoints, `banned_family_mask` rotations, and member root credentials stay pure hash-based — keeping routine messaging fast while making identity continuity immune to both ECC and lattice breaks.

### 5.3 Out-of-Band (OOB) PSK Injection into `pq_mls_derive_epoch_secrets`

A sovereign room may mix a 256-bit **Out-of-Band Pre-Shared Key** (`raw_oob_psk`, exchanged via in-person QR scan, NFC tap, hardware token, or spoken 6-word / BIP-39 ceremony) into any epoch transition:

1. **Key Normalization:**
   ```text
   oob_psk32 = BLAKE3-DeriveKey("oa.pq_mls.oob_psk.v1", room_id || psk_id32 || raw_oob_psk)
   ```
2. **Epoch Schedule Injection (`pq_mls_derive_epoch_secrets`):**
   ```text
   if has_oob_psk:
       effective_init = BLAKE3-Keyed(key = init_secret32, msg = "oa.pq_mls.v1:psk_mix" || oob_psk32)
   else:
       effective_init = init_secret32

   joiner_secret = HKDF-Extract(salt = effective_init, ikm = commit_secret32)
   epoch_secret  = pq_mls_derive_secret(joiner_secret, "epoch",       group_context_hash32)
   app_secret    = pq_mls_derive_secret(epoch_secret,  "application", group_context_hash32)
   exporter      = pq_mls_derive_secret(epoch_secret,  "exporter",    group_context_hash32)
   next_init     = pq_mls_derive_secret(epoch_secret,  "init",        group_context_hash32)
   ```
   where `group_context_hash32` commits to `(room_id, epoch, suite_id, mk_suite_id, banned_family_mask, psk_id32_or_zero, tree_hash32, confirmed_transcript_hash32)`.
3. **Fail-Closed Verification:** Any member missing `oob_psk32` or supplying a mismatched PSK derives a diverging `epoch_secret` and fails commit confirmation MAC verification deterministically (`PQ_MLS_DENY_PSK_MISMATCH`).
4. **Ceremony UX Contract:** Desktop, Web, iOS, and Android expose a zero-jargon "Add Room Shield (QR / NFC / Spoken Words)" flow that renders a short 6-word SAS confirmation digest (`BLAKE3-DeriveKey("oa.pq_mls.psk_sas.v1", oob_psk32)[0..8]`) so participants confirm identical PSK binding without ever viewing raw hex.

### 5.4 `#authority` One-Epoch Math-Family Kill Switch

Both `pq_mls_admit_commit` (`runtime/crypto/pq_mls_tree.coax`) and `sync-egress-gate.coax` (`runtime/convex-sync/sync-egress-gate.coax`) enforce a monotonic `banned_family_mask: u8`:

#### `pq_mls_admit_commit` Admission Codes (`runtime/crypto/pq_mls_tree.coax`)
Existing codes `0..6` are preserved verbatim; `RFC-003` appends three deterministic `#authority` denial codes:

| Code | Constant | Refusal Condition |
| :---: | :--- | :--- |
| `0` | `PQ_MLS_ALLOW` | Commit valid, monotonic epoch, active sender, orthogonal/non-banned families satisfied. |
| `1`–`6` | *(Existing)* | `DENY_CIPHERSUITE`, `DENY_EPOCH_NON_MONOTONIC`, `DENY_INVALID_LEAF`, `DENY_SENDER_REMOVED`, `DENY_MISSING_PQ_PATH`, `DENY_MISSING_HYBRID_SIG`. |
| **`7`** | **`PQ_MLS_DENY_BANNED_FAMILY`** | Commit's `banned_family_mask` drops a previously set ban bit (ban-rollback attempt), OR `(kem_family_mask & ~CLASSICAL_ECC & ~banned_family_mask) == 0`, OR `(sig_family_mask & ~CLASSICAL_ECC & ~banned_family_mask) == 0`, OR `require_orthogonal_pq` fails to retain ≥ 2 non-banned PQ/symmetric KEM families. |
| **`8`** | **`PQ_MLS_DENY_PSK_MISMATCH`** | Room policy requires `oob_psk` (`has_oob_psk == false`) or commit's `psk_id32` / confirmation tag fails verification. |
| **`9`** | **`PQ_MLS_DENY_MISSING_HASH_ROOT`** | Room policy requires hash-only root continuity (`0xF003`) and commit lacks a valid `SLH-DSA`/`SHRINCS` root anchor signature. |

#### `sync-egress-gate.coax` Family Gate (`runtime/convex-sync/sync-egress-gate.coax`)
Adds `#authority cxs_admit_crypto_family(kem_family_mask: u8, sig_family_mask: u8, banned_family_mask: u8, require_orthogonal: bool, require_hash_root: bool) -> int`:
- `CXS_CRYPTO_ALLOW = 0`
- `CXS_CRYPTO_DENY_BANNED_FAMILY = 1`
- `CXS_CRYPTO_DENY_NOT_ORTHOGONAL = 2`
- `CXS_CRYPTO_DENY_NO_HASH_ROOT = 3`

#### One-Epoch Structured-Lattice Ejection Drill (Normative Acceptance)
To eject structured module lattices (`ML-KEM` / `ML-DSA`) from a live `0xF003` room:
1. Any authorized room member (or root quorum) issues a single `PQ-MLS` `Commit` for epoch $E+1$ setting `banned_family_mask |= STRUCTURED_LATTICE (0x02)` and switching `mk_suite_id` to `0x0304` (`X25519 + FrodoKEM-1344 + HQC-256`) or `0x0305` (`X25519 + HQC-256 + PSK`) with `SLH-DSA`/`SHRINCS` signatures.
2. Every human client, oblivious relay checkpoint (`kind: 30206`), and confidential `OACI v1` AI agent in the room validates the commit via `#authority pq_mls_admit_commit`, permanently latches `banned_family_mask |= 0x02`, rotates the oblivious mailbox tag (`exporter_secret` for $E+1$), and immediately rejects any subsequent `0x0201`/`0x0202`/`0xF001`/`0xF002` downgrade or replay attempt — with **zero downtime and zero protocol redesign**.

---

## 6. `OACI v1` Upgrades for Confidential AI Agents (`psionic#1214`, `#1215`)

AI agents participating inside sovereign meeting spaces run [`RFC-002`](./RFC-002-confidential-inference.md) `OACI v1` upgraded along three axes:

### 6.1 Orthogonal `OACI` KEM & Family Floor (`OpenAgentsInc/psionic#1214`)
- `psionic/lib/oaci.coax` and `psionic/lib/oaci-kem.coax` complete `0x0202` (`X25519 + ML-KEM-1024`) as mandatory default for `AtLevel >= hardened-os` and add **`0x0301` (`OA3E_SUITE_ORTHOGONAL_XCP`)** combining `X25519 + ML-KEM-1024 + FrodoKEM-1344/HQC-256` + `HW_PSK` (`0x0004`) / `OOB_PSK` (`0x0010`).
- Step 7 of `RFC-002`'s 14-step fail-closed blind admission state machine adds `#authority` crypto-family enforcement driven by `NIP-POL`:
  - `banned_family_mask` (from room/client policy),
  - `require_orthogonal_pq: bool` (requires `0x0301`),
  - `require_pq_receipt: bool` (refuses classical P-256-only `blind_usage` receipts).

### 6.2 Post-Quantum & Hash-Based `blind_usage` Receipts (`OpenAgentsInc/psionic#1214`)
Replaces classical P-256-only signing in `psionic/lib/oaci-sign.coax` with explicit algorithm-tagged receipt signatures over canonical `"openagents.oaci.usage.v1"`:

| Receipt Sig Alg ID | Constant | Algorithm | `sig_family_mask` | Intended Role |
| :---: | :--- | :--- | :---: | :--- |
| `0x00` | `OACI_SIG_P256_LEGACY` | Classical ECDSA P-256 | `0x01` | Tier 1 (`open`) legacy compatibility only; **MUST be refused** when `AtLevel >= hardened-os` or `require_pq_receipt == true`. |
| **`0x01`** | **`OACI_SIG_HASH_SLHDSA_256S`** | **`SLH-DSA-SHAKE-256s`** | **`0x10`** | Zero-algebraic-structure root provider attestation (`openagents.att.v2`) & high-value settlement receipts. |
| **`0x02`** | **`OACI_SIG_HASH_SHRINCS`** | **`SHRINCS`** | **`0x10`** | Compact hash-only per-request & sovereign-room settlement receipts. |
| **`0x03`** | **`OACI_SIG_HYBRID_P256_MLDSA87`** | **`P-256 + ML-DSA-87`** | **`0x03`** | Low-latency hybrid receipts when `STRUCTURED_LATTICE` is not banned. |

### 6.3 Metadata-Blind `OACI` Routing & Paced Decoy Streams (`OpenAgentsInc/psionic#1215`)
1. **Blinded Request & SURB Streaming:** Clients transmit `OaciRequest` payloads inside `PQ-Sphinx` cells (§7) together with a pool of epoch-rotated **Single-Use Reply Blocks (SURBs)** so neither intermediate relays nor the Pylon learns the client's IP/network locator.
2. **`OACI_FLAG_PACED_STREAM` (`0x0020`):** When set in `OA3E` header `flags` (and echoed in `RoutingAAD`), the Pylon emits fixed-size `PQ-Sphinx` cells (`1024 B`) on a deterministic/Poisson cadence (`pace_interval_ms`, default `50 ms`, clamped to `[10, 500] ms`):
   - **Real token chunk cell (`CELL_TYPE_DATA = 0x01`):** Carries `u32_be(real_len) || ciphertext_chunk || zero_pad`.
   - **Authenticated decoy/chaff cell (`CELL_TYPE_DECOY = 0x02`):** Emitted during prompt prefill, KV paging, or reasoning pauses; encrypted and authenticated under `K_resp` with the same monotonic chunk nonce `N_resp_prefix(16) || be64(k)` and AAD `"OACI_RESP_V1" || request_id || be64(k) || u8(is_final) || u8(cell_type)` so observers cannot distinguish decoys from real tokens while the client verifies authenticity and discards decoys cleanly without corrupting the completion stream.
   - **Terminal receipt cell (`CELL_TYPE_RECEIPT = 0x03`, `is_final = 1`):** Delivers the PQ/hash-signed `blind_usage` receipt + `encrypted_usage` inside the final SURB frame with zero client-locator exposure.

---

## 7. Narrow-Waist Blinded Transport (`PQ-Sphinx`, `coax#16`)

Implemented in `#authority` `coax/lib/p2p/handshake_pqc.coax`, `handshake_pqc_kem.coax`, and `pq_sphinx.coax` (`OpenAgentsInc/coax#16`).

### 7.1 Orthogonal P2P Handshake Modes (`handshake_pqc.coax`)

| Mode ID | Constant | KEM Construction | `kem_family_mask` |
| :---: | :--- | :--- | :---: |
| `1` | `P2P_KEX_MODE_X25519_V1` | Classical `X25519` | `0x01` |
| `2` | `P2P_KEX_MODE_HYBRID_MLKEM768_V2` | `X25519 + ML-KEM-768` | `0x03` |
| **`3`** | **`P2P_KEX_MODE_HYBRID_MLKEM1024_V3`** | **`X25519 + ML-KEM-1024`** | **`0x03`** |
| **`4`** | **`P2P_KEX_MODE_ORTHOGONAL_PQ_V4`** | **`oa.multikem.v1` (`0x0301`–`0x0305` + optional PSK)** | **`0x07`/`0x0B`/`0x0D`/`0x19`** |

`#authority p2p_kex_admit` enforces `KexPolicy` (`require_pqc`, `require_orthogonal_family`, `banned_family_mask`, `require_psk`) and binds all KEM ciphertexts and policy bits into the Phase-1 claim MAC with fail-closed downgrade refusal.

### 7.2 Fixed-Size Authenticated `PQ-Sphinx` Cell Format (`pq_sphinx.coax`)

To preserve David Clark's narrow waist, every overlay packet is padded to one of **two fixed canonical cell sizes** and is completely agnostic to the underlying carrier (UDP/uTP, QUIC, TCP/TLS, WebSocket, BLE/Wi-Fi Direct local mesh, or delay-tolerant hops):

- **`PQ_SPHINX_CELL_1024 = 1024` bytes** (interactive chat, `OACI v1` token chunks, decoy cover traffic)
- **`PQ_SPHINX_CELL_2048 = 2048` bytes** (`PQ-MLS` commits, SURB bundles, larger control/receipt frames)

```text
PQ-Sphinx Cell (total = 1024 B or 2048 B, constant at every hop):
+------------------+--------------------+-------------------+--------------------+------------------------+
| ver_flags (2 B)  | hop_epoch_id (8 B) | hop_tag (16 B)    | routing_hdr (160 B)| encrypted_body         |
|  v=1, size_bit   | session key epoch  | replay + key sync | 3-5 onion layers   | (838 B or 1862 B)      |
+------------------+--------------------+-------------------+--------------------+------------------------+
```

1. **Session-Seeded Symmetric Hop Ratchets:** Adjacent mix relays maintain epoch-rotated link sessions established via `P2P_KEX_MODE_ORTHOGONAL_PQ_V4` (or `V3`). Each hop unwraps one onion layer using symmetric `BLAKE3-DeriveKey` + `XChaCha20-Poly1305` keyed from the hop's session ratchet — keeping per-packet overhead strictly symmetric (microseconds, zero per-packet 20 KiB KEM bloat) while maintaining bitwise unlinkability between incoming and outgoing cells.
2. **Replay Resistance:** Every relay keeps a bounded per-epoch `hop_tag` (16 B) bloom/ring table; duplicate `hop_tag` values are dropped silently in constant time before forwarding.
3. **SURB Blinded Return Paths:** A client constructs a 186-byte `SURB` (`first_hop_id || pre_encrypted_routing_hdr || reply_seed_nonce`) allowing any recipient (peer, relay, or Pylon) to send fixed-size return cells back to the client without learning the client's IP address, relay affinity, or public identity.
4. **Poisson Cover-Traffic Pacing (`#authority`):** Endpoints and relays apply an exponential inter-arrival delay schedule (`#authority` bounded Poisson sampler) and inject indistinguishable loop/drop decoy cells (`CELL_TYPE_DECOY = 0x02`) whenever real traffic falls below the room's target cover floor.

---

## 8. Oblivious Relays (`NIP-OBLIVIOUS`, `openagents#14615`)

Full wire contract lives in [`protocols/nostr/nips/openagents/NIP-OBLIVIOUS.md`](../../protocols/nostr/nips/openagents/NIP-OBLIVIOUS.md). Key invariants bound to `RFC-003`:

1. **Zero Social-Graph Metadata on Wire:** Oblivious room events (`kind: 3206` stored mailbox envelopes; `kind: 24300` ephemeral live cells; `kind: 30206` mailbox policy/accumulator checkpoints) MUST NOT carry plaintext `p`-tags, `h`-tags, `e`-tags, or persistent `secp256k1` author pubkeys, and MUST NOT require `secp256k1` `NIP-42` relay auth.
2. **Epoch-Rotated Opaque Mailbox Tag:** Derived deterministically from the `PQ-MLS` `0xF003` epoch `exporter_secret` (`pq_mls_derive_epoch_secrets`):
   ```text
   mailbox_tag = BLAKE3-DeriveKey(exporter_secret, "oa.oblivious.v1.mailbox" || be64(epoch) || room_id)
   ```
   Encoded as 64 lowercase hex in tag `["m", "<64-hex>"]`. Every `PQ-MLS` epoch rotation changes `exporter_secret` and `epoch`, moving the entire room to a cryptographically unlinkable `mailbox_tag` that no relay or passive observer can correlate with the previous epoch.
3. **Fixed-Bucket Padding (`relay_oblivious.coax`):** Every stored (`3206`) and live (`24300`) oblivious envelope payload MUST decode to one of exactly three canonical sizes:
   - **`4096 B` (4 KiB)** — chat messages, presence, decoy frames, small control events.
   - **`16384 B` (16 KiB)** — `PQ-MLS` `0xF003` epoch commits, tool calls, medium docs.
   - **`65536 B` (64 KiB)** — `PQ-MLS` Welcome packages, `SLH-DSA` root checkpoints, attachments.
   Relays MUST reject any non-conforming payload size (`invalid: bucket_size_mismatch`).
4. **PIR-Ready Batch / Bucket-Pull Retrieval:** Relays support prefix-bucketed batch retrieval (`OBLIVIOUS-PULL`) over `PQ-Sphinx` blinded paths so clients fetch a privacy-preserving anonymity set of envelopes per poll, establishing a clean upgrade path to single/multi-server PIR and Oblivious Message Retrieval (`OMR`) without altering stored event formats.

---

## 9. Hash-Only Post-Quantum ZK Membership & Sybil Resistance (`PQ-RLN`, `openagents#14616`)

To enforce room membership, invite validity, and anti-spam rate limits **without knowing who is posting** — and without relying on quantum-broken pairing curves (`BLS12-381` / `BN254`) or structured-lattice ZK assumptions — `OASM v1` standardizes **Post-Quantum Rate-Limiting Nullifiers (`PQ-RLN`)** (`runtime/crypto/pq_zk_membership.coax`, `CRYPTO_FAMILY_HASH_SYMMETRIC = 0x10` only).

### 9.1 Canonical Hash-Only Commitments & Nullifiers

Let `sk` be a member's 32-byte secret credential, `room_id` be the 32-byte self-certifying room identifier (§5.2), `epoch` be the 64-bit `PQ-MLS` room epoch, and `slot` $\in [0, k_{\text{slots}} - 1]$ be the 32-bit per-epoch message budget index:

```text
sk_commit = BLAKE3("oa.zk.rln.v1.commit"    || sk)                                          // 32 B Merkle leaf
node      = BLAKE3("oa.zk.rln.v1.merkle"    || left32 || right32)                           // 32 B interior node (depth D in [8..32], default 20)
nullifier = BLAKE3("oa.zk.rln.v1.nullifier" || sk_commit || room_id || be64(epoch) || be32(slot))  // 32 B unique per (member, room, epoch, slot)
slope     = BLAKE3("oa.zk.rln.v1.slope"     || sk || room_id || be64(epoch) || be32(slot))  // 32 B per-slot linear masking slope
signal_x  = BLAKE3("oa.zk.rln.v1.signal"    || payload_digest32)                            // 32 B message-bound evaluation point
```

### 9.2 Statement Proved (FRI / STARK Over Hash-Only Commitments)

A valid `PQ-RLN` proof $\pi$ convinces `relay_oblivious.coax` (`#authority pq_zk_admit_signal`) of four facts in zero knowledge without revealing `sk`, `sk_commit`, or the leaf index:

1. **Membership:** `sk_commit = BLAKE3("oa.zk.rln.v1.commit" || sk)` hashes up a valid depth-$D$ Merkle authentication path to the mailbox's admitted root `R` (published in `kind: 30206` from a room invite tree or `NIP-XP` `kind: 3193`/`13195` Sybil-anchor snapshot).
2. **Range-Bounded Slot:** `slot < k_slots_per_epoch`.
3. **Deterministic Nullifier:** `nullifier` matches the exact `BLAKE3("oa.zk.rln.v1.nullifier" || sk_commit || room_id || be64(epoch) || be32(slot))` formula.
4. **Slashing Share Consistency:** Public Shamir share $y = \text{sk\_field} + \text{slope\_field} \cdot x \pmod{p}$ (over Goldilocks $p = 2^{64} - 2^{32} + 1$, chunked across four 64-bit limbs for 256-bit `sk`) binds `signal_x` to the exact event `payload_digest32`.

### 9.3 Double-Signal Refusal, Cryptographic Slashing & Zero-`.wasm` Client Parity

- **Honest Usage ($\le k_{\text{slots}}$ per epoch):** Each `(epoch, slot)` is used at most once, revealing one linear point $(x, y)$ that information-theoretically hides `sk`.
- **Spam / Replay (`PQ_ZK_DENY_NULLIFIER_REPLAY`):** Submitting two distinct messages with the same `(room_id, epoch, slot)` produces the **exact same `nullifier`** (immediately refused by `relay_oblivious.coax`) AND reveals two points $(x_1, y_1), (x_2, y_2)$ with $x_1 \neq x_2$, allowing any observer to algebraically recover `sk` and `sk_commit` to permanently slash/revoke the spamming credential from root `R` (or revoke `NIP-XP` standing) — without ever deanonymizing honest members.
- **Verification Budget & Zero-`.wasm` Target:** Native `#authority` Coax (`runtime/crypto/pq_zk_membership.coax`) verifies a `PQ-RLN` proof in **`< 10 ms`** with **`0` surviving mutants** under `coax mutate`. An isomorphic pure-TypeScript prover/verifier in `packages/shared/` supports Desktop, Web, iOS (`WKWebView`, zero `.wasm` per `AGENTS.md`), and Android with bit-exact differential KAT parity.

---

## 10. Wire Registry & Cross-Repository Implementation Roadmap

All new wire shapes introduced by `RFC-003` MUST be registered in `protocols/proto/registry.json` (`./vendor/coax/coax/web/tool.sh wire-check` clean) as each phase lands:
- `openagents.multikem.v1` · `openagents.oa3e.0301.v1` · `openagents.pq_mls.0f003.v1`
- `openagents.pq_sphinx.cell.v1` · `openagents.oaci.paced.v1` · `openagents.oaci.sig.pq.v1`
- `openagents.oblivious.envelope.v1` · `openagents.oblivious.checkpoint.v1` · `openagents.zk.rln.v1`

### 10.1 Cross-Repo Issue Map & Dependency Order

| Phase | Repository & Issue | Scope & Deliverables | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- |
| **Spec** | [`OpenAgentsInc/openagents#14617`](https://github.com/OpenAgentsInc/openagents/issues/14617) | Master roadmap & normative **`RFC-003`** specification (`docs/encryption/RFC-003-sovereign-meeting-spaces.md`). | — | **Spec Authored (In Progress)** |
| **P1-A** | [`OpenAgentsInc/coax#14`](https://github.com/OpenAgentsInc/coax/issues/14) | `#authority` `coax/lib/crypto/frodokem.coax` (`FrodoKEM-976/1344-SHAKE`, constant-time, zero heap, official KATs, 0 surviving mutants). | — | Planned |
| **P1-B** | [`OpenAgentsInc/coax#15`](https://github.com/OpenAgentsInc/coax/issues/15) | `#authority` `coax/lib/crypto/{hqc,mceliece,multi_kem}.coax` (code-based KEMs + `oa.multikem.v1` combiner, 0 surviving mutants). | — | Planned |
| **P1-C** | [`OpenAgentsInc/coax#16`](https://github.com/OpenAgentsInc/coax/issues/16) | `#authority` `coax/lib/p2p/{handshake_pqc,handshake_pqc_kem,pq_sphinx}.coax` (KEX `V3`/`V4`, `KexPolicy` family ban, 1024/2048 B `PQ-Sphinx` cells, SURBs, Poisson cover pacing). | `coax#14`, `#15` | Planned |
| **P2-A** | [`OpenAgentsInc/psionic#1214`](https://github.com/OpenAgentsInc/psionic/issues/1214) | `OACI v1` `0x0202`/`0x0301` KEM + `SLH-DSA`/`SHRINCS`/`P-256+ML-DSA-87` `blind_usage` receipts + `NIP-POL` family floor (`oaci.coax`, `oaci-kem.coax`, `oaci-sign.coax`). | `coax#14`, `#15` | Planned |
| **P2-B** | [`OpenAgentsInc/psionic#1215`](https://github.com/OpenAgentsInc/psionic/issues/1215) | Metadata-blind `OACI v1` routing over `PQ-Sphinx` blinded paths + SURB streaming + `OACI_FLAG_PACED_STREAM` authenticated decoy cells (`link-p2p.coax`, `oaci.coax`). | `coax#16`, `psionic#1214` | Planned |
| **P3-A** | [`OpenAgentsInc/openagents#14614`](https://github.com/OpenAgentsInc/openagents/issues/14614) | `OA3E` `0x0301`, `PQ-MLS` `0xF003`, `SLH-DSA`/`SHRINCS` room roots, OOB PSK epoch injection, `#authority` `banned_family_mask` kill switch in `pq_mls_admit_commit` & `sync-egress-gate.coax`, TS parity. | `coax#14`, `#15` | Planned |
| **P3-B** | [`OpenAgentsInc/openagents#14615`](https://github.com/OpenAgentsInc/openagents/issues/14615) | Normative **`NIP-OBLIVIOUS`** spec + `#authority` `protocols/nostr/relay/relay_oblivious.coax` (opaque epoch mailboxes, 4/16/64 KiB buckets, blinded-path delivery). | `coax#16`, `openagents#14614` | **Spec Authored (Impl Planned)** |
| **P3-C** | [`OpenAgentsInc/openagents#14616`](https://github.com/OpenAgentsInc/openagents/issues/14616) | Hash-only `PQ-RLN` prover/verifier (`runtime/crypto/pq_zk_membership.coax` + zero-`.wasm` TS) wired into `relay_oblivious.coax` & `NIP-XP` Sybil roots. | `openagents#14615` | Planned |

### 10.2 Master End-to-End Acceptance Criterion (`#14617`)

`RFC-003` is declared **shipped** only when a live end-to-end "sovereign room" verification passes: **two human clients + one private `OACI v1` Psionic AI agent** communicate via `PQ-MLS` `0xF003` + OOB PSK over `NIP-OBLIVIOUS` (`kind: 3206`/`24300`) and `PQ-Sphinx` blinded paths with anonymous `PQ-RLN` hash-based ZK admission, and **survive a live one-epoch `STRUCTURED_LATTICE (0x02)` family ban with zero downtime, zero downgrade, and zero plaintext metadata leakage at the relay**.

---

## 11. Adversarial Review Checklist (Attack Surface for Human & AI Security Auditors)

We invite external cryptographers, systems engineers, and AI security review agents to try to **break** these concrete claims and open GitHub Issues tagged `[RFC-003]` (or GitHub Private Security Advisories for live code vulnerabilities):

1. **Multi-KEM Combiner Split-World & Malleability (§3):** Attempt to construct a ciphertext-malleability, key-substitution, or cross-suite collision against `oa.multikem.v1` when one constituent KEM is completely compromised (e.g., an adversary holding a quantum break of `X25519` AND `ML-KEM-1024`) while `FrodoKEM-1344`, `HQC-256`, or `psk_opt` remains secure.
2. **One-Epoch Kill-Switch Downgrade & Split-Brain (§5.4):** Attempt to trick an offline or desynced room member into accepting a `0xF001`/`0xF002` commit or a rolled-back `banned_family_mask` after epoch $E+1$ has banned `STRUCTURED_LATTICE (0x02)`.
3. **OOB PSK Leakage & Confirmation Oracle (§5.3):** Audit `pq_mls_derive_epoch_secrets` and the 6-word SAS confirmation digest for offline brute-force oracles against low-entropy spoken PSKs, and verify whether mandatory Argon2id stretching is needed when `raw_oob_psk` originates from human-entered passphrases rather than 256-bit QR/NFC entropy.
4. **End-to-End Traffic Correlation Over `PQ-Sphinx` + `OACI_FLAG_PACED_STREAM` (§6.3, §7.2):** Evaluate whether global passive observers can correlate total session duration, cell-size class (`1024 B` vs `2048 B`), or start/stop bursts across `OACI v1` turns despite Poisson cover pacing and decoy cells.
5. **Oblivious Relay Linkability Across Epochs (§8):** Attempt to link `mailbox_tag(epoch)` to `mailbox_tag(epoch + 1)` via concurrent client reconnection timing, `kind: 30206` root-update timing, or subscription prefix overlap during `OBLIVIOUS-PULL`.
6. **PQ-RLN Soundness, Double-Signal Recovery & Side Channels (§9):** Audit the Goldilocks limb splitting of 256-bit `sk` in Shamir slashing shares for partial-secret leakage across valid single-use proofs, verify FRI/STARK soundness parameters ($\ge 128$-bit conjectured PQ soundness), and check constant-time witness handling in `pq_zk_membership.coax`.
