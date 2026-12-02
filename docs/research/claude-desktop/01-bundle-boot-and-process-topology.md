# 01 — Bundle Anatomy, Cold Start, Process Topology & Local Disk State

This document maps `/Applications/Claude.app` from Mach-O packaging and V8 bytecode precompilation down to custom URI protocols and live runtime state in `~/Library/Application Support/Claude/`.

---

## 1. Bundle Evolution: `6.28899.6` (Nov 20) vs. `18.19841.1` (Dec 1)

Comparing the Nov 2026 baseline documented in `~/work/cc/book-desktop/` against the live bundle inspected on **2026-12-02** reveals a major packaging diet alongside expanded runtime capabilities:

| Property | `6.28899.6` (Nov 20, 2026) | `18.19841.1` (Dec 1, 2026 — Live) | Delta / Significance |
| --- | --- | --- | --- |
| Bundle ID | `com.anthropic.claudefordesktop` | `com.anthropic.claudefordesktop` | Unchanged |
| Build Commit (`build-stamp.json`) | `2f5fc59b` (`2026-11-20T22:01:14Z`) | `8de9990d` (`2026-12-01T20:30:05Z`) | 11 days of rapid desktop releases |
| Electron Framework | `45.3.3` | `45.4.1` | Patch bump (Chromium + Node `>=22`) |
| macOS SDK / Min OS | `macosx15.5` (`24F74`) / `13.0` | `macosx15.5` (`24F74`, Xcode `16F6`) / `13.0` | Team ID `Q6L2SF6YDW` |
| Binary Architecture | Universal (`x86_64` + `arm64`) | **arm64-only** (`Mach-O 64-bit arm64`) | Dropped Intel slices across app + helpers |
| Total `.app` Size on Disk | `972.52 MB` | **`669 MB`** | **`-303 MB` (`-31%`)** |
| `Resources/ion-dist.asar` | `214.32 MB` (`6,848` files) | **`214 MB`** (`7,742` files, `222.4 MB` uncompressed) | `+894` files, `7,121` chunks, `0` SCCs |
| `Resources/app.asar` | `105.54 MB` (`1,259` files, `707` chunks) | **`108 MB`** (`1,984` files, `854` chunks) | `+147` main-process chunks |
| `Resources/app.asar.unpacked` | `89.69 MB` (universal addons) | **`48 MB`** (arm64 addons + `usernet.node`) | Nearly 2x smaller despite adding `10.26 MB` `usernet.node` |
| Cowork VM Disk Images | `smol-bin.{arm64,x64}.img` (`53 MB`) | **`smol-bin.arm64.img`** (`27 MB` / `28.3 MB`) | Dropped `x64` VM image |
| `Contents/Helpers/` | `29.14 MB` (`10` universal helpers) | **`~12 MB` + `Claude iOS Sim.app`** (`10` arm64 helpers) | Same 10 helpers, arm64-only |
| `compile-cache/*.jsc` | `10` dual-arch `.jsc` (`~20 MB`) | **`5` arm64 `.jsc` + `launch-chunks/`** (`~8.9 MB`) | Added `managedConfigSchemas.js.arm64.jsc` |

### Exact `18.19841.1` `package.json` Dependencies (`@ant/desktop`)

```json
{
  "name": "@ant/desktop",
  "version": "18.19841.1",
  "main": ".vite/build/launcher.js",
  "description": "Desktop application for Claude.ai",
  "dependencies": {
    "@ant/claude-for-chrome-mcp": "*",
    "@ant/claude-native": "*",
    "@ant/claude-swift": "*",
    "@ant/computer-use-mcp": "*",
    "@ant/imagine-server": "*",
    "@loc/electron-window": "catalog:",
    "https-proxy-agent": "^7.0.6",
    "ws": "catalog:"
  },
  "optionalDependencies": {
    "node-pty": "1.2.0-beta.14"
  }
}
```

Note the two integrity protections baked into `Contents/Info.plist`:
- **`ElectronAsarIntegrity`**: SHA-256 hashes verified at launch for **both** `Resources/app.asar` and `Resources/ion-dist.asar`. Tampering with either archive fails Chromium's integrity fuse.
- **`ElectronSquirrelPreventDowngrades: true`**: Blocks Squirrel/ShipIt from installing an older bundle over a newer build.

---

## 2. Four-Stage Cold-Start Pipeline & V8 Bytecode Injection

Electron's primary startup bottleneck is parsing megabytes of minified CommonJS before `app.whenReady()`. Claude Desktop splits boot into four stages so the window shell appears while main-process chunks hydrate lazily:

```mermaid
flowchart LR
    S1["1. launcher.js (6.0 KB) - safe-delete + .jsc hook"] --> S2["2. index.pre.js (622 KB) - .jsc dir hook, sentry-ipc, Chromium switches, single-instance lock"]
    S2 --> S3["3. earlyShell.js - fast-path startEarlyShell()"]
    S3 --> S4["4. index.js (432 B) - 2 root chunks + 852 lazy chunks"]
```

### Stage 1: `launcher.js` (`6,010 B`)
1. **Sentry Debug ID registration** (`_sentryDebugIds`) before any imports.
2. **`@ant/safe-delete` guard (`Symbol.for("@ant/safe-delete")`):** On Windows, monkey-patches `rmSync`, `rmdirSync`, and `mkdtempDisposableSync` across `node:fs` and `original-fs` with `process.noAsar = true` and `Atomics.wait` backoff retries for `EBUSY`/`EMFILE`/`ENFILE`/`ENOTEMPTY`/`EPERM`, then syncs ESM builtins via `module.syncBuiltinESMExports()`. On macOS this exits in O(1).
3. **Pre-compiled V8 bytecode loader (`compile-cache/*.arm64.jsc`):** Intercepts `Module._extensions[".js"]` to load pre-parsed V8 bytecode via `new vm.Script(wrapped, { filename, columnOffset: -PREFIX.length, cachedData, importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER })`. Shifting `columnOffset` by `-PREFIX.length` preserves exact column-0 stack traces and source maps despite manually prepending Node's CommonJS wrapper.

**Observed `compile-cache/` snapshots in `18.19841.1`:**

| Snapshot File | Size (arm64) | Purpose |
| --- | ---: | --- |
| `index.pre.js.arm64.jsc` | `834,120 B` | Pre-ready bootstrapper |
| `index.js.arm64.jsc` | `1,088 B` | Main bundle 2-chunk trampoline |
| `index.chunk-DwvPO9uL.js.arm64.jsc` | `3,976 B` | Core runtime chunk |
| `index.chunk-5hwqjxyP.js.arm64.jsc` | `7,288,696 B` | Primary main-process chunk |
| `managedConfigSchemas.js.arm64.jsc` | `797,144 B` | Enterprise/MDM schema definitions (`456 KB` source) |
| `launch-chunks/` | directory | Additional precompiled launch-path chunks |

### Stage 2: `index.pre.js` (`621,666 B`)
- Installs the directory-wide `.jsc` compile-cache loader for subsequent chunks.
- Registers custom privileged schemes **before** `app.whenReady()` (Electron requirement).
- Registers the `sentry-ipc://` protocol proxy so sandboxed renderers forward crash/error telemetry through main without leaking DSN credentials or bypassing proxy settings.
- Applies hardened Chromium command-line switches and initializes Crashpad + Squirrel/ShipIt auto-update guardrails.
- Acquires Electron's single-instance lock (`app.requestSingleInstanceLock()`), forwarding deep-link `claude://` URLs and opened `.dxt`/`.mcpb`/`.skill` files to the existing primary instance.

### Stage 3 & Stage 4: Early Shell & 854-Chunk Main Process
- `index.js` (`432 B`) is a pure 2-line trampoline requiring the two root runtime chunks (`index.chunk-DwvPO9uL.js` and `index.chunk-5hwqjxyP.js`).
- The remaining **852 Rolldown/Vite chunks** load on demand (e.g., `sidebarGlass`, Cowork VM, Settings export, Buddy BLE, Computer Use), keeping cold-start parse overhead bounded.

### In-Place Update Recovery Scar (`Resources/ion-dist/index.html`)
Next to `ion-dist.asar`, Anthropic retains a tiny static fallback page at `Contents/Resources/ion-dist/index.html`:
> `<!-- Some older versions of Claude, if still open, show this page after this version is installed over them. This version never loads it. -->`
> *"Claude was updated — Quit and reopen Claude to use the new version."*

This prevents a blank/crashed window if Squirrel swaps `/Applications/Claude.app` on disk while an older running Electron process reloads.

---

## 3. Custom URI Protocols, URL Schemes & Document Types

### Internal Custom URI Schemes (Registered in Main)
| Scheme | Backing Store / Worker | Security & Capability Profile |
| --- | --- | --- |
| `app://` | `Contents/Resources/ion-dist.asar` | Privileged offline Ion frontend (`standard`, `secure`, `supportFetchAPI`, `stream`) |
| `claude-mcp-app://` | Sandboxed MCP App HTML/JS | Strict sandbox; top-frame only; `mcpAppView.js` (`1,101 B`) with `256 KiB` string-only bridge |
| `cowork-artifact://` | `frame-local-worker` (`html_rewriter_bg.wasm`) | Rewritten/CSP-hardened local artifact preview |
| `claude-simulator://` | `emulatorGrpcWorker` → `Claude iOS Sim.app` | Streaming + CORS + `bypassCSP` for embedded iOS Simulator frames |
| `sentry-ipc://` | Main-process Sentry proxy | Renderer crash/breadcrumb forwarding without exposing network credentials |

### OS-Registered URL Schemes & Document Types (`Info.plist`)
- **URL Schemes (`CFBundleURLTypes`):**
  - `claude://` — deep links (`claude://claude.ai/settings/...`, `/projects`, `/scheduled-task`, OAuth callbacks, extension installs)
  - `msauth.com.anthropic.claudefordesktop://` — Microsoft MSAL OAuth redirect for the bundled Office 365 MCP server
- **Registered File Types (`CFBundleDocumentTypes`):**
  - `.dxt` / `.mcpb` (`Desktop Extension`, icon `dxt.icns`) — opens Extension installer (`extensionWindow.js`)
  - `.skill` (`Skill File`) — opens Skill preview/installer
  - Folders (`Editor` role) + All Files + Text, PDF, Word (`.docx`, `.doc`), RTF, ODT, EPUB, PNG, JPEG
- **macOS TCC Usage Descriptions (12 keys in `Info.plist`):**
  Audio Capture, Microphone, Speech Recognition, Camera, Desktop/Documents/Downloads folders, AppleEvents (Automation), Local Network, Location, Bluetooth Always & Peripheral (for Hardware Buddy BLE).

---

## 4. Dedicated Worker Fleet (`9` Workers in `.vite/build/`)

Claude Desktop isolates every blocking I/O, native-crash, or CPU-heavy workload out of the Electron main event loop into **9 dedicated worker bundles** (plus `extensionWorker.js` at `36.2 KB`):

| Worker Directory | Bundle Footprint | Primary Files | Responsibility |
| --- | ---: | --- | --- |
| `heavy-work-worker/` | `1.49 MB` | `heavyWorkWorker.js`, `dist-*.js` | CPU-intensive JSON/markdown/archive background jobs |
| `frame-local-worker/` | `1.34 MB` | `frameLocalWorker.js`, `dist/html_rewriter_bg.wasm` | Streaming WASM (`lol-html`) HTML/CSP rewriting for `cowork-artifact://` |
| `file-index-worker/` | `915 KB` | `fileIndexWorker.js`, `sdk-*.js` | Repo indexing, `content-search`, `commit-staged-git`, `discard-staged-git` |
| `mcp-runtime/` | `649 KB` | `directMcpHost.js`, `nodeHost.js` | Local stdio and direct/in-process MCP server execution |
| `transcript-search-worker/` | `62.6 KB` | `transcriptSearchWorker.js` | Full-text search & inference log extraction over Claude Code JSONL sessions |
| `emulator-grpc-worker/` | `23.7 KB` | `emulatorGrpcWorker.js` | gRPC bridge driving `Claude iOS Sim.app` |
| `shell-path-worker/` | `16.2 KB` | `shellPathWorker.js` | Off-thread login-shell `PATH`/env harvesting (avoids 300–800 ms macOS GUI boot stall) |
| `pty-host/` | `9.7 KB` | `ptyHostWorker.js` | Isolated `node-pty` host (`spawn`, `write`, `resize`, `kill`, `ping`, `shutdown`) |
| `stall-sampler-worker/` | `6.2 KB` | `stallSamplerWorker.js` | Event-loop hitch/stall watchdog telemetry |

---

## 5. Local Persistent State (`~/Library/Application Support/Claude/`)

Audited live on `2026-12-02` (schema keys only; zero credentials/tokens/personal IDs reproduced):

| File / Directory | Observed Schema Keys / Contents | Role |
| --- | --- | --- |
| `config.json` | `updaterLastSeenVersion`, `first_launch_at`, `version_first_launch`, `locale`, `windowSizeWasSignedIn`, `lastSeenRequireCoworkFullVmSandbox`, `hostGitConfinedInstall`, `bootSideSessions`, `sshTransportFlagLastAnswer`, `oauth:tokenCache{,V2}`, `updaterBannerStagedAt`, `updaterStagedPayloadKind`, `windowControlsTitleRowCenter`, `bootFrameLayout`, `bootPlaceholderColors`, `bootSidebarPlaceholder`, `sidebarMaterialAsked`, `updaterRunningInstance` | Electron main persistent store + **pre-hydration boot placeholder cache** (colors, frame layout, sidebar skeleton) |
| `claude_desktop_config.json` | `coworkUserFilesPath`, `preferences`, *(plus `mcpServers` when configured)* | User-editable config (opened by Settings → Developer → *Edit Config*) |
| `window-state.json` | `width`, `height`, `isMaximized`, `isFullScreen`, `x`, `y`, `displayBounds` | Restores main window geometry with multi-display bounds checking |
| `last-good-load.json` | `at`, `webCommitHash` | Tracks last verified Ion web bundle load for crash fallback |
| `vm_bundles/claudevm.bundle/` | `rootfs.img.zst` (`1.68 GB`), `initrd` (`28.3 MB`), `initrd-micro` (`4.5 MB`), `sessiondata.img` (`30.4 MB`), `vmIP`, `machineIdentifier`, `gvisorMacAddress`, `.*origin` hashes + sibling `warm/` pool | Downloaded/cached Apple Virtualization Linux VM bundle & warm instance pool |
| `vm-support-probe.json` | `key`, `hardwareKey`, `virtSupport` | Cached Apple Virtualization capability probe |
| `claude-code/<ver>/` & `claude-code-vm/<ver>/` | Observed live: **`2.1.334`** (both host macOS binary and Linux guest VM binary) | Versioned Claude Code CLI runtimes managed by Desktop |
| `claude-code-sessions/` & `local-agent-mode-sessions/` | Per-account UUID directories + `skills-plugin/` | Local Code Mode & Cowork agent session persistence |
| `git-worktrees.json` | `schemaVersion`, `untrackedDirGc` | Tracks Code Mode Git worktrees & garbage collection |
| `artifact-apps-installed.json` | `apps` | Registry of Artifacts installed as standalone macOS `.app` wrappers |
| `cowork-enabled-cli-ops.json` & `cowork-memory-resets.json` | `ownerAccountId`; per-account reset markers | Cowork CLI capability grants & memory lifecycle |
| `plan-usage-history.json` | `version`, `samples` | Local time-series cache backing tray usage indicator & Settings → Usage |
| `remote-control-state.json` & `ssh-remote-server-state.json` | `version`, `identities`, `telemetrySalt`; `tokens`, `pendingDaemonUpgrades` | Remote sessions & SSH daemon upgrade tracking |
| `ant-device-registry.json` & `ant-did` | Per-account device metadata & device ID | Device identity registration |
| `plugin-list/` & `spaces-present/` | Per-account plugin index & workspace markers | Installed connectors/plugins & spaces state |
| `fcache` & `ca-bundle.pem` | Local feature-flag cache (`48 KB`) & custom CA trust bundle (`201 KB`) | Offline feature-gate bootstrap & enterprise TLS roots |

> [!TIP]
> **Key cold-start trick spotted in `config.json`:** Notice `bootFrameLayout`, `bootPlaceholderColors`, `bootSidebarPlaceholder`, and `windowControlsTitleRowCenter`. Claude Desktop snapshots the previous session's layout geometry and theme colors into `config.json` so `mainWindow.js` (`desktopBootPlaceholder`) can paint an accurate skeletal sidebar/frame on frame 1 before `ion-dist.asar` even hydrates.
