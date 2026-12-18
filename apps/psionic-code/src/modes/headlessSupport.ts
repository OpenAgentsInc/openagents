/**
 * Layer 8 — Headless support helpers: piped stdin & non-TTY auto-print detection,
 * `--json-schema` loading/extraction/validation, USD cost estimation, bidirectional
 * `StreamJsonInputReader` / `HeadlessControlChannel`, and session/fetch observers.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { StringDecoder } from "node:string_decoder"
import * as Effect from "effect/Effect"
import type { CompactionResult } from "../chat/compaction.ts"
import { parseAgentPermissionMode } from "../chat/permissions.ts"
import {
  computeRetryDelayMs,
  isRetryableHttpStatus,
  isRetryableNetworkError,
  parseRetryAfterMs
} from "../chat/provider.ts"
import type { ChatSession } from "../chat/session.ts"
import type { RewindMode, RewindSelector } from "../chat/turnSnapshots.ts"
import {
  matchesHookSpec,
  type HookDefinition,
  type HookEventPayload,
  type HookExecutionResult
} from "../hooks/schema.ts"
import type { McpManager } from "../mcp/client.ts"
import type { TaskState } from "../runtime/taskRuntime.ts"
import {
  DEFAULT_CONTROL_REQUEST_TIMEOUT_MS,
  HEADLESS_SCHEMA_VERSION,
  parseHeadlessStreamInputLine,
  type HeadlessControlRequestBody,
  type HeadlessControlRequestEnvelope,
  type HeadlessControlResponseBody,
  type HeadlessControlResponseEnvelope,
  type HeadlessEventEmitter,
  type HeadlessInputFormat,
  type HeadlessJsonResult,
  type HeadlessNdjsonEvent,
  type HeadlessOutputFormat,
  type HeadlessUsage,
  type HeadlessUserInputMessage
} from "./streamJsonProtocol.ts"
import { ServerConnection } from "@openagentsinc/agent/client/index.ts"
import { ChatTurnEvent } from "../chat/provider.ts"
import { getDaemonStateFilePath, resolveDefaultDaemonDir } from "../daemon/server.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"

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
 * Non-TTY piped stdin auto-print helper for CLI entry.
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

function describeJsonType(value: unknown): string {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  return typeof value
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
        errors.push(
          `${jsonPath}: value must match exactly one schema in oneOf (matched ${validCount})`
        )
      }
    }
  }

  return errors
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

  if (lower.startsWith("local/") || lower.startsWith("psionic/") || lower === "pq4a") {
    return 0
  } else if (lower.includes("helium")) {
    inputPerMillion = 0.45
    outputPerMillion = 1.8
  } else if (lower.includes("opus") || lower.includes("pro") || lower.includes("carbon")) {
    inputPerMillion = 5.0
    outputPerMillion = 25.0
  } else if (lower.includes("flash") || lower.includes("mini") || lower.includes("haiku")) {
    inputPerMillion = 0.5
    outputPerMillion = 2.0
  } else if (lower.includes("pq4a")) {
    inputPerMillion = 0.0216
    outputPerMillion = 0.1296
  }

  const safeIn = Math.max(0, Number.isFinite(inputTokens) ? inputTokens : 0)
  const safeOut = Math.max(0, Number.isFinite(outputTokens) ? outputTokens : 0)
  const usd = (safeIn / 1_000_000) * inputPerMillion + (safeOut / 1_000_000) * outputPerMillion
  return Math.round(usd * 1_000_000_000) / 1_000_000_000
}

// --- Bidirectional NDJSON Input Reader & Control Channel ---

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

// --- Session Observers & Observing Fetch for Extended NDJSON Events ---

export interface HeadlessSessionObserversHandle {
  readonly detach: () => void
  readonly setManualCompact: (active: boolean) => void
}

export function attachHeadlessSessionObservers(
  session: ChatSession,
  emitter: HeadlessEventEmitter
): HeadlessSessionObserversHandle {
  const cleanups: Array<() => void> = []

  // 1. TaskRuntime observer (`task_started` / `task_progress` / `task_notification`)
  const taskRuntime = session.getTaskRuntime()
  const seenTasks = new Map<string, { status: TaskState["status"]; outputOffset: number }>()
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

  return {
    setManualCompact: (active: boolean) => {
      inManualSlashCompact = active
    },
    detach: () => {
      for (let i = cleanups.length - 1; i >= 0; i -= 1) {
        try {
          cleanups[i]!()
        } catch {
          // Best-effort observer cleanup
        }
      }
    }
  }
}

export function createObservingFetch(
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

export function createSessionControlHandlers(options: {
  readonly session: ChatSession
  readonly mcpManager?: McpManager | undefined
  readonly onInterrupt: () => { readonly interrupted: boolean; readonly hadActiveTurn: boolean }
}): HeadlessControlHandlers {
  const { session, mcpManager, onInterrupt } = options
  return {
    onInterrupt,
    onCanUseTool: (req) => {
      const rawArgs = req.raw_args ?? (req.input !== undefined ? JSON.stringify(req.input) : "{}")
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
      return { model: session.getEndpoint().model, previousModel }
    },
    onSetPermissionMode: (rawMode) => {
      const parsedMode = parseAgentPermissionMode(rawMode)
      if (!parsedMode) {
        throw new Error(
          `Invalid permission mode '${rawMode}'. Expected auto, ask, manual, acceptEdits, dontAsk, or bypassPermissions.`
        )
      }
      const previousMode = session.getPermissionMode()
      session.setPermissionMode(parsedMode)
      return { mode: session.getPermissionMode(), previousMode }
    },
    onMcpStatus: () => {
      const servers = (mcpManager?.listServers() ?? []).map((s) => ({
        name: s.spec.name,
        status: s.status,
        transport: s.spec.transport,
        toolCount: s.tools.length,
        ...(s.error !== undefined ? { error: s.error } : {})
      }))
      return { servers, toolCount: mcpManager ? mcpManager.getWorkspaceTools().length : 0 }
    },
    onRewindFiles: (req) => {
      const rewindMode: RewindMode = req.mode ?? "code-only"
      const snapshots = session.getTurnSnapshots().listTurns()
      if (req.dry_run) {
        const filesChanged = Array.from(
          new Set(snapshots.flatMap((snap) => Object.keys(snap.files)))
        )
        return {
          canRewind: snapshots.length > 0,
          dryRun: true,
          mode: rewindMode,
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
          if (turnMatch?.[1]) {
            selector = { kind: "turn-id", id: targetId, turn: Number.parseInt(turnMatch[1], 10) }
          }
        }
      } else if (req.turn !== undefined && req.turn >= 0) {
        selector = { kind: "to-turn", turn: Math.floor(req.turn) }
      }

      const res = session.rewind({ selector, mode: rewindMode })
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
}

export interface DaemonHeadlessTurnDispatchOptions {
  readonly prompt: string
  readonly cwd: string
  readonly server?: string | undefined
  readonly token?: string | undefined
  readonly standalone?: boolean | undefined
  readonly serviceFile?: string | undefined
  readonly daemonDir?: string | undefined
  readonly sessionId?: string | undefined
  readonly resumeSessionId?: string | undefined
  readonly model?: string | undefined
  readonly baseUrl?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly permissionMode?: string | undefined
  readonly reasoningEffort?: string | undefined
  readonly outputFormat: HeadlessOutputFormat
  readonly eventEmitter: HeadlessEventEmitter
  readonly emitNdjson: (event: HeadlessNdjsonEvent) => void
  readonly emitJsonEnvelope: (envelope: HeadlessJsonResult) => void
  readonly writeStdout: (chunk: string) => void
  readonly writeStderr: (chunk: string) => void
  readonly estimateCost: (inputTokens: number, outputTokens: number, model: string) => number
  readonly signal?: AbortSignal | undefined
}

/**
 * Resolves `ServerConnection.resolve({ autostart: false, server, standalone })` for `-p`.
 * Returns `{ handled: false }` when no external daemon is attached (`inProcess === true`),
 * allowing the caller to run the full in-process headless spine with zero TCP sockets.
 */
export async function tryRunAttachedDaemonHeadlessTurn(
  opts: DaemonHeadlessTurnDispatchOptions
): Promise<{ readonly handled: true; readonly exitCode: number } | { readonly handled: false }> {
  if (opts.standalone === true) {
    return { handled: false }
  }
  const serviceFile =
    opts.serviceFile ??
    getDaemonStateFilePath(opts.daemonDir ?? resolveDefaultDaemonDir())

  const outcome = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const resolved = yield* ServerConnection.resolve({
          autostart: false,
          server: opts.server,
          token: opts.token,
          standalone: false,
          serviceFile,
          directory: opts.cwd,
          version: PSIONIC_CODE_VERSION
        })

        if (resolved.inProcess) {
          return { handled: false as const }
        }

        const client = resolved.client
        const created = yield* client.createSession({
          sessionID: opts.sessionId,
          resumeSessionID: opts.resumeSessionId,
          cwd: opts.cwd,
          model: opts.model,
          baseUrl: opts.baseUrl,
          systemPrompt: opts.systemPrompt,
          permissionMode: opts.permissionMode,
          reasoningEffort: opts.reasoningEffort
        })

        if (opts.outputFormat === "stream-json") {
          opts.emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "session",
            sessionId: created.id,
            provider: created.provider,
            model: created.model,
            subagentModel: "inherit",
            subagentEffort: "inherit",
            persistentMode: false,
            goal: null,
            rsi: null,
            baseUrl: created.baseUrl,
            reasoningEffort: (opts.reasoningEffort as "medium") ?? "medium",
            policyManifestDigest: "daemon",
            workspaceTrusted: true
          })
        }

        const logAbort = new AbortController()
        const onExternalAbort = (): void => {
          logAbort.abort()
          Effect.runFork(client.abort(created.id, { reason: "user", stopSession: false }).pipe(Effect.ignore))
        }
        opts.signal?.addEventListener("abort", onExternalAbort, { once: true })

        let turnText = ""
        let wroteText = false
        let turnError: string | undefined
        let wasAborted = false

        yield* client.prompt(created.id, { prompt: opts.prompt })

        const { Stream } = yield* Effect.promise(() => import("effect"))
        yield* client
          .followSessionLog(created.id, {
            afterSeq: created.latestSeq,
            follow: true,
            signal: logAbort.signal
          })
          .pipe(
            Stream.runForEach((entry) =>
              Effect.gen(function* () {
                if (entry.type === "approval_required" && entry.approval) {
                  // Non-interactive -p attached to daemon fails closed on unapproved prompts
                  yield* client
                    .settleApproval(created.id, entry.approval.approvalID, {
                      decision: "deny",
                      source: "headless-print"
                    })
                    .pipe(Effect.ignore)
                  return
                }
                if (entry.type === "turn_event" && entry.event !== undefined) {
                  const ev = entry.event as ChatTurnEvent
                  if (ChatTurnEvent.guards.Delta(ev)) {
                    turnText += ev.text
                    if (opts.outputFormat === "text") {
                      wroteText = true
                      opts.writeStdout(ev.text)
                    }
                  } else if (ChatTurnEvent.guards.Done(ev)) {
                    turnText = ev.text
                  }
                  if (opts.outputFormat === "stream-json") {
                    opts.eventEmitter.emitTurnEvent(ev)
                  }
                  return
                }
                if (entry.type === "turn_aborted") {
                  wasAborted = true
                  logAbort.abort()
                  return
                }
                if (entry.type === "turn_error") {
                  turnError = entry.error ?? "Daemon turn failed"
                  logAbort.abort()
                  return
                }
                if (entry.type === "turn_complete") {
                  logAbort.abort()
                }
              })
            ),
            Effect.ensuring(
              Effect.sync(() => {
                opts.signal?.removeEventListener("abort", onExternalAbort)
              })
            )
          )

        if (opts.outputFormat === "text" && wroteText) {
          opts.writeStdout("\n")
        }

        const after = yield* client.getSession(created.id)
        const usage: HeadlessUsage = {
          inputTokens: after.totalInputTokens,
          outputTokens: after.totalOutputTokens,
          totalTokens: after.totalInputTokens + after.totalOutputTokens
        }
        const estimatedCostUsd = opts.estimateCost(
          usage.inputTokens,
          usage.outputTokens,
          after.model
        )

        if (wasAborted || opts.signal?.aborted) {
          if (opts.outputFormat === "stream-json") {
            opts.emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "aborted",
              signal: "ABORT",
              exitCode: 130
            })
          } else if (opts.outputFormat === "json") {
            opts.emitJsonEnvelope({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              ok: false,
              exitCode: 130,
              sessionId: created.id,
              provider: after.provider,
              model: after.model,
              text: turnText,
              turns: 1,
              usage,
              estimatedCostUsd,
              stopReason: "aborted",
              error: "Aborted (ABORT)"
            })
          }
          return { handled: true as const, exitCode: 130 }
        }

        if (turnError) {
          if (opts.outputFormat === "stream-json") {
            opts.emitNdjson({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              type: "error",
              message: turnError,
              exitCode: 1
            })
          } else if (opts.outputFormat === "json") {
            opts.emitJsonEnvelope({
              schemaVersion: HEADLESS_SCHEMA_VERSION,
              ok: false,
              exitCode: 1,
              sessionId: created.id,
              provider: after.provider,
              model: after.model,
              text: turnText,
              turns: 1,
              usage,
              estimatedCostUsd,
              stopReason: "error",
              error: turnError
            })
          } else {
            opts.writeStderr(`${turnError}\n`)
          }
          return { handled: true as const, exitCode: 1 }
        }

        if (opts.outputFormat === "json") {
          opts.emitJsonEnvelope({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            ok: true,
            exitCode: 0,
            sessionId: created.id,
            provider: after.provider,
            model: after.model,
            text: turnText,
            turns: 1,
            usage,
            estimatedCostUsd,
            stopReason: "end_turn"
          })
        } else if (opts.outputFormat === "stream-json") {
          opts.emitNdjson({
            schemaVersion: HEADLESS_SCHEMA_VERSION,
            type: "result",
            ok: true,
            exitCode: 0,
            sessionId: created.id,
            text: turnText,
            turns: 1,
            usage,
            estimatedCostUsd,
            stopReason: "end_turn"
          })
        }

        return { handled: true as const, exitCode: 0 }
      })
    ).pipe(
      Effect.match({
        onSuccess: (res) => ({ ok: true as const, res }),
        onFailure: (error) => ({ ok: false as const, error })
      })
    )
  )

  if (!outcome.ok) {
    const code = outcome.error._tag === "NonLoopbackForbiddenError" ? 2 : 1
    if (opts.outputFormat === "json") {
      opts.emitJsonEnvelope({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        ok: false,
        exitCode: code,
        sessionId: "",
        provider: "",
        model: opts.model ?? "",
        text: "",
        turns: 0,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        estimatedCostUsd: 0,
        stopReason: "error",
        error: outcome.error.message
      })
    } else if (opts.outputFormat === "stream-json") {
      opts.emitNdjson({
        schemaVersion: HEADLESS_SCHEMA_VERSION,
        type: "error",
        message: outcome.error.message,
        exitCode: code
      })
    } else {
      opts.writeStderr(`${outcome.error.message}\n`)
    }
    return { handled: true, exitCode: code }
  }

  return outcome.res
}
