# Claude Desktop: Full Systems, UI/UX & Clean-Room Recreation Dossier

Audited **2026-12-02** against the live installed macOS bundle, prior multi-chapter reverse-engineering baselines, and the clean-room `opendesktop` Electron prototype:

- **Live installed application (`18.19841.1`):** `/Applications/Claude.app` (`com.anthropic.claudefordesktop`, build commit `8de9990d09702d40816f7eba4cbf8cdb52d52f5b`, built `2026-12-01T20:30:05.000Z`, Electron `45.4.1`, `669 MB` on disk, arm64-only)
  - `Contents/Resources/app.asar`: `108 MB` (`1,984` files, `854` Vite/Rolldown chunks, `21` preload/window entrypoints, `9` dedicated worker processes)
  - `Contents/Resources/ion-dist.asar`: `214 MB` (`7,742` files, `7,121` JS chunks, `120,625` import edges, `0` multi-chunk SCCs enforced by `scc.json`)
  - `Contents/Resources/app.asar.unpacked`: `48 MB` (`swift_addon.node`, `computer_use.node`, `usernet.node`, `claude-native-binding.node`, `node-pty`, `github-mcp-server`, `office365-mcp`)
  - `Contents/Resources/smol-bin.arm64.img`: `27 MB` (bootable Cowork Linux micro-VM image) + live `~/Library/Application Support/Claude/vm_bundles/claudevm.bundle/` (`rootfs.img.zst` `1.68 GB`, `initrd`, `initrd-micro`, `sessiondata.img`)
  - `Contents/Helpers/`: `10` arm64 helper binaries including `Claude iOS Sim.app`, `app-cu-helper`, `alt-tool-runner`, `artifact-app-installer`, `artifact-app-notifier`, `chrome-native-host`, `claude-ssh-askpass`, `permission-fixer`, `post-update-check`, `disclaimer`
- **Prior book baseline (`6.28899.6` / live Retina atlas `7.37095.0`):** `~/work/cc/book-desktop/` (*Reverse Engineering Claude Desktop*, 14 chapters + Appendix A, 21,100 words, 19 Retina screenshots captured Nov 2026, universal `972.52 MB`, Electron `45.3.3`)
- **Clean-room Electron prototype (`opendesktop`):** `/Users/christopherdavid/work/opendesktop` (`7,491` source LOC across `39` files, built `2026-12-01` in OpenAgents Desktop conversation `5682732c-2730-4995-bb41-88797e5a06bb` / `ses_dcd248d45ffe3J22lqNjxHiXRr`, targeting `@openagentsinc/sdk`)

---

## Main Findings

1. **Claude Desktop is four fused desktop products inside one Electron 45 shell—not a wrapper around `claude.ai`.**
   It combines: (a) a `214 MB` offline Ion web client (`ion-dist.asar`) served over `app://` with `0` strongly connected chunk cycles (`scc.json`), (b) an `854`-chunk Electron host managing `21` least-privilege preloads and `9` background worker processes, (c) a local developer & agent runtime (bundled `claude-code` `2.1.334`, `node-pty`, Git/diff indexers, bundled native GitHub & Office 365 MCP servers, `.dxt`/`.mcpb` extensions, and an embedded `Claude iOS Sim.app`), and (d) a Linux micro-VM (`Virtualization.framework` + `usernet.node` gVisor networking) paired with an out-of-process Rust Computer Use engine (`app-cu-helper`).

2. **Between `6.28899.6` (Nov 20) and `18.19841.1` (Dec 1), Anthropic stripped x86_64 from the macOS bundle and expanded local VM/App/Simulator capabilities.**
   - Disk footprint fell from **`972.52 MB` → `669 MB`** (`-31%`) by shipping arm64-only binaries, arm64-only V8 `.jsc` compile caches, and dropping `smol-bin.x64.img`.
   - Added **`usernet.node` (`10.26 MB`)** inside `@ant/claude-swift/build/Release/` (gVisor user-space networking matching `gvisorMacAddress` in `claudevm.bundle`) so Cowork VM egress works cleanly without privileged `vmnet` entitlements.
   - Removed `slackWatch` from `@ant/claude-swift` (now **19 lazy Swift modules** vs. 20 in `6.28899.6`), expanded `.vite/build/` from `707` → `854` chunks, and expanded `ion-dist.asar` from `6,848` → `7,742` files (`18` dedicated Web Workers).

3. **Security and cold-start performance are built on four hard architectural boundaries.**
   - **Pre-compiled V8 bytecode (`compile-cache/*.arm64.jsc`):** `launcher.js` hooks `Module._extensions[".js"]` with `columnOffset: -PREFIX.length` to load `~8.9 MB` of precompiled V8 snapshots (`index.pre.js`, `index.chunk-*`, `managedConfigSchemas.js`) before `app.whenReady()`.
   - **21-preload least-privilege matrix + `$eipc_message$` codegen:** The main Ion view (`mainView.js`, `325 KB`) gets 19 `contextBridge` globals; untrusted MCP App frames (`mcpAppView.js`, `1,101 B`) get only `window.mcpAppBridge`, locked to `window.self === window.top && protocol === "claude-mcp-app:"` with a hard `256 KiB` string cap. All IPC uses UUID-scoped `$eipc_message$` channels across `30` service namespaces.
   - **Synchronous boot-config injection + `opacity: 0` first-paint gate:** Main passes `--desktop-managed-config` and `--desktop-boot-placeholder` via `webPreferences.additionalArguments`, opens `BrowserWindow` at `opacity: 0` with warm pre-hydration backdrop (`#FCFCFB` light / `#151515` dark), and reveals atomically on first commit.
   - **Hard OS safety refusals in `app-cu-helper`:** Before synthesizing background input via SkyLight (`SLEventPostToPid` / `focusWithoutRaise`), the Rust daemon refuses on `secure_input_active`, `user_actively_typing`, `hit_test_foreign_pid`, `sheet_or_modal_on_target_window`, or `off_space_containment_unverifiable`.

4. **Its visual calm comes from a disciplined `@ant/cds` + Desktop Frame (`--df-*`) token system and a 6-template, 23-screen atomic hierarchy.**
   Every surface is defined in warm-hue HSL triplets (`--bg-100` `#FAF9F5` light / `#262624` dark, `--bg-200` `#F5F4ED` / `#1F1E1D`, `--accent-brand` `#D97757`), `185` `--df-*` frame layout/motion tokens (`--df-ease-out: cubic-bezier(.32, .72, 0, 1)`, `--cds-scroll-fade-size: 28px`), double-ring composer elevation (`--shadow-panel`), and a `44px` quiet titlebar + `260px ↔ 64px` native `sidebarGlass` rail. All `23` screens (`17` main + `6` auxiliary) compose `24` Atoms, `32` Molecules, `26` Organisms, and `6` structural Templates.

5. **Artifact rendering and local tools run through isolated engines, never inline in the chat DOM.**
   - **Artifacts** run in `resources/frame/` + `frame-local-worker` (`html_rewriter_bg.wasm` via `lol-html`) over `cowork-artifact://`, ship offline Chart.js `4.5.0` / Grid.js `5.0.2` / Mermaid `11.17.2`, and can be packaged into standalone macOS `.app` wrappers via `artifact-app-installer`.
   - **Code Mode** offloads blocking work to `ptyHostWorker`, `fileIndexWorker`, `transcriptSearchWorker`, `shellPathWorker`, and `emulatorGrpcWorker` (`Claude iOS Sim.app` over `claude-simulator://`).
   - **Extensibility** combines `nodeHost.js` / `directMcpHost.js`, pre-unpacked `github-mcp-server` & `office365-mcp` (MSAL native), `.dxt`/`.mcpb` Desktop Extensions, `chrome-native-host`, and `7` always-on bundled skills (`docx`, `pdf`, `pdf-reading`, `pptx`, `xlsx`, `frontend-design`, `draft-design-system`).

6. **The Dec 1 `~/work/opendesktop` prototype proved a clean-room UI shell in 4 hours, but remains an uncommitted mock-first demo.**
   Built across 5 rapid milestones (`7,491` LOC: `@openagentsinc/sdk` `1,528` LOC + Electron 35 + React 19 desktop `5,850` LOC), OpenDesktop already has a real warm light/charcoal dark shell, `Cmd+Shift+Space` Quick Launch, tray icon, `window-state.json`, multi-window, native `findInPage`, `workspace:exec`, `git-status`/`git-diff`, file browser, Markdown/Artifact export, and an `HttpTransport` SSE client—**but** defaults to `MockTransport`, has `0` git commits, uses one-shot `exec` instead of a PTY, persists MCP JSON without spawning MCP servers, lacks tiered preload isolation, and duplicates our canonical `apps/desktop/` + `web/` (`@effect/ui` + `@opencode/sdk/effect`) stack.

7. **Full clean-room recreation for OpenAgents should merge Claude Desktop's UX/isolation craft onto OpenAgents' canonical stack—without copying proprietary IP.**
   Keep OpenAgents' architectural advantages (`apps/desktop/` Electron + `web/` Apache-2.0 `@effect/ui` + `@opencode/sdk/effect` + Convex sync + Psionic local Metal/CUDA/TPU inference + open fonts like Geist/Inter/Newsreader), adopt Claude Desktop's security/UX invariants (tiered preloads, typed IPC codegen, `opacity: 0` boot, `64px` icon rail, `[Chat | Code]` mode switch, `WebContentsView` Find-in-Page, work-area-clamped Quick Entry, WASM artifact frame sandboxing, and `app-cu-helper`-grade safety refusals), and fold the best ergonomics from `~/work/opendesktop` into `apps/desktop/` and `web/`.

---

## High-Level Process & Layer Architecture

```mermaid
flowchart TB
    L7["Layer 7: Auxiliary Windows & System Integration (Quick Entry, Find-in-Page, Buddy BLE, About, Tray, Settings)"]
    L6["Layer 6: Local Agent Runtimes (Code Mode 5 Workers + Claude iOS Sim, Cowork VM + usernet.node, app-cu-helper, MCP/.dxt)"]
    L5["Layer 5: Interactive Surfaces (ion-dist.asar 7,121 chunks + 18 Web Workers, Artifacts Frame WASM, File Viewer, MCP Apps)"]
    L4["Layer 4: Window Chrome & Shell Layout (44px Frameless Chrome, Mode Pill, 260px/64px sidebarGlass Rail, 6 Templates)"]
    L3["Layer 3: Design System (@ant/cds HSL Tokens, 185 --df-* Frame Tokens, 4 Variable Fonts + Accessibility/CJK Fallbacks)"]
    L2["Layer 2: IPC Spine & Preload Isolation (21 Least-Privilege Preloads, 30 $eipc_message$ Namespaces, Custom URI Schemes)"]
    L1["Layer 1: Native Bridges & Helpers (swift_addon.node 19 groups, computer_use.node, usernet.node, claude-native, node-pty, 10 Helpers)"]
    L0["Layer 0: Bundle & Cold Start (Electron 45.4.1, launcher.js, V8 .jsc compile-cache, ASAR SHA-256 Integrity, Squirrel)"]

    L0 --> L1 --> L2 --> L3 --> L4 --> L5 --> L6 --> L7
```

---

## Reading Guide

| File | Focus |
| --- | --- |
| [`01-bundle-boot-and-process-topology.md`](01-bundle-boot-and-process-topology.md) | Physical bundle breakdown (`18.19841.1` vs `6.28899.6`), 4-stage cold-start & V8 `.jsc` bytecode loader, ASAR integrity, custom URI schemes, `Info.plist` entitlements/document types, and `~/Library/Application Support/Claude/` disk state schemas. |
| [`02-native-bridges-helpers-and-ipc-spine.md`](02-native-bridges-helpers-and-ipc-spine.md) | `@ant/claude-swift` (19 lazy Swift modules), `computer_use.node`, `usernet.node` (gVisor), `@ant/claude-native` (Rust NAPI-RS), all 10 `Contents/Helpers/*` binaries, the 21-preload least-privilege matrix, and all 30 `$eipc_message$` namespaces. |
| [`03-design-system-chrome-and-atomic-ui.md`](03-design-system-chrome-and-atomic-ui.md) | Verbatim `@ant/cds` Light/Dark HSL palettes, `--df-*` frame tokens, typography & clean-room font rules, window chrome/sidebar/composer/canvas pixel specs, 18 Ion Web Workers, and the full Atomic Design Taxonomy (`24` Atoms, `32` Molecules, `26` Organisms, `6` Templates, `23` Screens). |
| [`04-artifacts-file-viewer-and-auxiliary-windows.md`](04-artifacts-file-viewer-and-auxiliary-windows.md) | Sandboxed MCP Apps (`mcpAppView.js`), Artifact Frame Runtime (`resources/frame/` + `html_rewriter_bg.wasm`), Standalone Artifact `.app` installer, Local File Viewer (`word`/`slides`/`turns` + PDF export), and the complete Auxiliary Window Matrix. |
| [`05-code-mode-cowork-vm-computer-use-and-mcp.md`](05-code-mode-cowork-vm-computer-use-and-mcp.md) | Code Mode's 5 workers + `Claude iOS Sim.app`, Cowork Linux VM (`CoworkVMManager`, `smol-bin.arm64.img`, `claudevm.bundle`, `usernet.node`), Computer Use (`app-cu-helper` + 5 hard safety refusals), MCP runtime, `.dxt`/`.mcpb` extensions, 7 bundled skills, Chrome bridge, and `ion-dist.asar`. |
| [`06-opendesktop-clean-room-prototype.md`](06-opendesktop-clean-room-prototype.md) | Complete audit and summary of `~/work/opendesktop` (`7,491` LOC) and the Dec 1 OpenAgents conversations (`5682732c-2730-4995-bb41-88797e5a06bb` & `0401224a-bd85-493b-965e-019dbeaa150d`): `@openagentsinc/sdk`, Electron shell, 13 React components, and honest real-vs-mock gap table. |
| [`07-full-recreation-blueprint-and-openagents-roadmap.md`](07-full-recreation-blueprint-and-openagents-roadmap.md) | Actionable clean-room recreation blueprint mapping Claude Desktop + Cursor + Claude Code + OpenDesktop lessons onto OpenAgents' canonical `apps/desktop/` + `web/` (`@effect/ui` + `@opencode/sdk/effect` + Convex + Psionic) stack, with a phased implementation checklist. |
| [`08-css-design-tokens-and-exact-rules.md`](08-css-design-tokens-and-exact-rules.md) | Exact verbatim CSS custom properties & rules from `18.19841.1` `ion-dist.asar` (35-step `--cds-gray-*`, 10-step `--cds-alpha-*`, `--cds-font-size-*`/`--cds-leading-*`, Retina `--cds-ring-hairline`, `--shadow-panel`, 5-ring `--cds-focus-halo-steps`, 136 `@keyframes` incl. zero-JS scroll-driven fades, `.dframe-*`/`-electron-corner-smoothing`, and OpenDesktop's clean-room `app.css`). |
| [`09-component-specs-anatomy-and-states.md`](09-component-specs-anatomy-and-states.md) | Complete catalog of all **84 official `[data-cds=...]` components** and **22 `[data-cds-part=...]` slots** in `18.19841.1`, plus deep DOM, CSS, keyboard state-machine, and React prop specs for the 14 core desktop components. |
| [`10-prosemirror-tiptap-composer-deep-dive.md`](10-prosemirror-tiptap-composer-deep-dive.md) | Complete 100%-detail dissection of Claude Desktop's Tiptap v3 / ProseMirror composer (dual `classic` vs. `marlin` arm, 9 Anthropic-patched packages, all 71 custom extensions, exact 12-layer paste/anti-forgery pipeline, 8 inline atomic chip schemas with two-stage Backspace, non-destructive `typedEmphasis`, IME/Chrome bug workarounds, `[data-text-notch]` CSS `shape-outside`, all 81 verbatim editor CSS rules, plus strategic analysis of why Anthropic is migrating toward `marlin` and the concrete `effect/ui` decision matrix for OpenAgents). |

---

## Related Research in This Repository

- **Claude Code Architecture Book (25 chapters + 3 appendices):** [`../../../books/claude-code/README.md`](../../../books/claude-code/README.md) — covers the agent loop, tool contract, 5-layer compaction, permissions, hooks, MCP, subagents, swarms, and Ink TUI that Claude Desktop embeds under `claude-code/2.1.334`.
- **Cursor 3.31 & Gemini 4 Neon Audit:** [`../cursor/README.md`](../cursor/README.md) — complementary audit of Cursor's OTA agent harness, KV-cache invariants, dynamic tool catalog, and Gemini 4 Neon thought signatures.
- **Claude iOS UI Research:** [`../claude-ios/screen-index.md`](../claude-ios/screen-index.md) and [`../claude-ios/component-inventory.md`](../claude-ios/component-inventory.md) — companion mobile screen/component inventory.
- **Earlier OpenAgents Desktop vs. Claude Desktop Gap Analysis (Coax Native era, Nov 27):** [`../../audits/2026-11-27-openagents-desktop-vs-claude-desktop-gap-analysis.md`](../../audits/2026-11-27-openagents-desktop-vs-claude-desktop-gap-analysis.md) and [`../../coder/claude-desktop-parity-process.md`](../../coder/claude-desktop-parity-process.md).
- **External Book Manuscript (on disk, Nov 27 baseline + 19 Retina screenshots):** `~/work/cc/book-desktop/` (`README.md`, `chapters/00–13`, `appendices/A-visual-screen-atlas.md`, `assets/screenshots/`).
