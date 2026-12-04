# Conductor 0.103.0 (Meta): Architecture, Multi-Agent Sidecar & Antigravity ACP Audit

Audited **2026-12-03** via read-only static inspection of the installed macOS application bundle:

- **Application bundle:** `/Applications/Conductor.app` (`com.conductor.app`, version **`0.103.0`**, copyright `Conductor from Meta © 2026 Meta`, signed `2026-12-03 13:53:36` by `Developer ID Application: Charlie Holtz (27XN666UJ7)`, `584 MB` on disk, `arm64`-only)
- **Electron host (`45.3.1`):** `Contents/Resources/app.asar` (`85.68 MB`, `3,518` files, SHA-256 `07e4a591948817fadfcfe476955120073613e9aab367212ec77675da279e0f79`), shipping `105` first-party main/shared TypeScript modules in `src-electron/` (`main.cjs`, `preload.cjs`, `preview-guest-preload.cjs`, `update-download.cjs`) plus `2,549` Vite frontend assets (`frontend/assets/`)
- **Native control-plane server:** `Contents/Resources/conductor-native-server` (`30.65 MB` Mach-O `arm64` Rust + Swift binary linking `Speech.framework`, `AVFAudio`, `Security.framework`, `SystemConfiguration`, and SQLx SQLite migrations)
- **Detached multi-agent sidecar (`sidecar-v2`):** `Contents/Resources/bin/.internal/conductor-runtime` (`166.14 MB` Mach-O `arm64` Bun standalone executable, runner build `0ee512622c041127`, embedding `16.97 MB` / `410,477` lines of JS across `conductor-runtime`, `databaseWorker`, `nodeSqliteWorker`, and `sqliteVersionWorker` alongside pinned `libsqlite3.dylib` `3.46.0`)
- **Pinned harness & CLI toolchain:** Claude Agent SDK (`claude` `2.1.332`), Codex (`0.172.0` + `codex-code-mode-host`), Cursor SDK (`1.5.3`), Meta Muse Code (`1.4.23-R8977.1`), OpenCode ACP (`2.4.3`), Google Antigravity CLI (`1.5.22-5241614164164608`), `gh` (`40 MB`), `watchexec` (`6.98 MB`), `dust` (`2.38 MB`), git helper scripts (`checkpointer.sh`, `git-busy-check.sh`, `spotlighter.sh`), `conductor-skill`, and 4 HTML artifact template packs

---

## Main Findings

1. **Conductor `0.103.0` is a three-tier desktop system—Electron `45.3.1` UI shell + Rust/Swift `conductor-native-server` + detached Bun `sidecar-v2`—carrying visible Tauri-to-Electron migration seams.**
   Rather than running SQLite, Git, or agent SDKs inside the Electron main process, Electron main (`105` TypeScript files) acts strictly as a window/frame/updater/preview host. It preserves Tauri-compatible `invoke`, `ChannelRegistry`, `ResourceTable`, custom schemes (`app://`, `asset://`, `artifact://`), and `tauri-plugin-updater` GNU-tar + minisign archive semantics (`updater/appArchive.ts`) so Tauri and Electron releases can cross-update each other seamlessly. All durable local state, GitHub polling, on-device macOS 26 dictation (`Speech.framework`), and Roundhouse cloud/mobile sync live in `conductor-native-server`, while all agent harnesses execute in a detached Bun process (`conductor-runtime sidecar`).

2. **Updating or restarting Conductor no longer stops local agents because `sidecar-v2` runs detached with `QuitScope`, `supersededAt` drain handoff, and persistent event outboxes.**
   On shutdown, Electron posts `POST /v1/shutdown` with `{ scope: "quit" | "restart" }` (`nativeServer.ts`). On `"restart"` (including app updates), `conductor-native-server` leaves `conductor-runtime sidecar` running (`detachedRunner` over `frontend.sock` + `runner.sock`). If the newly launched app ships a newer `conductor-runtime`, it spawns a fresh sidecar and marks the old runner `supersededAt`: the superseded runner closes its frontend listeners (`stopFrontendServices()`) while finishing active turns, writing session events to `~/.conductor/sidecar-v2-control-plane-session-event-outbox` and deduplicating messages in `~/.conductor/sidecar-v2-handled-messages` until `isSupersededAndDrained()` holds. The new runner adopts and replays those outboxes via `mergeAdoptedOutboxes()`.

3. **Google Antigravity (`agy` `1.5.22`) is integrated via a battle-hardened `AcpAgentRunner` with 8 production-critical ACP adaptations.**
   - **Tarball layout & immutable prefix:** Google's `cli_mac_arm64.tar.gz` (`1.5.22-5241614164164608`) extracts an executable named **`antigravity`** (whereas user `$PATH` installs are named **`agy`**). Conductor locks managed installs with `chmod -R a-w` + `AGY_CLI_DISABLE_AUTO_UPDATE=true` and verifies `--version === "1.5.22"` on every resolve.
   - **Sanctioned subscription quota probing (`agy usage --json`):** Polls `<agy> usage --json` (5-minute TTL, Google OAuth mode only) to read `5h` (`300m`) and `weekly` (`10080m`) quota buckets per model family (`gemini` vs `claude`), plus `_meta.antigravity.tier` (`https://*.google.com` / `*.google` allowlisted).
   - **Soft quota-stop detection + auto-resume:** Detects `⚠️ Individual quota reached` / `⚠️ You have exhausted your quota|capacity on this model ... resets in 2h 14m` even when `agy` returns normal `stopReason: "end_turn"`, holds queued messages, and optionally fires an automatic continuation prompt at `resetsAt` (`auto_resume_after_usage_limit`).
   - **`capabilityOverrides: { httpMcp: true }`:** Overrides `agy acp`'s omitted `mcpCapabilities.http` advertisement so Conductor's local HTTP MCP host and user HTTP MCP servers attach cleanly under `--process-per-session`.
   - **Lazy `-32000` API-key auth & ambient `GEMINI_API_KEY` stripping:** Strips ambient `GEMINI_API_KEY` unless custom API-key mode is selected, and calls `authenticate({ methodId: "gemini-api-key" })` lazily only when `session/{resume,load,new}` throws JSON-RPC `-32000`.
   - **Output/tool normalization & resilient framing:** Strips `Created At / Completed At` and `Command exited with code 0` prefixes from `agy` tool results, maps `invoke_subagent` (`{ Prompt, Role, TypeName }`) to Claude-shaped `Task` (`{ prompt, description, subagent_type }`), filters non-JSON stdout lines and unknown `sessionUpdate` kinds, tracks `promptsInFlight` across mid-turn steers, and supports post-turn background wakeups (`continuesAfterTurn: true` + quiet timer).

4. **Centralized MCP management fans out across all 6 harnesses and pairs with a 40+ tool built-in `conductor` control-plane MCP server.**
   Users configure local MCP servers once (`mcp_servers` + per-repo `mcp_server_repository_exclusions`, with Conductor handling OAuth PKCE and preventing account-mismatch cross-talk) and Conductor injects them into `claude`, `codex`, `cursor`, `muse`, `opencode`, and `antigravity` while skipping name collisions with a harness's own config (`m9e`). Simultaneously, Conductor injects its own `mcp__conductor__*` server exposing workspace/session orchestration (`CreateWorkspace`, `CreateSession`, `WaitForSessions`, `SendSessionMessage`), diff review (`GetWorkspaceDiff`, `GetDiffComments`, `DiffComment`), terminal inspection (`GetTerminalOutput`), sandboxed HTML artifacts (`PublishArtifact`), guest browser automation, and `RunLocalCommand` (cloud-to-paired-Mac execution).

5. **Git checkpointing, Spotlight live-tree sync, and out-of-process `artifact://` frames prioritize zero-corruption isolation.**
   - `checkpointer.sh` snapshots worktrees into private `refs/conductor-checkpoints/<id>` commits using PID-scoped temporary git index directories (`.git/conductor-checkpoint-tmp`) without touching `HEAD` or user stashes, refusing cleanly with exit codes `101` (rebase), `102` (unmerged index), or `103` (missing root commit).
   - `artifactFrames.ts` loads HTML artifacts via a two-step navigation (`artifact://<id>/<version>` stub -> `/page`) and refuses to serve `/page` unless Chromium has isolated the subframe into a distinct renderer OS process (`frame.processId !== appPage(frame).processId`).

---

## System Topology

```mermaid
flowchart TD
    subgraph Electron["Tier 1: Electron 45.3.1 Host (app.asar / src-electron)"]
        UI["Vite React Renderer\n(renderApp, TanStack Virtual Diffs,\nCustom OKLCH/HSL Themes)"]
        MAIN["Electron Main (105 TS files)\nTauri-compat Router, ChannelRegistry,\nControlPlaneCertificate Pinning"]
        UPD["update-download UtilityProcess\nStreaming Fetch + Minisign + GNU Tar Unpack"]
        PREV["PreviewWebviewPool + BrowserAgent\n(CDP AXTree ref_N + React Source Inspector)"]
        ART["ArtifactFrames (artifact://)\nTwo-Step Out-of-Process Subframe Guard"]
    end

    subgraph Native["Tier 2: conductor-native-server (Rust + Swift, 30.65 MB)"]
        CTRL["Loopback HTTP/WS Control Plane\n(/v1/events, /v1/invoke, /v1/shutdown)"]
        SQL[("SQLite 3.46.0 (SQLx)\nworkspaces, sessions, pull_requests,\ndiff_comments, mcp_servers, outboxes")]
        SPEECH["Swift Speech.framework\n(macOS 26+ On-Device Dictation)"]
        GIT["Git & PR Engine\ngh CLI + checkpointer.sh + spotlighter.sh"]
    end

    subgraph Sidecar["Tier 3: Detached conductor-runtime sidecar-v2 (Bun SEA, 166 MB)"]
        SC["SidecarV2 Daemon\n(frontend.sock + runner.sock,\nsupersededAt Drain + Event Outbox)"]
        MCPH["SessionMcpHost\nmcp__conductor__* (40+ tools) +\nManaged Local & OAuth MCP Fan-out"]
        CLAUDE["ClaudeRunner\n(@anthropic-ai/claude-agent-sdk 2.1.332)"]
        CODEX["CodexRunner\n(codex 0.172.0 + code-mode-host)"]
        CURSOR["CursorRunner\n(Cursor SDK 1.5.3)"]
        MUSE["MuseRunner\n(Meta Muse Code 1.4.23)"]
        ACP["AcpAgentRunner\nOpenCode 2.4.3 & Antigravity 1.5.22\n(--process-per-session + agy usage --json)"]
    end

    subgraph Cloud["Cloud & Paired iOS (Roundhouse + Sandboxes)"]
        RH["Roundhouse Sync\n(conductor-roundhouse.fly.dev)"]
        IOS["Conductor iOS / iPhone Duo\n(Remote Plan/Question Answer & Plan Mode)"]
        SBX["Cloud Workspaces (sb-*.vercel.run)\n+ Routed RunLocalCommand to Paired Mac"]
    end

    UI <-->|"contextBridge desktopBridge"| MAIN
    MAIN <--> PREV
    MAIN <--> ART
    MAIN --> UPD
    MAIN <-->|"Bearer Token WS/HTTP"| CTRL
    CTRL <--> SQL
    CTRL --> SPEECH
    CTRL --> GIT
    CTRL <-->|"runner.sock (Survives Restart)"| SC
    UI <-->|"IPC -> frontend.sock"| SC
    SC --> MCPH
    SC --> CLAUDE
    SC --> CODEX
    SC --> CURSOR
    SC --> MUSE
    SC --> ACP
    CTRL <-->|"TLS (System Root CAs)"| RH
    RH <--> IOS
    RH <--> SBX
```

---

## Reading Guide

| File | Focus |
| --- | --- |
| [`01-bundle-boot-and-process-topology.md`](01-bundle-boot-and-process-topology.md) | Physical bundle inventory (`584 MB`), `Info.plist` & entitlements, Tauri-to-Electron plugin/channel bridge, custom URI schemes (`app://`, `asset://`, `artifact://`), streaming `update-download` + minisign/GNU-tar updater, corporate TLS CA trust + loopback cert pinning, and SQLite `3.46.0` schema. |
| [`02-native-server-sidecar-daemon-and-git-engine.md`](02-native-server-sidecar-daemon-and-git-engine.md) | `conductor-native-server` bootstrap & endpoints, detached `sidecar-v2` architecture (`QuitScope`, `supersededAt` handoff, `~/.conductor/sidecar-v2-*` outboxes), macOS 26 `Speech.framework` dictation, `checkpointer.sh` / `git-busy-check.sh` / `spotlighter.sh`, multi-repo workspaces, and ~30s GitHub PR polling. |
| [`03-antigravity-and-acp-integration-deep-dive.md`](03-antigravity-and-acp-integration-deep-dive.md) | Source-level dissection of `AcpAgentRunner` and the Antigravity (`1.5.22`) adapter: `antigravity` vs `agy` binary resolution, `chmod -R a-w`, `agy usage --json` quota polling, `⚠️ Individual quota reached` soft-stop regex & `auto_resume_after_usage_limit`, `httpMcp: true` override, lazy `-32000` API-key auth, output/tool normalization, `promptsInFlight` steer accounting, and `continuesAfterTurn`. |
| [`04-multi-agent-harnesses-claude-codex-cursor-muse.md`](04-multi-agent-harnesses-claude-codex-cursor-muse.md) | Unified transcript & session normalization across Claude (`2.1.332`), Codex (`0.172.0` + `codex-code-mode-host` + ChatGPT proxy + rollback), Cursor SDK (`1.5.3`), Meta Muse Code (`1.4.23-R8977.1`), OpenCode (`2.4.3` SQLite flock init), and removal of `Pi`. |
| [`05-mcp-oauth-skills-and-preview-surfaces.md`](05-mcp-oauth-skills-and-preview-surfaces.md) | Centralized local MCP server registry (`Settings -> MCP`, OAuth PKCE, per-repo exclusions, collision guard), complete catalog of 40+ built-in `mcp__conductor__*` control/diff/terminal/artifact tools, `.agents/skills` + `conductor-skill`, two-step `artifact://` sandboxing, and `PreviewWebviewPool` CDP `browserAgent` + React source annotations. |
| [`06-cloud-workspaces-roundhouse-and-ios-bridge.md`](06-cloud-workspaces-roundhouse-and-ios-bridge.md) | Cloud workspaces (`sb-*.vercel.run` AL2023 sandboxes, layered env files, `GEMINI_API_KEY` cloud auth, `routedRunLocalCommand` Mac bridge) and Roundhouse (`conductor-roundhouse.fly.dev` sync, paired-iOS remote Plan/Question/Plan-mode controls, fast large-payload reconnect, and `iPhone Duo`). |
| [`07-design-system-tokens-and-composer-ui.md`](07-design-system-tokens-and-composer-ui.md) | Verbatim Tailwind v4 OKLCH + warm gray (`#eae8e6`..`#2c2826`) + `--conductor-toast-*` HSL tokens, custom theme engine & theme-synced PR status pills, keyboard focus rings, animated workspace hover popovers, composer pill alignment & queue/steer UX, and TanStack virtualized large-diff rendering. |
| [`08-openagents-takeaways-and-agy-roadmap.md`](08-openagents-takeaways-and-agy-roadmap.md) | Actionable comparison matrix (`Conductor 0.103.0` vs `OpenAgents`) separating must-adopt Antigravity ACP mechanisms, high-value secondary platform features, and areas where OpenAgents' architecture (`@openagentsinc/effect-acp`, `LoopbackProviderProxy`, ATIF FTS5, Psionic) leads. |

---

## Related Research & Specs in This Repository

- **Google Antigravity (`agy`) Integration Specification:** [`../../apps/2026-12-03-antigravity-integration-spec.md`](../../apps/2026-12-03-antigravity-integration-spec.md)
- **Google Antigravity CLI, ACP & SDK Reference:** [`../../antigravity/README.md`](../../antigravity/README.md) and [`../../t3/antigravity-quirks.md`](../../t3/antigravity-quirks.md)
- **Claude Desktop Architecture Dossier:** [`../claude-desktop/README.md`](../claude-desktop/README.md)
- **Cursor 3.31 & Gemini 4 Neon Audit:** [`../cursor/README.md`](../cursor/README.md)
