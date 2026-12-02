# 06 — Electron Desktop Shell, Embedded Browser, Programmable Views & Terminal UI

Pine ships **two rich local desktop interfaces**—an Electron `45.5.0` application (`desktop/electron/`, `23` files) and a feature-rich `@earendil-works/pi-tui` terminal client (`src/tui/`, `14` files)—plus a unique **sandboxed programmable View system** (`src/views.ts`, `desktop/src/View.tsx`) that renders live multi-agent spatial dashboards inside an opaque-origin iframe without leaking a single prompt or message word.

---

## 1. Electron Host Architecture (`desktop/electron/`)

### 1.1 Process Boundary & `preload.ts` (`130` LOC, `55` Methods)
In accordance with **Rule 10**, the renderer (`desktop/src/`) runs with no Node access, no daemon bearer token, and no direct network access to the web (`pageCsp()`). Everything crosses one tightly-typed `Bridge` contract (`desktop/electron/preload.ts:17-130`) exposed via `contextBridge.exposeInMainWorld("pine", bridge)`—and reused verbatim across **four host implementations** (`preload.ts`, `preview-bridge.ts`, `mobile-bridge.ts`, `web/src/frame-bridge.ts`) so TypeScript catches any API drift at compile time:

| Method Group (`Bridge`) | Methods | Notes |
| --- | --- | --- |
| **Daemon RPC & Events** | `state`, `ready`, `call(GET\|POST, url, body)`, `retry`, `restart`, `onService`, `onEvents`, `onConnection` | Token injected strictly in `daemon.ts:callDaemon()`; `followEvents()` batches SSE frames every **`24 ms`** so 100-event/s token streams never flood IPC |
| **Media Scheme** | `mediaBase` (`pine-media://window-<id>`) | Window ID passed synchronously via `--pine-window-id=<id>` argv; main routes `mediaFromDaemon()` strictly for the `5` allowlisted `MEDIA` regexes (rejecting SVG & non-`image\|video\|audio` MIME types, adding `Cache-Control: no-store` & `X-Content-Type-Options: nosniff`) |
| **Multi-Window & Tab Drag** | `newWindow`, `closeWindow`, `windowLayout`, `tabDrag`, `tabDragEnd`, `tabDrop`, `onTabDrag`, `onTabGone`, `onOpenHosts` | Cross-window conversation tab drag/drop and tear-off into new windows (`MAX_WINDOWS`, `window-layout.ts`, `509` LOC) preserving live drafts |
| **Environments & WSL** | `use`, `addHost`, `forgetHost`, `wslDistros`, `wslInstall`, `pathOf` (`webUtils.getPathForFile` → WSL `/mnt` translation) | Seamlessly switches windows between local daemon, remote SSH hosts (`src/remote.ts`), and Windows WSL distros (`wsl.ts`) |
| **Embedded Terminal (`node-pty`)** | `termOpen`, `termWrite`, `termRun`, `termResize`, `termClose`, `termFocus`, `onTermData`, `onTermExit`, `onTermRun` | Integrated per-conversation shell (`terminal.ts`, `392` LOC) + shell integration (`shell-hooks.ts`, `200` LOC) |
| **Embedded Agent Browser** | `browserShow`, `browserFocus`, `browserPicture`, `onBrowserPreempted` | Overlays sandboxed `WebContentsView` tabs directly in the side pane (`browser-host.ts`, `374` LOC) |
| **Remote Access & Pairing** | `access`, `setAccess`, `openPairing`, `copyPairingLink`, `cancelPairing`, `answerPairing`, `removeDevice`, `onAccess` | Drives `desktop/electron/access/` P2P WebRTC/SSH host & QR/mDNS pairing |
| **OS Integration & Updates** | `prefs`, `pickFolder`, `saveText`, `open`, `reveal`, `notify`, `badge`, `contextMenu`, `appMenu`, `command`, `init`, `browserInstall`, `voiceStart`, `voiceStop`, `update`, `installUpdate` | Native dialogs, Dock badge, CLI symlink installer (`command.ts`), local voice helpers, GitHub release check + Squirrel.Mac (`updater.ts`) |

### 1.2 Hardened Scheme, CSP, FD Hygiene & Multi-Call Packaging
- **Custom privileged schemes (`main.ts:78-82`):** `app://pine` (`corsEnabled: true` so the opaque-origin `view.html` iframe can load ES module helpers) and `pine-media://` (`stream: true`, `bypassCSP: false`).
- **Strict dual CSP (`desktop/electron/daemon.ts:125-166`):**
  - **Main page (`pageCsp`):** `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: pine-media:; media-src 'self' blob: pine-media:; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'` — **zero** arbitrary web origins! External images in agent replies are never auto-fetched.
  - **View iframe (`VIEW_CSP`):** `default-src 'none'; script-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src data: blob:; font-src 'self' data:; connect-src 'none'; media-src 'none'` — completely air-gapped from network and daemon.
- **Linux FD leak scrubbing (`desktop/electron/fds.ts`):** Because Chromium leaves internal FDs open across `spawn()` on Linux, spawned daemons, shells, and terminals launch via `bash` closing all non-stdio FDs before `exec`.
- **Atomic `prefs.json` recovery (`prefs-file.ts`, `main.ts:129-140`):** Refuses to overwrite `prefs.json` before a successful read; corrupted files are atomically moved aside to `prefs.json.unreadable` and logged in `prefs.log` instead of wiping saved hosts/layouts.
- **AppImage multi-call binary (`main.ts:32-35`):** Symlinking `pine` to the Linux AppImage makes the binary check `ARGV0 === "pine"` at boot and transparently `spawnSync` its bundled `resources/bin/pine` on its bundled Node 24—giving Linux users a zero-install CLI + daemon inside one AppImage!
- **Headless real-window test mode (`PINE_DESKTOP_HEADLESS`, `main.ts:60-68`):** Sets `app.setActivationPolicy("accessory")` on macOS, enables `--use-mock-keychain` under `ACCESS_STAND_IN`, keeps `backgroundThrottling: false`, and drives real Electron windows invisibly via CDP (`test/app/*.test.ts`) without stealing user focus or polluting macOS Keychain.
- **Bundled Node 24 runtime (`desktop/scripts/pack.mjs`):** Pine's daemon **never runs on Electron's Node ABI**; packed desktop bundles carry an official checksum-verified Node 24 binary (`Contents/Resources/node/bin/node`, plus Linux Node under `wsl/` on Windows), precompiled Swift/C# helpers, and the compiled `pine/` package.

### 1.3 Live `WebContentsView` Agent Browser (`desktop/electron/browser-host.ts`)
Rather than streaming low-FPS JPEGs for local conversations, `BrowserHost` mounts each agent browser tab as a real Electron `WebContentsView` (`sandbox: true`, no preload, isolated `Session` routed through `mcp/browser.ts`'s guard proxy, `BROWSER_SWITCHES` applied globally):
- **Per-conversation CDP isolation (lines 6–13, 39):** Exposes a loopback WebSocket (`ws://127.0.0.1:<port>/<64-hex-token>`) multiplexed onto `webContents.debugger` per tab, blocking `NOT_IN_A_TAB` (`Browser.*`, `Target.createTarget`, `Target.getTargets`, etc.) so Playwright can **never** see or hijack the Pine app's own renderer window (unlike `--remote-debugging-port`).
- **Multi-window preemption & modal occlusion fallback (lines 139–160):** Since a `WebContentsView` attaches to only one `BrowserWindow` at a time, the focused window holds the live view (`onPreempted` switches background windows seamlessly to canvas frames), and `browserPicture()` swaps in a JPEG still whenever an app dialog or dropdown opens over the browser panel so native views never clip popovers!

### 1.4 Shell Integration & `Run`-Block Reporting (`terminal.ts`, `shell-hooks.ts`)
`shell-hooks.ts` injects OSC command-start/end markers for `zsh`, `bash`, and `PowerShell` (wrapping `PSReadLine`, and also honoring WezTerm's `D;<code>;aid=<pid>` marks). When the owner clicks the **Run** button on a shell code block in an agent answer (`termRun`), Pine types the literal text into the conversation's interactive terminal, watches for command exit, and posts the exit status + quoted output back to `POST /agents/<id>/terminal` as a `notify` task so the agent sees the real result automatically.

---

## 2. Programmable Sandboxed Views (`src/views.ts`, `src/view-kit.ts`, `desktop/src/View.tsx`)

One of Pine's most imaginative features is **Views**: user- or agent-authored TypeScript visualizations in `~/.pine/views/*.ts` (3 bundled: `overview.ts`, `office.ts`, `workshop.ts`) that render a live bird's-eye dashboard of all agents, conversations, tools, boards, schedules, and event sources inside the right panel.

### Three-Layer Security & DX Pipeline
1. **Zero-bundler TypeScript stripping (`src/views.ts:247-258`):** The daemon **never executes a view**. It reads `~/.pine/views/<id>.ts` (capped at `1 MB`, regex-validated `VIEW_ID`) and runs Node 24's built-in `stripTypeScriptTypes(text, { mode: "strip" })` (pure text transformation). It also auto-seeds `.pine/view.ts` (`src/view-kit.ts`), a ready-to-use `tsconfig.json` mapping `"pine/view": ["./.pine/view.ts"]`, and a hash-tracked `views/AGENTS.md` guide (`seedOwn()` preserves user edits to bundled views as `<name>-mine.ts` on updates!).
2. **Allow-list privacy scrubber (`desktop/src/view-state.ts`):** Builds `ViewState` from scratch via an explicit allow-list (throttled to 4 Hz via `useWorld()` in `View.tsx:98-116`):
   - **Shared with View:** Agent names/colors/modes/tool-counts, names of MCP servers/skills/sources/schedules, task origin category (`you`/`clock`/`source`/`outside`/`agent`/`copy`/`pine`), active tool name (validated `/^[A-Za-z0-9_-]{1,80}$/`), board task counts & states, swarm/goal round numbers, anonymized conversation indices.
   - **Strictly stripped:** Prompts, messages, answers, board text, errors, tool arguments/paths/commands, question text, conversation titles, folders, models, secrets, and event payloads!
3. **Air-gapped opaque-origin iframe (`desktop/src/view-frame.ts`, `view.html`):** Runs with `sandbox="allow-scripts"` (no `allow-same-origin`) and `VIEW_CSP` (`connect-src 'none'`), constructs an ES module blob exposing `pine/view` (`src/view-kit.ts`), and allows the view to send back only structured navigation intents (`ViewTarget` — e.g., click an agent avatar to focus it).

---

## 3. Terminal UI (`src/tui/`, `14` Files, `~7,000` LOC)

Pine's TUI (`pine` / `pine .` / `pine --ssh <host>`) is built on `@earendil-works/pi-tui` (`src/tui/app.ts`, `4,039` LOC) and connects strictly over the Control API (`src/tui/client.ts`):
- **Multi-tab & side code pane (`code-pane.ts`, `605` LOC):** Tabs, mouse support, diffs, workspace file tree, tool outputs, `/undo` summaries (`src/tui/undo.ts`), `highlight.js` syntax colors (`highlight.ts`), and VS Code theme integration (`src/tui/theme.ts`, `298` LOC) with **OSC-8 hyperlinks disabled** (`Rule 9`) so markdown links always display their real URLs.
- **Inline pictures, video & audio (`src/tui/picture.ts`, `956` LOC + `levels.ts`):**
  - Renders true high-DPI images (`<= 1200 px` PNG) on **Kitty Graphics Protocol** terminals (Ghostty, Kitty, WezTerm), with automatic fallback to **colored Unicode half-blocks (`▀`)** via a custom 24/32-bit BMP parser (`parseBmp()`) and box-filter downsampler (`sample()`).
  - **Sandboxed media decoding (`confined()`, lines 47–54):** Runs macOS `sips` or Linux `ffmpeg` **inside `helperArgv([TMP])`** (no network, temp-only write, serialized queue) so untrusted image/video payloads cannot exploit media codecs on the host! Also plays inline audio with live level bars (`levels.ts`).
- **Local cross-platform voice dictation (`src/tui/voice.ts`, shared with Electron `main.ts`):**
  - **macOS (`voice.swift`):** Built on demand via `swiftc -O` (or prebuilt in `Pine.app`) with an **embedded Mach-O `Info.plist`** (`-Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist`) declaring `NSMicrophoneUsageDescription` and `NSSpeechRecognitionUsageDescription` so macOS grants on-device Speech Recognition without needing an `.app` bundle!
  - **Windows (`voice.cs`):** Built on demand via `.NET 4 csc.exe` against `System.Speech.dll`.
  - **Linux (`voice-linux.ts` + `voice-whisper.ts`):** Pipes system audio recorder into user-installed `whisper.cpp` (`whisper-cli`).
  - All three helpers emit one identical JSON-lines protocol (`ready`, `model`, `partial`, `done`) over stdout and keep 100% of audio on-device.
