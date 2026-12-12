import { Effect, Queue, Stream } from "effect"

export interface PlaygroundChatMessage {
  readonly role: "system" | "user" | "assistant"
  readonly content: string
}

export interface LivePlaygroundStreamParams {
  readonly model: string
  readonly messages: ReadonlyArray<PlaygroundChatMessage>
  readonly reasoningEffort?: "none" | "minimal" | "low" | "medium" | "high" | "max" | undefined
  readonly maxTokens?: number | null | undefined
  readonly webSearch?: boolean | undefined
  readonly endpoint?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export type LivePlaygroundStreamEvent =
  | {
      readonly _tag: "Headers"
      readonly backendId?: string | undefined
      readonly tee: boolean
    }
  | {
      readonly _tag: "Delta"
      readonly content?: string | undefined
      readonly reasoning?: string | undefined
      readonly ttftMs?: number | undefined
      readonly tokensPerSec?: number | undefined
      readonly resolvedModel?: string | undefined
    }
  | {
      readonly _tag: "Done"
      readonly ttftMs?: number | undefined
      readonly tokensPerSec?: number | undefined
      readonly completionTokens?: number | undefined
      readonly backendId?: string | undefined
      readonly tee: boolean
    }
  | {
      readonly _tag: "Failed"
      readonly status?: number | undefined
      readonly code?: string | undefined
      readonly message: string
      readonly actionLabel?: string | undefined
      readonly actionHref?: string | undefined
    }

export interface ParsedSseDelta {
  readonly content?: string | undefined
  readonly reasoning?: string | undefined
  readonly model?: string | undefined
  readonly completionTokens?: number | undefined
  readonly promptTokens?: number | undefined
  readonly done?: boolean | undefined
}

/**
 * Parse a single `data: ...` SSE line from OpenAI / Psionic `/v1/chat/completions`.
 */
export const parsePlaygroundSseLine = (line: string): ParsedSseDelta | null => {
  const trimmed = line.trim()
  if (!trimmed.startsWith("data:")) return null
  const payload = trimmed.slice("data:".length).trim()
  if (payload.length === 0) return null
  if (payload === "[DONE]") return { done: true }
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return null
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null
  const rec = parsed as Record<string, unknown>
  const choices = Array.isArray(rec["choices"]) ? rec["choices"] : []
  const first =
    choices.length > 0 && typeof choices[0] === "object" && choices[0] !== null
      ? (choices[0] as Record<string, unknown>)
      : null
  const delta =
    first && typeof first["delta"] === "object" && first["delta"] !== null
      ? (first["delta"] as Record<string, unknown>)
      : first && typeof first["message"] === "object" && first["message"] !== null
        ? (first["message"] as Record<string, unknown>)
        : null
  const usage =
    typeof rec["usage"] === "object" && rec["usage"] !== null
      ? (rec["usage"] as Record<string, unknown>)
      : null

  const content = typeof delta?.["content"] === "string" ? delta["content"] : undefined
  const reasoning =
    typeof delta?.["reasoning_content"] === "string"
      ? delta["reasoning_content"]
      : typeof delta?.["reasoning"] === "string"
        ? delta["reasoning"]
        : undefined
  const model = typeof rec["model"] === "string" && rec["model"].trim().length > 0
    ? rec["model"].trim()
    : undefined
  const completionTokens =
    typeof usage?.["completion_tokens"] === "number" && Number.isFinite(usage["completion_tokens"])
      ? Math.trunc(usage["completion_tokens"])
      : undefined
  const promptTokens =
    typeof usage?.["prompt_tokens"] === "number" && Number.isFinite(usage["prompt_tokens"])
      ? Math.trunc(usage["prompt_tokens"])
      : undefined

  return {
    ...(content !== undefined && content.length > 0 ? { content } : {}),
    ...(reasoning !== undefined && reasoning.length > 0 ? { reasoning } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(promptTokens !== undefined ? { promptTokens } : {})
  }
}

const mapHttpError = (
  status: number,
  rawBody: string
): Extract<LivePlaygroundStreamEvent, { readonly _tag: "Failed" }> => {
  let code: string | undefined
  let message = `Request failed (HTTP ${status}).`
  try {
    const json = JSON.parse(rawBody) as Record<string, unknown>
    if (typeof json["code"] === "string" && json["code"].trim().length > 0) {
      code = json["code"].trim()
    }
    const errField = json["error"]
    if (typeof errField === "string" && errField.trim().length > 0) {
      message = errField.trim()
    } else if (
      typeof errField === "object" &&
      errField !== null &&
      typeof (errField as Record<string, unknown>)["message"] === "string"
    ) {
      message = String((errField as Record<string, unknown>)["message"]).trim()
    }
  } catch {
    if (rawBody.trim().length > 0 && rawBody.trim().length < 240) {
      message = rawBody.trim()
    }
  }

  if (status === 401) {
    return {
      _tag: "Failed",
      status,
      code: code ?? "unauthenticated",
      message: "Log in to run live model inference.",
      actionLabel: "Log in",
      actionHref: "/login"
    }
  }
  if (status === 402 || code === "credits_exhausted_or_expired") {
    return {
      _tag: "Failed",
      status,
      code: code ?? "credits_exhausted_or_expired",
      message,
      actionLabel: "Add credits",
      actionHref: "/settings/billing"
    }
  }
  return {
    _tag: "Failed",
    status,
    ...(code !== undefined ? { code } : {}),
    message
  }
}

/**
 * Stream live completions from `POST /api/v1/chat/completions` (SSE + JSON fallback),
 * yielding both `reasoning_content` and `content` token deltas plus TTFT / tok/s / TEE telemetry.
 */
export const streamLivePlaygroundCompletion = (
  params: LivePlaygroundStreamParams
): Stream.Stream<LivePlaygroundStreamEvent> =>
  Stream.callback<LivePlaygroundStreamEvent>((queue) =>
    Effect.sync(() => {
      const controller = new AbortController()
      const endpoint = params.endpoint ?? "/api/v1/chat/completions"
      const fetchFn = params.fetchImpl ?? globalThis.fetch
      const startedAtMs = Date.now()

      const offer = (ev: LivePlaygroundStreamEvent) => {
        if (!controller.signal.aborted) {
          Queue.offerUnsafe(queue, ev)
        }
      }
      const finish = () => {
        Queue.endUnsafe(queue)
      }

      const isVertexModel =
        params.model.startsWith("google/") ||
        params.model === "openagents" ||
        params.model === "openagents/cloud"
      const body: Record<string, unknown> = {
        model: params.model,
        messages: params.messages,
        stream: true,
        store: false,
        zdr: true,
        stream_options: { include_usage: true }
      }
      if (!isVertexModel) {
        body["cache_prompt"] = false
      }
      if (params.reasoningEffort !== undefined) {
        body["reasoning_effort"] = params.reasoningEffort
      }
      if (params.maxTokens !== undefined && params.maxTokens !== null && params.maxTokens > 0) {
        body["max_tokens"] = params.maxTokens
      }
      if (params.webSearch === true) {
        body["web_search"] = true
      }

      void (async () => {
        try {
          const response = await fetchFn(endpoint, {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "content-type": "application/json",
              accept: "text/event-stream, application/json",
              "x-oa-playground-zdr": "1",
              "x-openagents-zdr": "1"
            },
            body: JSON.stringify(body),
            signal: controller.signal
          })

          if (!response.ok) {
            const errText = await response.text().catch(() => "")
            offer(mapHttpError(response.status, errText))
            finish()
            return
          }

          const backendId = response.headers.get("x-oa-backend")?.trim() || undefined
          const teeHeader = response.headers.get("x-openagents-tee")?.trim() || ""
          const servedTier = response.headers.get("x-openagents-served-tier")?.trim() || ""
          const tee = teeHeader.length > 0 || servedTier === "tee"
          offer({ _tag: "Headers", backendId, tee })

          const contentType = (response.headers.get("content-type") ?? "").toLowerCase()
          if (contentType.includes("application/json") || response.body === null) {
            const rawText = await response.text()
            const parsed = parsePlaygroundSseLine(`data: ${rawText}`)
            const elapsedMs = Math.max(1, Date.now() - startedAtMs)
            const totalChars = (parsed?.content?.length ?? 0) + (parsed?.reasoning?.length ?? 0)
            const estTokens = parsed?.completionTokens ?? Math.max(1, Math.ceil(totalChars / 4))
            const tps = Math.max(1, Math.round(estTokens / Math.max(0.05, elapsedMs / 1000)))
            if (parsed && (parsed.content || parsed.reasoning)) {
              offer({
                _tag: "Delta",
                content: parsed.content,
                reasoning: parsed.reasoning,
                ttftMs: elapsedMs,
                tokensPerSec: tps,
                resolvedModel: parsed.model
              })
            }
            offer({
              _tag: "Done",
              ttftMs: elapsedMs,
              tokensPerSec: tps,
              completionTokens: parsed?.completionTokens,
              backendId,
              tee
            })
            finish()
            return
          }

          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ""
          let firstTokenMs: number | undefined
          let decodeStartMs: number | undefined
          let emittedChars = 0
          let usageCompletionTokens: number | undefined

          const handleLine = (line: string) => {
            const frame = parsePlaygroundSseLine(line)
            if (!frame || frame.done) return
            if (frame.completionTokens !== undefined) {
              usageCompletionTokens = frame.completionTokens
            }
            if (frame.content === undefined && frame.reasoning === undefined) return
            const now = Date.now()
            if (firstTokenMs === undefined) {
              firstTokenMs = Math.max(1, now - startedAtMs)
              decodeStartMs = now
            }
            emittedChars += (frame.content?.length ?? 0) + (frame.reasoning?.length ?? 0)
            const decodeSec = Math.max(0.05, (now - (decodeStartMs ?? startedAtMs)) / 1000)
            const approxTokens = Math.max(
              usageCompletionTokens ?? 0,
              Math.ceil(emittedChars / 4)
            )
            offer({
              _tag: "Delta",
              content: frame.content,
              reasoning: frame.reasoning,
              ttftMs: firstTokenMs,
              tokensPerSec: Math.max(1, Math.round(approxTokens / decodeSec)),
              resolvedModel: frame.model
            })
          }

          while (!controller.signal.aborted) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let nl = buffer.indexOf("\n")
            while (nl !== -1) {
              const line = buffer.slice(0, nl)
              buffer = buffer.slice(nl + 1)
              handleLine(line)
              nl = buffer.indexOf("\n")
            }
          }

          buffer += decoder.decode()
          if (buffer.trim().length > 0) {
            for (const line of buffer.split("\n")) {
              handleLine(line)
            }
          }

          const finalNow = Date.now()
          const totalDecodeSec = Math.max(
            0.05,
            (finalNow - (decodeStartMs ?? startedAtMs)) / 1000
          )
          const finalTokens = Math.max(
            usageCompletionTokens ?? 0,
            Math.ceil(emittedChars / 4)
          )
          offer({
            _tag: "Done",
            ttftMs: firstTokenMs,
            tokensPerSec: finalTokens > 0 ? Math.max(1, Math.round(finalTokens / totalDecodeSec)) : undefined,
            completionTokens: usageCompletionTokens,
            backendId,
            tee
          })
          finish()
        } catch (err) {
          if (!controller.signal.aborted) {
            offer({
              _tag: "Failed",
              message: err instanceof Error ? err.message : "Network error during inference."
            })
          }
          finish()
        }
      })()

      return Effect.sync(() => {
        controller.abort()
      })
    })
  )
