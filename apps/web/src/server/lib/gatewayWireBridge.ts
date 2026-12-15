// Firm reason: 1 (Modular real-4-plane Anthropic Messages + OpenAI Responses streaming/buffered bridge and authorized Plane 4 BYOK/frontier passthrough — #14705 GW-01, #14710 GW-06).
import crypto from "node:crypto"
import { Effect, Stream } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  computeGatewayBillingReceipt,
  createAnthropicSseTranslator,
  createResponsesSseTranslator,
  findGatewayCatalogModel,
  formatUsdMicrosFixed6,
  stripGatewayRequestFields,
  translateAnthropicMessagesToChat,
  translateChatResponseToAnthropicMessage,
  translateChatResponseToOpenAiResponse,
  translateResponsesToChat,
  type GatewayBillingReceipt,
  type ParsedGatewayRoutingControls
} from "@openagentsinc/shared/gateway.ts"

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export const makeGatewayRequestId = (): string => `req_${crypto.randomBytes(12).toString("hex")}`

/**
 * Builds canonical gateway receipt headers, stripping all `x-oa-*` identifying headers
 * when `whiteLabel` is enabled on the calling API key.
 */
export const buildGatewayReceiptHeaders = (input: {
  readonly requestId: string
  readonly whiteLabel: boolean
  readonly baseHeaders: Readonly<Record<string, string>>
  readonly billing?: GatewayBillingReceipt | undefined
  readonly atLevel?: number | null | undefined
  readonly merkleRoot?: string | null | undefined
  readonly experimentVariant?: string | null | undefined
}): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(input.baseHeaders)) {
    const lower = k.toLowerCase()
    if (
      input.whiteLabel &&
      (lower.startsWith("x-oa-") || lower.startsWith("x-openagents-"))
    ) {
      continue
    }
    out[k] = v
  }
  out["x-request-id"] = input.requestId
  if (!input.whiteLabel) {
    out["x-oa-request-id"] = input.requestId
    if (input.billing) {
      out["x-oa-billed-usd"] = input.billing.billed_cost_usd
      out["x-oa-saved-usd"] = input.billing.saved_usd
    }
    if (input.atLevel !== undefined && input.atLevel !== null) {
      out["x-oa-at-level"] = String(input.atLevel)
    }
    if (input.merkleRoot) {
      out["x-oa-merkle-root"] = input.merkleRoot
    }
    if (input.experimentVariant) {
      out["x-oa-experiment-variant"] = input.experimentVariant
    }
  }
  return out
}

/**
 * Injects `request_id` and (when not white-labeled) `billing` into a buffered Chat Completions
 * JSON response body.
 */
export const enrichBufferedChatJsonWithReceipt = (input: {
  readonly bodyText: string
  readonly requestId: string
  readonly billing: GatewayBillingReceipt
  readonly whiteLabel: boolean
  readonly plane: number | null
  readonly atLevel: number | null
  readonly merkleRoot: string | null
  readonly experimentVariant?: string | null | undefined
}): string => {
  try {
    const parsed = JSON.parse(input.bodyText) as Record<string, unknown>
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return input.bodyText
    }
    parsed["request_id"] = input.requestId
    if (!input.whiteLabel) {
      parsed["billing"] = input.billing
      const usage =
        typeof parsed["usage"] === "object" && parsed["usage"] !== null
          ? (parsed["usage"] as Record<string, unknown>)
          : null
      if (usage) {
        const billedFloat = Number(input.billing.billed_cost_usd)
        usage["cost"] = billedFloat
        usage["cost_details"] = {
          upstream_inference_cost: billedFloat,
          list_cost: Number(input.billing.list_cost_usd),
          saved_usd: Number(input.billing.saved_usd)
        }
      }
      parsed["openagents"] = {
        plane: input.plane,
        at_level: input.atLevel,
        model_merkle_root: input.merkleRoot,
        ...(input.experimentVariant ? { experiment_variant: input.experimentVariant } : {})
      }
    }
    return JSON.stringify(parsed)
  } catch {
    return input.bodyText
  }
}

/**
 * Builds an internal translated `HttpServerRequest` targeting `/api/v1/chat/completions`
 * while preserving all authentication and gateway routing headers from the original request.
 */
export const buildTranslatedChatRequest = (input: {
  readonly originalReq: HttpServerRequest.HttpServerRequest
  readonly dialect: "anthropic_messages" | "openai_responses"
  readonly originalBody: Readonly<Record<string, unknown>>
}): {
  readonly request: HttpServerRequest.HttpServerRequest
  readonly bodyJson: string
  readonly requestedModel: string
  readonly isStream: boolean
} => {
  const translated =
    input.dialect === "anthropic_messages"
      ? translateAnthropicMessagesToChat(input.originalBody)
      : translateResponsesToChat(input.originalBody)

  // Preserve gateway-only declarative controls so `handleChatCompletions` enforces them uniformly
  for (const key of [
    "min_discount_percent",
    "max_input_usd_per_million",
    "max_output_usd_per_million",
    "ranking",
    "zdr",
    "provider"
  ]) {
    if (input.originalBody[key] !== undefined) {
      translated[key] = input.originalBody[key]
    }
  }

  const requestedModel =
    typeof input.originalBody["model"] === "string" && input.originalBody["model"].trim().length > 0
      ? input.originalBody["model"].trim()
      : "openagents/pq4a"
  const isStream = Boolean(input.originalBody["stream"])

  const forwardHeaders = new Headers()
  for (const [k, v] of Object.entries(input.originalReq.headers)) {
    const lower = k.toLowerCase()
    if (
      lower === "content-length" ||
      lower === "content-encoding" ||
      lower === "transfer-encoding" ||
      lower === "host"
    ) {
      continue
    }
    if (typeof v === "string") {
      forwardHeaders.set(k, v)
    }
  }
  forwardHeaders.set("content-type", "application/json")
  forwardHeaders.set("x-oa-wire-dialect", input.dialect)

  // Map Claude Code session IDs to sticky KV prompt-cache sessions when caller didn't set one explicitly
  if (
    input.dialect === "anthropic_messages" &&
    !forwardHeaders.has("x-oa-prompt-cache-session")
  ) {
    const claudeSessionId = forwardHeaders.get("x-claude-code-session-id")?.trim()
    if (claudeSessionId && claudeSessionId.length > 0) {
      forwardHeaders.set("x-oa-prompt-cache-session", claudeSessionId)
    }
  }

  const reqUrl = new URL(input.originalReq.url, "https://openagents.com")
  reqUrl.pathname = "/api/v1/chat/completions"

  const bodyJson = JSON.stringify(translated)
  const webReq = new Request(reqUrl.toString(), {
    method: "POST",
    headers: forwardHeaders,
    body: bodyJson
  })
  return {
    request: HttpServerRequest.fromWeb(webReq),
    bodyJson,
    requestedModel,
    isStream
  }
}

/**
 * Translates a live `HttpServerResponse` produced by `handleChatCompletions` (buffered JSON
 * or live SSE stream) into an authentic Anthropic Messages or OpenAI Responses response.
 */
export const translateLiveChatHttpResponse = (input: {
  readonly chatResponse: HttpServerResponse.HttpServerResponse
  readonly dialect: "anthropic_messages" | "openai_responses"
  readonly requestedModel: string
  readonly isStream: boolean
  readonly whiteLabel: boolean
}): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function*() {
    const webRes = HttpServerResponse.toWeb(input.chatResponse)
    const passthroughHeaders: Record<string, string> = {}
    webRes.headers.forEach((v, k) => {
      const lower = k.toLowerCase()
      if (lower === "content-length" || lower === "content-type" || lower === "transfer-encoding") {
        return
      }
      if (input.whiteLabel && (lower.startsWith("x-oa-") || lower.startsWith("x-openagents-"))) {
        return
      }
      passthroughHeaders[k] = v
    })

    const requestId =
      webRes.headers.get("x-request-id") ??
      webRes.headers.get("x-oa-request-id") ??
      makeGatewayRequestId()
    passthroughHeaders["x-request-id"] = requestId

    // Format error responses in the caller's wire dialect
    if (webRes.status >= 400) {
      const errText = yield* Effect.tryPromise(() => webRes.text()).pipe(
        Effect.orElseSucceed(() => JSON.stringify({ error: "Upstream inference error." }))
      )
      if (input.dialect === "anthropic_messages") {
        let parsedErr: Record<string, unknown> | null = null
        try {
          const raw = JSON.parse(errText)
          if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
            parsedErr = raw as Record<string, unknown>
          }
        } catch {
          parsedErr = null
        }
        if (parsedErr?.["type"] === "error" && typeof parsedErr["error"] === "object") {
          return HttpServerResponse.text(errText, {
            status: webRes.status,
            contentType: "application/json; charset=utf-8",
            headers: passthroughHeaders
          })
        }
        const errObj =
          typeof parsedErr?.["error"] === "object" && parsedErr["error"] !== null
            ? (parsedErr["error"] as Record<string, unknown>)
            : null
        const message =
          typeof errObj?.["message"] === "string"
            ? errObj["message"]
            : typeof parsedErr?.["error"] === "string"
              ? parsedErr["error"]
              : typeof parsedErr?.["message"] === "string"
                ? parsedErr["message"]
                : errText || "Upstream inference error."
        const errorType =
          webRes.status === 400
            ? "invalid_request_error"
            : webRes.status === 401
              ? "authentication_error"
              : webRes.status === 403
                ? "permission_error"
                : webRes.status === 404
                  ? "not_found_error"
                  : webRes.status === 413
                    ? "request_too_large"
                    : webRes.status === 429
                      ? "rate_limit_error"
                      : webRes.status === 503 || webRes.status === 529
                        ? "overloaded_error"
                        : "api_error"
        const code =
          typeof parsedErr?.["code"] === "string"
            ? parsedErr["code"]
            : typeof errObj?.["code"] === "string"
              ? errObj["code"]
              : undefined
        return yield* HttpServerResponse.json(
          {
            type: "error",
            error: {
              type: errorType,
              message
            },
            request_id: requestId,
            ...(code ? { code } : {})
          },
          {
            status: webRes.status,
            headers: passthroughHeaders
          }
        ).pipe(Effect.orDie)
      }
      return HttpServerResponse.text(errText, {
        status: webRes.status,
        contentType: webRes.headers.get("content-type") ?? "application/json; charset=utf-8",
        headers: passthroughHeaders
      })
    }

    const contentType = (webRes.headers.get("content-type") ?? "").toLowerCase()
    const isSse = input.isStream || contentType.includes("text/event-stream")

    if (!isSse) {
      const rawText = yield* Effect.tryPromise(() => webRes.text()).pipe(
        Effect.orElseSucceed(() => "{}")
      )
      let parsed: Record<string, unknown> = {}
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>
      } catch {
        parsed = {}
      }
      const billing =
        typeof parsed["billing"] === "object" && parsed["billing"] !== null
          ? (parsed["billing"] as GatewayBillingReceipt)
          : undefined

      const translated =
        input.dialect === "anthropic_messages"
          ? translateChatResponseToAnthropicMessage({
              chatJson: parsed,
              requestedModel: input.requestedModel,
              requestId,
              billing,
              whiteLabel: input.whiteLabel
            })
          : translateChatResponseToOpenAiResponse({
              chatJson: parsed,
              requestedModel: input.requestedModel,
              requestId,
              billing,
              whiteLabel: input.whiteLabel
            })

      return yield* HttpServerResponse.json(translated, {
        status: webRes.status,
        headers: passthroughHeaders
      }).pipe(Effect.orDie)
    }

    // Real streaming SSE translation
    const translator =
      input.dialect === "anthropic_messages"
        ? createAnthropicSseTranslator({
            requestedModel: input.requestedModel,
            requestId,
            whiteLabel: input.whiteLabel
          })
        : createResponsesSseTranslator({
            requestedModel: input.requestedModel,
            requestId,
            whiteLabel: input.whiteLabel
          })

    const bodyStream = webRes.body
    if (!bodyStream) {
      const emptyEnd = translator.finish().join("")
      return HttpServerResponse.text(emptyEnd, {
        status: webRes.status,
        contentType: "text/event-stream; charset=utf-8",
        headers: passthroughHeaders
      })
    }

    const sseOutputStream = Stream.fromReadableStream({
      evaluate: () => {
        const reader = bodyStream.getReader()
        let carry = ""
        return new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              for (;;) {
                const next = await reader.read()
                if (next.done) {
                  if (carry.trim().length > 0) {
                    for (const ev of translator.pushChatSseLine(carry)) {
                      controller.enqueue(textEncoder.encode(ev))
                    }
                  }
                  const usage = translator.getUsage()
                  const finalBilling = computeGatewayBillingReceipt({
                    model: input.requestedModel,
                    inputTokens: usage.inputTokens,
                    outputTokens: usage.outputTokens,
                    cachedInputTokens: usage.cachedInputTokens
                  })
                  for (const ev of translator.finish(finalBilling)) {
                    controller.enqueue(textEncoder.encode(ev))
                  }
                  controller.close()
                  return
                }
                carry += textDecoder.decode(next.value, { stream: true })
                let emitted = false
                let nl = carry.indexOf("\n")
                while (nl !== -1) {
                  const line = carry.slice(0, nl)
                  carry = carry.slice(nl + 1)
                  const events = translator.pushChatSseLine(line)
                  for (const ev of events) {
                    controller.enqueue(textEncoder.encode(ev))
                    emitted = true
                  }
                  nl = carry.indexOf("\n")
                }
                if (emitted) return
              }
            } catch (err) {
              controller.error(err)
            }
          },
          async cancel() {
            await reader.cancel()
          }
        })
      },
      onError: (err) => err
    })

    return HttpServerResponse.stream(sseOutputStream, {
      status: webRes.status,
      contentType: "text/event-stream; charset=utf-8",
      headers: {
        ...passthroughHeaders,
        "cache-control": "no-store, private"
      }
    })
  })

/**
 * Plane 4 Authorized Frontier Passthrough / BYOK dispatcher (`GW-06` / `#14710`).
 *
 * Strictly zero grey-market key reselling:
 *  - Accepts caller-owned BYOK header (`x-oa-byok-key`) at 0% markup ($0.00 OpenAgents debit), OR
 *  - Uses OpenAgents' own authorized enterprise lab credentials (`OA_ANTHROPIC_API_KEY` /
 *    `OA_OPENAI_API_KEY`) when configured.
 *  - Fails closed with HTTP 503 if neither is available.
 */
export const resolvePlane4AuthorizedTarget = (input: {
  readonly model: string
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly env: Readonly<Record<string, string | undefined>>
}):
  | {
      readonly kind: "plane4"
      readonly vendor: "anthropic" | "openai"
      readonly upstreamModel: string
      readonly upstreamUrl: string
      readonly apiKey: string
      readonly isByok: boolean
    }
  | { readonly kind: "not_plane4" }
  | { readonly kind: "unconfigured"; readonly vendor: "anthropic" | "openai"; readonly message: string } => {
  const lower = input.model.trim().toLowerCase()
  const byokKey = (input.headers["x-oa-byok-key"] ?? "").trim()

  if (lower.startsWith("anthropic/") || lower.startsWith("claude-")) {
    const upstreamModel = lower.startsWith("anthropic/") ? input.model.trim().slice(10) : input.model.trim()
    const authKey = byokKey || (input.env["OA_ANTHROPIC_API_KEY"] ?? "").trim()
    if (!authKey) {
      return {
        kind: "unconfigured",
        vendor: "anthropic",
        message:
          "Plane 4 Anthropic passthrough requires either an account BYOK key (x-oa-byok-key) or authorized OA_ANTHROPIC_API_KEY."
      }
    }
    return {
      kind: "plane4",
      vendor: "anthropic",
      upstreamModel,
      upstreamUrl: "https://api.anthropic.com/v1/messages",
      apiKey: authKey,
      isByok: byokKey.length > 0
    }
  }

  if (lower.startsWith("openai/") || lower.startsWith("gpt-")) {
    const upstreamModel = lower.startsWith("openai/") ? input.model.trim().slice(7) : input.model.trim()
    const authKey = byokKey || (input.env["OA_OPENAI_API_KEY"] ?? "").trim()
    if (!authKey) {
      return {
        kind: "unconfigured",
        vendor: "openai",
        message:
          "Plane 4 OpenAI passthrough requires either an account BYOK key (x-oa-byok-key) or authorized OA_OPENAI_API_KEY."
      }
    }
    return {
      kind: "plane4",
      vendor: "openai",
      upstreamModel,
      upstreamUrl: "https://api.openai.com/v1/chat/completions",
      apiKey: authKey,
      isByok: byokKey.length > 0
    }
  }

  return { kind: "not_plane4" }
}

/**
 * Validates declarative gateway routing controls (`min_discount_percent`, `max_*`, `zdr`,
 * `provider.quantizations`, `prompt_cache_mode: require`) against the model catalog before
 * upstream dispatch so ineligible requests fail closed with $0.00 charged.
 */
export const preflightGatewayCatalogControls = (input: {
  readonly requestedModel: string
  readonly controls: ParsedGatewayRoutingControls
  readonly hasLocalOwnedHost?: boolean | undefined
}):
  | { readonly ok: true; readonly catalogModel: ReturnType<typeof findGatewayCatalogModel> }
  | {
      readonly ok: false
      readonly status: 400 | 503
      readonly code: string
      readonly param: string | null
      readonly message: string
    } => {
  const catalogModel = findGatewayCatalogModel(input.requestedModel)
  if (!catalogModel) {
    return { ok: true, catalogModel: null }
  }

  // 1. ZDR strict check (AtLevel 4 only)
  if (input.controls.zdr && !catalogModel.zdr && !input.hasLocalOwnedHost) {
    return {
      ok: false,
      status: 503,
      code: "zdr_unavailable",
      param: "zdr",
      message: `No AtLevel-4 ZDR supply is currently available for ${catalogModel.id}.`
    }
  }

  // 2. Verified quantization check
  if (input.controls.quantizations !== null) {
    const allowed = new Set(input.controls.quantizations)
    const matched = catalogModel.verifiedQuantizations.some((q) => allowed.has(q.toLowerCase()))
    if (!matched) {
      return {
        ok: false,
        status: 400,
        code: "no_capable_providers_available",
        param: "provider.quantizations",
        message: `No verified host for ${catalogModel.id} matches provider.quantizations=${input.controls.quantizations.join(",")} (verified builds: ${catalogModel.verifiedQuantizations.join(", ")}).`
      }
    }
  }

  // 3. Prompt cache require mode
  if (input.controls.promptCacheMode === "require" && !catalogModel.promptCacheVerified) {
    return {
      ok: false,
      status: 503,
      code: "prompt_cache_unavailable",
      param: "prompt_cache_mode",
      message: `No verified prompt-cache route is currently available for ${catalogModel.id}.`
    }
  }

  // 4. Hard price ceiling
  const { minDiscountPercent, maxInputPerMillionMicros, maxOutputPerMillionMicros } =
    input.controls.ceiling
  if (
    minDiscountPercent !== undefined ||
    maxInputPerMillionMicros !== undefined ||
    maxOutputPerMillionMicros !== undefined
  ) {
    const offerIn = input.hasLocalOwnedHost ? 0 : catalogModel.inputPerMillionMicros
    const offerOut = input.hasLocalOwnedHost ? 0 : catalogModel.outputPerMillionMicros
    const keepBps =
      minDiscountPercent !== undefined ? 10_000 - Math.round(minDiscountPercent * 100) : 10_000
    const failsDisc =
      minDiscountPercent !== undefined &&
      (offerIn * 10_000 > catalogModel.referenceInputPerMillionMicros * keepBps ||
        offerOut * 10_000 > catalogModel.referenceOutputPerMillionMicros * keepBps)
    const failsIn =
      maxInputPerMillionMicros !== undefined && offerIn > maxInputPerMillionMicros
    const failsOut =
      maxOutputPerMillionMicros !== undefined && offerOut > maxOutputPerMillionMicros

    if (failsDisc || failsIn || failsOut) {
      return {
        ok: false,
        status: 503,
        code: "min_discount_unavailable",
        param: minDiscountPercent !== undefined ? "min_discount_percent" : "max_input_usd_per_million",
        message: `No supply for ${catalogModel.id} currently meets the requested price ceiling (current rate $${formatUsdMicrosFixed6(offerIn)} in / $${formatUsdMicrosFixed6(offerOut)} out per 1M tokens; list $${formatUsdMicrosFixed6(catalogModel.referenceInputPerMillionMicros)} / $${formatUsdMicrosFixed6(catalogModel.referenceOutputPerMillionMicros)}).`
      }
    }
  }

  return { ok: true, catalogModel }
}

/**
 * Strips OpenAgents gateway-only fields before forwarding JSON bodies to upstream engines.
 */
export const sanitizeBodyForUpstream = stripGatewayRequestFields
