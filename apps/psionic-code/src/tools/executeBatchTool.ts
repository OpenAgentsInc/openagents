/**
 * Layer 3 — Opt-in Programmatic Code Mode (`execute_batch`) adapter for Psionic Code (#14753).
 *
 * Wraps `@openagentsinc/agent/tools/executeBatch.ts` (`executeBatchProgram`,
 * `EXECUTE_BATCH_TOOL_NAME`, `EXECUTE_BATCH_MAX_TOOL_CALLS`, `EXECUTE_BATCH_SPILL_BUDGET`)
 * behind an explicit opt-in toggle (`ChatSessionOptions.enableCodeMode`, `OA_ENABLE_CODE_MODE=1`,
 * or `/codemode on`).
 *
 * SECURITY INVARIANT: Every inner tool call dispatched by a batch program MUST route through
 * `ChatSession`'s full permission & safety gate (`invokeInnerTool`) — honoring `plan` mode,
 * `ask` approval prompts, explicit deny rules, safety decisions, worktree confinement, and
 * output spill budgets. Never bypasses permissions.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  clampExecuteBatchTimeoutMs,
  EXECUTE_BATCH_DEFAULT_TIMEOUT_MS,
  EXECUTE_BATCH_DESCRIPTION,
  EXECUTE_BATCH_MAX_TIMEOUT_MS,
  EXECUTE_BATCH_MAX_TOOL_CALLS,
  EXECUTE_BATCH_SPILL_BUDGET,
  EXECUTE_BATCH_TOOL_NAME,
  executeBatchProgram,
  validateExecuteBatchCode,
  type BatchProgramToolSpec
} from "@openagentsinc/agent/tools/executeBatch.ts"
import type { WorkspaceTool, WorkspaceToolContext, WorkspaceToolOutput } from "./workspaceTools.ts"

export {
  clampExecuteBatchTimeoutMs,
  EXECUTE_BATCH_DEFAULT_TIMEOUT_MS,
  EXECUTE_BATCH_DESCRIPTION,
  EXECUTE_BATCH_MAX_TIMEOUT_MS,
  EXECUTE_BATCH_MAX_TOOL_CALLS,
  EXECUTE_BATCH_SPILL_BUDGET,
  EXECUTE_BATCH_TOOL_NAME,
  validateExecuteBatchCode
}

const EXECUTE_BATCH_TOOL_BRAND = Symbol.for("@openagentsinc/psionic-code/ExecuteBatchWorkspaceTool")

const ExecuteBatchArgsJson = Schema.fromJsonString(
  Schema.Struct({
    code: Schema.String,
    timeoutMs: Schema.optionalKey(Schema.Number),
    background: Schema.optionalKey(Schema.Boolean)
  })
)

export const BATCH_DISALLOWED_TOOL_NAMES: ReadonlySet<string> = new Set([
  EXECUTE_BATCH_TOOL_NAME,
  "execute",
  "agent",
  "subagent",
  "get_dynamic_tools",
  "call_dynamic_tool",
  "todowrite",
  "question",
  "ask_user_question",
  "enter_plan_mode",
  "exit_plan_mode",
  "enter_worktree",
  "exit_worktree",
  "synthetic_output",
  "ack_notification"
])

const DISALLOWED_INNER_BATCH_TOOLS = BATCH_DISALLOWED_TOOL_NAMES

export function isCodeModeEnvEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  const raw = (env["OA_ENABLE_CODE_MODE"] ?? "").trim().toLowerCase()
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on"
}

export type ExecuteBatchInnerToolInvoker = (input: {
  readonly tool: WorkspaceTool
  readonly rawArgs: string
  readonly context: WorkspaceToolContext
}) => Effect.Effect<WorkspaceToolOutput>

export interface ExecuteBatchWorkspaceTool extends WorkspaceTool {
  readonly [EXECUTE_BATCH_TOOL_BRAND]: true
  readonly executeWithGate: (
    rawArgs: string,
    context: WorkspaceToolContext,
    invokeInnerTool: ExecuteBatchInnerToolInvoker
  ) => Effect.Effect<WorkspaceToolOutput>
}

export function isExecuteBatchTool(tool: WorkspaceTool): tool is ExecuteBatchWorkspaceTool {
  return (
    typeof tool === "object" &&
    tool !== null &&
    EXECUTE_BATCH_TOOL_BRAND in tool &&
    (tool as ExecuteBatchWorkspaceTool)[EXECUTE_BATCH_TOOL_BRAND] === true
  )
}

export interface CreateExecuteBatchToolOptions {
  readonly isEnabled: () => boolean
  readonly getAvailableTools: () => ReadonlyArray<WorkspaceTool>
  readonly defaultInvokeInnerTool: ExecuteBatchInnerToolInvoker
  readonly maxToolCalls?: number | undefined
}

function parseInnerContentAsJson(content: string): Schema.Json {
  const trimmed = content.trim()
  if (trimmed.length === 0) return ""
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.parse(trimmed) as Schema.Json
    } catch {
      return content
    }
  }
  return content
}

function splitMcpNamespace(toolName: string): {
  readonly namespace?: string | undefined
  readonly name: string
} {
  if (toolName.startsWith("mcp__")) {
    const rest = toolName.slice(5)
    const sep = rest.indexOf("__")
    if (sep > 0) {
      return {
        namespace: rest.slice(0, sep),
        name: rest.slice(sep + 2)
      }
    }
  }
  return { name: toolName }
}

export function createExecuteBatchWorkspaceTool(
  options: CreateExecuteBatchToolOptions
): ExecuteBatchWorkspaceTool {
  const maxToolCalls = Math.max(
    1,
    Math.min(
      EXECUTE_BATCH_MAX_TOOL_CALLS,
      Math.floor(options.maxToolCalls ?? EXECUTE_BATCH_MAX_TOOL_CALLS)
    )
  )

  const executeWithGate = (
    rawArgs: string,
    context: WorkspaceToolContext,
    invokeInnerTool: ExecuteBatchInnerToolInvoker
  ): Effect.Effect<WorkspaceToolOutput> =>
    Effect.gen(function* () {
      if (!options.isEnabled()) {
        return {
          ok: false,
          preview: "code mode disabled",
          content:
            "Refused: `execute_batch` (Code Mode) is opt-in and currently disabled. Enable with `/codemode on` or `OA_ENABLE_CODE_MODE=1`."
        }
      }

      const decoded = Schema.decodeOption(ExecuteBatchArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          preview: "invalid arguments",
          content:
            "Invalid `execute_batch` arguments. Expected `{ code: string, timeoutMs?: number }`."
        }
      }

      const input = decoded.value
      const validated = validateExecuteBatchCode(input.code, input.background)
      if (!validated.ok) {
        return {
          ok: false,
          preview: "invalid batch code",
          content: validated.error
        }
      }

      const timeoutMs = clampExecuteBatchTimeoutMs(input.timeoutMs)
      const availableTools = options.getAvailableTools()
      let anyInnerMutated = false

      const specs: Array<BatchProgramToolSpec> = []
      for (const tool of availableTools) {
        if (!tool.isEnabled() || DISALLOWED_INNER_BATCH_TOOLS.has(tool.name)) continue
        const target = splitMcpNamespace(tool.name)
        specs.push({
          name: target.name,
          ...(target.namespace ? { namespace: target.namespace } : {}),
          description: tool.description,
          inputSchema: tool.parameters as unknown as Record<string, unknown>,
          execute: (args) => {
            const innerRawArgs =
              typeof args === "string"
                ? args
                : JSON.stringify(args && typeof args === "object" ? args : {})
            return invokeInnerTool({ tool, rawArgs: innerRawArgs, context }).pipe(
              Effect.flatMap((res) => {
                if (res.mutated) {
                  anyInnerMutated = true
                }
                if (!res.ok) {
                  return Effect.fail(res.content || `${tool.name} failed`)
                }
                return Effect.succeed(parseInnerContentAsJson(res.content))
              })
            )
          }
        })
      }

      const outcome = yield* executeBatchProgram({
        code: validated.code,
        background: input.background,
        timeoutMs,
        maxToolCalls,
        tools: specs
      })

      if (!outcome.ok) {
        return {
          ok: false,
          preview: `batch error (${outcome.errorKind})`,
          content: outcome.text,
          ...(anyInnerMutated ? { mutated: true } : {})
        }
      }

      return {
        ok: true,
        preview: `${outcome.toolCallsCount} inner call${outcome.toolCallsCount === 1 ? "" : "s"}`,
        content: outcome.text,
        ...(anyInnerMutated ? { mutated: true } : {})
      }
    })

  return {
    [EXECUTE_BATCH_TOOL_BRAND]: true,
    name: EXECUTE_BATCH_TOOL_NAME,
    description: EXECUTE_BATCH_DESCRIPTION,
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        code: {
          type: "string",
          description:
            "Plain JavaScript batch program (no markdown fences) calling `await tools.<tool>(args)` or `await tools.<namespace>.<tool>(args)` and returning a compact summary."
        },
        timeoutMs: {
          type: "number",
          description: `Optional wall-clock timeout in ms (clamped to [50, ${EXECUTE_BATCH_MAX_TIMEOUT_MS}], default ${EXECUTE_BATCH_DEFAULT_TIMEOUT_MS}).`
        }
      },
      required: ["code"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => options.isEnabled(),
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(ExecuteBatchArgsJson)(raw.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const firstLine = decoded.value.code.trim().split("\n")[0] ?? ""
      return firstLine.slice(0, 60)
    },
    executeRaw: (rawArgs, context) =>
      executeWithGate(rawArgs, context, options.defaultInvokeInnerTool),
    executeWithGate
  }
}
