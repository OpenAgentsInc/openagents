/**
 * Generic OpenAI-compatible BYOK provider Effect plugin factory for OpenCode v2.
 *
 * Eliminates per-provider boilerplate by turning any `ByokProviderDescriptor` into
 * a full `@opencode/plugin/effect` provider with dynamic API key/URL injection,
 * foreign Google `thoughtSignature` stripping, fail-fast HTTP 400/401/403 vs
 * retryable 429/5xx handling, and streaming tok/s telemetry.
 */
import type { ByokProviderDescriptor } from "@openagentsinc/shared/provider-descriptors.ts"
import { stripForeignGoogleThoughtSignatures } from "@openagentsinc/shared/vertex-thoughts.ts"
import { Model, Plugin, Provider } from "@opencode/plugin/effect"
import { Money } from "@opencode/schema"
import { Effect } from "effect"
import {
  wrapPsionicResponseForTelemetry,
  type PsionicTurnTelemetry
} from "../psionicProviderPlugin.ts"

export interface DescriptorProviderRuntimeConfig {
  readonly getApiKey?: () => string | null | Promise<string | null>
  readonly getBaseUrl?: () => string | undefined
  readonly onTelemetry?: (telemetry: PsionicTurnTelemetry) => void
}

export function classifyDescriptorHttpError(status: number): "fail_fast" | "retryable" {
  if (status === 400 || status === 401 || status === 403 || status === 404 || status === 422) {
    return "fail_fast"
  }
  return "retryable"
}

export function normalizeDescriptorBaseUrl(rawUrl: string | undefined, fallback: string): string {
  return (rawUrl?.trim() || fallback).trim().replace(/\/+$/, "")
}

export function createDescriptorProviderPlugin(
  descriptor: ByokProviderDescriptor,
  options: DescriptorProviderRuntimeConfig = {}
) {
  const pluginId = `openagents.provider.${descriptor.providerId}`
  const providerID = Provider.ID.make(descriptor.providerId)
  const placeholderKey = `oa-${descriptor.providerId}-placeholder`

  return Plugin.define({
    id: pluginId,
    effect: (ctx) =>
      Effect.gen(function* () {
        const requestStartPerf = new WeakMap<Request, number>()
        const requestMeta = new WeakMap<Request, { readonly modelId: string; readonly sessionId?: string }>()

        yield* ctx.provider.transform((editor) => {
          const baseUrl = normalizeDescriptorBaseUrl(options.getBaseUrl?.(), descriptor.defaultBaseUrl)
          const models: Array<Model.Info> = descriptor.models.map((spec) => {
            const modelID = Model.ID.make(spec.id)
            const base = Model.Info.default(providerID, modelID)
            const supportsImage = spec.inputModalities.includes("image")
            return {
              ...base,
              name: spec.label,
              enabled: true,
              capabilities: {
                ...base.capabilities,
                tools: spec.supportsTools,
                temperature: true,
                input: supportsImage ? ["text", "image"] : ["text"],
                output: ["text"]
              },
              ...(spec.reasoningMode === "reasoning_content"
                ? { compatibility: { reasoningField: "reasoning_content" as const } }
                : {}),
              limit: {
                context: spec.contextWindow,
                output: spec.maxOutputTokens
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
              name: descriptor.displayName,
              activation: "enabled",
              package: "@opencode/ai/providers/openai-compatible",
              settings: {
                baseURL: baseUrl,
                apiKey: placeholderKey
              }
            },
            models
          })
        })

        yield* ctx.session.hook(
          "http.request",
          (event) =>
            Effect.gen(function* () {
              const resolvedRaw = options.getApiKey
                ? yield* Effect.promise(() => Promise.resolve(options.getApiKey!()))
                : undefined
              let apiKey = (resolvedRaw ?? "").trim()
              if (apiKey.length === 0) {
                for (const envVar of descriptor.envVars) {
                  const val = process.env[envVar]?.trim() ?? ""
                  if (val.length > 0) {
                    apiKey = val
                    break
                  }
                }
              }
              if (descriptor.authKind === "bearer_key" && apiKey.length === 0) {
                return yield* Effect.die(
                  new Error(
                    `${descriptor.displayName} API key is not configured. Add your API key in Settings → ${descriptor.displayName}.`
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
                  // preserve non-JSON bodies
                }
              }

              const baseUrl = normalizeDescriptorBaseUrl(options.getBaseUrl?.(), descriptor.defaultBaseUrl)
              const targetUrl = `${baseUrl}/chat/completions`
              const headers = new Headers(event.request.headers)
              headers.delete("content-length")
              if (apiKey.length > 0) {
                headers.set(
                  "authorization",
                  apiKey.toLowerCase().startsWith("bearer ") ? apiKey : `Bearer ${apiKey}`
                )
              }
              if (parsedBody?.["stream"] === true) {
                headers.set("accept", "text/event-stream")
              }
              if (bodyText !== undefined && !headers.has("content-type")) {
                headers.set("content-type", "application/json")
              }

              let logicalModelId = descriptor.models[0]?.optionId ?? `${descriptor.providerId}/default`
              if (parsedBody !== null) {
                if (Array.isArray(parsedBody["messages"])) {
                  parsedBody["messages"] = stripForeignGoogleThoughtSignatures(parsedBody["messages"])
                }
                const rawModel =
                  typeof parsedBody["model"] === "string" ? parsedBody["model"].trim() : ""
                if (rawModel.length > 0) {
                  logicalModelId = rawModel.startsWith(`${descriptor.providerId}/`)
                    ? rawModel
                    : `${descriptor.providerId}/${rawModel}`
                }
                bodyText = JSON.stringify(parsedBody)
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
          { providerID: descriptor.providerId }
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
          { providerID: descriptor.providerId }
        )
      })
  })
}
