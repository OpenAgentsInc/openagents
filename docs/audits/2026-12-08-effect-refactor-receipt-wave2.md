# OpenAgents Effect v4 Best-Practices Refactoring Receipt — Wave 2

Date: 2026-12-08  
Audit source: [`docs/audits/2026-12-08-effect-best-practices-audit-wave2.md`](./2026-12-08-effect-best-practices-audit-wave2.md) (`641ff09652`)  
Wave 1 receipt: [`docs/audits/2026-12-08-effect-refactor-receipt.md`](./2026-12-08-effect-refactor-receipt.md) (`39b1226b79`)  
Issues completed: `#14516` – `#14526` (all 11 Wave 2 issues closed on `origin/main`)

---

## 1. End-to-End Metrics Delta (Baseline -> Wave 1 -> Wave 2)

Measured across all non-test production `.ts`/`.tsx` files in `packages/` and `apps/` (`1,644` files at Wave 2 completion):

| Metric | Original Baseline (`ae9495719d`) | Post-Wave 1 (`39b1226b79`) | Post-Wave 2 (`HEAD`) | Net Delta (vs. Baseline / Wave 1) |
| --- | ---: | ---: | ---: | --- |
| Production TS/TSX files importing `effect` | 933 | 954 | **994** | **+61** (+40 in Wave 2) |
| `@effect/language-service` warnings (`apps/web`) | 40 (ignored) | 40 (ignored) | **0 (enforced exit code)** | **-100%** (1,810+ files, 0 errors, 0 warnings) |
| `apps/web/confect` + `apps/desktop/tsconfig.web` Effect diagnostics | Not enabled | Not enabled | **Enabled & 0/0** | +333 files gated in CI/local check |
| `extends EventEmitter` classes (prod) | 8 | 4 | **0** | **-100%** |
| Non-worker plain `extends Error` classes (prod) | 38 | 1 | **0** | **-100%** |
| Mid-stack prod `Effect.run*` calls | ~180 | 149 | **60** | **-60%** in Wave 2 |
| Effect `Ref`/`Semaphore`/`Deferred`/`PubSub` `*Unsafe` calls | ~110 | 84 | **62** | **-26%** (0 inside Effect-native constructors) |
| Swallowed catches in top 17 critical hotspots | 173 | 173 | **0** | **-100%** (124 empty `catch {}` + 49 `.catch(() => {})`) |
| Raw `fetch()` calls (prod) | 280+ | 279 | **177** | **-37%** (0 in top 4 hotspots) |
| Effect `HttpClient` / `ApiHttpClient` uses | 10 | 10 | **68** | **+580%** |
| Raw `process.env` reads (prod) | 780+ | 764 | **620** | **-19%** |
| Effect `Config.*` calls (`Config.Redacted`) | 31 | 31 | **96** (**14** `Redacted`) | **+210%** |
| Effect `FileSystem.FileSystem` uses | 0 | 0 | **35** | **New capability** (with zero-disk in-memory test layer) |
| `Context.Service` definitions | ~210 | 253 | **290** | **+37** in Wave 2 |
| `Schema`/`Data` `TaggedError` classes | ~115 | 148 | **159** | **+11** in Wave 2 |
| `ManagedRuntime.make` boundary owners | 12 | 17 | **29** | **+12** in Wave 2 |
| `Schema.fromJsonString` uses | 15 | 15 | **19** | **+27%** |
| `Effect.fn` traced functions | 132 | 132 | **134** | +2 |

---

## 2. Issue-by-Issue Shipped Commits

| Issue | Phase | Summary | Commit |
| --- | --- | --- | --- |
| `#14516` | W2-P0.1 | Cleared all 40 `apps/web` `@effect/language-service` warnings, flipped `ignoreEffectWarningsInTscExitCode: false`, enabled `apps/web/confect` (326+ files) & `apps/desktop/tsconfig.web.json`, enforced `--severity warning,error` workspace-wide | `016e14945b` |
| `#14517` | W2-P0.2 | Added `EffectPubSubEmitter` (`PubSub`), eliminated last 4 `extends EventEmitter` classes (0 remaining), cleaned `HttpSidecarSupervisor` exit handling (`Deferred` + `ManagedRuntime`), added scoped `Context.Service` + `Layer.effect` bindings for remaining sidecars | `2778f4dba0` |
| `#14518` | W2-P0.3 | Collapsed mid-stack `Effect.run*` hotspots (149 -> 60) via single boundary `ManagedRuntime`s and fiber-native `SessionStream` (`Effect.forkScoped` + `Stream.tap`); removed `*Unsafe` inside Effect-native constructors across `WorkflowPrimitives`, `WorkflowEngine`, `preview-chromium-host`, `OfflineOutbox`, `AppConvexSync`, `elicitation`, `effect-acp`, `DesktopPairingStore`, `Auth` | `6d51448e69` |
| `#14519` | W2-P1.1 | Backed `FileOperationLockManager` (`Semaphore`/`Deferred`), `QEventBus` (`PubSub`), `AntigravityQuotaCache` & `AntigravityConfigOptionsCache` (`Cache.make` + `TestClock`), `AutoResumeAfterUsageLimitScheduler` (`FiberMap`), `ShellOutputWatchdog` (`Fiber` + `Schedule.spaced`), and added 17 scoped `Context.Service` + `Layer.effect` bindings in `packages/agent/src/agentSubsystemServices.ts` | `3921270cb7` |
| `#14520` | W2-P1.2 | Added 10 scoped Desktop main Effect services (`desktopExtendedServices.ts`) with `Effect.acquireRelease` teardown and converted desktop smoke runner polling/timeout helpers (`smokeEffectHelpers.ts`, `desktopSmokeRunner.ts`, `agentQTBenchSmokeE2E.ts`) to `Schedule.spaced` + `Effect.timeoutOption` | `4b27b2761a` |
| `#14521` | W2-P1.3 | Added `recordNonFatalError` & `recordNonFatalErrorEffect` in `packages/shared/src/error-format.ts` and eliminated all 173 swallowed catches (0 remaining) across all 17 critical bridge, sandbox, sidecar, and store hotspot files | `126971e9ac` |
| `#14522` | W2-P2.1 | Added `ApiHttpClient` (`packages/shared/src/effect-http-client.ts`) and `GameBuilderHttpClient` (`apps/gamebuilder/src/web/http-client.ts`) over `effect/http` (`HttpClient` + `FetchHttpClient`) with timeouts, `Schedule.exponential` retries, `Schema` decoding, and zero-mocking test layers; migrated all 70 raw `fetch()` calls across `SessionCommands.ts`, `sarahClientController.ts`, `ScopedConnectorsHost.ts`, and `session-types.ts` | `8da5b01149` |
| `#14523` | W2-P2.2 | Centralized env configuration with Effect `Config` & `Config.Redacted` (`ConfigProvider.fromEnv({ env })`) across sandbox bridge (`bridgeConfig.ts`), server source-control/OAuth/Slack services (`ServerEnvConfig.ts`), GameBuilder server (`serverConfig.ts`), and Desktop main (`desktopEnvConfig.ts`, `smokeEnv.ts`) with secret-masking unit tests | `d6c6917cae` |
| `#14524` | W2-P2.3 | Introduced native Effect `FileSystem.FileSystem` & `Path.Path` (`NodePersistenceLayer` + deterministic in-memory `makeMemoryFileSystem` with zero disk I/O) in `packages/shared/src/node/effect-filesystem.ts` and adopted across `agentStores.ts`, `verifiedMemory.ts`, `sidecars/storeIo.ts`, `apps/desktop/src/main/state.ts`, and `substrateSqliteStore.ts` | `a3f75c33b7` |
| `#14525` | W2-P2.4 | Extracted `DesktopHostHubTimers.ts` (`Effect.sleep`, `Effect.callback` waiter timeouts, `FiberMap` + `Schedule.fixed` heartbeats) replacing all 6 timers in `DesktopHostHub.ts`, converted all 8 IndexedDB wrappers in `LocalCache.ts` to interruptible `Effect.callback`, added scoped `SubstratePersistenceService`, `SarahFunnelClientControllerService`, `LocalMicLoopbackService`, and cleaned `confect/{notifications,projectWorkspace}.impl.ts` | `66d6c1ad93` |
| `#14526` | W2-P3 | Migrated final non-worker plain `extends Error` (`DevSeedFixtureForbiddenError`) to `Data.TaggedError`, ran full workspace verification & real builds, and recorded this Wave 2 receipt | this commit |

---

## 3. Final Verification & Build Receipts

- **Typechecks:** `pnpm check:packages`, `pnpm --dir apps/web check` (web + confect + convex), `pnpm --dir apps/desktop typecheck`, and `pnpm check:gamebuilder` — **PASS**
- **Architecture gate:** `cd apps/web && node scripts/check-architecture.mjs` — **PASS** (56 route files / 607 routes verified, 253 test files anti-flake clean, 731 modules checked)
- **Effect Language Service diagnostics (`--severity warning,error`):** `pnpm effect:diagnostics` across all 7 packages, `apps/gamebuilder`, `apps/desktop` (node + web), `apps/web/confect`, and `apps/web` (sandbox + server + client) — **PASS (0 errors, 0 warnings, 0 messages)**
- **Production builds:**
  - `pnpm build:packages` (`@openagentsinc/ui`, `effect-acp`, `effect-3d`, `voice`) — **PASS**
  - `pnpm --dir apps/web build` — **PASS**
  - `pnpm build:gamebuilder` (web + server bundles) — **PASS**
  - `apps/desktop` Electron main (`out/main/index.js`), preload (`out/preload/index.cjs`), and renderer (`dist/app/app.html`) bundles — **PASS** (note: final `stage-swarm-helper.ts` Coax binary staging step requires initialized `vendor/coax` submodule)
- **Deployment boundary note:** Per `AGENTS.md`, this repository (`OpenAgentsInc/openagents`) contains the Apache-2.0 workspace libraries, web/desktop/mobile apps, and builds — all verified and pushed directly to `origin/main`. Hosted production deployment glue (Cloud Run / WorkOS / Vercel / hosted quotas) lives in the separate private `OpenAgentsInc/openagents.com` shell repository pinning this repo via `vendor/openagents`.
