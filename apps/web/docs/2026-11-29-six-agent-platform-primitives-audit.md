# Audit & Roadmap: The Six Foundational Agent-Platform Primitives

> **Date:** 2026-11-29  
> **Prompt / Benchmark:** Auditing OpenAgents (`OpenAgentsInc/openagents` + `OpenAgentsInc/openagents.com`) against the six core agent-infrastructure primitives widely cited as the pillars of the post-browser agent stack:
> 1. Shared memory system
> 2. Shared interface for chatting with different agents
> 3. Shared MCP / skills gateway
> 4. Ephemeral computers that spin up and down for agents
> 5. Inference gateway to use all models through
> 6. Talking to your computer and having it turn into text
>
> **Product Principle:** Even though point solutions exist for each individual pillar, OpenAgents' compounding advantage is **owning all six in one coherent, open-protocol, whisper-quiet ADE** across Web (`openagents.com`), Desktop, and Mobile — configured conversationally by your agent instead of via six fragmented dashboards and billing accounts.

---

## Executive Scorecard

| # | Pillar | Current Maturity | What Already Exists in OpenAgents | Biggest Missing Product Piece (to Be Best-in-Class) |
|---|---|---:|---|---|
| **1** | **Shared Memory System** | **70%** | Hash-chained `MemoryLedgerStore` + Confect `memory` + distillation (`memory-distillation.ts`), `openagents/core/memory.coax` wired into `oa-worker`, cross-runtime 16k `context-handoff.ts`, historical multi-harness `ATIF-v1.8` archive (`#14184`), briefing seen/interest ledger (`#52`) | External agent-callable `openagents.memory.*` MCP hub (so Claude Code / Codex / Cursor / Goose share one live memory), semantic/vector + entity-graph retrieval, team vs. private scopes, and zero-UI conversational inspection/editing |
| **2** | **Shared Interface for Chatting with Different Agents** | **90%** | Unified `@effect/ui` ADE (Web + Desktop WKWebView + iOS WKWebView), pure Effect v4 ACP v1+v2 SDK (`src/acp/`, 41 Official ACP Registry agents `#42`–`#44`), remote adapters (`Devin`, `OpenClaw`, `OpenAI-Compat`, `A2A` `#46`), runtime-first `T3Composer` picker + `Shift`-click cross-runtime fan-out + 16k `switch-runtime` handoff + adaptive `InspectorPane` (`#47`), non-repo knowledge mode (`#52`) | Browser-grade `Ctrl+Tab` MRU + pinned cross-thread reference tabs + ultrawide split-thread compare + Day-0 conversational endpoint attach (`#56`), judge/diff-merge view for multi-agent fan-out, and monorepo consolidation (`#72`) eliminating Desktop/iOS tarball lag |
| **3** | **Shared MCP / Skills Gateway** | **75%** | Effect MCP `2026-07-28` server (`Gateway.ts`, `ProgressiveGateway.ts`, `OAuthServer.ts` OAuth 2.1 + PKCE + scopes, `CredentialVault.ts`, `OutputSchemaValidator.ts`, 92 built-in `openagents.*` tools), `MCP-over-ACP` tunneling (`mcpOverAcp.ts`), `oa-mcp.cjs`, `openagents/core/mcp.coax` (`#14175`), Test-Time Capabilities (`#53`, signed `NIP-EXT` + `openagents.grant.v1`) | **Upstream third-party MCP server federation** (one hosted/local gateway URL that aggregates all your external MCPs + OAuth tokens + skills + approval gates for *every* external harness), semantic/embedding progressive tool routing across 1,000+ tools, and portable `SKILL.md` / `NIP-EXT` marketplace/sync |
| **4** | **Ephemeral Computers for Agents** | **65%** | Cloud Run `oa-sandbox-bridge` (`src/sandbox/bridge-server.ts`, `Dockerfile.sandbox`, 1s warm git cache, `0600` unlinked ephemeral creds, PTY + headless Chromium live/authenticated preview, Convex workspace checkpoints + atomic turn recovery), Coax `oa-boat` sandbox SDK (`coax/lib/boat/boat.coax`), and enrolled personal computers (`DesktopHostHub`, `desktop-host-bridge.mjs`, Zero-VNC `openagents-environment` `#14174`) | **True per-session disposable microVMs** (Firecracker / Modal / Fly / Vercel Sandbox) with hard kernel isolation, sub-second hibernate-to-zero & instant wake, CoW filesystem snapshots & parallel branch forks, root/Docker-in-Docker, and a public/MCP `openagents.computers.{spawn,exec,snapshot,fork,expose_port,destroy}` API |
| **5** | **Inference Gateway for All Models** | **60%** | Coax multi-wire `coax/lib/gateway/gateway.coax` (Open Responses, Chat Completions, Anthropic Messages, Gemini), loopback sandbox credential proxy (`src/sandbox/providers.ts`), `ProviderAccountService` + AES-256-GCM `ProviderVaultCrypto`, `HybridOffloadRouter` + `FireLoopMonitor` (`#54` frontier ↔ local GPU/Pylon offloading + savings ledger), Cloud SQL + Convex credit/balance ledger (`pay/`, `oa_analytics`) | **External unified Inference Gateway API (`https://api.openagents.com/v1/{responses,chat/completions,messages}`)** usable by *any* third-party harness with one OpenAgents key/OAuth token: smart failover/hedging, prompt-cache-affinity sticky routing, BYOK + managed-credits fallback, per-task/per-agent spend ceilings, Day-0 model catalog, and ATIF observability |
| **6** | **Talk to Your Computer → Text** | **70%** | Native on-device Apple Silicon **Parakeet** ASR (`apps/openagents-cli/dictate*.coax`, `parakeet.coax`, `apps/shared/dictation*.coax`, `dictation-terms.tsv`), terminal `Ctrl+Space` dictation (`coder/tui/dictation.coax`), `VoiceService.ts` + `src/shared/voice.ts` + Desktop/iOS native voice duplex bridge (`1dfbcb4cda` `#14177`), `metaverse/voice.coax` + `pay/voice-meter.coax` | **System-wide OS-level Push-to-Talk dictation into ANY focused app** (macOS/Windows/Linux Accessibility/CGEvent injection using zero-latency resident local Parakeet + repo/app context-aware post-processing + disfluency cleanup + "dictate anywhere vs. talk to agent" toggle) and iOS Action Button / Lock Screen / keyboard capture |

---

## Detailed Pillar-by-Pillar Audit

### 1. Shared Memory System

#### What We Already Have
- **Hash-Chained Verifiable Memory Ledger (`openagents.com` + `openagents`):**
  - `src/shared/memory-ledger.ts`, `src/server/MemoryLedgerStore.ts`, `confect/memory.impl.ts`, `convex/memory.ts`: Scoped facts (`Remember`, `Revise`, `Forget`), content & chain digests (`MEMORY_GENESIS_DIGEST`), conflict grouping (`groupMemoryConflicts`), validity windows (`isFactActiveAt`), ranking (`rankMemoryFacts`), and fail-closed secret scanning (`scanMemoryWriteForSecrets`).
  - `openagents/core/memory.coax` wired directly into `oa-worker` (`d952e21ce8` `#14172`).
- **Automatic Distillation & Evals:** `src/shared/memory-distillation.ts` + `scripts/eval-memory-distillation.mjs`.
- **Cross-Harness Historical Archive (`#14184`):** Canonical, secret-redacted `ATIF-v1.8` ingestion & data-mining API/MCP (`src/shared/atif-traces.ts`, `src/server/TraceArchiveStore.ts`, `src/mcp/TracesControlPlane.ts`, `openagents` CLI uploader `30136f42fe`) covering **Antigravity, Claude Code, Codex, OpenAgents Desktop/Coder, and OpenCode**.
- **Cross-Runtime Working Memory:** 16k deterministic session handoff (`src/shared/context-handoff.ts`, `#47`), `MWW_PINNED` non-evictable context slot (`#14171`), and seen/interest memory in `BriefingService.ts` (`#52`).

#### What's Missing
1. **Universal External Memory MCP Endpoint (`openagents.memory.*`):** Expose `memory.search`, `memory.remember`, `memory.revise`, `memory.forget`, and `memory.brief_context` directly on `/mcp/gateway` with scoped OAuth tokens so Claude Code, Codex, Cursor, Goose, and OpenClaw read and write the *exact same* personal/team memory ledger in real time.
2. **Hybrid Semantic + Lexical + Temporal Retrieval:** Upgrade `rankMemoryFacts` from lexical/tag matching to hybrid vector + BM25 + recency/validity decay with provenance citations back to the originating `ATIF-v1.8` turn or URL.
3. **Entity/Contradiction Resolution & Background Dreaming:** Periodic background distillation (extending `memory-distillation.ts`) that merges duplicate facts across harnesses, flags contradictions, and promotes recurring project conventions automatically.
4. **Team / Project / Private ACLs & Conversational Memory Control:** Clean separation between personal (`account`), project (`project`), and org (`team`) memory namespaces, plus zero-UI conversational commands (*"What do you remember about our deploy process?"*, *"Forget that old staging URL"*).

---

### 2. Shared Interface for Chatting with Different Agents

#### What We Already Have (Strongest Pillar — ~90% Built)
- **One Unified `@effect/ui` Frontend Across All Surfaces:** Web (`openagents.com`), Desktop (`apps/openagents-desktop` WKWebView), and iOS (`apps/openagents-ios` WKWebView) share one quiet monochrome ADE UI.
- **Universal Runtime Protocol Support (Epic `#48`, Closed):**
  - Pure Effect v4 ACP v1+v2 SDK (`src/acp/`, zero Zod, Stdio/HTTP/WS transports, full capabilities `#42`–`#43`) + 41 Official ACP Registry agents (`AcpRegistryService.ts`, `#44`).
  - Remote control-plane adapters (`DevinCloudAdapter`, `OpenClawGatewayAdapter`, `OpenAiCompatAgentAdapter`, `A2aAgentAdapter`, `ExternalSessionSync`, `#46`).
  - Runtime-first grouped `T3Composer` picker + `Shift`-click cross-runtime fan-out + 16k `POST /api/sessions/:id/switch-runtime` handoff + capability-adaptive `InspectorPane` (`#47`).
  - Conversational onboarding (`openagents.runtimes.*`, `#45`) + predictive ghost-text omnibar & URL reader (`#49`) + non-repo Knowledge/Reader mode (`#52`).

#### What's Missing
1. **Browser-Grade Tab Ergonomics & Day-0 Model Attach (`#56` — final issue in Epic `#57`):** `Ctrl+Tab` MRU thread switcher, `⌘1–9` thread cycling, cross-thread Pinned Reference Tabs, optional ultrawide split-thread compare, and 1-step conversational `openagents.runtimes.attach_model_endpoint` + `registry_whats_new`.
2. **Multi-Agent Fan-Out Compare & Synthesis View:** When `Shift`-clicking multiple runtimes (e.g., Claude Code + Codex + Gemini + oa-worker) on the same prompt, offer a quiet inline diff/synthesis action (*"Compare outputs / pick winner / merge into main thread"*) rather than purely separate threads.
3. **Single-Repo Native Freshness (Consolidation Epic `#72`):** Eliminating `web-ui.tar.gz` so Desktop and Mobile automatically ship every new runtime adapter and ADE capability on commit 0.

---

### 3. Shared MCP / Skills Gateway

#### What We Already Have
- **Production Effect MCP `2026-07-28` Stack (`src/mcp/`):**
  - `Gateway.ts`, `ProgressiveGateway.ts`, `ControlPlaneServer.ts` (92 typed `openagents.*` tools across Projects, Runtimes, Browser, Capabilities, Preview, Traces, Web/Reader, Mail/Calendar/Notes, Briefings).
  - `OAuthServer.ts` (OAuth 2.1 + PKCE + fine-grained `mcp:read` / `mcp:write` scopes), `OAuthClient.ts`, `CredentialVault.ts`, `OutputSchemaValidator.ts`, `Subscriptions.ts`, `ext/{Apps,Elicitation,Events,Tasks}`.
  - `MCP-over-ACP` tunneling (`src/acp/capabilities/mcpOverAcp.ts`), stdio bridge (`scripts/run-mcp-stdio.mjs`), sandbox shim (`src/sandbox/oa-mcp.cjs`), and Coax native MCP (`coax/lib/mcp/` + `openagents/core/mcp.coax` in `oa-worker`, `#14175`).
- **Test-Time Capabilities (`#53`):** Draft → bounded evaluation → `CapabilityAdmissionCard` → separated `openagents.grant.v1` operational grants (`reads`/`writes`/`network`/`process`/`delegates`) + signed `NIP-EXT` manifests.

#### What's Missing
1. **Upstream Third-Party MCP Server Federation (True Universal Gateway):** Allow users to register *any* external remote Streamable HTTP / SSE MCP server (or local Desktop stdio MCP via `DesktopHostHub`) once under their OpenAgents account so **one single URL (`https://openagents.com/mcp/gateway`)** serves all connected third-party MCPs + OpenAgents native tools + unified OAuth token refresh + unified `ApprovalCard` / `openagents.grant.v1` gating to *every* agent harness (Claude Code, Codex, Cursor, Antigravity, Goose, OpenClaw).
2. **Semantic Progressive Tool Discovery at Scale:** Extend `ProgressiveGateway.ts` from keyword/namespace routing to hybrid semantic retrieval so connecting 30+ MCP servers (500–2,000 tools) injects only the top 5–10 relevant tool schemas per turn without bloating context windows.
3. **Unified Skills (`SKILL.md` / `NIP-EXT`) Registry & Cross-Harness Sync:** Sync user/team skills and admitted Test-Time Capabilities cleanly across `oa-worker`, Desktop, Cloud Sandboxes, and external ACP agents (exporting/mounting `.agents/skills/` automatically inside every sandbox and local workspace).
4. **Gateway Audit Log, Replay & Per-Client Scoped Tokens:** Let users issue per-agent or per-project MCP gateway tokens (e.g., *"read-only Notion + Linear for my Codex CLI"*) with real-time tool-call audit and instant revocation.

---

### 4. Ephemeral Computers That Can Spin Up / Down for Agents

#### What We Already Have
- **Cloud Sandbox Bridge (`src/sandbox/` + `Dockerfile.sandbox`):**
  - Authenticated NDJSON streaming bridge (`bridge-server.ts`), warm `/workspace-cache` (`~1s` `git clone --local --shared`), `0600` ephemeral unlinked provider creds, PTY (`pty-manager.ts`), Live Preview & isolated `authenticated_external` headless Chromium (`preview-manager.ts`, `#50`), Convex workspace checkpoints + multi-instance atomic turn resume (`turns:claimTurnForResumeInternal`), and canary CD (`deploy/sandbox/cloudbuild-canary.yaml`).
- **Coax `oa-boat` Sandbox SDK (`coax/lib/boat/boat.coax`):** Typed Coax client for sandboxes, commands, files, saved snapshots, SSH keys, archiving/resume, and detached cursor-attached execution (`#13474`).
- **Enrolled Personal Computers (`DesktopHostHub.ts`, `desktop-host-bridge.mjs`, `openagents-environment` `#14174`):** Zero-VNC fleet daemon turning a user's Mac mini / Linux workstation / GPU box into a resumable remote computer with signed auto-updates.

#### What's Missing
1. **True Per-Session / Per-Task MicroVM Isolation & Lifecycle:** Replace shared multi-session Cloud Run containers (`--max-instances 4`) with hard-isolated per-agent microVMs (Firecracker / Fly Machines / Modal / Vercel Sandbox / `oa-boat` backend) supporting arbitrary packages, root/Docker-in-Docker, and untrusted code execution with zero cross-session blast radius.
2. **Sub-Second Hibernate-to-Zero, Wake-on-Event & CoW Filesystem Forking:**
   - Snapshot memory/disk state automatically after idle timeout (near-\$0 idle cost) and wake in `<1s` on user message, webhook, cron, or subagent call.
   - Instant copy-on-write **computer forks** so parallel agents (e.g., 3 competing approaches or a PR verifier) branch from the exact warm build cache without re-running `pnpm install`.
3. **First-Class Agent & External API (`openagents.computers.*`):**
   - Expose `computers.spawn`, `computers.exec`, `computers.snapshot`, `computers.fork`, `computers.expose_preview_url`, `computers.hibernate`, and `computers.destroy` via REST + MCP `/mcp/gateway` + CLI (`openagents computer ...`) so both OpenAgents threads and external agents/workflows can spin up ephemeral computers on demand.
4. **Unified Compute Router (Cloud MicroVM ↔ Enrolled Desktop/GPU):** Automatically pick between an ephemeral cloud microVM and the user's enrolled Desktop/GPU machine (`DesktopHostHub`) based on repo locality, OS/Xcode/GPU needs, and policy.

---

### 5. Inference Gateway to Use All Models Through

#### What We Already Have
- **Multi-Wire Coax Gateway (`coax/lib/gateway/gateway.coax`):** Translates one canonical `GwRequest` / `GwEvent` shape across OpenAI Responses, Chat Completions, Anthropic Messages, and Gemini streams — keeping keys out of event streams.
- **Encrypted Provider Vault & Loopback Sandbox Proxy (`openagents.com`):** `ProviderAccountService.ts`, `ProviderVaultCrypto.ts` (AES-256-GCM), `src/shared/provider-adapter-core.ts`, and `src/sandbox/providers.ts` (loopback HTTP proxy so sandbox disks never hold raw provider API keys).
- **Hybrid Offloading & Runaway Loop Guard (`#54`):** `HybridOffloadRouter.ts` + `FireLoopMonitor.ts` automatically offload System-One tasks to local open-weight / Desktop GPU / Pylon models with transparent frontier fallback, savings ledger, and early-stop protection.
- **Metering & Credit Ledger:** `src/shared/usage.ts`, `pay/` `#authority` pricing rules, `oa_analytics` billing ledger, and real-time Convex `accountBalances` HUD projections.

#### What's Missing
1. **External OpenAI / Anthropic / Gemini-Compatible Inference Gateway Endpoint:**
   - Expose `https://api.openagents.com/v1/responses`, `/v1/chat/completions`, and `/v1/messages` authenticated with a single OpenAgents API key or OAuth token so *any* harness (`oa-worker`, Claude Code, Codex, Goose, Aider, OpenClaw, custom SDK scripts) routes across Anthropic, OpenAI, Google Gemini, xAI, OpenRouter, Fireworks, Together, and enrolled Pylon/Ollama GPUs through **one unified endpoint**.
2. **Smart Routing, Prompt-Cache Affinity & Failover:**
   - Sticky provider/region routing to preserve 80–90% prompt-cache hit rates across multi-turn agent loops.
   - Automatic fallback & rate-limit hedging across BYOK keys, managed OpenAgents credits, and local Pylon/Desktop GPUs (reusing `HybridOffloadRouter`).
3. **Zero-Config Day-0 Model Catalog & Spend Controls:**
   - Dynamic model registry (`#56`) so newly released frontier models work on Day 0 without app updates.
   - Per-key, per-agent, and per-session USD spend caps, real-time `x-openagents-cost-usd` response headers, and integrated `FireLoopMonitor` runaway-spend circuit breakers.
4. **Unified Gateway Observability into `ATIF-v1.8`:** Opt-in owner-encrypted (`#55`) trace logging of latency (TTFT, tok/s), cache hit ratio, cost, and errors across every model call.

---

### 6. Ability to Just Talk to Your Computer and Have It Turn Into Text

#### What We Already Have (Deep Native Foundation!)
- **On-Device Apple Silicon Parakeet ASR (`openagents`):**
  - `apps/openagents-cli/dictate*.coax`, `parakeet.coax`, `apps/shared/dictation*.coax`, `dictation-terms.tsv`, `bench/voice/parakeet-*.json` — fast, 100% local speech-to-text with zero cloud audio leakage!
  - Terminal `Ctrl+Space` dictation in `coder/tui/dictation.coax` (`#authority` draft/focus/consent guard).
- **Unified Web + Desktop + Mobile Voice Layer (`#14177`):**
  - `src/client/services/VoiceService.ts`, `src/shared/voice.ts`, `Settings → Voice`, `apps/openagents-desktop/Window+Voice.swift`, `apps/openagents-ios/Sources/VoiceDictationController.swift`, and `metaverse/voice.coax` + `proto/openagents/voice/v1alpha1/voice.proto` + `pay/voice-meter.coax`.

#### What's Missing (The Last Mile to "Wispr Flow / Superwhisper" Magic)
1. **System-Wide OS-Level Push-to-Talk Into *Any* App (Desktop App):**
   - Currently `openagents dictate` prints to stdout/JSON and never pastes/types, and Desktop dictation only targets OpenAgents' own composer (`apps/INVARIANTS.md`).
   - Add an **opt-in System-Wide Dictation** mode in `apps/openagents-desktop`: hold a global hotkey (e.g. `Fn` / `Option+Space`), transcribe instantaneously via a warm resident local Parakeet process (`<150ms` end-of-speech latency, 100% local audio privacy), and inject clean text into the currently focused field of *any* macOS/Windows/Linux app (Slack, Chrome, Linear, Xcode, terminal, email) via Accessibility / CGEvent / clipboard-preserve.
2. **Context-Aware Cleanup & Developer Vocabulary:**
   - Automatically bias recognition & lightweight local post-processing (using System-One / local model via `HybridOffloadRouter`!) with custom dictionary (`dictation-terms.tsv`), active repo file paths & symbol names, filler/disfluency removal (*"um, scratch that, actually make it..."*), and clean punctuation/formatting — without changing meaning or adding latency bloat.
3. **Dual Gesture: "Dictate Anywhere" vs. "Speak to Your Agent":**
   - Gesture 1 (e.g., hold `Fn`): transcribe directly into whatever app cursor is active.
   - Gesture 2 (e.g., `Fn+Space` or voice prefix): open floating quick-capture / route spoken instruction directly to your active OpenAgents thread or create a background task — returning a concise whisper/notification when done!
4. **Mobile Everywhere Capture (iOS Companion):**
   - Lock Screen / Control Center / iPhone Action Button 1-tap voice capture (`VoiceDictationController.swift`) that transcribes locally/fast and either copies text or dispatches directly to a cloud/desktop agent thread, plus optional iOS custom dictation keyboard extension.
5. **Browser Push-to-Talk Polish (Web):**
   - Reliable push-to-talk + streaming partial transcript inside `T3Composer` on `openagents.com` (using browser speech / hosted Parakeet/Gemini streaming endpoint with clear mic indicator and instant `Enter` / auto-submit option).

---

## Prioritized Product Roadmap (Ordered for Maximum Compounding Leverage)

Keep the UI whisper-quiet and agent-configured across every track (no settings bloat; agents configure memory, MCP servers, sandboxes, model routes, and dictation vocabulary via `openagents.*` tools).

### Wave A — Close Current Sprints & Unify the Codebase (Immediate)
1. **Finish Epic `#57` (`#55`, `#56` + Live E2E):** Completes ADE browser ergonomics, Day-0 model endpoint attach, sovereign `NIP-98`/`NIP-AGENT`/`NIP-ATIF`, and held-out `eval:ade`.
2. **Execute Consolidation Epic `#72` (`#67`–`#71`):** Move core product (`web/`) into public `OpenAgentsInc/openagents` so Web, Desktop, and iOS build from one source tree with zero tarball lag.

### Wave B — Turn Internal Primitives into External Cross-Harness Platforms (Highest Leverage)
3. **`[PLAT-1]` Universal Shared Memory MCP Hub:** Expose `openagents.memory.*` over `/mcp/gateway` with scoped OAuth tokens, hybrid vector+lexical+temporal retrieval, background cross-harness distillation (merging `ATIF-v1.8` traces + live facts), and team/project/private scopes.
4. **`[PLAT-2]` Federated MCP & Skills Gateway:** Add upstream third-party MCP server proxying + OAuth token lifecycle + semantic progressive tool routing + `SKILL.md`/`NIP-EXT` cross-harness sync + per-client scoped tokens on `https://openagents.com/mcp/gateway`.
5. **`[PLAT-3]` Unified All-Models Inference Gateway (`/v1/responses`, `/v1/chat/completions`, `/v1/messages`):** Public/authenticated multi-wire inference gateway combining BYOK + OpenAgents credits + `HybridOffloadRouter` (local GPU/Pylon) + prompt-cache sticky routing + per-key spend caps + `FireLoopMonitor` circuit breakers + encrypted `ATIF` traces.

### Wave C — Next-Gen Compute & System-Wide Voice (Differentiating Moats)
6. **`[PLAT-4]` Ephemeral Agent Computers (`openagents.computers.*`):** Per-session hard-isolated microVMs (Firecracker / `oa-boat` / Fly / Modal adapter) with `<1s` hibernate/wake, CoW filesystem snapshot & branch-forking for parallel agents, exposed preview ports, and unified routing alongside enrolled Desktop/GPU hosts.
7. **`[PLAT-5]` System-Wide OS Dictation & Voice-to-Agent (`openagents-desktop` + iOS + Web):** Opt-in global hold-to-talk hotkey powered by resident local Parakeet (`<150ms`, 100% local audio privacy), repo/dictionary-aware disfluency cleanup, text injection into *any* OS app, dual "dictate anywhere vs. dispatch to agent" hotkey, and iOS Action Button / Lock Screen capture.
8. **`[PLAT-6]` Multi-Agent Fan-Out Synthesis & Judge Merge:** Quiet side-by-side compare / diff-merge / winner selection when dispatching prompts across multiple runtimes simultaneously.

---

## Surface Placement Alignment (Web / Desktop / Mobile)

Aligns strictly with [`docs/2026-11-29-master-three-app-scope.md`](./2026-11-29-master-three-app-scope.md):

| Primitive | Web (`openagents.com` — Primary Control Plane) | Desktop (`openagents-desktop`) | Mobile (`openagents-ios`) |
|---|---|---|---|
| **1. Shared Memory** | Canonical ledger, `/mcp/gateway` memory endpoint, conversational inspection/revocation | Local `oa-worker` & local ACP agent memory sync + offline cache | Quick recall & conversational memory edits on the go |
| **2. Shared Agent UI** | Primary ADE workspace, all cloud/remote runtimes, split compare, Day-0 endpoints | Same `@effect/ui` UI + local ACP spawning (`claude-code`, `codex`, `goose`) & zero-latency git | Same `@effect/ui` UI scoped to supervision, approvals, quick steers, & briefings |
| **3. MCP / Skills Gateway** | Hosted `/mcp/gateway` federation hub, OAuth token vault, `CapabilityAdmissionCard` | Local stdio MCP bridge into the shared gateway + local `.agents/skills` sync | Push-driven approval for gated tool/capability calls |
| **4. Ephemeral Computers** | MicroVM orchestration, `openagents.computers.*` API, live preview/browser inspection | Enrolled personal computer host (`openagents-environment`), local Docker/Xcode/GPU execution | Monitor running computers, approve commands, view preview links |
| **5. Inference Gateway** | Unified `/v1/*` API endpoint, BYOK + credit routing, spend caps, ATIF analytics | Local Pylon / Apple Silicon / Ollama offload node plugged into gateway | Usage/savings visibility & runaway-loop alerts (`FireLoopNotice`) |
| **6. Talk-to-Computer** | Browser push-to-talk composer (`VoiceService.ts`) | **System-wide OS push-to-talk dictation into ANY app** (local resident Parakeet) + voice-to-agent | Action Button / Lock Screen voice capture → agent or clipboard |
