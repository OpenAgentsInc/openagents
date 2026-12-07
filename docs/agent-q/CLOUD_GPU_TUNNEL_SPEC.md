# Non-Tailscale Cloud GPU Inference & Ephemeral E2EE Tunnel Specification (OpenTunnel Synthesis)

**Status:** Architectural Specification, 2026-12-06  
**Baseline Audited:** `OpenAgentsInc/openagents` `origin/main` @ `8bd739a9ca` (Waves S0–S3 shipped)  
**Companion Specs:** [`SPLIT_INFERENCE_EXECUTION_SPEC.md`](SPLIT_INFERENCE_EXECUTION_SPEC.md) · [`../desktop/2026-12-06-qwen4-rtx-pro-6000-audit-and-optimization-plan.md`](../desktop/2026-12-06-qwen4-rtx-pro-6000-audit-and-optimization-plan.md) · External Reference Audited: [`https://opentunnel.sh/`](https://opentunnel.sh/) & [`akoenig/opentunnel`](https://github.com/akoenig/opentunnel) (`1.x` + `main` v2)

---

## 1. Motivation: Ephemeral Cloud GPUs Without Joining Your Personal Tailnet

Waves S0–S3 of [`SPLIT_INFERENCE_EXECUTION_SPEC.md`](SPLIT_INFERENCE_EXECUTION_SPEC.md) allow Agent Q on a Mac to stream inference from a **Tailscale-connected personal Linux GPU box** (`coderos-4080`, `100.74.238.61:47110`) while executing tools locally in your Mac repo. That design deliberately assumes both machines belong to the **same personal Tailscale account** (`same_owner_tailnet_peer == true` via `tailscale whois`).

That assumption breaks down for **third-party or ephemeral cloud GPU servers** — e.g., a GCP Spot `g4-standard-48` (RTX PRO 6000), RunPod, Lambda Labs, Vast.ai, CoreWeave, or rented H100/5090 container:

1. **You do not want untrusted/rented cloud VMs inside your personal Tailscale tailnet.** Joining a rented GPU box to your Tailscale account gives a potentially compromised multi-tenant host network reachability to your MacBook, home NAS, LAN subnets, and standing peer metadata unless you carefully maintain ACL tags — and tagged Tailscale peers are explicitly rejected by Wave S1's `ht_srv_admit_peer` (`same-owner untagged` check).
2. **Ephemeral Spot VMs break standing enrollment UX.** Spot instances get preempted and replaced across zones (`us-central1-b` → `us-east5-a`). Running interactive browser Tailscale logins, provisioning public DNS + TLS certificates, or distributing SSH keys every time a Spot GPU boots destroys velocity.
3. **Many cloud GPU providers block inbound ports or sit behind provider NAT.** A transport that requires opening inbound TCP ports (`47110` or `443`) or configuring firewalls fails on locked-down container/VPC GPU environments.

**Goal:** Let any user boot a rented/cloud GPU VM (zero Tailscale account, zero SSH keys, zero inbound firewall ports, zero standing credentials), run one command, paste a single-use claim invite into Agent Q, and stream `psionic-qwen4-serve` inference over an **end-to-end encrypted (E2EE), zero-data-retention (`--zdr`), ephemeral tunnel** while keeping all tool execution and credentials strictly on their local Mac.

---

## 2. Forensic Audit of `opentunnel.sh` (v1.x Stateless Relay & v2 `tailcat` Claim-and-Pin)

We audited the full public documentation at [`https://opentunnel.sh/`](https://opentunnel.sh/) (`/getting-started/`, `/concepts/how-it-works/`, `/concepts/security-model/`, `/guides/self-hosting/`, `/guides/relay-operations/`, `/reference/cli/`, `/reference/scope-and-non-goals/`) and the upstream repository [`akoenig/opentunnel`](https://github.com/akoenig/opentunnel) (`1.x` branch + `main` v2 `PLAN.md`).

### 2.1 OpenTunnel v1.x Architecture (`https://opentunnel.sh/`)

| Property | How OpenTunnel v1.x Works | Takeaway for OpenAgents Cloud GPUs |
| :--- | :--- | :--- |
| **3-Actor Topology** | **Host** (`create`, foreground process on remote box) + **Client** (`exec`, invoked by agent) + **Stateless Relay** (`opentunnel relay --public-url https://relay.example.com`). | **Adopt.** Outbound-only WebSockets from both sides eliminate all inbound firewalls, public IPs, and Tailscale enrollment on cloud GPU VMs. |
| **Zero-DB Self-Hostable Relay** | Single stateless Docker container (`docker run -p 8080:8080 ghcr.io/akoenig/opentunnel:1.0.0 relay --public-url https://relay.example.com`) behind standard TLS reverse proxy. Zero DB, zero Redis, zero accounts, zero persistent logs. Private `--health-listen` exposes `GET /healthz` active tunnel count only. | **Adopt.** Self-hosting an inference rendezvous relay becomes a single stateless container with zero operational database burden and zero operator plaintext visibility. |
| **End-to-End Encryption** | Host generates bearer invite (`ot1_...`, embedding relay origin + session routing + key material). Relay sees only routing metadata, timing, and frame sizes — **never** plaintext payloads, full invites, client secrets, or host pubkeys. | **Adopt & harden with PQC (`X25519 + ML-KEM-768`).** Relay operator cannot read prompts, code snippets, or generated tokens. |
| **Ephemeral Lifecycle** | Access is strictly coterminous with the foreground host process (`Ctrl+C`, idle timeout, or process exit immediately destroys in-memory relay state and revokes access). | **Adopt.** Perfect fit for GCP Spot / RunPod / Vast.ai GPUs — zero lingering credentials when a Spot VM terminates. |
| **One-Command `/cli` Bootstrapper** | `curl -fsSL https://relay.example.com/cli \| sh -s -- create` fetches a small shell script with `--public-url` baked in, downloads the platform binary (`linux-amd64`, `darwin-arm64`), and verifies same-origin SHA-256 on every cache hit. | **Improve.** OpenTunnel's security model honestly warns that *same-origin checksums are not a supply-chain boundary* if the relay origin is compromised. OpenAgents must verify binaries against **offline pinned Ed25519 / `SLH-DSA-128s` signatures** (already built in Phase Q5 `executor-release.v2`), not just same-origin SHA-256. |
| **Deliberate v1 Non-Goals** | Single-client, single-command-at-a-time shell `exec`, no PTY, no HTTP/SSE reverse proxying, no concurrent streams, no file transfer. | **Cannot reuse OpenTunnel CLI directly for inference.** Agent Q requires multiplexed HTTP/SSE streaming (`/v1/chat/completions`), concurrent out-of-band `/v1/infer/cancel`, `/v1/workspace-context`, and lock-free `/v1/infer/props`. |

### 2.2 OpenTunnel v2 (`beta.opentunnel.sh` / `akoenig/opentunnel` `main`) — Two-Phase Claim-and-Pin

OpenTunnel v2 introduces two ideas that directly solve the two biggest weaknesses of v1 bearer invites:

1. **Two-Phase Claim-and-Pin (`Phase 1 One-Shot Claim → Phase 2 Pubkey Pin`):**
   - A raw bearer invite (`ot1_...`) often gets pasted into chat logs, shell history, or agent transcripts.
   - In v2, **Phase 1** opens a bounded one-shot claim channel (default `5 min` window). The client connects once and submits its ephemeral/device public key (`nodekey:<64 hex>`).
   - **Phase 2** immediately closes the claim channel and pins the session **exclusively to that single client public key** (`--allow=<client_pubkey>`). From that second forward, **possession of the invite string alone is cryptographically useless** without the client's private key!
2. **Accountless Ephemeral P2P WireGuard/DERP (`tailcat`):**
   - Uses Tailscale's BSD-3-Clause `tailcat` userspace WireGuard/DERP stack **with zero Tailscale account and zero tailnet membership**, automatically upgrading from DERP relay to direct UDP peer-to-peer NAT traversal (`ping --until-direct`) while generating an ephemeral server key that is deleted on exit.

### 2.3 Critical Security Difference: What OpenTunnel Does *Not* Solve for Third-Party Cloud GPUs

> [!WARNING]
> **Wire Encryption ≠ Cloud-Host Confidentiality.**  
> OpenTunnel protects the **network wire** and prevents **standing network access**, which prevents a compromised rented GPU from ever attacking your Mac or personal Tailscale network. However, unlike a trusted personal Linux box (`coderos-4080`), **a third-party cloud GPU provider has physical/hypervisor access to plaintext prompts and KV cache in GPU VRAM while generating tokens.**

Therefore, allowing non-Tailscale cloud GPUs in Agent Q requires **four layered defenses** beyond OpenTunnel:
1. **Zero Lateral Movement (`HA_INFER` Only):** Cloud GPU has zero Tailscale membership, zero SSH keys to your Mac, and zero tool-execution rights (`q_split_routing.coax` enforces Brain never elevates Hands).
2. **Mandatory `QS_TRUST_EXTERNAL_CLOUD` Egress Gate:** Secret scrubbing (`scrub_secrets`) is **forced ON** by default (redacting API keys, bearer tokens, private keys, `.env` secrets before leaving the Mac), plus explicit user confirmation (`QS_EGRESS_ASK`) before sending tainted-session data to an external cloud GPU.
3. **RAM-Only Zero-Data-Retention (`--zdr`) on the Cloud GPU:** Cloud `psionic-qwen4-serve` runs with `--zdr` so zero `.q4p` prompt snapshots, zero workspace-context dumps, and zero transcript logs are ever written to rented cloud disk; on disconnect/TTL/Ctrl+C, prefix slots and workspace N-gram tables are wiped from RAM/VRAM.
4. **Optional Confidential GPU Attestation (Phase C4):** On Confidential Computing VMs (e.g. GCP `g4-standard-48` Pro 6000 already advertises `SEV_SNP_CAPABLE` and `TDX_CAPABLE`, plus NVIDIA Confidential Computing on H100/B200/Blackwell), the Mac verifies a signed hardware attestation quote bound to the host's ephemeral tunnel pubkey before sending sensitive repo prompts!

---

## 3. Exact Audit: What Currently Blocks Non-Tailscale Cloud GPUs in `origin/main`

Every place in the current Wave S0–S3 codebase (`origin/main @ 8bd739a9ca`) that hardlocks split inference to Tailscale:

| # | File & Location | Current Tailscale-Only Hardlock | Required Change |
| :--- | :--- | :--- | :--- |
| **1** | [`runtime/agent/q_split_routing.coax`](../../runtime/agent/q_split_routing.coax) (`L20–L85`) | `#authority` policy defines only `QS_TARGET_DENY (0)`, `LOOPBACK (1)`, `TAILNET_DIRECT (2)`, `TAILNET_HTTPS (3)`. `q_split_admit_inference_target` **denies unless `same_owner_tailnet_peer == true`**. | Add `QS_TARGET_E2EE_TUNNEL (4)` and `QS_TARGET_DIRECT_HTTPS_PINNED (5)`. Update `q_split_admit_inference_target` to admit them via `(has_verified_host_id && has_valid_infer_grant && grant_epoch_current && (same_owner_tailnet_peer \|\| pinned_tunnel_claim \|\| pinned_tls_spki))`. Keep `#authority` at **0 surviving mutants**. |
| **2** | [`packages/shared/src/agent-q-routing.ts`](../../packages/shared/src/agent-q-routing.ts) (`L8–L165`) | `QInferenceTransportKind` omits `"e2ee_tunnel"` and `"direct_https_pinned"`. `classifyInferenceBaseUrl` rejects all non-`.ts.net` `https://` URLs as `"deny"`. | Add `"e2ee_tunnel"` and `"direct_https_pinned"` to `QInferenceTransportKind`; add `QCloudTunnelInvite` (`oat1_...`) & `trustTier: "external_cloud"` fields to `QInferenceTarget`; extend `classifyInferenceBaseUrl` to admit explicit pinned HTTPS/tunnel endpoints while remaining fail-closed on userinfo, `0.0.0.0`, `169.254.0.0/16`, `fe80::/10`, RFC 1918 LAN, and plaintext public HTTP. |
| **3** | [`protocols/proto/coder/agent-q-split-route-v1.json`](../../protocols/proto/coder/agent-q-split-route-v1.json), `host-infer-gateway-v1.json`, `protocols/proto/registry.json` | Wire contracts enumerate only Tailnet transports (`tailscale_direct`, `tailscale_https`, `host_relay`). | Version or additively register `openagents.host.infer-tunnel.v1` + `e2ee_tunnel` / `direct_https_pinned` transport enum values and pass `./vendor/coax/coax/web/tool.sh wire-check`. |
| **4** | [`apps/daemon/host-infer.coax`](../../apps/daemon/host-infer.coax) (`L739–L752`, `L797–L806`) | `hi_start` **refuses to bind unless `ht_srv_is_tailnet_v4(cand)`** (`L749`). `hi_handle_request` **refuses every request unless `ht_srv_admit_peer(tailnet_srv, peer_ip)` passes `tailscale whois`** (`L800`). | Add two non-Tailscale gateway modes while keeping `psionic-qwen4-serve` strictly loopback (`127.0.0.1:8093`): **(A)** Outbound E2EE Tunnel client (`apps/daemon/host-tunnel.coax`), and **(B)** Loopback Reverse-Proxy mode (`--infer-bind-loopback` + one-time `--infer-claim-token-stdin` behind Caddy/Nginx TLS). |
| **5** | [`packages/agent/src/providers/qwen4WorkspaceContext.ts`](../../packages/agent/src/providers/qwen4WorkspaceContext.ts) (`L60–L108`, `L310`) | `resolvePsionicQwen4Endpoint` relies on `classifyInferenceBaseUrl` (denies non-Tailnet URLs). **Live Wave S2 bug:** `L310` hardcodes a **`400 ms` timeout** (`opts?.timeoutMs ?? 400`), silently aborting remote `/v1/workspace-context` pushes over Tailscale/WAN! | Accept `e2ee_tunnel` (local E2EE forwarder) and `direct_https_pinned` endpoints; raise default `timeoutMs` to **`2,000 ms`** when `allowRemote: true`. |
| **6** | [`packages/agent/src/q/remoteQwen4Client.ts`](../../packages/agent/src/q/remoteQwen4Client.ts) (`L195–L345`) | `ensureGrant` calls `POST /v1/infer/grant` assuming Layer-1 `tailscale whois` auto-admits `{ device, label }`. No E2EE tunnel transport or one-time claim token handshake. | Add `claimTunnelInvite(oat1Invite)` & `claimWithOneTimeToken(baseUrl, token, spkiPin)` flows; attach custom `AgentQ` tunnel transport (`remoteTunnelTransport.ts`); enforce `trustTier = "external_cloud"` mandatory scrubbing. |
| **7** | [`packages/agent/src/q/remoteInferenceDiscovery.ts`](../../packages/agent/src/q/remoteInferenceDiscovery.ts) & [`apps/desktop/src/main/psionic/agentQSplitRouter.ts`](../../apps/desktop/src/main/psionic/agentQSplitRouter.ts) | Discovery only checks Tier-1 `tailscale status --json`, Tier-2 `DesktopHostHub`, and Tier-3 Tailscale manual pins. | Add **Tier-4 Ephemeral Cloud Tunnel Sessions** (claimed `oat1_...` invites stored in RAM/session state only, never persisted as standing credentials) and **Tier-5 Pinned Direct HTTPS Cloud Endpoints** (explicitly labeled `external_cloud` with pinned SPKI/hostId). |
| **8** | `vendor/psionic/psionic/platform/qwen4-serve.c` *(live bug found during Wave S2 E2E)* | `GET /props` acquires the inference mutex, causing `GET /v1/infer/props` to return HTTP `502` whenever `engine_busy: true`! | Make `GET /props` lock-free (snapshot static model/SHA/VRAM metadata at session init, identical to `/health`) and enforce `--zdr` flag to disable disk `.q4p` writes & zero slot caches on idle/disconnect. |

---

## 4. Target Architecture: Two Non-Tailscale Cloud GPU Modes

### 4.1 Transport A (Primary) — Ephemeral E2EE Outbound Tunnel (`e2ee_tunnel`)

Directly synthesizes **OpenTunnel v1's stateless zero-DB WebSocket rendezvous relay** with **OpenTunnel v2's 2-phase Claim-and-Pin** and **Agent Q's multiplexed HTTP/SSE + PQC cryptography**.

```text
  CLOUD GPU VM (GCP Pro 6000 / RunPod / Vast / Lambda)              USER'S MACBOOK PRO (Local Repo)
  Zero Tailscale · Zero SSH · Zero Inbound Ports                    Zero Local GPU VRAM · Local Tools
  ┌───────────────────────────────────────────────────┐             ┌──────────────────────────────────────────────┐
  │ psionic-qwen4-serve (--host 127.0.0.1 --zdr)      │             │ OpenAgents Desktop / Agent Q                 │
  │   - RAM-only KV + prefix slots (0 cloud disk I/O) │             │   - Local tools: read/edit/write/grep/shell  │
  │   - Lock-free /health & /props                    │             │   - Mandatory QS_TRUST_EXTERNAL_CLOUD scrub  │
  │                       ▲ 127.0.0.1:8093            │             │                       │                      │
  │ openagents-host infer share --ephemeral --ttl 4h  │             │ remoteTunnelTransport.ts (in-process E2EE)   │
  │   - Generates ephemeral X25519 + ML-KEM-768 keys  │             │   - Parses oat1_... claim invite             │
  │   - Phase 1: 5m one-shot claim → pins client key  │             │   - Phase 1: Claims & pins Mac device pubkey │
  │   - Phase 2: HA_INFER-only multiplexed E2EE proxy │             │   - Phase 2: Streams HTTP/SSE + cancel frames│
  └───────────────────────┬───────────────────────────┘             └───────────────────────┬──────────────────────┘
                          │ Outbound TLS WebSocket (wss://)                                 │ Outbound TLS WebSocket (wss://)
                          │ (Ciphertext AEAD frames ONLY)                                   │ (Ciphertext AEAD frames ONLY)
                          ▼                                                                 ▼
              ┌─────────────────────────────────────────────────────────────────────────────────────────┐
              │ Stateless Zero-DB Rendezvous Relay (`openagents-infer-relay`, pure Coax, 1 container)   │
              │   - `docker run -p 8080:8080 ghcr.io/openagentsinc/infer-relay --public-url https://...`│
              │   - In-memory rendezvous table ONLY: `session_id -> (host_ws, client_ws)`               │
              │   - Zero DB, zero accounts, zero logs; sees ONLY opaque ChaCha20-Poly1305 frames        │
              │   - Private `--health-listen 127.0.0.1:9090` -> `GET /healthz` (active count only)      │
              └─────────────────────────────────────────────────────────────────────────────────────────┘
```

#### Wire Protocol & Two-Phase Claim-and-Pin Handshake

1. **Host Boot (`openagents-host infer share --ephemeral`):**
   - Verifies loopback `psionic-qwen4-serve` is healthy and running with `--zdr`.
   - Generates ephemeral host identity `(host_sk, host_pk)` (X25519 + optional ML-KEM-768), random 128-bit `session_id` (routing handle known to relay), and random 256-bit `claim_secret` (NEVER sent to relay!).
   - Dials outbound `wss://<relay-origin>/v1/tunnel/host?sid=<session_id>` with a random `host_auth_nonce`.
   - Prints a single-use invite token:
     `oat1_<base64url(cbor({ v: 1, r: "https://tunnel.openagents.com", s: session_id, h: host_pk, k: claim_secret, exp: claim_deadline_ms }))>`
   - **Claim window:** `5 minutes` default (configurable `--claim-timeout 5m`). If unclaimed, exits cleanly.

2. **Phase 1 — One-Shot Claim & Pin (Client → Host through Relay):**
   - User pastes `oat1_...` into Agent Q (`/infer connect oat1_...` or Desktop Brain pill → **Connect Cloud GPU Invite**).
   - Client dials `wss://<relay-origin>/v1/tunnel/client?sid=<session_id>`.
   - Client generates ephemeral session keys and sends an **encrypted `CLAIM` handshake** authenticated by `HMAC(claim_secret, client_device_pk || ephemeral_pk || sid)` and encrypted to `host_pk` (`X25519` + `ML-KEM-768` hybrid KDF → `session_tx_key`, `session_rx_key`).
   - Host verifies `claim_secret`, **immediately burns `claim_secret` from memory**, closes the claim window permanently, and mints an in-memory ephemeral `HA_INFER`-only grant pinned to `client_device_pk`.
   - From this millisecond forward, **even if `oat1_...` is leaked in chat logs or shell history, no second client can connect** — the relay rejects any second client socket for `sid`, and the host rejects any frame not AEAD-authenticated under the pinned `client_device_pk` session keys!

3. **Phase 2 — Multiplexed E2EE Binary Stream Framing (`ChaCha20-Poly1305`):**
   - Unlike OpenTunnel v1's single-command execution pipe, our E2EE channel carries lightweight multiplexed streams inside binary WebSocket frames:
     - Frame header (plaintext to relay: `session_id` only via WS connection; inside AEAD ciphertext: `stream_id: u32`, `frame_type: u8`, `flags: u8`, `len: u32`, `payload`):
       - `0x01 REQ_HEAD` (HTTP method, path, headers including `X-OA-Session-Key`, `X-OA-Request-Id`)
       - `0x02 REQ_BODY` (chunked request payload — supports multi-MB vision images cleanly)
       - `0x03 RESP_HEAD` (status + headers)
       - `0x04 RESP_BODY` (unbuffered token-by-token SSE chunks — flushed immediately with `TCP_NODELAY`, `< 1 ms` framing overhead!)
       - `0x05 CANCEL_STREAM` (**high-priority out-of-band preemption frame** -> host immediately closes upstream `127.0.0.1:8093` socket, preserving `< 30 ms` remote steer abort even while a large response stream is in flight!)
       - `0x06 PING` / `0x07 PONG` (15s keepalive preventing cloud load balancers / NATs from dropping idle WebSockets)
       - `0x08 HOST_TELEMETRY` (lock-free GPU stats: `gpuName`, `vramFreeGb`, `state`, `queueDepth`, `zdr: true`)
   - **Strict allowlisted paths inside `host-tunnel.coax`:** ONLY `/v1/infer/info`, `/v1/infer/props`, `/v1/infer/health`, `/v1/infer/ensure`, `/v1/infer/cancel`, `/v1/infer/qualify`, `/v1/chat/completions`, `/v1/responses`, `/v1/workspace-context`, and `/v1/prefix-prewarm` are forwarded to loopback `:8093`. Zero shell execution, zero filesystem RPCs, zero arbitrary port forwarding!

4. **Revocation, Idle Timeout & Preemption:**
   - `Ctrl+C` on the cloud VM, `--idle-timeout 30m`, `--ttl 4h`, or GCP Spot preemption immediately terminates `openagents-host`, tears down the relay WebSocket (zero state left on relay!), and wipes `psionic-qwen4-serve` RAM prefix slots.
   - On disconnect, Agent Q invokes `decideSplitFailover` (`"ask"` default — prompts user cleanly instead of silently spending cloud API credits or crashing the session).

### 4.2 Transport B (Secondary) — Standing Cloud GPU via Pinned Direct HTTPS (`direct_https_pinned`)

For persistent team/cloud GPUs that already have a domain and TLS reverse proxy (Caddy / Nginx / Cloudflare Tunnel / GCP HTTPS LB) and want multi-session standing access without Tailscale:

1. **Cloud VM side:** `psionic-qwen4-serve` binds `127.0.0.1:8093 --zdr`; `openagents-host serve --infer-enable --infer-bind-loopback --infer-port 47110 --infer-claim-token-stdin` binds strictly to `127.0.0.1:47110` (still NEVER `0.0.0.0`!). Caddy/Nginx terminates TLS (`https://pro6000.example.com`) and reverse-proxies with `proxy_buffering off` (critical for token-by-token SSE!).
2. **Bootstrap Claim:** Instead of `tailscale whois`, `POST /v1/infer/grant` validates a **256-bit one-time claim token** (passed via `X-OA-Claim-Token` header on first pair), mints a standard `HA_INFER` grant + 32-byte HMAC-SHA256 secret pinned to `client_device_pk`, and **immediately invalidates the one-time claim token** so it cannot be replayed.
3. **Client Pinning:** Client pins `{ baseUrl: "https://pro6000.example.com", hostId: "<64-hex>", tlsSpkiSha256: "<pin>" }`, rejects any HTTP downgrade or SPKI mismatch, and signs every subsequent request with the exact Wave S1 HMAC-SHA256 + ±60s timestamp + replay-ring protocol!

---

## 5. Self-Hosting the Stateless Rendezvous Relay (OpenTunnel-Style 1-Command Ops)

Directly mirroring [`https://opentunnel.sh/guides/self-hosting/`](https://opentunnel.sh/guides/self-hosting/) and [`/guides/relay-operations/`](https://opentunnel.sh/guides/relay-operations/), anyone can self-host the relay in one command with zero database:

```sh
# 1. Self-host the pure-Coax stateless relay behind Caddy / Nginx / Cloud Run / Fly.io
docker run -d --name oa-infer-relay \
  -p 8080:8080 \
  -p 127.0.0.1:9090:9090 \
  ghcr.io/openagentsinc/infer-relay:v1.0.0 \
  relay \
    --public-url https://tunnel.example.com \
    --listen :8080 \
    --health-listen 127.0.0.1:9090 \
    --max-tunnels 256 \
    --max-frame-bytes 16777216
```

**Operational Guarantees (matching OpenTunnel's zero-state philosophy):**
- **Zero persistence:** Active sessions live strictly in RAM. Upgrading the relay is a stateless container swap.
- **Zero payload/metadata logging:** Only periodic aggregate telemetry (`relay: active_tunnels=3`) to stderr and private `127.0.0.1:9090/healthz`. Never logs `oat1_...` invites, prompts, IPs, or session contents.
- **Supply-chain upgrade over OpenTunnel:** The `/gpu` bootstrapper script embeds the release's **offline-signed manifest (`Ed25519` + `SLH-DSA-128s` public key hardcoded in script & verifiable against GitHub Releases)** so even a compromised relay mirror cannot silently swap binaries!

---

## 6. One-Command Cloud GPU Developer Experience (e.g. GCP Spot Pro 6000)

```sh
# Step 1: On ANY rented Linux CUDA GPU VM (GCP Spot g4-standard-48 Pro 6000, RunPod, Lambda, Vast.ai)
#         No Tailscale account, no SSH keys, no firewall rules!
curl -fsSL https://tunnel.openagents.com/gpu | sh -s -- \
  --model qwen4-35b-a3b-q4km \
  --zdr \
  --ttl 4h

# Output printed on the cloud VM:
#   [openagents-gpu] NVIDIA RTX PRO 6000 Blackwell (95.6 GiB) · sm_120 .ptxb verified
#   [openagents-gpu] psionic-qwen4-serve ready on 127.0.0.1:8093 (--zdr RAM-only, 0 disk cache)
#   [openagents-gpu] E2EE tunnel active via wss://tunnel.openagents.com (claim window: 5m, ttl: 4h)
#
#   Paste into Agent Q on your Mac:
#     /infer connect oat1_eyJ2IjoxLCJyIjoiaHR0cHM6Ly90dW5uZWwub3BlbmFnZW50cy5jb20iLC...
#
#   Press Ctrl+C at any time to wipe VRAM prefix slots and revoke access permanently.
```

```text
# Step 2: In Agent Q on your MacBook Pro (Desktop chat or CLI):
/infer connect oat1_eyJ2Ijox...

# Agent Q responds:
#   ✓ Claimed & pinned Cloud GPU: NVIDIA RTX PRO 6000 Blackwell (sm_120, 95.6 GiB, --zdr)
#   ✓ Transport: E2EE Tunnel (X25519+ML-KEM-768) · Trust Tier: External Cloud (Secret Scrubbing ON)
#   ✓ Brain: Cloud Pro 6000 (0 MB local Mac VRAM) · Hands: Local Mac Repo (/Users/you/work/repo)
```

---

## 7. Phased Implementation Plan (Waves C0–C4)

| Wave | Scope & Exact Files | Verification Gate |
| :--- | :--- | :--- |
| **Wave C0 — `#authority` Policy, Schemas & Live Wave S2 Fixes (`1–2 days`)** | 1. Extend `runtime/agent/q_split_routing.coax` (`QS_TARGET_E2EE_TUNNEL`, `QS_TARGET_DIRECT_HTTPS_PINNED`, claim-and-pin admission) and mutate to **`0` surviving mutants**.<br>2. Update `packages/shared/src/agent-q-routing.ts` + `protocols/proto/` (`wire-check` clean).<br>3. Fix the **2 live bugs found in Wave S2 testing**: raise remote `/v1/workspace-context` timeout from `400 ms → 2,000 ms` (`qwen4WorkspaceContext.ts:310`) and make `GET /props` lock-free in `psionic/qwen4-serve.c`. | `coax test` + `coax mutate --changed` (`0` survivors), `wire-check` (`0` failed), `pnpm check:packages && pnpm test:packages`. |
| **Wave C1 — Stateless Coax Relay & `host-tunnel.coax` (`3–5 days`)** | 1. Implement `apps/relay/infer-tunnel-relay.coax` (stateless zero-DB WebSocket rendezvous relay + Docker image + private `/healthz`).<br>2. Implement `apps/daemon/host-tunnel.coax` (`openagents-host infer share --ephemeral`, 2-phase Claim-and-Pin, `X25519 + ML-KEM-768` + `ChaCha20-Poly1305` multiplexed stream proxy, `--zdr` RAM-only enforcement, `5m` claim / `30m` idle / `--ttl`, instant `CANCEL_STREAM` abort).<br>3. Add `--infer-bind-loopback` + `--infer-claim-token-stdin` for Transport B (`direct_https_pinned`). | Replay/hijack refusal test (2nd client using leaked `oat1_...` rejected after Phase 1 pin), relay pcap inspection confirming 0 plaintext leakage, `< 30 ms` remote cancel over tunnel, `Ctrl+C` instant teardown. |
| **Wave C2 — Client `remoteTunnelTransport.ts` & `AgentQSplitRouter` Integration (`2–3 days`)** | 1. Implement `packages/agent/src/q/remoteTunnelTransport.ts` (invite parser, E2EE WebSocket client, multiplexed HTTP/SSE `fetchImpl` with `CANCEL_STREAM` preemption & 15s keepalive).<br>2. Wire `claimTunnelInvite` & `direct_https_pinned` into `RemoteQwen4Client` & `AgentQSplitRouter` with mandatory `QS_TRUST_EXTERNAL_CLOUD` secret scrubbing and tainted-session prompts. | Unit + integration tests proving: 0 local GPU boots, mandatory secret scrubbing on `external_cloud`, leaked invite rejection, `direct_https_pinned` SPKI mismatch refusal, SSRF refusal on LAN/metadata IPs. |
| **Wave C3 — One-Command `/gpu` Bootstrapper, `/infer connect` & Desktop UI (`2–3 days`)** | 1. Ship signed `/gpu` cloud bootstrapper script (`Ed25519` / `SLH-DSA` signature verification, auto-detects `sm_89..sm_120`, starts `psionic-qwen4-serve --zdr` + `openagents-host infer share --ephemeral`).<br>2. Add `/infer connect <oat1_...>` slash command, Desktop Composer **Cloud GPU (`☁ E2EE · Scrubbed`)** badge + one-click disconnect, and `oa-desktop agent-q run --infer-invite-stdin`. | `apps/desktop/build.sh` + live E2E connecting macOS Desktop to a fresh GCP Spot `g4-standard-48` Pro 6000 (with **zero Tailscale installed** on the GCP VM!) executing real local Mac repo edits. |
| **Wave C4 — Hardware Attestation & Optional P2P UDP Upgrade (`1 week`)** | 1. Optional Intel TDX / AMD SEV-SNP + NVIDIA CC attestation verification inside Phase 1 handshake (`report_data = sha256(host_pk || sid)`), upgrading verified Confidential GPUs to a `🛡️ Confidential Cloud GPU` badge.<br>2. Optional accountless P2P WireGuard/DERP direct-UDP upgrade (inspired by OpenTunnel v2 `tailcat`) to cut WAN RTT in half when UDP hole-punching succeeds. | Live attested turn against a GCP Confidential GPU VM verifying quote signature & binding to `host_pk`. |
