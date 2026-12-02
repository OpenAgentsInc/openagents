/**
 * OpenAgents Fireworks AI Provider Effect Plugin for OpenCode v2 (`openagents.provider.fireworks`).
 *
 * Uses `@opencode/plugin/effect` (`Plugin.define({ id, effect })`) to register the
 * `fireworks` provider backed by Fireworks AI's OpenAI-compatible inference API
 * (`https://api.fireworks.ai/inference/v1/chat/completions`), featuring DeepSeek V4.1 Flash
 * 1017 Ultra-fast (`accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast`),
 * dynamic BYOK API key injection, request normalization, streaming usage telemetry,
 * and fail-fast retry policy for auth/schema errors.
 */
import { Model, Plugin, Provider } from "@opencode/plugin/effect"
import { Money } from "@opencode/schema"
import { Effect } from "effect"
import { stripForeignGoogleThoughtSignatures } from "@openagentsinc/shared/vertex-thoughts.ts"
import {
  wrapPsionicResponseForTelemetry,
  type PsionicTurnTelemetry
} from "./psionicProviderPlugin.ts"

export const FIREWORKS_PROVIDER_ID = "fireworks"
export const FIREWORKS_DEFAULT_BASE_URL = "https://api.fireworks.ai/inference/v1"
export const FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID = "deepseek-v4p1-flash-1017-ultrafast"
export const FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_WIRE_MODEL =
  "accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast"
export const FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_DISPLAY_NAME =
  "DeepSeek V4.1 Flash Ultra-fast"
export const DEFAULT_FIREWORKS_CONTEXT_TOKENS = 1_048_576
export const DEFAULT_FIREWORKS_OUTPUT_TOKENS = 16_000
export const DEFAULT_FIREWORKS_TOP_K = 40

export interface FireworksModelSpec {
  readonly id: string
  readonly wireModel: string
  readonly name: string
  readonly contextLimit: number
  readonly outputLimit: number
  readonly supportsImages: boolean
}

export const FIREWORKS_MODELS: ReadonlyArray<FireworksModelSpec> = [
  {
    id: FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID,
    wireModel: FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_WIRE_MODEL,
    name: FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_DISPLAY_NAME,
    contextLimit: DEFAULT_FIREWORKS_CONTEXT_TOKENS,
    outputLimit: DEFAULT_FIREWORKS_OUTPUT_TOKENS,
    supportsImages: true
  }
]

export const isFireworksDeepSeekUltrafastModelId = (
  rawModelId: string | undefined | null
): boolean => {
  const clean = (rawModelId ?? "").trim().toLowerCase()
  return (
    clean === FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID ||
    clean === `${FIREWORKS_PROVIDER_ID}/${FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID}` ||
    clean === FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_WIRE_MODEL ||
    clean === `${FIREWORKS_PROVIDER_ID}/${FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_WIRE_MODEL}` ||
    clean === "deepseek-v4p1-flash-ultrafast" ||
    clean === "fireworks/deepseek-v4p1-flash-ultrafast"
  )
}

export const isFireworksModelId = (rawModelId: string | undefined | null): boolean => {
  const clean = (rawModelId ?? "").trim().toLowerCase()
  if (clean.length === 0) return false
  if (isFireworksDeepSeekUltrafastModelId(clean)) return true
  return (
    clean.startsWith(`${FIREWORKS_PROVIDER_ID}/`) ||
    clean.startsWith("accounts/fireworks/")
  )
}

/**
 * Resolves a canonical OpenAgents/OpenCode Fireworks model ID to the wire `model` string
 * expected by `POST https://api.fireworks.ai/inference/v1/chat/completions`.
 */
export const resolveFireworksWireModelId = (rawModelId: string | undefined | null): string => {
  const clean = (rawModelId ?? "").trim()
  if (clean.length === 0 || isFireworksDeepSeekUltrafastModelId(clean)) {
    return FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_WIRE_MODEL
  }
  const withoutProvider = clean.toLowerCase().startsWith(`${FIREWORKS_PROVIDER_ID}/`)
    ? clean.slice(FIREWORKS_PROVIDER_ID.length + 1).trim()
    : clean
  const matched = FIREWORKS_MODELS.find(
    (m) =>
      m.id.toLowerCase() === withoutProvider.toLowerCase() ||
      m.wireModel.toLowerCase() === withoutProvider.toLowerCase()
  )
  if (matched) return matched.wireModel
  if (withoutProvider.startsWith("accounts/")) return withoutProvider
  return FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_WIRE_MODEL
}

/**
 * Validates and resolves a Fireworks base URL into its `/chat/completions` endpoint URL.
 * Allows `https://` remote URLs as well as loopback `http://127.0.0.1` / `http://localhost`
 * for unit tests and local proxies.
 */
export const resolveFireworksChatCompletionsUrl = (rawBaseUrl?: string | null): string => {
  const trimmed = (rawBaseUrl?.trim() || FIREWORKS_DEFAULT_BASE_URL).replace(/\/+$/, "")
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid Fireworks API base URL: ${trimmed}`)
  }
  const host = parsed.hostname.toLowerCase()
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]"
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
    throw new Error(
      `Fireworks API base URL must use https:// (got ${parsed.protocol}).`
    )
  }
  const pathClean = parsed.pathname.replace(/\/+$/, "")
  if (pathClean.endsWith("/chat/completions")) {
    return `${parsed.origin}${pathClean}`
  }
  if (pathClean.endsWith("/v1")) {
    return `${parsed.origin}${pathClean}/chat/completions`
  }
  if (pathClean.length === 0) {
    return `${parsed.origin}/inference/v1/chat/completions`
  }
  return `${parsed.origin}${pathClean}/chat/completions`
}

/**
 * Resolves the `/models` probe URL for validating a Fireworks API key without burning tokens.
 */
export const resolveFireworksModelsUrl = (rawBaseUrl?: string | null): string => {
  const chatUrl = resolveFireworksChatCompletionsUrl(rawBaseUrl)
  return chatUrl.replace(/\/chat\/completions$/, "/models")
}

/**
 * Normalizes an OpenAI-compatible `/chat/completions` payload for Fireworks AI:
 * - Maps the logical OpenCode model ID to the Fireworks wire router/model ID.
 * - Applies recommended Fireworks DeepSeek V4.1 Flash Ultra-fast defaults (`max_tokens: 16000`,
 *   `top_k: 40`, `presence_penalty: 0`, `frequency_penalty: 0`) when unset.
 * - Injects `stream_options.include_usage = true` for streaming requests so TTFT/tok/s/usage
 *   metrics are reported cleanly in the desktop UI.
 * - Strips foreign Google thought signatures from replayed messages when switching mid-thread
 *   from Gemini 4 Neon to DeepSeek V4.1 Flash Ultra-fast.
 */
export const normalizeFireworksRequestBody = (
  bodyObj: Record<string, unknown>,
  opts?: { readonly wireModel?: string | undefined }
): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...bodyObj }
  const requestedModel = typeof next["model"] === "string" ? next["model"] : ""
  next["model"] = opts?.wireModel?.trim() || resolveFireworksWireModelId(requestedModel)

  if (next["max_tokens"] === undefined && next["max_completion_tokens"] === undefined) {
    next["max_tokens"] = DEFAULT_FIREWORKS_OUTPUT_TOKENS
  }
  if (next["top_k"] === undefined) {
    next["top_k"] = DEFAULT_FIREWORKS_TOP_K
  }
  if (next["presence_penalty"] === undefined) {
    next["presence_penalty"] = 0
  }
  if (next["frequency_penalty"] === undefined) {
    next["frequency_penalty"] = 0
  }

  if (next["stream"] === true) {
    const existingOpts =
      typeof next["stream_options"] === "object" &&
      next["stream_options"] !== null &&
      !Array.isArray(next["stream_options"])
        ? (next["stream_options"] as Record<string, unknown>)
        : {}
    if (existingOpts["include_usage"] !== true) {
      next["stream_options"] = {
        ...existingOpts,
        include_usage: true
      }
    }
  }

  if (Array.isArray(next["messages"])) {
    const sigStripped = stripForeignGoogleThoughtSignatures(next["messages"])
    if (sigStripped.mutated) {
      next["messages"] = sigStripped.messages
    }
  }

  return next
}

export interface FireworksProviderPluginOptions {
  /** Dynamic resolver for the user's Fireworks API key (returns null/empty when unconfigured). */
  readonly getApiKey?: (() => Promise<string | null | undefined> | string | null | undefined) | undefined
  /** Optional base URL override (defaults to `https://api.fireworks.ai/inference/v1`). */
  readonly getBaseUrl?: (() => string | null | undefined) | undefined
  /** Optional telemetry sink for per-message tok/s, TTFT, and token usage metrics. */
  readonly onTelemetry?: ((telemetry: PsionicTurnTelemetry) => void) | undefined
}

const FIREWORKS_PLACEHOLDER_API_KEY = "fireworks-dynamic-key"

export const createFireworksProviderPlugin = (
  options: FireworksProviderPluginOptions = {}
): Plugin.Plugin =>
  Plugin.define({
    id: "openagents.provider.fireworks",
    effect: (ctx) =>
      Effect.gen(function* () {
        const providerID = Provider.ID.make(FIREWORKS_PROVIDER_ID)
        const requestStartPerf = new WeakMap<Request, number>()
        const requestMeta = new WeakMap<
          Request,
          { readonly modelId: string; readonly sessionId?: string | undefined }
        >()

        yield* ctx.provider.transform((editor) => {
          const models: Array<Model.Info> = FIREWORKS_MODELS.map((spec) => {
            const modelID = Model.ID.make(spec.id)
            const base = Model.Info.default(providerID, modelID)
            return {
              ...base,
              name: spec.name,
              enabled: true,
              capabilities: {
                ...base.capabilities,
                tools: true,
                temperature: true,
                input: spec.supportsImages ? ["text", "image"] : ["text"],
                output: ["text"]
              },
              compatibility: {
                reasoningField: "reasoning_content"
              },
              limit: {
                context: spec.contextLimit,
                output: spec.outputLimit
              },
              cost: [
                {
                  input: Money.USDPerMillionTokens.zero,
                  output: Money.USDPerMillionTokens.zero,
                  cache: {
                    read: Money.USDPerMillionTokens.zero,
                    write: Money.USDPerMillionTokens.zero
                  }
                }
              ]
            }
          })

          editor.add({
            info: {
              ...Provider.Info.empty(providerID),
              name: "Fireworks AI",
              activation: "enabled",
              package: "@opencode/ai/providers/openai-compatible",
              settings: {
                baseURL: options.getBaseUrl?.()?.trim() || FIREWORKS_DEFAULT_BASE_URL,
                apiKey: FIREWORKS_PLACEHOLDER_API_KEY
              }
            },
            models
          })
        })

        yield* ctx.session.hook(
          "http.request",
          (event) =>
            Effect.gen(function* () {
              const resolvedKeyRaw = options.getApiKey
                ? yield* Effect.promise(() => Promise.resolve(options.getApiKey!()))
                : process.env["FIREWORKS_API_KEY"]
              const apiKey = (resolvedKeyRaw ?? process.env["FIREWORKS_API_KEY"] ?? "").trim()
              if (apiKey.length === 0) {
                return yield* Effect.die(
                  new Error(
                    "Fireworks API key is not configured. Add your Fireworks API key in Settings → Fireworks AI (or set FIREWORKS_API_KEY)."
                  )
                )
              }

              let bodyText =
                event.request.method === "GET" || event.request.method === "HEAD"
                  ? undefined
                  : yield* Effect.promise(() => event.request.clone().text())

              let parsedBody: Record<string, unknown> | null = null
              if (bodyText !== undefined) {
                try {
                  const parsed = JSON.parse(bodyText) as unknown
                  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
                    parsedBody = parsed as Record<string, unknown>
                  }
                } catch {
                  // Leave non-JSON bodies untouched.
                }
              }

              const targetUrl = resolveFireworksChatCompletionsUrl(options.getBaseUrl?.())
              const headers = new Headers(event.request.headers)
              headers.delete("content-length")
              headers.set(
                "authorization",
                apiKey.toLowerCase().startsWith("bearer ") ? apiKey : `Bearer ${apiKey}`
              )
              if (parsedBody?.["stream"] === true) {
                headers.set("accept", "text/event-stream")
              }
              if (bodyText !== undefined && !headers.has("content-type")) {
                headers.set("content-type", "application/json")
              }

              let logicalModelId = `${FIREWORKS_PROVIDER_ID}/${FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID}`
              if (parsedBody !== null) {
                const rawModel =
                  typeof parsedBody["model"] === "string" ? parsedBody["model"].trim() : ""
                if (rawModel.length > 0 && !isFireworksDeepSeekUltrafastModelId(rawModel)) {
                  logicalModelId = rawModel.startsWith(`${FIREWORKS_PROVIDER_ID}/`)
                    ? rawModel
                    : `${FIREWORKS_PROVIDER_ID}/${rawModel}`
                }
                bodyText = JSON.stringify(normalizeFireworksRequestBody(parsedBody))
              }

              const nextRequest = new Request(targetUrl, {
                method: event.request.method,
                headers,
                ...(bodyText !== undefined ? { body: bodyText } : {})
              })
              requestStartPerf.set(nextRequest, performance.now())
              requestMeta.set(nextRequest, {
                modelId: logicalModelId,
                ...(event.sessionID ? { sessionId: event.sessionID } : {})
              })
              event.request = nextRequest
            }),
          { providerID: FIREWORKS_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "http.response",
          (event) =>
            Effect.sync(() => {
              if (!options.onTelemetry) return
              const startPerfMs = requestStartPerf.get(event.request) ?? performance.now()
              const meta = requestMeta.get(event.request)
              event.response = wrapPsionicResponseForTelemetry(event.response, {
                startPerfMs,
                isDsparkActive: () => false,
                onTelemetry: options.onTelemetry,
                emitFallbackWithoutUsage: true,
                ...(meta?.modelId ? { modelId: meta.modelId } : {}),
                ...(meta?.sessionId ? { sessionId: meta.sessionId } : {})
              })
            }),
          { providerID: FIREWORKS_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "retry",
          (event) =>
            Effect.sync(() => {
              const status = event.error.status
              // Never retry schema, auth, quota, or model-not-found errors.
              if (
                status === 400 ||
                status === 401 ||
                status === 402 ||
                status === 403 ||
                status === 404
              ) {
                event.decision = { retry: false }
                return
              }
              // Allow up to 2 short retries for transient Fireworks gateway/rate-limit hiccups.
              if (
                event.attempt <= 2 &&
                (status === 429 || status === 502 || status === 503 || status === 504)
              ) {
                event.decision = { retry: true, delay: 400 * event.attempt }
                return
              }
              event.decision = { retry: false }
            }),
          { providerID: FIREWORKS_PROVIDER_ID }
        )
      })
  })
