# Projects Implementation Audit & Dramatic Simplification Plan

**Date:** 2026-12-07  
**Baseline commit:** `origin/main` @ `589c95a6d1`  
**Scope:** End-to-end audit of OpenAgents Projects across Web (`apps/web/`), Shared UI/Contracts (`packages/ui/`, `packages/shared/`), Confect/Convex (`apps/web/confect/`, `apps/web/convex/`), Desktop (`apps/desktop/`), and legacy Coax/CLI (`runtime/project/`, `apps/cli/project*.coax`).

---

## 1. Executive Summary

OpenAgents Projects has grown into a **64,486-LOC parallel universe** (+ 17,246 LOC of project tests/evals = **81,732 LOC total**) that re-implements chat, message routing, thread viewing, documents, scheduling, connectors, and enterprise project management on top of — and in direct conflict with — OpenAgents' core chat architecture.

The result is not just maintenance weight; it actively breaks the basic user experience:

1. **Typing in a project chat does not reliably talk to an agent.** A 5,012-LOC server-side pre-router (`ProjectCoordinator.ts` + `coordinator-decision.ts`) intercepts every message before the agent sees it, frequently hijacking prompts into another thread and replying with a dead, non-clickable stub (`↳ Sent to thread ...`).
2. **Opening a sub-chat takes 3–4 clicks and traps you in a squished side drawer.** Thread mentions in chat are not clickable, the right-pane triage list requires clicking a row to open a dropdown `InspectorCard` and clicking `Open`, and `Open` mounts a *second* re-implemented chat client (`ProjectThreadDetail.ts`, 884 LOC) inside the narrow Overview sidebar instead of opening the chat in the main viewport.
3. **Internal bracketed prompt metadata leaks directly into user chat bubbles.** Routed messages prepend `[Message received from coordinator]`, `[Answer from project overview]`, or `[Plan first before modifying files]` directly onto stored `user_message` text, which the UI renders verbatim.
4. **Non-coding projects inherit heavy git/PR/PM chrome.** Every thread gets a synthetic git branch (`oa/...`), `Create PR`, `CI monitoring`, `Auto-merge`, `Asks & Decisions`, `Scope` (with engineer-days & risk buffers), and `Decision Canvas` — even for email, Google Drive, or ideation work.
5. **The codebase maintains 3 separate project UIs, 4 separate persistence stacks, 13+ project tables, 55 columns on `projects`, 39 `/api/projects*` HTTP routes, 71 Convex functions, and 43 MCP tools.**

### The Core Recommendation

**Delete the parallel runtime. Make a Project simply a scoped folder for normal chats + shared context.**

- Opening a project opens a **standard Agent Q chat** (`SessionPage` + `POST /api/sessions/:id/turn`). Zero message-hijacking pre-router.
- Spawning parallel or background work uses **one unified sub-chat tool** backed by `conversations.parentSessionId`, rendered as an **inline clickable card** in the chat transcript and nested cleanly under the project in the left sidebar. **1 click opens the sub-chat in the main viewport.**
- **Hard invariant:** Internal routing/project context NEVER gets concatenated into `user_message` / `steer` text — it travels strictly in system/pinned context (`extraPinnedContext`).
- Move PR/merge-queue/CI automation out of core Projects into an optional repo capability, retire duplicate PM panels (`Overview` drawer, `Asks & Decisions`, `Scope`, `Decision Canvas`, `ProjectThreadDetail`, `ProjectTriageCard`), and reuse platform primitives (`SessionPage`, `conversations`, `connectorMounts`, `teamDocs`, workspace RRULE schedules).

This cuts the Projects footprint by **~90% (~64.5k LOC → ~5–7k LOC)** while immediately fixing every user-facing failure.

---

## 2. Production UX Failure Autopsy (Symptom → Exact Code)

Every failure observed in live usage of `openagents.com/projects/:id` maps directly to concrete code paths on `origin/main`:

| User-visible failure | Exact root cause in code | Why it happens |
| --- | --- | --- |
| **Message hijacked with no real reply** (`↳ Sent to thread Splicebots Worlds Architecture & Gamebuilder (oa/...)`) | `apps/web/src/server/ProjectCoordinator.ts:1531-2034`, `apps/web/src/server/ProjectCoordinator.ts:253-303` (`findFollowUpTarget`), `packages/shared/src/coordinator-decision.ts:345-449` (`decideCoordinatorAction`) | Project chat does **not** call `/api/sessions/:id/turn`. It posts to `POST /api/projects/:id/coordinator/message`, which runs `gemini-decision-1` + word-overlap heuristics across 8 mutually exclusive actions. Matching words (`"splicebot"`, `"world"`) against an active thread title triggers `action: "route_followup"`, aborts the coordinator LLM turn, and writes a fake hardcoded assistant string (`ProjectCoordinator.ts:1981`). |
| **Thread title in chat is not clickable** | `apps/web/src/server/ProjectCoordinator.ts:1981` (`↳ Sent to thread **${title}** (\`${branch}\`).`), `ProjectCoordinator.ts:2456` | Routed/spawned thread notices are emitted as plain markdown bold + inline code, not structured interactive thread links or cards. Meanwhile the composer strip above input (`ProjectWorkspacePage.ts:2003-2040`) shows at most 4 truncated pills with git-branch icons. |
| **3–4 clicks to read a sub-chat, trapped in narrow right pane** | `packages/ui/src/workbench/ProjectTriageCard.ts:412-445` (`InspectorCard` toggle), `apps/web/src/client/pages/ProjectWorkspacePage.ts:622-640` (`SelectedThread`), `apps/web/src/client/components/ProjectThreadDetail.ts:547-884` | Clicking a thread in `ProjectTriage` toggles `selectedId` to expand a dropdown `InspectorCard` instead of opening the thread. Clicking `Open` triggers `SelectedThread`, which forces the right `Overview` drawer open and mounts a **duplicate mini-chat client** (`ProjectThreadDetail.ts`) inside `w-[28rem]`. Getting the real full chat requires a 4th click on the small `external-link` icon (`thread-open-full-btn`). |
| **Raw `[...]` bracketed metadata leaks into user bubbles** | `apps/web/src/server/ProjectCoordinator.ts:1990` (`[Message received from coordinator]\n${text}`), `:1176` (`[Answer from project overview]\n...`), `:980` (`[Plan first before modifying files]\n...`); `packages/shared/src/project-chats.ts:81-96` (`stripInternalCoordinatorPreamble`); `packages/ui/src/ai/MessageRow.ts:168` | Coordinator mutates the user's `task` / `steer` text with bracketed prefixes before persisting it as a `user_message` / `steered` event. `stripInternalCoordinatorPreamble` only strips `[OpenAgents Project Coordinator...`, leaving `[Message received from coordinator]`, `[Answer from project overview]`, and `[Plan first before modifying files]` exposed verbatim in the transcript UI. |
| **Flat sidebar soup (no project/sub-chat hierarchy)** | `apps/web/src/client/components/Sidebar.ts:773-815, 1110-1147, 1245-1276` | Coordinator chats (`SPLICEBOTS`) and all spawned project threads (`Splicebots Worlds Architecture...`, `Reply to Kiki's email`, etc.) are listed flat alongside standalone chats (`General Chat`), while projects themselves live behind a `Projects` button + overflow menu. |
| **Irrelevant PM & Git chrome on non-coding projects** | `apps/web/src/client/pages/ProjectWorkspacePage.ts:2671-2713` (`ProjectInteractionsHost`, `ProjectWorkGraphHost`, `ProjectSurfaceCanvasHost`), `apps/web/src/client/components/ProjectThreadDetail.ts:686-837` (`oa/...` branch, `Create PR`, `CI monitoring`) | Even after commit `589c95a6d1` closed Overview by default, opening Overview or any thread still exposes empty `Asks & Decisions`, `Scope Empty`, `Decision Canvas`, synthetic `oa/*` branches, and `Create PR` buttons on projects with zero repositories attached. |

---

## 3. Quantitative Codebase Audit

### 3.1 Production Footprint by Layer (Excludes Tests)

| Layer | Key files | Production LOC | Notes / Smell |
| --- | --- | ---: | --- |
| **Client Pages & State** | `ProjectWorkspacePage.ts` (3,206), `projectsSubagentsAndLocalModelHandlers.ts` (1,083), `ProjectsPage.ts` (929), `projectWorkspaceSchemas.ts` (563), `appProjectsPane.ts` (406), `PublicProjectsPage.ts` (395), `projectWorkspaceParts.ts` (373), `ProPrimitivesQueries.ts` (357), `teamsProjectsState.ts` (318), `appProjectWorkspacePane.ts` (316), `InteractionQueries.ts` (280), `PublicProjectQueries.ts` (202), `appProjectData.ts` (162) | **8,590** | `ProjectWorkspacePage.ts` imports 44 commands & 11 queries and embeds **two** Overview UIs (`advancedProjectView` vs standard). `appProjectWorkspacePane.ts` is a **third** project UI. |
| **Client Components** | `ProjectSettingsModal.ts` (1,246), `ProjectThreadDetail.ts` (884), `ScopedConnectorsHost.ts` (616), `ProjectSurfaceCanvasHost.ts` (172), `ProjectInteractionsHost.ts` (171), `ProjectWorkGraphHost.ts` (125) | **3,214** | `ProjectThreadDetail.ts` duplicates `SessionPage`'s transcript, approvals, MCP elicitation, model/target pickers, and composer. `ProjectSettingsModal.ts` exposes 20+ knobs. |
| **UI Workbench (`packages/ui`)** | `ProjectConnectorsPanel.ts` (858), `ProjectInteractionsPanel.ts` (685), `ProjectTriageCard.ts` (644), `ProjectWorkGraphPanel.ts` (389), `ProjectArtifactViewer.ts` (383), `ProjectSurfaceCanvasPanel.ts` (325), `ProjectRows.ts` (97), stories (289) | **3,670** | Includes `SplineGraph` radial map, regex quick-answer extractor (`extractQuickAnswerOptions`), and two-step `InspectorCard` indirection. |
| **Shared Contracts & Routing (`packages/shared`)** | `coordinator-decision.ts` (2,468), `goal-verification.ts` (1,429), `interactions.ts` (1,230), `public-projects.ts` (1,068), `coordinator-planning.ts` (1,030), `teams-projects.ts` (735), `project-library-files.ts` (688), `pro-work-and-surfaces.ts` (579), `project-chats.ts` (521), `project-connectors.ts` (334) | **10,082** | 5,000+ LOC of prompt classification, task-intent regexes, plan coalescing, and preamble-stripping band-aids. |
| **Server Coordinator, Orchestration & Stores** | `ProjectCoordinator.ts` (2,544), `ProjectsControlPlane.ts` (2,108), `TeamProjectStore.ts` (2,022), `ProjectLifecycle.ts` (1,712), `AutonomousOrchestrator.ts` (1,685), `ProjectWorkspaceStore.ts` (1,648), `ScopedConnectorService.ts` (1,477), `GoalVerifier.ts` (1,118), `catalog-projects.ts` (952), `ProWorkAndSurfaceService.ts` (861), `ScopedConnectorStore.ts` (684), `PublicProjectService.ts` (669), `ScopedConnectorsControlPlane.ts` (525) | **18,005** | `ProjectCoordinator` alone wires 10 services and 10 branching modes. `ProjectsControlPlane.ts` + `catalog-projects.ts` duplicate tool definitions (31 tools). |
| **Server HTTP Routes** | `projectAutomationRoutes.ts` (1,033), `projectsRoutes.ts` (956), `scopedConnectorsRoutes.ts` (646), `proWorkAndSurfaceRoutes.ts` (206), `publicProjectRoutes.ts` (148) | **2,989** | **39 `/api/projects*` endpoints** (+ 17 connector/webhook endpoints = 56 routes). |
| **Confect / Convex Backend** | `projectWorkspace.impl.ts` (3,566), `projects.impl.ts` (963), `projectWorkspace.spec.ts` (821), `projectPrimitives.impl.ts` (670), `projects.spec.ts` (302), `projectPrimitives.spec.ts` (264), 13+ table specs & Convex re-exports (584) | **7,170** | **71 exported Convex functions** (`projectWorkspace`: 43, `projects`: 14, `projectPrimitives`: 14). `projects` table has **55 columns**; `conversations` has **47 columns** (~18 project-triage-only). |
| **Desktop SQLite & Legacy Coax/Nostr** | `apps/desktop/src/main/localProjectsStore.ts` (643), `apps/cli/project*.coax` (5,099), `runtime/project/*.coax` + `runtime/cloud/project*.coax` (5,024) | **10,766** | Desktop maintains a separate SQLite mirror of projects/library/workItems/routines; Coax maintains a separate Nostr-based public/private project engine. |
| **TOTAL (Production)** | | **64,486** | **+ 17,246 LOC across 22 project test/eval files = 81,732 LOC total.** |

### 3.2 Six Structural Root Causes

1. **Pre-LLM Coordinator Hijacking instead of Agent Tool Use:**
   `ProjectCoordinator.handleMessage` intercepts every message with `decideCoordinatorAction` (an 8-way classifier + regex suite) and executes side effects (`route_followup`, `spawn_threads`, `scope_first`, `update_memory`, `create_routine`, `merge_prs`, `update_preferences`) *instead of* letting Agent Q answer the user and invoke tools when needed. When the classifier guesses wrong (which is inevitable on nuanced real-world prompts), the user's message vanishes into the wrong thread or triggers unwanted modal plans/branches.
2. **Two Incompatible Sub-Chat Models:**
   OpenAgents already has `conversations.parentSessionId` and Agent Q `subagent` primitives (`packages/agent/src/engine/subagentQueries.ts`, `packages/shared/src/wire.ts` `"subagent"` items, ACP v2 `subagent_update`). Projects ignored all of that and built a completely separate `threadRole: "project_coordinator" | "project_thread"` + `parentCoordinatorId` + `triageState` + `ProjectThreadDetail` + `ProjectTriageCard` stack.
3. **Three Parallel Project UIs:**
   - Standard `ProjectWorkspacePage.ts` (`overviewOpen` + `Tabs` + `Asks/Scope/Canvas` + `ProjectThreadDetail`)
   - `advancedProjectView === true` branch inside `ProjectWorkspacePage.ts` (separate search, active/artifacts/resolved groups, Context tab, `ProjectThreadDetail`)
   - `appProjectWorkspacePane.ts` + `appProjectsPane.ts` (mounted in `mainShellView.ts` with its own 3-tab Coordinator/Threads/Settings shell and read-only `ProjectTriage`).
4. **Four Overlapping Context/File/Connector Mechanisms:**
   - Project `instructions` vs `memoryDoc` (`MEMORY.md`) vs `memoryFacts` ledger
   - `projectLibraryItems` + `projectLibraryRevisions` (`artv_`) + `libraryBridgeAction` vs `teamDocs` (living collaborative docs)
   - Legacy `projectConnectors` (`toggleConnector`) vs modern `ScopedConnectorService` (`connectorMounts` / `connectorSyncedFiles` / `projectConnectorOverrides`)
   - `projectRoutines` (dedicated Convex workpool + lease reaper + cron dispatcher inside `projectWorkspace.impl.ts`) vs workspace-level RRULE schedules (`#14472`).
5. **Coding-Factory Assumptions Baked Into Every Project:**
   Every project thread unconditionally gets `branchName` (`oa/<slug>`), `executionTarget`, `desktopHostId`, `prs`, `Create PR`, `CI monitoring`, `autoFixCi`, `autoMerge`, `allowedPathGlobs`, `forbiddenPathGlobs`, `maxFixIterationsPerPr`, `availableEngineerDays`, and `riskBufferPct`. Even worse, `ProjectSettingsModal.ts` exposes separate Provider Account / Model / Effort / Harness selectors for *both* Coordinator and Threads, even though Agent Q is now the canonical model (`776b53f68d`).
6. **Prompt-Concatenation Transport Instead of Structured Context:**
   Because `ProjectCoordinator` injects `[Message received from coordinator]`, `[Answer from project overview]`, `[Plan first before modifying files]`, and historically `[OpenAgents Project Coordinator — ...]` into the raw `task` / `steer` text, the UI and cross-chat readers must maintain fragile regex strippers (`stripInternalCoordinatorPreamble`) that inevitably miss prefixes and leak internal plumbing to the user.

---

## 4. Target Architecture: Dramatic Simplification

### 4.1 The Five Product Principles

1. **A Project is just a scoped folder for chats + shared context.**
   Shared context = `instructions` (one editable markdown doc) + attached `connectors` (Google Drive, GitHub, etc.) + optional linked `repo(s)`. Nothing else is mandatory.
2. **Always run the real agent in the chat the user typed in.**
   Zero pre-routing, zero silent message teleportation, zero hardcoded fake coordinator replies. When you send a message in a project chat, Agent Q reads the project's shared context in its system/pinned prompt and responds directly in that chat.
3. **Sub-chats are explicit agent tool calls, 1-click to open in the main pane.**
   When Agent Q decides to spin up parallel or long-running work (or when the user asks it to), it calls a standard tool (`subchat.create` / `subchat.send` / `subchat.read`) backed by `conversations.parentSessionId`.
   - In the parent chat transcript, the tool call renders as a **clean clickable Sub-Chat Card** (title, live status dot, 1-line live preview/result).
   - **1 click** navigates the main viewport directly to that sub-chat (standard `SessionPage`) with a `< Project Name` back breadcrumb.
   - In the left sidebar, projects appear as collapsible folders containing their main chat and nested sub-chats (never dumped flat into the top-level chat list).
   - No `ProjectThreadDetail` right-pane mini-chat. No `ProjectTriageCard` dropdown `InspectorCard`. No `SplineGraph`. No `Overview` drawer.
4. **Hard architectural invariant: never mutate user message text.**
   `user_message` and `steer` events store **only** what the human (or parent agent, clearly badged by structured `author`/`origin` metadata — never `[Bracket text]`) wrote. Project instructions, attached connector inventory, and parent/child context go strictly in `extraPinnedContext` / system context.
5. **Progressive disclosure for code projects.**
   Git branch labels, diffs, PR links, and desktop/cloud execution selectors appear **only** when a project (or chat) has a linked repository. Non-coding projects (email, Drive, research, writing, ops) show zero git/PR chrome.

### 4.2 Simplified UX Wireframe

```text
┌─────────────────────────┬───────────────────────────────────────────────────┐
│ Graphene Grotto ▾       │  SPLICEBOTS                          [Context] [⋯]│
│ + New chat              ├───────────────────────────────────────────────────┤
│                         │                                                   │
│ ▾ Projects              │  You                                              │
│   ▾ SPLICEBOTS          │  find the tech requests part of the splicebot     │
│     • Main chat (active)│  world doc somewhere in gdrive, confirm you have  │
│       ↳ Worlds & Game…  │  it                                               │
│       ↳ Kiki's email    │                                                   │
│   ▸ OpenAgents          │  Agent Q                                          │
│                         │  ✓ Searched Google Drive (Splicebots World Doc)   │
│ Docs                    │  Found it — here is the Tech Requests section…    │
│                         │                                                   │
│ Recent                  │  ┌─────────────────────────────────────────────┐  │
│   General Chat          │  │ ● Splicebots Worlds Architecture            │  │
│                         │  │   Working · Drafting world-builder spec   → │  │
│                         │  └─────────────────────────────────────────────┘  │
│                         │                                                   │
│ Settings · Credits      │  ┌─────────────────────────────────────────────┐  │
│ Profile                 │  │ Ask anything…                           [↑] │  │
└─────────────────────────┴──┴─────────────────────────────────────────────┴──┘
```

- Clicking **any sub-chat card** in the transcript or **any nested sub-chat** in the sidebar opens that sub-chat immediately in the **exact same main `SessionPage` viewport** (`< SPLICEBOTS / Splicebots Worlds Architecture`).
- Clicking **[Context]** opens one lightweight modal/sheet with 3 sections only:
  1. **Instructions** (single markdown editor — replaces separate `goal`, `description`, `instructions`, `memoryDoc`)
  2. **Files & Connectors** (Google Drive mounts / scoped connectors / linked team docs)
  3. **Settings** (Name, optional Repo link, Visibility, Archive / Delete).

### 4.3 Simplified Data Model

#### `projects` table: 55 columns → 12 columns

| Keep (12 fields) | Delete / Move Out (43 fields) |
| --- | --- |
| `accountId`, `projectId`, `teamId?`, `name`, `icon?`, `instructions`, `mainConversationId`, `repos?`, `defaultEnvironmentId?`, `visibility?`, `archived?`, `createdMs`, `updatedMs` | `coordinatorProviderAccountId`, `coordinatorModel`, `coordinatorEffort`, `coordinatorHarness`, `threadProviderAccountId`, `threadModel`, `threadEffort`, `threadHarness`, `defaultModel`, `defaultExecutionTarget`, `maxConcurrentThreads`, `planBeforeStart`, `autoContinueOnLimitReset`, `paused`, `pinned`, `goal`, `description`, `memoryDoc`, `memoryUpdatedMs`, `defaultTools`, `allowedPathGlobs`, `forbiddenPathGlobs`, `maxFixIterationsPerPr`, `maxThreadWallClockMs`, `maxThreadCostUsd`, `dailyBudgetUsd`, `targetLaunchMs`, `availableEngineerDays`, `riskBufferPct`, `publicSummary`, `license`, `trackedPaths`, `issueQuery`, `dependencies`, `publicMilestones`, `parentProjectId`, `slug`, `githubRepo` (redundant with `repos`), `defaultVaultIds`, `defaultMemoryStoreIds`, `revision`, `createdByAccountId` |

*(Note: Public projects, if retained, should live in their own lightweight `publicProjectListings` table rather than bloating every private project row with 10 public-only fields.)*

#### `conversations` table: drop ~18 project-triage columns

- **Keep:** `projectId?`, `parentSessionId?` (unified parent→child sub-chat link!), `title`, `pinned`, `archived`, `teamId?`, `isShared?`, `activeTurnId?`, `unread?`, `lastReadAtMs?`, `createdMs`, `updatedMs`.
- **Delete:** `threadRole`, `parentCoordinatorId`, `triageState`, `triageSummary`, `blockedQuestion`, `progressDone`, `progressTotal`, `threadModel`, `threadEffort`, `openInteractionCount`, `activeInteractionIds`, `snoozedUntilMs`, `settledAtMs`, `autoSettleOptOut` (or keep snooze/settle strictly generic if used by global inbox).

#### Convex tables: 13+ project tables → 2 (+ shared platform tables)

| Keep / Reuse | Deprecate & Delete |
| --- | --- |
| `projects` (slimmed to 12 fields) | `projectActivity` (unneeded audit bloat) |
| `conversations` (shared with normal chat; linked via `projectId` + `parentSessionId`) | `projectConnectors` (replaced by `connectorMounts`) |
| `connectorMounts` + `connectorSyncedFiles` + `projectConnectorOverrides` (shared scoped OAuth/Drive) | `projectLibraryItems` + `projectLibraryRevisions` (use `teamDocs` + uploaded file attachments) |
| `teamDocs` (shared living docs) | `projectRoutines` + `routineRuns` (superseded by workspace RRULE schedules `#14472`) |
| `memoryFacts` (shared account/project memory ledger) | `workItems`, `interactions`, `projectWorkflows` (move out of core Projects) |
| | `projectPullRequests` (move to optional repo/GitHub integration, never loaded for non-repo projects) |

### 4.4 Simplified API, Convex & MCP Surface

| Surface | Today | Simplified Target | Reduction |
| --- | ---: | ---: | ---: |
| **HTTP routes (`/api/projects*`)** | **39 routes** across 5 files | **6 routes**: `GET/POST /api/projects`, `GET/PATCH/DELETE /api/projects/:id`, `GET /api/projects/:id/chats` *(chats themselves use standard `/api/sessions/*`)* | **-85%** |
| **Convex exported functions** | **71 exports** across 3 files (4,995 LOC) | **~8–10 exports** in 1 `projects.impl.ts` (~350 LOC) | **-86%** |
| **MCP / Agent tools** | **31** in `ProjectsControlPlane` + **12** in `ScopedConnectors` | **6 core tools**: `project.get_context`, `project.update_instructions`, `subchat.create`, `subchat.send`, `subchat.read`, `subchat.list` *(plus existing Drive/Connector tools)* | **-86%** |
| **Client Project UI** | **15,474 LOC** across 3 parallel UIs | **~800–1,200 LOC**: thin Project header/context wrapper over standard `SessionPage`, inline Sub-Chat Card in `MessageRow`, nested sidebar folder, slim `ProjectSettingsModal` | **-93%** |
| **Server Project Logic** | **18,005 LOC** (+ 10,082 shared) | **~1,500–2,000 LOC**: `ProjectStore` + `SubchatService` + `ScopedConnectorService` | **-93%** |
| **Total Production LOC** | **64,486 LOC** | **~5,000–7,000 LOC** *(incl. Scoped Connectors)* | **~90% reduction** |

---

## 5. File-by-File Disposition: Keep vs Decouple vs Delete

### 5.1 Delete Outright (~30,000+ LOC)

- **Coordinator hijacking & pre-routing (6,042 LOC):**
  - `apps/web/src/server/ProjectCoordinator.ts` (2,544 LOC)
  - `packages/shared/src/coordinator-decision.ts` (2,468 LOC)
  - `packages/shared/src/coordinator-planning.ts` (1,030 LOC)
- **Duplicate chat views, Overview PM panels & triage UI (6,900+ LOC):**
  - `apps/web/src/client/pages/ProjectWorkspacePage.ts` (3,206 LOC — replace with ~200-LOC wrapper around `SessionPage`)
  - `apps/web/src/client/pages/projectWorkspaceParts.ts` (373 LOC) & `projectWorkspaceSchemas.ts` (563 LOC)
  - `apps/web/src/client/pages/appProjectWorkspacePane.ts` (316 LOC), `appProjectsPane.ts` (406 LOC), `appProjectData.ts` (162 LOC)
  - `apps/web/src/client/components/ProjectThreadDetail.ts` (884 LOC)
  - `packages/ui/src/workbench/ProjectTriageCard.ts` (644 LOC) + stories
  - `apps/web/src/client/components/ProjectInteractionsHost.ts` (171 LOC) + `packages/ui/src/workbench/ProjectInteractionsPanel.ts` (685 LOC)
  - `apps/web/src/client/components/ProjectWorkGraphHost.ts` (125 LOC) + `packages/ui/src/workbench/ProjectWorkGraphPanel.ts` (389 LOC)
  - `apps/web/src/client/components/ProjectSurfaceCanvasHost.ts` (172 LOC) + `packages/ui/src/workbench/ProjectSurfaceCanvasPanel.ts` (325 LOC)
  - `packages/ui/src/workbench/ProjectArtifactViewer.ts` (383 LOC)
  - `packages/ui/src/workbench/ProjectConnectorsPanel.ts` (858 LOC — legacy connector UI)
- **Redundant PM / Primitives / Workspace backend (~11,500 LOC):**
  - `apps/web/src/server/ProWorkAndSurfaceService.ts` (861 LOC) + `routes/proWorkAndSurfaceRoutes.ts` (206 LOC) + `packages/shared/src/pro-work-and-surfaces.ts` (579 LOC)
  - `apps/web/confect/projectPrimitives.impl.ts` + `.spec.ts` + `convex/projectPrimitives.ts` (950 LOC)
  - `apps/web/confect/projectWorkspace.impl.ts` + `.spec.ts` + `convex/projectWorkspace.ts` (4,432 LOC)
  - `apps/web/src/server/ProjectWorkspaceStore.ts` (1,648 LOC)
  - `apps/web/src/mcp/ProjectsControlPlane.ts` (2,108 LOC) + `apps/web/src/standalone/openagents-mcp/catalog-projects.ts` (952 LOC) — replace with 6 clean tools in ~300 LOC.
- **Legacy Coax/Nostr project engine (10,123 LOC — confirm archival/migration before deleting):**
  - `apps/cli/project*.coax` (5,099 LOC)
  - `runtime/project/*.coax` & `runtime/cloud/project*.coax` (5,024 LOC)

### 5.2 Decouple Out of Core Projects (Keep Only as Optional Capabilities)

- **Git / PR / Autonomous CI (`apps/web/src/server/AutonomousOrchestrator.ts`, `GoalVerifier.ts`, `ProjectLifecycle.ts`, `routes/projectAutomationRoutes.ts`, `packages/shared/src/goal-verification.ts`):**
  Keep goal verification & PR automation strictly opt-in for repo-linked sessions or `/goal` turns — do not couple them to the Project object or load them for non-coding projects.
- **Public Projects (`PublicProjectsPage.ts`, `PublicProjectService.ts`, `publicProjectRoutes.ts`, `packages/shared/src/public-projects.ts`):**
  Keep isolated behind its own read-only public showcase route/table; strip public-only fields off the core `projects` schema.
- **Routines (`projectRoutines`):**
  Migrate onto the new workspace-level RRULE schedules (`#14472`, `WorkspaceFunctionService`) so there is one scheduler, not two.

### 5.3 Keep & Consolidate Around

- **Standard Chat Pipeline:** `SessionPage`, `SessionHub`, `SessionStream`, `SessionEventStore`, `renderTranscript`, `OAComposer`.
- **Scoped Connectors & Google Drive:** `ScopedConnectorService.ts`, `ScopedConnectorStore.ts`, `ScopedConnectorsControlPlane.ts`, `ScopedConnectorsHost.ts` — these directly solve Chris's real workflow (Google Drive docs mounted cleanly into a project).
- **Slim Project CRUD:** `TeamProjectStore.ts` (trimmed from 2,022 LOC to ~350 LOC), `apps/web/confect/projects.impl.ts` (trimmed to ~300 LOC), `ProjectSettingsModal.ts` (trimmed from 1,246 LOC to ~150 LOC), and `apps/desktop/src/main/localProjectsStore.ts` (trimmed to match the 12-field Project schema only).
- **Historical sanitizer:** Keep a 15-line `stripLegacyBracketPrefixes` helper in `packages/shared/src/project-chats.ts` strictly for rendering pre-migration historical messages cleanly.

---

## 6. Phased Cutover Plan

### Phase 0 — Stop the Bleeding (< 1 Day, Zero Schema Migration)

Ship immediately to fix every failure Chris just hit:

1. **Disable Coordinator hijacking by default:** In `ProjectCoordinator.handleMessage`, bypass `decideCoordinatorAction` (`route_followup`, `spawn_threads`, `scope_first`, `create_routine`, `update_memory`, `merge_prs`, `update_preferences`) and route all project messages directly to `dispatchCoordinatorTurn` so Agent Q always answers the user in the active chat.
2. **Stop mutating user text & strip legacy brackets:**
   - Never prepend `[Message received from coordinator]`, `[Answer from project overview]`, or `[Plan first before modifying files]` to `task` / `steer`. Pass routing/mode hints via `extraPinnedContext`.
   - Extend `stripInternalCoordinatorPreamble` (`packages/shared/src/project-chats.ts:81-96`) to strip all 4 legacy bracketed prefixes on read so existing transcripts immediately look clean.
3. **1-click thread navigation:**
   - Clicking any thread pill or sidebar thread opens that conversation directly in the main viewport (`RequestedOpenSession`) instead of opening the right `Overview` drawer + `ProjectThreadDetail`.
   - Remove the 4-pill composer strip (`ProjectWorkspacePage.ts:2003-2040`) and hide `Overview` entirely unless explicitly toggled via `extendedWorkspaceUi`.

### Phase 1 — Unified Chat + Clickable Sub-Chats + Sidebar Hierarchy (2–3 Days)

1. **Mount standard `SessionPage` for `/projects/:id`:** Replace the 3,206-LOC `ProjectWorkspacePage.ts` with a ~200-LOC wrapper that loads the project header + `instructions`/connectors into `SessionPage` for `project.mainConversationId`.
2. **Add inline clickable Sub-Chat Cards:** Expose `subchat.create`, `subchat.send`, `subchat.read`, `subchat.list` backed by `conversations.parentSessionId`. Render tool results in `MessageRow.ts` as a 1-click card (title + live status dot + summary) that navigates straight to `/c/:subchatId` with a `< Project Name` breadcrumb.
3. **Nest project chats in `Sidebar.ts`:** Render each Project as a collapsible group containing its main chat and indented child sub-chats (removing them from the flat top-level list).
4. **Delete duplicate UIs:** Remove `ProjectThreadDetail.ts`, `ProjectTriageCard.ts`, `advancedProjectView`, `appProjectWorkspacePane.ts`, `ProjectInteractionsHost/Panel`, `ProjectWorkGraphHost/Panel`, `ProjectSurfaceCanvasHost/Panel`, and slim `ProjectSettingsModal.ts` to Name + Instructions + Connectors + Optional Repo + Archive/Delete.

### Phase 2 — Delete Parallel Backend & Consolidate Primitives (3–5 Days)

1. Delete `ProjectCoordinator.ts`, `coordinator-decision.ts`, `coordinator-planning.ts`, `ProWorkAndSurfaceService.ts`, `proWorkAndSurfaceRoutes.ts`, `projectPrimitives.*`, and legacy `projectConnectors`.
2. Collapse `projectWorkspace.impl.ts` (3,566 LOC) + `ProjectWorkspaceStore.ts` (1,648 LOC) + `ProjectsControlPlane.ts` (2,108 LOC) into slim `projects.impl.ts` + `SubchatService.ts`.
3. Migrate `projectRoutines` onto workspace RRULE schedules (`#14472`) and decouple PR/merge-queue automation behind repo-attached projects only.
4. Shrink `projects` table from 55 columns to ~12 and drop unused project-triage columns from `conversations`.

### Phase 3 — Desktop & Legacy Coax Cleanup (1–2 Days)

1. Align `apps/desktop/src/main/localProjectsStore.ts` to the 12-field Project schema (drop local `workItems`, `libraryItems`, and `routines` tables in favor of shared SQLite chats/schedules).
2. Archive or remove legacy Nostr/Coax project modules (`apps/cli/project*.coax`, `runtime/project/*.coax`, `runtime/cloud/project*.coax`) once public-project routing is verified independent of them.

---

## 7. Acceptance Criteria for "Done"

When the simplification is complete, all of the following must hold end-to-end on real `openagents.com` + Desktop builds:

- [ ] Sending any message in a project chat always runs Agent Q in **that** chat and streams a real response — never hijacked into another thread, never returning a hardcoded `↳ Sent to thread ...` stub.
- [ ] Agent Q can spawn 1..N sub-chats via tool calls; each appears inline in the parent transcript as a **1-click clickable card** AND nested under the project in the sidebar.
- [ ] Clicking a sub-chat opens it in **1 click** in the full main chat viewport (no dropdown `InspectorCard`, no right-pane mini-chat) with a 1-click `< Project` breadcrumb back.
- [ ] Zero `[Message received from coordinator]`, `[Answer from project overview]`, `[Plan first before modifying files]`, or `[OpenAgents Project Coordinator...]` text ever appears in any user chat bubble.
- [ ] Non-repo projects show zero git branch names (`oa/...`), zero `Create PR` / `CI monitoring` buttons, and zero `Asks & Decisions` / `Scope` / `Decision Canvas` panels.
- [ ] Project Settings fits on one clean screen (Name, Instructions, Connectors, Optional Repo, Archive/Delete).
- [ ] Projects production code drops from **64,486 LOC** to **< 7,500 LOC** with `pnpm check:packages && pnpm test:packages && pnpm --dir apps/web verify` green.

---

## 8. Shipped Direction Addendum (2026-12-07, `#14474`)

Following product review, we pivoted the UI away from nested folders and shipped the **Darklit Two-Pane Project Workspace**:

- **Left Pane (Project Chat):** Persistent conversational chat (`renderTranscript` + `OAComposer`) that **always** dispatches directly to Agent Q with project instructions/context in `extraPinnedContext`. Removed all pre-routing classifier hijacking (`route_followup`, `spawn_threads`, `scope_first`, `create_routine`, `update_memory`, `merge_prs`, `update_preferences`), zero `[Message received from coordinator]` / `[Answer from project overview]` / `[Plan first before modifying files]` prefixes, zero 4-pill composer strip, and clickable subagent activity cards (`openableSubagents: true`).
- **Right Pane (3-Tab Darklit Panel — open on desktop by default):**
  - Single 44px top bar: **`Threads [N]` | `Context` | `Scheduled`** + `+` (new thread), `🔍` (search), `⤢` (expand/split), `◫` (collapse).
  - **`Threads` tab (`ProjectThreadsPanel`):** Status-grouped collapsible list (`Waiting on you · N`, `Working · N`, `Idle · N`) with 1-click direct thread opening, 2-line clean status/question preview, compact relative age (`58m`, `5h`, `1d`), unread dot, optional L-elbow artifact preview card, and `Show more` cap at 5 per group. Zero nested folders, zero dropdown `InspectorCard`s, zero `Asks & Decisions` / `Scope` / `Decision Canvas` / `SplineGraph`.
  - **`Context` tab:** Inline editable Instructions & Memory (`Save` in-place), Scoped Connectors (`ScopedConnectorsHost`), Linked Repos (only when present), and Project Files/Artifacts.
  - **`Scheduled` tab:** Project scheduled routines with enable toggle, Run now, Delete, and `+ New` inline form.
- **Opened Thread (`ProjectThreadDetail`) & Single-Screen `ProjectSettingsModal`:** 1-click `< Threads / Title` view hiding git branch / `Create PR` / CI chrome on non-repo projects; single-screen Project Settings modal (Name, Visibility, Paused, Instructions, Optional Repos, Archive/Delete).
- **LOC reduction in this cut:** `ProjectCoordinator.ts` (2,544 → ~695 LOC), `ProjectWorkspacePage.ts` (3,206 → ~900 LOC), `ProjectSettingsModal.ts` (1,246 → ~367 LOC), `ProjectThreadDetail.ts` (884 → ~435 LOC), `projectWorkspaceSchemas.ts` (563 → ~278 LOC), plus deleted `projectWorkspaceParts.ts`, `ProjectInteractionsHost.ts`, `ProjectSurfaceCanvasHost.ts`, and `ProjectWorkGraphHost.ts`.
