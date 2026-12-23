---
path: /docs/psionic-code
mdPath: /docs/psionic-code.md
title: Psionic Code — Terminal Coding Agent
navLabel: Overview & Quickstart
group: Psionic Code
order: 41
description: "Psionic Code is OpenAgents' fullscreen Effect v4 and @opentui/core terminal coding agent with OpenAgents Cloud (Neon, Carbon, PQ4A) and Local Apple Silicon Metal inference, parallel subagents, MCP, skills, checkpoints, and /goal + /persistent modes."
schemaType: TechArticle
keywords: psionic code, psi, terminal coding agent, tui, opentui, effect, subagents, mcp, goal mode, persistent mode, neon, carbon, pq4a
---
# Psionic Code

**Psionic Code** (`apps/psionic-code`, command `psionic-code` / `psi`) is OpenAgents' clean-room **Effect v4** and **`@opentui/core`** fullscreen terminal coding agent. It pairs high-speed terminal UX (real streaming Markdown, rounded tables, syntax-highlighted code blocks, live thinking traces, tokens-per-second telemetry, and interactive `/` & `@` autocomplete) with **both OpenAgents Cloud models and zero-cost Local Apple Silicon Metal inference**.

## Core capabilities

- **Unified Cloud + Local inference** — Connect to OpenAgents Cloud (**Gemini 4 Neon**, **Gemini 4 Carbon**, **PQ4A**, **DeepSeek V4.1 Flash**, plus BYOK keys) or auto-boot local Apple Silicon Metal models (`local/pq4a`, `local/psionic-inkling-2-mini`) at `$0.00`.
- **Reasoning-level control** — Set explicit reasoning effort (`off`, `low`, `medium`, `high`, `xhigh`, `auto`) independently for the main agent and delegated subagents across both Cloud and Local endpoints.
- **Parallel native subagents** — Delegate `explore` (read-only), `plan` (read-only), and `general` (read/write/shell) subagents in parallel, route subagents to Neon or Carbon via OpenAgents Cloud, and inspect/steer live subagent chats directly beneath the composer.
- **Codex-parity `/goal` and `/persistent` modes** — Run autonomous multi-turn goals with `get_goal` / `create_goal` / `update_goal` tools, token & time budgets, strict completion audits, and persistent open-todo follow-ups.
- **Workspace tools, MCP, skills & checkpoints** — Full read/write/edit/bash tools synced with OpenAgents Desktop, interactive `auto` / `plan` / `ask` permission modes, modular System One `ModuleStack` management, `kind:30212` + `BEP-52` publishing, `<20s` `StackQuarantineGate` `LOCO` attribution & `W5` Cartridge DiLoCo (`psi module`, `psi module publish`, `psi module eval`, `psi earn compute`, `psi decision probe`, `/module`), git workspace checkpoints (`/checkpoint`, `/undo`), `stdio` + Streamable `http` MCP client (`/mcp`), `SKILL.md` skills (`/skills`), and persistent JSONL sessions (`psi resume`).

## Quickstart

### Run from the OpenAgents monorepo

Psionic Code's fullscreen TUI runs on **Bun >= 1.3.14** (or **Node >= 26.4.0**), while headless `-p` streaming mode also runs directly on **Node 24+**.

```sh
# Start interactive fullscreen TUI from the monorepo
pnpm --dir apps/psionic-code dev

# Or run directly with Bun
bun apps/psionic-code/src/cli.ts
```

Optional shell shortcut (`psi`) in `~/.zshrc`:

```sh
alias psi='bun /path/to/openagents/apps/psionic-code/src/cli.ts'
```

### Authenticate with OpenAgents Cloud

Unlock hosted **Gemini 4 Neon**, **Gemini 4 Carbon**, **PQ4A**, and **DeepSeek V4.1 Flash** via your OpenAgents account:

```sh
# Browser OAuth (WorkOS AuthKit PKCE)
psionic-code login

# Headless 6-digit email verification code
psionic-code login --email you@domain.com

# Or save an OpenAgents API key directly
psionic-code login --api-key oa_live_...

# Inspect active account & USD credit balance
psionic-code whoami
```

### Run interactive or headless sessions

```sh
# Unified mode: discovers both OpenAgents Cloud and Local Metal models
psionic-code

# Cloud mode on Gemini 4 Neon with subagents routed to Gemini 4 Carbon
psionic-code --cloud -m neon --effort high --subagent-model carbon --subagent-effort low

# Local Apple Silicon Metal mode ($0.00, auto-boots local/pq4a)
psionic-code --local -m local/pq4a

# Headless streaming turn with NDJSON events
psionic-code --cloud -m neon -p "Audit package.json dependencies" --json

# Resume the latest saved session for the current directory
psionic-code resume
```

## Architecture

Psionic Code is organized as a strict 9-layer Effect v4 application in `apps/psionic-code/src/` that reuses OpenAgents' shared workspace packages (`@openagentsinc/agent`) rather than duplicating tool or discovery logic:

- **Contracts (`src/contracts/`)** — Typed Effect `Schema` definitions for IDs, tool pools (`assembleToolPool`), permissions, and slash commands.
- **Auth & Preferences (`src/auth/`, `src/chat/preferences.ts`)** — WorkOS PKCE / Magic Auth / API key credential store and persisted model, mode, reasoning effort, subagent, harness, and theme preferences.
- **Provider & Streaming Engine (`src/chat/provider.ts`, `src/chat/session.ts`)** — Unified model catalog discovery, SSE parser with `<think>` splitting and server telemetry, prompt-cache-safe tool partitioning, and bounded multi-round tool loops.
- **Autonomous Modes (`src/chat/subagent.ts`, `src/chat/goalMode.ts`, `src/chat/rsiMode.ts`)** — Parallel depth-1 subagents (`SubagentRegistry`), Codex-parity `/goal` + `/persistent` continuation state machine, and OpenAgents `/rsi` scientific hillclimbing loops with local + Cloud RSI-as-a-Service support.
- **Tools, MCP & Skills (`src/tools/`, `src/mcp/`, `src/skills/`)** — Shared workspace tools, `todowrite`/`todoread`, SSRF-safe `webfetch`, JSON-RPC 2.0 `stdio` + Streamable `http` MCP client, and unified `SKILL.md` discovery.
- **Fullscreen TUI (`src/tui/`)** — `@opentui/core` alternate-screen renderer with streaming Markdown, inline colored diffs, `/` & `@` autocomplete, under-input subagent panel, and `dark`/`light`/`none` themes.

## Documentation map

- **[Models, Cloud & Reasoning]({{origin}}/docs/psionic-code/models-and-reasoning)** — Cloud auth, Neon & Carbon setup, local Metal auto-boot, reasoning effort levels, and PQ4A decoder harness profiles.
- **[Subagents & Delegation]({{origin}}/docs/psionic-code/subagents)** — Parallel `explore` / `plan` / `general` subagents, Neon/Carbon subagent routing, live TUI switcher, and headless delegation.
- **[/goal & /persistent Modes]({{origin}}/docs/psionic-code/goal-and-persistent)** — Autonomous multi-turn goal loops, token budgets, completion audits, goal tools, and persistent proactivity.
- **[/rsi Mode (Self-Improvement)]({{origin}}/docs/psionic-code/rsi-mode)** — Autonomous Champion/Challenger hillclimbing loops, `F1..F8` autopsies, `L-A..L-F` levers, exact McNemar + bootstrap promotion gates, and OpenAgents Cloud RSI-as-a-Service.
- **[Tools, MCP & Skills]({{origin}}/docs/psionic-code/tools-mcp-and-skills)** — Workspace tools, `auto`/`plan`/`ask` permission modes, git checkpoints (`/undo`), MCP servers, `SKILL.md` skills, and `AGENTS.md` instructions.
- **[CLI, Commands & Shortcuts]({{origin}}/docs/psionic-code/cli-and-tui-reference)** — Full CLI flags, every in-chat slash command, keyboard shortcuts, themes, and local storage paths.
