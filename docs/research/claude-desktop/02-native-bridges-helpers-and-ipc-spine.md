# 02 — Native Bridges, Helper Binaries & The Typed IPC Spine

Electron exposes only a cross-platform lowest-common-denominator OS API. To deliver native Liquid Glass vibrancy, Apple Virtualization Linux VMs, gVisor user-space networking, ScreenCaptureKit recording, Accessibility-driven Computer Use, CoreSpotlight indexing, Keychain access, and an embedded iOS Simulator, Claude Desktop layers **four native N-API addons**, **ten out-of-process helper binaries**, **21 least-privilege preload scripts**, and **30 UUID-scoped `$eipc_message$` service namespaces**.

---

## 1. `@ant/claude-swift` — 19 Lazy-Loaded Swift Modules + 3 `.node` Binaries

`app.asar/node_modules/@ant/claude-swift/js/index.js` ships **unminified** (`author: Felix Rieseberg`) and exposes a textbook lazy-`dlopen` architecture over three separate arm64 `.node` images in `app.asar.unpacked/node_modules/@ant/claude-swift/build/Release/`:

| Unpacked Binary (`18.19841.1`) | Size (arm64) | Purpose | Key Linked Frameworks / Libraries |
| --- | ---: | --- | --- |
| **`swift_addon.node`** | `2,776,672 B` | Primary Swift bridge (`@rpath/libClaudeSwift.dylib`) backing the 19 lazy API groups | `AppKit`, `SwiftUI`, `QuartzCore`, `Metal`, `CoreGraphics`, `CoreImage`, `CoreText`, `IOSurface`, `Virtualization`, `vmnet` (weak), `CFNetwork`, `AVFoundation`, `AudioToolbox`, `CoreAudio`, `ScreenCaptureKit`, `CoreSpotlight`, `UserNotifications`, `ServiceManagement`, `Security`, `IOKit`, `Carbon`, `ApplicationServices` |
| **`computer_use.node`** | `1,301,104 B` | Isolated ScreenCaptureKit + Accessibility (`AXUIElement`) N-API module (`ComputerUseSwiftEntry`) | `AppKit`, `ApplicationServices`, `CoreGraphics`, `QuartzCore`, `ScreenCaptureKit` — never loaded if user doesn't enable Computer Use |
| **`usernet.node`** *(NEW in `18.19841.1`)* | `10,256,368 B` | User-space networking engine (Go/gVisor `gvisor-tap-vsock` stack, paired with `gvisorMacAddress` in `claudevm.bundle`) | `CoreFoundation`, `libresolv.9.dylib`, `Security`, `libSystem.B.dylib` — enables VM egress/DNS/proxy without privileged `vmnet` entitlements |

### Lazy `dlopen` Telemetry & The 19 Module Groups
Because loading 25+ Apple frameworks on cold boot adds hundreds of milliseconds, `js/index.js` installs `Object.defineProperty` lazy getters (`defineLazy`) over all **19 groups** (`slackWatch` from `6.28899.6` was removed in `18.19841.1`), captures `requireMs`, `initMs`, and the first external JS stack frame (`firstFrameOutsideThisFile()`), publishes timing via `node:diagnostics_channel` (`@ant/claude-swift:load`), and replaces each getter with a plain data property (`defineValue`) after first touch:

| # | Group Name | macOS Capability |
| --: | --- | --- |
| 1 | `quickAccess` | Global Quick Entry hotkey listener & floating panel focus management |
| 2 | `notifications` | `UNUserNotificationCenter` native macOS notifications & actions |
| 3 | `desktop` | Native macOS windowing, space, and desktop environment helpers |
| 4 | `api` | Core `SwiftEventBridge` event emitter & runtime diagnostics |
| 5 | `midnightOwl` | Overnight / background scheduled task execution hooks |
| 6 | `vm` | `CoworkVMManager` (`Virtualization.framework`, `MountConfig`, `VMNetworkMode`, `VMIPv6Config`) |
| 7 | `permissionFixer` | Bridges to `Contents/Helpers/permission-fixer` for TCC / directory repairs |
| 8 | `tearOffHalo` | Drag-to-tear-off window visual halo overlay (`layer=1000`) |
| 9 | `sessionHalo` | Active autonomous session border/halo overlay around controlled screens/windows |
| 10 | `wakeScheduler` | macOS power/wake scheduling for cron & scheduled agent runs |
| 11 | `updater` | Native update lifecycle coordination with Squirrel/ShipIt |
| 12 | `keychain` | `Security.framework` macOS Keychain credential read/write |
| 13 | `trayUsage` | Menu bar `NSStatusItem` live usage / rate-limit display |
| 14 | `watchRecorder` | `ScreenCaptureKit` screen/window recording for Computer Use Watch & Teach |
| 15 | `memoryPressure` | `DispatchSource` macOS memory-pressure listener (triggers cache trimming) |
| 16 | `networkPath` | `NWPathMonitor` real-time network reachability & interface transitions |
| 17 | `osEntryPoints` | `CoreSpotlight` indexing (`setSpotlightEntries`, `clearSpotlight`, `refreshServices`) |
| 18 | `simulatorView` | Native `IOSurface` / Metal embedding for `Claude iOS Sim.app` |
| 19 | `sidebarGlass` | Native `NSVisualEffectView` (`.sidebar` / Liquid Glass) vibrancy layer loaded *after launch* |

---

## 2. `@ant/claude-native` (Rust `NAPI-RS`) & `node-pty`

- **`@ant/claude-native` (`claude-native-binding.node`, `4,368,288 B` arm64):** Auto-generated via `NAPI-RS` (build targets: `aarch64-apple-darwin`, `aarch64-unknown-linux-gnu`, `aarch64-pc-windows-msvc`, `universal-apple-darwin`). Links `Security`, `CoreGraphics`, `CoreServices`, `ApplicationServices`, `AppKit`, `Carbon`, and `libbsm` (macOS Basic Security Module audit tokens).
  - **Division of labor:** Swift owns Apple-exclusive modern frameworks (`SwiftUI`, `Virtualization`, `ScreenCaptureKit`, `CoreSpotlight`, `NWPathMonitor`); Rust (`NAPI-RS`) owns cross-platform OS primitives (process/audit inspection, keyboard/window hooks, credential helpers shared across macOS/Windows/Linux).
- **`node-pty` (`1.2.0-beta.14`, optional dependency):** Ships `pty.node` + `spawn-helper` inside `app.asar.unpacked/` and is **never** required in the Electron main process—only inside `pty-host/ptyHostWorker.js`.

---

## 3. All 10 `Contents/Helpers/` Out-of-Process Executables (`18.19841.1`)

Every helper is a standalone arm64 Mach-O binary (or `.app` bundle) separated for privilege isolation, crash containment, or OS-required entry points:

| Helper Binary | `18.19841.1` Size (arm64) | Architectural Role |
| --- | ---: | --- |
| `Claude iOS Sim.app` | `.app` bundle (`com.anthropic.claude.ios-sim`) | Background-only (`LSBackgroundOnly: true`, macOS 15+) iOS simulator companion driven via gRPC from `emulatorGrpcWorker.js` |
| `claude-ssh-askpass` | `2,350,400 B` | `SSH_ASKPASS` helper for Git SSH passphrase prompts in Code Mode & remote SSH sessions |
| `alt-tool-runner` | `1,529,808 B` | Out-of-process isolated tool execution runner |
| `chrome-native-host` | `1,114,976 B` | Chrome Native Messaging host (4-byte length-prefixed `stdin`/`stdout` JSON framing) bridging the Claude for Chrome extension |
| `app-cu-helper` | `1,019,232 B` | Rust + Tokio JSON-RPC 2.0 Computer Use daemon (`crates/macos/src/{ax,keyboard}.rs`) with background focus-preserving input & 5 hard safety refusal rules |
| `permission-fixer` | `106,288 B` | Repairs macOS TCC / directory ownership permissions |
| `artifact-app-notifier` | `98,512 B` | Delivers native notifications on behalf of installed standalone Artifact `.app` bundles |
| `artifact-app-installer` | `72,656 B` | Packages & installs Claude Artifacts as standalone macOS `.app` wrappers (`<root> <staging> <dest> [--replace]`) |
| `post-update-check` | `71,088 B` | Verifies bundle integrity/state after Squirrel/ShipIt auto-updates |
| `disclaimer` | `71,040 B` | Lightweight native disclaimer/consent utility |

---

## 4. The 21-Preload Least-Privilege Matrix (`18.19841.1`)

A classic Electron vulnerability is exposing a single monolithic `window.electronAPI` to every `BrowserWindow` and `<webview>`. Claude Desktop eliminates ambient authority by compiling **21 distinct preload/helper scripts** partitioned into three trust tiers:

| Preload Script | `18.19841.1` Size | Exposed `contextBridge` Globals | Trust Tier / Role |
| --- | ---: | --- | --- |
| `mainView.js` | `324,883 B` | **19 globals:** `claudeAppBindings`, `claudeAppSettings`, `electronWindowControl`, `electronIntl`, `desktopManagedConfig`, `desktopEnterpriseConfig`, `desktopTelemetryConfig`, `desktopDeviceClass`, `desktopPreferredLanguages`, `desktopHomePath`, `desktopBootFeatures`, `desktopStartArms`, `desktopProcessStart`, `desktopScrollDraw`, `desktopUpdateRelaunchAt`, `desktopHttpCacheSize`, `desktopHttpCacheTest`, `buddyBle`, `process` | **Tier 1 (Full App):** Main Ion `WebContentsView` |
| `mainWindow.js` | `90,634 B` | `__SENTRY_IPC__`, `desktopBootPlaceholder`, `desktopEssentialTelemetryDisabled`, `process` | **Tier 1 (Outer Shell):** Frameless `BrowserWindow` chrome & boot placeholder |
| `quickWindow.js` | `87,997 B` | `__SENTRY_IPC__`, `desktopEssentialTelemetryDisabled`, `process` (+ EIPC) | **Tier 1:** Floating global Quick Entry spotlight window |
| `aboutWindow.js` | `87,997 B` | `__SENTRY_IPC__`, `desktopEssentialTelemetryDisabled`, `process` (+ EIPC) | **Tier 2:** About dialog (`getBuildProps`, `openHelp`, `getSupport`) |
| `findInPage.js` | `86,919 B` | `__SENTRY_IPC__`, `desktopEssentialTelemetryDisabled`, `process` (+ EIPC) | **Tier 2:** Transparent child `WebContentsView` Cmd+F bar |
| `configTemplateWindow.js` | `6,419 B` | `__SENTRY_IPC__`, `desktopEssentialTelemetryDisabled`, `process` (+ EIPC) | **Tier 2:** Enterprise/config template export modal |
| `buddy.js` | `5,322 B` | `__SENTRY_IPC__`, `buddy`, `desktopEssentialTelemetryDisabled`, `process` | **Tier 2:** Hardware Buddy & Maker Devices BLE overlay |
| `artifactAppWindow.js` | `15,363 B` | `claudeDesktopArtifactPane` | **Tier 3 (Sandboxed):** Standalone installed Artifact App window |
| `artifactShell.js` | `8,380 B` | `claudeDesktopArtifactPane` | **Tier 3 (Sandboxed):** In-app Artifact side pane host |
| `coworkArtifact.js` | `4,083 B` | `cowork` (`callMcpTool`, `askClaude`, `runScheduledTask`, `navigateHost`, `openExternalUrl`) | **Tier 3 (Sandboxed):** Cowork interactive artifact bridge |
| `computerUseWatchRecord.js` | `2,919 B` | *(scoped EIPC only)* | **Tier 3:** Computer Use watch/record session chrome |
| `watchRecordChooser.js` | `2,915 B` | *(scoped EIPC only)* | **Tier 3:** Window/display picker for Watch & Record |
| `computerUseTeach.js` | `1,931 B` | *(scoped EIPC only)* | **Tier 3:** Computer Use demonstration / teach overlay |
| `claudePagePreview.js` | `1,801 B` | `claudeDesktopArtifactPane` | **Tier 3 (Sandboxed):** Static/page artifact preview frame |
| `designWindow.js` | `1,230 B` | `omeletteDesktopPdf` (`DesignPdf.printFrameToPdf`) | **Tier 3:** Offscreen/design PDF printing surface |
| `sideWindow.js` | `1,209 B` | `claudeJobs` | **Tier 3:** Side jobs / auxiliary task window |
| `localExecConsent.js` | `1,160 B` | *(single-method `LocalExecConsent.choose` bridge)* | **Tier 3:** Isolated OS-execution approval dialog |
| `mcpAppView.js` | `1,101 B` | `mcpAppBridge` (`postMessage` <= `256 KiB` string, top-frame + `claude-mcp-app:` lock) | **Tier 3 (Untrusted):** Third-party MCP App UI frame |
| `extensionWindow.js` / `extensionWorker.js` / `webStorePage.js` | `34 KB` / `36 KB` / `8 KB` | *(extension host & web store isolation)* | **Tier 3:** `.dxt`/`.mcpb` extension installer & store views |

> [!IMPORTANT]
> **Synchronous Boot-Time Config Injection:** Main serializes `--desktop-managed-config={...}` and `--desktop-boot-placeholder={...}` into `webPreferences.additionalArguments`. `mainView.js` and `mainWindow.js` parse `process.argv` synchronously and freeze those globals on `window` before the first React render—eliminating a full async IPC waterfall at startup.

---

## 5. Typed Electron IPC (`$eipc_message$`) — Complete 30-Namespace Catalog (`18.19841.1`)

Instead of error-prone stringly-typed `ipcRenderer.invoke("do-foo")` calls, Claude Desktop compiles IPC interfaces from a schema into UUID-namespaced channels:

```text
$eipc_message$_<schema-uuid>_$_<module.namespace>_$_<ServiceName>_$_<MethodName>
```

Notice that the primary schema UUID rotates across builds (`26b58d90-3929-5bed-e35e-0878011a9cce` in `6.28899.6` → `8312a9bd-bd51-aba9-7701-67799d0fe230` in `18.19841.1`), while `@loc/electron-window` stays pinned to `fcb91d11-972d-4fd6-b90b-72739699bff5`. Both main handlers and preload stubs are code-generated from the same schema so drift is impossible.

### All 30 Observed `$eipc_message$` Namespaces in `18.19841.1`

| Category | Namespaces | Notes / Observed Methods |
| --- | --- | --- |
| **Window & Chrome (`@loc/electron-window` + UI)** | `electron_window`, `claude.windowVibrancy`, `claude.internal.ui`, `claude.internal.findInPage` | `WindowManager`: `RegisterWindow`, `UnregisterWindow`, `UpdateWindow`, `GetWindowState`, `DestroyWindow`, `WindowAction`, `WindowEvent`; native vibrancy & Find-in-Page |
| **Core Web, Hybrid & Settings** | `claude.web`, `claude.hybrid`, `claude.settings`, `claude.telemetry`, `claude.engineSurface` | Host-web hybrid bridge, preferences sync, telemetry opt-out, engine surface controls |
| **Artifacts, Panes & PDF** | `claude.artifactShell`, `claude.artifactApps`, `claude.artifactAppWindow`, `claude.coworkArtifact`, `claude.paneExtensions`, `claude.designPdf` | Artifact pane host, standalone `.app` installer/window, Cowork artifact RPC, `DesignPdf.printFrameToPdf` |
| **Extensions, Skills, MCP & Office** | `claude.skills`, `claude.pluginResources`, `claude.mcpAppView`, `claude.officeAddin` | `Skills.previewSkillFile`, plugin resource loading, `McpAppViewBridge.{post,receive}`, Office add-in bridge |
| **Code Mode, Simulator & Safety** | `claude.simulator`, `claude.internal.computerUse`, `claude.internal.localExecConsent`, `claude.buddy` | Embedded `Claude iOS Sim.app`, Computer Use controls, `LocalExecConsent.choose`, Hardware Buddy BLE |
| **Codename Feature Flags / Internal Services** | `claude.dapperFinch`, `claude.goofyStar`, `claude.quietLantern`, `claude.fizzyFrost`, `claude.foamyTrinket`, `claude.hushedHeron`, `claude.internal.sableOtter` | Anthropic's standard `<adj><Noun>` obfuscated internal service codenames (`DapperFinch.put`, `GoofyStar.read`, `QuietLantern.answer`, etc.) |
