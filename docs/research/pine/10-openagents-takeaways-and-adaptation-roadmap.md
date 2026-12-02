# 10 — Strategic Synthesis & Concrete Takeaways for OpenAgents

This chapter synthesizes **Pine `v0.74.0`** alongside our prior audits of **Cursor `3.31`** ([`../cursor/README.md`](../cursor/README.md)) and **Claude Desktop `18.19841`** ([`../claude-desktop/README.md`](../claude-desktop/README.md)), mapping the highest-leverage MIT-licensed engineering ideas onto OpenAgents' canonical `origin/main` architecture:

- **Desktop & Web (`apps/desktop/`, `apps/web/`, `packages/ui/`, `packages/agent/`, `packages/voice/`):** Electron + Effect v4 (`4.2.0`) + `@effect/ui` + `@opencode/sdk/effect` + Convex sync
- **Mobile (`apps/ios/`, `apps/android/`):** Thin SwiftUI / Android shells embedding `apps/web` mobile WebUI (`Generated/WebUI/`, zero `.wasm`) + headless Coax C bridge (`ios-app.coax`)
- **Core Runtimes & Local ML (`openagents/`, `psionic/`, `coder/tui/`, `coax/`):** Coax `#authority` policy engines, native Metal/CUDA/TPU local inference (`psionic/`), and terminal coding UI (`coder/tui/`)

---

## 1. Four-Way Comparative Architecture Matrix

| Dimension | Pine `v0.74.0` (MIT) | Cursor `3.31.15` | Claude Desktop `18.19841` | OpenAgents (`origin/main`) |
| --- | --- | --- | --- | --- |
| **Core Identity** | Reactive multi-agent daemon + Desktop/TUI/Web/Mobile clients | Managed-local IDE coding harness + OTA `agent-harness.cjs` | 4-in-1 Electron desktop (`ion-dist` + Code Mode + Cowork VM + CU) | Unified multi-surface coding & local-ML platform (`Effect` + `Coax` + `Psionic`) |
| **Primary Storage** | Single WAL `node:sqlite` (`pine.db`) + Pi JSONL transcripts | Split `state.vscdb` (3 chat representations) + FTS5 + `AgentStores` | Cloud + local `claude-code` JSONL + `config.json` | Convex cloud sync + local SQLite + Coax stores |
| **KV-Cache & Tooling** | Typed tool families (`81->25`), frozen `<instructions>`, **`SlotBook` `llama.cpp` pre-warming + disk paging** | 11 static core tools + `<dynamic_tool_catalog>`, tail `<system_reminder>` deltas, 2-threshold compaction | Claude Code 5-layer compaction + deferred tool search | Wave 1 shipped (`#14250`–`#14258`: frozen prefix, dynamic tools, Neon thought signatures, speculative compaction) |
| **Reactive Events & Routing** | **23 built-in event sources** + zero-drop coalescing `Router` + **typed decision-model routes** (`yesno`/`choice`/`score`) | Interactive + background agents | Scheduled tasks (`midnightOwl`) | `openagents/core/scheduler.coax` + cron/automations — **no general reactive source bus yet** |
| **Security & OS Isolation** | **100% deterministic provenance/taint + OS-sandboxed file tools (`sandbox-fs.ts`) + BPF `AF_UNIX` seccomp** (zero LLM judge) | Smart Mode LLM/classifier shell review + workspace boundaries | **21-preload matrix** + Apple `Virtualization.framework` Linux VM + `usernet.node` gVisor + 5-rule `app-cu-helper` | Coax `#authority` mutation-checked policies + `apps/web/src/sandbox/` + `gitguard.coax` |
| **Orchestration** | SQLite `Boards` + owner-only `/swarm` (post-answer independent checker) + `/goal` (judge reason hidden from agent) | Subagent `Task` / `explore` / `subagent-fork` | Subagents + Cowork autonomous VM | `@opencode/sdk/effect` + `openagents/runtime/oa-subagent.coax` |
| **Remote / Mobile Access** | **Zero-trust P2P WebRTC DataChannel carrying restricted `ssh2`**, 0-storage CF Durable Object signaling, QR + mDNS nearby, **14 cross-language conformance tables** | Cloud web/mobile background agents | Cloud `claude.ai` + iOS app (cloud-brokered) | Convex cloud sync (`apps/ios/Sources/ConvexSyncClient.swift`) — **no direct P2P desktop↔mobile link yet** |
| **UI System & Composer** | Stock Base UI + shadcn (`base-nova`) + Tailwind v4, **75-role VS Code theme compiler**, plain `<Textarea>` + `Combobox`, live `WebContentsView` browser, **sandboxed TS Views** | StyleX `@anysphere/ui` (`729` files) + OKLCH `@anysphere/tokens` + TipTap v3/ProseMirror | `@ant/cds` (`2.4 MB` CSS, 84 `data-cds` components) + dual `classic`/`marlin` ProseMirror | Unified `@effect/ui` (`packages/ui/`) across Desktop/Web/iOS/Android |
| **Local ML & Voice** | External `llama.cpp`/vLLM + self-compiled Swift/C#/Whisper local dictation | Cloud inference only | Cloud inference only | **Native `psionic/` Metal/CUDA/TPU** + `packages/voice/` + Coax dictation |

---

## 2. Keep vs. Adopt vs. Skip Matrix for OpenAgents

### 2.1 What OpenAgents Already Does Better (Keep & Protect)
1. **Native Local ML Engine (`psionic/`):** Pine relies on external `llama-server`/Ollama processes; OpenAgents compiles and executes local models directly on Metal/CUDA/TPU.
2. **Formal `#authority` Mutation-Checked Policy Layer (`openagents/core/`, `pay/`):** Coax's zero-surviving-mutant `#authority` tests provide stronger static verification than TypeScript runtime tests alone.
3. **Unified Effect v4 Control Plane (`packages/agent/`, `packages/ui/`, `packages/effect-acp/`):** Typed Effect errors, structured concurrency, and Convex live cloud sync unify multi-device state without requiring a desktop machine to stay awake when users *want* cloud sync.
4. **Wave 1 Gemini 4 Neon Harness Invariants (`#14250`–`#14258`):** Model-tagged `geminiThoughtSignature` replay, static `ack_notification`, `12K` disk-spill previews, and Zstd `>= 32 KiB` wire compression are already empirically validated on live Neon.

### 2.2 Highest-Leverage Pine Patterns to Adopt (Ranked by ROI)

| Priority | Pine Pattern (Source) | Why It Matters for OpenAgents | Concrete OpenAgents Target |
| --- | --- | --- | --- |
| **P0** | **`SlotBook` KV-Cache Affinity, Idle Pre-Warming & Disk Slot Paging** (`src/slots.ts`) | Eliminates multi-turn / multi-tab prefix eviction thrashing on local models (Inkling 2 Mini, Ergo, `llama.cpp` sidecars) | `apps/desktop/src/main/psionic/supervisor.ts` & `psionic/` serving runtime (slot affinity + prefix pre-warm + checkpoint paging) |
| **P0** | **OS-Sandboxed File Tools + Linux Raw BPF `AF_UNIX` Seccomp** (`src/sandbox-fs.ts`, `src/sandbox-linux.ts`) | Closes TOCTOU symlink races completely and blocks host D-Bus/Docker/keyring socket escapes in `bwrap` without temp files | `openagents/workers/` & `apps/web/src/sandbox/` (pair Seatbelt + `bwrap --seccomp 9` + `Guard` fail-closed write check) |
| **P0** | **Deterministic Taint/Provenance Gate + Clean/Tainted `"Always"` Scoping** (`src/security.ts`, `src/actions.ts`) | Prevents prompt-injected web/MCP content from riding a previously-granted `"Always Allow"` approval or mutating `AGENTS.md`/`.git/hooks` | `openagents/core/permissions.coax` (`#authority`) & `packages/agent/` tool-call middleware |
| **P1** | **Typed Decision-Model Routing & Trust Barrier** (`src/ask.ts`, `src/decisions.ts`, ADR-0006) | Directly connects OpenAgents' own decision-model research (`docs/research/baselabs-decision-models/`) to event routing and automation triage without prompt-injection leakage | `openagents/core/` + `packages/agent/` automation router (`yesno`/`choice`/`score` schema bottleneck with zero `{{` templates) |
| **P1** | **Zero-Trust P2P Desktop↔Mobile Pairing (`WebRTC DataChannel` + Restricted `ssh2` + mDNS `_oa._tcp` + Shared JSON Conformance Vectors)** (`desktop/electron/access/`, `web/relay/`, `mobile/cases/`) | Lets `apps/ios/` & `apps/android/` talk directly to a user's local `apps/desktop/` (including local `psionic/` models and local repo tools!) with zero open firewall ports, zero cloud payload exposure, and byte-identical Swift/Kotlin/TS validation | `apps/desktop/src/main/` access host + `apps/ios/Sources/` + `apps/android/` + shared `proto/` / `cases/` conformance tables |
| **P1** | **BM25 Self-Documentation `manual` Tool** (`src/manual.ts`) | Keeps OpenAgents' massive docs (`docs/`, Coax stdlib, CLI, desktop reference) out of system prompts while making agents self-sufficient with 4-field BM25 + synonym groups | `packages/agent/` + `apps/cli/` (`manual` tool indexing `docs/` & `coax/start-here.md` on demand) |
| **P1** | **Independent Post-Answer `/swarm` Checker & Anti-Injection `/goal` Channel Break** (`src/swarm.ts`, `src/goals.ts`) | Stops premature completion claims in `/swarm` via an independent checker sub-agent (`MAX_CHECKS = 2`) and guarantees `/goal` judge text never launders prompt injections back into the agent | `packages/agent/` orchestration & OpenAgents `/swarm` / `/goal` workflows |
| **P2** | **VS Code Color-Theme Compiler (75 Roles + OKLCH Chroma + WCAG Auto-Repair)** (`src/theme-colors.ts`) | Unlocks the entire VS Code theme ecosystem across `@effect/ui`, CodeMirror, Shiki, and xterm.js while guaranteeing `4.5:1` / `3.0:1` readability and zero CSS injection | `packages/ui/` theme resolver (`cleanLook` + persisted pre-boot colors in `apps/desktop/src/main/windows/early.ts`) |
| **P2** | **Live `WebContentsView` Embedded Agent Browser + Proxy-Bypass Closure (`NO_WAY_AROUND`)** (`desktop/electron/browser-host.ts`, `mcp/browser.ts`) | Renders real 60 FPS interactive agent browsing inside Desktop without exposing `--remote-debugging-port`, while closing QUIC/WebRTC/DNS proxy leaks | `apps/desktop/src/main/` + `@opencode/plugin-browser` integration |
| **P2** | **Micro-UX & Perf Craft:** `300ms` delayed `skeleton-wait`, stepped non-shimmer `pulse`, `::highlight()` zero-DOM find/bookmarks, `HostedCard` secret-paste guard, live agent-following CodeMirror editor, `neutral()` git filter blocking, and sandboxed `Views` (`stripTypeScriptTypes` + allow-listed `view-state.ts`) | Measurably cuts streaming CPU (~20% core saved), prevents flicker & secret leaks, protects against malicious git repos, and enables user-customizable multi-agent dashboards | `packages/ui/`, `apps/desktop/src/main/ide/{files,git}.ts`, `apps/web/` |
| **P2** | **Kitty Graphics Protocol + Sandboxed `sips`/`ffmpeg` Media & Self-Compiled `swiftc` Voice Helper** (`src/tui/picture.ts`, `src/tui/voice.ts`) | Brings inline images/video to `coder/tui/` safely inside `helperArgv`, and shows how `-sectcreate __TEXT __info_plist` grants macOS Speech Recognition to CLI binaries without an `.app` wrapper | `coder/tui/` & `packages/voice/` |

### 2.3 What to Deliberately Skip or Adapt Differently
1. **Do NOT replace `@effect/ui` with shadcn/Base UI or React 19 `Model` mutation:** OpenAgents already standardizes on Effect v4 + `@effect/ui` across `packages/ui/`. Borrow Pine's **design discipline** (token-only roles, `300ms` delayed skeletons, stepped pulses, `15px`/`16px` mobile anti-zoom, 15-rule sidebar gesture consistency, zero Radix), not its React component primitives.
2. **Do NOT drop rich composer capabilities if multi-chip mentions are needed, BUT borrow Pine's mobile/IME pragmatism:** For `OAComposer`, notice how Pine's external `QuoteChip` / `StashChip` / `Attachment` trays + `HostedCard` secret guard dramatically reduce editor complexity; keep ProseMirror/rich-input complexity strictly scoped to where inline tokens genuinely add value, and consider Pine's `above?.secret` guard mandatory!
3. **Do NOT skip typed-schema tool families on local models:** While Cursor's untyped `GetDynamicTools`/`CallDynamicTool` won on frontier `gemini-4-neon`, Pine's empirical data (`0/74` vs. `10%` failures) proves **typed router families with enums** are strictly superior for constrained-decoding local models (`psionic/` / Inkling / `llama.cpp`). Use dynamic tools for frontier cloud models and typed families for local grammar-constrained models!
4. **Do NOT expose a monolithic 55-method single preload for untrusted sub-frames:** Combine Pine's clean typed `Bridge` contract with Claude Desktop's **tiered preload matrix** (`main`, `quick`, `find`, `artifact`, `mcp-app`)—and adopt Pine's `VIEW_CSP` + opaque-origin iframe for custom user dashboard Views.
5. **Do NOT ship a public unauthenticated SSH relay:** Pine's `/ssh` relay is rate-limited (`20/min`) and public-IP-only, which still creates abuse-monitoring burden; for OpenAgents, prioritize **P2P WebRTC signaling (`/meet/` zero-storage Durable Object) + authenticated Convex/OpenAgents relays** rather than open TCP relays.

---

## 3. Phased Adoption Roadmap for OpenAgents

### Phase 1 — Security, Taint & Local-Inference Foundations (`openagents/`, `psionic/`, `packages/agent/`)
- [ ] Add `clean` vs. `tainted` scoping to `"Always Allow"` grants and `read_only` / `critical` / `send` deterministic classification in `openagents/core/permissions.coax` (`#authority`, mutated to zero survivors).
- [ ] Port `src/net.ts` IPv6-complete `isPrivateAddress()` (incl. hex IPv4-mapped `::ffff:`, 6to4, NAT64, Teredo) and connect-time DNS-rebinding checks into OpenAgents' web/browser/download tools.
- [ ] Port `src/sandbox-fs.ts` (sandboxed file I/O) and `src/sandbox-linux.ts`'s `10`-instruction BPF `AF_UNIX` seccomp filter + fail-closed `Guard` into OpenAgents' sandbox runner (`apps/web/src/sandbox/`).
- [ ] Port `src/worktrees.ts`'s `neutral()` git filter/merge-driver neutralization and `.worktreeinclude` support into `apps/desktop/src/main/ide/git.ts` and worktree tooling.
- [ ] Implement `SlotBook`-style KV-cache slot affinity, idle prefix pre-warming, and disk KV paging in `psionic/` and `apps/desktop/src/main/psionic/supervisor.ts`.

### Phase 2 — Reactive Event Bus, Typed Decision Routing & Self-Manual (`packages/agent/`, `openagents/`)
- [ ] Design a unified SQLite-backed reactive `Bus` + lazy `SourceHost` (starting with high-value developer sources: `folder`, `webhook`, `command`, `http`, `git/ci`, `mail`, `system`) with Pine's **zero-drop coalescing `debounce`/`throttle` batches** (`HELD = 20`, weakest-trust rule).
- [ ] Wire typed decision-model routing (`yesno`/`choice`/`score`, zero `{{` templates, strict `checkAnswers()` trust bottleneck) onto `psionic/` local decision models and external SystemOne-compatible endpoints.
- [ ] Ship an on-demand 4-field BM25 `manual` tool indexing OpenAgents' `docs/` and Coax references with curated synonym groups, keeping reference bloat out of turn-0 prompts.
- [ ] Add Pine's independent post-answer checker (`MAX_CHECKS = 2`) to `/swarm` and enforce `/goal`'s strict channel break (judge reason displayed to user, never injected back into agent continuation prompt).

### Phase 3 — Desktop UX, Theming, Live Editor & Sandboxed Views (`apps/desktop/`, `packages/ui/`)
- [ ] Adopt Pine's `300ms` delayed `skeleton-wait`, stepped non-shimmer `pulse`, `::highlight()` find/bookmarks, `env(titlebar-area-*)` insets, `HostedCard` secret-paste guard, and `Cmd+Shift+S` draft stashing in `packages/ui/`.
- [ ] Port `src/theme-colors.ts`'s 75-role VS Code JSON theme compiler (with OKLCH chroma accent picking and WCAG `4.5:1`/`3.0:1` auto-repair) so users can drop any VS Code theme into `~/.openagents/themes/`.
- [ ] Upgrade `apps/desktop/` Files pane to live-follow agent writes on tool/task completion and window focus, backed by atomic sandboxed writes.
- [ ] Add `BrowserHost`-style isolated `WebContentsView` embedded agent browsing with `NO_WAY_AROUND` proxy-bypass switches and modal screenshot fallback.
- [ ] Add sandboxed programmable **Views** (`~/.openagents/views/*.ts`, stripped via Node 24 `stripTypeScriptTypes`, `VIEW_CSP`, allow-listed privacy-scrubbed `ViewState`) for customizable multi-agent mission-control panels.

### Phase 4 — Zero-Trust P2P Desktop↔Mobile & Web Pairing (`apps/desktop/`, `apps/ios/`, `apps/android/`, `apps/web/`)
- [ ] Add an optional in-process restricted SSH/RPC access host over **WebRTC DataChannel** (`node-datachannel` desktop, `libdatachannel` iOS, 16 KB-page-aligned Google `libwebrtc` Android) + zero-storage signaling worker (`pine-meet-v1` Ed25519 challenge-response) so `apps/ios/` and `apps/android/` can directly drive a user's local OpenAgents Desktop & local `psionic/` models without cloud payload transit.
- [ ] Add `_openagents._tcp` mDNS/Bonjour nearby discovery (port 9 discard + 5-minute rotating nonce + 4-digit visual check + 1s inert Allow + 3-refusal/1h suspension) alongside `#pair=<id>.<code>` QR links.
- [ ] Establish a shared cross-language conformance directory (`proto/mobile-cases/*.json`) replayed identically by TypeScript (`apps/web/`), Swift (`apps/ios/`), and Kotlin (`apps/android/`) tests so platform security parsers never drift.

### Phase 5 — Accessibility-First Computer Use & TUI Media (`mcp/`, `coder/tui/`, `packages/voice/`)
- [ ] Combine Pine's **accessibility-outline (`[ref=eN]`) + Retina vision** dual toolset (`mcp/computer.ts` + self-compiled Swift/C#/X11 helpers) with Claude Desktop's **5 hard kernel safety refusals** (`secure_input_active`, `user_actively_typing`, foreign-PID/modal occlusion, Space containment, visible `sessionHalo`) and Pine's `PINE_APP` self-click refusal.
- [ ] Port Pine's sandboxed `sips`/`ffmpeg` Kitty-graphics + half-block image renderer (`src/tui/picture.ts`) into `coder/tui/`.
