// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14360)
import { Clock, Duration, Effect, Option } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { extractQwen4ToolParamTypes } from "../../providers/qwen4XmlToolCalls.ts"
import { makeDeferredPromise } from "../../sovereign/asyncRuntime.ts"
import {
  ModelQualificationError,
  QUALIFICATION_SEED,
  QUALIFICATION_TEMPERATURE
} from "./hygieneAndNeedles.ts"

export const QUALIFY_TOOL_SPEC = [
  {
    type: "function",
    function: {
      name: "lookup_repo_status",
      description: "Look up repository build status and issue count.",
      parameters: {
        type: "object",
        properties: {
          repo: { type: "string" },
          limit: { type: "integer" }
        },
        required: ["repo", "limit"]
      }
    }
  }
] as const

export const QUALIFY_TOOL_PARAM_TYPES = extractQwen4ToolParamTypes(QUALIFY_TOOL_SPEC)

export function normalizeApiV1Url(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "")
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`
}

export interface ChatCompletionTurnResult {
  readonly content: string
  readonly reasoningContent: string
  readonly finishReason: string | null
  readonly nativeToolCalls: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly argumentsJson: string
  }>
  readonly promptTokens: number
  readonly completionTokens: number
  readonly wallMs: number
  readonly ttftMs: number
  readonly prefillTps: number | null
  readonly decodeTps: number | null
}

export async function withDeadlineAbortPromise<A>(
  remainingMs: number,
  timeoutMessage: string,
  run: (signal: AbortSignal) => Promise<A>
): Promise<A> {
  if (remainingMs <= 0) {
    throw new ModelQualificationError(timeoutMessage)
  }
  const timeoutSignal = AbortSignal.timeout(Math.max(1, remainingMs))
  const { promise: timeoutPromise, reject } = makeDeferredPromise<never>()
  const onAbort = (): void => {
    reject(new ModelQualificationError(timeoutMessage))
  }
  timeoutSignal.addEventListener("abort", onAbort, { once: true })
  try {
    return await Promise.race([run(timeoutSignal), timeoutPromise])
  } catch (err) {
    throw err instanceof ModelQualificationError
      ? err
      : new ModelQualificationError(err instanceof Error ? err.message : String(err), err)
  } finally {
    timeoutSignal.removeEventListener("abort", onAbort)
  }
}

export const withDeadlineAbortEffect = <A>(
  remainingMs: number,
  timeoutMessage: string,
  run: (signal: AbortSignal) => Promise<A>
): Effect.Effect<A, ModelQualificationError> =>
  Effect.gen(function* () {
    if (remainingMs <= 0) {
      return yield* new ModelQualificationError(timeoutMessage)
    }
    const controller = new AbortController()
    const timed = yield* Effect.tryPromise({
      try: () => run(controller.signal),
      catch: (err) =>
        err instanceof ModelQualificationError
          ? err
          : new ModelQualificationError(err instanceof Error ? err.message : String(err), err)
    }).pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          controller.abort(new Error(timeoutMessage))
        })
      ),
      Effect.timeoutOption(Duration.millis(Math.max(1, remainingMs)))
    )
    if (Option.isNone(timed)) {
      return yield* new ModelQualificationError(timeoutMessage)
    }
    return timed.value
  })

async function executeJsonChatCompletion(
  params: {
    readonly v1Url: string
    readonly fetchFn: typeof fetch
    readonly body: Record<string, unknown>
  },
  t0: number,
  signal: AbortSignal
): Promise<ChatCompletionTurnResult> {
  const res = await params.fetchFn(`${params.v1Url}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...params.body,
      temperature: QUALIFICATION_TEMPERATURE,
      seed: QUALIFICATION_SEED,
      stream: false
    }),
    signal
  })
  const wallMs = Math.max(0.1, Date.now() - t0)
  if (!res.ok) {
    const errBody = await res.text().catch((err) => {
      recordNonFatalError("modelQualification.chatCompletionErrorBody", err)
      return ""
    })
    throw new Error(`HTTP ${res.status}: ${errBody.slice(0, 200)}`)
  }
  const payload = (await res.json()) as Record<string, unknown>
  const choices = Array.isArray(payload["choices"]) ? payload["choices"] : []
  const first =
    choices.length > 0 && typeof choices[0] === "object" && choices[0] !== null
      ? (choices[0] as Record<string, unknown>)
      : {}
  const msg =
    typeof first["message"] === "object" && first["message"] !== null
      ? (first["message"] as Record<string, unknown>)
      : {}
  const content = typeof msg["content"] === "string" ? msg["content"] : ""
  const reasoningContent =
    typeof msg["reasoning_content"] === "string" ? msg["reasoning_content"] : ""
  const finishReason = typeof first["finish_reason"] === "string" ? first["finish_reason"] : null

  const rawToolCalls = Array.isArray(msg["tool_calls"]) ? msg["tool_calls"] : []
  const nativeToolCalls: Array<{ id: string; name: string; argumentsJson: string }> = []
  for (let i = 0; i < rawToolCalls.length; i += 1) {
    const tc = rawToolCalls[i]
    if (typeof tc !== "object" || tc === null) continue
    const tcRec = tc as Record<string, unknown>
    const fn =
      typeof tcRec["function"] === "object" && tcRec["function"] !== null
        ? (tcRec["function"] as Record<string, unknown>)
        : {}
    const name = typeof fn["name"] === "string" ? fn["name"] : ""
    if (!name) continue
    const rawArgs = fn["arguments"]
    const argumentsJson = typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs ?? {})
    nativeToolCalls.push({
      id: typeof tcRec["id"] === "string" ? tcRec["id"] : `call_${i + 1}`,
      name,
      argumentsJson
    })
  }

  const usage =
    typeof payload["usage"] === "object" && payload["usage"] !== null
      ? (payload["usage"] as Record<string, unknown>)
      : {}
  const promptTokens =
    typeof usage["prompt_tokens"] === "number" && Number.isFinite(usage["prompt_tokens"])
      ? usage["prompt_tokens"]
      : 0
  const completionTokens =
    typeof usage["completion_tokens"] === "number" && Number.isFinite(usage["completion_tokens"])
      ? usage["completion_tokens"]
      : 0

  const metricsObj =
    typeof payload["psionic_metrics"] === "object" && payload["psionic_metrics"] !== null
      ? (payload["psionic_metrics"] as Record<string, unknown>)
      : {}
  const reportedTtft =
    typeof metricsObj["ttft_ms"] === "number" && Number.isFinite(metricsObj["ttft_ms"])
      ? metricsObj["ttft_ms"]
      : null
  const prefillTps =
    typeof metricsObj["prefill_tps"] === "number" && Number.isFinite(metricsObj["prefill_tps"])
      ? metricsObj["prefill_tps"]
      : null
  const decodeTps =
    typeof metricsObj["decode_tps"] === "number" && Number.isFinite(metricsObj["decode_tps"])
      ? metricsObj["decode_tps"]
      : null

  return {
    content,
    reasoningContent,
    finishReason,
    nativeToolCalls,
    promptTokens,
    completionTokens,
    wallMs,
    ttftMs: reportedTtft ?? wallMs,
    prefillTps,
    decodeTps
  }
}

export function postJsonChatCompletionPromise(params: {
  readonly v1Url: string
  readonly fetchFn: typeof fetch
  readonly body: Record<string, unknown>
  readonly deadlineMs: number
}): Promise<ChatCompletionTurnResult> {
  const t0 = Date.now()
  const remaining = Math.floor(params.deadlineMs - t0)
  return withDeadlineAbortPromise(
    remaining,
    "Qualification deadline exceeded (90s budget).",
    (signal) => executeJsonChatCompletion(params, t0, signal)
  )
}

export function postJsonChatCompletionEffect(params: {
  readonly v1Url: string
  readonly fetchFn: typeof fetch
  readonly body: Record<string, unknown>
  readonly deadlineMs: number
}): Effect.Effect<ChatCompletionTurnResult, ModelQualificationError> {
  return Effect.gen(function* () {
    const t0 = yield* Clock.currentTimeMillis
    const remaining = Math.floor(params.deadlineMs - t0)
    return yield* withDeadlineAbortEffect(
      remaining,
      "Qualification deadline exceeded (90s budget).",
      (signal) => executeJsonChatCompletion(params, t0, signal)
    )
  })
}

async function executeStreamingBenchmarkProbe(
  params: {
    readonly v1Url: string
    readonly fetchFn: typeof fetch
    readonly modelId: string
  },
  t0: number,
  signal: AbortSignal
): Promise<{
  readonly warmTtftMs: number
  readonly prefillTokPerSec: number
  readonly decodeTokPerSec: number
}> {
  const res = await params.fetchFn(`${params.v1Url}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: params.modelId,
      messages: [
        {
          role: "system",
          content: "You are a deterministic coding engine benchmark responder."
        },
        {
          role: "user",
          content: "Count integers from 1 to 16 separated by single spaces."
        }
      ],
      max_tokens: 64,
      temperature: QUALIFICATION_TEMPERATURE,
      seed: QUALIFICATION_SEED,
      chat_template_kwargs: { enable_thinking: false },
      stream: true
    }),
    signal
  })
  if (!res.ok) {
    const errBody = await res.text().catch((err) => {
      recordNonFatalError("modelQualification.benchmarkErrorBody", err)
      return ""
    })
    throw new Error(`HTTP ${res.status}: ${errBody.slice(0, 200)}`)
  }

  const contentType = (res.headers.get("content-type") ?? "").toLowerCase()
  if (!contentType.includes("text/event-stream") || !res.body) {
    const payload = (await res.json()) as Record<string, unknown>
    const wallMs = Math.max(1, Date.now() - t0)
    const metricsObj =
      typeof payload["psionic_metrics"] === "object" && payload["psionic_metrics"] !== null
        ? (payload["psionic_metrics"] as Record<string, unknown>)
        : {}
    const usage =
      typeof payload["usage"] === "object" && payload["usage"] !== null
        ? (payload["usage"] as Record<string, unknown>)
        : {}
    const promptTok =
      typeof usage["prompt_tokens"] === "number" && usage["prompt_tokens"] > 0
        ? usage["prompt_tokens"]
        : 24
    const compTok =
      typeof usage["completion_tokens"] === "number" && usage["completion_tokens"] > 0
        ? usage["completion_tokens"]
        : 16
    const ttftMs =
      typeof metricsObj["ttft_ms"] === "number" && metricsObj["ttft_ms"] > 0
        ? metricsObj["ttft_ms"]
        : Math.max(0.5, wallMs * 0.25)
    const prefillTps =
      typeof metricsObj["prefill_tps"] === "number" && metricsObj["prefill_tps"] > 0
        ? metricsObj["prefill_tps"]
        : promptTok / Math.max(0.001, ttftMs / 1000)
    const decodeTps =
      typeof metricsObj["decode_tps"] === "number" && metricsObj["decode_tps"] > 0
        ? metricsObj["decode_tps"]
        : compTok / Math.max(0.001, (wallMs - ttftMs) / 1000)
    return {
      warmTtftMs: Number(ttftMs.toFixed(2)),
      prefillTokPerSec: Number(prefillTps.toFixed(2)),
      decodeTokPerSec: Number(decodeTps.toFixed(2))
    }
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder("utf-8")
  let buf = ""
  let firstTokenMs: number | null = null
  let deltaChunks = 0
  let promptTok = 0
  let compTok = 0
  let reportedTtft: number | null = null
  let reportedPrefillTps: number | null = null
  let reportedDecodeTps: number | null = null

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      buf += decoder.decode(value, { stream: true })
      let nlIdx = buf.indexOf("\n")
      while (nlIdx !== -1) {
        const line = buf.slice(0, nlIdx).trim()
        buf = buf.slice(nlIdx + 1)
        nlIdx = buf.indexOf("\n")
        if (!line.startsWith("data:")) continue
        const dataStr = line.slice(5).trim()
        if (!dataStr || dataStr === "[DONE]") continue
        let evt: Record<string, unknown>
        try {
          evt = JSON.parse(dataStr) as Record<string, unknown>
        } catch (err) {
          recordNonFatalError("modelQualification.parseSseEvent", err)
          continue
        }
        const choices = Array.isArray(evt["choices"]) ? evt["choices"] : []
        if (choices.length > 0 && typeof choices[0] === "object" && choices[0] !== null) {
          const delta = (choices[0] as Record<string, unknown>)["delta"]
          if (typeof delta === "object" && delta !== null) {
            const dRec = delta as Record<string, unknown>
            const hasText =
              (typeof dRec["content"] === "string" && dRec["content"].length > 0) ||
              (typeof dRec["reasoning_content"] === "string" &&
                dRec["reasoning_content"].length > 0)
            if (hasText) {
              if (firstTokenMs === null) {
                firstTokenMs = Math.max(0.1, Date.now() - t0)
              }
              deltaChunks += 1
            }
          }
        }
        if (typeof evt["usage"] === "object" && evt["usage"] !== null) {
          const u = evt["usage"] as Record<string, unknown>
          if (typeof u["prompt_tokens"] === "number") promptTok = u["prompt_tokens"]
          if (typeof u["completion_tokens"] === "number") compTok = u["completion_tokens"]
        }
        if (typeof evt["psionic_metrics"] === "object" && evt["psionic_metrics"] !== null) {
          const m = evt["psionic_metrics"] as Record<string, unknown>
          if (typeof m["ttft_ms"] === "number" && m["ttft_ms"] > 0) {
            reportedTtft = m["ttft_ms"]
          }
          if (typeof m["prefill_tps"] === "number" && m["prefill_tps"] > 0) {
            reportedPrefillTps = m["prefill_tps"]
          }
          if (typeof m["decode_tps"] === "number" && m["decode_tps"] > 0) {
            reportedDecodeTps = m["decode_tps"]
          }
        }
      }
    }
  } finally {
    reader.releaseLock()
  }

  const totalWallMs = Math.max(1, Date.now() - t0)
  const warmTtftMs = reportedTtft ?? firstTokenMs ?? Math.max(0.5, totalWallMs * 0.3)
  const effectivePromptTokens = promptTok > 0 ? promptTok : 24
  const effectiveCompTokens = compTok > 0 ? compTok : Math.max(1, deltaChunks)
  const decodeWindowSec = Math.max(0.001, (totalWallMs - (firstTokenMs ?? warmTtftMs)) / 1000)
  const prefillTokPerSec =
    reportedPrefillTps ?? effectivePromptTokens / Math.max(0.001, warmTtftMs / 1000)
  const decodeTokPerSec = reportedDecodeTps ?? effectiveCompTokens / decodeWindowSec

  return {
    warmTtftMs: Number(warmTtftMs.toFixed(2)),
    prefillTokPerSec: Number(prefillTokPerSec.toFixed(2)),
    decodeTokPerSec: Number(decodeTokPerSec.toFixed(2))
  }
}

export function postStreamingBenchmarkProbePromise(params: {
  readonly v1Url: string
  readonly fetchFn: typeof fetch
  readonly modelId: string
  readonly deadlineMs: number
}): Promise<{
  readonly warmTtftMs: number
  readonly prefillTokPerSec: number
  readonly decodeTokPerSec: number
}> {
  const t0 = Date.now()
  const remaining = Math.floor(params.deadlineMs - t0)
  return withDeadlineAbortPromise(
    remaining,
    "Qualification deadline exceeded before P6 benchmark.",
    (signal) => executeStreamingBenchmarkProbe(params, t0, signal)
  )
}

export function postStreamingBenchmarkProbeEffect(params: {
  readonly v1Url: string
  readonly fetchFn: typeof fetch
  readonly modelId: string
  readonly deadlineMs: number
}): Effect.Effect<
  {
    readonly warmTtftMs: number
    readonly prefillTokPerSec: number
    readonly decodeTokPerSec: number
  },
  ModelQualificationError
> {
  return Effect.gen(function* () {
    const t0 = yield* Clock.currentTimeMillis
    const remaining = Math.floor(params.deadlineMs - t0)
    return yield* withDeadlineAbortEffect(
      remaining,
      "Qualification deadline exceeded before P6 benchmark.",
      (signal) => executeStreamingBenchmarkProbe(params, t0, signal)
    )
  })
}
