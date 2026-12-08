# Mesh-LLM Technical Specification & OpenAgents Integration Plan: Folding Distributed Mesh Serving Into Psionic, Confidential Inference (`RFC-002`), `NIP-XP`, and Bitcoin/Spark Settlement

- **Date:** 2026-12-08
- **Status:** Architecture Specification & Integration Roadmap
- **Upstream Audited (Read-Only Clone):** `https://github.com/Mesh-LLM/mesh-llm` @ `ad7841163` (`v0.81.0-rc.2`, paired with `Mesh-LLM/skippy` `v0.80.11`, Apache-2.0, cloned to `~/work/projects/repos/mesh-llm` — read as untrusted source, zero upstream scripts executed)
- **OpenAgents Baselines Inspected:**
  - `openagents`: `3d3e951fb3` (`origin/main`) + historical Rust & post-Nuke commits (`7f6dbe9140`..`66138cb492`, `bcfb0c3fd8`, `c1c25232c4`, `fc9934bb47`, `ae98bb7023`, `2dc3628240`, `8fab8372ce`)
  - `psionic` (`~/work/psionic`): `f12f7b42` (`origin/main`)
  - Prior conversation context: `ec387cbd-456b-40fb-922b-6aa2c0b150b9` (Darkbloom audit, `OpenAgents OS` confidential modes, `RFC-001` & `RFC-002`)
- **Companion Specifications:**
  - [`RFC-001 · OpenAgents Encryption & PQC`](../encryption/RFC-001-openagents-encryption-and-pqc.md) · [`RFC-002 · Confidential Inference (OACI v1)`](../encryption/RFC-002-confidential-inference.md)
  - [`Darkbloom Audit & Psionic+Coax Confidential Inference`](./2026-12-08-darkbloom-audit-psionic-coax-confidential-inference.md)
  - [`Unified Earn Mode, Multi-Class NIP-XP & 4-Tier Confidential Inference Roadmap`](../xp/02-earn-mode-multi-class-xp-and-confidential-inference-roadmap.md) · [`Pirate XP MVP`](../xp/01-torrent-seeding-xp-and-pro-credits-spec.md)
  - [`Cross-Platform Breez Spark Architecture (Coax + EffectTS)`](../architecture/2026-12-08-breez-spark-coax-effect-architecture.md)
  - [`Iroh P2P Transport Port Audit & Wave P4/P5 Receipts`](../audits/2026-12-07-iroh-p2p-transport-port-audit.md) · [`2026-12-07-iroh-p2p-port-receipt.md`](../audits/2026-12-07-iroh-p2p-port-receipt.md)
  - [`NIP-PYLON`](../../protocols/nostr/nips/openagents/NIP-PYLON.md) · [`NIP-ATT`](../../protocols/nostr/nips/openagents/NIP-ATT.md) · [`NIP-POL`](../../protocols/nostr/nips/openagents/NIP-POL.md) · [`NIP-XP`](../../protocols/nostr/nips/openagents/NIP-XP.md) · [`NIP-X402`](../../protocols/nostr/nips/openagents/NIP-X402.md) · [`NIP-SOV`](../../protocols/nostr/nips/openagents/NIP-SOV.md)

> [!IMPORTANT]
> **Two-Ledger & v1.0 UI Boundary Preserved (`AGENTS.md`, `NIP-XP`, `docs/xp/02`):**
> - **OpenAgents v1.0 product UI (`apps/desktop/`, `apps/web/`, `apps/ios/`, `apps/android/`) displays USD credits only** — never `sats`, `Bitcoin`, `Lightning`, or `Wallet` balances in v1 UI.
> - **Under the hood (CLI, `openagents-host`, Psionic Pylons, agent-to-agent `NIP-X402` / `NIP-SOV`, and post-v1.0 wallet unlock):** settlement is strictly **Bitcoin-only** (Lightning + Spark + on-chain Bitcoin; never stablecoins, EVM, Solana, or Cashu), enforced by `#authority` Coax policies in `runtime/pay/` and `psionic/lib/peer/`.
> - **`NIP-XP` (Ledger 1)** remains strictly non-spendable, third-party-verified, revocable (`kind: 3194`) reputation — never converted 1:1 to USD credits or sats.

---

## 1. Executive Summary & Strategic Verdict

**Mesh-LLM (`v0.81.0-rc.2`) has matured dramatically since our October–November 2026 audits (`d059e25` / `f2a7f62`).** Backed by Spiral and General Inference, it is now a 42-crate Rust distributed-inference host paired with an external dynamically loaded inference engine (**Skippy**, a patched C++ `llama.cpp` runtime supporting 89 model families and package-backed GGUF layer splits). Over the past six weeks, Mesh-LLM shipped:

1. **Origin-signed gossip (`SignedNodeRecord`, `SignedCacheAffinity`)** and an immutable genesis-policy `mesh_id` over iroh QUIC (`mesh-llm/1`) + Nostr discovery (`kind: 31990`).
2. **Operator ergonomics for personal + shared fleets:** `@private` / `/private/v1` non-transitive private routing, `memberships.toml` single-model multi-mesh shared serving, owner-first request tiers (`local` > `trusted` > `mesh` with KV reservation & tier-ordered eviction — host-side complete, pending `Skippy#113`), bootstrap proxy for instant API readiness, standby GPU demand-aware rebalancing, and an opt-in **Mixture-of-Agents (`mesh-moa`)** plugin for high-RTT WAN meshes where pipeline splits stall.
3. **Experimental `receipts` Proof-of-Inference (`commit-llm` style):** VRF-drawn 1-in-10 turn audits opening 4 layers × 4 positions × 4 sampled tokens against range-fetched Hugging Face GGUF weight rows, with 7-day local peer blocks on failed audits or 3 strikes in 24h.
4. **Decoupled IPC Plugin Host (`openai_exchange.v1` + `stapler`):** OS peer-PID-verified external plugins with explicit install/config capability grants powering `ln-payments-plugin` (Lightning + Lexe/NWC wallets), `flash-moe` (SSD MoE streaming), and `ds4-plugin` (DwarfStar).

**However, Mesh-LLM stops at four structural walls where OpenAgents + Psionic + Coax + `OpenAgents OS` already hold — or are directly positioned to hold — a decisive lead:**

| Dimension | Mesh-LLM (`v0.81.0-rc.2` + Skippy `v0.80.11`) | OpenAgents (`openagents` + `psionic` + `coax` + `openagents-os`) |
| :--- | :--- | :--- |
| **Inference Engine & TCB** | Rust host dynamically loading patched C++ `llama.cpp` (Skippy); cannot zero GPU buffers or run single-language TCB. | Native `#authority` **Coax** + **Psionic** kernels across Metal 4, CUDA `.ptxb`, Cloud TPU StableHLO, and CPU — single-language TCB. |
| **Privacy & Confidentiality** | Transport QUIC encryption only; `measured` (TPM) and `tee` trust tiers are **unbuilt proposals**; `release_attestation` is binary provenance only; `receipts` gives **zero privacy**. | **`RFC-002` (`OACI v1`)**: 4-tier evidence-graded ladder (`open` → `hardened-os` → `measured-bare-metal` → `tee-gpu/tee-cloud`), blind-first `OA3E` PQ-hybrid + `HW_PSK`, `OpenAgents OS` (`openagents-os-linux`, `openagents-os-bare`, `M7 seL4`), GPU zeroization epilogues, `PSQ4ENC3`. |
| **Compute Integrity / Audits** | `receipts` works **only** on CPU/CUDA, **only** fp16/fp32 KV cache, **only** single-node (no splits), **only** chat completions, **only** HF commit-pinned files. Zero Metal/ROCm/Vulkan support. | **Psionic IR7 (`pylon-audit.coax`, `#1199`)**: GPU/CPU SHA-256 Merkle top-128 sparse logprob commitments (`~1.03×` FLOPs) calibrated across **Metal 4, CUDA, and Cloud TPU** + BEP 52 `model_merkle_root` & `lora_sha256` binding + Ch 195 exact replay + Ch 234 verifier. |
| **Network Reputation & Sybil Defense** | Deliberately process-local cooldowns (`NODE_REP.md`); no cross-node reputation, no Sybil anchor, no contributor leveling. | Shipped **`NIP-XP`** (`kind: 3193` awards, `kind: 3194` revocations, `xpIdentityLinks` `kind: 13195` GitHub Sybil anchor) + 5-class **`Earn Mode`** (`Pirate`, `Pylon`, `Wizard`, `Rogue`, `Builder`). |
| **Payments & Economics** | Experimental Lightning plugin (`pay.ln.v1`), **adding stablecoins** on roadmap; **buyers trust provider self-reported usage**; **zero split-stage revenue sharing**. | **USD credits only in v1.0 UI** (Convex `CreditLedgerService`), paired under the hood with **Bitcoin-only Lightning + Spark** (`runtime/pay/*`, `NIP-X402`, `apps/cli/pylon-settle.coax`, `ch238` `pay.coax`, `executor-settlement.coax`, `@openagentsinc/wallet`) — supporting **verdict-gated, N-leg exact-msat split-stage + validator + LoRA-author settlement**. |

**Verdict:** Do **not** adopt Skippy (`llama.cpp`), Mesh-LLM's stablecoin plans, or its HF-API audit coupling. Instead:
1. **Fold Mesh-LLM's 8 highest-leverage distributed-serving patterns directly into Psionic, `@coax/p2p`, and `openagents earn`** (owner-first request tiers + KV reservation, `@private` + `RFC-002` `min_tier` routing, single-model multi-mesh shared serving, bootstrap proxy + standby demand rebalancing, origin-signed gossip + passive route-table pull, hybrid IR7 + BEP 52 weight-row audit proofs, high-RTT WAN MoA mode, and revived Rust-era pooled product IDs).
2. **Synchronize those primitives directly with `NIP-XP` (Pylon XP + Checker XP + Tier multipliers) and Bitcoin/Spark settlement** (cold-buyer anti-DoS deposit + warm-buyer zero-deposit standing + verdict-gated N-leg split-stage/validator/author escrow).
3. **Refresh Psionic Ch 196 (`psionic/lib/peer/meshllm.coax`)** from stale `f2a7f62` to `v0.81.0-rc.2` as an **optional Tier-1 interoperability bridge** (never a core dependency).

---

## 2. Full Technical Specification of Mesh-LLM (`v0.81.0-rc.2` @ `ad7841163`)

### 2.1 Repository Decomposition & Runtime Boundary

Mesh-LLM splits responsibilities cleanly across two repositories:

- **`Mesh-LLM/skippy` (`v0.80.11`, external crates.io + dynamically loaded native runtime bundles):** Owns model download/catalog resolution, GGUF parsing, native inference over a patched `llama.cpp` runtime (Metal on macOS; CPU bundled on Linux/Windows with downloadable CUDA/ROCm/Vulkan bundles), package-backed layer splits (`model-package.json` + per-stage GGUF fragments), prediction-return streams, OpenAI/OpenResponses serving (`skippy-serving`, `skippy-api`), and receipt recording/auditing.
- **`Mesh-LLM/mesh-llm` (`v0.81.0-rc.2`, 42 Rust crates + React/TS console + SDKs):** Owns QUIC/iroh transport (`mesh-llm-transport`), peer membership/admission (`mesh-llm-membership`), protobuf wire protocol (`mesh-llm-protocol`), owner/node identity (`mesh-llm-identity`), routing/affinity/reputation (`mesh-llm-routing`), host orchestration (`mesh-llm-host-runtime`), plugin host/stapler (`mesh-llm-plugin`, `mesh-llm-plugin-manager`), embedded Web console (`:3131`) & OpenAI API ingress (`:9337/v1`), native serving plugin ABI (`mesh-native-serving-plugin-*`), Mixture-of-Agents (`mesh-mixture-of-agents`, `mesh-llm-moa-plugin`), release-footer stamping (`mesh-llm-release-attestation`), and multi-language SDKs (`mesh-client`, `mesh-llm-sdk`, `mesh-llm-ffi`, `mesh-llm-nodejs`, `Package.swift` for iOS/macOS, Python, Kotlin).

```mermaid
flowchart LR
    CLI["Clients: OpenAI /v1, /v1/responses, /private/v1<br/>Agents: Goose, Claude Code, OpenCode, Pi, SDKs"] --> INGRESS["Mesh Ingress :9337 + Console/MCP :3131<br/>(Bootstrap Proxy -> Full API Proxy)"]
    INGRESS --> HOOKS["Plugin Host & Stapler (openai_exchange.v1)<br/>pay-lightning, mesh-moa, request_transform, capsules"]
    INGRESS --> ROUTER["Routing + Policy Pipeline<br/>1. Model Resolve -> 2. @private & Trust Filter<br/>3. Context/Cap Fit -> 4. Local Rep -> 5. Pay Gates"]
    ROUTER --> LOCAL["Local Skippy Runtime (Dynamic Native Lib)<br/>Metal / CUDA / ROCm / Vulkan / CPU + Flash-MoE / ds4"]
    ROUTER --> QUIC["Iroh QUIC Mesh (ALPN mesh-llm/1)<br/>0x01 Gossip | 0x02 Stage Tunnel | 0x04 HTTP Tunnel<br/>0x05 Route Table | 0x06/0x07 Down/Leave"]
    QUIC --> PEERS["Remote Mesh Peers (Host / Worker / Standby)<br/>B2B 1-Hop Stage Tunnels + Nostr kind:31990 Discovery"]
```

### 2.2 Transport, Wire Protocol, Gossip & Discovery

- **Transport:** Iroh QUIC with 32-byte Ed25519 `EndpointId`, NAT traversal, and managed relays forwarding opaque QUIC ciphertext.
- **ALPNs:**
  - `mesh-llm/1`: public mesh control & data plane (`meshllm.node.v1` protobuf, 4-byte LE framing; legacy `mesh-llm/0` JSON dropped).
  - `mesh-llm-control/2`: additive owner-control plane with explicit endpoint bootstrap for remote config/inventory management without polluting public gossip.
- **Single-Connection 1-Byte Stream Multiplexing:**

| Prefix | Stream | Format | Purpose & Admission Rule |
| :---: | :--- | :--- | :--- |
| `0x01` | `GOSSIP` | Protobuf `GossipFrame` | Always accepted pre-admission; first valid `gen = 1` frame lifts quarantine. |
| `0x02` | `TUNNEL` | Raw TCP relay | Binary Skippy stage-to-stage activation & KV traffic (B2B 1-hop). |
| `0x03` | `TUNNEL_MAP` | Protobuf `TunnelMap` | Broadcasts `{EndpointId -> tunnel_port}` for direct worker-to-worker handoffs. |
| `0x04` | `TUNNEL_HTTP` | Raw TCP relay | Single-request HTTP/1.1 (`Connection: close`) tunnel to peer serving port (`:9337` equivalent). Accepted pre-admission for passive SDK clients under `off`/`prefer-owned` only. |
| `0x05` | `ROUTE_REQUEST` | Protobuf `RouteTable` | Passive `--client` and Standby route-table pull (avoids `O(n²)` gossip). |
| `0x06` | `PEER_DOWN` | Protobuf `PeerDown` | Immediate death broadcast triggered by tunnel failure or 10s reconnect-gossip-probe timeout (~41s dead-peer cleanup after `kill -9`). |
| `0x07` | `PEER_LEAVING` | Protobuf `PeerLeaving` | Clean `Ctrl-C` departure broadcast (removes sender only). |

- **Origin-Signed Gossip (`node.proto`):** `GossipFrame` carries `SignedNodeRecord` (`Ed25519(endpoint_sk, "mesh-llm-node-record-v1\0" || endpoint_id[32] || seq[8 BE] || issued_at_ms[8 BE] || NodeRecord)`) and `SignedCacheAffinity` (`"mesh-llm-cache-affinity-record-v1\0"`), relayed byte-for-byte with a separate unsigned per-hop `HopObservation` (RTT latency). Under `[mesh_requirements] require_signed_gossip = true`, relays cannot forge another peer's models, cache hints, or payment gates.
- **Public Discovery (`network/nostr.rs`):** Published meshes advertise via Nostr replaceable `kind: 31990` events (`d`-tag `"mesh-llm"`) binding `mesh_id` to a signed invite token (`ea3f2db39`), models, VRAM, and peer count. `mesh-llm serve --auto` scores discovered meshes (`score_mesh` / `smart_auto`) and applies sticky preference to `~/.mesh-llm/last-mesh`.
- **Immutable Genesis Policy & Identity Separation:**
  - `mesh_id` for requirement-aware meshes is the deterministic hash of immutable creation-time `[mesh_requirements]` (`min/max_node_version`, `min/max_protocol_version`, `require_release_attestation`, `release_signer_keys`, `require_signed_gossip`). Mutating requirements creates a new mesh.
  - **Node Identity** (per-machine QUIC key `~/.mesh-llm/key`) is separated from **Owner Identity** (`owner_id = sha256(owner_pk)` in `~/.mesh-llm/owner-keystore.json`) via short-lived `SignedNodeOwnership` certificates + local `TrustStore` (`off`, `prefer-owned`, `require-owned`, `allowlist`).
  - **Release Attestation (`mesh-llm-release-attestation`):** Embedded release-footer signature proving build provenance (`valid` / `missing` / `invalid`), explicitly documented as **not** runtime integrity or hardware attestation.

### 2.3 Topology, Model Execution, Splitting, Shared Serving & MoA

- **Solo-First & Demand-Aware Rebalancing:** If local VRAM `>= model_size * 1.1`, run solo. Nodes with 1–8 GB VRAM default to `meshllm/laya-multilingual-F16-GGUF` serving `/systemone` typed causal decisions. Standby GPUs monitor gossipped `request_rates` every 60s and promote when (1) a demanded model has 0 servers, (2) demand imbalance `>= 3×` with `>= 10 req/min`, or (3) a single hot model hits `>= 10 req/min`.
- **Bootstrap Proxy:** Immediately opens `:9337` tunneling to remote peers while local GPU weights load in the background, handing off seamlessly once local serving is warm.
- **Skippy Stage Splits:**
  - Filters candidate workers by `rtt_ms < 80ms`, sorts ascending by RTT, greedily accumulates VRAM until `>= model_size * 1.1`.
  - Plans contiguous layer ranges with two workload objectives (single-request latency = sum of stage decode times; concurrent throughput = slowest stage decode time).
  - Loads downstream stages first, waits for readiness, fences topology generation, and publishes stage-0 route last. Workers fetch only assigned GGUF stage fragments from `model-package.json` layer package repos.
- **Shared Full-Model Serving (`--memberships-config memberships.toml`):** Loads one local GGUF once and attaches it to multiple independent meshes (e.g., `work` + `lab`), each with its own QUIC key, trust store, peer table, cancellation domain, and isolated internal execution scope partitioning native sessions and L1/L3 KV cache namespaces.
- **Private Routing (`specs/private-routing.md`):** `@private` / `@incognito` model suffix, `x-mesh-scope: private`, or `/private/v1` base URL restricts routing strictly to the entry node + its non-transitive `[private] nodes` allowlist of 64-hex QUIC `EndpointId`s. Fails closed (`404`), forbids splits touching unlisted nodes, isolates prompt cache, and propagates narrowed scope into plugins (even restarting timed-out plugins to prevent scope leakage).
- **Request Tiers (`specs/request-tiers.md`):** Classifies every request as `local` > `trusted` > `mesh` (peers can only lower, never raise, via `x-mesh-request-tier`), governing aging-bounded admission (1 promotion per 16 higher-tier admissions), `[request_tiers] local_kv_reserve_percent`, tier-ordered KV eviction, and per-tier prompt-cache isolation. *(Note: host classification/hooks are built; the Skippy engine half is still pending `Mesh-LLM/skippy#113`.)*
- **Mixture-of-Agents (`mesh-moa` plugin, `design/MOA_GATEWAY.md`):** Opt-in virtual model (`model: "mesh"`) for high-RTT WAN topologies where pipeline splits stall on every output token. Fans out in parallel to N local full-model workers (`fast`, `specialist...`, `strong`), runs a deterministic code arbiter (short-circuiting on consensus), and escalates conflicts (or `ToolResult` continuations) to a hedged top-2 strongest reducer.

### 2.4 Trust Tiers, `receipts` Proof-of-Inference & Behavioral Audits

Mesh-LLM's `TRUST_TIERS.md` defines five trust tiers, of which **only `any` and `receipts` are currently implemented** (`trusted`, `measured`, and `tee` remain unbuilt proposals):

| Tier | Status in Mesh-LLM | Privacy Claim | Model Integrity Claim | Key Limitations |
| :--- | :--- | :--- | :--- | :--- |
| `any` | Built (default) | None (QUIC transit only) | Self-reported name/digest | Any peer in mesh can read prompt or substitute model. |
| `trusted` | Proposal (unbuilt) | Trust in chosen owner | Trust in chosen owner | Relies on `SignedNodeOwnership` + local `TrustStore`. |
| `measured` | Proposal (unbuilt) | TPM 2.0 measured Linux image (no shell, kernel lockdown, no prompt logging) | Measured binary hashes mapped fd | Vulnerable to physical DMA/cold-boot, discrete TPM bus interposer, proprietary NVIDIA driver TCB. |
| `tee` | Deferred | TDX / SEV-SNP + NVIDIA CC | Hardware attestation | Not built; deferred until data-center hosts exist. |
| `receipts` | **Built (experimental)** | **None** | VRF-sampled activation/weight opening (~1 in 10 turns) | **CPU & CUDA only** (no Metal/ROCm/Vulkan); **f16/f32 KV only** (no q8_0/q4_0); **single-node only** (no splits); **chat completions only**; **HF commit-pinned GGUF only** (`local-gguf/sha256-...` rejected). |

**How `receipts` Works (`RECEIPTS.md`, `design/RECEIPTS.md`):**
1. Client node injects a fresh client receipt key, `x-receipt-id`, and (if absent) random `x-receipt-seed` on every watched chat completion.
2. Serving node's Skippy recorder commits hidden-state/activation tensors and signs a turn Merkle root with its Ed25519 node key, returning the receipt in the response.
3. Client validates the receipt envelope on **every** watched turn (missing/malformed/wrong-signer/wrong-model = 1 strike; 3 strikes in 24h = 7-day local block).
4. A VRF over the turn root draws ~1 in `audit_one_in` (default 10) turns. Off the hot path (`audit_threads = 2`), the client calls `POST /v1/receipts/open` and `POST /v1/receipts/rows` for 4 drawn layers × 4 positions × 4 sampled tokens, range-fetches those exact weight rows from Hugging Face (`repo@commit/file`), and verifies the matmul/rounding profile on CPU. A signed failure triggers an immediate 7-day local peer block.

**Draft Behavioral Audit Conformance (`specs/inference-audit-conformance.md`):**
Complements `receipts` with black-box behavioral auditing: stealth senders send greedy `temperature: 0`, `top_logprobs: 20` prompts from a versioned private corpus (with `HMAC-SHA-256` keyed digests while active to prevent target memorization); a roster of independent adjudicators scores via single prefill against pinned HF weights; `contradicted` requires ≥ 2 distinct operators; at corpus retirement, prompts + HMAC key are published so anyone can replay verdicts.

### 2.5 Plugin Platform & Experimental Lightning Payments

- **Plugin Host (`openai_exchange.v1` + `stapler`):** Host launches external plugin binaries over Unix sockets / Windows named pipes, verifying **OS peer PID** (fail-closed) before granting access. Manifests declare hooks (`request_received`, `backend_selected`, `exchange_finished`), permissions (`request_body`, `response_body`, `admission`, `delegate_signing_key`), and resource caps (`deadline_ms`, `max_body_bytes`, `max_in_flight`). Effective grants are the strict intersection of manifest request and operator install/config consent. A `deny` at `backend_selected` cleanly skips that candidate and tries the next peer.
- **Payments (`earnings.md`, `Mesh-LLM/ln-payments-plugin`, `lexe-wallet-plugin`, `nwc-wallet-plugin`):**
  - Providers configure `prices[MODEL_ID]` (`input_msat_per_million`, `output_msat_per_million`, `cache_discount_percent`) and advertise `requires[].channel == "pay.ln.v1"` in gossip.
  - Buyers fund a Lexe or NWC wallet and set `policy = { mode: "automatic", daily_budget_msat: ... }` (or `free_only`).
  - **Flow:** Cold buyers pay a small **non-refundable initial admission deposit** (default `5,000 msat` = 5 sats) credited toward the first bill; warm buyers in good standing skip the deposit; final bill is calculated from **backend-reported usage** and invoiced asynchronously; **3 unpaid final invoices** cause the provider to refuse further paid inference.
  - **Explicitly Admitted Gaps (`earnings.md` L151–154 & `ROADMAP.md` L68–77):**
    - Buyers must **trust provider usage reports** (not yet wired to `receipts` or audit verdicts).
    - **Revenue sharing across split-model workers is not supported.**
    - Roadmap explicitly plans **stablecoin payment engines and wallet plugins** alongside Lightning/Ark/fiat.

---

## 3. OpenAgents Historical Audit: What We Already Built (Rust Era → Coax/Psionic Era)

Before designing what to fold in, we audited the full commit history of `openagents` (both pre-Nuke `0b401561a0^` Rust and post-Nuke Coax/EffectTS) and `~/work/psionic` (`f12f7b42`). We have **four distinct phases** of prior mesh and Mesh-LLM work already in our tree and history:

### Phase 1 — Rust-Era Pooled Distributed Inference (`apps/autopilot-desktop`, April 2–3, 2026)

In commits `7f6dbe9140`, `e1740c1c08`, `04eb5c5726`, `c0f3fe17d8`, `4548e1503c`, and `66138cb492` (viewable via `git show 66138cb492:docs/headless-compute.md` and `apps/autopilot-desktop/src/pooled_inference_market.rs`), we productized pooled distributed inference in the Rust desktop app:

- **Psionic-Owned Mesh Lane (`4548e1503c`):** Explicitly rejected external mesh sidecars in favor of an owned `psionic-mesh-lane` binary (`psionic-serve`) managed through the same UI-synced control plane (`desktop_control.rs`, `autopilotctl pooled-inference status|topology|export-join-bundle|import-join-bundle`, and `autopilot-compute-mcp`).
- **Four Canonical Market Product Identities (`e1740c1c08`, `66138cb492`):** Published generic pooled compute products into provider inventory and kernel RFQs:
  1. `psionic.cluster.inference.pooled.remote_whole_request` (whole request routed to another pool member)
  2. `psionic.cluster.inference.pooled.replicated` (warm replicas for failover / promotion)
  3. `psionic.cluster.inference.pooled.dense_split` (dense model split across machines)
  4. `psionic.cluster.inference.pooled.sparse_expert` (expert-sharded MoE across machines)
- **Receipt-Bound Earnings Semantics (`c0f3fe17d8`):** `earn_kernel_receipts.rs` tagged every job lifecycle receipt with `compute_product_id`, `market_receipt_class`, `earnings_summary`, `payout_sats`, and `wallet_settlement_authoritative` — separating local single-node settlement from cluster pool earnings.
- **Why Retired:** The Nuke (`0b401561a0`, 2026-10-27) retired the Rust workspace in favor of Effect/TS (`packages/` + `apps/{desktop,web,ios,android}`) and Coax/Psionic; Tailscale (which the April join-bundle exporter relied on for control-plane IPs) was removed in `e305b01e71` and superseded by native `@coax/p2p` (`#14444`, `#14445`).
- **What to Revive:** The **4 pooled product IDs**, the **UI/CLI/MCP single-truth snapshot discipline**, and **product-class-tagged settlement receipts**.

### Phase 2 — Pre-Nuke Forensic Review of Mesh-LLM (`bcfb0c3fd8`, Oct 20, 2026)

Commit `bcfb0c3fd8` (`0b401561a0^:docs/psionic/mesh-llm-lessons.md`) audited Mesh-LLM `d059e25` alongside DeepInfer, extracting **7 enduring Psionic engineering rules**:
1. Whole-model parity before placement claims.
2. Typed activation boundary contracts (carrying residual streams, recurrent state, shared-KV sidebands, and indexer outputs — not just one hidden vector).
3. Stage-owned minimal packages verified by digest.
4. Downstream-first readiness + topology generation fencing before route publication.
5. Explicit workload objectives (sum of stage times for latency vs slowest stage for throughput) charging real transfer bytes.
6. Salted, short-lived, bounded cache-affinity hints (never raw tokens).
7. Exact wire compression negotiated with raw fallback (lossy compression strictly a separate profile).

### Phase 3 — Post-Nuke Psionic Mesh Book (`ch186–199`, `ch238`) & Ch 196 Mesh-LLM Adapter (`fc9934bb47`, Nov 1, 2026)

Commits `c1c25232c4`, `fc9934bb47`, and `46cbaa4c47` (now living in `~/work/psionic`) laid down the Coax/Psionic mesh architecture:

- **Psionic Book Part XVII (`books/psionic/ch186–199`, all `partly implemented`) + `ch238` (`implemented`, Pay for Verified Work):** Covers stage boundaries (`ch186`), stage packages (`ch187`), peers & discovery (`ch188`), placement (`ch189`), stage lifecycle & fencing (`ch190`), disk/remote experts (`ch191`), saved-work routing (`ch192`), exact activation compression (`ch193`), prompt exposure & trust (`ch194`, `psionic/lib/peer/trust.coax`), peer work verification (`ch195`, `psionic/lib/peer/audit.coax`), Mesh-LLM interop (`ch196`), and large-model mesh targets (`ch197–199`: DeepSeek V4.1 Flash, Mistral Large 4, Le Chonk; plus `ch280`: Olmicro across a Pylon swarm).
- **`psionic/lib/peer/meshllm.coax` (`#authority`, 371/371 mutants killed):** Already implements a Psionic buyer adapter pinned to Mesh-LLM `f2a7f62`! It maps `node.proto` gossip onto Ch 173 capability claims (`ML_PROFILE = "mesh-llm-f2a7f62"`), translates `POST /systemone` byte-for-byte, prices usage with Mesh-LLM's legacy `pricing.rs`/`metering.rs` vectors, passes answers into Ch 195's checker, and settles via Ch 238's `pay.coax` ledger.
- **Drift / Remaining Gap:** `meshllm.coax` is currently **loopback-only** (no live QUIC/protobuf wire decoder yet) and **stale against `v0.81.0-rc.2`** (still targets `f2a7f62` legacy `LightningOffer` instead of `SignedNodeRecord` + `pay.ln.v1` + `openai_exchange.v1` + `receipts`, and only translates `/systemone`, not `/v1/chat/completions` or `/v1/responses`).

### Phase 4 — Dec 6–8, 2026 Leap Across Psionic, `@coax/p2p`, Confidential Inference (`RFC-002`), `NIP-XP`, and Breez Spark

Over the past 72 hours, our stack leaped ahead of Mesh-LLM on foundational infrastructure:

| Subsystem | Shipped Code / Spec Baseline | How It Relates to Mesh-LLM |
| :--- | :--- | :--- |
| **`@coax/p2p` (Iroh Port Waves P4–P5)** | `apps/daemon/host-p2p.coax`, `psionic/lib/peer/link-p2p.coax`, `vendor/coax` (`alpn_router.coax`, `blob_stream.coax`, `quic_frame.coax`, `transport_utp_e2ee.coax`, `relay_proto.coax`, `addr_lookup.coax`) (`#14444`, `#14445`) | Native Coax replacement for iroh: unified 7-ALPN Ed25519 router, direct-UDP BEP 29 uTP + stateless Relay v2, RFC 7250 RPK, 1 KiB BLAKE3/Bao streaming, live Ch 188 `PpSession`, Pylon W5 DiLoCo Byzantine delta mesh, and `/openagents/psionic-blob/1` BEP 52 sync. |
| **Fleet Routing & Cache-Aware Escalation** | `psionic/lib/fleet/dlb-route.coax` (`#1197`), `psionic/lib/route.coax` + `agent-escalate.coax` (`#1198`) | `#authority` Google DLB router with P2C herd elimination + `NIP-PYLON` slope telemetry + `cpu-f64-session-route-v2` cache-conscious multi-turn routing (97.53% local prefix-cache hit rate on M5 Max). Strictly stronger than Mesh-LLM's static Router v1. |
| **Sampled Top-128 Pylon Audit (IR7)** | `psionic/lib/mesh/pylon-audit.coax`, `pq-top128-commit.coax`, `serve-split.coax`, `vision-cache.coax` (`#1199`) | GPU/CPU FIPS 180-4 SHA-256 Merkle commitments over 768 B/tok top-128 sparse logprob witnesses (`~1.03×` fleet FLOPs), calibrated for **Metal 4, CUDA, and Cloud TPU** (including 4-bit cross-quantization!). Solves the exact Metal/TPU/quantized-KV blind spot of Mesh-LLM's `receipts`. |
| **Security & Encrypted L3 Cache** | `psionic/lib/cache-security.coax`, `http-guard.coax`, `l3-cache.coax` (`#1193`, `#1196`) | HKDF-SHA256 salted prefix isolation, `--zdr` TTL + RAM zeroization, `PSQ4ENC2` encrypted `.q4p` disk cache, skip-DRAM L1↔L3 chunked cache with SSD P/E guard. |
| **Confidential Inference (`RFC-002` / `OACI v1`)** | `docs/encryption/RFC-002-confidential-inference.md`, `docs/research/2026-12-08-darkbloom-audit-psionic-coax-confidential-inference.md`, `~/work/openagents-os` | 4-tier evidence-graded trust ladder (`open` → `hardened-os` → `measured-bare-metal` → `tee-gpu/tee-cloud`), blind-first `OA3E` PQ-hybrid + `HW_PSK`, `openagents.att.v2` binding `model_merkle_root` + `lora_sha256`, Coax `#lease` + GPU `ps_zero_slot_kv_and_act`, `PSQ4ENC3`, `ps_sealed_collective`. |
| **Multi-Class `NIP-XP` & `Earn Mode`** | `docs/xp/01`, `docs/xp/02`, `apps/web/confect/swarmXp.impl.ts`, `SwarmXpRewardsService.ts` | Shipped Pirate XP (`#14534`–`#14537`) + unified 5-class `Earn Mode` (`Pirate`, `Pylon`, `Wizard`, `Rogue`, `Builder`) anchored to one `xpIdentityLinks` Sybil identity and dual-ledger Convex USD credits. |
| **Bitcoin / Spark Settlement** | `apps/cli/pylon-settle.coax`, `psionic/lib/peer/pay.coax`, `executor-settlement.coax`, `settled-feed.coax`, `runtime/pay/*`, `docs/architecture/2026-12-08-breez-spark-coax-effect-architecture.md` | Verdict-gated 3-leg (`WORKER` + `VALIDATOR` + `AUTHOR`) `#authority` escrow with rolling 24h caps, `NIP-X402` Spark receiver (`openagents:spark-receiver:1`), exact msat conservation (`price-policy.coax`), and 4-layer cross-platform Breez Spark architecture (`wallet-core.coax` + `@openagentsinc/wallet`). |

---

## 4. What to Fold Into Psionic & OpenAgents (and What to Reject)

### 4.1 Eight High-Leverage Patterns to Fold In

| # | Mesh-LLM Pattern | Target in Psionic / OpenAgents | How OpenAgents Improves on Mesh-LLM |
| :---: | :--- | :--- | :--- |
| **1** | **Owner-First Request Tiers (`local` > `trusted` > `mesh`) + KV Reserve + Tier-Ordered Eviction** (`specs/request-tiers.md`) | `psionic/lib/serve-pages.coax`, `psionic/lib/qwen4/prefix-lru.coax`, `psionic/platform/{qwen4,inkling}-serve.c`, `psionic/lib/fleet/dlb-route.coax` | Mesh-LLM still hasn't shipped the engine half (`Skippy#113`). Because we own Psionic's Coax scheduler + `cache-security.coax`, we ship aging-bounded tier admission, `local_kv_reserve_percent`, tier-ordered L1/L3 eviction, and salted cache partitioning natively — guaranteeing `Earn Mode` **never** degrades the owner's local Desktop/Agent session. |
| **2** | **Non-Transitive `@private` Routing Unified With `RFC-002` `min_tier`** (`specs/private-routing.md`, `TRUST_TIERS.md`) | `apps/daemon/host-p2p.coax`, `psionic/lib/peer/trust.coax` (Ch 194), `NIP-POL`, `packages/agent/` | Keep Mesh-LLM's ergonomic selectors (`model@private`, `/private/v1`, non-transitive Ed25519 `EndpointId` allowlist, fail-closed `404`), and extend the exact same selector syntax to **`RFC-002` cryptographic tiers** (`model@tier:hardened`, `model@tier:bare-metal`, `model@tier:tee`). Enforce across **every** stage of a split (zero activation leakage to unlisted or under-tiered nodes) with `OA3E` blind sealing. |
| **3** | **Single-Model Multi-Mesh Shared Serving (`memberships.toml`)** (`SHARED_SERVING.md`) | `psionic-*-serve`, `apps/daemon/host-p2p.coax`, `openagents earn` | One loaded GPU model (e.g., Qwen4-35B-A3B or DeepSeek V4.1) attaches simultaneously to: (a) local Desktop/Mobile (`local` tier), (b) team/org private mesh (`trusted` tier), and (c) public OpenAgents Pylon pool (`mesh` tier) — sharing weights in VRAM while strictly isolating `EndpointId`, trust store, cancellation domain, and `PSQ4ENC3` HKDF cache salts. |
| **4** | **Bootstrap Proxy + Standby Auto-Promotion + Demand-Aware Rebalancing** (`DESIGN.md`) | `apps/daemon/host-p2p.coax`, `apps/cli/pylon.coax`, `psionic/lib/fleet/dlb-route.coax` | Open local `/v1` immediately while PirateFace BEP 52 weights stream/load (`#1194`), forwarding early turns over `@coax/p2p` to warm peers; let idle Earn Mode GPUs run in `Standby` and auto-promote when `NIP-PYLON` / gossip demand exceeds threshold or a model hits 0 servers. |
| **5** | **Origin-Signed Gossip (`SignedNodeRecord` / `SignedCacheAffinity`) + Passive Route-Table Pull (`0x05`)** (`node.proto`) | `psionic/lib/peer/link-p2p.coax` (Ch 188), `apps/daemon/host-p2p.coax`, `NIP-PYLON` | Sign node capability, `model_merkle_root`, `lora_sha256`, `AtLevel` quote ref, and salted cache-affinity hints with the origin's Ed25519 key while keeping hop RTT unsigned. Give passive Desktop, Web, iOS, and Android clients a single-RPC route-table pull ALPN (`/openagents/pylon-route/1`) so hundreds of mobile clients add zero `O(n²)` gossip load. |
| **6** | **Hybrid Proof-of-Inference: IR7 Top-128 Logprobs + BEP 52 Weight-Row Openings + Retired-Corpus Canaries** (`RECEIPTS.md`, `inference-audit-conformance.md`) | `psionic/lib/mesh/pylon-audit.coax` (`#1199`), `psionic/lib/peer/audit.coax` (Ch 195), `NIP-EVAL` | Combine Psionic's fast cross-backend IR7 top-128 logprob Merkle audit (`~1.03×` FLOPs, works on Metal 4 / CUDA / TPU / quantized KV / splits) with Mesh-LLM's two strongest audit ideas: (a) optional **commit-llm VRF layer-row openings verified by range-fetching BEP 52 / PirateFace Merkle blocks** (zero Hugging Face API dependency!), and (b) **HMAC-keyed blind canary corpora** (`inference-audit-conformance.md`) whose key + prompts are revealed at epoch retirement for public re-checking. |
| **7** | **High-RTT WAN Mixture-of-Agents (`mesh-moa`) Alongside Pipeline Splits** (`MOA_GATEWAY.md`) | `psionic/lib/route.coax`, `psionic/lib/agent-escalate.coax`, `packages/agent/` | Respect link physics: use Ch 186–190 pipeline splits (`dense_split` / `sparse_expert`) only when `rtt_ms < 80ms` (LAN / Thunderbolt / regional direct UDP); when WAN RTT > 80ms makes per-token stage handoffs interactive-dead, offer `model: "mesh-moa"` fanning out to heterogeneous full-model Pylons + deterministic code/decision-model arbiter (Ch 24) + hedged top-2 reducer. |
| **8** | **Revived 4 Pooled Compute Product IDs + Refreshed Ch 196 Mesh-LLM Interop Adapter** (`66138cb492`, `fc9934bb47`) | `NIP-PYLON`, `apps/cli/pylon.coax`, `psionic/lib/peer/meshllm.coax`, `packages/ui/` | Restore `psionic.cluster.inference.pooled.{remote_whole_request, replicated, dense_split, sparse_expert}` into `NIP-PYLON` beacons and `Earn Mode` inventory. Upgrade `psionic/lib/peer/meshllm.coax` from `f2a7f62` to `v0.81.0-rc.2` (`SignedNodeRecord`, `pay.ln.v1`, `/v1/chat/completions` + `/systemone`, `openai_exchange.v1`) so a Psionic Pylon can optionally serve as a backend plugin on Mesh-LLM's network AND an OpenAgents buyer can overflow Tier-1 (`open`) traffic to Mesh-LLM peers. |

### 4.2 Four Deliberate Rejections (Do NOT Fold In)

1. **Do NOT adopt Skippy / patched C++ `llama.cpp` as Psionic's engine.** Keeping Psionic's pure-Coax kernels across Metal 4, CUDA `.ptxb`, and Cloud TPU StableHLO is what enables `RFC-002` GPU buffer zeroization (`ps_zero_slot_kv_and_act`), on-GPU `PSQ4ENC3` AEAD, cross-backend IR7 top-128 auditing, and single-binary TCB.
2. **Do NOT adopt Mesh-LLM's stablecoin payment roadmap.** OpenAgents is strictly **USD credits only in v1.0 product UI** and **Bitcoin-only (Lightning + Spark + on-chain BTC)** at the protocol/CLI/Pylon/post-v1.0 settlement layer (`AGENTS.md`).
3. **Do NOT bind model verification to Hugging Face branch commit history.** Mesh-LLM's `receipts` fails on local GGUFs and requires querying HF's 4,000-commit branch API. OpenAgents already has **BEP 52 / PirateFace `model_merkle_root` + Surgical LoRA `lora_sha256`** bound directly into `openagents.att.v2` (`RFC-002` §4.3) — content-addressed, offline-verifiable, and swarm-fetchable by byte range.
4. **Do NOT conflate transport QUIC encryption or binary release stamps with confidential compute.** QUIC protects transit only; binary footers prove build provenance only. Privacy against host operators requires `RFC-002` Tiers 2–4 (`OA3E` + `HW_PSK` + `OpenAgents OS` / TEE).

---

## 5. Deep Architecture Sync: Psionic + Confidential Inference (`RFC-002`) + `NIP-XP` + Bitcoin/Spark

### 5.1 Unified End-to-End Architecture Across All Four Layers

```mermaid
flowchart TD
    subgraph Client ["Client Layer (Desktop / Web / iOS / Android / CLI)"]
        REQ["Request: model@tier:bare-metal or model@private<br/>NIP-POL min_tier + zero-.wasm att-verifier.ts / @coax/att"]
    end

    subgraph Mesh ["Transport & Discovery (@coax/p2p Wave P5 + Nostr)"]
        DISC["NIP-PYLON kind:30200 Beacons + NIP-ATT kind:30203 Quotes<br/>Origin-Signed NodeRecord + Salted CacheAffinity + 4 Pooled Product IDs"]
        P2P["@coax/p2p 7-ALPN Router (Ed25519 RPK, uTP + Relay v2)<br/>/openagents/pylon-route/1 (passive pull) | /openagents/oaci/1 (OA3E blind)<br/>/openagents/stage/1 (Ch 186-190 B2B) | /openagents/psionic-blob/1 (BEP 52)"]
    end

    subgraph Pylon ["Psionic Pylon Host (Single-Model Shared Serving + Earn Mode)"]
        TIER["Request Tier Scheduler (local > trusted > mesh)<br/>local_kv_reserve_percent + Tier-Ordered L1/L3 Eviction"]
        ENGINE["Psionic Coax Runtime (Metal 4 / CUDA .ptxb / TPU / CPU)<br/>OA3E Decrypt + 14-Step Admission + GPU Zero Epilogue + PSQ4ENC3<br/>Modes: Whole-Request | Replicated | Dense/Expert Split | WAN MoA"]
        PROOF["Dual Verification Evidence<br/>1. Signed blind_usage Receipt (RFC-002)<br/>2. IR7 Top-128 Logprob Merkle Commit (#1199) + Optional BEP 52 Row Open"]
    end

    subgraph IntegrityAndMoney ["Verification, Reputation (Ledger 1) & Settlement (Ledger 2)"]
        AUDIT["Independent Checkers (pylon-audit.coax + Blind Canary Corpus)<br/>PASS | LOST | STRIKE (NIP-32 label + kind:30211 Verdict)"]
        XP["Ledger 1: NIP-XP (Non-Spendable Reputation)<br/>Pylon XP (1.0x..3.0x Tier Mult) + Checker XP + Split-Stage XP<br/>GitHub Sybil Anchor (13195) | Revocations (3194)"]
        USD["Ledger 2A: v1.0 UI USD Credits (Convex)<br/>Buyer Spend -> Metered USD Payouts + Capped Promo Quests"]
        BTC["Ledger 2B: Headless / Protocol Bitcoin-Only Rails<br/>Ch 238 Escrow + N-Leg Split-Stage/Validator/Author Conservation<br/>Cold Deposit + Warm Standing -> Spark / Lightning / NIP-X402 / NIP-SOV"]
    end

    REQ --> DISC
    REQ -->|"OA3E + HW_PSK Blind Envelope"| P2P
    P2P --> TIER --> ENGINE --> PROOF
    PROOF --> AUDIT
    AUDIT -->|"Verified Evidence"| XP
    AUDIT -->|"Verdict-Gated Release"| USD
    AUDIT -->|"Verdict-Gated Release"| BTC
```

### 5.2 Synchronizing With `NIP-XP` & Multi-Class `Earn Mode` (`docs/xp/02`)

Mesh-LLM explicitly leaves cross-node reputation unsolved (`NODE_REP.md`: *"Before gossiping or sharing any reputation signal, the design should answer: what exact evidence is being shared, how peers prevent spoofing, Sybil amplification, or retaliation loops"*). **OpenAgents' shipped `NIP-XP` architecture already answers every one of those questions.** Folding mesh serving into `Earn Mode` (`docs/xp/02`) turns `Pylon XP` into a verifiable, Sybil-resistant mesh reputation engine:

1. **Five Verifiable Mesh XP Sub-Actions (All Third-Party Verified, Never Self-Reported):**
   - `pylon-serve` (**Pylon XP**): Awarded only upon verified completion of a buyer-signed receipt (`kind: 3201`) or blind-canary turn that passes IR7 `pylon-audit.coax` (`PA_VERDICT_PASS`), weighted by **RFC-002 hardware tier multiplier**:
     - Tier 1 (`open`, software-only `OA3E` + `--zdr`): `1.0×`
     - Tier 2 (`hardened-os`, macOS App Attest / `openagents-os-linux` + `oa-lsm`): `1.5×`
     - Tier 3 (`measured-bare-metal`, `openagents-os-bare` `BOOTX64.EFI` + TPM2 PCR 4/7): `2.25×`
     - Tier 4 (`tee` / `tee-gpu` / `tee-cloud`, TDX / SEV-SNP + NVIDIA CC): `3.0×`
   - `pylon-split-stage` (**Pylon XP — Pooled Bonus**): Awarded to non-zero downstream workers (`stage_1..stage_k`) in verified `dense_split` or `sparse_expert` pipelines (using Ch 190 fenced topology receipts + Ch 195 per-stage MACs) — incentivizing smaller consumer machines (16–32 GB VRAM) to pool together for 70B–400B models!
   - `pylon-check` (**Pylon XP — Validator/Auditor**): Awarded to independent checkers running IR7 top-128 logprob checks, BEP 52 weight-row openings, or retired-corpus canary scoring whose signed `kind: 30211` verdicts corroborate consensus.
   - `swarm-seed` (**Pirate XP — Already Shipped `#14534`–`#14537`**): Feeds the mesh directly by seeding BEP 52 base GGUF/stage packages and Wizard Surgical LoRAs so `Standby` Pylons cold-start in seconds (`#1194`).
   - `att-rebuild` (**Builder XP**): Independent `NIP-ATT` `kind: 3203` deterministic rebuild proofs certifying Psionic binaries and `OpenAgents OS` images — replacing Mesh-LLM's single-signer `ReleaseBuildAttestation` footer with M-of-N reproducible build verification!
2. **Routing & Admission Integration Without Gaming:**
   - **Local reputation (`NODE_REP.md` style) remains the fast millisecond circuit breaker** (handling transient timeouts/503s with zero network chatter).
   - **`NIP-XP` Pylon Level + 7-day `PA_VERDICT_STRIKE` / `kind: 3194` revocation feed** acts as the slow Sybil-resistant prior for **cold peer selection** (choosing among unknown Pylons on the public mesh) and **warm-buyer standing** (unlocking zero-deposit requests — see §5.3).
   - Any confirmed `PA_VERDICT_STRIKE` (signed audit failure on IR7 top-128 or BEP 52 weight-row check, or 2-operator corroborated canary contradiction) emits a `kind: 3194` XP revocation + local 7-day block + immediate escrow withhold.

### 5.3 Synchronizing With Bitcoin, Lightning & Spark (Solving Mesh-LLM's Two Payment Gaps)

Mesh-LLM's `earnings.md` gets two UX mechanics right — **small non-refundable cold-buyer admission deposit** (anti-DoS for unknown buyers) and **warm-buyer zero-deposit standing** — but fails on three architectural points: (1) trusting provider self-reported usage, (2) zero split-stage revenue sharing, and (3) diluting into stablecoins.

OpenAgents solves all three on **pure Bitcoin/Spark rails** (kept strictly beneath the v1.0 USD credit UI boundary per `AGENTS.md`):

#### A. Unified Dual-Rail Settlement Model (v1.0 USD UI vs Headless Bitcoin/Spark)
- **Retail v1.0 Desktop / Web / Mobile UI (`Ledger 2A`):** Users buy and spend **USD credits** (`CreditLedgerService`, Stripe top-ups, promo quests). When a retail user routes to a public Pylon, the OpenAgents coordinator/facilitator debits buyer USD-micro credits and credits the provider's USD-micro balance atomically on verified `blind_usage` receipt completion — **zero Bitcoin/Lightning/sats surfaced in v1.0 UI**.
- **Headless CLI / `openagents pylon` / Agent-to-Agent (`NIP-X402` + `NIP-SOV`) / Post-v1.0 Unlock (`Ledger 2B`):** Direct peer-to-peer Bitcoin settlement via our `#authority` Coax policies (`runtime/pay/wallet-core.coax`, `price-policy.coax`, `receipt-policy.coax`, `payout-policy.coax`, `psionic/lib/peer/pay.coax`, `executor-settlement.coax`) driving **Breez Spark** (`@openagentsinc/wallet` + `oa-spark-bridge`, `docs/architecture/2026-12-08-breez-spark-coax-effect-architecture.md`) and **Lightning BOLT11 / BOLT12**:
  - **Why Spark beats raw Lightning for per-turn / split-stage micropayments:** Sub-100-sat splits across 4 pipeline stages + 1 validator + 1 LoRA author hit Lightning routing-fee floors and HTLC dust limits (`~1 sat` minimum + channel reserve). **Spark off-chain Bitcoin transfers settle instantaneously with zero routing fees down to 1 sat**, while seamless Lightning interoperability (`pay.ln.v1` / `NIP-X402` BOLT11) bridges any external Lightning wallet (including Lexe/NWC on Mesh-LLM!).

#### B. Closing Gap 1: Verdict-Gated Escrow Replacing Provider Self-Reports
Combine Mesh-LLM's admission deposit with `RFC-002` + `ch238` + IR7:
1. **Cold Buyer Deposit (`NIP-X402` exact upfront payment):** Unknown buyers (or buyers below Pylon/Trainer reputation threshold) attach an upfront `NIP-X402` Spark/Lightning payment covering `max(admission_deposit_msat, estimated_prompt_msat)` (default `5,000 msat`, non-refundable on buyer abort, credited in full toward final bill).
2. **Warm Buyer Standing (`NIP-XP` + Local Ledger):** Buyers with verified `NIP-XP` identity (`kind: 13195`) and ≥ 3 settled receipts with zero unpaid invoices skip the upfront deposit and settle per-turn or per-epoch (`min_payment_msat` batching, 3 unpaid invoices = refuse).
3. **Verdict-Gated Release (`psionic/lib/peer/pay.coax` + `executor-settlement.coax`):**
   - For **Tier 1 (`open`) / Tier 2 (`hardened-os`)**, usage comes from the provider's signed `blind_usage` receipt (`RFC-002` §5.3) cross-checked against client-observed prompt/completion token counts + sampled IR7 `pylon-audit.coax` (`PA_VERDICT_PASS` or `PA_VERDICT_SKIPPED` when not VRF-drawn).
   - If a VRF-drawn turn returns `PA_VERDICT_STRIKE`, Ch 238 escrow transitions `held → withheld`, zero sats move, `kind: 3194` revocation fires, and the validator leg is still paid for catching the fraud!
   - Every payout enforces `executor-settlement.coax`'s `#authority` invariants: strictly **one** payout per `(receipt_id, leg)`, owner-signed arming, per-payout cap, per-pubkey daily cap, global rolling 24h UTC cap, and truthful `real_bitcoin_moved` (only true after settled Spark/Lightning payment hash + verified preimage).

#### C. Closing Gap 2: N-Leg Split-Stage + Validator + LoRA-Author Exact-msat Settlement
Mesh-LLM cannot pay multi-node splits (`earnings.md` L154). OpenAgents already has **3-leg exact conservation** (`WORKER` + `VALIDATOR` + `AUTHOR`) in `psionic/lib/peer/executor-settlement.coax`, `author-royalty-wire.coax`, and `runtime/pay/price-policy.coax`. We generalize this to **N-leg pooled pipeline settlement** (`openagents.pooled.split-settle.v1`, `#authority` Coax):

```text
total_bill_msat =
    sum_{i=0..k-1} stage_worker_msat[i]   // weighted by Ch 189 (stage_weight_bytes + stage_kv_bytes)
  + coordinator_ingress_msat              // bounded overhead share for stage-0 / MoA reducer
  + validator_pool_msat                   // funds IR7 / BEP 52 audit checkers (e.g. 1-3% bps)
  + lora_author_royalty_msat              // Surgical LoRA author royalty (<= 2500 bps cap, ES_MAX_AUTHOR_ROYALTY_BPS)
  + remainder_dust_msat                   // deterministically assigned to stage_0 so sum == total_bill_msat EXACTLY
```

- **Exact Integer Conservation Law (`#forall` + 0 surviving mutants):** `sum(all_legs) == total_bill_msat`, `paid + held == earned`, zero floating-point arithmetic, zero rounding dust lost.
- **Per-Stage Honesty Binding:** Each stage `i` signs its Ch 195 `PkReceipt` over `(topology_gen, stage_idx, input_digest, output_digest, tokens_processed)`; a missing or failing stage receipt withholds only the faulting stage's leg (or full job if output was corrupted) without letting the coordinator pocket worker shares.
- **Micro-Payout Batching (`payout-policy.coax`):** Sub-satoshi / small-msat stage shares accrue in the deterministic per-epoch payout ledger (`paid + held == earned`) and flush automatically over zero-fee Spark (or batched BOLT11/BOLT12 once `>= 1,000 msat`), enabling profitable 8-node split inference even on 20-token chat turns!

---

## 6. Bidirectional Mesh-LLM Interoperability (`psionic/lib/peer/meshllm.coax` Ch 196 Refresh)

While OpenAgents' primary network runs natively on `@coax/p2p` + `NIP-PYLON` + `RFC-002`, **staying interoperable with Mesh-LLM's live public mesh gives us immediate liquidity and real-world cross-implementation testing**:

1. **Outbound (OpenAgents Buyer → Mesh-LLM Peer — Refreshing Ch 196 `meshllm.coax`):**
   - Bump `ML_REVISION` from `f2a7f62` to `ad7841163` (`v0.81.0-rc.2`).
   - Upgrade protobuf gossip mapping to verify `SignedNodeRecord` + `SignedCacheAffinity` + `pay.ln.v1` channel gates + `receipts` flag.
   - Add `/v1/chat/completions` alongside `/systemone` so OpenAgents clients can route **strictly Tier-1 (`open`) non-sensitive overflow requests** to Mesh-LLM peers (enforced fail-closed by `NIP-POL` — never routing Tier 2–4 confidential prompts to Mesh-LLM!).
   - Meter via `pay.coax`, audit via `receipts` or IR7, and settle over Lightning (`NIP-X402` / Breez Spark BOLT11 bridge).
2. **Inbound (Psionic Pylon → Mesh-LLM Network via `mesh-native-serving-plugin` / External OpenAI Endpoint):**
   - Because `psionic-*-serve` exposes standard OpenAI `/v1/chat/completions`, `/v1/responses`, and `/systemone` endpoints, an operator running `openagents earn` can optionally register their local Psionic engine behind a thin Mesh-LLM plugin adapter — letting Psionic's faster Metal 4 / CUDA `.ptxb` kernels earn Lightning sats on Mesh-LLM's public mesh **without** adopting Skippy or exposing private local sessions (guarded by Request Tiers `local` > `trusted` > `mesh`!).

---

## 7. Phased Engineering Roadmap

| Wave | Scope & Concrete Deliverables | Primary Files / Repos | Verification Gate (Real E2E) |
| :--- | :--- | :--- | :--- |
| **Wave M1 — Owner-First Request Tiers & Multi-Mesh Shared Serving (2–3 weeks)** | 1. Add `local` > `trusted` > `mesh` request tier admission, aging bound (16:1), `local_kv_reserve_percent`, and tier-ordered L1/L3 KV eviction to Psionic.<br>2. Add single-model multi-mesh attachment (`memberships.toml` equivalent inside `earn.toml`) to `apps/daemon/host-p2p.coax` with isolated `cache-security.coax` HKDF salt scopes.<br>3. Add `@private` / `@tier:<level>` selector parsing & fail-closed `NIP-POL` enforcement across whole-request and split routes. | `psionic/lib/serve-pages.coax`, `psionic/lib/qwen4/prefix-lru.coax`, `psionic/platform/{qwen4,inkling}-serve.c`, `apps/daemon/host-p2p.coax` | Live Mac M5 Max test: saturate `mesh` tier with concurrent requests while firing `local` Desktop chat; verify zero `local` KV eviction, `< 50 ms` local TTFT preservation, and `404`/`409` fail-closed on `@private` / `@tier:bare-metal` mismatch. |
| **Wave M2 — Origin-Signed Pylon Gossip, Passive Route Pull & Pooled Product IDs (2–3 weeks)** | 1. Upgrade Ch 188 `link-p2p.coax` + `NIP-PYLON` beacons with origin-signed `NodeRecord` & `CacheAffinity` (preserving unsigned hop RTT) and register `/openagents/pylon-route/1` passive route-table pull ALPN.<br>2. Add bootstrap proxy + `Standby` demand-aware auto-promotion to `apps/cli/pylon.coax` + `apps/daemon/host-p2p.coax`.<br>3. Restore the 4 pooled product IDs (`remote_whole_request`, `replicated`, `dense_split`, `sparse_expert`) in `NIP-PYLON`, `openagents earn`, and Desktop `@effect/ui` Pylon Inspector. | `psionic/lib/peer/link-p2p.coax`, `psionic/lib/pylon/beacon.coax`, `apps/daemon/host-p2p.coax`, `apps/cli/pylon.coax`, `packages/ui/` | Multi-node `@coax/p2p` E2E: forged relayed gossip rejected fail-closed; passive mobile/desktop client fetches route table with 0 gossip frames; standby GPU auto-promotes on synthetic demand spike and serves BEP 52 cold-start behind bootstrap proxy. |
| **Wave M3 — Dual-Layer Proof-of-Inference & `NIP-XP` Sync (3 weeks)** | 1. Extend `psionic/lib/mesh/pylon-audit.coax` (`#1199`) with optional VRF BEP 52 weight-row opening (zero HF API dependency) + HMAC-keyed retired-corpus blind canary scoring (`NIP-EVAL`).<br>2. Wire `PA_VERDICT_PASS` / `PA_VERDICT_STRIKE` into `NIP-XP` (`pylon-serve`, `pylon-split-stage`, `pylon-check`) with `RFC-002` `1.0×`–`3.0×` tier multipliers and automatic `kind: 3194` revocation.<br>3. Surface Pylon XP + pooled topology status in `Earn Mode` (`apps/web/` + `apps/desktop/`, USD-only in v1 UI). | `psionic/lib/mesh/pylon-audit.coax`, `apps/web/confect/swarmXp.impl.ts`, `apps/web/src/server/SwarmXpRewardsService.ts`, `docs/xp/02-*` | Live 2-node Metal 4 + CUDA E2E: honest Pylon passes IR7 + BEP 52 row audit and mints signed `3193` Pylon XP (and Checker XP); tampered-weight peer triggers `PA_VERDICT_STRIKE`, 7-day local block, and `3194` revocation. |
| **Wave M4 — N-Leg Split-Stage Bitcoin/Spark Settlement & WAN MoA Mode (3–4 weeks)** | 1. Extend `psionic/lib/peer/executor-settlement.coax` + `pay.coax` + `runtime/pay/price-policy.coax` with `#authority` N-leg exact-msat conservation across `stage_0..k` + `VALIDATOR` + `AUTHOR`, plus cold-buyer `NIP-X402` deposit & warm-buyer zero-deposit standing.<br>2. Wire `apps/cli/pylon-settle.coax` onto `@openagentsinc/wallet` / `oa-spark-bridge` (`docs/architecture/2026-12-08-breez-spark-coax-effect-architecture.md`) for zero-fee Spark micro-payouts + Lightning BOLT11/BOLT12 interop.<br>3. Add `model: "mesh-moa"` WAN Mixture-of-Agents router mode (`psionic/lib/route.coax` + Ch 24 decision arbiter) for `rtt_ms >= 80ms` meshes. | `psionic/lib/peer/{pay,executor-settlement}.coax`, `runtime/pay/{price-policy,wallet-core}.coax`, `apps/cli/pylon-settle.coax`, `psionic/lib/route.coax` | `coax mutate --changed` (0 surviving mutants) on N-leg conservation; live 2-stage split + validator + LoRA-author test settles exact sats on Spark regtest/mainnet with `real_bitcoin_moved = true`; WAN `rtt=150ms` MoA beats split TTFT cleanly. |
| **Wave M5 — Ch 196 Mesh-LLM `v0.81.0-rc.2` Live Interop Bridge (2 weeks, Optional)** | 1. Update `psionic/lib/peer/meshllm.coax` to `v0.81.0-rc.2` (`SignedNodeRecord`, `pay.ln.v1`, `/v1/chat/completions`, `receipts`) with strict `NIP-POL` Tier-1-only gating.<br>2. Publish thin optional adapter allowing `psionic-*-serve` to serve as a backend behind a Mesh-LLM node for operators who want cross-network demand. | `psionic/lib/peer/meshllm.coax`, `books/psionic/ch196-work-with-mesh-llm.md` | `coax mutate psionic/lib/peer/meshllm.coax --root-only` (0 survivors) + live loopback & gated Tier-1 interop test against a local `mesh-llm` node. |

---

## 8. Clean-Room & Security Hygiene Notes

- `~/work/projects/repos/mesh-llm` (`ad7841163`, Apache-2.0) was cloned strictly read-only for architectural and protocol analysis; **no scripts, installers, or binaries from the clone were executed** (`AGENTS.md` untrusted-code policy).
- All OpenAgents implementations remain **clean-room `#authority` Coax + Effect v4 TypeScript**, tested with `#test`, `#forall`, `coax mutate --changed` (0 surviving mutants), and live multi-process hardware gates.
- Any Mesh-LLM interoperability (`Wave M5`) stays strictly quarantined under `ML_PROFILE` and `Tier 1 (open)` so untrusted external peers can never satisfy `Tier 2–4` (`hardened-os` / `measured-bare-metal` / `tee-gpu`) `RFC-002` policies.
