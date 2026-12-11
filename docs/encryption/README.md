# OpenAgents Encryption Architecture, Post-Quantum Strategy & Multi-Device Sync Spec

> [!NOTE]
> **Live Implementation & Public RFCs:** For an up-to-date map of what is live in production today and clickable links to every cryptographic, KMS, Convex, and UI module, see **[05 · Current Encryption Implementation & Source Reference](./05-implementation-reference.md)**. For data-at-rest, KMS, and multi-device E2EE architecture, see **[RFC-001 · Securing OpenAgents](./RFC-001-openagents-encryption-and-pqc.md)**. For 4-tier device-agnostic Confidential Inference (`OACI v1` across Coax, Psionic, and OpenAgents OS), see **[RFC-002 · Confidential Inference](./RFC-002-confidential-inference.md)**. For post-lattice orthogonal PQC, blinded routing, oblivious relays, and hash-based ZK sovereign meeting spaces (`OASM v1`), see **[RFC-003 · Sovereign Meeting Spaces](./RFC-003-sovereign-meeting-spaces.md)**.

This directory defines OpenAgents' target encryption architecture across all platforms (**Desktop, Web, iOS, Android, CLI, Daemon, and Pro Cloud / Convex**), unifying:

1. **Four Cryptographic Assurance Levels (`L0` → `L3`)** — progressive defense-in-depth from hardened baseline and hybrid post-quantum transport/identity up to application-layer at-rest encryption, zero-knowledge multi-device E2EE, and hardware-attested Confidential Compute.
2. **Cloud KMS Envelope Encryption & Enterprise BYOK/CMEK** — eliminating long-lived raw master secrets in application environments while powering automatic rotation, auditability, and instant Enterprise cryptographic kill-switches.
3. **Two-Layer Encryption at Rest + Multi-Device Sync (Including Offline & Desynced Devices)** — transparent local disk encryption on every device paired with a hybrid post-quantum (`X25519 + ML-KEM-768/1024`) multi-device key hierarchy that handles offline edits, key-epoch rotations, and device revocation silently in the background.
4. **Zero-Friction UX Principles** — security that operates invisibly day-to-day (OS hardware keychains, Passkey PRF one-tap onboarding, background outbox re-sealing) while being transparent about the boundary between zero-knowledge local/personal sync and server-processed Pro Cloud features.

---

## Core Design Principles

- **Invisible by default:** Users never manage raw keys, resolve encryption conflicts on desynced devices, or type 24-word phrases during normal operation.
- **Two-Layer Separation:**
  - **Layer 1 (Local Device At-Rest):** Hardware-backed OS key custody (macOS Keychain / Secure Enclave, Windows DPAPI / TPM, Linux Secret Service, iOS Secure Enclave, Android StrongBox / Keystore, Web Passkey PRF) encrypts local SQLite databases, transcripts, memory, and IndexedDB caches **100% offline** on both the `\$0.00` Local track and Pro track.
  - **Layer 2 (Cloud & Cross-Device):**
    - **Tier A — Zero-Knowledge Post-Quantum E2EE (`e2ee_pq`):** Hybrid `X25519 + ML-KEM-768` key wrapping + streaming key-committing AEAD (`openagents.e2ee.v3` / `OA3E`) for personal synced chats, transcripts, notes, memory, and vaults.
    - **Tier B — Cloud KMS Envelope Encryption (`pro_cloud_cmek`):** GCP Cloud KMS DEK/KEK envelope encryption (plus optional Enterprise BYOK/CMEK) for server-processed Pro features (Cloud Sandboxes, Managed Agents, Team Docs OT, Slack Agent, Hybrid Server RAG).
    - **Tier C — Attested Confidential Compute (`pro_tee`):** Future hardware-attested Intel TDX / AMD SEV-SNP / NVIDIA CC enclaves with PQ-bound attestation quotes so even Pro cloud compute becomes zero-operator-visibility.
- **Honest UI & `#authority` Policy Enforcement:** Every workspace/thread discloses its exact protection tier (`End-to-End Post-Quantum Encrypted` vs. `Cloud-Processed (KMS Encrypted at Rest)`), enforced by `#authority` Coax egress gates (`runtime/convex-sync/sync-egress-gate.coax`) — never hiding server visibility behind misleading labels.
- **Crypto-Agile & Post-Quantum Ready:** Reuses OpenAgents' `#authority` Coax cryptographic library (`vendor/coax/coax/lib/crypto/{ml_kem,ml_dsa,slh_dsa,x25519,xchacha20_poly1305,aes_gcm,hkdf,blake3}.coax`) with versioned algorithm IDs so upgrading from NIST Level 3 (`ML-KEM-768` / `ML-DSA-65`) to CNSA 2.0 Level 5 (`ML-KEM-1024` / `ML-DSA-87` / `SLH-DSA-256s`) is a suite-ID switch.

---

## Document Map

| Document | Scope |
| :--- | :--- |
| [RFC-001-openagents-encryption-and-pqc.md](./RFC-001-openagents-encryption-and-pqc.md) | **Public Request for Comment (Data at Rest, Transit & Multi-Device Sync):** Mission, plain-English primer for newcomers, full codebase map for human & AI security agent review, 7 locked architectural decisions & adversarial stress-test targets, honest milestone table, and disclosure process. |
| [RFC-002-confidential-inference.md](./RFC-002-confidential-inference.md) | **Normative Specification for Confidential Inference (`OACI v1`):** Decisive end-to-end design for 4-tier device-agnostic private inference (`open` → `hardened-os` → `measured-bare-metal` → `tee`/`tee-gpu`/`tee-cloud`) across Coax, Psionic, and OpenAgents OS — locking down `OA3E` + `HW-PSK` (`0x0004`), `openagents.att.v2` Merkle weight/LoRA binding, 14-step blind admission, bucket padding, GPU slot zeroing, `PSQ4ENC3` on-GPU AEAD, sealed collectives, blind canary compute verification, and zero-`.wasm` client verification. |
| [RFC-003-sovereign-meeting-spaces.md](./RFC-003-sovereign-meeting-spaces.md) | **Normative Specification for Post-Lattice Sovereign Meeting Spaces (`OASM v1`):** Extends `RFC-001` and `RFC-002` beyond structured-lattice monocultures and metadata leaks — locking down the 5-family crypto bitmask, `oa.multikem.v1` combiner, `OA3E` `0x0301` & `PQ-MLS` `0xF003` with `SLH-DSA`/`SHRINCS` roots + OOB PSK + `#authority` one-epoch math-family kill switch, `OACI v1` PQ/hash receipts & paced decoy streams, narrow-waist `PQ-Sphinx` cells + SURBs, `NIP-OBLIVIOUS` epoch-rotated mailboxes, and hash-only `PQ-RLN` ZK membership. |
| [01-assurance-levels-and-pqc-architecture.md](./01-assurance-levels-and-pqc-architecture.md) | The 4 Cryptographic Assurance Levels (`L0`–`L3`), hybrid PQ standards for TLS/tunnels/updates/identity/JWTs, the `openagents.e2ee.v3` (`OA3E`) streaming key-committing multi-recipient wire format, and password KDF standards (`Argon2id` / `scrypt`). |
| [02-cloud-kms-and-cmek-spec.md](./02-cloud-kms-and-cmek-spec.md) | GCP Cloud KMS Envelope Encryption (`VaultCryptoV2`), DEK/KEK hierarchy, 5-minute zeroized RAM cache, 90-day auto-rotation, Enterprise BYOK/CMEK (`cmkKeyId`) cryptographic kill-switch, HSM-backed PQ release signing, and Confect schema additions. |
| [03-at-rest-encryption-and-synced-devices.md](./03-at-rest-encryption-and-synced-devices.md) | Platform-by-platform Layer 1 local at-rest storage design (Desktop SQLite encryption VFS / AEAD, iOS, Android, Web, CLI/Daemon), Layer 2 hybrid PQ multi-device key hierarchy, Passkey PRF / SAS device onboarding, all 5 offline/desynced device protocols, and Local vs. Pro compatibility matrix. |
| [04-implementation-plan.md](./04-implementation-plan.md) | Phased engineering rollout plan (Waves E0–E5), target files & `#authority` Coax modules, Confect schema migrations, cost/latency budgets, and mandatory E2E verification drills. |
| [05-implementation-reference.md](./05-implementation-reference.md) | **Current Implementation & Source Reference:** Live production status matrix, end-to-end architecture diagram, wire/envelope prefix reference (`oa_loc1:`, `oa_wloc1:`, `oa_v2:`, `OA3E`), clickable links to every source & test file, and local verification commands. |
| [06-zero-data-retention-zdr.md](./06-zero-data-retention-zdr.md) | **Zero Data Retention (ZDR) Guide:** Plain-English & code-grounded specification of `--zdr` / `--confidential` across Psionic (`ps_zero_slot_kv_and_act`, `psionic_secure_zero`, disk/trace refusal), Coax E2EE tunnels, threat-model boundaries vs. E2EE and Hardware TEEs, measured caching/TTFT tradeoffs, OS hardening (`swapoff`, `LimitCORE=0`), and live audit checklist. |
