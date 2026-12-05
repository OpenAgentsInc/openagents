# PirateFace Swarm Distribution Audit: Making P2P Torrents Primary and Hugging Face Backup

**Date:** 2026-12-04  
**Scope:** `openagents` (`apps/desktop/`, `packages/agent/`, `apps/cli/`, `scripts/`) + `psionic` (`vendor/psionic/psionic/lib/`) + upstream `github.com/pirateface/{pirateface_cli,swarm-graph}` (`v0.2.41` / `v0.8.0`)

---

## 1. Executive Summary & Architectural Verdict

Today, OpenAgents and Psionic download local model weights exclusively over HTTPS from Hugging Face (`https://huggingface.co/<org>/<repo>/resolve/...`) across three separate codepaths, all converging on `~/.openagents/models/` and pinned SHA-256 verification.

Auditing `pirateface/pirateface_cli` (`v0.2.41`), `pirateface/swarm-graph` (`v0.8.0`), and live responses from `https://pirateface.co` reveals three decisive facts:

1. **PirateFace is an open BitTorrent v1+v2 (BEP 52) network with a simple public JSON/tracker/DHT wire surface — we do NOT need their Python CLI to join, download from, or seed to their network.**
2. **16 out of 17 pinned model/companion SHA-256 artifacts across OpenAgents Desktop, CLI, and Psionic are already indexed on PirateFace today** when queried by content hash (`POST /api/files/by-sha256`), including Qwen4 (`Q4_K_M`, `UD-IQ2_XS`, `Q8_0`, `MTP`, `MMPROJ`), Inkling 2 Mini (`IQ4_NL`, `AD-Q4_K`, `AD-IQ3_S`, `AD-IQ2_M`, `LoRA`, `DSpark MTP` across 120 sibling swarms), `Parakeet TDT v3`, `Elephant-1`, and `Mammoth-1`.
3. **Bundling or shelling out to `pirateface_cli` is the wrong boundary, whereas embedding our own BitTorrent v1+v2 engine speaking PirateFace's wire protocol gives us full control AND full network interoperability.**
   - `pirateface_cli` is a Python 3.12–3.13 package built around a `.pth` `sys.meta_path` monkeypatch for `huggingface_hub` (`src/pirateface.pth` -> `huggingface/hook.py`). Shipping CPython + `libtorrent` wheels inside Electron violates OpenAgents' no-shipped-Python rule (`AGENTS.md`), and `pirateface_cli` cannot even background-seed on its own — it deletes its session download cache on process exit (`client/torrent/session.py`) and shells out to an external user-installed **qBittorrent** or **Transmission** daemon RPC to seed.
   - Conversely, pure-JavaScript torrent packages (`webtorrent`) **do not implement BitTorrent v2 (BEP 52)** and therefore **cannot join PirateFace's per-file swarms (`urn:btmh:1220...`)** or verify 16 KiB SHA-256 Merkle block trees in flight.

### Recommended Direction

Make OpenAgents Desktop (`apps/desktop/`) and the host/CLI runtime (`apps/daemon/`, `apps/cli/`) **native BitTorrent v1+v2 peers that speak the PirateFace discovery/tracker/DHT protocol directly**, while retaining our existing `PsionicModelStore` HTTP `Range` downloader against Hugging Face as the automatic stall/missing-swarm fallback:

- **Control:** We own the torrent engine lifecycle, disk layout (`~/.openagents/models/`), piece scheduling, upload rate limits, battery/metered-network pause rules, and SHA-256 + GGUF v3 admission (`manifest.json`). No Python, no `.pth` hooks, no external qBittorrent requirement.
- **Network Effect:** Every OpenAgents Desktop install downloads from PirateFace seeders (plus other OpenAgents peers on WAN and local LAN via LSD) and **seeds verified `.gguf` / `.safetensors` files directly in-place from `~/.openagents/models/` with zero disk duplication** on `udp://tracker.pirateface.co:6969/announce` + Mainline DHT.
- **Zero-Server Resilience:** By pinning BEP 52 `piecesRoot` / `btmh` infohashes alongside `sha256` in our own model catalogs (`catalog.ts` and `model-pins.coax`), OpenAgents peers can swarm every catalog model over DHT + trackers even if **both** `pirateface.co` and `huggingface.co` are unreachable.

```mermaid
flowchart TB
    Req["User / Pylon / CLI requests model variant\n(pinned fileName, expectedBytes, sha256, optional btmh/piecesRoot)"]
    Req --> PinCheck{"Pinned btmh / .torrent\nor PirateFace API reachable?"}

    PinCheck -->|"1. Query POST /api/files/by-sha256\n(or cached shard index / BEP 44 DHT)"| Swarm["Native BitTorrent v1+v2 Engine\n(Per-file BEP 52 btmh swarm + Repo hybrid swarm\n+ tracker.pirateface.co:6969 + DHT + LAN LSD)"]
    PinCheck -->|"Unlisted / API + DHT miss"| HFFallback["Existing HF HTTP Range Streamer\n(streamRangeUrlToPartFile -> .part)"]

    Swarm -->|"16 KiB Merkle block verified\nin flight into .part"| Gate["OpenAgents Admission Gate\n(GGUF v3 / safetensors header + full SHA-256 + atomic manifest.json)"]
    Swarm -->|"Metadata timeout (15s) or\n throughput stall (30s)"| HFFallback
    HFFallback --> Gate

    Gate -->|"Atomic rename to\n~/.openagents/models/<dir>/<file>"| Ready["Model Ready for Psionic Metal / CUDA\n+ In-Place Read-Only Seeding on PirateFace Swarm"]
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
- Because admission trusts **pinned SHA-256 digests** rather than TLS origin authority, bytes fetched from untrusted BitTorrent peers carry the **exact same cryptographic guarantee** as bytes fetched from Hugging Face CDN — with BEP 52 adding 16 KiB block-level SHA-256 Merkle verification *during* transfer so corrupt peer blocks are dropped immediately rather than discovered after downloading 36 GB.

### Latent Catalog Discrepancy Caught During This Audit

Cross-checking `apps/desktop/src/main/psionic/catalog.ts` against both PirateFace (`POST /api/files/by-sha256`) and Hugging Face (`HEAD` `X-Linked-Size` / `X-Linked-ETag`) surfaced a live byte-length mismatch on **`QWEN4_35B_A3B_IQ2XS_SHARDS`** (`unsloth/Qwen4-35B-A3B-GGUF`):

| Shard | `catalog.ts` `expectedBytes` | Actual HF `X-Linked-Size` & PirateFace `length` | Delta | Impact in `store.ts` |
| --- | ---: | ---: | ---: | --- |
| `Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf` | `12,949,957,632` | `12,954,108,000` | `+4,150,368 B` | `streamRangeUrlToPartFile` stops early or `runMultiShardDownloadAndVerify` (`store.ts:1195`) fails size check despite matching SHA-256 `cce1a248...`. |
| `Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf` | `11,520,259,072` | `11,520,258,240` | `-832 B` | Stream hits EOF 832 bytes short of `expectedBytes` and throws `Download truncated` (`store.ts:519`). |

*(Fixing those two constants in `apps/desktop/src/main/psionic/catalog.ts` should be done immediately alongside any downloader work.)*

---

## 3. How PirateFace Actually Works (Protocol & Network Dissection)

Inspecting `pirateface_cli` (`v0.2.41`) and `swarm-graph` (`v0.8.0`) shows that PirateFace is structured around **five clean protocol mechanisms**. None of them require running `pirateface_cli`:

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

### 3.2 Layer 2 — Repo / Quant Hybrid Torrents & Trackers

- **`GET https://pirateface.co/api/torrents?repo=<org/model>[&quant=<id>]`**:
  - Returns `repoId`, `revision`, `seeders`, `leechers`, `infohash` (v1), `magnet` (containing both `xt=urn:btih:<v1>` and `xt=urn:btmh:1220<v2>`), `torrent` (`/api/torrents/<v1>.torrent`, capped at <= 4 MB download / <= 3 MB upload), `files: [{path, sha256}]`, and `quants: [{quant, revision, files}]`.
  - Hybrid torrents align every file to piece boundaries using BEP 47 pad files named `.pad/<n>-<length>` (`seed/hybrid.py`) with piece sizes scaled from `256 KiB` (`1 << 18`) up to `256 MiB` (`1 << 28`) so torrents up to ~15.3 TB stay under 57,000 pieces (~3 MB `.torrent`).
  - Selective single-file download from a multi-file repo torrent works by adding the torrent with `default_dont_download` and enabling only `_pieces_for(ti, wanted_file_indices)`.
- **Trackers (`GET https://pirateface.co/api/trackers`)**:
  - Public unauthenticated trackers:
    - `udp://tracker.pirateface.co:6969/announce`
    - `http://tracker.pirateface.co:6969/announce`
  - Passing `Authorization: Bearer <PIRATEFACE_KEY>` appends an account-specific tracker URL solely to credit upload ratios on `pirateface.co`; **joining, downloading, and seeding on the public swarm requires no API key or account**.
- **BEP 19 WebSeeds (`ws=`)**:
  - PirateFace magnets include `ws=https://pirateface.co/api/ws/<org>/<repo>/<commit>/...` (which 302-redirects to PirateFace's HTTP webseed node). When `seeders == 0`, BEP 19-capable torrent clients still complete the torrent via HTTP piece requests and immediately become live BitTorrent seeders.

### 3.3 Layer 3 — Serverless Fallbacks (`pf index` Shards & `pf keep` BEP 44 DHT)

PirateFace includes two mechanisms so lookups survive `pirateface.co` downtime:
1. **Weekly Sharded Magnet Index (`index/mirror.py`, `index/shards.py`):** A hybrid torrent (`BOOTSTRAP_MAGNET` `btih:5f47f5c8edd0ffde0142229bb1fbe111f33d773f`) containing `shards/YYYY-MM-DD.txt` (one magnet per line carrying repo + commit in its `ws=` path) and `shards/removed-YYYY-MM-DD.txt` (retired v1 infohashes).
2. **Deterministic BEP 44 Mutable DHT Pointers (`keep/key.py`, `keep/record.py`):** Anyone can derive an Ed25519 keypair from normalized `org/model` via RFC 5869 `HKDF-SHA256(salt=0x00*32, ikm="org/model", info="pirateface/keep/v1")` with BEP 44 salt `"pf-keep/v1"` (`target = SHA1(pubkey || "pf-keep/v1")`), resolving up to 4 `{ih, ih2, n, sz, f, at}` JSON records (<= 1000 bytes bencoded) straight from the Mainline BitTorrent DHT with zero servers.

### 3.4 Layer 4 — Community Submission & Merkle Block Proofs (`POST /api/community-torrents`)

To prevent poisoned `.torrent` listings without forcing the server to download 100+ GB per submission, PirateFace challenges submitters (`seed/proofs.py`) for random **16 KiB block indices** and verifies the BEP 52 Merkle sibling path against ranges fetched directly from Hugging Face. If OpenAgents wants to auto-publish new OpenAgents/Psionic models (such as `ggml-org/Inkling-2-Mini-GGUF`) onto PirateFace, implementing `hybrid.py` + `proofs.py` takes ~250 lines of SHA-256 Merkle tree code.

### 3.5 Bonus UI Layer — `pirateface/swarm-graph`

`swarm-graph` (`v0.8.0`, ~394 LOC wrapping `force-graph` on 2D Canvas) renders live peer-map pyramids (`tracker` -> `dht-band` -> `peer-state` -> model `category`) from `GET /api/v1/simple`, with `pulse(id, "+1")` animations and label-aware auto-fitting. While we do not need `force-graph` to download models, the concept maps cleanly onto `@openagentsinc/ui` if we want a compact swarm health / seeding indicator in OpenAgents Desktop's Local Models view (`apps/web/src/client/app/views/localModelsView.ts`).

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
| **Inkling 2 Mini (`IQ4_NL`)** | 17.63 GB | `cbdf3fa9dc50...` | **2** | `df73a7d7d3d31c69` | Canonical `ggml-org/Inkling-2-Mini-GGUF` is 404, **but 2 community repos carry exact SHA-256**! |
| **Inkling Uncensored (`LoRA`)** | 43.81 MB | `42914b85c874...` | **5** | `e698f6bf6b62b990` | Listed (`AtomicChat/...` has **13 seeders** + 4 sibling repos) |
| **Inkling Uncensored (`Maple`)** | 2.29 GB | `de1ab65c04db...` | **0** | — | Uses `httpRangeEnd: 2_287_385_183` prefix slice in `catalog.ts`; full upstream file has a different SHA-256 |
| **Inkling Uncensored (`AD-Q4_K`)** | 16.53 GB | `36e99f1f56ca...` | **5** | `b34af5ca1dbd7d1d` | Listed across **5 sibling torrents** (`AtomicChat/...` 13 seeders) |
| **Inkling Uncensored (`AD-IQ3_S`)** | 13.34 GB | `23a8e6792481...` | **4** | `974900333e1aa665` | Listed across **4 sibling torrents** (`AtomicChat/...` 13 seeders) |
| **Inkling Uncensored (`AD-IQ2_M`)** | 8.67 GB | `fca99d488bff...` | **4** | `e69473dc1bda88b3` | Listed across **4 sibling torrents** (`AtomicChat/...` 13 seeders) |
| **DSpark MTP (`mtp.safetensors`)** | 635.80 MB | `7c3b651317f0...` | **120** | `f8083d88c1a509c0` | **`thinkingmachines/Inkling-2-Mini` (43 seeders) + 120 sibling torrents** |
| **Parakeet TDT 0.6B v3** | 2.51 GB | `3a2026366188...` | **1** | `c45e82eef22177cd` | Listed (`nvidia/parakeet-tdt-0.6b-v3` at exact pinned rev `541d1f99`, 1 seeder) |
| **Elephant-1 (`model.safetensors`)** | 18.82 GB | `682f02348dfe...` | **1** | `f42bec9622450382` | Listed (`baselabs/elephant-1`; repo commit moved to `c54a55...`, weights SHA-256 unchanged!) |
| **Mammoth-1 (`00001-of-00002`)** | 49.83 GB | `29701f9a7b13...` | **1** | `a0c61039f1486af7` | Listed (`baselabs/mammoth-1`) |
| **Mammoth-1 (`00002-of-00002`)** | 4.89 GB | `4da0ff547681...` | **1** | `a80d3f229fa27fb9` | Listed (`baselabs/mammoth-1`) |

*(Note: The two `orcarouter/Inkling-2-Mini-abliterated-GGUF` variants in `catalog.ts` have `sha256: ""` and `requiresHFToken: true`; gated models without pinned SHA-256s naturally stay on authenticated Hugging Face fallback unless pinned.)*

---

## 5. Build vs. Integrate Trade-Off Matrix

The core architectural choice is **how** OpenAgents Desktop (`apps/desktop/`) and CLI/Pylon (`apps/cli/`, `apps/daemon/`) execute BitTorrent + PirateFace protocol operations:

| Criterion | Option A: Depend on `pirateface_cli` (Python subprocess) | Option B: Pure-JS Torrent Lib in Electron (`webtorrent`) | Option C1: Owned Native Sidecar Wrapping `libtorrent-rasterbar` 2.0 (`oa-torrent`) | Option C2: Pure Coax BitTorrent v2 + PirateFace Stack (`@coax/bittorrent` + `runtime/torrent`) |
| --- | --- | --- | --- | --- |
| **Ships Python or external daemon?** | **Yes** (CPython 3.12/3.13 + `libtorrent` wheel + external qBittorrent/Transmission to seed) | No | **No** (single staged native binary like `psionic-*-serve`) | **No** (compiled directly into `openagents` / `openagents-host` Coax binaries) |
| **BEP 52 (BitTorrent v2) & Per-File Swarms (`btmh`)** | Yes | **No** (`webtorrent` is v1-only; blind to `/api/files/<root>` swarms & 16 KiB Merkle proofs) | **Yes (100% parity with PirateFace)** | **Yes** (we implement BEP 52 Merkle trees + v2 handshake natively using `@coax/crypto/sha256`) |
| **Background Seeding from `~/.openagents/models/`** | **Broken without external qBittorrent** (`session.py` deletes temp dir on exit) | Weak (runs inside Electron Node heap; high GC/CPU on 36–60 GB files) | **First-class, zero-copy** (seeds verified GGUFs in-place, low RSS, C++ disk threads) | **First-class, zero-copy** (runs in `openagents-host` daemon or sidecar) |
| **uTP (BEP 29 LEDBAT), NAT-PMP/UPnP, LSD (LAN), DHT (BEP 5/44)** | Via `libtorrent` | Partial / flaky | **Complete & battle-tested** (LEDBAT keeps home Wi-Fi latency flat while seeding; LSD transfers at 2.5+ Gbps across office Macs) | Tracker + TCP Peer Wire + BEP 52 + LSD + BEP 44 are compact (~3–4K LOC Coax); full uTP LEDBAT + NAT hole-punching adds ~4–6K LOC |
| **Reuse of Existing OpenAgents / Coax Primitives** | None | Low | Reuses `stage-psionic.ts` binary staging + `PsionicModelStore` verification | Reuses `@coax/crypto/{sha256,sha1,ed25519,hmac,hkdf}`, `@coax/net/{socket_foreign,udp_foreign,http}`, `#authority` mutation checks |
| **Engineering Time to Production** | N/A (violates repo rules) | N/A (lacks BEP 52) | **~3–5 days** | **~1.5–3 weeks** (phased: TCP+Tracker+LSD+BEP 52 first, DHT+uTP second) |
| **Long-Term Control** | Low (tied to upstream CLI UX & Python) | Low | **High** (BSD-3 C++ engine behind our own minimal JSON-RPC/stdio contract; we own all PirateFace API/policy logic) | **Total** (100% first-party Coax, zero third-party C++ library) |

### Why Option A (`pirateface_cli` Dependency) Should Be Ruled Out
1. **Product Packaging Rule:** `AGENTS.md` mandates *"Python is tooling only, never shipped"*. Bundling Python 3.13 + native `libtorrent` wheels across macOS, Windows, and Linux inside Electron adds ~80–120 MB and brittle virtualenv failure modes.
2. **Wrong Abstraction:** 40% of `pirateface_cli` exists to monkeypatch Python's `huggingface_hub` (`boot.py`, `hook.py`, `transport.py`) — code OpenAgents never calls — and another 30% drives external qBittorrent/Transmission Web RPCs (`seed/clients/{qbittorrent,transmission}.py`) because `pirateface_cli` is a one-shot CLI, not a resident desktop app.
3. **Zero Lock-In Needed:** PirateFace's network interoperability lives entirely in standard **BEP 52 / BEP 47 / BEP 19 / BEP 44** torrents plus **four tiny JSON/REST endpoints** (`POST /api/files/by-sha256`, `GET /api/files/<root>`, `GET /api/torrents`, `GET /api/trackers`). Replicating the PirateFace protocol client in our own codebase is **< 400 lines of TypeScript or Coax**.

### Choosing Between Option C1 (`libtorrent-rasterbar` Native Sidecar) and Option C2 (Pure Coax BitTorrent Engine)

Both C1 and C2 sit behind the **exact same internal interface** (`ModelSwarmClient` / `oa-torrent` sidecar contract), so they are even compatible as a two-stage path if desired:

- **Choose C1 (`libtorrent-rasterbar` 2.0 thin C++ sidecar, staged via `apps/desktop/script/stage-psionic.ts`) if immediate swarm performance, home-NAT traversal, and gentle background seeding matter most.**
  - `libtorrent` 2.0 (BSD-3-Clause) is the exact engine `pirateface_cli` and qBittorrent run, guaranteeing 100% wire compatibility with every PirateFace v1+v2 hybrid torrent, v2 per-file `.torrent`, BEP 19 WebSeed, Mainline DHT node, UPnP/NAT-PMP router, and uTP LEDBAT congestion controller from day one.
  - Our C++ wrapper (`~500–700 LOC`) exposes only a locked-down local stdio/Unix-socket JSON-RPC surface (`download_file`, `seed_verified_file`, `pause`, `status`, `set_limits`, `resolve_dht_keep`) — **all** PirateFace API discovery, SHA-256 policy, fallback timers, and `~/.openagents/models/` manifest admission stay in our TypeScript (`packages/agent/` + `apps/desktop/`) and `#authority` Coax layers.
- **Choose C2 (Pure Coax BitTorrent v2 Engine in `vendor/coax/coax/lib/bittorrent/` + `runtime/torrent/`) if 100% zero-C++-dependency sovereignty is preferred.**
  - `vendor/coax/coax/lib/` **already has every cryptographic and socket primitive required**:
    - `coax/lib/crypto/sha256.coax` & `sha256-kernel.coax` -> BEP 52 v2 infohash, 16 KiB block hashes, and Merkle piece layers
    - `coax/lib/crypto/sha1.coax` -> v1 piece hashes, v1 infohash, and BEP 44 DHT target hash
    - `coax/lib/crypto/ed25519.coax`, `hmac.coax`, `hkdf.coax` -> deterministic `pf keep` BEP 44 mutable DHT verify/sign
    - `coax/lib/net/socket_foreign.coax`, `udp_foreign.coax`, `http.coax` -> TCP peer wire (BEP 3/10/52), UDP tracker (BEP 15), KRPC DHT (BEP 5/44), LSD multicast (BEP 14), and BEP 19 HTTP webseeds
  - Bencode + `#authority` path/piece admission (`files_in` equivalent) + BEP 52 Merkle verifier + UDP/HTTP tracker + TCP peer wire + LSD is ~3,000–4,000 LOC of `#authority`-testable Coax. The main gap vs. `libtorrent` on day one is **uTP LEDBAT congestion control** and **UPnP/NAT-PMP/hole-punching** (meaning outbound TCP connections to public seeders work immediately, while inbound connections behind strict home NATs require either port mapping or Phase 2 uTP/UPnP).

---

## 6. Proposed End-to-End Integration Architecture for OpenAgents

### 6.1 Pinned Swarm Metadata in Model Catalogs (Zero-API-Dependency Fast Path)

Extend `PsionicModelVariant`, `PsionicModelShard`, `PsionicCompanionFile` (`packages/agent/src/sidecars/catalog.ts`, `apps/desktop/src/main/psionic/catalog.ts`), and `MpFile` (`psionic/lib/model-pins.coax`) with optional content-addressed BitTorrent v2 identifiers:

```ts
export interface SwarmLocator {
  /** BEP 52 32-byte Merkle root over 16 KiB SHA-256 blocks (64 lowercase hex). */
  readonly piecesRoot: string;
  /** Single-file per-file torrent v2 infohash (`urn:btmh:1220<infohashV2>`). */
  readonly infohashV2?: string;
  /** Optional PirateFace repo hybrid torrent v1 infohash (`urn:btih:<infohashV1>`). */
  readonly repoInfohashV1?: string;
  /** Path inside the repo hybrid torrent when different from `fileName`. */
  readonly pathInRepoTorrent?: string;
}
```

Why this is a superpower:
- For **known catalog models**, OpenAgents Desktop already has `infohashV2` + `piecesRoot` compiled in — it can announce straight to `udp://tracker.pirateface.co:6969/announce` + Mainline DHT + LAN LSD **in 0 ms without even waiting on an HTTP call to `pirateface.co`**, while simultaneously querying `POST https://pirateface.co/api/files/by-sha256` (5s timeout) to pick up any newer repo swarms or cached `.torrent` piece layers!
- For **newly added or custom HF models**, OpenAgents dynamically queries `POST /api/files/by-sha256` (or `GET /api/torrents?repo=...`), falling back to `pf keep` BEP 44 DHT lookup if `pirateface.co` is down.

### 6.2 Primary Swarm -> Hugging Face Backup Waterfall (`PsionicModelStore`)

Inside `PsionicModelStore.downloadSingleVariant` / `downloadCompanion` (and `pylon-fetch-model` / `openagents models fetch`):

1. **Stage 1 — Swarm Acquisition (Primary, Default On):**
   - Resolve `SwarmLocator` (from pinned catalog metadata and/or `POST https://pirateface.co/api/files/by-sha256` with a `5s` hard timeout and `30s` circuit-breaker latch matching `pirateface_cli`'s `UNREACHABLE_FOR`).
   - Add **both** the per-file v2 torrent (`/api/files/<root>.torrent`, pooling all cross-repo seeders) and/or the repo hybrid torrent (piece-filtered to the target file) writing into `<weights>.part`.
   - Every 16 KiB block / piece is verified against the BEP 52 Merkle tree before touching disk.
   - Emit live `PsionicDownloadProgress` enriched with optional swarm telemetry (`transport: "pirateface-swarm" | "huggingface-https"`, `connectedPeers`, `seeders`, `uploadBytesPerSec`).
2. **Stage 2 — Automatic Stall / Availability Fallback to Hugging Face (Backup):**
   - Trigger fallback cleanly if:
     - `requiresHFToken === true` and the file has no public swarm (`Mix-16G` / `Mix-12G`), or `httpRangeEnd !== null` (`Inkling Maple` slice, unless slice extraction from piece layer is enabled);
     - No swarm metadata / peers are found within `15s` (`METADATA_TIMEOUT`);
     - Swarm download rate stays `< 256 KiB/s` for `30s` (`STALL_TIMEOUT`).
   - **Resume Preservation:** If sequential piece prioritization is enabled for single-file downloads (or contiguous verified prefix bytes are flushed to `<weights>.part`), `streamRangeUrlToPartFile` resumes from the exact verified contiguous prefix via `Range: bytes=<verifiedContiguousBytes>-` on Hugging Face without re-downloading bytes already verified from the swarm!
   - Honor an explicit override (`OPENAGENTS_HF_FIRST=1` / Settings toggle) mirroring `PF_HF_FIRST=1` for corporate networks that block UDP/BitTorrent ports.
3. **Stage 3 — Unchanged `#authority` / Store Admission Gate:**
   - Run `validateGGUFHeader()` + `verifyFileSha256OnDisk()` (which can be skipped or fast-pathed only if incremental streaming SHA-256 over verified sequential pieces already matched `variant.sha256`, though keeping the disk pass or simultaneous hash-on-flush guarantees disk integrity), atomically rename `<weights>.part` -> `<weights>`, and write `manifest.json`.

### 6.3 Turning OpenAgents Desktop into a Good-Citizen PirateFace Seeder

Unlike `pirateface_cli` (which requires users to install and configure qBittorrent separately), OpenAgents Desktop can make seeding **effortless, safe, and zero-copy**:

1. **Zero-Copy In-Place Seeding:**
   - Once `~/.openagents/models/<dir>/<file>` has a verified `manifest.json`, the embedded torrent engine opens that exact file **read-only** (`O_RDONLY`) and announces its `infohashV2` (per-file swarm) to `udp://tracker.pirateface.co:6969/announce`, Mainline DHT, and LAN LSD.
   - Zero hardlink farms (`~/pirateface-seeds`) and zero duplicate disk usage.
   - If the user calls `deleteVariant()` in OpenAgents Desktop, the store detaches the seeding handle before unlinking the weights file.
2. **Polite Resource & Network Defaults (Under Our Control):**
   - Use uTP (LEDBAT) / upload rate cap (e.g., default `5–10 MB/s` cap when active, configurable in Local Models Settings, plus an instant **"Seed downloaded models to swarm"** toggle).
   - Auto-pause seeding when on macOS Low Power Mode / battery power (`powerMonitor.isOnBatteryPower()`) or metered hotspots, and during active local Metal/CUDA benchmark gates if disk I/O contention is detected.
   - Disable slow router UPnP unmapping blocks on app quit (`enable_upnp: false` or async non-blocking teardown, avoiding `pirateface_cli`'s documented 20s+ UPnP shutdown hang in `session.py:37`).
3. **Seeding Canonical OpenAgents Repos onto PirateFace:**
   - Submit `ggml-org/Inkling-2-Mini-GGUF` (currently `404` by repo ID on `pirateface.co`) and `OpenAgents` / `Psionic` pinned revisions (`baselabs/elephant-1@b3f8a934`, `baselabs/mammoth-1@61cec44c`, `nvidia/parakeet-tdt-0.6b-v3@541d1f99`) from one of our always-on build/seed hosts so every OpenAgents model always has >= 1 dedicated high-bandwidth seeder on the PirateFace tracker + DHT, with Hugging Face standing by as automatic backup.

---

## 7. Recommended Implementation Plan

1. **Fix `QWEN4_35B_A3B_IQ2XS_SHARDS` byte sizes** in `apps/desktop/src/main/psionic/catalog.ts` (`12,954,108,000` and `11,520,258,240`) and add `SwarmLocator` (`piecesRoot`, `infohashV2`, `repoInfohashV1`) to `PsionicModelVariant`, `PsionicModelShard`, and `PsionicCompanionFile`.
2. **Build the PirateFace Discovery & Fallback Client** in `@openagentsinc/agent` (`packages/agent/src/sidecars/piratefaceClient.ts`, ~250 LOC): `lookupBySha256`, `lookupFileSwarm`, `lookupRepo`, `30s` outage circuit breaker, strict host/path validation (mirroring `pirateface_cli/src/pirateface/listing.py`), and automatic fallback to `streamRangeUrlToPartFile`.
3. **Decide C1 vs. C2 for the BitTorrent Engine:**
   - **Fastest ship (C1):** Stage a small `oa-torrent` C++20 sidecar around `libtorrent-rasterbar` 2.0 alongside `psionic-*-serve` in `apps/desktop/script/stage-psionic.ts`, speaking newline-delimited JSON over stdio/socket.
   - **Pure Coax ship (C2):** Implement `vendor/coax/coax/lib/bittorrent/` (`bencode.coax`, `bep52_merkle.coax`, `tracker_udp.coax`, `peer_wire.coax`, `bep44_keep.coax`) with `#authority` admission + zero-mutant coverage, exposed via `openagents-host` / `openagents models fetch`.
4. **Wire Desktop UI & Seeding Controls** in `apps/desktop/src/main/psionic/localModelController.ts` and `apps/web/src/client/app/views/localModelsView.ts`: show live transport badge (`Swarm (N peers)` vs. `Hugging Face fallback`), seeding status/upload rate, and a clean opt-out / bandwidth cap control.
5. **Seed Official Catalog Checkpoints** from one OpenAgents host onto `tracker.pirateface.co:6969` + DHT (including submitting `ggml-org/Inkling-2-Mini-GGUF`) so cold downloads are fast from day one.
