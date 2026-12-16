import { Clock, Effect, Queue, Stream } from "effect"
import {
  resolvePlaygroundModelSelector,
  type PlaygroundModelSpec,
  type PlaygroundPlane,
  type PlaygroundTokenLogprob
} from "@openagentsinc/ui/showcase"

export type PlaygroundChatContentPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image_url"; readonly image_url: { readonly url: string } }

export interface PlaygroundToolCall {
  readonly id: string
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly arguments: string
  }
}

export interface PlaygroundChatMessage {
  readonly role: "system" | "user" | "assistant" | "tool"
  readonly content: string | ReadonlyArray<PlaygroundChatContentPart>
  readonly reasoning_content?: string | undefined
  readonly tool_calls?: ReadonlyArray<PlaygroundToolCall> | undefined
  readonly tool_call_id?: string | undefined
  readonly name?: string | undefined
}

export interface PlaygroundExecutedToolResult {
  readonly output: string
  readonly isError?: boolean | undefined
}

export interface LivePlaygroundStreamParams {
  readonly model: string
  readonly plane?: PlaygroundPlane | undefined
  readonly messages: ReadonlyArray<PlaygroundChatMessage>
  readonly reasoningEffort?: "none" | "minimal" | "low" | "medium" | "high" | "max" | undefined
  readonly maxTokens?: number | null | undefined
  readonly webSearch?: boolean | undefined
  readonly zdr?: boolean | undefined
  readonly teamId?: string | null | undefined
  readonly opencodeApiKey?: string | undefined
  readonly sessionId?: string | undefined
  readonly endpoint?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly tools?: ReadonlyArray<Record<string, unknown>> | undefined
  readonly executeToolCall?:
    | ((
        call: {
          readonly id: string
          readonly name: string
          readonly argumentsJson: string
        },
        signal: AbortSignal
      ) => Promise<PlaygroundExecutedToolResult>)
    | undefined
}

export interface LivePlaygroundCompletionsParams {
  readonly model: string
  readonly plane?: PlaygroundPlane | undefined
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

export interface ParsedPlaygroundTiming {
  readonly plane?: number | undefined
  readonly backendId?: string | undefined
  readonly tier?: string | undefined
  readonly mode?: string | undefined
}

export type LivePlaygroundStreamEvent =
  | {
      readonly _tag: "Headers"
      readonly backendId?: string | undefined
      readonly tee: boolean
      readonly plane?: number | undefined
      readonly planeLabel?: string | undefined
      readonly servedTier?: string | undefined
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
      readonly _tag: "ToolCallStarted"
      readonly callId: string
      readonly name: string
      readonly argumentsJson: string
    }
  | {
      readonly _tag: "ToolCallCompleted"
      readonly callId: string
      readonly name: string
      readonly argumentsJson: string
      readonly output: string
      readonly isError: boolean
    }
  | {
      readonly _tag: "Done"
      readonly ttftMs?: number | undefined
      readonly tokensPerSec?: number | undefined
      readonly completionTokens?: number | undefined
      readonly backendId?: string | undefined
      readonly tee: boolean
      readonly plane?: number | undefined
      readonly planeLabel?: string | undefined
      readonly servedTier?: string | undefined
    }
  | {
      readonly _tag: "Failed"
      readonly status?: number | undefined
      readonly code?: string | undefined
      readonly message: string
      readonly actionLabel?: string | undefined
      readonly actionHref?: string | undefined
    }

export interface ParsedSseToolCallDelta {
  readonly index: number
  readonly id?: string | undefined
  readonly name?: string | undefined
  readonly argumentsDelta?: string | undefined
}

export interface ParsedSseDelta {
  readonly content?: string | undefined
  readonly reasoning?: string | undefined
  readonly logprobs?: ReadonlyArray<PlaygroundTokenLogprob> | undefined
  readonly toolCalls?: ReadonlyArray<ParsedSseToolCallDelta> | undefined
  readonly finishReason?: string | undefined
  readonly model?: string | undefined
  readonly completionTokens?: number | undefined
  readonly promptTokens?: number | undefined
  readonly done?: boolean | undefined
}

/**
 * Parses `X-OA-Timing` (`plane=0..3,backend=...,tier=...,mode=...`).
 */
export const parsePlaygroundTimingHeader = (
  raw: string | null | undefined
): ParsedPlaygroundTiming => {
  if (typeof raw !== "string" || raw.trim().length === 0) return {}
  let plane: number | undefined
  let backendId: string | undefined
  let tier: string | undefined
  let mode: string | undefined
  for (const part of raw.split(/[,;]/)) {
    const trimmed = part.trim()
    if (trimmed.length === 0) continue
    const eq = trimmed.indexOf("=")
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim().toLowerCase()
    const val = trimmed.slice(eq + 1).trim()
    if (val.length === 0) continue
    if (key === "plane") {
      const parsed = Number.parseInt(val, 10)
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 3) {
        plane = parsed
      }
    } else if (key === "backend") {
      backendId = val
    } else if (key === "tier") {
      tier = val
    } else if (key === "mode") {
      mode = val
    }
  }
  return {
    ...(plane !== undefined ? { plane } : {}),
    ...(backendId !== undefined ? { backendId } : {}),
    ...(tier !== undefined ? { tier } : {}),
    ...(mode !== undefined ? { mode } : {})
  }
}

export const formatPlaygroundPlaneLabel = (input: {
  readonly plane?: number | undefined
  readonly tee: boolean
  readonly servedTier?: string | undefined
  readonly mode?: string | undefined
}): string | undefined => {
  const modeLower = input.mode?.toLowerCase()
  if (modeLower === "mesh-moa" || modeLower === "moa") {
    return "Plane 3 MoA"
  }
  if (input.plane === 0) return "Plane 0 Local"
  if (input.plane === 1) return "Plane 1 TEE"
  if (input.plane === 2) return "Plane 2 TPU"
  if (input.plane === 3) return "Plane 3 Pylon"
  if (input.tee) return "Plane 1 TEE"
  const tierLower = input.servedTier?.toLowerCase()
  if (tierLower === "private") return "Plane 0 Local"
  if (tierLower === "bare-metal" || tierLower === "hardened-os") return "Plane 3 Pylon"
  return undefined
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
  const finishReason =
    typeof first?.["finish_reason"] === "string" && first["finish_reason"].trim().length > 0
      ? first["finish_reason"].trim()
      : undefined

  let toolCalls: Array<ParsedSseToolCallDelta> | undefined
  if (Array.isArray(delta?.["tool_calls"])) {
    const parsedCalls: Array<ParsedSseToolCallDelta> = []
    for (let i = 0; i < delta["tool_calls"].length; i += 1) {
      const rawTc = delta["tool_calls"][i]
      if (typeof rawTc !== "object" || rawTc === null || Array.isArray(rawTc)) continue
      const tcRec = rawTc as Record<string, unknown>
      const idx =
        typeof tcRec["index"] === "number" && Number.isFinite(tcRec["index"])
          ? Math.max(0, Math.trunc(tcRec["index"]))
          : i
      const id = typeof tcRec["id"] === "string" && tcRec["id"].trim().length > 0 ? tcRec["id"].trim() : undefined
      const fnRec =
        typeof tcRec["function"] === "object" && tcRec["function"] !== null && !Array.isArray(tcRec["function"])
          ? (tcRec["function"] as Record<string, unknown>)
          : null
      const name =
        typeof fnRec?.["name"] === "string" && fnRec["name"].trim().length > 0
          ? fnRec["name"].trim()
          : undefined
      const argumentsDelta =
        typeof fnRec?.["arguments"] === "string" ? fnRec["arguments"] : undefined
      parsedCalls.push({
        index: idx,
        ...(id !== undefined ? { id } : {}),
        ...(name !== undefined ? { name } : {}),
        ...(argumentsDelta !== undefined ? { argumentsDelta } : {})
      })
    }
    if (parsedCalls.length > 0) {
      toolCalls = parsedCalls
    }
  }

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
    ...(toolCalls !== undefined ? { toolCalls } : {}),
    ...(finishReason !== undefined ? { finishReason } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(promptTokens !== undefined ? { promptTokens } : {})
  }
}

export const parsePlaygroundCompletionsSseLine = parsePlaygroundSseLine

const mapHttpError = (
  status: number,
  rawBody: string,
  options?: { readonly isOpenCode?: boolean | undefined }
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

  if (options?.isOpenCode || code === "invalid_opencode_api_key" || code === "missing_opencode_api_key") {
    return {
      _tag: "Failed",
      status,
      ...(code !== undefined ? { code } : {}),
      message: status === 401 ? "Invalid OpenCode API key." : message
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

const planeHeaders = (plane?: PlaygroundPlane | undefined): Readonly<Record<string, string>> => {
  if (plane === "tee") return { "x-openagents-min-tier": "tee" }
  if (plane === "private") return { "x-openagents-min-tier": "private" }
  return {}
}

const THINK_OPEN_TAG = "<think>"
const THINK_CLOSE_TAG = "</think>"

const trailingPartialTagLength = (text: string, tag: string): number => {
  const maxCheck = Math.min(text.length, tag.length - 1)
  for (let len = maxCheck; len >= 1; len -= 1) {
    if (text.endsWith(tag.slice(0, len))) return len
  }
  return 0
}

/**
 * Zero-latency streaming splitter for models that emit inline `<think>...</think>` tags inside
 * `delta.content` instead of separate `delta.reasoning_content` fields. Yields every character
 * immediately as it arrives, buffering at most a partial 6–7 char tag prefix.
 */
export const createInlineThinkSplitter = () => {
  let inThink = false
  let pending = ""

  const push = (
    chunk: string
  ): { readonly content: string; readonly reasoning: string } => {
    if (chunk.length === 0) return { content: "", reasoning: "" }
    pending += chunk
    let content = ""
    let reasoning = ""

    while (pending.length > 0) {
      if (inThink) {
        const closeIdx = pending.indexOf(THINK_CLOSE_TAG)
        if (closeIdx !== -1) {
          reasoning += pending.slice(0, closeIdx)
          pending = pending.slice(closeIdx + THINK_CLOSE_TAG.length)
          inThink = false
          continue
        }
        const hold = trailingPartialTagLength(pending, THINK_CLOSE_TAG)
        const emitLen = pending.length - hold
        if (emitLen > 0) {
          reasoning += pending.slice(0, emitLen)
          pending = pending.slice(emitLen)
        }
        break
      }

      const openIdx = pending.indexOf(THINK_OPEN_TAG)
      if (openIdx !== -1) {
        content += pending.slice(0, openIdx)
        pending = pending.slice(openIdx + THINK_OPEN_TAG.length)
        inThink = true
        continue
      }
      const hold = trailingPartialTagLength(pending, THINK_OPEN_TAG)
      const emitLen = pending.length - hold
      if (emitLen > 0) {
        content += pending.slice(0, emitLen)
        pending = pending.slice(emitLen)
      }
      break
    }

    return { content, reasoning }
  }

  const flush = (): { readonly content: string; readonly reasoning: string } => {
    const rest = pending
    pending = ""
    return inThink ? { content: "", reasoning: rest } : { content: rest, reasoning: "" }
  }

  return { push, flush }
}

const MAX_PLAYGROUND_TOOL_ROUNDS = 6

const runPlaygroundSseRequest = (input: {
  readonly endpoint: string
  readonly body: Record<string, unknown>
  readonly zdr?: boolean | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly executeToolCall?: LivePlaygroundStreamParams["executeToolCall"]
}): Stream.Stream<LivePlaygroundStreamEvent> =>
  Stream.callback<LivePlaygroundStreamEvent>((queue) =>
    Effect.gen(function* () {
      const controller = new AbortController()
      yield* Effect.addFinalizer(() => Effect.sync(() => controller.abort()))

      const offer = (ev: LivePlaygroundStreamEvent) =>
        controller.signal.aborted ? Effect.void : Effect.asVoid(Queue.offer(queue, ev))

      yield* Effect.forkScoped(
        Effect.gen(function* () {
          const fetchFn = input.fetchImpl ?? globalThis.fetch
          const startedAtMs = yield* Clock.currentTimeMillis
          let firstTokenMs: number | undefined
          let decodeStartMs: number | undefined
          let emittedChars = 0
          let usageCompletionTokens = 0
          let headerEmitted = false
          let lastHeaderReceipt: {
            backendId?: string | undefined
            tee: boolean
            plane?: number | undefined
            planeLabel?: string | undefined
            servedTier?: string | undefined
          } = { tee: false }

          const workingMessages: Array<PlaygroundChatMessage> = Array.isArray(input.body["messages"])
            ? [...(input.body["messages"] as ReadonlyArray<PlaygroundChatMessage>)]
            : []
          const canRunToolLoop =
            typeof input.executeToolCall === "function" && Array.isArray(input.body["tools"])

          for (
            let round = 0;
            round < (canRunToolLoop ? MAX_PLAYGROUND_TOOL_ROUNDS : 1) && !controller.signal.aborted;
            round += 1
          ) {
            const roundBody: Record<string, unknown> =
              workingMessages.length > 0
                ? { ...input.body, messages: workingMessages }
                : input.body

            const response = yield* Effect.tryPromise({
              try: () =>
                fetchFn(input.endpoint, {
                  method: "POST",
                  credentials: "same-origin",
                  headers: {
                    "content-type": "application/json",
                    accept: "text/event-stream, application/json",
                    ...(input.zdr !== false
                      ? {
                          "x-oa-playground-zdr": "1",
                          "x-openagents-zdr": "1"
                        }
                      : {}),
                    ...(input.extraHeaders ?? {})
                  },
                  body: JSON.stringify(roundBody),
                  signal: controller.signal
                }),
              catch: (err) =>
                err instanceof Error ? err.message : "Network error during inference."
            })

            if (!response.ok) {
              const errText = yield* Effect.tryPromise({
                try: () => response.text(),
                catch: () => ""
              }).pipe(Effect.orElseSucceed(() => ""))
              yield* offer(
                mapHttpError(response.status, errText, {
                  isOpenCode: input.endpoint.includes("/api/playground/opencode/")
                })
              )
              return
            }

            const timing = parsePlaygroundTimingHeader(response.headers.get("x-oa-timing"))
            const rawPlaneHeader = response.headers.get("x-oa-plane")?.trim() ?? ""
            const parsedHeaderPlane =
              rawPlaneHeader.length > 0 ? Number.parseInt(rawPlaneHeader, 10) : Number.NaN
            const plane =
              timing.plane !== undefined
                ? timing.plane
                : Number.isInteger(parsedHeaderPlane) &&
                    parsedHeaderPlane >= 0 &&
                    parsedHeaderPlane <= 3
                  ? parsedHeaderPlane
                  : undefined
            const backendId =
              response.headers.get("x-oa-backend")?.trim() || timing.backendId || undefined
            const teeHeader = response.headers.get("x-openagents-tee")?.trim() || ""
            const servedTier =
              response.headers.get("x-openagents-served-tier")?.trim() || timing.tier || undefined
            const tee =
              teeHeader.length > 0 ||
              servedTier === "tee" ||
              servedTier === "tee-gpu" ||
              plane === 1
            const planeLabel = formatPlaygroundPlaneLabel({
              plane,
              tee,
              servedTier,
              mode: timing.mode
            })

            lastHeaderReceipt = {
              backendId,
              tee,
              ...(plane !== undefined ? { plane } : {}),
              ...(planeLabel !== undefined ? { planeLabel } : {}),
              ...(servedTier !== undefined ? { servedTier } : {})
            }
            if (!headerEmitted) {
              headerEmitted = true
              yield* offer({ _tag: "Headers", ...lastHeaderReceipt })
            }

            const contentType = (response.headers.get("content-type") ?? "").toLowerCase()
            if (contentType.includes("application/json") || response.body === null) {
              const rawText = yield* Effect.tryPromise({
                try: () => response.text(),
                catch: (err) =>
                  err instanceof Error ? err.message : "Failed to read inference response."
              })
              const parsed = parsePlaygroundSseLine(`data: ${rawText}`)
              const nowMs = yield* Clock.currentTimeMillis
              const elapsedMs = Math.max(1, nowMs - startedAtMs)
              const totalChars = (parsed?.content?.length ?? 0) + (parsed?.reasoning?.length ?? 0)
              const estTokens = parsed?.completionTokens ?? Math.max(1, Math.ceil(totalChars / 4))
              const tps = Math.max(1, Math.round(estTokens / Math.max(0.05, elapsedMs / 1000)))
              if (parsed && (parsed.content || parsed.reasoning || parsed.logprobs)) {
                yield* offer({
                  _tag: "Delta",
                  content: parsed.content,
                  reasoning: parsed.reasoning,
                  logprobs: parsed.logprobs,
                  ttftMs: firstTokenMs ?? elapsedMs,
                  tokensPerSec: tps,
                  resolvedModel: parsed.model
                })
              }
              yield* offer({
                _tag: "Done",
                ttftMs: firstTokenMs ?? elapsedMs,
                tokensPerSec: tps,
                completionTokens: parsed?.completionTokens,
                ...lastHeaderReceipt
              })
              return
            }

            const reader = response.body.getReader()
            const decoder = new TextDecoder()
            let buffer = ""
            let roundContent = ""
            let roundReasoning = ""
            let roundCompletionTokens = 0
            const thinkSplitter = createInlineThinkSplitter()
            const toolCallAccum = new Map<
              number,
              { id: string; name: string; argumentsJson: string }
            >()

            const handleLine = (line: string) =>
              Effect.gen(function* () {
                const frame = parsePlaygroundSseLine(line)
                if (!frame || frame.done) return
                if (frame.completionTokens !== undefined) {
                  roundCompletionTokens = frame.completionTokens
                }
                if (frame.toolCalls) {
                  for (const tc of frame.toolCalls) {
                    const prev = toolCallAccum.get(tc.index) ?? {
                      id: tc.id ?? `call_${round}_${tc.index}`,
                      name: "",
                      argumentsJson: ""
                    }
                    toolCallAccum.set(tc.index, {
                      id: tc.id ?? prev.id,
                      name: tc.name ? (prev.name ? prev.name : tc.name) : prev.name,
                      argumentsJson:
                        tc.argumentsDelta !== undefined
                          ? prev.argumentsJson + tc.argumentsDelta
                          : prev.argumentsJson
                    })
                  }
                }
                if (
                  frame.content === undefined &&
                  frame.reasoning === undefined &&
                  frame.logprobs === undefined
                ) {
                  return
                }
                let emittedContent: string | undefined = frame.content
                let emittedReasoning: string | undefined = frame.reasoning
                if (frame.content !== undefined && frame.content.length > 0) {
                  const split = thinkSplitter.push(frame.content)
                  emittedContent = split.content.length > 0 ? split.content : undefined
                  if (split.reasoning.length > 0) {
                    emittedReasoning = (emittedReasoning ?? "") + split.reasoning
                  }
                }
                if (
                  emittedContent === undefined &&
                  emittedReasoning === undefined &&
                  frame.logprobs === undefined
                ) {
                  return
                }
                if (emittedContent !== undefined) {
                  roundContent += emittedContent
                }
                if (emittedReasoning !== undefined) {
                  roundReasoning += emittedReasoning
                }
                const now = yield* Clock.currentTimeMillis
                if (firstTokenMs === undefined) {
                  firstTokenMs = Math.max(1, now - startedAtMs)
                  decodeStartMs = now
                }
                emittedChars += (emittedContent?.length ?? 0) + (emittedReasoning?.length ?? 0)
                const decodeSec = Math.max(0.05, (now - (decodeStartMs ?? startedAtMs)) / 1000)
                const approxTokens = Math.max(
                  usageCompletionTokens + roundCompletionTokens,
                  Math.ceil(emittedChars / 4)
                )
                yield* offer({
                  _tag: "Delta",
                  content: emittedContent,
                  reasoning: emittedReasoning,
                  logprobs: frame.logprobs,
                  ttftMs: firstTokenMs,
                  tokensPerSec: Math.max(1, Math.round(approxTokens / decodeSec)),
                  resolvedModel: frame.model
                })
              })

            while (!controller.signal.aborted) {
              const chunk = yield* Effect.tryPromise({
                try: () => reader.read(),
                catch: (err) =>
                  err instanceof Error ? err.message : "Network error while streaming response."
              })
              if (chunk.done) break
              buffer += decoder.decode(chunk.value, { stream: true })
              let nl = buffer.indexOf("\n")
              while (nl !== -1) {
                const line = buffer.slice(0, nl)
                buffer = buffer.slice(nl + 1)
                yield* handleLine(line)
                nl = buffer.indexOf("\n")
              }
            }

            buffer += decoder.decode()
            if (buffer.trim().length > 0) {
              for (const line of buffer.split("\n")) {
                yield* handleLine(line)
              }
            }
            const flushedThink = thinkSplitter.flush()
            if (flushedThink.content.length > 0 || flushedThink.reasoning.length > 0) {
              if (flushedThink.content.length > 0) roundContent += flushedThink.content
              if (flushedThink.reasoning.length > 0) roundReasoning += flushedThink.reasoning
              yield* offer({
                _tag: "Delta",
                content: flushedThink.content.length > 0 ? flushedThink.content : undefined,
                reasoning: flushedThink.reasoning.length > 0 ? flushedThink.reasoning : undefined
              })
            }
            usageCompletionTokens += roundCompletionTokens

            const completedCalls = [...toolCallAccum.entries()]
              .sort((a, b) => a[0] - b[0])
              .map(([, v]) => v)
              .filter((v) => v.name.trim().length > 0)

            if (canRunToolLoop && completedCalls.length > 0 && input.executeToolCall) {
              const assistantToolCalls: Array<PlaygroundToolCall> = completedCalls.map((c) => ({
                id: c.id,
                type: "function",
                function: {
                  name: c.name,
                  arguments: c.argumentsJson.trim().length > 0 ? c.argumentsJson : "{}"
                }
              }))
              workingMessages.push({
                role: "assistant",
                content: roundContent,
                ...(roundReasoning.length > 0 ? { reasoning_content: roundReasoning } : {}),
                tool_calls: assistantToolCalls
              })

              for (const call of completedCalls) {
                if (controller.signal.aborted) break
                const normalizedArgs =
                  call.argumentsJson.trim().length > 0 ? call.argumentsJson : "{}"
                yield* offer({
                  _tag: "ToolCallStarted",
                  callId: call.id,
                  name: call.name,
                  argumentsJson: normalizedArgs
                })
                const execRes = yield* Effect.tryPromise({
                  try: () =>
                    input.executeToolCall!(
                      {
                        id: call.id,
                        name: call.name,
                        argumentsJson: normalizedArgs
                      },
                      controller.signal
                    ),
                  catch: (err) => ({
                    output: `Error: ${err instanceof Error ? err.message : String(err)}`,
                    isError: true
                  })
                }).pipe(
                  Effect.catch((fallback) =>
                    Effect.succeed<PlaygroundExecutedToolResult>(fallback)
                  )
                )
                yield* offer({
                  _tag: "ToolCallCompleted",
                  callId: call.id,
                  name: call.name,
                  argumentsJson: normalizedArgs,
                  output: execRes.output,
                  isError: execRes.isError === true
                })
                workingMessages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  name: call.name,
                  content: execRes.output
                })
              }
              continue
            }

            break
          }

          const finalNow = yield* Clock.currentTimeMillis
          const totalDecodeSec = Math.max(
            0.05,
            (finalNow - (decodeStartMs ?? startedAtMs)) / 1000
          )
          const finalTokens = Math.max(usageCompletionTokens, Math.ceil(emittedChars / 4))
          yield* offer({
            _tag: "Done",
            ttftMs: firstTokenMs,
            tokensPerSec:
              finalTokens > 0 ? Math.max(1, Math.round(finalTokens / totalDecodeSec)) : undefined,
            completionTokens: usageCompletionTokens > 0 ? usageCompletionTokens : undefined,
            ...lastHeaderReceipt
          })
        }).pipe(
          Effect.catch((message: string) => offer({ _tag: "Failed", message })),
          Effect.ensuring(Effect.asVoid(Queue.end(queue)))
        )
      )
    })
  )

/**
 * Stream live chat completions from `POST /api/v1/chat/completions` (SSE + JSON fallback),
 * yielding `reasoning_content` and `content` token deltas plus TTFT / tok/s / plane telemetry.
 */
export const streamLivePlaygroundCompletion = (
  params: LivePlaygroundStreamParams
): Stream.Stream<LivePlaygroundStreamEvent> => {
  const isOpenCodeModel = params.model.startsWith("opencode/")
  if (isOpenCodeModel) {
    const wireModel = params.model.slice("opencode/".length).trim()
    const opencodeKey = params.opencodeApiKey?.trim() ?? ""
    const body: Record<string, unknown> = {
      model: wireModel,
      messages: params.messages,
      stream: true,
      stream_options: { include_usage: true }
    }
    if (params.reasoningEffort !== undefined) {
      body["reasoning_effort"] = params.reasoningEffort
    }
    if (params.maxTokens !== undefined && params.maxTokens !== null && params.maxTokens > 0) {
      body["max_tokens"] = params.maxTokens
    }
    const extraHeaders: Record<string, string> = {
      "x-opencode-api-key": opencodeKey,
      ...(params.sessionId ? { "x-opencode-session": params.sessionId } : {})
    }
    return runPlaygroundSseRequest({
      endpoint: params.endpoint ?? "/api/playground/opencode/chat/completions",
      body,
      zdr: false,
      extraHeaders,
      fetchImpl: params.fetchImpl,
      executeToolCall: params.executeToolCall
    })
  }

  const effectiveModel = resolvePlaygroundModelSelector(params.model, params.plane)
  const isVertexModel =
    params.model.startsWith("google/") ||
    params.model === "openagents" ||
    params.model === "openagents/cloud"
  const body: Record<string, unknown> = {
    model: effectiveModel,
    messages: params.messages,
    stream: true,
    store: false,
    zdr: params.zdr ?? true,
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
  if (params.tools !== undefined && params.tools.length > 0) {
    body["tools"] = params.tools
  }
  const cleanTeamId =
    typeof params.teamId === "string" && params.teamId.trim().length > 0
      ? params.teamId.trim()
      : undefined
  const baseHeaders = planeHeaders(params.plane)
  const extraHeaders =
    cleanTeamId !== undefined
      ? { ...(baseHeaders ?? {}), "X-OpenAgents-Team-Id": cleanTeamId }
      : baseHeaders
  return runPlaygroundSseRequest({
    endpoint: params.endpoint ?? "/api/v1/chat/completions",
    body,
    zdr: params.zdr,
    extraHeaders,
    fetchImpl: params.fetchImpl,
    executeToolCall: params.executeToolCall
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
  const effectiveModel = resolvePlaygroundModelSelector(params.model, params.plane)
  const body: Record<string, unknown> = {
    model: effectiveModel,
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
    extraHeaders: planeHeaders(params.plane),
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
  const isBaseTextOnly = isCompletions || record.modelFamily === "inkling2_mini_base"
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
    inputs: isBaseTextOnly ? "Text" : "Text · Image",
    speed: "Live LoRA",
    supportsReasoning: !isCompletions
  }
}

export const isAudioOnlyPlaygroundCheckpoint = (model: Pick<PlaygroundModelSpec, "id" | "inputs">): boolean => {
  const lowerId = model.id.trim().toLowerCase()
  const lowerInputs = model.inputs.trim().toLowerCase()
  return (
    lowerInputs === "audio" ||
    lowerId === "parakeet-tdt-0.6b-v3" ||
    lowerId.startsWith("cohere-transcribe-")
  )
}

export const mergePlaygroundCheckpoints = (
  defaults: ReadonlyArray<PlaygroundModelSpec>,
  liveCheckpoints: ReadonlyArray<PlaygroundModelSpec>
): ReadonlyArray<PlaygroundModelSpec> => {
  const baseModels = defaults.filter(
    (m) => m.source === "base" && !isAudioOnlyPlaygroundCheckpoint(m)
  )
  const defaultCheckpoints = defaults.filter(
    (m) => m.source === "checkpoint" && !isAudioOnlyPlaygroundCheckpoint(m)
  )
  const seen = new Set<string>()
  const mergedCheckpoints: Array<PlaygroundModelSpec> = []
  for (const ckpt of liveCheckpoints) {
    if (seen.has(ckpt.id) || isAudioOnlyPlaygroundCheckpoint(ckpt)) continue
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
  Effect.tryPromise({
    try: async () => {
      const fetchFn = options?.fetchImpl ?? globalThis.fetch
      if (typeof fetchFn !== "function") return []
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
    },
    catch: () => []
  }).pipe(Effect.orElseSucceed(() => []))
