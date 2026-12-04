# 01 — Bundle Layout, Tauri-to-Electron Bridge, Streaming Updater & SQLite State

This chapter documents the physical layout of `/Applications/Conductor.app` (`0.103.0`), its Electron `45.3.1` main-process bootstrap (`105` TypeScript modules), the Tauri-to-Electron compatibility architecture, custom URI schemes, streaming update unpacker, TLS certificate pinning, and local SQLite `3.46.0` schema.

---

## 1. Physical Bundle Breakdown (`584 MB`, `arm64`-only)

| Path inside `/Applications/Conductor.app/Contents/` | Size | Format / Purpose |
| --- | --- | --- |
| `MacOS/Conductor` | `52 KB` | Thin Mach-O `arm64` Electron `45.3.1` launcher stub |
| `Frameworks/Electron Framework.framework` (+ helpers) | `252 MB` | Chromium + Node.js + V8 (`CFBundleVersion: 45.3.1`, `arm64`-only) |
| `Resources/app.asar` | `85.68 MB` | Unpacked Electron host + Vite React renderer (`3,518` files; `main.cjs` `2.57 MB`, `preload.cjs` `1.88 MB`, `update-download.cjs` `1.78 MB`, `preview-guest-preload.cjs` `11 KB`, `frontend/assets/` `2,549` files) |
| `Resources/conductor-native-server` | `30.65 MB` | Native Rust + Swift control-plane binary (`arm64`, min macOS `13.0`, SDK `15.5`) |
| `Resources/bin/.internal/conductor-runtime` | `166.14 MB` | Bun standalone executable (`arm64`, `88.23 MB` Bun host + `77.35 MB` `__BUN,__bun` UTF-16LE module graph) |
| `Resources/bin/.internal/libsqlite3.dylib` | `3.23 MB` | Pinned SQLite **`3.46.0`** dynamic library enforced at startup by `HSr()` |
| `Resources/bin/.internal/dust` | `2.38 MB` | Disk-usage analyzer used for archived workspace storage sweeps |
| `Resources/bin/gh` | `40.0 MB` | Bundled GitHub CLI for PR status polling, PR creation, and `gh stack` |
| `Resources/bin/watchexec` | `6.98 MB` | File watcher driving `spotlighter.sh` live worktree-to-root syncing |
| `Resources/bin/{checkpointer,git-busy-check,spotlighter}.sh` | `20 KB` | Git checkpointing, busy-state detection, and live tree mirroring scripts |
| `Resources/known-log-strings.json` | `4.2 MB` | Static allowlist of structured log format strings for privacy-scrubbed telemetry |
| `Resources/conductor-skill/` & `artifact-templates/` | `100 KB` | Bundled `.claude-plugin` Conductor skill + 4 starter HTML artifact templates (`diagram`, `performance`, `sequence-diagram`, `slideshow`) |

### `Info.plist`, Code Signature & Entitlements

- **Bundle Identifier:** `com.conductor.app` (`CFBundleShortVersionString`: `0.103.0`, `LSMinimumSystemVersion`: `13.0`)
- **URL Scheme:** `conductor://` (`CFBundleURLSchemes`) for OAuth callbacks, workspace/session deep links (`appUrl`), and team artifact links.
- **Signing Authority:** `Developer ID Application: Charlie Holtz (27XN666UJ7)` (Melty Labs / Meta acquisition entity; UI copyright footer reads `Conductor from Meta © 2026 Meta`).
- **Entitlements:** Minimal non-App-Sandbox hardened runtime set:
  - `com.apple.security.cs.allow-jit`
  - `com.apple.security.cs.allow-unsigned-executable-memory`
  - `com.apple.security.device.audio-input` (accompanied by `NSMicrophoneUsageDescription` for on-device dictation)

---

## 2. Tauri-to-Electron Architecture & IPC Router (`src/main/`)

Conductor originally shipped on **Tauri v2** (`CrabNebula` CDN + `tauri-plugin-updater` + Rust commands) and migrated its desktop shell to **Electron `45.3.1`** without rewriting its React frontend or breaking cross-shell auto-updates.

```mermaid
flowchart LR
    REND["React Frontend\n(invoke / Channel / listen)"]
    PRE["preload/desktopBridge.ts\nwindow.__CONDUCTOR_DESKTOP__"]
    ROUT["ipc/router.ts\nTyped Zod Command Router"]
    PLUG["Tauri-Compat Plugins\nplugins/{core,fs,fsWatch,http,\nintegrations,shell,window}.ts"]
    CH["ipc/channels.ts & resources.ts\nChannelRegistry + ResourceTable"]
    NS["nativeServer.ts\nWS ws://127.0.0.1:<port>/v1/events"]

    REND <-->|"ipcRenderer.invoke / on"| PRE
    PRE <--> ROUT
    ROUT --> PLUG
    ROUT <--> CH
    ROUT <-->|"Unmatched commands forwarded\nas { type:'invoke', id, cmd, args }"| NS
```

### Key Main-Process Subsystems (`105` TypeScript Modules)

1. **Command Routing (`src/main/ipc/router.ts`, `channels.ts`, `resources.ts`):**
   - Exposes a single typed `desktopBridge` over `contextBridge` (`contextIsolation: true`, `sandbox: true`).
   - Re-implements Tauri v2's `ResourceTable` (integer handles for open files, watchers, child processes, and traces) and `ChannelRegistry` (streaming main-to-renderer push channels used for download progress, file watchers, and native events).
   - Local Electron plugins (`plugins/core.ts`, `plugins/fs.ts`, `plugins/fsWatch.ts`, `plugins/http.ts`, `plugins/integrations.ts`, `plugins/shell.ts`, `plugins/window.ts`) intercept windowing, filesystem, shell, and native dialog calls; all domain commands (`workspaces`, `sessions`, `repos`, `pull_requests`, `mcp`, `dictation`) forward over a persistent loopback WebSocket (`maxPayload: 0`) to `conductor-native-server`.
2. **Custom Privileged & Sandboxed URI Schemes (`src/main/protocols.ts`):**
   - `app://conductor/*` — serves static frontend assets from `app.asar/frontend` with strict path-traversal rejection.
   - `asset://localhost/<encoded-path>` — streams approved local workspace images/attachments (matching Tauri's `convertFileSrc` contract).
   - `artifact://<artifactId>/<version>[/page]` — non-privileged, opaque-origin scheme enforcing out-of-process iframe isolation for agent-published HTML artifacts (detailed in Chapter 05).
3. **Performance & Stall Tracing (`src/main/performanceTracing/*`):**
   - `recentActivityRecorder.ts`, `devToolsTrace.ts`, and `traceconv.ts` record rolling DevTools + V8 CPU profile segments (`POST /v1/local-process-cpu-profiles` on `conductor-native-server`) so UI freezes or sidecar stalls can be exported as Perfetto/Chrome traces (`internal_stall_trace_export`).
4. **Isolated E2E Test Mode (`src/main/isolatedTestMode.ts`):**
   - Redirects app-data, logs, settings, and SQLite paths into an ephemeral temp root so automated Electron E2E runs never touch a developer's real `~/Library/Application Support/com.conductor.app` state.

---

## 3. Corporate HTTPS Inspection Fix & Control-Plane Certificate Pinning

Conductor `0.103.0` shipped *"Fixed sign-in and network errors on corporate networks that inspect HTTPS traffic"* via two complementary mechanisms:

1. **System Keychain Root CA Trust in Native & Bun Tiers:**
   - `conductor-native-server` links `Security.framework` (`SecTrustCopyAnchorCertificates` / `rustls-native-certs`) so enterprise TLS inspection proxies (Zscaler, Cloudflare Gateway, Netskope) trusted by macOS Keychain are honored automatically on Roundhouse (`api.conductor.build` / `conductor-roundhouse.fly.dev`), OAuth, and GitHub GraphQL connections.
   - Electron's Chromium networking stack (`net.fetch` in `plugins/http.ts` and `update-download.cjs`) natively honors macOS system roots.
2. **Dynamic X.509 Pinning for Local Control-Plane Endpoints (`src/main/controlPlaneCertificate.ts`):**
   - When connecting to a self-signed control-plane TLS listener, `ControlPlaneCertificate` parses the DER leaf certificate (`crypto.X509Certificate`), computes its SHA-256 `fingerprint256`, and scopes an Electron `session.setCertificateVerifyProc` override **strictly** to the exact `(hostname, fingerprint256)` pair—falling back to Chromium's default `result = -3` (use Chromium verifier) for every other host.

---

## 4. Streaming Download-While-Unpacking Updater (`0.103.0` Speedup)

Conductor `0.103.0` dramatically accelerated update installation (*"Installing an update is much faster, since Conductor now unpacks it while it downloads"*). The full pipeline lives in `src/main/updater/{appUpdater,updateDownloadProcess,appArchive,minisign,install,relaunch}.ts`:

```mermaid
sequenceDiagram
    participant Main as Electron Main (AppUpdater)
    participant Util as UtilityProcess (update-download.cjs)
    participant CDN as releases.conductor.build / CrabNebula
    participant Disk as os.tmpdir()/conductor_update_download

    Main->>CDN: Fetch latest release JSON (version, url, minisign sig)
    Main->>Util: utilityProcess.fork("update-download.cjs")
    Util->>CDN: Streaming HTTPS GET <Conductor>.app.tar.gz
    loop Every streamed chunk (1 MiB pipeline)
        Util->>Util: Accumulate bytes for Minisign (Ed25519 + Blake2b)
        Util->>Disk: Pipe gunzip -> custom GNU tar unpacker (original-fs)
        Util-->>Main: Progress event (downloadedBytes, contentLength)
    end
    Util->>Util: Verify Minisign signature against updaterPubkey
    alt Signature invalid
        Util->>Disk: rm -rf extracted staging dir
        Util-->>Main: Reject update
    else Signature valid
        Util-->>Main: Ready (extractedAppDir)
    end
    Main->>Main: Atomic rename /Applications/Conductor.app -> backupDir
    Main->>Main: Rename extractedAppDir -> /Applications/Conductor.app (via original-fs or osascript admin fallback)
    Main->>Main: nativeServer.stop({ scope: "restart" }) & relaunch
```

### Notable Updater Engineering Details
- **Why `original-fs` Everywhere (`updater/install.ts` & `appArchive.ts`):** Electron patches `node:fs` to treat any `*.asar` path as a virtual read-only directory, which breaks extracting or unlinking a new `Conductor.app/Contents/Resources/app.asar`. Conductor explicitly imports `original-fs` in both the `utilityProcess` unpacker and the atomic bundle swapper.
- **Custom Pure-TypeScript GNU Tar Implementation (`updater/appArchive.ts`, `748` LOC):** Implements `tar-rs` header/checksum/`././@LongLink` base-256 semantics directly on Node streams so Tauri-built `.app.tar.gz` archives and Electron-built `.app.tar.gz` archives are byte-for-byte compatible.
- **Transactional Rollback Backup (`installExtractedAppUpdate`):** Moves the current `/Applications/Conductor.app` to `os.tmpdir()/conductor_current_appXXXX/current_app` before moving `extractedAppDir` into place; if the second `rename` fails, it restores `backupPath` automatically (and only falls back to `osascript ... with administrator privileges` on `EACCES`/`EPERM`).

---

## 5. Pinned SQLite `3.46.0` & Local Database Schema

Both `conductor-native-server` (via Rust `sqlx`) and `conductor-runtime` (`bun:sqlite` `Database.setCustomSQLite` + `node:sqlite` + `databaseWorker.js`) enforce an exact SQLite version check (`HSr()` at `conductor-runtime.utf8.js:410415`):
> `"Conductor ships SQLite 3.46.0 and runs only on it, and this process loaded SQLite <X>"`

### Core SQLite Tables (`conductor-native-server` `_sqlx_migrations`, `165+` versions)

| Domain | Tables |
| --- | --- |
| **Projects & Multi-Repo Checkouts** | `projects`, `project_repositories`, `project_settings`, `repos`, `repo_settings`, `workspaces`, `workspace_checkouts`, `workspace_links`, `local_workspace_number_counters`, `local_workspace_revision_counter`, `local_workspace_deletion_tombstones`, `symlinks_pending_deletion` |
| **Sessions & Event Streams** | `sessions`, `session_state`, `session_events`, `session_messages`, `attachments`, `terminal_sessions`, `port_forwards`, `env_vars`, `favorite_models` |
| **Reliable Sync Outboxes / Inboxes** | `session_messages_outbox`, `session_messages_outbox_state`, `session_assets_outbox`, `session_messages_inbox`, `session_message_inbox_state` |
| **GitHub PRs & Code Review** | `pull_requests`, `workspace_pull_requests`, `commit_checks`, `diff_comments`, `review_comments` |
| **Centralized Local MCP (`0.103.0`)** | `mcp_servers`, `mcp_server_repository_exclusions` |
| **Sidebar, Identity & Rollbacks** | `navigation_sections`, `navigation_section_memberships`, `identity_acceptances`, `identity_associations`, `settings`, `migration_rollbacks` |
| **Sidecar Local Agent/Blob Stores** | `agents`, `runs`, `run_events`, `blobs (id, data)`, `meta (key, value)` |
