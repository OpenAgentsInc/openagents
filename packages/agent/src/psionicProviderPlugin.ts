/**
 * OpenAgents Psionic Local Provider Effect Plugin for OpenCode v2 (`openagents.provider.psionic`).
 *
 * Uses `@opencode/plugin/effect` (`Plugin.define({ id, effect })`) to register the
 * `psionic` local inference provider backed by `psionic-inkling-serve` over loopback HTTP,
 * normalize Inkling 2 Mini sampling/reasoning parameters, strip unsupported multimodal parts,
 * and perform a single bounded restart-and-retry on loopback connection failures.
 */
import { Model, Plugin, Provider } from "@opencode/plugin/effect"
import { Money } from "@opencode/schema"
import { Effect } from "effect"
import { stripForeignGoogleThoughtSignatures } from "@openagentsinc/shared/vertex-thoughts.ts"
import {
  detectReasoningRepeatSeverity,
  PSIONIC_REPEAT_BUMP_FREQUENCY_PENALTY,
  PSIONIC_REPEAT_BUMP_PRESENCE_PENALTY,
  PSIONIC_REPEAT_BUMP_TEMPERATURE,
  PSIONIC_REPEAT_HARD_BUMP_FREQUENCY_PENALTY,
  PSIONIC_REPEAT_HARD_BUMP_PRESENCE_PENALTY,
  PSIONIC_REPEAT_HARD_BUMP_TEMPERATURE
} from "./oaHarnessCore.ts"

export const PSIONIC_PROVIDER_ID = "psionic"
export const DEFAULT_PSIONIC_MODEL_ID = "inkling-2-mini"
export const PSIONIC_ERGO_MODEL_ID = "ergo-1.1t"
export const PSIONIC_ERGO_LOCAL_MODEL_ID = "ergo-e32-maya-s"
export const DEFAULT_ERGO_CONTEXT_TOKENS = 131_072
export const DEFAULT_ERGO_OUTPUT_TOKENS = 16_384
export const DEFAULT_ERGO_BASE_URL = "http://127.0.0.1:8091/v1"
export const DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS = 32_768
export const DEFAULT_ERGO_LOCAL_OUTPUT_TOKENS = 8_192
export const DEFAULT_ERGO_LOCAL_BASE_URL = "http://127.0.0.1:8092/v1"

export const isPsionicErgoLocalModelId = (rawModelId: string | undefined | null): boolean => {
  const clean = (rawModelId ?? "").trim().toLowerCase()
  const stripped = clean.startsWith(`${PSIONIC_PROVIDER_ID}/`)
    ? clean.slice(PSIONIC_PROVIDER_ID.length + 1)
    : clean
  return (
    stripped === PSIONIC_ERGO_LOCAL_MODEL_ID ||
    stripped === "ergo-32l-e48-maya-s" ||
    stripped === "ergo-e48-maya-s" ||
    stripped === "ergo-small" ||
    stripped === "ergo-local" ||
    stripped.startsWith("ergo-e32") ||
    stripped.startsWith("ergo-32l") ||
    stripped.startsWith("ergo-e48")
  )
}

export const isPsionicErgoModelId = (rawModelId: string | undefined | null): boolean => {
  const clean = (rawModelId ?? "").trim().toLowerCase()
  return (
    clean === PSIONIC_ERGO_MODEL_ID ||
    clean === `${PSIONIC_PROVIDER_ID}/${PSIONIC_ERGO_MODEL_ID}` ||
    clean === "amazon-fmr/ergo"
  )
}

const PSIONIC_PLACEHOLDER_BASE_URL = "http://127.0.0.1:18794/v1"
const PSIONIC_ATTACHMENT_OMITTED_TEXT = "[Attachment omitted: local Inkling 2 Mini is text-only]"
const PSIONIC_ERGO_ATTACHMENT_OMITTED_TEXT = "[Attachment omitted: Amazon Ergo 1.1T is text-only]"
const PSIONIC_ERGO_LOCAL_ATTACHMENT_OMITTED_TEXT =
  "[Attachment omitted: local Ergo E32 Maya-S is text-only]"
const UNSUPPORTED_MEDIA_PART_TYPES = new Set([
  "image_url",
  "input_image",
  "image",
  "audio",
  "video"
])

export interface PsionicTurnTelemetry {
  readonly decodeTokPerSec: number
  readonly promptTokens: number
  readonly cachedTokens: number
  readonly cacheHitRate: number
  readonly completionTokens: number
  readonly reasoningTokens: number
  readonly prefillMs: number
  readonly decodeMs: number
  readonly elapsedMs: number
  readonly dsparkActive: boolean
  readonly costUsd: 0
  readonly atMs: number
  readonly modelId?: string | undefined
  readonly sessionId?: string | undefined
  readonly avgAccept?: number | undefined
  readonly requestRawBytes?: number | undefined
  readonly requestWireBytes?: number | undefined
  readonly requestEncoding?: "identity" | "zstd" | "gzip" | undefined
  readonly compressMs?: number | undefined
}

export interface PsionicServerMetrics {
  readonly ttftMs?: number | undefined
  readonly prefillMs?: number | undefined
  readonly decodeMs?: number | undefined
  readonly decodeTokPerSec?: number | undefined
  readonly avgAccept?: number | undefined
  readonly dsparkActive?: boolean | undefined
}

export interface PsionicRawUsage {
  readonly promptTokens: number
  readonly cachedTokens: number
  readonly completionTokens: number
  readonly reasoningTokens: number
}

export interface PsionicProviderPluginOptions {
  readonly ensureServerBaseUrl: () => Promise<string>
  readonly restartServer?: (() => Promise<string>) | undefined
  readonly getContextLimit: () => number
  readonly getReasoningEffort?: (() => "low" | "medium" | "high") | undefined
  readonly getModelDisplayName?: (() => string) | undefined
  readonly isDsparkActive?: (() => boolean) | undefined
  /** Optional resolver for remote/tunneled Psionic Ergo 1.1T server URL (e.g. http://127.0.0.1:8091/v1). */
  readonly resolveErgoServerBaseUrl?: (() => Promise<string> | string) | undefined
  /** Optional Bearer API key for authenticated remote Psionic Ergo 1.1T endpoints. */
  readonly getErgoApiKey?: (() => string | null | undefined) | undefined
  readonly getErgoContextLimit?: (() => number) | undefined
  /** Optional supervisor resolvers for local macOS Metal 4 `psionic-ergo-metal --serve` (`#14245`). */
  readonly ensureErgoLocalServerBaseUrl?: (() => Promise<string>) | undefined
  readonly restartErgoLocalServer?: (() => Promise<string>) | undefined
  readonly getErgoLocalContextLimit?: (() => number) | undefined
  readonly onTelemetry?: ((telemetry: PsionicTurnTelemetry) => void) | undefined
  /** Optional predicate signaling that the harness detected a repeat/loop on this session (`#14226`). Returns boolean or severity level `0 | 1 | 2`. */
  readonly shouldBumpSampling?: ((sessionID?: string) => boolean | 0 | 1 | 2) | undefined
}

const finiteNonNegativeInt = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0

/**
 * Extracts Psionic/OpenAI token + KV prefix cache + reasoning usage fields from
 * either a `/v1/chat/completions` (SSE/JSON) or `/v1/responses` payload object.
 */
export const extractPsionicUsageFromPayload = (payload: unknown): PsionicRawUsage | null => {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null
  const rec = payload as Record<string, unknown>
  const usage = rec["usage"]
  if (typeof usage !== "object" || usage === null || Array.isArray(usage)) return null
  const u = usage as Record<string, unknown>
  const hasPrompt = typeof u["prompt_tokens"] === "number" || typeof u["input_tokens"] === "number"
  const hasCompletion =
    typeof u["completion_tokens"] === "number" || typeof u["output_tokens"] === "number"
  if (!hasPrompt && !hasCompletion) return null

  const promptDetails =
    typeof u["prompt_tokens_details"] === "object" && u["prompt_tokens_details"] !== null
      ? (u["prompt_tokens_details"] as Record<string, unknown>)
      : typeof u["input_tokens_details"] === "object" && u["input_tokens_details"] !== null
        ? (u["input_tokens_details"] as Record<string, unknown>)
        : null

  const completionDetails =
    typeof u["completion_tokens_details"] === "object" && u["completion_tokens_details"] !== null
      ? (u["completion_tokens_details"] as Record<string, unknown>)
      : typeof u["output_tokens_details"] === "object" && u["output_tokens_details"] !== null
        ? (u["output_tokens_details"] as Record<string, unknown>)
        : null

  const promptTokens = finiteNonNegativeInt(u["prompt_tokens"] ?? u["input_tokens"])
  const cachedTokens = finiteNonNegativeInt(promptDetails?.["cached_tokens"])
  const completionTokens = finiteNonNegativeInt(u["completion_tokens"] ?? u["output_tokens"])
  const reasoningTokens = finiteNonNegativeInt(completionDetails?.["reasoning_tokens"])
  return {
    promptTokens,
    cachedTokens: Math.min(cachedTokens, promptTokens > 0 ? promptTokens : cachedTokens),
    completionTokens,
    reasoningTokens
  }
}

export const extractPsionicServerMetricsFromPayload = (
  payload: unknown
): PsionicServerMetrics | null => {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null
  const raw = (payload as Record<string, unknown>)["psionic_metrics"]
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const m = raw as Record<string, unknown>
  const finitePos = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined
  const ttftMs = finitePos(m["ttft_ms"] ?? m["ttftMs"])
  const prefillMs = finitePos(m["prefill_ms"] ?? m["prefillMs"])
  const decodeMs = finitePos(m["decode_ms"] ?? m["decodeMs"])
  const decodeTokPerSec = finitePos(m["decode_tok_s"] ?? m["decodeTokPerSec"])
  const avgAccept = finitePos(m["avg_accept"] ?? m["avgAccept"])
  const dsparkActive =
    typeof m["dspark_active"] === "boolean"
      ? m["dspark_active"]
      : typeof m["dsparkActive"] === "boolean"
        ? m["dsparkActive"]
        : undefined
  if (
    ttftMs === undefined &&
    prefillMs === undefined &&
    decodeMs === undefined &&
    decodeTokPerSec === undefined &&
    avgAccept === undefined &&
    dsparkActive === undefined
  ) {
    return null
  }
  return {
    ...(ttftMs !== undefined ? { ttftMs } : {}),
    ...(prefillMs !== undefined ? { prefillMs } : {}),
    ...(decodeMs !== undefined ? { decodeMs } : {}),
    ...(decodeTokPerSec !== undefined ? { decodeTokPerSec } : {}),
    ...(avgAccept !== undefined ? { avgAccept } : {}),
    ...(dsparkActive !== undefined ? { dsparkActive } : {})
  }
}

export const computePsionicTurnTelemetry = (input: {
  readonly usage: PsionicRawUsage
  readonly startPerfMs: number
  readonly firstTokenPerfMs: number | null
  readonly lastTokenPerfMs: number | null
  readonly endPerfMs: number
  readonly dsparkActive: boolean
  readonly atMs?: number | undefined
  readonly serverMetrics?: PsionicServerMetrics | null | undefined
  readonly modelId?: string | undefined
  readonly sessionId?: string | undefined
  readonly requestRawBytes?: number | undefined
  readonly requestWireBytes?: number | undefined
  readonly requestEncoding?: "identity" | "zstd" | "gzip" | undefined
  readonly compressMs?: number | undefined
}): PsionicTurnTelemetry => {
  const sm = input.serverMetrics ?? null
  const rawElapsed = Math.max(0, input.endPerfMs - input.startPerfMs)
  const elapsedMs = Math.max(1, Math.round(rawElapsed))
  const prefillMs =
    input.firstTokenPerfMs !== null
      ? Math.max(0, Math.round(input.firstTokenPerfMs - input.startPerfMs))
      : sm?.ttftMs !== undefined
        ? Math.round(sm.ttftMs)
        : sm?.prefillMs !== undefined
          ? Math.round(sm.prefillMs)
          : 0
  const rawDecode =
    input.firstTokenPerfMs !== null
      ? Math.max(0, (input.lastTokenPerfMs ?? input.endPerfMs) - input.firstTokenPerfMs)
      : sm?.decodeMs !== undefined && sm.decodeMs > 0
        ? sm.decodeMs
        : rawElapsed
  const decodeMs = Math.max(1, Math.round(rawDecode > 0 ? rawDecode : rawElapsed))

  let decodeTokPerSec = 0
  if (input.usage.completionTokens > 0) {
    if (input.firstTokenPerfMs !== null && rawDecode >= 5 && input.usage.completionTokens > 1) {
      decodeTokPerSec =
        Math.round(((input.usage.completionTokens - 1) / (rawDecode / 1000)) * 10) / 10
    } else if (sm?.decodeTokPerSec !== undefined && sm.decodeTokPerSec > 0) {
      decodeTokPerSec = Math.round(sm.decodeTokPerSec * 10) / 10
    } else {
      const denomSec = Math.max(0.001, rawElapsed / 1000)
      decodeTokPerSec = Math.round((input.usage.completionTokens / denomSec) * 10) / 10
    }
  } else if (sm?.decodeTokPerSec !== undefined && sm.decodeTokPerSec > 0) {
    decodeTokPerSec = Math.round(sm.decodeTokPerSec * 10) / 10
  }

  const cacheHitRate =
    input.usage.promptTokens > 0
      ? Math.round(
          Math.max(0, Math.min(1, input.usage.cachedTokens / input.usage.promptTokens)) * 10_000
        ) / 10_000
      : 0

  return {
    decodeTokPerSec,
    promptTokens: input.usage.promptTokens,
    cachedTokens: input.usage.cachedTokens,
    cacheHitRate,
    completionTokens: input.usage.completionTokens,
    reasoningTokens: input.usage.reasoningTokens,
    prefillMs,
    decodeMs,
    elapsedMs,
    dsparkActive: sm?.dsparkActive ?? input.dsparkActive,
    costUsd: 0,
    atMs: input.atMs ?? Date.now(),
    ...(input.modelId ? { modelId: input.modelId } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(sm?.avgAccept !== undefined ? { avgAccept: sm.avgAccept } : {}),
    ...(input.requestRawBytes !== undefined ? { requestRawBytes: input.requestRawBytes } : {}),
    ...(input.requestWireBytes !== undefined ? { requestWireBytes: input.requestWireBytes } : {}),
    ...(input.requestEncoding !== undefined ? { requestEncoding: input.requestEncoding } : {}),
    ...(input.compressMs !== undefined ? { compressMs: input.compressMs } : {})
  }
}

interface SseGeneratedDeltaInfo {
  readonly isReasoning: boolean
}

const extractSseGeneratedDelta = (payload: unknown): SseGeneratedDeltaInfo | null => {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null
  const choices = (payload as Record<string, unknown>)["choices"]
  if (!Array.isArray(choices) || choices.length === 0) return null
  const first = choices[0]
  if (typeof first !== "object" || first === null) return null
  const delta = (first as Record<string, unknown>)["delta"]
  if (typeof delta !== "object" || delta === null) return null
  const d = delta as Record<string, unknown>

  if (
    (typeof d["reasoning_content"] === "string" && d["reasoning_content"].length > 0) ||
    (typeof d["reasoning"] === "string" && d["reasoning"].length > 0)
  ) {
    return { isReasoning: true }
  }

  if (Array.isArray(d["tool_calls"]) && d["tool_calls"].length > 0) {
    return { isReasoning: false }
  }

  if (typeof d["content"] === "string" && d["content"].length > 0) {
    return { isReasoning: false }
  }

  return null
}

const MAX_NON_STREAM_TELEMETRY_CHARS = 4 * 1024 * 1024

/**
 * Wraps a Psionic HTTP response stream in a zero-copy passthrough TransformStream that captures
 * SSE/JSON usage, prefill/decode wall times, KV prefix cache hit rate, and decode tok/s.
 */
export const wrapPsionicResponseForTelemetry = (
  response: Response,
  opts: {
    readonly startPerfMs: number
    readonly isDsparkActive: () => boolean
    readonly onTelemetry?: ((telemetry: PsionicTurnTelemetry) => void) | undefined
    readonly nowPerfMs?: (() => number) | undefined
    readonly emitFallbackWithoutUsage?: boolean | undefined
    readonly modelId?: string | undefined
    readonly sessionId?: string | undefined
    readonly requestRawBytes?: number | undefined
    readonly requestWireBytes?: number | undefined
    readonly requestEncoding?: "identity" | "zstd" | "gzip" | undefined
    readonly compressMs?: number | undefined
  }
): Response => {
  if (!response.ok || !response.body) return response
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase()
  const isSse = contentType.includes("text/event-stream")
  const decoder = new TextDecoder("utf-8")
  const nowPerf = opts.nowPerfMs ?? (() => performance.now())

  let lineBuf = ""
  let jsonBuf = ""
  let jsonOverflow = false
  let firstTokenPerfMs: number | null = null
  let lastTokenPerfMs: number | null = null
  let lastUsage: PsionicRawUsage | null = null
  let lastServerMetrics: PsionicServerMetrics | null = null
  let reportedTelemetry = false
  let completionTokensSoFar = 0
  let reasoningTokensSoFar = 0

  const processSseLine = (rawLine: string) => {
    const trimmed = rawLine.trim()
    if (!trimmed.startsWith("data:")) return
    const data = trimmed.slice(5).trim()
    if (data.length === 0) return
    if (data === "[DONE]") {
      emitOnce()
      return
    }
    try {
      const parsed = JSON.parse(data) as unknown
      const usage = extractPsionicUsageFromPayload(parsed)
      if (usage !== null) {
        lastUsage = usage
        completionTokensSoFar = Math.max(completionTokensSoFar, usage.completionTokens)
        reasoningTokensSoFar = Math.max(reasoningTokensSoFar, usage.reasoningTokens)
      }
      const sm = extractPsionicServerMetricsFromPayload(parsed)
      if (sm !== null) {
        lastServerMetrics = sm
      }
      const deltaInfo = extractSseGeneratedDelta(parsed)
      if (deltaInfo !== null) {
        const now = nowPerf()
        if (firstTokenPerfMs === null) firstTokenPerfMs = now
        lastTokenPerfMs = now
        completionTokensSoFar += 1
        if (deltaInfo.isReasoning) {
          reasoningTokensSoFar += 1
        }
      }
    } catch {
      // Ignore partial or non-JSON SSE data frames.
    }
  }

  const emitOnce = () => {
    const effectiveUsage: PsionicRawUsage | null =
      lastUsage ??
      (opts.emitFallbackWithoutUsage && (completionTokensSoFar > 0 || lastServerMetrics !== null)
        ? {
            promptTokens: 0,
            cachedTokens: 0,
            completionTokens: completionTokensSoFar,
            reasoningTokens: reasoningTokensSoFar
          }
        : null)
    if (!reportedTelemetry && effectiveUsage !== null && opts.onTelemetry) {
      reportedTelemetry = true
      const telemetry = computePsionicTurnTelemetry({
        usage: effectiveUsage,
        startPerfMs: opts.startPerfMs,
        firstTokenPerfMs,
        lastTokenPerfMs,
        endPerfMs: nowPerf(),
        dsparkActive: opts.isDsparkActive(),
        serverMetrics: lastServerMetrics,
        modelId: opts.modelId,
        sessionId: opts.sessionId,
        requestRawBytes: opts.requestRawBytes,
        requestWireBytes: opts.requestWireBytes,
        requestEncoding: opts.requestEncoding,
        compressMs: opts.compressMs
      })
      try {
        opts.onTelemetry(telemetry)
      } catch {
        // Telemetry listeners must never break streaming inference.
      }
    }
  }

  const reader = response.body.getReader()
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read()
      if (done) {
        const tail = decoder.decode()
        if (isSse) {
          if (tail.length > 0) lineBuf += tail
          if (lineBuf.trim().length > 0) {
            for (const line of lineBuf.split("\n")) {
              processSseLine(line)
            }
          }
        } else if (!jsonOverflow) {
          const full = jsonBuf + tail
          if (full.trim().length > 0) {
            try {
              const parsed = JSON.parse(full) as unknown
              const usage = extractPsionicUsageFromPayload(parsed)
              if (usage !== null) lastUsage = usage
              const sm = extractPsionicServerMetricsFromPayload(parsed)
              if (sm !== null) lastServerMetrics = sm
            } catch {
              // Ignore non-JSON body.
            }
          }
        }
        emitOnce()
        controller.close()
        return
      }
      if (value) {
        const text = decoder.decode(value, { stream: true })
        if (isSse) {
          lineBuf += text
          let newlineIdx = lineBuf.indexOf("\n")
          while (newlineIdx !== -1) {
            const line = lineBuf.slice(0, newlineIdx)
            lineBuf = lineBuf.slice(newlineIdx + 1)
            processSseLine(line)
            newlineIdx = lineBuf.indexOf("\n")
          }
        } else if (!jsonOverflow) {
          if (jsonBuf.length + text.length <= MAX_NON_STREAM_TELEMETRY_CHARS) {
            jsonBuf += text
          } else {
            jsonOverflow = true
            jsonBuf = ""
          }
        }
        controller.enqueue(value)
      }
    },
    cancel(reason) {
      emitOnce()
      return reader.cancel(reason)
    }
  })

  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  })
}

/**
 * Validates that a resolved Psionic server base URL targets loopback (`127.0.0.1` or `localhost`)
 * over plain HTTP, and returns the `/chat/completions` endpoint URL.
 */
export const resolvePsionicChatCompletionsUrl = (rawBaseUrl: string): string => {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, "")
  if (trimmed.length === 0) {
    throw new Error("Psionic provider requires a non-empty loopback base URL.")
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid Psionic loopback base URL: ${rawBaseUrl}`)
  }
  if (parsed.protocol !== "http:") {
    throw new Error(`Psionic provider only allows http:// loopback URLs (got ${parsed.protocol}).`)
  }
  const hostname = parsed.hostname.toLowerCase()
  if (hostname !== "127.0.0.1" && hostname !== "localhost") {
    throw new Error(
      `Psionic provider only allows loopback hosts (127.0.0.1 or localhost), got "${parsed.hostname}".`
    )
  }
  return trimmed.endsWith("/chat/completions") ? trimmed : `${trimmed}/chat/completions`
}

/**
 * Validates and resolves a Psionic Ergo 1.1T server URL (loopback SSH tunnel, LAN/Tailscale HTTP,
 * or remote HTTPS) into a `/v1/chat/completions` endpoint URL.
 */
export const resolvePsionicErgoChatCompletionsUrl = (rawBaseUrl: string): string => {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, "")
  if (trimmed.length === 0) {
    throw new Error(
      "Psionic Ergo 1.1T requires a configured server URL (e.g. http://127.0.0.1:8091/v1)."
    )
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid Psionic Ergo server URL: ${rawBaseUrl}`)
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Psionic Ergo server URL must use http:// or https:// (got ${parsed.protocol}).`
    )
  }
  const pathClean = parsed.pathname.replace(/\/+$/, "")
  if (pathClean.endsWith("/chat/completions")) {
    return `${parsed.origin}${pathClean}`
  }
  if (pathClean.endsWith("/v1")) {
    return `${parsed.origin}${pathClean}/chat/completions`
  }
  if (pathClean.length === 0) {
    return `${parsed.origin}/v1/chat/completions`
  }
  return `${parsed.origin}${pathClean}/chat/completions`
}

/**
 * Resolves the `/health` probe URL for a configured Psionic Ergo 1.1T server URL.
 */
export const resolvePsionicErgoHealthUrl = (rawBaseUrl: string): string => {
  const chatUrl = resolvePsionicErgoChatCompletionsUrl(rawBaseUrl)
  const parsed = new URL(chatUrl)
  const stripped = parsed.pathname
    .replace(/\/v1\/chat\/completions$/, "")
    .replace(/\/chat\/completions$/, "")
    .replace(/\/+$/, "")
  return `${parsed.origin}${stripped}/health`
}

const hasErgoIntraTurnToolContinuation = (messages: ReadonlyArray<unknown>): boolean => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const raw = messages[i]
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue
    const msg = raw as Record<string, unknown>
    const role = typeof msg["role"] === "string" ? msg["role"].trim().toLowerCase() : ""
    if (role === "tool" || role === "function") return true
    if (role === "assistant") {
      return Array.isArray(msg["tool_calls"]) && msg["tool_calls"].length > 0
    }
    if (role === "user") {
      const content = msg["content"]
      const text =
        typeof content === "string"
          ? content.trim()
          : Array.isArray(content)
            ? content
                .map((p) =>
                  typeof p === "object" && p !== null && typeof (p as Record<string, unknown>)["text"] === "string"
                    ? ((p as Record<string, unknown>)["text"] as string)
                    : ""
                )
                .join("")
                .trim()
            : ""
      if (text.startsWith("<system-reminder>") || text.startsWith("<context_delta")) {
        continue
      }
      return false
    }
  }
  return false
}

export const normalizePsionicErgoRequestBody = (
  bodyObj: Record<string, unknown>,
  targetModelId: string = PSIONIC_ERGO_MODEL_ID,
  options?: {
    readonly deterministic?: boolean | undefined
    readonly repeatSamplingBump?: boolean | 0 | 1 | 2 | undefined
  }
): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...bodyObj }
  next["model"] = targetModelId
  if (next["stream"] === true) {
    const existingOpts =
      typeof next["stream_options"] === "object" &&
      next["stream_options"] !== null &&
      !Array.isArray(next["stream_options"])
        ? (next["stream_options"] as Record<string, unknown>)
        : {}
    if (existingOpts["include_usage"] !== true) {
      next["stream_options"] = {
        ...existingOpts,
        include_usage: true
      }
    }
  }
  const signalLevel: 0 | 1 | 2 =
    options?.repeatSamplingBump === true
      ? 1
      : options?.repeatSamplingBump === 2
        ? 2
        : options?.repeatSamplingBump === 1
          ? 1
          : 0
  const reasoningSeverity: 0 | 1 | 2 = Array.isArray(next["messages"])
    ? detectReasoningRepeatSeverity(next["messages"])
    : 0
  const postToolCont =
    !options?.deterministic &&
    Array.isArray(next["messages"]) &&
    hasErgoIntraTurnToolContinuation(next["messages"])
  const repeatLevel: 0 | 1 | 2 =
    signalLevel >= 2 || reasoningSeverity >= 2
      ? 2
      : signalLevel >= 1 || reasoningSeverity >= 1 || postToolCont
        ? 1
        : 0
  if (!options?.deterministic && repeatLevel > 0) {
    const targetPres =
      repeatLevel >= 2
        ? PSIONIC_REPEAT_HARD_BUMP_PRESENCE_PENALTY
        : postToolCont && signalLevel === 0 && reasoningSeverity === 0
          ? 0.65
          : PSIONIC_REPEAT_BUMP_PRESENCE_PENALTY
    const targetFreq =
      repeatLevel >= 2
        ? PSIONIC_REPEAT_HARD_BUMP_FREQUENCY_PENALTY
        : postToolCont && signalLevel === 0 && reasoningSeverity === 0
          ? 0.45
          : PSIONIC_REPEAT_BUMP_FREQUENCY_PENALTY
    const curPres =
      typeof next["presence_penalty"] === "number" && Number.isFinite(next["presence_penalty"])
        ? next["presence_penalty"]
        : 0
    next["presence_penalty"] = Math.max(curPres, targetPres)
    const curFreq =
      typeof next["frequency_penalty"] === "number" && Number.isFinite(next["frequency_penalty"])
        ? next["frequency_penalty"]
        : 0
    next["frequency_penalty"] = Math.max(curFreq, targetFreq)
    const curRep =
      typeof next["repetition_penalty"] === "number" && Number.isFinite(next["repetition_penalty"])
        ? next["repetition_penalty"]
        : 1.0
    next["repetition_penalty"] = Math.max(curRep, repeatLevel >= 2 ? 1.12 : 1.08)
  }
  if (Array.isArray(next["messages"])) {
    const sigStripped = stripForeignGoogleThoughtSignatures(next["messages"])
    let messagesChanged = sigStripped.mutated
    const sanitizedMessages = sigStripped.messages.map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        return entry
      }
      const msg = entry as Record<string, unknown>
      if (!Array.isArray(msg["content"])) {
        return msg
      }
      let contentChanged = false
      const sanitizedContent = msg["content"].map((part) => {
        if (isUnsupportedMediaPart(part)) {
          contentChanged = true
          return {
            type: "text",
            text: isPsionicErgoLocalModelId(targetModelId)
              ? PSIONIC_ERGO_LOCAL_ATTACHMENT_OMITTED_TEXT
              : PSIONIC_ERGO_ATTACHMENT_OMITTED_TEXT
          }
        }
        return part
      })
      if (!contentChanged) return msg
      messagesChanged = true
      return { ...msg, content: sanitizedContent }
    })
    if (messagesChanged) {
      next["messages"] = sanitizedMessages
    }
  }
  return next
}

const isUnsupportedMediaPart = (part: unknown): boolean => {
  if (typeof part !== "object" || part === null || Array.isArray(part)) return false
  const record = part as Record<string, unknown>
  const type = typeof record["type"] === "string" ? record["type"].trim().toLowerCase() : ""
  if (UNSUPPORTED_MEDIA_PART_TYPES.has(type)) return true
  if ("image_url" in record && record["image_url"] !== undefined) return true
  return false
}

/**
 * Normalizes an OpenAI-compatible `/chat/completions` JSON payload for Inkling 2 Mini:
 * - Injects recommended sampling defaults (`temperature: 0.6`, `top_p: 0.95`, `top_k: 40`)
 *   unless `OA_PSIONIC_DETERMINISTIC=1` or the caller set a positive temperature.
 * - Injects `reasoning_effort` when unset.
 * - Replaces unsupported multimodal content parts with a text placeholder while preserving
 *   canonical message ordering, `reasoning_content`, and `is_error: true` on tool messages.
 */
export const normalizePsionicRequestBody = (
  bodyObj: Record<string, unknown>,
  options: {
    readonly reasoningEffort: "low" | "medium" | "high"
    readonly deterministic: boolean
    readonly repeatSamplingBump?: boolean | 0 | 1 | 2 | undefined
  }
): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...bodyObj }

  const rawTemp = next["temperature"]
  const hasExplicitPositiveTemp =
    typeof rawTemp === "number" && Number.isFinite(rawTemp) && rawTemp > 0

  if (!options.deterministic && !hasExplicitPositiveTemp) {
    next["temperature"] = 0.6
    if (next["top_p"] === undefined) {
      next["top_p"] = 0.95
    }
    if (next["top_k"] === undefined) {
      next["top_k"] = 40
    }
  }

  // Break cross-turn induction-head verbatim copying (#14226) by escalating temperature,
  // presence_penalty, and frequency_penalty whenever recent assistant reasoning repeats or
  // the harness signals tool/loop repetition (level 1 = warn/carry-over, level 2 = hard-block/consecutive repeat).
  const signalLevel: 0 | 1 | 2 =
    options.repeatSamplingBump === true
      ? 1
      : options.repeatSamplingBump === 2
        ? 2
        : options.repeatSamplingBump === 1
          ? 1
          : 0
  const reasoningSeverity: 0 | 1 | 2 = Array.isArray(next["messages"])
    ? detectReasoningRepeatSeverity(next["messages"])
    : 0
  const repeatLevel: 0 | 1 | 2 =
    signalLevel >= 2 || reasoningSeverity >= 2
      ? 2
      : signalLevel >= 1 || reasoningSeverity >= 1
        ? 1
        : 0
  if (!options.deterministic && repeatLevel > 0) {
    const targetTemp =
      repeatLevel >= 2 ? PSIONIC_REPEAT_HARD_BUMP_TEMPERATURE : PSIONIC_REPEAT_BUMP_TEMPERATURE
    const targetPres =
      repeatLevel >= 2
        ? PSIONIC_REPEAT_HARD_BUMP_PRESENCE_PENALTY
        : PSIONIC_REPEAT_BUMP_PRESENCE_PENALTY
    const targetFreq =
      repeatLevel >= 2
        ? PSIONIC_REPEAT_HARD_BUMP_FREQUENCY_PENALTY
        : PSIONIC_REPEAT_BUMP_FREQUENCY_PENALTY
    const curTemp = typeof next["temperature"] === "number" && Number.isFinite(next["temperature"])
      ? next["temperature"]
      : 0
    next["temperature"] = Math.max(curTemp, targetTemp)
    const curPres =
      typeof next["presence_penalty"] === "number" && Number.isFinite(next["presence_penalty"])
        ? next["presence_penalty"]
        : 0
    next["presence_penalty"] = Math.max(curPres, targetPres)
    const curFreq =
      typeof next["frequency_penalty"] === "number" && Number.isFinite(next["frequency_penalty"])
        ? next["frequency_penalty"]
        : 0
    next["frequency_penalty"] = Math.max(curFreq, targetFreq)
    if (next["top_p"] === undefined) next["top_p"] = 0.95
    if (next["top_k"] === undefined) next["top_k"] = 40
  }

  if (next["reasoning_effort"] === undefined) {
    next["reasoning_effort"] = options.reasoningEffort
  }

  if (Array.isArray(next["messages"])) {
    const sigStripped = stripForeignGoogleThoughtSignatures(next["messages"])
    let messagesChanged = sigStripped.mutated
    const sanitizedMessages = sigStripped.messages.map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        return entry
      }
      const msg = entry as Record<string, unknown>
      if (!Array.isArray(msg["content"])) {
        return msg
      }
      let contentChanged = false
      const sanitizedContent = msg["content"].map((part) => {
        if (isUnsupportedMediaPart(part)) {
          contentChanged = true
          return {
            type: "text",
            text: PSIONIC_ATTACHMENT_OMITTED_TEXT
          }
        }
        return part
      })
      if (!contentChanged) {
        return msg
      }
      messagesChanged = true
      return {
        ...msg,
        content: sanitizedContent
      }
    })
    if (messagesChanged) {
      next["messages"] = sanitizedMessages
    }
  }

  return next
}

export const createPsionicProviderPlugin = (
  options: PsionicProviderPluginOptions
): Plugin.Plugin =>
  Plugin.define({
    id: "openagents.provider.psionic",
    effect: (ctx) =>
      Effect.gen(function* () {
        const providerID = Provider.ID.make(PSIONIC_PROVIDER_ID)
        const modelID = Model.ID.make(DEFAULT_PSIONIC_MODEL_ID)
        const ergoModelID = Model.ID.make(PSIONIC_ERGO_MODEL_ID)
        const ergoLocalModelID = Model.ID.make(PSIONIC_ERGO_LOCAL_MODEL_ID)
        const requestStartPerf = new WeakMap<Request, number>()
        const requestMeta = new WeakMap<
          Request,
          { readonly isErgo: boolean; readonly isErgoLocal: boolean; readonly modelId: string; readonly sessionId?: string | undefined }
        >()
        const lastRequestWasErgoBySession = new Map<string, boolean>()
        const lastRequestWasErgoLocalBySession = new Map<string, boolean>()

        yield* ctx.provider.transform((editor) => {
          const contextLimit = Math.max(1024, Math.floor(options.getContextLimit()))
          const outputLimit = Math.min(8192, Math.floor(contextLimit / 4))
          const base = Model.Info.default(providerID, modelID)
          const model: Model.Info = {
            ...base,
            name: options.getModelDisplayName?.() ?? "Inkling 2 Mini (Local)",
            enabled: true,
            capabilities: {
              ...base.capabilities,
              tools: true,
              temperature: true,
              input: ["text"],
              output: ["text"]
            },
            compatibility: {
              reasoningField: "reasoning_content"
            },
            limit: {
              context: contextLimit,
              output: outputLimit
            },
            cost: [
              {
                input: Money.USDPerMillionTokens.zero,
                output: Money.USDPerMillionTokens.zero,
                cache: {
                  read: Money.USDPerMillionTokens.zero,
                  write: Money.USDPerMillionTokens.zero
                }
              }
            ]
          }

          const rawErgoCtx = options.getErgoContextLimit?.()
          const ergoContextLimit =
            typeof rawErgoCtx === "number" && Number.isFinite(rawErgoCtx) && rawErgoCtx >= 4096
              ? Math.floor(rawErgoCtx)
              : DEFAULT_ERGO_CONTEXT_TOKENS
          const ergoBase = Model.Info.default(providerID, ergoModelID)
          const ergoModel: Model.Info = {
            ...ergoBase,
            name: "Amazon Ergo 1.1T (Psionic)",
            enabled: true,
            capabilities: {
              ...ergoBase.capabilities,
              tools: true,
              temperature: true,
              input: ["text"],
              output: ["text"]
            },
            compatibility: {
              reasoningField: "reasoning_content"
            },
            limit: {
              context: ergoContextLimit,
              output: Math.min(DEFAULT_ERGO_OUTPUT_TOKENS, Math.floor(ergoContextLimit / 2))
            },
            cost: [
              {
                input: Money.USDPerMillionTokens.zero,
                output: Money.USDPerMillionTokens.zero,
                cache: {
                  read: Money.USDPerMillionTokens.zero,
                  write: Money.USDPerMillionTokens.zero
                }
              }
            ]
          }

          const rawErgoLocalCtx = options.getErgoLocalContextLimit?.()
          const ergoLocalContextLimit =
            typeof rawErgoLocalCtx === "number" &&
            Number.isFinite(rawErgoLocalCtx) &&
            rawErgoLocalCtx >= 4096
              ? Math.floor(rawErgoLocalCtx)
              : DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS
          const ergoLocalBase = Model.Info.default(providerID, ergoLocalModelID)
          const ergoLocalModel: Model.Info = {
            ...ergoLocalBase,
            name: "Ergo E32 Maya-S (Local · $0)",
            enabled: true,
            capabilities: {
              ...ergoLocalBase.capabilities,
              tools: true,
              temperature: true,
              input: ["text"],
              output: ["text"]
            },
            compatibility: {
              reasoningField: "reasoning_content"
            },
            limit: {
              context: ergoLocalContextLimit,
              output: Math.min(
                DEFAULT_ERGO_LOCAL_OUTPUT_TOKENS,
                Math.floor(ergoLocalContextLimit / 4)
              )
            },
            cost: [
              {
                input: Money.USDPerMillionTokens.zero,
                output: Money.USDPerMillionTokens.zero,
                cache: {
                  read: Money.USDPerMillionTokens.zero,
                  write: Money.USDPerMillionTokens.zero
                }
              }
            ]
          }

          editor.add({
            info: {
              ...Provider.Info.empty(providerID),
              name: "Psionic",
              activation: "enabled",
              package: "@opencode/ai/providers/openai-compatible",
              settings: {
                baseURL: PSIONIC_PLACEHOLDER_BASE_URL,
                apiKey: "psionic-local"
              }
            },
            models: [model, ergoModel, ergoLocalModel]
          })
        })

        yield* ctx.session.hook(
          "http.request",
          (event) =>
            Effect.gen(function* () {
              let bodyText =
                event.request.method === "GET" || event.request.method === "HEAD"
                  ? undefined
                  : yield* Effect.promise(() => event.request.clone().text())

              let parsedBody: Record<string, unknown> | null = null
              if (bodyText !== undefined) {
                try {
                  const parsed = JSON.parse(bodyText) as unknown
                  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
                    parsedBody = parsed as Record<string, unknown>
                  }
                } catch {
                  // Leave non-JSON bodies untouched.
                }
              }

              const requestedModelRaw =
                typeof parsedBody?.["model"] === "string" ? parsedBody["model"] : ""
              const isErgoLocal = isPsionicErgoLocalModelId(requestedModelRaw)
              const isErgo = !isErgoLocal && isPsionicErgoModelId(requestedModelRaw)
              if (event.sessionID) {
                lastRequestWasErgoBySession.set(event.sessionID, isErgo)
                lastRequestWasErgoLocalBySession.set(event.sessionID, isErgoLocal)
              }

              let targetUrl: string
              const headers = new Headers(event.request.headers)
              headers.delete("authorization")
              headers.delete("content-length")
              headers.set("x-openagents-client", "opencode-v2-effect")

              if (isErgoLocal) {
                const rawErgoLocalBase = options.ensureErgoLocalServerBaseUrl
                  ? yield* Effect.promise(() => options.ensureErgoLocalServerBaseUrl!())
                  : (process.env["OA_PSIONIC_ERGO_LOCAL_URL"] ?? DEFAULT_ERGO_LOCAL_BASE_URL)
                targetUrl = resolvePsionicErgoChatCompletionsUrl(rawErgoLocalBase)
                if (parsedBody !== null) {
                  const rawBump = options.shouldBumpSampling?.(event.sessionID)
                  const repeatBump: boolean | 0 | 1 | 2 =
                    rawBump === true || rawBump === 1 || rawBump === 2 ? rawBump : 0
                  bodyText = JSON.stringify(
                    normalizePsionicErgoRequestBody(parsedBody, PSIONIC_ERGO_LOCAL_MODEL_ID, {
                      deterministic: process.env["OA_PSIONIC_DETERMINISTIC"] === "1",
                      repeatSamplingBump: repeatBump
                    })
                  )
                }
              } else if (isErgo) {
                const rawErgoBase = options.resolveErgoServerBaseUrl
                  ? yield* Effect.promise(() =>
                      Promise.resolve(options.resolveErgoServerBaseUrl!())
                    )
                  : (process.env["OA_PSIONIC_ERGO_URL"] ?? "")
                targetUrl = resolvePsionicErgoChatCompletionsUrl(rawErgoBase)
                const apiKey = (
                  options.getErgoApiKey?.() ??
                  process.env["OA_PSIONIC_ERGO_API_KEY"] ??
                  ""
                ).trim()
                if (apiKey.length > 0) {
                  headers.set(
                    "authorization",
                    apiKey.toLowerCase().startsWith("bearer ") ? apiKey : `Bearer ${apiKey}`
                  )
                }
                if (parsedBody !== null) {
                  const rawBump = options.shouldBumpSampling?.(event.sessionID)
                  const repeatBump: boolean | 0 | 1 | 2 =
                    rawBump === true || rawBump === 1 || rawBump === 2 ? rawBump : 0
                  bodyText = JSON.stringify(
                    normalizePsionicErgoRequestBody(parsedBody, PSIONIC_ERGO_MODEL_ID, {
                      deterministic: process.env["OA_PSIONIC_DETERMINISTIC"] === "1",
                      repeatSamplingBump: repeatBump
                    })
                  )
                }
              } else {
                const liveBaseUrl = yield* Effect.promise(() => options.ensureServerBaseUrl())
                targetUrl = resolvePsionicChatCompletionsUrl(liveBaseUrl)
                if (parsedBody !== null) {
                  const rawBump = options.shouldBumpSampling?.(event.sessionID)
                  const repeatBump: boolean | 0 | 1 | 2 =
                    rawBump === true || rawBump === 1 || rawBump === 2 ? rawBump : 0
                  const normalized = normalizePsionicRequestBody(parsedBody, {
                    reasoningEffort: options.getReasoningEffort?.() ?? "medium",
                    deterministic: process.env["OA_PSIONIC_DETERMINISTIC"] === "1",
                    repeatSamplingBump: repeatBump
                  })
                  bodyText = JSON.stringify(normalized)
                }
              }

              const nextRequest = new Request(targetUrl, {
                method: event.request.method,
                headers,
                ...(bodyText !== undefined ? { body: bodyText } : {})
              })
              requestStartPerf.set(nextRequest, performance.now())
              requestMeta.set(nextRequest, {
                isErgo,
                isErgoLocal,
                modelId: isErgoLocal
                  ? `${PSIONIC_PROVIDER_ID}/${PSIONIC_ERGO_LOCAL_MODEL_ID}`
                  : isErgo
                    ? `${PSIONIC_PROVIDER_ID}/${PSIONIC_ERGO_MODEL_ID}`
                    : `${PSIONIC_PROVIDER_ID}/${DEFAULT_PSIONIC_MODEL_ID}`,
                ...(event.sessionID ? { sessionId: event.sessionID } : {})
              })
              event.request = nextRequest
            }),
          { providerID: PSIONIC_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "http.response",
          (event) =>
            Effect.sync(() => {
              if (!options.onTelemetry) return
              const startPerfMs = requestStartPerf.get(event.request) ?? performance.now()
              const meta = requestMeta.get(event.request)
              const isErgo = meta?.isErgo === true || meta?.isErgoLocal === true
              event.response = wrapPsionicResponseForTelemetry(event.response, {
                startPerfMs,
                isDsparkActive: () => (isErgo ? true : options.isDsparkActive?.() === true),
                onTelemetry: options.onTelemetry,
                ...(isErgo ? { emitFallbackWithoutUsage: true } : {}),
                ...(meta?.modelId ? { modelId: meta.modelId } : {}),
                ...(meta?.sessionId ? { sessionId: meta.sessionId } : {})
              })
            }),
          { providerID: PSIONIC_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "retry",
          (event) =>
            Effect.gen(function* () {
              const status = event.error.status
              // Never retry HTTP 400 client/schema errors.
              if (status === 400) {
                event.decision = { retry: false }
                return
              }
              const sessionWasErgoLocal = event.sessionID
                ? lastRequestWasErgoLocalBySession.get(event.sessionID) === true
                : false
              if (sessionWasErgoLocal) {
                if (event.attempt > 2) {
                  event.decision = { retry: false }
                  return
                }
                if (status === undefined || status === 502 || status === 503) {
                  if (options.restartErgoLocalServer) {
                    const restarted = yield* Effect.promise(() =>
                      options
                        .restartErgoLocalServer!()
                        .then(() => true)
                        .catch(() => false)
                    )
                    if (!restarted) {
                      event.decision = { retry: false }
                      return
                    }
                  }
                  event.decision = { retry: true, delay: 300 }
                  return
                }
                event.decision = { retry: false }
                return
              }
              // Do not restart local Inkling sidecar when a remote Psionic Ergo request fails.
              const sessionWasErgo = event.sessionID
                ? lastRequestWasErgoBySession.get(event.sessionID) === true
                : false
              if (sessionWasErgo) {
                if (event.attempt <= 2 && (status === 502 || status === 503)) {
                  event.decision = { retry: true, delay: 400 }
                  return
                }
                event.decision = { retry: false }
                return
              }
              // OpenCode increments `attempt` before invoking the retry hook (initial try = 1,
              // first retry = 2, second retry = 3). Allow at most one restart-and-retry.
              if (event.attempt > 2) {
                event.decision = { retry: false }
                return
              }
              if (status === undefined || status === 502 || status === 503) {
                if (options.restartServer) {
                  const restarted = yield* Effect.promise(() =>
                    options
                      .restartServer!()
                      .then(() => true)
                      .catch(() => false)
                  )
                  if (!restarted) {
                    event.decision = { retry: false }
                    return
                  }
                }
                event.decision = { retry: true, delay: 250 }
                return
              }
              event.decision = { retry: false }
            }),
          { providerID: PSIONIC_PROVIDER_ID }
        )
      })
  })
