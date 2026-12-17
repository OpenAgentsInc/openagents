// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Canonical Programmatic Multi-Tool Batching (`execute_batch`, #14268 / #14753 / #14780).
 *
 * Shared across OpenAgents Desktop (`buildExecuteBatchTool`) and Psionic Code
 * (`createExecuteBatchWorkspaceTool`, `executeBatchProgram`):
 * - Zero static Tier-1 `event.tools` or `event.system` schema/prompt overhead (`codemode: false`,
 *   excluded from `TIER1_STATIC_CORE_TOOLS` and static system `<dynamic_tool_catalog>` summary);
 * - Hard `<= 120_000 ms` execution timeout (`background` mode strictly disabled);
 * - Unified `BATCH_DISALLOWED_TOOL_NAMES` (`RC-02`) excluding interactive, plan, worktree,
 *   delegation, and synthetic tools from inner batch execution;
 * - No direct `Bun.*` / `fs` / `process` globals — every file and MCP call routes through
 *   the host's audited inner tool gate (`invokeAuditedInnerTool` / `invokeInnerTool`).
 */
import type { CodeMode, Namespace, Tool as CodeModeTool } from "@opencode/codemode"
import { Tool } from "@opencode/schema/tool"
import { Duration, Effect, Option, Schema } from "effect"
import type { DynamicToolEntry, DynamicToolRegistry } from "../dynamicTools.ts"
import type { ToolSpillBudget } from "../harness/systemPrompt.ts"
import type { OaHarnessDiagnostics } from "../harness/types.ts"
import type { WorkspaceTool, WorkspaceToolContext, WorkspaceToolOutput } from "./workspace/types.ts"

const extractToolInputJsonSchema = (rawInput: unknown): Readonly<Record<string, unknown>> => {
  if (rawInput === undefined || rawInput === null) {
    return { type: "object", properties: {}, additionalProperties: false }
  }
  if (Schema.isSchema(rawInput)) {
    try {
      const doc = Schema.toJsonSchemaDocument(rawInput as Schema.Top, {
        onExcessProperty: "error"
      })
      if (Object.keys(doc.definitions).length === 0) {
        return doc.schema as unknown as Readonly<Record<string, unknown>>
      }
      return {
        ...(doc.schema as unknown as Record<string, unknown>),
        $defs: doc.definitions
      }
    } catch {
      return { type: "object", additionalProperties: true }
    }
  }
  if (typeof rawInput === "object" && !Array.isArray(rawInput)) {
    const rec = rawInput as Record<string, unknown>
    if ("~standard" in rec) {
      try {
        const std = rec["~standard"] as Record<string, unknown>
        const js = std["jsonSchema"] as
          | Record<string, (opts: { target: string }) => Record<string, unknown>>
          | undefined
        if (typeof js?.["input"] === "function") {
          return js["input"]({ target: "draft-2020-12" })
        }
      } catch {
        // Fall through to generic object schema.
      }
      return { type: "object", additionalProperties: true }
    }
    return rec
  }
  return { type: "object", additionalProperties: true }
}

export const EXECUTE_BATCH_TOOL_NAME = "execute_batch"
export const EXECUTE_BATCH_DEFAULT_TIMEOUT_MS = 60_000
export const EXECUTE_BATCH_MIN_TIMEOUT_MS = 50
export const EXECUTE_BATCH_MAX_TIMEOUT_MS = 120_000
export const EXECUTE_BATCH_MAX_TOOL_CALLS = 64
export const EXECUTE_BATCH_SPILL_THRESHOLD_CHARS = 12_000
export const EXECUTE_BATCH_SPILL_THRESHOLD_LINES = 600

export const EXECUTE_BATCH_SPILL_BUDGET: ToolSpillBudget = {
  thresholdChars: EXECUTE_BATCH_SPILL_THRESHOLD_CHARS,
  thresholdLines: EXECUTE_BATCH_SPILL_THRESHOLD_LINES,
  targetChars: EXECUTE_BATCH_SPILL_THRESHOLD_CHARS,
  targetLines: 500
}

/**
 * Canonical set of interactive, delegation, plan-mode, worktree, and control tools
 * strictly excluded from inner programmatic batch execution (`RC-02`, #14780).
 */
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

const CODE_FENCE_WRAPPER_RE = /^\s*```(?:javascript|js|typescript|ts)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i
const FORBIDDEN_HOST_GLOBAL_RE = /\b(?:Bun|Deno)\s*\./

export const clampExecuteBatchTimeoutMs = (rawTimeoutMs?: number | undefined): number => {
  if (typeof rawTimeoutMs !== "number" || !Number.isFinite(rawTimeoutMs)) {
    return EXECUTE_BATCH_DEFAULT_TIMEOUT_MS
  }
  return Math.max(
    EXECUTE_BATCH_MIN_TIMEOUT_MS,
    Math.min(EXECUTE_BATCH_MAX_TIMEOUT_MS, Math.floor(rawTimeoutMs))
  )
}

export const validateExecuteBatchCode = (
  rawCode: unknown,
  rawBackground?: unknown
): { readonly ok: true; readonly code: string } | { readonly ok: false; readonly error: string } => {
  if (rawBackground === true) {
    return {
      ok: false,
      error:
        "Refused: `background: true` is disabled on `openagents.execute_batch`. Batch programs run synchronously within the hard <= 120000ms timeout."
    }
  }
  if (typeof rawCode !== "string") {
    return { ok: false, error: "`code` must be a non-empty JavaScript string." }
  }
  const fenceMatch = CODE_FENCE_WRAPPER_RE.exec(rawCode)
  const unwrapped = (fenceMatch ? fenceMatch[1]! : rawCode).trim()
  if (unwrapped.length === 0) {
    return { ok: false, error: "`code` must be a non-empty JavaScript string." }
  }
  if (FORBIDDEN_HOST_GLOBAL_RE.test(unwrapped)) {
    return {
      ok: false,
      error:
        "Refused: direct `Bun.*` / `Deno.*` host APIs are disabled in `openagents.execute_batch` so every file and MCP call passes through OpenAgents permission, TCC, lock, and receipt hooks. Invoke `await tools.read(...)`, `await tools.grep(...)`, or `await tools.<namespace>.<tool>(...)` instead."
    }
  }
  return { ok: true, code: unwrapped }
}

export function parseInnerContentAsJson(content: string): Schema.Json {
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

export const parseInnerToolOutputForCodeMode = (result: Tool.Result): Schema.Json => {
  if (result.output !== undefined) {
    return result.output as Schema.Json
  }
  const parts = Array.isArray(result.content) ? result.content : []
  const text = parts
    .flatMap((part) =>
      typeof part === "object" &&
      part !== null &&
      (part as { readonly type?: unknown }).type === "text" &&
      typeof (part as { readonly text?: unknown }).text === "string"
        ? [(part as { readonly text: string }).text]
        : []
    )
    .join("\n")
  if (text.trim().length === 0) return null
  return parseInnerContentAsJson(text)
}

const formatBatchResultText = (result: CodeMode.Result): string => {
  if (result.ok) {
    const valStr =
      typeof result.value === "string"
        ? result.value
        : (JSON.stringify(result.value, null, 2) ?? String(result.value))
    const logsBlock =
      result.logs && result.logs.length > 0 ? `Logs:\n${result.logs.join("\n")}` : ""
    const warnBlock =
      result.warnings && result.warnings.length > 0
        ? `Warnings:\n${result.warnings.map((w) => `- [${w.kind}] ${w.message}`).join("\n")}`
        : ""
    return [valStr, warnBlock, logsBlock].filter((s) => s.length > 0).join("\n\n")
  }
  const loc = result.error.location
    ? ` (line ${result.error.location.line}:${result.error.location.column})`
    : ""
  const suggestions =
    result.error.suggestions && result.error.suggestions.length > 0
      ? `\nHints: ${result.error.suggestions.join("; ")}`
      : ""
  const completedNote =
    result.toolCalls.length > 0
      ? `\nAdmitted inner tool calls before failure: ${result.toolCalls.length} (${result.toolCalls.map((c) => c.name).join(", ")}).`
      : ""
  return `[execute_batch ${result.error.kind}${loc}] ${result.error.message}${suggestions}${completedNote}`
}

export interface BatchProgramToolSpec {
  readonly name: string
  readonly namespace?: string | undefined
  readonly description: string
  readonly inputSchema: Record<string, unknown>
  readonly execute: (args: unknown) => Effect.Effect<Schema.Json, string>
}

export interface ExecuteBatchProgramInput {
  readonly code: string
  readonly background?: unknown
  readonly timeoutMs?: number | undefined
  readonly maxToolCalls?: number | undefined
  readonly tools: ReadonlyArray<BatchProgramToolSpec>
}

export type ExecuteBatchProgramOutcome =
  | {
      readonly ok: true
      readonly text: string
      readonly value: unknown
      readonly toolCallsCount: number
      readonly toolsInvoked: ReadonlyArray<string>
    }
  | {
      readonly ok: false
      readonly text: string
      readonly errorKind: string
      readonly toolCallsCount: number
      readonly toolsInvoked: ReadonlyArray<string>
    }

/**
 * Runs a confined `@opencode/codemode` JavaScript batch program over generic tool specs
 * (used by Psionic Code and other hosts that provide their own audited inner tool dispatch).
 */
export const executeBatchProgram = (
  input: ExecuteBatchProgramInput
): Effect.Effect<ExecuteBatchProgramOutcome> =>
  Effect.gen(function* () {
    const validated = validateExecuteBatchCode(input.code, input.background)
    if (!validated.ok) {
      return {
        ok: false as const,
        text: validated.error,
        errorKind: "ValidationError",
        toolCallsCount: 0,
        toolsInvoked: []
      }
    }

    const timeoutMs = clampExecuteBatchTimeoutMs(input.timeoutMs)
    const maxToolCalls = Math.max(
      1,
      Math.min(
        EXECUTE_BATCH_MAX_TOOL_CALLS,
        Math.floor(input.maxToolCalls ?? EXECUTE_BATCH_MAX_TOOL_CALLS)
      )
    )

    const {
      CodeMode: CodeModeRuntime,
      Namespace: NamespaceRuntime,
      Tool: CodeModeToolRuntime,
      toolError: makeToolError
    } = yield* Effect.promise(() => import("@opencode/codemode"))
    const cmRootTools: Record<string, CodeModeTool.Tool<never> | Namespace.Namespace<never>> = {}
    const nsBuckets = new Map<string, Record<string, CodeModeTool.Tool<never>>>()

    for (const spec of input.tools) {
      if (BATCH_DISALLOWED_TOOL_NAMES.has(spec.name)) continue
      const cmTool = CodeModeToolRuntime.make({
        description: spec.description,
        input: spec.inputSchema as CodeModeTool.JsonSchema,
        output: Schema.Json,
        execute: (args) =>
          spec.execute(args ?? {}).pipe(Effect.mapError((message) => makeToolError(message)))
      })
      const ns = spec.namespace?.trim() ?? ""
      if (ns.length > 0) {
        let bucket = nsBuckets.get(ns)
        if (!bucket) {
          bucket = {}
          nsBuckets.set(ns, bucket)
        }
        bucket[spec.name] = cmTool
      } else {
        cmRootTools[spec.name] = cmTool
      }
    }

    for (const [nsName, tools] of nsBuckets.entries()) {
      if (Object.keys(tools).length === 0) continue
      cmRootTools[nsName] = NamespaceRuntime.make({
        description: `Tools in namespace '${nsName}'.`,
        tools
      })
    }

    const outcome = yield* CodeModeRuntime.execute({
      code: validated.code,
      tools: cmRootTools,
      limits: {
        timeoutMs,
        maxToolCalls
      }
    }).pipe(Effect.timeoutOption(Duration.millis(timeoutMs + 250)))

    if (outcome._tag === "None") {
      return {
        ok: false as const,
        text: `[execute_batch TimeoutExceeded] Batch execution exceeded hard timeout of ${timeoutMs}ms (max ${EXECUTE_BATCH_MAX_TIMEOUT_MS}ms).`,
        errorKind: "TimeoutExceeded",
        toolCallsCount: 0,
        toolsInvoked: []
      }
    }

    const result = outcome.value
    const formatted = formatBatchResultText(result)
    const toolsInvoked = result.toolCalls.map((c) => c.name)
    if (!result.ok) {
      return {
        ok: false as const,
        text: formatted,
        errorKind: result.error.kind,
        toolCallsCount: result.toolCalls.length,
        toolsInvoked
      }
    }

    return {
      ok: true as const,
      text: formatted,
      value: result.value,
      toolCallsCount: result.toolCalls.length,
      toolsInvoked
    }
  })

export interface BuildExecuteBatchToolDeps {
  readonly listRegisteredTools: () => Effect.Effect<ReadonlyArray<Tool.Info & { readonly id: string }>>
  readonly dynamicRegistry: DynamicToolRegistry
  readonly suppressOpenCodeSessionSearch: boolean
  readonly isPsionicSession: (sessionID: string) => boolean
  readonly diagnostics: OaHarnessDiagnostics
  readonly invokeAuditedInnerTool: (opts: {
    readonly sessionID: string
    readonly targetId: string
    readonly namespace: string
    readonly toolName: string
    readonly entry?: DynamicToolEntry | undefined
    readonly rawArgs: unknown
    readonly callTool: (name: string, input: unknown) => Effect.Effect<Tool.Result, Tool.Error>
  }) => Effect.Effect<Tool.Result, Tool.Error>
}

export const EXECUTE_BATCH_DESCRIPTION = [
  "Run a confined JavaScript batch program (`@opencode/codemode` sandbox) to compose high-fanout structured MCP or read-only tool calls in memory without sequential LLM round-trips.",
  "USE ONLY WHEN: fanning out, paginating, or joining results across >= 8 structured MCP or read-only tool calls where sequential turns would copy intermediate IDs/JSON back and forth.",
  "NEVER USE FOR: normal 1–5 call `read`/`glob`/`grep`/`edit` coding steps (emit parallel native tool calls instead) or OS commands (use `shell`).",
  "Runtime rules: write plain JS (no code fences); call `await tools.<namespace>.<toolName>(args)` (or `await tools.read(args)` / `await tools.grep(args)`); run independent calls concurrently with `await Promise.all(...)` or `await Promise.allSettled(...)`; end with an explicit `return` of a compact summary.",
  "Structured JSON tools (MCP & `openagents`/`lsp`) return already-parsed JS objects/arrays directly (access fields like `res.items` directly without `JSON.parse`), while text tools (`read`, `grep`, `glob`) return strings. Imports, timers, `background` jobs, and `Bun.*`/`fs` globals are unavailable; hard timeout <= 120000ms."
].join("\n")

export const buildExecuteBatchTool = (deps: BuildExecuteBatchToolDeps): Tool.Info<any, any> => ({
  name: EXECUTE_BATCH_TOOL_NAME,
  options: { codemode: false },
  description: EXECUTE_BATCH_DESCRIPTION,
  input: Schema.Struct({
    code: Schema.String.annotate({
      description:
        "Plain JavaScript batch program (no markdown fences) calling `await tools.<namespace>.<tool>(args)` and returning a compact summary."
    }),
    timeoutMs: Schema.optional(Schema.Number).annotate({
      description:
        "Optional wall-clock timeout in milliseconds (clamped to [50, 120000], default 60000)."
    })
  }),
  execute: (rawInput: unknown, toolCtx) =>
    Effect.gen(function* () {
      const sid = String(toolCtx.sessionID)
      if (deps.isPsionicSession(sid)) {
        return yield* new Tool.Error({
          message:
            "Refused: `openagents.execute_batch` is strictly disabled on <= 32K local Psionic profiles."
        })
      }
      const inpRec =
        typeof rawInput === "object" && rawInput !== null && !Array.isArray(rawInput)
          ? (rawInput as Record<string, unknown>)
          : {}
      const validated = validateExecuteBatchCode(inpRec["code"], inpRec["background"])
      if (!validated.ok) {
        return yield* new Tool.Error({ message: validated.error })
      }
      const timeoutMs = clampExecuteBatchTimeoutMs(
        typeof inpRec["timeoutMs"] === "number" ? inpRec["timeoutMs"] : undefined
      )

      const allTools = yield* deps.listRegisteredTools()
      deps.dynamicRegistry.syncOpenCodeTools(allTools, {
        suppressOpenCodeSessionSearch: deps.suppressOpenCodeSessionSearch
      })

      const {
        CodeMode: CodeModeRuntime,
        Namespace: NamespaceRuntime,
        Tool: CodeModeToolRuntime,
        toolError: makeToolError
      } = yield* Effect.promise(() => import("@opencode/codemode"))
      const cmRootTools: Record<string, CodeModeTool.Tool<never> | Namespace.Namespace<never>> = {}
      const nsBuckets = new Map<string, { note: string; tools: Record<string, CodeModeTool.Tool<never>> }>()

      // 1. Expose Tier-1 core tools (`read`, `glob`, `grep`, `edit`, `write`, `patch`, `shell`)
      for (const reg of allTools) {
        const explicitNs = reg.options?.namespace?.trim() ?? ""
        if (explicitNs.length > 0) continue
        if (BATCH_DISALLOWED_TOOL_NAMES.has(reg.name)) continue
        const inputSchema = extractToolInputJsonSchema(reg.input) as CodeModeTool.JsonSchema
        cmRootTools[reg.name] = CodeModeToolRuntime.make({
          description: reg.description ?? "",
          input: inputSchema,
          output: Schema.Json,
          execute: (args) =>
            deps
              .invokeAuditedInnerTool({
                sessionID: sid,
                targetId: reg.id,
                namespace: "",
                toolName: reg.name,
                rawArgs: args ?? {},
                callTool: (name, input) => toolCtx.tool.call(name, input)
              })
              .pipe(
                Effect.map(parseInnerToolOutputForCodeMode),
                Effect.mapError((err) => makeToolError(err.message, err))
              )
        })
      }

      // 2. Expose Tier-2 dynamic namespaces (`openagents.*`, `lsp.*`, and connected MCP servers)
      for (const nsInfo of deps.dynamicRegistry.listNamespaces()) {
        const nsName = nsInfo.namespace
        let bucket = nsBuckets.get(nsName)
        if (!bucket) {
          bucket = { note: nsInfo.note, tools: {} }
          nsBuckets.set(nsName, bucket)
        }
        for (const entry of nsInfo.tools) {
          if (BATCH_DISALLOWED_TOOL_NAMES.has(entry.toolName)) continue
          const inputSchema = (entry.inputSchema ?? {
            type: "object",
            properties: {},
            additionalProperties: true
          }) as CodeModeTool.JsonSchema
          bucket.tools[entry.toolName] = CodeModeToolRuntime.make({
            description: entry.description,
            input: inputSchema,
            output: Schema.Json,
            execute: (args) =>
              deps
                .invokeAuditedInnerTool({
                  sessionID: sid,
                  targetId: entry.targetId,
                  namespace: entry.namespace,
                  toolName: entry.toolName,
                  entry,
                  rawArgs: args ?? {},
                  callTool: (name, input) => toolCtx.tool.call(name, input)
                })
                .pipe(
                  Effect.map(parseInnerToolOutputForCodeMode),
                  Effect.mapError((err) => makeToolError(err.message, err))
                )
          })
        }
      }

      for (const [nsName, bucket] of nsBuckets.entries()) {
        if (Object.keys(bucket.tools).length === 0) continue
        cmRootTools[nsName] = NamespaceRuntime.make({
          description: bucket.note,
          tools: bucket.tools
        })
      }

      deps.diagnostics.programmaticBatchCalls += 1

      const outcome = yield* CodeModeRuntime.execute({
        code: validated.code,
        tools: cmRootTools,
        limits: {
          timeoutMs,
          maxToolCalls: EXECUTE_BATCH_MAX_TOOL_CALLS
        }
      }).pipe(Effect.timeoutOption(Duration.millis(timeoutMs + 250)))

      if (outcome._tag === "None") {
        return yield* new Tool.Error({
          message: `[execute_batch TimeoutExceeded] Batch execution exceeded hard timeout of ${timeoutMs}ms (max ${EXECUTE_BATCH_MAX_TIMEOUT_MS}ms).`
        })
      }

      const result = outcome.value
      const formatted = formatBatchResultText(result)
      if (!result.ok) {
        return yield* new Tool.Error({ message: formatted })
      }

      return {
        content: [{ type: "text" as const, text: formatted }],
        metadata: {
          batchToolCalls: result.toolCalls.length,
          toolsInvoked: result.toolCalls.map((c) => c.name)
        }
      }
    })
})

// --- Shared `WorkspaceTool` Adapter (`createExecuteBatchWorkspaceTool`) ---

const EXECUTE_BATCH_TOOL_BRAND = Symbol.for("@openagentsinc/agent/ExecuteBatchWorkspaceTool")

const ExecuteBatchArgsJson = Schema.fromJsonString(
  Schema.Struct({
    code: Schema.String,
    timeoutMs: Schema.optionalKey(Schema.Number),
    background: Schema.optionalKey(Schema.Boolean)
  })
)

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

export function splitMcpNamespace(toolName: string): {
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

/**
 * Builds an opt-in `execute_batch` `WorkspaceTool` whose inner calls route exclusively
 * through the caller's permission & safety gate (`invokeInnerTool`).
 */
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
        if (!tool.isEnabled() || BATCH_DISALLOWED_TOOL_NAMES.has(tool.name)) continue
        const target = splitMcpNamespace(tool.name)
        if (BATCH_DISALLOWED_TOOL_NAMES.has(target.name)) continue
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
