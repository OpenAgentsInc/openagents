import { Effect } from "effect"
import type { CanonicalCloudUsage } from "@openagentsinc/shared/provider-adapter-core.ts"
import { classifyProviderUsageLimit, encodeUsageLimitCloudEvent } from "@openagentsinc/shared/provider-adapter-core.ts"
import { sanitizeProviderShortText } from "@openagentsinc/shared/provider-security.ts"
import {
  asJsonRecord,
  consumeSseResponse,
  extractPullRequestLinksFromUnknown,
  makePullRequestArtifactEvent,
  mergeSafeOutboundHeaders,
  RemoteRuntimeError,
  sanitizeCloudEventInputForStorage,
  validateRemoteRuntimeUrl,
  type ExtractedPullRequestLink,
  type RemoteEventSink,
  type ResolvedRemoteCredentials
} from "./common.ts"

/**
 * Hermes / OpenAI-Compatible HTTP SSE Remote Agent Adapter (#46 / ACP-5).
 *
 * Connects directly from the control plane to any remote agent exposing
 * `/v1/chat/completions` with `stream: true` SSE (Hermes multi-profile remote
 * daemons, LangGraph, CrewAI, custom autonomous loops):
 * - Enforces strict `validateProviderBaseUrl` SSRF guard
 * - Supports custom headers (`X-Hermes-Profile`, `X-Session-Id`, extra headers)
 * - Preserves session continuity via `X-Session-Id`, `conversation_id`, and `user`
 * - Parses incremental SSE chunks + `data: [DONE]`, extracting reasoning/thought
 *   deltas (`reasoning_content` / `reasoning`), content deltas, streamed
 *   `tool_calls` deltas, token usage, and `AbortController` cancellation
 */

export interface OpenAiCompatMessage {
  readonly role: "system" | "user" | "assistant" | "tool"
  readonly content: string
  readonly name?: string | undefined
  readonly tool_call_id?: string | undefined
}

export interface OpenAiCompatToolCallSummary {
  readonly id: string
  readonly name: string
  readonly arguments: string
}

export interface OpenAiCompatTurnInput {
  readonly baseUrl: string
  readonly model?: string | undefined
  readonly profile?: string | undefined
  readonly sessionId?: string | undefined
  readonly messages: ReadonlyArray<OpenAiCompatMessage>
  readonly credentials?: ResolvedRemoteCredentials | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly signal?: AbortSignal | undefined
  readonly allowLoopbackForTest?: boolean | undefined
  readonly threadTitle?: string | undefined
  readonly sink: RemoteEventSink
}

export interface OpenAiCompatTurnResult {
  readonly status: "completed" | "failed" | "cancelled"
  readonly model: string
  readonly text: string
  readonly reasoning: string
  readonly toolCalls: ReadonlyArray<OpenAiCompatToolCallSummary>
  readonly pullRequests: ReadonlyArray<ExtractedPullRequestLink>
  readonly usage: CanonicalCloudUsage | null
  readonly stopReason: string
  readonly eventsEmitted: number
}

const DEFAULT_SSE_TIMEOUT_MS = 120_000

export const buildOpenAiCompatCompletionsUrl = (validatedBaseUrl: string): string => {
  const trimmed = validatedBaseUrl.replace(/\/+$/, "")
  if (trimmed.endsWith("/chat/completions")) {
    return trimmed
  }
  if (trimmed.endsWith("/v1")) {
    return `${trimmed}/chat/completions`
  }
  return `${trimmed}/v1/chat/completions`
}

interface PendingStreamEvent {
  readonly kind:
    | "thinking"
    | "text"
    | "tool_call"
    | "tool_progress"
    | "usage"
    | "finish"
  readonly text?: string | undefined
  readonly toolId?: string | undefined
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly usage?: CanonicalCloudUsage | undefined
  readonly stopReason?: string | undefined
}

export const streamOpenAiCompatAgentTurn = (
  input: OpenAiCompatTurnInput
): Effect.Effect<OpenAiCompatTurnResult, RemoteRuntimeError> =>
  Effect.gen(function*() {
    const validatedBase = yield* validateRemoteRuntimeUrl(input.baseUrl, {
      protocolKind: "http",
      allowLoopbackForTest: input.allowLoopbackForTest
    })
    if (input.messages.length === 0) {
      return yield* Effect.fail(
        new RemoteRuntimeError("OpenAI-compatible turn requires at least one message.", 400, "invalid_input")
      )
    }

    const endpointUrl = buildOpenAiCompatCompletionsUrl(validatedBase)
    const fetchImpl = input.fetchImpl ?? fetch
    const timeoutMs = input.timeoutMs ?? DEFAULT_SSE_TIMEOUT_MS
    const effectiveModel = input.model?.trim() || "default"
    const cleanProfile = input.profile?.trim() || undefined
    const cleanSessionId = input.sessionId?.trim() || undefined
    const sourceDevice = cleanProfile ? `hermes:${cleanProfile}` : "openai-compat"

    const headers = mergeSafeOutboundHeaders({
      base: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        ...(cleanSessionId !== undefined ? { "X-Session-Id": cleanSessionId } : {}),
        ...(cleanProfile !== undefined ? { "X-Hermes-Profile": cleanProfile } : {})
      },
      extraHeaders: input.extraHeaders,
      secretHeaders: input.credentials?.headers,
      bearerToken: input.credentials?.bearerToken,
      apiKey: input.credentials?.apiKey
    })

    const requestBody: Record<string, unknown> = {
      model: effectiveModel,
      messages: input.messages.map((m) => ({
        role: m.role,
        content: m.content,
        ...(m.name ? { name: m.name } : {}),
        ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {})
      })),
      stream: true,
      stream_options: { include_usage: true },
      ...(cleanSessionId !== undefined
        ? { user: cleanSessionId, conversation_id: cleanSessionId }
        : {}),
      ...(cleanProfile !== undefined || cleanSessionId !== undefined
        ? {
            metadata: {
              ...(cleanProfile !== undefined ? { profile: cleanProfile } : {}),
              ...(cleanSessionId !== undefined ? { session_id: cleanSessionId } : {})
            }
          }
        : {})
    }

    const startedAtMs = Date.now()
    let firstTokenAtMs: number | null = null
    let accumulatedText = ""
    let accumulatedReasoning = ""
    let finishReason = "stop"
    let usageSummary: CanonicalCloudUsage | null = null
    let resolvedModel = effectiveModel
    let cancelled = false

    const toolCallMap = new Map<
      number,
      { id: string; name: string; args: string; startedEmitted: boolean }
    >()
    const bufferedEvents: Array<PendingStreamEvent> = []

    const processChunkObject = (chunk: Record<string, unknown>) => {
      if (typeof chunk["model"] === "string" && chunk["model"].trim().length > 0) {
        resolvedModel = chunk["model"].trim()
      }

      const rawUsage = asJsonRecord(chunk["usage"])
      if (rawUsage) {
        const promptDetails = asJsonRecord(rawUsage["prompt_tokens_details"])
        const completionDetails = asJsonRecord(rawUsage["completion_tokens_details"])
        const now = Date.now()
        const ttftMs = firstTokenAtMs !== null ? Math.max(0, firstTokenAtMs - startedAtMs) : undefined
        const decodeMs = firstTokenAtMs !== null ? Math.max(0, now - firstTokenAtMs) : undefined
        usageSummary = {
          input: Number(rawUsage["prompt_tokens"] ?? rawUsage["input_tokens"] ?? 0) || 0,
          output: Number(rawUsage["completion_tokens"] ?? rawUsage["output_tokens"] ?? 0) || 0,
          cacheRead: Number(promptDetails?.["cached_tokens"] ?? rawUsage["cache_read_tokens"] ?? 0) || 0,
          cacheWrite: Number(rawUsage["cache_creation_input_tokens"] ?? 0) || 0,
          reasoning:
            Number(completionDetails?.["reasoning_tokens"] ?? rawUsage["reasoning_tokens"] ?? 0) || 0,
          ...(ttftMs !== undefined ? { ttftMs } : {}),
          ...(decodeMs !== undefined ? { decodeMs } : {})
        }
        bufferedEvents.push({ kind: "usage", usage: usageSummary })
      }

      const choices = Array.isArray(chunk["choices"]) ? chunk["choices"] : []
      for (const choiceRaw of choices) {
        const choice = asJsonRecord(choiceRaw)
        if (!choice) continue
        const delta = asJsonRecord(choice["delta"]) ?? asJsonRecord(choice["message"])
        if (delta) {
          const reasoningDelta =
            typeof delta["reasoning_content"] === "string"
              ? delta["reasoning_content"]
              : typeof delta["reasoning"] === "string"
                ? delta["reasoning"]
                : ""
          if (reasoningDelta.length > 0) {
            if (firstTokenAtMs === null) firstTokenAtMs = Date.now()
            accumulatedReasoning += reasoningDelta
            bufferedEvents.push({ kind: "thinking", text: reasoningDelta })
          }

          const contentDelta = typeof delta["content"] === "string" ? delta["content"] : ""
          if (contentDelta.length > 0) {
            if (firstTokenAtMs === null) firstTokenAtMs = Date.now()
            accumulatedText += contentDelta
            bufferedEvents.push({ kind: "text", text: contentDelta })
          }

          const rawToolCalls = Array.isArray(delta["tool_calls"]) ? delta["tool_calls"] : []
          for (let i = 0; i < rawToolCalls.length; i += 1) {
            const tc = asJsonRecord(rawToolCalls[i])
            if (!tc) continue
            const idx = typeof tc["index"] === "number" ? tc["index"] : i
            const existing = toolCallMap.get(idx) ?? {
              id: typeof tc["id"] === "string" && tc["id"].length > 0 ? tc["id"] : `call_${idx}`,
              name: "",
              args: "",
              startedEmitted: false
            }
            if (typeof tc["id"] === "string" && tc["id"].length > 0) {
              existing.id = tc["id"]
            }
            const fn = asJsonRecord(tc["function"])
            if (typeof fn?.["name"] === "string" && fn["name"].length > 0) {
              existing.name += fn["name"]
            }
            if (typeof fn?.["arguments"] === "string" && fn["arguments"].length > 0) {
              existing.args += fn["arguments"]
            }
            toolCallMap.set(idx, existing)
            if (existing.name.length > 0 && !existing.startedEmitted) {
              existing.startedEmitted = true
              bufferedEvents.push({
                kind: "tool_call",
                toolId: existing.id,
                toolName: existing.name,
                toolArgs: existing.args
              })
            } else if (existing.name.length > 0 && typeof fn?.["arguments"] === "string" && fn["arguments"].length > 0) {
              bufferedEvents.push({
                kind: "tool_progress",
                toolId: existing.id,
                toolName: existing.name,
                toolArgs: existing.args
              })
            }
          }
        }

        if (typeof choice["finish_reason"] === "string" && choice["finish_reason"].length > 0) {
          finishReason = choice["finish_reason"]
          bufferedEvents.push({ kind: "finish", stopReason: finishReason })
        }
      }
    }

    const controller = new AbortController()
    const onExternalAbort = () => {
      cancelled = true
      controller.abort()
    }
    if (input.signal) {
      if (input.signal.aborted) {
        cancelled = true
        controller.abort()
      } else {
        input.signal.addEventListener("abort", onExternalAbort, { once: true })
      }
    }

    const timer = setTimeout(() => {
      controller.abort()
    }, timeoutMs)

    let httpUsageLimitEvent: ReturnType<typeof encodeUsageLimitCloudEvent> | null = null
    let upstreamFailure: RemoteRuntimeError | null = null

    try {
      const response = yield* Effect.tryPromise({
        try: () =>
          fetchImpl(endpointUrl, {
            method: "POST",
            headers,
            body: JSON.stringify(requestBody),
            redirect: "error",
            signal: controller.signal
          }),
        catch: (err) => {
          if (cancelled || input.signal?.aborted) {
            cancelled = true
            return new RemoteRuntimeError("OpenAI-compatible stream cancelled.", 499, "cancelled")
          }
          const isAbort = err instanceof Error && err.name === "AbortError"
          return new RemoteRuntimeError(
            isAbort
              ? `OpenAI-compatible SSE stream timed out after ${timeoutMs}ms.`
              : `OpenAI-compatible request failed: ${err instanceof Error ? err.message : String(err)}`,
            isAbort ? 504 : 502,
            isAbort ? "timeout" : "connection_failed"
          )
        }
      }).pipe(
        Effect.catch((err) => {
          if (err.code === "cancelled") {
            cancelled = true
            return Effect.succeed(null)
          }
          return Effect.fail(err)
        })
      )

      if (response !== null) {
        if (!response.ok) {
          const errBody = yield* Effect.promise(() => response.text().catch(() => ""))
          const usageLimit = classifyProviderUsageLimit({
            provider: "openai",
            status: response.status,
            headers: response.headers,
            body: errBody
          })
          if (usageLimit) {
            httpUsageLimitEvent = encodeUsageLimitCloudEvent(usageLimit)
          } else {
            upstreamFailure = new RemoteRuntimeError(
              `Remote OpenAI-compatible endpoint returned HTTP ${response.status}: ${sanitizeProviderShortText(errBody, 240)}`,
              response.status === 401 || response.status === 403 ? response.status : 502,
              response.status === 401 || response.status === 403 ? "auth_required" : "upstream_error"
            )
          }
        } else {
          const contentType = (response.headers.get("content-type") ?? "").toLowerCase()
          if (contentType.includes("application/json") && !contentType.includes("text/event-stream")) {
            const rawJson = yield* Effect.tryPromise({
              try: () => response.json(),
              catch: () =>
                new RemoteRuntimeError(
                  "Remote OpenAI-compatible endpoint returned invalid JSON.",
                  502,
                  "protocol_error"
                )
            })
            const rec = asJsonRecord(rawJson)
            if (rec) processChunkObject(rec)
          } else {
            yield* Effect.tryPromise({
              try: () =>
                consumeSseResponse(
                  response,
                  (frame) => {
                    const data = frame.data.trim()
                    if (data.length === 0 || data === "[DONE]") return
                    try {
                      const parsed = asJsonRecord(JSON.parse(data))
                      if (parsed) processChunkObject(parsed)
                    } catch {
                      // Ignore malformed keepalive or non-JSON comment frames forward-compatibly
                    }
                  },
                  controller.signal
                ),
              catch: (err) => {
                if (cancelled || input.signal?.aborted) {
                  cancelled = true
                  return new RemoteRuntimeError("OpenAI-compatible stream cancelled.", 499, "cancelled")
                }
                const isAbort = err instanceof Error && err.name === "AbortError"
                return new RemoteRuntimeError(
                  isAbort
                    ? `OpenAI-compatible SSE stream timed out after ${timeoutMs}ms.`
                    : `SSE stream interrupted: ${err instanceof Error ? err.message : String(err)}`,
                  isAbort ? 504 : 502,
                  isAbort ? "timeout" : "connection_failed"
                )
              }
            }).pipe(
              Effect.catch((err) => {
                if (err.code === "cancelled") {
                  cancelled = true
                  return Effect.void
                }
                return Effect.fail(err)
              })
            )
          }
        }
      }
    } finally {
      clearTimeout(timer)
      if (input.signal) {
        input.signal.removeEventListener("abort", onExternalAbort)
      }
    }

    if (upstreamFailure !== null) {
      return yield* Effect.fail(upstreamFailure)
    }

    let eventsEmitted = 0
    const emitMeta = { sourceDevice, model: resolvedModel }
    const threadTitle = input.threadTitle ?? `Remote Agent (${resolvedModel})`

    yield* input.sink.emitEvent(
      sanitizeCloudEventInputForStorage({
        kind: "started",
        text: cleanProfile ? `Streaming via ${cleanProfile}` : `Streaming via ${resolvedModel}`,
        stopReason: "phase:remote_sse"
      }),
      emitMeta
    )
    eventsEmitted += 1

    if (httpUsageLimitEvent !== null) {
      yield* input.sink.emitEvent(sanitizeCloudEventInputForStorage(httpUsageLimitEvent), emitMeta)
      eventsEmitted += 1
      if (input.sink.notifyPush) {
        yield* input.sink.notifyPush({
          triggerKind: "turn_failed",
          threadTitle,
          detail: httpUsageLimitEvent.text ?? "Provider usage limit exceeded.",
          discriminator: `openai_compat:limit:${Date.now()}`
        })
      }
      return {
        status: "failed",
        model: resolvedModel,
        text: accumulatedText,
        reasoning: accumulatedReasoning,
        toolCalls: [],
        pullRequests: [],
        usage: usageSummary,
        stopReason: "usage_limit",
        eventsEmitted
      }
    }

    for (const ev of bufferedEvents) {
      if (ev.kind === "thinking" && ev.text) {
        yield* input.sink.emitEvent(
          sanitizeCloudEventInputForStorage({ kind: "thinking_delta", text: ev.text }),
          emitMeta
        )
        eventsEmitted += 1
      } else if (ev.kind === "text" && ev.text) {
        yield* input.sink.emitEvent(
          sanitizeCloudEventInputForStorage({ kind: "text_delta", text: ev.text }),
          emitMeta
        )
        eventsEmitted += 1
      } else if (ev.kind === "tool_call" && ev.toolName) {
        yield* input.sink.emitEvent(
          sanitizeCloudEventInputForStorage({
            kind: "tool_call",
            ...(ev.toolId !== undefined ? { toolId: ev.toolId } : {}),
            toolName: ev.toolName,
            toolArgs: ev.toolArgs ?? ""
          }),
          emitMeta
        )
        eventsEmitted += 1
      } else if (ev.kind === "tool_progress" && ev.toolName) {
        yield* input.sink.emitEvent(
          sanitizeCloudEventInputForStorage({
            kind: "tool_progress",
            ...(ev.toolId !== undefined ? { toolId: ev.toolId } : {}),
            toolName: ev.toolName,
            toolArgs: ev.toolArgs ?? ""
          }),
          emitMeta
        )
        eventsEmitted += 1
      } else if (ev.kind === "usage" && ev.usage) {
        yield* input.sink.emitEvent(
          sanitizeCloudEventInputForStorage({
            kind: "usage",
            usage: ev.usage
          }),
          emitMeta
        )
        eventsEmitted += 1
      }
    }

    // Emit finalized tool calls cleanly when args streamed across chunks
    const toolCalls: Array<OpenAiCompatToolCallSummary> = [...toolCallMap.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, tc]) => ({
        id: tc.id,
        name: tc.name,
        arguments: tc.args
      }))

    const pullRequests: ReadonlyArray<ExtractedPullRequestLink> = extractPullRequestLinksFromUnknown(
      accumulatedText
    )
    for (const pr of pullRequests) {
      yield* input.sink.emitEvent(makePullRequestArtifactEvent(pr), emitMeta)
      eventsEmitted += 1
    }

    if (cancelled) {
      yield* input.sink.emitEvent(
        sanitizeCloudEventInputForStorage({
          kind: "cancelled",
          text: accumulatedText,
          stopReason: "cancelled"
        }),
        emitMeta
      )
      eventsEmitted += 1
      return {
        status: "cancelled",
        model: resolvedModel,
        text: accumulatedText,
        reasoning: accumulatedReasoning,
        toolCalls,
        pullRequests,
        usage: usageSummary,
        stopReason: "cancelled",
        eventsEmitted
      }
    }

    yield* input.sink.emitEvent(
      sanitizeCloudEventInputForStorage({
        kind: "completed",
        text: accumulatedText,
        stopReason: finishReason || "finished"
      }),
      emitMeta
    )
    eventsEmitted += 1

    if (input.sink.notifyPush) {
      yield* input.sink.notifyPush({
        triggerKind: pullRequests.length > 0 ? "ready_for_review" : "turn_completed",
        threadTitle,
        detail: accumulatedText.slice(0, 200) || "Remote agent completed.",
        discriminator: `openai_compat:done:${cleanSessionId ?? resolvedModel}:${startedAtMs}`
      })
    }

    return {
      status: "completed",
      model: resolvedModel,
      text: accumulatedText,
      reasoning: accumulatedReasoning,
      toolCalls,
      pullRequests,
      usage: usageSummary,
      stopReason: finishReason || "finished",
      eventsEmitted
    }
  })
