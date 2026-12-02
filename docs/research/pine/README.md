# Pine (`pmndre/pine` v0.74.0): Full Architecture, Security, UI & Remote-Pairing Audit

Audited **2026-12-02** via static source-level inspection of a local clone of [`github.com/pmndre/pine`](https://github.com/pmndre/pine) (MIT License, by Paul Henschel / Poimandres):

- **Exact audited snapshot:** branch `next`, tag **`v0.74.0-next.4`**, commit `75e67b4d60a48bfdc8a78d86cdaf1297c1e0d354` (`2026-12-02T19:40:25Z`, `657` commits since initial commit `f2306a4` on `2026-11-11`)
- **Codebase footprint (`~209,800` non-lockfile text LOC across `1,000+` tracked files):**
  - **`src/` (`48,838` LOC, `111` files):** Event-driven multi-agent daemon on Node `>= 24` (native type-stripping, TypeScript `7.0.2`), `@earendil-works/pi-coding-agent` `^1.6.1`, `@earendil-works/pi-mcp` `^1.6.1`, `@earendil-works/pi-tui` `^1.6.1`, `node:sqlite` WAL store, `23` event source adapters, `SlotBook` KV-cache paging, macOS/Linux OS sandboxing, `/swarm`, `/goal`, `/undo`, worktrees, BM25 manual, and Kitty-graphics TUI + voice helpers
  - **`desktop/` (`66,406` LOC, `362` files):** Electron `45.5.0` shell (`desktop/electron/`, `23` files incl. `access/` P2P SSH/WebRTC host & `browser-host.ts`) + React `19.3.1` / Tailwind CSS `4.3.5` / `@base-ui/react` `^1.9.0` / `shadcn` `base-nova` renderer (`desktop/src/`, `204` files) + Storybook visual matrix
  - **`mobile/` (`22,118` LOC, `214` files):** Capacitor `8.6.3` wrapper around `desktop/src/` for iOS (`Pine Remote` on App Store + TestFlight) and Android (APK + Google Play AAB), backed by mirrored native cores (`mobile/core/` Kotlin + `mobile/ios-core/` SwiftPM on `swift-nio-ssh` + `libdatachannel`/`libwebrtc`) pinned by `14` cross-language conformance vector files (`mobile/cases/`)
  - **`web/` (`8,697` LOC, `69` files):** Zero-install browser client (`pine-main.drcmda.workers.dev`) running `desktop/src/` inside an opaque-origin `sandbox="allow-scripts"` iframe + Cloudflare Worker (`web/relay/`) hosting `/ssh` WebSocket-to-TCP relay & `/meet/` zero-storage hibernating Durable Object signaling
  - **`mcp/` (`6,685` LOC, `10` files) + `extension/` (`622` LOC, `9` files):** Bundled first-party MCP servers (`web`, `browser`, `chrome`, `computer` + native Swift/C#/Python OS helpers, `commands`, `render`) and Chrome/Brave/Edge Manifest V3 extension
  - **`baseline/` (`4,546` LOC, `25` files) + `test/` (`30,919` LOC, `89` files) + `docs/` (`10,522` LOC, `57` files) + `AGENTS.md` (`161 KB`, `1,602` lines):** `59`-check Pi SDK baseline suite, end-to-end daemon/app/mobile/web test suites, `9` Architecture Decision Records (`docs/adr/`), and `16` formal security invariants

---

## Main Findings

1. **Pine turns a coding agent into an always-on reactive daemon—and solves local-model KV-cache engineering better than most commercial IDEs.**
   Built by embedding `@earendil-works/pi-coding-agent` in-process (`50` concurrent sessions = `54 ms` / `~8 MB` RSS vs. `120 MB` per subprocess), Pine adds a persistent WAL-mode `node:sqlite` bus (`events`, `state`, `kv`, `tasks`, `boards`, `board_items`) driven by `23` built-in event source adapters, cron/interval/startup schedules, and a coalescing router (`debounceMs` / `throttleMs` coalesce up to `20` events without dropping any). Like Cursor `3.31`, Pine freezes system prompts, tool ordering, and turn-0 `<instructions>` (`prefix:<agent>:<key>`) for KV-cache stability—then goes further for **local `llama.cpp` servers**: collapsing `81` tools (`~21,000` tokens) into `25` typed-argument **tool families** (`~11,500` tokens, cutting local-model argument errors from `10% -> 0/74`), pre-warming idle slots (`WARM`), tracking foreign clients (`OTHER`), and **paging evicted conversations (`>= 2,048` tokens) to disk** via `POST /slots/<n>?action=save`.

2. **Security is 100% deterministic provenance + OS sandboxing—zero LLM-as-judge, zero TOCTOU file races, and typed decision-model trust barriers.**
   Every tool call passes an 8-step `coreExtension` gate and deterministic 8-class `classify()` (`look`, `local`, `reach`, `send`, `tell`, `own`, `critical`, `setup`). Trust (`owner` vs. `untrusted`) tracks origin, never content; reading external content taints the session, invalidates `clean` "always" approvals, auto-pauses `bypass`, freezes instruction/skill/git-hook paths, and gates outbound sends. File tools (`read`, `write`, `edit`, `grep`, `find`, `ls`) execute **inside** macOS `sandbox-exec` or Linux `bubblewrap` (`src/sandbox-fs.ts`) so symlink swaps cannot race daemon path checks. On Linux, offline sandboxes inject a hand-assembled **10-instruction raw BPF seccomp filter on fd 9** blocking `socket(AF_UNIX)` without temp files, paired with a fail-closed `Guard` (`MAX_DIRS = 20,000`). On routes, **typed decision models** (`yesno`, `choice`, `score` via TypeSafe Jev / Pinecone / local servers; ADR-0006) act as an information-flow bottleneck that prevents untrusted text from smuggling prompt injections into downstream routing decisions.

3. **Autonomous `/swarm` and `/goal` loops enforce owner-only control and anti-injection channel breaks.**
   Neither `/goal` nor `/swarm` has an agent tool—only the owner starts, pauses, resumes, or clears them via the Control API. In `/goal`, the judge emits one line (`MET` / `CONTINUE` / `BLOCKED`) and **its reason is shown to the owner and never fed back into the agent's prompt**. In `/swarm`, work coordinates on SQLite `boards` with atomic claims auto-released on task end and per-item taint propagation; once all tasks finish and the lead answers, Pine automatically dispatches an independent checker sub-agent (`MAX_CHECKS = 2`) that did none of the work to verify the final answer against both the original objective and any mid-run user clarifications (`Swarm.told`).

4. **Its "One Page, Three Hosts" remote architecture achieves zero-trust mobile & browser access with no open LAN ports and no cloud data relay.**
   The exact same React 19 UI (`desktop/src/`) runs inside Electron (`desktop/`), an opaque-origin `sandbox="allow-scripts"` browser iframe (`web/`), and Capacitor on iOS & Android (`mobile/`). The daemon stays strictly on `127.0.0.1` (`Rule 10`); the page never holds the bearer token or SSH key. For remote access (ADR-0004 & ADR-0005), Pine Desktop runs a pure-JS **restricted `ssh2` server** (`desktop/electron/access/server.ts`) inside Electron that refuses shells/PTYs/SFTP and allows **only** two operations: answering `remoteCommand()` with the daemon's loopback service line and opening `direct-tcpip` channels to that exact loopback port. That SSH stream rides directly over a P2P **WebRTC DataChannel** (`node-datachannel` on Desktop/iOS, 16 KB-page-aligned Google `libwebrtc` on Android), signaled through a zero-storage, zero-log **Cloudflare Durable Object** (`/meet/`) with Ed25519 challenge-response (`pine-meet-v1`), QR fragment links (`#pair=<id>.<code>`), and `_pine._tcp` mDNS nearby discovery using 5-minute rotating nonces and 4-digit visual confirmation. `14` shared JSON conformance tables (`mobile/cases/`) lock the Kotlin and Swift native cores in lockstep.

5. **The desktop UX pairs radical shadcn/Base UI stock discipline with a VS Code color-theme compiler, live `WebContentsView` agent browser, and sandboxed programmable Views.**
   Instead of maintaining a bespoke component library, Pine adopts stock **Base UI + shadcn (`base-nova`) + Tailwind v4** (`50` untouched `components/ui/` primitives + `29` compositions, zero Radix). Any standard VS Code color theme JSON (`13` bundled, default `pmndre`) is compiled daemon-side (`src/theme-colors.ts`) into `75` validated hex/style roles driving UI chrome, CodeMirror 6 (`--code-*`), Shiki markdown, and xterm.js (`--term-*`) with automatic OKLCH-chroma accent selection and iterative WCAG `4.5:1`/`3.0:1` contrast repair. Pine overlays the agent's Playwright browser directly as isolated `WebContentsView` tabs in the side pane (`browser-host.ts`), offers a plain `<Textarea>` + Base UI `Combobox` composer (with draft stash, quote chips, secret-card guard, and local voice dictation), runs user/agent TypeScript **Views** (`office.ts`, `overview.ts`, `workshop.ts`) stripped via Node 24's `stripTypeScriptTypes` inside a `connect-src 'none'` iframe fed an allow-listed privacy-scrubbed topology snapshot, and ships a full Kitty-graphics terminal UI (`src/tui/`).

6. **First-party MCP servers and self-compiled native helpers eliminate heavy native addon toolchains.**
   Rather than shipping opaque binaries for every OS feature, Pine compiles tiny single-file native helpers on demand (or prebuilds them into the desktop bundle): `mcp/computer.swift`, `src/sources/system.swift`, and `src/tui/voice.swift` via `swiftc` (embedding an inline `Info.plist` via `-sectcreate __TEXT __info_plist`); `.cs` equivalents via Windows' built-in `.NET 4 csc.exe`; and Python/X11 + `whisper.cpp` on Linux. Its `mcp/browser.ts` wraps `@playwright/mcp` behind a DNS-rebinding-safe forward proxy with `NO_WAY_AROUND` Chromium flags (`--disable-quic`, `--webrtc-ip-handling-policy=disable_non_proxied_udp`, `--host-resolver-rules`) and seamlessly hands off to the owner's real Chrome/Brave/Edge via an MV3 extension confined to a `pine · <name>` tab group.

7. **Because Pine is MIT-licensed and solves orthogonal problems to Cursor and Claude Desktop, it is a goldmine for OpenAgents.**
   Where Cursor `3.31` masters cloud KV-cache harnesses and Claude Desktop `18.19841` masters Electron multi-preload hardening and Linux micro-VMs, Pine fills the exact missing pillars for OpenAgents (`apps/desktop/`, `apps/web/`, `apps/ios/`, `apps/android/`, `packages/{ui,agent,voice}/`, `psionic/`, `coder/tui/`): local inference slot paging (directly applicable to `psionic/`), reactive event sources + typed decision-model routing, OS-enforced sandboxed file tools + BPF `AF_UNIX` confinement, P2P WebRTC-over-SSH desktop↔mobile pairing with cross-language conformance vectors, BM25 self-documentation search, and live-following file editors + sandboxed dashboard Views.

---

## System Topology

```mermaid
flowchart TD
    subgraph Clients["One Page (desktop/src — React 19 + Base UI + shadcn + Tailwind v4) & TUI"]
        EL["Pine Desktop (Electron 45.5)\nmain.ts (Token Holder) + preload.ts (55 RPCs)\nWebContentsView Agent Browser + node-pty"]
        WEB["Web Client (pine-main.drcmda.workers.dev)\nTop Bridge (IndexedDB WebCrypto Ed25519)\n+ Opaque-Origin Sandboxed Iframe"]
        MOB["Pine Remote (Capacitor 8 — iOS & Android)\nPineCore (Swift NIO-SSH + libdatachannel)\nmobile/core (Kotlin + libwebrtc) + 14 cases/"]
        TUI["Terminal UI (src/tui/ — pi-tui)\nKitty Graphics + Half-Block + Local Voice"]
    end

    subgraph Signaling["Zero-Storage Edge & Local Discovery"]
        CF["Cloudflare Worker (web/relay/)\n/meet/ Hibernating Durable Object (0 storage)\n/ssh WebSocket->TCP Relay (20/min, public IP only)"]
        MDNS["Bonjour / mDNS (_pine._tcp)\nPort 9 Discard + 5m Rotating Nonce"]
    end

    subgraph Access["In-Process Restricted SSH Access Host (desktop/electron/access/)"]
        SSHS["createAccessServer (pure-JS ssh2)\nEd25519 Only · No Shell/PTY/SFTP\n1) remoteCommand()  2) direct-tcpip -> daemon"]
        RTC["node-datachannel WebRTC Peer\n(+ Optional Owner-Only TURN)"]
    end

    subgraph Daemon["Pine Core Daemon (Node >=24 + 127.0.0.1 Control API)"]
        HTTP["HttpServer (src/http.ts)\nBearer Token + /events/stream SSE + /hook/*"]
        DB[("data/pine.db (node:sqlite WAL)\nevents | state | kv | tasks | boards | board_items")]
        SRC["SourceHost (23 Built-in Source Types)\nLazy Start/Stop + Scheduler (timers.ts)"]
        RTR["Router (src/router.ts)\nDebounce/Throttle Batching -> set / call / ask / run"]
        DEC["Decision Models (src/decisions.ts)\nTypeSafe Jev / Pinecone / Local (yesno/choice/score)"]
        AM["AgentManager (src/agents.ts)\npi AgentSessionRuntime + 8-Step Policy Gate\nTyped Tool Families (catalogue.ts) + SlotBook"]
        ORCH["Orchestration & Coding\nBoards · /swarm (Checker) · /goal (Judge)\nWorktrees · Snapshots (/undo) · BM25 Manual"]
    end

    subgraph Isolation["OS Sandboxing & Bundled MCP Suite"]
        SBX["OS Sandbox (sandbox-exec / bwrap + BPF seccomp)\nSandboxed File Tools (sandbox-fs.ts) + Guard"]
        MCP["Bundled MCP Servers (mcp/)\nweb | browser (Guard Proxy) | chrome + MV3 Ext\ncomputer (Swift/C#/Py) | commands | render"]
    end

    subgraph Models["Model Servers & Subscriptions"]
        LLM["Anthropic / OpenAI Codex / GitHub Copilot\nllama.cpp (Slot Pinning + Disk Paging) / vLLM / Ollama"]
    end

    EL <-->|"Loopback HTTP + 24ms Batched SSE"| HTTP
    TUI <-->|"Loopback HTTP / SSH Tunnel"| HTTP
    WEB <-->|"Signaling (<=64 msgs, 30s)"| CF
    MOB <-->|"Signaling / Nearby Nonce"| CF
    MOB -.->|"mDNS Browse"| MDNS
    EL -.->|"mDNS Announce"| MDNS
    WEB <-->|"P2P WebRTC DataChannel (SSH)"| RTC
    MOB <-->|"P2P WebRTC DataChannel (SSH)"| RTC
    RTC <--> SSHS
    SSHS <-->|"direct-tcpip 127.0.0.1"| HTTP

    SRC --> DB
    DB --> RTR
    RTR --> DEC
    RTR --> AM
    HTTP <--> DB
    HTTP <--> AM
    AM <--> DB
    AM <--> ORCH
    AM <--> SBX
    AM <--> MCP
    AM <-->|"SlotBook + Undici Timeouts"| LLM
```

---

## Reading Guide

| File | Focus |
| --- | --- |
| [`01-daemon-architecture-storage-and-pi-engine.md`](01-daemon-architecture-storage-and-pi-engine.md) | `startPine()` lifecycle, `@earendil-works/pi-coding-agent` SDK embedding + all `9` baseline gotchas (`baseline/RESULTS.md`), `pine.db` SQLite schema & retroactive `Bus.scrub()`, typed tool families (`81 -> 25` declarations), KV-prefix freeze (`steady()`), `SlotBook` local `llama.cpp` slot pinning + pre-warming + disk paging, `4`-field BM25 `manual.ts` doc search, and Control API routes. |
| [`02-event-engine-sources-schedules-and-routing.md`](02-event-engine-sources-schedules-and-routing.md) | Reactive event engine (`SourceHost`, `SourceApi`), complete catalog of all `23` built-in event sources (pull vs. push + native `system.{swift,cs}`/`D-Bus`), coalescing `debounce`/`throttle` batches (`HELD = 20`, zero dropped events), `Router` multi-step pipeline, Typed Questions & Decision Models (ADR-0006, TypeSafe Jev / Pinecone / local), and `Scheduler` (`timers.ts`) 7-day missed-run catch-up. |
| [`03-security-provenance-taint-and-os-sandboxing.md`](03-security-provenance-taint-and-os-sandboxing.md) | All `16` formal security invariants (`AGENTS.md`), `5` agent modes × `4` sandbox variants, `8`-step `coreExtension` gate, `8`-class deterministic `classify()`, `clean` vs. `tainted` approval scoping, macOS Seatbelt (`sandbox-exec` + GPU/ANE IOKit + live `log stream` `Denials`), Linux `bubblewrap` + raw `10`-instruction BPF seccomp `AF_UNIX` filter on fd 9 + fail-closed `Guard`, sandboxed file tools (`sandbox-fs.ts`), `sandbox-bin/open`, IPv6/DNS-rebinding SSRF shield (`src/net.ts`), and Windows AppContainer/WSL findings. |
| [`04-multi-agent-orchestration-boards-swarms-and-coding.md`](04-multi-agent-orchestration-boards-swarms-and-coding.md) | Delegation (`stricter()` clamping, `<name>~<level>`, `handover.ts` `give_files`), KV-prefix-preserving sub-agents, SQLite `Boards` (`boards` / `board_items`), `/swarm` coordinator + automatic independent final-answer checker (`MAX_CHECKS = 2`), `/goal` judge loop + anti-injection channel break, neutral-git worktrees (`.pine/worktrees`, `.worktreeinclude`), snapshot-backed `/undo` & `/redo`, and background process-group tracking. |
| [`05-mcp-suite-browser-chrome-extension-and-computer-use.md`](05-mcp-suite-browser-chrome-extension-and-computer-use.md) | All `6` bundled first-party MCP/helper programs (`web`, `browser`, `chrome`, `computer`, `commands`, `render`), `NO_WAY_AROUND` proxy-bypass blockers, MV3 Chrome/Brave/Edge extension confined to `pine · <name>` tab groups, cross-platform Computer Use (`computer.swift` / `computer.cs` / `computer-linux.py`) with accessibility outlines + Retina click mapping + `PINE_APP` self-refusal, and side-by-side comparison with Claude Desktop's `app-cu-helper`. |
| [`06-electron-desktop-shell-views-and-tui.md`](06-electron-desktop-shell-views-and-tui.md) | Electron `45.5.0` host (`main.ts`, `daemon.ts`, `55`-method `preload.ts`, `app://pine` + `pine-media://`, `pageCsp`/`VIEW_CSP`, `24 ms` SSE batching, multi-window drag/tear-off, shell integration hooks, `BrowserHost` live `WebContentsView` tabs, AppImage multi-call `pine` launcher), sandboxed TypeScript Views (`views.ts`, `view-state.ts` privacy scrubber, `view-frame.ts`), and the `@earendil-works/pi-tui` terminal client (Kitty graphics + half-block `picture.ts`, local cross-platform voice dictation). |
| [`07-design-system-themes-and-css-tokens.md`](07-design-system-themes-and-css-tokens.md) | `desktop/DESIGN.md` ("Stock is the design"), Base UI + shadcn `base-nova` + Tailwind v4 contract, verbatim `desktop/src/index.css` tokens & rules (`pmndre` defaults, `text-read`, `env(titlebar-area-*)`, `::highlight(pine-*)`, `300 ms` delayed `skeleton-wait`, stepped `pulse`), `src/theme-colors.ts` `75`-role VS Code theme compiler (OKLCH chroma accent + WCAG `4.5:1`/`3.0:1` auto-repair), all `13` bundled themes, and Storybook visual modes. |
| [`08-desktop-ui-components-composer-and-editor.md`](08-desktop-ui-components-composer-and-editor.md) | Complete inventory of `50` shadcn/Base UI primitives, `29` Pine compositions, and `28` top-level views; `Model`/`useSyncExternalStore` + `dock.ts` split tree + `lenses.ts` `15`-rule sidebar contract; `Composer.tsx` deep dive (plain `<Textarea>` + Base UI `Combobox` vs. Cursor TipTap & Claude Desktop ProseMirror, draft stash, quote chips, secret-card guard); hardened Streamdown `markdown.tsx`; and live-following CodeMirror 6 `Editor.tsx` / `CodePanel.tsx`. |
| [`09-remote-access-webrtc-pairing-web-and-mobile.md`](09-remote-access-webrtc-pairing-web-and-mobile.md) | "One Page, Three Hosts" (ADR-0001..0007): the `4` token holders, opaque-origin web iframe + `web/src/protocol.ts`, Cloudflare Worker `/ssh` relay + `/meet/` hibernating Durable Object, in-process restricted `ssh2` access server, P2P WebRTC DataChannels (`node-datachannel` vs. Google `libwebrtc` + owner-only TURN), QR fragment + `_pine._tcp` mDNS nearby pairing (rotating nonces, 4-digit check, 1s inert Allow, 3-refusal suspension), and the `14` shared JSON conformance tables (`mobile/cases/`) pinning Kotlin + Swift native cores. |
| [`10-openagents-takeaways-and-adaptation-roadmap.md`](10-openagents-takeaways-and-adaptation-roadmap.md) | Four-way comparison (**Pine `v0.74.0`** vs. **Cursor `3.31`** vs. **Claude Desktop `18.19841`** vs. **OpenAgents `origin/main`**), Keep vs. Adopt vs. Skip matrix mapped to `apps/desktop/`, `apps/web/`, `apps/ios/`, `apps/android/`, `packages/{ui,agent,voice}/`, `openagents/`, `psionic/`, and `coder/tui/`, plus a phased 5-stage OpenAgents adoption checklist. |

---

## Related Research in This Repository

- **Cursor 3.31 & Gemini 4 Neon Audit (12 chapters):** [`../cursor/README.md`](../cursor/README.md) — OTA agent harness, KV-cache prefix invariants, dynamic tools, OKLCH `@anysphere/tokens`, and TipTap/ProseMirror composer.
- **Claude Desktop 18.19841 Dossier (10 chapters):** [`../claude-desktop/README.md`](../claude-desktop/README.md) — Electron 45 multi-preload matrix, V8 `.jsc` snapshots, Swift/Rust/gVisor bridges, Cowork VM, `app-cu-helper` Computer Use, and dual `classic`/`marlin` ProseMirror composer.
- **Decision Models & Small-Model Harnesses:** [`../baselabs-decision-models/README.md`](../baselabs-decision-models/README.md), [`../2026-10-29-switch-decision-model-harness.md`](../2026-10-29-switch-decision-model-harness.md), and [`../2026-12-01-small-model-harness-control-and-coding-agent-architecture.md`](../2026-12-01-small-model-harness-control-and-coding-agent-architecture.md).
- **Linear & T3Code Audits:** [`../linear/README.md`](../linear/README.md) and [`../t3code/README.md`](../t3code/README.md).
