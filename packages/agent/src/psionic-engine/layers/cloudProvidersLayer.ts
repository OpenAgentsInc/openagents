/**
 * `#capabilities/cloud`-gated `CloudProvidersLayer` (`InferenceProviderRegistry`)
 * for `PsionicEngine` (`#14899` Slice 2).
 *
 * IMPORTANT: Never imported by `packages/agent/src/psionic-engine/index.ts` so
 * `local-psionic` builds physically retain 0 cloud bytes (`verify-local-bundle.ts`).
 *
 * Capabilities:
 * - Delegates strict-loopback Psionic endpoints (`127.0.0.1`, `[::1]`, `localhost`)
 *   directly to `LocalPsionicProviderLayer` (`: oa-status `, `qwen4XmlToolCalls`, single-slot prewarm).
 * - Routes 100% of Google / Gemini models (`google/gemini-*`, `gemini-*`, `openagents/neon`,
 *   `openagents/carbon`, `openagents/helium`) strictly through the OpenAgents API
 *   (`https://openagents.com/api/v1`, `https://staging.openagents.com/api/v1`, or loopback gateway);
 *   fails closed (`403`) on direct `generativelanguage.googleapis.com` or `aiplatform.googleapis.com` URLs.
 * - Enforces Confidential Qwen4 (`openagents/pq4a-confidential`, `confidential/*`) fail-closed
 *   TEE non-downgrade (`x-openagents-zdr: required`, `store: false`, never falling back to non-TEE).
 * - Applies `applyVertexThinkingConfig` + `createVertexThoughtSseTransformStream` (`thoughtSignature`
 *   lineage preservation) + `encodeOutboundInferencePayload` Zstd/Gzip uplink compression on
 *   OpenAgents Cloud requests, plus single `401` WorkOS token refresh.
 * - Streams Anthropic Messages API (`/v1/messages` SSE with ephemeral `cache_control`),
 *   OpenAI `/v1/responses` (`reasoning.encrypted_content` + `custom_tool_call`), Fireworks,
 *   SubQ, and BYOK endpoints with `ModelRetry` backoff.
 */
import * as Cause from "effect/Cause"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Sse from "effect/encoding/Sse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"
import { PsionicTransportCauseError, toTransportCauseError } from "../errors.ts"
import {
  applyVertexThinkingConfig,
  createVertexThoughtSseTransformStream,
  isDirectVertexInferenceUrl,
  mapReasoningEffortToVertexLevel,
  stripForeignGoogleThoughtSignatures
} from "@openagentsinc/shared/vertex-thoughts.ts"
import { encodeOutboundInferencePayload } from "../../neonProviderPlugin.ts"
import { isStrictLoopbackUrl } from "../../protocol/loopback.ts"
import {
  classifyHttpRetryCause,
  classifyNetworkRetryCause,
  computeRetryDelayMs,
  isCertificateFailure
} from "../../providers/modelRetry.ts"
import { repairPartialJsonObject } from "../../providers/partialJson.ts"
import { parsePsionicQwen4SseStatusLine } from "../../providers/qwen4SseStatus.ts"
import {
  InferenceProviderRegistry,
  InferenceProviderRegistryNode,
  isPsionicWireV2Header,
  makeLocalPsionicProviderRegistry,
  parsePsionicWireDecoderLine,
  ProviderRoundStreamEvent,
  PSIONIC_WIRE_HEADER,
  PSIONIC_WIRE_V2,
  PsionicProviderStreamError,
  serializeLocalChatMessages,
  serializeLocalOpenAiWireTools,
  serializeLocalResponsesPayload,
  type EngineChatMessage,
  type EngineExecVmReceipt,
  type EngineInferenceStreamRequest,
  type EnginePrefixPrewarmRequest,
  type EngineToolCall,
  type EngineTurnMetrics,
  type EngineUsage,
  type InferenceProviderRegistryShape,
  type LocalPsionicProviderOptions
} from "../index.ts"

export interface CloudProvidersLayerOptions {
  readonly localOptions?: LocalPsionicProviderOptions | undefined
  readonly fetchImpl?:
    | ((input: string | URL | Request, init?: RequestInit) => Promise<Response>)
    | undefined
  readonly refreshAccessToken?:
    | ((fetchImpl: typeof fetch) => Promise<string | undefined>)
    | undefined
  readonly enableZstdUplink?: boolean | undefined
  readonly maxRetries?: number | undefined
  readonly idleTimeoutMs?: number | undefined
}

function isGeminiModelId(modelId: string): boolean {
  const lower = modelId.trim().toLowerCase()
  return (
    lower.startsWith("google/gemini") ||
    lower.startsWith("gemini-") ||
    lower === "openagents/neon" ||
    lower === "openagents/carbon" ||
    lower === "openagents/helium"
  )
}

function isDirectForbiddenGoogleUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase()
    if (host === "generativelanguage.googleapis.com") return true
    if (host.endsWith(".generativelanguage.googleapis.com")) return true
    return isDirectVertexInferenceUrl(rawUrl)
  } catch {
    return false
  }
}

function isApprovedOpenAgentsGatewayUrl(rawUrl: string): boolean {
  if (isStrictLoopbackUrl(rawUrl)) return true
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase()
    return (
      host === "openagents.com" ||
      host === "staging.openagents.com" ||
      host === "api.openagents.com" ||
      host.endsWith(".openagents.com")
    )
  } catch {
    return false
  }
}

export function isConfidentialZdrModel(modelId: string): boolean {
  const lower = modelId.trim().toLowerCase()
  return (
    lower.startsWith("confidential/") || lower.includes("-confidential") || lower.endsWith("/zdr")
  )
}

function isOpenAgentsCloudHost(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase()
    return host === "openagents.com" || host.endsWith(".openagents.com")
  } catch {
    return false
  }
}

function resolveCloudTargetUrl(
  baseUrl: string,
  protocol: "openai" | "openai-responses" | "anthropic"
): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "")
  if (protocol === "anthropic") {
    if (trimmed.endsWith("/messages")) return trimmed
    if (trimmed.endsWith("/v1")) return `${trimmed}/messages`
    return `${trimmed}/v1/messages`
  }
  if (protocol === "openai-responses") {
    if (trimmed.endsWith("/responses")) return trimmed
    if (trimmed.endsWith("/v1")) return `${trimmed}/responses`
    return `${trimmed}/v1/responses`
  }
  if (trimmed.endsWith("/chat/completions") || trimmed.endsWith("/inference")) {
    return trimmed
  }
  if (trimmed.endsWith("/v1")) return `${trimmed}/chat/completions`
  return `${trimmed}/v1/chat/completions`
}

function repairPartialJsonObjectString(raw: string): string {
  const repaired = repairPartialJsonObject(raw)
  if (repaired !== undefined) {
    return JSON.stringify(repaired)
  }
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : "{}"
}

function serializeAnthropicBody(
  request: EngineInferenceStreamRequest,
  messages: ReadonlyArray<EngineChatMessage>
): Record<string, unknown> {
  const systemParts: Array<string> = []
  if (request.systemPrompt && request.systemPrompt.trim().length > 0) {
    systemParts.push(request.systemPrompt.trim())
  }
  const wireMessages: Array<Record<string, unknown>> = []
  for (const msg of messages) {
    if (msg.role === "system") {
      if (msg.content.trim().length > 0) systemParts.push(msg.content.trim())
      continue
    }
    if (msg.role === "user") {
      if (msg.images && msg.images.length > 0) {
        const blocks: Array<Record<string, unknown>> = msg.images.map((img) => ({
          type: "image",
          source: {
            type: "base64",
            media_type: img.mediaType,
            data: img.base64Data
          }
        }))
        if (msg.content.length > 0) {
          blocks.push({ type: "text", text: msg.content })
        }
        wireMessages.push({ role: "user", content: blocks })
      } else {
        wireMessages.push({ role: "user", content: msg.content || " " })
      }
      continue
    }
    if (msg.role === "assistant") {
      const blocks: Array<Record<string, unknown>> = []
      if (msg.content.length > 0) {
        blocks.push({ type: "text", text: msg.content })
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const tc of msg.toolCalls) {
          let parsedInput: Record<string, unknown> = {}
          try {
            const p: unknown = JSON.parse(tc.arguments)
            if (typeof p === "object" && p !== null && !Array.isArray(p)) {
              parsedInput = p as Record<string, unknown>
            }
          } catch {
            parsedInput = {}
          }
          blocks.push({
            type: "tool_use",
            id: tc.id,
            name: tc.name,
            input: parsedInput
          })
        }
      }
      wireMessages.push({
        role: "assistant",
        content: blocks.length > 0 ? blocks : [{ type: "text", text: " " }]
      })
      continue
    }
    if (msg.role === "tool" && msg.toolCallId) {
      wireMessages.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: msg.toolCallId,
            content: msg.content
          }
        ]
      })
    }
  }

  const anthropicTools: Array<Record<string, unknown>> = []
  if (request.tools && request.tools.length > 0) {
    for (const rawTool of request.tools) {
      if (typeof rawTool !== "object" || rawTool === null) continue
      const rec = rawTool as Record<string, unknown>
      const fn =
        typeof rec["function"] === "object" && rec["function"] !== null
          ? (rec["function"] as Record<string, unknown>)
          : rec
      const name = typeof fn["name"] === "string" ? fn["name"] : ""
      if (!name) continue
      anthropicTools.push({
        name,
        description: typeof fn["description"] === "string" ? fn["description"] : "",
        input_schema:
          typeof fn["parameters"] === "object" && fn["parameters"] !== null
            ? fn["parameters"]
            : { type: "object", properties: {} }
      })
    }
  }

  const combinedSystem = systemParts.join("\n\n")
  return {
    model: request.model,
    max_tokens: request.maxTokens ?? 16_384,
    stream: true,
    ...(combinedSystem.length > 0
      ? {
          system: [
            {
              type: "text",
              text: combinedSystem,
              cache_control: { type: "ephemeral" }
            }
          ]
        }
      : {}),
    messages: wireMessages,
    ...(anthropicTools.length > 0 ? { tools: anthropicTools } : {})
  }
}

export function makeCloudProvidersRegistry(
  options: CloudProvidersLayerOptions = {}
): InferenceProviderRegistryShape {
  const localDelegate = makeLocalPsionicProviderRegistry({
    ...options.localOptions,
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {})
  })
  const maxRetries = Math.max(0, options.maxRetries ?? 3)
  const idleTimeoutMs = Math.max(2_000, options.idleTimeoutMs ?? 120_000)
  const enableZstd = options.enableZstdUplink !== false

  const streamRound = (
    request: EngineInferenceStreamRequest
  ): Stream.Stream<ProviderRoundStreamEvent, PsionicProviderStreamError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const providerLabel = request.provider ?? "cloud"
        const confidentialZdr = isConfidentialZdrModel(request.model)

        // Critical Contract: Never call Google / Vertex AI directly — 100% via OpenAgents API!
        if (isDirectForbiddenGoogleUrl(request.baseUrl)) {
          return Stream.fail(
            new PsionicProviderStreamError({
              provider: providerLabel,
              status: 403,
              retryable: false,
              message: `Direct Google/Vertex endpoint '${request.baseUrl}' is forbidden; route Gemini models exclusively through https://openagents.com/api/v1`
            })
          )
        }
        if (isGeminiModelId(request.model) && !isApprovedOpenAgentsGatewayUrl(request.baseUrl)) {
          return Stream.fail(
            new PsionicProviderStreamError({
              provider: providerLabel,
              status: 403,
              retryable: false,
              message: `Gemini model '${request.model}' must route through the OpenAgents API gateway (got '${request.baseUrl}')`
            })
          )
        }

        // Strict loopback Psionic local server -> delegate to 0-cloud-byte LocalPsionicProviderLayer
        if (
          isStrictLoopbackUrl(request.baseUrl) &&
          request.protocol !== "anthropic" &&
          !isGeminiModelId(request.model)
        ) {
          return localDelegate.streamRound!(request)
        }

        const protocol: "openai" | "openai-responses" | "anthropic" =
          request.protocol === "anthropic" || providerLabel === "anthropic"
            ? "anthropic"
            : request.protocol === "openai-responses" ||
                request.baseUrl.trim().endsWith("/responses")
              ? "openai-responses"
              : "openai"

        const targetUrl = resolveCloudTargetUrl(request.baseUrl, protocol)
        const executeFetch = request.fetchImpl ?? options.fetchImpl ?? globalThis.fetch
        const typedMessages = request.messages as ReadonlyArray<EngineChatMessage>
        const isGemini = isGeminiModelId(request.model)
        const isOaGateway = isOpenAgentsCloudHost(targetUrl)

        let bodyObj: Record<string, unknown>
        if (protocol === "anthropic") {
          bodyObj = serializeAnthropicBody(request, typedMessages)
        } else if (protocol === "openai-responses") {
          bodyObj = {
            ...serializeLocalResponsesPayload(request, typedMessages),
            ...(confidentialZdr ? { store: false, zdr: true } : {})
          }
        } else {
          const serializedMsgs = serializeLocalChatMessages(typedMessages, request.systemPrompt)
          const filteredMsgs = isGemini
            ? serializedMsgs
            : (stripForeignGoogleThoughtSignatures(serializedMsgs).messages as ReadonlyArray<
                Record<string, unknown>
              >)
          const wireTools = serializeLocalOpenAiWireTools(request.tools, request.strictTools)
          bodyObj = {
            model: request.model,
            stream: true,
            stream_options: { include_usage: true },
            messages: filteredMsgs,
            ...(wireTools && wireTools.length > 0
              ? { tools: wireTools, parallel_tool_calls: true }
              : {}),
            ...(request.reasoningEffort ? { reasoning_effort: request.reasoningEffort } : {}),
            ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
            ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
            ...(confidentialZdr ? { store: false } : {})
          }
          if (isGemini) {
            applyVertexThinkingConfig(bodyObj)
          }
        }

        const rawJsonBody = JSON.stringify(bodyObj)
        let outboundBody: BodyInit = rawJsonBody
        let outboundEncoding: "identity" | "zstd" | "gzip" = "identity"
        if (enableZstd && isOaGateway && protocol !== "anthropic") {
          const encoded = yield* Effect.promise(() => encodeOutboundInferencePayload(rawJsonBody))
          outboundBody = encoded.body as BodyInit
          outboundEncoding = encoded.encoding
        }

        let currentApiKey = request.apiKey?.trim()
        let refreshedOnce = false
        let attempt = 0
        let res: Response | undefined
        const startedAtMs = performance.now()
        let firstTokenAtMs: number | undefined

        const shouldNegotiatePsionicWire =
          protocol !== "anthropic" && (isOaGateway || isStrictLoopbackUrl(targetUrl))
        const rawReqHeaders = request.headers ?? {}
        const hasExplicitWireHeader = Object.keys(rawReqHeaders).some(
          (k) => k.toLowerCase() === "x-psionic-wire"
        )

        while (true) {
          if (request.signal?.aborted) return Stream.empty
          const headers: Record<string, string> = {
            "content-type": "application/json",
            accept: "text/event-stream",
            ...(outboundEncoding !== "identity" ? { "content-encoding": outboundEncoding } : {}),
            ...(confidentialZdr ? { "x-openagents-zdr": "required" } : {}),
            ...(shouldNegotiatePsionicWire && !hasExplicitWireHeader
              ? { [PSIONIC_WIRE_HEADER]: PSIONIC_WIRE_V2 }
              : {}),
            ...rawReqHeaders
          }
          if (protocol === "anthropic") {
            headers["anthropic-version"] = headers["anthropic-version"] ?? "2023-06-01"
            if (currentApiKey && !headers["x-api-key"]) {
              headers["x-api-key"] = currentApiKey
            }
          } else if (currentApiKey && !headers["authorization"]) {
            headers["authorization"] = `Bearer ${currentApiKey}`
          }

          const fetchResult = yield* Effect.tryPromise({
            try: () =>
              executeFetch(targetUrl, {
                method: "POST",
                headers,
                body: outboundBody,
                ...(request.signal ? { signal: request.signal } : {})
              }),
            catch: toTransportCauseError
          }).pipe(Effect.result)

          if (fetchResult._tag === "Failure") {
            if (request.signal?.aborted) return Stream.empty
            const netCause = classifyNetworkRetryCause(fetchResult.failure.cause)
            const certFailed = isCertificateFailure(netCause.reason)
            if (attempt < maxRetries && netCause.isRetryable && !certFailed) {
              attempt += 1
              const delayMs = Math.min(4_000, computeRetryDelayMs(attempt, { baseDelayMs: 250 }))
              yield* Effect.sleep(Duration.millis(delayMs))
              continue
            }
            return Stream.fail(
              new PsionicProviderStreamError({
                provider: providerLabel,
                retryable: netCause.isRetryable && !certFailed,
                message: netCause.reason.message
              })
            )
          }

          const candidate = fetchResult.success
          if (candidate.ok) {
            res = candidate
            break
          }

          if (
            candidate.status === 401 &&
            !refreshedOnce &&
            isOaGateway &&
            options.refreshAccessToken
          ) {
            refreshedOnce = true
            const refreshed = yield* Effect.tryPromise({
              try: () => options.refreshAccessToken!(executeFetch as typeof fetch),
              catch: () => undefined
            }).pipe(Effect.orElseSucceed(() => undefined))
            if (refreshed && refreshed.trim().length > 0) {
              currentApiKey = refreshed.trim()
              continue
            }
          }

          const errText = yield* Effect.tryPromise({
            try: () => candidate.text(),
            catch: () => ""
          }).pipe(Effect.orElseSucceed(() => ""))
          const httpCause = classifyHttpRetryCause({
            status: candidate.status,
            message: errText,
            headers: candidate.headers
          })
          const retryAfterMs =
            httpCause.reason._tag === "RateLimit" || httpCause.reason._tag === "Provider"
              ? httpCause.reason.retryAfterMs
              : undefined

          // Confidential / ZDR never downgrades to non-TEE fallback; only retries transient 429/503/529 on same TEE endpoint
          if (
            attempt < maxRetries &&
            (candidate.status === 429 ||
              candidate.status === 502 ||
              candidate.status === 503 ||
              candidate.status === 529)
          ) {
            attempt += 1
            const delayMs = Math.min(
              5_000,
              retryAfterMs ?? computeRetryDelayMs(attempt, { baseDelayMs: 300 })
            )
            yield* Effect.sleep(Duration.millis(delayMs))
            continue
          }

          return Stream.fail(
            new PsionicProviderStreamError({
              provider: providerLabel,
              status: candidate.status,
              retryable: candidate.status >= 500 || candidate.status === 429,
              message: errText.trim() || `HTTP ${candidate.status} from ${targetUrl}`
            })
          )
        }

        if (!res.body) return Stream.empty
        const isPsionicWireV2 =
          protocol !== "anthropic" && isPsionicWireV2Header(res.headers.get("x-psionic-wire"))

        const rawReadable =
          isGemini && protocol === "openai"
            ? res.body.pipeThrough(
                createVertexThoughtSseTransformStream({
                  modelId: request.model,
                  thinkingLevel:
                    mapReasoningEffortToVertexLevel(request.reasoningEffort) ?? undefined,
                  encodeClientLineageEnvelope: true
                })
              )
            : res.body

        const queue = yield* Queue.unbounded<
          ProviderRoundStreamEvent,
          PsionicProviderStreamError | Cause.Done
        >()
        const streamAbort = new AbortController()
        let timedOutIdle = false

        const onExtAbort = (): void => {
          streamAbort.abort(request.signal?.reason ?? "aborted")
          Queue.endUnsafe(queue)
        }
        if (request.signal) {
          request.signal.addEventListener("abort", onExtAbort, { once: true })
        }

        interface ToolAcc {
          id: string
          name: string
          arguments: string
          callType: "function" | "custom"
          extraContent?: Readonly<Record<string, unknown>> | undefined
          emittedReady: boolean
          authenticated?: boolean | undefined
        }
        const toolAccumulators = new Map<number, ToolAcc>()
        const readyToolIds = new Set<string>()
        const emittedToolIndices = new Set<number>()
        let fullText = ""
        let fullReasoning = ""
        let reasoningId: string | undefined
        let reasoningEncryptedContent: string | undefined
        let thoughtSignature: string | undefined
        let extraContent: Readonly<Record<string, unknown>> | undefined
        let latestUsage: EngineUsage | undefined
        let finishReason: string | undefined
        let stopDetail: string | undefined
        let decoderRetractions = 0
        let decoderRetractedTokens = 0
        let sawGrammarMetrics = false
        let jumpForwardTokensTotal = 0
        let eosFallbackTriggered = false
        const execVmReceipts: Array<EngineExecVmReceipt> = []

        const handleSseEvent = (eventName: string | undefined, dataStr: string): void => {
          const trimmed = dataStr.trim()
          if (trimmed.length === 0 || trimmed === "[DONE]") return
          let payload: Record<string, unknown>
          try {
            payload = JSON.parse(trimmed) as Record<string, unknown>
          } catch {
            return
          }

          if (protocol === "anthropic") {
            const aType = typeof payload["type"] === "string" ? payload["type"] : (eventName ?? "")
            if (
              aType === "message_start" &&
              typeof payload["message"] === "object" &&
              payload["message"] !== null
            ) {
              const u = (payload["message"] as Record<string, unknown>)["usage"] as
                | Record<string, unknown>
                | undefined
              if (u) {
                const inTok = typeof u["input_tokens"] === "number" ? u["input_tokens"] : 0
                const cacheRead =
                  typeof u["cache_read_input_tokens"] === "number"
                    ? u["cache_read_input_tokens"]
                    : 0
                latestUsage = {
                  inputTokens: inTok + cacheRead,
                  outputTokens: latestUsage?.outputTokens ?? 0,
                  ...(cacheRead > 0 ? { cachedInputTokens: cacheRead } : {})
                }
              }
              return
            }
            if (
              aType === "content_block_start" &&
              typeof payload["content_block"] === "object" &&
              payload["content_block"] !== null
            ) {
              const idx = typeof payload["index"] === "number" ? payload["index"] : 0
              const block = payload["content_block"] as Record<string, unknown>
              if (block["type"] === "tool_use") {
                const id = typeof block["id"] === "string" ? block["id"] : `toolu_${idx}`
                const name = typeof block["name"] === "string" ? block["name"] : ""
                toolAccumulators.set(idx, {
                  id,
                  name,
                  arguments: "",
                  callType: "function",
                  emittedReady: false
                })
                if (name) {
                  if (firstTokenAtMs === undefined) firstTokenAtMs = performance.now()
                  Queue.offerUnsafe(
                    queue,
                    ProviderRoundStreamEvent.cases.ToolCallDraft.make({
                      id,
                      name,
                      argumentsLength: 0
                    })
                  )
                }
              }
              return
            }
            if (
              aType === "content_block_delta" &&
              typeof payload["delta"] === "object" &&
              payload["delta"] !== null
            ) {
              const idx = typeof payload["index"] === "number" ? payload["index"] : 0
              const delta = payload["delta"] as Record<string, unknown>
              if (
                delta["type"] === "text_delta" &&
                typeof delta["text"] === "string" &&
                delta["text"].length > 0
              ) {
                if (firstTokenAtMs === undefined) firstTokenAtMs = performance.now()
                fullText += delta["text"]
                Queue.offerUnsafe(
                  queue,
                  ProviderRoundStreamEvent.cases.Delta.make({ text: delta["text"] })
                )
              } else if (
                delta["type"] === "thinking_delta" &&
                typeof delta["thinking"] === "string" &&
                delta["thinking"].length > 0
              ) {
                if (firstTokenAtMs === undefined) firstTokenAtMs = performance.now()
                fullReasoning += delta["thinking"]
                Queue.offerUnsafe(
                  queue,
                  ProviderRoundStreamEvent.cases.ReasoningDelta.make({ text: delta["thinking"] })
                )
              } else if (
                delta["type"] === "input_json_delta" &&
                typeof delta["partial_json"] === "string"
              ) {
                const acc = toolAccumulators.get(idx)
                if (acc) {
                  acc.arguments += delta["partial_json"]
                  Queue.offerUnsafe(
                    queue,
                    ProviderRoundStreamEvent.cases.ToolCallDraft.make({
                      id: acc.id,
                      name: acc.name,
                      argumentsLength: acc.arguments.length
                    })
                  )
                }
              }
              return
            }
            if (aType === "content_block_stop") {
              const idx = typeof payload["index"] === "number" ? payload["index"] : -1
              const acc = toolAccumulators.get(idx)
              if (acc && acc.name && !acc.emittedReady) {
                acc.emittedReady = true
                readyToolIds.add(acc.id)
                Queue.offerUnsafe(
                  queue,
                  ProviderRoundStreamEvent.cases.ToolCallReady.make({
                    call: {
                      id: acc.id,
                      name: acc.name,
                      arguments: repairPartialJsonObjectString(acc.arguments)
                    }
                  })
                )
              }
              return
            }
            if (aType === "message_delta") {
              const d = payload["delta"] as Record<string, unknown> | undefined
              if (d && typeof d["stop_reason"] === "string") finishReason = d["stop_reason"]
              const u = payload["usage"] as Record<string, unknown> | undefined
              if (u && typeof u["output_tokens"] === "number") {
                latestUsage = {
                  inputTokens: latestUsage?.inputTokens ?? 0,
                  outputTokens: u["output_tokens"],
                  ...(latestUsage?.cachedInputTokens !== undefined
                    ? { cachedInputTokens: latestUsage.cachedInputTokens }
                    : {})
                }
              }
            }
            return
          }

          if (protocol === "openai-responses") {
            const evType = typeof payload["type"] === "string" ? payload["type"] : ""
            if (evType === "response.output_text.delta" && typeof payload["delta"] === "string") {
              if (firstTokenAtMs === undefined) firstTokenAtMs = performance.now()
              fullText += payload["delta"]
              Queue.offerUnsafe(
                queue,
                ProviderRoundStreamEvent.cases.Delta.make({ text: payload["delta"] })
              )
              return
            }
            if (
              (evType === "response.reasoning_summary_text.delta" ||
                evType === "response.reasoning_text.delta") &&
              typeof payload["delta"] === "string"
            ) {
              if (firstTokenAtMs === undefined) firstTokenAtMs = performance.now()
              fullReasoning += payload["delta"]
              Queue.offerUnsafe(
                queue,
                ProviderRoundStreamEvent.cases.ReasoningDelta.make({ text: payload["delta"] })
              )
              return
            }
            if (
              evType === "response.output_item.done" &&
              typeof payload["item"] === "object" &&
              payload["item"] !== null
            ) {
              const item = payload["item"] as Record<string, unknown>
              if (item["type"] === "reasoning") {
                if (typeof item["id"] === "string") reasoningId = item["id"]
                if (typeof item["encrypted_content"] === "string") {
                  reasoningEncryptedContent = item["encrypted_content"]
                }
              } else if (item["type"] === "function_call" || item["type"] === "custom_tool_call") {
                const isCustom = item["type"] === "custom_tool_call"
                const callId =
                  typeof item["call_id"] === "string"
                    ? item["call_id"]
                    : typeof item["id"] === "string"
                      ? item["id"]
                      : `call_${toolAccumulators.size}`
                const name = typeof item["name"] === "string" ? item["name"] : "tool"
                const rawArgs = isCustom
                  ? typeof item["input"] === "string"
                    ? item["input"]
                    : ""
                  : typeof item["arguments"] === "string"
                    ? item["arguments"]
                    : "{}"
                const repaired = isCustom ? rawArgs : repairPartialJsonObjectString(rawArgs)
                let idx =
                  typeof payload["output_index"] === "number"
                    ? payload["output_index"]
                    : toolAccumulators.size
                for (const [existingIdx, existingAcc] of toolAccumulators.entries()) {
                  if (existingAcc.id === callId) {
                    idx = existingIdx
                    break
                  }
                }
                const existingAtIdx = toolAccumulators.get(idx)
                if (existingAtIdx?.authenticated) {
                  return
                }
                toolAccumulators.set(idx, {
                  id: callId,
                  name,
                  arguments: repaired,
                  callType: isCustom ? "custom" : "function",
                  emittedReady: true
                })
                if (!readyToolIds.has(callId) && !emittedToolIndices.has(idx)) {
                  readyToolIds.add(callId)
                  emittedToolIndices.add(idx)
                  Queue.offerUnsafe(
                    queue,
                    ProviderRoundStreamEvent.cases.ToolCallReady.make({
                      call: {
                        id: callId,
                        name,
                        arguments: repaired,
                        ...(isCustom ? { callType: "custom" as const } : {})
                      }
                    })
                  )
                }
              }
              return
            }
            if (
              evType === "response.completed" &&
              typeof payload["response"] === "object" &&
              payload["response"] !== null
            ) {
              const resp = payload["response"] as Record<string, unknown>
              const u = resp["usage"] as Record<string, unknown> | undefined
              const meta = resp["meta_info"] as Record<string, unknown> | undefined
              const metaRetractions =
                meta && typeof meta["num_retractions"] === "number"
                  ? meta["num_retractions"]
                  : undefined
              if (u) {
                const inTok = typeof u["input_tokens"] === "number" ? u["input_tokens"] : 0
                const outTok = typeof u["output_tokens"] === "number" ? u["output_tokens"] : 0
                const details = u["input_tokens_details"] as Record<string, unknown> | undefined
                const cached =
                  details && typeof details["cached_tokens"] === "number"
                    ? details["cached_tokens"]
                    : undefined
                latestUsage = {
                  inputTokens: inTok,
                  outputTokens: outTok,
                  ...(cached !== undefined ? { cachedInputTokens: cached } : {}),
                  ...(metaRetractions !== undefined ? { numRetractions: metaRetractions } : {})
                }
              }
              finishReason = typeof resp["status"] === "string" ? resp["status"] : "completed"
              if (typeof resp["stop_detail"] === "string" && resp["stop_detail"].length > 0) {
                stopDetail = resp["stop_detail"]
              }
            }
            return
          }

          // OpenAI `/v1/chat/completions` & OpenAgents `/api/v1/inference`
          const u = payload["usage"] as Record<string, unknown> | undefined
          const meta = payload["meta_info"] as Record<string, unknown> | undefined
          const metaRetractions =
            meta && typeof meta["num_retractions"] === "number"
              ? meta["num_retractions"]
              : undefined
          if (u) {
            const inTok = typeof u["prompt_tokens"] === "number" ? u["prompt_tokens"] : 0
            const outTok = typeof u["completion_tokens"] === "number" ? u["completion_tokens"] : 0
            const pDetails = u["prompt_tokens_details"] as Record<string, unknown> | undefined
            const cached =
              pDetails && typeof pDetails["cached_tokens"] === "number"
                ? pDetails["cached_tokens"]
                : undefined
            latestUsage = {
              inputTokens: inTok,
              outputTokens: outTok,
              ...(cached !== undefined ? { cachedInputTokens: cached } : {}),
              ...(metaRetractions !== undefined ? { numRetractions: metaRetractions } : {})
            }
          }
          if (typeof payload["stop_detail"] === "string" && payload["stop_detail"].length > 0) {
            stopDetail = payload["stop_detail"]
          }
          if (typeof payload["error"] === "object" && payload["error"] !== null) {
            const errObj = payload["error"] as Record<string, unknown>
            throw new Error(
              typeof errObj["message"] === "string" ? errObj["message"] : "Cloud SSE stream error"
            )
          }
          const choices = Array.isArray(payload["choices"]) ? payload["choices"] : []
          const first = (choices[0] as Record<string, unknown> | undefined) ?? {}
          if (typeof first["finish_reason"] === "string" && first["finish_reason"].length > 0) {
            finishReason = first["finish_reason"]
          }
          if (typeof first["stop_detail"] === "string" && first["stop_detail"].length > 0) {
            stopDetail = first["stop_detail"]
          }
          const delta = (first["delta"] as Record<string, unknown> | undefined) ?? {}
          if (
            typeof delta["reasoning_content"] === "string" &&
            delta["reasoning_content"].length > 0
          ) {
            if (firstTokenAtMs === undefined) firstTokenAtMs = performance.now()
            fullReasoning += delta["reasoning_content"]
            Queue.offerUnsafe(
              queue,
              ProviderRoundStreamEvent.cases.ReasoningDelta.make({
                text: delta["reasoning_content"]
              })
            )
          }
          if (typeof delta["extra_content"] === "object" && delta["extra_content"] !== null) {
            extraContent = delta["extra_content"] as Record<string, unknown>
            const gObj = extraContent["google"] as Record<string, unknown> | undefined
            if (gObj && typeof gObj["thought_signature"] === "string") {
              thoughtSignature = gObj["thought_signature"]
            }
          }
          if (typeof delta["content"] === "string" && delta["content"].length > 0) {
            if (firstTokenAtMs === undefined) firstTokenAtMs = performance.now()
            fullText += delta["content"]
            Queue.offerUnsafe(
              queue,
              ProviderRoundStreamEvent.cases.Delta.make({ text: delta["content"] })
            )
          }
          if (Array.isArray(delta["tool_calls"])) {
            for (const rawTc of delta["tool_calls"] as Array<Record<string, unknown>>) {
              const idx = typeof rawTc["index"] === "number" ? rawTc["index"] : 0
              let acc = toolAccumulators.get(idx)
              if (!acc) {
                acc = {
                  id:
                    typeof rawTc["id"] === "string" && rawTc["id"].length > 0
                      ? rawTc["id"]
                      : `call_${idx}`,
                  name: "",
                  arguments: "",
                  callType: "function",
                  emittedReady: false
                }
                toolAccumulators.set(idx, acc)
              } else if (
                !acc.authenticated &&
                typeof rawTc["id"] === "string" &&
                rawTc["id"].length > 0
              ) {
                acc.id = rawTc["id"]
              }
              if (typeof rawTc["extra_content"] === "object" && rawTc["extra_content"] !== null) {
                acc.extraContent = rawTc["extra_content"] as Record<string, unknown>
              }
              if (acc.authenticated) {
                continue
              }
              const fn = (rawTc["function"] as Record<string, unknown> | undefined) ?? {}
              if (typeof fn["name"] === "string" && fn["name"].length > 0) {
                acc.name += fn["name"]
              }
              if (typeof fn["arguments"] === "string" && fn["arguments"].length > 0) {
                acc.arguments += fn["arguments"]
              }
              if (acc.name.length > 0) {
                if (firstTokenAtMs === undefined) firstTokenAtMs = performance.now()
                Queue.offerUnsafe(
                  queue,
                  ProviderRoundStreamEvent.cases.ToolCallDraft.make({
                    id: acc.id,
                    name: acc.name,
                    argumentsLength: acc.arguments.length
                  })
                )
              }
            }
          }
        }

        const handleSseCommentLine = (line: string): void => {
          if (protocol === "anthropic") return
          const status = parsePsionicQwen4SseStatusLine(line)
          if (status) {
            Queue.offerUnsafe(
              queue,
              ProviderRoundStreamEvent.cases.Phase.make({
                phase: status.phase,
                ...(status.detail !== undefined ? { detail: status.detail } : {})
              })
            )
            return
          }
          if (!isPsionicWireV2) return
          const frame = parsePsionicWireDecoderLine(line)
          if (!frame) return
          switch (frame.type) {
            case "phase": {
              if (frame.to !== "stop" && firstTokenAtMs === undefined) {
                firstTokenAtMs = performance.now()
              }
              Queue.offerUnsafe(
                queue,
                ProviderRoundStreamEvent.cases.DecoderPhaseTransition.make({
                  from: frame.from,
                  to: frame.to,
                  tokenId: frame.token_id,
                  seq: frame.seq
                })
              )
              break
            }
            case "tool_call": {
              if (firstTokenAtMs === undefined) firstTokenAtMs = performance.now()
              let targetIdx = frame.index >= 0 ? frame.index : toolAccumulators.size
              if (frame.id.length > 0) {
                for (const [existingIdx, existingAcc] of toolAccumulators.entries()) {
                  if (existingAcc.id === frame.id) {
                    targetIdx = existingIdx
                    break
                  }
                }
              }
              const prevAcc = toolAccumulators.get(targetIdx)
              const canonicalId =
                frame.id.length > 0 ? frame.id : (prevAcc?.id ?? `call_${targetIdx}`)
              const repairedArgs = repairPartialJsonObjectString(frame.arguments_json)
              const call: EngineToolCall = {
                id: canonicalId,
                name: frame.name,
                arguments: repairedArgs,
                ...(prevAcc?.extraContent !== undefined
                  ? { extraContent: prevAcc.extraContent }
                  : {})
              }
              Queue.offerUnsafe(
                queue,
                ProviderRoundStreamEvent.cases.AuthenticatedToolCall.make({
                  call,
                  index: targetIdx,
                  openTokenId: frame.open_token_id,
                  closeTokenId: frame.close_token_id
                })
              )
              const alreadyEmitted =
                Boolean(prevAcc?.emittedReady) ||
                emittedToolIndices.has(targetIdx) ||
                readyToolIds.has(call.id)
              toolAccumulators.set(targetIdx, {
                id: call.id,
                name: call.name,
                arguments: call.arguments,
                callType: "function",
                ...(prevAcc?.extraContent !== undefined
                  ? { extraContent: prevAcc.extraContent }
                  : {}),
                emittedReady: true,
                authenticated: true
              })
              emittedToolIndices.add(targetIdx)
              readyToolIds.add(call.id)
              if (!alreadyEmitted) {
                Queue.offerUnsafe(
                  queue,
                  ProviderRoundStreamEvent.cases.ToolCallReady.make({ call })
                )
              }
              break
            }
            case "harness": {
              if (
                frame.action === "gdn_rollback" ||
                frame.action === "loop_detected" ||
                frame.retracted_tokens > 0
              ) {
                decoderRetractions += 1
              }
              decoderRetractedTokens += Math.max(0, frame.retracted_tokens)
              Queue.offerUnsafe(
                queue,
                ProviderRoundStreamEvent.cases.DecoderHarnessEvent.make({
                  tier: frame.tier,
                  action: frame.action,
                  retractedTokens: frame.retracted_tokens,
                  reason: frame.reason
                })
              )
              break
            }
            case "exec_vm": {
              execVmReceipts.push({
                receiptId: frame.receipt_id,
                ok: frame.ok
              })
              Queue.offerUnsafe(
                queue,
                ProviderRoundStreamEvent.cases.ExecVmReceipt.make({
                  receiptId: frame.receipt_id,
                  ok: frame.ok
                })
              )
              break
            }
            case "grammar": {
              sawGrammarMetrics = true
              jumpForwardTokensTotal += Math.max(0, frame.jump_forward_tokens)
              if (frame.eos_fallback) {
                eosFallbackTriggered = true
                stopDetail ??= "grammar_eos_fallback"
              }
              Queue.offerUnsafe(
                queue,
                ProviderRoundStreamEvent.cases.GrammarMetrics.make({
                  jumpForwardTokens: frame.jump_forward_tokens,
                  eosFallback: frame.eos_fallback
                })
              )
              break
            }
          }
        }

        const sseParser = Sse.makeParser((ev) => {
          if (ev._tag === "Event") {
            handleSseEvent(ev.event, ev.data)
          }
        })

        const pumpEffect = Effect.gen(function* () {
          const reader = rawReadable.getReader()
          const onStreamAbort = (): void => {
            void reader.cancel().catch(() => undefined)
          }
          streamAbort.signal.addEventListener("abort", onStreamAbort, { once: true })
          const decoder = new TextDecoder()
          let lineBuf = ""

          yield* Effect.gen(function* () {
            while (true) {
              const stepOpt = yield* Effect.tryPromise({
                try: () => reader.read(),
                catch: toTransportCauseError
              }).pipe(Effect.timeoutOption(Duration.millis(idleTimeoutMs)))

              if (Option.isNone(stepOpt)) {
                timedOutIdle = true
                streamAbort.abort("idle_timeout")
                return yield* Effect.fail(
                  new PsionicTransportCauseError({ message: "idle_timeout" })
                )
              }
              const step = stepOpt.value
              if (step.done) break
              const text = decoder.decode(step.value, { stream: true }).replaceAll("\r\n", "\n")
              if (protocol === "anthropic") {
                yield* Effect.try({ try: () => sseParser.feed(text), catch: toTransportCauseError })
              } else {
                lineBuf += text
                let nl = lineBuf.indexOf("\n")
                while (nl !== -1) {
                  const line = lineBuf.slice(0, nl)
                  lineBuf = lineBuf.slice(nl + 1)
                  if (line.startsWith(":")) {
                    handleSseCommentLine(line)
                  } else {
                    yield* Effect.try({
                      try: () => sseParser.feed(`${line}\n`),
                      catch: toTransportCauseError
                    })
                  }
                  nl = lineBuf.indexOf("\n")
                }
              }
            }
            const remainingDecoded = decoder.decode().replaceAll("\r\n", "\n")
            if (remainingDecoded.length > 0) {
              if (protocol === "anthropic") {
                yield* Effect.try({
                  try: () => sseParser.feed(remainingDecoded),
                  catch: toTransportCauseError
                })
              } else {
                lineBuf += remainingDecoded
              }
            }
            if (protocol !== "anthropic" && lineBuf.length > 0) {
              if (lineBuf.startsWith(":")) {
                handleSseCommentLine(lineBuf)
                yield* Effect.try({ try: () => sseParser.feed("\n"), catch: toTransportCauseError })
              } else {
                const tailLine = lineBuf
                yield* Effect.try({
                  try: () => sseParser.feed(`${tailLine}\n\n`),
                  catch: toTransportCauseError
                })
              }
            } else {
              yield* Effect.try({ try: () => sseParser.feed("\n\n"), catch: toTransportCauseError })
            }

            const finalCalls: Array<EngineToolCall> = []
            const seenFinalCallIds = new Set<string>()
            for (const idx of [...toolAccumulators.keys()].sort((a, b) => a - b)) {
              const acc = toolAccumulators.get(idx)!
              if (!acc.name || seenFinalCallIds.has(acc.id)) continue
              seenFinalCallIds.add(acc.id)
              const repairedArgs =
                acc.callType === "custom"
                  ? acc.arguments
                  : repairPartialJsonObjectString(acc.arguments)
              const call: EngineToolCall = {
                id: acc.id,
                name: acc.name,
                arguments: repairedArgs,
                ...(acc.callType === "custom" ? { callType: "custom" as const } : {}),
                ...(acc.extraContent !== undefined ? { extraContent: acc.extraContent } : {})
              }
              if (!acc.emittedReady && !emittedToolIndices.has(idx) && !readyToolIds.has(call.id)) {
                acc.emittedReady = true
                emittedToolIndices.add(idx)
                readyToolIds.add(call.id)
                Queue.offerUnsafe(
                  queue,
                  ProviderRoundStreamEvent.cases.ToolCallReady.make({ call })
                )
              }
              finalCalls.push(call)
            }

            const effectiveNumRetractions =
              latestUsage?.numRetractions !== undefined || decoderRetractions > 0
                ? Math.max(latestUsage?.numRetractions ?? 0, decoderRetractions)
                : undefined
            if (effectiveNumRetractions !== undefined) {
              latestUsage = latestUsage
                ? { ...latestUsage, numRetractions: effectiveNumRetractions }
                : { inputTokens: 0, outputTokens: 0, numRetractions: effectiveNumRetractions }
            }
            if (
              (stopDetail === "grammar_eos_fallback" || finishReason === "grammar_eos_fallback") &&
              !eosFallbackTriggered
            ) {
              eosFallbackTriggered = true
              sawGrammarMetrics = true
            }
            if (eosFallbackTriggered && stopDetail === undefined) {
              stopDetail = "grammar_eos_fallback"
            }

            const totalMs = Math.max(1, performance.now() - startedAtMs)
            const ttftMs =
              firstTokenAtMs !== undefined ? Math.max(0, firstTokenAtMs - startedAtMs) : undefined
            const metrics: EngineTurnMetrics = {
              totalMs,
              ...(protocol !== "anthropic" ? { wireVersion: isPsionicWireV2 ? 2 : 1 } : {}),
              ...(ttftMs !== undefined ? { ttftMs } : {}),
              ...(latestUsage && totalMs > 0 && latestUsage.outputTokens > 0
                ? { outputTokPerSec: (latestUsage.outputTokens * 1000) / totalMs }
                : {}),
              ...(finishReason !== undefined ? { finishReason } : {}),
              ...(stopDetail !== undefined ? { stopDetail } : {}),
              ...(effectiveNumRetractions !== undefined
                ? { numRetractions: effectiveNumRetractions }
                : {}),
              ...(decoderRetractedTokens > 0 ? { retractedTokens: decoderRetractedTokens } : {}),
              ...(sawGrammarMetrics
                ? {
                    jumpForwardTokens: jumpForwardTokensTotal,
                    eosFallback: eosFallbackTriggered
                  }
                : {}),
              ...(execVmReceipts.length > 0 ? { execVmReceipts } : {})
            }

            Queue.offerUnsafe(
              queue,
              ProviderRoundStreamEvent.cases.Done.make({
                text: fullText,
                ...(fullReasoning.length > 0 ? { reasoningText: fullReasoning } : {}),
                ...(reasoningId !== undefined ? { reasoningId } : {}),
                ...(reasoningEncryptedContent !== undefined ? { reasoningEncryptedContent } : {}),
                ...(thoughtSignature !== undefined ? { thoughtSignature } : {}),
                ...(extraContent !== undefined ? { extraContent } : {}),
                toolCalls: finalCalls,
                ...(latestUsage !== undefined ? { usage: latestUsage } : {}),
                metrics,
                ...(finishReason !== undefined ? { finishReason } : {})
              })
            )
            Queue.endUnsafe(queue)
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.sync(() => {
                if (request.signal?.aborted || Cause.hasInterruptsOnly(cause)) {
                  Queue.endUnsafe(queue)
                  return
                }
                const squashed = Cause.squash(cause)
                const msg = timedOutIdle
                  ? `Cloud SSE stream stalled with no activity for ${idleTimeoutMs}ms`
                  : squashed instanceof Error
                    ? squashed.message
                    : String(squashed)
                Queue.failCauseUnsafe(
                  queue,
                  Cause.fail(
                    new PsionicProviderStreamError({
                      provider: providerLabel,
                      retryable: true,
                      message: msg
                    })
                  )
                )
              })
            ),
            Effect.ensuring(
              Effect.sync(() => {
                streamAbort.signal.removeEventListener("abort", onStreamAbort)
                void reader.cancel().catch(() => undefined)
              })
            )
          )
        })

        yield* Effect.forkScoped(pumpEffect)

        return Stream.fromQueue(queue).pipe(
          Stream.ensuring(
            Effect.sync(() => {
              if (request.signal) {
                request.signal.removeEventListener("abort", onExtAbort)
              }
              if (!streamAbort.signal.aborted) {
                streamAbort.abort("stream_closed")
              }
            })
          )
        )
      })
    )

  return {
    streamRaw: (request) => streamRound(request),
    streamRound,
    prewarmPrefix: (req: EnginePrefixPrewarmRequest) =>
      isStrictLoopbackUrl(req.baseUrl) ? localDelegate.prewarmPrefix(req) : Effect.void,
    seedPrefix: (req: EnginePrefixPrewarmRequest) =>
      isStrictLoopbackUrl(req.baseUrl) && localDelegate.seedPrefix
        ? localDelegate.seedPrefix(req)
        : Effect.void,
    abortPrewarm: (baseUrl: string) =>
      isStrictLoopbackUrl(baseUrl) ? localDelegate.abortPrewarm(baseUrl) : Effect.void
  }
}

export function makeCloudProvidersLayer(
  options: CloudProvidersLayerOptions = {}
): Layer.Layer<InferenceProviderRegistry> {
  return Layer.succeed(
    InferenceProviderRegistry,
    InferenceProviderRegistry.of(makeCloudProvidersRegistry(options))
  )
}

export const CloudProvidersLayer: Layer.Layer<InferenceProviderRegistry> = makeCloudProvidersLayer()

export const CloudProvidersReplacement = InferenceProviderRegistryNode.replace(CloudProvidersLayer)
