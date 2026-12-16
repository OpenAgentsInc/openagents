import crypto from "node:crypto"
import { Effect, Stream } from "effect"
import { type HttpServerRequest, HttpServerResponse } from "effect/http"
import { InferenceGatewayError, jsonResponse } from "./inferenceRequestNormalization.ts"

export const OPENCODE_PLAYGROUND_UPSTREAM_URL =
  "https://opencode.ai/inference/openai/v1/chat/completions" as const

const OPENCODE_PLAYGROUND_MODEL_RE = /^[a-zA-Z0-9._:/-]{1,128}$/

const normalizeOpenCodeReasoningEffort = (
  raw: unknown
): "low" | "high" | "max" | undefined => {
  if (typeof raw !== "string") return undefined
  const lower = raw.trim().toLowerCase()
  if (lower === "low") return "low"
  if (lower === "medium" || lower === "high") return "high"
  if (lower === "max" || lower === "xhigh") return "max"
  return undefined
}

export const handleOpenCodePlaygroundChatRequest = (input: {
  readonly req: HttpServerRequest.HttpServerRequest
  readonly fetchImpl: typeof fetch
  readonly maxDecodedBytes: number
}) =>
  Effect.gen(function* () {
    const { req, fetchImpl, maxDecodedBytes } = input
    const rawKey = req.headers["x-opencode-api-key"]
    const apiKey = typeof rawKey === "string" ? rawKey.trim() : ""
    if (apiKey.length === 0 || apiKey.length > 512 || /[\r\n]/.test(apiKey)) {
      return yield* jsonResponse(
        { error: "Enter your OpenCode API key.", code: "missing_opencode_api_key" },
        400
      )
    }

    const rawSession = req.headers["x-opencode-session"]
    const sessionId =
      typeof rawSession === "string" &&
      rawSession.trim().length > 0 &&
      rawSession.trim().length <= 128 &&
      !/[\r\n]/.test(rawSession)
        ? rawSession.trim()
        : `ses_oa_pg_${crypto.randomBytes(8).toString("hex")}`

    const rawBodyText = yield* req.text.pipe(Effect.catch(() => Effect.succeed("")))
    if (rawBodyText.length === 0 || Buffer.byteLength(rawBodyText, "utf8") > maxDecodedBytes) {
      return yield* jsonResponse({ error: "Invalid request body.", code: "invalid_request" }, 400)
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(rawBodyText)
    } catch {
      return yield* jsonResponse({ error: "not JSON", code: "invalid_json" }, 400)
    }
    if (typeof parsedJson !== "object" || parsedJson === null || Array.isArray(parsedJson)) {
      return yield* jsonResponse({ error: "Expected JSON object.", code: "invalid_json" }, 400)
    }

    const rec = parsedJson as Record<string, unknown>
    const rawModel = typeof rec["model"] === "string" ? rec["model"].trim() : ""
    const wireModel = rawModel.toLowerCase().startsWith("opencode/")
      ? rawModel.slice("opencode/".length).trim()
      : rawModel
    if (!OPENCODE_PLAYGROUND_MODEL_RE.test(wireModel)) {
      return yield* jsonResponse({ error: "Invalid OpenCode model ID.", code: "invalid_model" }, 400)
    }
    if (wireModel.toLowerCase().endsWith("-free")) {
      return yield* jsonResponse(
        {
          error: "OpenCode free-tier chat models require the OpenCode CLI. Pick a paid model.",
          code: "opencode_free_restricted"
        },
        403
      )
    }
    if (!Array.isArray(rec["messages"]) || rec["messages"].length === 0) {
      return yield* jsonResponse(
        { error: "messages must be a non-empty array.", code: "invalid_messages" },
        400
      )
    }

    const wantStream = rec["stream"] !== false
    const upstreamPayload: Record<string, unknown> = {
      model: wireModel,
      messages: rec["messages"],
      stream: wantStream,
      ...(wantStream ? { stream_options: { include_usage: true } } : {})
    }
    const effort = normalizeOpenCodeReasoningEffort(rec["reasoning_effort"])
    if (effort !== undefined) {
      upstreamPayload["reasoning_effort"] = effort
    }
    if (
      typeof rec["max_tokens"] === "number" &&
      Number.isFinite(rec["max_tokens"]) &&
      rec["max_tokens"] > 0
    ) {
      upstreamPayload["max_tokens"] = Math.min(384_000, Math.trunc(rec["max_tokens"]))
    }
    if (typeof rec["temperature"] === "number" && Number.isFinite(rec["temperature"])) {
      upstreamPayload["temperature"] = rec["temperature"]
    }
    if (typeof rec["top_p"] === "number" && Number.isFinite(rec["top_p"])) {
      upstreamPayload["top_p"] = rec["top_p"]
    }

    const upstream = yield* Effect.tryPromise({
      try: () =>
        fetchImpl(OPENCODE_PLAYGROUND_UPSTREAM_URL, {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json",
            accept: wantStream ? "text/event-stream, application/json" : "application/json",
            "x-opencode-session": sessionId
          },
          body: JSON.stringify(upstreamPayload)
        }),
      catch: (err) =>
        new InferenceGatewayError({
          message: err instanceof Error ? err.message : "Failed to reach OpenCode API."
        })
    })

    if (!upstream.ok) {
      const errText = yield* Effect.tryPromise({
        try: () => upstream.text(),
        catch: () => ""
      }).pipe(Effect.orElseSucceed(() => ""))
      let errMsg = `OpenCode API error (HTTP ${upstream.status}).`
      try {
        const errJson = JSON.parse(errText) as Record<string, unknown>
        const errField = errJson["error"]
        if (typeof errField === "string" && errField.trim().length > 0) {
          errMsg = errField.trim()
        } else if (
          typeof errField === "object" &&
          errField !== null &&
          typeof (errField as Record<string, unknown>)["message"] === "string"
        ) {
          errMsg = String((errField as Record<string, unknown>)["message"]).trim()
        }
      } catch {
        if (errText.trim().length > 0 && errText.trim().length < 240) {
          errMsg = errText.trim()
        }
      }
      return yield* jsonResponse(
        {
          error: errMsg,
          code: upstream.status === 401 ? "invalid_opencode_api_key" : "opencode_upstream_error"
        },
        upstream.status
      )
    }

    const contentType =
      upstream.headers.get("content-type") ??
      (wantStream ? "text/event-stream; charset=utf-8" : "application/json; charset=utf-8")

    if (wantStream && upstream.body !== null) {
      const upstreamBody = upstream.body
      const bytesStream = Stream.fromReadableStream({
        evaluate: () => upstreamBody,
        onError: (cause) => cause
      })
      return HttpServerResponse.stream(bytesStream, {
        status: upstream.status,
        headers: {
          "content-type": contentType,
          "cache-control": "no-cache, no-transform",
          "x-accel-buffering": "no",
          "x-oa-backend": "opencode"
        }
      })
    }

    const bodyText = yield* Effect.tryPromise({
      try: () => upstream.text(),
      catch: () =>
        new InferenceGatewayError({ message: "Failed reading OpenCode API response." })
    })
    return HttpServerResponse.text(bodyText, {
      status: upstream.status,
      headers: {
        "content-type": contentType,
        "cache-control": "no-store",
        "x-oa-backend": "opencode"
      }
    })
  }).pipe(
    Effect.catch((err) =>
      jsonResponse(
        {
          error: err instanceof Error ? err.message : "OpenCode proxy error.",
          code: "opencode_proxy_error"
        },
        502
      )
    )
  )
