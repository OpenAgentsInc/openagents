# RFC-002 · OpenAgents Confidential Inference (`OACI v1`): 4-Tier Device-Agnostic Private Execution Across Coax, Psionic & OpenAgents OS

- **Status:** Normative Draft — Decisive Specification Ready for Adversarial Security Review (Human & AI Agents Welcome)
- **Date:** 2026-12-08
- **Supersedes / Completes:** [`RFC-001`](./RFC-001-openagents-encryption-and-pqc.md) `L3` (`pro_tee`) confidential-compute layer & browser/mobile attestation verification
- **Repositories:** `OpenAgentsInc/openagents` · `OpenAgentsInc/psionic` · `OpenAgentsInc/coax` · `OpenAgentsInc/openagents-os`
- **Companion Specs:**
  - [`RFC-001 · Securing OpenAgents`](./RFC-001-openagents-encryption-and-pqc.md) · [`01 · Assurance Levels & PQC`](./01-assurance-levels-and-pqc-architecture.md) · [`05 · Current Implementation Reference`](./05-implementation-reference.md)
  - [`Darkbloom Audit & Psionic+Coax Confidential Inference Research`](../research/2026-12-08-darkbloom-audit-psionic-coax-confidential-inference.md) · [`Mesh-LLM Spec & Psionic/XP/Bitcoin Integration`](../research/2026-12-08-mesh-llm-spec-psionic-xp-bitcoin-integration.md)
  - [`Earn Mode & Multi-Class NIP-XP Roadmap`](../xp/02-earn-mode-multi-class-xp-and-confidential-inference-roadmap.md) · [`Breez Spark Coax+Effect Architecture`](../architecture/2026-12-08-breez-spark-coax-effect-architecture.md)
  - [`NIP-ATT`](../../protocols/nostr/nips/openagents/NIP-ATT.md) · [`NIP-POL`](../../protocols/nostr/nips/openagents/NIP-POL.md) · [`NIP-PYLON`](../../protocols/nostr/nips/openagents/NIP-PYLON.md) · [`CLOUD_GPU_TUNNEL_SPEC.md`](../agent-q/CLOUD_GPU_TUNNEL_SPEC.md)

---

## 1. Purpose, Scope & Design Philosophy

[`RFC-001`](./RFC-001-openagents-encryption-and-pqc.md) secured **data at rest, data in transit, and multi-device sync** (`oa_loc1:`, `oa_wloc1:`, `oa_v2:`, `OA3E`). **RFC-002 specifies how OpenAgents secures data in use during AI inference (`OACI v1`)** — allowing any client (Desktop, Web, iOS, Android, CLI) to stream prompts and completions over untrusted relays to remote or peer-owned compute providers (**Apple Metal 4, NVIDIA CUDA / CC, AMD ROCm/Vulkan, Google Cloud TPU, and CPU**) with cryptographically verified privacy, weight integrity, memory hygiene, and compute honesty.

**RFC-002 specifies every foundational engineering decision upfront** — wire format, KEM/PSK combiner, 4-tier evidence-graded trust ladder, attestation binding formula, provider admission state machine, host/GPU memory zeroization, encrypted L3 cache format, sealed multi-node collectives, compute-integrity receipts, and zero-`.wasm` client verification — so external cryptographers and AI security review agents can directly stress-test and attack concrete specifications (§12).

### 1.1 Non-Negotiable Principles

1. **Zero Plaintext Intermediaries (Blind by Construction):** Relays (`OpenTunnel` stateless relay `#14415` or Nostr `NIP-PYLON`) route strictly on authenticated plaintext metadata (`RoutingAAD`). No coordinator or relay ever holds a key capable of opening prompts, media, tool definitions, or completions.
2. **Evidence-Graded Honesty (Never Lie About Hardware Physics):** Software alone cannot defeat a root attacker on an unmeasured mutable OS, nor can a compiler defeat physical DDR5/PCIe bus interposers on socketed consumer PCs without Confidential Computing silicon. Every endpoint is graded into **one of four normative tiers** computed exclusively by the **client** from cryptographic evidence before a single prompt byte is sealed.
3. **Single-Language, Single-Binary TCB:** Transport framing, `OA3E` PQ-hybrid cryptography, JCS canonicalization, `NIP-ATT` quote verification, tokenizer, continuous-batching scheduler, L3 cache encryption, and GPU compute/zeroing kernels are compiled from `#authority` **Coax** (`0` surviving mutants) into a single native **Psionic** binary (or bare-metal **`OpenAgents OS`** image) — eliminating Python/Swift/C++/Go/libsodium FFI leaks and cross-language serialization drift.
4. **Two-Track & Honest Pricing Alignment:** One protocol (`OACI v1`) spans cheap software-only Pylons (`Tier 1`) up through hardened daily-driver Macs/Linux (`Tier 2`), hardware-measured zero-Linux bare-metal appliances (`Tier 3`), and hardware-encrypted Confidential Silicon (`Tier 4`). Clients set `min_tier` via `NIP-POL` and never silently downgrade.

---

## 2. Normative 4-Tier Evidence-Graded Trust Ladder

Clients MUST compute an endpoint's `AtLevel` exclusively by verifying cryptographic evidence in the endpoint's `NIP-ATT` (`kind: 30203`) record or Phase-1 `OpenTunnel` handshake against admitted releases (`3202` / `30202` / `3203`). Provider self-claims are ignored.

| Tier | Normative `AtLevel` | Target Platforms & Runtime | Mandatory Cryptographic Evidence | What Is Defeated | Honest Residual Threat Boundary |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Tier 1** | `open` | Any OS + `psionic-*-serve --confidential --zdr` (CPU, Metal, CUDA, ROCm, TPU) | Ephemeral `OA3E` hybrid KEM key bound to session (`X25519 + ML-KEM-768`); optional `OA3E` sender sig | Network eavesdroppers, HNDL quantum adversaries, relay/coordinator operators, post-hoc disk forensics, cross-tenant GPU residue | **Host root / OS admin can inspect live RAM & VRAM.** Cheapest / largest Pylon supply (public code, evals, trusted self-hosted boxes). |
| **Tier 2** | `hardened-os` | **macOS 27+ Apple Silicon** (`App Attest v3` + SIP + Hardened Runtime + `PT_DENY_ATTACH`) **OR** **`openagents-os-linux` Profile B** (`lockdown=confidentiality` + signed UKI + locked `loader.conf` + `oa-lsm.coax` BPF-LSM `ptrace`/`/proc/mem` denial + TPM 2.0 `oa-signer`) **OR** **Windows 11 VBS/HVCI + Pluton** | Hardware-rooted quote (Apple App Attest v3 cert chain, or TPM 2.0 EK chain + PCR quote + TCG event log) proving exact signed binary/UKI hash + lockdown posture, binding `OA3E` key + mandatory `HW-PSK` key (`0x0004`) | Everything in Tier 1 **plus** malicious root operator attempting debuggers, memory reads, library injection, or unsigned kernel modules without rebooting (reboot kills volatile RAM and changes PCRs) | Host OS kernel exploits; physical DDR5/PCIe bus probing on socketed-DIMM PCs (soldered-RAM Apple Silicon & unified SoCs match Apple PCC physical posture). Enables *"Both, me first"* daily-driver serving. |
| **Tier 3** | `measured-bare-metal` | **`openagents-os-bare` Profile A (`BOOTX64.EFI`)** on UEFI Secure Boot + TPM 2.0 hardware (NVIDIA `GA10x`/`AD10x`, future RDNA3/Blackwell, ARM64); optional **M7 seL4** key PD | UEFI Secure Boot + TPM 2.0 EK chain + `MakeCredential` + PCR `{0, 2, 4, 7, 9, 14}` quote + TCG event log matching a public `NIP-ATT` (`3202`/`3203`) release hash of `BOOTX64.EFI`, audited `.coaxgpu` SASS pack, and `COAX-MODEL-DATA` Merkle root; mandatory `HW-PSK` (`0x0004`) | Everything in Tier 2 **plus** eliminates the entire 30M-LOC Linux/Windows/macOS kernel, shell, SSH, syscalls, and runtime shader JIT (~1,000× smaller TCB than Debian-based appliances); Ring-0 `CR3` + `GMMU v2` unmaps key pages from GPU/NIC DMA | UEFI/SMM & GPU GSP firmware (`gsp_ga10x.bin`). On **soldered-RAM unified SoCs** (e.g., Strix Halo, DGX Spark), achieves near-Apple-PCC physical parity on non-Apple hardware; on **socketed-DIMM / discrete PCIe rigs**, physical bus interposers remain out of scope. |
| **Tier 4** | `tee` / `tee-gpu` / `tee-cloud` | `openagents-os` or `psionic-*-serve` inside **Intel TDX / AMD SEV-SNP** (`tee`), **+ NVIDIA Confidential Computing** H100/H200/B200/Blackwell (`tee-gpu`), **+ Cloud Datacenter Provenance** e.g. GCP Confidential Space (`tee-cloud`) | Real binary TDX DCAP v4 quote / SEV-SNP v2+ report verified against Intel/AMD roots **+** NVIDIA CC SPDM/RIM or NRAS attestation chain **+** cloud provenance (`tee-cloud`), binding `OA3E` (`0x0201` or CNSA 2.0 `0x0202`) + `HW-PSK` + release/model/LoRA hashes | Everything in Tier 3 **plus** hardware-encrypted CPU DRAM and encrypted PCIe bounce buffers / GPU memory isolation defending against malicious host OS, hypervisor, and physical bus interposers (`tee-cloud` adds datacenter physical security) | Silicon vendors (Intel/AMD/NVIDIA), cloud facility root (`tee-cloud`), and microarchitectural side channels. |

### 2.1 Fail-Closed Tier Routing Policy (`NIP-POL`)
- Every client request carries a local `min_tier` floor (e.g., `open` for public evals; `hardened-os` for personal chats; `measured-bare-metal` for proprietary repos; `tee-gpu` / `tee-cloud` for regulated/vault workloads).
- `#authority` admission (`q_split_admit_cloud_attestation` / `at_may_send`) MUST refuse (`REFUSE_TIER_MISMATCH`) if `verified_at_level < min_tier`, if any quote field or `report_data` binding is invalid, or if an endpoint claims a quote with `kind == none`. **Silent fallback to a lower tier is strictly forbidden.**
- **Uniform Split-Stage & `@private` Scope Enforcement:** Because intermediate hidden-state activations are invertible back to prompt tokens (`psionic/lib/peer/trust.coax`, Ch 194), **every stage `0..k`** of a multi-node split pipeline MUST independently satisfy `verified_at_level >= min_tier` AND (when `@private` / `x-mesh-scope: private` is active) belong to the entry node's non-transitive Ed25519 `EndpointId` allowlist before Stage 0 seals or forwards a single byte. A higher-tier entry stage MUST NEVER forward activations to a lower-tier or unlisted worker stage.
- **Origin-Signed Gossip & Cache-Affinity Metadata:** Relayed `NIP-PYLON` / `@coax/p2p` node capability records, `AtLevel` quote references, and salted cache-affinity advertisements MUST be signed by the origin's `endpoint_identity_pk` (only hop-local RTT observations remain unsigned), preventing untrusted relays from steering requests via forged tier claims or prefix-hit hints.

---

## 3. End-to-End Architecture Diagram (`OACI v1`)

```mermaid
flowchart TD
    subgraph Client["Client (Desktop / Web / iOS / Android / CLI)"]
        POL["NIP-POL Policy Gate (min_tier, allowed releases)"]
        VER["Local Attestation Verifier<br/>(@coax/att native OR zero-.wasm TS att-verifier.ts)"]
        SEAL["OA3E Sealer (Suite 0x0201 / 0x0202 + Flag 0x0004 HW-PSK)<br/>Seals prompt to endpoint OA3E pk + RoutingAAD"]
        POL --> VER --> SEAL
    end

    RELAY["Untrusted Transport<br/>Zero-DB OpenTunnel Relay (#14415) OR Nostr NIP-PYLON<br/>(Sees RoutingAAD + ciphertext only; zero plaintext keys)"]

    subgraph Provider["Single Static Coax + Psionic Endpoint (or OpenAgents OS Bare/Linux)"]
        ATT["Hardware Attestation Adapter<br/>App Attest v3 | TPM 2.0 PCR | TDX/SEV-SNP | NVIDIA CC"]
        ADM["14-Step Fail-Closed Blind Admission (#authority)<br/>Checks posture, replay, bounds, Merkle root BEFORE open"]
        DEC["OA3E Unsealer (#authority, secret-flow CT audited)<br/>Mixes live HW-PSK ECDH share (SE / TPM2 / TEE)"]
        ARENA["#lease Plaintext Request Arena (#effects: NO log, NO disk, NO net)<br/>Tokenizer -> Scheduler -> Detokenizer -> defer zeroize_volatile()"]
        GPU["Coax-Compiled Device Runtime (Metal 4 | CUDA .ptxb | Bare AD10x | TPU)<br/>1. BEP 52 Merkle-verified weights + Surgical --lora SHA-256<br/>2. On-GPU ChaCha20-Poly1305 AEAD for PSQ4ENC3 L3 & Sealed Collectives<br/>3. Mandatory GPU Epilogue: ps_zero_slot_kv_and_act() / 0xC7B5 DMA wipe"]
        RCPT["Hardware-Signed blind_usage / blind_refusal<br/>frames_sha256 + sealed_usage_sha256 + optional encrypted logit_commit"]
    end

    SEAL -->|"OaciRequest (RoutingAAD + OA3E ct)"| RELAY
    RELAY --> ADM
    ATT -->|"30203 / Phase-1 Quote (openagents.att.v2 binding)"| VER
    ADM --> DEC --> ARENA --> GPU --> RCPT
    RCPT -->|"Padded OA3E chunks + signed receipt"| RELAY
    RELAY --> Client
```

---

## 4. Cryptographic Specification: `OA3E` Inference Extension (`OACI v1`)

`OACI v1` builds directly on `RFC-001`'s binary `openagents.e2ee.v3` (`OA3E`) envelope (`runtime/crypto/pqc_envelope_v3.coax` & `packages/shared/src/e2ee-v3-browser.ts`) with **two strictly additive extensions**: hardware-bound PSK mode (`OA3E_FLAG_HW_PSK`) and inference chunk-padding / response-stream derivation.

### 4.1 Locked Suite & Algorithm Choices
- **Mandatory Default Suite (`Tier 1–3`):** `OA3E_SUITE_MLKEM768_XCP` (`0x0201`) = `X25519 + ML-KEM-768` (IETF X-Wing hybrid KEM) + `BLAKE3-Keyed` 32-byte key commitment + `XChaCha20-Poly1305`.
- **CNSA 2.0 High-Assurance Suite (`Tier 4` mandatory-supported):** `OA3E_SUITE_MLKEM1024_XCP` (`0x0202`) = `X25519 + ML-KEM-1024` + `BLAKE3-Keyed` + `XChaCha20-Poly1305`.
- **Rationale for locking `XChaCha20-Poly1305` + `BLAKE3-Keyed`:**
  1. Bit-exact, constant-time execution in pure Coax on every CPU, Apple Metal, NVIDIA CUDA, bare-metal UEFI, and zero-`.wasm` browser/iOS target without requiring AES-NI or hardware GHASH.
  2. 192-bit nonces eliminate nonce-exhaustion hazards across high-concurrency continuous batching (`B > 1`, `psionic#1195`).
  3. Explicit 32-byte `BLAKE3-Keyed` commitment blocks multi-key / invisible-salamander attacks across streaming chunks.

### 4.2 Hardware-Bound PSK Mode (`OA3E_FLAG_HW_PSK = 0x0004`)
When `flags & 0x0004 != 0` (**mandatory on Tiers 2, 3, and 4**; optional on Tier 1):
1. The endpoint advertises an attested hardware-resident P-256 public key `hw_psk_pk` (65-byte uncompressed SEC1 point residing exclusively inside Apple Secure Enclave, TPM 2.0 with PCR policy, or TEE sealing module — **never exportable to RAM**).
2. The client generates an ephemeral P-256 keypair `(eph_p256_sk, eph_p256_pk)` (rejecting identity/invalid points), appends `eph_p256_pk` (65 bytes) immediately after the `OA3E` recipient capsule, and computes `z_hw = ECDH-P256(eph_p256_sk, hw_psk_pk)` (32 bytes, raw x-coordinate).
3. The session master secret combines all three independent secrets with full transcript binding:
   $$\text{transcript\_hash} = \text{SHA3-256}\big(\texttt{"openagents.oaci.th.v1\textbackslash 0"} \parallel \text{oa3e\_hdr} \parallel \text{len64be(aad)} \parallel \text{aad} \parallel \text{rx\_oa3e\_pk} \parallel \text{hw\_psk\_pk} \parallel \text{eph\_x25519} \parallel \text{mlkem\_ct} \parallel \text{eph\_p256\_pk}\big)$$
   $$\text{ss}_{\text{master}} = \text{BLAKE3-Keyed}\big(\text{key} = \text{transcript\_hash},\; \text{msg} = \texttt{"openagents.oaci.comb.v1"} \parallel \text{pq\_ss} \parallel \text{x\_ss} \parallel \text{z\_hw}\big)$$
4. Subkeys are derived cleanly via `BLAKE3-DeriveKey`:
   - `K_req = BLAKE3-DeriveKey("openagents.oaci.req.v1", ss_master)` (32 B — decrypts request payload)
   - `K_resp = BLAKE3-DeriveKey("openagents.oaci.resp.v1", ss_master)` (32 B — seals response stream + `encrypted_usage`)
   - `K_commit = BLAKE3-DeriveKey("openagents.oaci.commit.v1", ss_master)` (32 B — key commitment tag)
   - `N_resp_prefix = BLAKE3-DeriveKey("openagents.oaci.resp-nonce.v1", ss_master)[0..16]` (16 B — fixed per-request nonce prefix)
5. **Security Guarantee:** A cold RAM dump of the provider process revealing the software `X25519 + ML-KEM` private key **cannot decrypt captured ciphertext** without live access to the Secure Enclave / TPM 2.0 (in the exact attested PCR state) / TEE hardware key.

### 4.3 Canonical Endpoint Attestation Binding (`openagents.att.v2`)
Every Tier 2–4 hardware quote commits its 32-byte `report_data` prefix (TDX/SEV-SNP `report_data[0..32]`, NVIDIA SPDM nonce, TPM 2.0 `extraData`, Apple App Attest `clientDataHash`, GCP Confidential Space `eat_nonce`) to the exact deterministic digest:

```text
binding_v2 = SHA-256(
    "openagents.att.v2\0"        ||  // 18 bytes domain separator
    endpoint_identity_pk         ||  // 32 bytes (BIP-340 / Ed25519 endpoint pubkey)
    SHA-256(oa3e_kem_pk)         ||  // 32 bytes (digest of X25519 || ML-KEM pubkey)
    u16_be(len(hw_psk_pk))       ||  // 2 bytes (65 for P-256 SEC1, 0 if absent on Tier 1)
    hw_psk_pk                    ||  // 0 or 65 bytes
    release_event_id             ||  // 32 bytes (NIP-ATT kind 3202 event id)
    model_merkle_root            ||  // 32 bytes (BEP 52 / BLAKE3 root of loaded weights)
    lora_sha256                      // 32 bytes (Surgical LoRA SHA-256, or 0x00^32 if none)
)
```

**Why this closes Darkbloom's `SEC-007` fail-open weight gap:** Changing a single byte of model weights OR hot-swapping an unapproved Behavioral Surgery LoRA (`#14548`) changes `model_merkle_root` or `lora_sha256`, which invalidates `binding_v2` and causes every client to refuse the endpoint before sealing a prompt.

---

## 5. Wire Protocol, 14-Step Fail-Closed Admission, Padding & Signed Receipts

### 5.1 Plaintext `RoutingAAD` (All Relays Can Observe)
Relays and Pylon routers inspect **only** the canonical JCS JSON `RoutingAAD` (which is simultaneously authenticated as `OA3E` AAD so any relay tampering fails decryption at the provider):

```json
{
  "v": "openagents.oaci.v1",
  "request_id": "<uuid-v7>",
  "session_id": "<64-hex>",
  "min_tier": "measured-bare-metal",
  "model_merkle_root": "<64-hex>",
  "lora_sha256": "<64-hex or null>",
  "max_tokens": 2048,
  "prompt_token_bound": 32768,
  "traits": { "tools": true, "vision": false, "reasoning": true },
  "cache_policy": "memory_only",
  "isolation": "standard",
  "pad_bucket_bytes": 256,
  "logit_audit_positions": [0, 31, 127],
  "zdr_required": true,
  "issued_at_ms": 1796750000000,
  "expires_at_ms": 1796750300000
}
```
*(No prompt text, no system prompt, no tool schemas, no caller `user` / `metadata` / `safety_identifier`, and no conversation content ever appears in `RoutingAAD`.)*

### 5.2 Mandatory 14-Step Provider Blind Admission State Machine (`#authority`)
The provider MUST execute checks 1–8 **before** touching any private key or decrypting a single byte:

| Step | Check Executed by Provider (`#authority` Coax) | Failure Action / Code |
| :---: | :--- | :--- |
| 1 | `v == "openagents.oaci.v1"` and strict JCS canonical `RoutingAAD` schema valid | Reject `bad_envelope` (400) |
| 2 | Local attested `AtLevel >= min_tier` and process hardening / posture checks intact | Reject `posture_insufficient` (503) |
| 3 | `issued_at_ms` within `±300 s` of monotonic-anchored clock AND `now < expires_at_ms` | Reject `stale_request` (400) |
| 4 | `request_id` not present in bounded 600 s anti-replay bloom/ring cache | Drop duplicate silently (preserve first reservation) |
| 5 | `model_merkle_root` and `lora_sha256` match currently verified loaded model + adapter bit-for-bit | Reject `model_mismatch` (409) |
| 6 | `max_tokens > 0`, `prompt_token_bound > 0`, and both fit local admission limits | Reject `bound_exceeded` (400) |
| 7 | `OA3E` suite allowed for local tier (`0x0201` or `0x0202`); `OA3E_FLAG_HW_PSK` set when `AtLevel >= hardened-os`; `eph_x25519` non-small-order & `eph_p256_pk` on curve | Reject `invalid_kem` (400) |
| 8 | Request AAD hash matches authenticated `OA3E` AAD bytes | Reject `aad_mismatch` (400) |
| 9 | Compute live hardware `z_hw` (SE / TPM2 / TEE) + `OA3E` decap & open directly into `#lease` Request Arena | Reject `seal_unopenable` (400) |
| 10 | Parse decrypted body strictly inside `#lease`; verify inner `_oaci_bind` echoes `request_id`, `model_merkle_root`, `lora_sha256`, `max_tokens`, and `cache_policy` | Signed `blind_refusal("content_unsupported")` (400) |
| 11 | Verify declared tools require `traits.tools == true` and media parts require `traits.vision == true` | Signed `blind_refusal("content_unsupported")` (400) |
| 12 | Tokenize inside `#lease`; verify `actual_prompt_tokens <= prompt_token_bound` | Signed `blind_refusal("content_unsupported")` (400) |
| 13 | Enforce `generation_cap = min(body.max_tokens, RoutingAAD.max_tokens)` and `isolation` policy (`single_tenant_batch` → `B = 1` or same-tenant slot group) | Signed `blind_refusal("content_unsupported")` (400) |
| 14 | On exit (completion, cancel, or error): execute `defer zeroize_volatile()` on `#lease` arena AND enqueue `ps_zero_slot_kv_and_act()` on GPU stream | Always executes (unreachable skip) |

> **Oracle-Suppression Rule (Steps 10–13):** Every post-decryption client-content rejection collapses to the single opaque hardware-signed refusal reason `content_unsupported` (400), never leaking token counts, disallowed fields, or parser positions to relays.

### 5.3 Streaming Response Frames, Padding & Signed `blind_usage` Receipt
- **Per-Chunk Nonce & AAD:** Chunk $k \in \{0, 1, \dots, n-1\}$ is sealed under `K_resp` with 24-byte nonce `N_resp_prefix(16) || be64(k)` and AAD `"OACI_RESP_V1" || request_id || be64(k) || u8(is_final)`.
- **Deterministic Traffic-Analysis Padding:**
  - Plaintext chunk format: `u32_be(real_len) || plaintext_bytes || zero_pad` padded to the next multiple of `pad_bucket_bytes` (**default `256 B`** for interactive SSE token batches; `1024 B` high-privacy mode; power-of-2 buckets starting at **`256 KiB`** for media/bulk outputs).
- **Terminal Sealed Usage (`k = n`, `is_final = 1`):** Seals `{ finish_reason, stop_string, prompt_tokens, completion_tokens, reasoning_tokens, cached_tokens, logit_commit_payload }` inside `encrypted_usage`.
- **Hardware-Signed Clear `blind_usage` Receipt (for Billing, `NIP-PYLON` Settlement & `NIP-XP`):**
  Signed by the endpoint's hardware-attested key (SE P-256 / TPM2 AK / TEE Ed25519+ML-DSA-65) over canonical length-prefixed domain `"openagents.oaci.usage.v1"`:
  ```json
  {
    "request_id": "<uuid-v7>",
    "routing_aad_sha256": "<64-hex>",
    "at_level": "measured-bare-metal",
    "model_merkle_root": "<64-hex>",
    "lora_sha256": "<64-hex or null>",
    "prompt_tokens": 1842,
    "completion_tokens": 312,
    "cached_tokens": 1024,
    "finish_reason": "stop",
    "chunk_count": 48,
    "frames_sha256": "<64-hex SHA-256 over all raw nonce||ct||tag frames in order>",
    "sealed_usage_sha256": "<64-hex>",
    "logit_commit_sha256": "<64-hex or null>",
    "issued_at_ms": 1796750009120
  }
  ```
  Relays and settlement ledgers verify `blind_usage` to settle buyer-funded USD credits (`earnInferenceReceipts`) and issue Pylon `NIP-XP` without ever observing prompt or completion text, while the client checks `frames_sha256` to prove zero dropped, spliced, or modified chunks.

---

## 6. Compiler-Enforced Host & GPU Memory Hygiene (Closing `TB-003` & `TB-007`)

Darkbloom's `threat-model.yaml` candidly admits two structural holes inherent to wrapping an opaque third-party C++/Metal engine in Swift: GPU buffers are never zeroed between requests (`TB-007`), and Swift/tokenizer/C++ host copies escape `memset_s` (`TB-003`). `OACI v1` closes both at the compiler & kernel level:

### 6.1 Host-Side `#lease` + `#effects` Quarantine (`Coax`)
1. **Static Escape Prevention (`coax/src/lease.cpp`):** Decrypted prompt bytes, token arrays, detokenized output chunks, and `K_req`/`K_resp` reside exclusively in a request-scoped `#lease` arena. Coax's borrow checker rejects any assignment storing a view into static/heap/cross-request structures at compile time.
2. **Compile-Time Information-Flow Firewall (`coax/src/effects.cpp`):** The inference request pipeline declares an explicit `#effects` mask excluding `fs_write`, `log`, `telemetry`, and arbitrary `net`. No log statement or debug dump can compile if it references leased prompt memory.
3. **Constant-Time Crypto Gate (`coax/lib/crypto/secret-flow.coax`):** All `OA3E` KEM, PSK, and AEAD routines pass Coax's static constant-time dataflow check (`SC_BRANCH`, `SC_INDEX`, `SC_SHIFT`, `SC_VARTIME` = 0 violations).
4. **OS Process Hardening (`psionic/platform/psionic-process-hardening.h`):** Applied as the first call in `main()` before opening sockets or loading weights:
   - macOS: `ptrace(PT_DENY_ATTACH, 0, 0, 0)` (fatal on error) + `RLIMIT_CORE=0` + `DYLD_*`/malloc env scrub + SIP/SecureBoot pre-check + Hardened Runtime without `get-task-allow`.
   - Linux (`openagents-os-linux`): `PR_SET_DUMPABLE=0` + `RLIMIT_CORE=0` + `LD_PRELOAD` scrub + `seccomp-bpf` + **`oa-lsm.coax` BPF-LSM hooks** (`lsm/ptrace_access_check` and `/proc/<pid>/mem` denial = `-EPERM`).
   - Windows: `PROCESS_MITIGATION_DYNAMIC_CODE_POLICY` + `SetProcessMitigationPolicy` + no debug privileges.

### 6.2 Mandatory GPU-Side Zeroization & Continuous-Batching Isolation (`Psionic`)
1. **Vectorized On-Device Epilogue Kernel (`ps_zero_slot_kv_and_act`):**
   - Compiled directly from single-source Coax to Apple Metal (`--metal`), NVIDIA CUDA (`.ptxb`), Vulkan/SPIR-V, and TPU HLO (and using direct **`0xC7B5` DMA Copy Engine fill** on `openagents-os-bare`).
   - Enqueued on the **same GPU command buffer / CUDA stream** as the final decode step on every request completion, error, or cancellation (`< 2 ms` inter-layer cancel fence).
   - Overwrites: (a) all paged KV blocks owned by the retiring slot (when `zdr_required == true` or `cache_policy == "memory_only"`), (b) all recurrent states (`gdn_ssm_buf`, `gdn_conv_buf`, `ple_conv_buf`, `mtp_h_nextn`), and (c) the slot's scratch activation and output logit slabs.
   - **Latency Budget:** Zeroing 128 MiB at 400–3,350 GB/s HBM/unified bandwidth completes in **`0.04–0.32 ms`** (`< 0.5 ms` p99 gate).
2. **Multi-Tenant `B > 1` Batching, Request-Tier & Shared-Serving Isolation (`psionic#1195`):**
   - `#authority` `serve-pages.coax` enforces strict page-table disjointness between slots and guarantees every retired page passes `ps_zero_slot_kv_and_act` before returning to the free list.
   - When a single loaded model serves multiple scopes simultaneously (owner `local` > `trusted` team mesh > `mesh` public Pylon via shared serving), the host MUST enforce owner-first KV reservation (`local_kv_reserve_percent`), tier-ordered eviction (lowest tier evicted first), and non-spoofable host-assigned `(membership_scope_id, request_tier, private_flag)` partitioning so cross-scope prompts never share KV pages or resident prefixes (peers may only lower, never raise, a forwarded tier).
   - Requests setting `isolation: "single_tenant_batch"` (default on `Tier 4` enterprise policies) restrict scheduling to `B = 1` or same-tenant-only micro-batches to eliminate cross-tenant MoE routing / KV-timing side channels.

---

## 7. `PSQ4ENC3` Encrypted L3 Prefix Cache & Device-Agnostic Sealed Collectives

### 7.1 `PSQ4ENC3` (Upgrading `psionic/lib/cache-security.coax` + `l3-cache.coax`)
When `zdr_required == false` AND `cache_policy != "memory_only"`, Psionic's Skip-DRAM L1↔L3 prefix cache (`#1196`) upgrades `PSQ4ENC2` to **`PSQ4ENC3`**:
- **Zero Token IDs on Disk:** Stores only `prefix_digest = BLAKE3-Keyed(K_lookup, "psionic.l3.prefix.v3" || u64_le(n_tokens) || tokens_u32le)` in encrypted chunk 0, zeroes all MTP token tensors before write, and recomputes/reconstructs from the incoming prompt on restore.
- **Unlinkable Encrypted Filenames & Scope Partitioning:** `<hex(BLAKE3-Keyed(K_lookup, "psionic.l3.name.v3" || membership_scope_id || request_tier || private_flag || tenant_salt || chain_hash)[0..16])>.q4e3` — guaranteeing equal prompts across different shared-serving meshes, request tiers, or `@private` vs. non-private scopes never collide or reuse L3 pages.
- **Hardware-Rooted KEK Hierarchy with Generation Purge:**
  - macOS/iOS: Secure Enclave ECIES-wrapped KEK (retiring and deleting prior KEK generation on binary upgrade).
  - Linux / `openagents-os`: `TPM2_Seal` KEK locked to measured boot PCRs `{0, 2, 4, 7, 9, 14}` (automatically unreadable if the machine reboots into an unattested OS!).
  - Tier 4 TEE: Hardware sealing key (`SEV-SNP MSG_KEY_REQ` / `TDG.MR.REPORT`) or ephemeral RAM-only KEK.
- **Filesystem Safety:** Descriptor-relative `O_NOFOLLOW | O_NONBLOCK` regular-file validation + pinned volume UUID + 24-bucket SSD P/E endurance ring (`PSL3RNG1`).
- **On-GPU AEAD Offload (`coax/lib/crypto/gpu_aead.coax`):** Coax compiles chunked `XChaCha20-Poly1305` directly to Metal/CUDA so 64 MiB L3 KV checkpoints encrypt **inside VRAM in `< 0.5 ms`** before DMA out — ensuring plaintext KV never touches host CPU RAM or PCIe bounce buffers.

### 7.2 Device-Agnostic Sealed Collectives (`psionic/lib/sealed-collective.coax`)
For multi-node Tensor Parallel / Pipeline Parallel clusters and `IR7` asymmetric Prefill→Decode KV handoffs across **Thunderbolt, NVLink, RoCE/100GbE, TCP, or TPU ICI** — with **zero forked third-party frameworks**:
- Both ranks perform mutual `NIP-ATT` verification (or out-of-band 6-digit SAS pairing for local multi-box clusters) and derive per-direction `XChaCha20-Poly1305` keys via `OA3E` (`X25519 + ML-KEM-768`), pinning identical `model_merkle_root` and build digests.
- Every tensor frame (`all_sum`, `reduce_scatter`, `all_gather`, `pd_kv_handoff`) binds `(membership_epoch, plan_id, batch_ordinal, op_kind, layer_idx, rank_src, rank_dst, shape, dtype, chunk_idx, dir_seq)` as AEAD AAD.
- Any tamper, replay, scope mismatch, or truncation immediately fences the collective epoch with zero plaintext retry.

---

## 8. OS-Level Hardening Profiles (`OpenAgents OS`)

`OACI v1` directly leverages all three profiles already implemented in `OpenAgentsInc/openagents-os` (`@ 289089a`):

1. **Profile B (`openagents-os-linux` → Tier 2 `hardened-os`):**
   - Immutable A/B NixOS `image.repart` (`tmpfs` `/`, RO `/nix/store`, zero `setuid`/`setgid`, `security.sudo.enable = false`, locked `loader.conf`, TPM2 LUKS2 `/home`, signed `systemd-sysupdate` A/B upgrades) upgraded to `lockdown=confidentiality` + signed UKI + `oa-lsm.coax` BPF-LSM `ptrace`/`/proc/mem` denial + `oa-sched-ext.coax` local-priority scheduling + TPM2-sealed `oa-signer`.
   - Delivers Darkbloom-style **"Both, me first"** daily-driver confidential serving on Linux workstations.
2. **Profile A (`openagents-os-bare` → Tier 3 `measured-bare-metal`):**
   - Zero-Linux UEFI Ring-0 `BOOTX64.EFI` (`~few MB` vs 9.4 GB Debian appliances) driving physical NVIDIA `GA10x`/`AD10x` directly via pure-Coax GSP-RM + `gmmu_v2.coax` + statically audited `.coaxgpu` SASS (`sass-audit-policy.coax`) + native NIC/NVMe.
   - `OA3E` private keys and plaintext arenas stay on **CPU-only `CR3` pages unmapped from `GMMU v2` aperture 2 and NIC DMA rings**; hardware `0xC7B5` DMA wipes VRAM between requests; `bootctl set-oneshot` enables clean overnight dual-boot serving measured into TPM 2.0 PCR 4/7.
3. **M7 Horizon (`seL4 Microkit` Key-Custody Split):**
   - Places `oa_signer` + `NIP-ATT` attestation identity + `OA3E` hardware-PSK unwrapping inside the already-verified `301 KiB` freestanding Coax seL4 Protection Domain (`> 1,000×` TCB reduction vs Linux Domain 0, `~2–5 µs` bare-metal IPC), keeping long-term keys unmapped even under a Linux Domain 0 kernel LPE.

---

## 9. Verifiable Compute Integrity on Top of Attestation

Hardware attestation proves **which binary and weights started** — not that every forward pass ran without silent degradation, bit-flips, or quantized downgrade. `OACI v1` pairs confidentiality with verifiable compute using two privacy-preserving mechanisms:

1. **Client-Owned Encrypted `logit_commit` & Optional BEP 52 Weight-Row Openings:** When `RoutingAAD.logit_audit_positions` is non-empty, the provider captures the top-128 `(token_id, fp16_logit)` pairs at those exact output positions, computes `logit_commit_sha256 = SHA-256(canonical_top128_bytes)` (included in clear `blind_usage`), and seals the raw top-128 payload inside `encrypted_usage` to the client only (`psionic/lib/mesh/pylon-audit.coax`, `#1199`, calibrated across Metal 4, CUDA, and Cloud TPU). For `Tier 1 (open)` public Pylons lacking hardware attestation, checkers may additionally request VRF-drawn hidden-state/weight-row openings verified against byte-range **BEP 52 / PirateFace** Merkle blocks (avoiding external Hugging Face API dependencies).
2. **Indistinguishable HMAC-Keyed Blind `OA3E` Canary Probes (`#14531` + `IR7 #1199`):** Because every request is blind to relays and indistinguishable before decryption, OpenAgents fleet checkers dispatch synthetic prompts drawn from a versioned private corpus sealed identically via `OA3E`. While an epoch is live, public audit records carry only `HMAC-SHA-256` keyed digests under the epoch key so targets cannot recognize or memorize active probes; at epoch retirement, the corpus and HMAC key are published so anyone can independently replay every verdict. Irreversible `NIP-XP` `kind: 3194` revocations or escrow slashes require corroboration by **at least two distinct independent adjudicator operators** (or a single verified signed `PA_VERDICT_STRIKE` against the node's own signed commitment).

---

## 10. Zero-`.wasm` Cross-Platform Client Verification

To let browsers and mobile apps verify hardware attestation quotes locally without trusting an intermediate attestation proxy or shipping WebAssembly on iOS (`AGENTS.md`), **RFC-002 standardizes a dual-verified client architecture:**

- **Desktop Native / CLI / Daemon / `OpenAgents OS`:** Verify quotes via `#authority` Coax `@coax/att` (`coax/lib/nostr/att.coax` extended with `coax#10` P-256/P-384 + `rsa_verify.coax` + `cbor.coax`).
- **Web Browser / iOS `WKWebView` / Android:** Verify quotes locally via **zero-`.wasm` pure isomorphic TypeScript** (`packages/shared/src/att-verifier.ts`, promoting and generalizing the already-shipped `packages/agent/src/q/teeQuoteVerifier.ts` for TDX DCAP v4, SEV-SNP v2+, NVIDIA CC SPDM/RIM, Apple App Attest v3 CBOR, and TPM 2.0 quotes/TCG event logs) using standard WebCrypto + `@noble/curves` P-256/P-384.
- **Bit-Exact Differential Gate:** A shared frozen fixture suite (`protocols/proto/fixtures/att-v2-vectors.json`) tests `@coax/att` and `packages/shared/src/att-verifier.ts` differentially across valid quotes, expired certs, wrong roots, tampered `report_data`, downgraded `model_merkle_root`, and rollback `30202` heads — keeping iOS 100% `.wasm`-free (`AGENTS.md`) with zero trusted attestation proxy.

---

## 11. Integration With `Earn Mode`, `NIP-XP` & Honest Milestone Table

`OACI v1` powers the **Pylon** and **Builder** tracks of [`docs/xp/02-earn-mode-multi-class-xp-and-confidential-inference-roadmap.md`](../xp/02-earn-mode-multi-class-xp-and-confidential-inference-roadmap.md):
- **Pirate XP (`swarm-seed`, live):** Distributes BEP 52 Merkle-verified base GGUFs & Surgical LoRAs (`model_merkle_root` / `lora_sha256`).
- **Builder XP (`att-rebuild` `3203`):** Independently rebuilds `psionic-*-serve` and `openagents-os` releases so clients verify `NIP-ATT` releases without trusting a single builder.
- **Pylon XP (`pylon-serve`, `pylon-split-stage`, `pylon-check`) & Dual-Rail Verdict-Gated Settlement:** `AtLevel` scales Pylon XP multipliers (`1.0×` → `1.5×` → `2.25×` → `3.0×`). In **v1.0 product UI**, metered payouts settle strictly in **USD credits** (`CreditLedgerService`, zero sats/BTC in v1 UI). At the **headless protocol / CLI / Pylon / agent-to-agent layer**, settlement uses **Bitcoin-only Lightning + Spark** (`psionic/lib/peer/pay.coax`, `executor-settlement.coax`, `NIP-X402`, `@openagentsinc/wallet`) with cold-buyer admission deposits, warm-buyer standing, and `#authority` N-leg exact-msat conservation across split stages + validators + Surgical LoRA authors — releasing escrow only on verified `blind_usage` receipts and audit verdicts.

### Honest Implementation Status (What Is Live Today vs. Next)

| Milestone | Status | What Already Exists in Repo | What Remains to Ship |
| :--- | :--- | :--- | :--- |
| **M0 — Crypto, Tunnel & Quote Foundations** | **Shipped** | `runtime/crypto/pqc_envelope_v3.coax` (`OA3E`), `packages/shared/src/e2ee-v3-browser.ts`, `packages/agent/src/q/teeQuoteVerifier.ts` (TDX/SEV-SNP/NVIDIA CC), `runtime/agent/q_split_routing.coax` (`#14414`/`#14415`), `psionic/lib/{cache-security,l3-cache,peer/audit}.coax` (`#1193`/`#1196`/`#1199`), `openagents-os` `#1`–`#17` | Wire `OA3E_FLAG_HW_PSK` (`0x0004`), bucket padding, and `openagents.att.v2` binding. |
| **M1 — Tier 1 `OACI v1` In-Process (`open`)** | **Next (Wave E1)** | `psionic-serve-security.h` (`--zdr`), `OpenTunnel` relay (`#14415`) | Mount `OA3E` listener + `#lease` arena + `ps_zero_slot_kv_and_act` GPU zeroing + `PSQ4ENC3` + `blind_usage` inside `psionic-*-serve`. |
| **M2 — Tier 2 `hardened-os` (Mac & `openagents-os-linux`)** | **Planned (Wave E2)** | `coax/lib/nostr/att.coax` parser, `openagents-os-linux` A/B image + `oa-lsm.coax` + TPM2 `oa-signer` | Complete `@coax/att` & `att-verifier.ts` App Attest v3 / TPM2 verifiers; add `lockdown=confidentiality` + `ptrace`/`/proc/mem` BPF-LSM hooks. |
| **M3 — Tier 3 `measured-bare-metal` & Tier 4 `tee-gpu`/`tee-cloud`** | **Planned (Wave E4)** | `openagents-os-bare` (`BOOTX64.EFI` running full Qwen4 on physical RTX 4080), `teeQuoteVerifier.ts`, `seL4` `oa_signer` prototype | Mount `OA3E` + TPM2 PCR 4/7 + `0xC7B5` wipe + `bootctl set-oneshot` inside `openagents-os-bare`; provision live SEV-SNP/TDX + NVIDIA CC cluster. |

---

## 12. Adversarial Review Checklist (Attack Surface for Human & AI Security Auditors)

We invite external cryptographers, systems engineers, and AI security review agents to try to **break** these concrete claims and report findings (public GitHub Issues tagged `[RFC-002]` for spec attacks; GitHub Private Security Advisories for live vulnerabilities):

1. **`OA3E` + `HW-PSK` Key-Schedule & Small-Order Safety (§4.2):** Attempt to construct a key-substitution, cross-protocol, small-order P-256/X25519, or transcript-collision attack against `ss_master = BLAKE3-Keyed(transcript_hash, "openagents.oaci.comb.v1" || pq_ss || x_ss || z_hw)`.
2. **Blind Admission Oracle Leakage (§5.2):** Audit Steps 1–13 for any timing, error-code, or reservation side channel that leaks decrypted prompt token counts, tool presence, or parser failure positions to a colluding relay.
3. **Continuous-Batching Cross-Tenant Isolation (§6.2):** Stress-test `ps_zero_slot_kv_and_act` and `serve-pages.coax` page-table disjointness under concurrent `B > 1` cancellation, preemption, and speculative MTP drafting; evaluate whether `isolation: "standard"` leaks unacceptable timing information on Tier 2–3 vs. requiring `single_tenant_batch` by default.
4. **TPM 2.0 PCR Policy & `openagents-os-bare` DMA Boundaries (§8):** Verify whether any UEFI Boot Services remnant, PCIe option ROM, ACPI DMA table, or `gmmu_v2` sysmem aperture allows DMA extraction of `OA3E` host keys before or after `ExitBootServices`, and whether PCR `{0, 2, 4, 7, 9, 14}` covers every mutable boot input across vendor BIOSes.
5. **Canary Distinguishability & `logit_commit` Forgery (§9):** Attempt to build a malicious provider heuristic that distinguishes blind `OA3E` canary probes from real user prompts before decryption (via `RoutingAAD` metadata, timing, or `pad_bucket_bytes`) or fakes `logit_commit_sha256` without running the declared `model_merkle_root`.
6. **Zero-`.wasm` Browser Verifier Parity (§10):** Fuzz ASN.1 X.509, CBOR App Attest, TDX DCAP v4, SEV-SNP v2+, and TPM 2.0 binary parsers in `packages/shared/src/att-verifier.ts` against `@coax/att` for parser differentials, certificate-chain confusion, or validity-window bypasses.
7. **Multi-Stage Split Downgrade, Shared-Serving Scope Isolation & Origin-Signed Gossip (§2.1, §6.2, §7.1–§7.2):** Attempt to route a `min_tier >= hardened-os` or `@private` split through one under-tiered or unlisted worker stage, induce cross-membership/cross-tier KV or `PSQ4ENC3` L3 cache hits on a shared-serving Pylon, or steer clients via relay-forged cache-affinity advertisements.
