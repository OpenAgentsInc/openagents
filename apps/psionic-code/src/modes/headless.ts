/**
 * Layer 8 — Headless streaming print mode (`psionic-code -p "..." [--output-format=text|json|stream-json]`)
 * with piped stdin & non-TTY auto-print support, bidirectional `--input-format=stream-json`
 * multi-turn & `control_request`/`control_response` protocol, strict NDJSON wire hygiene
 * (`ndjsonSafeStringify` + `installStdoutGuard`), versioned Effect `Schema` NDJSON events
 * (including `hook_*`, `compact_boundary`, `task_*`, `api_retry`, `rate_limit`),
 * headless `-p "/..."` slash command & skill dispatch, `--json-schema` validation & bounded
 * repair retries, general `--max-turns` / `--max-budget-usd` caps, and autonomous `/goal` & `/rsi` loops.
 *
 * Runs cleanly under both Node 24+ and Bun 1.4+ without importing `@opentui/core`.
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { StringDecoder } from "node:string_decoder"
import util from "node:util"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import type { CompactionResult } from "../chat/compaction.ts"
import type { SlashActionResult } from "../chat/commandRegistry.ts"
import type { DecisionGateSettings } from "../chat/decisionGate.ts"
import {
  parseAgentPermissionMode,
  type AgentPermissionMode,
  type ToolApprovalDecision,
  type ToolApprovalRequest
} from "../chat/permissions.ts"
import {
  DEFAULT_DECODER_HARNESS_PROFILE,
  DEFAULT_REASONING_EFFORT,
  ReasoningEffortProfile,
  readStoredPreferences,
  type DecoderHarnessProfile
} from "../chat/preferences.ts"
import {
  ChatTurnEvent,
  computeRetryDelayMs,
  isRetryableHttpStatus,
  isRetryableNetworkError,
  parseRetryAfterMs,
  resolveChatSelection,
  type ExecutionMode
} from "../chat/provider.ts"
import { buildRsiStartPrompt, formatRsiScorecard } from "../chat/rsiMode.ts"
import { ChatSession } from "../chat/session.ts"
import { writeCliDebugLog } from "../cli.ts"
import {
  createSessionTranscript,
  loadSavedSession,
  openExistingSessionTranscript,
  type SessionTranscriptWriter
} from "../chat/transcript.ts"
import type { RewindMode, RewindSelector } from "../chat/turnSnapshots.ts"
import {
  matchesHookSpec,
  type HookDefinition,
  type HookEventPayload,
  type HookExecutionResult
} from "../hooks/schema.ts"
import { McpManager } from "../mcp/client.ts"
import {
  SIGNAL_EXIT_CODES,
  ShutdownCoordinator,
  type ShutdownSignal
} from "../runtime/shutdown.ts"
import type { TaskState } from "../runtime/taskRuntime.ts"
import { resolveWorkspaceTrustGate } from "../runtime/trust.ts"
import { loadPolicyManifestFile, type PolicyManifest } from "../systemone/manifest.ts"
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
    decoderHarness: Schema.String,
    reasoningEffort: Schema.String,
    policyManifestDigest: Schema.String,
    workspaceTrusted: Schema.Boolean,
    inputFormat: Schema.optionalKey(HeadlessInputFormatSchema),
    includePartialMessages: Schema.optionalKey(Schema.Boolean),
    includeHookEvents: Schema.optionalKey(Schema.Boolean),
    mcpServers: Schema.optionalKey(Schema.Array(Schema.String)),
    mcpToolCount: Schema.optionalKey(Schema.Number)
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
    detail: Schema.String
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
    verdict: Schema.String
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
    maxBudgetUsd: Schema.optionalKey(Schema.Number)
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
    exitCode: Schema.Number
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

// --- Piped Stdin & Non-TTY Auto-Print Support ---

export const DEFAULT_STDIN_READINESS_TIMEOUT_MS = 200
export const DEFAULT_AUTO_PRINT_STDIN_PEEK_TIMEOUT_MS = 3_000
export const DEFAULT_MAX_STDIN_BYTES = 4 * 1024 * 1024

export interface ReadPipedStdinOptions {
  readonly stream?: NodeJS.ReadableStream | undefined
  readonly isTTY?: boolean | undefined
  readonly readinessTimeoutMs?: number | undefined
  readonly maxBytes?: number | undefined
  readonly slowPipeNoticeMs?: number | undefined
  readonly onSlowPipeNotice?: (() => void) | undefined
  readonly onTimeout?: (() => void) | undefined
}

/**
 * Reads piped non-TTY `stdin` cleanly with a bounded readiness peek timeout so idle/open
 * non-TTY pipes (e.g. CI runners or subprocess harnesses) never deadlock.
 * Once the first byte arrives, the readiness timer is cancelled and the full stream is read
 * until EOF (capped at `maxBytes`).
 */
export async function readPipedStdin(
  options: ReadPipedStdinOptions = {}
): Promise<string | undefined> {
  const stream = options.stream ?? process.stdin
  const isTTY =
    options.isTTY !== undefined
      ? options.isTTY
      : (stream as Partial<NodeJS.ReadStream>).isTTY === true
  if (isTTY) return undefined
  if ((stream as { readonly readableEnded?: boolean }).readableEnded === true) {
    return undefined
  }

  const readinessTimeoutMs = Math.max(
    1,
    options.readinessTimeoutMs ?? DEFAULT_STDIN_READINESS_TIMEOUT_MS
  )
  const maxBytes = Math.max(1, options.maxBytes ?? DEFAULT_MAX_STDIN_BYTES)
  const slowPipeNoticeMs =
    options.onSlowPipeNotice !== undefined &&
    options.slowPipeNoticeMs !== undefined &&
    options.slowPipeNoticeMs > 0 &&
    options.slowPipeNoticeMs < readinessTimeoutMs
      ? options.slowPipeNoticeMs
      : undefined

  return new Promise<string | undefined>((resolve) => {
    const chunks: Array<Buffer> = []
    let totalBytes = 0
    let receivedData = false
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let slowTimer: ReturnType<typeof setTimeout> | undefined

    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      if (slowTimer !== undefined) {
        clearTimeout(slowTimer)
        slowTimer = undefined
      }
      stream.removeListener("data", onData)
      stream.removeListener("end", onEnd)
      stream.removeListener("close", onEnd)
      stream.removeListener("error", onError)
    }

    const finish = (value: string | undefined): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }

    const onData = (chunk: Buffer | string): void => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk
      if (buf.byteLength === 0) return
      if (!receivedData) {
        receivedData = true
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        if (slowTimer !== undefined) {
          clearTimeout(slowTimer)
          slowTimer = undefined
        }
      }
      const remaining = maxBytes - totalBytes
      if (remaining > 0) {
        const slice = buf.byteLength > remaining ? buf.subarray(0, remaining) : buf
        chunks.push(slice)
        totalBytes += slice.byteLength
      }
      if (totalBytes >= maxBytes) {
        ;(stream as Partial<NodeJS.ReadStream>).pause?.()
        finish(Buffer.concat(chunks).toString("utf8"))
      }
    }

    const onEnd = (): void => {
      if (chunks.length === 0) {
        finish(undefined)
        return
      }
      finish(Buffer.concat(chunks).toString("utf8"))
    }

    const onError = (): void => {
      if (chunks.length === 0) {
        finish(undefined)
        return
      }
      finish(Buffer.concat(chunks).toString("utf8"))
    }

    if (slowPipeNoticeMs !== undefined) {
      slowTimer = setTimeout(() => {
        if (!receivedData && !settled) {
          options.onSlowPipeNotice?.()
        }
      }, slowPipeNoticeMs)
      slowTimer.unref?.()
    }

    timer = setTimeout(() => {
      if (!receivedData) {
        ;(stream as Partial<NodeJS.ReadStream>).pause?.()
        options.onTimeout?.()
        finish(undefined)
      }
    }, readinessTimeoutMs)
    timer.unref?.()

    stream.on("data", onData)
    stream.once("end", onEnd)
    stream.once("close", onEnd)
    stream.once("error", onError)
    ;(stream as Partial<NodeJS.ReadStream>).resume?.()
  })
}

export function combinePromptWithStdin(
  positionalPrompt: string | undefined,
  stdinText: string | undefined
): string {
  const trimmedPositional = positionalPrompt?.trim() ?? ""
  const trimmedStdin = stdinText?.trim() ?? ""
  if (trimmedPositional.length === 0 && trimmedStdin.length === 0) return ""
  if (trimmedPositional.length === 0) return trimmedStdin
  if (trimmedStdin.length === 0) return trimmedPositional
  return `${trimmedPositional}\n\n<stdin>\n${stdinText!.trimEnd()}\n</stdin>`
}

export type AutoPrintReason =
  | "explicit-print"
  | "stream-json-input"
  | "non-tty-stdout"
  | "piped-stdin"
  | "interactive-tty"

export interface AutoPrintStdinOptions {
  readonly stdin?: NodeJS.ReadableStream | undefined
  readonly stdout?: Pick<NodeJS.WriteStream, "isTTY"> | undefined
  readonly stdinIsTTY?: boolean | undefined
  readonly stdoutIsTTY?: boolean | undefined
  readonly hasPositionalPrompt?: boolean | undefined
  readonly explicitPrintFlag?: boolean | undefined
  readonly inputFormat?: HeadlessInputFormat | undefined
  /** Bounded peek timeout waiting for the first byte from piped stdin (default: `3000`ms). */
  readonly peekTimeoutMs?: number | undefined
  /** Optional delay in ms before printing a slow-pipe notice to stderr (default: `1000`ms). */
  readonly slowPipeNoticeMs?: number | undefined
  readonly maxBytes?: number | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
}

export interface AutoPrintDetectionResult {
  readonly shouldAutoPrint: boolean
  readonly reason: AutoPrintReason
  readonly stdinText?: string | undefined
  readonly timedOut: boolean
}

/**
 * Synchronous predicate determining whether CLI invocation should auto-enter non-interactive
 * print mode before peeking stdin (e.g., `-p`, `--input-format=stream-json`, or `!stdout.isTTY`).
 */
export function shouldAutoEnterPrintMode(options: {
  readonly stdinIsTTY?: boolean | undefined
  readonly stdoutIsTTY?: boolean | undefined
  readonly explicitPrintFlag?: boolean | undefined
  readonly inputFormat?: HeadlessInputFormat | undefined
}): { readonly shouldAutoPrint: boolean; readonly reason: AutoPrintReason } {
  if (options.explicitPrintFlag) {
    return { shouldAutoPrint: true, reason: "explicit-print" }
  }
  if (options.inputFormat === "stream-json") {
    return { shouldAutoPrint: true, reason: "stream-json-input" }
  }
  const stdoutIsTTY = options.stdoutIsTTY ?? process.stdout.isTTY === true
  if (!stdoutIsTTY) {
    return { shouldAutoPrint: true, reason: "non-tty-stdout" }
  }
  const stdinIsTTY = options.stdinIsTTY ?? process.stdin.isTTY === true
  if (!stdinIsTTY) {
    return { shouldAutoPrint: true, reason: "piped-stdin" }
  }
  return { shouldAutoPrint: false, reason: "interactive-tty" }
}

/**
 * Non-TTY piped stdin auto-print helper for CLI entry (`cli.ts` Wave `2A`):
 * - When `inputFormat === "stream-json"`, returns `{ shouldAutoPrint: true, reason: "stream-json-input" }`
 *   immediately WITHOUT draining stdin so `StreamJsonInputReader` retains the full NDJSON stream.
 * - When `stdin` is piped (non-TTY), peeks stdin with a `3000ms` default readiness timeout (emitting
 *   a brief stderr hint on slow pipes) and returns the buffered `stdinText` when bytes arrive.
 * - Auto-enters print mode when `-p` is explicit, `!stdout.isTTY`, or piped stdin delivered text.
 */
export async function detectNonTtyAutoPrint(
  options: AutoPrintStdinOptions = {}
): Promise<AutoPrintDetectionResult> {
  const stdinStream = options.stdin ?? process.stdin
  const stdinIsTTY =
    options.stdinIsTTY !== undefined
      ? options.stdinIsTTY
      : (stdinStream as Partial<NodeJS.ReadStream>).isTTY === true
  const stdoutIsTTY =
    options.stdoutIsTTY !== undefined
      ? options.stdoutIsTTY
      : (options.stdout ?? process.stdout).isTTY === true

  if (options.inputFormat === "stream-json") {
    return {
      shouldAutoPrint: true,
      reason: "stream-json-input",
      timedOut: false
    }
  }

  const peekTimeoutMs = Math.max(
    1,
    options.peekTimeoutMs ?? DEFAULT_AUTO_PRINT_STDIN_PEEK_TIMEOUT_MS
  )
  const slowPipeNoticeMs =
    options.slowPipeNoticeMs !== undefined
      ? options.slowPipeNoticeMs
      : Math.min(1_000, Math.floor(peekTimeoutMs / 2))

  let timedOut = false
  let stdinText: string | undefined
  if (!stdinIsTTY) {
    stdinText = await readPipedStdin({
      stream: stdinStream,
      isTTY: false,
      readinessTimeoutMs: peekTimeoutMs,
      maxBytes: options.maxBytes,
      slowPipeNoticeMs: options.writeStderr ? slowPipeNoticeMs : undefined,
      onSlowPipeNotice: options.writeStderr
        ? () => {
            options.writeStderr?.(
              `[psionic-code] Waiting for piped stdin (timeout ${peekTimeoutMs}ms)...\n`
            )
          }
        : undefined,
      onTimeout: () => {
        timedOut = true
      }
    })
  }

  if (options.explicitPrintFlag) {
    return {
      shouldAutoPrint: true,
      reason: "explicit-print",
      ...(stdinText !== undefined ? { stdinText } : {}),
      timedOut
    }
  }
  if (!stdoutIsTTY) {
    return {
      shouldAutoPrint: true,
      reason: "non-tty-stdout",
      ...(stdinText !== undefined ? { stdinText } : {}),
      timedOut
    }
  }
  if (stdinText !== undefined && stdinText.trim().length > 0) {
    return {
      shouldAutoPrint: true,
      reason: "piped-stdin",
      stdinText,
      timedOut
    }
  }
  return {
    shouldAutoPrint: false,
    reason: "interactive-tty",
    ...(stdinText !== undefined ? { stdinText } : {}),
    timedOut
  }
}

// --- JSON Schema Loading, Extraction & Validation ---

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function loadJsonSchemaInput(
  schemaOrPath: string,
  cwd: string = process.cwd()
):
  | {
      readonly ok: true
      readonly schema: Record<string, unknown>
      readonly rawSchemaJson: string
    }
  | { readonly ok: false; readonly error: string } {
  const trimmed = schemaOrPath.trim()
  if (trimmed.length === 0) {
    return { ok: false, error: "Empty --json-schema value." }
  }

  let rawText: string
  if (trimmed.startsWith("{")) {
    rawText = trimmed
  } else {
    const resolvedPath = path.isAbsolute(trimmed) ? trimmed : path.resolve(cwd, trimmed)
    if (!fs.existsSync(resolvedPath)) {
      return {
        ok: false,
        error: `JSON Schema file not found: ${resolvedPath}`
      }
    }
    try {
      rawText = fs.readFileSync(resolvedPath, "utf8")
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return { ok: false, error: `Failed to read JSON Schema file '${resolvedPath}': ${detail}` }
    }
  }

  try {
    const parsed: unknown = JSON.parse(rawText)
    if (!isPlainRecord(parsed)) {
      return { ok: false, error: "JSON Schema must be a JSON object." }
    }
    return { ok: true, schema: parsed, rawSchemaJson: JSON.stringify(parsed) }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return { ok: false, error: `Invalid JSON Schema: ${detail}` }
  }
}

export function extractJsonFromModelOutput(
  text: string
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: string } {
  const trimmed = text.trim()
  if (trimmed.length === 0) {
    return { ok: false, error: "Model returned empty output; expected valid JSON." }
  }

  try {
    return { ok: true, value: JSON.parse(trimmed) }
  } catch {
    // Fall through to fenced / delimited extraction
  }

  const fenceMatch = /```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i.exec(trimmed)
  if (fenceMatch && fenceMatch[1]) {
    try {
      return { ok: true, value: JSON.parse(fenceMatch[1].trim()) }
    } catch {
      // Fall through
    }
  }

  const firstBrace = trimmed.indexOf("{")
  const lastBrace = trimmed.lastIndexOf("}")
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      return { ok: true, value: JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) }
    } catch {
      // Fall through
    }
  }

  const firstBracket = trimmed.indexOf("[")
  const lastBracket = trimmed.lastIndexOf("]")
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    try {
      return { ok: true, value: JSON.parse(trimmed.slice(firstBracket, lastBracket + 1)) }
    } catch {
      // Fall through
    }
  }

  return { ok: false, error: "Output is not valid JSON." }
}

function matchesSchemaType(value: unknown, expectedType: string): boolean {
  switch (expectedType) {
    case "null":
      return value === null
    case "boolean":
      return typeof value === "boolean"
    case "string":
      return typeof value === "string"
    case "number":
      return typeof value === "number" && Number.isFinite(value)
    case "integer":
      return typeof value === "number" && Number.isInteger(value)
    case "array":
      return Array.isArray(value)
    case "object":
      return isPlainRecord(value)
    default:
      return true
  }
}

function deepJsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!deepJsonEqual(a[i], b[i])) return false
    }
    return true
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const aKeys = Object.keys(a)
    const bKeys = Object.keys(b)
    if (aKeys.length !== bKeys.length) return false
    for (const k of aKeys) {
      if (!(k in b) || !deepJsonEqual(a[k], b[k])) return false
    }
    return true
  }
  return false
}

/**
 * Validates a decoded JSON value against a JSON Schema (type, enum, const, required,
 * properties, additionalProperties, items, min/max bounds, pattern, anyOf/oneOf/allOf).
 * Returns an array of human-readable validation error strings (empty array = valid).
 */
export function validateJsonAgainstSchema(
  value: unknown,
  schema: Record<string, unknown>,
  jsonPath: string = "$"
): ReadonlyArray<string> {
  const errors: Array<string> = []

  if ("const" in schema) {
    if (!deepJsonEqual(value, schema.const)) {
      errors.push(`${jsonPath}: expected constant value ${JSON.stringify(schema.const)}`)
    }
  }

  if (Array.isArray(schema.enum)) {
    const matched = schema.enum.some((candidate) => deepJsonEqual(value, candidate))
    if (!matched) {
      errors.push(
        `${jsonPath}: value ${JSON.stringify(value)} is not in enum ${JSON.stringify(schema.enum)}`
      )
    }
  }

  if (typeof schema.type === "string") {
    if (!matchesSchemaType(value, schema.type)) {
      errors.push(`${jsonPath}: expected type '${schema.type}', got ${describeJsonType(value)}`)
      return errors
    }
  } else if (Array.isArray(schema.type)) {
    const allowedTypes = schema.type.filter((t): t is string => typeof t === "string")
    if (allowedTypes.length > 0 && !allowedTypes.some((t) => matchesSchemaType(value, t))) {
      errors.push(
        `${jsonPath}: expected type in [${allowedTypes.join(", ")}], got ${describeJsonType(value)}`
      )
      return errors
    }
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      errors.push(`${jsonPath}: string length ${value.length} < minLength ${schema.minLength}`)
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      errors.push(`${jsonPath}: string length ${value.length} > maxLength ${schema.maxLength}`)
    }
    if (typeof schema.pattern === "string") {
      try {
        const re = new RegExp(schema.pattern)
        if (!re.test(value)) {
          errors.push(`${jsonPath}: string does not match pattern /${schema.pattern}/`)
        }
      } catch {
        // Ignore invalid regex in user schema
      }
    }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push(`${jsonPath}: number ${value} < minimum ${schema.minimum}`)
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push(`${jsonPath}: number ${value} > maximum ${schema.maximum}`)
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push(`${jsonPath}: array length ${value.length} < minItems ${schema.minItems}`)
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      errors.push(`${jsonPath}: array length ${value.length} > maxItems ${schema.maxItems}`)
    }
    if (isPlainRecord(schema.items)) {
      for (let i = 0; i < value.length; i += 1) {
        errors.push(...validateJsonAgainstSchema(value[i], schema.items, `${jsonPath}[${i}]`))
      }
    } else if (Array.isArray(schema.items)) {
      for (let i = 0; i < schema.items.length && i < value.length; i += 1) {
        const itemSchema = schema.items[i]
        if (isPlainRecord(itemSchema)) {
          errors.push(...validateJsonAgainstSchema(value[i], itemSchema, `${jsonPath}[${i}]`))
        }
      }
    }
  }

  if (isPlainRecord(value)) {
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (typeof reqKey === "string" && !(reqKey in value)) {
          errors.push(`${jsonPath}: missing required property '${reqKey}'`)
        }
      }
    }

    const props = isPlainRecord(schema.properties) ? schema.properties : undefined
    if (props) {
      for (const [key, propSchema] of Object.entries(props)) {
        if (key in value && isPlainRecord(propSchema)) {
          errors.push(...validateJsonAgainstSchema(value[key], propSchema, `${jsonPath}.${key}`))
        }
      }
    }

    if (schema.additionalProperties === false) {
      const allowedKeys = new Set(props ? Object.keys(props) : [])
      for (const key of Object.keys(value)) {
        if (!allowedKeys.has(key)) {
          errors.push(`${jsonPath}: unexpected additional property '${key}'`)
        }
      }
    } else if (isPlainRecord(schema.additionalProperties)) {
      const knownKeys = new Set(props ? Object.keys(props) : [])
      for (const [key, val] of Object.entries(value)) {
        if (!knownKeys.has(key)) {
          errors.push(
            ...validateJsonAgainstSchema(val, schema.additionalProperties, `${jsonPath}.${key}`)
          )
        }
      }
    }
  }

  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      if (isPlainRecord(sub)) {
        errors.push(...validateJsonAgainstSchema(value, sub, jsonPath))
      }
    }
  }

  if (Array.isArray(schema.anyOf)) {
    const subSchemas = schema.anyOf.filter(isPlainRecord)
    if (subSchemas.length > 0) {
      const anyValid = subSchemas.some(
        (sub) => validateJsonAgainstSchema(value, sub, jsonPath).length === 0
      )
      if (!anyValid) {
        errors.push(`${jsonPath}: value did not match any schema in anyOf`)
      }
    }
  }

  if (Array.isArray(schema.oneOf)) {
    const subSchemas = schema.oneOf.filter(isPlainRecord)
    if (subSchemas.length > 0) {
      const validCount = subSchemas.filter(
        (sub) => validateJsonAgainstSchema(value, sub, jsonPath).length === 0
      ).length
      if (validCount !== 1) {
        errors.push(`${jsonPath}: value must match exactly one schema in oneOf (matched ${validCount})`)
      }
    }
  }

  return errors
}

function describeJsonType(value: unknown): string {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  return typeof value
}

// --- USD Cost Estimation ---

export function estimateUsageCostUsd(
  inputTokens: number,
  outputTokens: number,
  model?: string
): number {
  const lower = (model ?? "").toLowerCase()
  let inputPerMillion = 2.5
  let outputPerMillion = 10.0

  if (lower.includes("opus") || lower.includes("pro") || lower.includes("carbon")) {
    inputPerMillion = 5.0
    outputPerMillion = 25.0
  } else if (lower.includes("flash") || lower.includes("mini") || lower.includes("haiku")) {
    inputPerMillion = 0.5
    outputPerMillion = 2.0
  } else if (lower.startsWith("local/") || lower.includes("pq4a")) {
    inputPerMillion = 0.15
    outputPerMillion = 0.6
  }

  const safeIn = Math.max(0, Number.isFinite(inputTokens) ? inputTokens : 0)
  const safeOut = Math.max(0, Number.isFinite(outputTokens) ? outputTokens : 0)
  const usd = (safeIn / 1_000_000) * inputPerMillion + (safeOut / 1_000_000) * outputPerMillion
  return Math.round(usd * 1_000_000_000) / 1_000_000_000
}

// --- Turn Event -> Versioned NDJSON Mapping ---

export function isPartialChatTurnEvent(event: ChatTurnEvent): boolean {
  return (
    event._tag === "Delta" ||
    event._tag === "ReasoningDelta" ||
    event._tag === "ToolCallDraft"
  )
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

function chatTurnEventToNdjson(event: ChatTurnEvent): HeadlessNdjsonEvent {
  switch (event._tag) {
    case "Delta":
      return {
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "delta",
        _tag: "Delta",
        text: event.text
      }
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
        detail: event.detail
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

// --- Extended NDJSON Event Emitter (`hook_*`, `compact_boundary`, `task_*`, `api_retry`, `rate_limit`) ---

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

// --- Bidirectional `--input-format=stream-json` NDJSON Reader & Control Protocol ---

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
          if (typeof block.text === "string") {
            parts.push(block.text)
          } else if (typeof block.content === "string") {
            parts.push(block.content)
          }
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
      return {
        ok: false,
        error: "stream-json 'user' message missing prompt/text/message.content."
      }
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
      return {
        ok: false,
        requestId,
        error: "control_request missing object 'request' payload."
      }
    }
    const req = parsed.request
    const subtype = typeof req.subtype === "string" ? req.subtype : ""
    if (!VALID_CONTROL_SUBTYPES.has(subtype)) {
      return {
        ok: false,
        requestId,
        error: `Unsupported control_request subtype '${subtype}'.`
      }
    }
    switch (subtype as HeadlessControlSubtype) {
      case "interrupt":
        return {
          ok: true,
          message: {
            type: "control_request",
            request_id: requestId,
            request: { subtype: "interrupt" }
          }
        }
      case "mcp_status":
        return {
          ok: true,
          message: {
            type: "control_request",
            request_id: requestId,
            request: { subtype: "mcp_status" }
          }
        }
      case "set_model": {
        const model = typeof req.model === "string" ? req.model.trim() : ""
        if (model.length === 0) {
          return {
            ok: false,
            requestId,
            error: "control_request 'set_model' requires a non-empty string 'model'."
          }
        }
        return {
          ok: true,
          message: {
            type: "control_request",
            request_id: requestId,
            request: { subtype: "set_model", model }
          }
        }
      }
      case "set_permission_mode": {
        const mode = typeof req.mode === "string" ? req.mode.trim() : ""
        if (mode.length === 0) {
          return {
            ok: false,
            requestId,
            error: "control_request 'set_permission_mode' requires a non-empty string 'mode'."
          }
        }
        return {
          ok: true,
          message: {
            type: "control_request",
            request_id: requestId,
            request: { subtype: "set_permission_mode", mode }
          }
        }
      }
      case "can_use_tool": {
        const toolName =
          typeof req.tool_name === "string"
            ? req.tool_name.trim()
            : typeof req.toolName === "string"
              ? req.toolName.trim()
              : ""
        if (toolName.length === 0) {
          return {
            ok: false,
            requestId,
            error: "control_request 'can_use_tool' requires a non-empty string 'tool_name'."
          }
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
              ...(typeof req.user_message_id === "string"
                ? { user_message_id: req.user_message_id }
                : {}),
              ...(typeof req.turn === "number" && Number.isFinite(req.turn) ? { turn: req.turn } : {}),
              ...(typeof req.steps === "number" && Number.isFinite(req.steps)
                ? { steps: req.steps }
                : {}),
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
          response: {
            subtype: "error",
            request_id: requestId,
            error: errMsg
          }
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

export interface StreamJsonInputReaderOptions {
  readonly stream: NodeJS.ReadableStream
  readonly onControlRequest?: (envelope: HeadlessControlRequestEnvelope) => void
  readonly onControlResponse?: (envelope: HeadlessControlResponseEnvelope) => void
  readonly onParseError?: (error: string, requestId?: string) => void
  readonly onClose?: () => void
}

/**
 * Line-buffered NDJSON reader for `--input-format=stream-json`.
 * Delivers `control_request` and `control_response` frames immediately as they arrive
 * (even mid-turn while the model or a tool is executing), while queueing `user` prompts
 * in FIFO order for multi-turn execution via `nextUserMessage()`.
 */
export class StreamJsonInputReader {
  private readonly stream: NodeJS.ReadableStream
  private readonly options: StreamJsonInputReaderOptions
  private readonly decoder = new StringDecoder("utf8")
  private readonly userQueue: Array<HeadlessUserInputMessage> = []
  private readonly waiters: Array<{
    readonly resolve: (value: HeadlessUserInputMessage | undefined) => void
    readonly cleanup: () => void
  }> = []
  private buffer = ""
  private ended = false
  private closed = false

  constructor(options: StreamJsonInputReaderOptions) {
    this.stream = options.stream
    this.options = options
    this.stream.on("data", this.onData)
    this.stream.once("end", this.onEnd)
    this.stream.once("close", this.onEnd)
    this.stream.once("error", this.onError)
    ;(this.stream as Partial<NodeJS.ReadStream>).resume?.()
  }

  isEnded(): boolean {
    return this.ended || this.closed
  }

  enqueueUserPrompt(prompt: string): void {
    if (this.closed) return
    this.pushUserMessage({
      type: "user",
      prompt,
      raw: { type: "user", prompt }
    })
  }

  private pushUserMessage(msg: HeadlessUserInputMessage): void {
    const waiter = this.waiters.shift()
    if (waiter) {
      waiter.cleanup()
      waiter.resolve(msg)
      return
    }
    this.userQueue.push(msg)
  }

  private processLine(rawLine: string): void {
    const line = rawLine.trim()
    if (line.length === 0) return
    const parsed = parseHeadlessStreamInputLine(line)
    if (!parsed.ok) {
      this.options.onParseError?.(parsed.error, parsed.requestId)
      return
    }
    const msg = parsed.message
    switch (msg.type) {
      case "keep_alive":
        return
      case "user":
        this.pushUserMessage(msg)
        return
      case "control_request":
        this.options.onControlRequest?.(msg)
        return
      case "control_response":
        this.options.onControlResponse?.(msg)
        return
    }
  }

  private readonly onData = (chunk: Buffer | string): void => {
    if (this.closed) return
    const text = typeof chunk === "string" ? chunk : this.decoder.write(chunk)
    if (text.length === 0) return
    this.buffer += text
    let newlineIdx = this.buffer.indexOf("\n")
    while (newlineIdx !== -1) {
      const line = this.buffer.slice(0, newlineIdx)
      this.buffer = this.buffer.slice(newlineIdx + 1)
      this.processLine(line)
      newlineIdx = this.buffer.indexOf("\n")
    }
  }

  private readonly onEnd = (): void => {
    if (this.ended) return
    this.ended = true
    const remainder = this.buffer + this.decoder.end()
    this.buffer = ""
    if (remainder.trim().length > 0) {
      this.processLine(remainder)
    }
    this.flushWaitersWithEof()
    this.options.onClose?.()
  }

  private readonly onError = (): void => {
    this.onEnd()
  }

  private flushWaitersWithEof(): void {
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift()!
      waiter.cleanup()
      waiter.resolve(undefined)
    }
  }

  nextUserMessage(signal?: AbortSignal): Promise<HeadlessUserInputMessage | undefined> {
    if (this.userQueue.length > 0) {
      return Promise.resolve(this.userQueue.shift()!)
    }
    if (this.ended || this.closed || signal?.aborted) {
      return Promise.resolve(undefined)
    }
    return new Promise<HeadlessUserInputMessage | undefined>((resolve) => {
      const onAbort = (): void => {
        const idx = this.waiters.indexOf(entry)
        if (idx !== -1) this.waiters.splice(idx, 1)
        entry.cleanup()
        resolve(undefined)
      }
      const entry = {
        resolve,
        cleanup: () => {
          signal?.removeEventListener("abort", onAbort)
        }
      }
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true })
      }
      this.waiters.push(entry)
    })
  }

  dispose(): void {
    if (this.closed) return
    this.closed = true
    this.ended = true
    this.stream.removeListener("data", this.onData)
    this.stream.removeListener("end", this.onEnd)
    this.stream.removeListener("close", this.onEnd)
    this.stream.removeListener("error", this.onError)
    this.flushWaitersWithEof()
  }
}

export interface HeadlessControlHandlers {
  readonly onInterrupt: () => Promise<Record<string, unknown>> | Record<string, unknown>
  readonly onCanUseTool: (
    request: Extract<HeadlessControlRequestBody, { readonly subtype: "can_use_tool" }>
  ) => Promise<Record<string, unknown>> | Record<string, unknown>
  readonly onSetModel: (
    model: string
  ) => Promise<Record<string, unknown>> | Record<string, unknown>
  readonly onSetPermissionMode: (
    mode: string
  ) => Promise<Record<string, unknown>> | Record<string, unknown>
  readonly onMcpStatus: () => Promise<Record<string, unknown>> | Record<string, unknown>
  readonly onRewindFiles: (
    request: Extract<HeadlessControlRequestBody, { readonly subtype: "rewind_files" }>
  ) => Promise<Record<string, unknown>> | Record<string, unknown>
}

export interface HeadlessControlChannelOptions {
  readonly emitControlRequest: (requestId: string, request: unknown) => void
  readonly emitControlResponse: (
    requestId: string,
    response: HeadlessControlResponseBody
  ) => void
  readonly handlers: HeadlessControlHandlers
  readonly defaultTimeoutMs?: number | undefined
}

interface PendingControlRequest {
  readonly resolve: (value: HeadlessControlResponseBody) => void
  readonly reject: (err: Error) => void
  readonly cleanup: () => void
}

/**
 * Bidirectional `control_request` / `control_response` dispatcher correlated by `request_id`
 * with bounded timeout & abort safety.
 */
export class HeadlessControlChannel {
  private readonly options: HeadlessControlChannelOptions
  private readonly pending = new Map<string, PendingControlRequest>()
  private readonly defaultTimeoutMs: number
  private seq = 0
  private disposed = false

  constructor(options: HeadlessControlChannelOptions) {
    this.options = options
    this.defaultTimeoutMs = Math.max(
      10,
      options.defaultTimeoutMs ?? DEFAULT_CONTROL_REQUEST_TIMEOUT_MS
    )
  }

  private nextRequestId(): string {
    this.seq += 1
    return `ctl_${this.seq}_${crypto.randomBytes(4).toString("hex")}`
  }

  pendingCount(): number {
    return this.pending.size
  }

  sendControlRequest(
    request: Record<string, unknown>,
    options: {
      readonly requestId?: string | undefined
      readonly timeoutMs?: number | undefined
      readonly signal?: AbortSignal | undefined
    } = {}
  ): Promise<HeadlessControlResponseBody> {
    if (this.disposed) {
      return Promise.reject(new Error("Control channel is closed."))
    }
    if (options.signal?.aborted) {
      return Promise.reject(new Error("Control request aborted before send."))
    }

    const requestId = options.requestId ?? this.nextRequestId()
    const timeoutMs = Math.max(10, options.timeoutMs ?? this.defaultTimeoutMs)

    return new Promise<HeadlessControlResponseBody>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined

      const onAbort = (): void => {
        if (settled) return
        settled = true
        cleanup()
        this.pending.delete(requestId)
        reject(new Error(`Control request '${requestId}' aborted.`))
      }

      const cleanup = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        options.signal?.removeEventListener("abort", onAbort)
      }

      timer = setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        this.pending.delete(requestId)
        reject(new Error(`Control request '${requestId}' timed out after ${timeoutMs}ms.`))
      }, timeoutMs)
      timer.unref?.()

      if (options.signal) {
        options.signal.addEventListener("abort", onAbort, { once: true })
      }

      this.pending.set(requestId, {
        resolve: (value) => {
          if (settled) return
          settled = true
          cleanup()
          resolve(value)
        },
        reject: (err) => {
          if (settled) return
          settled = true
          cleanup()
          reject(err)
        },
        cleanup
      })

      this.options.emitControlRequest(requestId, request)
    })
  }

  handleControlResponse(envelope: HeadlessControlResponseEnvelope): boolean {
    const entry = this.pending.get(envelope.request_id)
    if (!entry) return false
    this.pending.delete(envelope.request_id)
    entry.resolve(envelope.response)
    return true
  }

  async handleControlRequest(envelope: HeadlessControlRequestEnvelope): Promise<void> {
    if (this.disposed) return
    const { request_id: requestId, request } = envelope
    try {
      let result: Record<string, unknown>
      switch (request.subtype) {
        case "interrupt":
          result = await this.options.handlers.onInterrupt()
          break
        case "can_use_tool":
          result = await this.options.handlers.onCanUseTool(request)
          break
        case "set_model":
          result = await this.options.handlers.onSetModel(request.model)
          break
        case "set_permission_mode":
          result = await this.options.handlers.onSetPermissionMode(request.mode)
          break
        case "mcp_status":
          result = await this.options.handlers.onMcpStatus()
          break
        case "rewind_files":
          result = await this.options.handlers.onRewindFiles(request)
          break
      }
      if (!this.disposed) {
        this.options.emitControlResponse(requestId, {
          subtype: "success",
          request_id: requestId,
          response: result
        })
      }
    } catch (err) {
      if (!this.disposed) {
        const message = err instanceof Error ? err.message : String(err)
        this.options.emitControlResponse(requestId, {
          subtype: "error",
          request_id: requestId,
          error: message
        })
      }
    }
  }

  emitParseErrorResponse(requestId: string, error: string): void {
    if (this.disposed) return
    this.options.emitControlResponse(requestId, {
      subtype: "error",
      request_id: requestId,
      error
    })
  }

  dispose(reason: string = "Control channel closed before response arrived."): void {
    if (this.disposed) return
    this.disposed = true
    const err = new Error(reason)
    for (const [id, entry] of this.pending) {
      this.pending.delete(id)
      entry.reject(err)
    }
  }
}

export function parseCanUseToolControlResponse(
  response: HeadlessControlResponseBody
): ToolApprovalDecision {
  if (response.subtype === "error") {
    return "deny"
  }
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
    if (lower === "allow" || lower === "allow_once" || lower === "approve") {
      return "allow"
    }
    if (lower === "deny" || lower === "reject" || lower === "reject_once" || lower === "block") {
      return "deny"
    }
  }
  if (typeof payload.allowed === "boolean") {
    return payload.allowed ? "allow" : "deny"
  }
  return "deny"
}

// --- Headless `-p "/..."` Non-Interactive Slash Command & Skill Dispatch ---

export type HeadlessSlashDispatchResult =
  | { readonly kind: "not-slash"; readonly prompt: string }
  | {
      readonly kind: "prompt"
      readonly command: string
      readonly args: string
      readonly prompt: string
    }
  | {
      readonly kind: "output"
      readonly command: string
      readonly args: string
      readonly actionKind: SlashActionResult["kind"]
      readonly text: string
      readonly ok: boolean
      readonly exitCode: number
    }
  | { readonly kind: "exit"; readonly command: string; readonly args: string }

/**
 * Dispatches a non-interactive headless slash command or skill (`-p "/..."`).
 * - Local non-interactive commands (`/help`, `/status`, `/skills`, `/tools`, `/todos`, `/hooks`,
 *   `/permissions`, `/sessions`, `/diff`, `/find`, `/memory`, `/usage`, `/compact`, `/clear`,
 *   `/rewind`, `/mode`, `/mcp status`, etc.) execute directly without burning an LLM turn.
 * - Prompt commands & inline skills expand to `{ kind: "prompt", prompt }` for normal turn execution.
 * - Forked skills (`context: "fork"`) execute via `session.runForkedSkill(...)`.
 * - Interactive-only TUI pickers/modals fail cleanly with an informative message (`ok: false`).
 */
export async function dispatchHeadlessSlashCommand(
  session: ChatSession,
  rawInput: string,
  options: {
    readonly cwd?: string | undefined
    readonly mcpManager?: McpManager | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly signal?: AbortSignal | undefined
    readonly onApprovalRequest?:
      | ((request: ToolApprovalRequest) => Promise<ToolApprovalDecision>)
      | undefined
    readonly onCompactBoundary?:
      | ((info: {
          readonly trigger: "manual" | "auto"
          readonly preTokens: number
          readonly postTokens: number
          readonly beforeMessages: number
          readonly afterMessages: number
          readonly summary: string
        }) => void)
      | undefined
  } = {}
): Promise<HeadlessSlashDispatchResult> {
  const trimmed = rawInput.trim()
  if (!trimmed.startsWith("/")) {
    return { kind: "not-slash", prompt: rawInput }
  }

  const spaceIdx = trimmed.search(/\s/)
  const commandToken = (spaceIdx === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIdx)).trim()
  const rawArgs = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx).trim()

  // Only intercept slash inputs whose leading token looks like a slash command name
  // (avoid misinterpreting file paths like `/Users/foo/bar.ts explain this`).
  if (commandToken.length === 0 || commandToken.includes("/")) {
    return { kind: "not-slash", prompt: rawInput }
  }

  const known = session.getCommandRegistry().resolve(commandToken)
  if (!known) {
    // Unknown single-word slash command: let CommandRegistry return its standard error
    // unless it contains file-extension dots or path characters.
    if (commandToken.includes(".")) {
      return { kind: "not-slash", prompt: rawInput }
    }
  }

  const action = session.handleInput(trimmed)
  switch (action.kind) {
    case "prompt":
      return {
        kind: "prompt",
        command: commandToken,
        args: rawArgs,
        prompt: action.prompt
      }

    case "goal-run":
      return {
        kind: "prompt",
        command: commandToken,
        args: rawArgs,
        prompt: action.prompt
      }

    case "rsi-run":
      return {
        kind: "prompt",
        command: commandToken,
        args: rawArgs,
        prompt: action.prompt
      }

    case "skill-fork": {
      const forked = await Effect.runPromise(
        session.runForkedSkill(action.skillName, action.args, {
          signal: options.signal,
          fetchImpl: options.fetchImpl,
          onApprovalRequest: options.onApprovalRequest
        })
      )
      return {
        kind: "output",
        command: commandToken,
        args: rawArgs,
        actionKind: "skill-fork",
        text: forked.content,
        ok: forked.ok,
        exitCode: forked.ok ? 0 : 1
      }
    }

    case "output": {
      if (action.openPicker && action.text.trim().length === 0) {
        return {
          kind: "output",
          command: commandToken,
          args: rawArgs,
          actionKind: "output",
          text: `Command '/${commandToken}' opens an interactive picker and requires a TTY.`,
          ok: false,
          exitCode: 2
        }
      }
      const isUnknown = action.text.startsWith(`Unknown command '/`)
      return {
        kind: "output",
        command: commandToken,
        args: rawArgs,
        actionKind: "output",
        text: action.text,
        ok: !isUnknown,
        exitCode: isUnknown ? 2 : 0
      }
    }

    case "clear":
      session.clear()
      return {
        kind: "output",
        command: commandToken,
        args: rawArgs,
        actionKind: "clear",
        text: action.text,
        ok: true,
        exitCode: 0
      }

    case "compact": {
      const res = await Effect.runPromise(
        session.compactHistoryWithDecision(action.focus, {
          signal: options.signal,
          fetchImpl: options.fetchImpl
        })
      )
      options.onCompactBoundary?.({
        trigger: "manual",
        preTokens: res.beforeTokens,
        postTokens: res.afterTokens,
        beforeMessages: res.beforeMessages,
        afterMessages: res.afterMessages,
        summary: res.summary
      })
      const text =
        res.beforeMessages === 0
          ? "Nothing to compact (conversation history is empty)."
          : `Compacted ${res.beforeMessages} -> ${res.afterMessages} messages (${res.beforeTokens} -> ${res.afterTokens} tokens).`
      return {
        kind: "output",
        command: commandToken,
        args: rawArgs,
        actionKind: "compact",
        text,
        ok: true,
        exitCode: 0
      }
    }

    case "diff": {
      const cwd = options.cwd ?? session.getCwd()
      try {
        const diffArgs = action.staged ? ["diff", "--staged"] : ["diff"]
        const stdout = execFileSync("git", diffArgs, {
          cwd,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 15_000,
          maxBuffer: 4 * 1024 * 1024
        })
        return {
          kind: "output",
          command: commandToken,
          args: rawArgs,
          actionKind: "diff",
          text: stdout.trim().length > 0 ? stdout.trimEnd() : "(no git diff)",
          ok: true,
          exitCode: 0
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return {
          kind: "output",
          command: commandToken,
          args: rawArgs,
          actionKind: "diff",
          text: `Failed to run git diff: ${msg}`,
          ok: false,
          exitCode: 1
        }
      }
    }

    case "rewind":
      return {
        kind: "output",
        command: commandToken,
        args: rawArgs,
        actionKind: "rewind",
        text: action.text,
        ok: action.ok,
        exitCode: action.ok ? 0 : 1
      }

    case "permission-changed":
    case "persistent-changed":
    case "coordinator-changed":
    case "trust-changed":
    case "provider-updated":
      return {
        kind: "output",
        command: commandToken,
        args: rawArgs,
        actionKind: action.kind,
        text: action.text,
        ok: true,
        exitCode: 0
      }

    case "mcp": {
      const mgr = options.mcpManager
      if (!mgr) {
        return {
          kind: "output",
          command: commandToken,
          args: rawArgs,
          actionKind: "mcp",
          text: "No MCP manager configured for this headless session.",
          ok: action.action === "status",
          exitCode: action.action === "status" ? 0 : 1
        }
      }
      if (action.action === "status") {
        return {
          kind: "output",
          command: commandToken,
          args: rawArgs,
          actionKind: "mcp",
          text: mgr.formatStatus(),
          ok: true,
          exitCode: 0
        }
      }
      if (action.action === "connect" && action.target) {
        const res = await mgr.connectServer(action.target)
        session.setDynamicTools(mgr.getWorkspaceTools())
        return {
          kind: "output",
          command: commandToken,
          args: rawArgs,
          actionKind: "mcp",
          text: res.message,
          ok: res.ok,
          exitCode: res.ok ? 0 : 1
        }
      }
      if (action.action === "disconnect" && action.target) {
        const removed = mgr.disconnectServer(action.target)
        session.setDynamicTools(mgr.getWorkspaceTools())
        return {
          kind: "output",
          command: commandToken,
          args: rawArgs,
          actionKind: "mcp",
          text: removed
            ? `Disconnected MCP server '${action.target}'.`
            : `MCP server '${action.target}' was not connected.`,
          ok: removed,
          exitCode: removed ? 0 : 1
        }
      }
      return {
        kind: "output",
        command: commandToken,
        args: rawArgs,
        actionKind: "mcp",
        text: mgr.formatStatus(),
        ok: true,
        exitCode: 0
      }
    }

    case "exit":
      return { kind: "exit", command: commandToken, args: rawArgs }

    default:
      return {
        kind: "output",
        command: commandToken,
        args: rawArgs,
        actionKind: action.kind,
        text: `Command '/${commandToken}' (${action.kind}) is interactive-only and not supported in headless -p mode.`,
        ok: false,
        exitCode: 2
      }
  }
}

// --- Session Observers for Extended NDJSON Events ---

function attachHeadlessSessionObservers(
  session: ChatSession,
  emitter: HeadlessEventEmitter
): () => void {
  const cleanups: Array<() => void> = []

  // 1. TaskRuntime observer (`task_started` / `task_progress` / `task_notification`)
  const taskRuntime = session.getTaskRuntime()
  const seenTasks = new Map<
    string,
    { status: TaskState["status"]; outputOffset: number }
  >()
  for (const existing of taskRuntime.listTasks()) {
    seenTasks.set(String(existing.id), {
      status: existing.status,
      outputOffset: existing.outputOffset
    })
  }
  const unsubTasks = taskRuntime.subscribe(() => {
    for (const task of taskRuntime.listTasks()) {
      const id = String(task.id)
      const prev = seenTasks.get(id)
      if (!prev) {
        seenTasks.set(id, { status: task.status, outputOffset: task.outputOffset })
        emitter.emitTaskStarted({
          taskId: id,
          kind: task.kind,
          label: task.label,
          outputFile: task.outputFile,
          startedAt: task.startedAt
        })
        if (task.status !== "running") {
          emitter.emitTaskNotification({
            taskId: id,
            kind: task.kind,
            status: task.status,
            label: task.label,
            outputFile: task.outputFile,
            exitCode: task.exitCode,
            error: task.error,
            durationMs:
              task.finishedAt !== undefined
                ? Math.max(0, task.finishedAt - task.startedAt)
                : undefined
          })
        }
        continue
      }

      if (task.status === "running" && task.outputOffset > prev.outputOffset) {
        prev.outputOffset = task.outputOffset
        emitter.emitTaskProgress({
          taskId: id,
          kind: task.kind,
          label: task.label,
          status: task.status,
          outputOffset: task.outputOffset
        })
      } else if (prev.status === "running" && task.status !== "running") {
        prev.status = task.status
        prev.outputOffset = task.outputOffset
        emitter.emitTaskNotification({
          taskId: id,
          kind: task.kind,
          status: task.status,
          label: task.label,
          outputFile: task.outputFile,
          exitCode: task.exitCode,
          error: task.error,
          durationMs:
            task.finishedAt !== undefined
              ? Math.max(0, task.finishedAt - task.startedAt)
              : undefined
        })
      }
    }
  })
  cleanups.push(unsubTasks)

  // 2. HookRunner observer (`hook_started` / `hook_progress` / `hook_response`), gated by `includeHookEvents`
  if (emitter.includeHookEvents) {
    const hookRunner = session.getHookRunner()
    const origDispatch = hookRunner.dispatch.bind(hookRunner)
    let hookSeq = 0
    hookRunner.dispatch = ((
      payload: HookEventPayload,
      overrides?: Parameters<typeof hookRunner.dispatch>[1]
    ) => {
      const snapshot = hookRunner.getSnapshot()
      const matched: Array<{ readonly hook: HookDefinition; readonly hookId: string }> = []
      for (let i = 0; i < snapshot.length; i += 1) {
        const hook = snapshot[i]!
        if (matchesHookSpec(hook, payload)) {
          hookSeq += 1
          const hookId = `hook_${hookSeq}_${i}`
          matched.push({ hook, hookId })
          emitter.emitHookStarted({
            hookId,
            hookName: hook.name ?? `${hook.event}[${i}]`,
            hookEvent: payload.event,
            backend: hook.type,
            matcher: hook.matcher
          })
        }
      }
      return origDispatch(payload, overrides).pipe(
        Effect.tap((dispatchResult) =>
          Effect.sync(() => {
            dispatchResult.results.forEach((res: HookExecutionResult, idx: number) => {
              const hookId = matched[idx]?.hookId ?? `hook_${++hookSeq}`
              if (res.additionalContext !== undefined && res.additionalContext.length > 0) {
                emitter.emitHookProgress({
                  hookId,
                  hookName: res.hookName,
                  hookEvent: res.event,
                  output: res.additionalContext
                })
              }
              emitter.emitHookResponse({
                hookId,
                hookName: res.hookName,
                hookEvent: res.event,
                backend: res.backend,
                ok: res.ok,
                outcome: res.ok ? "success" : "error",
                durationMs: res.durationMs,
                exitCode: res.exitCode,
                decision: res.decision,
                reason: res.reason,
                error: res.error
              })
            })
          })
        )
      )
    }) as typeof hookRunner.dispatch
    cleanups.push(() => {
      hookRunner.dispatch = origDispatch
    })
  }

  // 3. Compaction observer (`compact_boundary`)
  const origApplyCompaction = session.applyCompaction.bind(session)
  let inManualSlashCompact = false
  session.applyCompaction = ((result: CompactionResult) => {
    origApplyCompaction(result)
    if (!inManualSlashCompact) {
      emitter.emitCompactBoundary({
        trigger: "auto",
        preTokens: result.beforeTokens,
        postTokens: result.afterTokens,
        beforeMessages: result.beforeMessages,
        afterMessages: result.afterMessages,
        summary: result.summary
      })
    }
  }) as typeof session.applyCompaction
  cleanups.push(() => {
    session.applyCompaction = origApplyCompaction
  })

  // Expose helper to mark manual compaction without changing ChatSession's public API
  ;(session as unknown as Record<symbol, unknown>)[MANUAL_COMPACT_FLAG] = (active: boolean) => {
    inManualSlashCompact = active
  }
  cleanups.push(() => {
    delete (session as unknown as Record<symbol, unknown>)[MANUAL_COMPACT_FLAG]
  })

  return () => {
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      try {
        cleanups[i]!()
      } catch {
        // Best-effort observer cleanup
      }
    }
  }
}

const MANUAL_COMPACT_FLAG = Symbol("psionic.headless.manualCompact")

function createObservingFetch(
  baseFetch: typeof fetch,
  emitter: HeadlessEventEmitter,
  getMeta: () => { readonly provider: string; readonly model: string }
): typeof fetch {
  let retryAttempt = 0
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const isModelProbe = url.endsWith("/models")
    try {
      const response = await baseFetch(input, init)
      if (!isModelProbe) {
        const { provider, model } = getMeta()
        const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"))
        const remainingRaw = response.headers.get("x-ratelimit-remaining")
        const resetRaw = response.headers.get("x-ratelimit-reset")
        const resetsAt =
          resetRaw !== null && Number.isFinite(Number(resetRaw)) ? Number(resetRaw) : undefined

        if (response.status === 429) {
          emitter.emitRateLimit({
            status: "rejected",
            retryAfterMs,
            resetsAt,
            message: `HTTP 429 rate limited by ${provider}`,
            provider,
            model
          })
        } else if (remainingRaw !== null && Number(remainingRaw) === 0 && response.ok) {
          emitter.emitRateLimit({
            status: "allowed_warning",
            retryAfterMs,
            resetsAt,
            message: "Rate limit remaining reached 0",
            provider,
            model
          })
        }

        if (isRetryableHttpStatus(response.status)) {
          retryAttempt += 1
          const delayMs = computeRetryDelayMs(retryAttempt - 1, { retryAfterMs })
          emitter.emitApiRetry({
            attempt: retryAttempt,
            maxRetries: 3,
            delayMs,
            status: response.status,
            reason: `HTTP ${response.status}`,
            provider,
            model
          })
        } else if (response.ok) {
          retryAttempt = 0
        }
      }
      return response
    } catch (err) {
      if (!isModelProbe && isRetryableNetworkError(err)) {
        const { provider, model } = getMeta()
        retryAttempt += 1
        const delayMs = computeRetryDelayMs(retryAttempt - 1)
        emitter.emitApiRetry({
          attempt: retryAttempt,
          maxRetries: 3,
          delayMs,
          reason: err instanceof Error ? err.message : String(err),
          provider,
          model
        })
      }
      throw err
    }
  }) as typeof fetch
}

export interface HeadlessRunOptions {
  /** Initial user prompt text (optional when using `inputFormat: "stream-json"` or piped stdin). */
  readonly prompt?: string | undefined
  /** Input mode: `"text"` (default single/piped prompt) or `"stream-json"` (bidirectional NDJSON stdin). */
  readonly inputFormat?: HeadlessInputFormat | undefined
  /** Include partial streaming deltas (`delta`, `reasoning_delta`, `tool_call_draft`) in `stream-json` (default: `true`). */
  readonly includePartialMessages?: boolean | undefined
  /** Include hook lifecycle NDJSON events (`hook_started`, `hook_progress`, `hook_response`) in `stream-json` (default: `false`). */
  readonly includeHookEvents?: boolean | undefined
  /** Timeout in ms for outbound `control_request` RPCs such as `can_use_tool` (default: `30000`). */
  readonly controlRequestTimeoutMs?: number | undefined
  /** Allow headless `-p "/..."` slash command & skill dispatch (default: `true`). */
  readonly allowSlashCommands?: boolean | undefined
  /** Optional saved session ID to resume before running headless turns. */
  readonly resumeSessionId?: string | undefined
  /** Resume the most recent saved session for `cwd` before running headless turns (`--continue`). */
  readonly continueSession?: boolean | undefined
  /** Fork a resumed session into a new session ID instead of appending (`--fork-session`). */
  readonly forkSession?: boolean | undefined
  /** Explicit session ID to use when creating a new transcript (`--session-id`). */
  readonly sessionId?: string | undefined
  /** Optional display name for the session (`--name`). */
  readonly sessionName?: string | undefined
  /** Disable persisting session transcripts to disk (`--no-session-persistence`). */
  readonly noSessionPersistence?: boolean | undefined
  /** Optional session hook definitions (forwarded to `ChatSession`). */
  readonly hooks?: ReadonlyArray<HookDefinition> | undefined
  /** Optional piped stdin text to combine with `prompt`. */
  readonly stdinText?: string | undefined
  /** Optional readable stream to read piped stdin (or NDJSON messages in `inputFormat: "stream-json"`). */
  readonly stdinStream?: NodeJS.ReadableStream | undefined
  /** Bounded readiness peek timeout in ms for `stdinStream` (default: 200ms). */
  readonly stdinReadinessTimeoutMs?: number | undefined
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly subagentModel?: string | undefined
  readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly appendSystemPrompt?: string | undefined
  readonly decoderHarness?: DecoderHarnessProfile | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly subagentEffort?: ReasoningEffortProfile | "inherit" | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly goal?: string | undefined
  readonly goalBudget?: number | undefined
  readonly rsi?: string | undefined
  readonly rsiBench?: string | undefined
  readonly rsiCapUsdMicros?: number | undefined
  readonly rsiCloud?: boolean | undefined
  readonly persistRsi?: boolean | undefined
  readonly policyPath?: string | undefined
  readonly decisionSettings?: Partial<DecisionGateSettings> | undefined
  readonly maxContinuations?: number | undefined
  readonly persistent?: boolean | undefined
  readonly coordinatorMode?: boolean | undefined
  /** General turn cap outside `/goal` and `/rsi`. */
  readonly maxTurns?: number | undefined
  /** Optional per-turn tool round cap forwarded to `ChatSession`. */
  readonly maxToolRounds?: number | undefined
  /** General USD spend cap outside `/goal` and `/rsi`. */
  readonly maxBudgetUsd?: number | undefined
  /** Optional custom USD estimator override (primarily for deterministic tests). */
  readonly estimateCostUsd?:
    | ((usage: {
        readonly inputTokens: number
        readonly outputTokens: number
        readonly model: string
      }) => number)
    | undefined
  /** Inline JSON Schema string or path to a `.json` schema file for structured final output. */
  readonly jsonSchema?: string | undefined
  /** Maximum bounded repair retries when `--json-schema` validation fails (default: 2). */
  readonly maxSchemaRetries?: number | undefined
  /** Output mode: `"text"` (default), `"json"` (single envelope), or `"stream-json"` (versioned NDJSON). */
  readonly outputFormat?: HeadlessOutputFormat | undefined
  /** Legacy alias for `outputFormat: "stream-json"`. */
  readonly json?: boolean | undefined
  /** Install `installStdoutGuard` in `json`/`stream-json` modes (default: `true`). */
  readonly enableStdoutGuard?: boolean | undefined
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly memoryDir?: string | undefined
  readonly enableCodeMode?: boolean | undefined
  readonly mcpServers?: ReadonlyArray<string> | boolean | undefined
  readonly mcpManager?: McpManager | undefined
  readonly mcpFetchImpl?: typeof fetch | undefined
  /** Explicit `--trust-workspace` flag unlocking repo-local settings and `.mcp.json` in headless mode. */
  readonly trustWorkspace?: boolean | undefined
  /** Enforce workspace trust gate in headless mode (default: `true`). */
  readonly enforceWorkspaceTrust?: boolean | undefined
  readonly managedSettingsPath?: string | undefined
  readonly scrubEnv?: boolean | undefined
  readonly envAllowlist?: ReadonlyArray<string> | undefined
  readonly signal?: AbortSignal | undefined
  readonly installSignalHandlers?: boolean | undefined
  readonly writeStdout?: ((chunk: string) => void) | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export async function runHeadlessPrompt(options: HeadlessRunOptions): Promise<number> {
  const inputFormat: HeadlessInputFormat = options.inputFormat ?? "text"
  const isBidirectional = inputFormat === "stream-json"
  const outputFormat: HeadlessOutputFormat =
    options.outputFormat ?? (options.json || isBidirectional ? "stream-json" : "text")
  const isStreamJson = outputFormat === "stream-json"
  const isJsonEnvelope = outputFormat === "json"
  const isMachineOutput = isStreamJson || isJsonEnvelope
  const includePartialMessages = options.includePartialMessages !== false
  const includeHookEvents = options.includeHookEvents === true

  const rawWriteStderr = options.writeStderr ?? ((chunk: string) => process.stderr.write(chunk))
  const stdoutGuard =
    isMachineOutput && options.enableStdoutGuard !== false
      ? installStdoutGuard({
          writeProtocol: options.writeStdout,
          onDiverted: options.writeStderr ? rawWriteStderr : undefined
        })
      : undefined

  const writeStdout = stdoutGuard
    ? stdoutGuard.writeProtocol
    : (options.writeStdout ?? ((chunk: string) => process.stdout.write(chunk)))
  const writeStderr = rawWriteStderr

  const emitNdjson = (event: HeadlessNdjsonEvent): void => {
    writeStdout(`${ndjsonSafeStringify(event)}\n`)
  }

  const eventEmitter = createHeadlessEventEmitter({
    emit: emitNdjson,
    includePartialMessages,
    includeHookEvents
  })

  const emitJsonEnvelope = (envelope: HeadlessJsonResult): void => {
    writeStdout(`${ndjsonSafeStringify(envelope)}\n`)
  }

  try {
    const effectiveCwd = options.cwd ?? process.cwd()
    writeCliDebugLog(
      "headless",
      `starting headless run outputFormat=${outputFormat} inputFormat=${inputFormat} cwd=${effectiveCwd}`,
      { headless: true, writeStderr }
    )

    let stdinText = options.stdinText
    if (!isBidirectional && stdinText === undefined && options.stdinStream !== undefined) {
      stdinText = await readPipedStdin({
        stream: options.stdinStream,
        isTTY: false,
        readinessTimeoutMs: options.stdinReadinessTimeoutMs
      })
    }
    const combinedPrompt = combinePromptWithStdin(options.prompt, stdinText)

    let loadedJsonSchema:
      | { readonly schema: Record<string, unknown>; readonly rawSchemaJson: string }
      | undefined
    if (options.jsonSchema !== undefined) {
      const parsedSchema = loadJsonSchemaInput(options.jsonSchema, effectiveCwd)
      if (!parsedSchema.ok) {
        if (isJsonEnvelope) {
          emitJsonEnvelope({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            ok: false,
            exitCode: 2,
            sessionId: "",
            provider: "",
            model: options.model ?? "",
            text: "",
            turns: 0,
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            estimatedCostUsd: 0,
            stopReason: "invalid_schema",
            error: parsedSchema.error
          })
        } else if (isStreamJson) {
          emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "error",
            message: parsedSchema.error,
            exitCode: 2
          })
        } else {
          writeStderr(`${parsedSchema.error}\n`)
        }
        return 2
      }
      loadedJsonSchema = {
        schema: parsedSchema.schema,
        rawSchemaJson: parsedSchema.rawSchemaJson
      }
    }

    const resolved = await Effect.runPromise(
      resolveChatSelection({
        mode: options.mode,
        baseUrl: options.baseUrl,
        model: options.model,
        apiKey: options.apiKey,
        homeDir: options.homeDir,
        fetchImpl: options.fetchImpl
      }).pipe(
        Effect.match({
          onSuccess: (selection) => ({ ok: true as const, selection }),
          onFailure: (error) => ({ ok: false as const, error })
        })
      )
    )

    if (!resolved.ok) {
      if (isJsonEnvelope) {
        emitJsonEnvelope({
          schemaVersion: HEADLESS_SCHEMA_VERSION,
          ok: false,
          exitCode: 1,
          sessionId: "",
          provider: "",
          model: options.model ?? "",
          text: "",
          turns: 0,
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          estimatedCostUsd: 0,
          stopReason: "error",
          error: resolved.error.message
        })
      } else if (isStreamJson) {
        emitNdjson({
          schemaVersion: HEADLESS_SCHEMA_VERSION,
          type: "error",
          message: resolved.error.message,
          exitCode: 1
        })
      } else {
        writeStderr(`${resolved.error.message}\n`)
      }
      return 1
    }

    const { endpoint, catalog, cloudAuth, mode } = resolved.selection
    const storedPrefs = readStoredPreferences(options.homeDir)
    const decoderHarness: DecoderHarnessProfile =
      options.decoderHarness ?? storedPrefs?.decoderHarness ?? DEFAULT_DECODER_HARNESS_PROFILE
    const reasoningEffort: ReasoningEffortProfile =
      options.reasoningEffort ?? storedPrefs?.reasoningEffort ?? DEFAULT_REASONING_EFFORT
    const subagentModel = options.subagentModel ?? storedPrefs?.subagentModel
    const rawSubagentEffort =
      options.subagentEffort === "inherit"
        ? undefined
        : (options.subagentEffort ?? storedPrefs?.subagentEffort)
    const decodedSubagentEffort =
      rawSubagentEffort !== undefined
        ? Schema.decodeUnknownOption(ReasoningEffortProfile)(rawSubagentEffort)
        : Option.none()
    const subagentEffort = Option.isSome(decodedSubagentEffort)
      ? decodedSubagentEffort.value
      : undefined

    let loadedPolicyManifest: PolicyManifest | undefined
    if (options.policyPath) {
      const loaded = loadPolicyManifestFile(options.policyPath)
      if (!loaded.ok) {
        if (isJsonEnvelope) {
          emitJsonEnvelope({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            ok: false,
            exitCode: 2,
            sessionId: "",
            provider: endpoint.provider,
            model: endpoint.model,
            text: "",
            turns: 0,
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            estimatedCostUsd: 0,
            stopReason: "error",
            error: loaded.error
          })
        } else if (isStreamJson) {
          emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "error",
            message: loaded.error,
            exitCode: 2
          })
        } else {
          writeStderr(`${loaded.error}\n`)
        }
        return 2
      }
      loadedPolicyManifest = loaded.manifest
    }

    const trustGate = await resolveWorkspaceTrustGate(effectiveCwd, {
      homeDir: options.homeDir,
      trustWorkspaceFlag: options.trustWorkspace,
      headless: true
    })
    const effectiveTrustedWorkspace =
      options.enforceWorkspaceTrust === false ? true : trustGate.trusted

    const persistentMode =
      options.persistent === true || options.goal !== undefined || options.rsi !== undefined
    const maxTurnsCap =
      options.maxTurns !== undefined && Number.isFinite(options.maxTurns) && options.maxTurns > 0
        ? Math.floor(options.maxTurns)
        : undefined
    const maxBudgetUsdCap =
      options.maxBudgetUsd !== undefined &&
      Number.isFinite(options.maxBudgetUsd) &&
      options.maxBudgetUsd > 0
        ? options.maxBudgetUsd
        : undefined

    const resumeTarget =
      options.resumeSessionId && options.resumeSessionId.trim().length > 0
        ? options.resumeSessionId.trim()
        : options.continueSession === true
          ? "latest"
          : undefined
    const loadedSession = resumeTarget
      ? loadSavedSession(resumeTarget, {
          cwd: effectiveCwd,
          homeDir: options.homeDir
        })
      : undefined
    const persistEnabled =
      options.noSessionPersistence !== true &&
      process.env["PSIONIC_NO_SESSION_PERSISTENCE"] !== "1"
    const transcript: SessionTranscriptWriter | undefined = !persistEnabled
      ? undefined
      : loadedSession && options.forkSession !== true
        ? openExistingSessionTranscript(loadedSession.summary.filePath, loadedSession.summary.sessionId)
        : createSessionTranscript({
            cwd: effectiveCwd,
            endpoint,
            decoderHarness,
            homeDir: options.homeDir,
            sessionId: options.sessionId
          })

    const effectiveAppendSystemPrompt =
      options.appendSystemPrompt ?? process.env["PSIONIC_APPEND_SYSTEM_PROMPT"]
    const normalizedExplicitSystemPrompt =
      options.systemPrompt !== undefined &&
      effectiveAppendSystemPrompt !== undefined &&
      effectiveAppendSystemPrompt.length > 0 &&
      options.systemPrompt.endsWith(`\n\n${effectiveAppendSystemPrompt}`)
        ? options.systemPrompt.slice(0, -`\n\n${effectiveAppendSystemPrompt}`.length)
        : options.systemPrompt

    const session = new ChatSession(
      endpoint,
      normalizedExplicitSystemPrompt,
      catalog,
      mode,
      cloudAuth,
      undefined,
      effectiveCwd,
      transcript,
      {
        decoderHarness,
        reasoningEffort,
        subagentModel,
        subagentEffort,
        permissionMode: options.permissionMode,
        persistentMode,
        coordinatorMode: options.coordinatorMode === true,
        maxGoalContinuations: options.maxContinuations,
        maxToolRounds: options.maxToolRounds,
        homeDir: options.homeDir,
        memoryDir: options.memoryDir,
        enableCodeMode: options.enableCodeMode,
        persistGoal: options.rsi !== undefined && options.persistRsi !== false,
        policyManifest: loadedPolicyManifest,
        decisionSettings: options.decisionSettings,
        trustedWorkspace: effectiveTrustedWorkspace,
        managedSettingsPath: options.managedSettingsPath,
        scrubEnv: options.scrubEnv,
        envAllowlist: options.envAllowlist,
        hooks: options.hooks,
        ...(effectiveAppendSystemPrompt !== undefined
          ? { appendSystemPrompt: effectiveAppendSystemPrompt }
          : {}),
        ...(loadedJsonSchema ? { jsonSchema: loadedJsonSchema.schema } : {}),
        ...(options.sessionName ? { sessionName: options.sessionName } : {}),
        headless: true
      }
    )

    if (loadedJsonSchema) {
      session.setToolSurfaceMode("all")
    }

    writeCliDebugLog(
      "session",
      `initialized headless session id=${String(session.getSessionId())} provider=${endpoint.provider} model=${endpoint.model} persist=${persistEnabled}`,
      { headless: true, writeStderr }
    )

    if (loadedSession) {
      session.restoreLoadedSession(loadedSession, transcript)
    }

    const computeCostUsd = (inputTokens: number, outputTokens: number): number => {
      const activeModel = session.getEndpoint().model
      return options.estimateCostUsd
        ? options.estimateCostUsd({
            inputTokens,
            outputTokens,
            model: activeModel
          })
        : estimateUsageCostUsd(inputTokens, outputTokens, activeModel)
    }

    const getCurrentUsageAndCost = (): {
      readonly usage: HeadlessUsage
      readonly estimatedCostUsd: number
    } => {
      const stats = session.getStats()
      const usage: HeadlessUsage = {
        inputTokens: stats.totalInputTokens,
        outputTokens: stats.totalOutputTokens,
        totalTokens: stats.totalInputTokens + stats.totalOutputTokens
      }
      return {
        usage,
        estimatedCostUsd: computeCostUsd(stats.totalInputTokens, stats.totalOutputTokens)
      }
    }

    const requestedMcpServers: ReadonlyArray<string> =
      options.mcpServers === true
        ? ["all"]
        : Array.isArray(options.mcpServers)
          ? options.mcpServers.map((s) => s.trim()).filter((s) => s.length > 0)
          : []
    const mcpManager =
      options.mcpManager ??
      (requestedMcpServers.length > 0
        ? new McpManager({
            cwd: effectiveCwd,
            homeDir: options.homeDir,
            fetchImpl: options.mcpFetchImpl,
            trustedWorkspace: effectiveTrustedWorkspace,
            scrubEnv: session.isSubprocessEnvScrubbed(),
            envAllowlist: session.getSubprocessEnvAllowlist()
          })
        : undefined)

    const formatPromptWithSchema = (prompt: string): string =>
      loadedJsonSchema
        ? `${prompt}\n\nCall \`synthetic_output\` with arguments matching this JSON Schema, or respond ONLY with a single valid JSON value conforming strictly to this JSON Schema (no markdown fences or commentary):\n${loadedJsonSchema.rawSchemaJson}`
        : prompt

    let initialPrompt = combinedPrompt
    if (options.goal) {
      const created = session.getGoalStore().createGoal(options.goal, options.goalBudget)
      initialPrompt =
        combinedPrompt.trim().length > 0 && combinedPrompt.trim() !== options.goal.trim()
          ? `${combinedPrompt.trim()}\n\n<goal_objective>\n${created.objective}\n</goal_objective>`
          : `Pursue and verify the following thread goal until every requirement is proven complete, then call \`update_goal({ status: "complete" })\`:\n\n<goal_objective>\n${created.objective}\n</goal_objective>`
    } else if (options.rsi) {
      const created = session.getRsiStore().createLoop({
        objective: options.rsi,
        mode: options.rsiCloud ? "cloud" : "local",
        benchmarkCmd: options.rsiBench,
        capUsdMicros: options.rsiCapUsdMicros,
        tokenBudget: options.goalBudget
      })
      initialPrompt = buildRsiStartPrompt(created)
    }

    if (loadedJsonSchema && initialPrompt.trim().length > 0) {
      initialPrompt = formatPromptWithSchema(initialPrompt)
    }

    const turnFetch: typeof fetch | undefined = isStreamJson
      ? createObservingFetch(options.fetchImpl ?? globalThis.fetch, eventEmitter, () => {
          const ep = session.getEndpoint()
          return { provider: ep.provider, model: ep.model }
        })
      : options.fetchImpl

    const processAbort = new AbortController()
    let activeTurnAbort: AbortController | undefined
    let activeTurnInterruptedByControl = false
    let receivedSignal: ShutdownSignal | undefined
    const abortAll = (): void => {
      processAbort.abort()
      activeTurnAbort?.abort()
    }
    const onExternalAbort = (): void => {
      abortAll()
    }
    if (options.signal) {
      if (options.signal.aborted) {
        abortAll()
      } else {
        options.signal.addEventListener("abort", onExternalAbort, { once: true })
      }
    }
    const shutdownCoordinator = new ShutdownCoordinator({ timeoutMs: 2_500 })
    shutdownCoordinator.register("headless-abort", () => {
      abortAll()
    })
    if (mcpManager) {
      shutdownCoordinator.register("headless-mcp-disconnect", () => {
        mcpManager.disconnectAll()
      })
    }
    const removeSignalHandlers =
      options.installSignalHandlers !== false
        ? shutdownCoordinator.installSignalHandlers(["SIGINT", "SIGTERM", "SIGHUP"], (_code, sig) => {
            receivedSignal = sig
            abortAll()
          })
        : undefined

    let detachObservers: (() => void) | undefined
    let controlChannel: HeadlessControlChannel | undefined
    let streamReader: StreamJsonInputReader | undefined
    const inFlightControlTasks = new Set<Promise<void>>()

    let currentPrompt: string | undefined =
      isBidirectional ? undefined : initialPrompt
    let wroteText = false
    let turnsExecuted = 0
    let lastTurnText = ""
    let structuredOutput: unknown = undefined
    let schemaRepairAttempts = 0
    const maxSchemaRetries = Math.max(0, Math.floor(options.maxSchemaRetries ?? 2))

    try {
      const connectedMcpServers: Array<string> = []
      if (mcpManager) {
        session.attachMcpManager(mcpManager)
        const connectAll = requestedMcpServers.some(
          (s) => s.toLowerCase() === "all" || s === "*"
        )
        const targetNames = connectAll
          ? mcpManager
              .listServers()
              .filter((s) => !s.spec.disabled)
              .map((s) => s.spec.name)
          : requestedMcpServers

        for (const serverName of targetNames) {
          const res = await mcpManager.connectServer(serverName)
          if (res.ok) {
            connectedMcpServers.push(serverName)
          } else if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "mcp_connect",
              server: serverName,
              ok: false,
              message: res.message
            })
          } else {
            writeStderr(`[mcp] ${res.message}\n`)
          }
        }

        const mcpTools = mcpManager.getWorkspaceTools()
        if (mcpTools.length > 0) {
          session.setDynamicTools(mcpTools)
        }
      }

      if (isStreamJson) {
        detachObservers = attachHeadlessSessionObservers(session, eventEmitter)
        const activeGoal = session.getGoalStore().getGoal()
        const activeRsi = session.getRsiStore().getLoop()
        emitNdjson({
          schemaVersion: HEADLESS_SCHEMA_VERSION,
          type: "session",
          sessionId: String(session.getSessionId()),
          provider: endpoint.provider,
          model: endpoint.model,
          subagentModel: session.getSubagentModel() ?? "inherit",
          subagentEffort: session.getSubagentEffort() ?? "inherit",
          persistentMode: session.isPersistentMode(),
          goal: activeGoal ?? null,
          rsi: activeRsi ?? null,
          baseUrl: endpoint.baseUrl,
          decoderHarness,
          reasoningEffort,
          policyManifestDigest: session.getPolicyManifest().manifestDigest,
          workspaceTrusted: effectiveTrustedWorkspace,
          ...(isBidirectional ? { inputFormat } : {}),
          ...(options.includePartialMessages !== undefined ? { includePartialMessages } : {}),
          ...(includeHookEvents ? { includeHookEvents } : {}),
          ...(mcpManager
            ? {
                mcpServers: connectedMcpServers,
                mcpToolCount: mcpManager.getWorkspaceTools().length
              }
            : {})
        })
      }

      if (isBidirectional) {
        controlChannel = new HeadlessControlChannel({
          defaultTimeoutMs: options.controlRequestTimeoutMs,
          emitControlRequest: (requestId, request) => {
            eventEmitter.emitControlRequest(requestId, request)
          },
          emitControlResponse: (requestId, response) => {
            eventEmitter.emitControlResponse(requestId, response)
          },
          handlers: {
            onInterrupt: () => {
              const hadActiveTurn = activeTurnAbort !== undefined && !activeTurnAbort.signal.aborted
              if (hadActiveTurn) {
                activeTurnInterruptedByControl = true
                activeTurnAbort!.abort()
              }
              return { interrupted: true, hadActiveTurn }
            },
            onCanUseTool: (req) => {
              const rawArgs =
                req.raw_args ?? (req.input !== undefined ? JSON.stringify(req.input) : "{}")
              const decision = session.evaluateToolPermission(req.tool_name, {
                isReadOnly: req.read_only === true,
                rawArgs,
                parsedInput: req.input
              })
              return {
                behavior: decision.behavior,
                allowed: decision.behavior === "allow",
                ...(decision.reason !== undefined ? { reason: decision.reason } : {}),
                mode: session.getPermissionMode()
              }
            },
            onSetModel: (nextModel) => {
              const previousModel = session.getEndpoint().model
              session.setModel(nextModel)
              return {
                model: session.getEndpoint().model,
                previousModel
              }
            },
            onSetPermissionMode: (rawMode) => {
              const parsedMode = parseAgentPermissionMode(rawMode)
              if (!parsedMode) {
                throw new Error(
                  `Invalid permission mode '${rawMode}'. Expected auto, plan, ask, manual, acceptEdits, dontAsk, or bypassPermissions.`
                )
              }
              const previousMode = session.getPermissionMode()
              session.setPermissionMode(parsedMode)
              return {
                mode: session.getPermissionMode(),
                previousMode
              }
            },
            onMcpStatus: () => {
              const servers = (mcpManager?.listServers() ?? []).map((s) => ({
                name: s.spec.name,
                status: s.status,
                transport: s.spec.transport,
                toolCount: s.tools.length,
                ...(s.error !== undefined ? { error: s.error } : {})
              }))
              return {
                servers,
                toolCount: mcpManager ? mcpManager.getWorkspaceTools().length : 0
              }
            },
            onRewindFiles: (req) => {
              const mode: RewindMode = req.mode ?? "code-only"
              const snapshots = session.getTurnSnapshots().listTurns()
              if (req.dry_run) {
                const filesChanged = Array.from(
                  new Set(snapshots.flatMap((snap) => Object.keys(snap.files)))
                )
                return {
                  canRewind: snapshots.length > 0,
                  dryRun: true,
                  mode,
                  availableTurns: snapshots.length,
                  filesChanged,
                  message:
                    snapshots.length > 0
                      ? `${snapshots.length} turn snapshot(s) available for rewind.`
                      : "No turn snapshots available to rewind."
                }
              }

              let selector: RewindSelector = {
                kind: "steps",
                steps: req.steps !== undefined && req.steps > 0 ? Math.floor(req.steps) : 1
              }
              if (req.user_message_id !== undefined && req.user_message_id.trim().length > 0) {
                const targetId = req.user_message_id.trim()
                const matchedSnap = snapshots.find(
                  (snap) =>
                    snap.id === targetId ||
                    snap.userPromptUuid === targetId ||
                    `turn-${snap.turn}` === targetId
                )
                if (matchedSnap) {
                  selector = { kind: "turn-id", id: matchedSnap.id, turn: matchedSnap.turn }
                } else {
                  const turnMatch = /^turn[-_]?(\d+)$/i.exec(targetId)
                  if (turnMatch && turnMatch[1]) {
                    const parsedTurn = Number.parseInt(turnMatch[1], 10)
                    selector = { kind: "turn-id", id: targetId, turn: parsedTurn }
                  }
                }
              } else if (req.turn !== undefined && req.turn >= 0) {
                selector = { kind: "to-turn", turn: Math.floor(req.turn) }
              }

              const res = session.rewind({ selector, mode })
              return {
                ok: res.ok,
                canRewind: res.ok,
                mode: res.mode,
                rewoundTurns: res.rewoundTurns,
                restoredFiles: [...res.restoredFiles],
                removedFiles: [...res.removedFiles],
                filesChanged: [...res.restoredFiles, ...res.removedFiles],
                message: res.message,
                warnings: [...res.warnings]
              }
            }
          }
        })

        const inputStream = options.stdinStream ?? process.stdin
        streamReader = new StreamJsonInputReader({
          stream: inputStream,
          onControlRequest: (envelope) => {
            if (!controlChannel) return
            const task = controlChannel.handleControlRequest(envelope).finally(() => {
              inFlightControlTasks.delete(task)
            })
            inFlightControlTasks.add(task)
          },
          onControlResponse: (envelope) => {
            controlChannel?.handleControlResponse(envelope)
          },
          onParseError: (errorMsg, requestId) => {
            if (requestId && controlChannel) {
              controlChannel.emitParseErrorResponse(requestId, errorMsg)
            } else if (isStreamJson) {
              emitNdjson({
                schemaVersion: HEADLESS_SCHEMA_VERSION,
                type: "error",
                message: errorMsg,
                exitCode: 1
              })
            } else {
              writeStderr(`${errorMsg}\n`)
            }
          }
        })

        if (initialPrompt.trim().length > 0) {
          streamReader.enqueueUserPrompt(initialPrompt)
        }
        const firstUser = await streamReader.nextUserMessage(processAbort.signal)
        currentPrompt = firstUser?.prompt
      }

      const emitBudgetExceededAndReturn = (
        reason: "max_turns" | "max_budget_usd"
      ): number => {
        const { usage, estimatedCostUsd } = getCurrentUsageAndCost()
        const detail =
          reason === "max_turns"
            ? `Exceeded --max-turns limit (${turnsExecuted}/${maxTurnsCap}).`
            : `Exceeded --max-budget-usd limit ($${estimatedCostUsd.toFixed(6)} > $${maxBudgetUsdCap!.toFixed(6)}).`
        if (isStreamJson) {
          emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "budget_exceeded",
            reason,
            turns: turnsExecuted,
            ...(maxTurnsCap !== undefined ? { maxTurns: maxTurnsCap } : {}),
            estimatedCostUsd,
            ...(maxBudgetUsdCap !== undefined ? { maxBudgetUsd: maxBudgetUsdCap } : {})
          })
          emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "result",
            ok: false,
            exitCode: 1,
            sessionId: String(session.getSessionId()),
            text: lastTurnText,
            turns: turnsExecuted,
            usage,
            estimatedCostUsd,
            stopReason: reason,
            error: detail
          })
        } else if (isJsonEnvelope) {
          emitJsonEnvelope({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            ok: false,
            exitCode: 1,
            sessionId: String(session.getSessionId()),
            provider: endpoint.provider,
            model: endpoint.model,
            text: lastTurnText,
            turns: turnsExecuted,
            usage,
            estimatedCostUsd,
            stopReason: reason,
            error: detail
          })
        } else {
          writeStderr(`${detail}\n`)
        }
        return 1
      }

      const buildBidirectionalApprovalHandler = (
        turnSignal: AbortSignal
      ): ((request: ToolApprovalRequest) => Promise<ToolApprovalDecision>) | undefined => {
        if (!isBidirectional || !controlChannel) return undefined
        const channel = controlChannel
        return async (request: ToolApprovalRequest): Promise<ToolApprovalDecision> => {
          let parsedInput: unknown
          try {
            parsedInput = request.rawArgs.trim().length > 0 ? JSON.parse(request.rawArgs) : {}
          } catch {
            parsedInput = { rawArgs: request.rawArgs }
          }
          try {
            const response = await channel.sendControlRequest(
              {
                subtype: "can_use_tool",
                tool_name: request.toolName,
                input: parsedInput,
                raw_args: request.rawArgs,
                summary: request.summary,
                reason: request.reason
              },
              {
                timeoutMs: options.controlRequestTimeoutMs,
                signal: turnSignal
              }
            )
            return parseCanUseToolControlResponse(response)
          } catch {
            return "deny"
          }
        }
      }

      const pullNextBidirectionalPrompt = async (): Promise<string | undefined> => {
        if (!isBidirectional || !streamReader || processAbort.signal.aborted) {
          return undefined
        }
        const nextMsg = await streamReader.nextUserMessage(processAbort.signal)
        if (!nextMsg) return undefined
        session.getSyntheticOutputTool?.()?.resetValidatedOutput()
        return loadedJsonSchema ? formatPromptWithSchema(nextMsg.prompt) : nextMsg.prompt
      }

      while (currentPrompt !== undefined) {
        if (processAbort.signal.aborted) {
          break
        }

        // Non-interactive headless slash command & skill dispatch (`-p "/..."` or stream-json `user` "/...")
        if (
          options.allowSlashCommands !== false &&
          !options.goal &&
          !options.rsi &&
          currentPrompt.trim().startsWith("/")
        ) {
          const slashController = new AbortController()
          const onProcessAbortDuringSlash = (): void => slashController.abort()
          processAbort.signal.addEventListener("abort", onProcessAbortDuringSlash, { once: true })
          activeTurnAbort = slashController
          activeTurnInterruptedByControl = false

          const setManualCompactFlag = (
            session as unknown as Record<symbol, ((active: boolean) => void) | undefined>
          )[MANUAL_COMPACT_FLAG]

          let slashRes: HeadlessSlashDispatchResult
          try {
            setManualCompactFlag?.(true)
            slashRes = await dispatchHeadlessSlashCommand(session, currentPrompt, {
              cwd: effectiveCwd,
              mcpManager,
              fetchImpl: turnFetch,
              signal: slashController.signal,
              onApprovalRequest: buildBidirectionalApprovalHandler(slashController.signal),
              onCompactBoundary: (info) => {
                if (isStreamJson) {
                  eventEmitter.emitCompactBoundary(info)
                }
              }
            })
          } finally {
            setManualCompactFlag?.(false)
            activeTurnAbort = undefined
            processAbort.signal.removeEventListener("abort", onProcessAbortDuringSlash)
          }

          if (slashRes.kind === "prompt") {
            if (isStreamJson) {
              eventEmitter.emitSlashCommand({
                command: slashRes.command,
                args: slashRes.args,
                kind: "prompt",
                handled: true
              })
            }
            currentPrompt = loadedJsonSchema
              ? formatPromptWithSchema(slashRes.prompt)
              : slashRes.prompt
          } else if (slashRes.kind === "exit") {
            if (isStreamJson) {
              eventEmitter.emitSlashCommand({
                command: slashRes.command,
                args: slashRes.args,
                kind: "exit",
                handled: true
              })
            }
            currentPrompt = undefined
            break
          } else if (slashRes.kind === "output") {
            lastTurnText = slashRes.text
            if (isStreamJson) {
              eventEmitter.emitSlashCommand({
                command: slashRes.command,
                args: slashRes.args,
                kind: slashRes.actionKind,
                handled: slashRes.ok,
                text: slashRes.text
              })
            } else if (outputFormat === "text") {
              const stream = slashRes.ok ? writeStdout : writeStderr
              stream(slashRes.text.endsWith("\n") ? slashRes.text : `${slashRes.text}\n`)
            }
            if (isBidirectional) {
              currentPrompt = await pullNextBidirectionalPrompt()
              continue
            }
            const { usage, estimatedCostUsd } = getCurrentUsageAndCost()
            const activeEp = session.getEndpoint()
            if (isJsonEnvelope) {
              emitJsonEnvelope({
                schemaVersion: HEADLESS_SCHEMA_VERSION,
                ok: slashRes.ok,
                exitCode: slashRes.exitCode,
                sessionId: String(session.getSessionId()),
                provider: activeEp.provider,
                model: activeEp.model,
                text: slashRes.text,
                turns: turnsExecuted,
                usage,
                estimatedCostUsd,
                stopReason: slashRes.ok ? "slash_command" : "slash_command_error",
                ...(!slashRes.ok ? { error: slashRes.text } : {})
              })
            } else if (isStreamJson) {
              emitNdjson({
                schemaVersion: HEADLESS_SCHEMA_VERSION,
                type: "result",
                ok: slashRes.ok,
                exitCode: slashRes.exitCode,
                sessionId: String(session.getSessionId()),
                text: slashRes.text,
                turns: turnsExecuted,
                usage,
                estimatedCostUsd,
                stopReason: slashRes.ok ? "slash_command" : "slash_command_error",
                ...(!slashRes.ok ? { error: slashRes.text } : {})
              })
            }
            return slashRes.exitCode
          }
        }

        if (maxTurnsCap !== undefined && turnsExecuted >= maxTurnsCap) {
          return emitBudgetExceededAndReturn("max_turns")
        }

        const turnStartedAt = Date.now()
        const statsBefore = session.getStats()
        let turnText = ""
        turnsExecuted += 1
        writeCliDebugLog("turn", `turn #${turnsExecuted} start`, {
          headless: true,
          writeStderr
        })

        const perTurnAbort = new AbortController()
        const onProcessAbort = (): void => perTurnAbort.abort()
        if (processAbort.signal.aborted) {
          perTurnAbort.abort()
        } else {
          processAbort.signal.addEventListener("abort", onProcessAbort, { once: true })
        }
        activeTurnAbort = perTurnAbort
        activeTurnInterruptedByControl = false

        const exit = await Effect.runPromise(
          session
            .streamTurn(currentPrompt, {
              fetchImpl: turnFetch,
              signal: perTurnAbort.signal,
              onApprovalRequest: buildBidirectionalApprovalHandler(perTurnAbort.signal)
            })
            .pipe(
              Stream.runForEach((event: ChatTurnEvent) =>
                Effect.sync(() => {
                  if (ChatTurnEvent.guards.Delta(event)) {
                    turnText += event.text
                  } else if (ChatTurnEvent.guards.Done(event)) {
                    turnText = event.text
                  }
                  if (isStreamJson) {
                    eventEmitter.emitTurnEvent(event)
                    return
                  }
                  if (outputFormat === "text" && ChatTurnEvent.guards.Delta(event)) {
                    wroteText = true
                    writeStdout(event.text)
                  }
                })
              ),
              Effect.match({
                onSuccess: () => ({ ok: true as const }),
                onFailure: (error) => ({ ok: false as const, error })
              })
            )
        )

        activeTurnAbort = undefined
        processAbort.signal.removeEventListener("abort", onProcessAbort)
        lastTurnText = turnText

        // In bidirectional mode, a control_request `interrupt` aborts only the active turn
        // and keeps the session open for subsequent user prompts / control requests.
        if (isBidirectional && activeTurnInterruptedByControl && !processAbort.signal.aborted) {
          activeTurnInterruptedByControl = false
          if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "aborted",
              signal: "INTERRUPT",
              exitCode: 0
            })
          }
          currentPrompt = await pullNextBidirectionalPrompt()
          continue
        }

        if (receivedSignal !== undefined || processAbort.signal.aborted) {
          const code = receivedSignal ? SIGNAL_EXIT_CODES[receivedSignal] : 130
          const { usage, estimatedCostUsd } = getCurrentUsageAndCost()
          const activeEp = session.getEndpoint()
          if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "aborted",
              signal: receivedSignal ?? "ABORT",
              exitCode: code
            })
          } else if (isJsonEnvelope) {
            emitJsonEnvelope({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              ok: false,
              exitCode: code,
              sessionId: String(session.getSessionId()),
              provider: activeEp.provider,
              model: activeEp.model,
              text: lastTurnText,
              turns: turnsExecuted,
              usage,
              estimatedCostUsd,
              stopReason: "aborted",
              error: `Aborted (${receivedSignal ?? "ABORT"})`
            })
          } else {
            writeStderr(`\nAborted${receivedSignal ? ` (${receivedSignal})` : ""}.\n`)
          }
          return code
        }

        if (!exit.ok) {
          if (session.getGoalStore().getGoal()?.status === "active") {
            session.getGoalStore().setStatus("blocked")
          }
          if (session.getRsiStore().getLoop()?.status === "active") {
            session.getRsiStore().setStatus("blocked")
          }
          const { usage, estimatedCostUsd } = getCurrentUsageAndCost()
          if (isJsonEnvelope) {
            emitJsonEnvelope({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              ok: false,
              exitCode: 1,
              sessionId: String(session.getSessionId()),
              provider: endpoint.provider,
              model: endpoint.model,
              text: lastTurnText,
              turns: turnsExecuted,
              usage,
              estimatedCostUsd,
              stopReason: "error",
              error: exit.error.message
            })
          } else if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "error",
              message: exit.error.message,
              exitCode: 1
            })
          } else {
            writeStderr(`${exit.error.message}\n`)
          }
          return 1
        }

        if (outputFormat === "text" && wroteText) {
          writeStdout("\n")
          wroteText = false
        }

        // Check general --max-budget-usd ceiling after turn completes
        if (maxBudgetUsdCap !== undefined) {
          const { estimatedCostUsd } = getCurrentUsageAndCost()
          if (estimatedCostUsd > maxBudgetUsdCap) {
            return emitBudgetExceededAndReturn("max_budget_usd")
          }
        }

        const statsAfter = session.getStats()
        const tokensDelta =
          statsAfter.totalInputTokens +
          statsAfter.totalOutputTokens -
          (statsBefore.totalInputTokens + statsBefore.totalOutputTokens)
        const elapsedSeconds = Math.max(0, Math.round((Date.now() - turnStartedAt) / 1000))

        const nextStep = session.evaluatePostTurnContinuation({
          tokensDelta,
          elapsedSeconds,
          emptyResponse: turnText.trim().length === 0,
          wasInterrupted: false
        })

        if (nextStep.kind === "goal-continuation") {
          if (maxTurnsCap !== undefined && turnsExecuted >= maxTurnsCap) {
            return emitBudgetExceededAndReturn("max_turns")
          }
          if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "goal_continuation",
              turn: nextStep.goal.continuationTurns,
              goal: nextStep.goal
            })
          } else if (outputFormat === "text") {
            writeStderr(
              `[goal continuation #${nextStep.goal.continuationTurns} · ${nextStep.goal.tokensUsed.toLocaleString("en-US")} tok]\n`
            )
          }
          currentPrompt = nextStep.prompt
          continue
        }

        if (nextStep.kind === "goal-budget-wrapup") {
          if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "goal_budget_limited",
              goal: nextStep.goal
            })
          } else if (outputFormat === "text") {
            writeStderr(`[goal budget_limited — running wrap-up summary]\n`)
          }
          await Effect.runPromise(
            session.streamTurn(nextStep.prompt, { fetchImpl: turnFetch }).pipe(
              Stream.runForEach((event: ChatTurnEvent) =>
                Effect.sync(() => {
                  if (ChatTurnEvent.guards.Done(event)) {
                    lastTurnText = event.text
                  }
                  if (isStreamJson) {
                    eventEmitter.emitTurnEvent(event)
                    return
                  }
                  if (outputFormat === "text" && ChatTurnEvent.guards.Delta(event)) {
                    writeStdout(event.text)
                  }
                })
              ),
              Effect.ignore
            )
          )
          if (outputFormat === "text") writeStdout("\n")
          currentPrompt = await pullNextBidirectionalPrompt()
          continue
        }

        if (nextStep.kind === "rsi-continuation") {
          if (maxTurnsCap !== undefined && turnsExecuted >= maxTurnsCap) {
            return emitBudgetExceededAndReturn("max_turns")
          }
          if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "rsi_continuation",
              shift: nextStep.loop.shiftCount + 1,
              continuationTurn: nextStep.loop.continuationTurns,
              loop: nextStep.loop
            })
          } else if (outputFormat === "text") {
            writeStderr(
              `[rsi shift #${nextStep.loop.shiftCount + 1} · turn #${nextStep.loop.continuationTurns} · ${nextStep.loop.tokensUsed.toLocaleString("en-US")} tok]\n`
            )
          }
          currentPrompt = nextStep.prompt
          continue
        }

        if (nextStep.kind === "rsi-budget-wrapup") {
          if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "rsi_budget_limited",
              loop: nextStep.loop
            })
          } else if (outputFormat === "text") {
            writeStderr(`[rsi budget_limited — running wrap-up scorecard]\n`)
          }
          await Effect.runPromise(
            session.streamTurn(nextStep.prompt, { fetchImpl: turnFetch }).pipe(
              Stream.runForEach((event: ChatTurnEvent) =>
                Effect.sync(() => {
                  if (ChatTurnEvent.guards.Done(event)) {
                    lastTurnText = event.text
                  }
                  if (isStreamJson) {
                    eventEmitter.emitTurnEvent(event)
                    return
                  }
                  if (outputFormat === "text" && ChatTurnEvent.guards.Delta(event)) {
                    writeStdout(event.text)
                  }
                })
              ),
              Effect.ignore
            )
          )
          if (outputFormat === "text") writeStdout("\n")
          currentPrompt = await pullNextBidirectionalPrompt()
          continue
        }

        if (nextStep.kind === "persistent-followup") {
          if (maxTurnsCap !== undefined && turnsExecuted >= maxTurnsCap) {
            return emitBudgetExceededAndReturn("max_turns")
          }
          if (isStreamJson) {
            emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "persistent_followup"
            })
          } else if (outputFormat === "text") {
            writeStderr(`[persistent mode follow-up]\n`)
          }
          currentPrompt = nextStep.prompt
          continue
        }

        if (nextStep.kind === "stop") {
          const activeGoalObj = session.getGoalStore().getGoal()
          const activeRsiObj = session.getRsiStore().getLoop()
          const verifyObjective = activeGoalObj?.objective ?? activeRsiObj?.objective
          if (
            verifyObjective &&
            (activeGoalObj?.status === "complete" || activeRsiObj?.status === "complete")
          ) {
            const verification = await Effect.runPromise(
              session.evaluatePostTurnVerification({
                objective: verifyObjective,
                assistantReply: turnText,
                allowCommands: true,
                benchmarkCmd: activeRsiObj?.benchmarkCmd
              })
            )
            if (verification.shouldRepair && verification.repairPrompt) {
              if (maxTurnsCap !== undefined && turnsExecuted >= maxTurnsCap) {
                return emitBudgetExceededAndReturn("max_turns")
              }
              if (isStreamJson) {
                emitNdjson({
                  schemaVersion: HEADLESS_SCHEMA_VERSION,
                  type: "verification_repair",
                  failedCount: verification.failedRequirements.length,
                  verdict: verification.receipt.verdict
                })
              } else if (outputFormat === "text") {
                writeStderr(
                  `[system one verification: ${verification.failedRequirements.length} unmet requirement(s) — running 1 bounded repair pass]\n`
                )
              }
              currentPrompt = verification.repairPrompt
              continue
            }
          }

          // Validate structured output against --json-schema (preferring `synthetic_output` tool result,
          // falling back cleanly to assistant text JSON extraction + bounded repair retries).
          if (loadedJsonSchema) {
            const syntheticValidated = session.getSyntheticOutputTool?.()?.getLastValidatedOutput()
            const candidateResult:
              | { readonly ok: true; readonly value: unknown; readonly fromTool: boolean }
              | { readonly ok: false; readonly error: string } =
              syntheticValidated !== undefined
                ? { ok: true, value: syntheticValidated, fromTool: true }
                : (() => {
                    const extracted = extractJsonFromModelOutput(turnText)
                    return extracted.ok
                      ? { ok: true, value: extracted.value, fromTool: false }
                      : extracted
                  })()

            const validationErrors: ReadonlyArray<string> = candidateResult.ok
              ? validateJsonAgainstSchema(candidateResult.value, loadedJsonSchema.schema)
              : [candidateResult.error]

            if (validationErrors.length === 0 && candidateResult.ok) {
              structuredOutput = candidateResult.value
              if (candidateResult.fromTool && lastTurnText.trim().length === 0) {
                const serialized = JSON.stringify(candidateResult.value)
                lastTurnText = serialized
                if (outputFormat === "text") {
                  writeStdout(`${serialized}\n`)
                }
              }
            } else if (schemaRepairAttempts < maxSchemaRetries) {
              if (maxTurnsCap !== undefined && turnsExecuted >= maxTurnsCap) {
                return emitBudgetExceededAndReturn("max_turns")
              }
              schemaRepairAttempts += 1
              if (isStreamJson) {
                emitNdjson({
                  schemaVersion: HEADLESS_SCHEMA_VERSION,
                  type: "schema_repair",
                  attempt: schemaRepairAttempts,
                  maxAttempts: maxSchemaRetries,
                  errors: [...validationErrors]
                })
              } else if (outputFormat === "text") {
                writeStderr(
                  `[json-schema validation failed (retry ${schemaRepairAttempts}/${maxSchemaRetries}): ${validationErrors.join("; ")}]\n`
                )
              }
              currentPrompt =
                `Your previous response did not satisfy the required JSON Schema.\n` +
                `Validation errors:\n- ${validationErrors.join("\n- ")}\n\n` +
                `Return ONLY a valid JSON value matching this schema:\n${loadedJsonSchema.rawSchemaJson}`
              continue
            } else {
              const errMsg = `JSON Schema validation failed after ${schemaRepairAttempts} repair attempt(s): ${validationErrors.join("; ")}`
              const { usage, estimatedCostUsd } = getCurrentUsageAndCost()
              if (isJsonEnvelope) {
                emitJsonEnvelope({
                  schemaVersion: HEADLESS_SCHEMA_VERSION,
                  ok: false,
                  exitCode: 1,
                  sessionId: String(session.getSessionId()),
                  provider: endpoint.provider,
                  model: endpoint.model,
                  text: lastTurnText,
                  turns: turnsExecuted,
                  usage,
                  estimatedCostUsd,
                  stopReason: "schema_validation_failed",
                  error: errMsg
                })
              } else if (isStreamJson) {
                emitNdjson({
                  schemaVersion: HEADLESS_SCHEMA_VERSION,
                  type: "error",
                  message: errMsg,
                  exitCode: 1
                })
                emitNdjson({
                  schemaVersion: HEADLESS_SCHEMA_VERSION,
                  type: "result",
                  ok: false,
                  exitCode: 1,
                  sessionId: String(session.getSessionId()),
                  text: lastTurnText,
                  turns: turnsExecuted,
                  usage,
                  estimatedCostUsd,
                  stopReason: "schema_validation_failed",
                  error: errMsg
                })
              } else {
                writeStderr(`${errMsg}\n`)
              }
              return 1
            }
          }
        }

        if (isStreamJson && session.getGoalStore().getGoal()) {
          emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "goal_finished",
            reason: nextStep.reason,
            goal: session.getGoalStore().getGoal()
          })
        }
        if (isStreamJson && session.getRsiStore().getLoop()) {
          const finalLoop = session.getRsiStore().getLoop()!
          emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "rsi_finished",
            reason: nextStep.reason,
            loop: finalLoop,
            scorecard: formatRsiScorecard(finalLoop)
          })
        }
        currentPrompt = await pullNextBidirectionalPrompt()
      }

      if (inFlightControlTasks.size > 0) {
        await Promise.allSettled([...inFlightControlTasks])
      }

      if (isStreamJson) {
        const spans = session.getComponentSpans()
        if (spans.length > 0) {
          emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "policy_trace",
            policyManifestDigest: session.getPolicyManifest().manifestDigest,
            componentSpans: spans
          })
        }
      }

      if (receivedSignal !== undefined || processAbort.signal.aborted) {
        const code = receivedSignal ? SIGNAL_EXIT_CODES[receivedSignal] : 130
        const { usage, estimatedCostUsd } = getCurrentUsageAndCost()
        const activeEp = session.getEndpoint()
        if (isStreamJson) {
          emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "aborted",
            signal: receivedSignal ?? "ABORT",
            exitCode: code
          })
        } else if (isJsonEnvelope) {
          emitJsonEnvelope({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            ok: false,
            exitCode: code,
            sessionId: String(session.getSessionId()),
            provider: activeEp.provider,
            model: activeEp.model,
            text: lastTurnText,
            turns: turnsExecuted,
            usage,
            estimatedCostUsd,
            stopReason: "aborted",
            error: `Aborted (${receivedSignal ?? "ABORT"})`
          })
        } else {
          writeStderr(`\nAborted${receivedSignal ? ` (${receivedSignal})` : ""}.\n`)
        }
        return code
      }

      const { usage, estimatedCostUsd } = getCurrentUsageAndCost()
      const activeEp = session.getEndpoint()
      if (isJsonEnvelope) {
        emitJsonEnvelope({
          schemaVersion: HEADLESS_SCHEMA_VERSION,
          ok: true,
          exitCode: 0,
          sessionId: String(session.getSessionId()),
          provider: activeEp.provider,
          model: activeEp.model,
          text: lastTurnText,
          ...(structuredOutput !== undefined ? { structuredOutput } : {}),
          turns: turnsExecuted,
          usage,
          estimatedCostUsd,
          stopReason: "end_turn"
        })
      } else if (isStreamJson) {
        emitNdjson({
          schemaVersion: HEADLESS_SCHEMA_VERSION,
          type: "result",
          ok: true,
          exitCode: 0,
          sessionId: String(session.getSessionId()),
          text: lastTurnText,
          ...(structuredOutput !== undefined ? { structuredOutput } : {}),
          turns: turnsExecuted,
          usage,
          estimatedCostUsd,
          stopReason: "end_turn"
        })
      }

      return 0
    } finally {
      streamReader?.dispose()
      controlChannel?.dispose()
      detachObservers?.()
      try {
        transcript?.flushSync()
      } catch {
        // Best-effort transcript flush on exit
      }
      session.disposeLsp()
      try {
        mcpManager?.disconnectAll()
      } catch {
        // Best-effort MCP cleanup on exit
      }
      removeSignalHandlers?.()
      options.signal?.removeEventListener("abort", onExternalAbort)
    }
  } finally {
    stdoutGuard?.restore()
  }
}
