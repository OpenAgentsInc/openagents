/**
 * Layer 3 — Bundled `workflow-authoring` skill (#14767).
 *
 * Keeps the static `workflow` tool description compact (< ~650 chars) so idle turns pay
 * zero prompt overhead while full scripting examples, replay semantics, and budget
 * reference docs load on demand via `skill({ name: "workflow-authoring" })` or `/workflow-authoring`.
 */
import type { DiscoveredSkillEntry } from "@openagentsinc/agent/mcp/mcpTypes.ts"

export const WORKFLOW_AUTHORING_SKILL_NAME = "workflow-authoring" as const
export const WORKFLOW_AUTHORING_SKILL_PATH = "bundled://workflow-authoring/SKILL.md" as const

export const WORKFLOW_AUTHORING_SKILL_DESCRIPTION =
  "Author deterministic, replayable multi-agent workflows with agent/parallel/pipeline/phase, journal.jsonl resume, and budget caps."

export const WORKFLOW_AUTHORING_SKILL_ENTRY: DiscoveredSkillEntry = {
  name: WORKFLOW_AUTHORING_SKILL_NAME,
  description: WORKFLOW_AUTHORING_SKILL_DESCRIPTION,
  skillPath: WORKFLOW_AUTHORING_SKILL_PATH,
  scope: "global",
  sourceDir: ".agents/skills"
}

export const WORKFLOW_AUTHORING_SKILL_CONTENT = `---
name: workflow-authoring
description: ${WORKFLOW_AUTHORING_SKILL_DESCRIPTION}
---

# Psionic Code Deterministic Multi-Agent Workflows

Use the \`workflow\` tool when a task decomposes into multiple independent subagent fan-outs, staged pipelines, or multi-phase orchestration that benefits from append-only \`journal.jsonl\` checkpointing and deterministic resume.

For a single focused delegation, prefer the \`agent\` tool directly.

## Confined VM Runtime

Workflow scripts are JavaScript or TypeScript executed inside a confined \`node:vm\` sandbox:
- **No host globals:** \`process\`, \`require\`, \`fs\`, \`child_process\`, \`fetch\`, \`eval\`, and \`new Function\` are unavailable.
- **Exposed globals:** \`agent\`, \`parallel\`, \`pipeline\`, \`phase\`, \`log\`, \`input\`, \`structuredClone\`, plus standard JS built-ins (\`JSON\`, \`Math\`, \`Date\`, \`Promise\`, \`Array\`, \`Object\`, \`Map\`, \`Set\`, \`RegExp\`, etc.).
- **Top-level \`await\` and \`return\`:** Scripts run inside an \`async\` wrapper — use \`await\` directly and finish with \`return <summary>\`.
- **Security inheritance:** Every \`agent(spec)\` call runs through Psionic Code's real subagent runner, inheriting parent permission modes (e.g. \`plan\` mode blocks writes), permission rules, lifecycle hooks, host OS shell sandbox, and interactive approval callbacks.

## Primitives Reference

### 1. \`await agent(spec)\`
Spawns a scoped subagent step (or replays its cached result from \`journal.jsonl\` on resume).

\`\`\`ts
const res = await agent({
  key: "audit-auth",            // Optional explicit deterministic stepKey
  description: "Audit auth",    // Short label shown in progress
  prompt: "Inspect src/auth/ and list all token validation checks.",
  input: { target: "jwt" },     // Optional structured input (hashed into inputDigest)
  subagentType: "explore",      // "general" | "explore" | "plan" | "fork" | "verify" | "past_chat"
  model: "inherit",             // Optional model override
  reasoningEffort: "medium",    // Optional reasoning effort override
  isolation: "worktree",        // Optional isolated Git worktree (or worktree: true)
  maxTurns: 12,                 // Optional tool-round cap
  allowFailure: false           // If true, returns { ok: false, error } instead of throwing
})
// Returns: { ok, stepKey, inputDigest, output, replayed, tokensUsed, estimatedCostUsd, durationMs, mutated }
\`\`\`

### 2. \`await parallel(steps, { concurrency?, staggerMs? })\`
Runs an array of thunks \`() => Promise<T>\` or \`agent\` spec objects with bounded fan-out concurrency and optional prefix-cache staggering.

\`\`\`ts
const files = ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"]
const reviews = await parallel(
  files.map((file) => () =>
    agent({
      key: \`review:\${file}\`,
      subagentType: "explore",
      prompt: \`Review \${file} for error-handling bugs and return JSON findings.\`
    })
  ),
  {
    concurrency: 2,   // Max concurrent subagents (default 4, max 32)
    staggerMs: 150    // Delay between consecutive sibling launches to warm shared KV prefix cache
  }
)
\`\`\`

### 3. \`await pipeline(steps, initialInput?)\`
Executes stages sequentially, feeding the output of stage \`i\` into stage \`i + 1\`. Stages can be functions \`(prev, index) => ...\` or \`agent\` spec objects.

\`\`\`ts
const finalReport = await pipeline(
  [
    (seed) => agent({ key: "discover", subagentType: "explore", prompt: \`Map \${seed}\` }),
    (prev) => agent({ key: "plan", subagentType: "plan", prompt: "Draft fix plan", input: prev.output }),
    (prev) => agent({ key: "verify", subagentType: "verify", prompt: "Check plan invariants", input: prev.output })
  ],
  "src/runtime/"
)
\`\`\`

### 4. \`await phase(name, fn)\`
Declares a named milestone that journals \`phase_start\` / \`phase_end\` and emits live progress events to TUI (\`ToolCallProgress\`) and headless NDJSON (\`workflow_phase\` + \`tool_call_progress\`).

\`\`\`ts
const findings = await phase("research", async () => {
  return await parallel(
    targets.map((t) => ({ key: \`scan:\${t}\`, subagentType: "explore", prompt: \`Scan \${t}\` })),
    { concurrency: 3, staggerMs: 100 }
  )
})

const summary = await phase("synthesize", async () => {
  return await agent({
    key: "final-summary",
    subagentType: "plan",
    prompt: "Synthesize all findings into a prioritized action list.",
    input: findings.map((f) => ({ step: f.stepKey, output: f.output }))
  })
})

return { findingsCount: findings.length, summary: summary.output }
\`\`\`

## Append-Only Journal & Deterministic Resume

Every workflow run writes append-only NDJSON records to:
\`~/.openagents/psionic-code/workflows/<runId>/journal.jsonl\`

Recorded event types:
- \`run_start\` (\`runId\`, \`scriptSha256\`, \`startedAt\`, \`budget\`)
- \`phase_start\` / \`phase_end\`
- \`agent_step\` (\`stepKey\`, \`inputDigest\`, \`status\`, \`output\`, \`tokensUsed\`, \`estimatedCostUsd\`, \`durationMs\`)
- \`budget_exhausted\`
- \`run_end\`

### Resuming an Interrupted or Failed Run
Pass \`resumeRunId: "wf_..."\` with the **exact same script**:
1. Psionic Code verifies \`scriptSha256\` against the journal's \`run_start\`. If the script changed, resume **fails closed** with \`"Workflow script modified since journaled run; pass forceNewRun or revert script"\`.
2. Unchanged completed \`agent()\` steps matching \`(stepKey, inputDigest)\` replay directly from \`journal.jsonl\` with **0 duplicate model calls**.
3. Pending or previously failed steps execute live and append new journal entries.
4. Pass \`forceNewRun: true\` when you intentionally modified the script and want a fresh \`wf_<id>\` run.

## Hard Budget Ceilings

Pass any combination of hard caps on the \`workflow\` tool call:
- \`maxTokens\` — total live subagent tokens ceiling
- \`maxBudgetUsd\` — total estimated USD cost ceiling
- \`maxWallClockMs\` — wall-clock duration ceiling in milliseconds

Once any ceiling is exceeded, Psionic Code records a \`budget_exhausted\` journal entry, halts further \`agent()\` spawns cleanly, and returns \`status: "budget_exhausted"\` while preserving every already-completed step in \`journal.jsonl\` for later resume.

## Background Execution & Inspection

- Set \`run_in_background: true\` to launch as a \`local_workflow\` task inside \`TaskRuntime\` (inspect with \`/tasks list\`, \`/tasks tail <taskId>\`, or stop with \`/tasks stop <taskId>\` / \`task_stop\`).
- Inspect persisted runs anytime with \`/workflows list\` or \`/workflows inspect <runId>\`.
`

export function getBundledWorkflowSkills(): ReadonlyArray<DiscoveredSkillEntry> {
  return [WORKFLOW_AUTHORING_SKILL_ENTRY]
}

export function getBundledWorkflowSkillContent(nameOrPath: string): string | undefined {
  const normalized = nameOrPath.trim().toLowerCase()
  if (
    normalized === WORKFLOW_AUTHORING_SKILL_NAME ||
    nameOrPath.trim() === WORKFLOW_AUTHORING_SKILL_PATH
  ) {
    return WORKFLOW_AUTHORING_SKILL_CONTENT
  }
  return undefined
}
