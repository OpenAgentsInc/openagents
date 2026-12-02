/**
 * OpenAgents SubQ Savant Effect Plugin for OpenCode v2 (`openagents.provider.subq`).
 *
 * Uses `@opencode/plugin/effect` (`Plugin.define({ id, effect })`) to register the
 * `subq` provider (`https://api.subq.ai/v1`) backed by `@opencode/ai/providers/openai-compatible`
 * with SubQ Savant's 4M context window, vision + tool calling, `max_tokens` / `reasoning`
 * compatibility, strict temperature normalization (Savant rejects `temperature !== 1`),
 * and dynamic API key injection from Desktop secure storage or `SUBQ_API_KEY`.
 */
import { Model, Plugin, Provider } from "@opencode/plugin/effect"
import { Money } from "@opencode/schema"
import { Effect } from "effect"
import { stripForeignGoogleThoughtSignatures } from "@openagentsinc/shared/vertex-thoughts.ts"
import {
  wrapPsionicResponseForTelemetry,
  type PsionicTurnTelemetry
} from "./psionicProviderPlugin.ts"

export const SUBQ_PROVIDER_ID = "subq"
export const DEFAULT_SUBQ_MODEL_ID = "subq-savant-latest"
export const SUBQ_SAVANT_14_MODEL_ID = "subq-savant-1.4"
export const DEFAULT_SUBQ_BASE_URL = "https://api.subq.ai/v1"
export const SUBQ_CONTEXT_TOKENS = 4_000_000
export const SUBQ_OUTPUT_TOKENS = 128_000

export interface SubqProviderModelSpec {
  readonly id: string
  readonly name: string
  readonly contextLimit: number
  readonly outputLimit: number
}

export const SUBQ_MODELS: ReadonlyArray<SubqProviderModelSpec> = [
  {
    id: DEFAULT_SUBQ_MODEL_ID,
    name: "SubQ Savant",
    contextLimit: SUBQ_CONTEXT_TOKENS,
    outputLimit: SUBQ_OUTPUT_TOKENS
  },
  {
    id: SUBQ_SAVANT_14_MODEL_ID,
    name: "SubQ Savant 1.4",
    contextLimit: SUBQ_CONTEXT_TOKENS,
    outputLimit: SUBQ_OUTPUT_TOKENS
  }
]

export const isSubqModelId = (rawModelId: string | undefined | null): boolean => {
  const clean = (rawModelId ?? "").trim().toLowerCase()
  if (clean.length === 0) return false
  return (
    clean === "subq" ||
    clean === "savant" ||
    clean === "oa:savant" ||
    clean === "subq-savant" ||
    clean === DEFAULT_SUBQ_MODEL_ID ||
    clean === SUBQ_SAVANT_14_MODEL_ID ||
    clean.startsWith(`${SUBQ_PROVIDER_ID}/`) ||
    clean.startsWith("subq-savant-")
  )
}

export const resolveSubqModelId = (rawModelId: string | undefined | null): string => {
  const clean = (rawModelId ?? "").trim()
  const lower = clean.toLowerCase()
  if (lower.startsWith(`${SUBQ_PROVIDER_ID}/`)) {
    const inner = clean.slice(SUBQ_PROVIDER_ID.length + 1).trim()
    if (inner.length > 0 && inner.toLowerCase().startsWith("subq-")) return inner
  }
  if (lower === SUBQ_SAVANT_14_MODEL_ID) return SUBQ_SAVANT_14_MODEL_ID
  if (lower.startsWith("subq-savant-")) return clean
  return DEFAULT_SUBQ_MODEL_ID
}

export const isOpaqueSubqReasoningToken = (rawText: string | undefined | null): boolean => {
  const trimmed = (rawText ?? "").trim()
  return /^rt\d+\.\d+\.[A-Za-z0-9+/=_-]{16,}$/.test(trimmed)
}

export const resolveSubqBaseUrl = (rawBaseUrl?: string | null | undefined): string => {
  const trimmed = (rawBaseUrl ?? "").trim().replace(/\/+$/, "")
  if (trimmed.length === 0) return DEFAULT_SUBQ_BASE_URL
  if (trimmed.endsWith("/chat/completions")) {
    return trimmed.slice(0, -"/chat/completions".length)
  }
  if (trimmed.endsWith("/models")) {
    return trimmed.slice(0, -"/models".length)
  }
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`
}

export const resolveSubqChatCompletionsUrl = (rawBaseUrl?: string | null | undefined): string =>
  `${resolveSubqBaseUrl(rawBaseUrl)}/chat/completions`

export const resolveSubqModelsUrl = (rawBaseUrl?: string | null | undefined): string =>
  `${resolveSubqBaseUrl(rawBaseUrl)}/models`

export interface SubqProviderPluginOptions {
  /** Dynamic SubQ API key resolver (defaults to `process.env.SUBQ_API_KEY`). */
  readonly getApiKey?: (() => string | null | undefined) | undefined
  /** Optional base URL override (defaults to `https://api.subq.ai/v1`). */
  readonly getBaseUrl?: (() => string | null | undefined) | undefined
  /** Optional per-request HTTP TTFT/decode telemetry listener for message footers & diagnostics. */
  readonly onTelemetry?: ((telemetry: PsionicTurnTelemetry) => void) | undefined
}

/**
 * Normalizes an outbound OpenAI-compatible Chat Completions request body for SubQ Savant:
 * - Resolves model alias (`subq/subq-savant-latest` -> `subq-savant-latest`).
 * - Removes `temperature` whenever it is not strictly `1` (Savant rejects any other value with 400).
 * - Maps `max_completion_tokens` -> `max_tokens` (Savant Chat Completions uses `max_tokens`).
 * - Rejects `reasoning_effort: "none"` by clamping to `"low"`, and strips `reasoning.enabled: false`.
 * - Drops parameters rejected by SubQ (`store`, `logprobs: true`, `top_logprobs`, `logit_bias`, `web_search_options`, `audio`).
 * - Strips foreign Google thought signatures so mid-thread switches from Gemini 4 Neon succeed cleanly.
 */
export const normalizeSubqRequestBody = (
  body: Record<string, unknown>
): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...body }

  if (typeof next["model"] === "string") {
    next["model"] = resolveSubqModelId(next["model"])
  } else {
    next["model"] = DEFAULT_SUBQ_MODEL_ID
  }

  // SubQ Savant strictly requires temperature === 1 or omitted.
  if ("temperature" in next && next["temperature"] !== 1) {
    delete next["temperature"]
  }

  // SubQ Chat Completions accepts `max_tokens`, not `max_completion_tokens`.
  if ("max_completion_tokens" in next) {
    if (next["max_tokens"] === undefined && typeof next["max_completion_tokens"] === "number") {
      next["max_tokens"] = next["max_completion_tokens"]
    }
    delete next["max_completion_tokens"]
  }

  // Reasoning cannot be disabled on Savant (`none` returns 400).
  if (typeof next["reasoning_effort"] === "string") {
    const eff = next["reasoning_effort"].trim().toLowerCase()
    if (eff === "none" || eff === "off" || eff === "disabled") {
      next["reasoning_effort"] = "low"
    }
  }
  if (typeof next["reasoning"] === "object" && next["reasoning"] !== null) {
    const r = next["reasoning"] as Record<string, unknown>
    if (r["enabled"] === false || r["effort"] === "none") {
      delete next["reasoning"]
    }
  }

  // Drop parameters SubQ rejects with 400 unsupported_parameter.
  delete next["store"]
  if (next["logprobs"] === true) delete next["logprobs"]
  if (typeof next["top_logprobs"] === "number" && next["top_logprobs"] > 0) {
    delete next["top_logprobs"]
  }
  if (
    typeof next["logit_bias"] === "object" &&
    next["logit_bias"] !== null &&
    Object.keys(next["logit_bias"] as Record<string, unknown>).length > 0
  ) {
    delete next["logit_bias"]
  }
  delete next["web_search_options"]
  delete next["audio"]
  if (Array.isArray(next["modalities"])) {
    const filtered = next["modalities"].filter((m) => m !== "audio")
    if (filtered.length === 0) delete next["modalities"]
    else next["modalities"] = filtered
  }

  if (Array.isArray(next["messages"])) {
    const sigStripped = stripForeignGoogleThoughtSignatures(next["messages"])
    if (sigStripped.mutated) {
      next["messages"] = sigStripped.messages
    }
  }

  return next
}

export const createSubqProviderPlugin = (
  options: SubqProviderPluginOptions = {}
): Plugin.Plugin =>
  Plugin.define({
    id: "openagents.provider.subq",
    effect: (ctx) =>
      Effect.gen(function* () {
        const providerID = Provider.ID.make(SUBQ_PROVIDER_ID)
        const requestStartPerf = new WeakMap<Request, number>()
        const requestMeta = new WeakMap<
          Request,
          { readonly modelId: string; readonly sessionId?: string | undefined }
        >()

        const models: Array<Model.Info> = SUBQ_MODELS.map((spec) => {
          const base = Model.Info.default(providerID, Model.ID.make(spec.id))
          return {
            ...base,
            name: spec.name,
            enabled: true,
            capabilities: {
              ...base.capabilities,
              tools: true,
              temperature: false,
              input: ["text", "image"] as const,
              output: ["text"] as const
            },
            compatibility: {
              reasoningField: "reasoning",
              maxTokensField: "max_tokens"
            },
            limit: {
              context: spec.contextLimit,
              output: spec.outputLimit
            },
            cost: [
              {
                input: Money.USDPerMillionTokens.make(0.1),
                output: Money.USDPerMillionTokens.make(0.5),
                cache: {
                  read: Money.USDPerMillionTokens.make(0.01),
                  write: Money.USDPerMillionTokens.zero
                }
              }
            ]
          }
        })

        yield* ctx.provider.transform((editor) => {
          editor.add({
            info: {
              ...Provider.Info.empty(providerID),
              name: "SubQ",
              activation: "enabled",
              package: "@opencode/ai/providers/openai-compatible",
              settings: {
                baseURL: resolveSubqBaseUrl(options.getBaseUrl?.()),
                // Placeholder satisfies provider activation; live key is injected in http.request.
                apiKey: "subq-runtime-managed"
              }
            },
            models
          })
        })

        yield* ctx.session.hook(
          "http.request",
          (event) =>
            Effect.gen(function* () {
              const rawKey = (
                options.getApiKey?.() ??
                process.env["SUBQ_API_KEY"] ??
                ""
              ).trim()
              if (rawKey.length === 0) {
                return yield* Effect.die(
                  new Error(
                    "SubQ API key is not configured. Add your SubQ API key in Settings or set SUBQ_API_KEY."
                  )
                )
              }

              let bodyText =
                event.request.method === "GET" || event.request.method === "HEAD"
                  ? undefined
                  : yield* Effect.promise(() => event.request.clone().text())

              let resolvedModelId = DEFAULT_SUBQ_MODEL_ID
              if (bodyText !== undefined) {
                try {
                  const parsed = JSON.parse(bodyText) as unknown
                  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
                    const normalized = normalizeSubqRequestBody(parsed as Record<string, unknown>)
                    if (typeof normalized["model"] === "string") {
                      resolvedModelId = normalized["model"]
                    }
                    bodyText = JSON.stringify(normalized)
                  }
                } catch {
                  // Leave non-JSON bodies untouched.
                }
              }

              const targetUrl = resolveSubqChatCompletionsUrl(options.getBaseUrl?.())
              const headers = new Headers(event.request.headers)
              headers.delete("content-length")
              headers.set(
                "authorization",
                rawKey.toLowerCase().startsWith("bearer ") ? rawKey : `Bearer ${rawKey}`
              )
              headers.set("x-openagents-client", "opencode-v2-effect")

              const nextRequest = new Request(targetUrl, {
                method: event.request.method,
                headers,
                ...(bodyText !== undefined ? { body: bodyText } : {})
              })
              requestStartPerf.set(nextRequest, performance.now())
              requestMeta.set(nextRequest, {
                modelId: `${SUBQ_PROVIDER_ID}/${resolvedModelId}`,
                ...(event.sessionID ? { sessionId: event.sessionID } : {})
              })
              event.request = nextRequest
            }),
          { providerID: SUBQ_PROVIDER_ID }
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
          { providerID: SUBQ_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "retry",
          (event) =>
            Effect.sync(() => {
              const status = event.error.status
              if (status === 400 || status === 401 || status === 402 || status === 403) {
                event.decision = { retry: false }
                return
              }
              if (event.attempt <= 2 && (status === 429 || status === 502 || status === 503 || status === 504)) {
                event.decision = { retry: true, delay: status === 429 ? 1000 : 400 }
                return
              }
              event.decision = { retry: false }
            }),
          { providerID: SUBQ_PROVIDER_ID }
        )
      })
  })
