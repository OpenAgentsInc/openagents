# OpenAgents UI Simplification Audit — The 4-Primitive Chat-Centric Architecture

**Date:** 2026-12-08  
**Baseline commit:** `origin/main` @ `bc9c5152bd`  
**Scope:** End-to-end UI audit across Web (`apps/web/src/client/`), Desktop (`apps/desktop/`), iOS (`apps/ios/`), Android (`apps/android/`), Shared UI Kit (`packages/ui/src/`), and Routing (`packages/shared/src/routes.ts`).

---

## 1. Executive Summary

OpenAgents currently ships **188,248 LOC of production UI code** across **469 files** (`apps/web/src/client/` 107,126 LOC · `packages/ui/src/` 67,375 LOC · `apps/ios/Sources/` 7,559 LOC · `apps/android/` 6,188 LOC), **40 declared web routes**, **9 full-page desktop/mobile shell views**, **8 settings sections backed by 20+ settings/admin sub-panels**, **7 competing right-hand/split pane modes**, and **4,401 LOC just to render the chat input bar**.

This complexity is not just maintenance weight — it fights the product's own soul. OpenAgents already has **186 `openagents.*` agent/MCP tools** and a native voice/agent tool bridge (`AppVoiceTools.ts`), yet the UI keeps building heavyweight traditional SaaS dashboards (Projects, Teams, Team Docs, Environments, Attention Inbox, 7-tab Settings, Swarm P2P client, Local Model Manager, 3D Qwen4 Inference Visualizer, Slack Admin, E2EE/KMS Consoles, Keybinding Editors, Briefings, Side-Question modals) around things the user should simply do **in chat**.

### The Target: Four Primitives, Everything Else in Chat

Reduce every OpenAgents client (Web, Desktop, iOS, Android) to **one unified 4-primitive layout**:

1. **Left Sidebar** — Chats & history (`+ New chat`, quiet search, recent/pinned chats with optional lightweight collapsible project folders, minimal account/credits footer).
2. **Center Stream** — Messages, collapsible inline tool/activity rail, and inline interactive action cards (approvals, OAuth/secret prompts, sub-chat cards, quick setting confirmations, file/doc previews).
3. **Input Bar** — Text input, `+` attach, voice/dictation button, send/stop. No permanent chip bars, routing bars, or stacked banners.
4. **Right Sidebar** — Live info about *this* chat only (model/context, working folder/environment/repo *when applicable*, active sub-chats/jobs, outputs/files, changes/diff *when applicable*, active connectors). Toggleable; collapsed on narrow/mobile screens.

**Everything else — settings, project creation/instructions, team invites, environment & machine setup, schedules, connectors, local model downloads, and diagnostics — happens through chat** via agent tools + lightweight inline cards, leaving only a tiny **security escape hatch** for actions that require a browser/OS trust boundary (sign-in/OAuth redirect, masked secret/API-key entry, Stripe billing, native folder picker, sign-out/app update).

### Headline Impact

| Metric | Today (`bc9c5152bd`) | 4-Primitive Target | Reduction |
|---|---:|---:|---:|
| **UI Shells Maintained** | **2** (`App.ts` Web + `OpenAgentsApp.ts` Desktop/Mobile) | **1** shared 4-primitive shell | **−50%** |
| **Product App Routes (`AppRoute`)** | **40** routes (17 product, 9 dev/showcase, 14 public/auth) | **≤ 6** (`/`, `/login`, `/activate`, `/chat`, `/chat/:id`, `/p/*` optional) | **−85%** |
| **Desktop/Mobile `activeView` Modes** | **9** (`chat`, `settings`, `environments`, `teams`, `docs`, `projects`, `project`, `swarm`, `voice`) | **1** (`chat`) | **−89%** |
| **Standalone Settings & Admin Panels** | **20+ panels** (**11,490 LOC** across Web + Desktop) | **0** standalone pages (chat tools + ~200-LOC account popover) | **−98%** |
| **Competing Right / Split / Dock Modes** | **7** (`ThreadRightSidebar`, `ThreadViewDock` 5 tabs, `SplitThreadCompare`, `subagent`, `jobs`, `qwen4_inference`, `PreviewMiniPlayer`) | **1** unified `ChatInfoSidebar` | **−86%** |
| **Composer / Input Bar Controls** | **12+ controls** + 7 banners + 3 mobile sheets (**4,401 LOC**) | **4 controls** (`+`, input, voice, send/stop) | **−67%** |
| **Orphaned `packages/ui` Panels** | **7,526 LOC** (0 live app references) | **0 LOC** | **−100%** |
| **Total Production UI LOC** | **188,248 LOC** | **~45,000–55,000 LOC** | **~71–76%** |

---

## 2. Architecture Reality Check: How Our UIs Actually Mount Today

A major source of confusion and bloat is that **Desktop and Mobile do not share the Web UI shell** — even though all three live inside `apps/web/src/client/` and render with `@openagentsinc/ui`:

| Platform | Native Wrapper | Mounted Entrypoint | Root Component | Shell LOC |
|---|---|---|---|---:|
| **Web (`openagents.com`)** | Browser | `apps/web/src/client/entry.client.ts` | `App.ts` (`AppRoute` + `pages/` + `components/` + `slices/`) | ~40,200 LOC *(incl. pages/panels)* |
| **Desktop (macOS/Linux/Win)** | Electron (`apps/desktop/`, `electron-vite` main + preload) | `apps/web/src/client/entry.app.ts` | `OpenAgentsApp.ts` (`client/app/views/` + `client/app/update/`) | ~33,023 LOC *(parallel shell)* |
| **iOS** | Thin SwiftUI `WKWebView` (`apps/ios/Sources/`, 7,559 LOC) | `apps/web/src/client/entry.mobile.ts` | `OpenAgentsApp.ts` | Shared w/ Desktop |
| **Android** | Thin Kotlin `WebView` (`apps/android/`, 6,188 LOC) | `apps/web/src/client/entry.mobile.ts` | `OpenAgentsApp.ts` | Shared w/ Desktop |

**Consequence:** Every UI simplification, sidebar fix, right-rail design, and settings tweak currently has to be implemented **twice** — and the two shells have drifted sharply:
- **Web** has `ThreadRightSidebar.ts` (813 LOC) for chat info, **7 settings sub-routes**, `CommandPalette`, `MruThreadSwitcher`, `AttentionInboxPage`, `BriefingsPanel`, `SplitThreadCompare`, and `WebBtwDialog`.
- **Desktop/Mobile** has **no persistent right chat-info sidebar at all** (only ad-hoc `subagent`, `jobs`, or `qwen4_inference` 3D panes), plus its own bespoke `localModelsView` (1,165 LOC), `swarmClientView` (674 LOC), `antigravityAndMcpSettingsView` (530 LOC), `providerSettingsView` (472 LOC), `AppVoiceScreen` (971 LOC), and `SplitRoutingBar` (403 LOC).

### Quantitative Breakdown of Current UI Footprint (`origin/main` @ `bc9c5152bd`)

| Bucket | Files | Prod LOC | Verdict |
|---|---:|---:|---|
| **1. Desktop/Mobile Parallel Shell** (`OpenAgentsApp.ts` + `client/app/**`) | 68 | **33,023** | Unify into 1 shell; delete bespoke panes (`swarm`, `localModels`, `qwen4Viz`, `providers`, `antigravityMcp`) |
| **2. Web Shell & Core Chat** (`App.ts`, `slices/`, `Sidebar`, `Composer`, `ThreadRightSidebar`, `ThreadWorkspaceView`, `ApprovalCard`) | 15 | **12,284** | Keep core 4 primitives; strip extended flags, split-compare, `/btw`, MRU/palette/nav-tree duplication |
| **3. Standalone Non-Chat Pages** (`SettingsPage`, `TeamsPage`, `ProjectWorkspacePage`, `ProjectsPage`, `EnvironmentsPage`, `TeamDocsPage`, `AttentionInboxPage`, `PublicProjectsPage`, `appProjects*`) | 12 | **9,863** | Move workflows into Chat; delete standalone pages |
| **4. Settings & Admin Sub-Panels** (`ConnectedAccounts*`, `Encryption*`, `Diagnostics*`, `Notifications*`, `Tailnet*`, `PersonalMemory*`, `SovereignIdentity*`, `SwarmXp*`, `Provider*`) | 16 | **6,863** | Replace with chat tools + 3 reusable inline cards + tiny account popover |
| **5. Project / Team / Overlay / Voice Components** (`AppVoiceScreen`, `TeamChatImportHost`, `TeamSlackAgentHost`, `ScopedConnectorsHost`, `CommandPalette`, `Project*Modals/Inspectors`, `SplitRoutingBar`, `BriefingsPanel`, `ExternalSessionView`) | 15 | **7,077** | Delete or collapse into chat stream & right info sidebar |
| **6. Public / Auth / Marketing Pages** (`HomePage`, `LoginPage`, `ActivateDevicePage`, `SarahPage`, `SiteChrome`) | 7 | **4,116** | Out of app-chrome scope; keep lean |
| **7. Client Services, Queries, Commands, Sync & E2EE** (`apps/web/src/client/{services,queries,commands}`) | 67 | **33,900** | Keep core transport/sync/E2EE; prune queries/commands for deleted pages |
| **8. Shared UI Kit (`packages/ui/src/`)** | 240 | **67,375** | **7,526 LOC completely orphaned**; 4,965 LOC showcase + 1,552 LOC library mounted in prod router |

---

## 3. Detailed Audit of UI Bloat (By Surface)

### 3.1 Left Sidebar — Navigation Soup Instead of Chat History

- **Web (`apps/web/src/client/components/Sidebar.ts`, 1,410 LOC):**
  - Renders a `SidebarTeamSwitcher` dropdown at the top, a `···` sidebar action menu (`Home`, `Search ⌘K`, `Filter`, `Choose folder`, `Refresh`, plus 5 flag-gated lifecycle shelves: `Active`, `Snoozed`, `Settled`, `Archive`, `Briefings`), a `BriefingsPanel` (387 LOC), top navigation links (`Projects` with a nested project-picker `···` menu, `Inbox`, `Docs`), per-row `···` menus (`Pin`, `Settle`, `Snooze` with custom snooze input panel, `Archive`), an external TUI sessions list (`ExternalSessionView`), and a 3-row footer (`SidebarAccountMenu` + `Settings` + `Credits`).
  - **Dead flag weight:** `ENABLE_WEB_EXTENDED_WORKSPACE_UI = false` (`packages/shared/src/workspace-flags.ts:15`) already hides Snooze/Settle/Briefings/Archive shelves by default, yet ~600+ LOC of snooze presets, custom snooze forms, settled filters, and `BriefingsPanel` remain wired and compiled in `Sidebar.ts`.
- **Desktop/Mobile (`apps/web/src/client/app/views/sidebarView.ts`, 231 LOC):**
  - Cleaner than Web, *but* still renders `SidebarTeamSwitcher` + top nav items (`Projects`, `Docs`, `Environments`) + `SidebarAccountMenu` (which duplicates `Environments`, `Teams`, `Settings`, `Credits` already shown in the sidebar and footer!).
- **Duplicate Navigation Systems:** On top of the left sidebar, *both* shells also ship:
  - `NavTree` / `ConnectorTree` (`apps/web/src/client/app/views/navTreeView.ts` 129 LOC + `SessionViewSlice.ts:993-1117` + `packages/ui/src/ConnectorTree.ts` 473 LOC) — a second full-screen navigation tree!
  - `CommandPalette.ts` (584 LOC) — a third navigation/action surface!
  - `MruThreadSwitcher.ts` (156 LOC) — a fourth thread-switching overlay!

**Simplifier Verdict:** One left sidebar. `+ New chat`, quiet search input (on toggle or `⌘K` focusing sidebar search), list of chats (with optional collapsible project folders once a user has projects), and a single compact footer row (Account avatar/name popover + USD credits). Delete `Inbox`, `Docs`, `Environments`, `Briefings`, `Snooze`, `Settle`, `NavTree`, `CommandPalette`, and `MruThreadSwitcher`.

---

### 3.2 Center Stream & Competing Full-Screen Modes

Today, the center area does **not** just show a chat stream — it morphs into **9+ completely different applications**:

1. **Settings (`SettingsPage.ts` 2,075 LOC + 16 sub-panels = 8,938 LOC on Web; `settingsPaneView.ts` + `localModelsView.ts` + `providerSettingsView.ts` + `antigravityAndMcpSettingsView.ts` = 2,552 LOC on Desktop/Mobile):**
   - Web exposes 7 routes (`/settings`, `/settings/accounts`, `/settings/notifications`, `/settings/voice`, `/settings/usage`, `/settings/keybindings`, `/settings/diagnostics`) mounting:
     - `ConnectedAccountsPanel.ts` (1,091 LOC) + `ProviderCredentialForm.ts` (291 LOC) + `ProviderOAuthCallbackForm.ts` (155 LOC)
     - `EncryptionSecuritySection.ts` (766 LOC) + `EncryptionE2eeOnboardingPanel.ts` (326 LOC) + `EncryptionSyncedDevicesPanel.ts` (245 LOC) + `EncryptionTeamCmekPanel.ts` (155 LOC)
     - `DiagnosticsSettingsPanel.ts` (618 LOC)
     - `NotificationsSettingsPanel.ts` (552 LOC)
     - `PersonalMemoryAndConsultHost.ts` (444 LOC)
     - `ConnectedRuntimesSection.ts` (396 LOC) + `ConnectedConsumerAppsSection.ts` (309 LOC) + `ConnectedBrowserSessionsSection.ts` (234 LOC)
     - `SovereignIdentitySection.ts` (283 LOC, already hidden behind `extendedUi`)
     - `LocalMicLoopbackController` + full custom dictionary / VAD / speech-rate audio studio inside `SettingsPage.ts`
     - `KeybindingsEditor` + 3-tab Usage Cost/Tokens/Limits filter dashboard
   - Desktop mounts an additional **2,167 LOC** of technical admin cards inside Settings: `localModelsView.ts` (1,165 LOC — hardware probes, Inkling/Qwen4 GGUF file rows, MTP turbo decode, vision encoder, 8K context toggles), `TailnetInferenceSharingCard.ts` (583 LOC), `antigravityAndMcpSettingsView.ts` (530 LOC), `providerSettingsView.ts` (472 LOC).
2. **Projects (`ProjectsPage.ts` 929 LOC + `ProjectWorkspacePage.ts` 1,404 LOC + `appProjectsPane.ts` 406 LOC + `appProjectWorkspacePane.ts` 310 LOC + 5 modals/tabs = 5,416 LOC):**
   - Even after initial Dec 7 pruning, Web still mounts `ProjectArtifactSurfaceModal` (393 LOC), `ProjectScopeTrackerModal` (392 LOC), `ProjectSettingsModal` (418 LOC), `ProjectScheduledTab` (198 LOC), `ProjectKnowledgeSearchHost` (175 LOC), `ScopedConnectorsHost` (679 LOC), and `ProjectAutomationsInspector` (544 LOC) — while Desktop maintains a *second* Projects UI (`appProjectsPane` + `appProjectWorkspacePane`).
   - As established in `docs/audits/2026-12-07-projects-simplification-audit.md`, a Project should be **nothing more than a collapsible folder of normal chats + shared instructions/context** — created, renamed, and configured right in chat.
3. **Teams & Team Docs (`TeamsPage.ts` 1,496 LOC + `TeamDocsPage.ts` 527 LOC + `TeamChatImportHost.ts` 821 LOC + `TeamSlackAgentHost.ts` 682 LOC + `TeamSlackAgentPanel.ts` 1,011 LOC + `TeamSlackOperationsSubpanel.ts` 704 LOC = 5,241 LOC):**
   - Full CRUD workspace for team creation, member roles, invitations, Slack agent compliance/operations subpanels, chat import wizard, and a standalone collaborative doc app.
4. **Environments & Connected Machines (`EnvironmentsPage.ts` 1,358 LOC + 3 mobile sheets = 1,993 LOC):**
   - Full CRUD page for cloud sandboxes, repo slugs, setup scripts, desktop host pairing codes, tailnet grants, and host control.
5. **Attention Inbox (`AttentionInboxPage.ts` 499 LOC):**
   - Separate triage inbox with custom rules (`Save rule`) duplicating the chat list's own unread/waiting indicators.
6. **Desktop Swarm P2P Downloader (`swarmClientView.ts` + `swarmInspectorView.ts` + `swarmModalsView.ts` + `swarmReadOnlyView.ts` + `swarmShardGrouping.ts` + `localModelsSwarmView.ts` + `SwarmXpRewardsPanel.ts` + `SwarmTelemetryPrimitives.ts` = 3,171 LOC):**
   - A full BitTorrent-style transfer client (speed caps `2/5/10/25/50/100 MB/s`, Downloading/Seeding/Paused tabs, piece map grid, throughput sparklines, XP rewards) inside an AI chat app.
7. **Full-Screen Voice Mode (`AppVoiceScreen.ts`, 971 LOC):**
   - Separate full-screen route with its own prompt draft box, voice preset picker, thinking-level selector, API-key panel, and quick prompts — instead of toggling voice directly inside the active chat.
8. **Thread View Replacements (`ThreadViewDock` + `ThreadWorkspaceView.ts` 693 LOC):**
   - Header/composer dock that replaces the message stream with `Structure` (execution rail), `Canvas` (node cards on dot grid), `Changes` (full diff IDE), `Files` (file tree + `FileEditor`), `Preview` (`PreviewPane` 1,789 LOC), or `Doc`.
9. **Production-Mounted Dev Showcases (`/ui/*` 5 routes, 4,965 LOC; `/library/*` 4 routes, 1,552 LOC):**
   - 6,517 LOC of design-system storybook/showcase pages bundled into `AppRoute` (`packages/shared/src/routes.ts:54-66`).

---

### 3.3 Right Sidebar — The Good Idea Buried Under 6 Competing Panes

The user explicitly wants: **"right sidebar with info about the chat."**

Good news: Web already built the seed of this in `apps/web/src/client/components/ThreadRightSidebar.ts` (813 LOC), which displays 5 clean sections:
1. `Environment` (host/sandbox, repo, branch)
2. `Context` (context % bar, token count, linked project)
3. `Connectors` (collapsible list of active tools)
4. `Outputs` (files/images/docs created or attached in the chat)
5. `Changes` (diff summary `+N / -M` + PR link)

**The problem today:**
1. **Desktop & Mobile (`OpenAgentsApp.ts`) don't use `ThreadRightSidebar` at all.** Instead, `mainShellView.ts:394-425` has a 4-way `rightPaneMode` (`closed | subagent | jobs | qwen4_inference`) rendered by `subagentsAndJobsViews.ts` (1,162 LOC) and `qwen4VizPaneView.ts` (335 LOC — a 3D neural-network layer telemetry visualizer + popout window!).
2. **Even on Web, `ThreadRightSidebar` fights 3 other right/split panes:**
   - `threadViewColumn` (`ThreadWorkspaceView` taking over the right half when `threadViewSplit` is toggled)
   - `SplitThreadCompare` (`SessionChatViewSlice.ts:709-852` — a 50%-width read-only second chat pane with a swap button)
   - `PreviewMiniPlayer` (floating bottom-right browser preview overlay)
3. **Coding chrome still shows unconditionally in `ThreadRightSidebar`:** Even on a pure writing/research/planning chat with zero repos, `ThreadRightSidebar.ts:565-810` renders `Environment`, `No repository`, and `Changes: No changes` — empty noise.
4. **Right sidebar actions bounce you out to legacy pages:** Clicking the gear opens `/environments`, clicking a connector opens `/settings/accounts`, clicking a project opens `/projects/:id`. In a chat-centric UI, clicking an item in the right sidebar should either inspect it inline in the right sidebar or prefill/trigger a chat action.

**Simplifier Verdict:** Elevate one clean, **progressive-disclosure `ChatInfoSidebar`** across Web, Desktop, and Mobile — and delete all 6 competing right-pane/dock/compare/mini-player variants. Show `Repo / Branch` and `Changes` **only** when the chat has a linked repo or file changes; show `Active Work` (sub-chats / running jobs) **only** when work is running or attached to this chat.

---

### 3.4 Input Bar & Above-Composer Chrome — 4,401 LOC for a Text Box

Look at everything stacked around the chat input right now:

- **Above the input bar (`mainShellView.ts:701-731` & `Composer.ts:756-779`):**
  1. `renderBackgroundJobsLiveStrip` (floating pill bar for background jobs)
  2. `renderSubagentsLiveStrip` (floating pill bar for subagents)
  3. `renderPendingQuestionsStrip` (banner strip duplicating in-stream question cards)
  4. `renderComposerProviderSetupBanner` / `renderLocalAgentQReadinessBanner`
  5. `SplitRoutingBar` (403 LOC — local-vs-cloud split routing telemetry bar!)
  6. `renderMobileOfflineTargetNotice`
  7. `attachmentError` alert bar
- **Inside/below the input bar (`controlsBar.ts` 986 LOC + `mainShellView.ts:734-792`):**
  - `OAComposer` (2,533 LOC, dual ProseMirror + textarea engines)
  - On Desktop/Mobile: an extra `oa-app-context-strip` underneath mounting `WorkingDirPicker` + `ModelPicker` (1,163 LOC — even though **Agent Q is locked as the canonical model** in `Composer.ts:720,739` and `settingsPaneView.ts:107-111`!) + `MobileTargetChip`
  - On Web: `ValueChip` context subbar (`Model`, `Effort`, `Folder`, `Branch`, `Runs on` handoff popover, `Permissions` popover with `Ask`/`Plan`/`Auto` + `Queue`/`Steer` dispatch modes)
  - `···` More tray (`Stash` bookmarks, `Live voice`, `Queue`/`Steer` buttons + hover hint triads)
  - 3 mobile bottom sheets (`mobileTargetSheet`, `mobileTargetHandoffSheet`, `mobilePairingSheet`)

**Simplifier Verdict:** The input bar should be **one clean pill**:
- Left: `+` (attach file/image, or choose folder on desktop)
- Center: text input (`Ask anything` — supports `@` mentions and `/` commands for power users without visual clutter)
- Right: `waveform` (dictate / voice toggle) + `↑` / `■` (send / stop)

Move `Working folder`, `Host / Environment`, `Model`, `Permissions`, and `Active sub-chats / jobs` **out of the composer** and into the **Right Sidebar** (clickable if you want to tweak them manually, or changeable simply by telling the agent in chat). Delete `SplitRoutingBar`, `SubagentsLiveStrip`, `BackgroundJobsLiveStrip`, `ComposerStashMenu`, multi-model comparison mode, and disabled multi-model picker chrome.

---

### 3.5 Completely Orphaned UI Kit Modules (`packages/ui/src/`)

Static export-usage analysis across `apps/web/src/` and `apps/desktop/src/` (`origin/main` @ `bc9c5152bd`) found **7,526 LOC** in `packages/ui/src/` with **zero live component consumers**:

| File | LOC | Live Exports Used in `apps/` | Status |
|---|---:|---|---|
| `packages/ui/src/PullRequestReviewPane.ts` | 1,778 | `0 / 5` | Orphaned — delete |
| `packages/ui/src/WorkflowRunsPanel.ts` | 1,160 | `0 / 6` | Orphaned — delete |
| `packages/ui/src/IssuesInboxPane.ts` | 917 | `0 / 6` | Orphaned — delete |
| `packages/ui/src/workbench/ProjectConnectorsPanel.ts` | 858 | `0 / 5` | Orphaned — delete |
| `packages/ui/src/CoordinatorPlanCard.ts` | 776 | `1 / 6` *(type `PlanDesktopHostOption` only)* | Orphaned UI — move 1 type, delete 770 LOC |
| `packages/ui/src/workbench/ProjectInteractionsPanel.ts` | 685 | `0 / 6` | Orphaned — delete |
| `packages/ui/src/workbench/ProjectTriageCard.ts` | 644 | `0 / 10` | Orphaned — delete |
| `packages/ui/src/workbench/ProjectArtifactViewer.ts` | 383 | `0 / 9` | Orphaned — delete |
| `packages/ui/src/workbench/ProjectSurfaceCanvasPanel.ts` | 325 | `1 / 6` *(helper `isMcpAppSurfaceLibraryItem` only)* | Orphaned UI — move 1 helper, delete 320 LOC |
| **Total Orphaned UI Kit** | **7,526** | | **Immediate Phase 0 win** |

---

## 4. Target Architecture: The 4-Primitive Chat-Centric UI

### 4.1 Wireframe (Desktop & Web — Mobile collapses left & right to slide-over drawers)

```text
┌──────────────────────┬───────────────────────────────────────────┬────────────────────────┐
│ + New chat       [⌕] │  [‹]  Chat Title                     [ⓘ]  │  Chat Info             │
├──────────────────────┼───────────────────────────────────────────┼────────────────────────┤
│                      │                                           │  Project               │
│ ▾ Splicebots         │  You                                      │  Splicebots            │
│   • Tech requests    │  Connect Google Drive and turn off tool   │                        │
│   • Worlds spec      │  approval prompts for this project.       │  Workspace             │
│                      │                                           │  ~/work/splicebots     │
│ Recent               │  Agent Q                                  │  main · Cloud          │
│   ○ General Chat     │  ✓ Updated project approval mode → Auto   │                        │
│   ○ Q4 budget draft  │                                           │  Context               │
│   ○ Debug auth flow  │  ┌─────────────────────────────────────┐  │  ████░░░░░░  38%       │
│                      │  │ Connect Google Drive                │  │  Agent Q               │
│   Load more          │  │ Read-only access for Splicebots     │  │                        │
│                      │  │                 [ Connect Google ]  │  │  Active Work           │
│                      │  └─────────────────────────────────────┘  │  ● Worlds spec   (run) │
│                      │                                           │                        │
│                      │  Done — once you finish Google sign-in    │  Tools                 │
│                      │  above, I'll index the Drive folder.      │  ● GitHub              │
│                      │                                           │  ○ Google Drive        │
│                      │                                           │                        │
│                      │                                           │  Files & Outputs       │
│                      │                                           │  □ tech-requests.md    │
│                      │                                           │  ± 3 files (+84 -12)   │
│                      ├───────────────────────────────────────────┤                        │
│                      │  [+]  Ask anything...          [∿]  [↑]   │                        │
├──────────────────────┴───────────────────────────────────────────┴────────────────────────┤
│ ○ Chris · $48.72                                                                          │
└───────────────────────────────────────────────────────────────────────────────────────────┘
```

### 4.2 Strict Rules for Each Primitive

1. **Left Sidebar (`~240px`, collapsible via `<` / `⌘B`):**
   - **Header:** `+ New chat` button + icon-only search toggle (typing filters chats in place).
   - **Body:** Pinned chats, optional collapsible project folders (just groupings of normal chats — clicking a project opens or starts a chat in that project), and chronological recent chats with `RingGlyph` status (`idle`, `working`, `waiting`, `failed`).
   - **Row Menu (`···` on hover):** `Pin`, `Rename`, `Archive` only. (Zero snooze presets, zero settle states, zero briefings tabs.)
   - **Footer (1 row):** Account button (`○ Name` + quiet tabular `$48.72` USD balance) opening a **single 4-item popover** (`Account & Billing`, `Export / Privacy`, `Version / Update`, `Sign out`).
2. **Center Stream (`flex: 1`, max-width readable column):**
   - Pure message stream (`Inter` 14px, bubble-free Darklit grammar).
   - Collapsible inline activity rail (`ActivityGroup`) for thoughts/tool calls.
   - **Inline Interactive Cards** (the secret to eliminating 90% of settings/admin pages):
     - `ApprovalCard` — approve/deny sensitive tool runs (already exists).
     - `SubchatCard` — live clickable card for spawned sub-chats (1 click opens that chat in the center stream).
     - `SettingConfirmCard` — compact 1-row receipt when the agent changes a setting (`Approvals: Ask → Auto` with `Undo` button).
     - `ActionCard` — OS/security-boundary handoffs: `Connect <Provider>` (OAuth redirect), `Choose folder` (native file dialog), `Pair device` (QR / code), `Add credits` (Stripe checkout).
     - `SecretInputCard` — masked local/vault input (already exists as `packages/ui/src/ai/SecretRequestCard.ts`, 471 LOC!) so API keys/secrets are submitted directly to the vault without ever entering LLM prompt history.
     - `FilePreviewCard` — inline expandable preview for generated docs, images, or diffs.
3. **Input Bar (fixed bottom of center column):**
   - **4 elements max:** `+` (attach files/images; on desktop also "Attach folder"), text field (`Ask anything`), `waveform` (toggle dictation or live voice directly in this chat), `↑` / `■` (send / stop).
   - **Zero permanent bars above or below** (no `SplitRoutingBar`, no `SubagentsLiveStrip`, no `BackgroundJobsLiveStrip`, no `ModelPicker` dropdown when Agent Q is canonical, no 5-chip `ValueChip` bar, no `Stash` menu).
   - If a turn fails or credits hit `$0.00`, render a single quiet inline error/action inside the stream or directly above the input — never stack 3+ simultaneous banners.
4. **Right Sidebar (`~280px`, toggleable via `[ⓘ]` / `⌘I`, hidden by default on `< 1100px`):**
   - Strictly read-oriented **metadata & artifacts for THIS chat**, with progressive disclosure (sections with nothing relevant stay hidden instead of rendering "No repository" / "No changes"):
     - **Scope:** Project tag (clickable to filter/scope), Working directory / Repo / Branch / Host *(shown only if attached; clicking folder opens picker or tells chat to switch)*.
     - **Context:** Context % bar + token readout + active model/mode (`Agent Q · Auto` — clicking opens a 2-option inline popover or lets you change via chat).
     - **Active Work:** Running/completed sub-chats & background jobs spawned from this chat *(hidden when empty; clicking jumps straight to the sub-chat or inspects job output inline in the right sidebar)*.
     - **Files & Outputs:** Attached files, generated docs/artifacts, and changed files (`+N / -M`) *(clicking a file/diff expands an inline viewer drawer/sheet rather than switching the whole app into a 5-tab IDE)*.
     - **Tools / Connectors:** Active connectors for this chat (`GitHub`, `Google Drive`, MCP servers) with a quiet `+ Connect` trigger that starts a connect flow in chat.

---

## 5. The Chat-Centric Matrix: Moving Everything Else Into Chat

We audited the server and agent tool registry and found **186 existing `openagents.*` tools** already live in `apps/web/src/server/`, `packages/agent/src/`, and `apps/desktop/src/main/`. Most of the backend plumbing for a chat-centric product **already exists**!

| Current Standalone UI (LOC to Retire) | How the User Does It in Chat | Existing Backend Tools | Small Gap to Fill |
|---|---|---|---|
| **Settings: General, Approvals, Activity Mode, Auto-Settle** (`SettingsPage.ts` ~900 LOC) | *"Don't ask before editing files"* / *"Show compact tool logs"* / *"Turn on notifications"* | `openagents.approval_profile.*`, `openagents.policy.*` | Add `openagents.settings.get` / `openagents.settings.set` + `SettingConfirmCard` with Undo |
| **Settings: Models, Local Weights & Swarm P2P** (`localModelsView.ts` + `swarm*` + `Tailnet*` = 4,919 LOC) | *"Download the local model"* / *"Use local Agent Q"* / *"Pause model download"* / *"Share inference on my tailnet"* | Desktop IPC `localModelController` + `swarmControllerHandlers` | Expose 4 local tools (`local_model.status`, `local_model.download`, `local_model.select`, `local_model.sharing`) + live progress card in chat |
| **Settings: Accounts, OAuth, API Keys, Connectors, MCP** (`ConnectedAccountsPanel` + `Provider*` + `ScopedConnectorsHost` + `antigravityAndMcp*` = 3,520 LOC) | *"Connect my Google Drive"* / *"Add my Fireworks API key"* / *"Register MCP server https://..."* | `openagents.connection.mcp.*`, `openagents.credential.*`, `openagents.drive.*`, `SecretRequestCard` | Add `openagents.connectors.start_oauth` returning `ActionCard` button (browser OAuth redirect) |
| **Projects & Project Workspace** (`ProjectsPage` + `ProjectWorkspacePage` + `appProjects*` + modals = 5,416 LOC) | *"Create a project called Splicebots linked to repo X"* / *"Update project instructions to..."* / *"Schedule a daily check at 9am"* | `openagents.schedule.*`, `openagents.agent_session.*`, `openagents.drive.*` | Slim to 6 tools (`project.create/update/archive/list`, `subchat.create/read`) per Dec 7 Projects audit |
| **Teams & Team Docs** (`TeamsPage` + `TeamDocsPage` + `TeamSlack*` + `TeamChatImport*` = 5,241 LOC) | *"Create a team"* / *"Invite alex@co.com as admin"* / *"Draft a team doc for Q2 goals"* / *"Connect Slack"* | `openagents.docs.*`, `openagents.access_request.*` | Add `openagents.team.*` (create, invite, list, switch) + inline doc preview/edit card in right sidebar or stream |
| **Environments & Connected Machines** (`EnvironmentsPage` + 3 mobile sheets = 1,993 LOC) | *"Run this on my MacBook"* / *"Create a cloud sandbox for OpenAgentsInc/openagents"* / *"Pair my phone"* | `openagents.machine.*`, `openagents.workspace.*` | Add `openagents.environment.upsert/select` + `ActionCard` for QR/pairing code |
| **Voice Mode** (`AppVoiceScreen` + `VoiceSettingsPanel` = 1,435 LOC) | Click `waveform` inside any chat to speak/listen inline; *"Speak faster"* / *"Add Coax to my voice dictionary"* | `VoiceService`, `AppVoiceTools`, local Cohere Transcribe 2 | Inline voice waveform bar in composer/stream; route voice prefs through `openagents.settings.set` |
| **Usage, Credits & Billing** (`SettingsPage` Usage tab ~450 LOC) | *"How much have I spent this week?"* / *"Add $20 in credits"* (plus passive `$48.72` readout in left-sidebar footer) | `openagents.billing.*`, `openagents.telemetry.query_aggregate` | Inline `ActionCard` linking to hosted checkout; simple spend summary table in chat |
| **Encryption, Synced Devices & Diagnostics** (`Encryption*` + `Diagnostics*` = 2,110 LOC) | *"Show my synced devices"* / *"Revoke old iPad"* / *"Run diagnostics"* / *"Export my chats"* | `E2eeDeviceManager`, `openagents.telemetry.*` | Expose device-list/revoke & diagnostics tools; keep recovery-key display inside a masked `SecretInputCard` / Account popover |
| **Attention Inbox & Briefings** (`AttentionInboxPage` + `BriefingsPanel` = 886 LOC) | *"What needs my attention?"* / *"Give me a morning briefing"* | `openagents.agent_session.list`, `openagents.schedule.*` | Unread/waiting rings in Left Sidebar + on-demand/scheduled chat turn |

### The Non-Negotiable "Escape Hatch" Boundary (Never Pure Text)

To stay secure and usable, **4 things stay outside pure LLM text** (rendered via minimal native/modal cards or a single 4-item Account popover in the left-sidebar footer):
1. **Authentication & OAuth redirects** (`/login`, `/activate`, and inline `Connect <Provider>` button cards).
2. **Secrets & Recovery Keys** (`SecretInputCard` / OS Keychain — input goes directly from browser/Electron UI to encrypted storage, never into the chat transcript or model context).
3. **Billing & Destructive Account Actions** (USD balance link → hosted billing portal; `Sign out` / `Delete account` in the Account popover).
4. **Native OS Pickers & App Updates** (Electron folder/file dialog, iOS/Android QR camera sheet, one-click `Update available` banner in sidebar footer).

---

## 6. Phased Implementation Plan

### Phase 0 — Zero-Risk Dead Code & Flag Purge (~1–2 days, **−12,000+ LOC**)

No visible UX regression; clears dead weight immediately so every subsequent refactor is faster and cleaner:
1. **Delete 9 orphaned `packages/ui/src/` panels** (**−7,526 LOC**): `PullRequestReviewPane.ts`, `WorkflowRunsPanel.ts`, `IssuesInboxPane.ts`, `ProjectConnectorsPanel.ts`, `ProjectInteractionsPanel.ts`, `ProjectTriageCard.ts`, `ProjectArtifactViewer.ts`, plus extract the 2 tiny shared symbols from `CoordinatorPlanCard.ts` and `ProjectSurfaceCanvasPanel.ts` and delete the rest.
2. **Delete code already disabled behind `ENABLE_WEB_EXTENDED_WORKSPACE_UI = false`** (**−4,500+ LOC**):
   - Snooze / Settle / Briefings shelves + `BriefingsPanel.ts` (387 LOC) from `Sidebar.ts`
   - `WebBtwDialog` (`/btw`) and `SplitThreadCompare` from `SettingsAndOverlaysSlice.ts` & `SessionChatViewSlice.ts`
   - `SovereignIdentitySection.ts` (283 LOC), `SettingsPage` nav search & unused extended toggles
   - Unused `PullRequests` and `Issues` routes in `packages/shared/src/routes.ts`
3. **Remove `/ui/*` and `/library/*` from production `AppRoute`** — serve them only in a dev entrypoint so 6,517 LOC of showcase/library views never bloat the production client graph.

### Phase 1 — Enforce the 4-Primitive Layout Everywhere (~1 week, **−18,000+ LOC**)

Deliver the immediate visual & UX transformation across Web, Desktop, iOS, and Android:
1. **Unify on One `ChatInfoSidebar` (Right Sidebar):**
   - Extract a clean, progressive-disclosure `ChatInfoSidebar` in `packages/ui/src/` (evolved from `ThreadRightSidebar.ts`), and mount it in **both** `App.ts` (Web) and `OpenAgentsApp.ts` (Desktop/Mobile).
   - Fold active sub-chats & background jobs into its `Active Work` section (retiring `SubagentsLiveStrip`, `BackgroundJobsLiveStrip`, and Desktop's bespoke `subagent` / `jobs` right panes).
   - Hide `Repo / Branch` and `Changes` when no repo/diff exists.
   - Retire `ThreadViewDock` (`Structure`, `Canvas`, `Preview`), `PreviewMiniPlayer`, `ExternalSessionView`, and move `qwen4_inference` 3D viz behind an opt-in `/viz` debug command instead of main header chrome.
2. **Strip the Left Sidebar:**
   - Remove top-level `Inbox`, `Docs`, `Environments`, and `Projects` nav pages; show `+ New chat`, quiet filter, optional collapsible project folders + recent chats, and 1 compact footer row (Account popover + `$X.XX` credits).
   - Delete duplicate navigation overlays: `NavTree` / `ConnectorTree`, `CommandPalette.ts` (584 LOC — `⌘K` simply focuses the left-sidebar filter), and `MruThreadSwitcher.ts` (156 LOC).
3. **Strip the Input Bar:**
   - Remove `SplitRoutingBar` (403 LOC), `oa-app-context-strip` (`ModelPicker` + `WorkingDirPicker` + `MobileTargetChip` below the composer), Web's `ValueChip` subbar, `ComposerStashMenu`, and multi-model compare plumbing from `OAComposer` / `controlsBar.ts`.
   - Leave strictly 4 controls: `+` attach, text input, `waveform` voice/dictation, `↑`/`■` send/stop.
   - Make Voice run **inline inside the active chat** instead of navigating away to `AppVoiceScreen.ts` (971 LOC).

### Phase 2 — Chat-First Settings, Projects, Teams, Envs & Local Models (~1–2 weeks, **−26,000+ LOC**)

Replace every remaining standalone CRUD page with chat tools + inline cards:
1. **Ship the Chat Control Toolset + 3 Inline Cards:**
   - Tools: `openagents.settings.{get,set}`, `openagents.project.{create,update,archive,list}`, `openagents.team.{create,invite,list,switch}`, `openagents.environment.{list,upsert,select}`, `openagents.connectors.start_oauth`, `openagents.local_model.{status,download,select}` (Desktop).
   - Inline Cards: `SettingConfirmCard` (1-row change receipt + Undo), `ActionCard` (OAuth / Checkout / Folder / Pair button), plus existing `ApprovalCard`, `SecretRequestCard`, and `SubchatCard`.
2. **Retire Standalone Admin Pages & Panels:**
   - Delete `SettingsPage.ts` (2,075 LOC) + its 16 sub-panels (6,863 LOC), replacing with a ~200-LOC Account popover (Sign in/out, Billing link, Recovery key, App version/update).
   - Delete `EnvironmentsPage.ts` (1,358 LOC), `TeamsPage.ts` (1,496 LOC), `TeamDocsPage.ts` (527 LOC), `AttentionInboxPage.ts` (499 LOC), `ProjectsPage.ts` (929 LOC), `ProjectWorkspacePage.ts` (1,404 LOC + 5 modals), `TeamChatImportHost.ts` (821 LOC), `TeamSlackAgentHost.ts` (682 LOC).
   - Delete Desktop's `settingsPaneView.ts` (385 LOC), `localModelsView.ts` (1,165 LOC), `providerSettingsView.ts` (472 LOC), `antigravityAndMcpSettingsView.ts` (530 LOC), `swarmClientView.ts` + siblings (2,243 LOC), `appProjectsPane.ts` (406 LOC), `appProjectWorkspacePane.ts` (310 LOC).
   - Add a friendly `/settings` or *"Open settings"* helper that opens a chat turn summarizing current settings with clickable quick-toggle chips if someone asks for settings.

### Phase 3 — Eliminate the Dual-Shell Tax (~2 weeks, **−25,000+ LOC**)

Once the entire app is **4 primitives** (`LeftSidebar`, `MessageStream`, `InputBar`, `ChatInfoSidebar`):
- Merge `OpenAgentsApp.ts` (`apps/web/src/client/app/**`, 33,023 LOC) and `App.ts` (`apps/web/src/client/slices/**`, 12,284 LOC) into **one single `ChatApp` shell** (~4,000–6,000 LOC) backed by a clean `ChatTransport` Effect service:
  - `WebChatTransport` (HTTP/SSE + Convex)
  - `DesktopChatTransport` (Electron IPC + local Psionic/Agent Q + Convex sync)
  - `MobileChatTransport` (iOS/Android `WKWebView`/`WebView` native bridge)
- Result: **1 UI codebase** rendered identically across Web, macOS/Windows/Linux Desktop, iOS, and Android.

---

## 7. File-by-File Disposition Summary

| Disposition | Files / Areas | Current LOC | Target LOC |
|---|---|---:|---:|
| **Keep & Refine (The 4 Primitives)** | Core `Sidebar` (slimmed), `MessageRow` / `ActivityGroup` / `Markdown`, `OAComposer` (slimmed to 4 controls), `ChatInfoSidebar` (evolved from `ThreadRightSidebar`), `ApprovalCard`, `SecretRequestCard`, `RingGlyph` & Darklit tokens | ~14,500 | ~7,500 |
| **Keep (Public / Auth / Thin Native Bridges)** | `HomePage`, `LoginPage`, `ActivateDevicePage`, `apps/ios/Sources/`, `apps/android/`, Electron main/preload | ~18,000 | ~15,000 |
| **Delete in Phase 0 (Orphaned & Dead Flags)** | 9 orphaned `packages/ui` panels, `BriefingsPanel`, `SovereignIdentitySection`, `SplitThreadCompare`, `WebBtwDialog`, dead extended-UI branches, prod `/ui` & `/library` routes | ~18,500 | **0** |
| **Delete in Phase 1 (Chrome & Competing Panes)** | `ThreadWorkspaceView`, `ThreadViewDock`, `PreviewPane` / `PreviewMiniPlayer`, `SplitRoutingBar`, `SubagentsLiveStrip`, `BackgroundJobsLiveStrip`, `CommandPalette`, `MruThreadSwitcher`, `NavTree` / `ConnectorTree`, `AppVoiceScreen`, `ExternalSessionView`, `qwen4VizPaneView` (move behind dev flag) | ~11,200 | **0** |
| **Replace with Chat Tools in Phase 2** | `SettingsPage` + 16 settings sub-panels, `settingsPaneView`, `localModelsView`, `providerSettingsView`, `antigravityAndMcpSettingsView`, `swarm*View`, `ProjectsPage`, `ProjectWorkspacePage` + modals, `TeamsPage`, `TeamDocsPage`, `TeamSlack*`, `TeamChatImportHost`, `EnvironmentsPage`, `AttentionInboxPage` | ~27,600 | ~1,800 *(chat tools + 3 inline cards + Account popover)* |
| **Consolidate in Phase 3 (Dual-Shell Collapse)** | Merge `OpenAgentsApp.ts` + `client/app/**` with `App.ts` + `client/slices/**` | ~45,300 | ~10,000 |

---

## 8. Recommended First Cut & Decisions to Confirm Before Executing

Before starting Phase 0–2 deletions, three quick product boundaries are worth confirming (we can start **Phase 0 immediately** — it touches only orphaned and flag-disabled code):

1. **Projects in the Left Sidebar:** Should projects appear as **lightweight collapsible folders** of chats in the left sidebar (recommended — keeps chats grouped with zero extra pages), or should the left sidebar be a **purely flat chronological chat list** with project shown only as a tag in the right sidebar?
2. **Code Diff / File Viewing:** When a coding chat edits files and shows `± 3 files (+84 -12)` in the Right Sidebar, should clicking a file expand the diff **inside the Right Sidebar / slide-over drawer** (recommended — keeps the 4-primitive layout intact), or render an inline diff block inside the Center Stream?
3. **Minimal Escape-Hatch Surface:** Confirm that **Sign-in / OAuth**, **USD Credits / Billing checkout**, **Masked API keys / Recovery key**, and **App update / Sign out** stay as inline action cards + a tiny Account popover in the left-sidebar footer rather than pure text prompts.
