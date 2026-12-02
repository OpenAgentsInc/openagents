# 04 — Artifacts, File Viewer, MCP Apps & Auxiliary Windows

Beyond the primary chat column, Claude Desktop's signature desktop polish comes from **three isolated side-pane engines** (so executable HTML/React, Office documents, and untrusted MCP UIs never pollute the main Ion view) plus **ten specialized auxiliary windows and OS overlays**.

---

## 1. Three Sandboxed Side-Pane Engines

### 1.1 MCP Apps (`claude-mcp-app://` + `mcpAppView.js`)
Third-party MCP servers can ship interactive HTML/JS UI views rendered inside Claude Desktop. Because those views are **untrusted code**, `app.asar/.vite/build/mcpAppView.js` is deliberately kept to **`1,101` bytes** and enforces three hard invariants:
1. **Top-frame & scheme lock:** Only injects `window.mcpAppBridge` when `window.self === window.top && window.location.protocol === "claude-mcp-app:"`. Nested `<iframe>`s or navigated origins receive nothing.
2. **Hard `256 KiB` string-only payload cap:** `postMessage(msg)` rejects non-strings and any string with `msg.length > 262144` before invoking `$eipc_message$_..._$_claude.mcpAppView_$_McpAppViewBridge_$_post`, blocking structured-clone DoS attacks against Electron main.
3. **Zero ambient authority:** No `process`, no `desktopHomePath`, no `claudeAppSettings`, no `WindowManager`. Inbound messages invoke `window.mcpAppBridgeReceive?.(msg)` via `contextBridge.executeInMainWorld`.

### 1.2 Artifact Frame Runtime, `html_rewriter_bg.wasm` & Standalone Artifact `.app`s
Interactive HTML, React, SVG, Mermaid, Chart.js, and Grid.js artifacts run through a dedicated local frame runtime (`app.asar/resources/frame/` + `ion-dist.asar/frame-*.html`):
- **Frame shell & runtime (`resources/frame/`):**
  - `shell/frame-shell.html` (`36.8 KB`, ships 11 localized catalogs: `en-US`, `de-DE`, `fr-FR`, `ko-KR`, `ja-JP`, `es-419`, `es-ES`, `it-IT`, `hi-IN`, `pt-BR`, `id-ID`)
  - `frame-shell-chrome.js` (`~3 MB`) & `frame-shell-broker.js` (`~606 KB`) — isolated Preview/Code switcher, version dropdown (`v1`, `v2`, …), copy/download, and speech/dictation hooks (`frame-shell-speak.js`, `frame-shell-dictate.js`).
  - **Offline Artifact Libraries (`resources/artifact-libs/`):** Pre-bundled UMD builds of `chart.js@4.5.0`, `gridjs@5.0.2` (+ mermaid theme CSS), and `mermaid@11.17.2` so artifacts render instantly with zero external CDN fetches.
- **Off-thread WASM HTML Rewriter (`frame-local-worker/`):**
  - `frameLocalWorker.js` + `dist/html_rewriter_bg.wasm` (`1.34 MB` total) uses Cloudflare's Rust-compiled **`lol-html`** streaming HTML rewriter off the main thread to rewrite relative asset URLs, inject CSP/runtime shims, and sanitize untrusted HTML before serving over `cowork-artifact://`.
- **Cowork Artifact Bridge (`coworkArtifact.js`, `4,083 B`):**
  - Exposes `window.cowork` to trusted Cowork artifacts with five explicit EIPC methods: `callMcpTool`, `askClaude`, `runScheduledTask`, `navigateHost` (`back`/`forward`), and `openExternalUrl`.
- **Standalone macOS Artifact App Installer (NEW in `18.19841.1`):**
  - Users can install any Artifact as a standalone macOS `.app` bundle via `Contents/Helpers/artifact-app-installer <root> <staging> <destination> [--replace]` (`72.7 KB`), backed by `artifactAppWindow.js` (`15.4 KB`), `claude.artifactApps` / `claude.artifactAppWindow` EIPC namespaces, `artifact-apps-installed.json`, and `Contents/Helpers/artifact-app-notifier` (`98.5 KB`) for native notifications.

### 1.3 Local File Viewer & PDF Export (`file_viewer/` + `designWindow.js`)
- **Local Document Renderer (`app.asar/.vite/renderer/file_viewer/fileViewer.html`):** Ships specialized offline viewers for `.docx` (`word-*.js`, plus `wordDocumentWorker` in `ion-dist.asar`), `.pptx` (`slides-*.js`), and structured conversation/agent transcripts (`turns-*.js`).
- **Design PDF Export (`designWindow.js`, `1,230 B`):** Exposes `window.omeletteDesktopPdf` bound to `claude.designPdf::DesignPdf.printFrameToPdf` for crisp Chromium-printed PDF deliverables.

---

## 2. Complete Auxiliary Window & System Overlay Matrix

Each auxiliary surface uses the exact Electron/AppKit window primitive matched to its latency, focus, and z-order requirements:

| Surface | Renderer / Preload | Windowing Primitive | Key Observed Implementation Invariants |
| --- | --- | --- | --- |
| **Quick Entry** | `quick_window/quick-window.html` + `quickWindow.js` (`88 KB`) | Floating `BrowserWindow` + `@ant/claude-swift` `quickAccess` | Global hotkey (default double-tap `Option` or custom `A15 KbdCap`); dynamically clamps inside `display.workArea` as composer grows (`"Skooching to %d, %d"`); persists `relativePointFromMonitor` on `hide` so multi-monitor setups reopen where expected |
| **Find-in-Page (`⌘F`)** | `find_in_page/find-in-page.html` + `findInPage.js` (`87 KB`) | **Transparent child `WebContentsView` (`#00000000`)** | Mounted via `win.contentView.addChildView(view)` with `setVisible(false)` at startup so `⌘F` toggles in **`<1 ms`** with zero OS window creation or focus flicker |
| **Menu Bar Tray** | `TrayIconTemplate{,@2x,@3x}.png` + `@ant/claude-swift` `trayUsage` | macOS `NSStatusItem` template image | Auto-adapts to Light/Dark menu bar; shows live session/weekly usage backed by `plan-usage-history.json`, plus quick-launch & show/quit actions |
| **About Claude** | `about_window/about.html` + `aboutWindow.js` (`88 KB`) | `BrowserWindow` (`titleBarStyle: "hiddenInset"`, `skipTaskbar: true`) | Exposes `getBuildProps`, `getAppName`, `openHelp`, `getSupport` |
| **Hardware Buddy** | `buddy_window/buddy.html` + `buddy.js` (`5.3 KB`) | Child `BrowserWindow` (`#F4F3EE`, `hiddenInset`) | `"Hardware Buddy & Maker Devices"`; pairs with `buddyBle` (Bluetooth Low Energy) in `mainView.js` |
| **Config Template Export** | `config_template_window/configTemplate.html` + `configTemplateWindow.js` (`6.4 KB`) | Modal `BrowserWindow` | `setWindowOpenHandler(() => ({ action: "deny" }))`; restores focus to parent window on close |
| **Local Exec Consent** | `local_exec_consent/localExecConsent.html` + `localExecConsent.js` (`1.2 KB`) | Isolated consent modal `BrowserWindow` | Single-method EIPC (`LocalExecConsent.choose`); cannot be spoofed or auto-clicked by the untrusted agent surface |
| **Side Jobs Window** | `sideWindow.js` (`1.2 KB`) | Auxiliary `BrowserWindow` | Exposes minimal `window.claudeJobs` surface |
| **Computer Use Teach & Watch/Record** | `computerUseTeach.js`, `computerUseWatchRecord.js`, `watchRecordChooser.js` | Scoped overlay windows + `watchRecorder` (`ScreenCaptureKit`) | Window/display picker and demonstration recorder for Computer Use workflows |
| **Session & Tear-Off Halos** | `@ant/claude-swift` `sessionHalo`, `tearOffHalo` | Native full-screen transparent overlay (`layer=1000`, `1728×1117` observed live) | Non-interactive click-through native border glow indicating active autonomous screen control or tab tear-off |

---

## 3. Settings Surface Architecture (11 Pages, Searchable Master-Detail)

Unlike desktop apps that replace the entire window with an opaque settings screen, Claude Desktop renders Settings inside `T4 — SettingsMasterDetailTemplate` with a `~220 px` inner sub-navigation column featuring an **instant Settings Search bar (`M10`)** and 11 focused routes (`claude://claude.ai/settings/...`):

1. **General (`/settings`)** — Visual Light/Dark/Auto mini-preview tiles (`M30`), response font selector (Default / Serif / Sans / Dyslexia-friendly), language, notifications.
2. **Account (`/settings/account`)** — Profile avatar upload (PNG/JPEG/WebP up to 10 MB), display name, work function, sign-out / delete.
3. **Privacy (`/settings/privacy`)** — Model training / telemetry opt-out (`desktopEssentialTelemetryDisabled`), data export.
4. **Billing (`/settings/billing`)** — Plan badge, *Adjust plan*, invoices.
5. **Usage (`/settings/usage`)** — Session and weekly `M29 UsageMeterRow` progress tracks with reset countdowns.
6. **Capabilities (`/settings/capabilities`)** — Toggles for Artifacts, Code execution, Skills, Analysis tool.
7. **Connectors (`/settings/connectors`)** — OAuth & remote MCP connector directory with search and status dots.
8. **Claude Code (`/settings/claude-code`)** — Git branch prefix, worktree defaults, local permissions, IDE hooks.
9. **Desktop App (`/settings/desktop`)** — App version readout, Quick Entry shortcut recorder (`A15 KbdCap`), Dictation shortcut, Launch at login, Menu bar toggle.
10. **Desktop Extensions (`/settings/desktop/extensions`)** — `.dxt`/`.mcpb` extension catalog, per-extension permission toggles, *Browse extensions*.
11. **Developer (`/settings/desktop/developer`)** — Live local MCP server health dots (`A09`), logs, and **Edit Config** button opening `~/Library/Application Support/Claude/claude_desktop_config.json`.
