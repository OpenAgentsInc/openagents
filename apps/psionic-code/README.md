# Psionic Code (`apps/psionic-code`)

Clean-room **Effect v4** + **`@opentui/core`** terminal coding agent with **both OpenAgents Cloud mode and Local Psionic Metal mode**, full Claude Code fullscreen geometry, real streaming Markdown, native parallel subagents, MCP support, skills, git checkpoints, and permission modes.

## Quick Start (Cloud + Local)

```sh
# Log in to OpenAgents Cloud (browser OAuth via WorkOS AuthKit, or headless email code)
psi login
psi login --email you@domain.com
psi login --api-key oa_live_...
psi whoami
psi logout

# Start interactive fullscreen @opentui/core chat (auto-discovers BOTH Cloud + Local models)
psi
psi --cloud          # OpenAgents Cloud Gateway / BYOK providers only
psi --local          # Local Psionic Metal / loopback chat servers only
psi --theme light    # Theme presets: dark | light | none (respects PSIONIC_THEME / NO_COLOR)
psi resume [id]      # Resume latest (or specific) saved session for this folder

# Autonomous /goal and /persistent modes (OpenAI Codex parity)
psi --goal "Fix open issue and verify tests" --goal-budget 200k
psi --persistent --cloud -m neon --effort high
psi --goal "Resolve issue #123" --headless --json
psi -p "Explain Effect Fiber interruption in 3 bullets"
psi --cloud -m neon --effort high -p "Hello"
psi --cloud -m carbon --effort medium --subagent-model neon --subagent-effort low -p "Analyze this repo"
psi --local -p "Hello" --json
```

## Keyboard Shortcuts & Composer

- `Enter` — Submit prompt (or accept/run `/` command and `@file` autocomplete)
- `Shift+Enter` — Insert newline in the multiline scrollable composer (`1..8` rows)
- `/` & `@` — Interactive slash command palette and fuzzy workspace `@file` mention popup (`↑`/`↓`/`Tab`/`Enter`/`Esc`); `@relative/path` mentions automatically attach bounded file excerpts
- `↑` / `↓` — Persistent cross-session prompt history (`~/.openagents/psionic-code/history.json`); pressing `↓` at the bottom line enters the under-input subagent panel (`Enter` opens live subagent chat, `Esc` returns to main)
- `Shift+Tab` — Cycle permission mode (`auto` → `plan` read-only → `ask` interactive `[y] Yes · [a] Always · [n] No` approval bar)
- `Ctrl+O` — Toggle thinking trace visibility live
- `Ctrl+L` — Clear screen
- `Esc` — Cancel active stream or dismiss popup; `Ctrl+C` ×2 exits cleanly

## In-Chat Slash Commands

### Models, Auth & Modes

- `/login` — Open browser OAuth (or `/login email <addr>`, `/login code <addr> <6-digits>`, `/login key <token>`)
- `/logout` & `/whoami` — Manage OpenAgents Cloud session and view USD credits
- `/mode [auto|cloud|local]` — Switch between unified, Cloud-only, and Local-only mode live
- `/model [id|#]` — View grouped **Cloud** (`google/gemini-4-neon` / `neon`, `google/gemini-4-carbon` / `carbon`, `openagents/pq4a`, …) and **Local** models and switch (local Psionic Metal models auto-boot)
- `/harness [profile]` — Switch PQ4A decoder harness profile
- `/perm [auto|plan|ask]` — Switch permission mode (`auto`, read-only `plan`, or interactive `ask`)
- `/theme [dark|light|none]` — Switch terminal color theme live

### Sessions, History & Inspection

- `/sessions`, `/resume [id|#|file.atif.jsonl]`, `/fork` — Browse, visually replay, branch saved JSONL sessions, or import an ATIF-v2.0 (`.atif.jsonl` / `.atif-e.jsonl`) or archival ATIF-v1.x trajectory
- `/compact [focus]` — Summarize and compress conversation context to reclaim token budget
- `/find <text>` — Search matching lines in the current session transcript
- `/diff [--staged]` — Display colored unified git working-tree diff (plus automatic inline diffs under `edit`/`write` calls)
- `/export [path] [--atif|--jsonl|--events|--md] [--no-redact] [--all] [--force]` — Export current conversation (or active subagent chat) as a validated, secret-redacted `ATIF-v2.0` trajectory (`.atif.jsonl` default in `~/.openagents/exports/`, `.atif-e.jsonl` event stream, or Markdown) with flat sibling subagent trajectories, canonical actions, and clipboard path copy; also available as `psionic-code export [id]` and `psionic-code export --upgrade <path>`
- `/checkpoint [label]`, `/checkpoints`, `/undo [id]` — Save, list, and restore git workspace checkpoints

### Tools, Subagents, MCP & Skills

- `/tools` — List active workspace tools (`read`, `list`, `glob`, `grep`, `env_info`, `write`, `edit`, `bash`, `agent`, `skill`, `todoread`, `todowrite`, `webfetch`, plus connected MCP tools)
- `/effort [off|low|medium|high|xhigh|auto]` — Set reasoning level for Cloud (Neon, Carbon, PQ4A, …) and Local models
- `/agents [model|effort <value>]` — List built-in parallel subagent profiles (`explore`, `plan`, `general`) or configure persisted default subagent model (`/agents model neon|carbon|inherit`) and reasoning effort (`/agents effort off|low|medium|high|xhigh|auto|inherit`)
- `/goal [<objective> | --budget <tokens> <objective> | edit <objective> | pause | resume | clear]` — Autonomous multi-turn goal pursuit (Codex `ext/goal` parity with `get_goal`, `create_goal`, `update_goal`, budget/time tracking, and strict completion audit)
- `/rsi [<objective> | status | scorecard | run-shift | pause | resume | cap <$USD> | mine <git|atif|support> | clear]` — Autonomous OpenAgents RSI Champion/Challenger hillclimbing (local workspace + OpenAgents Cloud RSI-as-a-Service, `F1..F8` autopsies, `L-A..L-F` levers, exact McNemar + bootstrap promotion gates, USD credit caps with `$5.00` reserve floor)
- `/persistent [on|off|status]` — Toggle Codex-parity persistent execution mode (`<persistent_mode>` proactivity, effort save/restore on toggle, and open-todo follow-ups)
- `/todos` — Inspect the current session todo checklist
- `/mcp [status|connect|disconnect|refresh]` — Discover and connect `stdio` and Streamable `http` MCP servers across `.mcp.json`, `~/.openagents/psionic-code/mcp.json`, Claude, Cursor, Codex, and Gemini configs
- `/skills` & `/<skill-name> [args]` — Discover and invoke workspace/global `SKILL.md` skills and custom `.agents/commands/*.md` slash commands
- `/status`, `/usage`, `/log`, `/clear`, `/help`, `/exit`

Workspace instructions (`AGENTS.md`, `CLAUDE.md`, `.openagents/instructions.md`) are discovered automatically and injected after the static prompt-cache boundary.

## Documentation & Build Plan

Start in [`docs/README.md`](docs/README.md):

1. [`docs/01-assessment-fork-vs-fresh.md`](docs/01-assessment-fork-vs-fresh.md) — Why Psionic Code starts fresh instead of forking `~/work/cc`.
2. [`docs/02-architecture-and-effect-mapping.md`](docs/02-architecture-and-effect-mapping.md) — 9-layer Effect v4 architecture, Claude Code → Effect v4 crosswalk, and `@opentui/core` TUI design.
3. [`docs/03-reuse-and-adaptation-matrix.md`](docs/03-reuse-and-adaptation-matrix.md) — Concrete file-by-file inventory of what to reuse directly, wrap, or build new across this monorepo and OpenCode.
4. [`docs/04-build-roadmap.md`](docs/04-build-roadmap.md) — Ordered 6-phase build plan with acceptance criteria, Vitest + `@anomaly/tear` gates, and real E2E verification requirements.
5. [`docs/05-opencode-study-and-adaptations.md`](docs/05-opencode-study-and-adaptations.md) — Findings from studying `anomalyco/opencode` (MIT).

## Verification Commands

```sh
pnpm --dir apps/psionic-code check
pnpm --dir apps/psionic-code test
pnpm effect:diagnostics:psionic-code
pnpm exec effect-tsgo --tsrs-lint=7.1.0-rc.2 vp lint apps/psionic-code/src
```
