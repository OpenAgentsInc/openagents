---
name: effuse-ai-agents
description: Build provider-agnostic AI agents, schema-typed tools, workflow human approvals, and vector search with @openagentsinc/effuse/ai.
---

# Effuse AI Agents, Tools & Vector Search

Consult the offline AI, workflows, and tracing guides first:

```sh
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs ai
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs workflows
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs tracing
```

## `EffuseAiProvider`, `Agent.define` & `Tool.make`

- Define agents via `Agent.define({ name, model, apiBaseUrl, instructions, tools, schema, timeoutMs, maxSteps })` and tools via `Tool.make({ name, description, input, needsApproval, authorize, execute })` from `@openagentsinc/effuse/ai`.
- **Cloud Routing Boundary**: When invoking Google/Gemini or OpenAgents Cloud models, route **100% strictly via `https://openagents.com/api/v1`** (`OPENAGENTS_API_BASE`).
- **P0 Truncated Tool-Call Safety (`FinishReason::Length`)**: Whenever any model step finishes with `finishReason === "length"` (`max_tokens` / `model_context_window_exceeded`), `runAgentLoop` and `streamAgentLoop` drop ALL tool calls from that step, emit `ToolInputError` (`truncated_by_length`) on cut-off streams, execute `0` tools, and omit dropped calls from conversation history.
- **Approval != Authorization**: Human tool approval (`needsApproval: true`) is confirmation only. The tool's `authorize(input, ctx)` policy ALWAYS re-evaluates upon workflow resume before `execute` runs.
- **Per-Run `timeoutMs`**: `timeoutMs` governs outbound provider HTTP turns directly without any hidden 30-second inner clamp.
- **Testing**: Test multi-step agent loops offline in `0 ms` with `AiTestLayer` from `@openagentsinc/effuse/testing`.
