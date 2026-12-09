# Changelog

All notable changes to OpenAgents are documented in this file.

## v1.0.0-rc14 — 2026-12-08

**Highlights since `v1.0.0-rc13` (113+ commits):**

### PirateFace BEP 52 Swarm Live Connectivity & 9-Tool Swarm MCP Toolset
- **Real Live Internet Peer Connections Behind Residential NAT (#14600, `74bc515a52`):** Replaced the hardcoded DHT stub (`dhtNodes: 8, dhtPeerHits: 0`) in `openagents-swarm` (`runtime/local/torrent-swarm-engine.coax`) with a real non-blocking BEP 5/BEP 52 **Mainline DHT** engine on the shared UDP swarm socket, fixed BEP 29 **uTP** slot capacity (`64 B -> 1380 B` MSS with per-connection rings) and wired full outbound/inbound BitTorrent peer-wire over uTP with automatic TCP-to-uTP fallback, wired BEP 11 **PEX (`ut_pex`)** and active BEP 55 **`ut_holepunch` `rendezvous`** initiation, wired **MSE/PE** responder decryption fallback, and stopped dropping outbound seeder peers on `HAVE_ALL`/12s idle. Verified live behind residential NAT with UPnP/NAT-PMP disabled (real DHT routing table growth, 6+ live `qBittorrent`/`Transmission`/`BitTorrent` peers connected, and 5.27 MB fetched `--swarm-only` at 650–858 KB/s).
- **NAT-PMP / UPnP-IGD Port Mapping & Zero Battery Auto-Pause (#14599, `6b7f006878`, `5ff58850b8`):** Wired `@coax/bittorrent/{nat_pmp,upnp_igd,holepunch,utp}.coax` into `openagents-swarm` for automatic TCP+UDP port mapping on startup with renewal and clean shutdown unmapping, removed automatic swarm seeding pause on battery power (`runtimeFactory.ts` + `swarmSeedManager.ts`), and disambiguated generic model filenames (`model.safetensors`, `adapter_model.safetensors`, `mtp.safetensors`, `fp8_scales.safetensors`) as `<parent>/<basename>`.
- **9-Tool Swarm / Torrent Host-Control MCP Toolset (`b81ab6e90c`):** Added `SwarmStatus`, `SwarmInspectTorrent`, `SwarmSearchPirateFace`, `SwarmGetRepoInfo`, `SwarmDownload`, `SwarmControl`, `SwarmSetConfig`, `SwarmPublish` (`dryRun: true` default), and `SwarmGetGlobalPyramid` to the Desktop `openagents` MCP server (`packages/agent/src/mcp/hostControlMcpTools.ts` -> `apps/desktop/src/main/mcp/desktopHostControlBackend.ts`) with defense-in-depth `:6970/<passkey>` and `pfct_*` redaction — so any chat (Agent Q, Claude, Codex, Gemini) can search PirateFace, download models, inspect peers/trackers, and manage seeding directly without touching the UI (`docs/swarm/01-swarm-mcp-toolset-spec.md`).
- **Interactive PirateFace Swarm Pyramid & Clear Swarm Status Strip (`f131660711`, `9b15d798c7`, `972aa824f9`, `a1a1933839`):** Restored the Swarm client & read-only monitor into the unified left sidebar (`Swarm`), added an always-visible Darklit status strip (seeding/downloading counts, trackers `ok`, peers/seeders/leechers, port + NAT/uTP badge, total uploaded) plus per-row status/peer subtitles, and ported PirateFace's entire `swarm-graph` pyramid renderer into pure Effect UI (`PirateFaceSwarmPyramid`) with live `/api/swarm/categories` data, `"You"` markers, wheel/pinch zoom (`0.4×–8×`), click-and-drag pan, double-click reset, and `−`/`+`/`Fit` controls.

### Unified 4-Primitive Chat Shell & UI Simplification (#14570–#14577)
- **Single `ChatAppShell` & Slimmed Composer:** Unified Web, Desktop, and Mobile onto a single 4-primitive `ChatAppShell` + `Effect` `ChatTransport` (`3eda92752c`), slimmed the composer to 4 controls (`+`, input, voice, send/stop) with inline Voice (`cb114d39fe`), unified the right `ChatInfoSidebar` + inline diff/file drawer (`af016d1401`), added a two-lane waiting queue, reply-point forking, and Governance Approvals drawer (`98e238587e`), and added chat-first control tools + `/settings` (`e06a1d3bc0`).
- **Desktop Local Model & Model Picker Polish (`e6ff815639`, `20642e60c7`, `def9cc3096`, `439e05ff73`):** Restored the model/folder picker below the input bar, unlocked `Local <-> Neon` switching and unhid `google/gemini-4-neon`, docked the local model status banner under the input bar with live startup detail, aligned header/sidebar border weights, and filtered `.git` directories out of `Files & Outputs`.
- **Encrypted Chat KMS Hydration & Fast Load (`3d23b6250d`, `aef78f2bb2`):** Fixed `oa_v2` KMS ciphertext hydration across Desktop, Web, and Mobile via native `cloudApi` RPC and Convex live WS, and eliminated empty-chat flashes on encrypted conversation loads.

### Recursive Self-Improvement (RSI) as a Service (#14587–#14592)
- Shipped `#authority` `rsi-loop-policy.coax`, `RsiLoopService` with 12 `openagents.rsi.*` actions, sealed 403 holdouts & USD cutoffs, `RsiBenchmarkSynthesizer` (T1–T6) with secret scrubbing & Day-Zero calibrator, `/agents/rsi.md` playbook, `/rsi` slash command, and Darklit `RsiChatInfoSection` cards.

### Company-Aligned Operators (Phases O1–O6, #14563–#14568)
- Implemented Operator role primitives & `PromiseLedgerService` (O1), ambient triage & colleague-mode engine (O2), context-conditioned memory & implicit feedback harvester (O3), Company Agent Bench & Colleague Eval Harness (O4), Sovereign Company-Alignment LoRA pipeline (O5), and two-tier `AmbientVoiceControllerService` with room consent UI (O6).

### Earn Mode, Confidential Inference (OACI v1) & Spark Wallet (#14550–#14556, #14585–#14586)
- **Earn Mode & OACI v1:** Shipped Wave E0 `#authority` `earn-policy.coax`, `openagents earn` CLI, multi-class `earn-xp`, `EarnModeView`, OA3E hardware-bound PSK (`0x0004`) + OACI v1 blind transport, N-leg split-stage Spark settlement, zero-`.wasm` RFC-002 `att.v2` verifier, and bumped `vendor/psionic` to `fc71ba49` & `vendor/coax` to `27222f0`.
- **Spark Wallet (Dev-Flagged):** Added unified `#authority` `wallet-core.coax` (dual `wasm32`/C11), `@openagentsinc/wallet` + `oa-spark-bridge` CLI, Desktop custody + `/v1/wallet/*` loopback RPC, and feature-flagged Spark Wallet surfaces across Web, Desktop, iOS, and Android.

### Workspace Cloud, MCP OAuth 2.1 & Effect v4 Hardening (Waves 3 & 4)
- **Workspace Cloud & MCP (#14557–#14561):** Added self-driving `SubstrateSchedulerDaemon`, live headless Chromium CDP backend + `#authority` safety policy for `WorkspaceBrowserService`, Architecture Atlas tab, canonical TS & Python Workspace SDKs, and OAuth 2.1 + DCR + loopback callback auto-discovery for Linear and catalog MCP servers (`f81e8b3378`).
- **Effect v4 Architecture Ratchets (#14547, #14579–#14584):** Completed Waves 3 & 4 Effect refactors across Desktop main, Agent, Voice, Sandbox, GameBuilder, and Web server with AST ratchet gates preventing regressions back to `fs.*Sync`, raw `fetch`, or `*Unsafe` seams.

---

## v1.0.0-rc13 — 2026-12-08

**Highlights since `v1.0.0-rc12` (85+ commits):**

### PirateFace BEP 52 Swarm & Linux Out-of-the-Box Packaging
- **Linux `.deb` & `.AppImage` now bundle `openagents-swarm` (`x86_64` & `arm64`):** Fixed `apps/desktop/script/stage-swarm-helper.ts` and `stage-psionic.ts` and added `OA_SWARM_TARGET=linux-x64|linux-arm64` cross-compilation in `runtime/local/swarm-build.sh` so Linux desktop packages ship a stripped, ELF-validated `openagents-swarm` binary linked against standard OpenSSL 3 + glibc 2.35 out of the box.
- **Hugging Face redirect & `/blob/` fallback fix (#14473, `6bd17d7555`):** Fixed `openagents-swarm` failing with `"could not determine target artifact byte length"` on Hugging Face `302 Found` redirect bodies (>4 B), normalized browser-copied `/blob/` URLs to `/resolve/` in both Coax and Desktop, and fixed PirateFace directory WebSeed and multi-file `.torrent` byte-length resolution.

### Darklit UI Polish, Screenshot & Duplicate-Action Gates
- **UI Redesign & Verification Gates (#14515):** Added local-dev seeded UI screenshot runner (`pnpm --dir apps/web shots`), per-screen control inventories (`docs/design/screens/*.md`), `DuplicateActionCheck` gate, screen claim enforcement, and Darklit UI polish (unified `Log in` copy, anchored model picker, uncluttered shell tooltips, retired duplicate right-pane Threads tab, removed interactive terminal dead code).
- **Darklit Workspace, Automations & Release Refinery (#14496–#14498, `279dd601ed`, `40a1472446`):** Shipped the two-pane Darklit project workspace, session right sidebar (Environment, Context, Connectors, Outputs, Changes), Project Automations & Resources inspector, unified versioned knowledge tree & 24-bin span histograms, multi-route workspace websites, and Two-Hop Release Refinery & Docs Maintainer dogfood systems.

### Effect v4 Architecture Hardening (Waves 1 & 2, #14503–#14511, #14516–#14526)
- **Zero-warning Effect diagnostics workspace-wide:** Cleared all 40 `apps/web` warnings, flipped `ignoreEffectWarningsInTscExitCode: false`, and enabled `--severity warning,error` across all 7 packages, `apps/gamebuilder`, `apps/desktop` (node + web), `apps/web/confect` (331 files), and `apps/web`.
- **Zero remaining `EventEmitter` / plain `Error` classes & 173 swallowed catches eliminated:** Replaced all remaining `extends EventEmitter` (`0`) and non-worker plain `extends Error` (`0`) with Effect `PubSub` and `Data.TaggedError`, collapsed mid-stack `Effect.run*` bridges (`149 -> 60`), and replaced 173 swallowed catches across critical hotspots with structured logging.
- **Effect-native HTTP, Config, FileSystem & Scoped Services:** Adopted `effect/http` `HttpClient` (`ApiHttpClient` + `GameBuilderHttpClient`), centralized secrets & env parsing via `Config` / `Config.Redacted`, introduced `FileSystem.FileSystem` & `Path.Path` with zero-disk in-memory test layers, and added 60+ scoped `Context.Service` + `Layer.effect` services across Desktop main, Agent, Voice, GameBuilder, Sandbox, and Web.

### Enterprise Encryption, Team ACLs & Zero-Install Agent Auth
- **PQ E2EE, Cloud KMS & Passkey PRF (`66f3898e98`–`18f2aec795`, #14512–#14514):** Shipped Wave E3/E4/E5 OA3E, Argon2id, PQ-MLS, WebAuthn Passkey PRF bridge, idempotent Cloud KMS `oa_v2` session backfill with RAM DEK epoch cache, interactive PQ E2EE/CMEK UI, KMS/CMEK importer parity, granular team conversation ACLs, and zero-install pasteable agent auth.

### Connectors, Attention Inbox, MCP Apps & Personal Memory
- **Connectors & Inbox (#14489–#14491, `8ccbe5ed86`, `11d0d8ea13`):** Shipped Gmail send/reply sync, Slack Bot DM asks, Dropbox adapter, Attention Inbox with reply-ready asks, live interactive MCP App decision surfaces, role-scoped custom MCP tool allowlists, and Personal Memory UI with semantic search & Claude history consult.

### Agent Q, Local Psionic Inference & Linux Rendering
- **Agent Q & Qwen4 Reliability (#14485–#14488, `5b55124ab3`, `7aaf2c10d7`):** Single-slot prefix-cached `psionic-qwen4-serve` with upfront embedded MTP detection, seamless in-stream thinking-budget continuation, hard read-only spin ceiling & repeat escape, workspace landmark injection, and pre-send local VRAM failure detection with automatic Cloud fallback.
- **Linux Wayland + NVIDIA Fix (`a87c3e8c38`):** Eliminated gray-box streaming tile flicker on Linux Wayland + NVIDIA GPUs.

### Unified GameBuilder & 3D Worlds (#14476–#14484)
- Embedded the unified GameBuilder client in Desktop, iOS, and Android; added user-uploaded custom content with a sandboxed mod runtime, LAN multiplayer discovery, client-side prediction/reconciliation/interpolation, scheduled world open hours, community-only gating, parent approval notifications, versioned backups, offline reconciliation, and protocol version negotiation.

### Autonomous Substrate & Workspace Cloud (#14470–#14472)
- Added SQLite WAL substrate persistence, `CreditLedger` events, self-serve workspace SQL databases with 3-tier isolation, serverless functions, decoupled RRULE schedules, and `model.decide`.

---

## v1.0.0-rc12 — 2026-12-07
- Complete UI Redesign & locked quality gates (#14427–#14439)
- Live Collaborative Team Docs & Docked Doc Panel (#14466)
- Wave E0/E2 Local Device Encryption, GCP Cloud KMS & Hybrid PQC Hardening
- Two-Track Local vs. Pro Architecture & Team-Scoped USD Credits (#14458–#14465)
- Uniform `/api/v1/invoke` Action Bus, Workload Boundaries & Pub/Sub Wait Workflows (#14467–#14469)
- Psionic Cohere Transcribe 2 Local Dictation & Agent Q Fast-Path Engine (#14454–#14457)
- Native iOS & Android QR Pairing, CWD Picker & Mid-Chat Handoff (#14351–#14355)
- P2P Data Plane Upgrades (Waves P2–P5, #14442–#14444)

## v1.0.0-rc11 — 2026-12-06
- Terminal-Bench & Agent Q hillclimbing, Qwen4 local acceleration, and split-inference upgrades.

## v1.0.0-rc10 — 2026-12-05
- NAT seeding & multi-shard GGUF swarm improvements (`aa1449e329`).

## v1.0.0-rc9 — 2026-12-05
- Native pure-Coax BEP 52 `openagents-swarm` engine, built-in Desktop Torrent Client, 4-source peer discovery, and Mobile/Web read-only Swarm monitor (#14369–#14372).
