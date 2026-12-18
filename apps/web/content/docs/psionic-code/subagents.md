---
path: /docs/psionic-code/subagents
mdPath: /docs/psionic-code/subagents.md
title: Subagents & Parallel Delegation — Psionic Code
navLabel: Subagents & Delegation
group: Psionic Code
order: 43
description: "Delegate parallel explore, plan, and general subagents in Psionic Code, route subagents to Gemini 4 Neon or Gemini 4 Carbon via OpenAgents Cloud, configure reasoning levels per subagent, and inspect live chats in the under-input subagent panel."
schemaType: TechArticle
keywords: psionic code subagents, parallel delegation, agent tool, neon subagent, carbon subagent, explore, plan, general, coordinator panel
---
# Subagents & Parallel Delegation

Psionic Code includes a native, concurrency-safe `agent` tool and a live `SubagentRegistry` that let the main agent spawn multiple isolated child agents in parallel, each with its own clean context window, least-privilege tool pool, model selection, and reasoning effort level.

## Subagent profiles

| Profile (`subagent_type`) | Tool access | Best for |
|---|---|---|
| `explore` | Read-only (`read`, `list`, `glob`, `grep`, `env_info`) | Codebase search, tracing call paths, auditing configs, gathering line-numbered evidence |
| `plan` | Read-only (`read`, `list`, `glob`, `grep`, `env_info`) | Architecture analysis, interface design, step-by-step implementation plans |
| `general` | Full workspace tools (`read`, `list`, `glob`, `grep`, `env_info`, `write`, `edit`, `bash`) | Self-contained feature implementation, refactoring, running builds and test suites |

### Safety & concurrency invariants

- **Parallel execution:** Multiple `agent(...)` tool calls emitted in the same parent turn execute concurrently in parallel.
- **Depth-1 recursion guard:** Child subagents never receive the `agent` tool and cannot spawn nested subagents.
- **Bounded tool rounds:** Each subagent runs for `max_turns` tool rounds (default `6`, clamped to `1..12`) and returns a structured `<subagent_result id="..." type="..." model="..." reasoning_effort="..." tools="..." tokens="..." duration_ms="...">` report to the parent session.

## Routing subagents to Neon & Carbon via OpenAgents Cloud

Subagents support **per-call** and **session-default** model and reasoning overrides, including **hybrid delegation** (for example, running your main session on local Apple Silicon `local/pq4a` while routing specific subagents to Cloud Gemini 4 Neon or Carbon — or running main on Neon at `high` effort while delegating research subagents to Carbon at `low` effort).

### Configure default subagent model & reasoning effort

From the CLI:

```sh
# Main on Neon (high effort), subagents default to Carbon (low effort)
psionic-code --cloud -m neon --effort high --subagent-model carbon --subagent-effort low

# Local PQ4A main delegating subagents to Cloud Neon
psionic-code --mode auto -m local/pq4a --subagent-model neon --subagent-effort medium
```

Inside interactive chat (persisted to `~/.openagents/psionic-code/preferences.json`):

```text
/agents                           # Show profiles, active defaults, and available cloud models
/agents model helium              # Route subagents to google/gemini-4-helium
/agents model carbon              # Route subagents to google/gemini-4-carbon
/agents model neon                # Route subagents to google/gemini-4-neon
/agents model inherit             # Inherit the active main model
/agents effort low                # Set default subagent reasoning effort
/agents effort inherit            # Inherit the active main reasoning effort
```

### Per-call `agent` tool parameters

Even when a default subagent model or effort is configured, the main agent can override either parameter on any individual `agent` call:

```json
{
  "subagent_type": "explore",
  "description": "Audit auth middleware",
  "prompt": "Find all files handling bearer token verification and report line numbers.",
  "model": "carbon",
  "reasoning_effort": "low",
  "max_turns": 6
}
```

- `model`: Accepts any active catalog model ID or alias (`"helium"`, `"google/gemini-4-helium"`, `"neon"`, `"google/gemini-4-neon"`, `"carbon"`, `"google/gemini-4-carbon"`, `"inherit"`, etc.).
- `reasoning_effort`: Accepts `"off"`, `"low"`, `"medium"`, `"high"`, `"xhigh"`, `"auto"`, or `"inherit"`.

## Live under-input subagent panel (TUI)

When subagents are active or completed, Psionic Code renders a compact interactive panel directly beneath the composer (`CoordinatorTaskPanel`):

```text
  ⏺ main
❯ ○ explore: Audit auth middleware ▶ 2.4s · ↓ 1,420 tokens · x to stop
  ○ general: Add regression tests ⏸ 14.2s · ↓ 3,890 tokens · x to clear
```

### Panel keyboard navigation

- Press **`↓`** from the bottom line of the composer to enter the subagent list.
- Press **`↑` / `↓`** to move between `main` and each subagent row.
- Press **`Enter`** to open that subagent's live streaming chat transcript (showing its resolved model, thinking traces, tool calls, and replies).
- While viewing a completed subagent chat, type directly in the composer to **send a follow-up message** to that specific subagent.
- Press **`x`** on a highlighted row to **stop** a running subagent or **dismiss** a finished one.
- Press **`Esc`** (or select `main`) to return to the main transcript.

## Programmatic headless delegation

Headless mode (`-p` / `--json`) resolves the full Cloud + Local model catalog and forwards `--subagent-model` and `--subagent-effort`, so scripted pipelines can run parallel delegated tasks and consume structured NDJSON events:

```sh
psionic-code --cloud -m neon --effort high \
  --subagent-model carbon --subagent-effort low \
  -p "Use two explore subagents in parallel to inspect apps/psionic-code/package.json and apps/web/package.json, then compare their dependencies." \
  --json
```
