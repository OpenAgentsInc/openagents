# Psionic Code — PQ4A Loading, PirateFace/NostrFace Swarm, npm Packaging & First-Run Experience Audit

**Date:** 2026-12-15  
**Scope:** `apps/psionic-code/`, `packages/agent/src/sidecars/`, `apps/desktop/src/main/psionic/`, `apps/desktop/script/stage-psionic.ts`, `runtime/local/` (`openagents-swarm`), `apps/web/src/server/lib/nostrfaceDiscovery.ts`  
**Context:** Follow-up audit of conversation `fb3520f0-6146-46d3-9304-8f15327dd7a5` (Psionic Code clean-room build) to nail down npm distribution, Psionic binary vs. model provisioning, PirateFace + NostrFace BEP 52 torrenting, and the local-first PQ4A first-run onboarding experience.

---

## Executive Summary & Key Decisions

1. **The Cold-Start Gap from `fb3520f0`:** Conversation `fb3520f0` built a remarkably complete Effect v4 + `@opentui/core` fullscreen coding agent (`apps/psionic-code/`), but all local PQ4A work ran against a warm developer host where `~/.openagents/bin/psionic-qwen4-serve`, `qwen4-kernels.metal`, `Qwen4-35B-A3B-Q4_K_M.gguf` (34 GB), and `dflash2/` (754 MB) were already on disk. On a brand-new machine installed via `npm`, Psionic Code hits a dead-end red error banner (`No chat-capable inference endpoint found`) with zero guided setup, zero binary provisioning, and zero model downloader.
2. **npm Binary vs. On-the-Fly Download Decision — Ship Native Binaries via Platform `optionalDependencies`, Always Download Weights on the Fly:**
   - **Measured sizes (`darwin-arm64`):** `psionic-qwen4-serve` (2.44 MB raw / **1.23 MB gzip**) + `qwen4-kernels.metal` (9.68 MB raw / **0.83 MB gzip**) + `openagents-swarm` (1.41 MB raw / **0.66 MB gzip**) = **13.53 MB raw / 2.72 MB gzipped** (3.53 MB gzipped if `psionic-inkling-serve` + `inkling-kernels.metal` are also included).
   - **Verdict:** Ship the tiny native binaries (`psionic-qwen4-serve`, kernels, `openagents-swarm`, and optionally `psionic-inkling-serve`) inside **OS/arch-scoped npm `optionalDependencies`** (e.g., `@openagentsinc/psionic-code-darwin-arm64`, `-linux-x64`, `-linux-arm64`, `-win32-x64`) with a verified SHA-256 GitHub Releases fallback when optional deps are omitted (`--no-optional`). **Never** bundle multi-GB model weights into npm — download PQ4A (24.5–32.9 GB base + 86.3 MB LoRA + 754 MB DFlash2) and future models on the fly into `~/.openagents/models/` via `openagents-swarm`.
   - **Critical npm Runtime Blocker Discovered:** `@opentui/core@0.8.1` currently requires **Bun >= 1.3.14** or **Node >= 26.4.0** (`apps/psionic-code/src/cli.ts`), and `apps/psionic-code/package.json` still has `"private": true`, raw `.ts` `bin`, `#!/usr/bin/env bun`, and `workspace:*` dependencies. Shipping cleanly on `npm` requires compiling a standalone Bun binary per platform inside those same `optionalDependencies` packages (OpenCode/Claude Code pattern) with a thin Node-compatible JS wrapper `bin/psionic-code.js`.
3. **PirateFace + NostrFace Torrenting Audit:** The native pure-Coax BEP 52 engine (`openagents-swarm`, 1.41 MB) is production-tested behind residential NAT (Mainline DHT, uTP, PEX, BEP 55 holepunch, NAT-PMP/UPnP-IGD, Piece-0 GGUF gate, and unified BitTorrent + Hugging Face HTTP `Range` co-scheduler). However, **four concrete gaps** block Psionic Code from using it today:
   - `apps/psionic-code/src/chat/localPsionic.ts` bypasses `openagents-swarm` and `PsionicModelStore` entirely (it does a single-stream RAM-buffered `fetch()` from Hugging Face for the 86 MB LoRA only).
   - `packages/agent/src/sidecars/catalog.ts` pins BEP 52 `swarm` locators for `UD-IQ2_XS` and the PQ4A LoRA, **but NOT for `Q4_K_M`, `Q8_0`, `MTP`, `MMPROJ`, or `DFlash2`** (and `DFlash2` isn't in `catalog.ts` at all yet).
   - **NostrFace NIP-35 (`kind:2003` / `kind:2005`)** is wired for web server fallback (`apps/web/src/server/mesh/meshPirateFaceHandlers.ts`) and CLI publishing/inspection/cross-seeding (`openagents-swarm submit --publish-nostrface`, `nostr-inspect`, `cross-seed`), **but is NOT yet wired into `openagents-swarm fetch` or `PsionicModelStore` client-side download discovery.**
   - `openagents-swarm` currently builds for macOS and Linux only (`apps/desktop/script/stage-swarm-helper.ts` skips `win32`).
4. **First-Run Experience (FRE) Policy:** Before entering chat on a fresh install, probe local hardware (`probePsionicHardware` + `selectRecommendedLocalVariant`) and local caches (`openagents-swarm cross-seed --auto`), then **prompt most users to download & boot PQ4A locally first (`$0.00`, private, resumable P2P swarm)** — with a single-key **`Skip -> OpenAgents Cloud`** escape hatch (WorkOS browser OAuth / email code / API key / BYOK) that remembers their choice. Hosts below PQ4A's memory floor (`< 24 GB` Mac / `< 16 GB` CUDA) get an honest recommendation for compact local (`Inkling 2 Mini`) or Cloud (`openagents/pq4a`, `Neon`, `Carbon`) without wasting bandwidth on an unrunnable 25–33 GB download.

---

## 1. Review of Conversation `fb3520f0-6146-46d3-9304-8f15327dd7a5`

Conversation `fb3520f0` took **Psionic Code** from concept to a working Effect v4 terminal coding agent in `apps/psionic-code/` (`origin/main` through `71078ec9e8`):

| Milestone in `fb3520f0` | What Shipped | Relevant Files |
| --- | --- | --- |
| Clean-room architecture & OpenCode study | 9-layer Effect v4 stack; adopted `@opentui/core@0.8.1` + `@opentui/keymap` (MIT), zero React, reusing `@openagentsinc/agent` and `@openagentsinc/shared`. | `apps/psionic-code/docs/01..05*.md`, `apps/psionic-code/package.json` |
| Unified Cloud + Local auth & catalog | WorkOS AuthKit PKCE browser OAuth, 6-digit Magic Auth email login, API key (`~/.openagents/psionic-code/auth.json`), Neon/Carbon/PQ4A cloud routing + BYOK env keys, and local Metal discovery + preference persistence (`preferences.json`). | `src/auth/openagentsAuth.ts`, `src/modes/authCli.ts`, `src/chat/provider.ts`, `src/chat/preferences.ts` |
| Local PQ4A Metal auto-boot & speedups | Auto-boots `psionic-qwen4-serve` on `127.0.0.1:8093` with `--lora` (PQ4A `v24_L11_24`), `--dflash2` (`K=7`, `--max-slots 1`), `--auto-prefix-cache`, round-aware IR6 auto effort, in-decoder harness telemetry, and `/v1/workspace-context` prewarm. | `src/chat/localPsionic.ts`, `src/chat/provider.ts`, `src/chat/session.ts` |
| Full coding-agent parity | Workspace read/write/edit/bash tools synced with Desktop, `auto`/`plan`/`ask` permission modes, git checkpoints, parallel depth-1 subagents (`explore`/`plan`/`general`) with under-input switcher, MCP (`stdio` + Streamable HTTP), `SKILL.md` skills, `AGENTS.md`, `/compact`, `/find`, ATIF-v1.8 `/export` & resume, `/goal`, `/persistent`, `/rsi`, and live Local Chats Inspector (`:4389`). | `src/tools/`, `src/chat/`, `src/mcp/`, `src/skills/`, `src/tui/` |
| Docs & `psi` shell workflow | Published `/docs/psionic-code/*` on `openagents.com` and added local `psi` worktree launcher in `~/.zshrc`. | `apps/web/content/docs/psionic-code/*.md` |

### What `fb3520f0` Did Not Yet Solve (The New-User Cold-Start Gap)

Because `fb3520f0` ran on an already-provisioned Apple Silicon machine with `~/.openagents/bin/` and `~/.openagents/models/qwen4-35b-a3b/` populated, **external first-time users installing Psionic Code from npm currently hit a wall**:

1. `launchChatTui()` (`apps/psionic-code/src/tui/chatApp.ts:972-1098`) immediately paints the chat screen and runs `resolveChatSelection()`.
2. On a fresh machine with no running server, no `~/.openagents/models/`, and no `auth.json`, `resolveChatSelection()` (`src/chat/provider.ts:1086-1090`) throws:
   > `No chat-capable inference endpoint found. Run psi login for OpenAgents Cloud, start a local Psionic server, pass --base-url <url>, or set ANTHROPIC_API_KEY / OPENAI_API_KEY.`
3. The TUI prints that raw error in red and leaves the user in an empty composer with **no guided setup, no binary download, no PQ4A weight download, and no Cloud skip flow**.

---

## 2. Full Audit of the PQ4A Loading Process

### 2.1 Complete PQ4A Artifact Inventory (What Must Exist on Disk)

Running `local/pq4a` locally at full coding speed requires **two binary files** (plus optional `openagents-swarm` for P2P downloads/seeding) and **three to five model files** under `~/.openagents/`:

| Component | Path on Disk | Exact Size (Raw) | Gzip-9 Size | Required? | Pinned SHA-256 in Repo? | Pinned BEP 52 Swarm Locator in `catalog.ts`? |
| --- | --- | --- | --- | --- | --- | --- |
| **Inference binary** (`darwin-arm64`) | `~/.openagents/bin/psionic-qwen4-serve` (or bundled) | `2.44 MB` (`2,562,848 B`) | **`1.23 MB`** | Yes (local) | Only `v0.4.1` tarball (`stage-psionic.ts`) | N/A (binary) |
| **Metal kernels** (`darwin-arm64`) | `~/.openagents/bin/qwen4-kernels.metal` (or bundled) | `9.68 MB` (`10,152,082 B`) | **`0.83 MB`** | Yes (Metal) | Only `v0.4.1` tarball | N/A (binary) |
| **CUDA kernels** (`linux`/`win32`) | `qwen4-kernels-cuda.ptxb` | Precompiled PTX bundle | TBD per build | Yes (CUDA) | **MISSING** from `PINNED_PSIONIC_RELEASE` | N/A (binary) |
| **Swarm engine** (`darwin`/`linux`) | `~/.openagents/bin/openagents-swarm` (or bundled) | `1.41 MB` (`1,477,472 B`) | **`0.66 MB`** | Recommended | Built from `runtime/local/swarm-build.sh` | N/A (binary) |
| **Base Qwen4 (`Q4_K_M`, 3 shards)** (`>= 36 GB` Mac / `>= 24 GB` CUDA) | `~/.openagents/models/qwen4-35b-a3b/Qwen4-35B-A3B-Q4_K_M-0000{1..3}-of-00003.gguf` | **`32.90 GB`** (`10.9 MB + 27.99 GB + 4.90 GB`) | N/A | **One base required** | Yes (`catalog.ts:397-419`) | **NO (missing)** |
| **Base Qwen4 (`UD-IQ2_XS`, 2 shards)** (`24–35 GB` Mac / `16–23 GB` CUDA) | `~/.openagents/models/qwen4-35b-a3b/Qwen4-35B-A3B-UD-IQ2_XS-0000{1..2}-of-00002.gguf` | **`24.47 GB`** (`12.95 GB + 11.52 GB`) | N/A | Alt base (24G/16G) | Yes (`catalog.ts:450-477`) | **YES** (`piecesRoot` + `btmh` + `repoInfohashV1`) |
| **Base Qwen4 (`Q8_0`, 3 shards)** (`>= 64 GB` Mac / `>= 48 GB` CUDA) | `~/.openagents/models/qwen4-35b-a3b/Qwen4-35B-A3B-Q8_0-0000{1..3}-of-00003.gguf` | **`49.00 GB`** (`10.9 MB + 42.62 GB + 6.37 GB`) | N/A | Alt base (64G+) | Yes (`catalog.ts:510-532`) | **NO (missing)** |
| **PQ4A Surgical LoRA (`v24_L11_24`)** | `~/.openagents/models/qwen4-35b-a3b/psionic-surgical-lora/adapter_model.safetensors` | **`86.28 MiB`** (`90,470,232 B`) | N/A | **Yes for PQ4A** | Yes (`50236401...`) | **YES** (`piecesRoot` + `btmh` + `repoInfohashV1`) |
| **DFlash2 `B=8` (`K=7`) Drafter** | `~/.openagents/models/qwen4-35b-a3b/dflash2/{model.safetensors,config.json}` | **`754 MB`** + `2 KB` | N/A | Strongly recommended (`3–4×` tok/s) | **NO (missing from `catalog.ts`)** | **NO (missing)** |
| **MTP Speculative Drafter** | `~/.openagents/models/qwen4-35b-a3b/mtp-Qwen4-35B-A3B-Q4_0.gguf` | `1.01 GiB` (`1,087,188,640 B`) | N/A | Optional fallback if no DFlash2 | Yes (`catalog.ts:611-627`) | **NO (missing)** |
| **Vision Projector (`mmproj`)** | `~/.openagents/models/qwen4-35b-a3b/mmproj-Qwen4-35B-A3B-Q8_0.gguf` | `586 MiB` (`614,194,208 B`) | N/A | Optional (images) | Yes (`catalog.ts:630-647`) | **NO (missing)** |

### 2.2 Concrete Bugs & Drift Uncovered in `apps/psionic-code/src/chat/localPsionic.ts`

Comparing `apps/psionic-code/src/chat/localPsionic.ts` against OpenAgents Desktop's battle-tested `apps/desktop/src/main/psionic/qwen4-local-paths.ts` and `packages/agent/src/sidecars/{catalog,store,storeIo}.ts` exposes **8 specific gaps**:

| # | Severity | Finding | Where | Impact |
| --- | --- | --- | --- | --- |
| 1 | **P0** | **No binary or base-model provisioning at all.** `discoverInstalledLocalPsionicModels()` silently returns `[]` if `~/.openagents/bin/psionic-qwen4-serve` OR a base `.gguf` is missing. | `apps/psionic-code/src/chat/localPsionic.ts:120-196` | Fresh npm installs can never boot PQ4A locally. |
| 2 | **P0** | **LoRA download bypasses `PsionicModelStore` & `openagents-swarm`.** `ensureLoraFileOnDisk()` uses raw `fetch(PQ4A_LORA_DOWNLOAD_URL)` + `Buffer.from(await res.arrayBuffer())` (buffering all 90 MB in RAM, zero resume, zero progress bar, zero PirateFace/NostrFace swarm). | `localPsionic.ts:265-301` | Duplicates download logic, ignores `QWEN4_PQ4A_LORA_COMPANION.swarm`, and fails completely on spotty networks. |
| 3 | **P1** | **macOS-only hardcoded binary & kernel paths.** Looks only for `~/.openagents/bin/psionic-qwen4-serve` and `qwen4-kernels.metal`. Ignores `.exe`, `qwen4-kernels-cuda.ptxb`, and bundled/packaged resource directories. | `localPsionic.ts:127-131` | Local PQ4A fails on Linux CUDA and Windows CUDA even though `qwen4-local-paths.ts` already supports them. |
| 4 | **P1** | **Multi-shard GGUF discovery bug.** `findFirstGguf()` iterates unsorted `fs.readdirSync()` and accepts the first `.gguf` file — it does **not** require `-00001-of-NNNNN.gguf` or verify all shards are present (unlike `qwen4-local-paths.ts:126-153,352-381`). | `localPsionic.ts:76-92` | On Linux ext4 or interrupted downloads, Psionic Code can pass shard `00002` or an incomplete split to `psionic-qwen4-serve` and crash on boot. |
| 5 | **P1** | **Companion filename mismatch with `catalog.ts`.** `localPsionic.ts` looks only for `mtp-Qwen4-35B-A3B-Q4_K_M.gguf` and `mmproj-Qwen4-35B-A3B-BF16.gguf`, whereas `packages/agent/src/sidecars/catalog.ts` downloads `mtp-Qwen4-35B-A3B-Q4_0.gguf` and `mmproj-Qwen4-35B-A3B-Q8_0.gguf`. | `localPsionic.ts:132,137` vs `catalog.ts:615,634` | Companions downloaded by Desktop / `PsionicModelStore` are silently ignored by Psionic Code! |
| 6 | **P1** | **DFlash2 (`754 MB`) is not registered in `catalog.ts`.** `localPsionic.ts:133-136` looks for `~/.openagents/models/qwen4-35b-a3b/dflash2/model.safetensors`, and `provider.ts` tunes greedy sampling for DFlash2, yet no `PsionicCompanionFile` entry (URL, SHA-256, BEP 52 `swarm` locator, `config.json`) exists in `catalog.ts`. | `packages/agent/src/sidecars/catalog.ts` | New users cannot download DFlash2 automatically and lose `3–4×` local coding decode speed. |
| 7 | **P1** | **Pinned Psionic GitHub Release is stale & macOS-only.** `apps/desktop/script/stage-psionic.ts:75-88` pins `OpenAgentsInc/psionic` `v0.4.1` (`a56bbda9`) with **only** `darwin-arm64` listed, while `vendor/psionic` is ahead at `139bf767` (and `v0.4.1` may lack recent Qwen4/DFlash2/decoder-harness updates). | `apps/desktop/script/stage-psionic.ts:75-88` | Release builds cannot fetch Linux/Windows CUDA or up-to-date PQ4A binaries without cutting a multi-platform `v0.5.0` release. |
| 8 | **P2** | **Duplicate path/catalog logic instead of sharing `@openagentsinc/agent`.** Desktop's `qwen4-local-paths.ts` lives under `apps/desktop/src/main/psionic/` rather than `packages/agent/src/sidecars/`, causing drift between Desktop and Psionic Code. | `apps/desktop/src/main/psionic/qwen4-local-paths.ts` vs `localPsionic.ts` | Both apps diverge on shard/companion/CUDA/LoRA/DFlash2 discovery. |

---

## 3. Full Audit of PirateFace & NostrFace Torrenting Integration

### 3.1 What Already Works Today (Production-Verified)

OpenAgents already owns one of the strongest native model-distribution engines in the ecosystem:

- **Native Pure-Coax BEP 52 Engine (`openagents-swarm`, `1.41 MB` / `0.66 MB` gzip):**
  - Built from `runtime/local/torrent-swarm-agent.coax` + `torrent-swarm-engine.coax` (`swarm-build.sh`), zero Python, zero `libtorrent`, `#authority`-verified policies (`pirateface.coax`, `nostrface-policy.coax`, `torrent-telemetry-policy.coax`).
  - **Live Residential NAT Traversal (`#14600`, `74bc515a52`):** Real non-blocking BEP 5/BEP 52 Mainline DHT, BEP 29 uTP (`1380 B` MSS) with automatic TCP-to-uTP fallback, BEP 11 PEX (`ut_pex`), active BEP 55 `ut_holepunch`, MSE/PE responder fallback, and automatic NAT-PMP / UPnP-IGD port mapping (`#14599`).
  - **Unified Piece Co-Scheduler (`torrent-co-scheduler.coax`):** Single BEP 52 16 KiB Merkle bitmap over `<file>.part` fusing **4 peer sources** (PirateFace UDP/HTTP trackers, BEP 14 LAN multicast LSD, Mainline DHT/PEX, and NIP-PYLON Nostr beacons) with **Hugging Face HTTP `Range`** as a surgical backup (idle while swarm is healthy, fills stalled pieces so new/rare quants never stall).
  - **Fail-Fast Cryptographic Admission:** Piece-0 GGUF v3 / Safetensors header gate (`torrent-gguf-gate.coax`) aborts corrupt/HTML/wrong-architecture downloads in `< 1s`; every 16 KiB block is Merkle-verified against `piecesRoot` (`urn:btmh:1220...`); full-file SHA-256 verification runs before atomic rename into `~/.openagents/models/`.
  - **Resumable `.part` + `.state.json`:** Safe across `Ctrl+C`, Wi-Fi drops, and retries (`runSwarmFetch` in `packages/agent/src/sidecars/swarmSeedManager.ts` also enforces a 25s zero-byte stall watchdog that cleanly falls back to Node HTTP Range in `storeIo.ts:858-984`).
- **PirateFace Integration (`docs/pirateface-integration.md`, `packages/agent/src/sidecars/piratefaceClient.ts`, `runtime/local/pirateface-http.coax`):**
  - Content-addressed batch lookup (`POST https://pirateface.co/api/files/by-sha256`), per-file BEP 52 lookup (`GET /api/files/<piecesRoot>`), repo/quant search (`GET /api/torrents`), tracker discovery (`GET /api/trackers`), and defense-in-depth `:6970/<passkey>` & `pfct_*` secret redaction.
- **NostrFace NIP-35 Interop (`#14704`, `runtime/local/nostrface-policy.coax`, `nostrface-nip35.coax`, `apps/web/src/server/lib/nostrfaceDiscovery.ts`, `nostrfaceInterop.test.ts`):**
  - **Shared Identical Infohashes (`PACKING_SPEC v1`):** `openagents-swarm submit --publish-nostrface` appends the 4 NostrFace public UDP trackers (`opentrackr`, `open.stealth.si`, `torrent.eu.org`, `exodus.desync.com`) alongside PirateFace's 2 trackers (`nf_combined_trackers` = 6 trackers, outside `info`), producing **bit-identical `btih` + `btmh`** so PirateFace and NostrFace share ONE unified peer swarm!
  - **Signed NIP-35 `kind:2003` & Health `kind:2005`:** Pure-Coax BIP-340 Schnorr signing & verification (`nostr-inspect`), TypeScript WebSocket relay client (`queryNostrFaceRelays` against `wss://relay.nostrface.co` and `wss://relay2.nostrface.co`), and Web-of-Trust health selection (`immortal >= 10`, `vulnerable 3..9`, `endangered < 3`).
  - **Zero-Copy Multi-Store Cross-Seeding (`openagents-swarm cross-seed --event <kind2003.json> --auto`):** Scans `~/.openagents/models` and `~/.ollama/models/blobs` (and HF caches) by content hash and builds zero-copy symlink staging trees reproducing the exact `btih`/`btmh`.

### 3.2 Exact Gaps in PirateFace + NostrFace Wiring for First-Run Downloads

| # | Gap | Current State | Required Fix for First-Run PQ4A |
| --- | --- | --- | --- |
| **G1** | **NostrFace is NOT wired into client-side `fetch` yet** | `queryNostrFaceRelays()` is only called in `apps/web/src/server/mesh/meshPirateFaceHandlers.ts` (server-side `/api/mesh/pirateface/*` fallback). `openagents-swarm fetch` (`torrent-swarm-engine.coax:1614`) only seeds its default tracker list with `PF_TRACKER_UDP` + `PF_TRACKER_HTTP`, not `nf_combined_trackers`, and does not query `wss://relay.nostrface.co` on cache miss. | 1. Switch `openagents-swarm fetch` default trackers to `nf_combined_trackers` (all 6 PirateFace + NostrFace trackers) so every downloader immediately pools peers from **both** PirateFace and NostrFace swarms.<br>2. Move `nostrfaceDiscovery.ts` (or a shared client wrapper) into `packages/agent/src/sidecars/nostrfaceClient.ts` so `PsionicModelStore` resolves missing `piecesRoot`/`btmh`/`btih` via **PirateFace REST first -> NostrFace `kind:2003` relays second -> direct HF `Range` third** (zero single point of failure if `pirateface.co` is down or rate-limited). |
| **G2** | **Missing BEP 52 locators on primary PQ4A artifacts** | Only `UD-IQ2_XS` (2 shards) and `PQ4A LoRA` have `swarm` fields in `packages/agent/src/sidecars/catalog.ts`. `Q4_K_M` (the primary 36 GB+ Mac / 24 GB+ CUDA default!), `Q8_0`, `MTP`, `MMPROJ`, and `DFlash2` have no pinned `piecesRoot`/`infohashV2`/`repoInfohashV1`. | Publish/verify all PQ4A family artifacts (`Q4_K_M` shards 1–3, `Q8_0` shards 1–3, `DFlash2`, `MTP`, `MMPROJ`) with `openagents-swarm submit --publish-nostrface` so both PirateFace and NostrFace index identical `btih`/`btmh`, and pin their `SwarmLocator` entries in `catalog.ts` (and seed them from OpenAgents' always-on seeders so Day-1 health is `immortal`). |
| **G3** | **Psionic Code doesn't reuse `PsionicModelStore` or `SwarmSeedManager`** | `apps/psionic-code/` does not import `PsionicModelStore`, `resolveSwarmBinaryPath`, `probePsionicHardware`, or `selectRecommendedLocalVariant` from `@openagentsinc/agent`. | Wire `PsionicModelStore` directly into `apps/psionic-code` (they share the exact same `~/.openagents/models/` directory and `*.manifest.json` schema — a model downloaded in Psionic Code is instantly usable in OpenAgents Desktop and vice versa!). |
| **G4** | **No Windows (`win32-x64`) `openagents-swarm.exe` build** | `stage-swarm-helper.ts:69` explicitly skips non-`darwin`/`linux`, and `runtime/local/swarm-build.sh` has no MinGW/Win32 target. | Short-term: `PsionicModelStore` already falls back cleanly to multi-retry resumable HTTP `Range` (`streamRangeUrlToPartFile`) on Windows when `swarmBinaryPath === null`. Medium-term: add Win32 Winsock2 + SChannel/OpenSSL build in `swarm-build.sh` for full Windows P2P parity. |
| **G5** | **Cross-seed / cache reuse not run before downloading 25–33 GB** | `openagents-swarm cross-seed --auto` exists and passes tests (`nostrfaceInterop.test.ts:176-230`), but neither Desktop nor Psionic Code checks `~/.ollama/models/blobs` or `~/.cache/huggingface/hub` before starting a fresh 33 GB download. | Run a fast local hash/filename pre-check during onboarding; if the user already has matching verified Qwen4 shards in OpenAgents Desktop, Ollama, or HF cache, symlink/reuse them with `0` extra bytes downloaded. |

---

## 4. Packaging Decision: Shipping Psionic Binaries in npm vs. On-the-Fly Download

### 4.1 Real Measured Artifact Sizes

Measured directly on `darwin-arm64` (`~/.openagents/bin/`):

| Bundle | Uncompressed | Gzip-9 (npm tarball) | Notes |
| --- | ---: | ---: | --- |
| `psionic-qwen4-serve` + `qwen4-kernels.metal` | `12.12 MB` | **`2.06 MB`** | Metal C++ source compresses `11.7×`! |
| `openagents-swarm` (BEP 52 + PirateFace + NostrFace) | `1.41 MB` | **`0.66 MB`** | Zero external deps; links macOS `Security.framework` / Linux `libssl.so.3` |
| **Core PQ4A + Swarm native payload (`darwin-arm64`)** | **`13.53 MB`** | **`2.72 MB`** | Fits comfortably inside a tiny npm optional package |
| + `psionic-inkling-serve` + `inkling-kernels.metal` (optional compact model) | `+3.85 MB` | **`+0.81 MB`** | Total `17.38 MB` raw / **`3.53 MB` gzip** |
| **Model Weights (`PQ4A` `UD-IQ2_XS` / `Q4_K_M` + LoRA + DFlash2)** | **`25.3–33.8 GB`** | **Incompressible** | **MUST always download on the fly** (`npm` package limit & registry policy forbid multi-GB weights) |

### 4.2 Options Compared

| Dimension | Option A: Bundle all OS binaries in 1 npm package | Option B: Pure JS npm package; download all binaries + models on first run | **Option C (RECOMMENDED): Platform `optionalDependencies` for binaries + On-the-fly Swarm download for models** |
| --- | --- | --- | --- |
| `npm i -g` download size | Poor (~40–100 MB+ across all OSes/CUDA `.ptxb`) | Tiny (~1–3 MB), then extra binary download step on first run | **Tiny (~2.7–4 MB for macOS arm64; OS-specific only)** |
| Works without `postinstall` scripts? (strict pnpm/bun/npm security) | Yes | No (or defers failure to runtime) | **Yes — zero `postinstall` scripts required** |
| P2P `openagents-swarm` available on byte 1 of first run? | Yes | No (must HTTPS-download `openagents-swarm` first) | **Yes — PirateFace + NostrFace swarm works immediately** |
| Survives `--no-optional` / corporate mirrors / new architectures? | Fails | Works | **Yes — graceful SHA-256 verified GitHub Release fallback** |
| Independent Psionic engine updates without waiting for full CLI release? | Coupled | Decoupled | **Supports both**: pinned default in npm + optional `/upgrade-engine` or release fallback |
| Model weights (PQ4A, Inkling, future models) | Impossible | On-the-fly | **Always on-the-fly into `~/.openagents/models/` via `openagents-swarm`** |

### 4.3 Recommended npm Package Topology (Option C)

Follow the proven **OpenCode / esbuild / `@opentui/core`** architecture:

```text
@openagentsinc/psionic-code              (meta package: bin/psionic-code.js + TS/JS fallback + manifests)
  optionalDependencies:
    @openagentsinc/psionic-code-darwin-arm64   (psionic-code CLI binary + psionic-qwen4-serve + qwen4-kernels.metal + psionic-inkling-serve + inkling-kernels.metal + openagents-swarm)
    @openagentsinc/psionic-code-linux-x64      (psionic-code CLI binary + openagents-swarm + psionic-qwen4-serve + qwen4-kernels-cuda.ptxb*)
    @openagentsinc/psionic-code-linux-arm64    (psionic-code CLI binary + openagents-swarm + psionic-qwen4-serve + qwen4-kernels-cuda.ptxb*)
    @openagentsinc/psionic-code-win32-x64      (psionic-code.exe + psionic-qwen4-serve.exe + qwen4-kernels-cuda.ptxb* [+ openagents-swarm.exe once ported])
    @openagentsinc/psionic-code-darwin-x64     (psionic-code CLI binary only — Cloud mode; Intel Mac unsupported by Metal 4)
```

> **\*CUDA `.ptxb` Size Guardrail:** Before publishing `linux-x64` / `win32-x64`, measure `gzip -9 qwen4-kernels-cuda.ptxb`.
> - If `<= 15 MB` gzipped: bundle it directly inside `@openagentsinc/psionic-code-{linux,win32}-x64` so CUDA users also get zero-download binary readiness.
> - If `> 15 MB` gzipped (e.g., multi-SM `sm_80`/`sm_86`/`sm_89`/`sm_90`/`sm_120` fat bundle): ship `psionic-qwen4-serve` + `openagents-swarm` in the npm package and lazily download `qwen4-kernels-cuda.ptxb` (SHA-256 verified) from `OpenAgentsInc/psionic` GitHub Releases (or PirateFace/NostrFace swarm!) into `~/.openagents/bin/` only when the user chooses Local CUDA mode.

### 4.4 Solving the npm Runtime Blocker (`@opentui/core` + `workspace:*`)

Auditing `apps/psionic-code/package.json` and `src/cli.ts` revealed **three publish blockers** that must be resolved before `npm publish`:

1. **Runtime requirement (`cli.ts:742-748`):** `@opentui/core@0.8.1` requires **Bun >= 1.3.14** or **Node >= 26.4.0**. Most developers running `npx @openagentsinc/psionic-code` or `npm i -g @openagentsinc/psionic-code` today run **Node 20, 22, or 24**, which immediately exits with an unsupported runtime error if launched as raw JS!
   - **Fix:** Compile `apps/psionic-code/src/cli.ts` into a self-contained platform binary using `bun build --compile` inside each `@openagentsinc/psionic-code-<os>-<arch>` package. The top-level `bin/psionic-code.js` is a ~40-line Node 18+-compatible shim that locates and `execFileSync`/`spawn`s the platform binary (preserving TTY/signals/exit code). Users on **any** Node version (or zero Bun installed!) get instant fullscreen `@opentui/core` TUI startup!
2. **Workspace protocol deps:** `"@openagentsinc/agent": "workspace:*"`, `"@openagentsinc/effect-acp": "workspace:*"`, `"@openagentsinc/shared": "workspace:*"` cannot be installed from public npm as-is.
   - **Fix:** `bun build --compile` automatically bundles those internal workspace packages into the standalone platform binary (zero external workspace publishing churn required for v0.1), while `"private": true` is removed only on the publishable CLI package(s) or a dedicated publish staging step.
3. **Binary resolution order at runtime:** Unify binary lookup across Psionic Code and Desktop into a single helper in `packages/agent/src/sidecars/binaryResolver.ts`:
   1. Explicit env override (`OA_PSIONIC_QWEN4_BIN`, `OPENAGENTS_SWARM_BIN`)
   2. Bundled sibling directory inside the installed `@openagentsinc/psionic-code-<os>-<arch>/bin/` (or Electron `process.resourcesPath/psionic/`)
   3. User-installed `~/.openagents/bin/` (shared with OpenAgents Desktop & CLI)
   4. On-the-fly verified download from pinned `OpenAgentsInc/psionic` GitHub Release (into `~/.openagents/bin/` with atomic rename + SHA-256 stamp) if missing.

---

## 5. Multi-Model Extensibility (PQ4A Default, Ready for Future Models)

The user explicitly noted: *"The PQ4A model is the main one we want to download, but you can envision there's others."*

Rather than hardcoding PQ4A download logic inside the TUI, model provisioning should be driven by a **declarative Local Model Pack manifest** in `packages/agent/src/sidecars/modelPacks.ts` (built directly on top of `catalog.ts` + `PsionicModelStore`):

```ts
export interface LocalModelPack {
  readonly id: string                    // e.g. "pq4a", "inkling-2-mini", future "deepseek-v41-local", ...
  readonly displayName: string           // e.g. "PQ4A (Psionic Qwen 4 Abliterated)"
  readonly tagline: string               // concise <= 8 words
  readonly defaultRecommended: boolean   // true for PQ4A
  readonly engineBinary: "psionic-qwen4-serve" | "psionic-inkling-serve"
  readonly selectBaseVariant: (hw: PsionicHardwareSelectionReport) => PsionicModelVariant | null
  readonly requiredCompanions: ReadonlyArray<string>     // e.g. ["qwen4-pq4a-v24-lora"]
  readonly recommendedCompanions: ReadonlyArray<string>  // e.g. ["qwen4-dflash2-b8"] (checkbox/auto)
  readonly optionalCompanions: ReadonlyArray<string>     // e.g. ["qwen4-mmproj-bf16", "qwen4-mtp-q4km"]
  readonly cloudEquivalentModelId: string                // e.g. "openagents/pq4a"
}
```

### How This Scales Cleanly

- **Today's Default Pack (`pq4a`):**
  - Automatically picks the exact base quant for the user's machine via `selectRecommendedLocalVariant()`:
    - `>= 64 GB` Apple Silicon / `>= 48 GB` CUDA -> `Q4_K_M` (default fast balance, `32.9 GB`) with `Q8_0` (`49.0 GB`) available in custom picker
    - `36–63 GB` Apple Silicon / `24–47 GB` CUDA -> `Q4_K_M` (`32.9 GB`)
    - `24–35 GB` Apple Silicon / `16–23 GB` CUDA -> `UD-IQ2_XS` (`24.5 GB`, Q4 trunk repack)
  - Always queues `qwen4-pq4a-v24-lora` (`+86.3 MiB`) as required.
  - Queues `qwen4-dflash2-b8` (`+754 MB`) as recommended (`3–4×` decode speedup; optional toggle if disk is tight).
- **Today's Compact Pack (`inkling-2-mini`):**
  - Automatically recommended for `12–23 GB` Apple Silicon / `8–15 GB` CUDA (`AD-IQ2_M` `8.7 GB` -> `AD-IQ3_S` `13.3 GB` -> `AD-Q4_K` `16.5 GB` -> `IQ4_NL` `17.6 GB` + optional `dspark-mtp` `640 MB`).
- **Future Packs (`psionic-code models install <id>` / `/models`):**
  - Adding any future local model (e.g., distilled `Inkling-2-Mini-Base` coding agent, `Qwen4` NVFP4, `DeepSeek` local) requires **one manifest entry** with SHA-256 + BEP 52 `SwarmLocator` — zero onboarding UI rewrites.
- **Shared Storage with OpenAgents Desktop:** All packs install into `~/.openagents/models/<installDirName>/` using the exact `PsionicManifest` schema (`*.manifest.json`), so Desktop and Psionic Code share weights with zero duplicate disk usage.

---

## 6. First-Run Experience (FRE) Design — Local PQ4A First, Cloud Escape Hatch

### 6.1 Core Product Principles

1. **Download before chat starts:** On a fresh install, the user completes setup (or explicitly chooses Cloud) *before* seeing an active chat prompt — never land them on a dead-end red error banner.
2. **Local PQ4A is the hero path for capable hardware:** Most users with `>= 24 GB` Apple Silicon or `>= 16 GB` NVIDIA CUDA are prompted with **Download PQ4A Locally (`$0.00`)** pre-selected as option 1 (`Enter`).
3. **One-key skip to Cloud mode:** Every user can press **`Skip / Cloud mode`** to go straight into OpenAgents Cloud (WorkOS browser login, email code, API key, or BYOK key), and that choice is saved so Psionic Code never nags them on subsequent launches.
4. **Honest hardware gating:** Never ask a `16 GB` MacBook Air or Intel Mac user to spend 20 minutes downloading a 25 GB model that will OOM on boot — immediately explain what fits locally (e.g., `Inkling 2 Mini` on 16 GB Mac) alongside Cloud `openagents/pq4a`.
5. **Fast-path zero overhead after setup:** Returning users (local model already installed, or `onboardingCompleted: true`, or explicit `--cloud` / `--base-url` / `-p`) bypass the wizard in `< 100 ms`.

### 6.2 Onboarding State Machine

```mermaid
flowchart TD
    Start["psionic-code starts"] --> Bypass{"Non-TTY / -p / --base-url\nOR local model ready\nOR cloud auth + onboardingCompleted?"}
    Bypass -->|Yes| Chat["Enter Fullscreen Chat TUI\n(or Headless Output)"]
    Bypass -->|No| Probe["Step 1: Fast Preflight (< 400 ms)\n• probePsionicHardware() (RAM/VRAM/Disk/Backend)\n• Check bundled/installed Psionic & swarm binaries\n• Scan ~/.openagents/models + Ollama/HF cache (cross-seed)"]

    Probe --> CacheHit{"Existing local PQ4A\nor cross-seed match?"}
    CacheHit -->|Yes| Reuse["Reuse verified weights (0 B downloaded)\nEnsure 86 MB LoRA -> Boot PQ4A"] --> Chat
    CacheHit -->|No| Classify{"Hardware fits PQ4A?\n(>=24G Mac / >=16G CUDA\n+ enough free disk)"}

    Classify -->|Yes: PQ4A Ready| PromptPQ4A["Step 2A: First-Run Setup Screen\n[1] Download PQ4A locally (Recommended · $0.00)\n    Base quant auto-picked + 86 MB LoRA + 754 MB DFlash2\n[2] Choose another local model (Inkling 2 Mini, Q8_0, ...)\n[3] Skip -> Use OpenAgents Cloud (Neon, Carbon, PQ4A)"]
    Classify -->|Compact Only: 12-23G Mac / 8-15G CUDA| PromptCompact["Step 2B: First-Run Setup Screen\nNote: PQ4A needs >=24 GB RAM / >=16 GB VRAM\n[1] Download Inkling 2 Mini locally ($0.00)\n[2] Skip -> Use OpenAgents Cloud (PQ4A, Neon, Carbon)"]
    Classify -->|No Local GPU / Low Disk| PromptCloudOnly["Step 2C: Cloud Setup Screen\nExplain exact hardware/disk constraint clearly\n[1] Log in to OpenAgents Cloud (Browser / Email / API Key)\n[2] Enter BYOK key (Anthropic / OpenAI / OpenRouter)"]

    PromptPQ4A -->|1: Enter| EnsureBins["Step 3: Ensure Binaries\n(bundled optionalDep -> instant;\nelse verified GitHub Release download)"]
    PromptPQ4A -->|2| ModelPicker["Pick Local Model Pack & Quant"] --> EnsureBins
    PromptCompact -->|1| EnsureBins

    EnsureBins --> SwarmDL["Step 4: Live Resumable Swarm Download\nPirateFace + NostrFace BEP 52 + HF Range co-scheduler\n• Live MB/s, ETA, peers/seeders, source badge, shard progress\n• Piece-0 GGUF gate + Merkle + SHA-256 verification\n• Keys: [p] Pause  [s] Switch to Cloud  [Ctrl+C] Save .part & exit"]

    SwarmDL -->|Verified| Boot["Step 5: Boot Local Psionic Server\nVerify /props (active_lora_path + dflash_ready)\nSave preferences.json (onboardingCompleted: true, mode: auto)\nOptional background seeding notice"] --> Chat

    PromptPQ4A -->|3 / s| CloudFlow["Cloud Onboarding Flow\n[1] Open browser to log in (WorkOS PKCE)\n[2] Log in with 6-digit email code\n[3] Paste OpenAgents API key / BYOK key\nSave preferences.json (onboardingCompleted: true, mode: cloud)"]
    PromptCompact -->|2 / s| CloudFlow
    PromptCloudOnly -->|1 / 2| CloudFlow
    SwarmDL -->|s: Switch to Cloud| CloudFlow
    CloudFlow -->|Authenticated| Chat
```

### 6.3 First-Run TUI Screen Mockup (Darklit v2 — Minimal, Scannable)

```text
  Ψ  Psionic Code 0.1.0
     Detected: Apple M4 Max · 64 GB unified memory · 182 GB free disk

  Set up your default model

  ❯  1. Download PQ4A locally (Recommended · $0.00)
        Qwen4 35B-A3B Q4_K_M (32.9 GB) + PQ4A LoRA (86 MB) + DFlash2 (754 MB)
        Via PirateFace + NostrFace P2P swarm with Hugging Face resume

     2. Choose another local model
        Inkling 2 Mini (8.7–17.6 GB) or Qwen4 Q8_0 / UD-IQ2_XS

     3. Skip local download — use OpenAgents Cloud
        Log in for hosted PQ4A, Gemini 4 Neon, and Gemini 4 Carbon

  ↑/↓ select · Enter confirm · s skip to cloud · q quit
```

During **Step 4 (Live Download)**:

```text
  Ψ  Downloading PQ4A locally

  Base (2/3)  Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf
  ██████████████░░░░░░░░░░░░░░  48.2%   15.8 / 32.9 GB   84.2 MB/s   ETA 3m 23s
  Source: Swarm + HF  ·  14 peers (12 seeders · 1 LAN)  ·  BEP 52 Merkle OK

  Queue:  ✓ Shard 1/3 (10.9 MB)   ● Shard 2/3   ○ Shard 3/3 (4.9 GB)
          ○ PQ4A LoRA (86 MB)     ○ DFlash2 (754 MB)

  Verified weights auto-seed to the PirateFace + NostrFace mesh while active.
  p pause · s switch to cloud (keeps .part to resume later) · Ctrl+C exit
```

### 6.4 Edge Cases & Non-Interactive Hygiene

| Scenario | Required Behavior |
| --- | --- |
| **Interrupted download (`Ctrl+C` or Wi-Fi drop)** | `openagents-swarm` preserves `<file>.part` + `<file>.part.state.json`. Next launch detects partial PQ4A download and offers `[1] Resume PQ4A download (15.8 / 32.9 GB already verified)` or `[2] Skip to Cloud`. |
| **User skipped to Cloud, later wants local PQ4A** | In-chat `/setup` or `/models install pq4a` (and CLI `psionic-code setup` / `psionic-code models install pq4a`) re-enters the exact same downloader without restarting the session. |
| **Headless / CI / Non-TTY (`-p`, `--json`, piped stdin)** | **Never** render an interactive wizard or hang waiting for input. If no endpoint is configured, exit code `1` with a clear one-line message: `No local model or cloud login found. Run 'psionic-code setup' for local PQ4A, 'psionic-code login' for Cloud, or set OPENAGENTS_TOKEN.` |
| **Explicit `--cloud` on first run** | Skips the local PQ4A prompt and goes straight to Cloud login (if not already authenticated). |
| **Explicit `--local` on first run** | Skips the Cloud option and runs local hardware check + PQ4A download directly. |
| **Disk headroom check** | Refuse to start a 33 GB download if `freeDiskBytes < totalPackBytes + 2 GiB` (including repack/prefix cache headroom); automatically offer the smaller `UD-IQ2_XS` (`24.5 GB`), `Inkling 2 Mini` (`8.7–17.6 GB`), or Cloud mode instead. |
| **Background seeding opt-out** | Seed verified local weights by default when Psionic Code / Desktop is running (`O_RDONLY`, zero-copy), with `/swarm pause`, `OPENAGENTS_SWARM_DISABLE=1`, and a persisted `swarmSeeding: boolean` preference (`preferences.json`) for metered connections. |

---

## 7. Ordered Implementation Roadmap

| Phase | Deliverable | Exact Files to Touch | Verification Gate |
| --- | --- | --- | --- |
| **Phase 1 — Shared Catalog & Path Unification** | 1. Move `qwen4-local-paths.ts` into `packages/agent/src/sidecars/` and add `dflash2/` + `psionic-surgical-lora/` support.<br>2. Add `QWEN4_DFLASH2_COMPANION` (`model.safetensors` + `config.json`, pinned SHA-256 + `SwarmLocator`) to `packages/agent/src/sidecars/catalog.ts`.<br>3. Publish/index `Q4_K_M`, `Q8_0`, `DFlash2`, `MTP`, and `MMPROJ` via `openagents-swarm submit --publish-nostrface` and pin all `SwarmLocator` fields in `catalog.ts`.<br>4. Create `packages/agent/src/sidecars/modelPacks.ts` (`pq4a` + `inkling-2-mini` packs). | `packages/agent/src/sidecars/{catalog,qwen4LocalPaths,modelPacks}.ts`, `apps/psionic-code/src/chat/localPsionic.ts`, `apps/desktop/src/main/psionic/qwen4-local-paths.ts` | `pnpm check:packages && pnpm test:packages`; `pnpm --dir apps/psionic-code test`; `pnpm --dir apps/desktop test` |
| **Phase 2 — PirateFace + NostrFace Unified Client Discovery** | 1. Switch `openagents-swarm fetch` default trackers in `runtime/local/torrent-swarm-engine.coax` to `nf_combined_trackers` (PirateFace + NostrFace 6 trackers).<br>2. Extract NostrFace relay discovery (`queryNostrFaceRelays` + NIP-35 parser) into `packages/agent/src/sidecars/nostrfaceClient.ts` (re-exported by `apps/web/src/server/lib/nostrfaceDiscovery.ts`).<br>3. Wire `PirateFace REST -> NostrFace kind:2003 relays -> HF Range` resolution and `cross-seed --auto` cache check into `PsionicModelStore`. | `runtime/local/torrent-swarm-engine.coax`, `packages/agent/src/sidecars/{nostrfaceClient,store,storeIo}.ts`, `apps/web/src/server/lib/nostrfaceDiscovery.ts` | Coax `#authority` tests + `coax mutate --changed`; Vitest `nostrfaceInterop.test.ts` + `swarm.test.ts`; live residential-NAT `--swarm-only` pull test |
| **Phase 3 — First-Run Onboarding Wizard in Psionic Code** | 1. Add `onboardingCompleted` + `swarmSeeding` to `apps/psionic-code/src/chat/preferences.ts`.<br>2. Build `src/tui/onboardingView.ts` + `src/modes/setupCli.ts` (`psionic-code setup`, `psionic-code models [list|install|remove]`, in-chat `/setup` & `/models`).<br>3. Wire `PsionicModelStore` + `probePsionicHardware` + `selectRecommendedLocalVariant` + live progress view + one-key `Skip -> Cloud login` flow into `chatApp.ts` before chat boots.<br>4. Replace raw `fetch()` in `localPsionic.ts:ensureLoraFileOnDisk()` with `PsionicModelStore`. | `apps/psionic-code/src/{cli,chat/preferences,chat/localPsionic,modes/setupCli,tui/onboardingView,tui/chatApp}.ts` | Real PTY E2E tests: (a) clean `$HOME` -> Local PQ4A download & resume -> live boot; (b) clean `$HOME` -> `s` Skip -> Cloud login -> live turn; (c) 16 GB simulated hardware -> honest compact/cloud recommendation; (d) non-TTY `-p` fail-fast |
| **Phase 4 — Multi-Platform Psionic Release & npm Packaging** | 1. Cut `OpenAgentsInc/psionic` release (`v0.5.0+`) with SHA-256-pinned tarballs for `darwin-arm64` (Metal), `linux-x64` & `linux-arm64` (CUDA `.ptxb`), and `win32-x64` (CUDA `.ptxb`), and update `PINNED_PSIONIC_RELEASE`.<br>2. Add `apps/psionic-code/scripts/build-npm.ts` producing `@openagentsinc/psionic-code` (Node-compatible JS shim) + platform `optionalDependencies` packages bundling compiled Bun CLI + `psionic-qwen4-serve` + kernels + `openagents-swarm`.<br>3. Add SHA-256 verified GitHub Release fallback in `binaryResolver.ts` for `--no-optional` installs.<br>4. Port `openagents-swarm` to `win32-x64` (`swarm-build.sh` + `stage-swarm-helper.ts`). | `apps/desktop/script/stage-psionic.ts`, `packages/agent/src/sidecars/binaryResolver.ts`, `apps/psionic-code/{package.json,scripts/build-npm.ts}`, `runtime/local/swarm-build.sh` | Install packed tarballs via `npm i -g` in a clean container/temp `HOME` on Node 22 (no Bun installed!) -> run `psionic-code` -> complete first-run PQ4A download & Cloud skip end-to-end |

---

## 8. Confirmed Decisions (2026-12-15)

1. **Public npm package name + alias (`CONFIRMED`):** Ship `@openagentsinc/psionic-code` (core meta-package + OS/arch `optionalDependencies`) **and** an unscoped `psionic-code` alias wrapper package so users can run `npx psionic-code` or `npm i -g psionic-code` directly.
2. **DFlash2 (`+754 MB`) ON by default in PQ4A first-run pack (`CONFIRMED`):** Pinned to `RadixArk/Qwen4-35B-A3B-Dflash2` commit `162f0a55c9d0649a91eaf7d4514df15f6c5c95c8` in `packages/agent/src/sidecars/catalog.ts` (`QWEN4_DFLASH2_COMPANION` + `QWEN4_DFLASH2_CONFIG_COMPANION`):
   - `model.safetensors`: `790,326,352 B`, SHA-256 `50dd263ecee4e8e8ec26c1a7c3d3b9630450305483c35cad2f4b60cb7ad3dc9d`, BEP 52 `piecesRoot` `147a5a34ecdf99585b12101a430e0a7714df0beb0db49b9132b29c87832014ab`, `infohashV2` `df76c82cd14915557aa45f4905718ec3ad945d92ff005f78f4b84d0bd1f162e1`, `repoInfohashV1` `78ae91b989aee46f0dab00c0107e70cb76096379`.
   - `config.json`: `2,072 B`, SHA-256 `62812584d0cb5a1824a8141d7996cd546a97df952fe785a8e6e0c07e96a0801f`.
3. **Pin & seed all PQ4A swarm artifacts (`CONFIRMED`):** Pinned verified PirateFace + NostrFace BEP 52 `SwarmLocator` entries in `packages/agent/src/sidecars/catalog.ts` for `Q4_K_M` (3 shards), `UD-IQ2_XS` (2 shards), `Q8_0` (3 shards), `PQ4A LoRA`, `DFlash2`, `MTP Q4_0`, and `MMPROJ Q8_0`, backed by `scripts/seed-pq4a-swarm.sh` for always-on OpenAgents seeders alongside Hugging Face HTTP `Range` co-scheduling.
