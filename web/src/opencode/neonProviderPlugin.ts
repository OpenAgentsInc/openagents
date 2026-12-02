/**
 * OpenAgents Gemini 4 Neon Effect Plugin for OpenCode v2 (`openagents.provider.neon`).
 *
 * Uses `@opencode/plugin/effect` (`Plugin.define({ id, effect })`) to register the
 * `openagents` provider backed by OpenAgents Cloud (`POST /api/v1/inference`, Vertex AI
 * Gemini 4 Neon), enforce server-verified WorkOS Bearer auth (refusing inference when
 * signed out), inject Neon coding instructions, and prevent retry loops on 401/402/403.
 */
import { Model, Plugin, Provider } from "@opencode/plugin/effect"
import { Effect } from "effect"
import {
  isUpstreamMalformedMediaError,
  sanitizeMultimodalMessages
} from "../shared/vertex-media.ts"
import {
  applyVertexThinkingConfig,
  createVertexThoughtSseTransformStream,
  filterReplayedThoughtSignatures,
  isDirectVertexInferenceUrl,
  mapReasoningEffortToVertexLevel,
  rewriteVertexThoughtJsonPayload
} from "../shared/vertex-thoughts.ts"
import { isTransientNeonError } from "./oaHarnessCore.ts"
import {
  wrapPsionicResponseForTelemetry,
  type PsionicTurnTelemetry
} from "./psionicProviderPlugin.ts"

export const OPENAGENTS_PROVIDER_ID = "openagents"
export const DEFAULT_NEON_MODEL_ID = "google/gemini-4-neon"

export interface NeonProviderModelSpec {
  readonly id: string
  readonly name: string
  readonly contextLimit: number
  readonly outputLimit: number
}

export const OPENAGENTS_NEON_MODELS: ReadonlyArray<NeonProviderModelSpec> = [
  {
    id: "google/gemini-4-neon",
    name: "Gemini 4 Neon",
    contextLimit: 1_000_000,
    outputLimit: 65_536
  },
  {
    id: "google/gemini-4-carbon",
    name: "Gemini 4 Carbon",
    contextLimit: 1_000_000,
    outputLimit: 65_536
  },
  {
    id: "google/gemini-4-hydrogen",
    name: "Gemini 4 Hydrogen",
    contextLimit: 1_000_000,
    outputLimit: 65_536
  },
  {
    id: "google/gemini-4-argon",
    name: "Gemini 4 Argon",
    contextLimit: 1_000_000,
    outputLimit: 65_536
  },
  {
    id: "google/gemini-3.8-flash",
    name: "Gemini 3.8 Flash",
    contextLimit: 1_000_000,
    outputLimit: 65_536
  }
]

export interface NeonProviderPluginOptions {
  /** Base OpenAgents API origin (e.g. `https://openagents.com` or `http://127.0.0.1:7024`). */
  readonly getApiOrigin: () => string
  /**
   * Returns the active authorization header value (`Bearer oa_at_...` or `Nostr ...`),
   * or `null` when signed out. When `requireAuth` is true (default), returning `null`
   * strictly refuses outbound inference.
   */
  readonly getAuthHeader: () => string | null
  /**
   * Optional async auth header refresher invoked proactively before each HTTP request
   * (`force: false`) and reactively once on HTTP 401 (`force: true`) to self-heal
   * expiring short-lived OAuth / Vertex ADC tokens during long multi-step turns.
   */
  readonly refreshAuthHeader?:
    | ((opts: { readonly force: boolean }) => Promise<string | null> | string | null)
    | undefined
  /** Enforce authentication before any inference request is sent (default: true). */
  readonly requireAuth?: boolean | undefined
  /** Optional dynamic pinned context appended to system instructions (used by Cloud sessions). */
  readonly getPinnedContext?: (() => string) | undefined
  /** Optional explicit inference endpoint override (defaults to `${apiOrigin}/api/v1/inference`). */
  readonly getInferenceUrl?: (() => string) | undefined
  /**
   * Inject the minimal fallback system notice when the full `openagents.worker.harness` plugin
   * is disabled (default: true when used standalone; `OpenAgentsEngine` sets false when harness is enabled).
   */
  readonly includeDefaultSystemNotice?: boolean | undefined
  /** Optional per-request HTTP TTFT/decode telemetry listener for message footers & diagnostics. */
  readonly onTelemetry?: ((telemetry: PsionicTurnTelemetry) => void) | undefined
}

export const resolveInferenceEndpointUrl = (
  apiOrigin: string,
  explicitUrl?: string | undefined
): string => {
  const override = explicitUrl?.trim() ?? ""
  if (override.length > 0) return override
  const trimmed = apiOrigin.trim().replace(/\/+$/, "")
  const base = trimmed.length > 0 ? trimmed : "https://openagents.com"
  return base.endsWith("/api/v1/inference") ? base : `${base}/api/v1/inference`
}

export const buildOpenAgentsSystemNotice = (opts?: {
  readonly pinnedContext?: string | undefined
}): string => {
  const sections: Array<string> = [
    "# OpenAgents Runtime",
    "You are running inside OpenAgents powered by Gemini 4 Neon.",
    "- Answer conversational greetings or general questions directly without tools unless workspace inspection is needed.",
    "- Keep exploration tightly bounded to the target files and direct callers/tests needed for the task.",
    "- Never display third-party or retired product branding; refer to the workspace as OpenAgents."
  ]
  const pinned = opts?.pinnedContext?.trim() ?? ""
  if (pinned.length > 0) {
    sections.push("", "# Pinned Workspace Context", pinned)
  }
  return sections.join("\n")
}

export const createNeonProviderPlugin = (options: NeonProviderPluginOptions): Plugin.Plugin => {
  const requireAuth = options.requireAuth !== false

  return Plugin.define({
    id: "openagents.provider.neon",
    effect: (ctx) =>
      Effect.gen(function* () {
        const providerID = Provider.ID.make(OPENAGENTS_PROVIDER_ID)
        const models = OPENAGENTS_NEON_MODELS.map((spec) => {
          const base = Model.Info.default(providerID, Model.ID.make(spec.id))
          return {
            ...base,
            name: spec.name,
            enabled: true,
            capabilities: {
              ...base.capabilities,
              tools: true,
              input: ["text", "image"] as const,
              output: ["text"] as const
            },
            limit: {
              context: spec.contextLimit,
              output: spec.outputLimit
            }
          }
        })

        yield* ctx.provider.transform((editor) => {
          const endpointUrl = resolveInferenceEndpointUrl(
            options.getApiOrigin(),
            options.getInferenceUrl?.()
          )
          editor.add({
            info: {
              ...Provider.Info.empty(providerID),
              name: "OpenAgents Cloud",
              activation: "enabled",
              package: "@opencode/ai/providers/openai-compatible",
              settings: {
                baseURL: endpointUrl,
                // Placeholder satisfies provider activation; live WorkOS auth is injected in http.request.
                apiKey: "openagents-session-managed"
              }
            },
            models
          })
        })

        yield* ctx.model.transform((editor) => {
          editor.default.set(OPENAGENTS_PROVIDER_ID, DEFAULT_NEON_MODEL_ID)
        })

        if (options.includeDefaultSystemNotice !== false) {
          yield* ctx.session.hook(
            "context",
            (event) =>
              Effect.sync(() => {
                const notice = buildOpenAgentsSystemNotice({
                  pinnedContext: options.getPinnedContext?.()
                })
                event.system.push({ type: "text", text: notice })
              }),
            { providerID: OPENAGENTS_PROVIDER_ID }
          )
        }

        const outgoingJsonBodies = new WeakMap<Request, string>()
        const requestTimingMeta = new WeakMap<
          Request,
          {
            readonly startPerfMs: number
            readonly modelId?: string | undefined
            readonly thinkingLevel?: string | undefined
            readonly sessionId?: string | undefined
          }
        >()

        yield* ctx.session.hook(
          "http.request",
          (event) =>
            Effect.gen(function* () {
              let authHeader = ""
              if (options.refreshAuthHeader) {
                const refreshed = yield* Effect.promise(() =>
                  Promise.resolve(options.refreshAuthHeader!({ force: false })).catch(() => null)
                )
                authHeader = refreshed?.trim() ?? ""
              }
              if (authHeader.length === 0) {
                authHeader = options.getAuthHeader()?.trim() ?? ""
              }
              if (requireAuth && authHeader.length === 0) {
                return yield* Effect.die(
                  new Error("Sign in to OpenAgents to run Gemini 4 Neon inference.")
                )
              }

              const targetUrl = resolveInferenceEndpointUrl(
                options.getApiOrigin(),
                options.getInferenceUrl?.()
              )
              const headers = new Headers(event.request.headers)
              if (authHeader.length > 0) {
                headers.set("authorization", authHeader)
              } else {
                headers.delete("authorization")
              }
              headers.set("x-openagents-client", "opencode-v2-effect")

              let bodyText =
                event.request.method === "GET" || event.request.method === "HEAD"
                  ? undefined
                  : yield* Effect.promise(() => event.request.clone().text())

              let requestedModelId: string | undefined
              let resolvedThinkingLevel: string | undefined
              // Always sanitize malformed/truncated inline media AND filter/replay lineage-tagged
              // Gemini `thought_signature`s pre-flight across BOTH direct Vertex AI (Cloud Sandbox)
              // and /api/v1/inference (Desktop/Mobile/Web) (#14253).
              if (bodyText !== undefined) {
                try {
                  const parsed = JSON.parse(bodyText) as unknown
                  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
                    const bodyObj = parsed as Record<string, unknown>
                    if (typeof bodyObj["model"] === "string" && bodyObj["model"].trim().length > 0) {
                      requestedModelId = bodyObj["model"].trim()
                    }
                    resolvedThinkingLevel =
                      mapReasoningEffortToVertexLevel(bodyObj["reasoning_effort"]) ?? "MEDIUM"
                    let changed = false
                    if (isDirectVertexInferenceUrl(targetUrl)) {
                      applyVertexThinkingConfig(bodyObj, bodyObj)
                      if (bodyObj["stream"] === true) {
                        const existingOpts =
                          typeof bodyObj["stream_options"] === "object" &&
                          bodyObj["stream_options"] !== null &&
                          !Array.isArray(bodyObj["stream_options"])
                            ? (bodyObj["stream_options"] as Record<string, unknown>)
                            : {}
                        if (existingOpts["include_usage"] !== true) {
                          bodyObj["stream_options"] = {
                            ...existingOpts,
                            include_usage: true
                          }
                        }
                      }
                      changed = true
                    } else if (Array.isArray(bodyObj["messages"])) {
                      const sigFiltered = filterReplayedThoughtSignatures(bodyObj["messages"], {
                        targetModelId: requestedModelId,
                        allowGoogleSignatures: true
                      })
                      const sanitized = sanitizeMultimodalMessages(sigFiltered.messages)
                      if (sigFiltered.mutated || sanitized.mutated) {
                        bodyObj["messages"] = sanitized.messages
                        changed = true
                      }
                    }
                    if (Array.isArray(bodyObj["tools"]) && bodyObj["tools"].length > 1) {
                      const rawTools = bodyObj["tools"] as ReadonlyArray<unknown>
                      const toolNameOf = (item: unknown): string => {
                        if (typeof item !== "object" || item === null || Array.isArray(item)) return ""
                        const rec = item as Record<string, unknown>
                        const fn = rec["function"]
                        if (typeof fn === "object" && fn !== null && !Array.isArray(fn)) {
                          const fnName = (fn as Record<string, unknown>)["name"]
                          if (typeof fnName === "string") return fnName
                        }
                        return typeof rec["name"] === "string" ? rec["name"] : ""
                      }
                      const sortedTools = [...rawTools].sort((a, b) =>
                        toolNameOf(a).localeCompare(toolNameOf(b))
                      )
                      let orderChanged = false
                      for (let i = 0; i < rawTools.length; i += 1) {
                        if (rawTools[i] !== sortedTools[i]) {
                          orderChanged = true
                          break
                        }
                      }
                      if (orderChanged) {
                        bodyObj["tools"] = sortedTools
                        changed = true
                      }
                    }
                    if (changed) {
                      bodyText = JSON.stringify(bodyObj)
                    }
                  }
                } catch {
                  // leave non-JSON bodies untouched
                }
              }

              const nextRequest = new Request(targetUrl, {
                method: event.request.method,
                headers,
                ...(bodyText !== undefined ? { body: bodyText } : {})
              })
              if (bodyText !== undefined) {
                outgoingJsonBodies.set(nextRequest, bodyText)
              }
              requestTimingMeta.set(nextRequest, {
                startPerfMs: performance.now(),
                ...(requestedModelId ? { modelId: requestedModelId } : {}),
                ...(resolvedThinkingLevel ? { thinkingLevel: resolvedThinkingLevel } : {}),
                ...(event.sessionID ? { sessionId: event.sessionID } : {})
              })
              event.request = nextRequest
            }),
          { providerID: OPENAGENTS_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "http.response",
          (event) =>
            Effect.gen(function* () {
              // Reactive self-healing on HTTP 401 (e.g. GCE metadata / Vertex ADC access token
              // expiring mid-turn during a long reasoning/tool step): force-refresh the auth
              // header and replay the request once transparently.
              if (event.response.status === 401 && options.refreshAuthHeader) {
                const freshHeader =
                  (
                    yield* Effect.promise(() =>
                      Promise.resolve(options.refreshAuthHeader!({ force: true })).catch(() => null)
                    )
                  )?.trim() ?? ""
                if (freshHeader.length > 0) {
                  const retryHeaders = new Headers(event.request.headers)
                  retryHeaders.set("authorization", freshHeader)
                  retryHeaders.delete("content-length")
                  const origBodyText = outgoingJsonBodies.get(event.request)
                  yield* Effect.promise(() =>
                    Promise.resolve(event.response.body?.cancel().catch(() => undefined))
                  )
                  const retried = yield* Effect.promise(() =>
                    fetch(event.request.url, {
                      method: event.request.method,
                      headers: retryHeaders,
                      ...(origBodyText !== undefined ? { body: origBodyText } : {})
                    })
                  )
                  event.response = retried
                }
              }

              // Reactive self-healing on HTTP 400 malformed/corrupted media errors:
              // strip inline media from the outgoing request and retry once transparently
              // so a single broken image/PDF never crashes or poisons a running session.
              if (event.response.status === 400) {
                const origBodyText = outgoingJsonBodies.get(event.request)
                if (origBodyText !== undefined) {
                  const errText = yield* Effect.promise(() =>
                    event.response.clone().text().catch(() => "")
                  )
                  if (isUpstreamMalformedMediaError(400, errText)) {
                    try {
                      const parsed = JSON.parse(origBodyText) as unknown
                      if (
                        typeof parsed === "object" &&
                        parsed !== null &&
                        !Array.isArray(parsed) &&
                        Array.isArray((parsed as Record<string, unknown>)["messages"])
                      ) {
                        const bodyObj = parsed as Record<string, unknown>
                        const stripped = sanitizeMultimodalMessages(
                          bodyObj["messages"] as ReadonlyArray<unknown>,
                          {
                            stripAllInlineMedia: true,
                            stripReason:
                              "upstream model could not decode inline attachment (malformed or corrupted file)"
                          }
                        )
                        if (stripped.mutated) {
                          const retryHeaders = new Headers(event.request.headers)
                          retryHeaders.delete("content-length")
                          const retried = yield* Effect.promise(() =>
                            fetch(event.request.url, {
                              method: event.request.method,
                              headers: retryHeaders,
                              body: JSON.stringify({
                                ...bodyObj,
                                messages: stripped.messages
                              })
                            })
                          )
                          event.response = retried
                        }
                      }
                    } catch {
                      // leave original error response if retry parsing fails
                    }
                  }
                }
              }

              if (!event.response.ok) return
              const timingMeta = requestTimingMeta.get(event.request)
              const wrapForTelemetry = (resp: Response): Response => {
                if (!options.onTelemetry || !resp.ok || !resp.body) return resp
                return wrapPsionicResponseForTelemetry(resp, {
                  startPerfMs: timingMeta?.startPerfMs ?? performance.now(),
                  isDsparkActive: () => false,
                  onTelemetry: options.onTelemetry,
                  emitInitialPrefill: false,
                  emitFallbackWithoutUsage: true,
                  ...(timingMeta?.modelId ? { modelId: timingMeta.modelId } : {}),
                  ...(timingMeta?.sessionId ? { sessionId: timingMeta.sessionId } : {})
                })
              }

              const rewriteOpts = {
                ...(timingMeta?.modelId ? { modelId: timingMeta.modelId } : {}),
                ...(timingMeta?.thinkingLevel ? { thinkingLevel: timingMeta.thinkingLevel } : {}),
                encodeClientLineageEnvelope: true
              }
              const contentType = (event.response.headers.get("content-type") ?? "").toLowerCase()
              if (contentType.includes("text/event-stream") && event.response.body) {
                const transformed = event.response.body.pipeThrough(
                  createVertexThoughtSseTransformStream(rewriteOpts)
                )
                event.response = wrapForTelemetry(
                  new Response(transformed, {
                    status: event.response.status,
                    statusText: event.response.statusText,
                    headers: event.response.headers
                  })
                )
                return
              }
              if (contentType.includes("application/json")) {
                const raw = yield* Effect.promise(() => event.response.text())
                const rewritten = rewriteVertexThoughtJsonPayload(raw, rewriteOpts)
                const headers = new Headers(event.response.headers)
                headers.delete("content-length")
                event.response = wrapForTelemetry(
                  new Response(rewritten, {
                    status: event.response.status,
                    statusText: event.response.statusText,
                    headers
                  })
                )
                return
              }
              event.response = wrapForTelemetry(event.response)
            }),
          { providerID: OPENAGENTS_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "retry",
          (event) =>
            Effect.sync(() => {
              const status = event.error.status
              const errMsg = "message" in event.error && typeof event.error.message === "string" ? event.error.message : ""
              // Never spin retries on unauthenticated, insufficient credit, or forbidden responses.
              if (status === 401 || status === 402 || status === 403) {
                event.decision = { retry: false }
                return
              }
              if (event.attempt >= 4) {
                event.decision = { retry: false }
                return
              }
              if (isTransientNeonError(status, errMsg)) {
                const backoffMs = Math.min(8000, 500 * Math.pow(2, Math.max(0, event.attempt - 1)))
                event.decision = { retry: true, delay: backoffMs }
              }
            }),
          { providerID: OPENAGENTS_PROVIDER_ID }
        )
      })
  })
}
