# Changelog

All notable changes to OpenAgents are documented in this file.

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
