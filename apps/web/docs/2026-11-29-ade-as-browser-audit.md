# Audit: OpenAgents as the "ADE as the New Browser"

**Date:** 2026-11-29  
**Baseline Audited:** `OpenAgentsInc/openagents.com` (`origin/main` @ `b21a86b`, post-Epic `#41`, post-P0/P1/P2 visual parity polish `b3f8efb`, and **Epic `#48` `#42`–`#47` 100% shipped & verified**)  
**Tracked Execution Epic:** OpenAgentsInc/openagents.com#57 (`#49`–`#56`)  
**Related Audit:** [`docs/2026-11-29-universal-agent-frontend-audit.md`](./2026-11-29-universal-agent-frontend-audit.md)

---

## 1. Executive Verdict

**Honest overall alignment today: ~68% — OpenAgents already nails the *multi-model / multi-agent neutrality* and *tab/workspace replacement* layers better than single-lab ADEs, and already owns the rarest primitives needed for the rest (CDP interactive browser takeover, AES-256-GCM vaults, OAuth 2.1, `ApprovalCard`, durable routines, document extraction).**

However, OpenAgents today is still **~85% software-engineering-shaped** and **~35% general-browser-replacement-shaped**. Three decisive gaps separate us from fulfilling the entire "ADEs are becoming the new browsers" thesis:

1. **The #1 missing threshold called out directly in the post — Frictionless Service Sign-In Beyond MCP/Plugins:** Our existing CDP engine (`src/sandbox/preview-manager.ts`) has interactive JPEG streaming, visible agent cursor, and **Take control / Release control** handoff, *but it is hard-locked to `localhost` dev servers* and has no **Encrypted Authenticated Browser Profile Vault** or **1-click consumer OAuth** (Gmail, Calendar, Notion, Slack, X/RSS).
2. **Predictive Prompt Box & Omnibar Web/Paper Ingestion:** Our composer (`T3Composer`) is a strong coding prompt box, *but does not yet support predictive next-prompt ghost text* (official ACP RFD `prompt_suggestions_update`, `Tab` to accept) or instant omnibar URL/arXiv/article ingestion.
3. **Knowledge, Email & Anti-Slop Briefing Workflows:** We have scheduled `projectRoutines`, `effect/workflow`, `MemoryLedgerStore`, `DocumentText` extraction, `html_render`, and `ApprovalCard`, *but no non-repo Reader/Research/Inbox mode, no email triage + draft-approval loop, and no agent-curated Signal-over-Slop daily briefing surface* to replace doom-scrolling.

---

## 2. Thesis-by-Thesis Audit Matrix

| Thesis from Post | Current Score | What `openagents.com` Already Ships on `main` | What Is Missing / Needs to Be Built |
| :--- | :---: | :--- | :--- |
| **1. Model & Agent Independence**<br>*"Never switch ADE apps just to try the new model of the week; one ADE per frontier lab doesn't work."* | **~92%** | Pure Effect v4 ACP (`src/acp/`, v1+v2, Stdio/WS/Streamable HTTP — `#42`), full ACP client capabilities (`#43`), 41 active Official ACP Registry agents (`devin`, `grok-build`, `muse-code`, `claude-acp`, `codex-acp`, `gemini`, `opencode`, `cursor`, `goose`, etc.) + multi-instance local ACP (`hermes`, `openclaw`) (`#44`), conversational zero-UI-bloat `openagents.runtimes.*` setup (`#45`), Remote Loop Adapters (Devin API v3, OpenClaw WS, Hermes SSE, A2A — `#46`), multi-runtime orchestration + 16k handoff (`#47`), plus multi-provider accounts (`Anthropic`, `OpenAI`, `Google`, `OpenAgents Managed`). | **Day-0 "model of the week" friction:** Adding a brand-new standalone frontier model (e.g., via OpenRouter, xAI, or a custom OpenAI-compat inference endpoint) still goes through agent-loop registration instead of a 10-second model-endpoint attach; no automatic notification when the ACP Registry publishes a newly released harness. |
| **2. Tab Replacement & Cognitive Organization**<br>*"Vertical tabs per project, horizontal tabs within a session, side chats — tabs as brain/notes/todo list."* | **~88%** | Left `ServiceRail` + `Projects v2` vertical switcher + `Sidebar` Pinned/Recent + bottom lifecycle inbox shelves (`Active / Snoozed / Settled / Archive` turning threads into a real todo brain); horizontal `RightPanelTabs` (Diff, Files, Terminal, Preview, Side Chat — plus capability-adaptive Remote Session / Linked PR / Artifacts / Activity in `#47`); ephemeral `/side` chats; `TimelineMinimap`, `ThreadFindBar`, `⌘K` `CommandPalette`; persistent `.library/` artifacts & hash-chained `MEMORY.md` (`MemoryLedgerStore`). | **Browser-grade multi-tab & pinned reading tabs:** Main canvas is strictly one thread at a time (no horizontal browser-like pinned thread/document tabs, no split-pane side-by-side threads, no `⌘1–9` / `Ctrl+Tab` MRU cycling, and no persistent pinned web/paper tab that stays open as you switch threads). |
| **3. Prompt Box Replacing the Search Bar (+ Next-Prompt Prediction)**<br>*"Prompt box takes over search; Codex predicts your next prompt in that box."* | **~62%** | Clean monochrome `T3Composer` with `@file`/`@pr` fuzzy mentions, multi-format uploads (`SessionUploadStore` + `documentTextWorker.mjs`), follow-up turn queue (`composerRoutes.ts`), voice + live duplex (`VoiceService`), `Shift`-click multi-runtime fan-out, and quiet sub-bar. | **(a) Predictive next-prompt ghost text:** Official ACP already defines `prompt_suggestions_update` (`agent-client-protocol/docs/rfds/prompt-suggestions.mdx`), which we do not yet advertise in `src/acp/` or render as `Tab`-acceptable ghost text in `T3Composer` (nor emit from native `oa-worker` cache-warm turns).<br>**(b) Omnibar URL & quick-answer mode:** Pasting a URL (arXiv, blog, docs, thread) does not auto-fetch/parse into an attached readable source card, and there is no sub-second search/lookup fast path. |
| **4. Eating Browser Usage**<br>*"Talk to research papers, 5 versions of a blog post until one clicks, email triage & draft approval, stop doom-scrolling."* | **~48%** | Isolated multi-format document extraction (`src/server/DocumentText.ts` / `documentTextWorker.mjs`), sandboxed interactive monochrome HTML artifacts (`html_render` in `src/sandbox/preview-manager.ts`), `ApprovalCard` human-in-the-loop gate, `projectRoutines` cron schedules, durable `effect/workflow` pipelines, and Mobile Push + iOS Live Activities. | **(a) Non-repo / Knowledge-first workspace mode:** Chat header, floating `ThreadDetailsCard`, and Projects still lean heavily on git/repo chrome (`Commit, push & PR`, `Changes`, `branch: main`, `2 repos`).<br>**(b) Built-in URL / Paper / PDF Reader + "Explain 5 Ways":** No first-class URL/arXiv reader surface with figure/citation view and interactive `html_render` explainer tabs.<br>**(c) Email Triage + Draft-for-Approval:** No Gmail/Outlook connector or Approval-ready email draft card (`Approve & Send`, `Edit`, `Snooze`, `Archive`). |
| **5. Simple Service Sign-In So Agents Can Act on Our Behalf (THE BIGGEST GAP)**<br>*"MCPs and plugins still add too much friction; we're comfortable logging into browsers and storing sessions/passwords."* | **~38%** | World-class *security foundation*: zero-dependency Chromium CDP engine with live interactive JPEG stream + **Take control / Release control** (`src/sandbox/preview-manager.ts`), RFC 9728 / OAuth 2.1 + PKCE client (`src/mcp/OAuthClient.ts`), AES-256-GCM encrypted credential vaults (`ProviderVaultCrypto.ts`, `McpCredentialVault.ts`), ephemeral RAM-only `SecretRequestCard` + 1Password `op://` (`OnePasswordSecretProvider.ts`), and ACP `elicitation/create` (`mode: "url"`) + Terminal Auth (`#43`). | **(a) Authenticated External Browser Session Vault:** `preview-manager.ts` strictly enforces loopback-only (`localhost`) URLs and discards profiles. Users cannot click *"Sign in via browser"*, log into Gmail/Notion/Stripe/X/internal tools once using their passkey/password manager, persist the encrypted session per origin, and let agents act with per-action write approvals.<br>**(b) 1-Click Consumer OAuth Connectors:** Zero turnkey OAuth apps for everyday consumer/knowledge services (Google Workspace, Slack, Notion, X) — everything beyond GitHub/Linear/Jira requires manual MCP URLs or API keys.<br>**(c) Desktop Browser Session Bridge:** `desktop-host-bridge.mjs` does not yet offer an opt-in per-domain relay to a user's already-logged-in local Mac browser. |
| **6. Post-AI Internet & Signal-over-Slop Curation**<br>*"Flooded with agents & slop; need AI to manage volume and tell me what I ought to read the moment it's available."* | **~45%** | Scheduled `projectRoutines`, durable `effect/workflow` pipelines, provenance-tracked `MemoryLedgerStore` (remembers user goals, preferences, and prior context across threads), and coalesced Mobile Push / Live Activities (`MobilePushService.ts`). | **Signal Briefing & Anti-Slop Feed:** No unified **Briefings / Inbox** view or routine templates for monitoring RSS, arXiv, X/HN, newsletters, and email; no seen/dedupe ledger preventing repeat slop; no ranked *"Read now / Ask agent / 5 versions / Mute topic"* cards pushed to chat & mobile when high-signal items drop. |

---

## 3. Deep Dive Into Each Gap & What We Should Add

### 3.1 Gap #1 (P0 Strategic Unlock): Browser-Grade Authenticated Service Sessions ("Sign In Once, Agent Acts With Approval")

The author's sharpest product insight is right on target: **MCP servers and plugin config screens will never reach mainstream browser comfort.** Users already have 15 years of muscle memory for *"open a tab, sign in with Google/Passkey/1Password, stay signed in."*

OpenAgents has a massive unfair advantage here because we **already built 70% of this engine** in `src/sandbox/preview-manager.ts` + `src/server/secrets/` + `src/mcp/OAuthClient.ts`:
- `preview-manager.ts` already runs lazy headless Chromium over Node 24's built-in `WebSocket` (zero Playwright npm bloat) with adaptive JPEG streaming, click/type forwarding, visible agent cursor, and **Take control / Release control** handoff.
- `ProviderVaultCrypto.ts` + `McpCredentialVault.ts` already encrypt per-account blobs with AES-256-GCM + AAD ownership binding.
- `ApprovalCard` + `MobilePushService` already pause agent actions for 1-tap human approval on web and iOS Live Activities.

**What to add (without bloating the UI):**
1. **Authenticated Cloud Browser Profiles (`BrowserSessionVaultService` + `AgentBrowserMode` in `preview-manager.ts`):**
   - Separate from loopback `localhost` dev-server preview (which stays strictly loopback-locked!), add an explicit **opt-in Authenticated Web Browser mode** backed by a sandboxed Chromium `userDataDir` whose encrypted cookies/storage snapshot is stored per `(accountId, originGroup)` in AES-256-GCM (never in transcripts, never shared across accounts/teams, revocable in one click or conversationally via `browser.revoke_session`).
   - **Zero-Password-Exposure Login Flow:** When an agent needs access to a service without an API/OAuth connector, it emits an inline chat card (`"Sign in to notion.so in a secure browser tab"`). The user clicks it, takes control of the live Chromium viewport, signs in with their passkey / SSO / 1Password autofill, and clicks **Done — Hand back to agent**. OpenAgents never asks for or logs raw passwords!
   - **Domain-Scoped Read vs. Write Action Guardrails (`ManagedPolicy` + `ApprovalCard`):**
     - Strict SSRF blocklist remains enforced at all times (blocking `127.0.0.1`, RFC1918, `169.254.169.254`, `file://`, browser internal `chrome://` URLs).
     - Agents can **read/navigate** only explicitly approved origins (`allowedBrowserOrigins`).
     - Any state-changing action (form `submit`, `POST`/`PUT`/`DELETE` mutations, sending an email, clicking checkout/delete/publish) automatically pauses and renders a crisp monochrome **`ApprovalCard`** (showing exact screenshot + target element + action summary) before executing!
2. **1-Click Consumer OAuth Connectors (Zero MCP Configuration):**
   - Ship pre-registered OAuth 2.1 connectors (reusing `src/mcp/OAuthClient.ts` + ACP `elicitation/create` `mode: "url"`) for **Google Workspace (Gmail, Calendar, Drive)**, **Slack**, and **Notion**, triggered conversationally (*"Connect my Gmail so you can triage my inbox"* → single OAuth consent popup, zero JSON or MCP URLs).
3. **Optional Desktop Local-Browser Handoff (`desktop-host-bridge.mjs`):**
   - For users running OpenAgents Desktop / paired Mac hosts, allow explicit per-domain, time-bounded delegation to a local Chrome profile so users don't even have to re-authenticate behind corporate VPNs/SSO.

---

### 3.2 Gap #2 (P0 High-Frequency Delight): Predictive Prompt Box (`prompt_suggestions_update`) & Omnibar URL Ingestion

The author highlights two browser-bar shifts: the prompt box replacing search, and **agents predicting your next prompt directly inside the box** (*"Are we prompting the AI or is it now prompting…us?"*).

**What to add:**
1. **First-Class ACP `prompt_suggestions_update` (`src/acp/` + `T3Composer.ts`):**
   - Official ACP already has a clean RFD sitting in our local clone (`agent-client-protocol/docs/rfds/prompt-suggestions.mdx`):
     - Client advertises `promptSuggestions` capability during `initialize`.
     - Agent emits `{ sessionUpdate: "prompt_suggestions_update", suggestions: [{ prompt: ContentBlock[] }] }` right after a turn completes (reusing the warm prompt cache at near-zero cost!), and emits `suggestions: []` to withdraw stale predictions.
   - Map `prompt_suggestions_update` in `src/acp/normalizer.ts` to a transient (non-persisted-to-history) session state signal.
   - Render the top suggestion as whisper-quiet **inline ghost text** inside `T3Composer` when the input is empty (`Tab` accepts, `Esc` or any keystroke dismisses, cycling multiple suggestions optionally via `Alt+]` without adding visible buttons or chrome!).
   - Also emit lightweight cache-warm next-prompt suggestions from our native `oa-worker` / control plane when an ACP agent doesn't supply them (toggleable in `/settings/general`).
2. **Omnibar Paste-a-URL / Paper Auto-Ingestion (`src/server/UrlReaderService.ts` + `T3Composer.ts`):**
   - When a user pastes an `https://` URL (arXiv paper, PDF link, blog post, docs page, GitHub issue/PR) into the prompt box, detect it cleanly and offer a single compact monochrome chip (`Read & attach: arxiv.org/abs/...`) backed by an SSRF-safe reader extractor (HTML readability + PDF via existing `documentTextWorker.mjs`).
   - Allows zero-friction *"paste a paper URL → talk to it"* and *"give me 5 different versions (ELI5, executive summary, visual diagram via `html_render`, technical critique, actionable checklist)"* directly in chat!

---

### 3.3 Gap #3 (P1 Browser-Replacement Surfaces): Knowledge / Reader Mode, Email Triage & Anti-Slop Briefings

Right now, even though our engine is runtime-agnostic (`#42`–`#47`), our UI defaults assume a software repository (`OpenAgents Fullstack · 2 repos · Cloud`, `Commit, push & PR`, `Changes`, `branch: main`).

**What to add (keeping the monochrome UI whisper-quiet):**
1. **Workspace Mode: `Code` vs. `Knowledge / General` (Auto-Inferred — Zero Extra Switches):**
   - When a thread or Project has **no attached git repository** (e.g., research, reading a paper, email triage, daily briefing, or attached to an OpenClaw personal daemon), automatically hide git/code chrome (`Commit, push & PR`, `Changes`, `branch: main`, `2 repos`) from the composer sub-bar and floating `ThreadDetailsCard`, and adapt the Right Panel (building directly on `#47`'s `resolveAdaptiveWorkbenchTabs`) to show:
     - **`Sources`** (attached PDFs, fetched articles/papers, citations with jump-to-passage)
     - **`Canvas / Visuals`** (interactive `html_render` diagrams, side-by-side "5 versions" explanations, tables)
     - **`Drafts / Approvals`** (pending email replies, posts, actions queued for 1-click approve/edit/reject)
     - **`Side Chat`** (tangent questions without polluting the main reading/research thread)
2. **Email Triage & Draft-for-Approval Loop:**
   - Powered by 1-click Gmail/Outlook OAuth (or Authenticated Browser Session) + scheduled `projectRoutines`:
     - Routine runs periodically, classifies incoming mail against your `MEMORY.md` priorities (ignoring newsletters/slop, surfacing VIP/actionable threads), and drafts concise replies.
     - Renders a compact **`DraftApprovalCard`** (extending `ApprovalCard`) in chat & mobile push with **`Send`**, **`Edit draft`**, **`Snooze`**, and **`Archive`** — strictly requiring explicit approval before sending!
3. **Signal-over-Slop Daily & Real-Time Briefings (`/briefings` or unified Inbox shelf + Scheduled Routines):**
   - Build turnkey routine templates (activated conversationally: *"Watch arXiv cs.AI, Hacker News, and these 5 blogs; ping me only when something genuinely new drops about Effect, ACP, or agent browsers"*).
   - Deduplicate & score incoming items against a provenance-backed **Read / Seen / Interest Ledger** in `MemoryLedgerStore` so AI slop and recycled summaries are aggressively filtered out.
   - Deliver concise monochrome briefing cards with 1-click actions: **`Open / Talk to it`**, **`5 versions`**, **`Save to Library`**, **`Mute source/topic`** — pushing truly high-signal alerts via `MobilePushService` so users never have to doom-scroll.

---

### 3.4 Gap #4 (P1/P2 Ergonomics): Browser-Grade Tab & Multi-Tasking Primitives + Day-0 Model Access

1. **Browser-Grade Tab Ergonomics:**
   - Add keyboard tab-switching (`Ctrl+Tab` MRU switcher, `⌘1–9` jump to pinned/top threads) and **cross-thread Pinned Reference Tabs** (pin a PDF, fetched blog post, live Preview, or Authenticated Web tab in the Right Panel so it stays open while switching between active agent threads).
   - Optional split-thread view on ultrawide viewports (`>= 1600px`) to compare two live agent loops side-by-side (natural companion to `#47`'s `Shift`-click multi-runtime fan-out!).
2. **Day-0 "Model of the Week" Zero-Friction Attach:**
   - Extend `AgentRuntimeStore` / conversational `runtimes.register` with a 1-step `"model_endpoint"` shortcut (e.g., *"Try Neon / Grok-next via OpenRouter or xAI API"* → single `SecretRequestCard` for API key, immediately selectable in `T3Composer` without authoring a custom harness!).
   - Add a lightweight background check on `AcpRegistryService` so when the Official ACP Registry publishes a new agent harness or version, users can conversationally ask *"What new agents/models dropped this week?"* and connect them in one turn.

---

## 4. Recommended Execution Roadmap (Following Epic `#48`)

All phases preserve our core **quiet monochrome `@effect/ui` + conversational-first (zero UI bloat)** contract:

| Phase | Initiative | Core Deliverables | Reuses Existing Seams |
| :--- | :--- | :--- | :--- |
| **Phase B1 (P0)** | **Predictive Prompt Box & Omnibar URL Reader** | Implement official ACP `prompt_suggestions_update` RFD + ghost-text `Tab` accept in `T3Composer`; add SSRF-safe `UrlReaderService` (web/arXiv/PDF paste-to-attach + *"Explain 5 ways"* via `html_render`). | `src/acp/`, `T3Composer.ts`, `DocumentText.ts`, `preview-manager.ts` (`html_render`) |
| **Phase B2 (P0)** | **Authenticated Browser Session Vault ("Sign In Once")** | Add opt-in external HTTPS Chromium mode with AES-256-GCM encrypted per-origin profile vault, **Take control → Sign in → Hand back** login flow (zero password capture), domain allowlist, and mandatory `ApprovalCard` write-action gates + optional Desktop local-browser bridge. | `src/sandbox/preview-manager.ts`, `ProviderVaultCrypto.ts`, `ApprovalCard`, `ManagedPolicy`, `desktop-host-bridge.mjs` |
| **Phase B3 (P1)** | **1-Click Consumer OAuth & Email Triage Loop** | Add pre-registered OAuth 2.1 connectors for Google Workspace (Gmail/Calendar/Drive), Slack, and Notion via conversational `elicitation/create` (`url` mode); add Email Triage routine template + `DraftApprovalCard` (`Send / Edit / Snooze / Archive`) + Mobile Push. | `src/mcp/OAuthClient.ts`, `src/acp/capabilities/elicitation.ts`, `projectRoutines`, `MobilePushService` |
| **Phase B4 (P1)** | **Knowledge / Reader Mode & Signal-over-Slop Briefings** | Auto-hide git/repo chrome on non-repo threads/projects; add `Sources` / `Canvas` / `Drafts` adaptive Right Panel tabs; build anti-slop RSS/arXiv/web Briefing routines backed by `MemoryLedgerStore` seen/interest deduplication. | `InspectorPane.ts` (`#47`), `MemoryLedgerStore.ts`, `WorkflowService.ts`, `ProjectLibraryItem` |
| **Phase B5 (P2)** | **Browser-Grade Tab Ergonomics & Day-0 Model Attach** | `Ctrl+Tab` MRU / `⌘1–9` thread cycling, persistent cross-thread pinned Right Panel reference tabs, ultrawide split-thread compare, and 1-step conversational OpenAI-compat / OpenRouter Day-0 model attach. | `App.ts`, `RightPanelTabs.ts`, `AgentRuntimeStore.ts`, `RuntimesControlPlane.ts` |

---

## 5. Security & Trust Invariants (Non-Negotiable)

Crossing the "browser sign-in threshold" carries real security risk if done carelessly. Every phase above MUST enforce:
1. **Zero Password Harvesting:** Interactive browser sign-in uses human-controlled CDP viewports (passkeys / SSO / user's own password manager); `SecretRequestCard` remains RAM-only ephemeral or `op://` reference-only and NEVER writes secrets to `SessionEventStore` or Convex.
2. **Strict Origin & Action Separation:** Loopback `localhost` dev preview stays isolated from external Authenticated Browser profiles; every external origin is explicitly user-granted; every write/mutation/send action requires explicit `ApprovalCard` confirmation (enforceable via `ManagedPolicy`).
3. **SSRF & Prompt-Injection Defense:** All URL fetchers (`UrlReaderService`), browser navigations, and remote loops enforce `validateProviderBaseUrl` (blocking loopback, RFC1918, IPv6 ULA, `169.254.169.254`, `file://`, `chrome://`), and ingested web/email content is strictly tagged as untrusted data before entering tool-calling turns.
4. **One-Click Revocation & Auditability:** Every connected browser session, OAuth grant, and external runtime appears as a quiet single-line row in `/settings/accounts` with immediate **Disconnect / Wipe session** and full audit trail.

---

## 6. OpenAgents-Native Additions (From the 298-Episode Archive & Protocol Specs)

Synthesizing `openagents/docs/transcripts/README.md` (Episodes `001`–`298`, notably `286`–`298`), `openagents/docs/browser/desktop-browser-pane-spec.md`, `openagents/docs/exa/SPEC.md`, and `openagents/nostr/nips/openagents/` adds **six OpenAgents-native pillars** that turn this from a generic ADE-browser clone into something uniquely OpenAgents — while **explicitly postponing `NIP-X402` / Lightning / micropayments** for a later phase:

1. **Test-Time Capabilities & `NIP-CAP` Separated Grants (`289.md`, `NIP-CAP`, `NIP-EVAL`, `NIP-EXT`):** When an agent lacks a capability (*"Turn my meeting notes into Linear tickets"*), it drafts a bounded skill + evals, proves it under a restricted **evaluation grant**, and asks for an explicit operational `openagents.grant.v1` (`reads`, `writes`, `network`, `process`, `delegates` granted independently) via a quiet monochrome `CapabilityAdmissionCard` before execution or team reuse. *(All `NIP-X402` / micropayment / billing mechanics are **postponed** out of this sprint.)*
2. **First-Party Metered Web Search & Fetch (`openagents/docs/exa/SPEC.md`):** Direct single-hop `/api/web/search` & `/api/web/fetch` (Exa `dynamic-highlights` + exact `costDollars.total` credit debit, with SSRF-safe HTML readability + PDF `documentTextWorker` fallback) exposed as `openagents.web.{search,fetch}` so pasting any query/URL works with zero user API-key setup.
3. **Unified Cloud CDP + Desktop `oa_browser_host` Human-Supremacy Contract (`openagents/docs/browser/desktop-browser-pane-spec.md`):** Align `openagents.com`'s Authenticated Browser Session Vault with Desktop's engine-neutral `browser-policy` origin allowlists, profile isolation, and Human-Supremacy takeover so Web, Desktop, and Mobile share one security and UX model.
4. **Hybrid Frontier + Local Open-Weight Offloading (`System One` / `Neon + Inkling`, `286–287`, `298.md`, `NIP-PYLON`) & `Fire Loop` Early Stopping (`288-prep`):** Automatically offload cheap System-One work (slop scoring, email triage, grep/context briefings, ghost-text predictions) to local open-weight / Desktop GPU / Pylon runtimes to stretch frontier subscriptions, and halt looping/unproductive agent runs early with root-cause diagnostics + cost/proof receipts.
5. **Sovereign Portable Identity (`NIP-98` / `NIP-AGENT`) & Owner-Encrypted `NIP-ATIF` Trajectories (`295.md`, `215`, `245`, `NIP-ATIF`, `NIP-VAULT`):** Optional `Sign in with Nostr (NIP-98)` alongside WorkOS, owner-encrypted private trajectories by default (explicit opt-in required for redacted eval export), and portable signed `NIP-AGENT` (`30187`) definitions on keys the user holds.
6. **Held-Out Evaluation Discipline (`287`, `288-prep`, `eval:ade`):** Measure prompt-suggestion acceptance, anti-slop precision, browser-policy rejection rate, and hybrid frontier+local cost ratio on held-out tasks inside `TracesControlPlane` rather than trusting demos.

---

## 7. Web-First (`openagents.com` Primary) Surface Matrix & Tracked Sprint Issues

> **Operating Principle:** **`openagents.com` is the primary first surface** for every issue below — keeping the human UI whisper-quiet monochrome while pushing configuration and orchestration to agent-callable `openagents.*` MCP tools and inline approval/sign-in cards. Desktop and Mobile inherit shared schemas, policies, and real-time supervision. **`NIP-X402` / micropayments are postponed.**

| Issue | Track | `openagents.com` (Primary Minimal UI) | Desktop & Mobile Parity |
| :--- | :--- | :--- | :--- |
| **#49** | `[ADE-1]` Predictive Prompt Box & Metered Omnibar URL/Web Reader | Empty-composer ghost text (`Tab` accept / `Esc` dismiss, zero extra chrome) + quiet inline URL attach chip + *"Explain 5 ways"* via `html_render` | Desktop shared `T3Composer`; Mobile tap-to-accept chip + iOS Share Sheet URL ingest |
| **#50** | `[ADE-2]` Authenticated Browser Session Vault & Human-Supremacy Policy | Inline *"Sign in via secure browser tab"* card → live CDP **Take control / Done** → mandatory `ApprovalCard` on writes; quiet single-line `Wipe session` row in `/settings/accounts` | Desktop shared `browser-policy` + `oa_browser_host` / opt-in local Chrome relay; Mobile screenshot `ApprovalCard` push + Live Activities |
| **#51** | `[ADE-3]` 1-Click Consumer OAuth & Email Triage / Draft-for-Approval | Conversational *"Connect my Gmail / Notion / Slack"* → OAuth 2.1 popup → quiet row in `/settings/accounts` + monochrome `DraftApprovalCard` (`Send / Edit / Snooze / Archive`) | Desktop OAuth callback + inline draft card; Mobile VIP draft push & 1-tap Approve/Snooze |
| **#52** | `[ADE-4]` Non-Repo Knowledge/Reader Mode & Signal-over-Slop Briefings | Auto-hide git/repo chrome on non-repo threads; adaptive `Sources / Canvas / Drafts / Side Chat` Right Panel; quiet `Briefings` bottom sidebar shelf | Desktop side-by-side Reader + Canvas; Mobile high-signal briefing push & offline readable cards |
| **#53** | `[ADE-5]` Test-Time Capabilities & `NIP-CAP` Separated Grants *(X402 postponed)* | Purely conversational build+eval loop surfacing a single monochrome `CapabilityAdmissionCard` (eval pass rate + separated `reads/writes/network/process/delegates` grants) | Shared admission card & approval receipts across Desktop & Mobile |
| **#54** | `[ADE-6]` Hybrid Frontier + Local Offloading (`Neon + Inkling`) & `Fire Loop` | Conversational offload setup; quiet cost-savings inside `(i)` turn info & `/settings/usage`; concise inline `Fire Loop` halt notice with `Steer / Resume` | Desktop `desktop-host-bridge.mjs` advertises local Ollama/Inkling/Apple Silicon GPU; Mobile Fire Loop halt push + 1-tap steer |
| **#55** | `[ADE-7]` Sovereign Identity (`NIP-98` / `NIP-AGENT`), Owner-Encrypted `NIP-ATIF` & `eval:ade` | Optional quiet `Sign in with Nostr (NIP-98)` + `Data Rights & Portable Export` in `/settings/general` | Shared Nostr keypair & `NIP-VAULT` encrypted sync across Web, Desktop & iOS |
| **#56** | `[ADE-8]` Browser-Grade Tab Ergonomics & Day-0 Model-of-the-Week Attach | `Ctrl+Tab` MRU switcher, `⌘1–9` thread jump, cross-thread Pinned Reference Tabs, ultrawide split-thread compare, conversational 1-step Day-0 model attach | Desktop native keybindings & split panes; Mobile recent-thread swipe & slide-over reader |

**Master Sprint Epic:** OpenAgentsInc/openagents.com#57 — `[Epic] ADE as the New Browser — Minimal Web-First UI, Authenticated Sessions, Predictive Omnibar & OpenAgents-Native Capabilities`

