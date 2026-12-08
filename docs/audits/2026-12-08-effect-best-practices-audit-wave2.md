# Effect v4 Best-Practices & Refactoring Audit — Wave 2

- **Date:** 2026-12-08
- **Snapshot Commit:** `39b1226b79` (`origin/main`, immediately following Wave 1 completion `#14499`–`#14511`)
- **Prior Baseline:** [docs/audits/2026-12-08-effect-best-practices-audit.md](./2026-12-08-effect-best-practices-audit.md) (`ae9495719d`) & [docs/audits/2026-12-08-effect-refactor-receipt.md](./2026-12-08-effect-refactor-receipt.md)
- **Effect Version:** `effect@4.2.0` (`@effect/language-service@^0.87.5`, `@effect/platform-node@4.2.0`, `@effect/vitest@4.2.0`)
- **Scope:** All non-generated TypeScript/JavaScript sources across `apps/*`, `packages/*`, and `scripts/` (**2,161 files**, **1,023,882 total LOC**; **1,681 non-test production files**, **775,878 prod LOC**; excluding `node_modules/`, `dist/`, `out/`, `build/`, `Generated/`, `_generated/`, `public/`, `vendor/`).
- **Standards Referenced:** `effect-solutions` guides (`basics`, `services-and-layers`, `data-modeling`, `error-handling`, `config`, `testing`) and Effect v4 source (`~/.local/share/effect-solutions/effect`).

---

## 1. Executive Summary

Wave 1 (`#14499`–`#14511`) eliminated the most acute architectural bugs and established workspace-wide Effect v4 guardrails:
- Hand-rolled pseudo-tagged error classes dropped **56 → 0**, plain `extends Error` dropped **19 → 2**, and idiomatic Effect `TaggedError`s grew **35 → 148**.
- `@effect/language-service` error checks now gate **1,481 files** across all 7 packages, `apps/gamebuilder`, `apps/desktop`, and scoped `apps/web/{sandbox,server,client}` at **0 errors**.
- Core orchestrators, KMS, sandbox drivers, Electron main `ManagedRuntime`, `packages/voice`, `apps/gamebuilder`, and server concurrency pools/caches now expose scoped `Context.Service` + `Layer.effect` bindings (`Layer.effect`: **83 → 151**, `ManagedRuntime`: **4 → 11**, `Effect.fn`: **0 → 132**, `Config.*`: **0 → 31**, `Semaphore`/`Cache`/`SubscriptionRef`/`FiberMap`: **0 → 12**).

Re-scanning the entire codebase reveals **what remains** for Wave 2 — shifting from "wrapping hot spots" to **closing remaining compiler warning gates, removing dual OO/Effect facade debt, converting untouched `packages/agent` & `apps/desktop` subsystems, and adopting `@effect/platform` (`HttpClient`, `FileSystem`, `Config`) and structured error/log hygiene**:

### Headline Remaining Gaps (Non-Test Production Code at `39b1226b79`)

| Metric | Current Count | Assessment |
| --- | ---: | --- |
| `@effect/language-service` warnings still ungated | **40** (`apps/web`: 38 server + 2 sandbox; 0 client) + **326 unchecked files** in `apps/web/confect/` | `effect:diagnostics:web` runs `--severity error` only, `tsconfig.base.json` keeps `ignoreEffectWarningsInTscExitCode: true`, and `apps/web/confect/tsconfig.json` omits the plugin entirely. |
| Duplicated `localModelController.ts` + last 4 `EventEmitter`s | **2,473 LOC** duplicated (`desktop` 1,384L + `agent` 1,089L) + **4 `extends EventEmitter`** | `packages/agent/src/sidecars/{store,swarmSeedManager,supervisor,psionicManager}.ts` are the last 4 `EventEmitter` classes in the repo. |
| Wave 1 `*Unsafe` bridge calls + remaining `Effect.run*` in prod | **84 `*Unsafe` calls** + **149 `Effect.run*`** (`90P / 43S / 16F`) | Dual OO + `Context.Service` facades rely on `Ref.makeUnsafe`/`Semaphore.makeUnsafe`/`PubSub.publishUnsafe`/`Deferred.doneUnsafe` and mid-stack `Effect.run*` (`HttpSidecarSupervisor` 18, `qwen4-viz` 8, `antigravityAcpRunner` 7, `world-manager` 6, `SessionStream` 5). |
| Non-test files with plain classes & **zero `effect` import** | **69 files** (~50 actionable after excluding explicit non-goals) | Heavily concentrated in untouched `packages/agent` subsystems (OS bridge, Agent Q delegates/RPC/events/locks, search, P2P) and `apps/desktop/src/main` (only **10%** of desktop prod files import `effect`). |
| Swallowed / empty `catch` blocks | **1,165 total** across **150 files** with ≥3 | Silent failures persist in `desktop-chat-history.ts` (17), `MobileBridge.ts` (11), `bridge-worker-proc.ts` (11), `sessionOperations.ts` (11), `remoteQwen4Client.ts` (11), `detachedRunnerClient.ts` (11), `desktopMcpStore.ts` (10), `storage.ts` (10). |
| Raw `fetch()` vs `HttpClient` | **279** vs **10** | Unstructured HTTP calls without uniform timeout/retry/error typing (`SessionCommands.ts` 36, `sarahClientController.ts` 14, `ScopedConnectorsHost.ts` 10). |
| Direct `node:fs` imports vs `FileSystem.FileSystem` | **258** vs **0** | Zero adoption of `@effect/platform` `FileSystem`; persistence tests still rely on real temp directories. |
| Raw `process.env` vs `Config.*` | **764** vs **31** | Scattered env reads (`bridge-state.ts` 42, `sourceControlRoutes.ts` 19, `ScopedConnectorStore.ts` 16, `SlackAgentService.ts` 16, `gamebuilder/server/index.ts` 16, `apps/desktop` 104). |
| Raw `JSON.parse` vs `Schema.fromJsonString` | **564** vs **15** | Unvalidated JSON decoding + `as T` assertions across wire, cache, and storage boundaries. |
| Manual `setInterval`/`setTimeout` vs `Schedule.*` | **346** vs **13** | Concentrated in `desktopSmokeRunner.ts` (20), `remoteTunnelTransport.ts` (9), `agentQTBenchSmokeE2E.ts` (9), `DesktopHostHub.ts` (7), `preview-manager.ts` (6). |
| `Effect.gen` vs `Effect.fn` | **2,750** vs **132** | Only 4.6% of Effect functions carry automatic `Effect.fn` call-site tracing spans. |
| `console.*` vs `Effect.log*` in prod code | **294** vs **89** | Unstructured `console.log`/`warn`/`error` calls bypass Effect's `Logger` and log annotations. |

---

## 2. Workspace Breakdown by Area (`39b1226b79`)

| Area | All Files (`effect`) | Prod Files (`effect`) | Total LOC | Plain Classes (prod) | `async` | `new Promise` | `try/catch` | `throw new` | `runP/S/F` (prod) | `fetch` | `node:fs` | `child_proc` | `process.env` | `JSON.parse` | Timers | `EventEmitter` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `apps/web` | 1,050 (804) | 760 (552) | 589,846 | 32 | 700 | 124 | 1,286 | 906 | 55/9/9 | 221 | 91 | 43 | 510 | 274 | 182 | 0 |
| `packages/agent` | 240 (73) | 186 (60) | 130,905 | **64** | 515 | 88 | 719 | 348 | 20/11/5 | 15 | 101 | 42 | 118 | 119 | 66 | **4** |
| `packages/shared` | 170 (80) | 146 (76) | 88,683 | 8 | 11 | 1 | 200 | 222 | 0/0/0 | 0 | 2 | 0 | 4 | 73 | 5 | 0 |
| `packages/ui` | 394 (219) | 349 (200) | 79,215 | 3 | 16 | 3 | 62 | 24 | 0/0/0 | 1 | 0 | 0 | 1 | 11 | 2 | 0 |
| `apps/desktop` | 157 (13) | 118 (**12**) | 57,492 | **20** | 279 | 67 | 293 | 100 | 0/0/1 | 11 | 53 | 19 | 104 | 36 | 71 | 0 |
| `packages/effect-3d` | 48 (31) | 41 (24) | 32,905 | 10 | 5 | 0 | 13 | 14 | 10/10/1 | 0 | 1 | 0 | 0 | 2 | 3 | 0 |
| `apps/gamebuilder` | 44 (25) | 34 (22) | 23,206 | 23 | 182 | 17 | 96 | 33 | 4/10/0 | 31 | 4 | 0 | 24 | 24 | 8 | 0 |
| `packages/worlds` | 21 (14) | 17 (10) | 8,014 | 4 | 0 | 0 | 8 | 12 | 0/0/0 | 0 | 0 | 0 | 0 | 13 | 0 | 0 |
| `packages/effect-acp` | 14 (9) | 12 (7) | 5,369 | 1 | 7 | 4 | 20 | 11 | 0/0/0 | 0 | 0 | 1 | 2 | 2 | 8 | 0 |
| `packages/voice` | 11 (4) | 10 (3) | 4,273 | 3 | 16 | 1 | 26 | 12 | 1/3/0 | 0 | 0 | 0 | 0 | 4 | 1 | 0 |
| `scripts` | 12 (1) | 8 (0) | 3,974 | 11 | 0 | 0 | 8 | 2 | 0/0/0 | 0 | 6 | 2 | 1 | 6 | 0 | 0 |

### `@effect/language-service` Warning-Level Audit (`--severity warning,error`)

| Project | Files Checked | Errors | Warnings | Status & Action |
| --- | ---: | ---: | ---: | --- |
| `packages/{shared,ui,agent,effect-acp,effect-3d,worlds,voice}` | 843 | 0 | **0** | Clean; gated on `warning,error` |
| `apps/gamebuilder/tsconfig.json` | 44 | 0 | **0** | Clean; gated on `warning,error` |
| `apps/desktop/tsconfig.node.json` | 156 | 0 | **0** | Clean; gated on `warning,error` |
| `apps/web/tsconfig.client.json` | 196 | 0 | **0** | Clean — ready to upgrade to `--severity warning,error` immediately |
| `apps/web/tsconfig.sandbox.json` | 24 | 0 | **2** | 2× `globalErrorInEffectFailure` in `src/sandbox/acp-sandbox-driver.ts` |
| `apps/web/tsconfig.server.json` | 218 | 0 | **38** | 14× `unknownInEffectCatch`, 14× `globalErrorInEffectFailure`, 10× `globalErrorInEffectCatch` across 13 files |
| `apps/web/confect/tsconfig.json` | **0 / 326** | — | — | **Missing plugin** — 326 Effect/Confect files completely unchecked |

Exact 14 files holding all 40 remaining `apps/web` warnings:
- `apps/web/src/server/routes/inferenceRoutes.ts` (**10**)
- `apps/web/src/server/routes/proAudioRoutes.ts` (**5**)
- `apps/web/src/server/routes/stripeCreditsRoutes.ts` (**4**)
- `apps/web/src/server/GitPushHookGuard.ts` (**3**)
- `apps/web/src/server/slack/SlackTurnBridge.ts` (**3**)
- `apps/web/src/sandbox/acp-sandbox-driver.ts` (**2**)
- `apps/web/src/server/RateLimitService.ts` (**2**)
- `apps/web/src/server/SyncTokenService.ts` (**2**)
- `apps/web/src/server/routes/diagnosticsRoutes.ts` (**2**)
- `apps/web/src/server/routes/updateRoutes.ts` (**2**)
- `apps/web/src/server/slack/SlackEventProcessor.ts` (**2**)
- `apps/web/src/server/AcpRegistryService.ts` (**1**)
- `apps/web/src/server/ManagedPolicy.ts` (**1**)
- `apps/web/src/server/session/sessionWorkerSupervisor.ts` (**1**)

---

## 3. Prioritized Wave 2 Refactoring Roadmap

### W2-P0 — Highest Immediate Leverage (Tighten Gates, Remove Duplication & Facade Leaks)

#### W2-P0.1 — Clear All 40 `apps/web` Warnings, Flip `ignoreEffectWarningsInTscExitCode: false`, and Enable `apps/web/confect/`
- **Files:** The 14 files listed above + `tsconfig.base.json` + `package.json` + `apps/web/confect/tsconfig.json` + `apps/desktop/tsconfig.web.json`.
- **Smells:**
  - All 40 warnings in `apps/web` are untyped/global-`Error` failures (`unknownInEffectCatch`, `globalErrorInEffectFailure`, `globalErrorInEffectCatch`) that slip past `--severity error`.
  - `apps/web/confect/` contains 326 Effect-based Convex/Confect files (`notifications.impl.ts` has 12 raw `try/catch`/`new Promise`, `projectWorkspace.impl.ts` has 7) that are invisible to `@effect/language-service`.
- **Effect v4 Target:**
  - Replace the 40 raw `new Error(...)` / `catch: (err) => err` occurrences with domain `Data.TaggedError` / `Schema.TaggedError` types.
  - Upgrade `effect:diagnostics:web` from `--severity error` to `--severity warning,error` and flip `ignoreEffectWarningsInTscExitCode: false` in `tsconfig.base.json` and `apps/desktop/tsconfig.node.json`.
  - Add `@effect/language-service` to `apps/web/confect/tsconfig.json` (and `apps/desktop/tsconfig.web.json`) and add `effect:diagnostics:confect` to `pnpm effect:diagnostics`.
- **Why P0:** Highest ROI in the entire roadmap (~1–2 hours to lock the entire workspace + 326 Confect files to zero warnings permanently).

#### W2-P0.2 — Deduplicate `localModelController.ts` (2,473L), Eliminate the Last 4 `EventEmitter`s, and Clean `HttpSidecarSupervisor`
- **Files:**
  - **Duplicated controllers:** `apps/desktop/src/main/psionic/localModelController.ts` (1,384L) **and** `packages/agent/src/sidecars/localModelController.ts` (1,089L)
  - **Last 4 `EventEmitter` classes:** `packages/agent/src/sidecars/store.ts` (1,495L), `swarmSeedManager.ts` (850L), `supervisor.ts` (576L), `psionicManager.ts` (443L)
  - **Heavy sidecar escape hatches & untouched supervisors:** `packages/agent/src/sidecars/HttpSidecarSupervisor.ts` (910L — **18 `Effect.run*`** calls: `9P/8S/1F`), `olmicroLayer2Sidecars.ts` (1,425L — `OlmicroShadowSidecarCoordinator`, `LocalSidecarRouter`), `swarmOperations.ts` (1,255L — `SwarmTransferSupervisor`, 10 empty catches), `chatTemplateOverrides.ts` (358L), `modelProfileStore.ts` (293L).
- **Smells:**
  - Two near-parallel `localModelController.ts` files (2,473 combined LOC) drift across Desktop and CLI/agent hosts.
  - `EventEmitter` subclasses still emit untyped events without backpressure or fiber cleanup, while `HttpSidecarSupervisor.ts` calls `Effect.runPromise`/`Effect.runSync` 18 times internally.
- **Effect v4 Target:**
  - Unify `localModelController.ts` into `packages/agent/src/sidecars/` with a thin Electron host adapter in `apps/desktop`.
  - Replace the 4 `extends EventEmitter` bases with `PubSub` / `SubscriptionRef` streams (providing a tiny `.on()` adapter only where external callers still subscribe imperatively).
  - Rewrite `HttpSidecarSupervisor` internals as native `Effect.fn` methods (removing the 18 internal `Effect.run*` calls) and convert `OlmicroShadowSidecarCoordinator`, `LocalSidecarRouter`, and `SwarmTransferSupervisor` to scoped `Context.Service` + `Layer.effect`.

#### W2-P0.3 — Collapse Wave 1 Dual-API / `*Unsafe` Bridge Debt & Remaining Mid-Stack `Effect.run*` Hotspots
- **Files:**
  - **`*Unsafe` bridge hotspots (84 calls total):** `apps/web/src/sandbox/preview-chromium-host.ts` (12), `apps/web/src/server/workflows/WorkflowPrimitives.ts` (8), `packages/agent/src/mcp/sessionMcpHost.ts` (8), `apps/web/src/acp/capabilities/elicitation.ts` (6), `apps/web/src/client/services/AppConvexSync.ts` (6), `packages/voice/src/client.ts` (6), `apps/web/src/sandbox/acp-sandbox-driver.ts` (5), `packages/agent/src/delegates/antigravityAcpRunner.ts` (5), `packages/effect-acp/src/transports/http.ts` (5), `apps/web/src/server/Auth.ts` (4), `DesktopPairingStore.ts` (3), `HttpSidecarSupervisor.ts` (3).
  - **Remaining mid-stack `Effect.run*` hotspots:** `apps/web/src/client/qwen4-viz/index.ts` (`2P/6S`), `packages/agent/src/delegates/antigravityAcpRunner.ts` (`6P/1F`), `apps/web/src/sandbox/opencode-worker-cli.ts` (`6P`), `apps/gamebuilder/src/server/world-manager.ts` (`2P/4S`) & `client-session.ts` (`5S`), `apps/web/src/client/queries/SessionStream.ts` (`5P`), `apps/web/src/client/queries/TeamDocsQueries.ts` (`2P/2F`), `apps/web/src/mcp/ProgressiveGateway.ts` (`4P`), `apps/web/src/sandbox/acp-sandbox-driver.ts` (`4P`), `packages/effect-3d/examples/showcase-scene.tsx` (`6P/6S`).
- **Smells:**
  - Wave 1 preserved imperative class APIs by allocating `Ref.makeUnsafe` / `Semaphore.makeUnsafe` / `PubSub.publishUnsafe` / `Deferred.doneUnsafe` synchronously inside constructors and calling `Effect.runPromise` inside wrapper methods. While safe as a transition step, it prevents full `Layer` composition, hides fiber supervision, and duplicates surface area.
- **Effect v4 Target:**
  - Migrate internal callers (`SessionStream`, `TeamDocsQueries`, `ProgressiveGateway`, `qwen4-viz`, `opencode-worker-cli`, `world-manager`) onto `ManagedRuntime` or direct `Effect.gen` composition so `*Unsafe` constructors and mid-stack `Effect.run*` calls disappear from business logic and remain only at true outer process/UI boundaries.

---

### W2-P1 — High Impact (Untouched Subsystems & Silent Error Swallowing)

#### W2-P1.1 — Convert Remaining Non-Effect `packages/agent` Subsystems & Shared Caches
- **Files (all currently 0% `effect`):**
  - **OpenAgents OS & Remote Execution:** `packages/agent/src/os/openagentsOsBridge.ts` (1,138L — `OpenAgentsOsSignerClient`, `OpenAgentsOsCompositorClient`, `OpenAgentsOsVmmClient`), `q/remoteQwen4Client.ts` (1,122L — 11 empty catches), `q/remoteExecutionWorld.ts` (879L — `RemoteHostTailnetRpcClient`), `q/programmaticClient.ts` (846L — `AgentQClient`), `q/utpPeer.ts` (405L), `p2p/transferCoordinator.ts` (178L), `p2p/addressLookup.ts` (56L).
  - **Agent Q Orchestration & Guards:** `q/delegates/sovereignDelegates.ts` (1,063L — `QSovereignDelegateOrchestrator`, `QSovereignDelegateCommander`), `q/tbench/tbenchCoordinator.ts` (727L), `q/stepZeroAndGuards.ts` (573L), `q/lora/rank8LoraAndQuarantine.ts` (483L), `q/fastpath/{router,telemetryStore}.ts` (465L + 238L), `q/events.ts` (`QEventBus`, 329L), `q/spine.ts` (`QBootstrapSpine`, 266L).
  - **Harness, Sandbox & Persistence:** `conversationSearch.ts` (1,032L), `checkpoints/checkpointLane.ts` (663L), `delegates/antigravityAuth.ts` (`AntigravityQuotaCache`, `AutoResumeAfterUsageLimitScheduler`, 659L), `verifiedMemory.ts` (619L), `agentStores.ts` (617L), `speculativeCompaction.ts` (584L), `harness/locksAndBudget.ts` (`FileOperationLockManager`, 385L), `runner/sessionEventOutbox.ts` (341L), `harness/worktreeScriptGate.ts` (307L), `sandbox/shellOutputWatchdog.ts` (233L).
  - **Shared Cache:** `packages/shared/src/antigravity-acp-helpers.ts` (1,378L — `AntigravityConfigOptionsCache`).
- **Effect v4 Target:**
  - Replace `FileOperationLockManager` with `Semaphore`, `QEventBus` with `PubSub`, `AntigravityQuotaCache` & `AntigravityConfigOptionsCache` with `Cache.make`, `AutoResumeAfterUsageLimitScheduler` & `ShellOutputWatchdog` with `Schedule` + scoped `Fiber`s, and wrap the OS/remote/P2P/search/outbox/checkpoint clients in `Context.Service` + `Layer.effect` with `Schema.TaggedError`.

#### W2-P1.2 — Deepen `apps/desktop/src/main` Effect Adoption (Currently 12 / 118 Prod Files = 10%)
- **Files:**
  - **Persistence & Sync:** `apps/desktop/src/main/storage.ts` (1,485L — 10 empty catches), `localProjectsStore.ts`, `localTranscriptsStore.ts`, `localSyncPromoter.ts`.
  - **Security & MCP Bridges:** `computer-use/computerUseGate.ts` (518L — `NativeComputerUseConsentRegistry`, `OutOfProcessComputerUseHelper`), `mcp/proInteractionResumeBridge.ts` (281L), `mcp/mcpAppProtocol.ts` (247L).
  - **Desktop Psionic & App Controllers:** `psionic/agentQSplitRouter.ts` (519L), `psionic/desktopHostSwarmSync.ts` (502L), `psionic/qwen4-telemetry-hub.ts` (397L), `updater.ts`, `gamebuilderBridge.ts`.
  - **Smoke Runners:** `smoke/desktopSmokeRunner.ts` (1,098L — **21 `new Promise`**, **20 timers**), `smoke/agentQTBenchSmokeE2E.ts` (845L — **9 timers**).
- **Effect v4 Target:**
  - Register `DesktopStoreService`, `LocalProjectsStoreService`, `LocalTranscriptsStoreService`, `ComputerUseGateService`, `DesktopMcpAppRegistryService`, `AgentQSplitRouterService`, `DesktopHostSwarmSyncService`, and `Qwen4TelemetryHubService` in the root Electron `ManagedRuntime` (`mainRuntime.ts`) with `Effect.acquireRelease` teardown.
  - Replace the 29 polling timers and 21 `new Promise` wrappers in the desktop smoke runners with `Schedule.spaced` + `Effect.timeoutOption` so smoke suites never hang or leak timers.

#### W2-P1.3 — Eliminate Swallowed Empty `catch` Blocks Across Critical Bridges, Sandboxes & Stores
- **Scope:** **1,165 empty/swallowed `catch` blocks** across **150 non-test files** with ≥3 occurrences.
- **Top 15 Hotspots:**
  1. `packages/shared/src/node/desktop-chat-history.ts` (**17**)
  2. `apps/web/src/client/services/MobileBridge.ts` (**11**)
  3. `apps/web/src/sandbox/bridge-worker-proc.ts` (**11**)
  4. `packages/agent/src/engine/sessionOperations.ts` (**11**)
  5. `packages/agent/src/q/remoteQwen4Client.ts` (**11**)
  6. `packages/agent/src/runner/detachedRunnerClient.ts` (**11**)
  7. `apps/web/src/sandbox/bridge-git-hydration.ts` (**10**)
  8. `packages/agent/src/sidecars/store.ts` (**10**)
  9. `packages/agent/src/sidecars/storeIo.ts` (**10**)
  10. `packages/agent/src/sidecars/swarmOperations.ts` (**10**)
  11. `packages/agent/src/workspaceIndex.ts` (**10**)
  12. `apps/desktop/src/main/mcp/desktopMcpStore.ts` (**10**)
  13. `apps/desktop/src/main/storage.ts` (**10**)
  14. `apps/web/src/client/services/VoiceService.ts` (**9**)
  15. `apps/web/src/sandbox/provider-drivers.ts` (**9**) & `packages/agent/src/sandbox/hostShellSandbox.ts` (**9**) & `apps/desktop/src/main/psionic/qwen4-local.ts` (**9**)
- **Effect v4 Target:** Replace silent `catch {}` with `Effect.catchTag`, `Effect.tapError((e) => Effect.logDebug/logWarning(...))` + `Effect.option`, or explicit tagged recovery helpers — zero silent failure drops on persistence, bridge IPC, or subprocess cleanup.

---

### W2-P2 — Medium-High Impact (`@effect/platform` Infrastructure & Remaining Web Controllers)

#### W2-P2.1 — Adopt `@effect/platform` `HttpClient` Across Client & Server Fetch Hotspots
- **Gap:** **279 raw `fetch()` calls** vs **10 `HttpClient` uses** in prod code.
- **Top Hotspots:**
  - `apps/web/src/client/commands/SessionCommands.ts` (**36** raw `fetch()` in a 3,641L file)
  - `apps/web/src/client/pages/sarahClientController.ts` (**14** raw `fetch()` + `SarahFunnelClientController` plain class)
  - `apps/web/src/client/components/ScopedConnectorsHost.ts` (**10** raw `fetch()`)
  - `apps/gamebuilder/src/web/session-types.ts` (**10** raw `fetch()`)
  - Server upstream adapters across `apps/web/src/server/*` (GitHub, Stripe, WorkOS, Convex, Slack, Google KMS)
- **Effect v4 Target:** Provide a shared `ApiHttpClient` `Layer` built on `HttpClient` with default timeout (`Effect.timeout`), transient `5xx`/network retries (`Schedule.exponential`), `Schema` JSON response decoding, and deterministic test mocking via a test `HttpClient` layer (eliminating global `fetch` monkey-patching in tests).

#### W2-P2.2 — Centralize Env Configuration via Effect `Config` / `Config.Redacted`
- **Gap:** **764 `process.env` reads** vs **31 `Config.*` calls** in prod code.
- **Top Hotspots:**
  - `apps/web/src/sandbox/bridge-state.ts` (**42** `process.env` reads)
  - `apps/web/src/server/routes/sourceControlRoutes.ts` (**19**)
  - `apps/web/src/server/connectors/ScopedConnectorStore.ts` (**16**)
  - `apps/web/src/server/slack/SlackAgentService.ts` (**16**)
  - `apps/gamebuilder/src/server/index.ts` (**16**)
  - `apps/web/src/server/WorkspaceFunctionService.ts` (**12**)
  - `apps/desktop/src/main/*` (**104** across desktop main)
- **Effect v4 Target:** Introduce typed domain `Config` modules (`SandboxBridgeConfig`, `ServerRoutesConfig`, `SlackConfig`, `GameBuilderServerConfig`, `DesktopMainConfig`) using `Config.String`, `Config.Integer`, `Config.Boolean`, `Config.Redacted` (for all API keys/secrets/tokens), and `Config.withDefault`, validated fail-fast at `Layer` construction time.

#### W2-P2.3 — Introduce `@effect/platform` `FileSystem.FileSystem` at Testable Persistence Boundaries
- **Gap:** **0 uses of `FileSystem.FileSystem`** vs **258 direct `node:fs` imports** (`packages/agent` 101, `apps/web` 91, `apps/desktop` 53).
- **Effect v4 Target:** Adopt `FileSystem.FileSystem` + `Path.Path` (via `@effect/platform-node`'s `NodeFileSystem.layer` / `NodePath.layer`) in pure-TS stores that currently perform ad-hoc disk I/O (`packages/agent/src/{agentStores,verifiedMemory,conversationSearch,workspaceIndex,sidecars/storeIo}.ts`, `apps/web/src/server/substrateSqliteStore.ts`, `apps/desktop/src/main/state.ts`) so tests can run cleanly against in-memory `FileSystem` layers without temp-directory leaks.

#### W2-P2.4 — Convert Remaining `apps/web` Imperative Controllers, Timers & Confect Edge Cases
- **Files:**
  - `apps/web/src/server/DesktopHostHub.ts` (3,580L — **7 timers**, imperative connection/heartbeat maps → `FiberMap` + `Schedule.fixed` + `PubSub`)
  - `apps/web/src/client/pages/SettingsPage.ts` (2,077L — `LocalMicLoopbackController` → scoped `Effect.acquireRelease` WebAudio service; 8 empty catches)
  - `apps/web/src/client/pages/sarahClientController.ts` (881L — `SarahFunnelClientController` → `Context.Service` + `HttpClient`)
  - `apps/web/src/client/services/LocalCache.ts` (871L — **8 `new Promise`** IndexedDB wrappers → `Effect.callback` with abort/cleanup)
  - `apps/web/src/server/substrateSqliteStore.ts` (254L — `PersistedMap`, `PersistedSet` → `Context.Service` + `Ref`)
  - `apps/web/confect/notifications.impl.ts` (12 raw `try/catch`/`new Promise`) & `apps/web/confect/projectWorkspace.impl.ts` (7)

---

### W2-P3 — Incremental Workspace Hygiene (Ongoing Standards)

1. **`Schema.fromJsonString` at All JSON Boundaries (`564` `JSON.parse` vs `15`):** Prioritize untrusted wire/IPC/webhook/storage payloads across `apps/web/src/server/routes/*`, `apps/web/src/sandbox/*`, `packages/agent/src/*`, and `packages/shared/src/*`.
2. **`Effect.fn` Span Coverage (`2,750` `Effect.gen` vs `132` `Effect.fn`):** Adopt `Effect.fn("Service.method")` across `apps/web/src/server/*` services and `apps/web/confect/*` handlers for unified call-site traces and OpenTelemetry spans.
3. **Structured Logging (`294` `console.*` vs `89` `Effect.log*`):** Replace `console.log`/`warn`/`error` inside Effect services and routes with `Effect.logInfo`/`logWarning`/`logError` + `Effect.annotateLogs` (preserving `console.*` only in standalone CLI/script stdout output).
4. **Remaining 2 Plain `extends Error` Classes:** Migrate `DevSeedFixtureForbiddenError` (`apps/web/src/server/devSeedFixtureHelpers.ts`) to `Data.TaggedError` (leave `DocumentExtractionError` in zero-dep `documentTextWorker.mjs` plain).

---

## 4. Explicit Non-Goals (Keep Plain)

Do **not** convert these classes to Effect services:
- **Pure synchronous crypto/hashing/CRDT/text engines:** `Sha256`, `Sha3Sponge`, `StreamingSpeechChunker`, `E2eeCollabDoc`, `InMemoryEncryptedOutboxStorage` / `EncryptedOfflineOutboxCore` pure core, `SlackHandleAliasMap`.
- **Real-time 3D/game/physics hot loops:** `StrokeBufferWriter`, `SpatialHashGrid3D`, `SeededRng`, `FixedClock`, `TelemetryRingBuffer`, `ClientPredictionEngine`, `RemoteInterpolationBuffer`, `OptimisticPieceTracker`, `UnifiedControls`.
- **Synchronous DFAs / loop guards:** `Qwen4XmlToolDfa`, `SingleMessageLoopDetector`, `QSlotRegistry`.
- **Web platform / DOM / zero-dep worker contracts:** `OaPcmCaptureProcessor` & `OaDictationPcmProcessor` (`extends AudioWorkletProcessor`), `DocImageView` & `DocBubble` (ProseMirror `NodeView`), `documentTextWorker.mjs`, standalone `apps/web/public/*.{mjs,cjs}`, and standalone benchmark/eval scripts (`scripts/*`, `apps/web/scripts/*`).

---

## 5. Recommended Wave 2 Execution Order

| Wave | Items | Effort | Verification Gate |
| --- | --- | --- | --- |
| **Wave 2A** | `W2-P0.1` (40 web warnings + `ignoreEffectWarningsInTscExitCode: false` + `confect` diagnostics) | Small | `pnpm check && pnpm effect:diagnostics` (zero errors AND zero warnings across all projects incl. `confect`) |
| **Wave 2B** | `W2-P0.2` (dedupe `localModelController.ts`, last 4 `EventEmitter`s, `HttpSidecarSupervisor` 18 `run*`) + `W2-P0.3` (collapse `*Unsafe` & remaining mid-stack `Effect.run*`) | Medium–Large | `pnpm check:packages && pnpm test:packages && pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test && pnpm --dir apps/web verify` |
| **Wave 2C** | `W2-P1.1` (untouched `packages/agent` subsystems) + `W2-P1.2` (`apps/desktop` remaining stores/bridges/smoke runners) + `W2-P1.3` (top 15 swallowed-catch hotspots) | Large | Full package/desktop/web checks + real packaged Electron smoke launch/quit |
| **Wave 2D** | `W2-P2.1` (`HttpClient`) + `W2-P2.2` (`Config`) + `W2-P2.3` (`FileSystem`) + `W2-P2.4` (`DesktopHostHub`, `LocalMicLoopbackController`, `LocalCache`, `confect`) + `W2-P3` hygiene | Incremental | `pnpm verify` + Wave 2 metrics receipt in `docs/audits/` |
