# 06 · Zero Data Retention (ZDR) Architecture, Guarantees & Tradeoffs

**Status:** Live in `psionic-qwen4-serve` (`--zdr` / `--confidential`), `openagents-host` (`apps/daemon/host-{infer,tunnel}.coax`), and Agent Q split routing  
**Related Specs & Receipts:** [RFC-002 · Confidential Inference (OACI v1)](./RFC-002-confidential-inference.md) · [01 · Assurance Levels & PQC](./01-assurance-levels-and-pqc-architecture.md) · [05 · Implementation Reference](./05-implementation-reference.md) · [Confidential H100 Runbook](../googlecloud/confidential-h100-tdx-psionic-runbook.md) · [Confidential H100 Concurrency Benchmark](../psionic/2026-12-10-confidential-h100-concurrency-benchmark.md)

---

## 1. Plain-English Overview: What Is ZDR?

**ZDR (Zero Data Retention)** is a runtime operating mode (`--zdr`, automatically enabled by `--confidential`) that guarantees an inference server **never persists user prompts, completions, KV caches, or intermediate tensors to disk, never logs payloads, and actively zeroes RAM and GPU VRAM as soon as a request finishes or aborts.**

Ordinary LLM servers leave prompt artifacts in many places for speed and observability:
- Request/response debug logs and JSONL trace captures.
- Disk-persisted KV prefix snapshots and L3 disk caches.
- Shared global prefix caches (where Tenant B can observe a faster TTFT if Tenant A previously sent the same prompt).
- Freed-but-unwiped host RAM buffers and GPU HBM/VRAM slabs that still hold the previous user's token IDs, attention keys/values, recurrent states, and logits until overwritten later.

ZDR closes those persistence and cross-request remanence paths inside the serving runtime.

### How ZDR Fits With E2EE and Hardware Confidential Computing

ZDR, transport encryption, and hardware TEEs solve **three distinct problems** — none replaces the other two:

| Layer | Technology in OpenAgents | What It Protects | What It Does **Not** Protect |
|---|---|---|---|
| **1. Transit Encryption** | TLS 1.3 + `openagents-host` E2EE tunnel (`X25519 + ML-KEM-768` + `ChaCha20-Poly1305` / `OA3E`) | Protects prompts/answers from networks, load balancers, and rendezvous relays in transit | Does not stop the inference server itself from logging or retaining plaintext |
| **2. Zero Data Retention (`--zdr`)** | `psionic-qwen4-serve --zdr` + `ps_zero_slot_kv_and_act` + `psionic_secure_zero` + zero-payload-log daemon | Prevents prompts/completions/KV state from touching disk, leaking across tenants via prefix caches, or lingering in RAM/VRAM after a request ends | **Software hygiene only:** cannot stop a malicious root operator or hypervisor from inspecting live memory *during* inference or running a modified binary |
| **3. Hardware Confidential Computing (TEE)** | **Intel TDX / AMD SEV + NVIDIA Confidential Computing** (H100 / RTX PRO 6000) + remote attestation (`RFC-002` Tier 4) | Encrypts CPU RAM and GPU VRAM *in use* against the cloud provider, hypervisor, and physical host, and lets clients cryptographically verify what code is running | Does not stop the *guest software itself* from writing plaintext to an attached disk or leaking KV state across tenants unless `--zdr` is also enforced |

> [!IMPORTANT]
> **Honest security claim rule:** Never describe a `--zdr`-only non-TEE server as "cryptographically private from the operator." ZDR is a mandatory building block of confidential inference, and reaches hardware-enforced operator blindness **only** when combined with remote-attested Confidential Compute (RFC-002 Tier 4) and end-to-end client encryption (`OA3E`).

---

## 2. Exact Enforcement Across the OpenAgents Stack

### 2.1 Psionic Inference Runtime (`psionic-qwen4-serve --zdr`)

Passing `--zdr` (or `--confidential`, which sets `zdr_mode = 1`) enforces five concrete behaviors in `psionic/platform/qwen4-serve.c` and `psionic/platform/qwen4-cuda.c`:

1. **Hard Refusal of Trace Capture & Disk Logging:**
   - Combining `--zdr` with `--capture-jsonl <dir>` is a fatal startup error (`exit 2`: `--capture-jsonl is forbidden when --zdr is enabled`).
   - All per-request trace append paths short-circuit when `sv->zdr_mode != 0`.
2. **Complete Disablement of Disk Prefix & L3 Caches:**
   - Clears `prefix_cache_dir`, `prefix_snapshot_save`, and `prefix_snapshot_load` at initialization.
   - `write_snap_file_atomic_for_tenant`, `persist_prefix_snapshot_for_tenant`, and `load_prefix_snapshot_for_tenant` all fail-closed immediately under `zdr_mode`.
   - Passes `l3_cfg.zdr_mode = 1` so unencrypted L3 disk KV persistence is disabled (`l3_enabled: false` in `/health`).
3. **Active GPU HBM/VRAM Zeroing (`ps_zero_slot_kv_and_act`):**
   - On slot release, completion, abort, or session teardown, Psionic executes asynchronous GPU memory overwrites (`cuMemsetD32Async` / `pc_fill` followed by `pc_sync_stream`) across every user-data-bearing GPU buffer:
     - **Attention KV & Indexer slabs:** `d_kv_k[a]`, `d_kv_v[a]`, `d_idx_k_raw[a]`, `d_idx_k_pool[a]`, `d_cell_pos3d`, `d_mtp_cell_pos3d`.
     - **Recurrent Gated DeltaNet & MTP states:** `d_gdn_state`, `d_gdn_conv_hist`, `d_ple_conv_hist`, `d_mtp_h_nextn`, `d_ring_gdn_conv_hist`, `d_ring_ple_conv_hist`, `d_ring_trunk_hc`.
     - **Scratch activations & output logits:** `d_tok_ids`, `d_inp_embd`, `d_res_a`, `d_res_b`, `d_cur`, `d_sub_out`, `d_qkv_buf`, `d_conv_out`, `d_gdn_out`, `d_attn_cur`, `d_moe_logits`, and `d_logits`.
4. **Active Host RAM Scrubbing (`psionic_secure_zero`):**
   - Volatile zeroing (resistant to dead-store compiler elimination) wipes pinned host logits (`h_logits`), `live_tokens`, retired snapshot structs, and evicted/swept vision embeddings before `free()`.
5. **Tenant-Isolated In-Memory Cache Policy & TTL Sweeps:**
   - Calls `qwen4_session_set_cache_policy(sess, tc->salt_id, now_ms, ttl_ms, sv->zdr_mode)` on every request with a default ZDR TTL (`PSIONIC_DEFAULT_ZDR_TTL_S = 3600` s, overridable via `--cache-ttl-sec`), sweeping expired entries and preventing cross-tenant KV prefix hits (`prefix_fork_saved_tokens = 0` across distinct tenants).

### 2.2 Coax Daemon, Tunnel & Rendezvous Relay

- **Loopback-only binding (`apps/daemon/host-tunnel.coax`, `scripts/gcp-confidential-gpu/bootstrap.sh`):** `psionic-qwen4-serve` binds strictly to `127.0.0.1:8093` so no unencrypted HTTP port is ever exposed off-host.
- **Zero-payload-log relay (`apps/daemon/infer-tunnel-relay.coax`):** Stateless in-memory WebSocket pairer with zero database and zero request/payload/SID logging (verified live in [cloud-gpu-tunnel-receipt.md](../agent-q/baselines/cloud-gpu-tunnel-receipt.md): 1 startup banner line only).
- **In-band session rekeying & key zeroization (`apps/daemon/host-tunnel.coax`):** Directional `ChaCha20-Poly1305` keys ratchet every 15 minutes or 1 GiB (`HTUN_FT_REKEY` / `HTUN_FT_REKEY_ACK`) with immediate zeroization of retired keys.
- **Wire disclosure (`apps/daemon/host-infer.coax`, `host-tunnel.coax`):** Propagates `zdr: true` in tunnel invites, `/health`, and `/v1/infer/props` so clients can inspect and enforce ZDR policy.

### 2.3 Client-Side Egress Hygiene (Agent Q)

- **Mandatory outbound secret scrubbing (`packages/agent` + `runtime/agent/q_split_routing.coax`):** Before any prompt leaves the user's machine toward an `external_cloud` route, Agent Q scrubs detected API keys/tokens/secrets locally so sensitive credentials never even enter the remote server's RAM.
- **Client-side retention is separate from server ZDR:** Server-side ZDR guarantees the *remote GPU* retains nothing; the user's *local* OpenAgents Desktop/Mobile SQLite transcript remains under Layer 1 local at-rest encryption on their own device (see [03-at-rest-encryption-and-synced-devices.md](./03-at-rest-encryption-and-synced-devices.md)) unless the user deletes or uses an ephemeral thread.

---

## 3. Threat Model & Honest Security Boundaries

| Threat / Question | Plain Hosted API | `--zdr` Only (Standard VM) | `--zdr` + E2EE Tunnel (RFC-002 Tier 1) | `--zdr` + E2EE + TDX/SEV + NVIDIA CC (RFC-002 Tier 4) |
|---|---|---|---|---|
| Prompt written to server logs or JSONL traces | Vulnerable | **Mitigated** | **Mitigated** | **Mitigated** |
| Prompt recovered from VM disk / SSD after teardown | Vulnerable | **Mitigated** | **Mitigated** | **Mitigated** |
| Next user reads leftover KV/logits in GPU VRAM or RAM | Vulnerable | **Mitigated** (`ps_zero_slot_kv_and_act` + `psionic_secure_zero`) | **Mitigated** | **Mitigated** |
| Tenant B detects Tenant A's prompt via global KV prefix TTFT timing | Vulnerable | **Mitigated** (no cross-tenant sharing) | **Mitigated** | **Mitigated** |
| Relay / proxy / ISP reads prompt in transit | Protected by TLS to edge only | Protected by TLS to edge only | **Mitigated** (end-to-end AEAD) | **Mitigated** (`OA3E` / E2EE bound to TEE quote) |
| Cloud hypervisor or host root dumps live RAM/VRAM during inference | Vulnerable | **NOT mitigated** | **NOT mitigated** | **Mitigated** (Intel TDX / AMD SEV + NVIDIA CC DRAM encryption) |
| Unverified operator swaps server binary to log plaintext | Vulnerable | **NOT mitigated** | **NOT mitigated** | **Mitigated** (measured image / remote attestation quote) |
| Network observer sees request timestamps & approximate payload size | Visible | Visible | Visible *(mitigated by OACI v1 bucket padding)* | Visible *(mitigated by OACI v1 bucket padding)* |

### Residual Operational Risks Even With `--zdr` Enabled

An operator running `--zdr` in production must also harden the surrounding OS so Linux doesn't silently undo Psionic's zero-retention guarantees:

1. **Swap files/partitions:** If the OS swaps `psionic-qwen4-serve` pages to disk, plaintext tokens can land on persistent storage. **Rule:** `sudo swapoff -a` and disable swap in `/etc/fstab` (GCP Ubuntu images have swap off by default; verify with `swapon --show`).
2. **Core dumps:** A process crash with core dumps enabled writes full process RAM to disk (`/var/lib/systemd/coredump`). **Rule:** set `LimitCORE=0` in the `systemd` unit and `fs.suid_dumpable=0`.
3. **Reverse proxies & load balancers:** Nginx/Caddy/Envoy/Cloud Logging can accidentally log headers, query strings, or error bodies. **Rule:** bind `psionic-qwen4-serve` strictly to `127.0.0.1`, terminate E2EE *inside* the enclave (`openagents-host` / OACI v1), and disable body/access logging on any edge proxy.
4. **Local SSD & boot disk lifecycle:** On GCP Spot / Flex-Start, use `--instance-termination-action=DELETE` and `--discard-local-ssd` so ephemeral NVMe disks are discarded on stop/delete.
5. **Metadata is not zeroed by ZDR:** Even under `--zdr` + Confidential Compute, infrastructure telemetry (connection times, duration, billing token totals, approximate byte sizes) still exists unless further masked by RFC-002 OACI v1 deterministic bucket padding and blind usage receipts.

---

## 4. Performance, Caching & UX Tradeoffs

### 4.1 Zeroing Cost vs. Prefix-Caching Tradeoff

- **GPU VRAM zeroing overhead (`ps_zero_slot_kv_and_act`):** Negligible. `cuMemsetD32Async` runs at memory-controller bandwidth (`~3 TB/s` on H100 HBM3) only when a slot retires — sub-millisecond per request, with **zero impact on per-token decode speed**.
- **The real performance cost is disabling global / disk prefix caching:**
  - In our live Confidential H100 benchmark ([2026-12-10-confidential-h100-concurrency-benchmark.md](../psionic/2026-12-10-confidential-h100-concurrency-benchmark.md)) on `Qwen4-35B-A3B-Q4_K_M` (`--zdr`, `--max-slots 8`):
    - Short prompts (`~49` tokens): **`158.5 ms`** TTFT (`C=1`), **`760 ms`** p50 TTFT (`C=8`), **`144.8 tok/s`** aggregate decode.
    - Long Agent Q system prompts (`2,346` tokens): **`2,325 ms`** TTFT (`C=1`, identical to cold prime `2,341 ms`, with `prefix_fork_saved_tokens = 0`), scaling to **`14.8 s`** TTFT at `C=8` because every fresh request prefills the 2.3K prompt cleanly rather than sharing cross-tenant KV state.
- **How we recover long-prompt speed *without* breaking ZDR:**
  1. **Faster Tensor Core batched prefill** on CUDA (`~1,270 tok/s` today → `>20,000 tok/s` roofline drops a 2.3K-token cold ZDR prefill from `2.3 s` to **`~115 ms`** — eliminating the need for risky cross-tenant prefix sharing altogether).
  2. **Within-session tenant-salted RAM KV reuse:** A single authenticated session (`salt_id`) can keep its own RAM-only KV prefix alive for its short TTL (`--cache-ttl-sec`), scrubbed via `ps_zero_slot_kv_and_act` as soon as the session closes or expires — fast multi-turn coding with zero cross-tenant leakage.
  3. **Encrypted L3 cache (`PSQ4ENC3`, RFC-002):** For single-owner/enterprise nodes that *opt in* to encrypted persistence (`--encrypt-disk-cache` with per-tenant AEAD keys and zero plaintext token IDs on disk), never enabled under strict `--zdr`.

---

## 5. Operator & Auditor Verification Checklist

### 5.1 Required Operator Configuration
```ini
# In /etc/systemd/system/psionic-qwen4-conf.service
[Service]
LimitCORE=0
ExecStart=/mnt/nvme/bin/psionic-qwen4-serve \
  --model /mnt/nvme/models/qwen4-35b-a3b/Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf \
  --kernels /mnt/nvme/bin/qwen4-kernels-cuda.ptxb \
  --host 127.0.0.1 \
  --port 8093 \
  --max-slots 8 \
  --zdr
```

### 5.2 Live Verification Commands

```bash
# 1. Confirm ZDR active and disk L3 cache disabled in /health:
curl -fsS http://127.0.0.1:8093/health | jq '{status, zdr, cache_ttl_sec, l3_enabled, disk_cache_encrypted, prefix_fork_saved_tokens}'
# Expected: zdr=true, l3_enabled=false, prefix_fork_saved_tokens=0 (across distinct tenants)

# 2. Confirm --capture-jsonl is hard-refused when --zdr is set (must exit 2):
/mnt/nvme/bin/psionic-qwen4-serve --model /mnt/nvme/models/qwen4-35b-a3b/Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf --zdr --capture-jsonl /tmp/forbidden 2>&1; echo "exit=$?"

# 3. Confirm loopback-only socket and zero swap:
ss -tlnp | grep 8093
swapon --show   # expected: empty

# 4. Canary log-leak test: send a unique canary string in a prompt, then confirm 0 matches in journald/logs:
sudo journalctl -u psionic-qwen4-conf.service --since "5 minutes ago" | grep -c "CANARY_TOKEN" || true
# Expected: 0
```

### 5.3 FAQ

- **Does ZDR mean OpenAgents trains on my prompts?** No. With `--zdr`, prompts are never logged, never captured to JSONL, never written to disk, and are actively zeroed in GPU VRAM and host RAM after the turn completes.
- **If I'm running OpenAgents locally on my Mac (`$0.00` Local track), do I need `--zdr`?** On your own single-user Mac, disk prefix caching (`Snapshot A/B`) gives big TTFT speedups and stays encrypted on your own disk under macOS FileVault + Layer 1 encryption. `--zdr` is primarily for **shared, rented, cloud, or Confidential Compute GPU endpoints** where zero disk persistence and immediate VRAM wiping matter.
- **What is the difference between `--zdr` and `--confidential` in `psionic-qwen4-serve`?** `--confidential` turns on `--zdr` **plus** RFC-002 OACI v1 confidential serving mode (hardware-bound OA3E blind transport and attested usage receipts). `--zdr` alone enforces zero-retention and active memory scrubbing on standard OpenAI-compatible HTTP endpoints (e.g. behind `openagents-host` E2EE tunnels).
- **Can an enterprise require ZDR fail-closed?** Yes — clients and `#authority` routing policies (`runtime/agent/q_split_routing.coax`) can inspect `zdr: true` in `/health` / tunnel metadata and pair it with RFC-002 `openagents.att.v2` hardware TEE quote verification so requests refuse to send if either ZDR or TEE attestation is missing.
