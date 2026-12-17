# 12 — OpenCode (`v2.5.1` / `HEAD`) Deep Architectural Audit, Adoption Plan & Single-Engine Unification Blueprint

> **Canonical Baselines Audited (`2026-12-17`, Strictly Ground-Truth Code Citations)**
> - **OpenCode (`anomalyco/opencode`, MIT):** `/Users/christopherdavid/work/projects/repos/opencode` @ `HEAD` `611984b6515cc60204ed56f1da0eaf38427bea1f` (post-`v2.5.1` `cf85e51e1`, `3,541` first-parent commits / `8,484` total DAG commits ahead of the `v2.2.5` `ff90ed916` snapshot studied in [05-opencode-study-and-adaptations.md](05-opencode-study-and-adaptations.md))
> - **OpenAgents (`origin/main`, Apache-2.0):** `52494b2d063f6aa98947bb3b1a2a18472d75dbf2` (`@openagentsinc/psionic-code@0.2.0-rc.5`, `@openagentsinc/agent@0.1.0`, `apps/desktop/`, `apps/web/`)
> - **Locked Product & Purity Guardrails Enforced:**
>   1. **[11-intentional-exclusions-and-simplifications.md](11-intentional-exclusions-and-simplifications.md) (`#14794` / `#14790`–`#14793`):** Zero recommendations to re-add Voice dictation (`/voice`), Vim mode (`/vim`), Plugin Marketplace (`/plugin`, `/reload-plugins`), IDE lockfile bridge (`/ide`), OS shell sandbox UI (`/sandbox`), `/harness` knob, `/review`, `/security-review`, or `/workflow-authoring`.
>   2. **[08-v02-local-only-audit.md](08-v02-local-only-audit.md) & `apps/psionic-code/scripts/verify-local-bundle.ts`:** Every recommendation for `psionic-code` `v0.2` preserves **100% local-Psionic (`127.0.0.1:8093` PQ4A + DFlash2) inference isolation**, **0-byte cloud/non-Psionic DCE under Bun `1.4.0`**, and full unrestricted internet access for `bash`, `webfetch`, `websearch`, MCP (stdio + HTTP/SSE + OAuth), HTTP hooks, and HF/PirateFace/NostrFace/Swarm model downloads.

---

## Executive Summary

When Waves `0`–`4B` raced to close functional parity against Claude Code (`~/work/cc`, a React/Ink + imperative Promise/async-generator codebase), `apps/psionic-code` accumulated **34,440 LOC across five imperative monoliths** (`chatApp.ts` `11,231L`, `session.ts` `10,784L`, `headless.ts` `4,512L`, `provider.ts` `4,295L`, `cli.ts` `3,618L`), **0** `Context.Service` declarations, **46** ad-hoc `Effect.runPromise(...)` escapes, **69** raw `new Promise(...)` wrappers, and **0** `@anomaly/tear` Effect model tests — while building a completely separate agent runtime from `packages/agent/src/OpenAgentsEngine.ts` (which already powers `apps/desktop/` and `apps/web/`).

Auditing the latest upstream OpenCode (`611984b65`, **MIT**) line-by-line against `apps/psionic-code`, `packages/agent`, `apps/desktop`, and `apps/web` reveals four decisive architectural conclusions:

1. **Upgrade Workspace OpenCode, OpenTUI, Tear & OTel Pins Immediately (`P0`, Zero Breaking Call-Site Changes):**
   - Bumping `@opencode/*` `2.4.3` → **`2.5.1`** in `pnpm-workspace.yaml` is drop-in safe for `packages/agent`, `apps/desktop`, and `apps/web`, upgrades `psychoscript` (`@opencode/codemode`), and **unblocks `@effect/opentelemetry` `4.1.7` → `4.2.0`** because OpenCode commit `157294f9d` deleted `@opencode/util`'s legacy OTel JS SDK 2.x dependency in favor of Effect v4's built-in `effect/observability`.
   - Bumping `@opentui/{core,keymap}` `0.8.1` → **`0.9.18`** in `apps/psionic-code` unlocks **76+ native APIs** (`ScrollbackSurface` + `commitRows()`, `MarkdownRenderable.committedBlockCount`, `resetSplitFooterForReplay()`, native `DiffRenderable`, `getTreeSitterClient()`, official `createMarkdownCodeBlockRenderer`, `createDefaultOpenTuiKeymap` + `registerTextareaMappingSuspension`, `createClipboard`, `waitForThemeMode`/`getPalette`) that replace ~7,500 LOC of fragile hand-rolled TUI code.
2. **Respect the Strict `v0.2` Purity Boundary Between Direct `@opencode/*` Imports and MIT Source Ports:**
   - **`@opencode/codemode@2.5.1`**, **`@opencode/schema@2.5.1`**, **`@opencode/protocol@2.5.1`**, **`@opencode/http-recorder@2.5.1`**, **`@effect/sql-sqlite-{bun,node}@4.2.0`**, and **`@opentui/{core,keymap}@0.9.18`** pass `verify-local-bundle.ts` with **`0` forbidden string hits**.
   - **`@opencode/core`, `@opencode/ai`, `@opencode/server`, `@opencode/sdk`, `@opencode/plugin` (host), `@opencode/cli`, and `@opencode/tui` MUST NOT be bundled into `psionic-code` `v0.2`** — they embed `models-dev/snapshot.txt` (`10.9 MB` of cloud URLs), `https://api.openai.com/v1` (`openai-chat.ts:36, 877`), `api.anthropic.com`, `openrouter.ai`, `127.0.0.1:11434` (Ollama), `127.0.0.1:1234` (LM Studio), `OTEL_EXPORTER_OTLP_ENDPOINT` (`util/src/observability.ts:22`), and `opencode.ai` branding. Instead, we **port specific pure Effect v4 MIT modules** (`Spec.make` + `Runtime.handlers`, `LayerNode`, `ShutdownDeadline`, `RunScrollbackStream`, `tool-input-repair.ts`, `EditTool` matching/hints, `ModelRetry`, `partial-json.ts`, `@opencode/latex`, `@opencode/merman`) with zero cloud bytes.
3. **Preserve Psionic Code's Genuine Leads Over OpenCode:**
   - Psionic Code + `packages/agent` are **ahead** of OpenCode `v2.5.1` on: local `psionic-qwen4-serve` PQ4A + DFlash2 (`:8093`) protocol & single-slot KV prewarm preemption (`provider.ts`, `qwen4WorkspaceContext.ts`), streaming/non-streaming malformed `<tool_call>` XML recovery (`qwen4XmlToolCalls.ts` — absent in `@opencode/ai`), 3-tier single-slot-safe compaction (`microCompact` + `speculativeCompaction` + `compaction`), `FileStateCache` read-before-edit `mtimeMs`+SHA-256 stale-file guard (**absent in OpenCode v2**), non-git + git `turnSnapshots.ts` (`/rewind` — OpenCode's `snapshot.ts` is git-only and unwired in `edit.ts:273`), in-process TS/Coax + stdio LSP (**OpenCode v2 has `0` LSP in `packages/core/src/`**), `ATIF-v1.8` trajectory export, 4-layer binary purity verification, 43-story × 6-theme × 2-viewport TUI visual review workbench, Darklit v2 (`#000000`) + Okabe-Ito daltonized presets, PirateFace/NostrFace BEP-52 model swarm, and Coax `#authority` policies.
4. **Eliminate the Six-Way "Split Brain" via ONE Native Effect v4 `PsionicEngine` (`packages/agent/src/psionic-engine/`):**
   - Today OpenAgents maintains **two disjoint agent runtimes** (`OpenAgentsEngine` wrapping `@opencode/sdk@2.4.3` vs. `ChatSession` in `apps/psionic-code`) and **six process/wire wrappers** — while `chatApp.ts` never even connects to `PsionicDaemonServer` (`chatApp.ts:7466` always instantiates `new ChatSession()` in-process, and Desktop's `opencode.db` sessions are invisible to `psionic-code` CLI JSONL sessions!).
   - Extracting Psionic Code's decomposed `#14779` Effect v4 services + `packages/agent/src/harness/*` into **`PsionicEngine`** and exposing it over Effect v4 **`HttpApi` + typed SSE + `ServerFetch` (0-TCP in-process) / `ServerProcess` (`0600` `service.json` + `--standalone` `stdin` lease)** lets `psionic-code` TUI, `psionic-code -p`, `psionic-code acp` (thin `@openagentsinc/effect-acp` stdio adapter), `apps/desktop`, and `apps/web` share **one engine and one session store**, while Effect `Layer` injection keeps `psionic-code` `v0.2` at **0 cloud bytes** and retires 5 duplicate daemons/wrappers + the 10.9 MB `@opencode/core` dependency.

---

## 1. Upstream Snapshot, Version Delta & `v0.2` Bundle-Purity Matrix

### 1.1 Exact Commit SHAs & Epoch Delta (`v2.2.5` → `v2.4.3` → `v2.5.1` → `HEAD`)

`/Users/christopherdavid/work/projects/repos/opencode` was fast-forward pulled to `origin/dev` (`HEAD` `611984b6515cc60204ed56f1da0eaf38427bea1f`, `2026-12-17 15:42:43 +1100`). Its shallow-clone graft root `ff90ed91607cabf420a369e9009539c1aa0932af` (`2026-11-02`) is the exact `"version": "2.2.5"` commit studied in [05-opencode-study-and-adaptations.md](05-opencode-study-and-adaptations.md):

| Epoch | Commit Range | Dates | `--first-parent` Commits | Total DAG Commits | Key Upstream Milestones |
| :--- | :--- | :--- | ---: | ---: | :--- |
| **`v2.2.5` → `v2.4.3`** | `ff90ed916..cf3ad942c` | `2026-11-02` → `2026-11-29` | **1,717** | **1,717** | Effect `4.0.6` → `4.1.0`; `LayerNode` simplification + `node.mock` (`458371c5c`); scoped background fibers (`bd87e0038`); `Environment.files` isolation (`4188b3275`); SQLite FTS5 `session_search` (`b8fe9ac67`, `8e1c6a43a`); CodeMode `context.tool.call` & `agent()`/`llm()` (`4eba154a5`, `d09b189ba`); subagent ID preservation across compaction (`c9afad620`). |
| **`v2.4.3` → `v2.5.1`** | `cf3ad942c..cf85e51e1` | `2026-11-29` → `2026-12-09` | **827** | **827** | **Deleted `@effect/opentelemetry` & OTel SDK 2.x** in favor of `effect/observability` (`157294f9d`); `withoutParentSpan` root-span hygiene (`988d525ba`); `@opencode/sdk/{environment,effect}` subpaths (`8f4540bca`); `OwnedFetch` early-abort fix (`81d081b3d`); `Tool.idempotent` & `Tool.durable`; zero-sleep Effect `Latch`/`Deferred` test sweep (`61e1d3470`, `7e280255a`); `@opencode/ai` `./protocols/*` encapsulated (`adb0f3c6a`). |
| **`v2.5.1` → `HEAD`** | `cf85e51e1..611984b65` | `2026-12-09` → `2026-12-17` | **997** | **5,940** *(1)* | `@opentui/*` `0.9.13` → `0.9.18` (`91fd57df4`); `@anomaly/tear` `0.1.0` → `0.3.1` + `prompt-cache.tear.ts` (`f6139e85c`); `psychoscript@0.20.0` + CodeMode shell timeout (`271763c5f`); 2-level subagents (`a1fe8545a`); Persistent mode deadline renewals (`5b0d2b4e0`); shutdown-deadline wait before `SIGKILL` (`7d6970a9b`); Desktop multi-server teardown hardening (`611984b651`). |
| **Total (`v2.2.5` → `HEAD`)** | `ff90ed916..611984b65` | `2026-11-02` → `2026-12-17` | **3,541** | **8,484** | Full Effect v4 service architecture, `@opentui 0.9.18`, `@anomaly/tear 0.3.1`, and native Rust Rune `packages/desktop` (`e541d7aa7`, retiring legacy `packages/app` in `29e0256eb`). |

*(1) Commit `e541d7aa7` subtree-merged `4,943` historical commits from `anomalyco/opencode-rune` into `packages/desktop`.*

### 1.2 Workspace Upgrade Compatibility (`pnpm-workspace.yaml` `2.4.3` → `2.5.1` / `0.9.18` / `0.3.1`)

All 12 `@opencode/*` packages pinned in `pnpm-workspace.yaml:56-67` are published on npm at **`2.5.1`**, alongside **`@opentui/{core,keymap}@0.9.18`** and **`@anomaly/tear@0.3.1`**:

| Package Family | OpenAgents `origin/main` | Target Upgrade | Compatibility & Impact Verified Against OpenAgents Call Sites |
| :--- | :--- | :--- | :--- |
| **`@opencode/*` (12 pkgs)** | `2.4.3` | **`2.5.1`** | **100% drop-in compatible.** OpenCode `2.5.1` removed `@opencode/ai/protocols/*` (`adb0f3c6a`), but OpenAgents only imports `@opencode/ai/providers/openai-compatible` (`packages/agent/src/neonProviderPlugin.ts:423`), `@opencode/sdk/effect`, `@opencode/plugin/effect`, `@opencode/schema`, `@opencode/schema/tool` (backward-compatible `Tool.Execute` union), and `@opencode/codemode`. |
| **`effect` & `@effect/platform-node*`** | `4.2.0` (`overrides`) | **Keep `4.2.0`** | **100% compatible.** `effect@4.2.0` is a strict superset of OpenCode's `4.1.0` (`./observability`, `./cli`, `./encoding/Sse` all present, plus OpenAgents' `./ui`). |
| **`@effect/opentelemetry`** | `4.1.7` *(workaround!)* | **`4.2.0`** | **UNBLOCKED!** `pnpm-workspace.yaml:44-45` held `@effect/opentelemetry` back on `4.1.7` solely because `@opencode/util@2.4.3` depended on OTel SDK 2.x. Commit `157294f9d` removed OTel 2.x from `@opencode/util@2.5.1`, letting OpenAgents align `@effect/opentelemetry` to `4.2.0`. |
| **`@opentui/{core,keymap}`** | `0.8.1` (`apps/psionic-code`) | **`0.9.18`** | **High-leverage upgrade.** Unlocks `ScrollbackSurface`, `DiffRenderable`, `TreeSitterClient`, `createMarkdownCodeBlockRenderer`, `createDefaultOpenTuiKeymap`, `registerTextareaMappingSuspension`, `createClipboard`, and `waitForThemeMode`. Verify 5-target native `libopentui` staging in `apps/psionic-code/scripts/build-npm.ts:35`. |
| **`@anomaly/tear`** | `0.3.0` | **`0.3.1`** | **Drop-in patch bump** in `pnpm-workspace.yaml` (`catalog` + `minimumReleaseAgeExclude`). |

### 1.3 OpenCode Package DAG & `psionic-code` `v0.2` Local-Purity Matrix

Every package in `/Users/christopherdavid/work/projects/repos/opencode/packages/**` (37 entries) was scanned against `FORBIDDEN_BUNDLE_STRINGS` in `apps/psionic-code/scripts/verify-local-bundle.ts:57-126`, third-party branding rules (`opencode.ai`, `models.dev`), and `allowBuilds` native-addon rules (`pnpm-workspace.yaml:31-36`):

```text
Level 0 (Leaves):   @opencode/schema   @opencode/util   @opencode/codemode   @opencode/theme   @opencode/http-recorder   @opencode/pty (Rust)
                         │                   │                  │                   │
Level 1 (Wire):     @opencode/protocol  @opencode/ai            │                   │
                         │      ╲            │                  │                   │
Level 2 (Client/Ext): @opencode/client   @opencode/plugin ──────┴───────────────────┘
                         │               ╱   │
Level 3 (Engine):        │             @opencode/core  (10.9 MB models-dev + cloud providers + Drizzle SQLite)
                         │               ╱   │
Level 4 (Host/Sim):      │   @opencode/simulation ──▶ @opencode/server
                         │                            ╱       │
Level 5 (SDK/TUI/CLI): @opencode/sdk ────────────────┘   @opencode/tui ──▶ @opencode/cli
```

| Package(s) | License | `verify-local-bundle.ts` Scan | `psionic-code` `v0.2` Disposition | Exact Evidence & Guardrail |
| :--- | :---: | :--- | :--- | :--- |
| **`@opencode/codemode`** (`packages/codemode`) | MIT | **`0` hits (100% Pure)** | **Import Directly** | Depends only on `effect`, `acorn`, `psychoscript`. Already consumed via `packages/agent/src/tools/executeBatch.ts:271`. |
| **`@opencode/schema`**, **`@opencode/protocol`**, **`@opencode/httpapi-codegen`** | MIT *(1)* | **`0` hits on `index.ts`** | **Safe Reference / Pure Wire Layer** | Zero `@opencode/core` deps, zero cloud LLM URLs (`avoid` unexported `@opencode/schema/go-refusal` which mentions `opencode.ai/console`). |
| **`@opencode/http-recorder`** (`packages/http-recorder`) | MIT | **`0` hits (100% Pure)** | **Dev-Only Test Dependency** | Pure `effect` + `@effect/platform-node-shared` HTTP/SSE/WS cassette recorder & redactor; never bundled into prod binary. |
| **`@opencode/merman`** (`22.4kL`) & **`@opencode/latex`** (`3.0kL`) | Root MIT *(1)* | **`0` hits in renderers** | **Port/Adapt (MIT) Pure Renderers** | `private: true` in OpenCode; omit their 15-line `src/plugin.ts` files (`@opencode/plugin`) and vendor pure `@opentui/core` `src/{markdown,inline,...}.ts` with MIT header. |
| **`@opencode/util`** (`packages/util`) | MIT | **FAILS on `observability.ts:22-23`** | **Port/Adapt Pure Submodules Only** | `src/observability.ts:22-23` embeds `OTEL_EXPORTER_OTLP_ENDPOINT` & `OTEL_EXPORTER_OTLP_HEADERS`. Port `effect/layer-node.ts`, `effect-flock.ts`, `teardown.ts`, and `observability/tracing.ts` (`withoutParentSpan`) cleanly. |
| **`@opencode/theme`** & **`@opencode/client`** | MIT | **Branding Hits (`opencode.ai`)** | **Port Patterns Only (Never Bundle in `v0.2`)** | `theme/src/tui/schema.ts:313` has `https://opencode.ai/theme.json`; `client/src/effect/service-contender.ts:22` has `opencode.ai/docs` + `solid-js`. |
| **`@opencode/ai`**, **`@opencode/core`**, **`@opencode/server`**, **`@opencode/sdk`**, **`@opencode/plugin`**, **`@opencode/simulation`** | MIT | **HARD FAIL (Layers 2 & 3)** | **NEVER Bundle in `psionic-code` `v0.2`** | `ai/src/protocols/openai-chat.ts:36, 877` hardcodes `"https://api.openai.com/v1"` even on `openai-compatible`; `core` embeds `10.9 MB` `models-dev/snapshot.txt`, `:11434` Ollama, `:1234` LM Studio, `@parcel/watcher` (`allowBuilds: false`), and `@ff-labs/fff-*`. |
| **`@opencode/cli`**, **`@opencode/tui`**, **`@opencode/pty`** (`process-daemon`) | MIT | **FAILS (`OTEL_*`, `updateCli`, `solid-js`, 8 Rust PTY bins)** | **Port/Adapt `framework/*`, `mini/*` & `standalone.ts` (MIT)** | Port TypeScript patterns onto `@opentui/{core,keymap}@0.9.18` + `effect/cli` without SolidJS/Babel or extra native daemon binaries. |
| **`packages/{plugins/*,ui,locale,nav-menus,data/*,identity,cli-rs,ai-rs,desktop}`** | MIT | **Excluded / Third-Party Brand / Non-TS** | **Skip Completely** | Respects `#14791` plugin exclusion, `AGENTS.md` zero third-party brand assets (`packages/identity`), and OpenAgents `@effect/ui` + Coax stack. |

*(1) `httpapi-codegen`, `merman`, and `latex` are private workspace packages without a duplicate `"license"` field in `package.json`, governed by OpenCode's root `LICENSE` (`MIT`, Copyright (c) 2025 opencode).*

---

## 2. Side-by-Side Architecture Comparison (`OpenCode` vs. `Psionic Code` vs. `OpenAgentsEngine`)

### 2.1 Quantitative Effect v4 & Monolith Health Scorecard

| Metric | OpenCode (`util`, `schema`, `protocol`, `core`, `cli`, `server`) | Psionic Code (`apps/psionic-code/src/**`) | `packages/agent` (`OpenAgentsEngine` + `src/**`) | Diagnosis |
| :--- | ---: | ---: | ---: | :--- |
| **`Context.Service` declarations** | **172** *(+ 33 `LocationServiceMap`)* | **0** | **2** *(thin wrappers; delegates to `@opencode/sdk`)* | Psionic Code has zero Effect DI boundaries; state lives in 80–90 mutable fields on god-classes. |
| **`Layer.effect` / `LayerNode` compositions** | **166+** | **0** *(only 2 `Layer.empty`!)* | **1** (`makeOpenAgentsOpenCodeLayer`) | `modes/acp.ts:274` and `taskRuntime.ts:456` call `ManagedRuntime.make(Layer.empty)`. |
| **`Effect.fn("span")` / `Effect.fnUntraced`** | **1,076 + 742 (`1,818`)** | **0 + 0** | **12** | Zero span-traced or stack-safe `Effect.fn` service methods in `apps/psionic-code`. |
| **`Schema.TaggedError` domain errors** | **277** *(35 HTTP-status annotated)* | **2** *(vs. 11+ `extends Error`)* | **6** | Ad-hoc `extends Error` classes prevent exhaustive `Effect.catchTag` recovery. |
| **`FiberSet` / `FiberMap` supervision** | **14 + 55 (`69`)** | **0 + 0** | **0 + 0** | `TaskRuntime` (`taskRuntime.ts:459-460`) manually juggles `Map<TaskId, Fiber>` + callbacks. |
| **`PubSub` / `Semaphore` / `Latch` / `Schedule`** | **54 / 71 / 18 / 61** | **0 / 0 / 0 / 3** | **2 / 4 / 0 / 5** | Hand-rolled `Set<() => void>` listeners, boolean mutex flags, and `for`+`setTimeout` retry loops. |
| **`Effect.Config` env readers** | **195** | **0** | **0** | 70+ raw `process.env[...]` reads scattered across leaf modules (unmockable via `ConfigProvider`). |
| **`Effect.runPromise` escapes / raw `new Promise`** | **1 boundary / minimal** | **46 escapes / 69 `new Promise`** | **28 escapes / 34 `new Promise`** | Repeated `await Effect.runPromise(...)` severs fiber interruption, `Scope`, and parent spans. |
| **`@anomaly/tear` `.tear.ts` / `.system.ts` suites** | `prompt-cache.tear.ts` + `simulation` | **0** *(only 3 Vitest PBT files; 0 in `pnpm test:tear`!)* | **0** *(Desktop/Web/ACP/Wallet have 4 in `test:tear`)* | Explains why 12 P0 multi-step hub/remount/race bugs (`RC-B01..B12`) escaped 106 leaf Vitest suites. |
| **Largest Source Files** | Typical service `< 650 LOC` | `chatApp.ts` **11,231L**, `session.ts` **10,784L**, `headless.ts` **4,512L**, `provider.ts` **4,295L**, `cli.ts` **3,618L** | `eventProjector.ts` `845L`, `bootAndPrewarm.ts` `707L`, `openCodeLayer.ts` `503L` | **34,440 LOC** concentrated in 5 imperative files in `apps/psionic-code`. |

### 2.2 Subsystem Capability & Quality Grading Matrix

| Domain | OpenCode (`v2.5.1` / `HEAD`) | Psionic Code (`0.2.0-rc.5`) | `packages/agent` (`OpenAgentsEngine`) | Winner & Unified Target Direction |
| :--- | :--- | :--- | :--- | :--- |
| **CLI Cold Start & Flag Grammar** | **A+** — `1,051 LOC` declarative `effect/cli` `Spec.make` + lazy `Runtime.handlers` + `ShutdownDeadline` + `import-boundaries.test.ts`. | **C** — `3,618 LOC` manual `for`/`switch` `parseCliArgs` + manual `formatHelp()`. | N/A (library) | **OpenCode** → Port `Spec.make` + `Runtime.handlers` + `ShutdownDeadline` (`-2,480 LOC`). |
| **Effect v4 DI & Concurrency** | **A+** — `Context.Service` + `LayerNode` (`compileChild`, `node.mock`) + `SessionRunCoordinator` (`FiberSet` + `withoutParentSpan`). | **D+** — Imperative mutable classes (`ChatSession` 90+ fields, `launchChatTui` 75 `let`s) + 46 `Effect.runPromise` bridges. | **B-** — Wraps `@opencode/sdk` `Layer`, but polls `oc.model.list()` every `40ms` (`bootAndPrewarm.ts:682`). | **OpenCode** → Decompose `#14779` & `#14778` onto `Context.Service` + `LayerNode` + single-boundary `runPromiseWith(ctx)`. |
| **TUI Split-Footer (`classic`)** | **A+** — `@opentui/core@0.9.18` `ScrollbackSurface` + `commitRows()` + `committedBlockCount` + `resetSplitFooterForReplay` + dynamic sticky footer. | **D** — Mounts entire fullscreen `shell` (`scrollBox` + `bottomDock`) inside a 7-row `footerHeight` (`chatApp.ts:4959`), dumping turns only at `Done` (`9683`). | N/A | **OpenCode** → Upgrade to `@opentui@0.9.18` and port `RunScrollbackStream` + dedicated sticky footer controller. |
| **TUI Fullscreen, Diffs, Math, Mermaid & Themes** | **A** — Native `DiffRenderable` (unified/split + 3,000L chunking), `TreeSitterClient`, `@opencode/merman`, `@opencode/latex`, OKLCH + `RGBA.fromIndex` theme math. | **B+** — Ahead on **Darklit v2 `#000000` + Okabe-Ito daltonized presets**, **43-story × 6-theme visual gallery**, `PSIONIC_GLYPHS`, and shell AST approval preview; behind on `0.8.1` (`4*N` diff nodes, unwired Tree-sitter, blocking `defaults` spawn). | N/A | **Hybrid** → Keep Darklit v2, 43-story gallery, and AST approvals; upgrade to `0.9.18` `DiffRenderable`, `TreeSitterClient`, `merman`, `latex`, and OKLCH math. |
| **Client/Server Topology & Multi-Client Attach** | **A+** — `Schema -> Protocol -> Client/Server`, `ServerFetch` (0-TCP in-process) + `service.json` daemon + `--standalone` `stdin` pipe lease + `seq` log replay + thin `acp` client. | **C-** — `PsionicDaemonServer` (`1,095L`) is **disconnected** from `chatApp.ts`, `headless.ts`, and `acp.ts` (all 3 run `new ChatSession()` in-process!). | **C** — Runs `@opencode/sdk@2.4.3` + 2 extra daemons (`detachedRunnerDaemon.ts`, `programmaticControl.ts`) + lossy 7-event Web `WorkerEvent` bridge. | **OpenCode Pattern over Native `PsionicEngine`** → Unify CLI, ACP, Desktop, and Web onto one `HttpApi` + `ServerFetch` / `service.json` spine. |
| **Local Psionic Inference (`:8093` PQ4A + DFlash2)** | **D** — Cloud-centric (`api.openai.com` hardcoded); **0** XML tool-call recovery, **0** `: oa-status ` prefill heartbeats, **0** single-slot KV prewarm preemption, **0** local bundle purity gate. | **A+** — Purpose-built for `psionic-qwen4-serve` PQ4A + DFlash2 (`parallel_tool_calls: true`, `: oa-status `, `abortInFlightPsionicPrewarm`, `localInferenceGuard.ts`, 4-layer binary purity receipt). | **A** — Shares `qwen4XmlToolCalls.ts`, `qwen4WorkspaceContext.ts`, `psionicProviderPlugin.ts`, and HF/PirateFace/NostrFace/BEP-52 Swarm sidecars. | **Psionic Ahead** → Keep 100% native; replace only `provider.ts`'s manual SSE byte reader (`effect/encoding/Sse`) & retry loop (`ModelRetry`). |
| **Tool Execution, Stale-Edit Guards & Fuzzy Edit** | **B+** — Excellent `tool-input-repair.ts` (`326L`) and `EditTool` (`isUtf8` guard, LF-view quote/dash/ws matching, region CRLF preservation, `missHint`); **missing read-before-edit / `mtime` stale guard**! | **A-** — Safer `StreamingToolExecutor` (concurrent reads, serial writes) + `ContentReplacementState` KV-safe spill; lacks `tool-input-repair` & `missHint`; open `RC-B01` dynamic-tool gate bug. | **A-** — Owns `FileStateCache` (`mtimeMs` + SHA-256 read-before-edit guard, `realpathSync`), `editGrounding.ts`, and `@opencode/codemode` `executeBatch.ts`. | **Best-of-Both** → Keep `FileStateCache` + `StreamingToolExecutor` + `ContentReplacementState`; port `tool-input-repair.ts` + `EditTool` `isUtf8`/matching/`missHint` + fix `RC-B01`. |
| **LSP, MCP, Tasks, Subagents, Workflows & Memory** | **B** — Async-only `subagent.ts` (`274L`); daily `home-memory.ts` (`220L`); **0 LSP in `packages/core/src/`** (`TODO` at `edit.ts:274`); native `@opencode/pty` + `@parcel/watcher` addons. | **A** — In-process TS/Coax + stdio LSP (`2,780L`), zero-SDK MCP + OAuth (`2,269L`), `TaskRuntime` (`Ctrl+B` promote, 0 native addons), sync+async cache-exact fork subagents, teams, replayable `workflow`s, secret-scanned `memory/*`. | **A-** — Shares `lspNamespace.ts`, `verifiedMemory.ts`, `subagentArchetypes.ts`, Coax `#authority` checkpoint rules. | **Psionic Ahead** → Keep Psionic native subsystems; port OpenCode `wait` tool semantics and MCP `SEEN_EVENTS` SSE dedupe. |
| **Persistence, Snapshots & Compaction** | **A-** — Atomic SQLite WAL projection + contentless `FTS5` + `SHRINK_STEPS` overflow recovery; `snapshot.ts` is git-only & unwired; 60k-lead LLM precompute contends on 1-slot local GPUs. | **A-** — Non-git + git SHA-256 `turnSnapshots.ts` (`1,238L`), `ATIF-v1.8` export, 3-tier single-slot-safe compaction (`microCompact` + `speculativeCompaction` + `compaction`); O(N) JSONL dir scans on `/resume` & `/find`. | **B+** — `conversationSearch.ts` (`node:sqlite` WAL + FTS5) + `gitCheckpointer.ts` + `speculativeCompaction.ts`. | **Dual-Projection** → Keep JSONL + `ATIF-v1.8` + `turnSnapshots.ts`; project session catalog, FTS5, and inbox claims into `@effect/sql-sqlite-{bun,node}`. |
| **Deterministic Simulation & Tear Testing** | **A+** — `prompt-cache.tear.ts` (24-step byte-exact prefix model), `SimulationNetwork` (deny-unregistered HTTP), `SimulatedProvider` + `Drive` UI WebSocket control, `HttpRecorder` cassettes. | **C-** — 106 Vitest unit suites + 2 active PBT files, **0** `.tear.ts` / `.system.ts` stateful model tests. | **C** — Only `catalog.pbt.test.ts` (though `effect-acp`, `wallet`, `desktop`, `web` run 4 suites in `pnpm test:tear`). | **OpenCode + `@anomaly/tear`** → Add 6 stateful `.tear.ts` / `.system.ts` / `.pbt.test.ts` suites to `pnpm test:tear`. |

---

## 3. Top High-Leverage Adoptions (Ranked `P0` / `P1` / `P2`)

Every item below specifies its exact disposition (**Import Directly**, **Port/Adapt (MIT)**, or **Keep Psionic Native**), upstream OpenCode source path + lines, OpenAgents target path, estimated LOC delta, and migration pitfalls.

---

### 3.1 `P0` Foundations — Immediate Unblockers, CLI, Effect v4 Core & Tear Safety Net

#### `P0-1`: Upgrade Workspace `@opencode/*` (`2.4.3` → `2.5.1`), `@effect/opentelemetry` (`4.1.7` → `4.2.0`), `@opentui/{core,keymap}` (`0.8.1` → `0.9.18`), and `@anomaly/tear` (`0.3.0` → `0.3.1`)
- **Disposition:** **Import Directly (npm workspace upgrade)**
- **Source Reference:** `opencode/package.json:53-68`, `opencode/packages/util/src/observability.ts` (`157294f9d`)
- **Target Files:** `pnpm-workspace.yaml:11, 44-83`, `apps/psionic-code/package.json:44-45`, `apps/psionic-code/scripts/build-npm.ts:35`, `packages/agent/package.json:24-28`, `apps/desktop/package.json`, `apps/web/package.json`
- **LOC Saved:** Unlocks **~10,500+ LOC** of downstream CLI/TUI/engine deletions in `P0-2` through `P1-3`; eliminates the `@effect/opentelemetry@4.1.7` version skew comment in `pnpm-workspace.yaml:44`.
- **Pitfalls to Avoid:**
  - Verify `apps/psionic-code/scripts/build-npm.ts:35` stages the `0.9.18` platform-native `@opentui/core-<os>-<arch>` binaries (`libopentui.dylib`, `libopentui.so`, `opentui.dll`) cleanly across all 5 npm targets (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`) and passes `pnpm --dir apps/psionic-code verify:purity`.

#### `P0-2`: Replace Hand-Rolled `cli.ts` (`3,618 LOC`) with Lazy `effect/cli` `Spec.make` + `Runtime.handlers` + `ShutdownDeadline`
- **Disposition:** **Port/Adapt (MIT)** *(do NOT import `@opencode/cli` directly — it contains `OTEL_EXPORTER_OTLP_*` and `updateCli`)*
- **Source Files (`opencode`):**
  - `packages/cli/src/framework/spec.ts:1-68` (`Spec.make` multi-alias + `unlisted` command builder)
  - `packages/cli/src/framework/runtime.ts:1-115` (`Runtime.handlers` exhaustive typechecked lazy `() => import(...)` loader)
  - `packages/cli/src/framework/flag.ts:1-14` (`CliFlag.optionalValue` so `-w` / `-d` never swallow positional prompts)
  - `packages/cli/src/index.ts:24-36, 121-199` (module top-level `NO_PROXY` + `OSC7577_TOKEN` scrub + custom `NodeRuntime.runMain` teardown)
  - `packages/cli/src/shutdown-deadline.ts:1-75` + `packages/util/src/teardown.ts:1-62` (10s `ShutdownDeadline` naming stuck finalizers on `stderr` + TTY-only `SIGHUP` guard)
  - `packages/cli/test/import-boundaries.test.ts:43-110` (`bun build --metafile` cold-start graph test)
- **Target Files (`openagents`):** `apps/psionic-code/src/cli.ts` (`3,618L` → `~140L`) + `apps/psionic-code/src/cli/{spec,runtime,flag,commands}.ts` + `src/runtime/shutdown.ts` + `tests/cli-import-boundaries.test.ts`
- **Net LOC Saved:** **~ -2,480 LOC (-69%)** (after `#14791`–`#14793` remove `plugin`, `--plugin-dir`, `--ide`, `--harness`).
- **Pitfalls to Avoid:**
  1. **Exit Code `2` Requirement (`verify-local-bundle.ts:274-296`):** `effect/cli` defaults `CliError` to exit code `1`, whereas Layer 4 of `verify-local-bundle.ts` (`gated-cli-exits-2` and `remote-base-url-fails-closed`) requires exit code **`2`** for `psionic-code login`, `--cloud`, and non-loopback `--base-url`. Map `CliError.isCliError(Cause.squash(exit.cause))` to exit code **`2`** inside `NodeRuntime.runMain({ teardown })` and validate `--base-url` via `Flag.mapTryCatch` + `isStrictLoopbackUrl()`.
  2. **Compile-Time DCE Spreads:** Guard cloud/remote/updater/dev-tbench `Spec` nodes and `Handlers` keys with direct `typeof __PSIONIC_FEATURE_*__ !== "undefined" && __PSIONIC_FEATURE_*__` spreads so Bun `1.4.0` eliminates both `--help` text and dynamic `import()` edges to `0` bytes.
  3. **Piped `-p` Stdin Compatibility:** Model `-p`/`--print` as `Flag.Boolean("print").pipe(Flag.withAlias("p"))` paired with `Argument.String("prompt").pipe(Argument.variadic({ min: 0 }))` so both `echo "fix" | psionic-code -p` and `psionic-code -p "fix"` parse identically.
  4. **Preserve `restoreTerminalSync()`:** Merge `ShutdownDeadline` with Psionic's `restoreTerminalSync()` + `/dev/tty` drain (`src/runtime/shutdown.ts:35-155`) so crashed sessions never leave Kitty keyboard or mouse escape reporting active in the user's shell.

#### `P0-3`: Port Effect v4 Service Primitives (`LayerNode`, `withoutParentSpan`, `EffectFlock`, Single-Boundary `runPromiseWith`) & Decompose `session.ts` (`#14779`)
- **Disposition:** **Port/Adapt (MIT)** + **Keep Psionic Native** (`qwen4XmlToolCalls`, `localInferenceGuard`, `StreamingToolExecutor`, `turnSnapshots`)
- **Source Files (`opencode`):**
  - `packages/util/src/effect/layer-node.ts:1-556` (`LayerNode` compile-time tag checking, cycle detection, `.replace()`, `.mock()`, `compileChild` Stage-1 borrowing, `Teardown.track` scope finalizers)
  - `packages/util/src/observability/tracing.ts:4-9` (`withoutParentSpan`)
  - `packages/util/src/effect-flock.ts:17-325` (`EffectFlock` `Schema.TaggedError` + `acquireRelease` + scoped heartbeat fiber)
  - `packages/core/src/session/run-coordinator.ts:65-115` (`FiberSet.makeRuntime` doorbell turn serialization)
  - `packages/core/src/session/{inbox.ts,context.ts,model-request.ts}` & `packages/core/src/session/runner/{llm.ts,step.ts:81-250,495-527}` (`Effect.uninterruptibleMask` + 5s cooperative `makeCancel` before `Fiber.interruptAll`)
  - `script/ast-grep/rules/{no-effect-die-string,no-json-parse-cast,no-nested-effect-service-yield}.yml` + `script/ast-grep/effect-simplifications/rules/*.yml`
- **Target Files (`openagents`):** `packages/shared/src/effect/{layerNode,flock,teardown}.ts`, `packages/agent/src/psionic-engine/{SessionRunner,TurnContextBuilder,TurnStepExecutor,ToolPipeline,SessionEventBus}.ts`, `apps/psionic-code/src/chat/session.ts` (`10,784L` → thin facade over 6 Effect v4 services), `apps/psionic-code/src/runtime/taskRuntime.ts` (`FiberMap` + `PubSub`)
- **Net LOC Saved:** **~ -2,200 LOC** across `session.ts` & `taskRuntime.ts` (on top of `~ -1,100 LOC` removed from `session.ts` by `#14790`–`#14793`), eliminating all 46 scattered `Effect.runPromise(...)` escapes.
- **Pitfalls to Avoid:**
  - **NEVER port OpenCode's `no-star-import.yml` ast-grep rule:** OpenAgents' root `tsconfig.base.json` mandates `"namespaceImportPackages": ["effect", "@effect/*"]` (`import * as Effect from "effect/Effect"`).
  - Fix the remaining `RC-B01` wire gate in `TurnContextBuilder` / `systemone/toolSurface.ts` (`attach get_dynamic_tools + call_dynamic_tool` whenever `dynamicCandidates.length > 0` even when `0` MCP servers are connected, and unwrap `permTarget.effectiveTool` for hooks/snapshots) while preserving local PQ4A's 12-tool static KV-cache prefix.

#### `P0-4`: Wire 6 Deterministic `@anomaly/tear` + Simulation Harnesses into `pnpm test:tear`
- **Disposition:** **Import `@anomaly/tear@0.3.1` & `@opencode/http-recorder@2.5.1` (`devDependencies`) Directly** + **Port/Adapt (MIT)** local-Psionic `SimulationNetwork` / `SimulatedPsionicProvider` / `Drive` UI helpers *(do NOT import `@opencode/simulation` into prod — `openai.ts:17` contains `"https://api.openai.com/v1"` and pulls `@opencode/core`)*
- **Source Files (`opencode`):**
  - `packages/core/test/instructions/cache/{prompt-cache.tear.ts:1-481,harness.ts:1-856}` (24-step byte-exact prompt-cache model test)
  - `packages/simulation/src/backend/{network.ts:1-85,openai.ts:1-151,simulated-provider.ts:1-537}` (deny-unregistered `HttpClient` + queued SSE chunk/disconnect/tool-cancel driver)
  - `packages/simulation/src/frontend/{renderer.ts:1-92,actions.ts:1-310,semantics.ts:1-18}` + `recording.ts:1-166` (`createTestRenderer` + `SimulationSemantics` + RGBA span capture + `.jsonl` timeline)
  - `packages/http-recorder/src/{index.ts,http/recorder.ts,redaction/redactor.ts}` (cassette record/replay with secret scrubbing)
- **Target Files (`openagents`):** `package.json:29` (`test:tear`), `packages/agent/src/testing/{simulationNetwork,simulatedPsionicSse}.ts`, and 6 suites in `apps/psionic-code/tests/tear/`:
  1. **`prompt-cache-stability.tear.ts` (`@anomaly/tear/mbt`):** Adapts `prompt-cache.tear.ts` for Psionic's 12-tool static PQ4A prefix, `get_dynamic_tools`/`call_dynamic_tool` (`RC-B01`), `microCompact` sticky stubs, `AGENTS.md` edits, `/fork`, `/rewind`, and `/compact` — asserting byte-identical prefix preservation on every non-compaction turn (`--plant-bug` mutates tool sort order to prove detection).
  2. **`turn-lifecycle-races.tear.ts` (`EffectHostScheduler`, `--schedule pct`, `concurrency: 2`):** Drives scripted SSE chunks (`<think>`, malformed `<tool_call>` XML split across chunk boundaries, `: oa-status `, HTTP 529 failover) interleaved with concurrent `Esc` abort (`RC-B05` `buildAbortedTurnHistoryCommit`), `speculativeCompaction` cutover (`buildPostCompactionMessages` restoration), and queued follow-up prompts; asserts `assertStrictToolPairInvariants` and zero leaked fibers on every step.
  3. **`tui-split-and-remount.tear.ts` (`createTestRenderer` + `SimulationActions`):** Exercises multi-round `think → prose → tool → prose` turns across `Ctrl+O` toggles, scroll-eviction remounts (`RC-B07`), terminal `ui.resize(60, 20)` ↔ `ui.resize(140, 45)` in `split-footer`, `RewindModal` truncation (`RC-B10`), and approval arrival mid-typing (`RC-B08`); asserts zero destroyed-node mutations and exact ordered `TurnPart[]` rendering.
  4. **`server-attach-and-handoff.system.ts` (`effectHost()` multi-host):** Drives two concurrent clients (TUI + Desktop) attached to one `PsionicHttpApiServer` over `/api/event` + `/api/session/:id/log?after=<seq>&follow=true` across network drops, competing permission approvals (`409` idempotency), and `--standalone` parent-exit `stdin` EOF teardown.
  5. **`subagent-and-task-scopes.tear.ts` (`EffectHostScheduler`, `--schedule random`):** Spawns nested cache-sharing subagents + background `bash` tasks (`Ctrl+B` promotion + `/tasks` kill `RC-B09`) and interrupts parent scopes at random fiber yield points; asserts zero orphaned child fibers or unclosed file descriptors.
  6. **`shell-ast-and-confinement.pbt.test.ts` (extends `tests/tear-shell-ast-permissions.test.ts`):** Adds zsh `=(cmd)` process substitution, quoted/escaped `\"rm\"` / `\rm`, wrapper binaries (`env`, `command`, `nohup`, `timeout`, `find -exec`), and `--add-dir` path confinement (`RC-B03`, `RC-B18`) to `propTest`.

---

### 3.2 `P1` TUI, Tooling, Provider & SQLite Adoptions

#### `P1-1`: Decompose `chatApp.ts` (`#14778`) & Rebuild `split-footer` (`classic`), Diffs, Keymaps & Cold Boot on `@opentui@0.9.18`
- **Disposition:** **Port/Adapt (MIT)** onto **Pure Imperative `@opentui/core@0.9.18` + Effect `SubscriptionRef`** *(skip `@opentui/solid` JSX/Babel plugin; keep Psionic's 42 `.ts` TUI modules & 43 Storybook stories)*
- **Source Files (`opencode`):**
  - `packages/tui/src/mini/{scrollback.surface.ts:40-389,runtime.lifecycle.ts:100-177,383,footer.ts:630-800}` (`ScrollbackSurface`, `surface.settle()`, `surface.commitRows()`, `MarkdownRenderable.committedBlockCount`, `resetSplitFooterForReplay`, dynamic `renderer.footerHeight`, shutdown `externalOutputMode = "passthrough"` before `screenMode = "main-screen"`)
  - `packages/tui/src/app.tsx:527-543` (`50ms` post-`CliRenderEvents.FRAME` deferred `getTreeSitterClient().initialize()` + non-blocking `waitForThemeMode`/`getPalette`)
  - `packages/tui/src/component/patch-diff.tsx:1-211` (native `DiffRenderable` unified/split + 128-line chunked `VirtualAddedPatch` for 3,000+ line diffs)
  - `packages/tui/src/context/keymap.tsx:68-182` (`createDefaultOpenTuiKeymap`, `registerTextareaMappingSuspension`, `registerEditBufferCommands`, `mode` stack)
  - `packages/tui/src/{clipboard.ts:13-66,util/selection.ts:34-101,ui/link.tsx:42-61,ui/toast.tsx:60-67}` (`createClipboard`, `plainClick` cell-selection guard, absolute `zIndex` `Toast`/`Dialog` with `renderAfter` hardware-cursor hide)
  - `packages/theme/src/tui/color.ts:27-89` & `packages/tui/src/mini/theme.ts:83-135` (OKLCH/WCAG 4.5:1 `contrast()` + `RGBA.fromIndex` ANSI-256 scrollback quantization)
- **Target Files (`openagents`):** Decompose `apps/psionic-code/src/tui/chatApp.ts` (`~10,380L` post-`#14790`–`#14793` → `~3,450L` across `tui/{app,state/sessionStore,splitFooter/*,fullscreen/shell,turn/turnStreamController,composer/composerController,modals/modalHost,slash/slashRouter}.ts`) + slim `src/tui/{diff,keymap,terminalProtocol,markdown,theme}.ts`
- **Net LOC Saved:** **~ -10,540 LOC** across `src/tui/` (`chatApp.ts` `-6,930L`, `diff.ts` `-1,385L`, `keymap.ts` `-954L`, `terminalProtocol.ts` `-827L`, `markdown.ts` `-447L`).
- **Pitfalls to Avoid:**
  - Replace all `for (child of box.getChildren()) box.remove(child)` loops across modals with a 120-LOC `RenderSlot` / `KeyedListSlot` helper that calls `child.destroyRecursively()` on eviction so native `libopentui` Yoga nodes never leak.
  - Delete `execFileSync("defaults", ["read", "-g", "AppleInterfaceStyle"])` (`src/tui/theme.ts:729`) — it blocks startup up to `500ms` and queries macOS window chrome instead of the actual terminal emulator (`CliRenderEvents.THEME_MODE` / OSC 11).
  - Strictly preserve OpenAgents **Darklit v2 `#000000` pure black ground**, Okabe-Ito daltonized presets, `PSIONIC_GLYPHS` Linux zero-tofu guard, and `cwd: process.cwd()` on every `createPsionicMarkdownRenderable` (`RC-B11`).

#### `P1-2`: Port `ToolInputRepair`, `EditTool` Fuzzy/CRLF/UTF-8 Matching & `missHint`, and Slim `provider.ts` (`-1,500 LOC` in `v0.2`)
- **Disposition:** **Port/Adapt (MIT)** + **Keep Psionic Native** (`FileStateCache`, `StreamingToolExecutor`, `ContentReplacementState`)
- **Source Files (`opencode`):**
  - `packages/core/src/plugin/tool-input-repair.ts:1-326` (JSON-Schema-guided coercion of stringified ints/booleans/JSON, extra-key stripping, scalar-to-array wrapping, `<tool-repair>` note)
  - `packages/core/src/tool/plugin/edit.ts:43-257` & `packages/core/src/file-mutation.ts:68-73` (`isUtf8` binary corruption guard, 3-tier LF-view quote/dash/trailing-ws matching, `withRegionEndings` LCS CRLF preservation, `missHint` 12-line closest-match preview)
  - `packages/core/src/effect/keyed-mutex.ts:1-45` (per-filepath `KeyedMutex` for parallel worktree-sharing subagents)
  - `packages/core/src/tool-output.ts:171-191, 225-241` (`Intl.Segmenter` grapheme-safe `byteBoundary` + 7-day spill sweeper) & `packages/core/src/ripgrep.ts:49-71` (match-centered `around()` preview on minified lines)
  - `packages/core/src/model-retry.ts:1-144` (`Schedule` + `Retry-After` header cap + TLS cert fast-fail) & `packages/ai/src/protocols/utils/partial-json.ts:1-282` + `"effect/encoding/Sse"` `makeParser`
  - `packages/core/src/session/{compaction.ts:154-177,compaction-subagents.ts:1-108}` (`SHRINK_STEPS` + 5 `TRANSCRIPT_LEVELS` overflow fallback + active-subagent/task summary block)
- **Target Files (`openagents`):** `packages/agent/src/tools/{toolInputRepair.ts,workspace/fileTools.ts,workspace/searchTools.ts}`, `apps/psionic-code/src/chat/{provider,toolOutputSpill,compaction}.ts`
- **Net LOC Saved:** **~ -1,120 LOC net** (`-1,500 LOC` in shipped `v0.2` `provider.ts` by moving Anthropic/cloud wire serializers behind `#capabilities/cloud` and replacing manual SSE/retry loops; `+380 LOC` for `toolInputRepair` + `edit.ts` matching/hints).
- **Pitfalls to Avoid:**
  - Keep `: oa-status ` SSE comment interception ahead of `"effect/encoding/Sse"` `makeParser` so long local Metal prefills continue resetting the 120s idle watchdog.
  - On single-slot local Metal (`--max-slots 1`), never run background LLM compaction concurrently with an active foreground user turn — fire LLM speculative summaries only while idle or use extractive compaction mid-turn.

#### `P1-3`: Add Dual-Projected SQLite Session Catalog, Inbox Claims & `FTS5` via `@effect/sql-sqlite-{bun,node}` (`#sqlite`, Zero `drizzle-orm`)
- **Disposition:** **Import `@effect/sql-sqlite-{bun,node}@4.2.0` Directly** + **Keep Psionic Native** (`transcript.ts` JSONL, `atif.ts`, `turnSnapshots.ts`)
- **Source Files (`opencode`):** `packages/core/src/database/{sqlite.bun.ts:1-12,sqlite.node.ts:1-20,database.ts:35-99}` (`0o600` DB/`-wal`/`-shm` creation, `PRAGMA journal_mode = WAL`, `busy_timeout = 5000`, per-path `Semaphore(1)`) & `packages/core/src/session/search-index.ts:10-140` (contentless `FTS5` `IMMEDIATE` chunked index)
- **Target Files (`openagents`):** `packages/agent/src/psionic-engine/sqlite/{sqlite.bun.ts,sqlite.node.ts,sessionIndex.ts}` (unified with `packages/agent/src/conversationSearch.ts`) + `apps/psionic-code/package.json` `"#sqlite"` subpath import
- **Net LOC Saved:** **~ -100 LOC net** (replaces O(N) `statSync`+`openSync` `.jsonl` directory scans in `transcript.ts:1400-1551` and unifies CLI `/resume`/`/find` with Desktop session listing; skips `1,899 LOC` of `drizzle-orm` wrapper bloat).
- **Pitfalls to Avoid:**
  - Keep append-only `0o600` `.jsonl` (`transcript.ts`) and `ATIF-v1.8` (`atif.ts`) as first-class artifacts alongside the SQLite projection so `$0` local ATIF trace-replay optimization, LoRA export, and crash-proof `jq` inspection remain untouched.
  - Under Node 24 (`pnpm test:local`), `node:sqlite` emits a one-time `ExperimentalWarning`; under `bun build --compile`, `"#sqlite"` resolves `"bun"` → `@effect/sql-sqlite-bun` (`bun:sqlite` `3.51.0`) with zero warnings and zero native addons.

---

### 3.3 `P1` Single-Engine Unification Blueprint (`psionic-code` + `packages/agent` + `apps/desktop` + `apps/web`)

#### Current Six-Way "Split Brain" in `origin/main` (`52494b2d06`)
1. **`packages/agent/src/OpenAgentsEngine.ts`:** Wraps npm `@opencode/sdk@2.4.3` (`10.9 MB` `models-dev` + `opencode.db`) + 10 `@opencode/plugin/effect` plugins, busy-polling `oc.model.list()` every `40ms` on boot (`bootAndPrewarm.ts:682`).
2. **`apps/desktop/src/main/desktop.ts:231`:** Runs `OpenAgentsEngine` in-process in Electron Main (`~/.openagents/opencode.db`) **plus** spawns `detachedRunnerDaemon.ts` (`openagents-runner-daemon.cjs` Unix-socket CJS daemon) **plus** boots `programmaticControl.ts` (`desktop-control.json` loopback HTTP/SSE). Desktop sessions and `psionic-code` CLI sessions (`~/.openagents/psionic-code/sessions/*.jsonl`) are **completely invisible to each other**.
3. **`apps/web/src/server/OpenCodeWorkerProcess.ts:169` & `opencode-worker-cli.ts:559`:** Runs `OpenAgentsEngine({ databasePath: ":memory:" })` (down-projecting rich events into a lossy 7-kind legacy `WorkerEvent` union at `L98-131`!) alongside `OaWorkerProcess.ts` legacy fallback.
4. **`apps/psionic-code/src/chat/session.ts` (`10,784L`):** Runs a completely separate custom agent engine in-process inside `chatApp.ts:7466`, `headless.ts:3326`, and `modes/acp.ts:838` — **never connecting to `PsionicDaemonServer` (`src/daemon/server.ts`, `1,095L`)**, while `psionic-code --server` (`cli.ts:3313`) blocks in the foreground without launching the TUI!

#### Target Unified Architecture: ONE `PsionicEngine` + Effect `HttpApi` Spine + Thin `effect-acp` Adapter

```mermaid
flowchart TB
  subgraph PURE_WIRE["Pure Wire & Client DAG (0 Cloud Bytes, TUI/Desktop/Web Safe)"]
    S["@openagentsinc/agent/schema<br/>(Pure Effect Schema IDs, Session, TurnPart, FileDiff, Permission)"]
    P["@openagentsinc/agent/protocol<br/>(Effect v4 HttpApi + StreamSse /api/event + /api/session/:id/log?after=seq)"]
    C["@openagentsinc/agent/client<br/>(HttpApiClient + SharedEvents + ServerConnection.resolve)"]
    S --> P --> C
  end

  subgraph ENGINE["Single Effect v4 Core Engine (packages/agent/src/psionic-engine/)"]
    E["PsionicEngine Context.Service Graph<br/>• SessionRunner + Inbox (steer / queue + SQLite claim)<br/>• TurnContextBuilder + StreamingToolExecutor + ToolInputRepair<br/>• FileStateCache + TurnSnapshots + Permission & HookRunner<br/>• 3-Tier Compaction + VerifiedMemory + LSP + MCP + TaskRuntime<br/>• Subagents, ImplicitTeams, TaskDAG & Workflows<br/>• LocalPsionicProviderLayer (:8093 PQ4A + DFlash2 + Loopback Guard)"]
    H["PsionicHttpApiServer<br/>• ServerFetch.make (in-process Request -> Response, 0 TCP sockets)<br/>• ServerProcess.start (127.0.0.1 + 0600 service.json + stdin EOF lease)"]
    E --> H
    P --> H
  end

  subgraph OPT_LAYERS["Host-Only Capability Layers (0 Bytes in psionic-code v0.2!)"]
    L_CLOUD["Cloud & Delegate Layers (Desktop, Web, psionic-code v0.3+ ONLY)<br/>• Neon / Confidential Qwen4 / Fireworks / SubQ / BYOK<br/>• WorkOS Auth · ConvexSync · OTLP · CoworkVM<br/>• ClaudeDelegate + AntigravityDelegate (@openagentsinc/effect-acp)"]
  end

  L_CLOUD -. "Layer.provideMerge (excluded by #capabilities/cloud in v0.2)" .-> E

  subgraph CLIENTS["All Surfaces Attach as Thin Clients of ONE Engine"]
    TUI["psionic-code TUI<br/>(daemon | --standalone | --server)"]
    PRT["psionic-code -p<br/>(NDJSON scripting client)"]
    ACP["psionic-code acp (~300L)<br/>Thin @openagentsinc/effect-acp stdio adapter<br/>(Zed, JetBrains, Neovim)"]
    DSK["apps/desktop (Electron)<br/>Attaches to shared service.json daemon<br/>(live CLI <-> Desktop session sync!)"]
    WEB["apps/web & Cloud Sandbox<br/>In-process ServerFetch + WebCloudSandboxLayer"]
  end

  TUI --> C
  PRT --> C
  ACP --> C
  DSK --> C
  WEB --> C
  C == "Loopback HTTP+SSE OR 0-TCP ServerFetch" ==> H
```

- **Why Effect `HttpApi` + Typed SSE Internally + `@openagentsinc/effect-acp` Externally Beats ACP-Everywhere:**
  1. **Multi-Client `1 -> N` Attach & Cursor Replay:** TUI, `psionic-code attach`, and OpenAgents Desktop can attach simultaneously to the same live session via `/api/event` (`Queue.dropping(4096)` + 15s `: heartbeat`) and `/api/session/:id/log?after=<seq>&follow=true` with `409` idempotent permission/form settlement (`opencode/packages/server/src/event-feed.ts:66-108`), whereas ACP reverse-RPC `session/request_permission` assumes a single 1-to-1 peer.
  2. **Zero-Overhead In-Process Mode (`ServerFetch.make`):** `psionic-code --standalone` and `apps/web` workers bind `FetchHttpClient.Fetch = host.fetch` (`opencode/packages/sdk/src/internal/effect.ts:33-39`) — zero TCP sockets and zero JSON-RPC handshake framing — while `--standalone` child mode uses OpenCode's **`stdin: "pipe"` kernel EOF ownership lease** (`packages/cli/src/services/standalone.ts:26-32`) so a `SIGKILL`ed TUI never orphans a server.
  3. **Preserves First-Class External Editor ACP (`11-intentional-exclusions-and-simplifications.md` §3.1):** Following `opencode/packages/cli/src/acp/service.ts:71`, `apps/psionic-code/src/modes/acp.ts` shrinks from `1,374 LOC` to a **~300-LOC stateless `@openagentsinc/effect-acp` stdio adapter** driving `PsionicClient`.
  4. **Eliminates 5 Duplicate Runtimes/Daemons & Drops `10.9 MB` `@opencode/core`:** Retires `PsionicDaemonServer` (`1,645L`), `detachedRunnerDaemon.ts` (`openagents-runner-daemon.cjs`), `programmaticControl.ts`'s duplicate HTTP server, `OaWorkerProcess.ts`, and the npm `@opencode/{sdk,core}` dependency across Desktop and Web, while porting OpenCode commit `611984b651`'s `forget_server` per-server resource/MCP/poll teardown hygiene into `apps/desktop`.

---

### 3.4 `P2` Rich Terminal Polish (Pure `@opentui/core` Add-Ons)

#### `P2-1`: Port `@opencode/latex` (`3,037 LOC`) & `@opencode/merman` (`createMermaidCodeBlockRenderer`) into TUI Markdown
- **Disposition:** **Port/Adapt (MIT)** *(pure `@opentui/core` TypeScript; zero SolidJS, zero React, zero cloud strings — omit the 15-line `src/plugin.ts` wrappers)*
- **Source Files (`opencode`):** `packages/latex/src/{markdown.ts,inline.ts,parser.ts,layout.ts,render.ts}` & `packages/merman/src/markdown.ts` (+ layout/render modules for `flowchart`, `sequence`, `state`, `gitGraph`, `gantt`, `timeline`)
- **Target Files (`openagents`):** `packages/ui-tui/` (or `apps/psionic-code/src/tui/renderers/{latex,merman}/`) wired via `@opentui/core@0.9.18` `createMarkdownCodeBlockRenderer` + `MarkdownInlineHook` in `src/tui/markdown.ts`, with new stories added to `scripts/tui-storybook.ts`.

---

## 4. Phased, Parallelizable Implementation Roadmap (Tracking Epic `#14795`)

Wave 0 (`#14794` / `#14790`–`#14793` exclusions + `#14778` / `#14779` mechanical hub splits) **already landed in `fecef1c5bc`**. Waves 1–5 below are tracked under Master Epic **`#14795`** as 16 non-overlapping child issues (`#14796`–`#14811`):

```mermaid
flowchart LR
  W0["Wave 0 (DONE - fecef1c5bc)<br/>#14794 Exclusions +<br/>#14778/#14779 File Splits"] --> W1["Wave 1 (P0 Foundation)<br/>#14796-#14799: Bumps, effect/cli,<br/>LayerNode & Tear Harness"]
  W1 --> W2["Wave 2 (P1 Engine)<br/>#14800-#14803: PsionicEngine,<br/>Provider, ToolRepair & #sqlite"]
  W1 --> W3["Wave 3 (P1 TUI)<br/>#14804-#14807: @opentui 0.9.18<br/>Split-Footer, Diffs & Keymaps"]
  W2 --> W4["Wave 4 (P1 Unification)<br/>#14808, #14810, #14811:<br/>HttpApi + Desktop & Web"]
  W3 --> W4
  W4 --> W5["Wave 5 (P2 Polish)<br/>#14809: @opencode/latex<br/>+ @opencode/merman"]
```

| Wave | Issue IDs & Parallelizable Agent Slices (Exclusive File Ownership) | Verification Gates Required Before Push to `origin/main` |
| :--- | :--- | :--- |
| **Wave 0 *(DONE — `fecef1c5bc`)*** | **Closed `#14794` (`#14790`–`#14793`), `#14778`, `#14779`, `#14782`:** Deleted all 9 excluded surfaces (`~19,652` standalone LOC) and split `chatApp.ts` (`2,169L`), `toolRenderers.ts` (`114L`), `session.ts` (`2,195L`), `headless.ts` (`1,645L`), and `cli.ts` (`836L` + `cliArgs.ts` `1,399L`). | Landed & verified on `origin/main` (`fecef1c5bc`) |
| **Wave 1 *(4 Parallel `P0` Slices)*** | **`#14796` (`1A` — `pnpm-workspace.yaml` + `build-npm.ts`):** Bump `@opencode/*` → `2.5.1`, `@effect/opentelemetry` → `4.2.0`, `@opentui/{core,keymap}` → `0.9.18`, `@anomaly/tear` → `0.3.1`.<br>**`#14797` (`1B` — `apps/psionic-code/src/cli/*`):** Port `Spec.make` + `Runtime.handlers` + `ShutdownDeadline` replacing `cliArgs.ts` + `cli-import-boundaries.test.ts`.<br>**`#14798` (`1C` — `packages/shared/src/effect/*` + lint):** Port `LayerNode`, `withoutParentSpan`, `EffectFlock`, `Teardown`, and 8 non-conflicting `ast-grep` Effect rules.<br>**`#14799` (`1D` — `packages/agent/src/testing/*` + `tests/tear/*`):** Build `SimulationNetwork` + `SimulatedPsionicSse` + `prompt-cache-stability.tear.ts` in root `pnpm test:tear`. | `pnpm check && pnpm test:packages && pnpm test:tear && pnpm --dir apps/psionic-code build:npm && pnpm --dir apps/psionic-code verify:purity` (+ verify `<35ms` `--version`/`--help` & exit code `2` on gated commands) |
| **Wave 2 *(4 Parallel `P1` Engine Slices)*** | *(Runs in parallel with Wave 3!)*<br>**`#14800` (`2A` — `packages/agent/src/psionic-engine/`):** Convert split `ChatSession` modules into `Context.Service` + `LayerNode` (`SessionRunner`, `TurnContextBuilder`, `TurnStepExecutor`, `ToolPipeline`, `SessionEventBus`), `FiberMap` `TaskRuntime`, and `turn-lifecycle-races.tear.ts` + `subagent-and-task-scopes.tear.ts`.<br>**`#14801` (`2B` — `provider.ts` + `compaction.ts`):** Gate Anthropic/cloud serializers behind `#capabilities/cloud` (`-1,500L` in `v0.2`), adopt `effect/encoding/Sse` + `ModelRetry` + `partial-json.ts`, port `SHRINK_STEPS` + `compaction-subagents.ts`.<br>**`#14802` (`2C` — `packages/agent/src/tools/`):** Port `tool-input-repair.ts` (`326L`), `EditTool` `isUtf8` + LF-view matching + `withRegionEndings` + `missHint`, `KeyedMutex`, `byteBoundary`, and `ripgrep` `around()`.<br>**`#14803` (`2D` — `sqlite/`):** Add `#sqlite` (`@effect/sql-sqlite-{bun,node}`) dual-projected session catalog, claims & `FTS5` alongside canonical `.jsonl`/`ATIF-v1.8`. | `pnpm check:packages && pnpm test:packages && pnpm test:tear && pnpm --dir apps/psionic-code check && test:local && test:cloud && verify:purity` |
| **Wave 3 *(4 Parallel `P1` TUI Slices)*** | *(Runs in parallel with Wave 2!)*<br>**`#14804` (`3A` — `tui/{uiEffectRunner,state,chatApp,modalDispatcher}`):** Context-bound `Effect.runPromiseWith(ctx)` `UiEffectRunner`, immutable `TurnPart[]` `SubscriptionRef`, `RenderSlot` `destroyRecursively()`, `<30ms` deferred cold boot + post-`FRAME` `getTreeSitterClient()` warmup.<br>**`#14805` (`3B` — `tui/splitFooter/*`):** True `@opentui@0.9.18` `ScrollbackSurface` + `commitRows()` + `committedBlockCount` + `resetSplitFooterForReplay` + dynamic sticky footer.<br>**`#14806` (`3C` — `tui/{diff,markdown,theme,terminalProtocol}`):** Native `DiffRenderable` + `VirtualPatchDiff` (`-1,385L`), `createMarkdownCodeBlockRenderer`, OKLCH/WCAG + `RGBA.fromIndex` on Darklit `#000000`, `createClipboard`.<br>**`#14807` (`3D` — `tui/{keymap,approvalPanel,toastQueue,modalPrimitives}` + Tear):** `createDefaultOpenTuiKeymap` + `registerTextareaMappingSuspension` replacing 450ms `typingGuard`, absolute `zIndex` `Toast`/`Dialog` (`renderAfter`), and `tui-split-and-remount.tear.ts`. | `pnpm --dir apps/psionic-code check && test:local && verify:purity`, `tui-review-gallery.ts` frame check across all 43 stories, live PTY smoke test in both `split-footer` and `fullscreen` |
| **Wave 4 *(Single-Engine Unification)*** | **`#14808` (`4A` — `packages/agent/src/{protocol,client,server}` + `psionic-code` thin modes):** Effect `HttpApi` + `/api/event` SSE + `/api/session/:id/log?after=<seq>` + `ServerFetch.make` + `ServerProcess.start` (`0600` `service.json` + `--standalone` `stdin` EOF lease) + `ServerConnection.resolve`, thin TUI/`-p`/`acp` (`~300L` `@openagentsinc/effect-acp`) clients, delete `src/daemon/{server,client}.ts`, and add `server-attach-and-handoff.system.ts`.<br>**`#14810` (`4B` — `apps/desktop`):** Cut `OpenAgentsEngine` over to `PsionicEngine` + `DesktopCloudAndDelegatesLayer`, attach Desktop to `~/.openagents/psionic-code/service.json` (live CLI ↔ Desktop sync!), port `611984b651` `forget_server` teardown guards, retire `detachedRunnerDaemon.ts` & duplicate `programmaticControl.ts` HTTP server.<br>**`#14811` (`4C` — `apps/web`):** Cut `OpenCodeWorkerProcess.ts` & `opencode-worker-cli.ts` over to `PsionicEngine` (`ServerFetch` + `WebCloudSandboxLayer`), stream rich `SessionEvent`s, retire `OaWorkerProcess.ts` & remove `@opencode/{sdk,core}` deps. | Full monorepo `pnpm verify` + `apps/desktop/build.sh` + live E2E session started in `psionic-code` TUI, observed/steered live in `OpenAgents.app` Desktop, and resumed via `psionic-code -r` + `pnpm --dir apps/psionic-code verify:purity` |
| **Wave 5 *(`P2` Polish)*** | **`#14809` (`5` — `tui/renderers/{latex,merman}`):** Port pure `@opentui/core` `@opencode/latex` (`3,037L`) and `@opencode/merman` (`createMermaidCodeBlockRenderer`) into `src/tui/markdown.ts` + add visual stories to `scripts/tui-storybook.ts`. | `pnpm --dir apps/psionic-code check && test:local && verify:purity` + Storybook visual verification |
