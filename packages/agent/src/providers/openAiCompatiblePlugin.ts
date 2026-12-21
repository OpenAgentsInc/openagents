/**
 * Shared OpenAI-compatible provider & streaming telemetry helpers for OpenCode v2.
 *
 * Provides:
 * - Zero-copy SSE/JSON response telemetry wrapping (`wrapProviderResponseForTelemetry`)
 *   for TTFT, decode tok/s, KV prefix cache hit rate, and token usage.
 * - Typed OpenAI-compatible `Model.Info` / `Provider.Info` builders, JSON request body parsing,
 *   BYOK Bearer header normalization, `stream_options.include_usage` injection, and foreign
 *   Google `thought_signature` stripping shared across `psionic`, `fireworks`, `subq`, and
 *   generic `ByokProviderDescriptor` plugins.
 */
import type { ByokProviderDescriptor } from "@openagentsinc/shared/provider-descriptors.ts"
import { stripForeignGoogleThoughtSignatures } from "@openagentsinc/shared/vertex-thoughts.ts"
import { Model, Plugin, Provider } from "../engine/pluginContract.ts"
import { Money } from "../engine/pluginContract.ts"
import { Effect } from "effect"
import { stripEmptyWireToolsAndSystemInBody } from "./wireToolSanitizer.ts"

export interface ProviderTurnTelemetry {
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
  readonly draftK?: number | undefined
  readonly xmlSkippedTokens?: number | undefined
  readonly visionTokens?: number | undefined
  readonly requestRawBytes?: number | undefined
  readonly requestWireBytes?: number | undefined
  readonly requestEncoding?: "identity" | "zstd" | "gzip" | undefined
  readonly compressMs?: number | undefined
}

export interface ProviderServerMetrics {
  readonly ttftMs?: number | undefined
  readonly prefillMs?: number | undefined
  readonly decodeMs?: number | undefined
  readonly decodeTokPerSec?: number | undefined
  readonly avgAccept?: number | undefined
  readonly draftK?: number | undefined
  readonly xmlSkippedTokens?: number | undefined
  readonly visionTokens?: number | undefined
  readonly dsparkActive?: boolean | undefined
  readonly mtpActive?: boolean | undefined
  readonly cachedTokens?: number | undefined
}

export interface ProviderStreamProgress {
  readonly modelId?: string | undefined
  readonly sessionId?: string | undefined
  readonly isReasoning: boolean
  readonly isToolCall: boolean
  readonly completionTokens: number
  readonly reasoningTokens: number
  readonly ttftMs: number
  readonly instantTokPerSec: number
  readonly latestPiece: string
  readonly atMs: number
}

export interface ProviderRawUsage {
  readonly promptTokens: number
  readonly cachedTokens: number
  readonly completionTokens: number
  readonly reasoningTokens: number
}

export interface WrapProviderResponseTelemetryOptions {
  readonly startPerfMs: number
  readonly isDsparkActive?: (() => boolean) | undefined
  readonly onTelemetry?: ((telemetry: ProviderTurnTelemetry) => void) | undefined
  readonly onStreamProgress?: ((progress: ProviderStreamProgress) => void) | undefined
  readonly nowPerfMs?: (() => number) | undefined
  readonly emitFallbackWithoutUsage?: boolean | undefined
  readonly modelId?: string | undefined
  readonly sessionId?: string | undefined
  readonly requestRawBytes?: number | undefined
  readonly requestWireBytes?: number | undefined
  readonly requestEncoding?: "identity" | "zstd" | "gzip" | undefined
  readonly compressMs?: number | undefined
}

const finiteNonNegativeInt = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0

/**
 * Extracts OpenAI/Psionic token + KV prefix cache + reasoning usage fields from
 * either a `/v1/chat/completions` (SSE/JSON) or `/v1/responses` payload object.
 */
export const extractProviderUsageFromPayload = (payload: unknown): ProviderRawUsage | null => {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null
  const rec = payload as Record<string, unknown>
  const nestedResp =
    typeof rec["response"] === "object" && rec["response"] !== null && !Array.isArray(rec["response"])
      ? (rec["response"] as Record<string, unknown>)
      : null
  const usage = rec["usage"] ?? nestedResp?.["usage"]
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
  const cachedTokens = finiteNonNegativeInt(
    promptDetails?.["cached_tokens"] ?? u["cached_tokens"] ?? u["cachedTokens"]
  )
  const completionTokens = finiteNonNegativeInt(u["completion_tokens"] ?? u["output_tokens"])
  const reasoningTokens = finiteNonNegativeInt(
    completionDetails?.["reasoning_tokens"] ?? u["reasoning_tokens"] ?? u["reasoningTokens"]
  )
  return {
    promptTokens,
    cachedTokens: Math.min(cachedTokens, promptTokens > 0 ? promptTokens : cachedTokens),
    completionTokens,
    reasoningTokens
  }
}

export const extractProviderServerMetricsFromPayload = (
  payload: unknown
): ProviderServerMetrics | null => {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null
  const rec = payload as Record<string, unknown>
  const nestedResp =
    typeof rec["response"] === "object" && rec["response"] !== null && !Array.isArray(rec["response"])
      ? (rec["response"] as Record<string, unknown>)
      : null
  const raw = rec["psionic_metrics"] ?? nestedResp?.["psionic_metrics"]
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const m = raw as Record<string, unknown>
  const finitePos = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined
  const ttftMs = finitePos(m["ttft_ms"] ?? m["ttftMs"])
  const prefillMs = finitePos(m["prefill_ms"] ?? m["prefillMs"])
  const decodeMs = finitePos(m["decode_ms"] ?? m["decodeMs"])
  const decodeTokPerSec = finitePos(m["decode_tok_s"] ?? m["decodeTokPerSec"])
  const avgAccept = finitePos(m["avg_accept"] ?? m["avgAccept"])
  const rawDraftK = finitePos(m["draft_k"] ?? m["draftK"])
  const draftK = rawDraftK !== undefined ? Math.round(rawDraftK) : undefined
  const rawXmlSkipped = finitePos(m["xml_skipped_tokens"] ?? m["xmlSkippedTokens"])
  const xmlSkippedTokens = rawXmlSkipped !== undefined ? Math.round(rawXmlSkipped) : undefined
  const rawVisionTokens = finitePos(m["vision_tokens"] ?? m["visionTokens"])
  const visionTokens = rawVisionTokens !== undefined ? Math.round(rawVisionTokens) : undefined
  const rawCached = finitePos(m["cached_tokens"] ?? m["cachedTokens"])
  const cachedTokens = rawCached !== undefined ? Math.round(rawCached) : undefined
  const dsparkActive =
    typeof m["dspark_active"] === "boolean"
      ? m["dspark_active"]
      : typeof m["dsparkActive"] === "boolean"
        ? m["dsparkActive"]
        : undefined
  const mtpActive =
    typeof m["mtp_active"] === "boolean"
      ? m["mtp_active"]
      : typeof m["mtpActive"] === "boolean"
        ? m["mtpActive"]
        : undefined
  if (
    ttftMs === undefined &&
    prefillMs === undefined &&
    decodeMs === undefined &&
    decodeTokPerSec === undefined &&
    avgAccept === undefined &&
    draftK === undefined &&
    xmlSkippedTokens === undefined &&
    visionTokens === undefined &&
    cachedTokens === undefined &&
    dsparkActive === undefined &&
    mtpActive === undefined
  ) {
    return null
  }
  return {
    ...(ttftMs !== undefined ? { ttftMs } : {}),
    ...(prefillMs !== undefined ? { prefillMs } : {}),
    ...(decodeMs !== undefined ? { decodeMs } : {}),
    ...(decodeTokPerSec !== undefined ? { decodeTokPerSec } : {}),
    ...(avgAccept !== undefined ? { avgAccept } : {}),
    ...(draftK !== undefined ? { draftK } : {}),
    ...(xmlSkippedTokens !== undefined ? { xmlSkippedTokens } : {}),
    ...(visionTokens !== undefined ? { visionTokens } : {}),
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
    ...(dsparkActive !== undefined ? { dsparkActive } : {}),
    ...(mtpActive !== undefined ? { mtpActive } : {})
  }
}

export const computeProviderTurnTelemetry = (input: {
  readonly usage: ProviderRawUsage
  readonly startPerfMs: number
  readonly firstTokenPerfMs: number | null
  readonly lastTokenPerfMs: number | null
  readonly endPerfMs: number
  readonly dsparkActive: boolean
  readonly atMs?: number | undefined
  readonly serverMetrics?: ProviderServerMetrics | null | undefined
  readonly modelId?: string | undefined
  readonly sessionId?: string | undefined
  readonly requestRawBytes?: number | undefined
  readonly requestWireBytes?: number | undefined
  readonly requestEncoding?: "identity" | "zstd" | "gzip" | undefined
  readonly compressMs?: number | undefined
}): ProviderTurnTelemetry => {
  const sm = input.serverMetrics ?? null
  const rawElapsed = Math.max(0, input.endPerfMs - input.startPerfMs)
  const elapsedMs = Math.max(1, Math.round(rawElapsed))
  const prefillMs =
    sm?.prefillMs !== undefined && sm.prefillMs > 0
      ? Math.round(sm.prefillMs)
      : sm?.ttftMs !== undefined && sm.ttftMs > 0
        ? Math.round(sm.ttftMs)
        : input.firstTokenPerfMs !== null
          ? Math.max(0, Math.round(input.firstTokenPerfMs - input.startPerfMs))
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

  const rawCached =
    input.usage.cachedTokens > 0 ? input.usage.cachedTokens : (sm?.cachedTokens ?? 0)
  const effectiveCachedTokens =
    input.usage.promptTokens > 0 ? Math.min(rawCached, input.usage.promptTokens) : rawCached
  const cacheHitRate =
    input.usage.promptTokens > 0
      ? Math.round(
          Math.max(0, Math.min(1, effectiveCachedTokens / input.usage.promptTokens)) * 10_000
        ) / 10_000
      : 0

  return {
    decodeTokPerSec,
    promptTokens: input.usage.promptTokens,
    cachedTokens: effectiveCachedTokens,
    cacheHitRate,
    completionTokens: input.usage.completionTokens,
    reasoningTokens: input.usage.reasoningTokens,
    prefillMs,
    decodeMs,
    elapsedMs,
    dsparkActive: Boolean(sm?.mtpActive ?? sm?.dsparkActive ?? input.dsparkActive),
    costUsd: 0,
    atMs: input.atMs ?? Date.now(),
    ...(input.modelId ? { modelId: input.modelId } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(sm?.avgAccept !== undefined ? { avgAccept: sm.avgAccept } : {}),
    ...(sm?.draftK !== undefined ? { draftK: sm.draftK } : {}),
    ...(sm?.xmlSkippedTokens !== undefined ? { xmlSkippedTokens: sm.xmlSkippedTokens } : {}),
    ...(sm?.visionTokens !== undefined ? { visionTokens: sm.visionTokens } : {}),
    ...(input.requestRawBytes !== undefined ? { requestRawBytes: input.requestRawBytes } : {}),
    ...(input.requestWireBytes !== undefined ? { requestWireBytes: input.requestWireBytes } : {}),
    ...(input.requestEncoding !== undefined ? { requestEncoding: input.requestEncoding } : {}),
    ...(input.compressMs !== undefined ? { compressMs: input.compressMs } : {})
  }
}

interface SseGeneratedDeltaInfo {
  readonly isReasoning: boolean
  readonly isToolCall: boolean
  readonly piece: string
}

const extractSseGeneratedDelta = (payload: unknown): SseGeneratedDeltaInfo | null => {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null
  const rec = payload as Record<string, unknown>
  const evType = typeof rec["type"] === "string" ? rec["type"] : ""
  if (evType === "response.reasoning_summary_text.delta" || evType === "response.reasoning_text.delta") {
    const piece = typeof rec["delta"] === "string" ? rec["delta"] : ""
    return piece.length > 0 ? { isReasoning: true, isToolCall: false, piece: piece.slice(0, 20) } : null
  }
  if (evType === "response.output_text.delta") {
    const piece = typeof rec["delta"] === "string" ? rec["delta"] : ""
    return piece.length > 0 ? { isReasoning: false, isToolCall: false, piece: piece.slice(0, 20) } : null
  }
  if (
    evType === "response.function_call_arguments.delta" ||
    evType === "response.function_call_arguments.done"
  ) {
    return { isReasoning: false, isToolCall: true, piece: "<tool_call>" }
  }
  const choices = rec["choices"]
  if (!Array.isArray(choices) || choices.length === 0) return null
  const first = choices[0]
  if (typeof first !== "object" || first === null) return null
  const delta = (first as Record<string, unknown>)["delta"]
  if (typeof delta !== "object" || delta === null) return null
  const d = delta as Record<string, unknown>

  if (typeof d["reasoning_content"] === "string" && d["reasoning_content"].length > 0) {
    return { isReasoning: true, isToolCall: false, piece: d["reasoning_content"].slice(0, 20) }
  }
  if (typeof d["reasoning"] === "string" && d["reasoning"].length > 0) {
    return { isReasoning: true, isToolCall: false, piece: d["reasoning"].slice(0, 20) }
  }

  if (Array.isArray(d["tool_calls"]) && d["tool_calls"].length > 0) {
    return { isReasoning: false, isToolCall: true, piece: "<tool_call>" }
  }

  if (typeof d["content"] === "string" && d["content"].length > 0) {
    return { isReasoning: false, isToolCall: false, piece: d["content"].slice(0, 20) }
  }

  return null
}

const MAX_NON_STREAM_TELEMETRY_CHARS = 4 * 1024 * 1024

/**
 * Wraps an OpenAI-compatible HTTP response stream in a zero-copy passthrough ReadableStream
 * that captures SSE/JSON usage, prefill/decode wall times, KV prefix cache hit rate, and decode tok/s.
 */
export const wrapProviderResponseForTelemetry = (
  response: Response,
  opts: WrapProviderResponseTelemetryOptions
): Response => {
  if (!response.ok || !response.body) return response
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase()
  const isSse = contentType.includes("text/event-stream")
  const decoder = new TextDecoder("utf-8")
  const nowPerf = opts.nowPerfMs ?? (() => performance.now())
  const isDsparkActive = opts.isDsparkActive ?? (() => false)

  let lineBuf = ""
  let jsonBuf = ""
  let jsonOverflow = false
  let firstTokenPerfMs: number | null = null
  let lastTokenPerfMs: number | null = null
  let lastUsage: ProviderRawUsage | null = null
  let lastServerMetrics: ProviderServerMetrics | null = null
  let reportedTelemetry = false
  let completionTokensSoFar = 0
  let reasoningTokensSoFar = 0
  let lastProgressPerfMs = -1000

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
      const usage = extractProviderUsageFromPayload(parsed)
      if (usage !== null) {
        lastUsage = usage
        completionTokensSoFar = Math.max(completionTokensSoFar, usage.completionTokens)
        reasoningTokensSoFar = Math.max(reasoningTokensSoFar, usage.reasoningTokens)
      }
      const sm = extractProviderServerMetricsFromPayload(parsed)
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
        if (opts.onStreamProgress && now - lastProgressPerfMs >= 75) {
          lastProgressPerfMs = now
          const decodeElapsedSec = Math.max(0.01, (now - firstTokenPerfMs) / 1000)
          const instantTokPerSec =
            completionTokensSoFar > 1
              ? Math.round(((completionTokensSoFar - 1) / decodeElapsedSec) * 10) / 10
              : 0
          try {
            opts.onStreamProgress({
              ...(opts.modelId ? { modelId: opts.modelId } : {}),
              ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
              isReasoning: deltaInfo.isReasoning,
              isToolCall: deltaInfo.isToolCall,
              completionTokens: completionTokensSoFar,
              reasoningTokens: reasoningTokensSoFar,
              ttftMs: Math.max(0, Math.round(firstTokenPerfMs - opts.startPerfMs)),
              instantTokPerSec,
              latestPiece: deltaInfo.piece,
              atMs: Date.now()
            })
          } catch {
            // Progress listeners must never break streaming inference.
          }
        }
      }
    } catch {
      // Ignore partial or non-JSON SSE data frames.
    }
  }

  const emitOnce = () => {
    const effectiveUsage: ProviderRawUsage | null =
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
      const telemetry = computeProviderTurnTelemetry({
        usage: effectiveUsage,
        startPerfMs: opts.startPerfMs,
        firstTokenPerfMs,
        lastTokenPerfMs,
        endPerfMs: nowPerf(),
        dsparkActive: isDsparkActive(),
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
              const usage = extractProviderUsageFromPayload(parsed)
              if (usage !== null) lastUsage = usage
              const sm = extractProviderServerMetricsFromPayload(parsed)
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

export const ZERO_OPENAI_COMPAT_MODEL_COST: Model.Info["cost"] = [
  {
    input: Money.USDPerMillionTokens.zero,
    output: Money.USDPerMillionTokens.zero,
    cache: {
      read: Money.USDPerMillionTokens.zero,
      write: Money.USDPerMillionTokens.zero
    }
  }
]

export interface OpenAiCompatibleModelBuilderInput {
  readonly providerID: Provider.ID
  readonly modelId: string
  readonly name: string
  readonly contextLimit: number
  readonly outputLimit: number
  readonly supportsTools?: boolean | undefined
  readonly supportsTemperature?: boolean | undefined
  readonly supportsImages?: boolean | undefined
  readonly compatibility?: Model.Info["compatibility"] | undefined
  readonly cost?: Model.Info["cost"] | undefined
}

export const buildOpenAiCompatibleModelInfo = (
  input: OpenAiCompatibleModelBuilderInput
): Model.Info => {
  const modelID = Model.ID.make(input.modelId)
  const base = Model.Info.default(input.providerID, modelID)
  return {
    ...base,
    name: input.name,
    enabled: true,
    capabilities: {
      ...base.capabilities,
      tools: input.supportsTools ?? true,
      temperature: input.supportsTemperature ?? true,
      input: input.supportsImages ? ["text", "image"] : ["text"],
      output: ["text"]
    },
    ...(input.compatibility !== undefined ? { compatibility: input.compatibility } : {}),
    limit: {
      context: input.contextLimit,
      output: input.outputLimit
    },
    cost: input.cost ?? ZERO_OPENAI_COMPAT_MODEL_COST
  }
}

export const buildOpenAiCompatibleProviderEntry = (input: {
  readonly providerID: Provider.ID
  readonly name: string
  readonly baseURL: string
  readonly apiKey: string
  readonly models: Array<Model.Info>
}): { readonly info: Provider.Info; readonly models: Array<Model.Info> } => ({
  info: {
    ...Provider.Info.empty(input.providerID),
    name: input.name,
    activation: "enabled",
    package: "openai-compatible",
    settings: {
      baseURL: input.baseURL,
      apiKey: input.apiKey
    }
  },
  models: input.models
})

export const readJsonRequestBody = (
  request: Request
): Effect.Effect<
  {
    readonly bodyText: string | undefined
    readonly parsedBody: Record<string, unknown> | null
  },
  never
> =>
  Effect.gen(function* () {
    const bodyText =
      request.method === "GET" || request.method === "HEAD"
        ? undefined
        : yield* Effect.promise(() => request.clone().text())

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
    return { bodyText, parsedBody }
  })

export interface BuildOpenAiCompatibleHeadersOptions {
  readonly apiKey?: string | null | undefined
  readonly stripAuthorization?: boolean | undefined
  readonly isStream?: boolean | undefined
  readonly setStreamAcceptHeader?: boolean | undefined
  readonly hasBody?: boolean | undefined
  readonly ensureJsonContentType?: boolean | undefined
  readonly clientHeader?: string | undefined
}

export const buildOpenAiCompatibleHeaders = (
  baseHeaders: HeadersInit,
  options: BuildOpenAiCompatibleHeadersOptions = {}
): Headers => {
  const headers = new Headers(baseHeaders)
  headers.delete("content-length")
  if (options.stripAuthorization) {
    headers.delete("authorization")
  }
  const cleanKey = (options.apiKey ?? "").trim()
  if (cleanKey.length > 0) {
    headers.set(
      "authorization",
      cleanKey.toLowerCase().startsWith("bearer ") ? cleanKey : `Bearer ${cleanKey}`
    )
  }
  if (options.setStreamAcceptHeader && options.isStream) {
    headers.set("accept", "text/event-stream")
  }
  if (options.ensureJsonContentType && options.hasBody && !headers.has("content-type")) {
    headers.set("content-type", "application/json")
  }
  if (options.clientHeader) {
    headers.set("x-openagents-client", options.clientHeader)
  }
  return headers
}

export const ensureStreamIncludeUsage = (body: Record<string, unknown>): void => {
  if (body["stream"] === true) {
    const existingOpts =
      typeof body["stream_options"] === "object" &&
      body["stream_options"] !== null &&
      !Array.isArray(body["stream_options"])
        ? (body["stream_options"] as Record<string, unknown>)
        : {}
    if (existingOpts["include_usage"] !== true) {
      body["stream_options"] = {
        ...existingOpts,
        include_usage: true
      }
    }
  }
}

export const stripForeignThoughtSignaturesInBody = (body: Record<string, unknown>): void => {
  if (Array.isArray(body["messages"])) {
    const sigStripped = stripForeignGoogleThoughtSignatures(body["messages"])
    if (sigStripped.mutated) {
      body["messages"] = sigStripped.messages
    }
  }
}

export interface TrackedOpenAiRequestMeta {
  readonly modelId: string
  readonly sessionId?: string | undefined
}

export interface OpenAiCompatibleTelemetryTracker<
  M extends TrackedOpenAiRequestMeta = TrackedOpenAiRequestMeta
> {
  readonly buildTrackedRequest: (input: {
    readonly targetUrl: string
    readonly method: string
    readonly headers: Headers
    readonly bodyText: string | undefined
    readonly signal?: AbortSignal | undefined
    readonly meta: M
  }) => Request
  readonly wrapResponse: (
    request: Request,
    response: Response,
    options: {
      readonly onTelemetry?: ((telemetry: ProviderTurnTelemetry) => void) | undefined
      readonly onStreamProgress?: ((progress: ProviderStreamProgress) => void) | undefined
      readonly isDsparkActive?: ((meta: M | undefined) => boolean) | undefined
      readonly emitFallbackWithoutUsage?: ((meta: M | undefined) => boolean) | undefined
    }
  ) => Response
}

export const createOpenAiCompatibleTelemetryTracker = <
  M extends TrackedOpenAiRequestMeta = TrackedOpenAiRequestMeta
>(): OpenAiCompatibleTelemetryTracker<M> => {
  const requestStartPerf = new WeakMap<Request, number>()
  const requestMeta = new WeakMap<Request, M>()
  return {
    buildTrackedRequest: ({ targetUrl, method, headers, bodyText, signal, meta }) => {
      const nextRequest = new Request(targetUrl, {
        method,
        headers,
        ...(bodyText !== undefined ? { body: bodyText } : {}),
        ...(signal !== undefined ? { signal } : {})
      })
      requestStartPerf.set(nextRequest, performance.now())
      requestMeta.set(nextRequest, meta)
      return nextRequest
    },
    wrapResponse: (request, response, options) => {
      if (!options.onTelemetry && !options.onStreamProgress) return response
      const startPerfMs = requestStartPerf.get(request) ?? performance.now()
      const meta = requestMeta.get(request)
      const emitFallback = options.emitFallbackWithoutUsage
        ? options.emitFallbackWithoutUsage(meta)
        : true
      return wrapProviderResponseForTelemetry(response, {
        startPerfMs,
        isDsparkActive: () => (options.isDsparkActive ? options.isDsparkActive(meta) : false),
        onTelemetry: options.onTelemetry,
        onStreamProgress: options.onStreamProgress,
        ...(emitFallback ? { emitFallbackWithoutUsage: true } : {}),
        ...(meta?.modelId ? { modelId: meta.modelId } : {}),
        ...(meta?.sessionId ? { sessionId: meta.sessionId } : {})
      })
    }
  }
}

export interface DescriptorProviderRuntimeConfig {
  readonly getApiKey?: () => string | null | Promise<string | null>
  readonly getBaseUrl?: () => string | undefined
  readonly onTelemetry?: (telemetry: ProviderTurnTelemetry) => void
}

export function classifyDescriptorHttpError(status: number): "fail_fast" | "retryable" {
  if (status === 400 || status === 401 || status === 403 || status === 404 || status === 422) {
    return "fail_fast"
  }
  return "retryable"
}

export function normalizeDescriptorBaseUrl(rawUrl: string | undefined, fallback: string): string {
  return (rawUrl?.trim() || fallback).trim().replace(/\/+$/, "")
}

export function createDescriptorProviderPlugin(
  descriptor: ByokProviderDescriptor,
  options: DescriptorProviderRuntimeConfig = {}
) {
  const pluginId = `openagents.provider.${descriptor.providerId}`
  const providerID = Provider.ID.make(descriptor.providerId)
  const placeholderKey = `oa-${descriptor.providerId}-placeholder`

  return Plugin.define({
    id: pluginId,
    effect: (ctx) =>
      Effect.gen(function* () {
        const telemetryTracker = createOpenAiCompatibleTelemetryTracker()

        yield* ctx.provider.transform((editor) => {
          const baseUrl = normalizeDescriptorBaseUrl(
            options.getBaseUrl?.(),
            descriptor.defaultBaseUrl
          )
          const models: Array<Model.Info> = descriptor.models.map((spec) =>
            buildOpenAiCompatibleModelInfo({
              providerID,
              modelId: spec.id,
              name: spec.label,
              contextLimit: spec.contextWindow,
              outputLimit: spec.maxOutputTokens,
              supportsTools: spec.supportsTools,
              supportsTemperature: true,
              supportsImages: spec.inputModalities.includes("image"),
              ...(spec.reasoningMode === "reasoning_content"
                ? { compatibility: { reasoningField: "reasoning_content" as const } }
                : {})
            })
          )

          editor.add(
            buildOpenAiCompatibleProviderEntry({
              providerID,
              name: descriptor.displayName,
              baseURL: baseUrl,
              apiKey: placeholderKey,
              models
            })
          )
        })

        yield* ctx.session.hook(
          "http.request",
          (event) =>
            Effect.gen(function* () {
              const resolvedRaw = options.getApiKey
                ? yield* Effect.promise(() => Promise.resolve(options.getApiKey!()))
                : undefined
              let apiKey = (resolvedRaw ?? "").trim()
              if (apiKey.length === 0) {
                for (const envVar of descriptor.envVars) {
                  const val = process.env[envVar]?.trim() ?? ""
                  if (val.length > 0) {
                    apiKey = val
                    break
                  }
                }
              }
              if (descriptor.authKind === "bearer_key" && apiKey.length === 0) {
                return yield* Effect.die(
                  new Error(
                    `${descriptor.displayName} API key is not configured. Add your API key in Settings → ${descriptor.displayName}.`
                  )
                )
              }

              const { bodyText: initialBodyText, parsedBody } = yield* readJsonRequestBody(
                event.request
              )
              let bodyText = initialBodyText

              const baseUrl = normalizeDescriptorBaseUrl(
                options.getBaseUrl?.(),
                descriptor.defaultBaseUrl
              )
              const targetUrl = `${baseUrl}/chat/completions`
              const headers = buildOpenAiCompatibleHeaders(event.request.headers, {
                apiKey,
                isStream: parsedBody?.["stream"] === true,
                setStreamAcceptHeader: true,
                hasBody: bodyText !== undefined,
                ensureJsonContentType: true
              })

              let logicalModelId =
                descriptor.models[0]?.optionId ?? `${descriptor.providerId}/default`
              if (parsedBody !== null) {
                const nextBody: Record<string, unknown> = { ...parsedBody }
                stripForeignThoughtSignaturesInBody(nextBody)
                stripEmptyWireToolsAndSystemInBody(nextBody)
                const rawModel =
                  typeof nextBody["model"] === "string" ? nextBody["model"].trim() : ""
                if (rawModel.length > 0) {
                  logicalModelId = rawModel.startsWith(`${descriptor.providerId}/`)
                    ? rawModel
                    : `${descriptor.providerId}/${rawModel}`
                }
                bodyText = JSON.stringify(nextBody)
              }

              event.request = telemetryTracker.buildTrackedRequest({
                targetUrl,
                method: event.request.method,
                headers,
                bodyText,
                meta: {
                  modelId: logicalModelId,
                  ...(event.sessionID ? { sessionId: event.sessionID } : {})
                }
              })
            }),
          { providerID: descriptor.providerId }
        )

        yield* ctx.session.hook(
          "http.response",
          (event) =>
            Effect.sync(() => {
              event.response = telemetryTracker.wrapResponse(event.request, event.response, {
                onTelemetry: options.onTelemetry
              })
            }),
          { providerID: descriptor.providerId }
        )
      })
  })
}
