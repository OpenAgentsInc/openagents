# Agent Q Split Inference & Execution — Wave S5 Empirical Receipt (`#14394`, `#14388`)

**Date:** `2026-12-06`  
**Canonical Spec:** [`docs/agent-q/SPLIT_INFERENCE_EXECUTION_SPEC.md`](../SPLIT_INFERENCE_EXECUTION_SPEC.md)  
**Tracking Issues:** `#14388` (Master), `#14389` (Wave S0), `#14390` (Wave S1), `#14391` (Wave S2), `#14392` (Wave S3), `#14393` (Wave S4), `#14394` (Wave S5)  
**Machine-Readable JSON Receipt:** [`split-inference-receipt.json`](split-inference-receipt.json)

## Real Hardware Topology Verified

- **Client / Local Execution Host:** Apple Silicon macOS (`darwin/arm64`, Apple M5 Max `128 GB`, Tailscale IPv4 `100.127.107.31`, packaged `OpenAgents.app` `v1.0.0-rc11` via `apps/desktop/build.sh --pack`, Colima Docker `29.5.2 linux/arm64`)
- **Remote Inference / Linux Execution Host:** NixOS Linux (`linux/x86_64`, `coderos-4080`, Tailscale IPv4 `100.74.238.61`, `NVIDIA GeForce RTX 4080` `15.9 GB` VRAM running `psionic-qwen4-serve` CUDA `qwen4-35b-a3b` `262,144` ctx with `mtp_ready: true` fronted by `openagents-host` inference gateway on strict Tailscale-only `:47110` and workspace RPC on `:47119`)
- **Cost Accounting:** **`$0.00`** across all runs (zero cloud inference fallback; `localOnlyMode: true` signed-out discovery verified).

---

## 1. Packaged `OpenAgents.app` <-> Tailscale Linux CUDA End-to-End Receipt

**Command:** `apps/desktop/build.sh --pack` followed by isolated `OA_SMOKE_EXIT=1 OA_SMOKE_SPLIT_ROUTING=1 OA_SMOKE_SPLIT_HOST=coderos-4080 ./apps/desktop/build/OpenAgents.app/Contents/MacOS/OpenAgents` (`OA_USER_DATA_DIR=/tmp/oa-s4-packaged-e2e-*`).

| Check | Measured Result | Status |
| :--- | :--- | :--- |
| Packaged artifact & auth mode | `isPackaged: true`, `v1.0.0-rc11`, `localOnlyMode: true` (signed out of OpenAgents Cloud / Convex) | **PASS** |
| Control manifest discovery | `desktop-control.json` created with mode `0600` | **PASS** |
| Tier-1 zero-cloud Tailscale discovery | Discovered `coderos-4080@http://100.74.238.61:47110` (`NVIDIA GeForce RTX 4080`, `CUDA`, `45.4 ms` RTT) | **PASS** |
| Real `@effect/ui` DOM clicks | Selected Agent Q -> `split-routing-bar` visible -> clicked `split-brain-pill` -> host card `coderos-4080` (`$0.00`) -> `Test & Qualify` -> selected `coderos-4080` -> provenance strip rendered `Inference: coderos-4080 (Tailscale · CUDA · 76.3 ms RTT) → Tools: This Computer (...) · $0.00` -> opened Settings -> `tailnet-inference-sharing-card` & `--with-psionic-cuda` drawer visible; `bannedCryptoTermsPresent: false` | **PASS** |
| Live `oa-desktop agent-q` CLI split turn | `hosts --infer` (exit `0`), `ui set-routing --inference-host coderos-4080 --exec-host local` (exit `0`), `run --inference-host coderos-4080 --exec-host local --stream --sync-ui` returned exact local Mac marker `TAILNET_SPLIT_7742` (`21.5 s` under concurrent GPU load) while scrubbing `FAKE_API_TOKEN=sk-secret-must-never-leak-999` on wire | **PASS** |
| Warm Turn-2 `Snapshot B` prompt cache | **`3,568 / 3,599` cached tokens (`99.1%`)**, **`0`** intra-epoch prefix invalidations, reply `TAILNET_SPLIT_7742` | **PASS** |
| Local GPU VRAM isolation & 3D telemetry | `localQwen4Running: false` (`0 MB` local Mac GPU VRAM); `Qwen4TelemetryHub` projected `inferenceLocation: "remote_tailnet"`, `inferenceHostLabel: "coderos-4080"`, `networkRttMs: 76.3` | **PASS** |
| Slash commands | `/infer status` & `/exec status` executed cleanly inside Desktop chat thread | **PASS** |

*(Wave S2 standalone live headline benchmark on idle RTX 4080 also measured `123.2 tok/s` decode and `3,479 / 3,520` (`98.8%`) Snapshot B cache hit with `0` local GPU boot calls and `6` scrubbed secrets.)*

---

## 2. Failure-Mode & Resilience Matrix (`F1`–`F12`, Spec §11)

All 12 failure modes were exercised live against `coderos-4080` (`100.74.238.61:47110` & `:47119`) and native macOS Coax `openagents-host` daemons:

| ID | Failure Mode | Empirical Measurement / Verification | Status |
| :--- | :--- | :--- | :--- |
| **F1** | Tailscale drop / TCP reset mid-stream | Abrupt socket destroy mid-SSE settled cleanly as interrupted error, `untouched.txt` intact (`repoIntact: true`), `cloudFallbackCount: 0` | **PASS** |
| **F2** | Tailscale Direct P2P vs. DERP Relay | Live `tailscale status --json` detected `coderos-4080` `directP2p: true` (`84.1 ms` RTT); provenance formatter distinguishes `Tailscale` vs. `Tailscale DERP` (`$0.00`) | **PASS** |
| **F3** | Remote Linux GPU busy / FIFO queue | Dual simultaneous clients against `coderos-4080:47110`: Client A (`397.5 ms`), Client B received live FIFO `oa_queue` SSE event (`hasQueueEvent: true`, `578.0 ms`), zero dropped responses | **PASS** |
| **F4** | Cold/warm GPU wake (`/v1/infer/ensure`) | Signed `POST /v1/infer/ensure` returned `state: "ready"`, `NVIDIA GeForce RTX 4080`, `262,144` ctx in `136.0 ms` | **PASS** |
| **F5** | Cross-OS hallucination (`darwin` vs `linux`) | `StepZeroProbe` over `:47119` reported `Linux/x86_64` while local host reported `darwin/arm64`; `bindConversationRemoteExecution` switches & restores cleanly | **PASS** |
| **F6** | Mid-turn steer burn on remote GPU | Active 512-token RTX 4080 stream cancelled via `POST /v1/infer/cancel` over Tailscale: `cancelled: true` in **`53.4 ms`** (`36.3 ms` in Wave S1 LAN-idle check) | **PASS** |
| **F7** | Multi-client KV / session collision | Simultaneous `X-OA-Session-Key` streams returned exact isolated payloads (`ALPHA_SESSION_111` vs `BETA_SESSION_222`), `crossSessionBleed: false` | **PASS** |
| **F8** | Symlink / path traversal escape on remote FS | Live Linux Tailscale `:47119` `FsRead`: valid `hello.txt` succeeded; symlink `escape_link -> /etc/hostname` and `../../etc/passwd` refused fail-closed (`path_refused`) | **PASS** |
| **F9** | Stale or revoked `NIP-HOST` grant mid-stream | Native Coax `host forget <pubkey>` mid-stream aborted active SSE in **`108.9 ms`** (`<= 150 ms` spec budget); stale epoch rejected HTTP `403`; client `invalidateGrant()` cleared credentials | **PASS** |
| **F10** | Local `.env` / secrets egress to remote brain | `scrubSplitEgressText` (`QSecretEgressPolicy = "scrub_secrets"`) redacted `5` secrets (OpenAI, Anthropic, AWS, Bearer JWT, RSA PEM) with `0` secret bytes on wire while preserving non-secret workspace tokens | **PASS** |
| **F11** | Unauthenticated `0.0.0.0` / LAN exposure | `ss -tlnp` confirmed strict bind `100.74.238.61:47110` (zero `0.0.0.0` / `[::]`); unauth `/v1/infer/props` & `/v1/chat/completions` returned `403`; SSRF guard denied `192.168.1.10`, `8.8.8.8`, `169.254.169.254` | **PASS** |
| **F12** | Dual-ownership GPU double-load | `openagents-host` inference gateway proxied the single warm `psionic-qwen4-serve` process on `coderos-4080` (`remotePsionicServeProcesses: 1`, `doubleLoadPrevented: true`) | **PASS** |

---

## 3. Live Split `/tbench fix-git` Receipt

- **Inference (`Brain`):** `coderos-4080` (`http://100.74.238.61:47110`, NVIDIA GeForce RTX 4080 CUDA over Tailscale)
- **Execution (`Tools`):** Local macOS Colima Harbor Docker container (`unix://$HOME/.colima/oa-agent0/docker.sock`, image `alexgshaw/fix-git:20251031`, `/app/personal-site`)
- **Result:**
  - **Official Terminal-Bench Verifier:** **`PASS` (`reward = 1`, `2/2` pytest criteria: `test_about_file`, `test_layout_file`, verifier duration `28.5 s`)**
  - **Remote CUDA turns:** `17` remote inference route resolutions (`17` telemetry frames), total wall time `123.7 s`
  - **Local Mac GPU boots:** **`0`** (`0 MB` local GPU VRAM)
  - **Cost:** **`$0.00`**

---

## 4. `#authority` Coax Mutation Proofs (Waves S0–S3)

| `#authority` Module | Mutants | Killed | Survived | Equivalent |
| :--- | :---: | :---: | :---: | :---: |
| `runtime/agent/q_split_routing.coax` | `129` | `128` | **`0`** | `1` |
| `apps/daemon/host_grants.coax` (`HA_INFER`) | `142` | `141` | **`0`** | `1` |
| `runtime/agent/workspace/tools_policy.coax` | `355` | `353` | **`0`** | `2` |
| **Total** | **`626`** | **`622`** | **`0`** | **`4`** |
