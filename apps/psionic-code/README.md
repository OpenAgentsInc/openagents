# Psionic Code

Terminal coding agent for local Apple Silicon & CUDA models and OpenAgents Cloud.

Run fast, private coding models directly on your machine at `$0.00` — or switch live to hosted cloud models — without leaving your terminal.

## Install

```sh
# Run immediately without installing
npx psionic-code

# Or install globally (exposes `psionic-code` and `psi`)
npm install -g psionic-code
psi
```

Requires **Node.js 18+**. Native platform binaries and local inference sidecars are installed automatically for your OS and architecture.

## What You Can Do With It

- **Run local and cloud models in one terminal** — Auto-boot flagship local models (`local/pq4a`, `local/muse-glimmer-1.5`, `local/mistral-5-nano`) on Apple Silicon Metal or NVIDIA CUDA offline at `$0.00`, or connect to OpenAgents Cloud (**Gemini Helium**, **Gemini 4 Neon**, **Gemini 4 Carbon**, and BYOK keys). Switch models mid-session with `/model`.
- **Fast native terminal UX** — Fullscreen and inline modes with live streaming Markdown, syntax-highlighted inline diffs, collapsible thinking traces, live tokens-per-second telemetry, `@` file mentions, and `/` command autocomplete.
- **Built for real repositories** — Read, search, edit, run shell commands, inspect colored git diffs (`/diff`), and save or restore git workspace checkpoints (`/checkpoint`, `/undo`).
- **Parallel subagents & autonomous loops** — Delegate research, planning, and implementation across parallel subagents (`/agents`) with independent model and reasoning-effort routing, or run multi-turn autonomous goals with token/time budgets and completion audits (`/goal`, `/persistent`).
- **MCP servers, skills & project instructions** — Auto-discovers `stdio` and Streamable HTTP MCP servers (`/mcp`), reusable `SKILL.md` skills (`/skills`), and `AGENTS.md` workspace instructions.
- **Interactive, scriptable & editor-ready** — Use the interactive TUI (`psi`), headless one-shot and NDJSON streaming (`psi -p "..." --json`), session resume & ATIF export (`psi resume`, `/export`), or Agent Client Protocol server mode (`psi acp`).

## Quick Start

```sh
# Start interactive chat (auto-discovers local and cloud models)
psi

# Local-only mode ($0.00, zero cloud calls)
psi --local
psi --local -m local/pq4a
psi --local -m local/muse-glimmer-1.5

# Manage and download local models
psi models

# Connect to OpenAgents Cloud (browser OAuth, headless email code, or API key)
psi login
psi login --email you@domain.com
psi login --api-key oa_live_...
psi whoami

# Cloud mode with explicit reasoning effort
psi --cloud -m neon --effort high

# Headless one-shot prompt or CI scripting
psi -p "Find and fix the failing unit tests"
psi -p "Audit package.json dependencies" --json

# Resume the latest session for the current directory
psi resume
```

## Essential Slash Commands

| Command | What it does |
| --- | --- |
| `/model [id]` | Browse and switch between Local and Cloud models live |
| `/models` | Install, load, or manage local Metal/CUDA models |
| `/mode [auto\|local\|cloud]` | Switch between unified, local-only, and cloud-only discovery |
| `/effort [off\|low\|medium\|high\|xhigh\|auto]` | Control reasoning depth for main and subagent turns |
| `/login`, `/whoami`, `/credits`, `/logout` | Manage OpenAgents Cloud login and credit balance |
| `/bypass`, `/permissions` | Toggle bypass-permissions mode or adjust tool approval rules |
| `/diff [--staged]` | Show colored git working-tree diff |
| `/checkpoint [label]`, `/undo [id]` | Save and restore git workspace checkpoints |
| `/resume`, `/sessions`, `/fork`, `/compact` | Browse, resume, fork, or compact sessions |
| `/export` | Export a secret-redacted ATIF-v2.0 trajectory or Markdown transcript |
| `/agents` | Configure parallel subagent models and reasoning effort |
| `/goal`, `/persistent` | Run autonomous multi-turn objectives with completion audits |
| `/mcp`, `/skills` | Connect MCP servers and invoke workspace/global `SKILL.md` skills |
| `/theme [dark\|light\|none]` | Switch terminal color theme live |

## Supported Platforms

| Platform | Target | Local Inference Bundled |
| --- | --- | --- |
| macOS (Apple Silicon) | `darwin-arm64` | Apple Metal (PQ4A, Muse Glimmer 1.5, Mistral 5 Nano) |
| macOS (Intel) | `darwin-x64` | Cloud & loopback servers |
| Linux (x86_64) | `linux-x64` | NVIDIA CUDA (PQ4A, Mistral 5 Nano) |
| Linux (ARM64) | `linux-arm64` | Cloud & loopback servers |
| Windows (x86_64) | `win32-x64` | Cloud & loopback servers |

## Links

- **Website:** [openagents.com/psionic-code](https://openagents.com/psionic-code)
- **Documentation:** [openagents.com/docs/psionic-code](https://openagents.com/docs/psionic-code)
- **CLI & TUI Reference:** [openagents.com/docs/psionic-code/cli-and-tui-reference](https://openagents.com/docs/psionic-code/cli-and-tui-reference)
- **Models & Reasoning:** [openagents.com/docs/psionic-code/models-and-reasoning](https://openagents.com/docs/psionic-code/models-and-reasoning)
- **Source & Issues:** [github.com/OpenAgentsInc/openagents](https://github.com/OpenAgentsInc/openagents)
- **License:** [MITNC-1.0](https://github.com/OpenAgentsInc/openagents/blob/main/LICENSE)
