# Changelog

All notable changes to **Psionic Code** (`psionic-code` / `@openagentsinc/psionic-code`) are documented in this file.

## [0.2.0-rc.9] - 2026-12-17

### Added, Changed & Removed
- **Ship Terminal-Bench (`/bench` & `/tbench`) in `v0.2` (`#capabilities/tbench`):** Enabled live Terminal-Bench container task execution, Docker/Colima workspace tool routing (`read`, `list`, `glob`, `grep`, `write`, `edit`, `bash`, `read_image`, `container_logs`, `vnc_screenshot`, `vnc_action`), Step-0 container briefing, official Harbor verifier, and headless `-p "/bench ..."` directly in the shipped `local-psionic` `v0.2` binary and `@openagentsinc/psionic-code` barrel while preserving 100% zero-cloud / PQ4A-only bundle purity (and verifying `-p "/bench help"` in Layer 4 of `verify-local-bundle.ts`).
- **Remove Plan Mode (`#14817`, `4b51df17cc`):** Removed `planStore.ts`, `planTools.ts`, `planApprovalModal.ts`, the `plan` permission mode, `/plan`, and plan-mode hooks/renderers across TUI, ACP, headless, and daemon modes.
- **System Prompt Bash Guidance (`51c370acb8`):** Clarified `DEFAULT_SYSTEM_PROMPT` so Psionic Code uses `bash` directly to fulfill requests rather than claiming a missing tool.

## [0.2.0-rc.8] - 2026-12-17

### Fixed
- **Clean `daemon stop` Process Exit (`ServerProcess.start` & `runDaemonCliCommand`):** Wired `POST /api/shutdown` (`onShutdownRequested`) directly into `ServerProcess`'s `stopEffect` (`service.json` cleanup + socket teardown + `http.Server.close()` + `awaitShutdown` resolution) and raced `server.waitForShutdown()` in `psionic-code daemon start`, so `psionic-code daemon stop` terminates the background daemon process immediately with exit code `0`.
- **Container `bash` Hardening, `run_in_background`, & `AbortSignal` Cleanup (`containerTools.ts`, `containerToolRouter.ts`):** Aligned default container `bash` timeout to `30s` (matching the advertised tool schema), enforced in-container `timeout -k 2` + `</dev/null` stdin closure, wired `run_in_background: true` to detached `/tmp/oa-bg-N.log` execution with startup crash checks, and propagated `AbortSignal` + `OA_EXEC_ID` in-container process cleanup on turn aborts.
- **Dev Headless `/bench` & Wave 1 Terminal-Bench Runner (`headless.ts`, `run-psionic-code-tb41.mjs`, `tbenchCatalog.ts`, `tbenchRuntime.ts`):** Enabled dev-conditioned `-p "/bench ..."` execution + auto-verification + container teardown (`0` bytes in `v0.2` `local-psionic`), fixed `run-psionic-code-tb41.mjs` (`"psionic-pq4a"` provider ID, `getExportStats()`, `turnBudgetMs` container deadline telemetry, `bare: true`, `disposeTasks()`/`close()`, post-timeout official verification, single-slot local loopback concurrency cap, and remote fleet condition auto-reexec), added module-relative `tb41-splits.json` fallback, and added a 1-shot verifier retry when transient `apt-get`/`uv` network bootstrap flakes prevent CTRF test execution (`0/0` criteria).

## [0.2.0-rc.6] - 2026-12-17

### Added
- **Effect v4 `PsionicEngine` & Client/Server Spine (`#14797`, `#14798`, `#14800`, `#14803`, `#14808`):** Declarative `effect/cli` `Spec.make` + lazy `Runtime.handlers` (`<5ms` `--version` cold boot) + `ShutdownDeadline`; `PsionicEngine` (`SessionRunner`, `TurnStepExecutor`, `ToolPipeline`, `SessionEventBus`) + `FiberMap` `TaskRuntime`; dual-projected `#sqlite` (`@effect/sql-sqlite-bun` / `@effect/sql-sqlite-node`) WAL `SessionCatalogService` with secret-scrubbed `FTS5` search (`0.11ms` over 1,050 sessions) and durable `session_claims`; Effect `HttpApi` + `StreamSse` (`/api/event` + `/api/session/:id/log?after=<seq>&follow=true` durable sequence replay + `409` idempotent approval settlement), zero-TCP `ServerFetch.make`, and `0o600` `service.json` daemon (`--standalone` `stdin` EOF lease) shared across TUI, `-p`, `acp`, and OpenAgents Desktop.
- **OpenTUI `0.9.18` Architecture, Native `split-footer`, LaTeX & Mermaid (`#14796`, `#14804`, `#14805`, `#14806`, `#14807`, `#14809`):** Upgraded `@opentui/core` and `@opentui/keymap` to `0.9.18` across all 5 targets; context-bound `UiEffectRunner` (`0` bare `Effect.runPromise` in `src/tui/**`), `SubscriptionRef` `TurnPart[]` store, `RenderSlot` / `KeyedListSlot`, and `<30ms` Frame #1 cold boot via lazy modal `import()`s; native `split-footer` (`classic`) mode with `ScrollbackSurface`, `commitRows()`, dynamic sticky footer, and zero-duplication `250ms` resize replay; `DiffRenderable` + `VirtualPatchDiff`, `TreeSitterClient` syntax highlighting, zero-subprocess OKLCH/WCAG + `RGBA.fromIndex` on Darklit `#000000`, `createClipboard`, focus-aware `@opentui/keymap` `mode` stack (removing the 450ms approval focus race), `zIndex: 2600/3000` `Toast`/`Dialog` overlays, and pure `@opentui/core` 2D Unicode math (`latex`) + terminal Mermaid (`flowchart`, `sequence`, `state`, `gitGraph`, `gantt`, `timeline`) renderers (`0` new npm deps).
- **Deterministic `@anomaly/tear` Simulation Suites (`#14799`, `#14800`, `#14807`, `#14808`):** Added `SimulationNetwork` + `SimulatedPsionicSse` and 5 Psionic Code Tear model/system suites (`prompt-cache-stability`, `turn-lifecycle-races`, `subagent-and-task-scopes`, `tui-split-and-remount`, `server-attach-and-handoff`).

### Changed & Fixed
- **Slimmer Local Provider, Tool Hardening & `SHRINK_STEPS` Compaction (`#14801`, `#14802`):** Split cloud wire code out of `src/chat/provider.ts` (`-1,109 LOC` / `-35.1 KB` input bytes, `0` cloud bytes in `v0.2`), switched SSE framing to `effect/encoding/Sse` while preserving `: oa-status` Metal prefill resets and DFlash2 metrics, added `ModelRetry` `Schedule` + `partialJson` streaming repair, `SHRINK_STEPS` + 5 `TRANSCRIPT_LEVELS` overflow degradation with `<restored_subagents>` / `<restored_background_tasks>` and single-slot local Metal speculative compaction guard, plus `ToolInputRepair`, `EditTool` `isUtf8`/3-tier/CRLF/`missHint`, `KeyedMutex`, grapheme `byteBoundary`, `ripgrep` `around()`, and `Deferred` `task_output`/`sleep`.

## [0.2.0-rc.5] - 2026-12-16

### Fixed
- **v0.2 RC Security, Shell AST & Sandbox Hardening (`RC-01..RC-04`):** Closed shell AST & sandbox gaps including Zsh `=(cmd)` subshell extraction, unquoted/escaped/wrapper/`sh -c`/`eval`/`find -exec`/`xargs` command normalization, bare-only `env` read-only check, Seatbelt/`bwrap` inner `pwd -P` persistence, `allowedRoots` confinement, and bypass-immune protected-path `SafetyCheck`. Hardened `exit_plan_mode` (`readOnly=false`, fail-closed interactive approval, sanitized `allowedPrompts`), notebook root/unread guards, `TaskDagStore` `boardDir` alias, batch disallowed sync, and LSP `workspace/configuration` replies + `-32801` retry.
- **Deferred Built-In Tool Discovery & ChatSession Hub (`RC-05..RC-09`):** Made deferred built-in tools reachable via `get_dynamic_tools` / `call_dynamic_tool` even with 0 MCP servers (with `select:` exact lookup, hybrid lexical/BM25 scoring, and inner `executeWithHooks` unwrap). Wired `settingsCascade` (`permissionRules`, `--bare`, `--agent`, `additionalDirs`), speculative & mid-turn compaction restoration with `PreCompact`/`PostCompact` hooks, `commitAbortedTurns=true` default, subagent approval feedback, enterprise `managedPolicy`, conditional `synthetic_output`, `webfetch` `extractWithPrompt`, worktree `CwdChanged`/LSP rebind, and 7 lifecycle hooks.
- **CLI, Headless, Voice & TUI Modal Hub (`RC-10..RC-12`):** Added SHA-256 fail-closed gating on remote subcommands (0 forbidden bundle strings), 8-preset `--theme`, headless `--json-schema` `structuredOutput`, multi-round `Ctrl+O`/scroll remount, `/tasks` `Effect.runPromise` stop, `/config` 24-setting sync, `/permissions` live sync, `/agents` & `/hooks` disk CRUD, `/diff`, `/export`, `/plan`, `/keybindings`, `/output-style`, `/color`, Rewind ghost-turn rebuild + `/undo`, live `/tui classic`, `/voice` default capture + warmup, `Ctrl+Z` suspend, and `Ctrl+X Ctrl+F` global search.

## [0.2.0-rc.4] - 2026-12-16

### Fixed
- **Full Built-In Tool Surface on Local PQ4A (`LOCAL_STABLE_EXTRA_TOOL_NAMES`):** Restored `agent` (subagents), `webfetch`, `websearch`, `todowrite`, and `todoread` to the frozen 12-tool local PQ4A wire surface alongside `bash`/`read`/`edit`/`write`/`glob`/`grep`/`list`, keeping the `# Tools` prefix byte-identical across turns (zero KV cache invalidation) while making subagents and web tools directly callable out of the box without `/tools all`.
- **Headless & TUI Session Persistence (`export latest`, `--continue`, `--fork-session`, `--session-id`, `--no-session-persistence`):** Headless `-p` turns now persist canonical JSONL session transcripts to disk (unless `--no-session-persistence` is set) and flush cleanly on exit, fixing `psionic-code export latest` after headless runs and wiring `--continue`, `--fork-session`, `--session-id`, and `--no-session-persistence` consistently across both headless and interactive TUI modes.
- **Zero 3-Second Stdin Hang on Non-TTY `-p "prompt"` Runs:** Bounded idle non-TTY stdin readiness peeking to `120ms` with no spurious `"Waiting for piped stdin (timeout 3000ms)..."` stderr noise when an explicit `-p` prompt is already provided (e.g., over SSH or in CI/subprocess runners), while preserving fast piped-stdin reads (`echo diff | psionic-code -p "review"`) and full 3s waits when `-p` has no prompt text.

## [0.2.0-rc.3] - 2026-12-16

### Changed
- **PQ4A + DFlash2 Required (Sole Model in v0.2):** Removed support for Inkling, Decision-8B (`psionic-decision-serve`), stock non-PQ4A base entries, and secondary local probes (`:18794`, `:8094`, `:8091`, `:8090`, `:8081`, `:18197`). Psionic Code v0.2 now probes and launches `local/pq4a` (`psionic-qwen4-serve` + PQ4A surgical LoRA + DFlash2) on `127.0.0.1:8093` only and rejects non-PQ4A `--model`, `/model`, and `models install` requests.
- **Leaner Platform Packages:** Removed `psionic-decision-serve`, `decision-metal.metal`, `psionic-inkling-serve`, and `inkling-kernels.*` from all 5 npm platform packages (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`), staging only `psionic-code`, `libopentui`, `psionic-qwen4-serve`, `qwen4-kernels`, and `openagents-swarm`.
- **Expanded 4-Layer Purity Gate:** Enforces zero Inkling/Decision sidecars, kernels, loopback ports, and `--help` references across the shipped bundle and binaries.

### Added
- **`Ctrl+D` Clean Exit:** Pressing `Ctrl+D` on an empty idle composer exits the interactive TUI cleanly (`rc=0`).
- **Zero-Downtime 5-Phase npm Rollout (`DEPLOY.md`):** Stages all 7 linked npm packages under `--tag staging`, verifies HTTP `200` tarball + install packument convergence, runs an isolated cold-cache `npx` smoke check, promotes bottom-up via atomic `npm dist-tag add`, and cleans up `staging`.

### Fixed
- **TUI Exit Hang (`/exit` and `Ctrl+C ×2`):** Restored raw mode, paused/unref'd `process.stdin`, flushed stdio, and invoked `process.exit(code)` on direct CLI execution so `/exit`, `Ctrl+C ×2`, and `Ctrl+D` terminate immediately with exit code `0` instead of hanging on OpenTUI/Bun TTY handles.
- **Live Footer `ctx %` Meter:** Included system prompt, tool definitions, active turn messages, and server-reported prompt+output tokens in `getEstimatedContextTokens()`, passed `session.getEffectiveContextWindowTokens()` into `buildHudFooterSnapshot()`, and refreshed footer chrome live during streaming and tool execution so `ctx %` never sticks at `0%`.
- **ACP Stdio EOF Draining (`psionic-code acp`):** Tracked incoming JSON-RPC requests vs. sent responses before shutting down on `stdin` EOF so piped or EOF-adjacent `initialize` and RPC requests always emit their responses before exit.

## [0.2.0-rc.2] - 2026-12-16

### Fixed
- **Linux Terminal Glyph Compatibility:** Audited and replaced 24 Unicode glyphs missing from Linux `Cascadia Code` (eliminating square tofu boxes in the TUI on Linux).
- **WelcomeCard Live Status:** Updated `WelcomeCard` model/endpoint handles dynamically on connect so the header never stays stuck on `Connecting…`.
- **Malformed XML Tool-Call Recovery:** Added automatic post-tool empty/malformed XML tool-call recovery (`</parameter></function></tool_call>`) and reasoning tag sanitization so turns never stall prematurely.

## [0.2.0-rc.1] - 2026-12-16

### Added
- **Local-Psionic-Only v0.2 Architecture:** Full 4-wave v0.2 release with 100% local Psionic inference (zero cloud/BYOK/OTLP/updater/Ollama/LM Studio in shipped v0.2), full unsandboxed bash + webfetch + websearch + MCP + HTTP hooks, PirateFace + NostrFace BEP 52 swarm downloads, interactive modals (`/config`, `/model`, `/permissions`, `/tasks`, `/diff`, `/copy`, `/resume`, `/context`, `/doctor`, `/mcp`, `/plugins`, `/hooks`, `/agents`, `/skills`, `/memory`, `/stats`, `/export`), local Metal `/voice`, loopback `/ide` bridge, Task DAG board, Jupyter notebook tools, bundled skills, and shell completions.
- **SemVer Prerelease Dist-Tag Routing:** Automatic `rc` / `beta` / `alpha` / `canary` dist-tag inference with footgun guard preventing accidental prerelease publishes to `latest`.

## [0.1.18] - 2026-12-10

### Added
- Previous `latest` stable CLI release line prior to the v0.2 local-Psionic architecture.
