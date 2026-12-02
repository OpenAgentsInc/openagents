# 05 — Code Mode, Cowork Micro-VM, Computer Use & MCP Extensibility

This document dissects Layer 6 of Claude Desktop (`18.19841.1`): how **Code Mode** drives local developer workflows and an embedded iOS Simulator, how **Cowork** boots a sandboxed Linux micro-VM with gVisor user-space networking, how **`app-cu-helper`** automates macOS windows in the background under five hard safety refusal rules, and how the local **MCP / `.dxt` / bundled skills / `ion-dist.asar`** runtime operates.

---

## 1. Code Mode & Local Execution Runtime

Switching the top segmented pill to **Code** shifts the sidebar into repo-grouped session trees and activates five isolated worker processes plus managed local binaries:

### 1.1 The Five Code Mode Workers
| Worker | `18.19841.1` Footprint | Observed RPC Surface | Architectural Purpose |
| --- | ---: | --- | --- |
| `pty-host/ptyHostWorker.js` | `9.7 KB` | `spawn`, `write`, `resize`, `kill`, `ping`, `shutdown` | Isolates native `node-pty` (`pty.node` + `spawn-helper`) crashes and `SIGWINCH` storms away from Electron main |
| `file-index-worker/fileIndexWorker.js` | `915 KB` | `content-search`, `commit-staged-git`, `discard-staged-git`, `clear` | Off-thread repo search & hunk staging/commit/discard without blocking UI frames |
| `transcript-search-worker/transcriptSearchWorker.js` | `62.6 KB` | `search`, `readTranscript`, `extractInferenceLogIds` | Full-text search across local Claude Code JSONL transcripts |
| `shell-path-worker/shellPathWorker.js` | `16.2 KB` | Login-shell `PATH` & env harvesting | macOS GUI apps inherit minimal `/usr/bin:/bin`; running `zsh -ilc` off-thread prevents 300–800 ms boot stalls |
| `emulator-grpc-worker/emulatorGrpcWorker.js` | `23.7 KB` | gRPC bridge to `Claude iOS Sim.app` | Drives background simulator and streams frames over `claude-simulator://` |

### 1.2 Managed Claude Code Binaries, SSH & Worktrees
- **Bundled `claude-code` (`2.1.334`):** Desktop downloads and manages paired binaries under `~/Library/Application Support/Claude/claude-code/2.1.334/` (host macOS execution) and `claude-code-vm/2.1.334/` (Linux VM guest execution). For the complete internal architecture of the agent loop, tool contracts, 5-layer compaction, permissions, hooks, and subagents inside this binary, see [`../../../books/claude-code/README.md`](../../../books/claude-code/README.md).
- **Git SSH & Worktrees:** `Contents/Helpers/claude-ssh-askpass` (`2.35 MB`) handles `SSH_ASKPASS` passphrase prompts cleanly in GUI sessions; `git-worktrees.json` (`schemaVersion`, `untrackedDirGc`) manages per-session isolated worktrees and garbage collection; `ssh-remote-server-state.json` tracks remote SSH daemon upgrades.
- **Embedded iOS Simulator (`Claude iOS Sim.app`):**
  - Bundle ID: `com.anthropic.claude.ios-sim` (`LSBackgroundOnly: true`, macOS `15.0+`, executable `claude-ios-sim` — runs headless with no Dock icon).
  - Rendered inside Code Mode's right pane via `@ant/claude-swift`'s `simulatorView` (`IOSurface`/Metal embedding) and `claude-simulator://` (streaming + CORS + `bypassCSP`).

---

## 2. Cowork & The Sandboxed Linux Micro-VM

Unlike Code Mode (which prompts on host filesystem/shell mutations), **Cowork** gives an autonomous agent a disposable Linux execution environment backed by Apple's `Virtualization.framework` so it can run Python, Node, LibreOffice/PDF/Office pipelines, and multi-step scripts without broad access to `~/`:

```mermaid
flowchart LR
    UI["Cowork UI / Agent Loop"] --> VM["@ant/claude-swift :: vm (CoworkVMManager)"]
    VM --> VZ["Apple Virtualization.framework (smol-bin.arm64.img + claudevm.bundle)"]
    VM --> VFS["VirtioFS Selective Mounts - MountConfig(path, mode, optional, hideJson)"]
    VM --> NET["usernet.node (10.26 MB) - gVisor user-space net + guestProxy"]
    VM --> SER["NSPipe serialPipe + installSdk(subpath, ver)"]
```

### Observed Live VM Assets (`18.19841.1`)
1. **Bundled Bootstrap Image (`Contents/Resources/smol-bin.arm64.img`):** `28.3 MB` (`27 MB` on disk) DOS/MBR bootable arm64 Linux micro-VM image (Intel `smol-bin.x64.img` was removed in `18.19841.1`).
2. **Downloaded Live VM Bundle (`~/Library/Application Support/Claude/vm_bundles/claudevm.bundle/`):**
   - `rootfs.img.zst` (`1.68 GB`) — compressed Linux guest root filesystem
   - `initrd` (`28.3 MB`) & `initrd-micro` (`4.5 MB`) — standard and fast-boot micro initramfs images
   - `sessiondata.img` (`30.4 MB`) — persistent per-session scratch disk
   - `vmIP`, `machineIdentifier`, `gvisorMacAddress`, `.*.origin` hashes + sibling `warm/` pre-warmed VM pool directory
3. **Selective Host Isolation (`MountConfig`):** Exposes *only* user-approved host directories via VirtioFS, with `hideJson` filtering so sensitive dotfiles or credentials stay invisible inside the guest.
4. **User-Space Networking (`usernet.node`, `10.26 MB`, NEW in `18.19841.1`):** Replaces/augments privileged `vmnet.framework` networking with an in-process gVisor (`gvisor-tap-vsock`) networking stack matching `gvisorMacAddress` and `guestProxy` / `VMNetworkMode` / `VMIPv6Config`. This avoids root helper requirements while still allowing strict host-controlled egress filtering and `apiProbeURL` checks.
5. **Hardware Probe & Scheduling:** `vm-support-probe.json` caches Apple Virtualization capability checks; `@ant/claude-swift`'s `wakeScheduler` and `midnightOwl` groups support scheduled/overnight runs.

---

## 3. Computer Use (`app-cu-helper` + `computer_use.node`) & Safety Refusals

Claude Desktop splits Computer Use across two isolated components so non-users pay zero load cost and background OS automation stays safely sandboxed:

- **`computer_use.node` (`1.30 MB` arm64 Swift addon):** Links only `AppKit`, `ApplicationServices` (`AXUIElement` / `AXError`), `CoreGraphics`, `QuartzCore`, and `ScreenCaptureKit`.
- **`Contents/Helpers/app-cu-helper` (`1.02 MB` arm64 Rust + Tokio JSON-RPC 2.0 daemon):** Built from `crates/macos/src/ax.rs` and `crates/macos/src/keyboard.rs`, exposing four core RPC payloads:
  1. `DispatchRawParams` — `click`, `rclick`, `mclick`, `hover`, `drag`, `scroll`, and synthetic keystrokes.
  2. `BringWindowToActiveSpaceParams` — macOS Spaces inspection (`CGSCopySpacesForWindows`, `SLSGetActiveSpace`).
  3. `WakeChromiumCompositorParams` — wakes occluded Electron/Chromium renderers before screenshot capture.
  4. `KeyWindowSpoofParams` — posts keystrokes to a target PID via private SkyLight SPIs (`SLEventPostToPid`, `SLEventSetAuthenticationMessage`, `SLPSSetFrontProcessWithOptions`) **without stealing foreground focus** (`focusWithoutRaise`).
- **Teach & Watch/Record UX:** Paired with `@ant/claude-swift` `watchRecorder`, `sessionHalo` (layer-1000 border glow), and three dedicated preloads (`computerUseTeach.js`, `computerUseWatchRecord.js`, `watchRecordChooser.js`).

### The Five Hard Safety Refusal Invariants in `app-cu-helper`
Before synthesizing *any* click or keystroke, `app-cu-helper` verifies five non-negotiable invariants and aborts with structured refusal codes if any trip:

| # | Safety Invariant | Mechanism & Refusal Codes |
| --: | --- | --- |
| 1 | **Secure Input Protection** | Checks `kCGSSessionSecureInputPID` and `AXSecureTextField`; aborts immediately with `secure_input_active` or `secure_input_mid_string` if a password field or secure input session is active |
| 2 | **Active Human Typing Guard** | Checks recent HID keydown timestamps; refuses with `user_actively_typing` or `recent_hid_keydown_would_misdirect` if the user is typing |
| 3 | **Occlusion & Foreign-Window Hit-Test** | Verifies target coordinates belong to the granted PID and are not obscured by another app or sheet (`hit_test_foreign_pid`, `foreign_overlay_above_granted`, `sheet_or_modal_on_target_window`) |
| 4 | **Off-Space Containment** | Refuses with `off_space_containment_unverifiable` rather than blindly fronting a window on another macOS Space |
| 5 | **Isolated Consent Boundary** | Local execution approval runs in `localExecConsent.js` (`1,160 B`, `LocalExecConsent.choose`), completely isolated from the agent webview |

---

## 4. MCP Runtime, Extensions, Bundled Skills, Chrome Bridge & `ion-dist.asar`

### 4.1 Local MCP Runtime & Bundled First-Party Servers
- **Worker hosts (`app.asar/.vite/build/mcp-runtime/`):**
  - `nodeHost.js` — thin Node.js stdio/worker host for user-configured MCP servers from `claude_desktop_config.json`.
  - `directMcpHost.js` — direct/in-process MCP host for bundled and extension-packaged servers.
- **Pre-unpacked First-Party MCP Servers (`app.asar.unpacked/resources/`):**
  1. `github-mcp/github-mcp-server` — native compiled arm64 GitHub MCP binary.
  2. `office365-mcp/` — `office365-mcp-stdio.mjs` + `pdfExtractorProcess.mjs` + `pdf.worker.mjs`, backed by native Microsoft Authentication Library bindings (`msal-node-runtime.node` + `libmsalruntime_arm64.dylib`, using URL scheme `msauth.com.anthropic.claudefordesktop://`).

### 4.2 Desktop Extensions (`.dxt`/`.mcpb`), Bundled Skills & OS Integrations
- **Desktop Extensions:** `.dxt` / `.mcpb` bundles open directly into `extensionWindow.js` / `extensionWorker.js` (`webStorePage.js`) for permission review and one-click install.
- **Seven Always-On Bundled Skills (`resources/bundled-skills/manifest.json`, `agentSkillsRef: "1796149837"`):**
  Shipped as `.skill` zip archives (`tier: "always"`):
  1. `docx` — Word `.docx`/`.dotx` creation, editing, tracked changes, and comments
  2. `pdf` — PDF creation, form filling, merging, splitting, watermarking, OCR
  3. `pdf-reading` — Disk-based PDF inspection, page rasterization, table/image extraction
  4. `pptx` — PowerPoint `.pptx`/`.potx` deck creation, parsing, speaker notes
  5. `xlsx` — Excel/CSV/TSV creation, formulas, charts, data cleaning
  6. `frontend-design` — Aesthetic/typography guidance for building distinctive UI
  7. `draft-design-system` — Extracting and drafting a design system from brand materials
- **Chrome Native Messaging (`Contents/Helpers/chrome-native-host`, `1.11 MB`):** Bridges the Claude for Chrome extension (`@ant/claude-for-chrome-mcp`) into the running Desktop app over standard Chrome Native Messaging framing.
- **macOS Finder Quick Action (`resources/quick-actions/{Info.plist, document.wflow}`):** Integrates Claude Desktop into macOS right-click Services / Quick Actions.

### 4.3 Offline Ion Distribution (`ion-dist.asar`) Engineering Guardrails
- **Scale (`18.19841.1`):** `7,742` files, `222.4 MB` uncompressed (`214 MB` ASAR), `7,121` JS chunks, `120,625` module edges.
- **Zero Circular-Chunk Guarantee (`scc.json`):** Anthropic runs a build-time strongly-connected-component verifier shipping `scc.json` inside `ion-dist.asar` asserting `multiChunkSccs: 0`, `warnedSccs: 0`, `warnedEagerReachableSccs: 0`. Eliminating circular chunk graphs prevents Rollup/Vite init-order TDZ bugs across 7,000+ chunks.
- **Capability-Gated Dynamic Imports (`custom-3p-gated-imports.json`):** Uses per-feature `secret` + `hash` tokens (`cai_*`) to gate preloaded third-party or unreleased feature bundles inside the shared offline ASAR.
