# Effect v4 Refactoring Follow-Up Metrics Receipt

- **Date:** 2026-12-08
- **Baseline Audit:** [docs/audits/2026-12-08-effect-best-practices-audit.md](./2026-12-08-effect-best-practices-audit.md) (baseline commit `ae9495719d`)
- **Completion Scope:** Issues `#14499` through `#14511` (Waves 1–4, 13 issues completed in priority order)

---

## 1. Before / After Workspace Metrics (Non-Test Production Code)

| Indicator | Baseline (`ae9495719d`) | Post-Wave-4 (`HEAD`) | Delta |
| --- | ---: | ---: | --- |
| `Effect.fn` traced functions | `0` | **`132`** | `+132` |
| `Config.*` typed env parsers (incl. `Config.Redacted`) | `0` | **`31`** | `+31` |
| `Schema.fromJsonString` JSON decoders | `11` | **`13`** | `+2` (new boundaries in E2EE ledger, sandbox session meta, desktop dictation) |
| `Semaphore.make*` concurrency primitives | `0` | **`5`** | `+5` |
| `Cache.make*` bounded TTL caches | `0` | **`4`** | `+4` |
| `SubscriptionRef.make` reactive state streams | `0` | **`1`** | `+1` |
| `FiberMap.make` keyed background fiber supervision | `0` | **`2`** | `+2` |
| `Schedule.{exponential,spaced,fixed,recurs}` | `8` | **`13`** | `+5` |
| `ManagedRuntime.make` boundary runtimes | `4` | **`11`** | `+7` |
| `Layer.effect` scoped/effectful layers | `83` | **`151`** | `+68` |
| `Context.Service` definitions | `165` | **`179`** | `+14` |
| Idiomatic Effect `TaggedError` (`Data.TaggedError` + `Schema.TaggedError`) | `35` | **`148`** | `+113` |
| Hand-rolled pseudo-tagged error classes (`class *Error { readonly _tag }`) | `56` | **`0`** | `-56` (-100%) |
| Plain `extends Error` classes (non-test TS/JS) | `19` | **`2`** | `-17` (only standalone zero-dep `documentTextWorker.mjs` & `devSeedFixtureHelpers.ts`) |
| `Effect.log*` structured log calls | — | **`89`** | Plus Effect `Logger` layer wired into Electron main `DesktopLogger` |
| `@effect/language-service` CI / `pnpm verify` enforcement | Disabled (`apps/web` OOM) | **Enforced** | **1,481 files** across 7 packages (843), `apps/gamebuilder` (44), `apps/desktop` (156), `apps/web/{sandbox,server,client}` (438) — **0 errors** |

---

## 2. Completed Issues & Commits (`origin/main`)

| Issue | Priority | Scope | Commit |
| --- | --- | --- | --- |
| `#14499` | P0.1 | Psionic model store & sidecar supervisors (`packages/agent` + `apps/desktop`) | `dbf1c7da69` |
| `#14500` | P0.2 | Eliminate mid-stack `Effect.runPromise` & manual `Scope.make` across 6 hotspots | `b2b0c8da97` |
| `#14501` | P0.3 | Core `packages/agent` runtime orchestrators (`OpenAgentsEngine`, `SessionMcpHost`, delegates, LSP, tunnel, runner) | `44f1b9219e` |
| `#14502` | P0.4 | `AppConvexSync`, `OfflineOutbox`, `E2eeDeviceManager`, `E2eeSecurityClient` | `b6d7e0e829` |
| `#14503` | P1.1 | Standardize 73 non-Effect error classes + clear 56 untyped Effect error channels | `21b7b731aa` |
| `#14504` | P1.2 | `CloudKmsProvider` & `EncryptionKeyService` (`Context.Service`, `Layer`, `Config.Redacted`, scoped DEK zeroization) | `43b8a8c839` |
| `#14505` | P1.3 | `apps/web/src/sandbox` drivers (`CdpConnection`, `LazyChromiumHost`, `SandboxConvexClient`, `StreamDeltaBatcher`, `SessionIsolation`) | `b9c708711b` |
| `#14506` | P1.4 | Enforce `@effect/language-service` diagnostics in `tsconfig.base.json`, scoped `apps/web` tsconfigs, `pnpm check`, `pnpm verify` | `c7f4769147` |
| `#14507` | P2.1 | Root `ManagedRuntime`, Effect `Logger`, `Schema.TaggedError` IPC boundary, and scoped services in `apps/desktop/src/main` | `09ab6d0d63` |
| `#14508` | P2.2 | `packages/voice` (`GeminiLiveVoiceSession`, `BrowserAudioInput`, `BrowserAudioOutput`) & client voice/dictation controllers | `efc45f983d` |
| `#14509` | P2.3 | `apps/gamebuilder` server controllers, `WorldManager` (`FiberMap`/`Schedule`/`PubSub`), & 4 notification adapter `Layer`s | `02780af05e` |
| `#14510` | P2.4 | `ConcurrencyPoolManager` (`Semaphore`/`Ref`), webhook/NIP-98/pairing/ACP caches & `TestClock` coverage | `14067d4bcd` |
| `#14511` | P3 | P3 hygiene upgrades (`Effect.fn`, `Config`, `Schema.fromJsonString`, structured logging) & this metrics receipt | *(this commit)* |

---

## 3. Explicit Non-Goals Preserved

All hot-loop, pure synchronous, Web Audio worklet, and standalone worker primitives identified in the audit remain intentionally plain:
- Sync crypto/hashing/CRDT (`Sha256`, `Sha3Sponge`, `StreamingSpeechChunker`, `E2eeCollabDoc`, `SlackHandleAliasMap`)
- 3D/simulation hot loops (`StrokeBufferWriter`, `SpatialHashGrid3D`, `SeededRng`, `FixedClock`, `TelemetryRingBuffer`, `prediction.ts`, `controls.ts`)
- DFA (`Qwen4XmlToolDfa`, `SingleMessageLoopDetector`)
- `AudioWorkletProcessor` subclasses (`OaPcmCaptureProcessor`, `OaDictationPcmProcessor`)
- ProseMirror DOM views (`DocImageView`, `DocBubble`) & standalone zero-dep worker scripts (`documentTextWorker.mjs`, `apps/web/public/*.{mjs,cjs}`)
