/**
 * OpenAgents Gemini 4 Neon Effect Plugin for OpenCode v2 (`openagents.provider.neon`).
 *
 * Uses `@opencode/plugin/effect` (`Plugin.define({ id, effect })`) to register the
 * `openagents` provider backed by OpenAgents Cloud (`POST /api/v1/inference`, Vertex AI
 * Gemini 4 Neon), enforce server-verified WorkOS Bearer auth (refusing inference when
 * signed out), inject Neon coding instructions, and prevent retry loops on 401/402/403.
 */
import { promisify } from "node:util"
import zlib from "node:zlib"
import {
  CORE_PLUGIN_IDS,
  resolveActiveCorePluginIds
} from "@openagentsinc/shared/core-plugin-catalog.ts"
import { Model, Plugin, Provider } from "./engine/pluginContract.ts"
import { Effect, Option, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { recordNonFatalError, recordNonFatalErrorEffect } from "@openagentsinc/shared/error-format.ts"
import { stripEmptyWireToolsAndSystemInBody } from "./providers/wireToolSanitizer.ts"
import {
  isUpstreamMalformedMediaError,
  sanitizeMultimodalMessages
} from "@openagentsinc/shared/vertex-media.ts"
import {
  applyVertexThinkingConfig,
  createVertexThoughtSseTransformStream,
  filterReplayedThoughtSignatures,
  isDirectVertexInferenceUrl,
  mapReasoningEffortToVertexLevel,
  rewriteVertexThoughtJsonPayload
} from "@openagentsinc/shared/vertex-thoughts.ts"
import {
  canonicalizeOpenAiToolsForPrefix,
  createStreamLoopGuardTransformStream,
  deriveStableSessionCacheSalt,
  isTransientNeonError,
  normalizeQwen4MessagesForPrefix
} from "./oaHarnessCore.ts"
import {
  wrapProviderResponseForTelemetry as wrapPsionicResponseForTelemetry,
  type ProviderTurnTelemetry as PsionicTurnTelemetry
} from "./providers/openAiCompatiblePlugin.ts"
import {
  extractQwen4ToolParamTypes,
  wrapPsionicQwen4ResponseForToolCalls,
  type PsionicQwen4SseStatus,
  type Qwen4ToolParamSchemaMap
} from "./providers/qwen4XmlToolCalls.ts"

export const OPENAGENTS_PROVIDER_ID = "openagents"
export const DEFAULT_NEON_MODEL_ID = "google/gemini-4-neon"
export const SESSION_EXPIRED_ERROR_MESSAGE = "Your session expired. Log in again."
export const MIN_INFERENCE_COMPRESS_BYTES = 32 * 1024
export const SYNC_INFERENCE_COMPRESS_MAX_BYTES = 4 * 1024 * 1024
/**
 * Base64-encoded compressed media (JPEG/PNG/PDF) has ~6 bits/byte entropy in UTF-8 and only
 * shrinks to ~0.753x under Zstd Huffman coding while costing client+gateway CPU. Require at least
 * 28% wire reduction (`<= 0.72` ratio) so base64-heavy attachments bypass compression automatically.
 */
export const MAX_INFERENCE_COMPRESS_RATIO = 0.72

export type InferenceRequestEncoding = "identity" | "zstd" | "gzip"

export interface EncodedInferencePayload {
  readonly body: string | Uint8Array
  readonly encoding: InferenceRequestEncoding
  readonly rawBytes: number
  readonly wireBytes: number
  readonly compressMs: number
}

const executeStreamingHttpRetry = (
  url: string,
  method: string,
  headers: Headers,
  body?: BodyInit | undefined
): Effect.Effect<Response> =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    let req = HttpClientRequest.make(
      method.toUpperCase() as "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS"
    )(url)
    headers.forEach((value, key) => {
      req = HttpClientRequest.setHeader(req, key, value)
    })
    if (body !== undefined) {
      if (typeof body === "string") {
        const ct = headers.get("content-type") ?? "application/json"
        req = HttpClientRequest.bodyText(req, body, ct)
      } else if (body instanceof Uint8Array) {
        const ct = headers.get("content-type") ?? "application/octet-stream"
        req = HttpClientRequest.bodyUint8Array(req, body, ct)
      } else if (body instanceof ArrayBuffer) {
        const ct = headers.get("content-type") ?? "application/octet-stream"
        req = HttpClientRequest.bodyUint8Array(req, new Uint8Array(body), ct)
      }
    }
    const res = yield* http
      .execute(req)
      .pipe(Effect.provideService(HttpClient.TracerPropagationEnabled, false))
    const webOpt = HttpClientResponse.toWeb(res)
    if (Option.isSome(webOpt)) {
      return webOpt.value
    }
    const webHeaders = new Headers()
    for (const [k, v] of Object.entries(res.headers)) {
      if (typeof v === "string") webHeaders.set(k, v)
    }
    const readable = Stream.toReadableStream(res.stream)
    return new Response(readable, { status: res.status, headers: webHeaders })
  }).pipe(Effect.provide(FetchHttpClient.layer), Effect.orDie)

const zstdCompressAsync =
  typeof zlib.zstdCompress === "function" ? promisify(zlib.zstdCompress) : null
const gzipCompressAsync = promisify(zlib.gzip)

export const encodeOutboundInferencePayload = async (
  bodyText: string,
  opts?: {
    readonly minBytes?: number | undefined
    readonly syncMaxBytes?: number | undefined
    readonly maxCompressRatio?: number | undefined
    readonly forceGzipFallback?: boolean | undefined
  }
): Promise<EncodedInferencePayload> => {
  const minBytes = Math.max(0, Math.floor(opts?.minBytes ?? MIN_INFERENCE_COMPRESS_BYTES))
  const syncMaxBytes = Math.max(
    minBytes,
    Math.floor(opts?.syncMaxBytes ?? SYNC_INFERENCE_COMPRESS_MAX_BYTES)
  )
  const maxRatio = opts?.maxCompressRatio ?? MAX_INFERENCE_COMPRESS_RATIO
  const rawBytes = Buffer.byteLength(bodyText, "utf8")
  if (rawBytes < minBytes) {
    return {
      body: bodyText,
      encoding: "identity",
      rawBytes,
      wireBytes: rawBytes,
      compressMs: 0
    }
  }

  const rawBuf = Buffer.from(bodyText, "utf8")
  const t0 = performance.now()
  let compressed: Buffer
  let chosenEncoding: InferenceRequestEncoding
  const useZstd =
    !opts?.forceGzipFallback &&
    typeof zlib.zstdCompressSync === "function" &&
    zstdCompressAsync !== null

  if (useZstd) {
    const zstdOpts: zlib.ZstdOptions = {
      params: {
        [zlib.constants.ZSTD_c_compressionLevel]: 3,
        [zlib.constants.ZSTD_c_checksumFlag]: 1
      }
    }
    compressed =
      rawBytes <= syncMaxBytes
        ? zlib.zstdCompressSync(rawBuf, zstdOpts)
        : await zstdCompressAsync(rawBuf, zstdOpts)
    chosenEncoding = "zstd"
  } else {
    const gzipOpts: zlib.ZlibOptions = { level: 1 }
    compressed =
      rawBytes <= syncMaxBytes
        ? zlib.gzipSync(rawBuf, gzipOpts)
        : await gzipCompressAsync(rawBuf, gzipOpts)
    chosenEncoding = "gzip"
  }

  const compressMs = Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
  if (compressed.byteLength >= rawBytes || compressed.byteLength > rawBytes * maxRatio) {
    return {
      body: bodyText,
      encoding: "identity",
      rawBytes,
      wireBytes: rawBytes,
      compressMs
    }
  }

  return {
    body: new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength),
    encoding: chosenEncoding,
    rawBytes,
    wireBytes: compressed.byteLength,
    compressMs
  }
}

const isLoopbackInferenceUrl = (rawUrl: string): boolean => {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase()
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]"
  } catch {
    return false
  }
}

const isUnsupportedRequestCompressionError = (status: number, errText: string): boolean => {
  if (status === 415) return true
  if (status !== 400) return false
  const lower = errText.toLowerCase()
  return (
    lower.includes("invalid_json") ||
    lower.includes("not json") ||
    lower.includes("unsupported_encoding") ||
    lower.includes("invalid_encoding") ||
    lower.includes("content-encoding")
  )
}

export const CONFIDENTIAL_QWEN4_MODEL_ID = "confidential/psionic-qwen4" as const

export const isConfidentialQwen4ModelId = (rawModelId: string | undefined | null): boolean => {
  const clean = (rawModelId ?? "").trim().toLowerCase()
  return (
    clean === CONFIDENTIAL_QWEN4_MODEL_ID ||
    clean === "confidential/psionic-qwen4-35b-a3b" ||
    clean === "psionic-qwen4"
  )
}

export interface NeonProviderModelSpec {
  readonly id: string
  readonly name: string
  readonly contextLimit: number
  readonly outputLimit: number
  readonly inputModalities?: ReadonlyArray<"text" | "image" | "pdf"> | undefined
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
    id: "google/gemini-helium",
    name: "Gemini Helium",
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
  },
  {
    id: CONFIDENTIAL_QWEN4_MODEL_ID,
    name: "Psionic Qwen 4 Abliterated",
    contextLimit: 1_048_576,
    outputLimit: 16_384,
    inputModalities: ["text"]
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
   * Optional active organization/team ID whose credit pool should fund hosted inference
   * via the `X-OpenAgents-Team-Id` header. Returns `null` for personal billing.
   */
  readonly getBillingTeamId?: (() => string | null) | undefined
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
  readonly enabledPlugins?: ReadonlyArray<string> | undefined
  readonly disabledPlugins?: ReadonlyArray<string> | undefined
  readonly disableAllDefaults?: boolean | undefined
  readonly bareModel?: boolean | undefined
  readonly getActiveCorePluginIds?: (() => ReadonlySet<string>) | undefined
  /** Optional per-request HTTP TTFT/decode telemetry listener for message footers & diagnostics. */
  readonly onTelemetry?: ((telemetry: PsionicTurnTelemetry) => void) | undefined
  /** Optional live SSE `: oa-status` progress callback (e.g. Confidential Cloud Psionic Qwen 4 prefill status). */
  readonly onTurnStatus?:
    | ((status: PsionicQwen4SseStatus & { readonly sessionId?: string | undefined }) => void)
    | undefined
  /** Compress outbound `/api/v1/inference` JSON payloads `>= minCompressBytes` with Zstd level 3 (default: true). */
  readonly enableRequestCompression?: boolean | undefined
  /** Minimum UTF-8 payload byte threshold before applying Zstd compression (default: 32 KiB). */
  readonly minCompressBytes?: number | undefined
  /** Preserve & filter model-lineage tagged Gemini `thought_signature`s across turns (default: true, #14253). */
  readonly preserveThoughtSignatures?: boolean | undefined
  /** Abort degenerate repeating SSE completions and JSON tool-argument loops mid-stream (default: true). */
  readonly enableStreamLoopGuard?: boolean | undefined
  /** Listener invoked when `createStreamLoopGuardTransformStream` aborts a runaway stream. */
  readonly onStreamLoopAborted?:
    | ((info: {
        readonly sessionId?: string | undefined
        readonly reason: string
        readonly channel: "text" | "tool_json"
      }) => void)
    | undefined
  /** Live stream phase callback (`no_output` | `thinking` | `tool_call` | `streaming`) used by `IdleModelSamplePreempter`. */
  readonly onStreamPhaseChange?:
    | ((
        sessionId: string | undefined,
        phase: "no_output" | "thinking" | "tool_call" | "streaming"
      ) => void)
    | undefined
  /** Registers/clears per-session active HTTP stream canceller for `< 250 ms` mid-thinking user steer preemption. */
  readonly registerActiveStreamCanceller?:
    | ((sessionId: string, cancel: (() => void) | null) => void)
    | undefined
  /**
   * Invoked when an OpenAgents Cloud inference request cannot recover authentication
   * (HTTP 401 after a forced refresh attempt, or missing auth after a proactive refresh failure).
   */
  readonly onAuthLost?:
    | ((info: {
        readonly sessionId?: string | undefined
        readonly status: number
        readonly reason: string
      }) => void)
    | undefined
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
          const isConfQwen4 = isConfidentialQwen4ModelId(spec.id)
          return {
            ...base,
            name: spec.name,
            enabled: true,
            capabilities: {
              ...base.capabilities,
              ...(isConfQwen4 ? { reasoning: true, temperature: true } : {}),
              tools: true,
              input: spec.inputModalities ?? (["text", "image", "pdf"] as const),
              output: ["text"] as const
            },
            ...(isConfQwen4
              ? {
                  compatibility: {
                    reasoningField: "reasoning_content" as const,
                    supportsEffortUpdates: true
                  }
                }
              : {}),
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
              package: "openai-compatible",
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
                const activeSet = options.getActiveCorePluginIds
                  ? options.getActiveCorePluginIds()
                  : resolveActiveCorePluginIds({
                      enabledPlugins: options.enabledPlugins,
                      disabledPlugins: options.disabledPlugins,
                      disableAllDefaults: options.disableAllDefaults,
                      bareModel: options.bareModel
                    })
                if (!activeSet.has(CORE_PLUGIN_IDS.persona)) {
                  return
                }
                const notice = buildOpenAgentsSystemNotice({
                  pinnedContext: activeSet.has(CORE_PLUGIN_IDS.projectInstructions)
                    ? options.getPinnedContext?.()
                    : undefined
                })
                event.system.push({ type: "text", text: notice })
              }),
            { providerID: OPENAGENTS_PROVIDER_ID }
          )
        }

        const outgoingJsonBodies = new WeakMap<Request, string>()
        const unsupportedCompressionTargets = new Set<string>()
        const requestTimingMeta = new WeakMap<
          Request,
          {
            readonly startPerfMs: number
            readonly modelId?: string | undefined
            readonly thinkingLevel?: string | undefined
            readonly sessionId?: string | undefined
            readonly toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
            readonly abortController: AbortController
            requestRawBytes?: number | undefined
            requestWireBytes?: number | undefined
            requestEncoding?: InferenceRequestEncoding | undefined
            compressMs?: number | undefined
          }
        >()

        yield* ctx.session.hook(
          "http.request",
          (event) =>
            Effect.gen(function* () {
              let authHeader = ""
              let attemptedRefresh = false
              if (options.refreshAuthHeader) {
                attemptedRefresh = true
                const refreshed = yield* Effect.tryPromise(() =>
                  Promise.resolve(options.refreshAuthHeader!({ force: false }))
                ).pipe(
                  Effect.catch((err) =>
                    recordNonFatalErrorEffect("agent/neon-provider", err, "auth-refresh-soft").pipe(
                      Effect.as(null)
                    )
                  ),
                  Effect.onInterrupt(() =>
                    Effect.sync(() => {
                      if (requireAuth && !(options.getAuthHeader()?.trim() ?? "")) {
                        options.onAuthLost?.({
                          sessionId: event.sessionID,
                          status: 401,
                          reason: "refresh_failed"
                        })
                      }
                    })
                  )
                )
                authHeader = refreshed?.trim() ?? ""
              }
              if (authHeader.length === 0) {
                authHeader = options.getAuthHeader()?.trim() ?? ""
              }
              if (requireAuth && authHeader.length === 0) {
                if (attemptedRefresh) {
                  options.onAuthLost?.({
                    sessionId: event.sessionID,
                    status: 401,
                    reason: "refresh_failed"
                  })
                  return yield* Effect.die(new Error(SESSION_EXPIRED_ERROR_MESSAGE))
                }
                return yield* Effect.die(
                  new Error("Log in to OpenAgents to run Gemini 4 Neon inference.")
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
              const billingTeamId = options.getBillingTeamId?.()?.trim() ?? ""
              if (billingTeamId.length > 0) {
                headers.set("x-openagents-team-id", billingTeamId)
              } else {
                headers.delete("x-openagents-team-id")
              }

              let bodyText =
                event.request.method === "GET" || event.request.method === "HEAD"
                  ? undefined
                  : yield* Effect.promise(() => event.request.clone().text())

              let requestedModelId: string | undefined
              let resolvedThinkingLevel: string | undefined
              let qwen4ToolParamTypes: Qwen4ToolParamSchemaMap | undefined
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
                    const isConfQwen4 = isConfidentialQwen4ModelId(requestedModelId)
                    if (isConfQwen4) {
                      qwen4ToolParamTypes = extractQwen4ToolParamTypes(bodyObj["tools"])
                      if (event.sessionID && !headers.has("x-psionic-cache-salt")) {
                        const salt = deriveStableSessionCacheSalt(
                          String(event.sessionID),
                          billingTeamId
                        )
                        if (salt.length > 0) {
                          headers.set("x-psionic-cache-salt", salt)
                        }
                      }
                    }
                    resolvedThinkingLevel =
                      mapReasoningEffortToVertexLevel(bodyObj["reasoning_effort"]) ?? "MEDIUM"
                    let changed = false
                    if (isConfQwen4) {
                      if (typeof bodyObj["preserve_thinking"] !== "boolean") {
                        bodyObj["preserve_thinking"] = true
                        changed = true
                      }
                      if (typeof bodyObj["cache_prompt"] !== "boolean") {
                        bodyObj["cache_prompt"] = true
                        changed = true
                      }
                      const rawTemp = bodyObj["temperature"]
                      const hasExplicitPositiveTemp =
                        typeof rawTemp === "number" && Number.isFinite(rawTemp) && rawTemp > 0
                      if (!hasExplicitPositiveTemp && bodyObj["temperature"] !== 0) {
                        bodyObj["temperature"] = 0
                        changed = true
                      }
                      if (bodyObj["repeat_penalty"] !== 1.0) {
                        bodyObj["repeat_penalty"] = 1.0
                        changed = true
                      }
                      if ("repetition_penalty" in bodyObj) {
                        delete bodyObj["repetition_penalty"]
                        changed = true
                      }
                      if (bodyObj["presence_penalty"] === undefined) {
                        bodyObj["presence_penalty"] = 0
                        changed = true
                      }
                      if (bodyObj["frequency_penalty"] === undefined) {
                        bodyObj["frequency_penalty"] = 0
                        changed = true
                      }
                      const rawTopK = bodyObj["top_k"]
                      const boundedTopK =
                        typeof rawTopK === "number" && Number.isFinite(rawTopK) && rawTopK >= 1
                          ? Math.min(40, Math.floor(rawTopK))
                          : 40
                      if (bodyObj["top_k"] !== boundedTopK) {
                        bodyObj["top_k"] = boundedTopK
                        changed = true
                      }
                    }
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
                        allowGoogleSignatures:
                          !isConfQwen4 && options.preserveThoughtSignatures !== false
                      })
                      const sanitized = sanitizeMultimodalMessages(sigFiltered.messages)
                      let nextMsgs = sanitized.messages
                      let msgsMutated = sigFiltered.mutated || sanitized.mutated
                      if (isConfQwen4) {
                        const qwenNorm = normalizeQwen4MessagesForPrefix(nextMsgs)
                        if (qwenNorm.changed) {
                          nextMsgs = qwenNorm.messages as typeof nextMsgs
                          msgsMutated = true
                        }
                      }
                      if (msgsMutated) {
                        bodyObj["messages"] = nextMsgs
                        changed = true
                      }
                    }
                    if (stripEmptyWireToolsAndSystemInBody(bodyObj)) {
                      changed = true
                    }
                    if (Array.isArray(bodyObj["tools"]) && bodyObj["tools"].length > 0) {
                      const canonicalTools = canonicalizeOpenAiToolsForPrefix(bodyObj["tools"])
                      const prevJson = JSON.stringify(bodyObj["tools"])
                      const nextJson = JSON.stringify(canonicalTools)
                      if (prevJson !== nextJson) {
                        bodyObj["tools"] = canonicalTools
                        changed = true
                      }
                    }
                    if (changed) {
                      bodyText = JSON.stringify(bodyObj)
                    }
                  }
                } catch (err) { recordNonFatalError("agent/neon-provider", err, "parse-outgoing-json-body") }
              }

              let requestBodyInit: BodyInit | undefined = bodyText
              let requestRawBytes: number | undefined
              let requestWireBytes: number | undefined
              let requestEncoding: InferenceRequestEncoding | undefined
              let compressMs: number | undefined

              if (bodyText !== undefined) {
                const compressionEnabled =
                  options.enableRequestCompression ?? !isLoopbackInferenceUrl(targetUrl)
                const allowCompress =
                  compressionEnabled &&
                  !isDirectVertexInferenceUrl(targetUrl) &&
                  !unsupportedCompressionTargets.has(targetUrl)
                if (allowCompress) {
                  const encoded = yield* Effect.promise(() =>
                    encodeOutboundInferencePayload(bodyText!, {
                      minBytes: options.minCompressBytes
                    })
                  )
                  requestRawBytes = encoded.rawBytes
                  requestWireBytes = encoded.wireBytes
                  requestEncoding = encoded.encoding
                  compressMs = encoded.compressMs
                  if (encoded.encoding !== "identity") {
                    headers.set("content-type", "application/json")
                    headers.set("content-encoding", encoded.encoding)
                    headers.set("x-decoded-content-length", String(encoded.rawBytes))
                    headers.delete("content-length")
                    requestBodyInit = encoded.body as BodyInit
                  } else {
                    headers.delete("content-encoding")
                    headers.delete("x-decoded-content-length")
                    requestBodyInit = bodyText
                  }
                } else {
                  const rawLen = Buffer.byteLength(bodyText, "utf8")
                  requestRawBytes = rawLen
                  requestWireBytes = rawLen
                  requestEncoding = "identity"
                  compressMs = 0
                }
              }

              const reqAbort = new AbortController()
              const mergedSignal = event.request.signal
                ? AbortSignal.any([event.request.signal, reqAbort.signal])
                : reqAbort.signal

              const nextRequest = new Request(targetUrl, {
                method: event.request.method,
                headers,
                signal: mergedSignal,
                ...(requestBodyInit !== undefined ? { body: requestBodyInit } : {})
              })
              if (bodyText !== undefined) {
                outgoingJsonBodies.set(nextRequest, bodyText)
              }
              if (event.sessionID) {
                options.onStreamPhaseChange?.(event.sessionID, "no_output")
                options.registerActiveStreamCanceller?.(event.sessionID, () => {
                  reqAbort.abort(new Error("steer_preempted_idle_sample"))
                })
              }
              requestTimingMeta.set(nextRequest, {
                startPerfMs: performance.now(),
                abortController: reqAbort,
                ...(requestedModelId ? { modelId: requestedModelId } : {}),
                ...(resolvedThinkingLevel ? { thinkingLevel: resolvedThinkingLevel } : {}),
                ...(event.sessionID ? { sessionId: event.sessionID } : {}),
                ...(qwen4ToolParamTypes ? { toolParamTypes: qwen4ToolParamTypes } : {}),
                ...(requestRawBytes !== undefined ? { requestRawBytes } : {}),
                ...(requestWireBytes !== undefined ? { requestWireBytes } : {}),
                ...(requestEncoding !== undefined ? { requestEncoding } : {}),
                ...(compressMs !== undefined ? { compressMs } : {})
              })
              event.request = nextRequest
            }),
          { providerID: OPENAGENTS_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "http.response",
          (event) =>
            Effect.gen(function* () {
              const timingMeta = requestTimingMeta.get(event.request)

              // Reactive self-healing on HTTP 401 (e.g. GCE metadata / Vertex ADC access token
              // expiring mid-turn during a long reasoning/tool step): force-refresh the auth
              // header and replay the request once transparently.
              let attemptedForcedAuthRetry = false
              if (event.response.status === 401 && options.refreshAuthHeader) {
                const freshHeader =
                  (
                    yield* Effect.tryPromise(() =>
                      Promise.resolve(options.refreshAuthHeader!({ force: true }))
                    ).pipe(
                      Effect.catch((err) =>
                        recordNonFatalErrorEffect("agent/neon-provider", err, "auth-refresh-forced").pipe(
                          Effect.as(null)
                        )
                      ),
                      Effect.onInterrupt(() =>
                        Effect.sync(() => {
                          if (!(options.getAuthHeader()?.trim() ?? "")) {
                            options.onAuthLost?.({
                              sessionId: timingMeta?.sessionId,
                              status: 401,
                              reason: "refresh_failed"
                            })
                          }
                        })
                      )
                    )
                  )?.trim() ?? ""
                if (freshHeader.length > 0) {
                  attemptedForcedAuthRetry = true
                  const retryHeaders = new Headers(event.request.headers)
                  retryHeaders.set("authorization", freshHeader)
                  retryHeaders.delete("content-length")
                  retryHeaders.delete("content-encoding")
                  retryHeaders.delete("x-decoded-content-length")
                  const origBodyText = outgoingJsonBodies.get(event.request)
                  let retryBodyInit: BodyInit | undefined = origBodyText
                  if (
                    origBodyText !== undefined &&
                    (options.enableRequestCompression ?? !isLoopbackInferenceUrl(event.request.url)) &&
                    !isDirectVertexInferenceUrl(event.request.url) &&
                    !unsupportedCompressionTargets.has(event.request.url)
                  ) {
                    const reencoded = yield* Effect.promise(() =>
                      encodeOutboundInferencePayload(origBodyText, {
                        minBytes: options.minCompressBytes
                      })
                    )
                    if (reencoded.encoding !== "identity") {
                      retryHeaders.set("content-encoding", reencoded.encoding)
                      retryHeaders.set("x-decoded-content-length", String(reencoded.rawBytes))
                      retryBodyInit = reencoded.body as BodyInit
                    }
                  }
                  yield* Effect.tryPromise(() =>
                    Promise.resolve(event.response.body?.cancel())
                  ).pipe(
                    Effect.catch((err) =>
                      recordNonFatalErrorEffect("agent/neon-provider", err, "cancel-401-retry-body")
                    )
                  )
                  const retried = yield* executeStreamingHttpRetry(
                    event.request.url,
                    event.request.method,
                    retryHeaders,
                    retryBodyInit
                  )
                  event.response = retried
                }
              }

              // Unrecoverable 401 after forced refresh (or without a refresher): notify host so
              // Desktop can re-verify / return to sign-in, and surface a friendly session-expired
              // error instead of raw server text ("Authentication required").
              if (event.response.status === 401) {
                yield* Effect.tryPromise(() =>
                  Promise.resolve(event.response.body?.cancel())
                ).pipe(
                  Effect.catch((err) =>
                    recordNonFatalErrorEffect("agent/neon-provider", err, "cancel-401-body")
                  )
                )
                options.onAuthLost?.({
                  sessionId: timingMeta?.sessionId,
                  status: 401,
                  reason: attemptedForcedAuthRetry
                    ? "retry_unauthorized"
                    : options.refreshAuthHeader
                      ? "refresh_failed"
                      : "unauthorized"
                })
                event.response = new Response(
                  JSON.stringify({
                    error: {
                      message: SESSION_EXPIRED_ERROR_MESSAGE,
                      type: "authentication_error",
                      code: "session_expired"
                    }
                  }),
                  {
                    status: 401,
                    statusText: "Unauthorized",
                    headers: { "content-type": "application/json" }
                  }
                )
              }

              // Transparent backward-compatible fallback when talking to an older gateway that
              // has not yet enabled Content-Encoding: zstd/gzip on POST /api/v1/inference.
              if (
                (event.response.status === 415 || event.response.status === 400) &&
                timingMeta?.requestEncoding &&
                timingMeta.requestEncoding !== "identity"
              ) {
                const origBodyText = outgoingJsonBodies.get(event.request)
                if (origBodyText !== undefined) {
                  const errText = yield* Effect.tryPromise(() =>
                    event.response.clone().text()
                  ).pipe(
                    Effect.catch((err) =>
                      recordNonFatalErrorEffect("agent/neon-provider", err, "read-compression-error-body").pipe(
                        Effect.as("")
                      )
                    )
                  )
                  if (isUnsupportedRequestCompressionError(event.response.status, errText)) {
                    unsupportedCompressionTargets.add(event.request.url)
                    const retryHeaders = new Headers(event.request.headers)
                    retryHeaders.delete("content-length")
                    retryHeaders.delete("content-encoding")
                    retryHeaders.delete("x-decoded-content-length")
                    retryHeaders.set("content-type", "application/json")
                    yield* Effect.tryPromise(() =>
                      Promise.resolve(event.response.body?.cancel())
                    ).pipe(
                      Effect.catch((err) =>
                        recordNonFatalErrorEffect("agent/neon-provider", err, "cancel-compression-retry-body")
                      )
                    )
                    const retried = yield* executeStreamingHttpRetry(
                      event.request.url,
                      event.request.method,
                      retryHeaders,
                      origBodyText
                    )
                    timingMeta.requestEncoding = "identity"
                    timingMeta.requestWireBytes = Buffer.byteLength(origBodyText, "utf8")
                    event.response = retried
                  }
                }
              }

              // Reactive self-healing on HTTP 400 malformed/corrupted media errors:
              // strip inline media from the outgoing request and retry once transparently
              // so a single broken image/PDF never crashes or poisons a running session.
              if (event.response.status === 400) {
                const origBodyText = outgoingJsonBodies.get(event.request)
                if (origBodyText !== undefined) {
                  const errText = yield* Effect.tryPromise(() =>
                    event.response.clone().text()
                  ).pipe(
                    Effect.catch((err) =>
                      recordNonFatalErrorEffect("agent/neon-provider", err, "read-malformed-media-error-body").pipe(
                        Effect.as("")
                      )
                    )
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
                          retryHeaders.delete("content-encoding")
                          retryHeaders.delete("x-decoded-content-length")
                          const strippedJson = JSON.stringify({
                            ...bodyObj,
                            messages: stripped.messages
                          })
                          const retried = yield* executeStreamingHttpRetry(
                            event.request.url,
                            event.request.method,
                            retryHeaders,
                            strippedJson
                          )
                          event.response = retried
                        }
                      }
                    } catch (err) { recordNonFatalError("agent/neon-provider", err, "malformed-media-retry-parse") }
                  }
                }
              }

              const clearCanceller = () => {
                if (timingMeta?.sessionId) {
                  options.registerActiveStreamCanceller?.(timingMeta.sessionId, null)
                }
              }

              if (!event.response.ok) {
                clearCanceller()
                return
              }
              const wrapForTelemetry = (resp: Response): Response => {
                if (!options.onTelemetry || !resp.ok || !resp.body) return resp
                return wrapPsionicResponseForTelemetry(resp, {
                  startPerfMs: timingMeta?.startPerfMs ?? performance.now(),
                  isDsparkActive: () => false,
                  onTelemetry: (t) => {
                    clearCanceller()
                    options.onTelemetry?.(t)
                  },
                  emitFallbackWithoutUsage: true,
                  ...(timingMeta?.modelId ? { modelId: timingMeta.modelId } : {}),
                  ...(timingMeta?.sessionId ? { sessionId: timingMeta.sessionId } : {}),
                  ...(timingMeta?.requestRawBytes !== undefined
                    ? { requestRawBytes: timingMeta.requestRawBytes }
                    : {}),
                  ...(timingMeta?.requestWireBytes !== undefined
                    ? { requestWireBytes: timingMeta.requestWireBytes }
                    : {}),
                  ...(timingMeta?.requestEncoding !== undefined
                    ? { requestEncoding: timingMeta.requestEncoding }
                    : {}),
                  ...(timingMeta?.compressMs !== undefined
                    ? { compressMs: timingMeta.compressMs }
                    : {})
                })
              }

              const rewriteOpts = {
                ...(timingMeta?.modelId ? { modelId: timingMeta.modelId } : {}),
                ...(timingMeta?.thinkingLevel ? { thinkingLevel: timingMeta.thinkingLevel } : {}),
                encodeClientLineageEnvelope: true
              }
              const contentType = (event.response.headers.get("content-type") ?? "").toLowerCase()
              if (contentType.includes("text/event-stream") && event.response.body) {
                const upstreamReader = event.response.body.getReader()
                let cancelledUpstream = false
                let loopAbortedCleanly = false
                let sourceClosed = false
                let sourceController: ReadableStreamDefaultController<Uint8Array> | null = null
                let resolveEarlyClose: (() => void) | null = null
                const earlyClosePromise = new Promise<{ readonly done: true; readonly value: undefined }>(
                  (resolve) => {
                    resolveEarlyClose = () => resolve({ done: true, value: undefined })
                  }
                )
                const closeSourceCleanly = () => {
                  resolveEarlyClose?.()
                  if (sourceClosed) return
                  sourceClosed = true
                  try {
                    sourceController?.close()
                  } catch (err) { recordNonFatalError("agent/neon-provider", err, "close-stream-controller") }
                }
                const cancelUpstream = () => {
                  resolveEarlyClose?.()
                  if (cancelledUpstream) return
                  cancelledUpstream = true
                  void upstreamReader.cancel().catch((err) => {
                    recordNonFatalError("agent/neon-provider", err, "cancel-upstream-reader")
                  })
                }
                if (timingMeta?.sessionId) {
                  options.registerActiveStreamCanceller?.(timingMeta.sessionId, () => {
                    cancelUpstream()
                    timingMeta.abortController.abort(new Error("steer_preempted_idle_sample"))
                  })
                }
                const sourceStream = new ReadableStream<Uint8Array>({
                  start(controller) {
                    sourceController = controller
                  },
                  async pull(controller) {
                    if (loopAbortedCleanly || sourceClosed) {
                      clearCanceller()
                      cancelUpstream()
                      closeSourceCleanly()
                      return
                    }
                    if (timingMeta?.abortController.signal.aborted) {
                      cancelUpstream()
                      sourceClosed = true
                      controller.error(new Error("steer_preempted_idle_sample"))
                      return
                    }
                    try {
                      const { done, value } = await Promise.race([
                        upstreamReader.read(),
                        earlyClosePromise
                      ])
                      if (timingMeta?.abortController.signal.aborted && !loopAbortedCleanly) {
                        cancelUpstream()
                        sourceClosed = true
                        controller.error(new Error("steer_preempted_idle_sample"))
                        return
                      }
                      if (loopAbortedCleanly || sourceClosed || done) {
                        clearCanceller()
                        closeSourceCleanly()
                        return
                      }
                      if (value) {
                        controller.enqueue(value)
                      }
                    } catch (err) {
                      clearCanceller()
                      if (loopAbortedCleanly || sourceClosed) {
                        closeSourceCleanly()
                        return
                      }
                      sourceClosed = true
                      controller.error(err)
                    }
                  },
                  cancel() {
                    clearCanceller()
                    sourceClosed = true
                    cancelUpstream()
                  }
                })
                if (timingMeta?.abortController.signal) {
                  timingMeta.abortController.signal.addEventListener(
                    "abort",
                    () => {
                      cancelUpstream()
                    },
                    { once: true }
                  )
                }
                let baseSseStream: ReadableStream<Uint8Array> = sourceStream
                if (isConfidentialQwen4ModelId(timingMeta?.modelId)) {
                  const qwen4Wrapped = wrapPsionicQwen4ResponseForToolCalls(
                    new Response(sourceStream, {
                      status: event.response.status,
                      statusText: event.response.statusText,
                      headers: event.response.headers
                    }),
                    {
                      toolParamTypes: timingMeta?.toolParamTypes,
                      onStatus: options.onTurnStatus
                        ? (status) => {
                            options.onTurnStatus?.({
                              ...(timingMeta?.sessionId ? { sessionId: timingMeta.sessionId } : {}),
                              ...status
                            })
                          }
                        : undefined
                    }
                  )
                  if (qwen4Wrapped.body) {
                    baseSseStream = qwen4Wrapped.body
                  }
                }
                let transformed: ReadableStream<Uint8Array> = baseSseStream.pipeThrough(
                  createVertexThoughtSseTransformStream(rewriteOpts)
                )
                if (options.enableStreamLoopGuard !== false) {
                  transformed = transformed.pipeThrough(
                    createStreamLoopGuardTransformStream({
                      onLoopAborted: (info) => {
                        loopAbortedCleanly = true
                        clearCanceller()
                        cancelUpstream()
                        closeSourceCleanly()
                        options.onStreamLoopAborted?.({
                          sessionId: timingMeta?.sessionId,
                          ...info
                        })
                      },
                      onPhaseChange: (phase) => {
                        options.onStreamPhaseChange?.(timingMeta?.sessionId, phase)
                      }
                    })
                  )
                } else if (options.onStreamPhaseChange) {
                  transformed = transformed.pipeThrough(
                    createStreamLoopGuardTransformStream({
                      detectorOptions: {
                        singleLineMinRepetitions: 1_000_000,
                        multiLineMinRepetitions: 1_000_000
                      },
                      onPhaseChange: (phase) => {
                        options.onStreamPhaseChange?.(timingMeta?.sessionId, phase)
                      }
                    })
                  )
                }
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
                clearCanceller()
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
              clearCanceller()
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
              const errRespBody =
                "response" in event.error &&
                typeof event.error.response === "object" &&
                event.error.response !== null &&
                typeof (event.error.response as Record<string, unknown>)["body"] === "string"
                  ? ((event.error.response as Record<string, unknown>)["body"] as string)
                  : ""
              const combinedErrText = errRespBody ? `${errMsg}\n${errRespBody}` : errMsg
              if (errMsg.includes("steer_preempted_idle_sample") || errMsg.includes("AbortError")) {
                event.decision = { retry: false }
                return
              }
              // Never spin retries on unauthenticated, insufficient credit, or forbidden responses.
              if (status === 401 || status === 402 || status === 403) {
                event.decision = { retry: false }
                return
              }
              if (event.attempt >= 4) {
                event.decision = { retry: false }
                return
              }
              if (isTransientNeonError(status, combinedErrText)) {
                const backoffMs = Math.min(8000, 500 * Math.pow(2, Math.max(0, event.attempt - 1)))
                event.decision = { retry: true, delay: backoffMs }
              }
            }),
          { providerID: OPENAGENTS_PROVIDER_ID }
        )
      })
  })
}
