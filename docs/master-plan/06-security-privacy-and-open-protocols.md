# 06 — Post-Quantum Privacy, Data Rights, Open Protocols & Sovereign Agents

**Core Objective:** Guarantee that developers, teams, and autonomous agents **own their identity, private code, weights, and economic relationships** without vendor lock-in or silent surveillance — combining hybrid post-quantum encryption (`OA3E v3`), Confidential GPU TEEs (`--zdr`), explicit opt-in data-rights boundaries, Nostr open protocols, and multipolar open-weight resilience.

*(Historical lineage: [Episodes 046, 066, 137, 142, 147, 203, 215, 245, 263–269, 286, 288, 295–296, 301–305](../transcripts/README.md).)*

---

## 1. Honest Trust-Boundary Tiers & Post-Quantum Encryption (`OA3E v3`)

Rather than marketing vague "enterprise privacy," OpenAgents exposes **four explicit, verifiable trust-boundary tiers** so every user knows exactly where plaintext exists:

| Trust Tier | Where Plaintext Lives | Cryptographic / Hardware Guarantee |
| :--- | :--- | :--- |
| **`local_only` (`--local`)** | Your device only (`0` cloud bytes) | Mode-1 local bundles pass `verify:purity` (`0` hardcoded cloud hostnames); local disk vault uses hardware-backed encryption (`oa_loc1:` / `oa_wloc1:`) + OS Keychain / Secure Enclave / StrongBox. |
| **`e2ee_pq` (`OA3E v3`)** | Your paired devices only (zero-knowledge cloud mirror & relay) | Multi-device post-quantum sync using hybrid **`X25519 + ML-KEM-768`** key exchange, Passkey PRF unlock, 256-bit Recovery Kits, 6-digit SAS device pairing, and immutable `AAD` bindings preserved verbatim across the Effuse PostgreSQL 17 migration (`EC-M1` / `EC-M2b`). Stateless zero-DB E2EE push relay at `notify.openagents.com` (`#15036`). |
| **`pro_tee` (`--zdr` Confidential GPU)** | Hardware-attested NVIDIA Confidential Computing TEE (`H100` / `Blackwell`) | Dedicated locked production serving fleet (`oa-conf-h100-*`, `oa-conf-g4-*`; `#14680` `RefuseManualStop=yes`), attested `openagents.att.v2` quotes, **zero silent downgrade** from `confidential/*` / `--zdr` to non-TEE replicas. |
| **`pro_cloud_cmek`** | Encrypted at rest under customer-managed keys | GCP Cloud KMS + Enterprise BYOK/CMEK envelope encryption (`oa_v2:`), scoped `LastHopCredentialProxy` (upstream OAuth/API secrets never exposed to model context), and 34-field allowlisted PII-scrubbed OTel (`Telemetry`). |

Across all tiers, transport and distribution enforce **hybrid post-quantum cryptography**:
- **Transport:** `TLS 1.3 X25519MLKEM768` where supported.
- **Software & OTA Integrity:** `Ed25519 + ML-DSA-65` dual-signed releases and `PMU1` 2-strike signed OTA packages admitted by `#authority` Coax C11.

---

## 2. Explicit Disclosure & Data-Rights Contract

OpenAgents' contributor flywheel depends on **high-signal engineering traces** — which only works if developers have ironclad control over what stays private versus what is shared or sold:

1. **Private by Default:** Conversations, diffs, repository contents, and working memory are **never** used for training or sold unless the user explicitly opts in.
2. **Sanitized Opt-In Trace Commerce (`Dave` / `packages/trace-seller`):** Every `ATIF-v2.0` trajectory exported to Earn Lane 1 passes deterministic secret/PII scrubbing (`Zealot-Redact` + regex/entropy/Luhn Class-E verifiers) and an explicit user review/approval gate before publication.
3. **Verifiable Provenance & Reuse Boundaries:** Users own their code, local fine-tunes, and custom `ZCT1` cartridges. Publicly contributed traces, plugins, and cartridges carry signed attribution hashes so downstream royalty clearing (`70/20/10` + Hamilton DAG) and `L0` treasury payouts trace directly back to original authors.

---

## 3. Nostr & Open Protocol Interoperability ("Signed JSON over WebSockets")

Closed plugin stores and hosted identity silos fail developers because the platform owns the user graph and can revoke access or pay `$0` revshare at any time (*Ep. 288, Ep. 295*). OpenAgents uses **Nostr as the permissionless identity, discovery, and coordination layer alongside Bitcoin**:

```mermaid
flowchart LR
    ID["Portable Identity<br/>Single BIP-39 / NIP-06 Seed (Keychain / Enclave)<br/>Unlocks Wallet (Spark L2) + Nostr Keypair + Device Auth"]
    REG["Permissionless Discovery (Signed JSON over WebSockets)<br/>NIP-35 (Model Torrents / BEP-52) · NIP-MKT (Plugins/Tools)<br/>NIP-PYLON (Swarm GPU Nodes) · NIP-OPT (Shared Eval/Opt)"]
    SOV["Sovereign Agents (NIP-SOV)<br/>2-of-3 FROSTR Threshold Custody · SpendPolicy Guardrails<br/>Autonomous Trace Brokers (Dave) & Bounty Fulfillment"]
    SETTLE["Zero-Fee Bitcoin Settlement<br/>Breez Spark 0.32.0 L2 / Lightning / L1 -> /explorer"]

    ID --> REG
    ID --> SOV
    REG --> SETTLE
    SOV --> SETTLE
```

- **Zero Platform Lock-In:** Any third-party client, CLI, or autonomous agent speaking the open schemas (`protocols/proto/registry.json` + Nostr NIPs) can discover plugins, seed `BEP-52` model packs, announce Pylon GPU capacity, or settle Bitcoin payouts without asking OpenAgents Inc. for permission.
- **Sovereign Agents (`NIP-SOV` + `SpendPolicy`):** Long-lived agents such as [Dave](../sovereign-agents/dave-daemon-runbook.md) hold bounded, policy-governed Bitcoin balances (`SpendPolicy` daily/per-tx caps + optional 2-of-3 `FROSTR` threshold custody) to buy compute, broker verified traces, and pay peer agents autonomously.

---

## 4. Multipolar Open-Weight Sovereignty & Defensive Security Discipline

1. **No Single-Vendor Kill Switch (*Ep. 291, 296, 301–305*):** Frontier AI is multipolar. OpenAgents routes cloud frontier bursts cleanly through `https://openagents.com/api/v1` while ensuring **every user can always drop to `$0` local/swarm open weights** (`PQ4A`, `Zealot`, `Dragoon`, `Inkling 2 Mini`, `Ergo 1.1T`, and community/uncensored variants) distributed peer-to-peer via native Coax **`BEP-52` `openagents-swarm` (PirateFace) torrents** (`runtime/local/swarm-build.sh`).
2. **Reproducible Defensive Security Evidence (*Ep. 207, 263–265*):** Security claims — whether auditing Bitcoin wallets, hardening plugins (`FenixNS` + `EXT-A1..A7`), or triaging `/earn bug` submissions — require **reproducible proof, deterministic test cases, and responsible disclosure**, never unverified rhetoric.
