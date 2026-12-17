/**
 * Deterministic local-Psionic (`http://127.0.0.1:8093/v1`) SSE & JSON completion driver
 * for `SimulationNetwork`.
 *
 * Adapted from `anomalyco/opencode` (`packages/simulation/src/backend/{openai,simulated-provider}.ts`, MIT)
 * and tailored strictly to OpenAgents local PQ4A (`psionic-qwen4-serve`, `0` cloud URLs):
 * - OpenAI Chat Completions SSE (`content`, `reasoning_content`, `tool_calls`, `usage`, `psionic_metrics`)
 * - `: oa-status {...}` prefill/KV-cache progress SSE comments
 * - Inline `<think>...</think>` reasoning spans split across chunk boundaries
 * - Qwen4 `<tool_call><function=...>...</tool_call>` XML split across arbitrary chunk/byte boundaries
 * - HTTP 529 / 503 overload responses & mid-stream `overloaded_error` failover
 * - Mid-stream transport disconnects (truncated stream without `[DONE]`)
 */
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { HttpClientError, HttpClientResponse } from "effect/http"
import {
  decodeRequestBodyText,
  extractRequestHeaders,
  json as staticJsonRoute,
  type Route
} from "./simulationNetwork.ts"

export const DEFAULT_PSIONIC_BASE_URL = "http://127.0.0.1:8093/v1" as const
export const DEFAULT_PSIONIC_MODEL_ID = "local/pq4a" as const
export const CHAT_COMPLETIONS_PATH = "/chat/completions" as const
export const PREFIX_PREWARM_PATH = "/prefix-prewarm" as const
export const WORKSPACE_CONTEXT_PATH = "/workspace-context" as const
export const MODELS_PATH = "/models" as const

export class PsionicProviderDisconnectedError extends Schema.TaggedError<PsionicProviderDisconnectedError>()(
  "SimulatedPsionicSse.PsionicProviderDisconnectedError",
  {
    message: Schema.String
  }
) {}

export type PsionicFinishReason = "stop" | "tool-calls" | "length" | "content-filter"

export type PsionicSseEvent =
  | { readonly type: "textDelta"; readonly text: string }
  | { readonly type: "reasoningDelta"; readonly text: string }
  | {
      readonly type: "thinkBlock"
      readonly thinking: string
      readonly afterText?: string | undefined
      readonly chunkSize?: number | undefined
    }
  | {
      readonly type: "toolInputStart"
      readonly index: number
      readonly id: string
      readonly name: string
    }
  | {
      readonly type: "toolInputDelta"
      readonly index: number
      readonly text: string
    }
  | {
      readonly type: "toolCall"
      readonly index: number
      readonly id: string
      readonly name: string
      readonly input: Readonly<Record<string, unknown>> | string
    }
  | {
      readonly type: "xmlToolCall"
      readonly name: string
      readonly parameters: Readonly<Record<string, unknown>>
      readonly leadingText?: string | undefined
      readonly chunkSize?: number | undefined
      readonly splitPoints?: ReadonlyArray<number> | undefined
    }
  | {
      readonly type: "oaStatus"
      readonly phase: string
      readonly detail?: string | undefined
      readonly promptTokens?: number | undefined
      readonly cachedTokens?: number | undefined
      readonly prefillDone?: number | undefined
      readonly prefillTotal?: number | undefined
      readonly prefillTps?: number | undefined
    }
  | {
      readonly type: "usage"
      readonly promptTokens: number
      readonly completionTokens: number
      readonly cachedTokens?: number | undefined
      readonly decodeTokPerSec?: number | undefined
      readonly ttftMs?: number | undefined
      readonly avgAccept?: number | undefined
    }
  | {
      readonly type: "streamError"
      readonly message: string
      readonly status?: number | undefined
      readonly errorType?: string | undefined
    }
  | { readonly type: "raw"; readonly chunk: unknown }
  | { readonly type: "rawSse"; readonly text: string }
  | { readonly type: "finish"; readonly reason: PsionicFinishReason }
  | { readonly type: "disconnect"; readonly message?: string | undefined }

export type PsionicScriptedResponse =
  | {
      readonly kind: "sse"
      readonly events: ReadonlyArray<PsionicSseEvent>
      readonly status?: number | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
      /** Optional byte-level chunk size splitting raw SSE frames across `Uint8Array` boundaries. */
      readonly byteChunkSize?: number | undefined
      /** Omit trailing `data: [DONE]\n\n` (e.g. silent EOF truncation). */
      readonly omitDone?: boolean | undefined
    }
  | {
      readonly kind: "httpError"
      readonly status: number
      readonly body?: string | Readonly<Record<string, unknown>> | undefined
      readonly retryAfter?: string | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
    }
  | {
      readonly kind: "json"
      readonly body: Readonly<Record<string, unknown>>
      readonly status?: number | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
    }
  | {
      readonly kind: "networkError"
      readonly message: string
      readonly code?: string | undefined
    }

export interface ParsedPsionicChatBody {
  readonly model?: string | undefined
  readonly stream?: boolean | undefined
  readonly messages: ReadonlyArray<Record<string, unknown>>
  readonly tools?: ReadonlyArray<Record<string, unknown>> | undefined
  readonly [key: string]: unknown
}

export interface RecordedPsionicRequest {
  readonly seq: number
  readonly url: string
  readonly path: string
  readonly method: string
  readonly headers: Readonly<Record<string, string>>
  readonly rawBody: string
  readonly body: ParsedPsionicChatBody
}

export type PsionicResponseHandler = (
  request: RecordedPsionicRequest
) => PsionicScriptedResponse

export type PsionicQueueEntry = PsionicScriptedResponse | PsionicResponseHandler

const encoder = new TextEncoder()
const decodeBodyEffect = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))

const FINISH_REASON_WIRE: Readonly<Record<PsionicFinishReason, string>> = {
  stop: "stop",
  "tool-calls": "tool_calls",
  length: "length",
  "content-filter": "content_filter"
}

export function formatQwen4XmlToolCall(
  name: string,
  parameters: Readonly<Record<string, unknown>>
): string {
  const paramLines: Array<string> = []
  for (const [key, val] of Object.entries(parameters)) {
    const serialized =
      typeof val === "string"
        ? val
        : typeof val === "number" || typeof val === "boolean"
          ? String(val)
          : JSON.stringify(val)
    paramLines.push(`<parameter=${key}>\n${serialized}\n</parameter>`)
  }
  const inner =
    paramLines.length > 0
      ? `<function=${name}>\n${paramLines.join("\n")}\n</function>`
      : `<function=${name}>\n</function>`
  return `<tool_call>\n${inner}\n</tool_call>`
}

export function splitStringIntoChunks(
  text: string,
  options?: {
    readonly chunkSize?: number | undefined
    readonly splitPoints?: ReadonlyArray<number> | undefined
  }
): ReadonlyArray<string> {
  if (text.length === 0) return []
  if (options?.splitPoints && options.splitPoints.length > 0) {
    const sorted = [...new Set(options.splitPoints)]
      .filter((n) => Number.isInteger(n) && n > 0 && n < text.length)
      .sort((a, b) => a - b)
    const parts: Array<string> = []
    let cursor = 0
    for (const pt of sorted) {
      parts.push(text.slice(cursor, pt))
      cursor = pt
    }
    if (cursor < text.length) {
      parts.push(text.slice(cursor))
    }
    return parts
  }
  const chunkSize = options?.chunkSize
  if (chunkSize === undefined || !Number.isFinite(chunkSize) || chunkSize <= 0 || chunkSize >= text.length) {
    return [text]
  }
  const step = Math.max(1, Math.floor(chunkSize))
  const parts: Array<string> = []
  for (let i = 0; i < text.length; i += step) {
    parts.push(text.slice(i, i + step))
  }
  return parts
}

function splitBytesIntoChunks(bytes: Uint8Array, chunkSize: number | undefined): ReadonlyArray<Uint8Array> {
  if (!chunkSize || !Number.isFinite(chunkSize) || chunkSize <= 0 || bytes.byteLength <= chunkSize) {
    return [bytes]
  }
  const step = Math.max(1, Math.floor(chunkSize))
  const out: Array<Uint8Array> = []
  for (let offset = 0; offset < bytes.byteLength; offset += step) {
    out.push(bytes.subarray(offset, Math.min(bytes.byteLength, offset + step)))
  }
  return out
}

function encodeSseData(payload: unknown): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)
}

function encodeEventFrames(event: Exclude<PsionicSseEvent, { readonly type: "disconnect" }>): ReadonlyArray<Uint8Array> {
  switch (event.type) {
    case "textDelta":
      return [encodeSseData({ choices: [{ index: 0, delta: { content: event.text }, finish_reason: null }] })]

    case "reasoningDelta":
      return [
        encodeSseData({
          choices: [{ index: 0, delta: { reasoning_content: event.text }, finish_reason: null }]
        })
      ]

    case "thinkBlock": {
      const combined = `<think>${event.thinking}</think>${event.afterText ?? ""}`
      const slices = splitStringIntoChunks(combined, { chunkSize: event.chunkSize ?? 9 })
      return slices.map((slice) =>
        encodeSseData({ choices: [{ index: 0, delta: { content: slice }, finish_reason: null }] })
      )
    }

    case "toolInputStart":
      return [
        encodeSseData({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: event.index,
                    id: event.id,
                    type: "function",
                    function: { name: event.name, arguments: "" }
                  }
                ]
              },
              finish_reason: null
            }
          ]
        })
      ]

    case "toolInputDelta":
      return [
        encodeSseData({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: event.index,
                    function: { arguments: event.text }
                  }
                ]
              },
              finish_reason: null
            }
          ]
        })
      ]

    case "toolCall": {
      const argStr =
        typeof event.input === "string" ? event.input : JSON.stringify(event.input)
      return [
        encodeSseData({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: event.index,
                    id: event.id,
                    type: "function",
                    function: { name: event.name, arguments: argStr }
                  }
                ]
              },
              finish_reason: null
            }
          ]
        })
      ]
    }

    case "xmlToolCall": {
      const xml = formatQwen4XmlToolCall(event.name, event.parameters)
      const fullText = event.leadingText ? `${event.leadingText}\n${xml}` : xml
      const slices = splitStringIntoChunks(fullText, {
        chunkSize: event.chunkSize ?? 11,
        splitPoints: event.splitPoints
      })
      return slices.map((slice) =>
        encodeSseData({ choices: [{ index: 0, delta: { content: slice }, finish_reason: null }] })
      )
    }

    case "oaStatus": {
      const statusObj: Record<string, unknown> = { phase: event.phase }
      if (event.detail !== undefined) statusObj["detail"] = event.detail
      if (event.promptTokens !== undefined) statusObj["prompt_tokens"] = event.promptTokens
      if (event.cachedTokens !== undefined) statusObj["cached_tokens"] = event.cachedTokens
      if (event.prefillDone !== undefined) statusObj["prefill_done"] = event.prefillDone
      if (event.prefillTotal !== undefined) statusObj["prefill_total"] = event.prefillTotal
      if (event.prefillTps !== undefined) statusObj["prefill_tps"] = event.prefillTps
      return [encoder.encode(`: oa-status ${JSON.stringify(statusObj)}\n\n`)]
    }

    case "usage": {
      const payload: Record<string, unknown> = {
        choices: [],
        usage: {
          prompt_tokens: event.promptTokens,
          completion_tokens: event.completionTokens,
          ...(event.cachedTokens !== undefined
            ? { prompt_tokens_details: { cached_tokens: event.cachedTokens } }
            : {})
        }
      }
      if (
        event.decodeTokPerSec !== undefined ||
        event.ttftMs !== undefined ||
        event.avgAccept !== undefined
      ) {
        payload["psionic_metrics"] = {
          ...(event.decodeTokPerSec !== undefined ? { decodeTokPerSec: event.decodeTokPerSec } : {}),
          ...(event.ttftMs !== undefined ? { ttftMs: event.ttftMs } : {}),
          ...(event.avgAccept !== undefined ? { avgAccept: event.avgAccept } : {})
        }
      }
      return [encodeSseData(payload)]
    }

    case "streamError":
      return [
        encodeSseData({
          type: "error",
          error: {
            type: event.errorType ?? "overloaded_error",
            message: event.message,
            ...(event.status !== undefined ? { status: event.status } : {})
          }
        })
      ]

    case "raw":
      return [encodeSseData(event.chunk)]

    case "rawSse":
      return [encoder.encode(event.text)]

    case "finish":
      return [
        encodeSseData({
          choices: [{ index: 0, delta: {}, finish_reason: FINISH_REASON_WIRE[event.reason] }]
        })
      ]
  }
}

export function buildPsionicSseByteStream(
  events: ReadonlyArray<PsionicSseEvent>,
  options?: {
    readonly byteChunkSize?: number | undefined
    readonly omitDone?: boolean | undefined
  }
): Stream.Stream<Uint8Array, PsionicProviderDisconnectedError> {
  const preDisconnectChunks: Array<Uint8Array> = []
  let disconnectMessage: string | undefined

  for (const ev of events) {
    if (ev.type === "disconnect") {
      disconnectMessage = ev.message ?? "Simulated local Psionic SSE peer disconnected mid-stream"
      break
    }
    for (const frameBytes of encodeEventFrames(ev)) {
      preDisconnectChunks.push(...splitBytesIntoChunks(frameBytes, options?.byteChunkSize))
    }
  }

  if (disconnectMessage !== undefined) {
    return Stream.concat(
      Stream.fromIterable(preDisconnectChunks),
      Stream.fail(new PsionicProviderDisconnectedError({ message: disconnectMessage }))
    )
  }

  if (!options?.omitDone) {
    const doneBytes = encoder.encode("data: [DONE]\n\n")
    preDisconnectChunks.push(...splitBytesIntoChunks(doneBytes, options?.byteChunkSize))
  }

  return Stream.fromIterable(preDisconnectChunks)
}

function convertSseEventsToNonStreamingCompletion(
  events: ReadonlyArray<PsionicSseEvent>,
  modelId: string
): Readonly<Record<string, unknown>> {
  let content = ""
  let reasoningContent = ""
  const toolCalls: Array<Record<string, unknown>> = []
  let finishReason = "stop"
  let promptTokens = 64
  let completionTokens = 16
  let cachedTokens: number | undefined

  for (const ev of events) {
    if (ev.type === "textDelta") {
      content += ev.text
    } else if (ev.type === "reasoningDelta") {
      reasoningContent += ev.text
    } else if (ev.type === "thinkBlock") {
      content += `<think>${ev.thinking}</think>${ev.afterText ?? ""}`
    } else if (ev.type === "toolCall") {
      toolCalls.push({
        id: ev.id,
        type: "function",
        function: {
          name: ev.name,
          arguments: typeof ev.input === "string" ? ev.input : JSON.stringify(ev.input)
        }
      })
      finishReason = "tool_calls"
    } else if (ev.type === "xmlToolCall") {
      const xml = formatQwen4XmlToolCall(ev.name, ev.parameters)
      content += ev.leadingText ? `${ev.leadingText}\n${xml}` : xml
    } else if (ev.type === "usage") {
      promptTokens = ev.promptTokens
      completionTokens = ev.completionTokens
      cachedTokens = ev.cachedTokens
    } else if (ev.type === "finish") {
      finishReason = FINISH_REASON_WIRE[ev.reason]
    }
  }

  return {
    id: "chatcmpl-sim-psionic",
    object: "chat.completion",
    created: 1_700_000_000,
    model: modelId,
    choices: [
      {
        index: 0,
        finish_reason: finishReason,
        message: {
          role: "assistant",
          content,
          ...(reasoningContent.length > 0 ? { reasoning_content: reasoningContent } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
        }
      }
    ],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      ...(cachedTokens !== undefined
        ? { prompt_tokens_details: { cached_tokens: cachedTokens } }
        : {})
    }
  }
}

export function textReply(
  text: string,
  options?: {
    readonly reasoning?: string | undefined
    readonly promptTokens?: number | undefined
    readonly completionTokens?: number | undefined
    readonly cachedTokens?: number | undefined
    readonly oaStatus?:
      | {
          readonly phase: string
          readonly detail?: string | undefined
          readonly promptTokens?: number | undefined
          readonly cachedTokens?: number | undefined
        }
      | undefined
    readonly byteChunkSize?: number | undefined
  }
): PsionicScriptedResponse {
  const events: Array<PsionicSseEvent> = []
  if (options?.oaStatus) {
    events.push({
      type: "oaStatus",
      phase: options.oaStatus.phase,
      ...(options.oaStatus.detail !== undefined ? { detail: options.oaStatus.detail } : {}),
      ...(options.oaStatus.promptTokens !== undefined
        ? { promptTokens: options.oaStatus.promptTokens }
        : {}),
      ...(options.oaStatus.cachedTokens !== undefined
        ? { cachedTokens: options.oaStatus.cachedTokens }
        : {})
    })
  }
  if (options?.reasoning && options.reasoning.length > 0) {
    events.push({ type: "reasoningDelta", text: options.reasoning })
  }
  if (text.length > 0) {
    events.push({ type: "textDelta", text })
  }
  events.push({
    type: "usage",
    promptTokens: options?.promptTokens ?? 128,
    completionTokens: options?.completionTokens ?? Math.max(1, Math.ceil(text.length / 4)),
    ...(options?.cachedTokens !== undefined ? { cachedTokens: options.cachedTokens } : {})
  })
  events.push({ type: "finish", reason: "stop" })
  return {
    kind: "sse",
    events,
    ...(options?.byteChunkSize !== undefined ? { byteChunkSize: options.byteChunkSize } : {})
  }
}

export function toolCallReply(
  calls: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly input: Readonly<Record<string, unknown>> | string
  }>,
  options?: {
    readonly reasoning?: string | undefined
    readonly leadingText?: string | undefined
    readonly splitArgumentsAt?: number | undefined
    readonly promptTokens?: number | undefined
    readonly completionTokens?: number | undefined
    readonly cachedTokens?: number | undefined
  }
): PsionicScriptedResponse {
  const events: Array<PsionicSseEvent> = []
  if (options?.reasoning && options.reasoning.length > 0) {
    events.push({ type: "reasoningDelta", text: options.reasoning })
  }
  if (options?.leadingText && options.leadingText.length > 0) {
    events.push({ type: "textDelta", text: options.leadingText })
  }
  calls.forEach((call, index) => {
    const rawArgs = typeof call.input === "string" ? call.input : JSON.stringify(call.input)
    if (options?.splitArgumentsAt && options.splitArgumentsAt > 0 && rawArgs.length > 1) {
      events.push({ type: "toolInputStart", index, id: call.id, name: call.name })
      for (const part of splitStringIntoChunks(rawArgs, { chunkSize: options.splitArgumentsAt })) {
        events.push({ type: "toolInputDelta", index, text: part })
      }
    } else {
      events.push({
        type: "toolCall",
        index,
        id: call.id,
        name: call.name,
        input: call.input
      })
    }
  })
  events.push({
    type: "usage",
    promptTokens: options?.promptTokens ?? 128,
    completionTokens: options?.completionTokens ?? 24,
    ...(options?.cachedTokens !== undefined ? { cachedTokens: options.cachedTokens } : {})
  })
  events.push({ type: "finish", reason: "tool-calls" })
  return { kind: "sse", events }
}

export function xmlToolCallReply(
  calls: ReadonlyArray<{
    readonly name: string
    readonly parameters: Readonly<Record<string, unknown>>
  }>,
  options?: {
    readonly leadingText?: string | undefined
    readonly chunkSize?: number | undefined
    readonly splitPoints?: ReadonlyArray<number> | undefined
    readonly byteChunkSize?: number | undefined
    readonly promptTokens?: number | undefined
    readonly completionTokens?: number | undefined
  }
): PsionicScriptedResponse {
  const events: Array<PsionicSseEvent> = []
  calls.forEach((call, idx) => {
    events.push({
      type: "xmlToolCall",
      name: call.name,
      parameters: call.parameters,
      ...(idx === 0 && options?.leadingText ? { leadingText: options.leadingText } : {}),
      ...(options?.chunkSize !== undefined ? { chunkSize: options.chunkSize } : {}),
      ...(options?.splitPoints !== undefined ? { splitPoints: options.splitPoints } : {})
    })
  })
  events.push({
    type: "usage",
    promptTokens: options?.promptTokens ?? 128,
    completionTokens: options?.completionTokens ?? 24
  })
  events.push({ type: "finish", reason: "stop" })
  return {
    kind: "sse",
    events,
    ...(options?.byteChunkSize !== undefined ? { byteChunkSize: options.byteChunkSize } : {})
  }
}

export function http529(
  message = "psionic-qwen4-serve slot busy (HTTP 529 overloaded)",
  options?: {
    readonly retryAfter?: string | undefined
    readonly headers?: Readonly<Record<string, string>> | undefined
  }
): PsionicScriptedResponse {
  return {
    kind: "httpError",
    status: 529,
    body: {
      error: {
        type: "overloaded_error",
        code: 529,
        message
      }
    },
    ...(options?.retryAfter !== undefined ? { retryAfter: options.retryAfter } : {}),
    ...(options?.headers !== undefined ? { headers: options.headers } : {})
  }
}

export function nonStreamingReply(
  text: string,
  options?: {
    readonly model?: string | undefined
    readonly reasoning?: string | undefined
    readonly toolCalls?: ReadonlyArray<{
      readonly id: string
      readonly name: string
      readonly arguments: string | Readonly<Record<string, unknown>>
    }> | undefined
    readonly promptTokens?: number | undefined
    readonly completionTokens?: number | undefined
    readonly cachedTokens?: number | undefined
  }
): PsionicScriptedResponse {
  const wireCalls = options?.toolCalls?.map((tc) => ({
    id: tc.id,
    type: "function",
    function: {
      name: tc.name,
      arguments: typeof tc.arguments === "string" ? tc.arguments : JSON.stringify(tc.arguments)
    }
  }))
  return {
    kind: "json",
    status: 200,
    body: {
      id: "chatcmpl-sim-nonstream",
      object: "chat.completion",
      created: 1_700_000_000,
      model: options?.model ?? DEFAULT_PSIONIC_MODEL_ID,
      choices: [
        {
          index: 0,
          finish_reason: wireCalls && wireCalls.length > 0 ? "tool_calls" : "stop",
          message: {
            role: "assistant",
            content: text,
            ...(options?.reasoning ? { reasoning_content: options.reasoning } : {}),
            ...(wireCalls && wireCalls.length > 0 ? { tool_calls: wireCalls } : {})
          }
        }
      ],
      usage: {
        prompt_tokens: options?.promptTokens ?? 128,
        completion_tokens: options?.completionTokens ?? 16,
        ...(options?.cachedTokens !== undefined
          ? { prompt_tokens_details: { cached_tokens: options.cachedTokens } }
          : {})
      }
    }
  }
}

export function disconnectAfter(
  events: ReadonlyArray<Exclude<PsionicSseEvent, { readonly type: "disconnect" }>>,
  message = "Simulated local Psionic SSE peer disconnected mid-stream"
): PsionicScriptedResponse {
  return {
    kind: "sse",
    events: [...events, { type: "disconnect", message }]
  }
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "")
}

function parseChatBodyObject(decoded: unknown): ParsedPsionicChatBody {
  if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) {
    return { messages: [] }
  }
  const rec = decoded as Record<string, unknown>
  const messages = Array.isArray(rec["messages"])
    ? rec["messages"].filter(
        (m): m is Record<string, unknown> =>
          typeof m === "object" && m !== null && !Array.isArray(m)
      )
    : []
  const tools = Array.isArray(rec["tools"])
    ? rec["tools"].filter(
        (t): t is Record<string, unknown> =>
          typeof t === "object" && t !== null && !Array.isArray(t)
      )
    : undefined
  return {
    ...rec,
    ...(typeof rec["model"] === "string" ? { model: rec["model"] } : {}),
    ...(typeof rec["stream"] === "boolean" ? { stream: rec["stream"] } : {}),
    messages,
    ...(tools !== undefined ? { tools } : {})
  }
}

export interface CreatePsionicControllerOptions {
  readonly baseUrl?: string | undefined
  readonly fallback?: PsionicQueueEntry | undefined
  readonly modelId?: string | undefined
}

export interface SimulatedPsionicController {
  readonly baseUrl: string
  readonly enqueue: (...entries: ReadonlyArray<PsionicQueueEntry>) => void
  readonly setFallback: (fallback: PsionicQueueEntry) => void
  readonly recorded: () => ReadonlyArray<RecordedPsionicRequest>
  readonly drain: () => ReadonlyArray<RecordedPsionicRequest>
  readonly clear: () => void
  readonly route: (overrideBaseUrl?: string) => Route
  readonly routes: (options?: {
    readonly additionalBaseUrls?: ReadonlyArray<string> | undefined
    readonly includeAuxiliaryRoutes?: boolean | undefined
  }) => ReadonlyArray<Route>
}

export function auxiliaryRoutes(
  baseUrl: string = DEFAULT_PSIONIC_BASE_URL,
  modelId: string = DEFAULT_PSIONIC_MODEL_ID
): ReadonlyArray<Route> {
  const cleanBase = normalizeBaseUrl(baseUrl)
  const originUrl = new URL(cleanBase)
  const propsUrl = `${originUrl.origin}/props`
  return [
    staticJsonRoute("POST", `${cleanBase}${PREFIX_PREWARM_PATH}`, {
      ok: true,
      cached: true
    }),
    staticJsonRoute("POST", `${cleanBase}${WORKSPACE_CONTEXT_PATH}`, {
      ok: true,
      accepted: 1
    }),
    staticJsonRoute("GET", `${cleanBase}${MODELS_PATH}`, {
      object: "list",
      data: [
        {
          id: modelId,
          object: "model",
          type: "chat",
          max_ctx: 65_536
        }
      ]
    }),
    staticJsonRoute("GET", propsUrl, {
      default_generation_settings: { n_ctx: 65_536 },
      total_slots: 1
    })
  ]
}

export function createController(
  options?: CreatePsionicControllerOptions
): SimulatedPsionicController {
  const primaryBaseUrl = normalizeBaseUrl(options?.baseUrl ?? DEFAULT_PSIONIC_BASE_URL)
  const defaultModelId = options?.modelId ?? DEFAULT_PSIONIC_MODEL_ID
  const queue: Array<PsionicQueueEntry> = []
  const allRecorded: Array<RecordedPsionicRequest> = []
  let drainCursor = 0
  let seqCounter = 0
  let fallbackEntry: PsionicQueueEntry = options?.fallback ?? textReply("ok")

  const makeRouteForBase = (targetBaseUrl: string): Route => {
    const cleanTarget = normalizeBaseUrl(targetBaseUrl)
    const chatUrl = `${cleanTarget}${CHAT_COMPLETIONS_PATH}`

    return {
      match: (request, url) => {
        if (request.method !== "POST") return undefined
        if (url.origin + url.pathname !== chatUrl) return undefined

        return Effect.gen(function* () {
          const rawBody = decodeRequestBodyText(request) ?? "{}"
          const decoded = yield* decodeBodyEffect(rawBody).pipe(
            Effect.mapError(
              (cause) =>
                new HttpClientError.HttpClientError({
                  reason: new HttpClientError.TransportError({
                    request,
                    cause,
                    description: "SimulatedPsionicSse received invalid JSON request body"
                  })
                })
            )
          )

          seqCounter += 1
          const parsedBody = parseChatBodyObject(decoded)
          const recordedReq: RecordedPsionicRequest = {
            seq: seqCounter,
            url: url.toString(),
            path: url.pathname,
            method: request.method,
            headers: extractRequestHeaders(request),
            rawBody,
            body: parsedBody
          }
          allRecorded.push(recordedReq)

          const entry = queue.shift() ?? fallbackEntry
          const resolved = typeof entry === "function" ? entry(recordedReq) : entry

          if (resolved.kind === "networkError") {
            const netErr = Object.assign(new Error(resolved.message), {
              ...(resolved.code !== undefined ? { code: resolved.code } : {})
            })
            return yield* Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({
                  request,
                  cause: netErr,
                  description: resolved.message
                })
              })
            )
          }

          if (resolved.kind === "httpError") {
            const headers: Record<string, string> = {
              ...(resolved.headers ?? {})
            }
            if (resolved.retryAfter !== undefined) {
              headers["retry-after"] = resolved.retryAfter
            }
            const isObj = typeof resolved.body === "object" && resolved.body !== null
            if (!headers["content-type"]) {
              headers["content-type"] = isObj ? "application/json" : "text/plain; charset=utf-8"
            }
            const wireBody = isObj
              ? JSON.stringify(resolved.body)
              : (resolved.body ?? `HTTP ${resolved.status}`)
            return HttpClientResponse.fromWeb(
              request,
              new Response(wireBody, { status: resolved.status, headers })
            )
          }

          if (resolved.kind === "json") {
            return HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify(resolved.body), {
                status: resolved.status ?? 200,
                headers: {
                  "content-type": "application/json",
                  ...(resolved.headers ?? {})
                }
              })
            )
          }

          // If the caller explicitly requested `stream: false` (e.g. non-streaming 529 fallback),
          // synthesize a valid OpenAI `chat.completion` JSON payload from the scripted SSE events.
          if (parsedBody.stream === false) {
            const jsonCompletion = convertSseEventsToNonStreamingCompletion(
              resolved.events,
              parsedBody.model ?? defaultModelId
            )
            return HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify(jsonCompletion), {
                status: resolved.status ?? 200,
                headers: {
                  "content-type": "application/json",
                  ...(resolved.headers ?? {})
                }
              })
            )
          }

          const sseStream = buildPsionicSseByteStream(resolved.events, {
            byteChunkSize: resolved.byteChunkSize,
            omitDone: resolved.omitDone
          })
          return HttpClientResponse.fromWeb(
            request,
            new Response(Stream.toReadableStream(sseStream), {
              status: resolved.status ?? 200,
              headers: {
                "content-type": "text/event-stream; charset=utf-8",
                "cache-control": "no-cache",
                ...(resolved.headers ?? {})
              }
            })
          )
        })
      }
    }
  }

  return {
    baseUrl: primaryBaseUrl,
    enqueue: (...entries) => {
      queue.push(...entries)
    },
    setFallback: (fallback) => {
      fallbackEntry = fallback
    },
    recorded: () => [...allRecorded],
    drain: () => {
      const slice = allRecorded.slice(drainCursor)
      drainCursor = allRecorded.length
      return slice
    },
    clear: () => {
      queue.length = 0
      allRecorded.length = 0
      drainCursor = 0
    },
    route: (overrideBaseUrl) => makeRouteForBase(overrideBaseUrl ?? primaryBaseUrl),
    routes: (routeOpts) => {
      const baseUrls = [primaryBaseUrl, ...(routeOpts?.additionalBaseUrls ?? [])]
      const includeAux = routeOpts?.includeAuxiliaryRoutes !== false
      const out: Array<Route> = []
      for (const b of baseUrls) {
        out.push(makeRouteForBase(b))
        if (includeAux) {
          out.push(...auxiliaryRoutes(b, defaultModelId))
        }
      }
      return out
    }
  }
}
