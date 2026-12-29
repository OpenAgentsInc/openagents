---
path: /docs/psionic-code/cli-and-tui-reference
mdPath: /docs/psionic-code/cli-and-tui-reference.md
title: CLI Flags, Slash Commands & Shortcuts — Psionic Code
navLabel: CLI, Commands & Shortcuts
group: Psionic Code
order: 47
description: "Complete reference for Psionic Code CLI flags, in-chat slash commands, keyboard shortcuts, themes, session management, and local file storage paths."
schemaType: TechArticle
keywords: psionic code cli, slash commands, keyboard shortcuts, themes, sessions, resume, compact, diff, export
---
# CLI Flags, Slash Commands & Shortcuts

Complete reference for driving **Psionic Code** (`psionic-code` / `psi`) from the command line and inside the fullscreen `@opentui/core` TUI.

## CLI commands & flags

```text
Usage:
  psionic-code [options]                      Start interactive @opentui/core chat
  psionic-code resume [id|file.atif.jsonl]    Resume a saved session or import an ATIF trajectory
  psionic-code export [id] [options]          Export a saved session as ATIF-v2.0 (--atif|--jsonl|--events|--md|--upgrade)
  psi plugin <list|inspect|install|enable|disable|approve|remove|validate|test|eval>
  psi module <ls|inspect|mount|unmount|eval|publish|install> [--manifest PATH] [--json]
  psi decision <probe|manifest|trace|status> [--manifest PATH] [--input TEXT] [--json]
  psi cap <list|schema|namespace fn>          Invoke or inspect admitted plugin capabilities
  psionic-code login [--email ADDR]           Log in to OpenAgents Cloud (browser or email code)
  psionic-code logout                         Log out of OpenAgents Cloud
  psionic-code whoami [--json]                Show logged-in OpenAgents account & credits
  psi cloud <whoami|status|teams|team|envs|env|hosts|conversations|use|unbind|api>
  psi earn <status|on|off|scan|import|sell|compute|refund|history|ask> [--json]  Zero-cost Gemini Helium Earn Mode, W5 Cartridge DiLoCo, Dave trace sales & refunds
  psionic-code -p "your prompt" [--json]      Run headless streaming chat turn
```

### Options

| Flag | Description |
|---|---|
| `--cloud` | Force Cloud mode (OpenAgents Gateway & BYOK providers only) |
| `--local` | Force Local mode (local Psionic Metal & loopback servers only) |
| `--mode auto\|cloud\|local` | Select execution mode (default `auto`) |
| `-m, --model MODEL` | Select main model ID or alias (e.g. `neon`, `carbon`, `openagents/pq4a`, `local/pq4a`) |
| `--subagent-model MODEL` | Default model for subagents (e.g. `neon`, `carbon`, `inherit`) |
| `--effort LEVEL` | Reasoning level for Cloud & Local models: `off`, `low`, `medium`, `high`, `xhigh`, `auto` |
| `--profile PROFILE` | Zeratul Day-to-Day escalation & published-GA budget profile: `frugal`, `balanced`, or `max-speed` |
| `--analysis` | Enable Zeratul Live Analysis Mode & Golden Trace Contract auditing for the session |
| `--subagent-effort LEVEL` | Default reasoning level for subagents: `off`, `low`, `medium`, `high`, `xhigh`, `auto`, `inherit` |
| `--harness PROFILE` | PQ4A local decoder harness profile: `off`, `fast`, `balanced`, `peak`, `auto` |
| `--base-url URL` | Explicit OpenAI-compatible or local Psionic server URL |
| `--goal OBJECTIVE` | Start an autonomous multi-turn thread goal (`/goal` mode) |
| `--goal-budget TOKENS` | Optional token budget cap for `--goal` / `--rsi` (e.g. `200k`, `1m`) |
| `--rsi OBJECTIVE` | Start an autonomous OpenAgents RSI recursive self-improvement loop (`/rsi` mode) |
| `--rsi-bench CMD` | Reproducible benchmark command for `--rsi` |
| `--rsi-cap USD` | Monthly Cloud USD credit cap for `--rsi` (e.g. `$25` or `40`) |
| `--rsi-cloud` | Onboard and run `--rsi` against OpenAgents Cloud RSI-as-a-Service |
| `--max-rounds N\|infinite` | Maximum tool rounds per turn (`0` or `infinite` = unlimited; default `infinite`) |
| `--max-continuations N\|infinite` | Maximum automatic continuation turns for `--goal` / `--rsi` / `--persistent` (`0` or `infinite` = unlimited; default `infinite`) |
| `--persistent` | Start session in persistent mode (`/persistent`) |
| `--theme dark\|light\|none` | Terminal color theme preset (also respects `PSIONIC_THEME` and `NO_COLOR`) |
| `--resume [id\|file.atif.jsonl]` | Resume latest/specific saved session or import an `.atif.jsonl`, `.atif-e.jsonl`, or `.atif.json` trajectory |
| `-o, --output PATH` | Destination file path for `psionic-code export` |
| `-f, --format atif\|jsonl\|events\|md` | Export format (`--atif` / `--jsonl` default `.atif.jsonl`, `--events` `.atif-e.jsonl`, `--md` Markdown) |
| `--upgrade PATH` | Upgrade an existing ATIF file or directory in place to `ATIF-v2.0` `.atif.jsonl` |
| `--no-redact` / `--raw` | Skip default secret redaction on export |
| `--force` | Overwrite an existing file at an explicit export path |
| `--system TEXT` | Override system prompt |
| `-p, --print TEXT` | Run non-interactive streaming prompt to stdout |
| `--headless` | Run `--goal` non-interactively without launching the TUI |
| `--json` | Emit structured NDJSON events in headless mode |
| `--email ADDR` | Headless 6-digit WorkOS Magic Auth login (`psionic-code login`) |
| `--provider NAME` | OAuth provider (`authkit`, `google`, `apple`) |
| `--api-key KEY` | Save an OpenAgents API key (`oa_live_...` / `oa_at_...`) |
| `--no-browser` | Print OAuth login URL without opening a browser |
| `-v, --version`, `-h, --help` | Print version or help and exit |

## In-chat slash commands

### Models, auth & execution modes

| Command | Action |
|---|---|
| `/model [number\|id\|alias]` | List grouped Cloud and Local models or switch live (`neon`, `carbon`, `local/pq4a`, …) |
| `/mode [auto\|cloud\|local]` | Switch execution mode live |
| `/effort [off\|low\|medium\|high\|xhigh\|auto]` | Set reasoning level for Cloud and Local models |
| `/harness [off\|fast\|balanced\|peak\|auto]` | Set PQ4A local decoder harness profile |
| `/perm [auto\|plan\|ask]` | Switch tool permission mode (same as `Shift+Tab`) |
| `/theme <dark\|light\|none>` | Switch TUI color theme live |
| `/login [email\|code\|key]` | Log in to OpenAgents Cloud |
| `/logout`, `/whoami` | Log out or display active account and USD credit balance |

### Autonomous modes & subagents

| Command | Action |
|---|---|
| `/goal [<objective> \| --budget <n> <objective>]` | Start or inspect an autonomous multi-turn thread goal |
| `/goal edit\|pause\|resume\|clear` | Edit objective, pause, resume, or clear the thread goal |
| `/rsi [<objective> \| --bench "<cmd>" --cap $25 ...]` | Start or inspect an autonomous OpenAgents RSI Champion/Challenger hillclimbing loop (see [`/rsi` Mode]({{origin}}/docs/psionic-code/rsi-mode)) |
| `/rsi status\|scorecard\|run-shift\|pause\|resume\|cap\|mine\|clear` | Manage local or Cloud RSI loops, render Markdown scorecards, run bounded 5-stage shifts, update USD caps, or cold-start mine 3-split benchmarks |
| `/persistent [on\|off\|status]` | Toggle Codex-parity persistent execution mode |
| `/agents` | Show subagent profiles, defaults, and available cloud models |
| `/agents model <neon\|carbon\|id\|inherit>` | Set and persist the default subagent model |
| `/agents effort <off\|low\|medium\|high\|xhigh\|auto\|inherit>` | Set and persist the default subagent reasoning level |

### Sessions, history, diffs & checkpoints

| Command | Action |
|---|---|
| `/sessions` | List saved JSONL sessions for the current working directory |
| `/resume [number\|id\|latest\|file.atif.jsonl]` | Visually replay and continue a saved session or imported ATIF trajectory |
| `/fork` | Branch the current conversation into a new JSONL session |
| `/compact [focus]` | Summarize and compress conversation context to reclaim token budget |
| `/find <text>` | Search matching lines across the current session transcript |
| `/diff [--staged]` | Show colored unified working-tree git diff |
| `/export [path] [--atif\|--jsonl\|--events\|--md] [--no-redact] [--all] [--force]` | Export the current session (or active subagent view) as a validated, secret-redacted `ATIF-v2.0` trajectory (default `~/.openagents/exports/psionic-code-<stamp>-<id>.atif.jsonl`), `.atif-e.jsonl` event stream, or Markdown; copies path to clipboard |
| `/checkpoint [label]`, `/checkpoints`, `/undo [id]` | Save, list, and restore git workspace checkpoints |

### Tools, MCP, skills & diagnostics

| Command | Action |
|---|---|
| `/tools` | List active workspace and productivity tools |
| `/todos` | Display current session `todowrite` checklist |
| `/mcp [status\|connect\|disconnect\|refresh]` | Discover and manage `stdio` and Streamable `http` MCP servers |
| `/plugins [list\|inspect\|install\|enable\|disable\|approve\|remove\|validate\|test\|eval]` | Open Plugins Control Center or manage 4-tier `openagents-plugin.json` v2 packages, quarantine, and Psionic Gym verification |
| `/module [ls\|inspect\|mount\|unmount\|eval]` | Inspect shared `ZTR1` `mmap` trunk residency, mount/unmount `ZCT1` cartridges, `ZEG1` `0-VRAM` overlays, and `Class-E` Wasm weight cores, or run `<20s` `StackQuarantineGate` `LOCO` attribution |
| `/plugin-studio [<workflow> \| confirm <digest> \| discard \| status]` | Scaffold and verify a candidate plugin in `$TMPDIR` scratch with Psionic Gym (`0` live writes until `confirm <digest>`) |
| `/earn [on\|off\|status\|lanes\|traces\|history\|<question>]` | Open the zero-cost Google Gemini Helium Earn Mode concierge (`psionic/oa-earn`) to sell scrubbed `ATIF-v2.0` traces via Dave (`0`-fee Spark sats) and pre-configure upcoming Earn lanes |
| `/skills` & `/<skill-name> [args]` | List or invoke discovered `SKILL.md` skills and custom Markdown commands |
| `/agent [zeratul\|pq4a\|status]` | Switch primary agent (`zeratul` / `pq4a`) or inspect live 3-tier Zeratul stack (`:8093` PQ4A, `:8094` Zealot `N/10` ZCT1, `:8095` Dragoon `Compact`/`Apply`/`Tassadar`) |
| `/profile [frugal\|balanced\|max-speed\|status]` | Inspect or switch Zeratul Day-to-Day escalation & published-GA budget profile (`Frugal`, `Balanced`, `Max-Speed`) |
| `/analysis [on\|off\|run\|neon\|carbon\|pin\|fucked\|fix\|issue]` | Open Zeratul Live Analysis Mode & Golden Trace Contract modal (`6`-gate strip, Physics-Ceiling `J` score, 4-bucket critique, `Pin Golden`, `Mark Fucked`, `Fix session`, `File issue`) |
| `/agent jarvis [on\|off\|status\|confirm\|undo\|<utterance>]` | Toggle or invoke the opt-in System-1 JARVIS UI navigation executor (`OA_UI_JARVIS_ENABLED=1`, `oa.ui.cmd.v1`) for modulo pane batches, `#authority`-locked config inspection, confirmation-gated doc ops, and 3D floor-grid pane docking |
| `/status`, `/usage`, `/log` | Show active endpoint/goal/persistent state, token usage, or JSONL log path |
| `/clear`, `/help`, `/exit` | Clear conversation, show help, or exit cleanly |

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Enter` | Submit prompt (or submit exact-matched `/` command / `@file` mention) |
| `Shift+Enter` | Insert newline in the scrollable multiline composer (`1..8` rows) |
| `/` or `@` | Open interactive slash command palette or fuzzy `@file` mention popup |
| `Tab` | Accept highlighted `/` command or `@file` autocomplete suggestion |
| `↑` / `↓` | Navigate persistent cross-session prompt history (at top/bottom composer row) |
| `↓` (at bottom row) | Enter the under-input subagent panel when subagents exist |
| `Shift+Tab` | Cycle permission mode (`auto` → `plan` → `ask`) |
| `Ctrl+O` | Toggle thinking trace visibility live |
| `Ctrl+L` | Clear screen |
| `PgUp` / `PgDn` | Scroll transcript or active subagent chat |
| `Esc` | Interrupt active stream (and pause an active `/goal`), dismiss popup, or exit subagent view |
| `Ctrl+C` ×2 | Exit Psionic Code cleanly |

## Local storage layout

All persistent state stays under `~/.openagents/psionic-code/`:

| Path | Contents |
|---|---|
| `~/.openagents/psionic-code/auth.json` | OpenAgents Cloud OAuth / API key credentials (`0600`) |
| `~/.openagents/psionic-code/preferences.json` | Persisted `mode`, `model`, `subagentModel`, `subagentEffort`, `reasoningEffort`, `decoderHarness`, and `theme` |
| `~/.openagents/psionic-code/history.json` | Cross-session composer prompt history |
| `~/.openagents/psionic-code/sessions/*.jsonl` | Per-session JSONL transcripts for `/sessions` and `psi resume` |
| `~/.openagents/psionic-code/goals/*.json` | Persisted `/goal` state and token/time usage per session |
| `~/.openagents/psionic-code/rsi/*.json` | Persisted `/rsi` loop state, Baseline → Champion trajectory, and experiment receipts (`0600`) |
| `~/.openagents/exports/*.atif.jsonl` | Validated, secret-redacted `ATIF-v2.0` trajectories written by `/export` and `psionic-code export` (`0600`) |
| `~/.openagents/psionic-code/earn.json` | Persisted `/earn` state, upcoming lane opt-ins, and settled Spark L2 trace-sale receipts (`0600`) |
| `~/.openagents/psionic-code/mcp.json` | Optional user-level MCP server configuration |
