# OpenAgents × PirateFace Integration

> **Open-weight model distribution that is verifiable, resilient, and community-seeded by default.**

**Status:** Live in [`v1.0.0-rc9`](https://github.com/OpenAgentsInc/openagents/releases/tag/v1.0.0-rc9)  
**Website:** [openagents.com](https://openagents.com) · [Download](https://openagents.com/download) · [Changelog](https://openagents.com/changelog)  
**Repository:** [github.com/OpenAgentsInc/openagents](https://github.com/OpenAgentsInc/openagents) (Apache-2.0)

---

## 1. Intent & Why We Built This

[OpenAgents](https://openagents.com) is an open-source, local-first AI agent workspace for **macOS, Windows, Linux, iOS, Android, and Web**, paired with our native local inference engine ([Psionic](https://github.com/OpenAgentsInc/psionic) on Apple Metal 4 and NVIDIA CUDA).

Local open-weight models (such as 20–60 GB GGUF and Safetensors checkpoints) have historically depended on single-origin HTTPS downloads. We integrated [PirateFace](https://pirateface.co) as our **primary P2P model distribution layer** with three goals:

1. **Make every OpenAgents Desktop install a first-class swarm participant** — users download pinned open-weight models directly over BitTorrent v1+v2 (BEP 52) and automatically seed verified local weights back to the community (`O_RDONLY`, zero-copy).
2. **Preserve strict cryptographic verification** — every 16 KiB block is verified against its BEP 52 SHA-256 Merkle root (`urn:btmh:1220...`) during transfer, Piece 0 is validated by a fail-fast GGUF/Safetensors header gate before gigabytes move, and full-file SHA-256 admission runs before promotion into `~/.openagents/models/`.
3. **Zero external runtime dependencies & zero degraded UX** — instead of shelling out to Python or bundling C++ `libtorrent`, we built a native, pure-Coax `#authority`-verified BitTorrent v1+v2 engine (`openagents-swarm`) that fuses PirateFace swarm peers and Hugging Face HTTP `Range` into a single piece co-scheduler so downloads are fast even on brand-new or sparsely seeded quants.

### The Bigger Picture: One Shared Global Model Mesh

Our broader conviction is simple: **ideally, every local AI app that downloads open-weight models should pull from one shared P2P mesh** — not isolated per-app HTTPS downloads.

When desktop agents, local chat apps, inference servers, and CLIs all speak the same content-addressed BEP 52 swarms, every user who downloads or runs a model automatically contributes to a **global shared network effect**: faster pulls for the next person, less fragile single-origin bottlenecks, and permanent community-seeded availability for open weights.

To get OpenAgents users contributing to that shared PirateFace mesh immediately, we built our own native client against PirateFace's open REST, tracker, and BEP 52 wire surface. Looking ahead, we don't think every app should have to roll its own engine from scratch — **ideally this converges into a clean, easy-to-consume embeddable SDK and documented wire protocol** (drop-in library / thin sidecar with content-addressed hash lookup, BEP 52 verification, hybrid HTTP `Range` fallback, and background seeding) that any local AI app can adopt in an afternoon. We're eager to collaborate with PirateFace and other local-AI builders toward making that shared mesh the default layer for open-weight distribution.

---

## 2. How the Integration Works

```mermaid
flowchart TB
    Req["User requests local model\n(pinned SHA-256 + BEP 52 piecesRoot / btmh)"]
    Req --> Lookup["PirateFace Discovery\nPOST /api/files/by-sha256\nGET /api/files/<piecesRoot>\nGET /api/torrents · GET /api/trackers"]

    Lookup --> CoSched["Unified Coax Piece Co-Scheduler\n(Single BEP 52 16 KiB Merkle Bitmap over .part)"]

    Peers["Primary: BitTorrent v1+v2 Swarm\nPirateFace UDP/HTTP Trackers\n+ BEP 14 LAN Multicast (LSD)\n+ NIP-PYLON Nostr Relay Beacons"] --> CoSched
    HF["Backup: Hugging Face HTTP Range\nIdle while swarm is healthy;\nsurgically fills stalled/missing pieces only"] --> CoSched

    CoSched -->|"Piece 0 (< 1s)"| Gate0["Fail-Fast GGUF v3 / Safetensors Header Gate"]
    Gate0 -->|"All 16 KiB blocks Merkle-verified"| Admit["Full SHA-256 Admission + Atomic Rename\n~/.openagents/models/<dir>/<file>"]
    Admit --> Ready["Ready for Psionic Metal 4 / CUDA\n+ Automatic Seeding on PirateFace Swarm"]
```

### PirateFace Protocol Surface Used

OpenAgents speaks PirateFace's open REST, tracker, and BEP 52 wire protocols directly:

| Capability | Endpoint / Protocol | Purpose |
| --- | --- | --- |
| **Content-Addressed Hash Lookup** | `POST https://pirateface.co/api/files/by-sha256` | Resolves pinned model/shard SHA-256 digests (up to 200 per batch) to PirateFace BEP 52 `piecesRoot` and repo/file metadata. |
| **Per-File BEP 52 Swarm Lookup** | `GET https://pirateface.co/api/files/<piecesRoot>` | Fetches v2 infohash (`btmh`), magnet URI, seeder count, sibling swarms, and web seeds for a single verified file. |
| **Repo & Quant Lookup** | `GET https://pirateface.co/api/torrents?repo=<org/model>[&quant=<id>]` | Discovers hybrid repo/quant torrents and searches the PirateFace catalog from Desktop UI. |
| **Tracker Discovery & Announce** | `GET https://pirateface.co/api/trackers` + default `udp://tracker.pirateface.co:6969/announce` & `http://tracker.pirateface.co:6969/announce` | Announces downloading and seeding swarms to PirateFace trackers. |
| **Authenticated Publishing & Block Proofs (Optional)** | `~/.config/pirateface/key` or `PIRATEFACE_KEY` | Enables one-click local model publishing and cryptographic JSON block-proof submission to PirateFace, with defense-in-depth tracker passkey redaction across all logs, UI, and cloud telemetry. |

---

## 3. What Shipped in `v1.0.0-rc9`

- **Native Pure-Coax BEP 52 Engine (`openagents-swarm`):** Bundled and signed directly inside OpenAgents Desktop (Developer ID signed & Apple-notarized on macOS arm64; ELF binary on Linux x64) and OpenAgents CLI.
- **Built-In Desktop Torrent Client:** Full Swarm workspace inside OpenAgents Desktop featuring live download/upload sparklines, BEP 52 Merkle piece-map inspection, multi-shard GGUF bundle grouping (`-00001-of-0000N.gguf`), PirateFace catalog search, one-click local model publishing, pause/resume, and upload rate controls.
- **4-Source Peer Discovery:** Deduplicates peers across PirateFace UDP/HTTP trackers, BEP 14 LAN multicast (LSD), NIP-PYLON Nostr relay beacons, and Hugging Face Range fallback, with live discovery telemetry in the Desktop Swarm inspector.
- **Read-Only Mobile & Web Swarm Monitor:** Connected Desktop hosts sync sanitized, path-stripped, passkey-free swarm summaries so iOS, Android, and Web users can monitor active model downloads, seeding ratios, and BEP 52 verification progress from anywhere.
- **Automatic Local Model Seeding:** Verified models in `~/.openagents/models/` (Qwen4-35B-A3B, Inkling 2 Mini, Whisper, and custom GGUF/Safetensors weights) are hashed to BEP 52 `piecesRoot` / `btmh` and seeded back to the PirateFace swarm.

---

## 4. Ecosystem Listing Summary (for `pirateface.co/ecosystem`)

- **Name:** OpenAgents
- **Tagline:** Open-source local-first AI agent workspace with a built-in pure-Coax BEP 52 BitTorrent model client and automatic PirateFace seeding.
- **Category:** AI Agent Workspace / Local Inference Client / BitTorrent v2 Model Client
- **License:** Apache-2.0
- **Platforms:** macOS (Apple Silicon), Linux (x64/arm64), Windows (x64/arm64), iOS, Android, Web
- **Links:** [openagents.com](https://openagents.com) · [GitHub](https://github.com/OpenAgentsInc/openagents) · [Download](https://openagents.com/download) · [`@OpenAgentsInc`](https://x.com/OpenAgentsInc)

---

## 5. Key Source Files & Deep Dive

- **Native BEP 52 Swarm Engine & Co-Scheduler (Coax):**
  - [`runtime/local/torrent-swarm-engine.coax`](../runtime/local/torrent-swarm-engine.coax) — Core BEP 52 swarm agent & telemetry loop
  - [`runtime/local/torrent-co-scheduler.coax`](../runtime/local/torrent-co-scheduler.coax) — Unified BitTorrent + Hugging Face `Range` piece co-scheduler
  - [`runtime/local/torrent-gguf-gate.coax`](../runtime/local/torrent-gguf-gate.coax) — Piece-0 GGUF / Safetensors admission gate
  - [`runtime/local/pirateface.coax`](../runtime/local/pirateface.coax) & [`runtime/local/pirateface-http.coax`](../runtime/local/pirateface-http.coax) — PirateFace API & block-proof client in Coax
  - [`runtime/local/pylon-swarm-discovery.coax`](../runtime/local/pylon-swarm-discovery.coax) — 4-source peer pool deduplicator & NIP-PYLON Nostr discovery
  - [`runtime/local/torrent-telemetry-policy.coax`](../runtime/local/torrent-telemetry-policy.coax) — `#authority` tracker passkey redaction policy
- **Desktop, Agent & Mobile/Web Integration (TypeScript / Effect):**
  - [`packages/agent/src/sidecars/piratefaceClient.ts`](../packages/agent/src/sidecars/piratefaceClient.ts) — Typed PirateFace REST discovery client
  - [`apps/desktop/src/main/psionic/swarmOperations.ts`](../apps/desktop/src/main/psionic/swarmOperations.ts) & [`swarmSeedManager.ts`](../apps/desktop/src/main/psionic/swarmSeedManager.ts) — Desktop swarm supervisor, search/publish, and auto-seeding
  - [`apps/web/src/client/app/views/swarmClientView.ts`](../apps/web/src/client/app/views/swarmClientView.ts) & [`swarmReadOnlyView.ts`](../apps/web/src/client/app/views/swarmReadOnlyView.ts) — Desktop Torrent Client & Read-Only Mobile/Web Swarm Monitor
- **Original Engineering Audit & Design Rationale:**
  - [`docs/research/2026-12-04-pirateface-model-distribution-audit.md`](./research/2026-12-04-pirateface-model-distribution-audit.md)
