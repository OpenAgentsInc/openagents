---
path: /docs/psionic-code/goal-and-persistent
mdPath: /docs/psionic-code/goal-and-persistent.md
title: /goal Mode & /persistent Mode — Psionic Code
navLabel: /goal & /persistent Modes
group: Psionic Code
order: 44
description: "Run autonomous multi-turn thread goals with token budgets, completion audits, and persistent proactivity in Psionic Code using /goal and /persistent modes."
schemaType: TechArticle
keywords: psionic code goal mode, persistent mode, autonomous loop, get_goal, create_goal, update_goal, token budget, completion audit
---
# `/goal` Mode & `/persistent` Mode

Psionic Code implements **OpenAI Codex-parity `/goal` mode and `/persistent` mode** for long-running, multi-turn engineering tasks that require sustained verification, budget accounting, and automatic continuation across turns.

## `/goal` mode

`/goal` turns a session into an autonomous, evidence-audited loop pursuing a persisted thread objective until every requirement is verified complete, a token budget is reached, a repeated external blocker occurs, or you pause/interrupt it.

### Starting and controlling goals

Inside interactive chat:

```text
/goal Fix the failing unit tests in packages/agent and verify pnpm check passes
/goal --budget 200k Port the parser to Effect Schema and achieve 100% test pass
/goal                           # Display current goal status, objective, time, and token usage
/goal edit <new objective>      # Update objective mid-flight (injects steering update)
/goal pause                     # Pause automatic continuation (Esc also pauses while streaming)
/goal resume                    # Mark paused/stalled goal active and continue immediately
/goal clear                     # Remove the thread goal
```

From the CLI (both interactive TUI and autonomous headless mode):

```sh
# Interactive TUI that starts pursuing the goal immediately
psionic-code --goal "Resolve open issue and run full verification" --goal-budget 200k

# Autonomous headless run with structured NDJSON lifecycle events
psionic-code --local -m local/pq4a \
  --goal "Audit scripts/bench/psionic-bench.mjs and verify roofline gates" \
  --goal-budget 80k \
  --max-continuations 8 \
  --headless --json
```

### Goal state machine & persistence

Every thread goal tracks `{ goalId, sessionId, objective, status, tokenBudget?, tokensUsed, timeUsedSeconds, continuationTurns }` and persists to `~/.openagents/psionic-code/goals/<sessionId>.json` so goals survive `psi resume`.

| Status | Footer badge | Meaning |
|---|---|---|
| `active` | `goal:active 12.5K/50K` or `goal:active 2m` | Auto-continues after each turn until verified complete or stopped |
| `paused` | `goal:paused` | Paused by `/goal pause`, `Esc`, or reaching `--max-continuations` |
| `blocked` | `goal:stalled` | Marked stalled after 3 consecutive turns on the same external blocker or 2 consecutive empty responses |
| `budget_limited` | `goal:budget` | Token budget reached; runs one final wrap-up summary turn and stops |
| `complete` | `goal:complete` | Marked complete via `update_goal({ status: "complete" })` after passing the completion audit |

### Built-in goal tools

Root sessions expose three goal tools (`get_goal`, `create_goal`, `update_goal`) with strict safety invariants:

- **`get_goal`** (read-only) — Returns the full active goal object and remaining token budget.
- **`create_goal({ objective, token_budget? })`** — Requires persistent mode and rejects creating a second goal while an unfinished goal exists.
- **`update_goal({ status })`** — Model-callable **only** for `"complete"`, `"blocked"`, or `"paused"`. User/system states (`"active"` and `"budget_limited"`) cannot be forged by the model, and `"budget_limited"` takes precedence over `"paused"`.

### Continuation, completion & blocked audits

At the end of every turn while a goal is `active`:

1. Psionic Code accounts `tokensUsed` and `timeUsedSeconds`.
2. If `tokensUsed >= tokenBudget`, the system transitions the goal to `budget_limited` and runs one final wrap-up turn summarizing progress, files touched, and next steps.
3. Otherwise, Psionic Code automatically launches the next continuation turn with a structured prompt enforcing:
   - **Work from authoritative state:** Re-inspect files, diffs, and command output rather than relying on memory.
   - **Fidelity:** Never shrink the objective to an easier subset just to get a green check.
   - **Completion audit:** Only call `update_goal({ status: "complete" })` after authoritative verification proves every explicit requirement is satisfied.
   - **Blocked audit:** Only call `update_goal({ status: "blocked" })` when the same genuine external blocker repeats for at least 3 consecutive goal turns.

## `/persistent` mode

`/persistent` toggles **persistent execution mode** (`--persistent` on CLI, or `/persistent`, `/persistent on`, `/persistent off`, `/persistent status` in chat):

- **Proactivity instructions:** Injects `<persistent_mode>` instructions dynamically after the static system-prompt boundary, directing the agent to close known open loops, verify that edits actually took effect, avoid duplicate user messages, and stay strictly within the authorized scope.
- **Effort save & restore:** Toggling `/persistent` on saves your prior `reasoningEffort`; toggling `/persistent` off restores it cleanly.
- **Interaction with `/goal`:** Starting `/goal <objective>` automatically enables persistent mode; pausing or clearing a goal leaves persistent mode on, and only `/persistent` turns persistent mode off.
- **Automatic open-todo follow-ups:** When `/persistent` is active without a `/goal` and the session's `todowrite` checklist still has `pending` or `in_progress` items at the end of a turn, Psionic Code automatically runs bounded follow-up turns (`persistent_followup` in `--json` mode) until every checklist item is closed or `--max-continuations` is reached.

## Headless NDJSON events

When running with `--json`, headless mode emits machine-readable lifecycle events alongside normal streaming turn events:

- `{"type":"session", ..., "persistentMode":true, "goal":{...}}`
- `{"type":"goal_continuation", "turn":1, "goal":{...}}`
- `{"type":"goal_budget_limited", "goal":{...}}`
- `{"type":"goal_finished", "reason":"Goal complete.", "goal":{...}}`
- `{"type":"persistent_followup"}`

> Want benchmark-gated Champion/Challenger hillclimbing with `F1..F8` autopsies, `L-A..L-F` lever escalation, exact McNemar + bootstrap statistical promotion, and OpenAgents Cloud RSI-as-a-Service? See [`/rsi` Mode — Recursive Self-Improvement]({{origin}}/docs/psionic-code/rsi-mode).
