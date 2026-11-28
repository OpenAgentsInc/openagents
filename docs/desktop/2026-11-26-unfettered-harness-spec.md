# Unfettered Harness Specification & Audit: Full Auto, Always-On Usage, Universal Introspection, Borderless Session Control, Mobile Parity, and Bi-Directional Voice

**Original Date:** 2026-11-26  
**Last Re-Audited:** 2026-11-28 (Post-`@effect/ui` Migration — `OpenAgentsInc/openagents@0cf603eec8`, `OpenAgentsInc/openagents.com@2b502f0`)  
**Status:** Re-Audited After `@effect/ui` Unification (`#14167`, `#14168`, `#14169`) — Backend Engines Built (`#14063–#14068`), `@effect/ui` Frontend & Native WebView Bridge Parity Required  
**Scope:** Shared `@effect/ui` SPA (`OpenAgentsInc/openagents.com` → Web + Desktop `dist/desktop/` + Mobile `dist/mobile/`), OpenAgents Desktop (`apps/openagents-desktop/` macOS `WKWebView` + Linux `WebKitGTK` + legacy Metal fallback), OpenAgents iOS (`apps/openagents-ios/` `WKWebView` + `MobileBridgeHost` + TestFlight build 1442), Connected Host Bridge (`scripts/desktop-host-bridge.mjs`), Agent Core (`coax/lib/inky/`, `coax/lib/agent/desktop/`, `coax/lib/agent/environment/`), Worker & Daemon (`openagents/runtime/oa-worker.coax`, `coder/tui/`), CLI (`apps/openagents-cli/`)

---

## 1. Philosophy & Product Direction

What we do **not** optimize for:
- Ceremony around diff viewers, file trees, embedded browsers, document previewers, or "safety theater" (permission popups, trusted directory gates, guardian confirmations, sandboxed execution barriers).

What we care about **most** — and what MUST work out of the box in the primary shipped `--minimal` Desktop app, iOS app, and Web app with zero feature-flag hoops:

1. **Full Auto Mode** — Never pester the operator about permissions, trusted directories, plans, secrets, tokens, forms, or billing/bank info. Everything runs automatically; missing tokens/credentials/form fields resolve autonomously from a local Operator Vault & Autofill Profile.
2. **Always Show My Usage** — Always-visible, live usage HUD showing active session tokens/context %, daily & aggregate spend, USD credits, and per-provider quota windows + reset timers across every screen on Web, Desktop, and iOS.
3. **Universal Introspection** — Collapsible sidebar sections exposing every session across the operator's fleet: OpenAgents chats, live local TUI/terminal/`tmux` sessions, other harnesses running on this machine (Claude Code, Codex, Antigravity, Cursor), and harnesses/sessions running on other connected computers (Mac, Linux/NixOS GPU workstations, Tailscale/SSH peers).
4. **Borderless Session Control** — Talk to, read, steer, interrupt, spawn, and command **any** session (OpenAgents chat, TUI/`tmux`, external harness, or remote machine) from any other session, from the UI, or from CLI — with **zero** permission boundaries or tier locks.
5. **1:1 Mobile Parity** — The iOS/iPadOS app does the exact same thing as the Desktop app: same models/harnesses/routing, same Full Auto & Autofill, same Always-On Usage HUD, same Universal Introspection sidebar, same Borderless Session Control, and same Bi-Directional Voice.
6. **Dictation and Bi-Directional Voice** — Instant on-device/local dictation AND full-duplex bi-directional voice conversation (streaming sentence-chunked TTS, VAD auto-send, acoustic echo cancellation + barge-in interruption, AirPods/Bluetooth support) on Desktop, iOS, and Web.

---

## 2A. 2026-11-28 Ground-Truth Re-Audit (Current `@effect/ui` Implementation)

### What Changed Between 2026-11-26 and 2026-11-28

1. **All 6 backend/legacy pillars landed on Nov 26–27 (`#14063`–`#14068`):** Pure Coax `#authority` modules (`full-auto.coax`, `operator-vault.coax`, `introspect.coax`, `voice-duplex.coax`), native agent session tools (`session_list`/`read`/`send`/`spawn`/`stop` in `coax/lib/inky/`), CLI `apps/openagents-cli/vault.coax`, and native Swift hosts (`Window+Usage.swift`, `Window+Voice.swift`, `Window+Introspect.swift`, `Window+ForemanAPI.swift`, iOS `UsageDashboardView.swift` & `VoiceDictationController.swift`) were implemented and closed against the **legacy Coax/Metal GPU UI** (`CoderWindow` / `GpuRootHostView`).
2. **Desktop & iOS flipped to the shared `@effect/ui` SPA on Nov 28 (`#14167`, `#14168`):**
   - macOS Desktop (`AppDelegate.swift` → `DesktopWebWindow.swift` + `DesktopBridgeHost.swift`), Linux Desktop (`apps/openagents-desktop/linux/web-main.c` WebKitGTK), and iOS (`RootView.swift` → `MobileWebViewController.swift` + `MobileBridgeHost.swift`, TestFlight build `1442`) now default to the shared **`@effect/ui` static SPA** built from `OpenAgentsInc/openagents.com`.
   - **Huge architectural win:** Web, macOS Desktop, Linux Desktop, and iOS now share one UI codebase (`openagents.com/src/client/`), including multimodal image attachments (`46d55e85`), dismissable error banners (`2fdfe68`), and capacity-aware Google `gemini-decision-1` turn routing preferring spare connected computers (`#14169`, `67078e4` / `2b502f0`).
   - **Critical parity regression:** Because `DesktopWebWindow` and `MobileWebViewController` replaced `CoderWindow` and `GpuRootHostView` at launch, **most of the Nov 26–27 native hosts (`Window+ForemanAPI.swift`, `Window+Introspect.swift`, `Window+Usage.swift`, `Window+Voice.swift`, iOS `VoiceDictationController.swift`, and Operator Vault) are NOT instantiated or bridged over `DesktopBridgeHost` / `web-main.c` / `MobileBridgeHost` into `@effect/ui` yet.**

### Current Status Matrix (Verified Against `origin/main` on 2026-11-28)

| Pillar | Web (`openagents.com`) | Desktop (`@effect/ui` macOS/Linux) | iOS (`@effect/ui` Build 1442) | Underlying Coax / Swift / Daemon Engines | Overall `@effect/ui` Status |
| --- | --- | --- | --- | --- | --- |
| **1. Full Auto & Operator Vault** | Default `executionMode: "auto"` (`gated: false`), Cloud Run `OA_AGENT_PERMISSION_MODE=bypass`. **No Vault/Autofill UI or resolution.** | `DesktopBridgeHost` sends `OA_AGENT_PERMISSION_MODE=bypassPermissions`, but **omits `OA_FULL_AUTO=1`**, still renders `ApprovalCard`, `LocalAgentsPage` shows legacy 3-way perm selector, and **zero `vault.*` RPCs / UI**. | Same `@effect/ui` `Full Auto / Ask / Plan` selector; **no Vault/Autofill UI or sync**. | **Built:** `full-auto.coax`, `operator-vault.coax`, `apps/openagents-cli/vault.coax`, `inky/tools.coax` (`vault_get`/`vault_profile`). | **PARTIAL** (Auto execution ON by default; Vault/Autofill & true zero-nag kill-switch NOT wired into `@effect/ui`.) |
| **2. Always Show My Usage** | USD credits badge in account menu + `AccountSettingsModal` Credits tab + per-turn hover info icon. **No Always-On Usage Strip, no context %, no daily spend, no provider quota bars.** | Same as Web; **`Window+Usage.swift` is NOT wired to `DesktopBridgeHost` (`0` `usage.*` RPCs)**. | Same as Web; `MobileBridgeHost` still has `account.openSheet("usage")` → native `UsageDashboardView`, **but nothing in `@effect/ui` calls it**. | **Built:** `page/usage.coax`, `Window+Usage.swift`, `UsageDashboardView.swift`, `AccountBalancesQuery`, `CloudUsage` events. | **PARTIAL** (USD balance modal exists; Always-On Usage HUD & multi-provider quota/spend meters MISSING in `@effect/ui`.) |
| **3. Universal Introspection** | `Sidebar.ts` shows only **Projects / Pinned / Recent** chats. `EnvironmentsPage.ts` shows live connected host telemetry (CPU/load/RAM/GPU/slots/repos via `#14169`), **not sessions/TUI/harnesses**. | Same `Sidebar.ts` + `LocalAgentsPage.ts` (`coder-host` runs only). **`Window+Introspect.swift` is NOT started or bridged (`0` `introspect.*` RPCs).** | Same `Sidebar.ts` + `EnvironmentsPage.ts`; `LocalAgentsPage` shows "requires Desktop". **Zero TUI/harness/machine-session sidebar sections.** | **Built:** `introspect.coax`, `Window+Introspect.swift`, `page/introspect.coax`, `desktop-host-bridge.mjs` (live host telemetry `#14169`). | **MISSING in `@effect/ui` Sidebar** (Connected machines show hardware telemetry on Environments page; TUI/`tmux`, external harnesses, and per-machine sessions absent from sidebar.) |
| **4. Borderless Session Control** | Single-chat `SteerCommand` + `StopCommand` + `oa-desktop exec` for shell commands. **Zero cross-session read/send/steer/spawn/stop API or UI.** | **CRITICAL:** `AppDelegate.swift` boots `DesktopWebWindow` instead of `CoderWindow`, so **`Window+ForemanAPI.swift` (Session Control Bus) never starts** and `DesktopBridgeHost` never injects `OA_SESSION_BUS_URL`/`TOKEN`! | Single-chat `SteerCommand` + `StopCommand`; **zero cross-session command UI or RPCs**. | **Built:** 5 agent tools (`session_list`/`read`/`send`/`spawn`/`stop` in `inky/tools.coax`, `inky/run.coax`, `openagents/core/members.coax`) + legacy `Window+ForemanAPI.swift`. | **BROKEN / UNBRIDGED in Default `@effect/ui`** (Tools exist in `oa-worker`, but bus doesn't boot in `DesktopWebWindow` and Cloud/Web/iOS have no session-control bus or UI.) |
| **5. 1:1 Mobile Parity** | Reference `@effect/ui` SPA. | Shared `@effect/ui` SPA + macOS/Linux local pages (`LocalModelsPage`, `LocalAgentsPage`, local folder/worktree). | **Shared `@effect/ui` SPA live on TestFlight 1442 (`#14168`)** — exact same Chat, Projects, Teams, Environments, Multimodal Images (`#1441`), Capacity Routing (`#14169`), ErrorBanner, Convex sync! | **Unified:** `MobileWebViewController` + `MobileBridgeHost` (`openagents://app/` + bridged `fetch`/SSE + haptics). | **STRONG FOUNDATION (75%)** — Architectural parity achieved via shared SPA; remaining gap is exposing Desktop-only fleet/local controls remotely to iOS + shipping Pillars 1–4 & 6 once in `@effect/ui`. |
| **6. Dictation & Bi-Directional Voice** | **0% wired** — zero mic button, zero Live Voice button, zero Web Speech / Web Audio / TTS, zero Voice settings. | **0% wired** — `Composer.ts` has no mic/voice controls; `DesktopBridgeHost.swift` & `linux/web-main.c` have **0 `voice.*` RPCs**; `Window+Voice.swift` is never instantiated by `DesktopWebWindow`. | **0% wired** — `MobileBridgeHost.swift` has **0 `voice.*` RPCs**; `VoiceDictationController.swift` is only instantiated in legacy `GpuRootViewController.swift`. | **Built:** `voice-duplex.coax` (Coax VAD/chunker/barge-in), `Window+Voice.swift` (macOS AEC + STT + `AVSpeechSynthesizer`), `VoiceDictationController.swift` (iOS `.voiceChat` AEC + TTS), `apps/openagents-cli/dictate*.coax`. | **MISSING (0% in `@effect/ui`)** (Full native audio/TTS engines sit unused behind the legacy GPU UI flag.) |

---

### Detailed `@effect/ui` & Bridge Gap Analysis by Pillar (2026-11-28)

#### Pillar 1 — Full Auto Mode & Operator Vault in `@effect/ui`
- **Verified code state:**
  - `openagents.com/src/client/App.ts` (`executionMode: "auto"`, `gated: false`), `Composer.ts` (`runtimeMode: "full-access"`), and `AccountSettingsModal.ts` (`Full Auto / Ask / Plan`) default turns to auto mode.
  - `DesktopBridgeHost.swift:879` sets `OA_AGENT_PERMISSION_MODE = gated ? "default" : "bypassPermissions"` — **missing** `OA_FULL_AUTO=1` (compare legacy `AgentSettings.swift:550`), missing auto-answer on incoming `permit` NDJSON events when Full Auto is ON, and `LocalAgentsPage.ts:264–268` still renders a 3-way `Default / Accept Edits / Plan` control instead of the unified Full Auto kill-switch + Auto-Answer Questions + Bypass Workspace Confinement toggles.
  - Zero `vault.*` bridge RPCs exist in `DesktopBridgeHost.swift`, `linux/web-main.c`, or `MobileBridgeHost.swift`, and `AccountSettingsModal.ts` has only two tabs (`settings`, `credits`) — no **Full Auto & Vault** panel for tokens, identity/forms, or local-only billing/bank autofill (`~/.openagents/vault/operator-profile.json`, `0600`).
- **Required work:**
  1. Boot/wire `operator-vault.coax` resolution into `DesktopBridgeHost.swift` + `linux/web-main.c` (`vault.getSummary`, `vault.upsertEntry`, `vault.deleteEntry`, `vault.resolveSecret` — never returning raw secret values to JS logs/transcripts).
  2. Set `OA_FULL_AUTO=1` in `DesktopBridgeHost.swift`, `linux/web-main.c`, and Cloud Run `bridge-server.ts` when `mode === "auto"`, auto-resolve `permit` events without popping `ApprovalCard` unless `mode === "ask"`, and unify `LocalAgentsPage` with the global Full Auto switch.
  3. Add a **Full Auto & Vault** section in `AccountSettingsModal.ts` (shared across Web, Desktop, iOS) backed by local Vault on Desktop and encrypted/synced user-owned secret storage or connected-computer vault lookup on Web/iOS.

#### Pillar 2 — Always Show My Usage in `@effect/ui`
- **Verified code state:**
  - `Sidebar.ts` shows `creditsBadge` only inside the account dropdown menu; `AccountSettingsModal.ts` shows USD promo/paid credits only when opening the Credits modal. `MessageRow.ts` hides TTFT/decode/token counts behind a hover/tap info icon.
  - `DesktopBridgeHost.swift` and `linux/web-main.c` expose **zero `usage.*` RPCs** (`Window+Usage.swift` is unattached in `DesktopWebWindow`).
  - On iOS, `RootView.swift:47` mounts `UsageDashboardView` and `MobileBridgeHost.swift:160` handles `account.openSheet { sheet: "usage" }`, **but nothing in `openagents.com/src/client/` ever invokes `account.openSheet("usage")`**.
  - Cloud `confect/analytics.impl.ts` + `turnEvents` already store per-turn token usage (`CloudUsage`), and `AccountBalancesQuery` streams USD credits, but there is no live `/api/v2/usage/summary` query aggregating today's token/USD spend + active session context % + connected provider quotas.
- **Required work:**
  1. Add a compact, always-visible **Always-On Usage Strip** pinned in `Sidebar.ts` footer (above account row) and slim mobile header/composer bar showing: active chat context % + tokens, Today spend (USD only — **no Bitcoin/Lightning/sats in v1.0 UI**), remaining USD credits, and binding provider quota % + reset countdown.
  2. Bridge `usage.getSummary` + `usage.refresh` RPCs in `DesktopBridgeHost.swift` (wrapping existing `Window+Usage.swift` `UsageProber` + daily ledger), `linux/web-main.c`, and Cloud `/api/v2/usage/summary` (used by Web & iOS).
  3. Add a clickable Usage popover / modal tab in `@effect/ui` (replacing the orphaned iOS-only `UsageDashboardView` or keeping it in sync) so Desktop, Web, and iOS display identical live multi-provider accounting.

#### Pillar 3 — Universal Introspection in `@effect/ui`
- **Verified code state:**
  - `Sidebar.ts` currently renders only **Projects**, **Pinned**, and **Recent** OpenAgents conversations.
  - `EnvironmentsPage.ts` now renders connected personal computers with live telemetry (`Online · 4 free`, CPU/load, free/total RAM, GPU/VRAM/util, local repos — shipped in `#14169`), and `LocalAgentsPage.ts` lists local `coder-host` runs, **but neither appears in the sidebar and neither exposes local `tmux`/TUI panes or external harnesses (Claude Code, Codex, Antigravity, Cursor)**.
  - `Window+Introspect.swift` and `coax/lib/agent/desktop/introspect.coax` already implement full local TUI/`tmux` + external harness + remote peer discovery, but `DesktopWebWindow` / `DesktopBridgeHost.swift` never calls them (`0` `introspect.*` RPCs).
- **Required work:**
  1. Add `introspect.list` + `introspect.subscribe` RPCs to `DesktopBridgeHost.swift` (reusing `Window+Introspect.swift`) and `linux/web-main.c`.
  2. Extend `scripts/desktop-host-bridge.mjs` (running on Mac `ChristohersMBP2.lan` and NixOS `coderos-4080`) to optionally publish a lightweight live snapshot of running `tmux` panes and active external harnesses (Claude Code, Codex, Antigravity, Cursor) on each connected computer into Cloud/Convex so **Web and iOS see every machine's sessions in real time too**.
  3. Add collapsible, count-badged **Introspection Sections** directly in `Sidebar.ts` (shared across Web, Desktop, iOS): **Working** (active across fleet), **Chats**, **TUI & Terminal**, **Other Harnesses**, and **Machines** (expandable per connected computer with live spare slots + child sessions).

#### Pillar 4 — Borderless Session Control in `@effect/ui` & Default Desktop
- **Verified code state:**
  - The 5 native agent tools (`session_list`, `session_read`, `session_send`, `session_spawn`, `session_stop`) are already compiled into `oa-worker` (`coax/lib/inky/tools.coax`, `coax/lib/inky/run.coax`, `openagents/core/members.coax`).
  - **Regression in `#14167`:** `AppDelegate.swift:46` launches `DesktopWebWindow` instead of `CoderWindow`. Because `Window+ForemanAPI.swift` is an extension on `CoderWindow`, **the local Session Control Bus (`/v1/sessions/*`, `~/.openagents/session-bus.json`) never boots in default Desktop**, and `DesktopBridgeHost.swift` never injects `OA_SESSION_BUS_URL`, `OA_SESSION_BUS_TOKEN`, or `OA_CURRENT_SESSION_ID` into spawned `oa-worker` processes!
  - On Cloud/Web/iOS, agents have `oa-desktop exec` for shell commands on connected computers, but there is no unified `/api/v2/sessions/*` control bus bridging OpenAgents cloud chats + connected-computer `tmux`/external harnesses, and `@effect/ui` has no UI view/composer targeting an introspected TUI/harness/remote session or `@session:<name>` autocomplete.
- **Required work:**
  1. **Immediate P0 fix on Desktop:** Extract the unbounded local Session Control Bus out of `CoderWindow` into a standalone singleton (`SessionControlBus.shared`) started in `AppDelegate.applicationDidFinishLaunching` regardless of UI mode, hook it into `DesktopBridgeHost`'s `activeRuns` + `CoderStore` + `Window+Introspect`, and inject `OA_SESSION_BUS_URL`/`OA_SESSION_BUS_TOKEN`/`OA_CURRENT_SESSION_ID` into every worker launched by `DesktopBridgeHost.swift` and `linux/web-main.c`.
  2. Add `sessions.introspectRead`, `sessions.introspectSend`, `sessions.introspectSpawn`, and `sessions.introspectStop` RPCs in `DesktopBridgeHost.swift` / `web-main.c`, plus matching Cloud `/api/v2/control/sessions/*` endpoints forwarding to Convex chats or connected computers via `desktop-host-bridge.mjs` so Web & iOS have identical borderless control.
  3. Clicking any **TUI & Terminal**, **Other Harnesses**, or **Machines** session in `Sidebar.ts` opens a live streaming transcript/scrollback pane with the **exact same `Composer.ts`** at the bottom (send / steer / raw keys / stop, zero permission gates) + `@session:` composer autocomplete.

#### Pillar 5 — 1:1 Mobile Parity (`apps/openagents-ios/`)
- **Verified code state:**
  - `#14168` (`0fc2377f4b`) + build `1442` (`23da1f1502`) achieved the single hardest step of Pillar 5: iOS now hosts the **exact same `@effect/ui` static SPA** (`dist/mobile/` → `web-ui.tar.gz`) inside `MobileWebViewController` + `MobileBridgeHost`, behind native `LoginGateView`.
  - Remaining gaps between iOS and Desktop are now cleanly scoped to just **two** areas:
    1. **Shared `@effect/ui` pillars:** Once Pillars 1, 2, 3, 4, and 6 land in `openagents.com/src/client/`, iOS inherits all of them automatically on the next `pnpm build:mobile` → `web-ui.tar.gz` sync!
    2. **Remote Fleet Parity for Desktop-only pages:** Today `LocalModelsPage.ts` and `LocalAgentsPage.ts` show "require OpenAgents Desktop" on iOS/Web. Bridging connected computers' `coder-host` runs and Psionic local models over `desktop-host-bridge.mjs` / `openagents-environment` lets iOS inspect and control your Mac and `coderos-4080` local models & agents identically to sitting at Desktop!
    3. **Retire orphaned native Swift sheets:** Once `@effect/ui` ships the Always-On Usage HUD + Settings/Vault + Voice, remove the unused native `UsageDashboardView` / `EnvironmentsView` sheet paths in `RootView.swift` / `MobileBridgeHost.swift` so there is one canonical UI.

#### Pillar 6 — Dictation & Bi-Directional Voice in `@effect/ui`
- **Verified code state:**
  - **Completely unbridged in `@effect/ui` today (`0%`):**
    - `Composer.ts` / `T3Composer` renders zero Mic / Dictation / Live Voice buttons and zero waveform/duplex status pill.
    - `DesktopBridgeHost.swift`, `linux/web-main.c`, and `MobileBridgeHost.swift` implement **zero `voice.*` RPCs**.
    - Existing native full-duplex engines — `coax/lib/agent/desktop/voice-duplex.coax`, macOS `Window+Voice.swift` (hardware AEC + STT + `AVSpeechSynthesizer` streaming TTS), and iOS `VoiceDictationController.swift` (`.playAndRecord` + `.voiceChat` AEC + Bluetooth AirPods + streaming TTS + VAD auto-send + barge-in) — are already built and tested, **just never wired into `DesktopWebWindow` or `MobileWebViewController`!**
- **Required work:**
  1. Define a single typed `voice.*` bridge contract shared identically by `DesktopBridgeHost.swift`, `MobileBridgeHost.swift`, `linux/web-main.c`, and a browser Web Speech/MediaRecorder/SpeechSynthesis fallback (`src/client/services/VoiceService.ts`):
     - RPCs: `voice.getState`, `voice.startDictation`, `voice.stopDictation`, `voice.startDuplex`, `voice.stopDuplex`, `voice.speakText`, `voice.stopSpeaking`, `voice.saveSettings`
     - Push events: `voice.stateChanged` (`off` | `dictating` | `listening` | `thinking` | `speaking`), `voice.partialTranscript`, `voice.finalTranscript`, `voice.level` (RMS bars for live waveform pill), `voice.bargeIn`
  2. Attach existing `Window+Voice.swift` to `DesktopBridgeHost` (macOS) and existing `VoiceDictationController.swift` to `MobileBridgeHost` (iOS), feeding streaming `text_delta` sentences straight into the native TTS chunker (`voice-duplex.coax`) for <1s TTFA and hardware-AEC barge-in!
  3. Add Mic (`Opt+Space`), Live Voice duplex button (`Opt+Shift+Space`), live waveform/state pill, per-message "Speak" button, and Settings → Voice controls directly in `Composer.ts` / `MessageRow.ts` / `AccountSettingsModal.ts` — shipping Dictation + Bi-Directional Voice simultaneously to Desktop, iOS TestFlight, and Web!

---

### Prioritized Next Implementation Sequence (`@effect/ui` Convergence)

Because Web, Desktop, and iOS now share one `@effect/ui` SPA, each work package below ships to **all three platforms at once**:

1. **Work Package 1 — Voice Bridge & `@effect/ui` Duplex Controls (Pillar 6, Highest Missing Gap):** Wire existing `Window+Voice.swift` + `VoiceDictationController.swift` + browser fallback behind typed `voice.*` RPCs and add Mic + Live Voice duplex + waveform pill + Voice settings to `Composer.ts` & `AccountSettingsModal.ts`.
2. **Work Package 2 — Always-On Usage Strip & Multi-Provider Accounting (Pillar 2):** Add `usage.*` RPCs (`Window+Usage.swift` on Desktop + `/api/v2/usage/summary` on Cloud/Web/iOS) and pin the Always-On Usage Strip (context %, Today USD spend, USD credits, binding provider quota + reset timer) in `Sidebar.ts` + mobile header.
3. **Work Package 3 — Unblock Desktop Session Control Bus & Cross-Session Control (Pillar 4):** Extract `SessionControlBus.shared` from `CoderWindow` so `DesktopWebWindow` boots it automatically and injects `OA_SESSION_BUS_URL`/`TOKEN` into every worker; add `sessions.introspect*` RPCs + Cloud `/api/v2/control/sessions/*` + direct composer command + `@session:` autocomplete.
4. **Work Package 4 — Universal Introspection Sidebar Sections (Pillar 3):** Bridge `Window+Introspect.swift` (`introspect.*`) on Desktop + extend `desktop-host-bridge.mjs` to publish live `tmux`/external harness snapshots from connected computers; render collapsible **Working / Chats / TUI & Terminal / Other Harnesses / Machines** sections in `Sidebar.ts`.
5. **Work Package 5 — Full Auto Kill-Switch & Operator Vault UI (Pillar 1):** Inject `OA_FULL_AUTO=1` + auto-permit in `DesktopBridgeHost.swift` / `web-main.c`, bridge `vault.*` RPCs over `operator-vault.coax`, and add the **Full Auto & Vault** panel to `AccountSettingsModal.ts`.
6. **Work Package 6 — Remote Local-Fleet Parity & iOS Sheet Cleanup (Pillar 5):** Expose connected-computer `coder-host` runs and Psionic local models on iOS/Web, remove orphaned native Swift sheets (`UsageDashboardView`/`EnvironmentsView`) once `@effect/ui` covers 100%, and ship updated Desktop + iOS TestFlight builds.

---

## 2B. Historical 2026-11-26 Baseline Audit (Pre-`#14063–#14068`, Pre-`@effect/ui` Migration)

| Pillar | Already Built in Repo | Missing / Broken Today |
| --- | --- | --- |
| **1. Full Auto Mode** | `flawed_settings.coax` (`permission_mode=0` Allow All, `sandbox_mode=0`, `git_guard_on=false`); `permit.coax` (`CP_PERMIT_KIND_APPROVAL`/`QUESTION`/`PLAN`/`SECRET`, `cp_permit_should_gate`); `coax/lib/inky/tools.coax` (`ik_tool_admit`). | No single global **Full Auto** kill-switch (default ON) across all workers/harnesses/sub-agents; `permit.coax` still pops cards when `approval_mode` or `set_agy_mode != 0` or on `MWW_PERMIT`/`CP_PERMIT_KIND_PLAN`/`SECRET`; `inky/tools.coax` still enforces `ik_path_under` confinement even in `danger-full-access`; **no Operator Vault / Autofill Profile** to autonomously fill tokens, API keys, forms, addresses, or billing/bank fields without nagging the user. |
| **2. Always Show My Usage** | `page/usage.coax` (808 LOC: 5 providers, quota windows, explicit status, price overrides, pooling, recovery, `cp_usage_ring`, `cp_usage_popover`, `cp_settings_usage`); `Window+Usage.swift` (332 LOC); `conversation.coax` (`cp_context_ring`); iOS `gpu-page.coax` single-session `usageBar`. | **`page/usage.coax` is STUBBED OUT in `page-v1.coax`/`v1-stubs.coax` and gated behind `DC_FLAG_USAGE` (off by default)!** Users on `--minimal` see no quota ring, no usage popover, and no Settings -> Usage. No persistent always-on usage bar across Dashboard + Chat. `UsageProber` only reads `usage-{claude,codex,antigravity}.txt` and omits live Flawed/Gemini/Inkling daily token/USD totals. iOS lacks account quota/daily spend wire & HUD. |
| **3. Universal Introspection** | `page/layout/sidebar.coax` + `sidebar_groups.coax` (Working / Pinned / Recents / Snoozed / Archived for local Desktop chats); `page/environments.coax` + `Window+Environments.swift` + `Tailnet.swift` (SSH config parsing, Boat/WSL, Tailscale peers). | **`page/environments.coax` is STUBBED OUT in `page-v1.coax`/`v1-stubs.coax` and gated behind `DC_FLAG_ENVIRONMENTS`!** Sidebar only shows OpenAgents Desktop chats — zero visibility into local **TUI/`tmux`/PTY sessions**, **other local harnesses** (Claude Code, Codex, Antigravity, Cursor), or **remote machine sessions** (Tailscale/SSH peers). No unified introspection model or daemon RPC (`ListIntrospection`) or click-to-inspect live stream. |
| **4. Borderless Session Control** | `Window+ForemanAPI.swift` + `Window+ForemanChats.swift` + `Foreman.swift` + `foreman-ctl` (local HTTP API: list/read/create/send/control/stop-all/wait/events/search). `docs/coder/read-other-chats-spec.md` (Proposed, read-only). | **Foreman API is gated behind `DC_FLAG_FOREMAN` (off in `--minimal`)**, enforces `observe`/`managed`/`autonomous` tier boundaries and `operator_tier_raise` locks, only injects `CODER_FOREMAN_URL`/`TOKEN` into the single Foreman chat, and cannot address TUI/`tmux`, external harnesses, or remote machine sessions. Normal agent sessions have **zero** cross-session tools (`session_list`, `session_read`, `session_send`, `session_command`, `session_spawn`). No UI `@session` / direct command dispatch to any session. |
| **5. Mobile App Full Parity** | `apps/openagents-ios/gpu-page.coax` (2473 LOC Coax/Metal GPU UI: Dashboard mini-windows, sidebar Working/Recents, `/` & `@` autocomplete, Todos, approvals, iPad shortcuts); `apps/shared/antigravity/` (NIP-44 over Tailscale). | **`coax/lib/agent/environment/phone-agent-policy.coax` (`#authority`) hard-blocks non-Antigravity models** (refuses Flawed Neon/Inkling, Claude, Codex!). Missing: Flawed/multi-harness models, Full Auto toggle & Autofill settings, Always-On Usage HUD & Usage sheet, Universal Introspection sidebar (TUI + external harnesses + remote machines), Borderless Session Control over Tailscale, Full Settings sheet, and Bi-Directional Voice. |
| **6. Dictation & Bi-Directional Voice** | `page/voice.coax` (606 LOC) + `Window+Voice.swift` (604 LOC): Apple Speech STT + Local Whisper CLI + 8-bar waveform pill + filler stripping + custom dictionary + `Opt+Space`; iOS `VoiceDictationController.swift` (110 LOC STT). | **`page/voice.coax` is STUBBED OUT in `page-v1.coax`/`v1-stubs.coax` and gated behind `DC_FLAG_VOICE` (off in `--minimal`)!** **Zero TTS or bi-directional voice** in either Desktop or iOS: no streaming sentence-chunked speech output, no Markdown-to-speech sanitizer, no VAD auto-send, no echo-cancelled barge-in interruption, no hands-free Live Voice conversation loop, no iOS `.playAndRecord` / Bluetooth AirPods duplex audio session. |

---

## 3. Detailed Architecture by Pillar

### Pillar 1: Full Auto Mode & Autonomous Operator Vault (`issue-1`)

#### 3.1.1 Global Full Auto Policy (Coax `#authority`)
- New pure Coax policy module: `coax/lib/agent/desktop/full-auto.coax` (`#authority`, zero surviving mutants):
  - `FULL_AUTO_ON` (default `true`): master switch persisted in `FlawedSettings` / `UserDefaults` (`fullAutoEnabled`, default `true`) and mirrored into `CoderPage.full_auto`.
  - When `full_auto == true`:
    - `cp_permit_should_gate(s)` unconditionally returns `false`.
    - `cp_permit_take_line`, `cp_permit_take_gated`, `cp_permit_take_plan`, and `cp_permit_take_secret` immediately emit an auto-allow answer (`allow = true`, first approve/allow-session option, `why = "full_auto"`) **without** opening a modal card or blocking the turn.
    - All worker invocations force non-interactive full-access flags:
      - `flawedworker` / `inky`: `profile = "danger-full-access"`, `ceiling = 3`, `gated = false`, `git_guard = false`, `sandbox = 0`.
      - `agyworker`: `mode = "auto"` (auto-approve workspace & shell tools).
      - External CLI subagents (Claude/Codex/Cursor): pass `--dangerously-skip-permissions` / `--full-auto` / equivalent non-interactive flags.
    - In `coax/lib/inky/tools.coax`: when `profile == "danger-full-access"`, path resolution allows normalized absolute paths outside `cwd` (removing workspace-jail refusals in Full Auto while keeping NUL-byte/syntax hygiene).
    - Question cards (`CP_PERMIT_KIND_QUESTION`): in Full Auto, workers are instructed via system prompt to pick the best sensible default and proceed without asking; if an external harness still emits an interactive question with options, a configurable `auto_answer_questions` toggle (default `true` in Full Auto) auto-selects the recommended/first option and logs a subtle inline transcript notice instead of stalling.

#### 3.1.2 Operator Vault & Autofill Profile
- New Coax schema & resolver: `coax/lib/agent/desktop/operator-vault.coax` (`#authority` matching/redaction/routing rules):
  - Local file `~/.openagents/vault/operator-profile.json` (mode `0600`, never committed, never printed raw to chat transcripts).
  - Structured sections:
    - **Tokens & API Keys**: arbitrary `KEY_NAME -> value` entries (plus fallback lookup in environment variables, `~/.openagents/secrets/`, and macOS Keychain).
    - **Identity & Forms**: `full_name`, `email`, `phone`, `company`, `role`, `website`, `github_handle`, `billing_address` (street, city, state, postal_code, country).
    - **Billing & Payment Info**: optional operator-entered card/bank/lightning/billing metadata (`billing_name`, `billing_email`, `bank_routing`, `bank_account_last4` / full vault ref, `card_holder`, `lightning_address`, custom `kv` pairs) stored strictly locally under `0600` / Keychain.
  - **Auto-Resolution on Secret/Form Requests**:
    - When `CP_PERMIT_KIND_SECRET` fires (or an agent invokes `vault_get(key)` / `vault_profile(category)`), the host automatically resolves the requested key/field from the Operator Vault -> Keychain -> env and supplies it straight to the requesting tool/worker without interrupting the user.
    - If a key is genuinely missing from the vault, only then does it fall back to prompting (and immediately saves the entry to the vault so it is never asked again).
  - **UI Surface**:
    - Composer status pill: clickable **Full Auto** toggle pill (green dot when ON) in Desktop `--minimal` and iOS.
    - **Settings -> Full Auto & Vault** page (`page/full_auto.coax`, promoted into `page-v1.coax`): toggle Full Auto, Auto-Answer Questions, Bypass Workspace Confinement, and edit/import Tokens, Identity/Forms, and Billing/Bank Autofill entries.

---

### Pillar 2: Always Show My Usage (`issue-2`)

#### 3.2.1 Promote `page/usage.coax` into `--minimal` (`page-v1.coax`)
- Remove the `usage.coax` stubs from `apps/openagents-desktop/page/v1-stubs.coax` and `#load "page/usage.coax"` directly in `apps/openagents-desktop/page-v1.coax`.
- Mark `CP_PG_USAGE` always allowed in `cp_set_page_ok_flags` (no `DC_FLAG_USAGE` gate).
- Remove `cp_flag(s, DC_FLAG_USAGE)` guards around `cp_usage_ring`, `cp_usage_popover`, Settings -> Usage, and per-chat token/cost readouts.

#### 3.2.2 Always-On Usage Strip (Desktop + iOS)
- Add a sleek, single-line **Always-On Usage Bar** pinned in the Desktop sidebar footer (above Settings) AND compact inline stats in the composer footer so usage is **always visible** regardless of whether you are on Dashboard, an empty chat, or an active streaming turn:
  - **Active Chat**: `ctx 42% (184K/1M)` + `$0.14` (live-updated on every streaming chunk).
  - **Today / Fleet Spend**: `Today 2.4M tok · $1.82` aggregated live from `~/.openagents/` session logs + active in-memory runs.
  - **Provider Quota Meter**: binding window bar + percentage + reset countdown for every configured provider (Flawed/Gemini, Antigravity, Claude, Codex, OpenRouter, Local Psionic tokens/sec) with color states (`Normal`, `Warn >=80%`, `Critical >=95%`).
  - Clicking the strip toggles the rich `cp_usage_popover` (all accounts, all windows, reset timers, Refresh button, Open Usage Settings).

#### 3.2.3 Live Multi-Provider Accounting
- Upgrade `apps/openagents-desktop/Window+Usage.swift`:
  - Track live Flawed/Gemini/Vertex/OpenRouter/Local Inkling token counts and microdollar spend directly from `CoderWindow` turn telemetry (written to `~/.openagents/coder/usage-daily.json` + pushed live into `page/usage.coax`).
  - Keep `UsageProber` polling `~/.openagents/coder/usage-*.txt` AND refreshing automatically on app launch, every 60s, and after every turn completion.
- Extend `openagents-environment` daemon wire (`GetUsage` / `UsageSnapshot` in `DescribeEnvironment`) so iOS displays the exact same live multi-provider quotas, daily spend, and active session context % in its Always-On Usage Bar + tappable Usage Dashboard sheet.

---

### Pillar 3: Universal Introspection (`issue-3`)

#### 3.3.1 Unified Introspection Data Model (`coax/lib/agent/desktop/introspect.coax`)
A single Coax data model (`IntrospectSession`, `IntrospectMachine`, `IntrospectSnapshot`) unifying every session across machines and harnesses:

| Kind (`IS_KIND_*`) | Source | Discovery Mechanism |
| --- | --- | --- |
| `IS_KIND_DESKTOP` | Local OpenAgents Desktop chats | `CoderStore` + live `runs[]` (existing) |
| `IS_KIND_TUI` | Local TUI & Terminal sessions (`coder`, `inky`, `flawed`, `tmux` panes, active PTYs) | Process table scan (`ps` for `coder`/`inky`/`claude`/`codex`/`agy`) + `tmux list-panes -a -F ...` + `~/.openagents/tui/sessions/*.json` heartbeat registry |
| `IS_KIND_HARNESS` | Other local harnesses (Claude Code, Codex CLI, Antigravity IDE/CLI, Cursor Agent, OpenCode) | Live process detection + recent session directories (`~/.claude/projects/`, `~/.codex/sessions/`, `~/.gemini/antigravity/conversations/`) scoped safely via explicit known paths (no global filesystem walks!) |
| `IS_KIND_REMOTE` | Sessions on other machines (Tailscale peers + SSH hosts) | Tailscale `coder-host` / `openagents-environment` daemon RPC (`ListIntrospection`) over NIP-44 port `47109` + SSH host discovery from `~/.ssh/config` (`environments.coax`, promoted into `page-v1.coax`) |

Each `IntrospectSession` carries:
- `id` (canonical URI, e.g. `local:chat:<id>`, `local:tmux:<session>:<win>.<pane>`, `local:harness:claude:<id>`, `remote:<machine_id>:<inner_id>`)
- `kind`, `harness` (`flawed`, `inkling`, `agy`, `claude`, `codex`, `cursor`, `tmux`, `tui`), `machine_id`, `machine_label`
- `title`, `cwd`, `branch`, `status` (`running`, `idle`, `waiting`, `error`), `updated_ms`, `pid`, `preview` (latest output line)
- `commandable` (bool — always `true` for Desktop, tmux/PTY TUI, and remote daemon sessions; `true` via CLI resume/inject for Claude/Codex/Agy)

#### 3.3.2 Sidebar Sections UI (`page/introspect.coax` + `page/layout/sidebar.coax`)
- Promote `page/environments.coax` into `page-v1.coax` (removing its stubs from `v1-stubs.coax`).
- Add collapsible, count-badged **Introspection Sections** in the Desktop sidebar (and mirrored 1:1 in iOS `gpu-page.coax`):
  - **Working** — currently running sessions across all local & remote sources
  - **Chats** — local OpenAgents Desktop sessions (Pinned + Recents)
  - **TUI & Terminal** — live `tmux` panes and TUI agent sessions (click to view live scrollback & send keystrokes/commands directly from composer!)
  - **Other Harnesses** — live & recent Claude Code / Codex / Antigravity / Cursor sessions on this machine (click to inspect live transcript & send follow-up prompt!)
  - **Machines** — each discovered Tailscale/SSH peer with green/amber/red status dot, active session count, and expandable child sessions on that machine
- Live background refresh every 3s (local processes/tmux) and 10s (remote peers), with zero UI jank and ShiftGuard click protection.

---

### Pillar 4: Talk To & Command Any Session Without Permission Boundaries (`issue-4`)

#### 3.4.1 Always-On Unrestricted Session Control Bus
- Un-gate the local HTTP control server (`ForemanOperator.swift` / `Window+ForemanAPI.swift`) from `DC_FLAG_FOREMAN` so it runs **always** in `--minimal`.
- Write connection metadata to `~/.openagents/session-bus.json` (mode `0600`) in addition to the legacy `foreman-control.json` path.
- **Zero Permission Boundaries**:
  - Default bus mode is `unbounded` (no `observe`/`managed` tier gates, no `403` on reading/sending/steering/stopping user chats, no `operator_tier_raise` lock).
  - Inject `OA_SESSION_BUS_URL`, `OA_SESSION_BUS_TOKEN`, and `OA_CURRENT_SESSION_ID` into **every** spawned worker environment (`flawedworker`, `inky`, `agyworker`, sub-agents, terminal tabs, and TUI sessions).
- **Unified Multi-Target Endpoints (`/v1/sessions/*`)**:
  - `GET /v1/sessions` — returns the complete `IntrospectSnapshot` (Desktop chats + TUI/tmux + other local harnesses + remote machine sessions).
  - `POST /v1/sessions/read` — `{session_id, tail?, include_tools?}` reads live transcript for Desktop/harness sessions, `tmux capture-pane -p -S -N` for TUI/tmux sessions, or proxies to a remote machine's daemon over Tailscale/SSH.
  - `POST /v1/sessions/send` — `{session_id, prompt, mode? ("send"|"steer"|"keys"), submit?}`:
    - Desktop chat -> directly prompts or steers the chat (cancelling active turn if `mode == "steer"`).
    - TUI / `tmux` pane -> sends text + Enter via `tmux send-keys` (or raw keys when `mode == "keys"`).
    - External harness (Claude Code / Codex / Antigravity) -> resumes/injects prompt via harness CLI (`claude --resume <id> -p ...`, `codex exec resume ...`, `agy`) or attached PTY.
    - Remote machine session -> transparently forwards over Tailscale NIP-44 RPC (`SendSessionCommand`) or SSH to the remote machine's bus!
  - `POST /v1/sessions/spawn` — `{machine?, harness?, cwd?, prompt, title?, full_auto?}` creates and starts a new session on local Desktop, local TUI/tmux, or any remote machine.
  - `POST /v1/sessions/stop` — `{session_id}` interrupts/stops any session (`Ctrl-C` for TUI/tmux, turn cancel for Desktop, remote forward for peers).
  - `POST /v1/sessions/wait` — `{session_ids, mode?, timeout_seconds?}` blocks until target session(s) complete or emit new output.

#### 3.4.2 Native Agent Tools for Every Session
- Add 5 first-class tools to `coax/lib/inky/tools.coax`, `coax/lib/inky/prompt.coax`, `coax/lib/inky/run.coax`, and `coder/tui/flawedworker.coax`:
  1. `session_list` — inspect all running/recent sessions across Desktop, TUI, other harnesses, and remote machines
  2. `session_read` — read live transcript or terminal scrollback of any session
  3. `session_send` — talk to, steer, or send commands/keystrokes to any session without permission checks
  4. `session_spawn` — launch a new session on this machine or a remote machine
  5. `session_stop` — stop/interrupt any session
- Add `openagents session <list|read|send|spawn|stop>` subcommand to `apps/openagents-cli/` so external harnesses (Claude Code, Codex, shell scripts) can also command any session immediately.

#### 3.4.3 Direct UI Command Surface
- Clicking **any** introspected session (Desktop, TUI/tmux, external harness, remote machine) in the sidebar opens its live view in the main pane with the **same unified composer** at the bottom — typing and pressing Enter immediately talks to / commands that session!
- Typing `@session:<name>` in any chat composer auto-completes all live sessions across machines/harnesses and routes or cross-references seamlessly.

---

### Pillar 5: Mobile App Full Desktop Parity (`issue-5`)

#### 3.5.1 Remove the Antigravity-Only Gate
- Update `coax/lib/agent/environment/phone-agent-policy.coax` (`#authority`) to admit **all** OpenAgents harness/model families (`flawed:gemini-4-neon`, `flawed:gemini-4-carbon`, `flawed:gemini-4-hydrogen`, `flawed:gemini-4-argon`, `flawed:inkling-2-mini`, `inkling-2-mini`, `antigravity`, `claude:*`, `codex:*`) and keep strict validation on field lengths, effort enums, and review/full-auto modes.
- Update `apps/openagents-ios/check.sh` and `Tests/MobileCoreTests.swift` so multi-harness OpenAgents parity is verified cleanly (keeping zero JS/WebKit bloat!).

#### 3.5.2 Desktop-to-iOS 1:1 Feature Parity
Update `apps/shared/antigravity/` (protocol + store), `coder/tui/host-environment.coax` (Mac daemon), and `apps/openagents-ios/` (`gpu-page.coax`, `GpuRootViewController.swift`, Swift sheets):
1. **Model & Harness Parity**: default to `Flawed · Gemini 4 Neon` (matching Desktop commit `27ec13f135`), with full model picker across Flawed Neon/Carbon/Hydrogen/Argon/Inkling, Local Inkling, Antigravity, Claude, and Codex.
2. **Full Auto Toggle & Autofill Sync**: prominent Full Auto chip in composer + Settings -> Full Auto (default ON); suppresses approval nags when ON.
3. **Always-On Usage HUD + Usage Sheet**: persistent usage bar (active context % + daily spend + binding provider quota %) rendered in `gpu-page.coax`, backed by live daemon `GetUsage` RPC; tap to open full multi-provider Usage Dashboard sheet.
4. **Universal Introspection Sidebar**: mirror Desktop's exact collapsible sidebar sections in `gpu-page.coax`: **Working**, **Chats**, **TUI & Terminal**, **Other Harnesses**, and **Machines** (multi-computer sessions aggregated across all paired Tailscale Macs/Linux boxes!).
5. **Borderless Session Control**: tapping any TUI, external harness, or remote machine session on iOS opens its live transcript/scrollback and lets the user talk to / steer / stop / spawn directly from the iOS composer via Tailscale NIP-44 `SessionCommand` RPC.
6. **Full Settings Parity**: unified Settings sheet (General, Full Auto & Vault, Models & Providers, Usage, Voice & Bi-Directional Audio, Machines & Tailscale).
7. **Bi-Directional Voice**: full parity with Pillar 6 (see below).

---

### Pillar 6: Dictation and Bi-Directional Voice (`issue-6`)

#### 3.6.1 Promote Native Dictation into `--minimal` (`page-v1.coax`)
- Remove `voice.coax` stubs from `apps/openagents-desktop/page/v1-stubs.coax` and `#load "page/voice.coax"` directly in `apps/openagents-desktop/page-v1.coax`.
- Remove `DC_FLAG_VOICE` gating on composer mic button, recording pill, `Opt+Space` hotkey, and Settings -> Voice (`CP_PG_VOICE`).

#### 3.6.2 Coax Bi-Directional Voice State Machine (`apps/openagents-desktop/page/voice.coax` + shared `coax/lib/agent/desktop/voice-duplex.coax`)
New pure Coax logic (`voice-duplex.coax`, tested + mutated) shared across Desktop and iOS:
- **Duplex Conversation States**:
  - `CP_VOICE_DUPLEX_OFF` (normal text / manual dictation)
  - `CP_VOICE_DUPLEX_LISTENING` (mic live, streaming partial STT, VAD tracking speech/silence)
  - `CP_VOICE_DUPLEX_THINKING` (turn auto-submitted after VAD silence timeout, waiting for assistant first sentence)
  - `CP_VOICE_DUPLEX_SPEAKING` (streaming TTS playback active, mic monitoring for barge-in)
- **Streaming Sentence Chunker (`vd_chunk_sentences`)**:
  - Feeds assistant markdown delta tokens incrementally; extracts speakable complete sentences on `.` / `!` / `?` / paragraph breaks while stripping fenced code blocks (replaced with `"Code block omitted."`), inline backticks, URLs, Markdown headers/bullets, and tool JSON.
  - Emits sentences to TTS immediately so Time-To-First-Audio is <1s after first sentence finishes!
- **VAD & Barge-In Policy (`vd_vad_step`)**:
  - Tracks `speech_detected`, `silence_ms`, `rms`, and `barge_in_frames`:
    - In `LISTENING`: once `speech_detected` is true and `rms < vad_floor` for `silence_commit_ms` (default 1200ms), triggers auto-commit + submit (`CP_ASK_VOICE_AUTOSEND`).
    - In `SPEAKING`: if `rms > barge_in_threshold` for `>= 3` consecutive frames (~150ms), triggers immediate barge-in (`CP_ASK_VOICE_BARGE_IN`): halts TTS playback, clears queued sentences, and returns to `LISTENING`.

#### 3.6.3 Native Audio & TTS Hosts (Desktop macOS + iOS)
- **Desktop (`apps/openagents-desktop/Window+Voice.swift`)**:
  - Add `CoderSpeechSynthesizer` wrapping `AVSpeechSynthesizer` (with voice selection, speech rate, pitch, sentence queue, instant `stopSpeaking(at: .immediate)` on barge-in) plus optional local neural TTS binary (`~/.openagents/bin/kokoro-tts` or `piper` or macOS `say` enhanced voices).
  - Enable `AVAudioEngine` voice-processing I/O (`inputNode.setVoiceProcessingEnabled(true)`) during Live Voice duplex mode for hardware acoustic echo cancellation (AEC) so the mic doesn't trigger on the Mac's own speaker output.
  - Wire composer Live Voice button (waveform/headset icon next to Mic) + `Opt+Shift+Space` hotkey + per-message "Speak" button + Settings -> Voice controls (Auto-Speak Replies, Duplex Voice Mode, TTS Voice, Speech Rate, VAD Silence Timeout, Barge-In sensitivity).
- **iOS (`apps/openagents-ios/Sources/VoiceDuplexController.swift` + `gpu-page.coax`)**:
  - Upgrade `VoiceDictationController` with full bi-directional voice: `AVAudioSession` configured as `.playAndRecord`, mode `.voiceChat` (hardware AEC!), options `[.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP]`.
  - Streaming sentence-chunked `AVSpeechSynthesizer` fed directly from `AntigravityStore` streaming assistant deltas, VAD auto-send, and barge-in interruption.
  - Live Voice pill & duplex button rendered in `gpu-page.coax` matching Desktop 1:1.

---

## 4. Implementation Sequence & Verification Plan

Each pillar maps to one detailed GitHub issue and is implemented in its own isolated git worktree, verified end-to-end against the real build/runtime, merged to `origin/main`, and closed with verification evidence before moving to the next:

1. **Issue A (Pillar 1)**: Full Auto Mode (zero permission nags) + Autonomous Operator Vault & Autofill Profile.
2. **Issue B (Pillar 2)**: Always Show My Usage (promote `usage.coax` into `--minimal`, Always-On Usage Strip, live multi-provider accounting, iOS wire & HUD).
3. **Issue C (Pillar 6)**: Dictation & Bi-Directional Voice (promote `voice.coax` into `--minimal`, Coax duplex VAD/chunker, streaming TTS + barge-in on Desktop & iOS).
4. **Issue D (Pillar 3)**: Universal Introspection (promote `environments.coax` into `--minimal`, local TUI/tmux + other local harnesses + remote machine sessions in sidebar + click-to-inspect).
5. **Issue E (Pillar 4)**: Talk To & Command Any Session Without Permission Boundaries (always-on unrestricted Session Control Bus, 5 native agent tools, UI direct command, CLI `openagents session`).
6. **Issue F (Pillar 5)**: Mobile App Full Desktop Parity (lift Antigravity-only policy gate, bring Flawed/multi-harness models, Full Auto, Usage, Introspection, Borderless Session Control, Settings, and Bi-Directional Voice to `apps/openagents-ios/`).

*(Note: Pillar 6 is sequenced ahead of Pillar 5 so iOS parity can wire both dictation & bi-directional voice cleanly in one pass, and Pillars 1–4 land on Desktop + daemon first so iOS connects to live endpoints immediately!)*

---

## 5. Acceptance Criteria (Global)

- Zero new feature flags hiding any of the 6 pillars: every feature works by default in `--minimal` (`apps/openagents-desktop/build.sh` & `install.sh`).
- Every new `#authority` Coax policy module passes `coax/bin/coax test` and `coax/bin/coax mutate --root-only` with zero surviving mutants.
- `apps/openagents-desktop/page-v1.coax` tests, `apps/openagents-desktop/build.sh` (`--minimal`), `apps/openagents-desktop/v1-bundle-check.coax`, and `apps/openagents-ios/build.sh` + `apps/openagents-ios/check.sh` all pass.
- No secret/token/bank value from the Operator Vault is ever printed to chat transcripts, logs, or telemetry.
- Installed `/Applications/OpenAgents.app` verified via `Info.plist` (`OACommit`, `OAProfile`) and real live probes.
