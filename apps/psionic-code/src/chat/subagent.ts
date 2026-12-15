/**
 * Layer 2/3 — Native subagent delegation tool (`agent`) for Psionic Code.
 *
 * Mirrors Claude Code's `AgentTool` design on top of Effect v4:
 * - Isolated child session with clean conversation history and bounded tool rounds.
 * - Specialized subagent profiles (`explore`, `plan`, `general`) with least-privilege
 *   tool pools (`explore` and `plan` are strictly read-only; `general` gets full
 *   workspace read/write/shell tools).
 * - Concurrency-safe (`isConcurrencySafe() === true`) so multiple `agent(...)` calls
 *   issued in one parent turn execute concurrently in parallel.
 * - Depth-1 recursion guard: subagents never receive the `agent` tool themselves.
 * - Streams live progress (`ToolCallProgress`) back to the parent session/TUI and
 *   propagates `AbortSignal` cancellation + `mutated` cache invalidation cleanly.
 */
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { assembleToolPool } from "../contracts/tool.ts"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "../tools/workspaceTools.ts"
import {
  ChatTurnEvent,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  matchCatalogModel,
  optionToEndpoint,
  type AvailableModelOption,
  type ChatEndpoint,
  type ExecutionMode
} from "./provider.ts"

export const AGENT_TOOL_NAME = "agent" as const
export const DEFAULT_SUBAGENT_MAX_TURNS = 6
export const MIN_SUBAGENT_MAX_TURNS = 1
export const MAX_SUBAGENT_MAX_TURNS = 12
const MAX_SUBAGENT_RESULT_CHARS = 12_000

export const SubagentType = Schema.Literals(["general", "explore", "plan"])
export type SubagentType = typeof SubagentType.Type

const AgentToolArgsSchema = Schema.Struct({
  description: Schema.NonEmptyString,
  prompt: Schema.NonEmptyString,
  subagent_type: Schema.optionalKey(SubagentType),
  model: Schema.optionalKey(Schema.String),
  max_turns: Schema.optionalKey(Schema.Number)
})
export type AgentToolArgs = typeof AgentToolArgsSchema.Type

const AgentToolArgsJson = Schema.fromJsonString(AgentToolArgsSchema)

const AgentSummaryArgsJson = Schema.fromJsonString(
  Schema.Struct({
    description: Schema.optionalKey(Schema.String),
    subagent_type: Schema.optionalKey(Schema.String),
    prompt: Schema.optionalKey(Schema.String)
  })
)

export interface SubagentRuntimeHooks {
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onProgress?: ((detail: string) => void) | undefined
}

export interface SubagentSessionFactoryInput {
  readonly endpoint: ChatEndpoint
  readonly systemPrompt: string
  readonly catalog: ReadonlyArray<AvailableModelOption>
  readonly mode: ExecutionMode
  readonly tools: ReadonlyArray<WorkspaceTool>
  readonly cwd: string
  readonly maxToolRounds: number
  readonly depth: number
}

export interface SubagentSessionLike {
  streamTurn(
    userPrompt: string,
    options?: {
      readonly signal?: AbortSignal | undefined
      readonly fetchImpl?: typeof fetch | undefined
    }
  ): Stream.Stream<ChatTurnEvent, { readonly message: string }>
}

export interface SubagentToolDeps {
  readonly getEndpoint: () => ChatEndpoint
  readonly getCatalog: () => ReadonlyArray<AvailableModelOption>
  readonly getMode: () => ExecutionMode
  readonly getBaseTools: () => ReadonlyArray<WorkspaceTool>
  readonly getCwd: () => string
  readonly getDepth: () => number
  readonly createChildSession: (input: SubagentSessionFactoryInput) => SubagentSessionLike
}

export interface SubagentWorkspaceTool extends WorkspaceTool {
  readonly executeWithHooks: (
    rawArgs: string,
    context: WorkspaceToolContext,
    hooks?: SubagentRuntimeHooks
  ) => Effect.Effect<WorkspaceToolOutput>
}

export function selectSubagentTools(
  allTools: ReadonlyArray<WorkspaceTool>,
  subagentType: SubagentType
): ReadonlyArray<WorkspaceTool> {
  const withoutAgent = allTools.filter((tool) => tool.name !== AGENT_TOOL_NAME)
  const filtered =
    subagentType === "general" ? withoutAgent : withoutAgent.filter((tool) => tool.readOnly)
  return assembleToolPool(filtered)
}

export function buildSubagentSystemPrompt(options: {
  readonly subagentType: SubagentType
  readonly description: string
  readonly cwd: string
  readonly endpoint: ChatEndpoint
  readonly mode: ExecutionMode
  readonly tools: ReadonlyArray<WorkspaceTool>
}): string {
  const roleDirective = Match.value(options.subagentType).pipe(
    Match.when(
      "explore",
      () =>
        "You are a read-only Explore subagent spawned by Psionic Code. Thoroughly inspect files, search code, and return exact file paths, line numbers, symbols, and concise evidence. Do not attempt to modify files."
    ),
    Match.when(
      "plan",
      () =>
        "You are a read-only Plan subagent spawned by Psionic Code. Inspect the codebase carefully and return a concrete, step-by-step engineering plan naming exact files, interfaces, invariants, and verification commands."
    ),
    Match.when(
      "general",
      () =>
        "You are a General-Purpose worker subagent spawned by Psionic Code. Execute the assigned task autonomously using your read/write/shell tools, verify your changes, and return a concise summary of exact files touched and checks run."
    ),
    Match.exhaustive
  )

  const toolNames = options.tools.map((t) => t.name).join(", ")
  return [
    roleDirective,
    `Available tools: ${toolNames.length > 0 ? toolNames : "(none)"}.`,
    "You cannot spawn further subagents. Complete your assigned brief directly and return a clear, self-contained final report for the parent agent.",
    PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
    `Assigned task: ${options.description}`,
    `Workspace root: ${options.cwd}`,
    `Active model: ${options.endpoint.model}`,
    `Provider: ${options.endpoint.provider} (mode: ${options.mode})`
  ].join("\n")
}

export function resolveSubagentEndpoint(
  requestedModel: string | undefined,
  parentEndpoint: ChatEndpoint,
  catalog: ReadonlyArray<AvailableModelOption>
):
  | { readonly ok: true; readonly endpoint: ChatEndpoint }
  | { readonly ok: false; readonly error: string } {
  const trimmed = requestedModel?.trim()
  if (!trimmed || trimmed.length === 0) {
    return { ok: true, endpoint: parentEndpoint }
  }
  const matched = matchCatalogModel(catalog, trimmed)
  if (matched) {
    if (matched.status === "local-installed") {
      return {
        ok: false,
        error: `Model '${matched.id}' is installed locally but not currently running. Switch to it first with /model ${matched.id}, or omit 'model' to inherit ${parentEndpoint.model}.`
      }
    }
    return { ok: true, endpoint: optionToEndpoint(matched) }
  }
  if (trimmed === parentEndpoint.model) {
    return { ok: true, endpoint: parentEndpoint }
  }
  return {
    ok: true,
    endpoint: {
      ...parentEndpoint,
      model: trimmed
    }
  }
}

function clampMaxTurns(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_SUBAGENT_MAX_TURNS
  }
  return Math.max(MIN_SUBAGENT_MAX_TURNS, Math.min(MAX_SUBAGENT_MAX_TURNS, Math.round(value)))
}

function formatToolCount(count: number): string {
  return count === 1 ? "1 tool" : `${count} tools`
}

export function formatSubagentSummary(raw: string): string {
  const decoded = Schema.decodeOption(AgentSummaryArgsJson)(raw.trim() || "{}")
  if (Option.isNone(decoded)) return ""
  const type = decoded.value.subagent_type?.trim()
  const desc = decoded.value.description?.trim() ?? decoded.value.prompt?.trim().slice(0, 48) ?? ""
  if (type && desc.length > 0) {
    return `${type}: ${desc}`
  }
  if (desc.length > 0) {
    return desc
  }
  return type ?? ""
}

let subagentSequence = 0

export function createSubagentTool(deps: SubagentToolDeps): SubagentWorkspaceTool {
  const executeWithHooks = (
    rawArgs: string,
    _context: WorkspaceToolContext,
    hooks: SubagentRuntimeHooks = {}
  ): Effect.Effect<WorkspaceToolOutput> =>
    Effect.gen(function* () {
      if (deps.getDepth() >= 1) {
        return {
          ok: false,
          preview: "nested delegation blocked",
          content:
            "Subagent recursion blocked: child subagents cannot spawn nested subagents (max depth = 1). Complete the task directly with your workspace tools."
        }
      }

      const parsed = Schema.decodeOption(AgentToolArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(parsed)) {
        return {
          ok: false,
          preview: "invalid arguments",
          content:
            "Invalid `agent` tool arguments. Required: `description` (non-empty string) and `prompt` (non-empty string). Optional: `subagent_type` ('explore' | 'plan' | 'general'), `model` (string), `max_turns` (number 1..12)."
        }
      }

      const args = parsed.value
      const subagentType: SubagentType = args.subagent_type ?? "general"
      const maxTurns = clampMaxTurns(args.max_turns)
      const parentEndpoint = deps.getEndpoint()
      const resolvedEndpoint = resolveSubagentEndpoint(
        args.model,
        parentEndpoint,
        deps.getCatalog()
      )
      if (!resolvedEndpoint.ok) {
        return {
          ok: false,
          preview: "model unavailable",
          content: resolvedEndpoint.error
        }
      }

      subagentSequence += 1
      const subagentId = `subagent-${subagentSequence}`
      const cwd = deps.getCwd()
      const mode = deps.getMode()
      const childTools = selectSubagentTools(deps.getBaseTools(), subagentType)
      const systemPrompt = buildSubagentSystemPrompt({
        subagentType,
        description: args.description,
        cwd,
        endpoint: resolvedEndpoint.endpoint,
        mode,
        tools: childTools
      })

      const childSession = deps.createChildSession({
        endpoint: resolvedEndpoint.endpoint,
        systemPrompt,
        catalog: deps.getCatalog(),
        mode,
        tools: childTools,
        cwd,
        maxToolRounds: maxTurns,
        depth: deps.getDepth() + 1
      })

      const startedAt = Date.now()
      let childToolCalls = 0
      let childMutated = false
      let finalText = ""
      let totalTokens = 0
      let announcedThinking = false
      let announcedStreaming = false

      const emitProgress = (detail: string): void => {
        hooks.onProgress?.(detail)
      }
      const toolPrefix = (): string =>
        childToolCalls > 0 ? `${formatToolCount(childToolCalls)} · ` : ""

      emitProgress(`${subagentType} · Working…`)

      const runResult = yield* childSession
        .streamTurn(args.prompt, {
          signal: hooks.signal,
          fetchImpl: hooks.fetchImpl
        })
        .pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              ChatTurnEvent.match(event, {
                ReasoningDelta: () => {
                  if (!announcedThinking) {
                    announcedThinking = true
                    emitProgress(`${toolPrefix()}Thinking…`)
                  }
                },
                Delta: () => {
                  if (!announcedStreaming) {
                    announcedStreaming = true
                    emitProgress(`${toolPrefix()}Streaming…`)
                  }
                },
                ToolCallStart: ({ name, summary }) => {
                  announcedThinking = false
                  announcedStreaming = false
                  const label = summary.length > 0 ? `${name}(${summary})` : `${name}()`
                  emitProgress(`${toolPrefix()}running ${label}…`)
                },
                ToolCallProgress: ({ detail }) => {
                  emitProgress(detail)
                },
                ToolCallResult: ({ mutated }) => {
                  childToolCalls += 1
                  if (mutated === true) {
                    childMutated = true
                  }
                  emitProgress(`${formatToolCount(childToolCalls)} · Working…`)
                },
                Done: ({ text, usage }) => {
                  finalText = text.trim()
                  if (usage) {
                    totalTokens = usage.inputTokens + usage.outputTokens
                  }
                }
              })
            })
          ),
          Effect.match({
            onSuccess: () => ({ ok: true as const }),
            onFailure: (error) => ({ ok: false as const, error: error.message })
          })
        )

      const durationMs = Date.now() - startedAt
      if (!runResult.ok) {
        return {
          ok: false,
          mutated: childMutated,
          preview: `failed after ${formatToolCount(childToolCalls)}`,
          content: `Subagent ${subagentId} (${subagentType}: ${args.description}) failed: ${runResult.error}`
        }
      }

      let boundedReport: string
      if (finalText.length > MAX_SUBAGENT_RESULT_CHARS) {
        boundedReport = `${finalText.slice(0, MAX_SUBAGENT_RESULT_CHARS)}\n…[truncated ${finalText.length - MAX_SUBAGENT_RESULT_CHARS} chars]`
      } else if (finalText.length > 0) {
        boundedReport = finalText
      } else {
        boundedReport = "(subagent returned an empty response)"
      }

      const tokenPart = totalTokens > 0 ? ` · ${totalTokens.toLocaleString("en-US")} tok` : ""
      const preview = `${formatToolCount(childToolCalls)}${tokenPart}`
      const content = [
        `<subagent_result id="${subagentId}" type="${subagentType}" description="${args.description.replaceAll('"', "'")}" model="${resolvedEndpoint.endpoint.model}" tools="${childToolCalls}" tokens="${totalTokens}" duration_ms="${durationMs}">`,
        boundedReport,
        "</subagent_result>"
      ].join("\n")

      return {
        ok: true,
        mutated: childMutated,
        preview,
        content
      }
    })

  return {
    name: AGENT_TOOL_NAME,
    description:
      "Delegate a focused subtask to an isolated Psionic Code subagent with its own context window and workspace tools. Use `subagent_type: 'explore'` (read-only) for codebase search/analysis, `'plan'` (read-only) for architecture plans, or `'general'` (read/write/shell) for implementation. Multiple `agent` calls in one turn run in parallel.",
    origin: "builtin",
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
            "Specialized subagent profile: 'explore' (read-only research), 'plan' (read-only architecture), or 'general' (full read/write/shell worker). Defaults to 'general'.",
          enum: ["general", "explore", "plan"]
        },
        model: {
          type: "string",
          description:
            "Optional model override from the active catalog (omit to inherit the parent model)."
        },
        max_turns: {
          type: "number",
          description: "Optional maximum tool rounds for the subagent (1-12, default 6)."
        }
      },
      required: ["description", "prompt"]
    },
    readOnly: false,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => deps.getDepth() < 1,
    isConcurrencySafe: () => true,
    isReadOnly: () => false,
    isDestructive: () => false,
    summarizeArgs: formatSubagentSummary,
    executeRaw: (rawArgs, context) => executeWithHooks(rawArgs, context),
    executeWithHooks
  }
}

export function isSubagentTool(tool: WorkspaceTool): tool is SubagentWorkspaceTool {
  return tool.name === AGENT_TOOL_NAME && "executeWithHooks" in tool
}
