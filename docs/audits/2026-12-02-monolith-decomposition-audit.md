# Monolith Decomposition & Modular Architecture Audit

**Date:** 2026-12-02  
**Baseline Commit:** `cfae7d799a` (`origin/main`)  
**Scope:** `apps/web/`, `apps/desktop/`, `packages/agent/`, `packages/ui/`, `packages/shared/`

---

## 1. Executive Summary

Rapid feature delivery across OpenAgents Desktop, Web, Mobile, and the `@openagentsinc/agent` runtime has concentrated core product logic into a small number of multi-thousand-line "god files." Most notably, `apps/web/src/client/BareApp.ts` has grown past **17,094 lines**, while `desktop-host-bridge.mjs` is committed **twice** at **14,073 lines per copy** (`28,146` lines total).

This concentration now imposes three concrete engineering costs:

1. **Multi-agent rebase collisions:** Every UI or provider feature touches the same four choke-point files (`BareApp.ts`, `desktop.ts`, `OpenAgentsEngine.ts`, `ipc.ts`). Adding two BYOK providers back-to-back (`0958a8882d` for SubQ Savant and `fb99c25131` for Fireworks DeepSeek Ultra-fast) required ~1,700–1,970 lines across 9–11 files each and collided in 6 of the same files.
2. **Context-window and typechecker tax:** Reading, diffing, or typechecking a 207-variant flat `UiSchema.TaggedEnum` (`BareMsg`) and a 3,972-line `update` block forces both TypeScript and coding agents to load unrelated subsystems (Voice, Local Models, OAuth/Magic Login, Convex Sync, Subagents, Background Jobs, Teams/Projects, BYOK cards) for every single edit.
3. **Copy-paste drift:** Hand-maintained duplicate `.mjs` daemons (`scripts/desktop-host-bridge.mjs` + `public/desktop-host-bridge.mjs`) and bespoke per-provider boilerplate (`subqProviderPlugin.ts`, `fireworksProviderPlugin.ts`, `psionicProviderPlugin.ts`) duplicate hundreds of lines of retry, SSE telemetry, secret storage, and UI card logic.

**Core recommendation:** We do **not** need a framework rewrite. `@effect/ui` (`Html.component` with isolated `model`, `message`, and typed `emits`/`onEmit` callbacks) and `apps/web/scripts/check-architecture.mjs` already provide the exact primitives needed. We should:

1. **Enforce a hard line-count ratchet immediately** in `check-architecture.mjs` (1,500-line ceiling on new `.ts`/`.mjs` files; ratcheted high-water marks that can only decrease on existing legacy monoliths).
2. **Extract a declarative `ByokProviderDescriptor` registry** across `@openagentsinc/shared`, `@openagentsinc/agent`, `apps/desktop`, and `apps/web` so adding a new OpenAI-compatible provider takes ~45 lines in one catalog file and **zero** edits to `BareApp.ts`, `desktop.ts`, or `OpenAgentsEngine.ts`.
3. **Decompose `BareApp.ts` (17,094 → <1,100 lines)** into stateful `@effect/ui` child components (`Html.component` + `onEmit`, matching `DesktopIdeWorkbench`) for self-contained UI surfaces and pure domain reducers under `apps/web/src/client/bare/` for streaming worker state.
4. **Split `desktop.ts` (4,439 → <700 lines), `OpenAgentsEngine.ts` (5,556 → <1,200 lines), and `oaHarnessCore.ts` (4,921 → barrel + 12 modules)** along their existing internal section boundaries while preserving 100% of public exports.
5. **Eliminate 17,070 lines of duplicate committed `.mjs`** by authoring `desktop-host-bridge` and `openagents-mcp` in modular TypeScript and bundling once into `apps/web/public/`.

---

## 2. Empirical Monolith Inventory (`origin/main` @ `cfae7d799a`)

Top source and test files exceeding 3,500 lines across `apps/` and `packages/`:

| Rank | File | Lines | Primary Bloat Driver | Target Post-Split |
| ---: | :--- | ---: | :--- | ---: |
| 1 | `apps/web/src/client/BareApp.ts` | **17,094** | 8 layers in 1 file: 95-field `BareModel`, 207-tag `BareMsg`, 74 commands, 3,972-line `update`, 1,591-line `view`, 3,519 lines of `render*` panes | `< 1,100` lines + `client/bare/*` |
| 2a | `apps/web/scripts/desktop-host-bridge.mjs` | **14,073** | Hand-authored single-file Node daemon with 10 capability subsystems | 3-line CLI shim importing built bundle |
| 2b | `apps/web/public/desktop-host-bridge.mjs` | **14,073** | Byte-for-byte duplicate of `scripts/desktop-host-bridge.mjs` committed to git | Generated bundle from `packages/desktop-bridge/` |
| 3 | `apps/web/src/sandbox/bridge-server.ts` | **7,433** | HTTP/WS sandbox router, exec streaming, file sync, git, preview, provider proxy in one file | `< 900` lines + `sandbox/handlers/*` |
| 4 | `apps/web/src/client/App.ts` | **7,339** | Legacy multi-route web shell mixing 15+ queries, `AppMessage`, `update`, and inline chat view | `< 1,500` lines + `client/app/*` |
| 5 | `apps/web/src/server/apiRoutes.ts` | **7,040** | Unmigrated HTTP endpoints living outside `src/server/routes/*Routes.ts` | `< 400` lines (`Layer.mergeAll` composer) |
| 6 | `apps/web/src/tests/BareApp.test.ts` | **5,943** | All `BareApp` feature suites in one file | Split per `client/bare/*` feature |
| 7 | `apps/web/src/server/SessionHub.ts` | **5,895** | Turn lifecycle, provider switching, PR checkout, runtime handoff, recovery in one service | `< 1,200` lines + `server/session/*` |
| 8 | `packages/agent/src/OpenAgentsEngine.ts` | **5,556** | Types, transcript parsers, OpenCode layer builder, subagent/job trackers, prewarm, turn loop | `< 1,200` lines + `agent/src/engine/*` |
| 9 | `packages/ui/styles/components.css` | **5,079** | All `@openagentsinc/ui` component styles in one stylesheet | `@import` per component group |
| 10 | `apps/web/src/tests/OaWorkerHarness.test.ts` | **5,002** | Monolithic test file mirroring the 14 sections of `oaHarnessCore.ts` | Split per `agent/src/harness/*` module |
| 11 | `packages/agent/src/oaHarnessCore.ts` | **4,921** | 14 numbered, independent harness policies/guards concatenated in one file | Thin barrel + 12 `agent/src/harness/*` files |
| 12 | `packages/effect-3d/src/gpu.ts` | **4,586** | WebGPU device, pipelines, buffers, shaders, text/mesh passes in one module | Split into `device`, `pipeline`, `passes` |
| 13 | `apps/desktop/src/main/desktop.ts` | **4,439** | Psionic controller, BYOK probes, IPC router, window/protocol lifecycle, 580-line inline E2E smoke script | `< 700` lines + `main/{ipc,providers,smoke}/*` |

*(Note: `apps/web/scripts/openagents-mcp.mjs` and `apps/web/public/openagents-mcp.mjs` are also byte-identical duplicates at `2,998` lines × 2 = `5,996` lines.)*

---

## 3. Root-Cause Diagnosis: Why Files Hit 13k–17k Lines

### 3.1 `BareApp.ts` Outgrew Its "Bare" Origin Without Adopting Sub-Components
`BareApp.ts` began as a minimal single-pane chat view (`entry.bare.ts`) alongside `App.ts`. Under `#14260`, it became the primary product frontend across Electron Desktop, Web, and Mobile (`entry.mobile.ts`). However, unlike `DesktopIdeWorkbench` (mounted at `BareApp.ts:17064` via `Html.component` + `onEmit`), every subsequent feature was appended directly into `BareApp.ts`:

```text
apps/web/src/client/BareApp.ts (17,094 lines)
├── L1–L580        Mutable global live-sync & native bridge dispatchers (24 exports)
├── L581–L2859     Wire/domain schemas, BareWorkerEvent parser, model picker builder (2,279 lines)
├── L2860–L3261    BareMsg: 207 flat UiSchema.TaggedEnum variants (402 lines)
├── L3262–L5778    74 Command.make / Command.Service definitions (2,517 lines)
├── L5779–L5880    BareModel: 95 flat top-level fields in one Schema.Struct (102 lines)
├── L5881–L8005    Pure worker-event, subagent, job, wakeup & thread reducers (2,125 lines)
├── L8006–L11525   Standalone render* panes: Login, Credits, LocalOnly, Settings,
│                  LocalModelsCard, Subagents, BackgroundJobs, RightSplitPane (3,520 lines)
└── L11526–L17094  BareApp Html.component:
                   ├── init + subscriptions
                   ├── update: 3,972-line single message switch (L11530–L15502)
                   └── view:   1,591-line root shell + thread + composer + voice (L15503–L17094)
```

Because `BareModel` is flat (95 fields), transient form inputs like `fireworksApiKeyInput`, `subqBaseUrlInput`, `ergoEndpointInput`, `loginCode`, and `settingsTab` live at the same root level as active streaming messages. Every keystroke in a Settings input dispatches a root `BareMsg` through a 3,972-line `update` function.

### 3.2 "Shotgun Surgery" Across Layers (Case Study: Adding One BYOK Provider)
Commits `0958a8882d` (`SubQ Savant`) and `fb99c25131` (`Fireworks DeepSeek V4.1 Flash Ultra-fast`) illustrate why monolithic files keep growing even for small, well-scoped features. Adding a single OpenAI-compatible BYOK provider currently requires **1,700–1,970 lines across 9–11 files**:

1. `packages/agent/src/<provider>ProviderPlugin.ts` (~380 lines duplicating URL/key injection, request body normalization, Google `thoughtSignature` stripping, HTTP retry classification, and SSE tok/s telemetry wrapping).
2. `packages/agent/src/index.ts` (re-exporting provider symbols).
3. `packages/agent/src/oaHarnessCore.ts` (`resolveHarnessModelIdentity` branch).
4. `packages/agent/src/OpenAgentsEngine.ts` (8+ edit sites: options field, `parseModelRef`, `resolveActiveProviderAndContext`, `makeOpenAgentsOpenCodeLayer`, telemetry hook, `waitForProviderReady`, cloud-auth bypass in `sendPrompt` & `askSideQuestion`, `prewarmInferenceConnection`).
5. `packages/ui/src/ModelPicker.ts` (provider badge label, display cleaner, search tokens, sort rank).
6. `apps/desktop/src/shared/ipc.ts` (`<Provider>EndpointStatus` interface + `DesktopInitialState` field).
7. `apps/desktop/src/main/desktop.ts` (~450 lines: secret constants, `is<Provider>ModelSelection`, `shouldBypassCloudAuthForSubmit`, key resolver, `/models` probe, adding a **4th/5th positional argument** to `buildDesktopModelsList(...)`, and 3 new IPC cases `<provider>GetStatus` / `SetApiKey` / `ClearApiKey`).
8. `apps/web/src/client/BareApp.ts` (~650 lines: status schema, 5 `BareModel` fields, 6 `BareMsg` tags, 3 `Command.make` definitions, 150 lines of `update` cases, a 130-line Settings card, and a composer setup banner).

### 3.3 Unbundled Raw `.mjs` Daemons Committed Twice
`apps/web/public/desktop-host-bridge.mjs` must be downloadable as a single zero-dependency Node script (`curl -fsSL .../desktop-host-bridge.mjs | node`). Because there was no build step from modular TypeScript to that single-file artifact, all 10 capability domains (`chats_read`, `worktree_iso`, `workspace_read`, `workspace_write`, `git_handoff`, `pty_terminal`, `preview_tunnel`, `provider_turn`, `acp_runtimes`, Convex WS + HTTP long-poll transport) accumulated inside one 14,073-line `.mjs` file—and a second identical copy was committed at `apps/web/scripts/desktop-host-bridge.mjs`.

---

## 4. Target Architecture & Decomposition Design

```mermaid
flowchart TD
  subgraph Shared["@openagentsinc/shared"]
    PD["provider-descriptors.ts<br/>Declarative BYOK & Local Specs"]
    Schemas["bare-wire.ts<br/>WorkerEvent, Subagent, Job Schemas"]
  end

  subgraph Agent["@openagentsinc/agent"]
    OAC["providers/openAiCompatiblePlugin.ts<br/>Generic BYOK Effect Plugin Factory"]
    Eng["OpenAgentsEngine.ts (<1,200L)<br/>+ engine/{layer,transcript,subagents,jobs,prewarm}.ts"]
    Hrn["harness/{prompt,tccGuard,obsMask,loopBreaker,compaction,...}.ts"]
  end

  subgraph Desktop["apps/desktop/src/main"]
    Boot["desktop.ts (<700L)<br/>App Lifecycle & openagents:// Protocol"]
    ByokCtrl["providers/byokController.ts<br/>Generic Status/Secret/Probe IPC"]
    PsionicCtrl["psionic/localModelController.ts"]
    IpcRouter["ipc/{ide,providers,localModel,voice,window}Handlers.ts"]
    Smoke["smoke/desktopSmokeRunner.ts"]
  end

  subgraph Web["apps/web/src/client/bare"]
    Shell["BareApp.ts (<1,100L)<br/>Root Shell & Component Composition"]
    Reducers["state/{workerEvents,subagents,jobs,conversations}.ts"]
    ChildComps["components/ (Html.component + onEmit)<br/>LoginGate, SettingsModal, ByokProviderCards,<br/>LocalModelsCard, VoiceScreen, RightSplitPane,<br/>ComposerArea"]
  end

  PD --> OAC
  PD --> ByokCtrl
  PD --> ChildComps
  Schemas --> Reducers
  OAC --> Eng
  ByokCtrl --> Boot
  PsionicCtrl --> Boot
  IpcRouter --> Boot
  Smoke --> Boot
  Reducers --> Shell
  ChildComps --> Shell
```

---

### Pillar 1: Decomposing `BareApp.ts` (17,094 → <1,100 Lines)

`@effect/ui` supports two complementary decomposition mechanisms. Using the right mechanism for each slice avoids prop-drilling on one side and 200-tag flat enums on the other:

#### Pattern A: Stateful `Html.component` + `emits` / `onEmit` (For Self-Contained UI Surfaces)
`DesktopIdeWorkbench` (`BareApp.ts:17064`) already proves this pattern in production: a child `Html.component` owns its local form inputs, loading flags, `UiSchema.TaggedEnum` messages, and `Command`s, and notifies `BareApp` only when a domain-level outcome occurs (`onEmit`).

Surfaces to extract as standalone `Html.component` modules under `apps/web/src/client/bare/components/`:

| New Component Module | Extracted From (`BareApp.ts`) | Est. Lines | Fields Removed from Root `BareModel` | `onEmit` Events to `BareApp` |
| :--- | :--- | ---: | :--- | :--- |
| `BareLoginGate.ts` | `L4104–L4190`, `L8313–L8504`, login `update` cases | ~550 | `loginScreen`, `loginEmail`, `loginSentEmail`, `loginCode`, `loginPendingAction`, `loginError`, `loginInfo` | `Authenticated`, `ChoseLocalOnly` |
| `BareClaimCreditsGate.ts` | `L3729–L3766`, `L8101–L8312`, claim `update` cases | ~320 | `claimingCredits`, `claimCreditsError` | `CreditsClaimed`, `SignedOut` |
| `LocalModelsManagerCard.ts` | `L3647–L3728`, `L8505–L9844`, local-model `update` cases | ~950 | `hfTokenInput`, `hfTokenSaving`, `localModelBusyAction`, `localModelActionError` | `LocalSnapshotUpdated`, `SelectedLocalVariant` |
| `ByokProvidersSettingsSection.ts` | `L3370–L3646`, `L9950–L10390`, Ergo/SubQ/Fireworks `update` cases | ~450 | All 15 `ergo*`, `subq*`, `fireworks*` input/saving/probing/error fields (replaced by descriptor map) | `ProviderStatusUpdated`, `ModelsListUpdated` |
| `BareSettingsPane.ts` | `L9845–L10403` + composes `LocalModelsManagerCard` & `ByokProvidersSettingsSection` | ~500 | `settingsSection`, transient settings UI flags | `Closed`, `ThemeChanged`, `SignedOut` |
| `BareVoiceScreen.ts` | Voice commands, `voice*` state & voice screen view | ~650 | `voiceStatus`, `voiceTranscript`, `voiceTtfaMs`, `voiceError`, `voiceConfig` | `Closed`, `InsertedTranscript` |
| `BareRightSplitPane.ts` | `L10442–L11525` (Subagent transcript + Background job output panes) | ~750 | `subagentReplyDraft`, `subagentSending`, `jobStopping` | `ClosedPane`, `SelectedSubagent`, `SelectedJob` |

#### Pattern B: Scoped Sub-Models & Pure Reducers (For Streaming Shared State)
State mutated continuously by streaming `BareWorkerEvent`s and live Convex sync (`messages`, `backgroundThreads`, `subagents`, `backgroundJobs`, `conversations`, `teamsProjects`) must stay synchronously accessible during event projection. Extract these as typed sub-structs and pure reducer modules under `apps/web/src/client/bare/`:

```text
apps/web/src/client/bare/
├── bridge/
│   ├── nativeBridge.ts          # Electron / WKWebView / Web RPC transport & window globals (L1460–L1608)
│   └── liveSyncBus.ts           # BareConvexSync dispatch registration (L350–L555)
├── model/
│   ├── schemas.ts               # BareMessage, BareSubagent*, BareBackgroundJob*, BareWorkerEvent (L581–L2525)
│   ├── modelPickerOptions.ts    # buildBareModelPickerOptions + provider catalog (L2526–L2859)
│   ├── BareModel.ts             # Composed root state (<35 grouped fields instead of 95 flat fields)
│   └── BareMsg.ts               # Root message union (~45 tags + delegated slice envelopes)
├── commands/
│   ├── turnCommands.ts          # Submit, abort, side-question, attachment upload
│   ├── threadSyncCommands.ts    # HydrateBareConvex, conversation load/delete/rename
│   └── workspaceCommands.ts     # Teams, projects, coordinator, GitHub connect, cwd picker
├── reducers/
│   ├── workerEventReducer.ts    # applyWorkerEvent, applyBackgroundWorkerEvent, wakeups (L6513–L8005)
│   ├── subagentsReducer.ts      # upsertBareSubagent*, applyDeltaToSubagent (L6232–L6512)
│   ├── backgroundJobsReducer.ts # sort/upsert/merge background jobs (L6118–L6231)
│   └── conversationsReducer.ts  # Chronological merge, title/meta formatting (L5905–L5998)
├── views/
│   ├── BareSidebar.ts           # Thread list, team/project switcher, account footer
│   ├── BareThreadView.ts        # Message stream, activity log items, metrics footer, scroll tracking
│   └── BareComposerZone.ts      # OAComposer wrapper, BYOK setup banner, subagent/job live strips
└── components/                  # Stateful Html.component modules from Pattern A above
```

`apps/web/src/client/BareApp.ts` remains the public entry module (re-exporting existing test/entry helpers so `entry.bare.ts`, `entry.mobile.ts`, and `BareApp.test.ts` do not break) and shrinks from **17,094 lines to ~950 lines**.

---

### Pillar 2: Declarative BYOK & Endpoint Provider Registry (Zero-Boilerplate Providers)

Replace per-provider copy-pasted code across all 4 packages with a single declarative contract:

1. **`packages/shared/src/provider-descriptors.ts` (`ByokProviderDescriptor`):**
   ```ts
   export interface ByokProviderDescriptor {
     readonly providerId: string              // e.g. "fireworks", "subq", "ergo"
     readonly displayName: string             // "Fireworks AI"
     readonly chipLabel: string               // "Fireworks"
     readonly authKind: "bearer_key" | "endpoint_only"
     readonly secretName?: string             // "fireworks.apiKey"
     readonly envVars: ReadonlyArray<string>  // ["FIREWORKS_API_KEY"]
     readonly defaultBaseUrl: string          // "https://api.fireworks.ai/inference/v1"
     readonly allowCustomBaseUrl: boolean
     readonly probePath: string               // "/models"
     readonly bypassesCloudAuth: boolean      // true
     readonly models: ReadonlyArray<{
       readonly optionId: string              // "fireworks/deepseek-v4p1-flash-1017-ultrafast"
       readonly upstreamModelId: string       // "accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast"
       readonly label: string                 // "DeepSeek V4.1 Flash Ultra-fast"
       readonly harnessIdentity: string       // "DeepSeek V4.1 Flash Ultra-fast (Fireworks AI)"
       readonly contextWindow: number         // 1_048_576
       readonly maxOutputTokens: number       // 16_000
       readonly inputModalities: ReadonlyArray<"text" | "image">
       readonly supportsTools: boolean
       readonly reasoningMode: "reasoning_content" | "opaque_strip" | "none"
       readonly speedHint?: string            // "1,200+ tok/s"
       readonly requestDefaults?: Record<string, unknown>
     }>
   }
   ```
2. **`packages/agent/src/providers/openAiCompatiblePlugin.ts`:**
   - One factory `createDescriptorProviderPlugin(descriptor, runtimeResolver)` replaces the duplicated HTTP hook, SSE telemetry wrapper, foreign `thoughtSignature` sanitizer, and HTTP 400/401/403 fail-fast vs 429/5xx retry logic across `subqProviderPlugin.ts` and `fireworksProviderPlugin.ts`.
   - `OpenAgentsEngine` iterates `REGISTERED_BYOK_PROVIDERS` once instead of hardcoding `if (providerID === "subq" || providerID === "fireworks" || ...)` in 8 places.
3. **`apps/desktop/src/main/providers/byokController.ts`:**
   - Replaces positional `buildDesktopModelsList(local, ergo, subq, fireworks)` with `buildDesktopModelsList({ localSnapshot, providerStatuses })` where `providerStatuses: Record<string, ProviderEndpointStatus>`.
   - Exposes 3 generic IPC methods (`providerGetStatuses`, `providerSaveConfig`, `providerClearSecret`) keyed by `providerId` (keeping thin aliases for existing IPC names during transition).
4. **`ByokProvidersSettingsSection.ts`:**
   - Renders every registered BYOK card and composer setup banner from `REGISTERED_BYOK_PROVIDERS`. Adding a new model or provider becomes a **single ~45-line descriptor object**.

---

### Pillar 3: Splitting `apps/desktop/src/main/desktop.ts` (4,439 → <700 Lines)

`apps/desktop/src/main/` already has subfolders (`files/`, `ide/`, `psionic/`, `windows/`), yet `desktop.ts` retained 4,439 lines of controller and test logic. Extract along existing function boundaries:

| Target Module | Current Lines in `desktop.ts` | Responsibility |
| :--- | :--- | :--- |
| `src/main/psionic/localModelController.ts` | `L713–L1779` (~1,066 lines) | `createLocalModelController` (download, verify, GGUF import, HF token, server start/stop) |
| `src/main/providers/byokController.ts` | `L139–L712` (~573 lines) | Secret resolution, `/models` endpoint probing, `buildDesktopModelsList` |
| `src/main/workspace/workingDirSwitcher.ts` | `L1819–L1942`, `L2458–L2520` (~185 lines) | `createWorkingDirectorySwitcher` + confirmation dialog options |
| `src/main/ipc/trustedIpcRouter.ts` + domain handlers | `L1781–L3706` (~1,740 lines) | Split into `ideHandlers.ts`, `providerHandlers.ts`, `localModelHandlers.ts`, `voiceHandlers.ts`, `sessionHandlers.ts` |
| `src/main/smoke/desktopSmokeRunner.ts` | `L3857–L4439` (~583 lines) | Packaged `OA_SMOKE_EXIT=1` E2E verification harness + `evaluatePackagedPsionicSmoke` (replacing giant inline template-literal DOM scripts with typed preload/renderer helpers) |
| `src/main/desktop.ts` | Remaining `< 700` lines | Electron `app` bootstrap, `openagents://` protocol registration, window creation, deep-link routing |

---

### Pillar 4: Modularizing `@openagentsinc/agent` (`oaHarnessCore.ts` & `OpenAgentsEngine.ts`)

#### 4.1 `packages/agent/src/oaHarnessCore.ts` (4,921 Lines → Barrel + 12 Focused Modules)
`oaHarnessCore.ts` is already organized into 14 numbered, pure functional chapters with minimal mutual coupling:

```text
packages/agent/src/harness/
├── types.ts                  # OaWorkerHarnessConfig, OaHarnessDiagnostics, capability profiles
├── systemPrompt.ts           # §1 Hillclimbed & compact local coding system prompts + model identity
├── tccPathGuard.ts           # §2 macOS TCC & global filesystem confinement guard
├── outputShrinker.ts         # §3 Compact-Bench high-value anchors & head/tail spill shrinker
├── observationMasking.ts     # §4 Break-even epoch observation masking (cloud + local 32k)
├── editGrounding.ts          # §5–§6 PMCoder edit integrity & DepSync post-edit consumer hints
├── loopBreaker.ts            # §7 ToolPulse runtime cueing & sliding-window loop breaker
├── workingSetRecall.ts       # §8–§10 Working-set tracker & `.library/` handoff recall
├── compactionBuilder.ts      # §11 Structured compaction builder
├── prefixFingerprint.ts      # §12–§13 Retry classifier & append-only tail context deltas
├── streamLoopGuard.ts        # Delayed reasoning reminder & in-stream periodic SSE loop detector
└── locksAndBudget.ts         # FIFO FileOperationLockManager & 2% skill/rule catalog budget
```
`packages/agent/src/oaHarnessCore.ts` stays as a 30-line `export *` barrel so every existing import in `apps/web`, `apps/desktop`, and tests continues working unchanged.

#### 4.2 `packages/agent/src/OpenAgentsEngine.ts` (5,556 → <1,200 Lines)
Extract cohesive collaborators into `packages/agent/src/engine/`:
- `engineTypes.ts` (`L90–L638`: event unions, turn stats, diagnostics, subagent & background job snapshots)
- `sessionContextParsers.ts` (`L639–L1212`: `parseSessionContextToSubagentTranscript`, `parseSessionContextToAutonomousWakeups`)
- `openCodeLayer.ts` (`L1213–L1518`: `parseModelRef`, `makeOpenAgentsOpenCodeLayer`, provider plugin assembly)
- `subagentTracker.ts` & `backgroundJobTracker.ts` (live delta projection and detail queries)
- `inferencePrewarm.ts` (cooldowns, provider readiness polling, connection prewarming)
- `OpenAgentsEngine.ts` (`< 1,200` lines: public class facade and session turn orchestration)

---

### Pillar 5: Eliminating the 28,146-Line `desktop-host-bridge.mjs` Duplication & Server Monoliths

1. **Single-source TypeScript build for `desktop-host-bridge` and `openagents-mcp`:**
   - Move source into `packages/desktop-bridge/src/`:
     - `index.ts` (CLI arg parsing & startup)
     - `transport/convexRealtime.ts` & `transport/httpLongPoll.ts`
     - `security/envScrub.ts` & `security/workspaceConfinement.ts`
     - `capabilities/{chats,worktree,workspace,handoff,pty,preview,providerTurn,acpRuntime}.ts`
   - Bundle with Vite/Rolldown into `apps/web/public/desktop-host-bridge.mjs` during `build`, and replace `apps/web/scripts/desktop-host-bridge.mjs` with:
     ```js
     #!/usr/bin/env node
     // Firm reason: 6 (Thin CLI entrypoint forwarding to canonical bundled desktop-host-bridge).
     import "../public/desktop-host-bridge.mjs"
     ```
   - Apply the same single-source build to `openagents-mcp.mjs`, immediately deleting **17,070 lines of duplicate committed `.mjs`**.
2. **Finish modularizing `apps/web/src/server/` & `apps/web/src/sandbox/`:**
   - `apps/web/scripts/check-architecture.mjs` *already* enforces `src/server/routes/*Routes.ts` via `REGISTERED_ROUTE_MODULES`. Finish moving the remaining route groups out of `apiRoutes.ts` (7,040 lines) into domain `*Routes.ts` modules (`desktopBridgeRoutes.ts`, `teamsProjectsRoutes.ts`, `providerAccountRoutes.ts`, `sessionRoutes.ts`, `githubWebhookRoutes.ts`).
   - Split `sandbox/bridge-server.ts` (7,433 lines) into `sandbox/routes/{exec,fs,git,preview,providerProxy,checkpoints}.ts` and `SessionHub.ts` (5,895 lines) into `server/session/{turnRunner,providerSwitcher,handoffManager,turnRecovery}.ts`.

---

## 5. Automated Ratchet Guardrails (Preventing Regrowth)

Refactoring without a mechanical gate will regress within weeks under high parallel agent throughput. Extend `apps/web/scripts/check-architecture.mjs` (following the repo's `coax/remote/counts.sh` "allowlists only fall" rule):

1. **Hard ceiling on all new source files:**
   - Any file under `apps/` or `packages/` not in `LEGACY_FILE_LINE_RATCHET` fails `check:arch` if it exceeds **`1,500` lines** (`2,000` lines for `*.test.ts`).
2. **Monotonic downward ratchet on existing monoliths:**
   - Record current line counts of existing >1,500-line files in `LEGACY_FILE_LINE_RATCHET`.
   - Raising a ratcheted ceiling is refused; whenever a slice is extracted, update the ceiling downward in the same commit so the monolith can never grow back.
3. **Zero duplicate `.mjs` scripts check:**
   - Verify `apps/web/scripts/*.mjs` never duplicates `apps/web/public/*.mjs` (>50 lines), ensuring single-source bundling stays intact.
4. **`BareMsg` / `BareModel` budget check:**
   - Cap root `BareModel` fields and root `BareMsg` variants so new features must mount as child `Html.component` units or scoped sub-models rather than appending to root structs.

---

## 6. Phased, Zero-Downtime Execution Plan

Every phase preserves existing public exports, tests, and packaged Electron behavior (`pnpm check`, `pnpm --dir apps/web check:arch`, `apps/desktop/build.sh` + `OA_SMOKE_EXIT=1`), and can be landed incrementally on `main` without freezing feature work:

| Phase | Scope | Risk | Net Impact |
| :--- | :--- | :--- | :--- |
| **Phase 0: Guardrails** | Add `LEGACY_FILE_LINE_RATCHET` + 1,500-line new-file cap to `apps/web/scripts/check-architecture.mjs`. | Very Low | Stops monolith growth immediately; forces new features into modular files. |
| **Phase 1: Duplicate `.mjs` Elimination** | Replace `scripts/desktop-host-bridge.mjs` & `scripts/openagents-mcp.mjs` with thin shims and modularize `packages/desktop-bridge/src/`. | Low | Deletes **17,070 duplicate lines** immediately; ends dual-file edit drift. |
| **Phase 2: Pure Leaf Extractions (`oaHarnessCore` + `desktop.ts`)** | Split `oaHarnessCore.ts` into `packages/agent/src/harness/*` (keeping barrel re-exports); extract `localModelController.ts`, `workingDirSwitcher.ts`, `trustedIpcRouter.ts`, and `desktopSmokeRunner.ts` from `desktop.ts`. | Low | Drops `oaHarnessCore.ts` (`4,921 → ~40L`) and `desktop.ts` (`4,439 → <700L`) with zero wire/UI changes. |
| **Phase 3: Declarative BYOK Provider Registry** | Land `ByokProviderDescriptor` in `@openagentsinc/shared`, `openAiCompatiblePlugin.ts` in `@openagentsinc/agent`, `byokController.ts` in `apps/desktop`, and `ByokProvidersSettingsSection.ts` in `apps/web`; migrate Ergo, SubQ, and Fireworks onto descriptors. | Medium | Eliminates 9–11 file shotgun surgery and multi-agent rebase collisions for all future providers/models. |
| **Phase 4: `BareApp.ts` Decomposition** | Step 4a: Extract pure schemas, commands, and `workerEventReducer` / `subagentsReducer` / `backgroundJobsReducer` into `client/bare/` (`17,094 → ~9,000L`).<br/>Step 4b: Convert `LoginGate`, `ClaimCreditsGate`, `LocalModelsManagerCard`, `BareSettingsPane`, `BareVoiceScreen`, and `BareRightSplitPane` to `Html.component` + `onEmit` (`~9,000 → ~3,000L`).<br/>Step 4c: Extract `BareSidebar`, `BareThreadView`, and `BareComposerZone` (`~3,000 → <1,100L`). | Medium | Cuts `BareApp.ts` by **>93%**, isolates transient UI state from root `BareModel`, and shrinks `update` from 3,972 lines to `<350` lines. |
| **Phase 5: Engine, Server & Sandbox Splits** | Extract `packages/agent/src/engine/*` from `OpenAgentsEngine.ts`; finish moving `apiRoutes.ts` routes into `src/server/routes/*Routes.ts`; split `SessionHub.ts` and `sandbox/bridge-server.ts`. | Medium | Brings every core runtime/server file under the 1,500-line ceiling. |
