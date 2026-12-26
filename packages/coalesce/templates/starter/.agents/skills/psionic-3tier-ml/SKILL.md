---
name: psionic-3tier-ml
description: Build AI agents, typed tools, approval workflows, and vector search on Coalesce's unified 3-tier PsionicService SDK (@openagentsinc/coalesce/ai).
---

# Unified 3-Tier `PsionicService` & AI Agents

Consult the offline AI and workflow guides first:

```sh
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs psionic-ai
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse ai
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse workflows
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse tracing
```

## 3 Execution Tiers (`PsionicExecutionTier`)

1. **`LocalOnDevice`**: On-device `FeZealotQ8` (96M) + `ZCT1` specialist cartridges (`Zealot-Redact`, `Zealot-Watchdog`, `Zealot-Select`, `Zealot-Span`) gated by `MobileMemAdmission` (`>= 384 MiB` Jetsam floor, `256 MiB` reserve, thermal admission).
2. **`PairedHost`**: LAN / Tailscale / Blind-TLS workstation `PsionicDaemonServer` (`Mode 1`).
3. **`OpenAgentsCloud`**: Cloud frontier models (`google/gemini-4-neon`, `google/gemini-4-carbon`, `google/gemini-3.8-flash`) routed **100% strictly via `https://openagents.com/api/v1`** (`OPENAGENTS_CLOUD_API_V1_BASE`). Never call upstream vendor endpoints or direct vendor API keys; missing OpenAgents Cloud auth fails explicitly with `PsionicServiceError` (`code: "cloud_auth_missing"`).

## `Agent.define` & `Tool.make` Invariants

- Define agents via `Agent.define({ name, model, tier, instructions, tools, schema, timeoutMs, maxSteps })` and tools via `Tool.make({ name, description, input: Schema, needsApproval, authorize, execute })` from `@openagentsinc/coalesce/ai`.
- **P0 Truncated Tool-Call Safety (`FinishReason::Length`)**: Whenever any model step terminates with `finishReason === "length"` (or `max_tokens` / `model_context_window_exceeded`), Coalesce drops ALL tool calls from that step across both streaming and non-streaming loops, emits `ToolInputError` for interrupted streams, and excludes dropped calls from conversation history so partial JSON arguments never execute.
- **Approval != Authorization**: Human tool approval (`needsApproval`) is confirmation only. The tool's `authorize(ctx, input)` policy ALWAYS re-evaluates upon workflow resume so revoked permissions are enforced.
- **Per-Run `timeoutMs`**: `timeoutMs` governs the full provider HTTP request without any hidden 30-second inner clamp.
- **Testing**: Test agents deterministically offline with `AiTestLayer` from `@openagentsinc/coalesce/testing`.
