# Zeratul Standalone on iOS — Full On-Device Agent Specification (with Optional Desktop & Cloud Upgrades)

- **Date:** `2026-12-26`
- **Status:** Canonical Architecture & Implementation Specification (`Waves Z1–Z6`)
- **Baseline:** `OpenAgentsInc/openagents` `origin/main` (`44b42a0052`, `apps/psionic-mobile` TestFlight `0.7.0 (27)` Pure-GPU Metal obsidian darklit Zeratul + Pairing), `vendor/coax`, `vendor/psionic`
- **Companion Specifications:**
  - [Zeratul System-One-First Agent Spec (`ZRT-01` → `ZRT-06`)](../psionic/2026-12-23-zeratul-system-one-agent-spec.md)
  - [Zealot 96M On-Device iPhone Speed Receipt (`89.5 inf/s`, `11.12 ms` p50)](../psionic/2026-12-23-zealot-96m-iphone-vs-m5-max-speed-receipt.md)
  - [Coalesce Unified Framework Spec (`EdgeDecoderHost`, `PMW1`, `#15081`)](coalesce-spec.md)
  - [Direct/Blind-Tunnel Pairing & Optional Cloud Sync Spec](opencode-style-direct-tunnel-and-cloud-sync-spec.md)
  - [Pure-GPU Pair HUD Spec](pure-gpu-pair-hud-spec.md)
  - [Native Voice & On-Device Dictation Spec (`Waves V1–V4`)](../voice/psionic-mobile-native-voice-spec.md)

---

## 1. Executive Thesis: iPhone as a First-Class Zeratul Host, Desktop as an Optional Upgrade

Today (`0.7.0 (27)`), `apps/psionic-mobile` renders a 120 Hz zero-WebKit Pure-GPU Metal Zeratul workbench (`PureGpuZeratulViewController`) — complete with obsidian darklit styling, GFM Markdown tables, critically damped Coax card springs, collapsible per-message `Info` telemetry drawers, and PQ4A follow-up suggestions — **but treats pairing to a Mac daemon (`PureGpuPairViewController`) as a mandatory gate before a user can run a turn.**

Meanwhile, almost every native building block needed to run **Zeratul standalone on iOS** is *already compiled and shipping inside the `PsionicMobile` binary*:

| Subsystem | Already Shipped in `apps/psionic-mobile/ios/` | Current Role | Standalone iOS Zeratul Role |
| :--- | :--- | :--- | :--- |
| **Pure-GPU 120 Hz UI** | `PureGpuZeratulViewController` + `RenderPass` + `MarkdownLayout` + `CoalesceMetalDrainGate` | Remote daemon UI | **Unchanged** — consumes identical log events from local or remote daemon |
| **S1 System One (`Zealot-96M`)** | `ZealotGymHost` + `pmc_zealot.c` + `pmc_zealot_metal.m` (`95.17 MB` `ZQ8`, 6 pinned `1.75 MB` `ZCT1` cartridges) | Gym benchmark + prompt scrub (`11.12 ms` p50, `89.5 inf/s` offline on iPhone) | **Always-on local reflex engine** (`Route`, `Evidence`, `MetaAttn`, `Verify`, `Flag-Sec`, `Redact`, `Dictation-Clean`) |
| **S2 Edge Decoder (`PMW1`)** | `EdgeDecoderHost` + `coalesce-edge-bridge.c` + `mobile-pq4a-decode.c` + `#authority` `edge-decoder-policy.coax` | Diff-summary & Jetsam admission prototype (`0 B` wired GPU PLE, `<= 150 ms` bg drain) | **Full autoregressive Metal token streamer** (`PQ4A-Nano 1.7B` / `PQ4A-Edge 4B` `IQ4_NL`) |
| **On-Device Voice (`ASR`)** | `PsionicVoiceHost` + `Parakeet 110M` (`118 MB`) / `Whisper Small` (`182 MB`) `.pq8` clean `mmap` + `AudioDuplexHost` | Local dictation & 120 Hz Voice Calls | **Hands-free voice input & live calls** even in airplane mode |
| **Optional Recap Engine** | `AppleFmRecapHost` + `#authority` `apple-fm-inproc.coax` | iOS 26+ non-gate recaps | **Optional zero-download recap fallback** (strictly `op == "generate"`, never gates) |
| **Pairing & Remote Link** | `PureGpuPairViewController` + `ServerLinkManager` (QR, LAN, Tailscale, Blind TLS Tunnel, APNs E2EE) | Mandatory boot gate | **Optional 1-tap Desktop Upgrade** (`+ Pair Mac`) for 35B local Metal & remote bash/compilers |

### Core Design Principle

> **Zero-Pairing First Boot.** Installing `Psionic Code` from the App Store / TestFlight opens straight into a working, standalone **Zeratul** agent on iOS. No Mac, no terminal, and no mandatory pairing screen.
>
> **Connections to Desktop (and Cloud) are additive capability upgrades, never prerequisites.** Pairing a Mac unlocks 35B local Metal compute, full macOS shell/compiler/test execution, and bidirectional thread handoff — while disconnecting or boarding a plane seamlessly drops the user back to 100% on-device Zeratul without losing threads, diffs, or voice.

### Why Zeratul Fits iPhones Better Than Monolithic Chat Agents

Naive mobile LLM apps fail because they dump entire transcripts and raw files into a 32K–64K context window — blowing iOS Jetsam memory limits on KV cache and degrading 1.7B–4B models into incoherence. **Zeratul's Crafted Micro-Context architecture** ([`2026-12-23-zeratul-system-one-agent-spec.md`](../psionic/2026-12-23-zeratul-system-one-agent-spec.md)) solves both problems structurally:

1. **S1 `Zealot-96M` (`11 ms` on iPhone Metal)** performs file/evidence ranking, log line pruning (`MetaAttn`), security flagging (`Flag-Sec`), tool selection (`Select`), and verification (`Verify`) *outside* the generative LLM.
2. **S2 On-Device `PQ4A-Edge` (`1.7B`–`4B`)** only ever sees a surgical **`1K–4K` token crafted micro-context** (`[GoalSpec]` + selected code spans + tool outputs), keeping Q8 KV cache under **`64–160 MB`** and keeping small-model reasoning sharp, fast (`22–55 tok/s`), and deterministic.
3. **Working Memory & Exact VM (`Tassadar exec-vm-v1`)** live outside the LLM in Coax C11 + SQLite, eliminating compaction amnesia and hallucinated diff offsets.

---

## 2. Three-Tier Execution Architecture (Standalone → Cloud → Paired Desktop)

```mermaid
flowchart TB
    UI["PureGpuZeratulViewController (120 Hz Metal · Obsidian Darklit · Zero WebKit)"]
    BUS["Unified ZeratulEventStream (turn_start / ReasoningDelta / ToolCall* / Delta / Done / suggest)"]
    UI <--> BUS

    subgraph LOCAL["Tier A: 100% Standalone On-Device iOS (Default Boot · Offline · $0)"]
        LOOP["ZeratulLocalDaemonHost + #authority zeratul-local-loop.coax"]
        STORE["Local SQLite WAL Store (Threads, Seq Logs, Working Memory, Evidence Graph)"]
        ARB["PsionicMobileMemoryArbiter (#authority Jetsam & Thermal Governor)"]
        S1["S1: FeZealotQ8 96M (95 MB · 11 ms iPhone Metal · 8x ZCT1 Cartridges)"]
        S15["S1.5 (Optional 8 GB+): Dragoon-300M DQ8 Compact & Apply (~305 MB mmap)"]
        S2L["S2 Local: EdgeDecoderHost PMW1 Metal (1.7B / 4B IQ4_NL · 0 B wired PLE)"]
        TOOLS["ZeratulMobileToolRuntime (Local Git, Files/Bookmarks, Tassadar VM, JSC Eval, Web, Share/Voice)"]
        LOOP <--> STORE
        LOOP <--> ARB
        ARB --> S1
        ARB --> S15
        ARB --> S2L
        LOOP <--> TOOLS
    end

    subgraph CLOUD["Tier B: Optional Cloud Upgrade (Zero Mac · https://openagents.com/api/v1)"]
        CPQ["Cloud PQ4A TPU (openagents/pq4a) & Confidential TEE (openagents/pq4a-confidential)"]
        CFRO["Frontier Escalation (google/gemini-4-neon / carbon · Zealot-Redact scrubbed)"]
        CSBX["Optional Cloud Linux Sandbox (Remote builds / tests when away from Mac)"]
    end

    subgraph DESKTOP["Tier C: Optional Paired Desktop Upgrade (PureGpuPairViewController · LAN / Tailnet / Tunnel)"]
        MAC["Paired Mac PsionicDaemonServer (35B Local PQ4A Metal + Real Bash/Compilers/Repos)"]
        HAND["Bidirectional Thread Handoff (GoalSpec + Working Memory + Git Patch Sync)"]
        MAC <--> HAND
    end

    BUS <-->|"target = .onDevice"| LOOP
    LOOP -. "Optional Cloud S2 (Wi-Fi/5G)" .-> CLOUD
    BUS <-->|"target = .pairedHost(id)"| DESKTOP
    STORE <-->|"1-Tap Handoff"| HAND
```

### Capability Comparison by Execution Target

| Capability | Tier A: Standalone iOS (`.onDevice`) | Tier B: iOS + Cloud (`.cloud`) | Tier C: iOS + Paired Mac (`.pairedHost`) |
| :--- | :--- | :--- | :--- |
| **Setup required** | **None** (works immediately offline) | OpenAgents sign-in (optional) | Optional 1-tap QR / LAN / Tailnet pair |
| **S1 System One (`Zealot-96M`)** | **On-device iPhone Metal (`~11 ms`)** | **On-device iPhone Metal (`~11 ms`)** | Mac `:8094` (`~1.4 ms`) + iPhone pre-scrub |
| **S1.5 Dragoon (`300M` Compact/Apply)** | On-device `DQ8` (8 GB+ devices; time-sliced on 6 GB) | On-device or Cloud | Mac `:8095` (`compact` + `apply` warm) |
| **S2 Generative Reasoner** | On-device `PMW1` (`1.7B` on 6 GB, `4B` on 8 GB, `8B/MoE` on 12 GB+) | `openagents/pq4a` (~1s TTFT), `pq4a-confidential` (TEE), `Neon`/`Carbon` | Mac Local `PQ4A` (`Qwen4-35B-A3B` + `DFlash2`) with auto Cloud fallback |
| **Tools** | Local files/bookmarks, local Git (`clone`/`status`/`diff`/`commit`/`push`), `Tassadar exec-vm-v1`, sandboxed JSC eval, `web_fetch`, Share/Photos/Voice | Tier A tools + optional Cloud Linux Sandbox builds | Tier A tools + **real Mac `bash`, compilers (`coax`, `xcodebuild`, `cargo`, `pnpm`), full host repos** |
| **Follow-up suggestions (`Use ⇥`)** | On-device S2 (`reasoningEffort=off`, `<= 400 ms`) | Cloud `openagents/pq4a` via `/api/v1` | Paired Mac `POST /api/suggest/next-prompt` |
| **Privacy / Offline** | **100% air-gapped capable (`0` network egress)** | `Zealot-Redact` scrubs secrets before `/api/v1` | Direct E2EE (`OA3E` / Tailnet / LAN) |

---

## 3. On-Device Model Fleet, Hardware Tiering & Jetsam Memory Budgets

iOS enforces strict per-process **Jetsam** memory ceilings (especially for dirty wired GPU allocations). Standalone Zeratul therefore uses a **hardware-tiered model fleet** governed exclusively by `#authority` Coax admission (`runtime/local/coalesce/edge-decoder-policy.coax` + new `runtime/local/mobile/zeratul-memory-arbiter.coax`).

### 3.1 Entitlements & Memory Accounting Rules

1. **Entitlement:** Add `com.apple.developer.kernel.increased-memory-limit` (`true`) to `apps/psionic-mobile/ios/PsionicMobile.entitlements` (main app target ONLY — **never** on `NotificationExtension`, `ShareExtension`, or `LiveActivityExtension`, which retain their strict `< 24 MB` zero-ML `nm` verification gate in `release.sh`).
2. **Hard Jetsam Invariant (`os_proc_available_memory()`):**
   - Total dirty wired Metal allocations across **UI + S1 + S1.5 + S2 + Voice** MUST satisfy:
     $$\text{dirty\_wired\_bytes} \le \min\bigl(\text{recommendedMaxWorkingSetSize},\; \lfloor 0.50 \times \text{jetsam\_cap} \rfloor\bigr) - 320\text{ MiB}$$
   - On devices without `increased-memory-limit` granted or with `< 2.5 GiB` available, retain the conservative `0.45 × jetsam - 256 MiB` ceiling already proven in `edge-decoder-policy.coax`.
3. **Zero Wired GPU Per-Layer Embeddings (`ple_mmap_bytes`):**
   - Just as in `#15081`, large token embedding / PLE tables stay strictly `mmap(PROT_READ, MAP_PRIVATE)` clean file-backed pages (`wiredGpuPleBytes == 0`), paged in lazily on CPU per token ID and dropped immediately under OS memory pressure without counting against dirty Jetsam.
4. **Clean `mmap` Weight Packaging (`PMW1` / `ZQ8` / `ZCT1` / `DQ8` / `PQ8`):**
   - Every downloaded weight file lives in `Application Support/PsionicEdgeModels/cas/<sha256>.*` with `NSURLIsExcludedFromBackupKey = true` (zero iCloud backup bloat), verified by Ed25519 manifest signature + streaming SHA-256 before `mmap()`.

### 3.2 Device RAM Tiers & Model Assignments

| Device Class | Physical RAM | Effective Jetsam Cap (w/ Entitlement) | S1 (`Zealot-96M` + 8 `ZCT1`) | S1.5 (`Dragoon-300M` `DQ8`) | S2 (`PMW1` `IQ4_NL` / `Q4_K`) | Max S2 Crafted Context (`Q8` KV) | Expected S2 Decode Speed |
| :--- | ---: | ---: | :--- | :--- | :--- | ---: | ---: |
| **Tier 1 — Standard** (iPhone 13 Pro, 14, 15) | `6 GB` | `~3.0–3.5 GB` | Always warm (`~110 MB`) | Time-sliced on demand (`mmap` drop when idle) | **`PQ4A-Nano-1.7B`** (`~950 MB` trunk + clean `mmap` emb) | `4,096` tok (`~64 MB` KV) | `35–55 tok/s` |
| **Tier 2 — Pro** (iPhone 15 Pro, 16, 16 Pro) | `8 GB` | `~4.8–5.8 GB` | Always warm (`~110 MB`) | Resident (`~305 MB` clean `mmap`) | **`PQ4A-Edge-4B`** (`~2.1 GB` trunk + clean `mmap` emb) | `8,192` tok (`~160 MB` KV) | `22–38 tok/s` |
| **Tier 3 — Ultra / iPad Pro** (iPhone 17 Pro, iPad Pro M2–M5) | `12–16 GB` | `~7.5–11.0 GB` | Always warm (`~110 MB`) | Resident (`~305 MB`) | **`PQ4A-Edge-8B`** or **`MoE-12B-A2B`** (`~4.2 GB` trunk) | `16,384` tok (`~320 MB` KV) | `25–45 tok/s` |
| **Tier 0 — Low-RAM / Legacy** (4 GB devices or `< 1.2 GB` free) | `4 GB` | `~1.8 GB` | Warm (`~110 MB`) | Disabled | Cloud `openagents/pq4a` (or iOS 26 `AppleFmRecapHost` recaps) | Cloud `65K` | Cloud `~100+ tok/s` |

### 3.3 `PsionicMobileMemoryArbiter` (Coordinated Eviction & Lifecycle)

Because UI Metal (`~35 MB`), `Zealot-96M` (`~110 MB`), `Parakeet/Whisper ASR` (`~140 MB`), `Dragoon-300M` (`~305 MB`), and `EdgeDecoder` S2 (`0.95–4.2 GB`) share one process address space, a single `#authority` arbiter (`runtime/local/mobile/zeratul-memory-arbiter.coax`) coordinates residency:

1. **Voice Dictation Preemption (Tier 1 6 GB devices):**
   - When the user holds Mic or opens a 120 Hz Voice Call, the arbiter checks free headroom; if `< 450 MB` free, it checkpoints S2's KV cache (or drops ephemeral micro-context KV — free in Zeratul because contexts are crafted per round!), runs `Parakeet-TDT` ASR, then reloads S2 seamlessly.
2. **Background GPU Drain (`<= 150 ms`, Zero `0xdead10cc`):**
   - On `UIApplication.willResignActiveNotification`, `PsionicMobileMemoryArbiter` fans out synchronized drain across:
     1. `CoalesceMetalDrainGate` (UI 120 Hz render loop paused),
     2. `EdgeDecoderHost.drainForBackground()` (abort in-flight decode token boundary, release scratch Metal command buffers, `madvise(MADV_DONTNEED)` clean weight pages),
     3. `ZealotGymHost` (flush Metal queue),
     4. `PsionicVoiceHost` (stop non-call audio tap).
   - Hard budget: **all 4 drain within `<= 150 ms` combined** (`edp_admit_bg_drain`).
3. **Thermal Governor (`ProcessInfo.thermalState`):**
   - `.nominal` / `.fair`: full Metal throughput (`PQ4A-Edge` + `Zealot-96M`).
   - `.serious`: switch `Zealot-96M` to MatFormer half-FFN (`m_g = 640`, `~7.5 ms`), cap S2 decode burst cadence (`duty_cycle = 0.65`), display subtle thermal badge in `Info` drawer, and offer 1-tap Cloud `openagents/pq4a` offload if online.
   - `.critical`: refuse new local S2 turns (`edp_admit_edge_decoder_load` rejects `thermal >= 2`), keep `Zealot-96M` / local UI responsive, and route to Cloud PQ4A or Paired Mac if available.

---

## 4. In-Process Zeratul Agent Runtime (`ZeratulLocalDaemonHost`)

### 4.1 Zero UI Divergence: Same Wire Contract, Local or Remote

`PureGpuZeratulViewController` already consumes a clean, typed sequence of daemon log entries (`applyLogEntries(_:isInitialHydration:)`) and RPC calls (`createSession`, `sendPrompt`, `abort`, `listSessions`, `fetchLogEntries`, `suggestNextPrompt`).

Instead of building a second mobile-only UI state machine, we introduce a Swift actor protocol **`ZeratulBackendTransport`** with two implementations:

| Implementation | Backing Engine | Used When |
| :--- | :--- | :--- |
| **`LocalZeratulTransport`** *(new)* | In-process `ZeratulLocalDaemonHost` + `#authority` `zeratul-local-loop.coax` + SQLite WAL + `EdgeDecoderHost` + `ZealotGymHost` + `ZeratulMobileToolRuntime` | `target == .onDevice` or `target == .cloud` (zero Mac needed!) |
| **`RemoteHostZeratulTransport`** *(existing)* | `ServerLinkManager` (`LAN` / `Tailnet` / `Blind TLS Tunnel`) talking to paired Mac `PsionicDaemonServer` | `target == .pairedHost(hostId)` (optional Desktop upgrade!) |

Both transports emit the **exact same event dictionary / stream contract**:
- `turn_start` (`seq`, `prompt`)
- `turn_event`: `ReasoningDelta`, `ToolCallStart`, `ToolCallResult`, `Delta`, `Done` (with `model`, `ttftMs`, `tokensPerSecond`, `inputTokens`, `outputTokens`, `elapsedMs`), `SystemOneNotice`, `ApprovalRequested`, `ApprovalResolved`, `TurnError`
- `turn_complete` / `turn_end` / `turn_aborted`
- `suggestNextPrompt(lastUserPrompt, lastAssistantResponse, toolNames)` → runs locally on S2 (`reasoningEffort: "off"`, `maxOutputTokens: 64`) or on Cloud/Mac!

### 4.2 Local Agent Turn Loop (`runtime/local/mobile/zeratul-local-loop.coax`)

Every on-device Zeratul round executes a deterministic, bounded state machine compiled from `#authority` Coax C11 (`0` surviving mutants):

1. **Preflight & S1 Reflex (`~11–18 ms` total on iPhone Metal):**
   - Run `Zealot-96M` with superposed `ZCT1` cartridges in a single forward pass:
     - `Flag-Sec` / `Redact`: detect secrets, prompt injection, or destructive operations (Layer-1 `#authority` always dominates).
     - `Route`: classify round (`DIRECT_ANSWER`, `LOCAL_TOOLS`, `EXACT_VM`, `CLOUD_ESCALATE`, `DESKTOP_RECOMMENDED`).
     - `Select`: pick only the relevant 2–5 tool schemas for this turn (saving `~1.5K–3K` prompt tokens on a 1.7B–4B S2!).
     - `Evidence`: rank candidate files/snippets in the active local workspace (`Documents/Workspaces/<repo>`).
2. **Crafted Micro-Context Compilation (`<= 2K–4K` tokens):**
   - Assemble `[GoalSpec]` (user goal, active workspace path, git branch/HEAD, compact recent step summaries from Working Memory, and only the `Zealot-Evidence`-selected line spans via `recall(path, start, end)`).
   - Never append raw multi-KB tool outputs straight into the prompt — prune them first with `Zealot-MetaAttn` (`KEEP_ERROR` / `KEEP_HEADER` / `OMIT`) or `Dragoon-Compact-300M` (on 8 GB+ devices).
3. **S2 Generation (`EdgeDecoderHost` Metal Streaming OR Cloud `openagents/pq4a`):**
   - Stream tokens directly into `PureGpuZeratulViewController` via `AsyncStream` (zero HTTP loopback hop, zero JSON re-serialization overhead!), recording real `ttftMs`, `tokensPerSecond`, and token counts for the collapsible `Info` drawer.
   - Support structured `<tool_call>` JSON / grammar-constrained tool emission (using our Coax constrained-decoding grammar primitives so 1.7B–4B models emit 100% schema-valid tool calls!).
4. **Deterministic Tool Execution & Verification (`ZeratulMobileToolRuntime`):**
   - Execute admitted local tools in parallel where safe (`read`, `glob`, `grep`, `git_status`, `git_diff`, `exec_vm`).
   - Emit `ToolCallStart` / `ToolCallResult` (automatically coalescing exploratory bursts and rendering inline GPU Diff cards for `edit`/`write`!).
   - Enforce Zeratul's **zero read-only paralysis** & **A-B-C cycle breaker** (`maxRounds = 12` default on-device, configurable) and run `Zealot-Verify` before accepting final completion.
5. **Post-Turn Follow-Up Suggestion:**
   - Once `turn_complete` settles, fire a fast `<= 400 ms` local S2 (or Cloud PQ4A) non-thinking prediction to populate the empty composer's grayed-out ghost text + `Use ⇥` pill.

### 4.3 Local Persistence (`Application Support/PsionicThreads/threads.sqlite`)

- SQLite in WAL mode stores:
  - `threads` (`id`, `title`, `target_kind`, `workspace_id`, `model`, `created_ms`, `updated_ms`, `paired_host_id`, `remote_session_id`)
  - `thread_events` (`thread_id`, `seq`, `type`, `payload_json`, `ts_ms`) — 1:1 replayable via `applyLogEntries`
  - `working_memory` (`thread_id`, `goal_spec_json`, `evidence_graph_json`, `recalled_spans_json`)
  - `workspaces` (`id`, `name`, `local_path`, `bookmark_data`, `git_remote_url`, `default_branch`)

---

## 5. On-Device iOS Tool Surface & Local Workspace (`ZeratulMobileToolRuntime`)

For standalone iOS Zeratul to be a genuine **coding and research agent** (not just an offline chatbot), it ships a curated, App-Store-compliant (`§2.5.2`) local tool suite inside the iOS sandbox.

### 5.1 Permission Posture (`AGENTS.md` Contract)

- **Default permission mode is ALWAYS `bypassPermissions` (`Allow all`)** for workspace-scoped read/edit/git-local/VM tools, matching Desktop and TUI.
- Destructive external actions (e.g., `git_push` to a remote branch, deleting an entire workspace, or escalating unredacted snippets to cloud when local-only mode is toggled) remain gated by `#authority` Layer-1 approval cards (`SingleWinnerApprovalBroker`).

### 5.2 Complete Standalone Tool Inventory

| Category | Tool Name | Implementation (100% App-Store Legal) | Offline? |
| :--- | :--- | :--- | :---: |
| **Workspace Files** | `read`, `glob`, `grep`, `list_dir` | Swift `FileManager` + POSIX `mmap` + `Zealot-Evidence`/`Span` ranking over `Documents/Workspaces/` and iOS `UIDocumentPicker` security-scoped folders (iCloud Drive, Working Copy, local repos) | Yes |
| **Code Editing** | `edit`, `write`, `diff` | Hash-verified `replace_by_hash` (or `Dragoon-Apply-300M` on 8 GB+ devices) + unified diff generator feeding native Metal inline Diff cards | Yes |
| **Local Git** | `git_status`, `git_diff`, `git_log`, `git_branch`, `git_commit` | In-process `libgit2` (statically linked XCFramework, zero subprocesses) operating directly on local sandbox clones | Yes |
| **Remote Git** | `git_clone`, `git_fetch`, `git_pull`, `git_push` | `libgit2` over HTTPS (Keychain PAT / GitHub OAuth token) or SSH (`libssh2` / Keychain Ed25519 key) | Online |
| **Exact Compute** | `exec_vm` (`Tassadar exec-vm-v1`) | In-process Coax C11 deterministic bytecode VM (arithmetic, regex, AST/brace check, diff hunks, JSON/CSV transforms, Ch. 234 SHA-256 receipts) | Yes |
| **Script Sandbox** | `js_eval` | System `JavaScriptCore` (`JSContext`) with strict timeout (`2 s`), zero DOM/network/filesystem bindings — ideal for quick calculations, data parsing, and algorithm checks | Yes |
| **Web & GitHub** | `web_fetch`, `github_api` | Read-only `URLSession` HTTPS fetch (HTML-to-Markdown stripped + `Zealot-MetaAttn` pruned) and authenticated GitHub PR/Issue/CI log inspection | Online |
| **iOS Native** | `inspect_image`, `ingest_share`, `voice_transcribe`, `open_shortcut` | Camera/Photo Library + Share Extension handoff (PDFs, URLs, screenshots, snippets) + `PsionicVoiceHost` + public AppIntents | Yes |
| **Desktop Upgrade** *(when paired)* | `remote_bash`, `remote_test`, `remote_build`, `remote_session_attach` | Proxied over `ServerLinkManager` (`LAN` / `Tailnet` / `Tunnel`) to paired Mac `PsionicDaemonServer` | Paired Mac |

### 5.3 Honest Boundaries on iOS (Why Desktop Pairing Still Shines)

iOS strictly prohibits spawning arbitrary POSIX subprocesses (`fork`/`exec`), running native toolchains (`clang`, `swiftc`, `xcodebuild`, `cargo`, `node`, `docker`), or executing downloaded JIT binaries (`§2.5.2`). Rather than faking a shell on iOS:
- If the user asks standalone iOS Zeratul to run `pnpm test`, `xcodebuild`, or a Docker build while unpaired:
  1. `Zealot-Route` detects `NEEDS_HOST_EXECUTION`.
  2. Zeratul still inspects the code, writes and verifies the diff statically with `Zealot-Flag-{Sec,Bug,Lint}` + `exec_vm`, commits it to a local branch, and presents a clean inline upgrade action: **`Run tests on Paired Mac`** (or **`Run in Cloud Sandbox`**).
  3. Zero fake terminal output, zero stubs, zero lying UI.

---

## 6. Seamless Desktop Upgrade & Bidirectional Thread Handoff

Pairing a Mac is never a wall — it is a **live superpower upgrade** accessible at any moment from the header pill or Menu (`Pair Mac`).

### 6.1 Discovery & Upgrade UX

- **First Launch (Unpaired):**
  - Opens directly into `PureGpuZeratulViewController` with the obsidian darklit UI and header badge `Psionic · On-Device` (or `Psionic · Cloud` if signed in before weights download).
  - If local `PMW1` weights are not yet cached, a sleek non-blocking setup card appears at the top of the empty thread:
    1. **`Download On-Device Model`** (`~1.1 GB` on 6 GB iPhones / `~2.2 GB` on 8 GB iPhones; Wi-Fi resumable background download with live progress ring, SHA-256 + Ed25519 verified).
    2. **`Use Cloud PQ4A`** (instant `< 1s` TTFT via OpenAgents account, zero wait).
    3. **`Pair Mac`** (opens existing `PureGpuPairViewController` modally — QR scan, `$ psi pair` link, or Bonjour/Tailnet discovery).
- **Header Execution Switcher:**
  - Tapping the status badge next to `Psionic` opens a compact GPU target sheet:
    - **`On-Device`** (`PQ4A-Edge 4B · Offline · $0`)
    - **`Cloud PQ4A`** (`openagents/pq4a · Fast TPU` or `TEE --zdr`)
    - **`<Mac Name>`** (`35B Metal · Bash & Compilers` — or `+ Pair Mac` if none paired)

### 6.2 Bidirectional Thread Handoff (`iPhone ↔ Mac`)

Users can start a coding task offline on iPhone (e.g., on a flight) and promote it to their Mac later — or take a running Mac thread offline onto their iPhone:

1. **Promote `iPhone → Mac` ("Continue on Mac"):**
   - Packages a compact `ZeratulHandoffBundle` (`oa.zeratul.handoff.v1`):
     - Active `[GoalSpec]` + Working Memory evidence graph,
     - Recent thread events (compressed `zstd` via `native-zstd`),
     - Uncommitted local workspace git diff (`git diff HEAD`) + target repo remote URL / branch / base SHA.
   - Posts to paired Mac `POST /api/session/handoff` → Mac daemon checks out or applies patch into a fresh isolated worktree (`../oa-handoff-<id>`), resumes the thread on local 35B `PQ4A` + real `bash`, and streams live back to the iPhone.
2. **Demote `Mac → iPhone` ("Take Offline"):**
   - When Mac goes to sleep, disconnects, or user taps **Take Offline**, `PureGpuZeratulViewController` snapshots the current thread's `GoalSpec`, recent transcript turns, and touched file spans into `threads.sqlite` and switches the thread's transport seamlessly to `LocalZeratulTransport` — zero lost context!

---

## 7. Real-World Performance & Quality Targets

| Metric | Target (6 GB iPhone — `PQ4A-Nano 1.7B`) | Target (8 GB iPhone 15 Pro / 16 Pro — `PQ4A-Edge 4B`) | Verification Method |
| :--- | ---: | ---: | :--- |
| **Cold launch to interactive composer** | `<= 350 ms` | `<= 300 ms` | Xcode Instruments launch trace |
| **S1 `Zealot-96M` multi-cartridge pass** | `<= 14 ms` (`80+ inf/s`) | `<= 11.5 ms` (`89+ inf/s`) | Physical iPhone `ZealotGymHost` burst (already proven `11.12 ms`!) |
| **S2 First-token latency (`TTFT`, `2K` crafted ctx)** | `<= 900 ms` | `<= 1,400 ms` | Physical iPhone `EdgeDecoderHost` receipt |
| **S2 Sustained decode throughput** | `>= 35 tok/s` | `>= 22 tok/s` | Physical iPhone Metal `mobile-pq4a-decode.c` bench |
| **Follow-up suggestion latency (`Use ⇥`)** | `<= 350 ms` | `<= 550 ms` | Post-`turn_complete` local non-thinking call |
| **`willResignActive` GPU drain (100 cycles)** | `<= 150 ms`, `0` `0xdead10cc` | `<= 150 ms`, `0` `0xdead10cc` | `ZeratulPureGpuTests` + physical iPhone lock/unlock stress test |
| **App Extension RSS (`NSE`/`Share`/`LiveActivity`)** | `< 20 MB` (`0` ML symbols) | `< 20 MB` (`0` ML symbols) | `release.sh` `nm` symbol gate + Instruments |
| **Offline airplane-mode coding task** | Clone-cached repo → `grep` → `edit` → Metal Diff card → `git_commit` → `Use ⇥` | Same + `Dragoon-Apply` & `4B` multi-file refactor | Physical iPhone E2E receipt |

---

## 8. Implementation Roadmap (`Waves Z1–Z6`)

| Wave | Scope & Deliverables | Key Files | Acceptance Gate |
| :--- | :--- | :--- | :--- |
| **Z1 — Standalone Boot & Unified Transport** | Make `PureGpuZeratulViewController` the default root VC (zero mandatory pairing gate); introduce `ZeratulBackendTransport` (`LocalZeratulTransport` + `RemoteHostZeratulTransport`); add `threads.sqlite` local store; wire Cloud PQ4A + local S1 Zealot immediately usable without a Mac; move `PureGpuPairViewController` to `+ Pair Mac` optional upgrade sheet. | `PsionicMobileApp.swift`, `ZeratulBackendTransport.swift`, `ZeratulLocalThreadStore.swift`, `PureGpuZeratulViewController.swift`, `PureGpuZeratulRenderPass.swift` | Fresh install on Simulator & physical iPhone launches straight into obsidian Zeratul UI, runs a live turn with `0` Macs paired, persists threads across relaunch, and still pairs via QR/LAN/Tailnet in 1 tap. |
| **Z2 — Real On-Device S2 Metal Streaming (`PMW1`)** | Add `com.apple.developer.kernel.increased-memory-limit` to main app entitlements; upgrade `vendor/psionic/psionic/platform/mobile-pq4a-decode.c` + `EdgeDecoderHost.swift` from diff-summary stub to full Metal 3/4 autoregressive token streamer (`Qwen4-1.7B` / `4B` `IQ4_NL`, Q8 KV cache, CPU lazy-`mmap` PLE, grammar-constrained tool calls); publish signed `PMW1` packs (`Ed25519` + `SHA-256`) + resumable Wi-Fi background downloader UI. | `vendor/psionic/psionic/platform/mobile-pq4a-decode.c`, `EdgeDecoderHost.swift`, `edge-decoder-policy.coax`, `PsionicMobile.entitlements`, `PsionicMobileMemoryArbiter.swift` | Physical 8 GB iPhone streams `>= 22 tok/s` offline in airplane mode with `wiredGpuPleBytes == 0`, `<= 150 ms` 100-cycle background drain, and `0` Jetsam kills. |
| **Z3 — Local Sandbox Tools & Embedded Git** | Build `ZeratulMobileToolRuntime`: `read`/`glob`/`grep`/`edit`/`write`/`diff`, statically linked `libgit2` (`clone`/`status`/`diff`/`log`/`commit`/`push`), iOS Document Picker security-scoped folder bookmarks, `Tassadar exec-vm-v1`, sandboxed `JavaScriptCore` eval, `web_fetch`, and Share Extension thread ingestion. | `ZeratulMobileToolRuntime.swift`, `ZeratulLocalGitHost.swift`, `ZeratulExecVmBridge.c`, `ShareViewController.swift` | Offline iPhone agent edits a real local git repo, renders inline Metal Diff cards, commits cleanly, and pushes over HTTPS when back online. |
| **Z4 — Full On-Device S1 + S1.5 Crafted Micro-Context Loop** | Author `#authority` `runtime/local/mobile/zeratul-local-loop.coax` (`0` surviving mutants) + `zeratul-memory-arbiter.coax`; fuse `Zealot-96M` (`Route`, `Evidence`, `MetaAttn`, `Verify`, `Flag-Sec`, `Redact`, `Select`) + optional `Dragoon-300M` (`DQ8`) + local post-turn follow-up suggestions (`Use ⇥`) into `ZeratulLocalDaemonHost`. | `runtime/local/mobile/zeratul-local-loop.coax`, `runtime/local/mobile/zeratul-memory-arbiter.coax`, `ZeratulLocalDaemonHost.swift`, `ZeratulPureGpuTests.swift` | `coax mutate --changed` achieves `0` surviving mutants; end-to-end local multi-round agent loop stays under `<= 4K` context per round and generates `< 550 ms` offline follow-up suggestions. |
| **Z5 — Seamless Desktop Upgrade & Thread Handoff** | Implement `POST /api/session/handoff` on `apps/psionic-code` daemon + `ZeratulHandoffBundle` (`zstd` compressed events + `GoalSpec` + git diff); add 1-tap **"Continue on Mac"** and **"Take Offline"** controls + clear `iPhone` / `Cloud` / `Mac` tool provenance badges + automatic Mac-disconnect fallback to on-device Zeratul. | `apps/psionic-code/src/server/server.ts`, `PureGpuZeratulSessionSupport.swift`, `ZeratulHandoffCoordinator.swift` | Start a thread offline on iPhone, edit a file, tap **Continue on Mac** on Wi-Fi/Tailnet, watch Mac apply patch in an isolated worktree and run `pnpm test`, then disconnect and keep working offline. |
| **Z6 — Physical Device Soak & TestFlight Release** | Full physical iPhone (6 GB + 8 GB) airplane-mode E2E certification, thermal + Jetsam telemetry audit, App Store §2.5.2 / `nm` extension purity check, and TestFlight release via `apps/psionic-mobile/ios/release.sh`. | `apps/psionic-mobile/ios/project.yml`, `apps/psionic-mobile/ios/release.sh`, `docs/psionic/` speed & soak receipts | All XCTests, Vitest, Coax `#authority` tests, and real device airplane-mode + Mac-handoff demos pass; signed IPA uploaded to TestFlight with `0` errors. |

---

## 9. Non-Goals & Hard Invariants

- **Never degrade the Paired Desktop experience:** Every existing pairing path (QR scanner, `$ psi pair` link, Bonjour LAN, Tailscale MagicDNS, Blind TLS Tunnel, APNs E2EE push) stays 100% intact and one tap away.
- **Never violate App Store §2.5.2:** Zero downloaded native executables, zero JIT codegen outside system `WKWebView`/`JavaScriptCore`, zero private frameworks (`AppleNeuralEngine.framework`), zero ML symbols linked into any App Extension.
- **Never call Google/Gemini directly from iOS:** All optional cloud escalation routes strictly through `https://openagents.com/api/v1` with on-device `Zealot-Redact` secret scrubbing first.
- **Never bypass `#authority` admission:** Model weights, Jetsam caps, thermal ceilings, background GPU drain deadlines (`<= 150 ms`), and Layer-1 safety blocks remain owned exclusively by `0`-mutant Coax `#authority` modules.
