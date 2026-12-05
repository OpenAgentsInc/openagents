# PirateFace Swarm Distribution Audit & Pure Coax BitTorrent v2 Roadmap (Option C2)

**Date:** 2026-12-04  
**Status:** **Architectural Decision Recorded — Selected Option C2 (100% Pure Coax BitTorrent v1+v2 Engine)**  
**Master Tracking Issue:** [`#14370`](https://github.com/OpenAgentsInc/openagents/issues/14370) (`#14362`–`#14369`)  
**Scope:** `openagents` (`apps/desktop/`, `packages/agent/`, `apps/cli/`, `apps/daemon/`, `runtime/`, `scripts/`) + `coax` (`vendor/coax/coax/{platform,lib}/`) + `psionic` (`vendor/psionic/psionic/lib/`) + upstream `github.com/pirateface/{pirateface_cli,swarm-graph}` (`v0.2.41` / `v0.8.0`)

---

## 1. Executive Summary & Architectural Decision

Today, OpenAgents and Psionic download local model weights exclusively over single-origin HTTPS from Hugging Face (`https://huggingface.co/<org>/<repo>/resolve/...`) across three separate codepaths, all converging on `~/.openagents/models/` and pinned SHA-256 verification.

Auditing `pirateface/pirateface_cli` (`v0.2.41`), `pirateface/swarm-graph` (`v0.8.0`), and live responses from `https://pirateface.co` established three decisive facts:

1. **PirateFace is an open BitTorrent v1+v2 (BEP 52) network with a compact public JSON/tracker/DHT wire surface — we do NOT need their Python CLI to join, download from, or seed to their network.**
2. **16 out of 17 pinned model/companion SHA-256 artifacts across OpenAgents Desktop, CLI, and Psionic are already indexed on PirateFace today** when queried by content hash (`POST /api/files/by-sha256`), including Qwen4 (`Q4_K_M`, `UD-IQ2_XS`, `Q8_0`, `MTP`, `MMPROJ`), Inkling 2 Mini (`IQ4_NL`, `AD-Q4_K`, `AD-IQ3_S`, `AD-IQ2_M`, `LoRA`, `DSpark MTP` across 120 sibling swarms), `Parakeet TDT v3`, `Elephant-1`, and `Mammoth-1`.
3. **Bundling `pirateface_cli` (Option A) or pure-JS `webtorrent` (Option B) fails hard technical requirements, and building a pure Coax BitTorrent v1+v2 stack (Option C2) strictly dominates wrapping C++ `libtorrent` (Option C1) once four `coax/platform` primitives and four residential swarm protocols are built.**

### Architectural Decision (2026-12-04): Option C2 — Pure Coax BitTorrent v1+v2 + Unified Hugging Face `Range` Co-Scheduler

We selected **Option C2**: implement a first-party, `#authority`-verified BitTorrent v1+v2 (BEP 52) stack directly in Coax (`vendor/coax/coax/lib/bittorrent/` + `runtime/torrent/`), speaking PirateFace's open discovery/tracker/DHT protocol as our **primary** model transport and fusing our authenticated Hugging Face HTTPS `Range` streamer into the **same piece/block bitmap** as our automatic piece-level backup (`#14370`).

```mermaid
flowchart TB
    Req["User / Pylon / CLI requests model variant\n(pinned fileName, expectedBytes, sha256, SwarmLocator piecesRoot + btmh)"]
    Req --> PinCheck{"Pinned btmh / .torrent\nor PirateFace API / DHT?"}

    PinCheck -->|"0ms pinned btmh + POST /api/files/by-sha256\n(+ cached shard mirror / BEP 44 pf keep / NIP-PYLON)"| CoSched["Option C2 Unified Coax Piece Co-Scheduler\n(Single BEP 52 16 KiB / Piece Bitmap over .part)"]
    PinCheck -->|"Unlisted gated repo / Range-only"| CoSched

    SwarmPeers["BitTorrent v1+v2 Swarm (Primary)\nPer-file btmh + Hybrid repo + tracker.pirateface.co:6969\n+ Mainline DHT + LAN LSD + uTP LEDBAT + MSE"] --> CoSched
    HFRange["Authenticated HF HTTPS Range Worker (Backup)\nIdle while swarm healthy; surgically fills stalled\nor missing piece ranges only"] --> CoSched

    CoSched -->|"Piece 0 (<1s)"| P0Gate["Fail-Fast GGUF v3 / Safetensors Header Gate (#14359)"]
    P0Gate -->|"All pieces 16 KiB Merkle-verified"| Gate["OpenAgents Admission Gate\n(Exact length + full SHA-256 + atomic manifest.json)"]

    Gate -->|"Atomic rename to\n~/.openagents/models/<dir>/<file>"| Ready["Model Ready for Psionic Metal / CUDA\n+ Zero-Copy O_RDONLY Seeding on PirateFace Swarm"]
```

---

## 2. Audit of Current Model Downloading Across OpenAgents & Psionic

Model acquisition currently lives in **both** `openagents` (TypeScript/Electron + Coax CLI + Pylon installer) and `psionic` (`vendor/psionic`, `#authority` model pins and manifests). Every path uses direct HTTPS from Hugging Face (`resolve/<revision>/<file>`):

| Surface | Repository & Files | Models Covered | Current Download & Verification Mechanism |
| --- | --- | --- | --- |
| **Desktop & Agent Sidecar Store** | `openagents`: `apps/desktop/src/main/psionic/{catalog,store,storeIo,localModelController}.ts`, `packages/agent/src/sidecars/{catalog,store,localModelController}.ts` | **Inkling 2 Mini** (`IQ4_NL`, `AD-Q4_K`, `AD-IQ3_S`, `AD-IQ2_M`, `LoRA`, `Maple` attention slice, `Mix-16G`, `Mix-12G`, `DSpark MTP`) + **Qwen4-35B-A3B** (`Q4_K_M`, 2-shard `UD-IQ2_XS`, `Q8_0`, `MTP Q4_K_M`, `MMPROJ BF16`) | Node `fetch()` with `Range: bytes=<cur>-<end>` into `<file>.part` under `~/.openagents/models/<dir>/`, 3 retries, disk-headroom precheck (`512 MiB`), optional `HF_TOKEN` (`safeStorage` / `~/.openagents/hf-token` / `~/.cache/huggingface/token`), `validateGGUFHeader()` (`inkling2_loop` / `qwen4exp`), 4 MiB chunked SHA-256 sweep, atomic promotion + `manifest.json`. |
| **OpenAgents CLI (`transcribe` & `models`)** | `openagents`: `apps/cli/transcribe.coax`, `apps/cli/parakeet.coax`, `apps/cli/models.coax`, `apps/cli/model-identity.coax` | **Whisper** (`ggml-*.bin` from `ggerganov/whisper.cpp`), **Parakeet TDT 0.6B v3** (`541d1f99...`), **gpt-oss-20b** (`6cee5e81...`) | `transcribe fetch` shells out to `curl -fL --retry 3` into `~/.openagents/models/whisper/ggml-<name>.bin.part` (no SHA-256 check on legacy Whisper). `parakeet` refuses implicit downloads and enforces `#authority` size + SHA-256 (`oa_pk_verified`) on `model.safetensors` + `tokenizer.json`. |
| **Psionic Model Pins & Pylon Fetcher** | `psionic`: `psionic/lib/model-pins.coax`, `psionic/lib/ops/model-manifest.coax`<br>`openagents`: `scripts/join-pylon.sh`, `scripts/pylon-fetch-model.py` | **Base Labs `elephant-1`** (`b3f8a934...`, 18.8 GB) & **`mammoth-1`** (`61cec44c...`, 54.7 GB across 2 shards) | `#authority` Coax contract (`pmd_manifest` / `mp_manifest`) emits exact file names, byte counts, SHA-256 digests, and `https://huggingface.co/<origin>/resolve/<revision>/<name>` URLs. `pylon-fetch-model.py` acquires an `flock`, runs `curl --continue-at -` into `<name>.part`, verifies SHA-256, and writes `source.json` before `psionic-serve` starts. |

### Why Our Existing Store Design Fits P2P Transport Cleanly

`PsionicModelStore` (`apps/desktop/src/main/psionic/store.ts`) and Psionic's `mp_admit` / `pylon-fetch-model.py` **already separate byte transport from cryptographic admission**:
- Transport writes untrusted bytes into `*.part` while emitting `{ phase: "downloading", downloadedBytes, totalBytes, bytesPerSec, etaSeconds }`.
- Admission independently checks GGUF/safetensors structure, exact byte length, and full-file SHA-256 before renaming `*.part` to the canonical filename and writing `manifest.json`.
- Because admission trusts **pinned SHA-256 digests** rather than TLS origin authority, bytes fetched from untrusted BitTorrent peers carry the **exact same cryptographic guarantee** as bytes fetched from Hugging Face CDN — with BEP 52 adding 16 KiB block-level SHA-256 Merkle verification *during* transfer so corrupt peer blocks are dropped immediately rather than discovered after downloading 36–60 GB.

### Latent Catalog Discrepancy Caught During This Audit (`#14362`)

Cross-checking `apps/desktop/src/main/psionic/catalog.ts` against both PirateFace (`POST /api/files/by-sha256`) and Hugging Face (`HEAD` `X-Linked-Size` / `X-Linked-ETag`) surfaced a live byte-length mismatch on **`QWEN4_35B_A3B_IQ2XS_SHARDS`** (`unsloth/Qwen4-35B-A3B-GGUF`):

| Shard | `catalog.ts` `expectedBytes` | Actual HF `X-Linked-Size` & PirateFace `length` | Delta | Impact in `store.ts` |
| --- | ---: | ---: | ---: | --- |
| `Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf` | `12,949,957,632` | `12,954,108,000` | `+4,150,368 B` | `streamRangeUrlToPartFile` stops early or `runMultiShardDownloadAndVerify` (`store.ts:1195`) fails size check despite matching SHA-256 `cce1a248...`. |
| `Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf` | `11,520,259,072` | `11,520,258,240` | `-832 B` | Stream hits EOF 832 bytes short of `expectedBytes` and throws `Download truncated` (`store.ts:519`). |

---

## 3. How PirateFace Actually Works (Protocol & Network Dissection)

Inspecting `pirateface_cli` (`v0.2.41`) and `swarm-graph` (`v0.8.0`) shows that PirateFace is structured around **five open protocol layers**. None of them require running `pirateface_cli`:

### 3.1 Layer 1 — Content-Addressed File & Per-File Swarm Lookup (Ideal for OpenAgents)

Because OpenAgents pins exact SHA-256 hashes per file/shard rather than blindly pulling whole Hugging Face repos (which often contain 300+ GB of redundant quantizations), PirateFace's **SHA-256 -> BEP 52 Merkle Root** API is tailor-made for us:

1. **`POST https://pirateface.co/api/files/by-sha256`**
   - Request: `{"hashes": ["<sha256_hex>", ...]}` (up to 200 hashes; `POST /api/trust/by-sha256` also exists for provenance metadata).
   - Response: `{ "<sha256>": [{ "repoId", "infohash" (v1), "path", "length", "root" (BEP 52 pieces root), "sha256" }, ...] }`.
   - **Key property:** Even if the upstream repo URL in our catalog (`ggml-org/Inkling-2-Mini-GGUF`) is not listed under that repo name on PirateFace, any community upload holding the **identical file SHA-256** matches immediately and returns its BEP 52 `root`.
2. **`GET https://pirateface.co/api/files/<root>`**
   - Returns the **single-file BEP 52 v2 swarm** for that exact file:
     ```json
     {
       "root": "f8083d88c1a509c0a7b6b82a9d9a2ee90eec87eaba873fd53b8df4a8a929901b",
       "name": "mtp.safetensors",
       "length": 635801416,
       "infohashV2": "70d5f2014a192ce27f0a266f096401748d5407f856d2868e55dccaec59aa551b",
       "magnet": "magnet:?xt=urn:btmh:122070d5f201...&tr=udp%3A%2F%2Ftracker.pirateface.co%3A6969%2Fannounce&ws=...",
       "seeders": 1,
       "siblings": 120,
       "torrent": "/api/files/f8083d88c1a509c0a7b6b82a9d9a2ee90eec87eaba873fd53b8df4a8a929901b.torrent"
     }
     ```
   - **Why per-file v2 swarms matter:** Every hybrid v1+v2 repo torrent on PirateFace computes a per-file BEP 52 SHA-256 Merkle tree over 16 KiB blocks (`seed/hybrid.py`). Any shared file >= 1 MiB gets its own pure-v2 `.torrent` (`urn:btmh:1220<infohashV2>`) uniting seeders across every repo fork (`siblings: 120` on `mtp.safetensors`, `siblings: 5` on `Inkling-2-Mini-Uncensored-AD-Q4_K.gguf`). Downloading the per-file `.torrent` writes **one clean file** with zero BEP 47 `.pad/` files on disk.

### 3.2 Layer 2 — Repo / Quant Hybrid Torrents, Trackers & WebSeeds

- **`GET https://pirateface.co/api/torrents?repo=<org/model>[&quant=<id>]`**:
  - Returns `repoId`, `revision`, `seeders`, `leechers`, `infohash` (v1), `magnet` (containing both `xt=urn:btih:<v1>` and `xt=urn:btmh:1220<v2>`), `torrent` (`/api/torrents/<v1>.torrent`, capped at <= 4 MB download / <= 3 MB upload), `files: [{path, sha256}]`, and `quants: [{quant, revision, files}]`.
  - Hybrid torrents align every file to piece boundaries using BEP 47 pad files named `.pad/<n>-<length>` (`seed/hybrid.py`) with piece sizes scaled from `256 KiB` (`1 << 18`) up to `256 MiB` (`1 << 28`) so torrents up to ~15.3 TB stay under 57,000 pieces (~3 MB `.torrent`).
- **Trackers (`GET https://pirateface.co/api/trackers`)**:
  - Public unauthenticated trackers: `udp://tracker.pirateface.co:6969/announce` and `http://tracker.pirateface.co:6969/announce` (`min_announce_interval = 60s`).
  - Passing `Authorization: Bearer <PIRATEFACE_KEY>` appends an account-specific tracker URL solely to credit upload statistics on `pirateface.co`; **joining, downloading, and seeding on the public swarm requires no API key or account**.
- **BEP 19 WebSeeds (`ws=`)**:
  - PirateFace magnets include `ws=https://pirateface.co/api/ws/<org>/<repo>/<commit>/...` (302-redirecting to PirateFace's HTTP webseed server).

### 3.3 Layer 3 — Serverless Fallbacks (`pf index` Shards & `pf keep` BEP 44 DHT)

1. **Weekly Sharded Magnet Index (`index/mirror.py`, `index/shards.py`):** A hybrid torrent (`BOOTSTRAP_MAGNET` `btih:5f47f5c8edd0ffde0142229bb1fbe111f33d773f`) containing `shards/YYYY-MM-DD.txt` and chronological `shards/removed-YYYY-MM-DD.txt` retirements.
2. **Deterministic BEP 44 Mutable DHT Pointers (`keep/key.py`, `keep/record.py`):** Derives an Ed25519 keypair from normalized `org/model` via RFC 5869 `HKDF-SHA256(salt=0x00*32, ikm="org/model", info="pirateface/keep/v1")` with BEP 44 salt `"pf-keep/v1"` (`target = SHA1(pubkey || "pf-keep/v1")`), storing up to 4 `{ih, ih2, n, sz, f, at}` entries (<= 1000 bytes bencoded) directly on the Mainline BitTorrent DHT.

### 3.4 Layer 4 — Community Submission & Merkle Block Proofs (`POST /api/community-torrents`)

To prevent poisoned `.torrent` listings without downloading 100+ GB per submission, PirateFace challenges submitters (`seed/proofs.py`) for random **16 KiB block indices** and verifies the BEP 52 Merkle sibling path against byte ranges fetched from Hugging Face.

### 3.5 Bonus UI Layer — `pirateface/swarm-graph`

`swarm-graph` (`v0.8.0`, ~394 LOC wrapping `force-graph` on 2D Canvas) renders server-positioned peer-map pyramids (`GET /api/v1/simple`) across `tracker`, `dht-band`, `peer-state`, and `category` tiers with `pulse()` animations. For OpenAgents Desktop, we build native `@effect/ui` swarm indicators directly in `@openagentsinc/ui` (`#14369`).

---

## 4. Live Empirical Coverage of OpenAgents' Pinned Models on PirateFace

Queried live against `https://pirateface.co/api/files/by-sha256`, `GET /api/files/<root>`, and `GET /api/torrents?repo=...` on **2026-12-04**:

| OpenAgents / Psionic Artifact | Expected Size | SHA-256 Prefix | PirateFace `by-sha256` Matches | BEP 52 `root` Prefix | Repo / Swarm Status on PirateFace |
| --- | ---: | --- | ---: | --- | --- |
| **Qwen4 35B-A3B (`Q4_K_M`)** | 36.01 GB | `064e8f1ca0dd...` | **1** | `4689736b18cb4529` | Listed (`ggml-org/Qwen4-35B-A3B-GGUF`, v2 per-file + hybrid + WebSeed) |
| **Qwen4 35B-A3B (`UD-IQ2_XS` 1/2)** | 12.95 GB* | `cce1a248ac22...` | **1** | `4ed7fffbcfad2109` | Listed (`unsloth/Qwen4-35B-A3B-GGUF`, 1 seeder, 13 leechers) |
| **Qwen4 35B-A3B (`UD-IQ2_XS` 2/2)** | 11.52 GB* | `419b93856e79...` | **16** | `515358ea0b975c8e` | **16 sibling torrents** share this exact shard root |
| **Qwen4 35B-A3B (`Q8_0`)** | 59.40 GB | `346e63634df6...` | **1** | `5c1de0b2c4a16b99` | Listed (`ggml-org/Qwen4-35B-A3B-GGUF`) |
| **Qwen4 MTP (`Q4_K_M`)** | 1.29 GB | `f77f351497d0...` | **1** | `4d06425f0391074e` | Listed (`ggml-org/Qwen4-35B-A3B-GGUF`) |
| **Qwen4 Vision (`MMPROJ BF16`)** | 0.90 GB | `1beaf1fe78ba...` | **1** | `8cbcb29f06a16393` | Listed (`ggml-org/Qwen4-35B-A3B-GGUF`) |
| **Inkling 2 Mini (`IQ4_NL`)** | 17.63 GB | `cbdf3fa9dc50...` | **2** | `df73a7d7d3d31c69` | Canonical `ggml-org/Inkling-2-Mini-GGUF` is 404, **but 2 community repos carry exact SHA-256** |
| **Inkling Uncensored (`LoRA`)** | 43.81 MB | `42914b85c874...` | **5** | `e698f6bf6b62b990` | Listed (`AtomicChat/...` has **13 seeders** + 4 sibling repos) |
| **Inkling Uncensored (`Maple`)** | 2.29 GB | `de1ab65c04db...` | **0** | — | Uses `httpRangeEnd: 2_287_385_183` prefix slice in `catalog.ts`; solved in Option C2 via piece-range slicing (`#14366`) |
| **Inkling Uncensored (`AD-Q4_K`)** | 16.53 GB | `36e99f1f56ca...` | **5** | `b34af5ca1dbd7d1d` | Listed across **5 sibling torrents** (`AtomicChat/...` 13 seeders) |
| **Inkling Uncensored (`AD-IQ3_S`)** | 13.34 GB | `23a8e6792481...` | **4** | `974900333e1aa665` | Listed across **4 sibling torrents** (`AtomicChat/...` 13 seeders) |
| **Inkling Uncensored (`AD-IQ2_M`)** | 8.67 GB | `fca99d488bff...` | **4** | `e69473dc1bda88b3` | Listed across **4 sibling torrents** (`AtomicChat/...` 13 seeders) |
| **DSpark MTP (`mtp.safetensors`)** | 635.80 MB | `7c3b651317f0...` | **120** | `f8083d88c1a509c0` | **`thinkingmachines/Inkling-2-Mini` (43 seeders) + 120 sibling torrents** |
| **Parakeet TDT 0.6B v3** | 2.51 GB | `3a2026366188...` | **1** | `c45e82eef22177cd` | Listed (`nvidia/parakeet-tdt-0.6b-v3` at exact pinned rev `541d1f99`, 1 seeder) |
| **Elephant-1 (`model.safetensors`)** | 18.82 GB | `682f02348dfe...` | **1** | `f42bec9622450382` | Listed (`baselabs/elephant-1`; repo commit moved to `c54a55...`, weights SHA-256 unchanged) |
| **Mammoth-1 (`00001-of-00002`)** | 49.83 GB | `29701f9a7b13...` | **1** | `a0c61039f1486af7` | Listed (`baselabs/mammoth-1`) |
| **Mammoth-1 (`00002-of-00002`)** | 4.89 GB | `4da0ff547681...` | **1** | `a80d3f229fa27fb9` | Listed (`baselabs/mammoth-1`) |

---

## 5. Deep Dive: Option C2 (Pure Coax) vs. Alternatives & How C2 Achieves Full Parity + Structural Superiority

### 5.1 Why Options A, B, and C1 Were Rejected in Favor of Option C2

- **Option A (`pirateface_cli` Python dependency) — Rejected:** Violates OpenAgents' no-shipped-Python rule (`AGENTS.md`); `pirateface.pth` / `hook.py` exist only to monkeypatch Python's `huggingface_hub`; `session.py` deletes temp downloads on exit and requires an external user-installed qBittorrent/Transmission RPC daemon to seed.
- **Option B (Pure-JS `webtorrent` in Electron) — Rejected:** Lacks **BEP 52 (BitTorrent v2)** support, making it completely blind to PirateFace's per-file `urn:btmh:1220...` swarms and 16 KiB Merkle block proofs while causing heavy Node heap/GC pressure on 60 GB checkpoints.
- **Option C1 (`libtorrent-rasterbar` C++20 sidecar) — Superseded by Option C2:** While `libtorrent` provides immediate residential networking features, it pulls ~180K LOC of C++/Boost template attack surface into our anonymous-peer boundary, imposes a cross-OS C++/Boost build tax, and splits BitTorrent piece state from our authenticated Hugging Face `Range` downloader.

### 5.2 Closing Every Platform & Residential Gap in Option C2

Auditing `vendor/coax/coax/platform/socket-native.{h,c}` and `coax/lib/crypto/sha256-kernel.coax` identified the exact engineering work required so Option C2 sacrifices **nothing** relative to `libtorrent`:

1. **Four Coax Platform-Layer Upgrades (`#14363`):**
   - **Dual-Stack WAN & Multicast UDP:** Lift `cxudp_*` beyond loopback `127.0.0.1` (`CXUDP_MAX = 8`) to support IPv4/IPv6 WAN `sendto`/`recvfrom` (UDP trackers, DHT, uTP, NAT-PMP) and LAN multicast group membership (`239.192.152.143:6771` for BEP 14 LSD, `239.255.255.250:1900` for SSDP).
   - **Multi-FD Readiness Polling & Bulk Slice Socket I/O:** Replace 1-byte-per-call `cxsock_byte`/`cxsock_write` and `CXSOCK_MAX = 32` single-fd waits with bulk slice `read`/`write` and a `>= 256`-slot `poll`/`WSAPoll` event loop (`cxnet_poll`).
   - **Random-Access 64-Bit `pread` / `pwrite` & `O_RDONLY` Seed Handles:** Write out-of-order 16 KiB blocks directly into 60+ GB `.part` files without seek races, and seed verified `~/.openagents/models/` files via read-only descriptors concurrently with `psionic-*-serve` `mmap`.
   - **Hardware-Accelerated SHA-256 (`FEAT_SHA256` / CommonCrypto / `SHA-NI`):** Achieve `3–4+ GB/s/core` (`3–10×` lower laptop CPU/battery than scalar `sha256-kernel.coax`), verified bit-for-bit against `#authority` `sha256-kernel.coax`.

2. **Four Residential Swarm Parity Subsystems (`#14365`, `#14367`, `#14368`):**
   - **NAT-PMP / PCP + UPnP-IGD + BEP 55 `ut_holepunch`:** Enables two OpenAgents Desktop users both behind residential home NATs to establish direct peer connections (with `< 150 ms` non-blocking unmap on quit, avoiding `libtorrent`'s 20s+ UPnP destructor hang).
   - **uTP with LEDBAT Delay-Based Congestion Control (BEP 29):** Measures one-way microsecond queuing delay (`100 ms` target) so background seeding saturates idle uplink and yields within milliseconds when voice/Zoom/SSH traffic starts—zero home-router bufferbloat.
   - **MSE / Protocol Encryption:** Diffie-Hellman + RC4-drop1024 stream obfuscation so cellular, campus, and DPI-throttling ISPs cannot `RST` or throttle `\x13BitTorrent protocol` handshakes.
   - **BDP-Pipelined Scheduler + Endgame Duplicate Requests:** Scales in-flight 16 KiB block windows (`4..256` blocks) to saturate 1+ Gbps fiber and fans out duplicate endgame requests with instant `CANCEL` so downloads never stall at 99%.

### 5.3 Five Structural Advantages Unique to Option C2

Once at parity, Option C2 delivers five capabilities `libtorrent` (C1) cannot:

1. **Unified Swarm + Authenticated Hugging Face `Range` Piece Co-Scheduler (`#14366`):** Swarm peers and authenticated HF `Range` requests share **one BEP 52 piece bitmap**. If peers deliver 98% of a 36 GB GGUF and 2 pieces stall, HF surgically fetches *only* those 2 pieces, Merkle-verifies them against `piecesRoot`, and immediately seeds them to other peers—with `HF_TOKEN` strictly confined to Hugging Face origins and native support for `httpRangeEnd` prefix-slice overlays (`Inkling Maple`).
2. **Sub-Second Piece-0 Fail-Fast GGUF v3 / Safetensors Admission (`#14366` + `#14359`):** Prioritizes piece `0` first and runs zero-tensor GGUF v3 / `.safetensors` architecture & memory validation in `< 1s` rather than after downloading 60 GB.
3. **Memory-Safe `#authority` Untrusted Peer Boundary (`#14364`):** Replaces ~180K LOC of C++/Boost facing anonymous internet peers with bounds-checked `#authority` Coax verified to **0 surviving mutants**.
4. **Single ~200 KB Native Engine Across Desktop, CLI, Daemon, and Pylon (`#14369`):** Compiles straight to C across `darwin-arm64`, `linux-x64/arm64`, and `win32-x64` with zero Boost/C++20 build tax—turning every headless Pylon GPU server into an always-on public seeder.
5. **Hybrid `NIP-PYLON` + PirateFace Peer Discovery (`#14367`):** Discovers high-bandwidth OpenAgents seeders in `< 200 ms` over signed Nostr `NIP-PYLON` beacons alongside PirateFace trackers, Mainline DHT, and LAN LSD.

---

## 6. Master Implementation Roadmap (`#14370`)

Tracked under Master Issue [`#14370`](https://github.com/OpenAgentsInc/openagents/issues/14370). Phases **P0 (`#14362`), P1 (`#14363`), and P2 (`#14364`) have zero mutual dependencies** and can execute immediately in parallel; once P3 (`#14365`) lands, **P4 (`#14366`), P5 (`#14367`), and P6 (`#14368`) also execute in parallel**.

| Phase | Issue | Scope & Deliverables | Key Dependencies |
| --- | --- | --- | --- |
| **P0** | [`#14362`](https://github.com/OpenAgentsInc/openagents/issues/14362) | Fix `QWEN4_35B_A3B_IQ2XS_SHARDS` `expectedBytes`, pin `SwarmLocator` (`piecesRoot`, `infohashV2`) across all 16 catalog artifacts, and build PirateFace REST discovery client (`pirateface.coax` + `piratefaceClient.ts`). | None *(parallel start)* |
| **P1** | [`#14363`](https://github.com/OpenAgentsInc/openagents/issues/14363) | `vendor/coax` platform upgrades: dual-stack WAN + multicast UDP, multi-FD `cxnet_poll` (`>= 256` slots) + bulk slice socket I/O, 64-bit `pread`/`pwrite` + `O_RDONLY` seed handles, and hardware SHA-256 (`FEAT_SHA256` / `SHA-NI`). | None *(parallel start)* |
| **P2** | [`#14364`](https://github.com/OpenAgentsInc/openagents/issues/14364) | `#authority` Coax BitTorrent v1+v2 core (`0` surviving mutants): non-recursive `bencode.coax`, `metainfo.coax` + `path_guard.coax`, BEP 52 `merkle.coax` + 16 KiB block proofs, and `hybrid_builder.coax`. | None *(parallel start)* |
| **P3** | [`#14365`](https://github.com/OpenAgentsInc/openagents/issues/14365) | UDP (BEP 15) & HTTP trackers (`tracker.pirateface.co:6969`), LAN multicast LSD (BEP 14), and BDP-pipelined TCP BEP 52 peer wire + instant Merkle conviction + endgame scheduler. | `#14363`, `#14364` |
| **P4** | [`#14366`](https://github.com/OpenAgentsInc/openagents/issues/14366) | Unified BEP 52 + authenticated Hugging Face `Range` piece co-scheduler (`co_scheduler.coax`), `< 1s` piece-0 fail-fast GGUF v3 header gate (`#14359`), `httpRangeEnd` slice support, and offline shard index mirror. | `#14362`, `#14364`, `#14365` |
| **P5** | [`#14367`](https://github.com/OpenAgentsInc/openagents/issues/14367) | Mainline Kademlia DHT (BEP 5/32/42), deterministic Ed25519 `pf keep` mutable DHT pointers (BEP 44), and signed `NIP-PYLON` Nostr swarm seeder discovery. | `#14363`, `#14364` |
| **P6** | [`#14368`](https://github.com/OpenAgentsInc/openagents/issues/14368) | Residential swarm parity: non-blocking NAT-PMP/PCP & UPnP-IGD port mapping, uTP LEDBAT congestion control (BEP 29), BEP 55 `ut_holepunch`, and MSE/PE handshake obfuscation. | `#14363`, `#14365` |
| **P7** | [`#14369`](https://github.com/OpenAgentsInc/openagents/issues/14369) | End-to-end Desktop (`PsionicModelStore` + Local Models UI), `openagents-host`, CLI (`openagents models fetch/seed/submit`), and Pylon integration; zero-copy `O_RDONLY` seeding; battery/bandwidth policies; and official `ggml-org/Inkling-2-Mini-GGUF` + catalog swarm seeding. | `#14362`–`#14368` |
