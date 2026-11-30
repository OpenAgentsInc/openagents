/**
 * OpenAgents Psionic Local Provider Effect Plugin for OpenCode v2 (`openagents.provider.psionic`).
 *
 * Uses `@opencode/plugin/effect` (`Plugin.define({ id, effect })`) to register the
 * `psionic` local inference provider backed by `psionic-inkling-serve` over loopback HTTP,
 * normalize Inkling 2 Mini sampling/reasoning parameters, strip unsupported multimodal parts,
 * and perform a single bounded restart-and-retry on loopback connection failures.
 */
import { Model, Plugin, Provider } from "@opencode/plugin/effect"
import { Money } from "@opencode/schema"
import { Effect } from "effect"

export const PSIONIC_PROVIDER_ID = "psionic"
export const DEFAULT_PSIONIC_MODEL_ID = "inkling-2-mini"

const PSIONIC_PLACEHOLDER_BASE_URL = "http://127.0.0.1:18794/v1"
const PSIONIC_ATTACHMENT_OMITTED_TEXT = "[Attachment omitted: local Inkling 2 Mini is text-only]"
const UNSUPPORTED_MEDIA_PART_TYPES = new Set([
  "image_url",
  "input_image",
  "image",
  "audio",
  "video"
])

export interface PsionicProviderPluginOptions {
  readonly ensureServerBaseUrl: () => Promise<string>
  readonly restartServer?: (() => Promise<string>) | undefined
  readonly getContextLimit: () => number
  readonly getReasoningEffort?: (() => "low" | "medium" | "high") | undefined
  readonly getModelDisplayName?: (() => string) | undefined
}

/**
 * Validates that a resolved Psionic server base URL targets loopback (`127.0.0.1` or `localhost`)
 * over plain HTTP, and returns the `/chat/completions` endpoint URL.
 */
export const resolvePsionicChatCompletionsUrl = (rawBaseUrl: string): string => {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, "")
  if (trimmed.length === 0) {
    throw new Error("Psionic provider requires a non-empty loopback base URL.")
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid Psionic loopback base URL: ${rawBaseUrl}`)
  }
  if (parsed.protocol !== "http:") {
    throw new Error(`Psionic provider only allows http:// loopback URLs (got ${parsed.protocol}).`)
  }
  const hostname = parsed.hostname.toLowerCase()
  if (hostname !== "127.0.0.1" && hostname !== "localhost") {
    throw new Error(
      `Psionic provider only allows loopback hosts (127.0.0.1 or localhost), got "${parsed.hostname}".`
    )
  }
  return trimmed.endsWith("/chat/completions") ? trimmed : `${trimmed}/chat/completions`
}

const isUnsupportedMediaPart = (part: unknown): boolean => {
  if (typeof part !== "object" || part === null || Array.isArray(part)) return false
  const record = part as Record<string, unknown>
  const type = typeof record["type"] === "string" ? record["type"].trim().toLowerCase() : ""
  if (UNSUPPORTED_MEDIA_PART_TYPES.has(type)) return true
  if ("image_url" in record && record["image_url"] !== undefined) return true
  return false
}

/**
 * Normalizes an OpenAI-compatible `/chat/completions` JSON payload for Inkling 2 Mini:
 * - Injects recommended sampling defaults (`temperature: 0.6`, `top_p: 0.95`, `top_k: 40`)
 *   unless `OA_PSIONIC_DETERMINISTIC=1` or the caller set a positive temperature.
 * - Injects `reasoning_effort` when unset.
 * - Replaces unsupported multimodal content parts with a text placeholder while preserving
 *   canonical message ordering, `reasoning_content`, and `is_error: true` on tool messages.
 */
export const normalizePsionicRequestBody = (
  bodyObj: Record<string, unknown>,
  options: {
    readonly reasoningEffort: "low" | "medium" | "high"
    readonly deterministic: boolean
  }
): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...bodyObj }

  const rawTemp = next["temperature"]
  const hasExplicitPositiveTemp =
    typeof rawTemp === "number" && Number.isFinite(rawTemp) && rawTemp > 0

  if (!options.deterministic && !hasExplicitPositiveTemp) {
    next["temperature"] = 0.6
    if (next["top_p"] === undefined) {
      next["top_p"] = 0.95
    }
    if (next["top_k"] === undefined) {
      next["top_k"] = 40
    }
  }

  if (next["reasoning_effort"] === undefined) {
    next["reasoning_effort"] = options.reasoningEffort
  }

  if (Array.isArray(next["messages"])) {
    let messagesChanged = false
    const sanitizedMessages = next["messages"].map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        return entry
      }
      const msg = entry as Record<string, unknown>
      if (!Array.isArray(msg["content"])) {
        return msg
      }
      let contentChanged = false
      const sanitizedContent = msg["content"].map((part) => {
        if (isUnsupportedMediaPart(part)) {
          contentChanged = true
          return {
            type: "text",
            text: PSIONIC_ATTACHMENT_OMITTED_TEXT
          }
        }
        return part
      })
      if (!contentChanged) {
        return msg
      }
      messagesChanged = true
      return {
        ...msg,
        content: sanitizedContent
      }
    })
    if (messagesChanged) {
      next["messages"] = sanitizedMessages
    }
  }

  return next
}

export const createPsionicProviderPlugin = (
  options: PsionicProviderPluginOptions
): Plugin.Plugin =>
  Plugin.define({
    id: "openagents.provider.psionic",
    effect: (ctx) =>
      Effect.gen(function* () {
        const providerID = Provider.ID.make(PSIONIC_PROVIDER_ID)
        const modelID = Model.ID.make(DEFAULT_PSIONIC_MODEL_ID)

        yield* ctx.provider.transform((editor) => {
          const contextLimit = Math.max(1024, Math.floor(options.getContextLimit()))
          const outputLimit = Math.min(8192, Math.floor(contextLimit / 4))
          const base = Model.Info.default(providerID, modelID)
          const model: Model.Info = {
            ...base,
            name: options.getModelDisplayName?.() ?? "Inkling 2 Mini (Local)",
            enabled: true,
            capabilities: {
              ...base.capabilities,
              tools: true,
              temperature: true,
              input: ["text"],
              output: ["text"]
            },
            compatibility: {
              reasoningField: "reasoning_content"
            },
            limit: {
              context: contextLimit,
              output: outputLimit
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

          editor.add({
            info: {
              ...Provider.Info.empty(providerID),
              name: "Psionic Local",
              activation: "enabled",
              package: "@opencode/ai/providers/openai-compatible",
              settings: {
                baseURL: PSIONIC_PLACEHOLDER_BASE_URL,
                apiKey: "psionic-local"
              }
            },
            models: [model]
          })
        })

        yield* ctx.session.hook(
          "http.request",
          (event) =>
            Effect.gen(function* () {
              const liveBaseUrl = yield* Effect.promise(() => options.ensureServerBaseUrl())
              const targetUrl = resolvePsionicChatCompletionsUrl(liveBaseUrl)

              const headers = new Headers(event.request.headers)
              headers.delete("authorization")
              headers.delete("content-length")
              headers.set("x-openagents-client", "opencode-v2-effect")

              let bodyText =
                event.request.method === "GET" || event.request.method === "HEAD"
                  ? undefined
                  : yield* Effect.promise(() => event.request.clone().text())

              if (bodyText !== undefined) {
                try {
                  const parsed = JSON.parse(bodyText) as unknown
                  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
                    const normalized = normalizePsionicRequestBody(
                      parsed as Record<string, unknown>,
                      {
                        reasoningEffort: options.getReasoningEffort?.() ?? "medium",
                        deterministic: process.env["OA_PSIONIC_DETERMINISTIC"] === "1"
                      }
                    )
                    bodyText = JSON.stringify(normalized)
                  }
                } catch {
                  // Leave non-JSON bodies untouched.
                }
              }

              event.request = new Request(targetUrl, {
                method: event.request.method,
                headers,
                ...(bodyText !== undefined ? { body: bodyText } : {})
              })
            }),
          { providerID: PSIONIC_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "retry",
          (event) =>
            Effect.gen(function* () {
              const status = event.error.status
              // Never retry HTTP 400 client/schema errors.
              if (status === 400) {
                event.decision = { retry: false }
                return
              }
              // OpenCode increments `attempt` before invoking the retry hook (initial try = 1,
              // first retry = 2, second retry = 3). Allow at most one restart-and-retry.
              if (event.attempt > 2) {
                event.decision = { retry: false }
                return
              }
              if (status === undefined || status === 502 || status === 503) {
                if (options.restartServer) {
                  const restarted = yield* Effect.promise(() =>
                    options
                      .restartServer!()
                      .then(() => true)
                      .catch(() => false)
                  )
                  if (!restarted) {
                    event.decision = { retry: false }
                    return
                  }
                }
                event.decision = { retry: true, delay: 250 }
                return
              }
              event.decision = { retry: false }
            }),
          { providerID: PSIONIC_PROVIDER_ID }
        )
      })
  })
