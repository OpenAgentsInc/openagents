# Computer-to-Mobile Connectivity & Multi-Harness Chat Sync — Historical, Competitive & Architectural Audit

- **Audit Baseline:** `OpenAgentsInc/openagents` `origin/main` @ `9991a7ad27` (`2026-12-22`), `vendor/coax` @ `6cd98be39c` (`v0.54.2`), `vendor/psionic` @ `515b2185f1`
- **Reverse-Engineering Corpus Inspected:** `~/work/re` @ `2576317` (`2026-12-21`, **48 multi-chapter investigations** + **50+ historical teardowns**) and all **89 pre-Nuke `docs/teardowns/*` files** (`dabc08102f^` & `0b401561a0^`) + `docs/books/claude-code/` (`ch023`–`ch024`)
- **OpenAgents Commit Span:** `0aa2d953dd` (`2023-11-07`) → Pre-Nuke `0b401561a0^` (`39,405` commits) → Post-Nuke `origin/main` `9991a7ad27` (`2026-12-22`)
- **Decision Objective:** Establish a complete map of how **any computer** (terminal CLI/daemon, desktop app, home server/Pylon, or cloud sandbox/VM) connects to a mobile client—across both OpenAgents history and 60+ external systems—and evaluate our concrete architectural options for **syncing and steering Psionic Code and third-party harness chats across `1..N` computers in `Psionic Code Mobile` (`apps/psionic-mobile`)**.

---

## 1. Executive Taxonomy: The Five Computer-to-Mobile Archetypes

Across three years of OpenAgents builds (`25` mobile client incarnations) and 60+ reverse-engineered external systems, every computer-to-mobile coding architecture reduces to one of **five distinct topologies**:

```mermaid
flowchart TB
  subgraph A1["Archetype 1: Local Daemon + Direct/Tunneled RPC"]
    W1["Workstation Daemon (SQLite + Child Harnesses)"]
    T1["Direct LAN / Tailscale / SSH / Edge Tunnel"]
    M1["Thin Mobile Client (RPC + Cursor Replay)"]
    W1 <-->|"Typed WS / HTTP+SSE"| T1
    T1 <--> M1
  end

  subgraph A2["Archetype 2: Local Daemon + Zero-Knowledge E2EE Relay / P2P"]
    W2["Workstation Daemon (X25519 + ML-KEM-768 / Ed25519)"]
    R2["Blind Cloud Relay or Hibernating Signaling DO"]
    M2["Mobile Client (Secure Enclave / Keychain DEKs)"]
    W2 <-->|"OA3E v3 / AES-GCM / SSH-over-WebRTC"| R2
    R2 <--> M2
  end

  subgraph A3["Archetype 3: Cloud Session-Ingress & Multi-Machine Sync Plane"]
    W3["1..N Computers (Daemon + Harness File/RPC Watchers)"]
    C3["Cloud Sync Store (Convex / Postgres / DO Journal)"]
    M3["Mobile Unified Inbox (Offline Read + Live Steer)"]
    W3 <-->|"Outbound WS / Batch POST (Plaintext or E2EE)"| C3
    C3 <--> M3
  end

  subgraph A4["Archetype 4: Cloud Sandbox VM + Optional Reverse Local Bridge"]
    S4["Cloud Sandbox / MicroVM (oa-sandbox / Modal / AL2023)"]
    L4["Paired Local Mac ('Local Hands' / Patch Handoff)"]
    M4["Mobile Client (24/7 Lid-Closed Control)"]
    M4 <-->|"HTTPS / SSE / WSS"| S4
    S4 -.->|"Opt-In Reverse Tool / Git Patch Bridge"| L4
  end

  subgraph A5["Archetype 5: Raw Terminal / PTY Byte Multiplexers"]
    P5["Host POSIX PTY (tmux / sshd / mosh-server / libghostty)"]
    M5["Mobile VT Emulator (SSH / Mosh UDP SSP / Tailscale)"]
    P5 <-->|"ANSI Byte Stream or Terminal Cell Diff"| M5
  end
```

| Archetype | OpenAgents Incarnations | External Reference Systems | Core Strength | Core Failure Mode / Trade-Off |
| :--- | :--- | :--- | :--- | :--- |
| **1. Local Daemon + Direct/Tunneled RPC** | `Tricoder` (`61eba7efbd`), Swift v0.3 ACP (`d6b8ce1bec^`), `AutopilotRemoteControl` (`c23924f58d`), `ComputersView` Tailscale `:47109` (`52965b90f1^`), `psi --serve` (`b3bba826db`) | **T3 Code** (`t3` + `T3 Connect`), **OpenCode** (`opencode serve`), **Codex** (`app-server-daemon`), **Paseo**, **OpenChamber**, **Hydra ACP**, **Plurnk** | Zero PTY screen-scraping; 1:1 structured projections across TUI, Desktop, Web, and Mobile; instant LAN latency. | **Dies when laptop lid closes** (phone sees unreachable host and cannot even browse offline history unless cached); mandatory Tailscale killed consumer onboarding (`52965b90f1`); `cloudflared` edge tunnels expose plaintext (`T3 Connect`, `Orchestrator.inc`). |
| **2. Local Daemon + Zero-Knowledge E2EE Splicer / P2P** | `AppDeviceLink` / `AppRelaySocket` `NIP-HOST` (`kind:3188` `NIP-44`), `host-tunnel.coax` (`oat1_`), **`psionic-code /remote-control` (`OA3E` v3 `1ec6a28dcb`)** | **Happy** (`slopus/happy`), **Happier** (`happier-dev/happier`), **Orca** (`orca-mobile-e2ee/v2`), **Pine** (`ssh2`-over-WebRTC), **VS Code Dev Tunnels** | Works across cellular/CGNAT with **zero inbound ports, zero VPN, and zero cloud plaintext visibility**. | Point-to-point splicers (`Pine`, raw WS relays) only work while the target daemon is awake; careless push servers leak plaintext chat titles (`Happy` `/push-event`) or message previews (`Happier` Expo push). |
| **3. Cloud Sync Plane Bridging `1..N` Local Computers** | `ClaudeCodeMobile` Convex hooks (`49a03046cf`), `khala-sync` Postgres (`2f15f14899`), `Zeron` Loro CRDT (`dba20df768`), **live `desktop-host-bridge` + Confect (`relay-convex.ts`)** | **Claude Code Bridge** (`--rc` / `bridgeMain`), **Meta Conductor** (`Roundhouse`), **Cursor Remote Control**, **ChatGPT `/codex-mobile`**, **Omnara** | **Unified cross-computer inbox on mobile even when laptops are asleep**; instant mobile cold-open; clean push fan-out; supports remote wake/queueing. | If stored in plaintext, cloud DB holds sensitive repo paths, diffs, and prompts; requires idempotent `(machineId, sessionId, seq)` cursor deduplication and epoch fencing (`worker_epoch`). |
| **4. Cloud Sandbox VM + Reverse Local Bridge** | `Boat` / `oa-boat` (`016271addc`), `Archil` (`05ffb81a77`), **live `SandboxBridge` (`oa-sandbox:trixie-coax`) + `workspace-handoff-v1` (`handoff.ts`)** | **Devin Cloud** (`/handoff` + `Local Hands`), **Cursor Background Agents**, **Codex Cloud**, **Open-Inspect** (Modal), **Terragon**, **Ona**, **Amp Orbs**, **Zo** | **True 24/7 laptop-off execution** and parallel background PR fan-out; zero workstation RAM/battery drain. | Cold-setup/secret friction for unconfigured repos; cannot run macOS `xcodebuild`/simulators or hit localhost servers without an approved reverse Mac bridge (`Local Hands`, `routedRunLocalCommand`, `Amp Net`). |
| **5. Raw Terminal / PTY Byte Multiplexers** | Early SSH/Pylon experiments; `NIP-TERM` (`0b401561a0^`); `desktop-host-bridge` `terminal` right | **Blink Shell**, **Termius**, **Mosh** (`SSP`/UDP), **Echo / Superlogical**, **cmux** (`libghostty` + Tailscale *Cmux Remote*), **tmux/zellij** | **Zero adapter code**—works immediately with every CLI harness ever written; Mosh survives Wi-Fi↔cellular IP roaming. | Poor 390px phone ergonomics (tiny 80-col ASCII grids, no native unified diff cards, no 1-tap `SingleWinner` permission buttons, no structured subagent trees or push triage without sideband `OSC` hooks). |

---

## 2. Complete OpenAgents Historical Audit (`2024-12` → `2026-12-22`)

OpenAgents has built, shipped, and retired **14 distinct computer-to-mobile connection mechanisms** across four host classes (Terminal CLIs, Desktop Apps, Local Daemons/Pylons/Swarms, and Cloud Computers):

### 2.1 Chronological Ledger of OpenAgents Computer ↔ Mobile Implementations

| Gen | Window | Surface & Commit Anchors | Host Target(s) | Wire Protocol, Discovery & Crypto | What Worked vs. Why It Evolved / Retired |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **G1** | `2024-12` – `2025-06` | **Onyx v1 & `apps/onyx`** (`Ep. 139`, `536f421422` → `acc72ba4ca`) | Desktop Electron `Coder` + local **Pylon** node | MCP client over HTTP/WS + Ignite RN `CoderStore` + local-first RxDB (`6194ba0ee7`) + Hyperview HXML | Proved mobile-to-Pylon MCP tool invocation; retired because bundling Llama 3.2 1B + Breez Liquid on-phone caused severe thermal/background limits. |
| **G2** | `2025-07` – `2025-09` | **Commander + `ClaudeCodeMobile`** (`4bd20e3a5b`, `49a03046cf` → `759bae9940`) | Tauri `Commander` desktop + local **Claude Code** CLI | Claude Code lifecycle hook scripts + Claude SDK → **Convex** (`claudeSessions`, `claudeMessages`, `syncStatus`) ↔ Expo RN Confect client | **First structured two-way multi-session sync** (phone could browse and spawn local Claude Code turns without PTY scraping). Retired because local coding required cloud Convex round-trips and broke offline. |
| **G3** | `2025-10` – `2025-11` | **Project Tricoder** (`61eba7efbd`, `57cd3ba1d0` → `0ee76be67a`) | Rust desktop daemon (`crates/expo`) supervising **Codex** & **Claude Code** | Direct **Tailscale / LAN WebSocket** (`ts-rs` shared types); desktop QR code `{ ip, port, token }` after `docs/tailscale-mobile-api.md` proved iOS sandboxes block Tailscale `localhost:41112` LocalAPI | **Proved zero-account direct pairing and the `Ep. 192` self-upgrading loop** (steering desktop Codex from iPhone to push an Expo OTA back to the same iPhone). Retired in Swift-only v0.3 cutover. |
| **G4** | `2025-11` – `2025-12` | **Swift-Only v0.3 `ios/` & Tauri v2 iOS `102`** (`3ab5466c11`, `6810f40ad7` → `d6b8ce1bec`) | `DesktopWebSocketServer.swift` & Tauri Rust host | **Zed ACP (JSON-RPC 2.0) over WebSocket** (`SessionNotificationWire`, `ACPToolCall`); `CodexAcpTranslator.swift` + disk-only `ClaudeScanner.swift` (`~/.claude`) | Proved **ACP `SessionUpdate` chunks** map cleanly to native mobile tool/thought cards; exposed the **passive-scanner trap**: scanning `~/.claude` JSONL without an active RPC adapter left Claude sessions read-only on mobile. |
| **G5** | `2025-12` – `2026-02` | **Rust GPUI `Autopilot` + Khala WS + `autopilot-ios`** (`ac42fcaf45`, `a7b1b23f66` → `f7a0c222cf`) | `Autopilot` Desktop + remote Codex workers + `OANIX` (`98d78d9558`) | Migrated off Convex to **multi-topic Khala WebSocket sync** (`client-core`) with turn-interrupt controls | Fast Rust stream multiplexing, but rendering mobile chat onto raw Metal `wgpui` triangles broke iOS text input, IME, and VoiceOver within 5 days. |
| **G6** | `2026-06` – `2026-07` | **`Uplink`, `AutopilotRemoteControl` & `Khala Mobile`** (`ff85421fd5`, `c23924f58d`, `2f15f14899` → `9e99de2ab2`) | Local **Pylon** daemon (`apps/pylon`, `khala-macos` `11434163de`) & Cloud SQL | `openagents.pylon.control.v0.3` (cursor-resumable subscribe + remote decision queue `07fffbc0f3`), offline `FleetRun` journal, then Postgres `LISTEN/NOTIFY` **`khala-sync` → `expo-sqlite`** + target picker (`0d20c34c70`) | Established **cursor-resumable projections + remote approval queues** and local SQLite read caching (`KhalaSyncLocalStore`) across mobile, Foldkit web, and desktop. |
| **G7** | `2026-07` – `2026-08` | **Omega Desktop + Device Rooms + `OMEGA-DELTA-0154`** (`0485aedee3`, `017ae3dedb` → `fae80bde79`) | `apps/openagents-desktop` (`353k` LOC Electron) | Cloudflare DO **Device Rooms** (with deaf-socket focus healing `347c920f2b`) + **LiveKit Realtime** Sarah voice with fenced floor/interrupt authority (`daa36f8bd8`) | Proved **single-execution-owner discipline** and sub-second voice steering, while teaching the `3470da0bd7` lesson (never echo async `SubscriptionRef` updates into a mobile text input per keystroke). |
| **G8** | `2026-08` – `2026-10` | **`openagents.control.v1`, `Coder Mobile`, `Mobile 1.0`, `Zeron/Comet`, `Boat` & `Archil`** (`2f84cf2627`, `30d22ea758`, `dba20df768`, `05ffb81a77` → `0b401561a0`) | Rust Desktop (`bins/openagents-desktop-macos`), `coder` CLI, Cloud `oa-boat` & **`Archil`** (`87s` warm fork) | Signed Nostr `openagents.control-{invitation,pairing,grant,packet,host}.v1` + `AF_UNIX` `openagents.control.v1`; then **Zeron `chat2` Loro CRDT** over CF DO edge rooms + streaming device RPC (`2b157a0896`) + durable outbox (`a1f3fd1a2f`) + same-account QR computer linking (`fc81db3d99`) | Proved **scoped explicit host grants** (observation vs. mutation vs. `NIP-TERM` PTY) and unified `Computer` driver traits across local workstations and cloud `Archil`/`Boat` VMs. |
| **G9** | `2026-10-27` – `2026-11-21` | **Post-Nuke `coder-host` + `AppDeviceLink` / `AppRelaySocket`** (`52965b90f1^`, builds `1074`–`1414`) | Coax resident daemon (`com.openagents.coder-host`, `~/.openagents/coder/host/service.sock`) | Accountless `openagents://pair?` QR → non-synced Keychain secp256k1 (`own-computer-key-v1`) → **`NIP-42` AUTH + `NIP-44` sealed `kind:3188` (`NIP-HOST`)** `app.rpc` (`ListSessions`, `ReadSession`, `SendMessage`, `StopTurn`, `RespondInteraction`) + `host-phone.coax` 6-turn cross-engine recall (`778c11f7ff`) | **Zero-account E2EE workstation control over Nostr relays**; hit Nostr frame/key limits (`JCS_MAX_KEYS` 48-session cap `2e00771969`) and relay latency on large transcripts. |
| **G10** | `2026-11-20` – `2026-11-27` | **Relay-Free Direct Tailscale `:47109` + Bonjour `ComputersView`** (`#13778`, `#13993`, builds `1415`–`1430`) | `TailscaleHostServer.swift` & `host-tailnet.coax` | Bonjour `_openagents-coder._tcp` + `tailscale whois` zero-QR same-tailnet grant + persistent WireGuard TCP `:47109` streaming `HtRunTrack` deltas | Sub-10ms LAN/Tailnet streaming, **retired in `52965b90f1` (`2026-11-27`)** because requiring Tailscale on both iPhone and Mac blocked non-Tailscale users and caused cold-launch listener stalls (`5e9dc70b08`). |
| **G11** | `2026-11-28` – `2026-12-17` | **Hybrid `@effect/ui` Mobile (`1439`–`1466`) + `oa-desktop pair` + Tailscale Sarah** (`0fc2377f4b`, `9be182155a`, `e329630525`) | `apps/desktop` (`desktop-host-bridge`), GCE `oa-boat` (`oa-bx-*`), & Mac `psionic-csm-serve` (`:8443`) | `/api/desktop/pair/{init,approve,claim}` (`openagents://pair`), **Iroh Direct UDP / Relay / ML-KEM-768** inspector, remote `cwd` picker, **live Local ↔ Cloud handoff** (`/api/sessions/:id/handoff-target` + `/api/sync/promote`), `/mesh` governors (`b9803629d0`) | Full multi-computer + cloud workbench parity (`19,440` LOC wrapper); extracted to `OpenAgentsInc/mobile-archive` (`fb89358cb6`, `#14815`) during the Dec 17 Psionic Code refocus. |
| **G12** | `2026-12-07` – `2026-12-21` | **Outbound GPU Tunnel (`host-tunnel.coax`) & Sovereign FROSTR Swarm** (`#14411`, `a9b2ac09dd`, `f65a81c6f4`) | Workstation Psionic `:8093`, BEP-52 `openagents-swarm`, `dave-daemon` | `oat1_` 2-phase Claim-and-Pin (`X25519+ML-KEM-768` + ChaCha20-Poly1305 WS/uTP); `NIP-OBLIVIOUS` metadata-blind relays + **2-of-3 FROSTR Bifrost** (`kind:38000`) | Proved NAT-friendly outbound-only PQ tunnels pinned strictly to loopback ports and threshold hardware-biometric mobile co-signing. |
| **G13** | `2026-12-15` – `2026-12-20` | **`psionic-code` Unified `SessionHost` + `/remote-control` `OA3E` v3** (`d827dfee9e`, `1ec6a28dcb`, `b3bba826db`) | `apps/psionic-code` (`127.0.0.1` `service.json` daemon + CLI TUI + `--serve`) | Loopback HTTP + 2-tier sequenced SSE (`/api/session/:id/log?after=<seq>`) + `/mcp`; `/remote-control` QR (`openagents://remote-control`) with **`X25519+ML-KEM-768` + `OA3E` v3 (`AES-256-GCM` + `zstd` + 64-seq replay window)** + `SingleWinnerApprovalBroker` + `<=30s` focus suppression | **Live canonical terminal-side foundation on `origin/main`**, solving race-safe local-vs-mobile approvals and post-quantum E2EE framing. |
| **G14** | `2026-12-22` | **Greenfield `Psionic Code Mobile` (`apps/psionic-mobile` `0.6.0`)** (`e2f4f7e46f`, `2d51c8f510`, `9991a7ad27`) | iOS `WKWebView` (`com.openagents.psioniccode` on TestFlight) + `#authority` `psionic-mobile-core.coax` | `psionic://app/` zero-port `@openagentsinc/ui` Darklit v2 bundle + `oa.psionic.mobile.v1` bridge (`4` starter RPCs verified E2E, `55/55` Coax mutants killed) | **Clean-room mobile shell live on TestFlight**, ready for multi-computer + multi-harness session sync in Waves M1–M3. |

---

## 3. Live `origin/main` Inventory (`9991a7ad27`): Existing Building Blocks & Disconnected Seams

Before designing new sync plumbing, static inspection of `origin/main` reveals that **~75% of the required server, daemon, crypto, and multi-harness parser primitives already exist in-repo**—but sit across **three currently disconnected islands**:

### 3.1 What Already Exists on `origin/main`

1. **Island 1 — `apps/psionic-code` + `packages/agent` (Local Terminal Daemon & `OA3E` v3 Remote Primitives):**
   - **Dual-Write Local Store (`~/.openagents/psionic-code/sessions/`):**
     - Append-only JSONL (`packages/agent/src/psionic-engine/transcript/transcriptJsonlCodec.ts`, 16 record types including `session_start`, `user_prompt`, `assistant_tool_calls`, `tool_call` with `PersistedToolDiffMetadataSchema`, `assistant_turn`, `compaction`, `rewind`, `todo_snapshot`, and subagent sidechains).
     - `0o600` WAL SQLite catalog (`packages/agent/src/psionic-engine/sqlite/{migrations,sessionCatalog}.ts`, schema v3): `sessions` metadata, FTS5 `session_messages_fts`, and multi-process lease table `session_claims` (`owner_pid`, `owner_host`, `owner_token`, `heartbeat_at_ms`).
   - **Unified `127.0.0.1` `SessionHost` Daemon (`packages/agent/src/server/{sessionHost,serverProcess,loopbackWebServe}.ts`):**
     - Discovered/auto-spawned via `0o600` `~/.openagents/psionic-code/service.json` (`psionic.daemon.v1`); shared by `psi` TUI, `psi acp` (`apps/psionic-code/src/modes/acp.ts`), `psi --serve`, and `DesktopPsionicServerAttachment`.
     - Exposes `GET|POST /api/session`, `POST /api/session/:id/{prompt,abort,respawn,rewind,config}`, `POST /api/session/:id/approval/:approvalID` (`409 ApprovalAlreadySettledError` on race loss), Tier-1 global SSE `GET /api/event`, and Tier-2 lossless cursor replay SSE `GET /api/session/:id/log?after=<seq>&follow=true`.
   - **Post-Quantum `RemoteControlBridge` (`apps/psionic-code/src/remote/{pairing,oa3eEnvelope,remoteControl,transport}.ts`):**
     - `X25519 + ML-KEM-768` → `HKDF-SHA256` (`"openagents.oa3e.v3.aes-256-gcm"`), `Oa3eSessionCipher` (`zstd` `>=512B`, 64-packet anti-replay window), `ResilientRemoteBridge` (1,000-event replay buffer, `sessionEpoch` split-brain fencing, `shouldSuppressRemoteAlert` `30,000 ms` local keystroke gate), and `SingleWinnerApprovalBroker`.
2. **Island 2 — `apps/web` + `desktop-host-bridge` + `apps/desktop` (Production Cloud & Paired-Desktop Plane):**
   - **17 Confect/Convex Tables (`apps/web/confect/tables/*.ts`):** `conversations` (`executionTarget: "cloud" | "desktop"`, `desktopHostId`, `environmentId`, `harness`, `triageState`, `encryptionTier: "e2ee_pq" | "pro_cloud_cmek" | "pro_tee"`, `ciphertextEnvelope`, `lastEventSeq`), `turns` (with `TurnCheckpointSnapshotSchema` git SHA/patch), `turnEvents`, `streamDeltas`, `syncOperations`, `desktopHosts`, `desktopGrants` (`"observe" | "consult_read" | "operate" | "terminal" | "infer"`), `desktopControlCommands`, `environments`, `agentRuntimes`, `devices`, and `deviceKeyBundles` (`0x0301` `X25519 + ML-KEM-1024 + HQC-256` in `packages/shared/src/e2ee-v3.ts`).
   - **Paired Workstation Bridge (`apps/web/src/standalone/desktop-host-bridge/*.ts`):**
     - Zero-polling Convex WS (`relay-convex.ts`) + HTTP fallback (`relay-http.ts`), `openagents://pair?code=...` (`DesktopPairingStore.ts`), multi-harness local turn runner (`provider-turn.ts` + `acp-runtimes.ts` auto-discovering `claude-code`, `codex-app-server`, `gemini-acp`, `antigravity-acp`, `opencode`, `cursor`, `devin`, `hermes`, `goose`, `kiro`), and **live `cloud <-> desktop` git patch/untracked handoff (`handoff.ts`, `workspace-handoff-v1`)**.
   - **Cloud Sandboxes & External Runtimes (`SandboxBridge.ts`, `ExternalSessionSync.ts`):**
     - `oa-sandbox:trixie-coax` containers running 5 native/ACP drivers, plus `ExternalSessionSync` syncing Devin v3, OpenClaw WS, Hermes SSE, and remote ACP sessions (`ext_<runtimeId>_<sessionId>`).
3. **Island 3 — Four Separate Multi-Harness Transcript Parsers (`packages/shared`, `packages/trace-seller`, `runtime/local/session-history`):**
   - `packages/shared/src/atif-conversation-import.ts` + `POST /api/v1/conversations/import*`: Auto-detects **14 transcript formats** (`claude_jsonl`, `codex_jsonl`, `cursor_jsonl`, `gemini_cli_json`, `antigravity_jsonl`, `hermes_jsonl`, `grok_jsonl`, `cline_json`, `chatgpt_json`, `atif_jsonl`, etc.) into `ATIF-v2.0` + Convex `turnEvents`.
   - `packages/trace-seller/src/scanner.ts`: Scans `~/.openagents/psionic-code/sessions/*.jsonl` (`tryConvertNativePsionicTranscript`) **plus 8 foreign harness directories** on disk, but is currently wired only to one-shot `psi earn scan`.
   - `runtime/local/session-history/{journal,redact-trajectory,atif-convert}.coax`: `#authority` `AJR1` CRC32C+SHA256 journal, fail-closed secret/path redactor (`redact-trajectory.coax`), and 5-harness Coax reader (`claude`, `codex`, `openagents`, `antigravity`, `opencode`).
   - `packages/shared/src/node/desktop-chat-history.ts`: Pull-only `__oa_chats__` RPC across 3 harnesses.

### 3.2 Exact Gaps Blocking Unified Multi-Computer Sync Today

1. **`PSIONIC_REMOTE_CONTROL_URL` Has No Server Endpoint & Single-Session Scope:** `apps/psionic-code/src/remote/transport.ts` speaks `OA3E` v3 frames to an external relay URL that is not yet mounted in `apps/web/src/server/routes/`, and `RemoteControlBridge` attaches to a single in-memory `ChatSession` rather than exposing `SessionHost`'s multi-session SQLite catalog (`GET /api/session` + `GET /api/session/:id/log`).
2. **Split Pairing & Missing `psionic-code` Driver in `desktop-host-bridge`:** `psionic-code` uses `openagents://remote-control` while `desktop-host-bridge` uses `openagents://pair`, and `ACP_KNOWN_LOCAL_BINARIES` (`apps/web/src/standalone/desktop-host-bridge/acp-runtimes.ts:29-46`) lists 11 external binaries while omitting `psionic-code` (`psi acp`) itself.
3. **Zero Continuous Background Cursor Sync (`1..N` Computers → Mobile):** Neither `~/.openagents/psionic-code/sessions/*.jsonl` nor local third-party harness directories (`~/.claude`, `~/.codex`, `~/.cursor`, `~/.gemini`, `~/.local/share/opencode`, Antigravity logs) are watched continuously per machine, and `tryConvertNativePsionicTranscript` (`trace-seller/src/scanner.ts:173`) is not yet registered as format `#15` in `packages/shared/src/atif-foreign-adapters.ts`.
4. **Loopback-Only `SessionHost` Without Authenticated Direct/Relay Tunnel:** `isStrictLoopbackUrl` (`packages/agent/src/protocol/loopback.ts:62-90`) rightly blocks raw unauthenticated LAN exposure, meaning remote/mobile clients need an authenticated `OA3E` v3 multiplexer in front of `SessionHost`.

---

## 4. Competitive & Teardown Audit (`docs/teardowns/`, `~/work/re` & External Industry)

### 4.1 Provenance of Audited Teardown Corpora
- **Pre-Nuke `openagents` Teardowns (`89` files at `dabc08102f^` & `0b401561a0^`):** Included 8 dedicated `t3code` desktop/mobile/projection teardowns (`2026-07-13`..`2026-07-27`), `openchamber` (`v1.16.0`), `paseo` (`0.2.0-beta.1`), `crabbox`, `codex-app-server`, `claude-code` (`cc/01`–`06` incl. `RemoteSessionManager` & `HybridTransport`), `cursor`, `opencode`, `zed`, `goose`, `pi-agent`, `superlogical`, `background-agents` (`Open-Inspect`), and `wanix`.
- **Extracted & Expanded `~/work/re` Corpus (`2576317`, `2026-12-21`):** Preserves those historical teardowns under `~/work/re/teardowns/` and adds **48 deep multi-chapter source/binary investigations** under `~/work/re/investigations/` (`t3code` through `0.1.16` `8cb9a589864`, `happy-happier-toad`, `pine` `v0.74.0`, `acp-daemon-multiplexers` [`plurnk`, `openclaw/acpx`, `hydra-acp`], `acp-handoff-clients` [`codo`, `coincide`, `same`], `conductor` `0.103.0`, `orca-orchestrator`, `devin-desktop` `3.16.11`, `codex` `0.179.0`, `chatgpt-desktop` `/codex-mobile`, `rivet-agentos`, `zeron`, `cursor` `3.32.25`), alongside `docs/books/claude-code/ch023`–`ch024` in `openagents`.

### 4.2 Side-by-Side Dissection of Key Reference Systems

| System & Inspected Version | Process & Sync Architecture | Multi-Harness Strategy | Mobile / Multi-Computer / Cloud Capabilities & Flaws |
| :--- | :--- | :--- | :--- |
| **T3 Code** (`pingdotgg/t3code` `0.1.16` @ `8cb9a589864`, `~/work/re/investigations/t3code/`) | Node + **Effect 4.2** `t3` server (`137` SQLite migrations). Clients speak **Effect RPC JSON over WS**. `EventSink` atomically commits ~24h replay events + authoritative SQLite projections + `CommandReceiptStore` + `EffectOutbox`. Ephemeral `CommandOutputHub` keeps noisy `stdout` out of SQLite. | **10 built-in drivers (~53k LOC):** `ClaudeAdapterV2` (`18k`L SDK), `CodexAdapterV2` (`11k`L `app-server` stdio), `ACP v1.35` (`17.5k`L: `agy`, `fx`, `kiro`, Registry), `Cursor` SDK `1.5.5`, `OpenCode` HTTP/SSE, `Pi` RPC, `Muse` MSP + `/mcp/up/<name>` credential proxy. | Multi-environment client registry + `/mcp` OAuth peer links (`PeerThreadRelay`) + `HandoffGit` git-bundle transfer + native `libghostty-vt` PTY island + hidden-ref Git checkpoints. **Flaws:** `T3 Connect` uses `cloudflared` (**not E2EE against Cloudflare**); **no cloud execution or offline-laptop inbox** (sleeping laptop = unreachable threads); `~53k` LOC bespoke adapter maintenance burden; wraps active child processes rather than passively syncing external terminal sessions started outside `t3`. |
| **Happy (`slopus/happy` `1.2.8`) & Happier (`happier-dev/happier` `0.2.28`)** (`~/work/re/investigations/happy-happier-toad/`) | Local Node CLI/daemon ↔ blind Socket.IO relay (`happy-server` / Rust `happy-server-rs`). **Zero-knowledge E2EE:** random 32B per-session `AES-256-GCM` DEKs wrapped in `89B` `X25519` `boxBundle`s; `expectedVersion` CAS state blobs; room `rpc-call` (`15s` grace + `2s` presence poll = `~4s` dead-host abort). `Happy` rebuilt `1.03M` LOC native Swift/Kotlin after an Expo OTA failure; `Happier` scaled Expo + Tauri `2.12` to `4.14M` LOC. | **4 `local ↔ remote` state machines:** (1) `Happy` `loop.ts` exclusive flip-flop (`SIGTERM`s local `claude` TTY on phone message → SDK `--resume` → `Ctrl+T` back w/ `setBlocking(true)`), (2) `Happier` `ClaudeUnifiedTerminal` PTY arbiter (`ownComposerDraftGuard` `C11` + ANSI dialog broker), (3) **`topology: 'shared'` co-attachment** (`Codex app-server` & `OpenCode`), (4) **20+ ACP** (`AcpBackend`) + `session.agentTransition`. | Best open-source proof of **zero-port, zero-VPN E2EE mobile steering** of terminal CLIs across machines (`Happier` shares `contentPrivateKey`; `Happy` forward-isolates per machine). **Flaws:** `Happy` pairing had unauthenticated QR polling races (fixed in `Happier` via `HPV3` HMAC + `claimSecretHash`); **`Happy` leaks plaintext chat titles on `/push-event`**, while **`Happier` sends plaintext previews/commands to Expo push by default**. |
| **Pine (`pmndre/pine` `v0.74.0`)** (`~/work/re/investigations/pine/09-*`) | Loopback-only `127.0.0.1` daemon. Desktop runs pure-JS **`ssh2` (`301` LOC, `ssh-ed25519` only, no shell/PTY)** over a **P2P WebRTC DataChannel**, signaled via a **0-storage Hibernating Cloudflare Durable Object (`/meet/`)** (`<=64` msgs, closes after ICE). | First-party Pi engine + local `llama.cpp` `SlotBook` + MCP. | Web UI runs in `<iframe sandbox="allow-scripts">` (`'null'` origin never sees IndexedDB WebCrypto Ed25519 key or token); QR `#pair=<sha256(hostKey)>.<code>` authenticates host *before* client sends pubkey; `_pine._tcp` port-9 mDNS; 14 Swift/Kotlin JSON conformance vectors; asymmetric owner-only TURN. **Flaw:** Pure live P2P—zero offline transcript browsing when host Mac sleeps. |
| **Meta Conductor (`0.103.0`)** (`~/work/re/investigations/conductor/06-*`) | Electron + Rust/Swift `conductor-native-server` (SQLite, `IOKit` `remote_control_keep_awake`) + **detached Bun `sidecar-v2`** (survives app updates via `supersededAt` outbox drain) ↔ **`Roundhouse` (`fly.dev`)** sync hub + **AL2023 `sb-*.vercel.run` Cloud Workspaces**. | Normalizes **6 harnesses** (`claude`, `codex`, `cursor`, `muse`, `opencode` ACP, `antigravity` ACP) into 1 canonical envelope + 40-tool `mcp__conductor__*`. | Full iOS Plan/Question/`collaborationMode` control (`iPhone Duo` split-pane); **decouples `session_assets_outbox`** from control heartbeats to prevent multi-MB reconnect stalls; **`routedRunLocalCommand`** lets Linux Cloud Workspaces run `xcodebuild` on the user's paired Mac! **Flaw:** `Roundhouse` is TLS-only (not E2EE). |
| **Claude Code Remote Control, Bridge & CCR (`2.1.88`–`2.1.352`)** (`docs/books/claude-code/ch023`–`ch024`) | 5 modes: `replBridge` v1, env-less `remoteBridgeCore` v2 (`SSETransport` `?from_sequence_num=` + `CCRClient` `worker_epoch` `409` fencing + single-flight 100ms HTTP POST batches + full-so-far `text_delta` snapshots), **32-child `claude remote-control` worktree daemon** (`mtime` `bridge-pointer.json` crash recovery), `--teleport` Cloud CCR (`upstreamproxy` `PR_SET_DUMPABLE=0`), and `cc://` Direct Connect WS. | Single-vendor (`QueryEngine` / `StructuredIO` NDJSON with `streamJsonStdoutGuard`). | Seamless inside first-party iOS app; **Race 4 `createResolveOnce()` `claim()`** atomically settles local Ink TTY vs. mobile approvals (`cancelRequest` dismisses loser). **Flaw:** Single-harness only; vendor cloud holds plaintext transcripts. |
| **OpenAI Codex (`0.179.0`) & ChatGPT `/codex-mobile`** (`~/work/re/investigations/{codex,chatgpt-desktop}/`) | Single self-updating Rust **`app-server-daemon`** (7 SQLite DBs + `zstd` JSONL rollouts) over UDS, **stateful-`zstd` `RemoteWebSocket`**, HTTP/3 **MASQUE `codex-portals`**, and `codex-cloud-client` gRPC (safe detach). | First-party `codex-core` + one-shot `.claude`/`.cursor` importer. | `/codex-mobile` requires MFA and mints **non-exportable macOS Secure Enclave / TPM 2.0 `ecdsa_p256_sha256` keys** for hardware-signed mobile task launches & approvals. **Flaw:** Single-harness execution. |
| **Devin Desktop (`3.16.11`) & CLI (`3000.17`)** (`~/work/re/investigations/devin-desktop/03-*`) | Cut over 100% to **ACP v2**: local Rust `chisel-server` (`V1`–`V21` SQLite), Cloud ACP WS Proxy (`1012` restart), and **detached remote SSH/WSL `windsurf agent acp-host`** (survives laptop sleep!). | `devin acp`, `devin-cloud`, `claude-agent-acp`, `codex-acp`, `OpenCode` under unified `devin-acp/<connector>@<host>/<id>` URI keys + `_cognition.ai/session/loadSpine` lightweight sidebar spine. | **4 Local↔Cloud bridges:** `/handoff` (repo + branch + history + dirty diff → Cloud VM), `/pickup` (Cloud PR → local), `vscode-remote://devin-cloud+<id>`, **Local Hands** (`_cognition.ai/local-tools/*` w/ approval), and VPC **Outposts**. |
| **Orca (`1.4.314`) vs. Orchestrator.inc (`0.16.1`)** (`~/work/re/investigations/orca-orchestrator/`) | **Orca:** TS/Bun + `orcad` + **`orca-mobile-e2ee/v2`** (`X25519`+`HKDF`+`GCM` on *both* LAN `:6768` and Cloud Relay + `delegated-phone-grants`). **AO:** Go `ao` daemon (SQLite trigger `change_log(seq)` CDC) + `cloudflared` + `lidawake`. | `AcpSharedServer` (38 dialects) + `OSC 7501` (`Orca`); detached `ao-chat-host` (`15m` stall watchdog) + SGR `composer.go` draft guard + **provider-first approval commit** (`AO`). | Proves **why `cloudflared` SSE fails on mobile**: Cloudflare's 128 KB HTTP response chunk buffering stalled AO's `/api/v1/events` SSE for `>60s`, forcing WS `/mux` (`11 ms`); also highlights iOS ATS blocking cleartext Tailscale `100.64/10` HTTP. |
| **ACP Multiplexers (`Plurnk`, `acpx`, `Hydra ACP`, `Rivet AgentOS`) & Handoff (`SAME`, `Coincide`, `Codo`)** (`~/work/re/investigations/acp-*`, `rivet-agentos/`) | `Plurnk` (`:1066` `sd_listen_fds` + `?passive=1`), `acpx` (`0o700` UDS per-session `__queue-owner`), `Hydra` (`:55514` TLS WS + `hydra://` peer federation), `Rivet` (Rust Axum `/v1/acp/{id}` Streamable HTTP + V8 CoW actors). | 7–31 ACP profiles; **SAME** (`same-core/src/context.rs`) uses **zero-LLM deterministic `<conversation_handoff>`** + per-provider `last_synced_message_id` delta cursors + pre-computed `fallback_handoff_prompt` when `session/load` fails + `allow_once`-only auto-approvals. | Established the **Universal Multi-Client Callback Law**: **never fan out `fs/*` or `terminal/*` to UI clients**; fan out `request_permission` / `elicitation` under `first-responder-wins` (`-32601` abstention, `$/cancel_request` peer dismissal, `dropped=true` disconnect parking) + `Hydra` `coalesceReplay()` to prevent $O(N^2)$ reconnect floods. |
| **Cloud & Terminal Specialists (`Omnara`, `Cursor`, `Zo`, `Amp Orbs`, `Open-Inspect`, `Paseo`, `OpenChamber`, `cmux`, `Echo/Mosh`)** | `Omnara` (Postgres log + `omnarad` outbound WS + automatic laptop-sleep → cloud-sandbox failover); `Open-Inspect` (1 CF DO SQLite per session + Modal); `Zo` (enrolled Macs + Modal + non-transitive Cedar grants); `Amp Orbs` (`Obelisk` + `amp net exit-node` Mac SOCKS5); `cmux` (`libghostty` + `/tmp/cmux.sock` + Tailscale *Cmux Remote*); `Echo` (iOS Mosh UDP `SSP` + `libghostty`). | Multi-CLI wrappers (`Omnara`, `cmux`, `Paseo`) or OpenCode (`OpenChamber`, `Open-Inspect`). | `Omnara` nails automatic sleep failover; `Paseo` nails dual live-stream + epoch-fenced paged authority & ACK-gated cancel; `OpenChamber` warns against in-process Electron servers (quit kills background goals); `cmux` & `Echo` prove raw PTYs remain valuable **only as a secondary escape hatch**, not the primary mobile chat UI. |

### 4.3 Ten Distilled Cross-Industry Laws for Computer-to-Mobile Sync

1. **`topology: 'shared'` Daemon Co-Attachment Beats Both Flip-Flop Restarts and PTY Scraping:** (`Happier`, `Codex app-server`, `Hydra`, `OpenCode`, `Psionic SessionHost`). Killing a local CLI on phone input (`Happy` `loop.ts`) jarring-resets the terminal; scraping ANSI TUI dialogs (`ClaudeUnifiedTerminal`) takes ~6.5k LOC of fragile regexes. Every native Psionic turn should run in `SessionHost` with both local TUI and mobile co-attached concurrently.
2. **Passive Disk Harnesses Need Dual-Mode "Tail-While-External, Resume-on-Steer" Adapters:** Users inevitably launch `claude`, `codex`, `cursor`, or `gemini` directly in a terminal outside our daemon. Pure wrapper servers (`T3 Code`, `Paseo`, `OpenChamber`) **are completely blind to sessions they didn't spawn**. Combining lightweight JSONL/SQLite file-cursor tailing (for live read-only visibility of *all* sessions on a computer) with on-demand `--resume` / `session/load` / deterministic `<conversation_handoff>` (`SAME`) when the user replies from mobile solves both halves!
3. **Never Fan Out `fs/*` or `terminal/*` to Mobile/Web Clients; Fan Out Approvals Under `First-Responder-Wins`:** (`Hydra`, `Plurnk`, `Claude Race 4`, `Psionic SingleWinnerApprovalBroker`). Host tools execute strictly on the owning computer/sandbox; approvals race all attached surfaces, treat offline/non-form surfaces as abstentions, dismiss losing modals immediately, and stay parked if all clients disconnect mid-turn.
4. **Separate Live In-Memory Callbacks from Durable Async Questions:** (`T3 Code` `02-orchestration.md`). An in-flight stdio permission callback dies if the child process exits and must be retired cleanly on daemon recovery; durable turn-boundary questions persist as transcript items answered by a normal follow-up message.
5. **Coalesce Reconnect Streams & Decouple Multi-MB Tool Outputs from Control Channels:** (`Hydra` `coalesceReplay()`, `T3` `CommandOutputHub`, `Conductor` `session_assets_outbox`, `Devin` `loadSpine`). Never sync raw 5 MB bash `stdout` chunks or inline base64 screenshots in the primary mobile inbox/event stream—sync lightweight `SessionSpine` summaries + final bounded previews, and stream full tool output/blobs lazily on tap.
6. **Zero-Leak Push Notifications Require `suppressIfComputerFocused` + Encrypted `mutable-content: 1` Payloads:** (`Happy` vs. `Happier` security audit `HHT-07`). Suppress mobile pushes when any desktop/TUI surface had input within `<= 30s` (`shouldSuppressRemoteAlert`), and encrypt push previews under the session/account `OA3E` DEK so APNs `NSE` decrypts locally on-device without leaking titles or shell commands to Cloud or Apple/Google push relays.
7. **Distinguish Five Connection States on Mobile:** (`T3` `supervisor.ts`, `Paseo`, `Zeron` `REM-05`). Never collapse state to one "Connected" dot—track **(1) Cloud/Relay reachable, (2) Target Computer online/sleeping, (3) Inbox/Thread cursor caught up (`empty | cached | syncing | live`), (4) Outbox command accepted by host (idempotent `clientMessageId`), and (5) Active model turn status**.
8. **Enforce Explicit Scoped Host Grants Over Account-Wide Ambient Authority:** (`Zeron` `agents-and-remote.md`, `Zo` Cedar, `OpenAgents` `DesktopRight`). Signing into the same cloud account makes *encrypted transcripts readable* (when sync is enabled), while **mutating files, steering turns, spawning processes, or opening a remote PTY** on Computer $X$ checks an explicit revocable per-computer grant (`observe | steer | spawn | terminal`).
9. **Beware Edge-Proxy SSE Buffering & iOS ATS Local-IP Rules:** (`Orchestrator.inc`, `Pine`). Prefer WebSockets (with app-level heartbeats and frame splitting) or chunk-flushed Connect/HTTP2 over `cloudflared`-proxied SSE, and never rely on cleartext HTTP to `100.64.x.x` / `.local` inside iOS `WKWebView` without ATS/scheme mediation (`MobileBridgeHost` native transport or TLS/`OA3E`).
10. **Provide Explicit Sleep Prevention + Cloud Handoff Escape Hatches:** (`Conductor` `remote_control_keep_awake`, `Devin` `/handoff`, `Omnara`, `OpenAgents` `workspace-handoff-v1`). Let users toggle `psi daemon --keep-awake` (`IOPMAssertion` on macOS) when stepping away, **and** allow 1-tap **"Continue in Cloud Sandbox"** (`workspace-handoff-v1` cached git base + patch) when a laptop is already asleep in a backpack!

---

## 5. Options Matrix for Multi-Computer & Multi-Harness Chat Sync to `Psionic Code Mobile`

### 5.1 What We Need Next
1. **Multi-Computer (`1..N` Macs, Linux workstations, Pylons, and Cloud Sandboxes):** A developer with a MacBook Pro, a Linux/CUDA workstation, and OpenAgents Cloud Sandboxes opens `Psionic Code Mobile` and sees **one unified, fast, triaged inbox** (`Needs input | Working | Ready for review | Recent`), tagged by computer/environment and repo/branch—**even when the MacBook lid is closed**.
2. **Multi-Harness (`Psionic Code` + Other Harnesses):** Syncs both native **Psionic Code** sessions (`~/.openagents/psionic-code/sessions/`) **and** external harnesses running on those computers (**Claude Code**, **Codex**, **Antigravity**, **Cursor**, **Gemini CLI**, **OpenCode**, **Hermes**), with redaction (`redact-trajectory.coax`) and user-configurable scope (all workspaces vs. allowlisted repos).
3. **Read + Steer + Spawn + Handoff:** Browse full history/diffs offline; answer live `SingleWinner` approvals and steer active turns when the computer is online; spawn new `psionic-code` or ACP harness sessions in a chosen `(computer, repo/worktree)`; or fork a sleeping computer's thread into an OpenAgents Cloud Sandbox.

### 5.2 Architectural Comparison of the Five Sync Options (`Options A–E`)

| Criterion | **Option A: Direct Mesh / P2P Only** *(LAN mDNS + Tailscale / WebRTC-SSH, a la Tricoder / Pine)* | **Option B: Plaintext Cloud DB Mirror + Relay** *(Central Convex/Postgres, a la Commander '25 / Conductor)* | **Option C (Recommended): Zero-Knowledge `OA3E` Cloud Event Mailbox + Opportunistic Direct Fast-Path** | **Option D: Cloud-Sandbox-Only Execution + Reverse Local Bridge** *(a la Cursor BG / Open-Inspect)* | **Option E: Nostr Relay / CRDT Mesh** *(`NIP-HOST` `kind:3188` / `NIP-OBLIVIOUS` / `Loro`)* |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Read Chats on Phone When Laptop Is Asleep?** | **No** (host unreachable = empty/stale cache unless phone happened to connect before lid closed). | **Yes** (instant cloud query across all $N$ computers). | **Yes** (daemon syncs `OA3E`-encrypted event envelopes before sleep; phone decrypts from Confect anytime). | **Only cloud threads** (ignores local terminal/IDE chats unless manually `/handoff`'d). | **Partial** (hit Nostr event-size caps & relay retention pruning in G9 `2e00771969`). |
| **Zero-VPN / Cellular Onboarding** | Tailscale requires VPN app; WebRTC (`Pine`) fails behind symmetric enterprise UDP firewalls without TURN. | **1-tap** (WorkOS login + `psi sync enable` / QR). | **1-tap** (WorkOS login or QR; outbound HTTPS/WSS works on 100% of networks; zero VPN required). | **1-tap** for cloud; high friction for local repo secrets/builds. | Accountless, but public relays throttle high-rate token streaming. |
| **$N$-Computer Battery & Socket Scaling on iOS** | Poor ($N$ separate WebRTC/Tailscale sockets wake radio and stall on iOS resume). | **O(1)** single multiplexed Convex/SSE subscription. | **O(1)** single multiplexed cloud inbox stream + **optional 1-to-1 direct LAN/Tailscale upgrade** for the single actively viewed live session. | **O(1)** cloud stream. | $K$ relay WebSockets + client-side fan-in. |
| **Zero-Knowledge Privacy (Code, Diffs, Prompts)** | **Strong** (end-to-end SSH/WireGuard; zero cloud storage). | **Weak** (plaintext transcripts/diffs stored in cloud DB). | **Strong (`OA3E` v3 / `0x0301` PQ-E2EE):** Cloud stores only `(accountId, hostId, sessionId, seq, updatedAt, triageBucket)` routing metadata + opaque `ciphertextEnvelope`s; `redact-trajectory.coax` strips secrets pre-seal. | Cloud VM sees plaintext code & secrets by necessity. | Strong (`NIP-44` / `NIP-OBLIVIOUS`), weak metadata/size ergonomics. |
| **Multi-Harness Local Sync (Psionic + Claude/Codex/Cursor/etc.)** | Requires phone to pull from each awake host individually. | Easy via per-host watcher pushing normalized `ATIF` / `turnEvents`. | **First-class:** Per-computer `psionic-code` daemon tails SQLite/JSONL across Psionic + 8 foreign roots, normalizes, seals with `OA3E`, and pushes delta batches. | **None** for local harnesses already running on user's laptops. | Awkward chunking for large multi-harness diffs/tool outputs. |
| **Live Bi-Directional Steering & `SingleWinner` Approvals** | Fast when awake on LAN/Tailnet; dead across NAT without relay. | Supported (`desktop-host-bridge` `relay-convex.ts` today). | **Sub-50ms LAN / ~80ms Relay:** Live RPC/approvals route via `OA3E` Relay (or direct LAN/Tailscale socket when reachable) straight into `SessionHost` + `SingleWinnerApprovalBroker`. | Native for cloud sandboxes. | High latency for interactive streaming & approval races. |
| **Code Reuse from Live `origin/main`** | ~35% (would build new WebRTC/Tailscale discovery from scratch). | ~80% (already in Confect + `desktop-host-bridge`, but sacrifices E2EE default). | **~85% reuse!** Unifies Confect `conversations`/`turnEvents` (`ciphertextEnvelope` already in schema!) + `desktop-host-bridge` + `psionic-code` `SessionHost` + `Oa3eSessionCipher` + `trace-seller/scanner.ts` + `redact-trajectory.coax`. | ~70% (`SandboxBridge` exists, misses local computer sync goal). | ~25% (legacy `AppRelaySocket` was retired in `52965b90f1`). |

---

## 6. Recommended Target Architecture (Unified Option C + Tiered Multi-Harness Sync)

### 6.1 End-to-End Multi-Computer Sync & Control Topology

Rather than maintaining two competing local bridges (`psionic-code /remote-control` vs. `desktop-host-bridge`) or forcing users onto a VPN, we unify around **one per-computer `Psionic Host Sync & Control Agent`** built directly into `apps/psionic-code`'s background daemon (`psi daemon` / embedded by `apps/desktop`):

```mermaid
flowchart TB
  subgraph CompA["Computer 1: MacBook Pro (psi daemon / OpenAgents Desktop)"]
    SH_A["Psionic SessionHost (127.0.0.1) — Live Psionic Code TUI + ACP Sessions"]
    FW_A["Multi-Harness Cursor Watcher — psionic-code, claude, codex, cursor, gemini, opencode, agy"]
    RED_A["#authority redact-trajectory.coax + OA3E v3 Sealer (X25519 + ML-KEM-768 -> AES-256-GCM + zstd)"]
    SH_A <--> FW_A
    FW_A --> RED_A
  end

  subgraph CompB["Computer 2: Linux / CUDA Workstation (psi daemon)"]
    SH_B["Psionic SessionHost + ACP Runner Pool"]
    FW_B["Multi-Harness Cursor Watcher + OA3E v3 Sealer"]
    SH_B <--> FW_B
  end

  subgraph CloudEnv["Computer 3: OpenAgents Cloud Sandbox (oa-sandbox:trixie-coax)"]
    SB["SandboxBridge (Psionic / Codex / Gemini / ACP) + workspace-handoff-v1 Git Patch Receiver"]
  end

  subgraph SyncPlane["OpenAgents Sync & Blind Relay Plane (apps/web + Confect)"]
    IDX["Confect Sync Log (conversations, turns, turnEvents) — Opaque OA3E Ciphertext + Seq Cursors"]
    CMD["Encrypted Command & Approval Inbox (clientMessageId Idempotency + sessionEpoch Fence)"]
    PUSH["Zero-Leak Push Wake (?suppressIfComputerFocused=1) — DEK-Encrypted mutable-content:1 -> iOS NSE"]
  end

  subgraph Phone["Psionic Code Mobile (apps/psionic-mobile 0.6.x)"]
    UI_M["@openagentsinc/ui Unified Multi-Computer Inbox (Filter: All | Needs Input | Computer | Harness)"]
    CORE_M["libpsionic_mobile_core (Coax C11 #authority) — OA3E Decrypt + Seq/Replay Fence + Keychain DEKs"]
    UI_M <--> CORE_M
  end

  RED_A -->|"Batch Upsert (machineId, sessionId, seq)"| IDX
  FW_B -->|"Batch Upsert (machineId, sessionId, seq)"| IDX
  SB --> IDX
  IDX -->|"O(1) Multiplexed Delta Stream"| CORE_M
  CORE_M -->|"Prompt / Steer / Approve / Spawn / Handoff"| CMD
  CMD -->|"Outbound WS Wake"| SH_A
  CMD -->|"Outbound WS Wake"| SH_B
  CMD --> SB
  IDX -.-> PUSH
  PUSH -.->|"Decrypted in <4 MB C11 NSE"| Phone
  Phone <-->|"Optional Direct LAN mDNS / Tailscale Fast-Path (OA3E v3)"| SH_A
```

### 6.2 The Three-Tier Multi-Harness Ingestion & Control Model

A critical insight from comparing `T3 Code` (wrapper-only), `Happy` (CLI launcher), and our own `G4` Swift scanner (read-only `~/.claude` trap) is that **harnesses on a developer's machine exist in three distinct attachment states**, and the mobile UI must surface each state honestly:

| Tier | Harnesses & Sources | Read Path (Computer → Mobile) | Write / Control Path (Mobile → Computer) | Mobile Capability Badge |
| :--- | :--- | :--- | :--- | :--- |
| **Tier 1: Live Co-Attached Daemons (`topology: 'shared'`)** | • **Psionic Code** (`SessionHost` `~/.openagents/psionic-code/sessions` + live `/api/event`)<br>• **Codex `app-server`** (when attached)<br>• **OpenCode `serve`**<br>• Daemons spawned via `psi` / `apps/desktop` | Sub-second live token deltas, structured tool calls, unified diffs, subagent trees, and live `approval.requested` gates via `SessionHost` SSE → `OA3E` stream. | **Full live control:** prompt, mid-turn `_session/steering`, `abort`, `SingleWinnerApprovalBroker` (`allow` / `allow_once` / `deny`), and `/rewind` with zero process restart. | **`Live · Steerable`** |
| **Tier 2: Passive On-Disk Harnesses (`Tail + Resume-on-Reply`)** | External sessions started in separate terminal tabs/IDEs:<br>• `~/.claude/projects/**/*.jsonl`<br>• `~/.codex/sessions/**/*.jsonl`<br>• `~/.cursor/projects` / `acp-sessions`<br>• `~/.gemini/tmp`<br>• Antigravity brain `transcript.jsonl`<br>• `~/.hermes/sessions` | Per-machine `FSEvents`/`inotify` + SQLite `(filePath, inode, byteOffset, lastSeq)` tailer converts new lines incrementally through unified `atif-foreign-adapters` (`+ native psionic` #15) → `redact-trajectory.coax` → `OA3E` `turnEvents`. | • **While external PID is actively mid-turn in another TTY:** Read-only live tail (never corrupt foreign TTY stdin).<br>• **When idle, user taps *"Continue from Phone"*:** Daemon resumes the native session via `psi acp` / `codex app-server thread/resume` / `claude --resume` / `agy acp session/load` (promoting it to **Tier 1**!), or falls back to deterministic `<conversation_handoff>` (`SAME` pattern) into a fresh **Psionic Code** worktree session! | **`Synced · Tap to Resume`** *(or `External TTY Running`)* |
| **Tier 3: Cloud Sandboxes & Sleeping-Host Handoff** | • OpenAgents Cloud (`oa-sandbox:trixie-coax` running `psionic-code`, `codex`, `gemini-acp`, `antigravity-acp`)<br>• Remote connectors (`Devin`, `OpenClaw`, `Hermes`) | Native `SessionEventStore` stream (`conversations` / `turnEvents` / `streamDeltas`). | **24/7 always-on control.** Furthermore, because Tier 1/2 daemons continuously sync the latest `(gitRepoUrl, gitBranch, baseSha, uncommittedPatch)` checkpoint (`TurnCheckpointSnapshotSchema`) before a laptop sleeps, tapping **"Continue in Cloud"** on *any* sleeping computer's thread boots a cloud sandbox hydrated with that exact branch, patch, and conversation history! | **`Cloud · Always On`** *(or `Host Sleeping · Fork to Cloud`)* |

### 6.3 Seven Concrete Engineering Steps to Execute Next

1. **Unify Transcript Normalization (`packages/shared/src/atif-foreign-adapters.ts`):** Promote `tryConvertNativePsionicTranscript` (`packages/trace-seller/src/scanner.ts:173`) into `@openagentsinc/shared` as canonical adapter `#15` alongside Claude, Codex, Cursor, Gemini CLI, Antigravity, OpenCode, and Hermes—giving one zero-duplication incremental `(byteOffset → CanonicalTurnEvent[])` parser library shared by CLI, Desktop, and Cloud.
2. **Add `psionic-code` (`psi acp`) to `desktop-host-bridge` & Unify Host Identity:** Register `psionic-code` first in `ACP_KNOWN_LOCAL_BINARIES` (`apps/web/src/standalone/desktop-host-bridge/acp-runtimes.ts`) and share one `~/.openagents/host-identity.json` (`hostId`, `hostName`, `X25519+ML-KEM-768` device keypair) between `apps/psionic-code` and `apps/desktop` so one computer never appears twice in the mobile computer picker.
3. **Build the Incremental Multi-Harness Sync Worker inside `psionic-code` Daemon (`src/sync/`):** Maintain a tiny `0o600` cursor table (`sync_cursors(source_kind, file_path, inode, byte_offset, last_seq, remote_conv_id, git_head, dirty_patch_hash)`), run `redact-trajectory.coax` / `redactFleetSecrets`, seal payloads with `OA3E` v3 (`ciphertextEnvelope` in Confect `conversations` / `turnEvents`), and batch-upsert (`100 ms` coalesced single-flight POSTs, `Claude Bridge v2` / `Hydra coalesceReplay` style) while keeping >64 KB tool outputs as lazy spill blobs.
4. **Mount the `OA3E` WebSocket/HTTP Relay & Command Inbox on `apps/web`:** Wire `PSIONIC_REMOTE_CONTROL_URL` (`apps/psionic-code/src/remote/transport.ts`) to a real `/api/v1/mobile-sync/*` endpoint backed by `DesktopHostHub` / `SessionHub`, multiplexing `SessionHost` across all sessions on that computer (not just one `ChatSession`) with `sessionEpoch` + `clientMessageId` idempotency and `SingleWinnerApprovalBroker`.
5. **Ship Wave M1–M2 UI in `apps/psionic-mobile` (`0.6.x`):** Replace the `0.6.0` Hello World card in `apps/psionic-mobile/src/App.ts` with `@openagentsinc/ui`'s Darklit v2 **Unified Triage Inbox** (filterable by `All Computers | MacBook | Linux Box | Cloud` and harness badge `Psionic | Claude | Codex | Cursor | Agy`), **Sequenced Virtualized Transcript + Unified Diff Viewer**, **1-Tap `SingleWinner` Approval Sheet**, and **QR / Account Pairing**.
6. **Wire Zero-Leak `mutable-content: 1` Push Wakes:** Respect `shouldSuppressRemoteAlert` (`<= 30s` local keyboard/mouse activity on the owning computer suppresses phone push) and encrypt push previews under the account/session `OA3E` DEK for local decryption inside `apps/psionic-mobile/ios/NotificationExtension/` (`libpsionic_mobile_core.a`).
7. **Add Opportunistic Direct LAN/Tailscale Upgrade & `psi daemon --keep-awake`:** Keep the cloud `OA3E` sync log as the universal baseline that always works on cellular and when laptops sleep, while allowing `apps/psionic-mobile` to upgrade active live streaming directly over `_psionic._tcp` LAN / Tailscale (`OA3E` v3 over WebSocket) when on the same network, plus an opt-in macOS `IOPMAssertion` (`--keep-awake`) flag on `psi daemon`.

---

## 7. Primary Source & Git Reference Index

- **OpenAgents Live Codebase (`origin/main` @ `9991a7ad27`):**
  - Mobile shell & `#authority` core: `apps/psionic-mobile/`, `runtime/local/mobile/psionic-mobile-core.coax`, `packages/shared/src/mobile-bridge.ts`, [psionic-code-mobile-spec.md](psionic-code-mobile-spec.md)
  - Psionic daemon & `OA3E` remote control: `packages/agent/src/server/sessionHost.ts`, `apps/psionic-code/src/remote/{pairing,oa3eEnvelope,remoteControl,transport,runner}.ts`
  - Desktop host bridge & cloud/local git handoff: `apps/web/src/standalone/desktop-host-bridge/{relay-convex,relay-http,provider-turn,acp-runtimes,handoff}.ts`, `apps/desktop/src/main/{localSyncPromoter,localCloudHandoff,offlineOutbox}.ts`
  - Cloud sandboxes, Confect sync & 14+ harness importers: `apps/web/confect/tables/{conversations,turns,turnEvents,desktopHosts}.ts`, `apps/web/src/server/{SandboxBridge,SessionHub,SessionEventStore}.ts`, `apps/web/src/server/runtimes/ExternalSessionSync.ts`, `packages/shared/src/atif-conversation-import.ts`, `packages/trace-seller/src/scanner.ts`, `runtime/local/session-history/{journal,redact-trajectory,atif-convert}.coax`
  - Claude Code wire/bridge chapters: [ch023](../books/claude-code/ch023-machine-readable-modes-headless-sdk-and-control-protocols.md), [ch024](../books/claude-code/ch024-across-the-wire-remote-sessions-bridge-and-direct-connect.md)
- **Reverse-Engineering Corpus (`~/work/re` @ `2576317`):**
  - `~/work/re/investigations/t3code/{README,01-apps-and-connections,02-orchestration,10-dec-2026-head-delta-and-psionic-code-adaptations}.md`
  - `~/work/re/investigations/happy-happier-toad/{README,01..06}.md`
  - `~/work/re/investigations/pine/09-remote-access-webrtc-pairing-web-and-mobile.md`
  - `~/work/re/investigations/conductor/{README,04,06-cloud-workspaces-roundhouse-and-ios-bridge}.md`
  - `~/work/re/investigations/devin-desktop/{README,02,03-local-cloud-handoff-and-multi-session-orchestration}.md`
  - `~/work/re/investigations/acp-daemon-multiplexers/{README,01..06}.md` (`Plurnk`, `openclaw/acpx`, `smagnuso/hydra-acp`)
  - `~/work/re/investigations/acp-handoff-clients/{README,01..06}.md` (`Codo`, `Coincide`, `SAME`)
  - `~/work/re/investigations/{orca-orchestrator,codex,chatgpt-desktop,rivet-agentos,zeron,opencode,cursor,zed}/`
  - `~/work/re/teardowns/{2026-07-12-openchamber-product-teardown,2026-07-17-paseo-teardown,2026-07-29-superlogical-teardown,2026-08-24-background-agents-open-inspect-teardown}.md`
