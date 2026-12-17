// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190/#14815)
/**
 * Canonical Programmatic Multi-Tool Batching (`execute_batch`, #14268 / #14753 / #14780 / #14815).
 *
 * Pure `node:vm` + Effect v4 implementation shared across Psionic Code
 * (`createExecuteBatchWorkspaceTool`, `executeBatchProgram`) and OpenAgents Desktop
 * (`buildExecuteBatchTool`):
 * - Zero external sandbox dependencies;
 * - Hard `<= 120_000 ms` CPU + async wall-clock execution timeout (`background` mode disabled);
 * - Unified `BATCH_DISALLOWED_TOOL_NAMES` (`RC-02`) excluding interactive, plan, worktree,
 *   delegation, and synthetic tools from inner batch execution;
 * - No `Bun.*`, `Deno.*`, `fs`, `process`, `Buffer`, `eval`, or `Function` globals — every
 *   file and MCP call routes through the host's audited inner tool gate.
 */
import vm from "node:vm"
import { Data, Duration, Effect, Option, Schema } from "effect"
import { Tool } from "../engine/pluginContract.ts"
import type { ToolSpillBudget } from "../harness/systemPrompt.ts"
import type { OaHarnessDiagnostics } from "../harness/types.ts"
import type {
  DynamicToolEntry,
  DynamicToolRegistryLike,
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "./workspace/types.ts"

export class ExecuteBatchToolError extends Data.TaggedError("ExecuteBatchToolError")<{
  readonly message: string
}> {}

const extractToolInputJsonSchema = (rawInput: unknown): Record<string, unknown> => {
  if (rawInput === undefined || rawInput === null) {
    return { type: "object", properties: {}, additionalProperties: false }
  }
  if (Schema.isSchema(rawInput)) {
    try {
      const doc = Schema.toJsonSchemaDocument(rawInput as Schema.Top, {
        onExcessProperty: "error"
      })
      if (Object.keys(doc.definitions).length === 0) {
        return doc.schema as unknown as Record<string, unknown>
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
const MAX_CAPTURED_BATCH_LOGS = 200

export const EXECUTE_BATCH_SPILL_BUDGET: ToolSpillBudget = {
  thresholdChars: EXECUTE_BATCH_SPILL_THRESHOLD_CHARS,
  thresholdLines: EXECUTE_BATCH_SPILL_THRESHOLD_LINES,
  targetChars: EXECUTE_BATCH_SPILL_THRESHOLD_CHARS,
  targetLines: 500
}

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

const VM_BOOTSTRAP_SOURCE = `(function(hostCall, hostLog, specJson) {
  const specList = JSON.parse(specJson);
  const makeUnknownProxy = (scopeLabel, target, knownNames) =>
    new Proxy(target, {
      get(obj, prop) {
        if (typeof prop !== "string" || prop in obj || prop === "then") {
          return obj[prop];
        }
        return async () => {
          const hint = knownNames.length > 0 ? " Available: " + knownNames.join(", ") : "";
          const err = new Error("Unknown batch tool '" + scopeLabel + prop + "'." + hint);
          err.name = "UnknownToolError";
          throw err;
        };
      }
    });

  const rootTools = Object.create(null);
  const nsMap = Object.create(null);
  for (let i = 0; i < specList.length; i++) {
    const s = specList[i];
    const invoke = async (args) => {
      const payload = args === undefined ? "{}" : JSON.stringify(args);
      const rawRes = await hostCall(s.key, payload === undefined ? "{}" : payload);
      const parsed = JSON.parse(rawRes);
      if (!parsed.ok) {
        const err = new Error(parsed.message);
        err.name = parsed.kind || "ToolExecutionError";
        throw err;
      }
      return parsed.value;
    };
    if (s.namespace) {
      if (!nsMap[s.namespace]) nsMap[s.namespace] = Object.create(null);
      nsMap[s.namespace][s.name] = invoke;
    } else {
      rootTools[s.name] = invoke;
    }
  }
  for (const ns of Object.keys(nsMap)) {
    const frozenNs = Object.freeze(nsMap[ns]);
    rootTools[ns] = makeUnknownProxy("tools." + ns + ".", frozenNs, Object.keys(nsMap[ns]));
  }
  const frozenRoot = Object.freeze(rootTools);
  globalThis.tools = makeUnknownProxy("tools.", frozenRoot, Object.keys(rootTools));
  globalThis.search = async (query) => {
    const q = typeof query === "string" ? query.trim().toLowerCase() : "";
    return specList
      .filter((s) => !q || s.key.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
      .map((s) => ({ tool: s.key, description: s.description }));
  };
  const fmt = (args) =>
    args.map((a) => (typeof a === "string" ? a : JSON.stringify(a) ?? String(a))).join(" ");
  globalThis.console = Object.freeze({
    log: (...a) => hostLog(fmt(a)),
    info: (...a) => hostLog(fmt(a)),
    warn: (...a) => hostLog("[warn] " + fmt(a)),
    error: (...a) => hostLog("[error] " + fmt(a))
  });
})`

const isVmTimeoutError = (err: unknown): boolean => {
  if (!err || typeof err !== "object") return false
  const code = (err as { readonly code?: unknown }).code
  if (code === "ERR_SCRIPT_EXECUTION_TIMEOUT") return true
  const msg = err instanceof Error ? err.message : String(err)
  return msg.includes("Script execution timed out")
}

const classifyBatchError = (err: unknown): { readonly kind: string; readonly message: string } => {
  if (isVmTimeoutError(err)) {
    return { kind: "TimeoutExceeded", message: "Script execution timed out." }
  }
  if (err && typeof err === "object") {
    const rawName =
      typeof (err as { readonly name?: unknown }).name === "string"
        ? (err as { readonly name: string }).name
        : ""
    const rawMsg =
      typeof (err as { readonly message?: unknown }).message === "string"
        ? (err as { readonly message: string }).message
        : String(err)
    if (
      rawName === "ToolCallLimitExceeded" ||
      rawName === "ToolExecutionError" ||
      rawName === "UnknownToolError" ||
      rawName === "SyntaxError" ||
      rawName === "EvalError"
    ) {
      return { kind: rawName, message: rawMsg }
    }
    return { kind: rawName || "RuntimeError", message: rawMsg }
  }
  return { kind: "RuntimeError", message: String(err) }
}

const formatBatchSuccessText = (value: unknown, logs: ReadonlyArray<string>): string => {
  const valStr =
    typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? String(value))
  const logsBlock = logs.length > 0 ? `Logs:\n${logs.join("\n")}` : ""
  return [valStr, logsBlock].filter((s) => s.length > 0).join("\n\n")
}

const formatBatchFailureText = (
  kind: string,
  message: string,
  admittedCalls: ReadonlyArray<string>
): string => {
  const completedNote =
    admittedCalls.length > 0
      ? `\nAdmitted inner tool calls before failure: ${admittedCalls.length} (${admittedCalls.join(", ")}).`
      : ""
  return `[execute_batch ${kind}] ${message}${completedNote}`
}

export const executeBatchProgram = (
  input: ExecuteBatchProgramInput
): Effect.Effect<ExecuteBatchProgramOutcome> =>
  Effect.gen(function* () {
    const validated = validateExecuteBatchCode(input.code, input.background)
    if (!validated.ok) {
      const out: ExecuteBatchProgramOutcome = {
        ok: false,
        text: validated.error,
        errorKind: "ValidationError",
        toolCallsCount: 0,
        toolsInvoked: []
      }
      return out
    }

    const timeoutMs = clampExecuteBatchTimeoutMs(input.timeoutMs)
    const maxToolCalls = Math.max(
      1,
      Math.min(
        EXECUTE_BATCH_MAX_TOOL_CALLS,
        Math.floor(input.maxToolCalls ?? EXECUTE_BATCH_MAX_TOOL_CALLS)
      )
    )

    let userScript: vm.Script
    try {
      userScript = new vm.Script(`(async () => {\n${validated.code}\n})()`, {
        filename: "execute_batch.js"
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const out: ExecuteBatchProgramOutcome = {
        ok: false,
        text: formatBatchFailureText("SyntaxError", msg, []),
        errorKind: "SyntaxError",
        toolCallsCount: 0,
        toolsInvoked: []
      }
      return out
    }

    const dispatchMap = new Map<string, BatchProgramToolSpec>()
    const serializableSpecs: Array<{
      readonly key: string
      readonly name: string
      readonly namespace: string
      readonly description: string
    }> = []

    for (const spec of input.tools) {
      if (BATCH_DISALLOWED_TOOL_NAMES.has(spec.name)) continue
      const ns = spec.namespace?.trim() ?? ""
      const key = ns.length > 0 ? `${ns}.${spec.name}` : spec.name
      dispatchMap.set(key, spec)
      serializableSpecs.push({
        key,
        name: spec.name,
        namespace: ns,
        description: spec.description
      })
    }

    const admittedCalls: Array<string> = []
    const logs: Array<string> = []
    const abortController = new AbortController()

    const hostLog = (line: string): void => {
      if (logs.length < MAX_CAPTURED_BATCH_LOGS) {
        logs.push(String(line))
      }
    }

    const hostCall = async (key: string, jsonArgs: string): Promise<string> => {
      if (abortController.signal.aborted) {
        return JSON.stringify({
          ok: false,
          kind: "TimeoutExceeded",
          message: `Batch execution exceeded hard timeout of ${timeoutMs}ms.`
        })
      }
      const spec = dispatchMap.get(key)
      if (!spec) {
        return JSON.stringify({
          ok: false,
          kind: "UnknownToolError",
          message: `Unknown batch tool '${key}'.`
        })
      }
      if (admittedCalls.length >= maxToolCalls) {
        return JSON.stringify({
          ok: false,
          kind: "ToolCallLimitExceeded",
          message: `Exceeded maximum inner tool call limit of ${maxToolCalls}.`
        })
      }
      admittedCalls.push(key)

      let parsedArgs: unknown = {}
      try {
        parsedArgs = jsonArgs ? JSON.parse(jsonArgs) : {}
      } catch {
        parsedArgs = {}
      }

      const exit = await Effect.runPromise(spec.execute(parsedArgs ?? {}).pipe(Effect.result), {
        signal: abortController.signal
      })
      if (exit._tag === "Failure") {
        return JSON.stringify({
          ok: false,
          kind: "ToolExecutionError",
          message: String(exit.failure)
        })
      }
      return JSON.stringify({
        ok: true,
        value: exit.success ?? null
      })
    }

    const ctx = vm.createContext(Object.create(null), {
      codeGeneration: { strings: false, wasm: false }
    })
    const bootstrapFn = new vm.Script(VM_BOOTSTRAP_SOURCE).runInContext(ctx) as (
      call: typeof hostCall,
      log: typeof hostLog,
      specJson: string
    ) => void
    bootstrapFn(hostCall, hostLog, JSON.stringify(serializableSpecs))

    const runEffect = Effect.tryPromise({
      try: async () => {
        const rawPromise = userScript.runInContext(ctx, { timeout: timeoutMs })
        const rawVal = await Promise.resolve(rawPromise)
        if (
          rawVal === undefined ||
          rawVal === null ||
          typeof rawVal === "string" ||
          typeof rawVal === "number" ||
          typeof rawVal === "boolean"
        ) {
          return rawVal
        }
        return JSON.parse(JSON.stringify(rawVal)) as unknown
      },
      catch: (err) => classifyBatchError(err)
    }).pipe(
      Effect.ensuring(Effect.sync(() => abortController.abort())),
      Effect.result,
      Effect.timeoutOption(Duration.millis(timeoutMs))
    )

    const timed = yield* runEffect
    if (timed._tag === "None") {
      abortController.abort()
      const msg = `Batch execution exceeded hard timeout of ${timeoutMs}ms (max ${EXECUTE_BATCH_MAX_TIMEOUT_MS}ms).`
      const out: ExecuteBatchProgramOutcome = {
        ok: false,
        text: formatBatchFailureText("TimeoutExceeded", msg, admittedCalls),
        errorKind: "TimeoutExceeded",
        toolCallsCount: admittedCalls.length,
        toolsInvoked: [...admittedCalls]
      }
      return out
    }

    const res = timed.value
    if (res._tag === "Failure") {
      if (res.failure.kind === "TimeoutExceeded") {
        const msg = `Batch execution exceeded hard timeout of ${timeoutMs}ms (max ${EXECUTE_BATCH_MAX_TIMEOUT_MS}ms).`
        const out: ExecuteBatchProgramOutcome = {
          ok: false,
          text: formatBatchFailureText("TimeoutExceeded", msg, admittedCalls),
          errorKind: "TimeoutExceeded",
          toolCallsCount: admittedCalls.length,
          toolsInvoked: [...admittedCalls]
        }
        return out
      }
      const out: ExecuteBatchProgramOutcome = {
        ok: false,
        text: formatBatchFailureText(res.failure.kind, res.failure.message, admittedCalls),
        errorKind: res.failure.kind,
        toolCallsCount: admittedCalls.length,
        toolsInvoked: [...admittedCalls]
      }
      return out
    }

    const out: ExecuteBatchProgramOutcome = {
      ok: true,
      text: formatBatchSuccessText(res.success, logs),
      value: res.success,
      toolCallsCount: admittedCalls.length,
      toolsInvoked: [...admittedCalls]
    }
    return out
  })

export interface BuildExecuteBatchToolDeps {
  readonly listRegisteredTools: () => Effect.Effect<
    ReadonlyArray<Tool.Info & { readonly id: string }>
  >
  readonly dynamicRegistry: DynamicToolRegistryLike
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
  "Run a confined JavaScript batch program to compose high-fanout structured MCP or read-only tool calls in memory without sequential LLM round-trips.",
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

      const specs: Array<BatchProgramToolSpec> = []

      for (const reg of allTools) {
        const explicitNs = reg.options?.namespace?.trim() ?? ""
        if (explicitNs.length > 0) continue
        if (BATCH_DISALLOWED_TOOL_NAMES.has(reg.name)) continue
        specs.push({
          name: reg.name,
          description: reg.description ?? "",
          inputSchema: extractToolInputJsonSchema(reg.input),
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
                Effect.mapError((err) => err.message)
              )
        })
      }

      for (const nsInfo of deps.dynamicRegistry.listNamespaces()) {
        for (const entry of nsInfo.tools) {
          if (BATCH_DISALLOWED_TOOL_NAMES.has(entry.toolName)) continue
          specs.push({
            name: entry.toolName,
            namespace: entry.namespace,
            description: entry.description,
            inputSchema: (entry.inputSchema ?? {
              type: "object",
              properties: {},
              additionalProperties: true
            }) as Record<string, unknown>,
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
                  Effect.mapError((err) => err.message)
                )
          })
        }
      }

      deps.diagnostics.programmaticBatchCalls += 1

      const outcome = yield* executeBatchProgram({
        code: validated.code,
        timeoutMs,
        maxToolCalls: EXECUTE_BATCH_MAX_TOOL_CALLS,
        tools: specs
      })

      if (!outcome.ok) {
        return yield* new Tool.Error({ message: outcome.text })
      }

      return {
        content: [{ type: "text" as const, text: outcome.text }],
        metadata: {
          batchToolCalls: outcome.toolCallsCount,
          toolsInvoked: outcome.toolsInvoked
        }
      }
    })
})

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
