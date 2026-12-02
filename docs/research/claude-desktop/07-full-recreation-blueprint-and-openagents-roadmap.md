# 07 — Full Clean-Room Recreation Blueprint & OpenAgents Roadmap

This document synthesizes everything observed in **Claude Desktop `18.19841.1`** (and `6.28899.6`), **Cursor `3.31`** ([`../cursor/`](../cursor/README.md)), **Claude Code** ([`../../../books/claude-code/`](../../../books/claude-code/README.md)), and the Dec 1 **`~/work/opendesktop`** prototype into a concrete recreation blueprint targeting OpenAgents' canonical v1 desktop stack:

- **Canonical Electron Shell:** `apps/desktop/` (`electron-vite` + `electron-builder` + `electron-updater`)
- **Canonical Shared UI & Runtime:** `web/` (Apache-2.0 TypeScript + Effect v4 + `@effect/ui` + `@opencode/sdk/effect` + `@opencode/plugin/effect` + Convex live sync)
- **Canonical Local ML & Policy Core:** `psionic/` (Metal / CUDA / TPU local inference, e.g. Inkling 2 Mini, Amazon Ergo) + Coax `#authority` policy engines

---

## 1. Strategic Architecture Matrix: Keep vs. Adopt vs. Skip

### 1.1 What OpenAgents Already Does Better (Keep & Protect)
1. **Local Model Engine (`psionic/`):** Native Metal 4 / CUDA / TPU inference compiled from Coax—Claude Desktop has zero local weights.
2. **Effect v4 + `@opencode/sdk/effect` + Convex Live Sync:** Single canonical event/session model across Desktop, Web, and iOS instead of Claude Desktop's `214 MB` static `ion-dist.asar` split from local Electron state.
3. **OpenAgents Visual Identity & Open Typography:** Preserve OpenAgents' clean branding (pure-black / Institute Noir default + optional warm light theme) using open/system fonts (**Geist**, **Geist Mono**, **Inter**, **Newsreader**)—**never** ship Anthropic fonts, trademarks, or third-party branding.
4. **Canonical Harness Invariants (from Cursor & Claude Code audits):**
   - Static core tools + lazy `<dynamic_tool_catalog>` + deferred `<system_reminder>` deltas for KV-cache stability ([`../cursor/06-openagents-takeaways.md`](../cursor/06-openagents-takeaways.md)).
   - Per-LLM-message step budgets, lossless `geminiThoughtSignature` tagging across model switches, and two-threshold speculative compaction.

### 1.2 High-Leverage Claude Desktop Patterns to Adopt Directly
| Pattern from Claude Desktop (`18.19841.1`) | Why It Matters | Target in OpenAgents (`apps/desktop/` + `web/`) |
| --- | --- | --- |
| **Tiered Least-Privilege Preloads** (3 trust tiers, `1.1 KB` sandbox bridges) | Prevents untrusted HTML artifacts or MCP Apps from touching `workspace:exec`, filesystem, or tokens | Split `apps/desktop/src/preload/` into `main.ts`, `quick.ts`, `find.ts`, `artifact.ts`, and `mcp-app.ts` (`<= 256 KiB` string-only bridge, top-frame + scheme lock) |
| **Schema-Generated Typed IPC** (`$eipc_message$` pattern) | Eliminates main↔preload↔renderer string drift and enables strict runtime payload validation | Define Effect `Schema` RPC contracts in `apps/desktop/src/shared/ipc-schema.ts` generating both `ipcMain.handle` and `contextBridge` clients |
| **`opacity: 0` Anti-Flash Boot + Layout Snapshot Cache** (`config.json` `bootPlaceholderColors`, `bootFrameLayout`) | Zero white flash and instant skeletal frame on cold launch | Persist last theme/sidebar geometry in `desktop.db` (`kv`), create `BrowserWindow` at `opacity: 0` with matched `backgroundColor`, reveal on `ready-to-show` / first paint |
| **V8 `.jsc` Compile-Cache & Worker Isolation** (`pty-host`, `file-index-worker`, `shell-path-worker`, `stall-sampler-worker`) | Keeps UI at 60–120 FPS and protects Electron main from `node-pty` crashes and `zsh -ilc` stalls | Offload `node-pty` into `apps/desktop/src/main/workers/pty-host.ts` and repo indexing/git-diff into a dedicated worker thread; keep `shell-path` harvesting async |
| **Zero-SCC Chunk Graph (`scc.json`) & Off-Thread Syntax Workers** | Stops circular ESM init bugs and streaming syntax jank | Enforce zero multi-chunk cycles in `web/` Vite build and keep TextMate/Shiki highlighting in a dedicated Web Worker |
| **Calm Multi-Mode Shell & 6-Template IA** (`44px` quiet chrome, `260px ↔ 64px` icon rail, `[Chat \| Code]` switcher, `8px` split-pane hit targets, searchable Settings) | Directly closes the biggest everyday UX feel gap identified in our Nov 27 gap analysis | Implement `64px` collapsed rail, `<` `>` history nav, `[Chat \| Code]` mode switch, `8px` grab handle, and searchable Settings modal in `web/src/ui/` |
| **Transparent Child `WebContentsView` Find-in-Page (`⌘F`) & Work-Area-Clamped Quick Entry** | `<1 ms` Find toggle without DOM reflow; Quick Entry never clips off-screen on multi-monitor setups | Mount a hidden child `WebContentsView` for `⌘F`; port `"Skooching"` work-area clamping + relative monitor coords to Quick Entry |
| **Streaming WASM HTML Rewriter (`lol-html`) for Sandboxed Artifacts** | Safely renders live HTML/React/Mermaid/Chart artifacts offline with strict CSP | Serve artifacts over `oa-artifact://` rewritten off-thread via `lol-html` WASM + bundled offline Chart/Mermaid libs |
| **5 Hard Safety Refusal Rules for Computer Use** (`app-cu-helper`) | Mandatory baseline before shipping any OS click/type automation | Enforce `secure_input_active`, `user_actively_typing`, `hit_test_foreign_pid` / modal-sheet occlusion, `off_space_containment_unverifiable`, and isolated consent modal (`localExecConsent`) |
| **User-Space VM Networking (`usernet.node` / gVisor)** | Enables sandboxed Linux VM execution (Cowork equivalent) without root `vmnet` privileges | Pair Apple `Virtualization.framework` / Linux container sandbox (`web/src/sandbox/`) with user-space `gvisor-tap-vsock` egress proxy |

### 1.3 What to Deliberately Skip
- **Do NOT ship a `214 MB` duplicate offline frontend ASAR (`ion-dist.asar`) separate from `apps/desktop/` renderer:** `apps/desktop/` already embeds `web/` cleanly via `electron-vite`.
- **Do NOT use proprietary Anthropic fonts or copy brand assets.**
- **Do NOT maintain two competing Electron apps:** Consolidate cleanly onto `apps/desktop/` + `web/` rather than letting `~/work/opendesktop/` fork into a parallel product.

---

## 2. What to Salvage vs. Retire from `~/work/opendesktop`

`~/work/opendesktop` (`7,491` LOC, uncommitted) served its purpose as a fast 4-hour clean-room proof-of-concept. Rather than shipping it as a second Electron binary, salvage its cleanest pieces into `openagents`:

| `~/work/opendesktop` Asset | Verdict | Action |
| --- | --- | --- |
| **`packages/openagents-sdk`** (`OpenAgentsClient`, `OpenAgentsTransport`, `ContentBlock`, `StreamEvent`, `exportMarkdown`, `truncate`, `HttpTransport` SSE) | **Salvage / Align** | Use as the clean external TypeScript client shape (or thin facade over `@opencode/sdk/effect` + `/api/v1/*`) for third-party developers embedding OpenAgents |
| **`electron/main.ts` ergonomics** (`window-state.json` persistence, `Cmd+Shift+Space` Quick Launch, macOS template Tray, `File → New Window`, `webContents.findInPage`, `dialog:save-markdown` / `save-file`) | **Port to `apps/desktop/src/main/`** | Port each native Electron capability into `apps/desktop/src/main/` behind Effect-typed IPC schemas and tiered preloads |
| **UI ergonomics (`ArtifactPane` version switcher `v1..vN`, `CommandPalette` live Git diff action, `FindBar`, `Composer` paste/drop image lightbox, `Think` + Response Style pills, 4-tab Settings)** | **Port into `web/src/ui/` (`@effect/ui`)** | Recreate using OpenAgents' `@effect/ui` components rather than raw React 19 + `app.css` |
| **`MockTransport`, one-shot `workspace:exec` `TerminalPane`, non-spawning `McpModal`, monolithic `preload.ts`** | **Retire** | Replaced by real `@opencode/sdk/effect`, real `node-pty` worker, real OpenAgents MCP runtime (`web/src/mcp/`), and tiered preloads |

---

## 3. Phased Full-Recreation Checklist (`apps/desktop/` + `web/`)

Use this ordered checklist to bring OpenAgents Desktop (`apps/desktop/` + `web/`) to full functional and ergonomic parity with Claude Desktop `18.19841.1`—and surpass it with local Psionic ML and multi-provider orchestration:

### Phase 0 — Electron Foundation, Cold Start & Security Spine (`apps/desktop/`)
- [ ] Split `apps/desktop/src/preload/` into least-privilege tiers: `main` (full app), `quick` (Quick Entry), `find` (transparent child `WebContentsView`), `artifact` (`oa-artifact://`), `mcp-app` (`oa-mcp-app://`, top-frame + `256 KiB` cap), and `consent` (isolated local-exec approval).
- [ ] Replace ad-hoc IPC strings with Effect `Schema`-typed RPC contracts shared by `main` and `preload`.
- [ ] Add `opacity: 0` anti-flash `BrowserWindow` boot + persisted `bootFrameLayout` / `bootPlaceholderColors` in `desktop.db` + `window-state.json` multi-display bounds clamping.
- [ ] Enable `ElectronAsarIntegrity` + downgrade guard + off-thread `shell-path` harvesting + `stall-sampler` event-loop watchdog.
- [ ] Add macOS `NSVisualEffectView` (`.sidebar`) optional vibrancy toggle and template `TrayIconTemplate{,@2x,@3x}.png` with live USD credit / session status.

### Phase 1 — Calm Shell, Mode Switcher & Atomic UI Parity (`web/src/ui/`)
- [ ] Implement the **6 structural Templates (`T1–T6`)** cleanly in `@effect/ui`: Two-Column, Three-Column Split (`8px` grab handle), Catalog Directory (Projects, Artifacts, Scheduled Tasks, Plugins/Skills), Searchable Settings Master-Detail (`T4`), Floating Overlay (`T5`), and Modal Dialog (`T6`).
- [ ] Upgrade window chrome to **`44px` quiet titlebar**, `<` `>` navigation history arrows, **`[Chat | Code]`** (plus future **`Cowork`**) mode pill, and **`260px ↔ 64px` collapsed icon rail** with `28px` scroll edge fades (`--df-ease-out`).
- [ ] Implement composer polish: upward growth to `240px`, double-ring elevation (`--shadow-panel`), inline image/file attachment tray + lightbox, Extended Thinking + Response Style toggles, Edit & Resend / Regenerate (`truncate`), and `⌘K` conversation outline jump.
- [ ] Ensure off-thread Web Worker syntax highlighting (`pierre`/Shiki/TextMate) and enforce `0` multi-chunk SCCs in the `web/` production build.

### Phase 2 — Auxiliary Windows & Instant System Presence (`apps/desktop/`)
- [ ] Ship global **Quick Entry** overlay (`Option` double-tap or `Cmd+Shift+Space`) with dynamic `display.workArea` clamping and per-monitor relative position memory.
- [ ] Ship `<1 ms` **Find-in-Page (`⌘F`)** mounted as a pre-warmed transparent child `WebContentsView` (`#00000000`).
- [ ] Support `Cmd+Shift+N` independent multi-window sessions and Markdown/Artifact native export dialogs (`dialog:save-markdown`, `dialog:save-file`).

### Phase 3 — Sandboxed Artifacts, Rich File Viewer & MCP Apps
- [ ] Implement `oa-artifact://` served through an off-thread `lol-html` WASM rewriter worker with bundled offline Chart.js / Grid.js / Mermaid libraries and version switcher (`v1..vN`, Preview / Diff / Raw).
- [ ] Add local multi-format File Viewer (`.docx`, `.pptx`, `.pdf`, `.xlsx`, unified Git diffs) and Chromium `printToPDF` export.
- [ ] Implement `oa-mcp-app://` isolated third-party MCP App frames matching `mcpAppView.js`'s strict security contract.
- [ ] *(Optional)* Add standalone Artifact `.app` packager equivalent to `artifact-app-installer`.

### Phase 4 — Code Mode Worker Fleet & Mobile Preview
- [ ] Move interactive terminals into an isolated `pty-host` worker (`node-pty` 6-command RPC: `spawn`, `write`, `resize`, `kill`, `ping`, `shutdown`) with real ANSI/VT100 rendering.
- [ ] Isolate repo content search, Git hunk staging/commit/discard, and JSONL transcript indexing into dedicated worker threads.
- [ ] Wire Git worktree lifecycle tracking (`git-worktrees.json`) and clean `SSH_ASKPASS` handling for GUI Git operations.
- [ ] Bridge OpenAgents' existing iOS Simulator pane (`oasim`) cleanly into the Code Mode right split pane.

### Phase 5 — Sandboxed Autonomous Execution (Cowork VM) & Safe Computer Use
- [ ] Pair `web/src/sandbox/` with an optional macOS `Virtualization.framework` Linux micro-VM (`VirtioFS` selective mounts with secret-dotfile `hideJson` filtering) and user-space `gvisor-tap-vsock` egress proxy (no root `vmnet` required).
- [ ] Bundle first-party document/design skills (`docx`, `pdf`, `pptx`, `xlsx`, `frontend-design`) and one-click `.mcpb` / extension installation.
- [ ] If adding OS-level Computer Use, ship it strictly out-of-process with **all five `app-cu-helper` safety refusal invariants** (`secure_input_active`, `user_actively_typing`, foreign-window/modal occlusion hit-test, Space containment check, and isolated consent modal) plus a visible `sessionHalo` border indicator.
