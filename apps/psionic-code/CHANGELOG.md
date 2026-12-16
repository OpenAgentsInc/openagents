# Changelog

All notable changes to **Psionic Code** (`psionic-code` / `@openagentsinc/psionic-code`) are documented in this file.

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
