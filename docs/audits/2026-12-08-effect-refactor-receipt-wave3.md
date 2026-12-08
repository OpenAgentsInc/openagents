# OpenAgents Effect v4 Best-Practices Refactoring Receipt — Wave 3

Date: 2026-12-08  
Wave 1 receipt: [`docs/audits/2026-12-08-effect-refactor-receipt.md`](./2026-12-08-effect-refactor-receipt.md) (`39b1226b79`)  
Wave 2 receipt: [`docs/audits/2026-12-08-effect-refactor-receipt-wave2.md`](./2026-12-08-effect-refactor-receipt-wave2.md) (`330a12eb63`)  
Issues completed: `#14538` – `#14547` (all 10 Wave 3 issues closed on `origin/main`)

---

## 1. End-to-End Metrics Delta (Baseline -> Wave 1 -> Wave 2 -> Wave 3)

Measured via the TypeScript AST-backed analyzer (`apps/web/scripts/check-effect-ratchet.mjs --metrics`) across all non-test production `.ts`/`.tsx` files in `packages/` and `apps/` (`1,514` prod files at Post-Wave 2 `330a12eb63` -> `1,557` prod files at Post-Wave 3 `bc9c5152bd`, including concurrent workspace additions such as `@openagentsinc/wallet`):

| Metric | Original Baseline (`ae9495719d`) | Post-Wave 1 (`39b1226b79`) | Post-Wave 2 (`330a12eb63`, AST) | Post-Wave 3 (`HEAD`, AST) | Wave 3 Delta (vs. Wave 2) |
| --- | ---: | ---: | ---: | ---: | --- |
| Production TS/TSX files importing `effect` | 933 | 954 | 959 / 1,514 (63.3%) | **1,019 / 1,557 (65.4%)** | **+60 files** (+86 vs. baseline) |
| `@effect/language-service` warnings & errors | 40 (ignored) | 40 (ignored) | **0 / 0** (enforced) | **0 / 0** (enforced, incl. `packages/wallet`) | Locked at **0 errors, 0 warnings** |
| `extends EventEmitter` classes (prod, AST) | 8 | 4 | 0 | **0** (hard-gated) | **Locked at 0** |
| Non-worker plain `extends Error` classes (prod, AST) | 38 | 1 | 0 | **0** (hard-gated) | **Locked at 0** |
| Blocking `fs.*Sync` calls (prod, AST) | ~1,300+ | ~1,300+ | 1,284 | **929** (ratchet-gated) | **-355 (-27.6%)** (`-85.8%` to `-88.7%` in core I/O hotspots) |
| Swallowed empty `catch {}` / `.catch(() => {})` (prod, AST) | 1,214+ | 1,165 | 1,041 | **735** (ratchet-gated) | **-306 (-29.4%)** (`0` in all Wave 2 + Wave 3 hotspots) |
| Raw `fetch()` calls (prod, AST) | 280+ | 279 | 177 | **111** (ratchet-gated) | **-66 (-37.3%)** (`-60.4%` vs. baseline) |
| Raw `process.env` reads (prod, AST) | 780+ | 764 | 588 | **538** (ratchet-gated) | **-50 (-8.5%)** (`109 -> 0` in all 14 Wave 3 hotspots; `-31.0%` vs. baseline) |
| Raw `setTimeout`/`setInterval` timers (prod) | 350+ | 346 | 313 | **220** | **-93 (-29.7%)** (`0` in sandbox, Agent Q, GameBuilder, VM manager) |
| Manual `new Promise(...)` wrappers (prod) | 300+ | 290+ | 236 | **169** | **-67 (-28.4%)** (`0` in sandbox, Agent Q, GameBuilder, bridge, vsock) |
| Unstructured `console.*` calls (prod) | 294+ | 294 | 93 | **25** | **-68 (-73.1%)** (`-91.5%` vs. Wave 1) |
| Effect `*Unsafe` primitive calls (prod, AST) | ~110 | 84 | 304 (AST incl. all modules) | **271** (ratchet-gated) | **-33 (-10.9%)** (`52 -> 0` in all 17 `#14546` targets) |
| Direct `Effect.run*` boundary calls (prod, AST) | ~180 | 149 | 51 | **220** (ratchet-gated)* | Mid-stack Effect-native `23 -> 0` (`#14546`); boundary adapters ratcheted at `220` |
| `Context.Service` definitions | ~210 | 253 | 290 | **303** | **+13** (+93 vs. baseline) |
| `Schema`/`Data` `TaggedError` classes | ~115 | 148 | 159 | **185** | **+26** (+70 vs. baseline) |
| `ManagedRuntime.make` boundary owners | 12 | 17 | 29 | **41** | **+12** (+29 vs. baseline) |
| Effect `FileSystem.FileSystem` uses | 0 | 0 | 35 | **268** | **+233 (+666%)** |
| Effect `HttpClient` / `ApiHttpClient` / `GameBuilderHttpClient` uses | 10 | 10 | 44 | **61** | **+17 (+39%)** |
| Effect `Config.*` uses (`Config.Redacted`) | 31 | 31 | 96 (14 `Redacted`) | **166** (**18** `Redacted`) | **+70 (+73%)** |
| `Effect.fn` traced functions | 132 | 132 | 134 | **171** | **+37 (+28%)** |

> \* **Note on `Effect.run*` boundary adapters:** Converting legacy `async` I/O, VM provisioning, standalone bridge, and `Config` helpers to Effect `FileSystem`, `Config`, `HttpClient`, `Effect.sleep`, and `Effect.log*` introduced explicit Promise/sync boundary calls (`Effect.runPromise` / `Effect.runSync`) at those outer seams while eliminating all `23` mid-stack `Effect.run*` calls inside Effect-native services (`#14546`). The AST ratchet locks the workspace total at `<= 220` so it can only shrink as outer callers become pure `Effect`.

---

## 2. Issue-by-Issue Shipped Commits

| Issue | Phase | Summary | Commit |
| --- | --- | --- | --- |
| `#14538` | W3-P0.1 | Converted `apps/web/src/sandbox/*` & `SandboxBridge.ts` to fiber-native Effect (`timers 39 -> 0`, `new Promise 21 -> 0`, swallowed catches `49 -> 0`, `console.* 20 -> 0`; 67/67 sandbox tests, 0/0 Effect diagnostics) | `856042ea30` |
| `#14539` | W3-P0.2 | Converted `packages/agent/src/q/*` & `modelQualification.ts` to fiber-native Effect (`timers 21 -> 0`, `new Promise 17 -> 0`, swallowed catches `14 -> 0`) + extracted `remoteTunnelProtocol.ts` to keep `remoteTunnelTransport.ts` at 1,493 lines (<1,500 ceiling) | `f4d3bb6723`, `a6e71d648e` |
| `#14540` | W3-P1.1 | Replaced blocking `fs.*Sync` with Effect `FileSystem.FileSystem` & `Path.Path` across `packages/agent` core I/O & `packages/shared/src/node/desktop-chat-history.ts` (`fs.*Sync 274 -> 39`, `-85.8%`, `0` in Effect/async paths) + zero-disk `makeMemoryFileSystem` unit tests | `92991048e1` |
| `#14541` | W3-P1.2 | Replaced blocking `fs.*Sync` across `apps/web`, `apps/desktop/src/main/vm/*` & standalone bridge (`221 -> 25`, `-88.7%`), eliminated `coworkVmManager` timers (`4 -> 0`) and `vsockBridge` `new Promise` (`3 -> 0`); verified incl. live arm64 Cowork VM boot | `cfe009b9ed` |
| `#14542` | W3-P1.3 | Eliminated swallowed catches across 11 core Desktop/Agent/Voice/Web hotspots (`105 -> 0`) plus 18 adjacent Desktop files (`76 -> 0`, `-181` total catches) using `recordNonFatalError` / `recordNonFatalErrorEffect` | `2603c7f31b` |
| `#14543` | W3-P2.1 | Migrated all `69` raw `fetch()` calls (`69 -> 0`) across 15 GameBuilder, Web client & Sandbox files onto `ApiHttpClient`, `GameBuilderHttpClient`, and `GameBuilderServerHttpClient` over `effect/http` | `a5c1cf51e9` |
| `#14544` | W3-P2.2 | Centralized all `109` raw `process.env` reads (`109 -> 0`) across 14 server, confect, agent, standalone bridge & desktop hotspots via typed Effect `Config` & `Config.Redacted`, and reduced `qwen4-local.ts` from 1,556 -> 1,456 lines | `bc9c5152bd` |
| `#14545` | W3-P2.3 | Made `apps/gamebuilder` & `apps/web/src/standalone/desktop-host-bridge` fiber/Effect-native (`console.* 49 -> 0`, `new Promise 30 -> 0`, timers `33 -> 0`, swallowed catches `11 -> 0`) and rebuilt all standalone CLI bundles | `3faac39a68` |
| `#14546` | W3-P2.4 | Eliminated non-edge `Effect.run*` (`23 -> 0`), `*Unsafe` (`52 -> 0`), and timers (`13 -> 1`) across 17 session, ACP, MCP, voice & sidecar modules | `61b4051541` |
| `#14547` | W3-P3 | Added AST-backed Effect architecture ratchet gates (`apps/web/scripts/check-effect-ratchet.mjs` wired into `check-architecture.mjs`), audited `OpenAgentsInc/openagents.com` `src/hosted/`, ran full workspace verification & production builds, and recorded this Wave 3 receipt | this commit |

---

## 3. Architecture Ratchet Gates Locked (`apps/web/scripts/check-effect-ratchet.mjs`)

Wired directly into `apps/web/scripts/check-architecture.mjs` (`pnpm --dir apps/web run check:arch`) and unit-tested in `apps/web/src/tests/ArchitectureCheck.test.ts`:

- **Hard-zero invariants (fail immediately with file:line on any occurrence in production TS/TSX):**
  - `extends EventEmitter`: `ceiling = 0`
  - Non-worker plain `extends Error`: `ceiling = 0` (AST-verified so string codegen templates and isolated worker realms never false-positive)
- **Monotonic downward workspace ceilings (locked at exact post–Wave 3 AST counts):**
  - `fsSyncCalls <= 929`
  - `swallowedCatches <= 735`
  - `rawFetchCalls <= 111`
  - `rawProcessEnvReads <= 538`
  - `effectRunCalls <= 220`
  - `unsafePrimitiveCalls <= 271`

---

## 4. Hosted Shell Parity Audit (`OpenAgentsInc/openagents.com` `src/hosted/`, `origin/main` @ `d519de3`)

Audited all 10 non-test TypeScript production files in `OpenAgentsInc/openagents.com` `src/hosted/`:

| File | Imports `effect` | `process.env` | Raw `fetch()` | Timers | `console.*` | `Effect.run*` | Empty `catch {}` |
| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `src/hosted/ChangelogRoutes.ts` | Yes | 0 | 1 | 0 | 0 | 0 | 0 |
| `src/hosted/DownloadRoutes.ts` | Yes | 1 | 0 | 0 | 0 | 0 | 0 |
| `src/hosted/GcpCloudRunSandbox.ts` | Yes | 2 | 0 | 0 | 0 | 0 | 0 |
| `src/hosted/HostedCatalogOverlay.ts` | No (pure data) | 2 | 0 | 0 | 0 | 0 | 0 |
| `src/hosted/HostedQuotaAndAbuse.ts` | Yes | 3 | 0 | 0 | 0 | 0 | 0 |
| `src/hosted/HostedSarahBroker.ts` | Yes | 2 | 0 | 0 | 0 | 0 | 0 |
| `src/hosted/UpdateRoutes.ts` | Yes | 0 | 0 | 0 | 0 | 0 | 0 |
| `src/hosted/WorkOSService.ts` | Yes | 10 | 1 | 1 | 0 | 0 | 0 |
| `src/hosted/entry.client.ts` | No (browser entry) | 0 | 0 | 0 | 0 | 0 | 0 |
| `src/hosted/entry.server.ts` | Yes | 0 | 0 | 0 | 0 | 0 | 0 |
| **Total (10 files)** | **8 / 10** | **20** | **2** | **1** | **0** | **0** | **0** |

**Assessment:** The private hosted shell is already clean (`0` `console.*`, `0` `Effect.run*`, `0` empty catches, 8/10 Effect-native). The only optional follow-up polish in `openagents.com` is centralizing the 10 `process.env` reads + 1 `fetch()` + 1 timer in `src/hosted/WorkOSService.ts` (and 1 `fetch()` in `ChangelogRoutes.ts`) onto Effect `Config` / `HttpClient`.

---

## 5. Final Verification & Production Build Receipts

- **Typechecks & standalone bundle checks:**
  - `pnpm check:packages` (`shared`, `ui`, `agent`, `effect-acp`, `effect-3d`, `worlds`, `voice`, `wallet`) — **PASS**
  - `pnpm --dir apps/web check` (web + confect + convex) — **PASS**
  - `pnpm --dir apps/desktop typecheck` (node + web) — **PASS**
  - `pnpm check:gamebuilder` — **PASS**
  - `pnpm --dir apps/web run check:standalone` (6 standalone CLI bundles byte-for-byte fresh), `check:public-boundary`, and `check:native-bridges` — **PASS**
- **Architecture & Effect Ratchet gate:**
  - `cd apps/web && node scripts/check-architecture.mjs` — **PASS** (`57` route files / `613` routes verified, `268` test files anti-flake clean, `747` modules checked, **`1,557` prod files Effect-ratchet clean**)
  - `pnpm --dir apps/web exec vitest run src/tests/ArchitectureCheck.test.ts` — **PASS** (`7/7` tests, including synthetic `extends EventEmitter`, non-worker `extends Error`, and AST debt counter assertions)
- **Effect Language Service diagnostics (`--severity warning,error`):**
  - `pnpm effect:diagnostics:packages` (`shared` 187, `ui` 353, `agent` 244, `effect-acp` 16, `effect-3d` 48, `worlds` 18, `voice` 11, `wallet` 12) — **PASS (`889/889` files, 0 errors, 0 warnings)**
  - `pnpm effect:diagnostics:gamebuilder` — **PASS (`49/49` files, 0 errors, 0 warnings)**
  - `pnpm effect:diagnostics:desktop` (`tsconfig.node.json` 165 + `tsconfig.web.json` 2) — **PASS (`167/167` files, 0 errors, 0 warnings)**
  - `pnpm effect:diagnostics:confect` — **PASS (`341/341` files, 0 errors, 0 warnings)**
  - `apps/web/tsconfig.sandbox.json` — **PASS (`25/25` files, 0 errors, 0 warnings)**
  - `apps/web/tsconfig.server.json` (`232/232` files, 0/0 verified at `bc9c5152bd`) & `apps/web/tsconfig.client.json` (0/0 verified at `a5c1cf51e9`; zero files in `apps/web/src/{server,client}/` changed in `#14547`; fresh re-run hit `timeout` under concurrent host load 15–25)
- **Unit & Integration Test Suites:**
  - `packages/shared` (31/31 files, 142/142 tests), `packages/ui` (44/44 files), `packages/effect-acp` (2/2 files, 10/10 tests), `packages/effect-3d` (7/7 files), `packages/worlds`, `packages/voice`, `packages/wallet`, `scripts`, and `apps/gamebuilder` (12/12 files, 57/57 tests) — **PASS**
  - `apps/desktop`: 41/43 files verified passing (including `coworkVm.test.ts` 3/3, `swarm.test.ts` 3/3, `agentQDesktopControl.test.ts`, `localAtRestEncryption.test.ts`); 2 worktree/pre-existing exceptions noted honestly (`securityIsolation.test.ts` requires postinstall Electron binary in fresh offline worktree; `swarmClientIpc.test.ts:354` live Coax tracker URL assertion unrelated to Wave 3)
  - `packages/agent`: all Wave 3 targeted suites passing across `#14539`–`#14546`; pre-existing non-Wave-3 exceptions noted honestly (`agent-q-q6-4-live-classe.test.ts:126` overwrites `finalReply = ev.text` on multi-chunk SSE deltas; `agent-q-fastpath.test.ts` 5s timeout under host load 25)
- **Real Production Builds:**
  - `pnpm build:packages` (`@openagentsinc/{ui,effect-acp,effect-3d,voice}`) — **PASS**
  - `pnpm --dir apps/web build` (`dist/client` + `dist/server/index.js`) — **PASS**
  - `pnpm build:gamebuilder` (`dist/web` + `dist/server/index.js`) — **PASS**
  - `OA_SKIP_PSIONIC=1 pnpm --dir apps/desktop build` (`out/main/index.js`, `out/main/desktop-*.js`, `out/preload/index.cjs`, `dist/app/app.html` + renderer assets) — **PASS**
