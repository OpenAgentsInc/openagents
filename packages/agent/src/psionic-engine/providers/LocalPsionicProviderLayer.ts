/**
 * 100% Zero-Cloud-Byte `LocalPsionicProviderLayer` (`InferenceProviderRegistry`)
 * for `PsionicEngine` (`#14899` Slice 2).
 *
 * Powers local Psionic inference servers (`:8093` PQ4A + DFlash-2, `:8095` Mistral-5-Nano,
 * `:8096` Muse Glimmer 1.5 ATEM) with:
 * - Strict loopback URL confinement (`isStrictLoopbackUrl`) — fails closed with 0 packets on non-loopback URLs.
 * - `: oa-status ` prefill/KV heartbeat comment interception ahead of `effect/encoding/Sse` (`Sse.makeParser`).
 * - Split-chunk malformed `<tool_call>` XML normalization (`createQwen4XmlToolCallStreamNormalizer`)
 *   and `<think>...</think>` reasoning tag splitting.
 * - Stateless `/v1/responses` (`store: false`, `include: ["reasoning.encrypted_content"]`, `custom_tool_call`,
 *   tiered `cached_tokens_details` `device`/`host`/`l3`, `meta_info.num_retractions`) alongside `/v1/chat/completions`.
 * - Single-slot KV prefix prewarm (`/v1/prefix/prewarm` & `max_tokens: 0` seed) with immediate `abortPrewarm`
 *   preemption when a foreground user turn begins.
 * - `ModelRetry` transient HTTP `503`/`529`/network retry schedule.
 *
 * Pure local core — zero cloud URLs, hosted auth, or third-party provider literals.
 */
import * as Cause from "effect/Cause"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Sse from "effect/encoding/Sse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"
import { isStrictLoopbackUrl } from "../../protocol/loopback.ts"
import {
  classifyHttpRetryCause,
  classifyNetworkRetryCause,
  computeRetryDelayMs,
  isCertificateFailure
} from "../../providers/modelRetry.ts"
import { repairPartialJsonObject } from "../../providers/partialJson.ts"

function repairPartialJsonObjectString(raw: string): string {
  const repaired = repairPartialJsonObject(raw)
  if (repaired !== undefined) {
    return JSON.stringify(repaired)
  }
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : "{}"
}
import {
  createQwen4XmlToolCallStreamNormalizer,
  extractQwen4ToolParamTypes,
  parsePsionicQwen4SseStatusLine,
  parsePsionicQwen4XmlToolCalls
} from "../../providers/qwen4XmlToolCalls.ts"
import {
  isPsionicWireV2Header,
  parsePsionicWireDecoderLine,
  ProviderRoundStreamEvent,
  PSIONIC_WIRE_HEADER,
  PSIONIC_WIRE_V2,
  type EngineCachedTokensDetails,
  type EngineChatMessage,
  type EngineExecVmReceipt,
  type EngineToolCall,
  type EngineTurnMetrics,
  type EngineUsage
} from "../contracts.ts"
import { PsionicProviderStreamError } from "../errors.ts"
import {
  InferenceProviderRegistry,
  type EngineInferenceStreamRequest,
  type EnginePrefixPrewarmRequest,
  type InferenceProviderRegistryShape
} from "../SessionRunner.ts"

export interface LocalPsionicProviderOptions {
  /** Enforce strict loopback URL check on every request (`true` by default). */
  readonly strictLoopback?: boolean | undefined
  /** Default `fetch` implementation (overrideable per-request or for deterministic SimulationNetwork tests). */
  readonly fetchImpl?:
    | ((input: string | URL | Request, init?: RequestInit) => Promise<Response>)
    | undefined
  /** Maximum transient retry attempts on HTTP `429`/`503`/`529` before first token (`3` by default). */
  readonly maxRetries?: number | undefined
  /** Idle SSE watchdog timeout in ms (reset on every byte and `: oa-status ` heartbeat; `120_000` by default). */
  readonly idleTimeoutMs?: number | undefined
}

function normalizeEndpointPath(baseUrl: string, protocol: "openai" | "openai-responses"): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "")
  if (protocol === "openai-responses") {
    if (trimmed.endsWith("/responses")) return trimmed
    if (trimmed.endsWith("/v1")) return `${trimmed}/responses`
    return `${trimmed}/v1/responses`
  }
  if (trimmed.endsWith("/chat/completions")) return trimmed
  if (trimmed.endsWith("/v1")) return `${trimmed}/chat/completions`
  return `${trimmed}/v1/chat/completions`
}

function normalizeBaseKey(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "").toLowerCase()
}

function isCompleteJsonObjectText(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return false
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
  } catch {
    return false
  }
}

interface ThinkSplitter {
  readonly push: (chunk: string) => { readonly reasoning: string; readonly content: string }
  readonly flush: () => { readonly reasoning: string; readonly content: string }
}

export function makeLocalThinkTagSplitter(): ThinkSplitter {
  let inThink = false
  let pending = ""
  const OPEN = "<think>"
  const CLOSE = "</think>"

  const drain = (finalFlush: boolean): { readonly reasoning: string; readonly content: string } => {
    let reasoning = ""
    let content = ""
    while (pending.length > 0) {
      if (!inThink) {
        const openIdx = pending.indexOf(OPEN)
        if (openIdx >= 0) {
          content += pending.slice(0, openIdx)
          pending = pending.slice(openIdx + OPEN.length)
          inThink = true
          continue
        }
        if (!finalFlush) {
          let hold = 0
          for (let k = Math.min(OPEN.length - 1, pending.length); k >= 1; k -= 1) {
            if (OPEN.startsWith(pending.slice(-k))) {
              hold = k
              break
            }
          }
          if (hold > 0) {
            content += pending.slice(0, pending.length - hold)
            pending = pending.slice(pending.length - hold)
            break
          }
        }
        content += pending
        pending = ""
      } else {
        const closeIdx = pending.indexOf(CLOSE)
        if (closeIdx >= 0) {
          reasoning += pending.slice(0, closeIdx)
          pending = pending.slice(closeIdx + CLOSE.length)
          inThink = false
          continue
        }
        if (!finalFlush) {
          let hold = 0
          for (let k = Math.min(CLOSE.length - 1, pending.length); k >= 1; k -= 1) {
            if (CLOSE.startsWith(pending.slice(-k))) {
              hold = k
              break
            }
          }
          if (hold > 0) {
            reasoning += pending.slice(0, pending.length - hold)
            pending = pending.slice(pending.length - hold)
            break
          }
        }
        reasoning += pending
        pending = ""
      }
    }
    return { reasoning, content }
  }

  return {
    push: (chunk: string) => {
      if (chunk.length === 0) return { reasoning: "", content: "" }
      pending += chunk
      return drain(false)
    },
    flush: () => drain(true)
  }
}

export function serializeLocalOpenAiWireTools(
  rawTools: ReadonlyArray<unknown> | undefined,
  strictTools?: boolean
): ReadonlyArray<Record<string, unknown>> | undefined {
  if (!rawTools || rawTools.length === 0) return undefined
  return rawTools.map((tool) => {
    if (typeof tool !== "object" || tool === null) return {}
    const rec = tool as Record<string, unknown>
    if (rec["type"] === "function" && typeof rec["function"] === "object" && rec["function"] !== null) {
      const fn = rec["function"] as Record<string, unknown>
      return {
        type: "function",
        function: {
          ...fn,
          ...(strictTools === true && fn["strict"] === undefined ? { strict: true } : {})
        }
      }
    }
    const name = typeof rec["name"] === "string" ? rec["name"] : "tool"
    const description = typeof rec["description"] === "string" ? rec["description"] : ""
    const parameters =
      typeof rec["parameters"] === "object" && rec["parameters"] !== null
        ? rec["parameters"]
        : { type: "object", properties: {} }
    return {
      type: "function",
      function: {
        name,
        description,
        parameters,
        ...(strictTools === true ? { strict: true } : {})
      }
    }
  })
}

export function serializeLocalChatMessages(
  messages: ReadonlyArray<EngineChatMessage>,
  systemPrompt?: string
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  const hasLeadingSystem = messages.length > 0 && messages[0]?.role === "system"
  if (systemPrompt && systemPrompt.trim().length > 0 && !hasLeadingSystem) {
    out.push({ role: "system", content: systemPrompt })
  }

  for (const msg of messages) {
    if (msg.role === "assistant") {
      const wire: Record<string, unknown> = {
        role: "assistant",
        content: msg.content
      }
      if (msg.reasoningContent !== undefined && msg.reasoningContent.length > 0) {
        wire["reasoning_content"] = msg.reasoningContent
      }
      if (msg.extraContent !== undefined) {
        wire["extra_content"] = msg.extraContent
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        wire["tool_calls"] = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: tc.arguments
          },
          ...(tc.extraContent !== undefined ? { extra_content: tc.extraContent } : {})
        }))
      }
      out.push(wire)
      continue
    }

    if (msg.role === "tool") {
      out.push({
        role: "tool",
        tool_call_id: msg.toolCallId ?? "call_0",
        ...(msg.toolName ? { name: msg.toolName } : {}),
        content: msg.content
      })
      continue
    }

    if (msg.role === "user" && msg.images && msg.images.length > 0) {
      const contentParts: Array<Record<string, unknown>> = [
        { type: "text", text: msg.content }
      ]
      for (const img of msg.images) {
        contentParts.push({
          type: "image_url",
          image_url: {
            url: `data:${img.mediaType};base64,${img.base64Data}`
          }
        })
      }
      out.push({ role: "user", content: contentParts })
      continue
    }

    out.push({
      role: msg.role,
      content: msg.content
    })
  }
  return out
}

export function serializeLocalResponsesPayload(
  request: EngineInferenceStreamRequest,
  messages: ReadonlyArray<EngineChatMessage>
): Record<string, unknown> {
  const instructionsParts: Array<string> = []
  if (request.systemPrompt && request.systemPrompt.trim().length > 0) {
    instructionsParts.push(request.systemPrompt.trim())
  }
  const inputItems: Array<Record<string, unknown>> = []
  for (const msg of messages) {
    if (msg.role === "system") {
      if (msg.content.trim().length > 0) instructionsParts.push(msg.content.trim())
      continue
    }
    if (msg.role === "user") {
      inputItems.push({
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: msg.content }]
      })
      continue
    }
    if (msg.role === "assistant") {
      if (msg.reasoningEncryptedContent) {
        inputItems.push({
          type: "reasoning",
          ...(msg.reasoningId ? { id: msg.reasoningId } : {}),
          summary: msg.reasoningContent ? [{ type: "summary_text", text: msg.reasoningContent }] : [],
          encrypted_content: msg.reasoningEncryptedContent
        })
      }
      if (msg.content.length > 0) {
        inputItems.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: msg.content }]
        })
      }
      if (msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          if (tc.callType === "custom") {
            inputItems.push({
              type: "custom_tool_call",
              call_id: tc.id,
              name: tc.name,
              input: tc.arguments
            })
          } else {
            inputItems.push({
              type: "function_call",
              call_id: tc.id,
              name: tc.name,
              arguments: tc.arguments
            })
          }
        }
      }
      continue
    }
    if (msg.role === "tool") {
      inputItems.push({
        type: "function_call_output",
        call_id: msg.toolCallId ?? "call_0",
        output: msg.content
      })
    }
  }

  const tools = request.tools?.map((raw) => {
    const rec = raw as Record<string, unknown>
    const fn =
      rec["type"] === "function" && typeof rec["function"] === "object" && rec["function"] !== null
        ? (rec["function"] as Record<string, unknown>)
        : rec
    return {
      type: "function",
      name: fn["name"],
      description: fn["description"] ?? "",
      parameters: fn["parameters"] ?? { type: "object", properties: {} },
      ...(request.strictTools === true ? { strict: true } : {})
    }
  })

  return {
    model: request.model,
    stream: true,
    store: false,
    include: ["reasoning.encrypted_content"],
    ...(instructionsParts.length > 0 ? { instructions: instructionsParts.join("\n\n") } : {}),
    input: inputItems,
    ...(tools && tools.length > 0 ? { tools, parallel_tool_calls: true } : {}),
    ...(request.reasoningEffort
      ? { reasoning: { effort: request.reasoningEffort } }
      : {}),
    ...(request.maxTokens !== undefined ? { max_output_tokens: request.maxTokens } : {})
  }
}

function extractUsageFromOpenAiPayload(raw: Record<string, unknown>): EngineUsage | undefined {
  const usageObj =
    typeof raw["usage"] === "object" && raw["usage"] !== null
      ? (raw["usage"] as Record<string, unknown>)
      : undefined
  if (!usageObj) return undefined
  const inputTokens = Number(usageObj["prompt_tokens"] ?? usageObj["input_tokens"] ?? 0)
  const outputTokens = Number(usageObj["completion_tokens"] ?? usageObj["output_tokens"] ?? 0)
  const promptDetails =
    (usageObj["prompt_tokens_details"] as Record<string, unknown> | undefined) ??
    (usageObj["input_tokens_details"] as Record<string, unknown> | undefined)
  const cachedInputTokens =
    promptDetails && typeof promptDetails["cached_tokens"] === "number"
      ? promptDetails["cached_tokens"]
      : typeof usageObj["cached_tokens"] === "number"
        ? usageObj["cached_tokens"]
        : undefined
  const rawTiered =
    (promptDetails?.["cached_tokens_details"] as Record<string, unknown> | undefined) ??
    (usageObj["cached_tokens_details"] as Record<string, unknown> | undefined)
  const cachedTokensDetails: EngineCachedTokensDetails | undefined = rawTiered
    ? {
        ...(typeof rawTiered["device"] === "number" ? { device: rawTiered["device"] } : {}),
        ...(typeof rawTiered["host"] === "number" ? { host: rawTiered["host"] } : {}),
        ...(typeof rawTiered["l3"] === "number" ? { l3: rawTiered["l3"] } : {})
      }
    : undefined
  const metaInfo =
    typeof raw["meta_info"] === "object" && raw["meta_info"] !== null
      ? (raw["meta_info"] as Record<string, unknown>)
      : undefined
  const numRetractions =
    metaInfo && typeof metaInfo["num_retractions"] === "number"
      ? metaInfo["num_retractions"]
      : undefined

  return {
    inputTokens: Number.isFinite(inputTokens) ? Math.max(0, Math.floor(inputTokens)) : 0,
    outputTokens: Number.isFinite(outputTokens) ? Math.max(0, Math.floor(outputTokens)) : 0,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cachedTokensDetails !== undefined ? { cachedTokensDetails } : {}),
    ...(numRetractions !== undefined ? { numRetractions } : {})
  }
}

export function makeLocalPsionicProviderRegistry(
  options: LocalPsionicProviderOptions = {}
): InferenceProviderRegistryShape {
  const strictLoopback = options.strictLoopback !== false
  const maxRetries = Math.max(0, options.maxRetries ?? 3)
  const idleTimeoutMs = Math.max(250, options.idleTimeoutMs ?? 120_000)
  const inFlightPrewarms = new Map<string, AbortController>()

  const abortPrewarmSync = (baseUrl: string): void => {
    const key = normalizeBaseKey(baseUrl)
    const ctrl = inFlightPrewarms.get(key)
    if (ctrl) {
      inFlightPrewarms.delete(key)
      if (!ctrl.signal.aborted) {
        ctrl.abort("foreground_turn_preempt")
      }
    }
  }

  const streamRound = (
    request: EngineInferenceStreamRequest
  ): Stream.Stream<ProviderRoundStreamEvent, PsionicProviderStreamError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const providerLabel = request.provider ?? "psionic-local"
        if (strictLoopback && !isStrictLoopbackUrl(request.baseUrl)) {
          return Stream.fail(
            new PsionicProviderStreamError({
              provider: providerLabel,
              status: 403,
              retryable: false,
              message: `Blocked non-loopback endpoint '${request.baseUrl}' in local-psionic mode`
            })
          )
        }

        // Preempt any single-slot background prefix prewarm immediately
        abortPrewarmSync(request.baseUrl)

        const protocol: "openai" | "openai-responses" =
          request.protocol === "openai-responses" || request.baseUrl.trim().endsWith("/responses")
            ? "openai-responses"
            : "openai"
        const targetUrl = normalizeEndpointPath(request.baseUrl, protocol)
        const executeFetch = request.fetchImpl ?? options.fetchImpl ?? globalThis.fetch
        const typedMessages = request.messages as ReadonlyArray<EngineChatMessage>

        const wireTools = serializeLocalOpenAiWireTools(request.tools, request.strictTools)
        const requestBody =
          protocol === "openai-responses"
            ? serializeLocalResponsesPayload(request, typedMessages)
            : {
                model: request.model,
                stream: true,
                stream_options: { include_usage: true },
                messages: serializeLocalChatMessages(typedMessages, request.systemPrompt),
                ...(wireTools && wireTools.length > 0
                  ? { tools: wireTools, parallel_tool_calls: true }
                  : {}),
                ...(request.reasoningEffort ? { reasoning_effort: request.reasoningEffort } : {}),
                ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
                ...(request.temperature !== undefined ? { temperature: request.temperature } : {})
              }

        const rawReqHeaders = request.headers ?? {}
        const hasExplicitWireHeader = Object.keys(rawReqHeaders).some(
          (k) => k.toLowerCase() === "x-psionic-wire"
        )
        const headers: Record<string, string> = {
          "content-type": "application/json",
          accept: "text/event-stream",
          ...(hasExplicitWireHeader ? {} : { [PSIONIC_WIRE_HEADER]: PSIONIC_WIRE_V2 }),
          ...rawReqHeaders
        }
        if (request.apiKey && request.apiKey.trim().length > 0 && !headers["authorization"]) {
          headers["authorization"] = `Bearer ${request.apiKey.trim()}`
        }

        const startedAtMs = performance.now()
        let firstTokenAtMs: number | undefined
        let attempt = 0
        let res: Response | undefined

        while (true) {
          if (request.signal?.aborted) {
            return Stream.empty
          }
          const fetchResult = yield* Effect.tryPromise({
            try: () =>
              executeFetch(targetUrl, {
                method: "POST",
                headers,
                body: JSON.stringify(requestBody),
                ...(request.signal ? { signal: request.signal } : {})
              }),
            catch: (err) => err
          }).pipe(Effect.result)

          if (fetchResult._tag === "Failure") {
            if (request.signal?.aborted) return Stream.empty
            const netCause = classifyNetworkRetryCause(fetchResult.failure)
            const certFailed = isCertificateFailure(netCause.reason)
            if (attempt < maxRetries && netCause.isRetryable && !certFailed) {
              attempt += 1
              const delayMs = Math.min(2_500, computeRetryDelayMs(attempt, { baseDelayMs: 150 }))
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
          if (
            attempt < maxRetries &&
            (candidate.status === 429 || candidate.status === 503 || candidate.status === 529)
          ) {
            attempt += 1
            const delayMs = Math.min(
              3_000,
              retryAfterMs ?? computeRetryDelayMs(attempt, { baseDelayMs: 200 })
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

        const isPsionicWireV2 = isPsionicWireV2Header(res.headers.get("x-psionic-wire"))
        const contentType = (res.headers.get("content-type") ?? "").toLowerCase()
        if (!res.body || contentType.includes("application/json")) {
          const jsonText = yield* Effect.tryPromise({
            try: () => res!.text(),
            catch: (err) =>
              new PsionicProviderStreamError({
                provider: providerLabel,
                retryable: true,
                message: err instanceof Error ? err.message : String(err)
              })
          })
          let parsedJson: Record<string, unknown> = {}
          try {
            parsedJson = JSON.parse(jsonText) as Record<string, unknown>
          } catch {
            return Stream.fail(
              new PsionicProviderStreamError({
                provider: providerLabel,
                retryable: false,
                message: `Malformed JSON response from ${targetUrl}`
              })
            )
          }
          const choices = Array.isArray(parsedJson["choices"]) ? parsedJson["choices"] : []
          const firstChoice = (choices[0] as Record<string, unknown> | undefined) ?? {}
          const msgObj = (firstChoice["message"] as Record<string, unknown> | undefined) ?? {}
          const rawContent = typeof msgObj["content"] === "string" ? msgObj["content"] : ""
          const rawReasoning =
            typeof msgObj["reasoning_content"] === "string" ? msgObj["reasoning_content"] : ""
          const toolCalls: Array<EngineToolCall> = []
          if (Array.isArray(msgObj["tool_calls"])) {
            for (const rawTc of msgObj["tool_calls"] as Array<Record<string, unknown>>) {
              const fn = (rawTc["function"] as Record<string, unknown> | undefined) ?? {}
              const name = typeof fn["name"] === "string" ? fn["name"] : ""
              if (!name) continue
              const rawArgs = typeof fn["arguments"] === "string" ? fn["arguments"] : "{}"
              toolCalls.push({
                id: typeof rawTc["id"] === "string" ? rawTc["id"] : `call_${toolCalls.length}`,
                name,
                arguments: repairPartialJsonObjectString(rawArgs)
              })
            }
          }
          let cleanedContent = rawContent
          if (!isPsionicWireV2) {
            const paramTypes = extractQwen4ToolParamTypes(wireTools)
            const xmlExtracted = parsePsionicQwen4XmlToolCalls(rawContent, paramTypes)
            cleanedContent = xmlExtracted.cleanedContent
            for (const xmlTc of xmlExtracted.toolCalls) {
              toolCalls.push({
                id: xmlTc.id,
                name: xmlTc.name,
                arguments: xmlTc.argumentsJson
              })
            }
          }
          const usage = extractUsageFromOpenAiPayload(parsedJson)
          const stopDetail =
            typeof firstChoice["stop_detail"] === "string"
              ? firstChoice["stop_detail"]
              : typeof parsedJson["stop_detail"] === "string"
                ? parsedJson["stop_detail"]
                : undefined
          const totalMs = Math.max(1, performance.now() - startedAtMs)
          const singleEvents: Array<ProviderRoundStreamEvent> = []
          if (rawReasoning.length > 0) {
            singleEvents.push(
              ProviderRoundStreamEvent.cases.ReasoningDelta.make({ text: rawReasoning })
            )
          }
          if (cleanedContent.length > 0) {
            singleEvents.push(
              ProviderRoundStreamEvent.cases.Delta.make({ text: cleanedContent })
            )
          }
          for (const tc of toolCalls) {
            singleEvents.push(ProviderRoundStreamEvent.cases.ToolCallReady.make({ call: tc }))
          }
          const finishReasonVal =
            typeof firstChoice["finish_reason"] === "string"
              ? firstChoice["finish_reason"]
              : undefined
          singleEvents.push(
            ProviderRoundStreamEvent.cases.Done.make({
              text: cleanedContent,
              ...(rawReasoning.length > 0 ? { reasoningText: rawReasoning } : {}),
              toolCalls,
              ...(usage ? { usage } : {}),
              metrics: {
                totalMs,
                wireVersion: isPsionicWireV2 ? 2 : 1,
                ...(finishReasonVal !== undefined ? { finishReason: finishReasonVal } : {}),
                ...(stopDetail !== undefined ? { stopDetail } : {}),
                ...(usage?.numRetractions !== undefined
                  ? { numRetractions: usage.numRetractions }
                  : {}),
                ...(stopDetail === "grammar_eos_fallback" ? { eosFallback: true } : {})
              },
              ...(finishReasonVal !== undefined ? { finishReason: finishReasonVal } : {})
            })
          )
          return Stream.fromIterable(singleEvents)
        }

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

        // Under `X-Psionic-Wire: v2` (#14914), completely bypass client XML/tag string scanning!
        const xmlNormalizer = isPsionicWireV2
          ? undefined
          : createQwen4XmlToolCallStreamNormalizer(extractQwen4ToolParamTypes(wireTools))
        const thinkSplitter = isPsionicWireV2 ? undefined : makeLocalThinkTagSplitter()

        interface ToolAccumulator {
          id: string
          name: string
          arguments: string
          callType: "function" | "custom"
          extraContent?: Readonly<Record<string, unknown>> | undefined
          emittedReady: boolean
          authenticated?: boolean | undefined
        }
        const toolAccumulators = new Map<number, ToolAccumulator>()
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

        const emitCleanedContent = (rawDelta: string): void => {
          if (rawDelta.length === 0) return
          if (firstTokenAtMs === undefined) firstTokenAtMs = performance.now()
          if (isPsionicWireV2 || !xmlNormalizer || !thinkSplitter) {
            fullText += rawDelta
            Queue.offerUnsafe(
              queue,
              ProviderRoundStreamEvent.cases.Delta.make({ text: rawDelta })
            )
            return
          }
          const drained = xmlNormalizer.push(rawDelta)
          if (drained.safeText.length > 0) {
            const split = thinkSplitter.push(drained.safeText)
            if (split.reasoning.length > 0) {
              fullReasoning += split.reasoning
              Queue.offerUnsafe(
                queue,
                ProviderRoundStreamEvent.cases.ReasoningDelta.make({ text: split.reasoning })
              )
            }
            if (split.content.length > 0) {
              fullText += split.content
              Queue.offerUnsafe(
                queue,
                ProviderRoundStreamEvent.cases.Delta.make({ text: split.content })
              )
            }
          }
          for (const xmlTc of drained.extractedCalls) {
            const idx = toolAccumulators.size + 10_000
            const call: EngineToolCall = {
              id: xmlTc.id,
              name: xmlTc.name,
              arguments: xmlTc.argumentsJson
            }
            toolAccumulators.set(idx, {
              id: call.id,
              name: call.name,
              arguments: call.arguments,
              callType: "function",
              emittedReady: true
            })
            readyToolIds.add(call.id)
            emittedToolIndices.add(idx)
            Queue.offerUnsafe(queue, ProviderRoundStreamEvent.cases.ToolCallReady.make({ call }))
          }
        }

        const flushCompletedPriorTools = (upToExclusiveIndex?: number): void => {
          const sortedIndices = [...toolAccumulators.keys()].sort((a, b) => a - b)
          for (const idx of sortedIndices) {
            if (upToExclusiveIndex !== undefined && idx >= upToExclusiveIndex) break
            const acc = toolAccumulators.get(idx)!
            if (acc.emittedReady || emittedToolIndices.has(idx)) continue
            if (!acc.name) break
            if (acc.callType === "function" && !isCompleteJsonObjectText(acc.arguments)) {
              // Interleaved incomplete JSON at earlier index: hold emission until complete!
              break
            }
            acc.emittedReady = true
            emittedToolIndices.add(idx)
            if (!readyToolIds.has(acc.id)) {
              readyToolIds.add(acc.id)
              Queue.offerUnsafe(
                queue,
                ProviderRoundStreamEvent.cases.ToolCallReady.make({
                  call: {
                    id: acc.id,
                    name: acc.name,
                    arguments:
                      acc.callType === "custom"
                        ? acc.arguments
                        : repairPartialJsonObjectString(acc.arguments),
                    ...(acc.callType === "custom" ? { callType: "custom" as const } : {}),
                    ...(acc.extraContent !== undefined ? { extraContent: acc.extraContent } : {})
                  }
                })
              )
            }
          }
        }

        const handleParsedDataFrame = (dataStr: string): void => {
          const trimmed = dataStr.trim()
          if (trimmed.length === 0 || trimmed === "[DONE]") return
          let payload: Record<string, unknown>
          try {
            payload = JSON.parse(trimmed) as Record<string, unknown>
          } catch {
            return
          }

          if (protocol === "openai-responses") {
            const evType = typeof payload["type"] === "string" ? payload["type"] : ""
            if (evType === "response.output_text.delta" && typeof payload["delta"] === "string") {
              emitCleanedContent(payload["delta"])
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
            if (evType === "response.output_item.done" && typeof payload["item"] === "object" && payload["item"] !== null) {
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
                const idx = typeof payload["output_index"] === "number" ? payload["output_index"] : toolAccumulators.size
                const repaired = isCustom ? rawArgs : repairPartialJsonObjectString(rawArgs)
                const existingAtIdx = toolAccumulators.get(idx)
                toolAccumulators.set(idx, {
                  id: callId,
                  name,
                  arguments: existingAtIdx?.authenticated ? existingAtIdx.arguments : repaired,
                  callType: isCustom ? "custom" : "function",
                  emittedReady: true,
                  ...(existingAtIdx?.authenticated ? { authenticated: true } : {})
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
            if (evType === "response.completed" && typeof payload["response"] === "object" && payload["response"] !== null) {
              const resp = payload["response"] as Record<string, unknown>
              const usage = extractUsageFromOpenAiPayload(resp)
              if (usage) latestUsage = usage
              finishReason = typeof resp["status"] === "string" ? resp["status"] : "completed"
              if (typeof resp["stop_detail"] === "string" && resp["stop_detail"].length > 0) {
                stopDetail = resp["stop_detail"]
              }
            }
            return
          }

          // Standard `/v1/chat/completions` SSE chunk
          const extractedUsage = extractUsageFromOpenAiPayload(payload)
          if (extractedUsage) latestUsage = extractedUsage
          if (typeof payload["stop_detail"] === "string" && payload["stop_detail"].length > 0) {
            stopDetail = payload["stop_detail"]
          }

          if (typeof payload["error"] === "object" && payload["error"] !== null) {
            const errObj = payload["error"] as Record<string, unknown>
            const msg = typeof errObj["message"] === "string" ? errObj["message"] : "SSE stream error"
            throw new Error(msg)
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
          if (typeof delta["reasoning_content"] === "string" && delta["reasoning_content"].length > 0) {
            if (firstTokenAtMs === undefined) firstTokenAtMs = performance.now()
            fullReasoning += delta["reasoning_content"]
            Queue.offerUnsafe(
              queue,
              ProviderRoundStreamEvent.cases.ReasoningDelta.make({ text: delta["reasoning_content"] })
            )
          }
          if (typeof delta["extra_content"] === "object" && delta["extra_content"] !== null) {
            extraContent = delta["extra_content"] as Record<string, unknown>
            const googleObj = extraContent["google"] as Record<string, unknown> | undefined
            if (googleObj && typeof googleObj["thought_signature"] === "string") {
              thoughtSignature = googleObj["thought_signature"]
            }
          }
          if (typeof delta["content"] === "string" && delta["content"].length > 0) {
            emitCleanedContent(delta["content"])
          }
          if (Array.isArray(delta["tool_calls"])) {
            for (const rawTc of delta["tool_calls"] as Array<Record<string, unknown>>) {
              const idx = typeof rawTc["index"] === "number" ? rawTc["index"] : 0
              if (idx > 0) {
                flushCompletedPriorTools(idx)
              }
              let acc = toolAccumulators.get(idx)
              if (!acc) {
                acc = {
                  id: typeof rawTc["id"] === "string" && rawTc["id"].length > 0 ? rawTc["id"] : `call_${idx}`,
                  name: "",
                  arguments: "",
                  callType: "function",
                  emittedReady: false
                }
                toolAccumulators.set(idx, acc)
              } else if (!acc.authenticated && typeof rawTc["id"] === "string" && rawTc["id"].length > 0) {
                acc.id = rawTc["id"]
              }
              if (typeof rawTc["extra_content"] === "object" && rawTc["extra_content"] !== null) {
                acc.extraContent = rawTc["extra_content"] as Record<string, unknown>
              }
              if (acc.authenticated) {
                // Already finalized via authenticated `: oa-decoder` `tool_call` frame; skip partial delta concatenation.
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
          if (finishReason === "tool_calls" || finishReason === "stop") {
            flushCompletedPriorTools()
          }
        }

        const handleSseCommentLine = (line: string): void => {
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
              if (targetIdx > 0) {
                flushCompletedPriorTools(targetIdx)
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
              if (!alreadyEmitted) {
                readyToolIds.add(call.id)
                Queue.offerUnsafe(
                  queue,
                  ProviderRoundStreamEvent.cases.ToolCallReady.make({ call })
                )
              } else {
                readyToolIds.add(call.id)
              }
              break
            }
            case "harness": {
              if (frame.action === "gdn_rollback" || frame.retracted_tokens > 0) {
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
            handleParsedDataFrame(ev.data)
          }
        })

        const pumpEffect = Effect.gen(function* () {
          const reader = res!.body!.getReader()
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
                catch: (err) => err
              }).pipe(Effect.timeoutOption(Duration.millis(idleTimeoutMs)))

              if (Option.isNone(stepOpt)) {
                timedOutIdle = true
                streamAbort.abort("idle_timeout")
                return yield* Effect.fail(new Error("idle_timeout"))
              }
              const step = stepOpt.value
              if (step.done) break
              const decoded = decoder.decode(step.value, { stream: true }).replaceAll("\r\n", "\n")
              lineBuf += decoded
              let nl = lineBuf.indexOf("\n")
              while (nl !== -1) {
                const line = lineBuf.slice(0, nl)
                lineBuf = lineBuf.slice(nl + 1)
                if (line.startsWith(":")) {
                  // Intercept `: oa-status ...` & `: oa-decoder ...` ahead of Sse.makeParser!
                  handleSseCommentLine(line)
                } else {
                  const feedResult = yield* Effect.try({
                    try: () => sseParser.feed(`${line}\n`),
                    catch: (err) => err
                  })
                  void feedResult
                }
                nl = lineBuf.indexOf("\n")
              }
            }
            const remainingDecoded = decoder.decode().replaceAll("\r\n", "\n")
            if (remainingDecoded.length > 0) {
              lineBuf += remainingDecoded
            }

            if (lineBuf.length > 0) {
              if (lineBuf.startsWith(":")) {
                handleSseCommentLine(lineBuf)
                yield* Effect.try({ try: () => sseParser.feed("\n"), catch: (err) => err })
              } else {
                const tailLine = lineBuf
                yield* Effect.try({
                  try: () => sseParser.feed(`${tailLine}\n\n`),
                  catch: (err) => err
                })
              }
            } else {
              yield* Effect.try({ try: () => sseParser.feed("\n"), catch: (err) => err })
            }

            // Flush trailing XML & <think> buffers ONLY on legacy v1 fallback streams!
            if (!isPsionicWireV2 && xmlNormalizer && thinkSplitter) {
              const tailXml = xmlNormalizer.flush()
              if (tailXml.safeText.length > 0) {
                const split = thinkSplitter.push(tailXml.safeText)
                if (split.reasoning.length > 0) {
                  fullReasoning += split.reasoning
                  Queue.offerUnsafe(
                    queue,
                    ProviderRoundStreamEvent.cases.ReasoningDelta.make({ text: split.reasoning })
                  )
                }
                if (split.content.length > 0) {
                  fullText += split.content
                  Queue.offerUnsafe(
                    queue,
                    ProviderRoundStreamEvent.cases.Delta.make({ text: split.content })
                  )
                }
              }
              const tailThink = thinkSplitter.flush()
              if (tailThink.reasoning.length > 0) {
                fullReasoning += tailThink.reasoning
                Queue.offerUnsafe(
                  queue,
                  ProviderRoundStreamEvent.cases.ReasoningDelta.make({ text: tailThink.reasoning })
                )
              }
              if (tailThink.content.length > 0) {
                fullText += tailThink.content
                Queue.offerUnsafe(
                  queue,
                  ProviderRoundStreamEvent.cases.Delta.make({ text: tailThink.content })
                )
              }
              for (const xmlTc of tailXml.extractedCalls) {
                const idx = toolAccumulators.size + 20_000
                toolAccumulators.set(idx, {
                  id: xmlTc.id,
                  name: xmlTc.name,
                  arguments: xmlTc.argumentsJson,
                  callType: "function",
                  emittedReady: false
                })
              }
            }

            // Finalize all tool calls in deterministic index order
            const finalCalls: Array<EngineToolCall> = []
            for (const idx of [...toolAccumulators.keys()].sort((a, b) => a - b)) {
              const acc = toolAccumulators.get(idx)!
              if (!acc.name) continue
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
                Queue.offerUnsafe(queue, ProviderRoundStreamEvent.cases.ToolCallReady.make({ call }))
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
            if (stopDetail === "grammar_eos_fallback" && !eosFallbackTriggered) {
              eosFallbackTriggered = true
              sawGrammarMetrics = true
            }

            const totalMs = Math.max(1, performance.now() - startedAtMs)
            const ttftMs =
              firstTokenAtMs !== undefined ? Math.max(0, firstTokenAtMs - startedAtMs) : undefined
            const metrics: EngineTurnMetrics = {
              totalMs,
              wireVersion: isPsionicWireV2 ? 2 : 1,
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
                  ? `Local Psionic SSE stream stalled with no heartbeat for ${idleTimeoutMs}ms`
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

  const prewarmPrefix = Effect.fn("PsionicEngine.LocalPsionicProvider.prewarmPrefix")(function* (
    req: EnginePrefixPrewarmRequest
  ) {
    if (strictLoopback && !isStrictLoopbackUrl(req.baseUrl)) return
    abortPrewarmSync(req.baseUrl)
    const key = normalizeBaseKey(req.baseUrl)
    const ctrl = new AbortController()
    inFlightPrewarms.set(key, ctrl)
    const executeFetch = req.fetchImpl ?? options.fetchImpl ?? globalThis.fetch
    const trimmed = req.baseUrl.trim().replace(/\/+$/, "")
    const prewarmUrl = trimmed.endsWith("/v1")
      ? `${trimmed}/prefix/prewarm`
      : `${trimmed}/v1/prefix/prewarm`
    const wireTools = serializeLocalOpenAiWireTools(req.tools, req.strictTools)

    yield* Effect.tryPromise({
      try: () =>
        executeFetch(prewarmUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(req.headers ?? {})
          },
          body: JSON.stringify({
            model: req.model,
            messages: [{ role: "system", content: req.systemPrompt }, ...(req.messages ?? [])],
            ...(wireTools ? { tools: wireTools } : {})
          }),
          signal: ctrl.signal
        }),
      catch: () => undefined
    }).pipe(
      Effect.ignore,
      Effect.ensuring(
        Effect.sync(() => {
          if (inFlightPrewarms.get(key) === ctrl) {
            inFlightPrewarms.delete(key)
          }
        })
      )
    )
  })

  const seedPrefix = Effect.fn("PsionicEngine.LocalPsionicProvider.seedPrefix")(function* (
    req: EnginePrefixPrewarmRequest
  ) {
    if (strictLoopback && !isStrictLoopbackUrl(req.baseUrl)) return
    const key = normalizeBaseKey(req.baseUrl)
    const ctrl = new AbortController()
    inFlightPrewarms.set(key, ctrl)
    const executeFetch = req.fetchImpl ?? options.fetchImpl ?? globalThis.fetch
    const targetUrl = normalizeEndpointPath(req.baseUrl, "openai")
    const wireTools = serializeLocalOpenAiWireTools(req.tools, req.strictTools)

    yield* Effect.tryPromise({
      try: () =>
        executeFetch(targetUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(req.headers ?? {})
          },
          body: JSON.stringify({
            model: req.model,
            stream: false,
            max_tokens: 0,
            max_new_tokens: 0,
            messages: serializeLocalChatMessages(req.messages ?? [], req.systemPrompt),
            ...(wireTools ? { tools: wireTools, parallel_tool_calls: true } : {})
          }),
          signal: ctrl.signal
        }),
      catch: () => undefined
    }).pipe(
      Effect.ignore,
      Effect.ensuring(
        Effect.sync(() => {
          if (inFlightPrewarms.get(key) === ctrl) {
            inFlightPrewarms.delete(key)
          }
        })
      )
    )
  })

  return {
    streamRaw: (req) => streamRound(req),
    streamRound,
    prewarmPrefix,
    seedPrefix,
    abortPrewarm: (baseUrl) => Effect.sync(() => abortPrewarmSync(baseUrl))
  }
}

export const makeLocalPsionicProviderLayer = (
  options: LocalPsionicProviderOptions = {}
): Layer.Layer<InferenceProviderRegistry> =>
  Layer.succeed(
    InferenceProviderRegistry,
    InferenceProviderRegistry.of(makeLocalPsionicProviderRegistry(options))
  )

export const LocalPsionicProviderLayer: Layer.Layer<InferenceProviderRegistry> =
  makeLocalPsionicProviderLayer()
