/**
 * Layer 8 — Headless streaming print mode (`psionic-code -p "..." [--output-format=text|json|stream-json]`)
 * with piped stdin support, strict NDJSON wire hygiene (`ndjsonSafeStringify` + `installStdoutGuard`),
 * versioned Effect `Schema` NDJSON events, `--json-schema` validation & bounded repair retries,
 * general `--max-turns` / `--max-budget-usd` caps, and autonomous `/goal` & `/persistent` loops.
 *
 * Runs cleanly under both Node 24+ and Bun 1.4+ without importing `@opentui/core`.
 */
import fs from "node:fs"
import path from "node:path"
import util from "node:util"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import type { AgentPermissionMode } from "../chat/permissions.ts"
import {
  DEFAULT_DECODER_HARNESS_PROFILE,
  DEFAULT_REASONING_EFFORT,
  ReasoningEffortProfile,
  readStoredPreferences,
  type DecoderHarnessProfile
} from "../chat/preferences.ts"
import { ChatTurnEvent, resolveChatSelection, type ExecutionMode } from "../chat/provider.ts"
import type { DecisionGateSettings } from "../chat/decisionGate.ts"
import { buildRsiStartPrompt, formatRsiScorecard } from "../chat/rsiMode.ts"
import { ChatSession } from "../chat/session.ts"
import { McpManager } from "../mcp/client.ts"
import {
  SIGNAL_EXIT_CODES,
  ShutdownCoordinator,
  type ShutdownSignal
} from "../runtime/shutdown.ts"
import { resolveWorkspaceTrustGate } from "../runtime/trust.ts"
import { loadPolicyManifestFile, type PolicyManifest } from "../systemone/manifest.ts"
import { WORKFLOW_TOOL_NAME } from "../tools/workflowTool.ts"
import { parseWorkflowPhaseProgressDetail } from "../workflows/runner.ts"

export const HEADLESS_SCHEMA_VERSION = "psionic.headless.v1" as const

export const HeadlessOutputFormatSchema = Schema.Literals(["text", "json", "stream-json"])
export type HeadlessOutputFormat = typeof HeadlessOutputFormatSchema.Type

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

// --- Piped Stdin Support ---

export const DEFAULT_STDIN_READINESS_TIMEOUT_MS = 200
export const DEFAULT_MAX_STDIN_BYTES = 4 * 1024 * 1024

export interface ReadPipedStdinOptions {
  readonly stream?: NodeJS.ReadableStream | undefined
  readonly isTTY?: boolean | undefined
  readonly readinessTimeoutMs?: number | undefined
  readonly maxBytes?: number | undefined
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

  return new Promise<string | undefined>((resolve) => {
    const chunks: Array<Buffer> = []
    let totalBytes = 0
    let receivedData = false
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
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

    timer = setTimeout(() => {
      if (!receivedData) {
        ;(stream as Partial<NodeJS.ReadStream>).pause?.()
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

function emitChatTurnEventNdjson(
  event: ChatTurnEvent,
  emit: (payload: HeadlessNdjsonEvent) => void
): void {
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

export interface HeadlessRunOptions {
  readonly prompt: string
  /** Optional piped stdin text to combine with `prompt`. */
  readonly stdinText?: string | undefined
  /** Optional readable stream to read piped stdin from when `stdinText` is not supplied. */
  readonly stdinStream?: NodeJS.ReadableStream | undefined
  /** Bounded readiness peek timeout in ms for `stdinStream` (default: 200ms). */
  readonly stdinReadinessTimeoutMs?: number | undefined
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly subagentModel?: string | undefined
  readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined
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
  const outputFormat: HeadlessOutputFormat =
    options.outputFormat ?? (options.json ? "stream-json" : "text")
  const isStreamJson = outputFormat === "stream-json"
  const isJsonEnvelope = outputFormat === "json"
  const isMachineOutput = isStreamJson || isJsonEnvelope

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

  const emitJsonEnvelope = (envelope: HeadlessJsonResult): void => {
    writeStdout(`${ndjsonSafeStringify(envelope)}\n`)
  }

  try {
    const effectiveCwd = options.cwd ?? process.cwd()

    let stdinText = options.stdinText
    if (stdinText === undefined && options.stdinStream !== undefined) {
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

    const session = new ChatSession(
      endpoint,
      options.systemPrompt,
      catalog,
      mode,
      cloudAuth,
      undefined,
      effectiveCwd,
      undefined,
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
        headless: true
      }
    )

    const computeCostUsd = (inputTokens: number, outputTokens: number): number =>
      options.estimateCostUsd
        ? options.estimateCostUsd({
            inputTokens,
            outputTokens,
            model: endpoint.model
          })
        : estimateUsageCostUsd(inputTokens, outputTokens, endpoint.model)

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

    if (loadedJsonSchema) {
      initialPrompt = `${initialPrompt}\n\nRespond ONLY with a single valid JSON value conforming strictly to this JSON Schema (no markdown fences or commentary):\n${loadedJsonSchema.rawSchemaJson}`
    }

    const turnAbort = new AbortController()
    let receivedSignal: ShutdownSignal | undefined
    const onExternalAbort = (): void => {
      turnAbort.abort()
    }
    if (options.signal) {
      if (options.signal.aborted) {
        turnAbort.abort()
      } else {
        options.signal.addEventListener("abort", onExternalAbort, { once: true })
      }
    }
    const shutdownCoordinator = new ShutdownCoordinator({ timeoutMs: 2_500 })
    shutdownCoordinator.register("headless-abort", () => {
      turnAbort.abort()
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
            turnAbort.abort()
          })
        : undefined

    let currentPrompt: string | undefined = initialPrompt
    let wroteText = false
    let turnsExecuted = 0
    let lastTurnText = ""
    let structuredOutput: unknown = undefined
    let schemaRepairAttempts = 0
    const maxSchemaRetries = Math.max(0, Math.floor(options.maxSchemaRetries ?? 2))

    try {
      const connectedMcpServers: Array<string> = []
      if (mcpManager) {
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
          ...(mcpManager
            ? {
                mcpServers: connectedMcpServers,
                mcpToolCount: mcpManager.getWorkspaceTools().length
              }
            : {})
        })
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

      while (currentPrompt !== undefined) {
        if (turnAbort.signal.aborted) {
          break
        }
        if (maxTurnsCap !== undefined && turnsExecuted >= maxTurnsCap) {
          return emitBudgetExceededAndReturn("max_turns")
        }

        const turnStartedAt = Date.now()
        const statsBefore = session.getStats()
        let turnText = ""
        turnsExecuted += 1

        const exit = await Effect.runPromise(
          session
            .streamTurn(currentPrompt, {
              fetchImpl: options.fetchImpl,
              signal: turnAbort.signal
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
                    emitChatTurnEventNdjson(event, emitNdjson)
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

        lastTurnText = turnText

        if (receivedSignal !== undefined || turnAbort.signal.aborted) {
          const code = receivedSignal ? SIGNAL_EXIT_CODES[receivedSignal] : 130
          const { usage, estimatedCostUsd } = getCurrentUsageAndCost()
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
              provider: endpoint.provider,
              model: endpoint.model,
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
            session.streamTurn(nextStep.prompt, { fetchImpl: options.fetchImpl }).pipe(
              Stream.runForEach((event: ChatTurnEvent) =>
                Effect.sync(() => {
                  if (ChatTurnEvent.guards.Done(event)) {
                    lastTurnText = event.text
                  }
                  if (isStreamJson) {
                    emitChatTurnEventNdjson(event, emitNdjson)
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
          currentPrompt = undefined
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
            session.streamTurn(nextStep.prompt, { fetchImpl: options.fetchImpl }).pipe(
              Stream.runForEach((event: ChatTurnEvent) =>
                Effect.sync(() => {
                  if (ChatTurnEvent.guards.Done(event)) {
                    lastTurnText = event.text
                  }
                  if (isStreamJson) {
                    emitChatTurnEventNdjson(event, emitNdjson)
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
          currentPrompt = undefined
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

          // Validate structured output against --json-schema with bounded repair retries
          if (loadedJsonSchema) {
            const extracted = extractJsonFromModelOutput(turnText)
            const validationErrors: ReadonlyArray<string> = extracted.ok
              ? validateJsonAgainstSchema(extracted.value, loadedJsonSchema.schema)
              : [extracted.error]

            if (validationErrors.length === 0 && extracted.ok) {
              structuredOutput = extracted.value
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
        currentPrompt = undefined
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

      if (receivedSignal !== undefined || turnAbort.signal.aborted) {
        const code = receivedSignal ? SIGNAL_EXIT_CODES[receivedSignal] : 130
        const { usage, estimatedCostUsd } = getCurrentUsageAndCost()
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
            provider: endpoint.provider,
            model: endpoint.model,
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
      if (isJsonEnvelope) {
        emitJsonEnvelope({
          schemaVersion: HEADLESS_SCHEMA_VERSION,
          ok: true,
          exitCode: 0,
          sessionId: String(session.getSessionId()),
          provider: endpoint.provider,
          model: endpoint.model,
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
