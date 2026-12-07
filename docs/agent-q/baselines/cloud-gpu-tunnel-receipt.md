# Agent Q Non-Tailscale Cloud GPU E2EE Tunnel — Live Cross-Cloud Verification Receipt

- **Date:** 2026-12-06
- **Spec:** [`docs/agent-q/CLOUD_GPU_TUNNEL_SPEC.md`](../CLOUD_GPU_TUNNEL_SPEC.md)
- **Tracking Issues:** Master `#14415` · Wave C0 `#14410` (`8c5f544a87`) · Wave C1 `#14411` (`1e5a0f81cd`) · Wave C2 `#14412` (`1f4ee07719`) · Wave C3 `#14413` (`b89ea4761b`) · Wave C4 `#14414`

---

## 1. Test Topology (Zero Tailscale on Cloud GPU)

| Role | Hardware / Environment | Network & Process Isolation |
|---|---|---|
| **Local Hands (Client)** | MacBook Pro (Apple M5 Max, macOS, Austin TX) running `@openagentsinc/agent` `OpenAgentsEngine` + `RemoteQwen4Client` (`RemoteTunnelTransport`) | Connects outbound over public internet via production `wss://34-153-29-239.sslip.io` using ONLY a single-use `oat1_...` invite (zero Tailscale, zero SSH port-forwarding, zero relaxed `allowLoopbackRelay` test flags) |
| **Cloud Brain (Remote GPU)** | Ephemeral GCP Spot `g4-standard-48` (`oa-cloud-gpu-c4-e2e`, `us-east5-a` Columbus OH, **NVIDIA RTX PRO 6000 Blackwell Server Edition 96 GB GDDR7**, `sm_120`, driver `595.112.07`) | **Zero Tailscale installed** (`which tailscale` -> `NO_TAILSCALE_INSTALLED`, `systemctl is-active tailscaled` -> `inactive / NO_TAILSCALED_SERVICE`). `psionic-qwen4-serve --zdr` bound **strictly to loopback `127.0.0.1:8093`** |
| **Rendezvous Relay** | Pure-Coax `openagents-host infer-relay` (`apps/daemon/infer-tunnel-relay.coax`) behind real Let's Encrypt TLS 1.3 (`Caddy` on `34-153-29-239.sslip.io:443`) | Stateless zero-DB, zero-payload-log WebSocket pairer (`/v1/tunnel/host` + `/v1/tunnel/client`); healthz restricted to `127.0.0.1:8081` |
| **Model & Runtime** | `psionic-qwen4-serve` (`psionic-cuda`, CUDA 12.8 NVRTC `sm_120`, `Qwen4-35B-A3B-UD-IQ2_XS` 2-shard, `--ctx-size 32768 --zdr`, `MTP K=2`) | `12,922 MiB` GPU VRAM (`81.6 GB` free of `95.5 GB`), `10,987 MiB` host PLE `mmap`, `zdr: true`, `prefix_slots: 4` |

### Cloud VM Port & Zero-Tailscale Proof

```text
=== ZERO TAILSCALE CHECK ===
NO_TAILSCALE_INSTALLED
inactive
NO_TAILSCALED_SERVICE

=== GPU CHECK ===
NVIDIA RTX PRO 6000 Blackwell Server Edition, 97887 MiB, 595.112.07, 12.0

=== LISTENING SOCKETS (PROVE 8093 IS LOOPBACK ONLY) ===
LISTEN 0      16           0.0.0.0:8080      0.0.0.0:*    users:(("host-3b7245d5e1",pid=132942,fd=3))
LISTEN 0      16         127.0.0.1:8081      0.0.0.0:*    users:(("host-3b7245d5e1",pid=132942,fd=4))
LISTEN 0      64         127.0.0.1:8093      0.0.0.0:*    users:(("psionic-qwen4-s",pid=132683,fd=37))
```

*(Firewall rule `oa-cloud-gpu-c4-e2e-relay` allowed only `tcp:443,udp:1024-65535` from the client Mac's public IPv4 `72.177.109.202/32`; port `8093` remained unreachable off-host.)*

---

## 2. Empirical Results (MacBook Pro M5 <-> GCP Spot RTX PRO 6000 over Public WAN)

| Check / Metric | Measured Result | Verdict |
|---|---|---|
| **Phase-1 Claim-and-Pin E2EE Handshake (`oat1_` -> X25519 + HKDF-SHA256 + ChaCha20-Poly1305)** | **756 ms** over real Let's Encrypt TLS 1.3 (`wss://34-153-29-239.sslip.io`) | PASS |
| **Leaked-Invite 2nd-Client Hijack Refusal** | `leakedInviteRefused: true` (`Failed to connect to tunnel relay ... (already claimed or unreachable)`) | PASS |
| **Accountless Cross-WAN P2P Direct-UDP Hole-Punch (`P2P_OFFER 0x09` / `P2P_ANSWER 0x0A`)** | `upgraded: true`, `status: "direct_udp"`, **75 ms** WAN UDP RTT (`peer: 34.153.29.239:51457`, HMAC-SHA256 session-key authenticated) | PASS |
| **WAN Streaming Inference TTFT (through ChaCha20-Poly1305 E2EE tunnel)** | **243 ms** (`51` prompt tokens + cross-country WAN RTT + E2EE) | PASS |
| **WAN Streaming Decode Throughput (`Qwen4-35B-A3B` on RTX PRO 6000 `sm_120`, `MTP K=2`)** | **153.3 tok/s** decode (`160` completion tokens in `1,044 ms` post-TTFT; **124.3 tok/s** end-to-end across `1,287 ms`) | PASS |
| **WAN Mid-Generation `CANCEL_STREAM (0x05)` Abort** | **`0 ms`** client abort, remote `psionic-qwen4-serve` confirmed `"aborted_requests": 1` and returned `200 OK` on `/v1/infer/props` immediately after cancel | PASS |
| **Multi-Turn Agent Q Coding Loop (Local Mac Hands <-> Remote GCP Pro 6000 Brain)** | **9.44 s** total (`3` E2EE chat turns + `/v1/workspace-context` push: `workspace_files: 1, workspace_tokens: 24`): read `math.mjs` & `math.test.mjs`, fixed `1 - ratePct / 100` -> `1 + ratePct / 100`, ran local `node math.test.mjs` -> **`ALL_LOCAL_TESTS_PASSED`** | PASS |
| **Local Mac GPU VRAM Used** | **`0 MB`** (`localGpuBoots: 0`) | PASS |
| **Mandatory `external_cloud` Secret Scrubbing** | Local repo canary `sk-live-wan-pro6000-secret99999999abcdef` preserved on local Mac disk, **`canarySeenInOutboundBody: false`**, `scrubbedMarkerSeen: true`, `scrubbedSecretsCount: 1`, and **`0` matches** across `/tmp/qwen4-serve.log`, `/tmp/relay.log`, and `/tmp/share.log` on the cloud VM | PASS |
| **Relay Zero-Payload-Log Discipline** | `/tmp/relay.log` emitted **1 line** total (startup banner only; zero request/payload/SID logs) | PASS |

### Final Cloud Sidecar `/health` Snapshot (Pre-Teardown)

```json
{
  "status": "ok",
  "backend": "psionic-cuda",
  "model": "qwen4-35b-a3b",
  "engine_busy": false,
  "prefix_slots": 4,
  "mtp_ready": true,
  "vision_ready": false,
  "max_ctx": 32768,
  "allocated_mb": 12922,
  "ple_mmap_mb": 10987,
  "aborted_requests": 1,
  "workspace_files": 1,
  "workspace_tokens": 24,
  "zdr": true,
  "cache_ttl_sec": 3600,
  "disk_cache_encrypted": false
}
```

---

## 3. Formal `#authority` & Local Cross-Process Verification Gates

- **`runtime/agent/q_split_routing.coax` (`#authority`):**
  - `./vendor/coax/coax/bin/coax test runtime/agent/q_split_routing.coax --library`: **11/11 checks passed** (including `#test` and `#forall` for `q_split_admit_cloud_attestation`).
  - `./vendor/coax/coax/bin/coax mutate runtime/agent/q_split_routing.coax --changed origin/main`: **22/22 mutants killed, 0 survived**.
- **`apps/daemon/host-tunnel.coax` (`openagents-host`):**
  - `./vendor/coax/coax/bin/coax check apps/daemon/host.coax`: **0 errors**.
  - `./vendor/coax/coax/bin/coax test apps/daemon/host.coax --only host-tunnel`: **passed** (includes `htun_attestation_report_data_sha256`, `htun_p2p_probe_mac`, `htun_parse_ipv4`).
- **TypeScript & Cross-Process Native Binary Suite:**
  - `packages/shared/tests/agent-q-routing.test.ts`: **62/62 shared tests passed** (verifies fail-closed `admitCloudAttestation`).
  - `packages/agent/tests/agent-q-cloud-tunnel.test.ts`: **3/3 passed**, including live compiled-binary `TDX` `reportDataSha256 == sha256(host_pk || sid)` verification, fail-closed forged-quote rejection, live `P2P_OFFER`/`P2P_ANSWER` UDP hole-punch (`direct_udp`), and blocked-UDP relay fallback (`relay`) with zero dropped streams.

---

## 4. Cloud Resource Teardown Confirmation

Immediately after capturing the receipts above, both temporary GCP resources were permanently deleted:

```text
Deleted [https://www.googleapis.com/compute/v1/projects/openagentsgemini/zones/us-east5-a/instances/oa-cloud-gpu-c4-e2e].
Deleted [https://www.googleapis.com/compute/v1/projects/openagentsgemini/global/firewalls/oa-cloud-gpu-c4-e2e-relay].
```
