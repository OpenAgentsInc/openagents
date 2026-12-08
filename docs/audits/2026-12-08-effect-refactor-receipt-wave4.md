# OpenAgents Effect v4 Best-Practices Refactoring Receipt — Wave 4 (Backend/Runtime Deepening)

Date: 2026-12-08  
Wave 1 receipt: [`docs/audits/2026-12-08-effect-refactor-receipt.md`](./2026-12-08-effect-refactor-receipt.md) (`39b1226b79`)  
Wave 2 receipt: [`docs/audits/2026-12-08-effect-refactor-receipt-wave2.md`](./2026-12-08-effect-refactor-receipt-wave2.md) (`330a12eb63`)  
Wave 3 receipt: [`docs/audits/2026-12-08-effect-refactor-receipt-wave3.md`](./2026-12-08-effect-refactor-receipt-wave3.md) (`2367706d55`)  
Issues completed: `#14579` – `#14584` (all 6 Wave 4 issues closed on `origin/main`, plus `OpenAgentsInc/openagents.com` hosted shell parity `a1a5fc0155`)

> **Coordination note:** Wave 4 intentionally avoided `apps/web/src/client/**` and `packages/ui/**` so it ran in parallel with the 4-primitive UI simplification (`#14569`–`#14578`) with zero merge collisions. All `46` remaining raw `fetch()` calls and `204` of `227` remaining `*Unsafe` calls live in those client/UI layers and will drop further as `#14569`–`#14578` completes.

---

## 1. End-to-End AST Metrics Delta (Baseline -> Wave 1 -> Wave 2 -> Wave 3 -> Wave 4)

Measured via `node apps/web/scripts/check-effect-ratchet.mjs --metrics` across all non-test production `.ts`/`.tsx` files in `packages/` and `apps/` (`1,557` prod files at Post-Wave 3 `2367706d55` -> `1,593` prod files at Post-Wave 4 `HEAD`):

| Metric | Original Baseline (`ae9495719d`) | Post-Wave 2 (`330a12eb63`) | Post-Wave 3 (`2367706d55`) | Post-Wave 4 (`HEAD`, AST) | Wave 4 Delta (vs. Wave 3) | Locked Ratchet |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| Prod TS/TSX files importing `effect` | 933 | 959 / 1,514 (63.3%) | 1,019 / 1,557 (65.4%) | **1,087 / 1,593 (68.2%)** | **+68 files** (+154 vs. baseline) | — |
| `extends EventEmitter` (prod, AST) | 8 | 0 | 0 | **0** | Locked | **Hard `0`** |
| Non-worker plain `extends Error` (prod, AST) | 38 | 0 | 0 | **0** | Locked | **Hard `0`** |
| Blocking `fs.*Sync` calls (prod, AST) | ~1,300+ | 1,284 | 929 | **764** | **-165 (-17.8%)** (`-40.5%` vs. Wave 2) | `<= 764` |
| Swallowed empty catches (prod, AST) | 1,214+ | 1,041 | 735 | **574** | **-161 (-21.9%)** (`-52.7%` vs. baseline) | `<= 574` |
| Raw `fetch()` calls (prod, AST) | 280+ | 177 | 111 | **46** (`0` non-UI!) | **-65 (-58.6%)** (`-83.6%` vs. baseline) | `<= 46` |
| Raw `process.env` reads (prod, AST) | 780+ | 588 | 538 | **500** | **-38 (-7.1%)** (`-35.9%` vs. baseline) | `<= 500` |
| Direct `Effect.run*` calls (prod, AST) | ~180 | 51 | 220 | **74** | **-146 (-66.4%)** | `<= 74` |
| Effect `*Unsafe` calls (prod, AST) | ~110 | 304 | 271 | **227** (`23` non-UI) | **-44 (-16.2%)** | `<= 227` |
| Unstructured `console.*` calls (prod, AST) | 294+ | 93 | 25 | **3** | **-22 (-88.0%)** (`-99.0%` vs. Wave 1) | `<= 3` (new!) |
| Raw `setTimeout`/`setInterval` (prod, AST) | 350+ | 313 (regex) | 220 (regex) | **156** (195 regex) | **-25 regex** (AST-ratcheted) | `<= 156` (new!) |
| Manual `new Promise(...)` (prod, AST) | 300+ | 236 (regex) | 169 (regex) | **114** (148 regex) | **-21 regex** (AST-ratcheted) | `<= 114` (new!) |
| `Schema.fromJsonString` uses | 15 | 19 | 19 | **98** | **+79 (+416%)** | — |
| `Effect.fn` traced functions | 132 | 134 | 171 | **322** | **+151 (+88%)** | — |
| Effect `FileSystem.FileSystem` uses | 0 | 35 | 268 | **417** | **+149 (+56%)** | — |
| Effect `HttpClient` / `ApiHttpClient` uses | 10 | 44 | 61 | **124** | **+63 (+103%)** | — |
| Effect `Config.*` (`Config.Redacted`) | 31 | 96 (14) | 166 (18) | **241 (28)** | **+75 (+45%)** | — |
| `ManagedRuntime.make` boundaries | 12 | 29 | 41 | **74** | **+33 (+80%)** | — |
| `Context.Service` / `TaggedError` classes | ~210 / ~115 | 290 / 159 | 303 / 185 | **322 / 212** | **+19 / +27** | — |

---

## 2. Issue-by-Issue Shipped Commits

| Issue | Phase | Summary | Commit |
| --- | --- | --- | --- |
| `#14579` | W4-P0.1 | Collapsed `Effect.run*` (`42 -> 0`) in `provisionCoworkVm`, `coworkVmManager`, `lan-host`; eliminated `fs.*Sync` in `secretMasker` (`25 -> 0`), `backup-storage` (`20 -> 0`), `desktopMcpStore` (`17 -> 2`); `storage.ts` catches `10 -> 0`; `0` raw `fetch()` & `0` `console.*` across `apps/desktop/src/main/**` and `apps/gamebuilder/src/**` | `fd791dd08f` |
| `#14580` | W4-P0.2 | Zeroed raw `fetch()` (`11 -> 0`) & `console.*` (`4 -> 0`) across `packages/{agent,effect-acp,voice}`; eliminated `fs.*Sync` (`-34`), catches (`-58` agent, `8 -> 0` voice client, `5 -> 0` ACP WS), `*Unsafe` (`remoteTunnelTransport` `9 -> 0`, `remoteExecutionWorld` `3 -> 0`, `effect-acp/ws` `3 -> 0`), timers (`effect-acp/ws` `3 -> 0`), `qwen4XmlToolCalls` `JSON.parse` (`6 -> 0`); fixed `agent-q-q6-4-live-classe.test.ts` multi-chunk overwrite & runner TCP coalescing race | `161f2ca7a9` |
| `#14581` | W4-P1.1 | Collapsed `Effect.run*` across `apps/web/src/{sandbox,standalone}` (`73 -> 3`, `-95.9%`) via shared `SandboxRuntimeLayer` & `DesktopBridgeLayer`; `session-isolation` (`20 -> 0`), `handoff` (`18 -> 0`), `bridge-checkpoints` (`11 -> 0`) `fs.*Sync`; `preview-chromium-host` (`4 -> 0`) & `provider-loopback` (`2 -> 0`) `*Unsafe`; `0` raw `fetch()`, `0` `console.*`, `provider-turn` catches `8 -> 0`, `providers.ts` `JSON.parse` `7 -> 0`; rebuilt all 6 standalone CLI bundles | `1785d03738` |
| `#14582` | W4-P1.2 | Zeroed raw `fetch()` (`27 -> 0`) & `console.*` (`11 -> 0`) across `apps/web/src/server/**`, `apps/web/confect/**`, and `apps/web/evals/**`; eliminated all server `*Unsafe` (`20 -> 0`); collapsed `ServerEnvConfig.ts` `Effect.run*` (`10 -> 1`); `ConvexAdminClient` & `GoalVerifier` timers (`6 -> 0`); `SlackEventProcessor` & webhook `Schema.fromJsonString` (`20` uses); added `Effect.fn("...")` spans across turn execution, session lifecycle & routes | `16b65b2401` |
| `#14583` | W4-P2.1 | Migrated `packages/shared` raw `JSON.parse` (`78 -> 5`, `Schema.fromJsonString` `2 -> 48`) & swallowed catches (`45 -> 0`); brought `packages/wallet` to 100% Effect v4 (`19 -> 0` `fs.*Sync`, `6 -> 0` catches, `5 -> 0` `process.env`, `1 -> 0` `Effect.run*`, `2 -> 0` `JSON.parse`); cleared `packages/effect-3d/src/stream.ts` `*Unsafe` (`4 -> 0`); polished `OpenAgentsInc/openagents.com` `src/hosted/WorkOSService.ts` (`10 -> 0` `process.env`, `1 -> 0` `fetch`, `1 -> 0` timer, `1 -> 0` `JSON.parse`) | `8c4fdd2e29` + `openagents.com@a1a5fc0155` |
| `#14584` | W4-P3 | Tightened all 6 existing AST ratchet ceilings, added 3 new AST ratchets (`consoleCalls <= 3`, `rawTimerCalls <= 156`, `newPromiseCalls <= 114`), verified workspace checks/diagnostics/tests/builds, and recorded this Wave 4 receipt | this commit |

---

## 3. Final Verification & Production Build Receipts

- **Effect Ratchet & Static Boundary Gates:**
  - `node apps/web/scripts/check-effect-ratchet.mjs` — **PASS** (`1,593` prod files clean across all 11 AST invariants: `eventEmitterClasses=0`, `nonWorkerPlainErrorClasses=0`, `fsSyncCalls=764`, `swallowedCatches=574`, `rawFetchCalls=46`, `rawProcessEnvReads=500`, `effectRunCalls=74`, `unsafePrimitiveCalls=227`, `consoleCalls=3`, `rawTimerCalls=156`, `newPromiseCalls=114`)
  - `pnpm --dir apps/web exec vitest run src/tests/ArchitectureCheck.test.ts -t "Effect v4 architecture ratchet gates"` — **PASS** (note: 3 unrelated `apps/web/src/client/app/{schemas,subscriptions,update/authAndConversationHandlers}.ts` monolith line-count violations from concurrent UI simplification commit `af016d1401` are owned by `#14571` / `f14a6296` and intentionally left untouched)
  - `pnpm --dir apps/web run check:standalone` (6 standalone CLI bundles byte-for-byte fresh), `check:public-boundary` (`2,103` files audited, 0 leaks), and `check:native-bridges` (`18` mobile RPCs verified in lockstep) — **PASS**
- **Typechecks:**
  - `pnpm check:packages` (`shared`, `ui`, `agent`, `effect-acp`, `effect-3d`, `worlds`, `voice`, `wallet`) — **PASS**
  - `pnpm --dir apps/desktop typecheck` (node + web) — **PASS**
  - `pnpm check:gamebuilder` — **PASS**
- **Effect Language Service Diagnostics (`--severity warning,error`):**
  - `pnpm effect:diagnostics:packages` (`shared` 207, `ui` 356, `agent` 246, `effect-acp` 16, `effect-3d` 48, `worlds` 18, `voice` 13, `wallet` 13 = `917/917` files) — **PASS (0 errors, 0 warnings)**
  - `pnpm effect:diagnostics:gamebuilder` (`50/50` files) — **PASS (0 errors, 0 warnings)**
  - `pnpm effect:diagnostics:desktop` (`168` node + `2` web = `170/170` files) — **PASS (0 errors, 0 warnings)**
  - `apps/web/tsconfig.server.json` (`253/253` files, 0/0 verified at `16b65b2401`), `apps/web/confect/tsconfig.json` (`342/342` files, 0/0 verified at `16b65b2401`), and `apps/web/tsconfig.sandbox.json` (`26/26` files, 0/0 verified at `1785d03738`) — **PASS (0 errors, 0 warnings)**
- **Test Suites:**
  - `packages/shared`, `packages/wallet`, `packages/effect-acp`, `packages/effect-3d`, `packages/voice` (`29/29`), and `apps/gamebuilder` (`57/57`) — **PASS**
  - `OpenAgentsInc/openagents.com` hosted shell (`a1a5fc0155`): `tsc --noEmit` + `pnpm test` (`7/7` files, `37/37` tests) — **PASS**
- **Real Production Builds:**
  - `pnpm build:packages` (`@openagentsinc/{ui,effect-acp,effect-3d,voice}`) — **PASS**
  - `pnpm --dir apps/web build` (`dist/client` + `dist/server/index.js`) — **PASS**
  - `pnpm build:gamebuilder` (`dist/web` + `dist/server/index.js`) — **PASS**
  - `OA_SKIP_PSIONIC=1 pnpm --dir apps/desktop build` (`out/main/index.js`, `out/preload/index.cjs`, `dist/app/app.html` + renderer assets) — **PASS**
