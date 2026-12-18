# Temporary v0.3 System Prompt Note: Harness Issue Reporting

- **Status:** Temporary (added for the Psionic Code `0.3.0` launch window)
- **Introduced:** `2026-12-18` in commit `68eaaded19` (`apps/psionic-code`, shipped in `0.3.0`)
- **Primary location:** `apps/psionic-code/src/chat/provider.ts` (`DEFAULT_SYSTEM_PROMPT`, line 171)
- **Unit test:** `apps/psionic-code/tests/model-visibility-and-prompt.test.ts`

## Exact Line Added

Appended to `DEFAULT_SYSTEM_PROMPT` immediately before `PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY`:

```text
If you run into any problems with this harness (tool failures, TUI glitches, streaming or auth errors, or unexpected behavior), let the user know and suggest filing an issue at https://github.com/OpenAgentsInc/openagents/issues with reproduction steps, the Psionic Code version, and any relevant error output.
```

## Why It Was Added

Psionic Code `0.3.0` is the first release that ships unified local + OpenAgents Cloud support with free logged-in **Gemini Helium** (`google/gemini-helium`, network-wide \$1,000/day UTC cap) to general users. Because early external usage exercises new surface area (browser OAuth loopback login, `/model` switching, streaming tool calls, cross-platform terminal rendering, and local/cloud failover), we temporarily instructed the model to surface harness failures transparently and direct users to file actionable bug reports at https://github.com/OpenAgentsInc/openagents/issues with reproduction steps, the Psionic Code version, and relevant error output.

## Scope & Prompt-Cache Placement

- Placed inside the **static** prefix of `DEFAULT_SYSTEM_PROMPT` (above `PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY`), so it stays cache-stable across turns and adds negligible static token overhead (~45 tokens).
- Applies to default Psionic Code sessions across all models (local `PQ4A`, local `Mistral 5 Nano`, and OpenAgents Cloud `Gemini Helium`) unless the caller overrides the base system prompt via `--system-prompt`.

## When & How to Remove It

Remove this line once the initial `0.3.x` public rollout stabilizes and harness bug volume tapers off:

1. Delete line 171 from `DEFAULT_SYSTEM_PROMPT` in `apps/psionic-code/src/chat/provider.ts`.
2. Remove the corresponding assertion (`"appends harness issue-reporting instructions pointing to OpenAgentsInc/openagents/issues"`) in `apps/psionic-code/tests/model-visibility-and-prompt.test.ts`.
3. Update the **Status** header of this doc to `Removed` with the commit SHA and version where it was retired.
