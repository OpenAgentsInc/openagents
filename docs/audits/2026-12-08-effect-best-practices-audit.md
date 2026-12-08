# Effect v4 Best-Practices & Refactoring Audit

- **Date:** 2026-12-08
- **Baseline Commit:** `ae9495719d` (`origin/main`)
- **Effect Version:** `effect@4.2.0` (`@effect/language-service@^0.87.5`, `@effect/platform-node@4.2.0`, `@effect/vitest@4.2.0`)
- **Scope:** All non-generated TypeScript/JavaScript sources across `apps/*`, `packages/*`, and `scripts/` (2,108 files, ~1.02M LOC; excluding `node_modules/`, `dist/`, `vendor/`, `Generated/`, native `ios/`/`android/`).
- **Standards Referenced:** `effect-solutions` guides (`basics`, `services-and-layers`, `data-modeling`, `error-handling`, `config`, `testing`) and Effect v4 source (`~/.local/share/effect-solutions/effect`, `Effect-TS/effect@fc8c544`).

---

## 1. Executive Summary

OpenAgents already has a strong Effect v4 foundation in `packages/ui`, `packages/effect-acp`, `packages/effect-3d`, and large parts of `apps/web` (`165` `Context.Service` definitions, `2,626` `Effect.gen` blocks, `83` `Layer.effect` layers). However, Effect adoption is sharply uneven across the workspace, and several high-traffic subsystems still rely on imperative ES6 classes, `EventEmitter`s, raw `async/await` + `try/catch`, manual `Scope.make()` / `Effect.runPromise()` escape hatches, and hand-rolled error classes that lose Effect's typed error channel, structured concurrency, and resource lifecycle guarantees.

### Headline Findings (Non-Test Production Code)

| Metric | Current Count | Assessment |
| --- | ---: | --- |
| True plain imperative classes (excl. `Context.Service`, `Schema.*`, `Data.*`, `Command.*`, `Query.*`) | **158** | Heavily concentrated in `packages/agent` (60), `apps/web` (29), `apps/desktop` (24), `apps/gamebuilder` (19). |
| Non-Effect error classes | **75** (**56** pseudo-tagged plain classes + **19** `extends Error`) | Outnumber idiomatic `Data.TaggedError` (23) + `Schema.TaggedErrorClass` (12) by **2.1x**. |
| `Effect.runPromise` / `runSync` / `runFork` escape hatches | **784+** (vs **4** `ManagedRuntime`s) | Frequently called *inside* Effect services or event callbacks, breaking interruption, spans, and DI. |
| `Effect.fn` adoption | **0** (vs **2,626** `Effect.gen`) | Zero call-site tracing or automatic function spans across the entire TS workspace. |
| Untyped Effect error channels (`Effect<A, Error \| unknown \| any \| string>`) | **56** | Concentrated in `AutonomousOrchestrator.ts` (13), `ProgressiveGateway.ts` (7), `ProjectLifecycle.ts` (5), `OpenAgentsEngine.ts` (4). |
| `Config.*` vs raw `process.env` | **0** vs **1,362** | No typed config layer; env parsing is scattered and unvalidated. |
| `Schema.fromJsonString` vs raw `JSON.parse` | **11** vs **1,054** | Widespread unvalidated JSON parsing + type assertions. |
| `FileSystem.FileSystem` vs direct `node:fs` imports | **0** vs **467** | Direct filesystem calls prevent clean layer-based testing. |
| `Schedule.*` vs manual `setInterval`/`setTimeout` | **8** vs **599** | Ad-hoc polling loops, reconnect backoffs, and leak-prone timers. |
| `Effect.makeSemaphore` / `Cache.*` | **0** / **0** | Custom hand-rolled pool managers, deduplicators, and replay caches instead of Effect primitives. |
| Non-test files with ≥3 swallowed/empty `catch` blocks | **159** | Silent error swallowing hides production failures in bridges, daemons, and stores. |
| `@effect/language-service` build enforcement | **Disabled** | `tsconfig.base.json` sets `ignoreEffectErrorsInTscExitCode: true`, `ignoreEffectWarningsInTscExitCode: true`, and `globalErrorInEffectFailure: "off"`. |

*(Note: In Effect v4, `Layer.scoped` was unified into `Layer.effect`, which natively handles `Scope.Scope` via `Exclude<R, Scope.Scope>`. Zero occurrences of `Layer.scoped` is expected and idiomatic for v4.)*

---

## 2. Workspace Breakdown by Area

| Area | Files (uses `effect`) | LOC | Plain Imperative Classes (non-test) | `async` | `new Promise` | `try/catch` | `throw new` | `runP/S/F` | `fetch` | `node:fs` | `child_process` | `process.env` | `JSON.parse` | Timers |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `apps/web` | 1,024 (760) | 594,928 | 29 | 2,394 | 454 | 1,999 | 983 | 645/9/8 | 462 | 188 | 76 | 971 | 658 | 320 |
| `packages/agent` | 229 (56) | 124,169 | **60** | 952 | 182 | 793 | 370 | 48/10/2 | 59 | 146 | 60 | 134 | 150 | 102 |
| `packages/shared` | 165 (79) | 87,677 | 8 | 23 | 1 | 200 | 222 | 0/0/0 | 0 | 3 | 0 | 4 | 78 | 5 |
| `packages/ui` | 394 (218) | 79,130 | 3 | 138 | 3 | 65 | 26 | 38/0/0 | 3 | 9 | 0 | 2 | 13 | 2 |
| `apps/desktop` | 153 (**3**) | 63,326 | **24** | 678 | 153 | 462 | 181 | 0/0/0 | 19 | 101 | 28 | 228 | 73 | 105 |
| `packages/effect-3d` | 48 (31) | 32,905 | 10 | 67 | 4 | 14 | 15 | 62/12/1 | 0 | 1 | 0 | 0 | 2 | 7 |
| `apps/gamebuilder` | 40 (20) | 22,544 | **19** | 318 | 48 | 101 | 33 | 20/26/0 | 143 | 13 | 0 | 23 | 34 | 24 |
| `packages/worlds` | 21 (14) | 8,014 | 0 | 2 | 0 | 8 | 12 | 4/0/0 | 0 | 0 | 0 | 0 | 15 | 0 |
| `packages/effect-acp` | 13 (8) | 5,295 | 1 | 17 | 6 | 21 | 11 | 7/0/0 | 0 | 0 | 1 | 2 | 6 | 9 |
| `packages/voice` | 11 (**1**) | 4,006 | 4 | 40 | 9 | 26 | 13 | 0/0/0 | 0 | 0 | 0 | 0 | 5 | 5 |
| `scripts` | 10 (0) | 3,693 | 0 | 0 | 0 | 12 | 2 | 0/0/0 | 0 | 7 | 3 | 0 | 4 | 0 |

### `@effect/language-service` Diagnostic Spot-Check

Running `pnpm exec effect-language-service diagnostics --project <tsconfig>`:

- `packages/ui/tsconfig.json` (358 files): **0 errors, 0 warnings, 0 messages** — clean baseline, ready to gate in CI immediately.
- `packages/effect-acp/tsconfig.json` (16 files): **0 errors, 0 warnings, 10 messages** (e.g., `tryCatchInEffectGen` in `src/rpc.ts:473`, `effectSucceedWithVoid` in `src/transports/stdio.ts:231`).
- `packages/agent/tsconfig.json` (217 files): **0 errors, 2 warnings, 29 messages** (e.g., `globalErrorInEffectCatch` in `src/sidecars/modelQualification.ts:1330`, `unnecessaryEffectGen` in `src/sandbox/remoteHostToolRouter.ts:135`).
- `apps/web/tsconfig.json` (1,024 files): **crashed V8 (OOM)** under default Node heap limits — indicates `apps/web` needs either split project references (`client`/`server`/`sandbox`) or an explicit heap flag for language-service diagnostics.

---

## 3. Prioritized Refactoring Roadmap (Highest Impact First)

### P0 — Highest Impact (Eliminate Duplication, Lifecycle Bugs & Broken Effect Chains)

#### P0.1 — Deduplicate & Convert Psionic / Sidecar Supervisors to Scoped Effect Services
- **Files:**
  - **Duplicated stores:** `apps/desktop/src/main/psionic/store.ts` (1,478L, `class PsionicModelStore extends EventEmitter`) **and** `packages/agent/src/sidecars/store.ts` (1,389L, `class PsionicModelStore extends EventEmitter`)
  - **Duplicated managers:** `apps/desktop/src/main/psionic/index.ts` (333L, `class PsionicLocalModelManager extends EventEmitter`) **and** `packages/agent/src/sidecars/psionicManager.ts` (301L, `class PsionicLocalModelManager extends EventEmitter`)
  - **7 separate process/sidecar supervisors:** `apps/desktop/src/main/psionic/qwen4-local.ts` (1,437L, `Qwen4LocalSupervisor`), `apps/desktop/src/main/psionic/transcribe-local.ts` (755L, `TranscribeLocalSupervisor`), `apps/desktop/src/main/psionic/swarmOperations.ts` (1,255L, `SwarmTransferSupervisor`), `apps/desktop/src/main/psionic/swarmSeedManager.ts` (850L, `SwarmSeedManager extends EventEmitter`), `packages/agent/src/sidecars/HttpSidecarSupervisor.ts` (557L), `packages/agent/src/sidecars/supervisor.ts` (503L, `PsionicProcessSupervisor extends EventEmitter`), `packages/agent/src/sidecars/ergo-local.ts` (253L, `ErgoLocalSupervisor`), `packages/agent/src/sidecars/olmicroLayer2Sidecars.ts` (1,401L, `OlmicroShadowSidecarCoordinator` + `LocalSidecarRouter`).
- **Smells:**
  - Nearly 3,500 lines of duplicated `EventEmitter` code split between `apps/desktop` and `packages/agent`.
  - Every supervisor independently hand-rolls `lifecycleGen` race counters, `AbortController` cancellation, `setInterval`/`setTimeout` health polling, manual `statusListeners = new Set(...)`, `starting` boolean locks, and swallowed `catch` blocks (10+ each in `store.ts`, `storeIo.ts`, `swarmOperations.ts`).
- **Effect v4 Target:**
  - Extract a single canonical `PsionicModelStore` + `SidecarSupervisor` in `packages/agent` (consumed by `apps/desktop`) using `Context.Service` + `Layer.effect` with `Effect.acquireRelease` for child process spawn/teardown, `SubscriptionRef` or `PubSub` for status/download progress streams, `Schedule.exponential` + `Effect.timeout` for health probes/retries, and `Schema.TaggedErrorClass` for download/verification/spawn failures.
- **Why P0:** Eliminates thousands of lines of drift-prone duplication and directly removes the single biggest source of orphaned child processes, startup race conditions, and untestable local-model state in Desktop.

#### P0.2 — Eliminate Mid-Stack `Effect.runPromise` / Manual `Scope.make()` Anti-Patterns
Calling `Effect.runPromise` or `Effect.runSync` inside libraries, services, or callbacks destroys Effect's structured concurrency, tracing spans, dependency injection, and interruption propagation. The six worst offenders:

| File | Escape Hatches | Specific Anti-Pattern | Target Refactor |
| --- | ---: | --- | --- |
| `apps/web/src/client/services/LocalCache.ts` | **21** `runPromise` | Inside an Effect service (`LocalCache`), wraps `Effect.promise(async () => { ... return await Effect.runPromise(memoryFallback.getConversations(...)) })`. | Replace `Effect.promise` + `Effect.runPromise` with `Effect.gen` / `Effect.tryPromise` + `Effect.catch` falling back directly to `memoryFallback.*` Effects. **(Quick win: ~1 hour.)** |
| `apps/gamebuilder/src/web/renderer.ts` | **35** (`17P/18S`) | `GameBuilderViewportRenderer` manually runs `Effect.runSync(Scope.make())`, `Layer.buildWithScope`, and `Effect.service` 35 times. | Own one `ManagedRuntime` at the viewport boundary (or make `GameBuilderViewportRenderer` a scoped `Context.Service` built via `Layer.effect`). |
| `packages/agent/src/delegates/antigravityAcpRunner.ts` | **18** `runPromise` | `class AcpAgentRunner` manually stores `activeScope: Scope.Closeable \| null`, `closed`, `promptsInFlight` to wrap an already-Effect-native `@openagentsinc/effect-acp` client. | Convert `AcpAgentRunner` into a scoped Effect service (`Layer.effect` + `Effect.acquireRelease`) so ACP transport/client lifecycle is tied to the session `Scope`. |
| `apps/web/src/sandbox/acp-sandbox-driver.ts` | **16** `runPromise` | Same manual `Scope.make()` / `Scope.close()` + 16 `await Effect.runPromise(...)` bridges around `@openagentsinc/effect-acp`. | Compose directly as an Effect program/service; bridge to Promise only at the single outer driver entrypoint. |
| `apps/web/src/server/slack/{SlackAgentStore,SlackEventProcessor,SlackTurnBridge}.ts` | **24** `runPromise` (12 + 6 + 6) | `async` methods call `await Effect.runPromise(convex.query(...))` on `ConvexAdminClient` (which is already an Effect service!) and throw `SlackApiError extends Error`. | Make `SlackAgentStore`, `SlackEventProcessor`, `SlackTurnBridge`, and `SlackWebApiClient` proper Effect services using `Context.Service` + `Layer.effect` + `Schema.TaggedErrorClass`. |
| `apps/web/src/server/session/sessionWorkerSupervisor.ts` | **11** `runPromise` | Fires unlinked `void Effect.runPromise(...)` inside callbacks — silent unhandled rejections, zero fiber supervision, no cancellation on session shutdown. | Fork onto a session-owned `FiberSet` / `Scope` (or `Queue` + worker fiber) so all session side-effects cancel cleanly on teardown. |

#### P0.3 — Convert Core Agent Runtime Orchestrators (`packages/agent`) to Effect Services
- **Files:**
  - `packages/agent/src/OpenAgentsEngine.ts` (1,488L, `class OpenAgentsEngine` — already wraps `@opencode/sdk/effect` `OpenCode.create`, yet exposes an imperative class with mutable `Map`s, mutable callback slots, and `readonly startEffect: Effect.Effect<OpenCode.Interface, Error>`).
  - `packages/agent/src/mcp/sessionMcpHost.ts` (1,321L, `class SessionMcpHost` — stores `Effect.runSync(Deferred.make<void>())` in class fields, manages raw `http.Server`, 4 mutable `Map`s/`Set`s, and 11 `Effect.runSync`/`runFork` calls).
  - `packages/agent/src/delegates/claudeDelegateManager.ts` (1,469L, `ClaudeDelegateManager`) and `packages/agent/src/delegates/antigravityDelegateManager.ts` (1,294L, `AntigravityDelegateManager`) — both hand-roll `runs: Map`, `pendingPermissions: Map`, `closed` flags, and manual promise resolvers.
  - `packages/agent/src/q/programmaticControl.ts` (1,460L, `AgentQControlCoordinator`), `packages/agent/src/q/remoteTunnelTransport.ts` (1,426L, `RemoteTunnelTransport`, **18 swallowed catches**), `packages/agent/src/lspNamespace.ts` (1,169L, `LspWorkspaceManager`), `packages/agent/src/runner/detachedRunnerDaemon.ts` (762L, `DaemonRunner`, **23 swallowed catches**).
- **Why P0:** `packages/agent` is the shared execution core for Desktop, Web, and CLI, yet has **60 plain imperative classes** and only 24% Effect file adoption (`56/229`). Because `@opencode/sdk/effect` and `@openagentsinc/effect-acp` beneath it are already Effect-native, keeping imperative wrapper classes in the middle forces double-bridging (`Effect -> Promise -> Effect`) everywhere.

#### P0.4 — Convert Client Sync & Offline Queue (`AppConvexSync`, `OfflineOutbox`, `E2eeDeviceManager`)
- **Files:**
  - `apps/web/src/client/services/AppConvexSync.ts` (1,656L: `AppConvexSyncClient`, `AppConvexLiveConnection` — 28 `async`, 13 `try/catch`, zero Effect imports).
  - `apps/web/src/client/services/OfflineOutbox.ts` (1,092L — 8 `Effect.runPromise` calls).
  - `apps/web/src/client/services/E2eeDeviceManager.ts` (1,012L) & `E2eeSecurityClient.ts` (1,484L — 25 `async`, 19 `try/catch`).
- **Smells:** `AppConvexSyncClient` manually implements per-conversation serialized write queues via `writeChainByConv = new Map<string, Promise<void>>()`, manual retry arrays (`retryDelaysMs`), mutable `cachedToken`, `finalizedTurns` sets, and `writeSettledListeners = new Set(...)`.
- **Effect v4 Target:** `Context.Service` + `Layer.effect` with per-conversation `Effect.makeSemaphore(1)` (or `Queue`), `Schedule.exponential` retries, `Ref` for token cache, `PubSub` for settled notifications, and `HttpClient` instead of raw `fetchImpl`.

---

### P1 — High Impact (Type Safety, Error Channels, DI & CI Guardrails)

#### P1.1 — Standardize Error Modeling Across `apps/web/src/server/` and `packages/*`
- **Current state:**
  - **56** hand-rolled pseudo-tagged error classes across `apps/web/src/server/` (e.g., `DesktopHostError`, `ProviderAccountError`, `AuthError`, `ConsumerOAuthError`, `TeamProjectStoreError`, `SandboxBridgeError`, `WorkflowServiceError`, `AutonomousOrchestratorError`, `PlatformV1Error`, `MemoryLedgerStoreError`, `GitHubPrError`, `ConvexAdminError`, etc.):
    ```ts
    // Current anti-pattern (56 classes in apps/web/src/server/*)
    export class AuthError {
      readonly _tag = "AuthError"
      readonly status: number
      readonly message: string
      constructor(message: string, status = 401) { ... }
    }
    ```
    These are plain objects — **not** `YieldableError`, **not** `instanceof Error` (zero stack traces), **no** structural equality (`Equal`), **no** `Schema` encoding/decoding across RPC/HTTP, and degraded `Cause.pretty` rendering.
  - **19** plain `extends Error` classes without `_tag` (`SandboxWorkspaceError`, `SandboxPreviewError`, `PreviewError`, `ConvexBridgeError`, `VaultCryptoError`, `CmekUnavailableError`, `SlackApiError`, `PdfReadError`, `PirateFaceUnreachableError`, `CoworkVmImageMissingError`, `TeamDocRejectedError`, `HttpJsonError`, etc.) — incompatible with `Effect.catchTag`.
  - **56** untyped `Effect.Effect<A, Error | unknown | any | string>` signatures (`AutonomousOrchestrator.ts` 13, `ProgressiveGateway.ts` 7, `ProjectLifecycle.ts` 5, `OpenAgentsEngine.ts` 4, `ProjectsControlPlane.ts` 2, `RuntimesControlPlane.ts` 2, `PublicProjectService.ts` 2, `RateLimitService.ts` 2, `RuntimeHealthProbe.ts` 2, `WorkflowPrimitives.ts` 2).
- **Effect v4 Target:**
  - Migrate wire/HTTP/RPC-facing errors to `Schema.TaggedErrorClass` and internal domain errors to `Data.TaggedError` (or `Schema.TaggedErrorClass` uniformly per `effect-solutions show error-handling`).
  - Eliminate all 56 untyped `Effect<A, Error | unknown | string>` signatures with tagged unions so callers can exhaustively handle failures via `Effect.catchTag` / `Effect.catchTags`.

#### P1.2 — Convert KMS & Encryption Adapters to `Context.Service` + `Layer`
- **Files:** `apps/web/src/server/crypto/CloudKmsProvider.ts` (1,300L, 32 `async`), `apps/web/src/server/crypto/EncryptionKeyService.ts` (698L, 7 `Effect.runPromise`), `apps/web/src/server/crypto/VaultCryptoV2.ts` (377L), `apps/web/src/server/ProviderVaultCrypto.ts` (321L).
- **Smells:** Implements classic GoF Strategy/Adapter OO hierarchy (`GcpCloudKmsAdapter`, `LocalDevKmsAdapter`, `UnconfiguredProductionKmsAdapter`, `InMemoryTenantDekStore`, `ConvexTenantDekStore`, `TenantDekManager`) plus `VaultCryptoError extends Error` / `CmekUnavailableError extends VaultCryptoError`, then bridges into Effect via 7 `Effect.runPromise` calls.
- **Effect v4 Target:** Define `KmsProvider` and `TenantDekStore` as `Context.Service` tags with `Layer.effect` / `Layer.succeed` implementations (`GcpKmsLive`, `LocalDevKmsLive`, `InMemoryDekStoreTest`, `ConvexDekStoreLive`), `Schema.TaggedErrorClass` for `VaultCryptoError` / `CmekUnavailableError`, and `Config.redacted` for KMS credentials/key names.

#### P1.3 — Refactor Sandbox Preview & Runtime Drivers (`apps/web/src/sandbox/`)
- **Files:**
  - `apps/web/src/sandbox/preview-manager.ts` (2,519L: `CdpConnection`, `LazyChromiumHost` — hand-rolled WebSocket JSON-RPC request/response map `pending: Map<number, CdpPending>`, nested listener `Map<string, Set<...>>`, Chromium process lifecycle, timers, **13 swallowed catches**).
  - `apps/web/src/sandbox/convex-client.ts` (1,327L: `SandboxConvexClient`, `StreamDeltaBatcher`, `ConvexBridgeError extends Error`).
  - `apps/web/src/sandbox/session-isolation.ts` (567L: `SessionIsolationManager`, **13 swallowed catches**).
  - `apps/web/src/sandbox/workspace.ts` (3,136L, 27 `async`, 37 `try/catch`) & `apps/web/src/sandbox/providers.ts` (2,966L, 11 `async`, 22 `try/catch`).
- **Effect v4 Target:** Model `CdpConnection` and `LazyChromiumHost` with `Effect.acquireRelease` + `Deferred` per RPC call + `Effect.timeout` + `PubSub` for CDP events, and `StreamDeltaBatcher` with `Stream.groupedWithin` / `Queue`.

#### P1.4 — Enable & Enforce `@effect/language-service` Diagnostics in Build/Verify
- **Current config (`tsconfig.base.json`):**
  ```json
  "diagnosticSeverity": {
    "globalErrorInEffectFailure": "off"
  },
  "ignoreEffectWarningsInTscExitCode": true,
  "ignoreEffectErrorsInTscExitCode": true
  ```
- **Why P1:** Installing `@effect/language-service` without failing CI on errors lets anti-patterns (`tryCatchInEffectGen`, `globalErrorInEffectCatch`, `floatingEffect`, `unnecessaryEffectGen`) creep back immediately.
- **Action Plan:**
  1. Immediately gate `packages/ui` (already `0/0/0`), `packages/effect-acp` (fix 10 messages), and `packages/agent` (fix 2 warnings / 29 messages) in `pnpm verify`.
  2. Split or increase Node heap for `apps/web` diagnostics (`NODE_OPTIONS=--max-old-space-size=8192` or separate `tsconfig.client.json` / `tsconfig.server.json` / `tsconfig.sandbox.json`).
  3. Flip `ignoreEffectErrorsInTscExitCode` to `false` and remove `globalErrorInEffectFailure: "off"` once the 56 untyped error channels in P1.1 are cleared.

---

### P2 — Medium-High Impact (Platform Convergence & Custom Concurrency Primitives)

#### P2.1 — Introduce a Shared `ManagedRuntime` in `apps/desktop/src/main/`
- **Current state:** `apps/desktop` has **153 files (63,326 LOC)**, **24 plain classes**, **678 `async`**, **153 `new Promise`**, **462 `try/catch`**, **105 timers**, **228 `process.env`** — and only **3 files** import `effect` (2%).
- **Highest-value classes to convert into Electron Main Services (hosted by one root `ManagedRuntime`):**
  - `DesktopAuthManager` (`src/main/auth.ts`, 999L)
  - `DesktopMcpAndReviewStore` (`src/main/mcp/desktopMcpStore.ts`, 1,324L, 10 swallowed catches)
  - `CoworkVmManager` (`src/main/vm/coworkVmManager.ts`, 446L) + `VsockGuestToolRouter` (`src/main/vm/vsockBridge.ts`, 598L)
  - `NativeComputerUseConsentRegistry` + `OutOfProcessComputerUseHelper` (`src/main/computer-use/computerUseGate.ts`, 518L)
  - `DesktopArtifactStore` + `OffThreadArtifactRewriter` (`src/main/artifacts/artifactProtocol.ts`, 459L)
  - `DesktopLocalKeyManager` (`src/main/localEncryptionKeyManager.ts`, 233L), `DesktopLogger` (`src/main/logging.ts`, 99L → `Logger.make`), `DesktopWindowRegistry` (`src/main/windows/registry.ts`, 56L).
- **Benefit:** Electron IPC handlers (`ipcMain.handle`) become thin 2-line bridges (`runtime.runPromise(effect)`), automatically inheriting structured logging, graceful shutdown (`runtime.dispose()` on `app.on("before-quit")`), typed errors, and full testability without spinning up Electron.

#### P2.2 — Refactor `packages/voice` & Client Voice Controllers
- **Files:** `packages/voice/src/client.ts` (1,069L, `GeminiLiveVoiceSession`), `packages/voice/src/audio.ts` (479L, `BrowserAudioInput`, `BrowserAudioOutput`), `apps/web/src/client/services/VoiceService.ts` (903L, `VoiceController`), `apps/web/src/client/components/AppVoiceScreen.ts` (952L, `AppVoiceRuntime`), `apps/web/src/client/services/LocalDictationService.ts` (295L, `LocalDictationClient`).
- **Smells:** `GeminiLiveVoiceSession` manually tracks `ws`, `detachSocketListeners`, `pendingConnectReject`, `connectTimeoutTimer`, `audioInput`, `audioOutput`, `AbortSignal`, and `listeners: Set<...>` — classic leaky resource/callback soup.
- **Effect v4 Target:** Scoped `VoiceSession` service (`Effect.acquireRelease` for WebSocket + mic + speaker teardown, `Deferred` + `Effect.timeout` for connect handshake, `SubscriptionRef` for snapshots, `Stream` for PCM frames). Keep `AudioWorkletProcessor` subclasses (`OaPcmCaptureProcessor`, `OaDictationPcmProcessor`) plain as required by Web Audio.

#### P2.3 — Refactor `apps/gamebuilder` Controllers & Notification Adapters
- **Files:** `apps/gamebuilder/src/server/world-manager.ts` (1,435L, `WorldManager`, 11 swallowed catches), `apps/gamebuilder/src/web/client-session.ts` (1,477L, `GameBuilderClientSession`, 5 `runSync`), `apps/gamebuilder/src/server/parent-permissions.ts` (1,098L: `ParentPermissionsService` + 4 adapter classes `InMemoryNotificationAdapter`, `WebhookPushAdapter`, `EmailApiAdapter`, `SmsApiAdapter`), `lan-host.ts` (1,063L, `LanDiscoveryService`), `community-gate.ts` (952L, `CommunityGateService`), `resumable-transfer.ts` (705L, `ResumableTransferStore`), `resumable-client.ts` (773L, `OfflineDeltaQueueStore`, `OutageSyncController`), `backups.ts` (468L, `WorldBackupService`), `stream-bridge.ts` (125L, `TwitchBridgeManager`).
- **Effect v4 Target:** `NotificationAdapter` as a `Context.Service` with `Layer` implementations; `WorldManager` active world runtimes and tick/schedule loops as scoped `FiberMap` + `Schedule.fixed` + `PubSub` for SSE listeners.

#### P2.4 — Replace Hand-Rolled Server Concurrency/Cache Classes with Effect Primitives
- `apps/web/src/server/workflows/WorkflowPrimitives.ts` (`ConcurrencyPoolManager`) → `Effect.makeSemaphore` + `Ref` / `Deferred` (handles fiber interruption automatically without leaking pool slots).
- `apps/web/src/server/GitHubWebhookService.ts` (`WebhookDeliveryDeduplicator`, `PrFixIterationTracker`) → `Cache.make` with TTL + `Ref`.
- `apps/web/src/server/Auth.ts` (`Nip98ReplayCache`) → `Cache.make` with TTL (eliminates manual eviction maps).
- `apps/web/src/server/DesktopPairingStore.ts` (`DesktopPairingStore`) → `Context.Service` + `Layer.effect` + `Ref` (matching adjacent stores).
- `packages/effect-acp/src/transports/http.ts` (`AcpCookieJar`) → `Ref<ReadonlyMap<...>>` inside the HTTP transport `Layer.effect`.

---

### P3 — Continuous Hygiene Standards (Apply Incrementally to All New & Touched Code)

1. **Adopt `Effect.fn` (`0` → standard):** Convert named service/domain methods from `const foo = (x: T) => Effect.gen(function* () { ... })` to `const foo = Effect.fn("Service.foo")(function* (x: T) { ... })` to gain call-site stack traces and automatic OpenTelemetry spans.
2. **Adopt `Config` (`0` → standard):** Replace scattered `process.env.*` reads (`1,362` total) with typed `Config.string` / `Config.redacted` / `Config.int` / `Config.withDefault` inside service `Layer` constructors so missing/malformed env vars fail fast with clear `ConfigError` messages.
3. **Adopt `Schema.fromJsonString` (`11` → standard):** Replace raw `JSON.parse(...) as Foo` (`1,054` total) at HTTP, IPC, storage, and config boundaries with `Schema.decodeUnknownEffect(Schema.fromJsonString(MySchema))`.
4. **Stop Swallowing Errors (`159` files with ≥3 empty/fallback `catch` blocks):** Replace silent `catch {}` with `Effect.catchTag` or `Effect.tapError((e) => Effect.logWarning(...))` + `Effect.option` so expected fallbacks remain observable and defects are never masked.
5. **Prefer `Effect.log*` over `console.*`:** Use Effect's structured logger + `Effect.annotateLogs` inside Effect services so logs carry span/session context automatically.

---

## 4. Explicit Non-Goals (Classes to Leave Plain / Synchronous)

Do **not** blindly convert every ES6 `class` to an Effect service. The following classes in our 158-class inventory are pure synchronous algorithms, low-level hot-loop buffers, or browser-mandated subclasses and **should remain plain classes**:

- **Pure crypto / hashing / CRDT / framing primitives (`packages/shared`):** `Sha256` (`sha256.ts`), `Sha3Sponge` (`pqc-sha3.ts`), `StreamingSpeechChunker` (`voice.ts`), `E2eeCollabDoc` (`e2ee-collab-doc.ts`), `SlackHandleAliasMap` (`slack-agent.ts`).
- **Hot-loop 3D simulation & geometry (`packages/effect-3d`, `apps/gamebuilder`):** `StrokeBufferWriter` (`stroke.ts`), `SpatialHashGrid3D` (`sim/physics3d.ts`), `SeededRng` & `FixedClock` (`sim/clock.ts`), `TelemetryRingBuffer` (`stream.ts`), `ClientPredictionEngine` / `RemoteInterpolationBuffer` / `OptimisticPieceTracker` (`apps/gamebuilder/src/web/prediction.ts`), `UnifiedControls` (`controls.ts`).
- **Deterministic parser / DFA (`packages/agent`):** `Qwen4XmlToolDfa` (`q/grammar/qwen4ToolDfa.ts`), `SingleMessageLoopDetector` (`harness/streamLoopGuard.ts`).
- **Platform-mandated Web Audio / DOM view subclasses:** `OaPcmCaptureProcessor` (`packages/voice/src/audio.ts`), `OaDictationPcmProcessor` (`apps/web/src/client/services/LocalDictationService.ts`), `DocImageView` & `DocBubble` (`packages/ui/src/docs/docEditorView.ts`).
- **Standalone zero-dependency runtime bundles:** `apps/web/public/desktop-host-bridge.mjs`, `apps/web/public/openagents-mcp.mjs`, `apps/web/public/oa-desktop.cjs` (refactor their TypeScript sources under `apps/web/src/standalone/` and `apps/web/src/sandbox/` instead).

---

## 5. Suggested Execution Waves

| Wave | Focus | Concrete Deliverables | Expected Impact |
| --- | --- | --- | --- |
| **Wave 1 (Quick Wins)** | Stop the bleeding & flip CI guardrails | Fix `LocalCache.ts` (21 `runPromise`), `sessionWorkerSupervisor.ts` (11 fire-and-forget `runPromise`), `Slack*` (24 `runPromise`), `CloudKmsProvider` layers; wire `effect-language-service diagnostics` into `pnpm verify` for `packages/ui`, `packages/effect-acp`, `packages/agent`. | Immediate reliability & observability win with minimal risk; prevents regressions. |
| **Wave 2 (Core De-dup & Bridging)** | Remove highest-cost imperative layers | Unify & Effect-ify `PsionicModelStore` + sidecar supervisors (`packages/agent` + `apps/desktop`); remove manual `Scope`/`runPromise` from `AcpAgentRunner` & `acp-sandbox-driver.ts`; convert `AppConvexSync` + `OfflineOutbox`. | Deletes ~3.5k LOC of duplicate `EventEmitter` code; eliminates orphaned processes and double-bridging. |
| **Wave 3 (Typed Errors & Agent Core)** | Make errors & agent orchestration Effect-native | Migrate 56 pseudo-tagged server errors + 19 `extends Error` to `Schema.TaggedErrorClass`/`Data.TaggedError`; clear 56 untyped `Effect<A, Error\|unknown>` channels; flip `ignoreEffectErrorsInTscExitCode: false`; convert `OpenAgentsEngine`, `SessionMcpHost`, and delegate managers. | Full `catchTag` exhaustiveness, stack traces, and unified Effect runtime across `packages/agent` + `apps/web/src/server`. |
| **Wave 4 (Platform Convergence)** | Bring remaining apps onto Effect | Electron `ManagedRuntime` for `apps/desktop/src/main/*`; `packages/voice` scoped session; `apps/gamebuilder` `WorldManager` + `renderer.ts` + `parent-permissions.ts`; `apps/web/src/sandbox/preview-manager.ts`. | Unified Effect v4 architecture across Desktop, Web, Agent, Voice, Sandbox, and Gamebuilder. |
