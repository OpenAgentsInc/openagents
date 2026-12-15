/**
 * Layer 2 — Effect v4 streaming chat provider for Psionic Code.
 *
 * Resolves inference endpoints in priority order:
 * 1. Explicit `--base-url` or Psionic env vars (`PSIONIC_BASE_URL`, `OA_PSIONIC_QWEN4_URL`,
 *    `OA_PSIONIC_ERGO_LOCAL_URL`, `OA_PSIONIC_ERGO_URL`)
 * 2. Cloud API keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `FIREWORKS_API_KEY`)
 * 3. Auto-probed local loopback OpenAI-compatible servers (Psionic `8090`/`8091`/`8081`,
 *    Ollama `11434`, LM Studio `1234`)
 *
 * Streams live SSE tokens via Effect `Stream` with full interruption support.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"

export const PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY =
  "__PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY__" as const

export const DEFAULT_SYSTEM_PROMPT = [
  "You are Psionic Code, a fast, concise, systems-minded terminal coding assistant.",
  "Give direct, accurate engineering answers with clean markdown and code blocks.",
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY
].join("\n")

export const ChatRole = Schema.Literals(["system", "user", "assistant"])
export type ChatRole = typeof ChatRole.Type

export const ChatMessage = Schema.Struct({
  role: ChatRole,
  content: Schema.String
})
export type ChatMessage = typeof ChatMessage.Type

export const ChatWireProtocol = Schema.Literals(["openai", "anthropic"])
export type ChatWireProtocol = typeof ChatWireProtocol.Type

export const ChatEndpoint = Schema.Struct({
  provider: Schema.NonEmptyString,
  protocol: ChatWireProtocol,
  baseUrl: Schema.NonEmptyString,
  model: Schema.NonEmptyString,
  apiKey: Schema.optionalKey(Schema.String)
})
export type ChatEndpoint = typeof ChatEndpoint.Type

export const ChatUsage = Schema.Struct({
  inputTokens: Schema.Number,
  outputTokens: Schema.Number
})
export type ChatUsage = typeof ChatUsage.Type

export const ChatTurnEvent = Schema.TaggedUnion({
  Delta: { text: Schema.String },
  ReasoningDelta: { text: Schema.String },
  Done: {
    text: Schema.String,
    reasoning: Schema.String,
    usage: Schema.optionalKey(ChatUsage)
  }
})
export type ChatTurnEvent = typeof ChatTurnEvent.Type

declare const ChatProviderErrorBrand: unique symbol

export class ChatProviderError extends Schema.TaggedError<
  ChatProviderError,
  { readonly [ChatProviderErrorBrand]: typeof ChatProviderErrorBrand }
>()("ChatProviderError", {
  message: Schema.String,
  status: Schema.optionalKey(Schema.Number),
  provider: Schema.optionalKey(Schema.String)
}) {}

export interface ResolveEndpointOptions {
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly apiKey?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

const LOCAL_PROBE_CANDIDATES: ReadonlyArray<{
  readonly provider: string
  readonly baseUrl: string
}> = [
  { provider: "psionic-local", baseUrl: "http://127.0.0.1:8090/v1" },
  { provider: "psionic-ergo", baseUrl: "http://127.0.0.1:8091/v1" },
  { provider: "psionic-serve", baseUrl: "http://127.0.0.1:8081/v1" },
  { provider: "local-11434", baseUrl: "http://127.0.0.1:11434/v1" },
  { provider: "local-1234", baseUrl: "http://127.0.0.1:1234/v1" }
]

const normalizeBaseUrl = (raw: string): string => raw.trim().replace(/\/+$/, "")

const ensureV1BaseUrl = (raw: string): string => {
  const clean = normalizeBaseUrl(raw)
  return clean.endsWith("/v1") ? clean : `${clean}/v1`
}

const readEnv = (
  env: Readonly<Record<string, string | undefined>>,
  name: string
): string | undefined => {
  const value = env[name]?.trim()
  return value && value.length > 0 ? value : undefined
}

const OpenAiModelsPayload = Schema.Struct({
  data: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.optionalKey(Schema.String)
      })
    )
  )
})

const OpenAiSsePayload = Schema.Struct({
  choices: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        delta: Schema.optionalKey(
          Schema.Struct({
            content: Schema.optionalKey(Schema.NullOr(Schema.String)),
            reasoning_content: Schema.optionalKey(Schema.NullOr(Schema.String)),
            reasoning: Schema.optionalKey(Schema.NullOr(Schema.String))
          })
        )
      })
    )
  ),
  usage: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        prompt_tokens: Schema.optionalKey(Schema.Number),
        completion_tokens: Schema.optionalKey(Schema.Number)
      })
    )
  )
})

const AnthropicSsePayload = Schema.Struct({
  type: Schema.optionalKey(Schema.String),
  delta: Schema.optionalKey(
    Schema.Struct({
      type: Schema.optionalKey(Schema.String),
      text: Schema.optionalKey(Schema.String),
      thinking: Schema.optionalKey(Schema.String)
    })
  ),
  usage: Schema.optionalKey(
    Schema.Struct({
      input_tokens: Schema.optionalKey(Schema.Number),
      output_tokens: Schema.optionalKey(Schema.Number)
    })
  )
})

async function probeOpenAiModels(
  baseUrl: string,
  apiKey: string | undefined,
  fetchImpl: typeof fetch
): Promise<ReadonlyArray<string>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 1200)
  try {
    const headers = new Headers({ accept: "application/json" })
    if (apiKey) headers.set("authorization", `Bearer ${apiKey}`)
    const response = await fetchImpl(`${normalizeBaseUrl(baseUrl)}/models`, {
      method: "GET",
      headers,
      signal: controller.signal
    })
    if (!response.ok) return []
    const decoded = Schema.decodeUnknownOption(OpenAiModelsPayload)(await response.json())
    if (Option.isNone(decoded) || !decoded.value.data) return []
    const ids: Array<string> = []
    for (const item of decoded.value.data) {
      if (item.id && item.id.trim().length > 0) {
        ids.push(item.id.trim())
      }
    }
    return ids
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Resolve a live chat endpoint from CLI options, environment variables, or local loopback probes.
 */
export const resolveChatEndpoint = (
  options: ResolveEndpointOptions = {}
): Effect.Effect<ChatEndpoint, ChatProviderError> =>
  Effect.tryPromise({
    try: async (): Promise<ChatEndpoint> => {
      const env = options.env ?? process.env
      const fetchImpl = options.fetchImpl ?? fetch

      const explicitUrl =
        options.baseUrl ??
        readEnv(env, "PSIONIC_BASE_URL") ??
        readEnv(env, "OA_PSIONIC_QWEN4_URL") ??
        readEnv(env, "OA_PSIONIC_ERGO_LOCAL_URL") ??
        readEnv(env, "OA_PSIONIC_ERGO_URL")

      if (explicitUrl) {
        const baseUrl = ensureV1BaseUrl(explicitUrl)
        const apiKey =
          options.apiKey ??
          readEnv(env, "PSIONIC_API_KEY") ??
          readEnv(env, "OA_PSIONIC_ERGO_API_KEY")
        let model = options.model ?? readEnv(env, "PSIONIC_MODEL")
        if (!model) {
          const models = await probeOpenAiModels(baseUrl, apiKey, fetchImpl)
          model = models[0] ?? "psionic-default"
        }
        return apiKey
          ? { provider: "psionic", protocol: "openai", baseUrl, model, apiKey }
          : { provider: "psionic", protocol: "openai", baseUrl, model }
      }

      const anthropicKey = readEnv(env, "ANTHROPIC_API_KEY")
      if (anthropicKey) {
        return {
          provider: "anthropic",
          protocol: "anthropic",
          baseUrl: "https://api.anthropic.com/v1",
          model: options.model ?? readEnv(env, "PSIONIC_MODEL") ?? "claude-sonnet-4-5",
          apiKey: anthropicKey
        }
      }

      const openaiKey = readEnv(env, "OPENAI_API_KEY")
      if (openaiKey) {
        return {
          provider: "openai",
          protocol: "openai",
          baseUrl: "https://api.openai.com/v1",
          model: options.model ?? readEnv(env, "PSIONIC_MODEL") ?? "gpt-4o-mini",
          apiKey: openaiKey
        }
      }

      const openrouterKey = readEnv(env, "OPENROUTER_API_KEY")
      if (openrouterKey) {
        return {
          provider: "openrouter",
          protocol: "openai",
          baseUrl: "https://openrouter.ai/api/v1",
          model: options.model ?? readEnv(env, "PSIONIC_MODEL") ?? "anthropic/claude-sonnet-4",
          apiKey: openrouterKey
        }
      }

      const fireworksKey = readEnv(env, "FIREWORKS_API_KEY")
      if (fireworksKey) {
        return {
          provider: "fireworks",
          protocol: "openai",
          baseUrl: "https://api.fireworks.ai/inference/v1",
          model:
            options.model ??
            readEnv(env, "PSIONIC_MODEL") ??
            "accounts/fireworks/models/deepseek-v3p1",
          apiKey: fireworksKey
        }
      }

      for (const candidate of LOCAL_PROBE_CANDIDATES) {
        const models = await probeOpenAiModels(candidate.baseUrl, undefined, fetchImpl)
        const firstModel = models[0]
        if (firstModel) {
          return {
            provider: candidate.provider,
            protocol: "openai",
            baseUrl: candidate.baseUrl,
            model: options.model ?? readEnv(env, "PSIONIC_MODEL") ?? firstModel
          }
        }
      }

      throw new ChatProviderError({
        message:
          "No inference endpoint found. Start a local Psionic/OpenAI-compatible server, " +
          "pass --base-url <url>, or set PSIONIC_BASE_URL / ANTHROPIC_API_KEY / OPENAI_API_KEY."
      })
    },
    catch: (error) =>
      error instanceof ChatProviderError
        ? error
        : new ChatProviderError({
            message: error instanceof Error ? error.message : String(error)
          })
  })

export interface ParsedSseChunk {
  readonly delta?: string | undefined
  readonly reasoningDelta?: string | undefined
  readonly usage?: ChatUsage | undefined
  readonly done?: boolean | undefined
}

/**
 * Parse a single SSE `data:` payload line for OpenAI-compatible or Anthropic streams.
 */
export function parseSseDataPayload(
  protocol: ChatWireProtocol,
  rawData: string
): ParsedSseChunk | undefined {
  const trimmed = rawData.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed === "[DONE]") return { done: true }

  let rawJson: unknown
  try {
    rawJson = JSON.parse(trimmed)
  } catch {
    return undefined
  }

  if (protocol === "anthropic") {
    const decoded = Schema.decodeUnknownOption(AnthropicSsePayload)(rawJson)
    if (Option.isNone(decoded)) return undefined
    const payload = decoded.value
    if (payload.type === "content_block_delta") {
      if (payload.delta?.type === "text_delta" && payload.delta.text !== undefined) {
        return { delta: payload.delta.text }
      }
      if (payload.delta?.type === "thinking_delta" && payload.delta.thinking !== undefined) {
        return { reasoningDelta: payload.delta.thinking }
      }
    }
    if (payload.type === "message_delta" && payload.usage?.output_tokens !== undefined) {
      return {
        usage: {
          inputTokens: payload.usage.input_tokens ?? 0,
          outputTokens: payload.usage.output_tokens
        }
      }
    }
    if (payload.type === "message_stop") return { done: true }
    return undefined
  }

  const decoded = Schema.decodeUnknownOption(OpenAiSsePayload)(rawJson)
  if (Option.isNone(decoded)) return undefined
  const payload = decoded.value
  const delta = payload.choices?.[0]?.delta
  const text = typeof delta?.content === "string" ? delta.content : undefined
  const reasoning =
    typeof delta?.reasoning_content === "string"
      ? delta.reasoning_content
      : typeof delta?.reasoning === "string"
        ? delta.reasoning
        : undefined
  const rawUsage = payload.usage
  const usage: ChatUsage | undefined =
    rawUsage && rawUsage.prompt_tokens !== undefined && rawUsage.completion_tokens !== undefined
      ? {
          inputTokens: rawUsage.prompt_tokens,
          outputTokens: rawUsage.completion_tokens
        }
      : undefined

  if (text === undefined && reasoning === undefined && usage === undefined) {
    return undefined
  }
  return { delta: text, reasoningDelta: reasoning, usage }
}

async function* iterateSseEvents(
  endpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  signal: AbortSignal,
  fetchImpl: typeof fetch
): AsyncGenerator<ChatTurnEvent> {
  const isAnthropic = endpoint.protocol === "anthropic"
  const url = isAnthropic
    ? `${normalizeBaseUrl(endpoint.baseUrl)}/messages`
    : `${normalizeBaseUrl(endpoint.baseUrl)}/chat/completions`

  const headers = new Headers({
    "content-type": "application/json",
    accept: "text/event-stream"
  })
  if (isAnthropic) {
    if (endpoint.apiKey) headers.set("x-api-key", endpoint.apiKey)
    headers.set("anthropic-version", "2023-06-01")
  } else if (endpoint.apiKey) {
    headers.set("authorization", `Bearer ${endpoint.apiKey}`)
  }

  const systemParts: Array<string> = []
  const conversationMessages: Array<{ readonly role: ChatRole; readonly content: string }> = []
  for (const m of messages) {
    if (m.role === "system") {
      systemParts.push(m.content)
    } else {
      conversationMessages.push({ role: m.role, content: m.content })
    }
  }
  const systemMessages = systemParts.join("\n\n")

  let body: string
  if (isAnthropic) {
    body = JSON.stringify(
      systemMessages.length > 0
        ? {
            model: endpoint.model,
            max_tokens: 4096,
            stream: true,
            system: systemMessages,
            messages: conversationMessages
          }
        : {
            model: endpoint.model,
            max_tokens: 4096,
            stream: true,
            messages: conversationMessages
          }
    )
  } else {
    body = JSON.stringify({
      model: endpoint.model,
      stream: true,
      stream_options: { include_usage: true },
      messages: messages.map((m) => ({ role: m.role, content: m.content }))
    })
  }

  const response = await fetchImpl(url, {
    method: "POST",
    headers,
    body,
    signal
  })

  if (!response.ok) {
    const errorText = await response.text().catch(() => "")
    throw new ChatProviderError({
      provider: endpoint.provider,
      status: response.status,
      message: `${endpoint.provider} returned HTTP ${response.status}${errorText ? `: ${errorText.slice(0, 240)}` : ""}`
    })
  }

  if (!response.body) {
    throw new ChatProviderError({
      provider: endpoint.provider,
      message: `${endpoint.provider} returned an empty response body.`
    })
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let fullText = ""
  let fullReasoning = ""
  let latestUsage: ChatUsage | undefined

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let newlineIndex = buffer.indexOf("\n")
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, "")
        buffer = buffer.slice(newlineIndex + 1)
        newlineIndex = buffer.indexOf("\n")

        if (!line.startsWith("data:")) continue
        const chunk = parseSseDataPayload(endpoint.protocol, line.slice(5))
        if (!chunk) continue

        if (chunk.usage) latestUsage = chunk.usage
        if (chunk.reasoningDelta && chunk.reasoningDelta.length > 0) {
          fullReasoning += chunk.reasoningDelta
          yield ChatTurnEvent.cases.ReasoningDelta.make({ text: chunk.reasoningDelta })
        }
        if (chunk.delta && chunk.delta.length > 0) {
          fullText += chunk.delta
          yield ChatTurnEvent.cases.Delta.make({ text: chunk.delta })
        }
        if (chunk.done) break
      }
    }
  } finally {
    reader.releaseLock()
  }

  yield latestUsage
    ? ChatTurnEvent.cases.Done.make({
        text: fullText,
        reasoning: fullReasoning,
        usage: latestUsage
      })
    : ChatTurnEvent.cases.Done.make({
        text: fullText,
        reasoning: fullReasoning
      })
}

/**
 * Stream a single chat turn as an Effect `Stream<ChatTurnEvent, ChatProviderError>`.
 */
export function streamChatTurn(
  endpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  options: {
    readonly signal?: AbortSignal | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Stream.Stream<ChatTurnEvent, ChatProviderError> {
  const fetchImpl = options.fetchImpl ?? fetch
  const controller = new AbortController()

  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort()
    } else {
      options.signal.addEventListener("abort", () => controller.abort(), { once: true })
    }
  }

  return Stream.fromAsyncIterable(
    iterateSseEvents(endpoint, messages, controller.signal, fetchImpl),
    (error) =>
      error instanceof ChatProviderError
        ? error
        : new ChatProviderError({
            provider: endpoint.provider,
            message: error instanceof Error ? error.message : String(error)
          })
  ).pipe(
    Stream.ensuring(
      Effect.sync(() => {
        if (!controller.signal.aborted) controller.abort()
      })
    )
  )
}
