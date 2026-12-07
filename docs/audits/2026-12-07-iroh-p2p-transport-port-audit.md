# Iroh (`n0-computer/iroh`) Architectural Audit & Coax / Psionic / OpenAgents Port Roadmap

- **Date:** 2026-12-07
- **Status:** Architectural Audit & Port Specification (Read-Only Analysis of Upstream `iroh` + Codebase Ground-Truth Audit)
- **Upstream Audited:** [`n0-computer/iroh`](https://github.com/n0-computer/iroh) @ `a1947ee` (cloned read-only at `~/work/projects/repos/iroh`; zero upstream scripts executed)
- **OpenAgents Baselines Audited:**
  - `OpenAgentsInc/openagents` `origin/main` @ `f20b6d4f11`
  - `OpenAgentsInc/coax` pinned submodule @ `a189817aaf15`
  - `OpenAgentsInc/psionic` pinned submodule @ `6eafab30dd1d`
- **Companion Specifications Synthesized:**
  - OpenAgents Pro: [`docs/pro/README.md`](../pro/README.md) · [`docs/pro/SLACK_AGENT_SPEC.md`](../pro/SLACK_AGENT_SPEC.md)
  - Agent Q: [`docs/agent-q/MASTER_SPEC.md`](../agent-q/MASTER_SPEC.md) · [`docs/agent-q/SPLIT_INFERENCE_EXECUTION_SPEC.md`](../agent-q/SPLIT_INFERENCE_EXECUTION_SPEC.md) · [`docs/agent-q/CLOUD_GPU_TUNNEL_SPEC.md`](../agent-q/CLOUD_GPU_TUNNEL_SPEC.md) · [`docs/agent-q/baselines/cloud-gpu-tunnel-receipt.md`](../agent-q/baselines/cloud-gpu-tunnel-receipt.md) · [`docs/agent-q/PROGRAMMATIC_CONTROL.md`](../agent-q/PROGRAMMATIC_CONTROL.md) · [`docs/agent-q/ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md`](../agent-q/ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md) · [`docs/agent-q/TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](../agent-q/TERMINAL_BENCH_HILLCLIMBING_SPEC.md) · [`docs/agent-q/AGENTIC_PRETRAINING_SPEC.md`](../agent-q/AGENTIC_PRETRAINING_SPEC.md) · [`docs/agent-q/symbolic-reasoning-lessons.md`](../agent-q/symbolic-reasoning-lessons.md) · [`docs/agent-q/baselines/q5-pqc-mesh-desktop-receipt.md`](../agent-q/baselines/q5-pqc-mesh-desktop-receipt.md)
  - Model Swarm & Remote Access: [`docs/research/2026-12-04-pirateface-model-distribution-audit.md`](../research/2026-12-04-pirateface-model-distribution-audit.md) · [`docs/research/pine/09-remote-access-webrtc-pairing-web-and-mobile.md`](../research/pine/09-remote-access-webrtc-pairing-web-and-mobile.md)

---

## Executive Summary & Architectural Verdict

**Why this audit matters right now:** Across **OpenAgents Pro** (multiplayer Slack agent `@OpenAgents`, ephemeral `world.cloud-boat` sandboxes, prewarmed workspace snapshots, `@teammate` ACP consultations) and **Agent Q** (split local/remote inference, non-Tailscale Spot Cloud GPU tunnels, 24/7 multi-host `TB 4.1` hillclimbing swarms, `Q-Inkling` / `Qwen4` weight distribution, and Psionic Pylon W5 DiLoCo), OpenAgents keeps hitting the **exact same transport wall**:

> **Tailscale is ideal for your own trusted personal machines, but you cannot join untrusted compute (ephemeral cloud sandboxes, rented Spot GPUs, external Harbor `/tbench` containers, or third-party Pylon/contractor nodes) to your Tailscale tailnet — and bouncing multi-gigabyte workspace snapshots, build artifacts, checkpoints, or `ATIF-v1.8` traces through R2/Convex/DB destroys latency, egress cost, and ZDR isolation.**

Auditing `n0-computer/iroh` (`a1947ee` — its modern `noq` QUIC-multipath, QAD/QNT, `EndpointHooks`, ALPN `Router`, and v3 relay architecture) alongside our actual Coax, Psionic, and OpenAgents source trees establishes **four decisive conclusions**:

1. **Iroh's core abstraction — dial-by-public-key (`EndpointId`) with bilateral accept hooks (`EndpointHooks`), ALPN protocol multiplexing (`Router`), automatic relay-to-direct-UDP path migration (`BiasedRttPathSelector`), and pluggable `AddressLookup` — unifies five currently fragmented OpenAgents networking silos** into one reusable `@coax/p2p` transport plane:
   - Untrusted Sandbox-to-Sandbox large-file & workspace snapshot P2P transfer (*"Brain coordinates, both sides accept"*, bypassing R2/Convex and staying 100% off Tailscale);
   - Agent Q's Non-Tailscale Cloud GPU E2EE Tunnel (closing a **concrete live gap** uncovered in this audit: Wave C4 `host-tunnel.coax` currently only probes UDP with a 36-byte `P2P1` ping/pong while keeping 100% of `HTUN_MSG_DATA` inference traffic on the WebSocket relay);
   - Psionic's Ch 188 `peer/link.coax` (currently simulated in-process wires only), Ch 196 `meshllm.coax` (live QUIC unbuilt), and Pylon W5 DiLoCo / `Snapshot A` / `Q-Inkling` / LoRA mesh transfer;
   - Multi-host 24/7 Agent Q `TB 4.1` & `git-bug` (`refs/bugs/*`) / `ATIF-v1.8` trace replication across Mac, Linux CUDA, and Spot Cloud GPU/TPU workers;
   - Unified Desktop ↔ Mobile ↔ Enrolled Fleet remote access (replacing fragmented Tailscale-only `:47109/:47110/:47119`, Convex fallback polling, and proposed WebRTC-over-SSH).
2. **Coax (`a189817`) ALREADY ships ~65% of the hard low-level transport & crypto primitives required to port `iroh`'s architecture natively:**
   - Dual-stack WAN UDP + multicast (`coax/lib/net/udp_wan.coax`), `#authority` reliable congestion-controlled UDP with SACK + LEDBAT + simultaneous SYN open (`coax/lib/bittorrent/utp.coax`), `#authority` BEP 55 holepunch (`holepunch.coax`), NAT-PMP/PCP (`nat_pmp.coax`), UPnP-IGD (`upnp_igd.coax`), Mainline DHT + **BEP 44 mutable Ed25519 records** (`dht_keep.coax` — the exact substrate of `iroh`'s Pkarr!), `#authority` **BEP 52 16 KiB SHA-256 Merkle verified streaming** (`merkle.coax`), WebSocket client/server (`ws.coax`, `ws_server.coax`), and full classical + **post-quantum cryptography** (`ed25519`, `x25519`, `ml_kem`, `ml_dsa`, `slh_dsa`, `chacha20_poly1305`, `xchacha20_poly1305`, `hkdf`).
3. **Verdict: Port `iroh`'s architectural concepts natively into `@coax/p2p` (`vendor/coax/coax/lib/p2p/`) + `#authority` Coax policies + Effect v4 TypeScript client parity — do NOT take Rust `iroh` crates as a mandatory Coax/Psionic runtime dependency.**
   - Coax-native porting obeys OpenAgents' systems-plane boundary (`MASTER_SPEC.md` §5.2), enables **`0`-surviving-mutant `#authority` verification** on admission/path-selection/rate-limit rules, upgrades `iroh`'s classical Ed25519/X25519 handshake to **hybrid Post-Quantum (`X25519 + ML-KEM-768` + optional `ML-DSA-65`/`SLH-DSA`)** matching `runtime/agent/q_pqc_evolution.coax`, and reuses our existing `BEP 52` PirateFace Merkle stack without duplicating hashes.
4. **Ship value in two clean horizons (zero multi-month QUIC-from-scratch stall):**
   - **Horizon 1 (`Waves P0–P4`, Immediate):** Build `@coax/p2p` over Coax's *existing* `ws_server.coax` (upgraded key-routed stateless relay v2) + `udp_wan.coax` + `#authority` `utp.coax` reliable encrypted streams + `nat_pmp`/`upnp_igd` + `BiasedRttPathSelector` + `#authority` `EndpointHooks` + ALPN `Router` + `BEP 52` verified blob streaming. This immediately ships real direct-UDP data migration for Cloud GPU Tunnels, Brain-coordinated Sandbox↔Sandbox P2P transfers, and real Psionic peer links in weeks rather than quarters.
   - **Horizon 2 (`Wave P5`, Medium-Term):** Plug an IETF QUIC Multipath + RFC 7250 Raw Public Key + QAD/QNT transport underneath the exact same `@coax/p2p` `Endpoint` / `Router` / `EndpointHooks` / `MappedAddrs` interface (either native Coax QUIC or a strictly bounded C-ABI QUIC framing adapter alongside OpenSSL 3) for zero head-of-line blocking across concurrent inference/tool/blob streams, WebTransport browser parity, and wire interop with `Mesh-LLM` (`psionic/lib/peer/meshllm.coax`).

---

## 1. Forensic Dissection of `n0-computer/iroh` (`a1947ee`)

Unlike older 2024-era articles about `iroh` (which describe single-path Quinn + Tailscale-derived Disco/STUN pings), current upstream `iroh` (`a1947ee`, 5 workspace crates: `iroh-base`, `iroh`, `iroh-relay`, `iroh-dns`, `iroh-dns-server`) has evolved into a remarkably clean **QUIC-multipath, key-addressed P2P transport fabric**. Every concept below was verified directly from source in `~/work/projects/repos/iroh`.

### 1.1 Workspace Crate Inventory & Core Primitives

| Crate | Canonical Source Files Audited | Load-Bearing Design Pattern |
| :--- | :--- | :--- |
| **`iroh-base`** | `endpoint_addr.rs`, `key.rs`, `relay_url.rs` | **`EndpointId`** = 32-byte Ed25519 public key (identity *is* address; zero IP-trust). **`EndpointAddr`** = `{ id: EndpointId, addrs: BTreeSet<TransportAddr> }` where `TransportAddr` is `Relay(RelayUrl) \| Ip(SocketAddr) \| Custom(CustomAddr { id: u64, data })` (with a 30-byte inline small-buffer optimization for `CustomAddrBytes` — zero heap alloc for Tor/BLE/custom transports). |
| **`iroh` — Endpoint & Auth** | `endpoint/hooks.rs`, `tls/verifier.rs`, `protocol.rs`, `endpoint/presets.rs` | **1. TLS 1.3 Raw Public Keys (RFC 7250):** `ServerCertificateVerifier` and `ClientCertificateVerifier` (`tls/verifier.rs:30–179`) disable TLS 1.2, reject intermediate certs, and check exact 12-byte ASN.1 Ed25519 SPKI prefix + 32-byte `EndpointId` equality — **zero Certificate Authorities, mutual cryptographic identity on every connection**.<br>**2. Bilateral `EndpointHooks` (`endpoint/hooks.rs:68–175`):** `before_connect(remote_addr, alpn) -> Accept \| Reject` (runs *before any packet is sent*) and `after_handshake(conn) -> Accept \| Reject { error_code, reason }` (runs on **both** incoming and outgoing connections once remote `EndpointId` and ALPN are cryptographically proven).<br>**3. ALPN `Router` + `IncomingFilter` (`protocol.rs:168–300`):** One `Endpoint` multiplexes arbitrary protocols by ALPN (`ProtocolHandler::{on_accepting, accept, shutdown}` supporting 0-RTT). Pre-handshake `IncomingFilter` returns `Accept \| Retry (QUIC RETRY DoS cost/source validation) \| Reject \| Ignore`. |
| **`iroh` — Multipath & Hole-Punching** | `socket/mapped_addrs.rs`, `socket/biased_rtt_path_selector.rs`, `socket/remote_map/remote_state.rs`, `socket/transports.rs` | **1. IPv6 ULA `MappedAddrs` (`mapped_addrs.rs:20–250`):** Assigns random-host-bit RFC 4193 IPv6 ULAs (`fd15:70a:510b:{0,1,3}::/64`) to virtualize `EndpointIdMappedAddr` (multi-path initial race), `RelayMappedAddr` (`(EndpointId, RelayUrl)`), and `CustomMappedAddr`, so the transport state machine treats IPv4, IPv6, Relay, and Custom transports identically.<br>**2. `BiasedRttPathSelector` (`biased_rtt_path_selector.rs:18–185`):** Separates `TransportType::Primary` (IPv4, IPv6 with `3 ms` RTT advantage, Custom) from `TransportType::Backup` (Relay). Always promotes `Backup -> Primary` immediately; within the same tier requires `>= 5 ms` (`RTT_SWITCHING_MIN`) improvement to prevent path flapping under jitter.<br>**3. QUIC-Native NAT Traversal (`RemoteStateActor`, `remote_state.rs:48–700`):** Replaces legacy out-of-band Disco with in-connection encrypted QNT candidate exchange (`n0_nat_traversal`: `ADD_ADDRESS` / `PUNCH_ME_NOW`), rate-limited to `HOLEPUNCH_ATTEMPTS_INTERVAL = 5 s` when candidates haven't changed, `UPGRADE_INTERVAL = 60 s` periodic upgrades, `GOOD_ENOUGH_LATENCY = 10 ms` skip threshold, and immediate path-ping + holepunch re-trigger on `NetworkChange { is_major: true }`. |
| **`iroh` — Network Probing & Discovery** | `net_report.rs`, `address_lookup.rs`, `portmapper.rs` | **1. `NetReport` + QUIC Address Discovery (`QAD`, `net_report.rs:88–230`):** Probes relays over both QUIC (`ALPN /iroh-qad/0`, `send_observed_address_reports(true)`) and HTTPS (`/ping`, `/generate_204` captive-portal detection) to learn reflexive IPv4/IPv6 addresses, NAT mapping variation, and lowest-RTT home relay — falling back cleanly to HTTPS probes on UDP-blocked networks.<br>**2. Pluggable `AddressLookup` + `AddrFilter` (`address_lookup.rs:132–195`):** Composes multiple discovery backends concurrently (`MemoryLookup` for out-of-band coordinator injection, `PkarrPublisher`/`PkarrResolver`, `DnsAddressLookup`, optional mDNS/Mainline DHT) wrapped in `FilteredAddressLookup` (`AddrFilter::relay_only()` hides local/private IPs from public directories). |
| **`iroh-relay`** | `protos/handshake.rs`, `protos/relay.rs`, `server.rs`, `quic.rs` | **1. Stateless Key-Routed WebSocket Datagram Relay (`server.rs:12–185`):** Routes opaque encrypted datagrams strictly by 32-byte `EndpointId` (`/relay`), plus `/ping`, `/generate_204`, and a companion QAD QUIC listener (`quic.rs:97–120`, `max_concurrent_uni/bidi_streams = 0`).<br>**2. Hardened Relay Handshake v3 (`protos/handshake.rs:1–250`):** Two auth paths: (a) **0-RTT TLS keying material** (`RFC 5705` `ExportKeyingMaterial` signed by client `SecretKey`, zero extra RTT), and (b) **URL-bound Challenge-Response v3** (`blake3::Hasher::new_derive_key("iroh-relay handshake v3 challenge signature").update(challenge).update(relay_url)` — preventing a malicious relay from forwarding another relay's challenge and replaying the signature!).<br>**3. Operational Frame Hygiene (`protos/relay.rs:70–250`):** Datagram batching (`segment_size`, GSO/GRO-friendly), `EndpointGone(EndpointId)` immediate peer-disconnect notification, `Status::{Healthy, SameEndpointIdConnected, RateLimited}`, `Restarting { reconnect_in, try_for }` jittered drain, per-client send queue cap (`512`), and pluggable `DynAccessControl` + per-endpoint rate limits. |
| **`iroh-dns` / `iroh-dns-server`** | `iroh-dns/src/endpoint_info.rs`, `pkarr.rs` | Encodes prioritized `EndpointData` (`relay=<url>`, `addr=<ip:port> ...`, optional `user_data`) into **BEP 44 signed Pkarr DNS packets** (`_iroh.<z32-endpoint-id>.<origin> TXT`), allowing zero-account global resolution via standard DNS or Mainline DHT. |

### 1.2 Why `iroh` Enables the "Untrusted Sandboxes Off Tailscale" Pattern

In the Tempo architecture (`@zhygis`, Dec 7 2026):
- **Problem:** Harness sandboxes execute untrusted model/user code. Putting untrusted compute onto the operator's Tailscale tailnet expands lateral-movement blast radius; keeping sandboxes off Tailscale normally forces large repo bundles, build artifacts, and workspace checkpoints to bounce through R2 / S3 / Postgres (`2×` WAN bandwidth + cloud egress fees + storage bloat + latency).
- **Iroh's solution:**
  1. **Zero mesh membership:** Sandbox A and Sandbox B never join any shared VPN/subnet. Each generates an ephemeral `EndpointId` (Ed25519 keypair) on boot.
  2. **Brain-mediated bilateral consent:** The trusted Coordinator ("Brain") knows which two sandboxes need to exchange an artifact, sends Sandbox A's `EndpointAddr` + transfer permit to Sandbox B and vice versa (via `MemoryLookup` — **zero public DNS/Pkarr/DHT exposure**!).
  3. **Cryptographic dual-accept (`EndpointHooks`):** Both sides enforce `before_connect` and `after_handshake`: only the exact Brain-authorized peer `EndpointId`, ALPN, and transfer token are accepted; every other connection is rejected immediately.
  4. **Instant relay start → automatic direct P2P upgrade:** Data starts flowing in milliseconds via a zero-knowledge stateless relay and upgrades seamlessly to direct UDP hole-punched P2P (zero R2/DB bounce!), falling back transparently if NAT blocks UDP.

---

## 2. Ground-Truth Audit of OpenAgents, Coax & Psionic Today

Before proposing any port, we inspected the actual shipped networking, tunnel, swarm, and peer code on `origin/main` (`f20b6d4f11`), `coax` (`a189817`), and `psionic` (`6eafab30`).

### 2.1 Five Fragmented Networking Silos & Concrete Live Gaps

| # | Existing OpenAgents / Psionic Surface | Canonical Files Audited | What Works Today | Exact Architectural Gaps & Failure Modes Caught |
| :-: | :--- | :--- | :--- | :--- |
| **1** | **Non-Tailscale Cloud GPU E2EE Tunnel** *(Agent Q Waves C0–C4)* | `apps/daemon/host-tunnel.coax`, `apps/daemon/infer-tunnel-relay.coax`, `packages/agent/src/q/remoteTunnelTransport.ts`, `runtime/agent/q_split_routing.coax` | Live Mac↔GCP Pro 6000 E2EE (`X25519 + HKDF-SHA256 + ChaCha20-Poly1305`), 2-phase Claim-and-Pin (`oat1_`), `--zdr`, `TDX`/`SEV-SNP` `report_data` binding, `153.3 tok/s`, `< 30 ms` `CANCEL_STREAM` (`cloud-gpu-tunnel-receipt.md`). | **CRITICAL LIVE GAP (`host-tunnel.coax:84–92, 968–1005, 1077–1089` & `remoteTunnelTransport.ts:668–710`):** Wave C4's `P2P_OFFER` / `P2P_ANSWER` **only verifies a 36-byte `P2P1 \|\| HMAC` UDP ping/pong probe** (`sess[0].p2p_verified = true`). **100% of `HTUN_MSG_DATA` streams (`REQ_HEAD`/`REQ_BODY`/`RESP_HEAD`/`RESP_BODY`) remain pinned on the WebSocket relay (`relay_conn_send_binary`)**! Additionally: (a) `--p2p-advertise-ip` defaults to `"127.0.0.1"` (`host-tunnel.coax:793`) with zero reflexive address discovery; (b) `infer-tunnel-relay.coax:17` caps at `IR_MAX_SLOTS = 32` 1:1 `sid` pairs with no key-addressed routing, no URL-bound auth, no rate limits, no `EndpointGone`/`Restarting` frames, and no datagram batching; (c) handshake uses classical `X25519` only (`ML-KEM-768` from `CLOUD_GPU_TUNNEL_SPEC.md` §4.1 not yet mixed into KDF). |
| **2** | **OpenAgents Pro & Slack Agent Sandboxes** *(Waves S2–S8)* | `docs/pro/README.md`, `docs/pro/SLACK_AGENT_SPEC.md` (§5, §6, §15), `apps/web/confect/`, `runtime/cloud/agent-proxy-policy.coax` | Ephemeral `world.cloud-boat` sandboxes (`0` secrets), `#authority` Agent Proxy, `/mnt/session/outputs/` → `/v1/files` (`workspaceFiles`), prewarmed `profile_hash` workspace recipes, `@teammate` ACP `consult_read`, up to 8 child agents (`startAgent`). | **No P2P data plane between untrusted compute sandboxes or between Cloud Sandboxes and Self-Hosted Enrolled Agent Q hosts.** Transferring prewarmed multi-repo workspace snapshots, large build caches, `ATIF-v1.8` traces, `$demo-video` MP4 renders, or child-sandbox outputs between sandboxes/hosts must either bounce through Convex / object storage or fail when nodes are not on the same Tailscale tailnet. |
| **3** | **Split Inference & Enrolled Host Tailscale Fleet** *(Agent Q Waves S0–S5)* | `apps/daemon/host-tailnet.coax`, `apps/daemon/host-infer.coax`, `apps/daemon/host-workspace.coax`, `apps/daemon/host-fleet.coax` | Live macOS↔`coderos-4080` Tailscale split inference (`:47110`), remote workspace RPC (`:47119`), and daemon control (`:47109`) with `ht_srv_admit_peer` (`tailscale whois` same-owner untagged), `NIP-HOST` grants, `99.1%` Snapshot B hit, `53.4 ms` cancel (`split-inference-receipt.md`). | **Hard-coupled to three separate TCP ports and Tailscale account membership** (`ht_srv_is_tailnet_v4` / `tailscale whois`). Cannot connect a teammate's enrolled Mac/Linux box across different org Tailscale accounts, cannot connect iOS/Android cleanly without Tailscale installed on the phone (`2026-11-22-mobile-antigravity-over-tailscale-audit.md`), and falls back to slower Convex HTTP relay polling (`DesktopHostHub`) rather than direct P2P hole-punching. |
| **4** | **Psionic Peer Links, Mesh-LLM & Pylon W5 DiLoCo** | `vendor/psionic/psionic/lib/peer/{link,meshllm,training-window,executor-release}.coax`, `psionic/lib/pylon/{beacon,relays}.coax` | `#authority` `executor-release.v2` (`BIP-340 + SLH-DSA/ML-DSA-65`), `sealed-file.v2` (`X25519 + ML-KEM-768`), 4-node Pylon W5 DiLoCo Byzantine-trimmed aggregation (`q5-pqc-mesh-desktop-receipt.md`), Ch 188 `PpSession` (`XChaCha20-Poly1305` directional keys). | **`peer/link.coax:1–120` (Ch 188) is explicitly an in-process simulated wire (`PpWire`, `PP_TEXT_MAX = 4096`, `0` sockets, no NAT traversal).** **`peer/meshllm.coax:12–13` (Ch 196) explicitly notes:** *"decoding protobuf gossip and speaking QUIC to a live node are not built."* Moving `Snapshot A` (`~68–100 MiB`), DiLoCo gradient deltas, `rank-8 LoRA` weights, `Q-Inkling` (`36 MiB–1.98 GiB`) checkpoints, and `NIP-OPT` receipts between heterogeneous GPU/TPU/Mac nodes has no live P2P streaming transport outside public `BEP 52` torrents. |
| **5** | **BitTorrent v1+v2 (`BEP 52`) Model Swarm** | `runtime/local/torrent-swarm-engine.coax`, `vendor/coax/coax/lib/bittorrent/*.coax` | 4,492-LOC pure-Coax `BEP 52` + HF `Range` co-scheduler, 16/17 pinned models indexed on PirateFace, live `27 ms` P2P loopback fetch (`q5-pqc-mesh-desktop-receipt.md`), `#authority` `utp`, `merkle`, `nat_pmp`, `upnp_igd`, `dht_keep`, `holepunch`. | Built specifically for **public BitTorrent swarms** (unauthenticated peers, BitTorrent peer-wire framing, no bilateral private transfer authorization, no ALPN RPC/SSE multiplexing, no stateless WebSocket relay fallback when corporate/cloud NAT blocks UDP). |

### 2.2 The Hidden Accelerator: Coax (`a189817`) Already Ships ~65% of the Low-Level Building Blocks!

Auditing `OpenAgentsInc/coax @ a189817` revealed a massive strategic advantage — we do **not** start from zero:

| Low-Level Primitive Needed for an Iroh-Style P2P Fabric | Already Shipped in `coax @ a189817`? | Exact File & Capability |
| :--- | :---: | :--- |
| **Dual-stack WAN UDP sockets + multicast + DNS resolve** | **YES** | `coax/lib/net/udp_wan.coax` (`cxudp2_bind`, `udp_send_ep`, `udp_recv_ep`, IPv4/IPv6) |
| **Reliable congestion-controlled UDP stream (SACK + simultaneous open)** | **YES (`#authority`)** | `coax/lib/bittorrent/utp.coax` (BEP 29 uTP v1, SACK fast retransmit, LEDBAT delay-based CC, simultaneous SYN open, shared-socket UDP demux) |
| **Router NAT port mapping (NAT-PMP / PCP / UPnP-IGD)** | **YES** | `coax/lib/bittorrent/nat_pmp.coax` + `upnp_igd.coax` (direct counterpart to `iroh/src/portmapper.rs`!) |
| **UDP hole-punching state machine** | **YES (`#authority`)** | `coax/lib/bittorrent/holepunch.coax` (BEP 55 initiator/target/rendezvous state machine) |
| **BEP 44 Mutable Ed25519 DHT Records (Pkarr's substrate!)** | **YES** | `coax/lib/bittorrent/dht.coax` + `dht_keep.coax` (Mainline DHT + signed BEP 44 records) |
| **Streaming 16 KiB Merkle-Tree Verified Blob Hashing & Proofs** | **YES (`#authority`)** | `coax/lib/bittorrent/merkle.coax` (1.3 KiB stack streaming SHA-256 Merkle root + sibling proof verifier) |
| **WebSocket Client & Server + TLS** | **YES** | `coax/lib/net/ws.coax`, `ws_server.coax`, `relay_conn.coax`, `coax/platform/tls-native.c` |
| **Ed25519, X25519, HKDF, ChaCha20/XChaCha20-Poly1305, CBOR** | **YES** | `coax/lib/crypto/{ed25519,x25519,hkdf,chacha20_poly1305,xchacha20_poly1305,cbor}.coax` |
| **Post-Quantum KEM & Signatures (Exceeds upstream `iroh`!)** | **YES (`0` mutants)** | `coax/lib/crypto/{ml_kem,ml_dsa,slh_dsa}.coax` (FIPS 203/204/205!) |
| **Missing pieces to port from `iroh`** | **NO (Target of this port)** | 1. Unified `EndpointId` / `EndpointAddr` / `MappedAddrs`<br>2. `#authority` `EndpointHooks` (`before_connect`, `after_handshake`) + `IncomingFilter`<br>3. `#authority` `BiasedRttPathSelector` (`Primary` vs `Backup`, `5 ms` stickiness) + live Relay↔UDP data migration<br>4. Key-routed Stateless Relay v2 (URL-bound challenge v3, `EndpointGone`, `Status`, `Restarting`, datagram batching, reflexive UDP echo/QAD)<br>5. ALPN `Router` + `ProtocolHandler` multiplexing<br>6. Pluggable `AddressLookup` + `AddrFilter`<br>7. Horizon-2: Native QUIC Multipath / RFC 7250 RPK + optional `BLAKE3`/Bao |

---

## 3. Concept-by-Concept Port Decision Matrix

Every architectural concept from `n0-computer/iroh` evaluated against OpenAgents' Coax/Psionic/Effect v4 stack (`MASTER_SPEC.md` §5.2 Five-Question Placement Rule):

| # | `iroh` Concept & Source | Verdict | Target Location(s) | Concrete Adaptation & OpenAgents Upgrade | Priority |
| :-: | :--- | :---: | :--- | :--- | :---: |
| **1** | **Dial-by-`EndpointId` + `EndpointAddr` (`Relay \| Ip \| Custom`)**<br>(`iroh-base/src/endpoint_addr.rs`) | **ADOPT + UPGRADE** | `coax/lib/p2p/endpoint_addr.coax`<br>`protocols/proto/p2p/endpoint-addr-v1.json`<br>`packages/shared/src/p2p-endpoint.ts` | Use 32-byte Ed25519 `EndpointId` (compatible with `NIP-HOST` / `BEP 44`), plus optional **PQ key-binding digest** (`ml_kem_768_pk_sha256` / `ml_dsa_65_pk_sha256`) so `EndpointAddr` supports HNDL closure without bloating classical IDs. Keep `CustomAddr { id: u64, data }` for `vsock` (Cowork/Micro-VM), `tailnet`, and `ble`. | **P0** |
| **2** | **Bilateral `EndpointHooks` (`before_connect`, `after_handshake`) + `IncomingFilter`**<br>(`iroh/src/endpoint/hooks.rs`, `protocol.rs`) | **ADOPT + UPGRADE (`#authority`)** | `coax/lib/p2p/hooks_policy.coax` (`#authority`)<br>`runtime/cloud/sandbox-p2p-policy.coax` (`#authority`) | **Headline security win.** Compile admission predicates as **`#authority` Coax (`0` surviving mutants)** rather than ad-hoc app callbacks. Enforce: (a) Brain-signed bilateral `TransferPermit` (both Sandbox A and Sandbox B must verify peer `EndpointId`, `alpn`, `max_bytes`, `exp_ms`, and `blob_root` in `before_connect` + `after_handshake`), (b) `clean` vs `tainted` session ceiling, and (c) pre-handshake `IncomingFilter` (`Accept \| Retry \| Reject \| Ignore`) against DoS. | **P0** |
| **3** | **Key-Routed Stateless Relay v2 (URL-Bound Challenge v3, `EndpointGone`, `Status`, `Restarting`, Batched Datagrams)**<br>(`iroh-relay/src/protos/{handshake,relay}.rs`, `server.rs`) | **ADOPT + UPGRADE** | `apps/daemon/p2p-relay.coax` *(evolves `infer-tunnel-relay.coax`)*<br>`coax/lib/p2p/relay_proto.coax` | Upgrade `infer-tunnel-relay.coax` from 32-slot 1:1 `sid` pairing to an `EndpointId`-routed stateless relay (still zero-DB, zero-payload-log!). Port **v3 URL-bound challenge signing** (`domain_sep \|\| challenge \|\| relay_url`, using `SHA-256` or `BLAKE3`) to kill cross-relay challenge-forwarding attacks, `EndpointGone` instant teardown, `Status::{Healthy, SameEndpointIdConnected, RateLimited}`, `Restarting { reconnect_in, try_for }`, datagram batching (`segment_size`), pluggable `#authority` `AccessControl`, and a companion **reflexive UDP echo/QAD probe port** on the relay! | **P0** |
| **4** | **`BiasedRttPathSelector` + Live Relay ↔ Direct-UDP Migration**<br>(`iroh/src/socket/biased_rtt_path_selector.rs`, `remote_state.rs`) | **ADOPT (`#authority`)** | `coax/lib/p2p/path_selector.coax` (`#authority`)<br>`coax/lib/p2p/endpoint_actor.coax` | Make path selection a **pure `#authority` Coax state machine (`0` surviving mutants)**: `Primary` (IPv4/IPv6/Custom, `3 ms` IPv6 bias) strictly beats `Backup` (Relay); same-tier switch requires `>= 5 ms` (`RTT_SWITCHING_MIN`) gain; `GOOD_ENOUGH_LATENCY = 10 ms` skips unnecessary holepunches; `HOLEPUNCH_ATTEMPTS_INTERVAL = 5 s` prevents NAT-table floods. Immediately fixes Wave C4 `host-tunnel.coax` so real `HTUN_MSG_DATA` streams actually move off the WS relay onto direct encrypted UDP (`utp.coax`)! | **P0** |
| **5** | **ALPN `Router` + `ProtocolHandler` Multiplexing**<br>(`iroh/src/protocol.rs`) | **ADOPT** | `coax/lib/p2p/alpn_router.coax`<br>`apps/daemon/host.coax` | Replace three separate Tailscale ports (`47109` control, `47110` infer, `47119` workspace) + separate tunnel binary with **one unified `Endpoint` + ALPN `Router`** dispatching `/openagents/infer/1`, `/openagents/blob/1`, `/openagents/workspace/1`, `/openagents/acp/1`, `/openagents/pylon-diloco/1`, `/openagents/git-sync/1`, and `/openagents/host-ctl/1`. | **P1** |
| **6** | **Reflexive Address Discovery & `NetReport` (QAD + HTTPS `/ping` + `/generate_204` + Portmapper)**<br>(`iroh/src/net_report.rs`, `portmapper.rs`) | **ADOPT** | `coax/lib/p2p/net_report.coax` *(reuses `nat_pmp.coax`, `upnp_igd.coax`, `udp_wan.coax`)* | Eliminates `host-tunnel.coax`'s manual `--p2p-advertise-ip` flag. Probes configured relays on both UDP (reflexive IP:port + NAT mapping stability across 2 relays) and HTTPS (`/ping` RTT + `/generate_204` captive-portal check), while reusing Coax's existing `nat_pmp.coax` and `upnp_igd.coax` for residential/office routers. | **P1** |
| **7** | **Pluggable `AddressLookup` + `AddrFilter` (`Memory`, `Tailnet`, `Nostr`, `Pkarr/BEP-44`)**<br>(`iroh/src/address_lookup.rs`, `iroh-dns/`) | **ADOPT + ADAPT** | `coax/lib/p2p/addr_lookup.coax`<br>`packages/agent/src/p2p/addressLookup.ts` | Unify all OpenAgents discovery tiers behind one composable lookup chain with `AddrFilter` privacy controls: (1) **`MemoryLookup`** (Brain-injected ephemeral addresses for untrusted sandboxes — zero public leak!), (2) **`TailnetLookup`** (existing Tier-1 `tailscale status --json`), (3) **`NostrLookup`** (`NIP-HOST` / `NIP-PYLON` signed events), and (4) **`PkarrBep44Lookup`** (reusing Coax's existing `coax/lib/bittorrent/dht_keep.coax` BEP 44!). | **P1** |
| **8** | **Verified Streaming Content-Addressed Blobs (`iroh-blobs` / `BLAKE3` Bao vs. `BEP 52` SHA-256 Merkle)**<br>(`iroh` ecosystem) | **ADAPT (Reuse `BEP 52` First; Add `BLAKE3` Optional)** | `coax/lib/p2p/blob_stream.coax` *(reuses `coax/lib/bittorrent/merkle.coax`)*<br>`coax/lib/crypto/blake3.coax` *(Phase P5)* | **Critical nuance:** OpenAgents ALREADY ships `#authority` `BEP 52` 16 KiB SHA-256 Merkle verified streaming (`coax/lib/bittorrent/merkle.coax`, 1.3 KiB stack, hardware SHA-256) and pins 16/17 PirateFace models by SHA-256 (`2026-12-04-pirateface-model-distribution-audit.md`). **Phase P3 should run BEP 52 16 KiB Merkle verified range streaming over `/openagents/blob/1` immediately** (zero hash migration, instant compatibility with `~/.openagents/models/`, `executor-release.v2`, and `Snapshot A`). Add `BLAKE3` + Bao outboard streaming in `P5` only if benchmarks show SHA-256 bottlenecks ephemeral sandbox tarball hashing (`> 2 GB/s` NVMe) or if direct `iroh-blobs` ecosystem interop is needed. | **P1** |
| **9** | **Hybrid Post-Quantum Key Exchange (`X25519 + ML-KEM-768`) Inside P2P Handshake** | **UPGRADE OVER `iroh`** | `coax/lib/p2p/handshake_pqc.coax`<br>`apps/daemon/host-tunnel.coax` | Upstream `iroh` uses classical Ed25519 + TLS 1.3 X25519 only (`tls/verifier.rs`). OpenAgents Phase Q5 (`q_pqc_evolution.coax`) already ships `0`-mutant `ml_kem.coax`, `ml_dsa.coax`, and `slh_dsa.coax`. Mix `ML-KEM-768` shared secret into the `HKDF-SHA256` tunnel/P2P session KDF so relayed/direct ciphertexts are HNDL-immune against quantum recording adversaries today. | **P1** |
| **10** | **QUIC Multipath + RFC 7250 Raw Public Keys + QNT (`noq`) + `MappedAddrs` ULA Virtualization**<br>(`iroh/src/socket/mapped_addrs.rs`, `tls/verifier.rs`) | **DEFER TO HORIZON 2 (`Wave P5`)** | `coax/lib/p2p/mapped_addrs.coax`<br>`coax/lib/p2p/transport_quic.coax` | Implementing full RFC 9000 QUIC + Multipath + TLS 1.3 RPK from scratch in Coax is a multi-month project that should **not** block Horizon-1 shipping. In Horizon 1 (`P0–P4`), multiplex encrypted streams over Coax's existing `utp.coax` (reliable SACK+LEDBAT UDP) + upgraded WS relay behind the **exact same `Endpoint`/`Connection`/`Stream` API**. In Horizon 2 (`P5`), swap in QUIC Multipath (native Coax QUIC or bounded C-ABI `quiche`/OpenSSL 3 QUIC at the approved TLS platform boundary) for zero head-of-line blocking, browser WebTransport, and `Mesh-LLM` QUIC interop. | **P2** |
| **11** | **Public `n0.computer` Relays & `dns.iroh.link` Default Preset (`presets::N0`)** | **REJECT AS DEFAULT** | N/A | OpenAgents must NEVER hardcode third-party `n0.computer` relays or `dns.iroh.link` as default infrastructure for enterprise/ZDR/sovereign workloads. Default to **self-hostable pure-Coax `openagents-relay`** (1 container, zero DB, `Dockerfile.infer-relay`) and Brain/Nostr/Tailnet lookup, while allowing operators to configure custom relay maps. | **Reject** |
| **12** | **Wrapping Rust `iroh` Crates Directly Inside Coax/Psionic Binaries (`iroh-ffi`)** | **REJECT FOR CORE (Benchmark/Interop Fixture Only)** | `evals/` only (optional) | Pulling `iroh` + `noq` + `rustls` + `tokio` into `openagents-host` / `psionic` adds a Rust/Cargo cross-compilation matrix across macOS/Linux/Windows/iOS/Android, violates Coax's zero-external-runtime systems plane (`MASTER_SPEC.md` §5.1), prevents `coax mutate` `0`-survivor `#authority` proofs on admission/routing, and blocks `ML-KEM-768` hybrid handshake integration. Keeping `iroh` cloned in `~/work/projects/repos/iroh` strictly as a design reference and optional perf benchmark baseline is cleaner and faster long-term. | **Reject** |

---

## 4. Concrete Architectural Unlocks Across OpenAgents Pro, Agent Q & Psionic

### 4.1 OpenAgents Pro & Slack Agent: Bilateral Untrusted Sandbox-to-Sandbox P2P Transfers (*"Brain Coordinates, Both Sides Accept"*)

This directly solves the **Tempo pattern** for OpenAgents Pro (`docs/pro/README.md`, `docs/pro/SLACK_AGENT_SPEC.md` §5, §6, §15):

- **Workloads currently bottlenecked by R2 / Convex / DB bounce:**
  1. **Prewarmed Workspace Snapshots & Multi-Repo Checkouts (`SLACK_AGENT_SPEC.md` §15.1):** Moving a `1–8 GB` warm repo + `node_modules` / `target/` / `.coax` build cache from a warm builder sandbox to a newly spawned thread sandbox (`world.cloud-boat`) or child agent (`startAgent`).
  2. **Child-Agent Artifact & Patch Handoff:** Transferring large generated datasets, `$demo-video` Remotion MP4 renders, Playwright visual QA captures, or binary build outputs between sibling sandboxes without uploading/re-downloading through cloud object storage.
  3. **Cloud Sandbox ↔ Self-Hosted Enrolled Agent Q Host (`envKind: "cloud"` ↔ `envKind: "self_hosted"`):** Moving large `/mnt/session/outputs/` artifacts, `ATIF-v1.8` traces, or git packfiles directly between an ephemeral cloud sandbox and a customer's on-prem Mac Studio / Linux GPU host **without ever admitting the cloud sandbox onto the customer's Tailscale network**.

```mermaid
sequenceDiagram
    participant SA as "Sandbox A (Untrusted Compute · Off Tailscale)\nEphemeral EndpointId A"
    participant B as "Brain (OpenAgents Pro / SessionHub)\n#authority Transfer Coordinator"
    participant SB as "Sandbox B (Untrusted Compute · Off Tailscale)\nEphemeral EndpointId B"
    participant R as "Stateless Coax P2P Relay\n(Zero DB · Ciphertext Only)"

    Note over SA,SB: Neither sandbox is on Tailscale; both hold ZERO cloud/R2 secrets
    SA->>B: "Publish blob manifest { root: bep52_sha256, bytes, epAddrA }"
    B->>B: "#authority sandbox-p2p-policy.coax:\nCheck same project/session, taint ceiling, size/TTL cap"
    B->>SA: "Signed TransferPermit_A { permitId, peer: B, role: send, root, maxBytes, expMs }"
    B->>SB: "Signed TransferPermit_B { permitId, peer: A, role: recv, root, maxBytes, expMs, epAddrA }"

    Note over SA,SB: Both sides load peer EndpointAddr into MemoryLookup (0 public DNS/DHT!)
    SB->>R: "Connect via Relay (alpn=/openagents/blob/1, X25519+ML-KEM-768)"
    R-->>SA: "Forward opaque ciphertext frames"
    SA->>SA: "#authority after_handshake hook: verify peer == B & valid TransferPermit_A"
    SB->>SB: "#authority after_handshake hook: verify peer == A & valid TransferPermit_B"

    par Simultaneous Hole-Punch & Verified Blob Stream
        SA-->>SB: "Stream BEP 52 16 KiB Merkle-verified blocks (starts via Relay in <50ms)"
        SA<<-->>SB: "QAD/UDP hole-punch -> BiasedRttPathSelector promotes Direct UDP!"
    end

    Note over SA,SB: Multi-GB transfer completes P2P with 0 bytes touching R2 or Convex DB
    SB->>B: "Signed TransferReceipt { permitId, root, bytesVerified, path: direct_udp }"
```

**Why this is strictly stronger than raw `iroh` alone:**
- **Zero-secret sandboxes preserved (`SLACK_AGENT_SPEC.md` §6.1):** Neither sandbox holds R2/S3 credentials, DB tokens, or Tailscale keys — only a short-lived (`<= 5 min`), single-blob, single-peer `#authority` `TransferPermit` signed by the Brain.
- **Cryptographic bilateral enforcement:** Even if Sandbox A is compromised by prompt injection and tries to dial Sandbox C (another tenant's sandbox), Sandbox A's `before_connect` fails AND Sandbox C's `after_handshake` rejects immediately because neither holds a Brain-signed `TransferPermit` matching `(peer_endpoint_id, permit_id, alpn)`.
- **Chunk-level integrity (`BEP 52`):** If compromised Sandbox A sends a single corrupt 16 KiB block, Sandbox B's `coax/lib/bittorrent/merkle.coax` rejects it immediately before writing to disk — never waiting for a 4 GB transfer to finish.

### 4.2 Agent Q Non-Tailscale Cloud GPU Tunnel (`CLOUD_GPU_TUNNEL_SPEC.md`): Closing the Wave C4 Direct-UDP Data Gap

Our forensic audit of `apps/daemon/host-tunnel.coax` (`L84–92`, `L1077–1089`) and `packages/agent/src/q/remoteTunnelTransport.ts` (`L668–710`) proved that Wave C4's `direct_udp` currently **verifies reachability via a 36-byte `P2P1` ping/pong but leaves 100% of inference traffic on the WebSocket relay**.

Porting four `iroh` primitives into `host-tunnel.coax` + `remoteTunnelTransport.ts` (as **Wave C5 / P1–P2**) turns that probe into a production multipath data plane:

1. **Automatic Reflexive Address Discovery (Killing `--p2p-advertise-ip`):** Add a lightweight UDP echo/QAD listener on `infer-tunnel-relay.coax` (same host, UDP port `47120`). Both the Cloud GPU VM and Mac send a signed 24-byte probe and learn their exact public reflexive `(ip, port)` and NAT mapping behavior automatically.
2. **Real Direct-UDP Data Plane Over `#authority` `utp.coax`:** Once `P2P_OFFER` / `P2P_ANSWER` exchanges reflexive + local candidates and simultaneous UDP hole-punching succeeds, carry the **exact same ChaCha20-Poly1305 AEAD `HTUN_MSG_DATA` frames** over a reliable, congestion-controlled `utp.coax` stream (eliminating double-TLS + relay-hop latency on WAN TTFT and multi-MB `/v1/workspace-context` + vision image uploads!).
3. **Seamless Relay ↔ Direct-UDP Path Selection (`BiasedRttPathSelector`):**
   - Connection starts **instantly on Turn 0 over the WebSocket relay** (`0 ms` hole-punch delay before first token!).
   - Background hole-punch upgrades active streams to `Primary (Direct UDP)` as soon as a direct path validates; if NAT times out or Mac Wi-Fi roams, the `Backup (Relay)` path stays warm and takes over without dropping an active SSE token stream or breaking `Snapshot B`!
   - Out-of-band **`CANCEL_STREAM (0x05)`** is sent on **both** the active direct UDP path and the warm relay path (first-arrival wins, deduped by `requestId`), guaranteeing `< 25 ms` remote CUDA steer abort even during path transition.
4. **Hybrid `X25519 + ML-KEM-768` Upgrade:** Mix `coax/lib/crypto/ml_kem.coax` encapsulation into Phase 1 `CLAIM_REQ` / `CLAIM_OK` so Cloud GPU prompts and workspace code snippets are HNDL-immune even over public relays.

### 4.3 Psionic (`vendor/psionic/`): Bringing Ch 188 `peer/link.coax`, Ch 196 `meshllm.coax`, Pylon W5 DiLoCo & `Q-Inkling` Distribution Live

Reading `docs/agent-q/AGENTIC_PRETRAINING_SPEC.md`, `TERMINAL_BENCH_HILLCLIMBING_SPEC.md`, and `vendor/psionic/psionic/lib/peer/{link,meshllm}.coax` reveals four immediate Psionic unlocks from `@coax/p2p`:

| Psionic / Agent Q ML Workload | Typical Payload Size | Why `@coax/p2p` Unlocks It |
| :--- | :---: | :--- |
| **Ch 188 Encrypted Peer Links (`psionic/lib/peer/link.coax`)** | `4 KiB – 16 MiB` frames | Upgrades `PpWire` from in-process test simulation to real WAN NAT-traversing `@coax/p2p` connections carrying Psionic's `XChaCha20-Poly1305` / `X25519+ML-KEM-768` lanes over direct UDP or stateless relay. |
| **Pylon W5 DiLoCo Outer-Gradient Windows (`q5-pqc-mesh-desktop-receipt.md`)** | `20 MiB – 500 MiB` per window | Participating M5 Max, RTX 4080/5090, and Spot Cloud GPUs exchange signed, Byzantine-checked DiLoCo weight deltas directly P2P over `/openagents/pylon-diloco/1` without needing all contributors on one Tailnet or paying cloud egress. |
| **`Snapshot A` Prefix Checkpoints, `rank-8 LoRA` Adapters, Class-E Cores & `Q-Inkling` (`23M–905M`)** | `100 KiB – 1.98 GiB` | After training `Q-Inkling-23M/103M/341M/905M` or `H2_ROUTING_ONLY` LoRAs (`AGENTIC_PRETRAINING_SPEC.md` Waves `AP1–AP4`), private team nodes sync PQ-signed `executor-release.v2` artifacts over `/openagents/blob/1` (`BEP 52` Merkle-verified) before or without publishing to public PirateFace swarms. |
| **24/7 Multi-Host `TB 4.1` & `Pumpkin` `git-bug` Speedrun Swarms (`TERMINAL_BENCH_HILLCLIMBING_SPEC.md` §6.4)** | `50 KiB – 200 MiB` (`refs/bugs/*`, `ATIF-v1.8` traces, git packs) | Heterogeneous swarms spanning macOS M5 Max, `coderos-4080`, and ephemeral Spot Cloud GPUs replicate `git-bug` issues, `experiment_ledger.jsonl` receipts, `NIP-OPT` records, and decontaminated `ATIF-v1.8` traces over `/openagents/git-sync/1` with zero central SaaS tracker. |
| **Ch 196 `Mesh-LLM` Live Interop (`psionic/lib/peer/meshllm.coax`)** | Control gossip + `/systemone` RPC | Horizon 2 (`Wave P5`) QUIC transport + ALPN multiplexing directly resolves Ch 196's explicit unbuilt gap (*"speaking QUIC to a live node are not built"*). |

### 4.4 Unified Desktop ↔ Mobile ↔ Enrolled Fleet & `@teammate` ACP Consultation

Today, connecting **OpenAgents iOS / Android** or a teammate's **Enrolled Desktop (`consult_read` ACP)** to a workstation requires either:
- Same-owner Tailscale (`host-tailnet.coax`, port `47109`/`47110`/`47119`), which breaks across different teammates' Tailscale accounts and requires installing/signing into Tailscale on mobile; OR
- Cloud relay polling via `DesktopHostHub` (Convex), which adds latency and routes traffic through SaaS servers; OR
- Pine's separate WebRTC-over-SSH + Cloudflare Durable Object signaling stack (`docs/research/pine/09`).

With `@coax/p2p` embedded into `openagents-host` (`apps/daemon/host.coax`) and bridged via Effect v4 on Desktop/Web/iOS/Android:
- **One `EndpointId` per host, one ALPN `Router`:**
  - `/openagents/infer/1` — Split Inference (`QLlmRoute`)
  - `/openagents/workspace/1` — Remote Execution World (`world.remote-host` `FsRead/Write/Edit/Glob/Grep/StepZeroProbe/StartExec`)
  - `/openagents/acp/1` — `@teammate` peer agent consultation (`consult_read` + `DisclosurePolicy` verified in `#authority` `after_handshake`)
  - `/openagents/host-ctl/1` — Desktop ↔ Mobile live session streaming, approvals, and `QuitScope` reattach
  - `/openagents/blob/1` — Bilateral verified large-file / workspace-snapshot / artifact transfer
- **Zero-config discovery with strict privacy (`AddrFilter`):** Personal fleets resolve via `TailnetLookup` (Tier 1 offline) → `NostrLookup` (`NIP-HOST`) → optional `PkarrBep44Lookup`, while private/enterprise hosts configure `AddrFilter::relay_only()` on public directories so home/corporate LAN IPs are never advertised publicly.

---

## 5. Target Architecture, Language Boundary & Wire Contracts

Following `MASTER_SPEC.md` §5.2 (*Five-Question Placement Rule*) and `AGENTS.md`:

```mermaid
flowchart TB
    subgraph EffectPlane["Effect v4 TypeScript Plane (packages/shared, packages/agent, apps/{desktop,web,ios,android})"]
        TS_CLIENT["@openagentsinc/agent P2P Client & Brain Coordinator\n(packages/agent/src/p2p/{client,transferCoordinator,addressLookup}.ts)"]
        TS_SANDBOX["Cloud Sandbox / Browser / Mobile Bridge\n(Effect Layer/Scope · WebSocket Relay + Node/Native UDP)"]
    end

    subgraph CoaxPlane["Coax Native Plane (vendor/coax/coax/lib/p2p/, apps/daemon/, runtime/, vendor/psionic/)"]
        AUTH["#authority Policies (0 Surviving Mutants)\n• coax/lib/p2p/hooks_policy.coax (before_connect / after_handshake)\n• coax/lib/p2p/path_selector.coax (BiasedRttPathSelector)\n• runtime/cloud/sandbox-p2p-policy.coax (Bilateral TransferPermit)\n• runtime/agent/q_split_routing.coax (Split & Cloud GPU Admission)"]
        ROUTER["@coax/p2p Endpoint & ALPN Router\n• /openagents/infer/1  • /openagents/blob/1  • /openagents/workspace/1\n• /openagents/acp/1    • /openagents/pylon-diloco/1  • /openagents/git-sync/1"]
        CRYPTO["Hybrid PQ Handshake & Blob Integrity\n• X25519 + ML-KEM-768 + Ed25519/ML-DSA (coax/lib/crypto/)\n• BEP 52 16 KiB SHA-256 Merkle Streaming (coax/lib/bittorrent/merkle.coax)"]
        TRANS["Multipath Transport Layer\n• Horizon 1: Key-Routed WS Relay v2 + Encrypted #authority uTP/UDP (udp_wan + utp)\n• Horizon 2: Native/Bounded QUIC Multipath + RFC 7250 RPK + QAD/QNT\n• Discovery: MemoryLookup | Tailnet | Nostr NIP-HOST | Pkarr BEP 44 (dht_keep)"]
        PSIONIC["Psionic Consumers\n• peer/link.coax (Ch 188)  • peer/meshllm.coax (Ch 196)\n• Pylon W5 DiLoCo  • Snapshot A / LoRA / Q-Inkling Sync"]
    end

    subgraph RelayPlane["Stateless Infrastructure (Zero DB · Zero Plaintext)"]
        RELAY["apps/daemon/p2p-relay.coax (1 Container)\n• Key-Routed WS /relay (v3 URL-bound challenge + rate limit + EndpointGone)\n• Companion UDP Reflexive Echo / QAD Port + HTTPS /ping & /generate_204"]
    end

    TS_CLIENT <-->|"protocols/proto/p2p/*.json (wire-check)"| ROUTER
    TS_SANDBOX <-->|"Bilateral TransferPermit + E2EE Stream"| RELAY
    ROUTER --> AUTH
    ROUTER --> CRYPTO
    CRYPTO --> TRANS
    PSIONIC --> ROUTER
    TRANS <-->|"Backup Path (Instant Turn 0)"| RELAY
    TRANS <-. "Primary Path (Direct Hole-Punched UDP)" .-> TS_SANDBOX
```

### 5.1 Canonical Module Placement

| Layer | Exact Path | Owner | Responsibility |
| :--- | :--- | :---: | :--- |
| **Core `@coax/p2p` Library** | `vendor/coax/coax/lib/p2p/{endpoint_addr,mapped_addrs,hooks_policy,path_selector,relay_proto,net_report,alpn_router,addr_lookup,handshake_pqc,blob_stream,transport_utp_e2ee}.coax` | **Coax (`#authority` on policy/selector/codec)** | Reusable zero-dependency peer-to-peer fabric shared across `openagents-host`, `openagents` CLI, `psionic`, and `apps/ios` headless `ios-app.coax`. |
| **Stateless P2P Relay** | `apps/daemon/p2p-relay.coax` *(backward-compatible superset of `infer-tunnel-relay.coax`)* | **Coax** | Keeps existing `/v1/tunnel/{host,client}?sid=` and `/gpu` routes working while adding `/v2/relay` (`EndpointId`-keyed datagram routing, v3 URL-bound challenge, `EndpointGone`, `Status`, `Restarting`, per-client rate limiter) + UDP reflexive address echo (`QAD-lite` → full `QAD` in `P5`) + `/ping` & `/generate_204`. |
| **Sandbox P2P Transfer Policy** | `runtime/cloud/sandbox-p2p-policy.coax` | **`#authority` Coax (`0` mutants)** | Verifies Brain-signed bilateral `TransferPermit` (`permit_id`, `sender_ep`, `receiver_ep`, `bep52_root`, `max_bytes`, `exp_ms`, `taint_state`, `project_id`), enforces fail-closed refusal on cross-tenant / expired / oversized / tainted-secret transfers. |
| **Host Daemon & Tunnel Upgrade** | `apps/daemon/host-tunnel.coax`, `apps/daemon/host.coax` | **Coax** | Upgrades `host-tunnel.coax` to migrate real `HTUN_MSG_DATA` onto encrypted `utp.coax` direct UDP via `path_selector.coax` + automatic reflexive UDP discovery + `ML-KEM-768` KDF mixing; mounts unified ALPN `Router` on `openagents-host`. |
| **Psionic Live Peer Transport** | `vendor/psionic/psionic/lib/peer/link-p2p.coax` | **Coax** | Binds Ch 188 `PpSession`, Pylon W5 DiLoCo windows, `Snapshot A`/`Q-Inkling`/`LoRA` private sync, and (in `P5`) Ch 196 `Mesh-LLM` onto `@coax/p2p`. |
| **Effect v4 TS Client & Brain Coordinator** | `packages/shared/src/p2p-endpoint.ts`, `packages/agent/src/p2p/{client,transferCoordinator,addressLookup}.ts`, `packages/agent/src/q/remoteTunnelTransport.ts` | **Effect v4 TS** | Typed `Effect.Schema` wire parity for Desktop/Web/Mobile/Cloud Sandboxes; Brain-side `TransferCoordinator` issuing bilateral `TransferPermit`s without touching blob bytes; upgrades `remoteTunnelTransport.ts` to carry data over direct UDP (`dgram` + `uTP` framing) with automatic WS relay fallback. |
| **Wire Registry Contracts** | `protocols/proto/p2p/{endpoint-addr-v1,relay-frame-v1,transfer-permit-v1,blob-stream-v1}.json` + `protocols/proto/registry.json` | **Schema (`wire-check`)** | Single registered wire source of truth between Coax and Effect TS. |

### 5.2 Key Engineering Trade-Off: Horizon 1 (Coax `uTP + E2EE + WS Relay`) vs. Horizon 2 (`QUIC Multipath`)

| Dimension | Horizon 1: `@coax/p2p` over `#authority` `utp.coax` + `X25519/ML-KEM-768` + Relay v2 | Horizon 2: Native/Bounded QUIC Multipath + RFC 7250 RPK + QAD/QNT |
| :--- | :--- | :--- |
| **Time to Production Value** | **2–4 weeks** (reuses shipped `udp_wan.coax`, `utp.coax`, `nat_pmp.coax`, `upnp_igd.coax`, `merkle.coax`, `host-tunnel.coax`, `infer-tunnel-relay.coax`). | **2–3 months** (full RFC 9000 + Multipath + TLS 1.3 RPK + loss recovery + BBR/CUBIC). |
| **Post-Quantum Security** | **Day 1 `X25519 + ML-KEM-768`** (already shipped in `coax/lib/crypto/ml_kem.coax`). | Native hybrid PQ TLS 1.3 / QUIC key schedule. |
| **Head-of-Line Blocking** | Single `uTP` stream per peer has HoL between large blob & control; mitigated by using **separate `uTP` connection IDs per stream class** (control/cancel vs. SSE vs. bulk blob) over the same shared UDP socket! | Native zero-HoL QUIC independent streams + unreliable datagrams. |
| **Browser (`apps/web`) Direct P2P** | Browser uses WebSocket Relay v2 (native Desktop/CLI/Daemon/iOS/Android/Cloud Sandboxes use Direct UDP + Relay fallback). | Adds WebTransport / QUIC direct browser path where supported. |
| **External Wire Interop** | OpenAgents-native (`openagents-host` ↔ Desktop ↔ Cloud Sandboxes ↔ Psionic). | Enables direct wire interop with `Mesh-LLM` (`ch196`) and external QUIC/QAD relays. |

**Architectural rule:** Lock the `@coax/p2p` `Endpoint` / `EndpointAddr` / `EndpointHooks` / `AlpnRouter` / `PathSelector` / `AddressLookup` API cleanly in **Horizon 1** so swapping the underlying UDP stream engine from `utp_e2ee` to `quic_multipath` in **Horizon 2** changes **zero lines** of OpenAgents Pro, Agent Q, or Psionic application code!

---

## 6. Phased Implementation Roadmap (`Waves P0–P5`) & Falsifiable Verification Gates

Every wave ends with falsifiable verification commands (`coax test`, `coax mutate` at **`0` surviving mutants**, `wire-check`, and live cross-NAT / cross-WAN real-artifact runs per `AGENTS.md`).

| Wave | Scope & Exact Deliverables | Falsifiable Verification & Exit Gate |
| :--- | :--- | :--- |
| **Wave P0 — `#authority` Core Policies, Path Selector & Wire Registry (`2–3 days`)** | 1. Register `openagents.p2p.{endpoint-addr,relay-frame,transfer-permit,blob-stream}.v1` in `protocols/proto/p2p/` + `protocols/proto/registry.json`.<br>2. Author `#authority` `coax/lib/p2p/path_selector.coax` (`BiasedRttPathSelector`: `Primary` vs `Backup`, `3 ms` IPv6 bias, `5 ms` stickiness, `10 ms` good-enough threshold), `coax/lib/p2p/hooks_policy.coax` (`before_connect`, `after_handshake`, `IncomingFilter`), and `runtime/cloud/sandbox-p2p-policy.coax` (bilateral `TransferPermit` verification).<br>3. Add `Effect.Schema` parity types in `packages/shared/src/p2p-endpoint.ts`. | `coax test` + `coax mutate --changed origin/main` == **`0` surviving mutants** across all 3 `#authority` modules; `./vendor/coax/coax/web/tool.sh wire-check` clean; `pnpm check:packages && pnpm test:packages`. |
| **Wave P1 — Key-Routed Stateless Relay v2 & Reflexive UDP Discovery (`3–4 days`)** | 1. Evolve `apps/daemon/infer-tunnel-relay.coax` → `apps/daemon/p2p-relay.coax` keeping backward-compatible `/v1/tunnel/*` + `/gpu` while adding `/v2/relay` (`EndpointId`-keyed routing, v3 URL-bound challenge signing, `EndpointGone`, `Status`, `Restarting`, datagram batching, per-endpoint token-bucket rate limiter, pluggable `#authority` `AccessControl`).<br>2. Add companion UDP reflexive echo/probe port + HTTPS `/ping` & `/generate_204` + `coax/lib/p2p/net_report.coax` (integrating existing `nat_pmp.coax` + `upnp_igd.coax`). | Unit + live loopback/WAN relay tests proving: (a) cross-relay replayed v3 challenge signature rejected, (b) `EndpointGone` delivered `< 50 ms` on peer drop, (c) rate-limited peer receives `Status::RateLimited` without starving honest peers, (d) zero payload/key logging in relay stderr, (e) automatic reflexive `(public_ip, public_port)` discovery without `--p2p-advertise-ip`. |
| **Wave P2 — Real Direct-UDP Data Migration for Agent Q Cloud GPU Tunnels (`Wave C5`, `4–5 days`)** | 1. Wire `coax/lib/p2p/transport_utp_e2ee.coax` (encrypted `HTUN_MSG_DATA` over `#authority` `utp.coax` + `X25519 + ML-KEM-768` KDF) and `path_selector.coax` into `apps/daemon/host-tunnel.coax` and `packages/agent/src/q/remoteTunnelTransport.ts`.<br>2. Start inference immediately on Turn 0 over Relay v2; upgrade live streams to direct UDP automatically once hole-punched; fail back transparently to Relay v2 if UDP drops; dual-path `CANCEL_STREAM (0x05)`. | Live MacBook Pro ↔ ephemeral GCP Spot GPU VM (zero Tailscale!) E2E proving: (a) `HTUN_MSG_DATA` SSE token bytes flow over direct UDP (`relay_data_bytes == 0` after upgrade), (b) blocking UDP mid-stream triggers seamless Relay v2 fallback with `0` dropped tokens and `0` `Snapshot B` invalidations, (c) `< 25 ms` remote `CANCEL_STREAM`, (d) `ML-KEM-768` hybrid KDF verified in handshake test. |
| **Wave P3 — Brain-Coordinated Untrusted Sandbox ↔ Sandbox `BEP 52` P2P Blob Transfers (`4–5 days`)** | 1. Implement `coax/lib/p2p/alpn_router.coax` + `blob_stream.coax` (`/openagents/blob/1`, streaming `BEP 52` 16 KiB Merkle-verified ranges via `merkle.coax`).<br>2. Implement Brain-side `TransferCoordinator` (`packages/agent/src/p2p/transferCoordinator.ts`) issuing bilateral signed `TransferPermit`s via `MemoryLookup` (zero public DNS/DHT) to `world.cloud-boat` / Docker `/tbench` / self-hosted sandboxes.<br>3. Wire prewarmed workspace snapshot & large `/mnt/session/outputs/` handoff in OpenAgents Pro (`SLACK_AGENT_SPEC.md` §15.1) so multi-sandbox transfers bypass R2/Convex. | Live 2-sandbox (Docker/Micro-VM off Tailscale) E2E proving: (a) 250 MiB workspace snapshot transfers P2P between Sandbox A and Sandbox B with `0` bytes touching R2/Convex, (b) 1-bit corrupt block rejected immediately at 16 KiB Merkle boundary, (c) unauthorized Sandbox C attempting to connect with leaked `EndpointAddr` rejected in `after_handshake` (`#authority` `DENY`), (d) transfer completes via Relay fallback when UDP is firewalled. |
| **Wave P4 — Psionic Ch 188 Live Links, Pylon W5 DiLoCo & `git-bug` Swarm Sync (`1 week`)** | 1. Bind `vendor/psionic/psionic/lib/peer/link.coax` (Ch 188) onto `@coax/p2p` (`link-p2p.coax`) and add ALPN handlers `/openagents/pylon-diloco/1`, `/openagents/psionic-blob/1`, and `/openagents/git-sync/1`.<br>2. Wire `AddressLookup` chain (`MemoryLookup` → `TailnetLookup` → `NostrLookup` → `PkarrBep44Lookup` via `dht_keep.coax`) with `AddrFilter::relay_only()` privacy option.<br>3. Run live cross-host `Q-Inkling` / `rank-8 LoRA` / `Snapshot A` / `git-bug` (`refs/bugs/*`) sync between `macbook-pro-m5` and `coderos-4080` + Spot GPU without requiring shared Tailscale membership. | Live multi-host E2E: 3-node Pylon W5 DiLoCo delta exchange over `@coax/p2p` (`0` Byzantine acceptance, `executor-release.v2` hybrid PQ signature verified) + `Snapshot A` (`~80 MiB`) & `git-bug` ref sync across NAT. |
| **Wave P5 — Horizon-2 QUIC Multipath, RFC 7250 RPK, `BLAKE3`/Bao & Unified Desktop↔Mobile Router (`2–3 weeks`)** | 1. Implement/bind QUIC Multipath + RFC 7250 Raw Public Keys + QAD/QNT behind `@coax/p2p`'s `Transport` seam (using `MappedAddrs` ULA virtualization) for zero-HoL concurrent streams and `Mesh-LLM` Ch 196 QUIC interop.<br>2. Unify `openagents-host` onto one ALPN `Router` (`/infer/1`, `/workspace/1`, `/acp/1`, `/host-ctl/1`, `/blob/1`), retiring separate `:47109/:47110/:47119` Tailscale-only fragmentation and unifying Desktop↔Mobile remote pairing.<br>3. Optionally add `coax/lib/crypto/blake3.coax` + Bao outboard streaming if NVMe ephemeral sandbox hashing (`> 2 GB/s`) justifies a second hash beside `BEP 52` SHA-256. | Live Desktop ↔ iOS/Android pairing off Tailscale (`< 200 ms` turn stream start, seamless Wi-Fi↔5G roam without dropping active Agent Q turn) + live `Mesh-LLM` Ch 196 QUIC `/systemone` parity test. |

---

## 7. Summary of What to Port vs. What to Leave Behind

- **Port immediately (`P0–P3`):** Dial-by-`EndpointId`, bilateral `#authority` `EndpointHooks` (`before_connect` + `after_handshake`), `IncomingFilter`, `BiasedRttPathSelector` (`Primary` vs `Backup` + `5 ms` stickiness), Key-Routed Stateless Relay v2 (URL-bound challenge v3, `EndpointGone`, `Status`, `Restarting`, datagram batching, reflexive UDP echo), ALPN `Router`, pluggable `AddressLookup` + `AddrFilter`, and Brain-coordinated Sandbox↔Sandbox P2P transfers using Coax's existing `BEP 52` Merkle + `#authority` `utp.coax` + `nat_pmp`/`upnp_igd` + `X25519 + ML-KEM-768`.
- **Port in Horizon 2 (`P5`):** Full QUIC Multipath + RFC 7250 RPK + QAD/QNT + `MappedAddrs` ULA virtualization + optional `BLAKE3`/Bao outboard streaming.
- **Leave behind:** Hardcoded third-party `n0.computer` relays / `dns.iroh.link` defaults, classical-only (non-PQ) handshake assumptions, and embedding Rust `iroh` crates as a mandatory Coax/Psionic runtime dependency.
