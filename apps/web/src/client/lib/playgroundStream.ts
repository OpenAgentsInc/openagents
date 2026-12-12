import { Effect, Queue, Stream } from "effect"
import type { PlaygroundModelSpec, PlaygroundTokenLogprob } from "@openagentsinc/ui/showcase"

export type PlaygroundChatContentPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image_url"; readonly image_url: { readonly url: string } }

export interface PlaygroundChatMessage {
  readonly role: "system" | "user" | "assistant"
  readonly content: string | ReadonlyArray<PlaygroundChatContentPart>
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

export interface LivePlaygroundCompletionsParams {
  readonly model: string
  readonly prompt: string
  readonly temperature?: number | undefined
  readonly topP?: number | undefined
  readonly maxTokens?: number | null | undefined
  readonly stop?: ReadonlyArray<string> | undefined
  readonly logprobs?: number | undefined
  readonly endpoint?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export interface PlaygroundCheckpointApiRecord {
  readonly id: string
  readonly orgId?: string | undefined
  readonly name: string
  readonly description?: string | undefined
  readonly baseModel: string
  readonly modelFamily?: string | undefined
  readonly mode: "chat" | "completions"
  readonly rank?: number | undefined
  readonly quarantineStatus?: string | undefined
  readonly source?: string | undefined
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
      readonly logprobs?: ReadonlyArray<PlaygroundTokenLogprob> | undefined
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
  readonly logprobs?: ReadonlyArray<PlaygroundTokenLogprob> | undefined
  readonly model?: string | undefined
  readonly completionTokens?: number | undefined
  readonly promptTokens?: number | undefined
  readonly done?: boolean | undefined
}

const parseCompletionLogprobs = (raw: unknown): ReadonlyArray<PlaygroundTokenLogprob> | undefined => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>

  // Legacy OpenAI /v1/completions shape: { tokens: string[], token_logprobs: number[], top_logprobs?: Record<string, number>[] }
  if (Array.isArray(rec["tokens"])) {
    const tokens = rec["tokens"]
    const tokenLogprobs = Array.isArray(rec["token_logprobs"]) ? rec["token_logprobs"] : []
    const topList = Array.isArray(rec["top_logprobs"]) ? rec["top_logprobs"] : []
    const out: Array<PlaygroundTokenLogprob> = []
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]
      if (typeof tok !== "string") continue
      const lpRaw = tokenLogprobs[i]
      const logprob = typeof lpRaw === "number" && Number.isFinite(lpRaw) ? lpRaw : 0
      const topEntry = topList[i]
      let topLogprobs: Array<{ readonly token: string; readonly logprob: number }> | undefined
      if (typeof topEntry === "object" && topEntry !== null && !Array.isArray(topEntry)) {
        const pairs = Object.entries(topEntry as Record<string, unknown>)
          .filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1]))
          .sort((a, b) => b[1] - a[1])
          .map(([token, lp]) => ({ token, logprob: lp }))
        if (pairs.length > 0) topLogprobs = pairs
      }
      out.push({
        token: tok,
        logprob,
        ...(topLogprobs !== undefined ? { topLogprobs } : {})
      })
    }
    return out.length > 0 ? out : undefined
  }

  // Newer OpenAI / Psionic content array shape: { content: [{ token, logprob, top_logprobs: [{ token, logprob }] }] }
  if (Array.isArray(rec["content"])) {
    const out: Array<PlaygroundTokenLogprob> = []
    for (const item of rec["content"]) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) continue
      const entry = item as Record<string, unknown>
      if (typeof entry["token"] !== "string") continue
      const lpRaw = entry["logprob"]
      const logprob = typeof lpRaw === "number" && Number.isFinite(lpRaw) ? lpRaw : 0
      const rawTop = Array.isArray(entry["top_logprobs"]) ? entry["top_logprobs"] : []
      const topLogprobs: Array<{ readonly token: string; readonly logprob: number }> = []
      for (const alt of rawTop) {
        if (typeof alt !== "object" || alt === null || Array.isArray(alt)) continue
        const altRec = alt as Record<string, unknown>
        if (
          typeof altRec["token"] === "string" &&
          typeof altRec["logprob"] === "number" &&
          Number.isFinite(altRec["logprob"])
        ) {
          topLogprobs.push({ token: altRec["token"], logprob: altRec["logprob"] })
        }
      }
      out.push({
        token: entry["token"],
        logprob,
        ...(topLogprobs.length > 0 ? { topLogprobs } : {})
      })
    }
    return out.length > 0 ? out : undefined
  }

  return undefined
}

/**
 * Parse a single `data: ...` SSE line from OpenAI / Psionic `/v1/chat/completions`
 * or `/v1/completions` (including per-token `logprobs`).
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

  const content =
    typeof delta?.["content"] === "string"
      ? delta["content"]
      : typeof first?.["text"] === "string"
        ? first["text"]
        : undefined
  const reasoning =
    typeof delta?.["reasoning_content"] === "string"
      ? delta["reasoning_content"]
      : typeof delta?.["reasoning"] === "string"
        ? delta["reasoning"]
        : undefined
  const logprobs = parseCompletionLogprobs(first?.["logprobs"])
  const model =
    typeof rec["model"] === "string" && rec["model"].trim().length > 0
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
    ...(logprobs !== undefined && logprobs.length > 0 ? { logprobs } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(promptTokens !== undefined ? { promptTokens } : {})
  }
}

export const parsePlaygroundCompletionsSseLine = parsePlaygroundSseLine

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
  if (
    status === 402 ||
    code === "balance_required" ||
    code === "credits_exhausted_or_expired"
  ) {
    return {
      _tag: "Failed",
      status,
      code: code ?? "balance_required",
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

const runPlaygroundSseRequest = (input: {
  readonly endpoint: string
  readonly body: Record<string, unknown>
  readonly fetchImpl?: typeof fetch | undefined
}): Stream.Stream<LivePlaygroundStreamEvent> =>
  Stream.callback<LivePlaygroundStreamEvent>((queue) =>
    Effect.sync(() => {
      const controller = new AbortController()
      const fetchFn = input.fetchImpl ?? globalThis.fetch
      const startedAtMs = Date.now()

      const offer = (ev: LivePlaygroundStreamEvent) => {
        if (!controller.signal.aborted) {
          Queue.offerUnsafe(queue, ev)
        }
      }
      const finish = () => {
        Queue.endUnsafe(queue)
      }

      void (async () => {
        try {
          const response = await fetchFn(input.endpoint, {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "content-type": "application/json",
              accept: "text/event-stream, application/json",
              "x-oa-playground-zdr": "1",
              "x-openagents-zdr": "1"
            },
            body: JSON.stringify(input.body),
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
            if (parsed && (parsed.content || parsed.reasoning || parsed.logprobs)) {
              offer({
                _tag: "Delta",
                content: parsed.content,
                reasoning: parsed.reasoning,
                logprobs: parsed.logprobs,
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
            if (
              frame.content === undefined &&
              frame.reasoning === undefined &&
              frame.logprobs === undefined
            ) {
              return
            }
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
              logprobs: frame.logprobs,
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
            tokensPerSec:
              finalTokens > 0 ? Math.max(1, Math.round(finalTokens / totalDecodeSec)) : undefined,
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

/**
 * Stream live chat completions from `POST /api/v1/chat/completions` (SSE + JSON fallback),
 * yielding `reasoning_content` and `content` token deltas plus TTFT / tok/s / TEE telemetry.
 */
export const streamLivePlaygroundCompletion = (
  params: LivePlaygroundStreamParams
): Stream.Stream<LivePlaygroundStreamEvent> => {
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
  return runPlaygroundSseRequest({
    endpoint: params.endpoint ?? "/api/v1/chat/completions",
    body,
    fetchImpl: params.fetchImpl
  })
}

export const streamPlaygroundChat = streamLivePlaygroundCompletion

/**
 * Stream raw text completions from `POST /api/v1/completions` (SSE + JSON fallback),
 * yielding `choices[0].text` deltas and per-token `logprobs`.
 */
export const streamPlaygroundCompletions = (
  params: LivePlaygroundCompletionsParams
): Stream.Stream<LivePlaygroundStreamEvent> => {
  const body: Record<string, unknown> = {
    model: params.model,
    prompt: params.prompt,
    stream: true,
    store: false,
    zdr: true,
    cache_prompt: false,
    stream_options: { include_usage: true }
  }
  if (params.temperature !== undefined && Number.isFinite(params.temperature)) {
    body["temperature"] = Number(params.temperature.toFixed(2))
  }
  if (params.topP !== undefined && Number.isFinite(params.topP)) {
    body["top_p"] = Number(params.topP.toFixed(2))
  }
  if (params.maxTokens !== undefined && params.maxTokens !== null && params.maxTokens > 0) {
    body["max_tokens"] = params.maxTokens
  }
  if (params.stop !== undefined && params.stop.length > 0) {
    body["stop"] = [...params.stop]
  }
  if (params.logprobs !== undefined && params.logprobs > 0) {
    body["logprobs"] = Math.min(20, Math.trunc(params.logprobs))
  }
  return runPlaygroundSseRequest({
    endpoint: params.endpoint ?? "/api/v1/completions",
    body,
    fetchImpl: params.fetchImpl
  })
}

export const mapCheckpointRecordToModelSpec = (
  record: PlaygroundCheckpointApiRecord
): PlaygroundModelSpec => {
  const isCompletions = record.mode === "completions"
  const provider =
    record.source === "stock"
      ? "OpenAgents Checkpoint"
      : record.source === "company_alignment"
        ? "Company Alignment LoRA"
        : record.source === "surgery_marketplace"
          ? "Surgery Marketplace"
          : "Org Checkpoint"
  const rankLabel =
    typeof record.rank === "number" && Number.isFinite(record.rank) && record.rank > 0
      ? `r${Math.trunc(record.rank)}`
      : isCompletions
        ? "Completions"
        : "Chat"
  const context = record.modelFamily === "inkling2_mini_base" ? "512K" : "1M"
  return {
    id: record.id,
    name: record.name,
    source: "checkpoint",
    mode: isCompletions ? "completions" : "chat",
    provider,
    subtitle: `${record.baseModel} · ${rankLabel}`,
    context,
    price: "Standard",
    inputs: isCompletions ? "Text" : "Text · Image",
    speed: "Live LoRA",
    supportsReasoning: !isCompletions
  }
}

export const mergePlaygroundCheckpoints = (
  defaults: ReadonlyArray<PlaygroundModelSpec>,
  liveCheckpoints: ReadonlyArray<PlaygroundModelSpec>
): ReadonlyArray<PlaygroundModelSpec> => {
  const baseModels = defaults.filter((m) => m.source === "base")
  const defaultCheckpoints = defaults.filter((m) => m.source === "checkpoint")
  const seen = new Set<string>()
  const mergedCheckpoints: Array<PlaygroundModelSpec> = []
  for (const ckpt of liveCheckpoints) {
    if (seen.has(ckpt.id)) continue
    seen.add(ckpt.id)
    mergedCheckpoints.push(ckpt)
  }
  for (const ckpt of defaultCheckpoints) {
    if (seen.has(ckpt.id)) continue
    seen.add(ckpt.id)
    mergedCheckpoints.push(ckpt)
  }
  return [...baseModels, ...mergedCheckpoints]
}

export const fetchPlaygroundCheckpoints = (options?: {
  readonly endpoint?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Effect.Effect<ReadonlyArray<PlaygroundModelSpec>> =>
  Effect.promise(async () => {
    const fetchFn = options?.fetchImpl ?? globalThis.fetch
    if (typeof fetchFn !== "function") return []
    try {
      const response = await fetchFn(options?.endpoint ?? "/api/v1/checkpoints", {
        method: "GET",
        credentials: "same-origin",
        headers: { accept: "application/json" }
      })
      if (!response.ok) return []
      const json = (await response.json()) as Record<string, unknown>
      const rawList = Array.isArray(json["checkpoints"]) ? json["checkpoints"] : []
      const out: Array<PlaygroundModelSpec> = []
      for (const item of rawList) {
        if (typeof item !== "object" || item === null || Array.isArray(item)) continue
        const rec = item as Record<string, unknown>
        const id = typeof rec["id"] === "string" ? rec["id"].trim() : ""
        const name = typeof rec["name"] === "string" ? rec["name"].trim() : ""
        const baseModel = typeof rec["baseModel"] === "string" ? rec["baseModel"].trim() : ""
        const quarantineStatus =
          typeof rec["quarantineStatus"] === "string" ? rec["quarantineStatus"].trim() : ""
        if (id.length === 0 || name.length === 0 || quarantineStatus === "quarantined") continue
        const mode = rec["mode"] === "completions" ? "completions" : "chat"
        out.push(
          mapCheckpointRecordToModelSpec({
            id,
            name,
            baseModel: baseModel.length > 0 ? baseModel : "inkling-2-mini",
            mode,
            modelFamily: typeof rec["modelFamily"] === "string" ? rec["modelFamily"] : undefined,
            rank: typeof rec["rank"] === "number" ? rec["rank"] : undefined,
            source: typeof rec["source"] === "string" ? rec["source"] : undefined,
            quarantineStatus
          })
        )
      }
      return out
    } catch {
      return []
    }
  })
