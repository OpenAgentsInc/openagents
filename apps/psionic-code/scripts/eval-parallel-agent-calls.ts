#!/usr/bin/env bun
/**
 * Live PQ4A Parallel `agent` Tool-Call Regression Eval (#14785).
 *
 * Exercises `streamChatTurn` against a live local `psionic-qwen4-serve` instance
 * using the real `psionic-code` workspace tools + full `agent` tool schema across
 * 5 three-subagent prompts (including the exact Turn 2 prompt from session
 * `2026-12-16_20-47-05-803c15fb`) and 3 four-subagent prompts with multi-paragraph
 * argument payloads, verifying 100% parallel `agent` tool-call preservation.
 *
 * Usage:
 *   PQ4A_EVAL_URL=http://127.0.0.1:8093/v1 bun apps/psionic-code/scripts/eval-parallel-agent-calls.ts
 */
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import {
  buildDefaultSystemPrompt,
  streamChatTurn,
  type ChatEndpoint,
  type ChatMessage,
  type ChatToolCall,
  type ChatTurnEvent
} from "../src/chat/provider.ts"
import { createDefaultWorkspaceTools, type ToolWireDefinition } from "../src/tools/workspaceTools.ts"

const BASE_URL = process.env["PQ4A_EVAL_URL"] ?? "http://127.0.0.1:8093/v1"
const CWD = process.env["PQ4A_EVAL_CWD"] ?? process.cwd()

const endpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: BASE_URL,
  model: "local/pq4a"
}

const AGENT_WIRE_TOOL: ToolWireDefinition = {
  name: "agent",
  description:
    "Delegate a focused subtask to an isolated Psionic Code subagent with its own context window and workspace tools. Use `subagent_type: 'explore'` (read-only) for codebase search/analysis, `'plan'` (read-only) for architecture plans, `'general'` (read/write/shell) for implementation, `'fork'` (cache-exact context fork inheriting parent prompt & history), `'verify'` (independent read+shell verifier, no edits), or `'past_chat'` (read-only transcript archaeologist). Pass `isolation: 'worktree'` to execute inside a temporary Git worktree (auto-removed if unchanged). Multiple `agent` calls in one turn run in parallel.",
  parameters: {
    type: "object",
    properties: {
      description: {
        type: "string",
        description: "Short 3-6 word summary of the delegated task (shown in the TUI tree)."
      },
      prompt: {
        type: "string",
        description:
          "Self-contained task instructions for the subagent, including what evidence or changes to return."
      },
      subagent_type: {
        type: "string",
        description:
          "Subagent profile: built-in ('explore', 'plan', 'general', 'fork', 'verify', 'past_chat') or any custom profile discovered in .agents/agents/*.md or loaded plugins (see /agents). Defaults to 'general'."
      },
      model: {
        type: "string",
        description:
          "Optional local Psionic model override from the active catalog (e.g. 'local/pq4a', 'local/psionic-inkling-2-mini', 'inherit'). Omit to use the configured default subagent model or inherit the parent model."
      },
      reasoning_effort: {
        type: "string",
        description:
          "Optional reasoning level for this subagent: 'off', 'low', 'medium', 'high', 'xhigh', 'auto', or 'inherit'.",
        enum: ["off", "low", "medium", "high", "xhigh", "auto", "inherit"]
      },
      max_turns: { type: "number" },
      isolation: { type: "string", enum: ["worktree"] },
      fork_turns: { type: "number" },
      run_in_background: { type: "boolean" }
    },
    required: ["description", "prompt"]
  }
}

const CORE_TOOL_NAMES = new Set(["read", "list", "glob", "grep", "write", "edit", "bash"])
const TOOLS: ReadonlyArray<ToolWireDefinition> = [
  ...createDefaultWorkspaceTools()
    .filter((t) => CORE_TOOL_NAMES.has(t.name))
    .map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })),
  AGENT_WIRE_TOOL
]

const SYSTEM_PROMPT = buildDefaultSystemPrompt(CWD, {
  model: "local/pq4a",
  provider: "psionic-pq4a",
  label: "PQ4A — Psionic Qwen 4 Abliterated (Local · v24_L11_24)",
  mode: "local",
  baseUrl: BASE_URL,
  reasoningEffort: "low",
  decoderHarness: "auto",
  subagentModel: "local/pq4a",
  subagentEffort: "low"
})

const BASE_HISTORY: ReadonlyArray<ChatMessage> = [
  { role: "system", content: SYSTEM_PROMPT },
  { role: "user", content: "who are you" },
  {
    role: "assistant",
    reasoningContent:
      "The user is asking who I am. According to the runtime context, I should state the exact active model, provider, and mode concisely.",
    content: [
      "I'm **Psionic Code**, a terminal coding assistant built by OpenAgents.",
      "",
      `Right now I'm running on \`local/pq4a\` (\`psionic-pq4a\`, mode: local) at \`${BASE_URL}\` in \`${CWD}\`.`
    ].join("\n")
  }
]

interface EvalCase {
  readonly id: string
  readonly expected: number
  readonly prompt: string
}

const CASES: ReadonlyArray<EvalCase> = [
  {
    id: "3a-exact-turn2",
    expected: 3,
    prompt: "Spawn three demo read-only subagents to look around and summarize."
  },
  {
    id: "3b-explicit-areas",
    expected: 3,
    prompt:
      "Immediately invoke the `agent` tool 3 times in parallel (do not call `list` first) with `subagent_type: \"explore\"` and detailed multi-step instructions: one for apps/desktop, one for apps/web, and one for packages/ui."
  },
  {
    id: "3c-protocols-runtime",
    expected: 3,
    prompt:
      "Launch three read-only explore subagents simultaneously: (1) inspect protocols/bitcoin, (2) inspect protocols/nostr, (3) inspect runtime/pay. Give each a thorough multi-paragraph prompt."
  },
  {
    id: "3d-docs-scripts-evals",
    expected: 3,
    prompt:
      "Spawn 3 parallel explore subagents right now to audit docs/, scripts/, and evals/. Each subagent prompt should include 3 numbered steps."
  },
  {
    id: "3e-cli-daemon-ios",
    expected: 3,
    prompt:
      "Delegate 3 parallel read-only explore subagents in a single turn to summarize apps/cli, apps/daemon, and apps/ios with detailed instructions."
  },
  {
    id: "4a-four-apps",
    expected: 4,
    prompt:
      "Spawn four read-only explore subagents in parallel in this turn: (1) apps/desktop, (2) apps/web, (3) apps/ios, (4) apps/psionic-code. Give each a multi-paragraph prompt with numbered steps."
  },
  {
    id: "4b-four-packages",
    expected: 4,
    prompt:
      "Launch 4 parallel explore subagents right now to summarize packages/ui, packages/agent, packages/shared, and packages/voice, each with a detailed self-contained prompt."
  },
  {
    id: "4c-four-areas",
    expected: 4,
    prompt:
      "In one turn, spawn four demo read-only explore subagents covering: 1. repo root & docs, 2. apps/, 3. packages/, 4. runtime/ & protocols/."
  }
]

let passed = 0
for (const c of CASES) {
  const readyCalls: Array<ChatToolCall> = []
  let doneEv: Extract<ChatTurnEvent, { readonly _tag: "Done" }> | undefined
  const t0 = Date.now()
  await Effect.runPromise(
    Stream.runForEach(
      streamChatTurn(endpoint, [...BASE_HISTORY, { role: "user", content: c.prompt }], {
        tools: TOOLS,
        fetchImpl: fetch,
        decoderHarness: "auto",
        reasoningEffort: "low"
      }),
      (ev) =>
        Effect.sync(() => {
          if (ev._tag === "ToolCallReady") readyCalls.push(ev.call)
          if (ev._tag === "Done") doneEv = ev
        })
    )
  )
  const elapsedMs = Date.now() - t0
  const agentCalls = readyCalls.filter((tc) => tc.name === "agent")
  const ok = agentCalls.length === c.expected && doneEv?.finishReason === "tool_calls"
  if (ok) passed += 1
  const argLens = agentCalls.map((tc) => tc.arguments.length)
  const h = doneEv?.metrics?.harness
  const hSummary = h
    ? `gdnMin=${h.gdnMinRank ?? "n/a"} oscMax=${h.gdnOscMax ?? "n/a"} closePeak=${h.closePeakProb ?? "n/a"}`
    : "no-harness"
  console.log(
    `[${ok ? "PASS" : "FAIL"}] ${c.id}: ${agentCalls.length}/${c.expected} agent calls ` +
      `(args=${JSON.stringify(argLens)}, finish=${doneEv?.finishReason ?? "none"}, ${elapsedMs}ms, ${hSummary})`
  )
}

console.log(`\nSummary: ${passed}/${CASES.length} passed`)
if (passed !== CASES.length) {
  process.exit(1)
}
