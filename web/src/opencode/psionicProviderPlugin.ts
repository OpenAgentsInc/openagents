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

export const PSIONIC_PROVIDER_ID = "psionic"
export const DEFAULT_PSIONIC_MODEL_ID = "inkling-2-mini"

const PSIONIC_PLACEHOLDER_BASE_URL = "http://127.0.0.1:18794/v1"
const PSIONIC_ATTACHMENT_OMITTED_TEXT = "[Attachment omitted: local Inkling 2 Mini is text-only]"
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
  readonly onTelemetry?: ((telemetry: PsionicTurnTelemetry) => void) | undefined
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

export const computePsionicTurnTelemetry = (input: {
  readonly usage: PsionicRawUsage
  readonly startPerfMs: number
  readonly firstTokenPerfMs: number | null
  readonly lastTokenPerfMs: number | null
  readonly endPerfMs: number
  readonly dsparkActive: boolean
  readonly atMs?: number | undefined
}): PsionicTurnTelemetry => {
  const rawElapsed = Math.max(0, input.endPerfMs - input.startPerfMs)
  const elapsedMs = Math.max(1, Math.round(rawElapsed))
  const prefillMs =
    input.firstTokenPerfMs !== null
      ? Math.max(0, Math.round(input.firstTokenPerfMs - input.startPerfMs))
      : 0
  const rawDecode =
    input.firstTokenPerfMs !== null
      ? Math.max(0, (input.lastTokenPerfMs ?? input.endPerfMs) - input.firstTokenPerfMs)
      : rawElapsed
  const decodeMs = Math.max(1, Math.round(rawDecode > 0 ? rawDecode : rawElapsed))

  let decodeTokPerSec = 0
  if (input.usage.completionTokens > 0) {
    if (input.firstTokenPerfMs !== null && rawDecode >= 5 && input.usage.completionTokens > 1) {
      decodeTokPerSec =
        Math.round(((input.usage.completionTokens - 1) / (rawDecode / 1000)) * 10) / 10
    } else {
      const denomSec = Math.max(0.001, rawElapsed / 1000)
      decodeTokPerSec = Math.round((input.usage.completionTokens / denomSec) * 10) / 10
    }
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
    dsparkActive: input.dsparkActive,
    costUsd: 0,
    atMs: input.atMs ?? Date.now()
  }
}

const sseChunkHasGeneratedDelta = (payload: unknown): boolean => {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return false
  const choices = (payload as Record<string, unknown>)["choices"]
  if (!Array.isArray(choices) || choices.length === 0) return false
  const first = choices[0]
  if (typeof first !== "object" || first === null) return false
  const delta = (first as Record<string, unknown>)["delta"]
  if (typeof delta !== "object" || delta === null) return false
  const d = delta as Record<string, unknown>
  if (typeof d["content"] === "string" && d["content"].length > 0) return true
  if (typeof d["reasoning_content"] === "string" && d["reasoning_content"].length > 0) return true
  if (Array.isArray(d["tool_calls"]) && d["tool_calls"].length > 0) return true
  return false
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
    readonly onTelemetry: (telemetry: PsionicTurnTelemetry) => void
  }
): Response => {
  if (!response.ok || !response.body) return response
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase()
  const isSse = contentType.includes("text/event-stream")
  const decoder = new TextDecoder("utf-8")

  let lineBuf = ""
  let jsonBuf = ""
  let jsonOverflow = false
  let firstTokenPerfMs: number | null = null
  let lastTokenPerfMs: number | null = null
  let lastUsage: PsionicRawUsage | null = null
  let reported = false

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
      if (sseChunkHasGeneratedDelta(parsed)) {
        const now = performance.now()
        if (firstTokenPerfMs === null) firstTokenPerfMs = now
        lastTokenPerfMs = now
      }
      const usage = extractPsionicUsageFromPayload(parsed)
      if (usage !== null) {
        lastUsage = usage
      }
    } catch {
      // Ignore partial or non-JSON SSE data frames.
    }
  }

  const emitOnce = () => {
    if (reported || lastUsage === null) return
    reported = true
    const telemetry = computePsionicTurnTelemetry({
      usage: lastUsage,
      startPerfMs: opts.startPerfMs,
      firstTokenPerfMs,
      lastTokenPerfMs,
      endPerfMs: performance.now(),
      dsparkActive: opts.isDsparkActive()
    })
    try {
      opts.onTelemetry(telemetry)
    } catch {
      // Telemetry listeners must never break streaming inference.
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

  if (next["reasoning_effort"] === undefined) {
    next["reasoning_effort"] = options.reasoningEffort
  }

  if (Array.isArray(next["messages"])) {
    let messagesChanged = false
    const sanitizedMessages = next["messages"].map((entry) => {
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
        const requestStartPerf = new WeakMap<Request, number>()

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

          editor.add({
            info: {
              ...Provider.Info.empty(providerID),
              name: "Psionic Local",
              activation: "enabled",
              package: "@opencode/ai/providers/openai-compatible",
              settings: {
                baseURL: PSIONIC_PLACEHOLDER_BASE_URL,
                apiKey: "psionic-local"
              }
            },
            models: [model]
          })
        })

        yield* ctx.session.hook(
          "http.request",
          (event) =>
            Effect.gen(function* () {
              const liveBaseUrl = yield* Effect.promise(() => options.ensureServerBaseUrl())
              const targetUrl = resolvePsionicChatCompletionsUrl(liveBaseUrl)

              const headers = new Headers(event.request.headers)
              headers.delete("authorization")
              headers.delete("content-length")
              headers.set("x-openagents-client", "opencode-v2-effect")

              let bodyText =
                event.request.method === "GET" || event.request.method === "HEAD"
                  ? undefined
                  : yield* Effect.promise(() => event.request.clone().text())

              if (bodyText !== undefined) {
                try {
                  const parsed = JSON.parse(bodyText) as unknown
                  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
                    const normalized = normalizePsionicRequestBody(
                      parsed as Record<string, unknown>,
                      {
                        reasoningEffort: options.getReasoningEffort?.() ?? "medium",
                        deterministic: process.env["OA_PSIONIC_DETERMINISTIC"] === "1"
                      }
                    )
                    bodyText = JSON.stringify(normalized)
                  }
                } catch {
                  // Leave non-JSON bodies untouched.
                }
              }

              const nextRequest = new Request(targetUrl, {
                method: event.request.method,
                headers,
                ...(bodyText !== undefined ? { body: bodyText } : {})
              })
              requestStartPerf.set(nextRequest, performance.now())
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
              event.response = wrapPsionicResponseForTelemetry(event.response, {
                startPerfMs,
                isDsparkActive: () => options.isDsparkActive?.() === true,
                onTelemetry: options.onTelemetry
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
