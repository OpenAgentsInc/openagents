/**
 * Layer 8 — NDJSON / `stream-json` protocol schemas, wire hygiene (`ndjsonSafeStringify`,
 * `installStdoutGuard`), versioned `HeadlessNdjsonEvent` / `HeadlessJsonResultSchema`
 * definitions, extended event emitter, and bidirectional input/control frame parsing.
 */
import util from "node:util"
import * as Schema from "effect/Schema"
import type { ToolApprovalDecision } from "../chat/permissions.ts"
import {
  ChatTurnEvent,
  SubagentProgressPayload,
  SubagentProgressPhase
} from "../chat/provider.ts"
import type { RewindMode } from "../chat/turnSnapshots.ts"
import { WORKFLOW_TOOL_NAME } from "../tools/workflowTool.ts"
import { parseWorkflowPhaseProgressDetail } from "../workflows/runner.ts"
import { PSIONIC_HEADLESS_SCHEMA_VERSION } from "@openagentsinc/shared/psionic-code-wire.ts"

export const HEADLESS_SCHEMA_VERSION = PSIONIC_HEADLESS_SCHEMA_VERSION

export const HeadlessOutputFormatSchema = Schema.Literals(["text", "json", "stream-json"])
export type HeadlessOutputFormat = typeof HeadlessOutputFormatSchema.Type

export const HeadlessInputFormatSchema = Schema.Literals(["text", "stream-json"])
export type HeadlessInputFormat = typeof HeadlessInputFormatSchema.Type

export const HeadlessControlSubtypeSchema = Schema.Literals([
  "interrupt",
  "can_use_tool",
  "set_model",
  "set_permission_mode",
  "mcp_status",
  "rewind_files"
])
export type HeadlessControlSubtype = typeof HeadlessControlSubtypeSchema.Type

export const HeadlessUsageSchema = Schema.Struct({
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  totalTokens: Schema.Number
})
export type HeadlessUsage = typeof HeadlessUsageSchema.Type

export const HeadlessBudgetAbortPhaseSchema = Schema.Literals([
  "preflight",
  "stream",
  "post_turn"
])
export type HeadlessBudgetAbortPhase = typeof HeadlessBudgetAbortPhaseSchema.Type

export const HeadlessBudgetStateSchema = Schema.Struct({
  maxUsd: Schema.Number,
  spentUsd: Schema.Number,
  estimatedUsd: Schema.optionalKey(Schema.Number),
  exceeded: Schema.Boolean,
  abortedAt: Schema.optionalKey(HeadlessBudgetAbortPhaseSchema)
})
export type HeadlessBudgetState = typeof HeadlessBudgetStateSchema.Type

export const HeadlessWorktreeInfoSchema = Schema.Struct({
  path: Schema.String,
  branch: Schema.String,
  repoRoot: Schema.String,
  cleanedUp: Schema.Boolean,
  changed: Schema.optionalKey(Schema.Boolean),
  mergeCommand: Schema.String,
  cleanupCommand: Schema.String
})
export type HeadlessWorktreeInfo = typeof HeadlessWorktreeInfoSchema.Type

export const HeadlessGoalBudgetStateSchema = Schema.Struct({
  maxTokens: Schema.Number,
  usedTokens: Schema.Number,
  exceeded: Schema.Boolean
})
export type HeadlessGoalBudgetState = typeof HeadlessGoalBudgetStateSchema.Type

export const HeadlessGoalPartialProgressSchema = Schema.Struct({
  goalId: Schema.String,
  goalStatus: Schema.String,
  objective: Schema.String,
  roundsCompleted: Schema.Number,
  modifiedFiles: Schema.Array(Schema.String),
  passingChecks: Schema.Array(Schema.String),
  tokensUsed: Schema.Number,
  tokenBudget: Schema.optionalKey(Schema.Number),
  verificationGaps: Schema.optionalKey(Schema.Unknown)
})
export type HeadlessGoalPartialProgress = typeof HeadlessGoalPartialProgressSchema.Type

export const HeadlessJsonResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal(HEADLESS_SCHEMA_VERSION),
  ok: Schema.Boolean,
  exitCode: Schema.Number,
  sessionId: Schema.String,
  provider: Schema.String,
  model: Schema.String,
  text: Schema.String,
  structuredOutput: Schema.optionalKey(Schema.Unknown),
  turns: Schema.Number,
  usage: HeadlessUsageSchema,
  estimatedCostUsd: Schema.Number,
  budget: Schema.optionalKey(HeadlessBudgetStateSchema),
  worktree: Schema.optionalKey(HeadlessWorktreeInfoSchema),
  goalBudget: Schema.optionalKey(HeadlessGoalBudgetStateSchema),
  partialProgress: Schema.optionalKey(HeadlessGoalPartialProgressSchema),
  profile: Schema.optionalKey(Schema.String),
  analysis: Schema.optionalKey(Schema.Unknown),
  stopReason: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String)
})
export type HeadlessJsonResult = typeof HeadlessJsonResultSchema.Type

const SchemaVersionField = Schema.Literal(HEADLESS_SCHEMA_VERSION)

export const HeadlessNdjsonEvent = Schema.Union([
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("session"),
    sessionId: Schema.String,
    provider: Schema.String,
    model: Schema.String,
    subagentModel: Schema.String,
    subagentEffort: Schema.String,
    persistentMode: Schema.Boolean,
    goal: Schema.Unknown,
    rsi: Schema.Unknown,
    baseUrl: Schema.String,
    reasoningEffort: Schema.String,
    policyManifestDigest: Schema.String,
    workspaceTrusted: Schema.Boolean,
    inputFormat: Schema.optionalKey(HeadlessInputFormatSchema),
    includePartialMessages: Schema.optionalKey(Schema.Boolean),
    includeHookEvents: Schema.optionalKey(Schema.Boolean),
    mcpServers: Schema.optionalKey(Schema.Array(Schema.String)),
    mcpToolCount: Schema.optionalKey(Schema.Number),
    worktree: Schema.optionalKey(HeadlessWorktreeInfoSchema)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("mcp_connect"),
    server: Schema.String,
    ok: Schema.Boolean,
    message: Schema.String
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("delta"),
    _tag: Schema.Literal("Delta"),
    text: Schema.String
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("reasoning_delta"),
    _tag: Schema.Literal("ReasoningDelta"),
    text: Schema.String
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("tool_call_draft"),
    _tag: Schema.Literal("ToolCallDraft"),
    index: Schema.Number,
    name: Schema.String,
    argChars: Schema.Number,
    deltaChars: Schema.Number
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("tool_call_ready"),
    _tag: Schema.Literal("ToolCallReady"),
    index: Schema.Number,
    call: Schema.Unknown
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("tool_call_start"),
    _tag: Schema.Literal("ToolCallStart"),
    id: Schema.String,
    turnId: Schema.optionalKey(Schema.String),
    name: Schema.String,
    summary: Schema.String,
    rawArgs: Schema.optionalKey(Schema.String)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("tool_call_progress"),
    _tag: Schema.Literal("ToolCallProgress"),
    id: Schema.String,
    turnId: Schema.optionalKey(Schema.String),
    name: Schema.String,
    detail: Schema.String,
    elapsedMs: Schema.optionalKey(Schema.Number),
    subagent: Schema.optionalKey(SubagentProgressPayload)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("subagent_progress"),
    id: Schema.String,
    turnId: Schema.optionalKey(Schema.String),
    subagentId: Schema.String,
    subagentType: Schema.String,
    model: Schema.String,
    round: Schema.Int,
    phase: SubagentProgressPhase,
    detail: Schema.String,
    toolCount: Schema.Int,
    toolName: Schema.optionalKey(Schema.String),
    toolCallId: Schema.optionalKey(Schema.String),
    toolSummary: Schema.optionalKey(Schema.String),
    ok: Schema.optionalKey(Schema.Boolean),
    durationMs: Schema.optionalKey(Schema.Number),
    preview: Schema.optionalKey(Schema.String),
    elapsedMs: Schema.optionalKey(Schema.Number)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("workflow_phase"),
    id: Schema.String,
    turnId: Schema.optionalKey(Schema.String),
    runId: Schema.String,
    phase: Schema.String,
    status: Schema.Literals(["started", "completed", "failed", "budget_exhausted"]),
    durationMs: Schema.optionalKey(Schema.Number),
    detail: Schema.String
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("tool_call_result"),
    _tag: Schema.Literal("ToolCallResult"),
    id: Schema.String,
    turnId: Schema.optionalKey(Schema.String),
    name: Schema.String,
    summary: Schema.String,
    preview: Schema.String,
    ok: Schema.Boolean,
    durationMs: Schema.Number,
    mutated: Schema.optionalKey(Schema.Boolean)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("system_one_notice"),
    _tag: Schema.Literal("SystemOneNotice"),
    component: Schema.String,
    summary: Schema.String,
    latencyMs: Schema.Number,
    fallback: Schema.Boolean
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("done"),
    _tag: Schema.Literal("Done"),
    turnId: Schema.optionalKey(Schema.String),
    text: Schema.String,
    reasoning: Schema.String,
    usage: Schema.optionalKey(Schema.Unknown),
    metrics: Schema.optionalKey(Schema.Unknown),
    toolCalls: Schema.optionalKey(Schema.Unknown),
    thoughtSignature: Schema.optionalKey(Schema.String),
    thoughtSignatureModelId: Schema.optionalKey(Schema.String),
    finishReason: Schema.optionalKey(Schema.String),
    truncated: Schema.optionalKey(Schema.Boolean)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("goal_continuation"),
    turn: Schema.Number,
    goal: Schema.Unknown
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("goal_budget_limited"),
    goal: Schema.Unknown
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("goal_verification_rejected"),
    goalId: Schema.String,
    preview: Schema.String,
    reason: Schema.String,
    gaps: Schema.Unknown
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("goal_finished"),
    reason: Schema.String,
    goal: Schema.Unknown
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("rsi_continuation"),
    shift: Schema.Number,
    continuationTurn: Schema.Number,
    loop: Schema.Unknown
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("rsi_budget_limited"),
    loop: Schema.Unknown
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("rsi_finished"),
    reason: Schema.String,
    loop: Schema.Unknown,
    scorecard: Schema.String
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("persistent_followup")
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("verification_repair"),
    failedCount: Schema.Number,
    verdict: Schema.String,
    reasons: Schema.optionalKey(Schema.Array(Schema.String))
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("schema_repair"),
    attempt: Schema.Number,
    maxAttempts: Schema.Number,
    errors: Schema.Array(Schema.String)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("budget_exceeded"),
    reason: Schema.Literals(["max_turns", "max_budget_usd"]),
    turns: Schema.Number,
    maxTurns: Schema.optionalKey(Schema.Number),
    estimatedCostUsd: Schema.Number,
    maxBudgetUsd: Schema.optionalKey(Schema.Number),
    abortedAt: Schema.optionalKey(HeadlessBudgetAbortPhaseSchema),
    budget: Schema.optionalKey(HeadlessBudgetStateSchema)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("hook_started"),
    hookId: Schema.String,
    hookName: Schema.String,
    hookEvent: Schema.String,
    backend: Schema.optionalKey(Schema.String),
    matcher: Schema.optionalKey(Schema.String)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("hook_progress"),
    hookId: Schema.String,
    hookName: Schema.String,
    hookEvent: Schema.String,
    stdout: Schema.optionalKey(Schema.String),
    stderr: Schema.optionalKey(Schema.String),
    output: Schema.optionalKey(Schema.String)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("hook_response"),
    hookId: Schema.String,
    hookName: Schema.String,
    hookEvent: Schema.String,
    backend: Schema.optionalKey(Schema.String),
    ok: Schema.Boolean,
    outcome: Schema.Literals(["success", "error", "cancelled"]),
    durationMs: Schema.Number,
    exitCode: Schema.optionalKey(Schema.Number),
    decision: Schema.optionalKey(Schema.String),
    reason: Schema.optionalKey(Schema.String),
    error: Schema.optionalKey(Schema.String)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("compact_boundary"),
    trigger: Schema.Literals(["manual", "auto"]),
    preTokens: Schema.Number,
    postTokens: Schema.optionalKey(Schema.Number),
    beforeMessages: Schema.optionalKey(Schema.Number),
    afterMessages: Schema.optionalKey(Schema.Number),
    summary: Schema.optionalKey(Schema.String)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("task_started"),
    taskId: Schema.String,
    kind: Schema.String,
    label: Schema.String,
    outputFile: Schema.optionalKey(Schema.String),
    startedAt: Schema.Number
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("task_progress"),
    taskId: Schema.String,
    kind: Schema.String,
    label: Schema.String,
    status: Schema.String,
    outputOffset: Schema.optionalKey(Schema.Number),
    detail: Schema.optionalKey(Schema.String)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("task_notification"),
    taskId: Schema.String,
    kind: Schema.String,
    status: Schema.Literals(["completed", "failed", "stopped"]),
    label: Schema.String,
    outputFile: Schema.optionalKey(Schema.String),
    exitCode: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    error: Schema.optionalKey(Schema.String),
    tailPreview: Schema.optionalKey(Schema.String),
    durationMs: Schema.optionalKey(Schema.Number)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("api_retry"),
    attempt: Schema.Number,
    maxRetries: Schema.Number,
    delayMs: Schema.Number,
    status: Schema.optionalKey(Schema.Number),
    reason: Schema.String,
    provider: Schema.optionalKey(Schema.String),
    model: Schema.optionalKey(Schema.String)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("rate_limit"),
    status: Schema.Literals(["allowed", "allowed_warning", "rejected"]),
    retryAfterMs: Schema.optionalKey(Schema.Number),
    resetsAt: Schema.optionalKey(Schema.Number),
    message: Schema.optionalKey(Schema.String),
    provider: Schema.optionalKey(Schema.String),
    model: Schema.optionalKey(Schema.String)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("control_request"),
    request_id: Schema.String,
    request: Schema.Unknown
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("control_response"),
    request_id: Schema.String,
    response: Schema.Union([
      Schema.Struct({
        subtype: Schema.Literal("success"),
        request_id: Schema.String,
        response: Schema.optionalKey(Schema.Unknown)
      }),
      Schema.Struct({
        subtype: Schema.Literal("error"),
        request_id: Schema.String,
        error: Schema.String
      })
    ])
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("slash_command"),
    command: Schema.String,
    args: Schema.String,
    kind: Schema.String,
    handled: Schema.Boolean,
    text: Schema.optionalKey(Schema.String)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("policy_trace"),
    policyManifestDigest: Schema.String,
    componentSpans: Schema.Unknown
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("aborted"),
    signal: Schema.String,
    exitCode: Schema.Number,
    partialProgress: Schema.optionalKey(HeadlessGoalPartialProgressSchema)
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("error"),
    message: Schema.String,
    exitCode: Schema.Number
  }),
  Schema.Struct({
    schemaVersion: SchemaVersionField,
    type: Schema.Literal("result"),
    ok: Schema.Boolean,
    exitCode: Schema.Number,
    sessionId: Schema.String,
    text: Schema.String,
    structuredOutput: Schema.optionalKey(Schema.Unknown),
    turns: Schema.Number,
    usage: HeadlessUsageSchema,
    estimatedCostUsd: Schema.Number,
    budget: Schema.optionalKey(HeadlessBudgetStateSchema),
    worktree: Schema.optionalKey(HeadlessWorktreeInfoSchema),
    goalBudget: Schema.optionalKey(HeadlessGoalBudgetStateSchema),
    partialProgress: Schema.optionalKey(HeadlessGoalPartialProgressSchema),
    stopReason: Schema.optionalKey(Schema.String),
    error: Schema.optionalKey(Schema.String)
  })
])
export type HeadlessNdjsonEvent = typeof HeadlessNdjsonEvent.Type

// --- Wire Hygiene: NDJSON Safe Stringify & Stdout Guard ---

/**
 * Serializes a value as strict single-line NDJSON, escaping Unicode Line Separator (`U+2028`)
 * and Paragraph Separator (`U+2029`) so every emitted line is valid JSON and JS line-safe.
 */
export function ndjsonSafeStringify(value: unknown): string {
  const raw = JSON.stringify(value)
  if (raw === undefined) return "null"
  return raw.replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")
}

export interface StdoutGuardOptions {
  readonly stdout?: Pick<NodeJS.WriteStream, "write"> | undefined
  readonly stderr?: Pick<NodeJS.WriteStream, "write"> | undefined
  readonly writeProtocol?: ((chunk: string) => void) | undefined
  readonly onDiverted?: ((chunk: string) => void) | undefined
  readonly guardConsole?: boolean | undefined
}

export interface StdoutGuardHandle {
  readonly writeProtocol: (chunk: string) => void
  readonly restore: () => void
}

/**
 * Redirects stray `console.log`/`info`/`debug`/`dir` and non-protocol `process.stdout.write`
 * calls to `stderr` while permitting ONLY `handle.writeProtocol()` to reach real `stdout`.
 * Always call `handle.restore()` in a `finally` block.
 */
export function installStdoutGuard(options: StdoutGuardOptions = {}): StdoutGuardHandle {
  const targetStdout = options.stdout ?? process.stdout
  const targetStderr = options.stderr ?? process.stderr
  const guardConsole = options.guardConsole !== false

  const origStdoutWrite = targetStdout.write.bind(targetStdout)
  const origStdoutWriteProp = targetStdout.write
  const origStderrWrite = targetStderr.write.bind(targetStderr)

  const origConsoleLog = console.log
  const origConsoleInfo = console.info
  const origConsoleDebug = console.debug
  const origConsoleDir = console.dir

  let restored = false
  let inProtocolWrite = false

  const divert = (chunk: string): void => {
    if (options.onDiverted) {
      options.onDiverted(chunk)
      return
    }
    origStderrWrite(chunk)
  }

  const guardedWrite = ((
    chunk: string | Uint8Array,
    encodingOrCallback?: BufferEncoding | ((err?: Error | null) => void),
    callback?: (err?: Error | null) => void
  ): boolean => {
    if (inProtocolWrite || restored) {
      return origStdoutWrite(chunk, encodingOrCallback as BufferEncoding, callback)
    }
    const text =
      typeof chunk === "string"
        ? chunk
        : Buffer.from(chunk).toString(
            typeof encodingOrCallback === "string" ? encodingOrCallback : "utf8"
          )
    divert(text)
    const cb = typeof encodingOrCallback === "function" ? encodingOrCallback : callback
    if (cb) cb(null)
    return true
  }) as typeof process.stdout.write

  targetStdout.write = guardedWrite

  if (guardConsole) {
    const redirectConsole = (...args: ReadonlyArray<unknown>): void => {
      divert(`${util.format(...args)}\n`)
    }
    console.log = redirectConsole
    console.info = redirectConsole
    console.debug = redirectConsole
    console.dir = (item: unknown, dirOpts?: util.InspectOptions): void => {
      divert(`${util.inspect(item, dirOpts)}\n`)
    }
  }

  const writeProtocol = (chunk: string): void => {
    if (options.writeProtocol) {
      options.writeProtocol(chunk)
      return
    }
    inProtocolWrite = true
    try {
      origStdoutWrite(chunk)
    } finally {
      inProtocolWrite = false
    }
  }

  const restore = (): void => {
    if (restored) return
    restored = true
    targetStdout.write = origStdoutWriteProp
    if (guardConsole) {
      console.log = origConsoleLog
      console.info = origConsoleInfo
      console.debug = origConsoleDebug
      console.dir = origConsoleDir
    }
  }

  return { writeProtocol, restore }
}

// --- Turn Event -> Versioned NDJSON Mapping & Event Emitter ---

export function isPartialChatTurnEvent(event: ChatTurnEvent): boolean {
  return (
    event._tag === "Delta" ||
    event._tag === "ReasoningDelta" ||
    event._tag === "ToolCallDraft" ||
    (event._tag === "SystemOneNotice" &&
      (event.component === "round_discard" ||
        event.component === "round_advance" ||
        event.component === "engine_status"))
  )
}

function chatTurnEventToNdjson(event: ChatTurnEvent): HeadlessNdjsonEvent {
  switch (event._tag) {
    case "Delta":
      return { schemaVersion: HEADLESS_SCHEMA_VERSION, type: "delta", _tag: "Delta", text: event.text }
    case "ReasoningDelta":
      return {
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "reasoning_delta",
        _tag: "ReasoningDelta",
        text: event.text
      }
    case "ToolCallDraft":
      return {
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "tool_call_draft",
        _tag: "ToolCallDraft",
        index: event.index,
        name: event.name,
        argChars: event.argChars,
        deltaChars: event.deltaChars
      }
    case "ToolCallReady":
      return {
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "tool_call_ready",
        _tag: "ToolCallReady",
        index: event.index,
        call: event.call
      }
    case "ToolCallStart":
      return {
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "tool_call_start",
        _tag: "ToolCallStart",
        id: String(event.id),
        ...(event.turnId !== undefined ? { turnId: String(event.turnId) } : {}),
        name: event.name,
        summary: event.summary,
        ...(event.rawArgs !== undefined ? { rawArgs: event.rawArgs } : {})
      }
    case "ToolCallProgress":
      return {
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "tool_call_progress",
        _tag: "ToolCallProgress",
        id: String(event.id),
        ...(event.turnId !== undefined ? { turnId: String(event.turnId) } : {}),
        name: event.name,
        detail: event.detail,
        ...(event.elapsedMs !== undefined ? { elapsedMs: event.elapsedMs } : {}),
        ...(event.subagent !== undefined ? { subagent: event.subagent } : {})
      }
    case "ToolCallResult":
      return {
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "tool_call_result",
        _tag: "ToolCallResult",
        id: String(event.id),
        ...(event.turnId !== undefined ? { turnId: String(event.turnId) } : {}),
        name: event.name,
        summary: event.summary,
        preview: event.preview,
        ok: event.ok,
        durationMs: event.durationMs,
        ...(event.mutated !== undefined ? { mutated: event.mutated } : {})
      }
    case "SystemOneNotice":
      return {
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "system_one_notice",
        _tag: "SystemOneNotice",
        component: event.component,
        summary: event.summary,
        latencyMs: event.latencyMs,
        fallback: event.fallback
      }
    case "Done":
      return {
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "done",
        _tag: "Done",
        ...(event.turnId !== undefined ? { turnId: String(event.turnId) } : {}),
        text: event.text,
        reasoning: event.reasoning,
        ...(event.usage !== undefined ? { usage: event.usage } : {}),
        ...(event.metrics !== undefined ? { metrics: event.metrics } : {}),
        ...(event.toolCalls !== undefined ? { toolCalls: event.toolCalls } : {}),
        ...(event.thoughtSignature !== undefined ? { thoughtSignature: event.thoughtSignature } : {}),
        ...(event.thoughtSignatureModelId !== undefined
          ? { thoughtSignatureModelId: event.thoughtSignatureModelId }
          : {}),
        ...(event.finishReason !== undefined ? { finishReason: event.finishReason } : {}),
        ...(event.truncated !== undefined ? { truncated: event.truncated } : {})
      }
  }
}

function emitChatTurnEventNdjson(
  event: ChatTurnEvent,
  emit: (payload: HeadlessNdjsonEvent) => void,
  options: { readonly includePartialMessages?: boolean | undefined } = {}
): void {
  if (options.includePartialMessages === false && isPartialChatTurnEvent(event)) {
    return
  }
  emit(chatTurnEventToNdjson(event))
  if (ChatTurnEvent.guards.ToolCallProgress(event) && event.subagent !== undefined) {
    const sub = event.subagent
    emit({
      schemaVersion: HEADLESS_SCHEMA_VERSION,
      type: "subagent_progress",
      id: String(event.id),
      ...(event.turnId !== undefined ? { turnId: String(event.turnId) } : {}),
      subagentId: sub.subagentId,
      subagentType: sub.subagentType,
      model: sub.model,
      round: sub.round,
      phase: sub.phase,
      detail: sub.detail,
      toolCount: sub.toolCount,
      ...(sub.toolName !== undefined ? { toolName: sub.toolName } : {}),
      ...(sub.toolCallId !== undefined ? { toolCallId: sub.toolCallId } : {}),
      ...(sub.toolSummary !== undefined ? { toolSummary: sub.toolSummary } : {}),
      ...(sub.ok !== undefined ? { ok: sub.ok } : {}),
      ...(sub.durationMs !== undefined ? { durationMs: sub.durationMs } : {}),
      ...(sub.preview !== undefined ? { preview: sub.preview } : {}),
      ...(sub.elapsedMs !== undefined ? { elapsedMs: sub.elapsedMs } : {})
    })
  }
  if (ChatTurnEvent.guards.ToolCallProgress(event) && event.name === WORKFLOW_TOOL_NAME) {
    const parsedPhase = parseWorkflowPhaseProgressDetail(event.detail)
    if (parsedPhase) {
      emit({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "workflow_phase",
        id: String(event.id),
        ...(event.turnId !== undefined ? { turnId: String(event.turnId) } : {}),
        runId: parsedPhase.runId,
        phase: parsedPhase.phase,
        status: parsedPhase.status,
        ...(parsedPhase.durationMs !== undefined ? { durationMs: parsedPhase.durationMs } : {}),
        detail: event.detail
      })
    }
  }
}

export interface HeadlessEventEmitterOptions {
  readonly emit: (event: HeadlessNdjsonEvent) => void
  readonly includePartialMessages?: boolean | undefined
  readonly includeHookEvents?: boolean | undefined
}

export interface HeadlessEventEmitter {
  readonly includePartialMessages: boolean
  readonly includeHookEvents: boolean
  readonly emitTurnEvent: (event: ChatTurnEvent) => void
  readonly emitHookStarted: (input: {
    readonly hookId: string
    readonly hookName: string
    readonly hookEvent: string
    readonly backend?: string | undefined
    readonly matcher?: string | undefined
  }) => void
  readonly emitHookProgress: (input: {
    readonly hookId: string
    readonly hookName: string
    readonly hookEvent: string
    readonly stdout?: string | undefined
    readonly stderr?: string | undefined
    readonly output?: string | undefined
  }) => void
  readonly emitHookResponse: (input: {
    readonly hookId: string
    readonly hookName: string
    readonly hookEvent: string
    readonly backend?: string | undefined
    readonly ok: boolean
    readonly outcome?: "success" | "error" | "cancelled" | undefined
    readonly durationMs: number
    readonly exitCode?: number | undefined
    readonly decision?: string | undefined
    readonly reason?: string | undefined
    readonly error?: string | undefined
  }) => void
  readonly emitCompactBoundary: (input: {
    readonly trigger: "manual" | "auto"
    readonly preTokens: number
    readonly postTokens?: number | undefined
    readonly beforeMessages?: number | undefined
    readonly afterMessages?: number | undefined
    readonly summary?: string | undefined
  }) => void
  readonly emitTaskStarted: (input: {
    readonly taskId: string
    readonly kind: string
    readonly label: string
    readonly outputFile?: string | undefined
    readonly startedAt: number
  }) => void
  readonly emitTaskProgress: (input: {
    readonly taskId: string
    readonly kind: string
    readonly label: string
    readonly status: string
    readonly outputOffset?: number | undefined
    readonly detail?: string | undefined
  }) => void
  readonly emitTaskNotification: (input: {
    readonly taskId: string
    readonly kind: string
    readonly status: "completed" | "failed" | "stopped"
    readonly label: string
    readonly outputFile?: string | undefined
    readonly exitCode?: number | null | undefined
    readonly error?: string | undefined
    readonly tailPreview?: string | undefined
    readonly durationMs?: number | undefined
  }) => void
  readonly emitApiRetry: (input: {
    readonly attempt: number
    readonly maxRetries: number
    readonly delayMs: number
    readonly status?: number | undefined
    readonly reason: string
    readonly provider?: string | undefined
    readonly model?: string | undefined
  }) => void
  readonly emitRateLimit: (input: {
    readonly status: "allowed" | "allowed_warning" | "rejected"
    readonly retryAfterMs?: number | undefined
    readonly resetsAt?: number | undefined
    readonly message?: string | undefined
    readonly provider?: string | undefined
    readonly model?: string | undefined
  }) => void
  readonly emitControlRequest: (requestId: string, request: unknown) => void
  readonly emitControlResponse: (
    requestId: string,
    response:
      | { readonly subtype: "success"; readonly request_id: string; readonly response?: unknown }
      | { readonly subtype: "error"; readonly request_id: string; readonly error: string }
  ) => void
  readonly emitSlashCommand: (input: {
    readonly command: string
    readonly args: string
    readonly kind: string
    readonly handled: boolean
    readonly text?: string | undefined
  }) => void
}

export function createHeadlessEventEmitter(
  options: HeadlessEventEmitterOptions
): HeadlessEventEmitter {
  const includePartialMessages = options.includePartialMessages !== false
  const includeHookEvents = options.includeHookEvents === true
  const emit = options.emit

  return {
    includePartialMessages,
    includeHookEvents,
    emitTurnEvent: (event) => {
      emitChatTurnEventNdjson(event, emit, { includePartialMessages })
    },
    emitHookStarted: (input) => {
      if (!includeHookEvents) return
      emit({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "hook_started",
        hookId: input.hookId,
        hookName: input.hookName,
        hookEvent: input.hookEvent,
        ...(input.backend !== undefined ? { backend: input.backend } : {}),
        ...(input.matcher !== undefined ? { matcher: input.matcher } : {})
      })
    },
    emitHookProgress: (input) => {
      if (!includeHookEvents) return
      emit({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "hook_progress",
        hookId: input.hookId,
        hookName: input.hookName,
        hookEvent: input.hookEvent,
        ...(input.stdout !== undefined ? { stdout: input.stdout } : {}),
        ...(input.stderr !== undefined ? { stderr: input.stderr } : {}),
        ...(input.output !== undefined ? { output: input.output } : {})
      })
    },
    emitHookResponse: (input) => {
      if (!includeHookEvents) return
      emit({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "hook_response",
        hookId: input.hookId,
        hookName: input.hookName,
        hookEvent: input.hookEvent,
        ...(input.backend !== undefined ? { backend: input.backend } : {}),
        ok: input.ok,
        outcome: input.outcome ?? (input.ok ? "success" : "error"),
        durationMs: input.durationMs,
        ...(input.exitCode !== undefined ? { exitCode: input.exitCode } : {}),
        ...(input.decision !== undefined ? { decision: input.decision } : {}),
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
        ...(input.error !== undefined ? { error: input.error } : {})
      })
    },
    emitCompactBoundary: (input) => {
      emit({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "compact_boundary",
        trigger: input.trigger,
        preTokens: input.preTokens,
        ...(input.postTokens !== undefined ? { postTokens: input.postTokens } : {}),
        ...(input.beforeMessages !== undefined ? { beforeMessages: input.beforeMessages } : {}),
        ...(input.afterMessages !== undefined ? { afterMessages: input.afterMessages } : {}),
        ...(input.summary !== undefined ? { summary: input.summary } : {})
      })
    },
    emitTaskStarted: (input) => {
      emit({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "task_started",
        taskId: input.taskId,
        kind: input.kind,
        label: input.label,
        ...(input.outputFile !== undefined ? { outputFile: input.outputFile } : {}),
        startedAt: input.startedAt
      })
    },
    emitTaskProgress: (input) => {
      emit({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "task_progress",
        taskId: input.taskId,
        kind: input.kind,
        label: input.label,
        status: input.status,
        ...(input.outputOffset !== undefined ? { outputOffset: input.outputOffset } : {}),
        ...(input.detail !== undefined ? { detail: input.detail } : {})
      })
    },
    emitTaskNotification: (input) => {
      emit({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "task_notification",
        taskId: input.taskId,
        kind: input.kind,
        status: input.status,
        label: input.label,
        ...(input.outputFile !== undefined ? { outputFile: input.outputFile } : {}),
        ...(input.exitCode !== undefined ? { exitCode: input.exitCode } : {}),
        ...(input.error !== undefined ? { error: input.error } : {}),
        ...(input.tailPreview !== undefined ? { tailPreview: input.tailPreview } : {}),
        ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {})
      })
    },
    emitApiRetry: (input) => {
      emit({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "api_retry",
        attempt: input.attempt,
        maxRetries: input.maxRetries,
        delayMs: input.delayMs,
        ...(input.status !== undefined ? { status: input.status } : {}),
        reason: input.reason,
        ...(input.provider !== undefined ? { provider: input.provider } : {}),
        ...(input.model !== undefined ? { model: input.model } : {})
      })
    },
    emitRateLimit: (input) => {
      emit({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "rate_limit",
        status: input.status,
        ...(input.retryAfterMs !== undefined ? { retryAfterMs: input.retryAfterMs } : {}),
        ...(input.resetsAt !== undefined ? { resetsAt: input.resetsAt } : {}),
        ...(input.message !== undefined ? { message: input.message } : {}),
        ...(input.provider !== undefined ? { provider: input.provider } : {}),
        ...(input.model !== undefined ? { model: input.model } : {})
      })
    },
    emitControlRequest: (requestId, request) => {
      emit({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "control_request",
        request_id: requestId,
        request
      })
    },
    emitControlResponse: (requestId, response) => {
      emit({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "control_response",
        request_id: requestId,
        response
      })
    },
    emitSlashCommand: (input) => {
      emit({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "slash_command",
        command: input.command,
        args: input.args,
        kind: input.kind,
        handled: input.handled,
        ...(input.text !== undefined ? { text: input.text } : {})
      })
    }
  }
}

// --- Bidirectional `--input-format=stream-json` Frame Types & Parsing ---

export const DEFAULT_CONTROL_REQUEST_TIMEOUT_MS = 30_000

export interface HeadlessUserInputMessage {
  readonly type: "user"
  readonly prompt: string
  readonly uuid?: string | undefined
  readonly sessionId?: string | undefined
  readonly raw: Record<string, unknown>
}

export type HeadlessControlRequestBody =
  | { readonly subtype: "interrupt" }
  | {
      readonly subtype: "can_use_tool"
      readonly tool_name: string
      readonly input?: Record<string, unknown> | undefined
      readonly raw_args?: string | undefined
      readonly tool_use_id?: string | undefined
      readonly summary?: string | undefined
      readonly reason?: string | undefined
      readonly read_only?: boolean | undefined
    }
  | { readonly subtype: "set_model"; readonly model: string }
  | { readonly subtype: "set_permission_mode"; readonly mode: string }
  | { readonly subtype: "mcp_status" }
  | {
      readonly subtype: "rewind_files"
      readonly user_message_id?: string | undefined
      readonly turn?: number | undefined
      readonly steps?: number | undefined
      readonly mode?: RewindMode | undefined
      readonly dry_run?: boolean | undefined
    }

export interface HeadlessControlRequestEnvelope {
  readonly type: "control_request"
  readonly request_id: string
  readonly request: HeadlessControlRequestBody
}

export type HeadlessControlResponseBody =
  | {
      readonly subtype: "success"
      readonly request_id: string
      readonly response?: Record<string, unknown> | undefined
    }
  | {
      readonly subtype: "error"
      readonly request_id: string
      readonly error: string
    }

export interface HeadlessControlResponseEnvelope {
  readonly type: "control_response"
  readonly request_id: string
  readonly response: HeadlessControlResponseBody
}

export type HeadlessStreamInputMessage =
  | HeadlessUserInputMessage
  | HeadlessControlRequestEnvelope
  | HeadlessControlResponseEnvelope
  | { readonly type: "keep_alive" }

export type ParsedStreamInputLineResult =
  | { readonly ok: true; readonly message: HeadlessStreamInputMessage }
  | { readonly ok: false; readonly error: string; readonly requestId?: string | undefined }

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Extracts prompt text from a `{ type: "user", ... }` stream-json frame.
 * Accepts `{ message: { role: "user", content: string | ContentBlock[] } }`,
 * `{ content: string | ContentBlock[] }`, `{ prompt: string }`, or `{ text: string }`.
 */
export function extractUserMessageText(raw: Record<string, unknown>): string | undefined {
  const fromContent = (content: unknown): string | undefined => {
    if (typeof content === "string") return content
    if (Array.isArray(content)) {
      const parts: Array<string> = []
      for (const block of content) {
        if (typeof block === "string") {
          parts.push(block)
        } else if (isPlainRecord(block)) {
          if (typeof block.text === "string") parts.push(block.text)
          else if (typeof block.content === "string") parts.push(block.content)
        }
      }
      if (parts.length > 0) return parts.join("\n")
    }
    return undefined
  }

  if (isPlainRecord(raw.message)) {
    const text = fromContent(raw.message.content)
    if (text !== undefined) return text
  }
  if (typeof raw.prompt === "string") return raw.prompt
  if (typeof raw.text === "string") return raw.text
  if ("content" in raw) {
    const text = fromContent(raw.content)
    if (text !== undefined) return text
  }
  return undefined
}

const VALID_CONTROL_SUBTYPES = new Set<string>([
  "interrupt",
  "can_use_tool",
  "set_model",
  "set_permission_mode",
  "mcp_status",
  "rewind_files"
])

export function parseHeadlessStreamInputLine(line: string): ParsedStreamInputLineResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return { ok: false, error: `Invalid JSON in stream-json input: ${detail}` }
  }
  if (!isPlainRecord(parsed)) {
    return { ok: false, error: "stream-json input line must be a JSON object." }
  }
  const msgType = typeof parsed.type === "string" ? parsed.type : ""

  if (msgType === "keep_alive") {
    return { ok: true, message: { type: "keep_alive" } }
  }

  if (msgType === "user") {
    const prompt = extractUserMessageText(parsed)
    if (prompt === undefined) {
      return { ok: false, error: "stream-json 'user' message missing prompt/text/message.content." }
    }
    return {
      ok: true,
      message: {
        type: "user",
        prompt,
        ...(typeof parsed.uuid === "string" ? { uuid: parsed.uuid } : {}),
        ...(typeof parsed.session_id === "string" ? { sessionId: parsed.session_id } : {}),
        raw: parsed
      }
    }
  }

  if (msgType === "control_request") {
    const requestId =
      typeof parsed.request_id === "string" && parsed.request_id.trim().length > 0
        ? parsed.request_id.trim()
        : undefined
    if (!requestId) {
      return { ok: false, error: "control_request missing non-empty string 'request_id'." }
    }
    if (!isPlainRecord(parsed.request)) {
      return { ok: false, requestId, error: "control_request missing object 'request' payload." }
    }
    const req = parsed.request
    const subtype = typeof req.subtype === "string" ? req.subtype : ""
    if (!VALID_CONTROL_SUBTYPES.has(subtype)) {
      return { ok: false, requestId, error: `Unsupported control_request subtype '${subtype}'.` }
    }
    switch (subtype as HeadlessControlSubtype) {
      case "interrupt":
        return { ok: true, message: { type: "control_request", request_id: requestId, request: { subtype: "interrupt" } } }
      case "mcp_status":
        return { ok: true, message: { type: "control_request", request_id: requestId, request: { subtype: "mcp_status" } } }
      case "set_model": {
        const model = typeof req.model === "string" ? req.model.trim() : ""
        if (model.length === 0) {
          return { ok: false, requestId, error: "control_request 'set_model' requires a non-empty string 'model'." }
        }
        return { ok: true, message: { type: "control_request", request_id: requestId, request: { subtype: "set_model", model } } }
      }
      case "set_permission_mode": {
        const mode = typeof req.mode === "string" ? req.mode.trim() : ""
        if (mode.length === 0) {
          return { ok: false, requestId, error: "control_request 'set_permission_mode' requires a non-empty string 'mode'." }
        }
        return { ok: true, message: { type: "control_request", request_id: requestId, request: { subtype: "set_permission_mode", mode } } }
      }
      case "can_use_tool": {
        const toolName =
          typeof req.tool_name === "string"
            ? req.tool_name.trim()
            : typeof req.toolName === "string"
              ? req.toolName.trim()
              : ""
        if (toolName.length === 0) {
          return { ok: false, requestId, error: "control_request 'can_use_tool' requires a non-empty string 'tool_name'." }
        }
        return {
          ok: true,
          message: {
            type: "control_request",
            request_id: requestId,
            request: {
              subtype: "can_use_tool",
              tool_name: toolName,
              ...(isPlainRecord(req.input) ? { input: req.input } : {}),
              ...(typeof req.raw_args === "string" ? { raw_args: req.raw_args } : {}),
              ...(typeof req.tool_use_id === "string" ? { tool_use_id: req.tool_use_id } : {}),
              ...(typeof req.summary === "string" ? { summary: req.summary } : {}),
              ...(typeof req.reason === "string" ? { reason: req.reason } : {}),
              ...(typeof req.read_only === "boolean" ? { read_only: req.read_only } : {})
            }
          }
        }
      }
      case "rewind_files": {
        const rawMode = typeof req.mode === "string" ? req.mode.trim() : undefined
        const mode: RewindMode | undefined =
          rawMode === "both" || rawMode === "code-only" || rawMode === "conversation-only"
            ? rawMode
            : undefined
        return {
          ok: true,
          message: {
            type: "control_request",
            request_id: requestId,
            request: {
              subtype: "rewind_files",
              ...(typeof req.user_message_id === "string" ? { user_message_id: req.user_message_id } : {}),
              ...(typeof req.turn === "number" && Number.isFinite(req.turn) ? { turn: req.turn } : {}),
              ...(typeof req.steps === "number" && Number.isFinite(req.steps) ? { steps: req.steps } : {}),
              ...(mode !== undefined ? { mode } : {}),
              ...(typeof req.dry_run === "boolean" ? { dry_run: req.dry_run } : {})
            }
          }
        }
      }
    }
  }

  if (msgType === "control_response") {
    const inner = isPlainRecord(parsed.response) ? parsed.response : parsed
    const requestId =
      typeof inner.request_id === "string" && inner.request_id.trim().length > 0
        ? inner.request_id.trim()
        : typeof parsed.request_id === "string" && parsed.request_id.trim().length > 0
          ? parsed.request_id.trim()
          : undefined
    if (!requestId) {
      return { ok: false, error: "control_response missing non-empty string 'request_id'." }
    }
    const subtype = typeof inner.subtype === "string" ? inner.subtype : "success"
    if (subtype === "error") {
      const errMsg =
        typeof inner.error === "string" && inner.error.length > 0
          ? inner.error
          : "Control request rejected by controller."
      return {
        ok: true,
        message: {
          type: "control_response",
          request_id: requestId,
          response: { subtype: "error", request_id: requestId, error: errMsg }
        }
      }
    }
    const payload = isPlainRecord(inner.response)
      ? inner.response
      : isPlainRecord(parsed.response) && inner === parsed
        ? parsed.response
        : undefined
    return {
      ok: true,
      message: {
        type: "control_response",
        request_id: requestId,
        response: {
          subtype: "success",
          request_id: requestId,
          ...(payload !== undefined ? { response: payload } : {})
        }
      }
    }
  }

  return {
    ok: false,
    error: `Unsupported stream-json input message type '${msgType || "(missing)"}'.`
  }
}

export function parseCanUseToolControlResponse(
  response: HeadlessControlResponseBody
): ToolApprovalDecision {
  if (response.subtype === "error") return "deny"
  const payload = response.response
  if (!payload) return "deny"
  const raw =
    typeof payload.behavior === "string"
      ? payload.behavior
      : typeof payload.decision === "string"
        ? payload.decision
        : undefined
  if (raw !== undefined) {
    const lower = raw.trim().toLowerCase()
    if (lower === "allow-session" || lower === "allow_session" || lower === "allow_always") {
      return "allow-session"
    }
    if (lower === "allow" || lower === "allow_once" || lower === "approve") return "allow"
    if (lower === "deny" || lower === "reject" || lower === "reject_once" || lower === "block") {
      return "deny"
    }
  }
  if (typeof payload.allowed === "boolean") {
    return payload.allowed ? "allow" : "deny"
  }
  return "deny"
}
