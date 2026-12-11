// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q1 local Psionic Qwen4 provider plugin)
/**
 * OpenAgents Agent Q Effect Plugin for OpenCode v2 (`openagents.provider.agent-q`).
 *
 * Phase Q1 full local Qwen4 co-design:
 * - Routes `agent-q/agent-q` directly to local `psionic-qwen4-serve` (`$0.00`, zero cloud auth)
 *   whenever a local Qwen4 endpoint is configured (`mode: "psionic-qwen4"` or `"auto"` with
 *   `ensureQwen4ServerBaseUrl`), while preserving deterministic offline `"ping" -> "pong"`
 *   loopback in `"scaffold"` mode (or unconfigured headless unit tests).
 * - Enforces greedy `temperature: 0.0`, `repeat_penalty: 1.0`, `cache_prompt: true`,
 *   `preserve_thinking: true` (`100%` `Snapshot B` hit rate), native sampler `reasoning_effort`
 *   (`low` = `256` thinking tokens default) + stream-level `wrapResponseWithThinkingCap`,
 *   `Snapshot A` `/v1/prefix-prewarm`, `O(1)` `/v1/workspace-context` drafter sync, `< 5 ms`
 *   steer stream cancellation, and `Qwen4XmlToolDfa` + XML `<tool_call>` normalization.
 */
import http from "node:http"
import type { AddressInfo } from "node:net"
import { type Model, Plugin, Provider } from "@opencode/plugin/effect"
import { Money } from "@opencode/schema"
import { Effect } from "effect"
import {
  buildOpenAiCompatibleHeaders,
  buildOpenAiCompatibleModelInfo,
  buildOpenAiCompatibleProviderEntry,
  createOpenAiCompatibleTelemetryTracker,
  ensureStreamIncludeUsage,
  readJsonRequestBody,
  type ProviderStreamProgress,
  type ProviderTurnTelemetry
} from "./providers/openAiCompatiblePlugin.ts"
import {
  createQwen4WorkspaceContextTracker,
  deriveLocalPsionicSessionTitle,
  resolvePsionicQwen4Endpoint,
  resolvePsionicQwen4PrefixPrewarmUrl
} from "./providers/qwen4WorkspaceContext.ts"
import { scrubSplitEgressText, scrubSplitMessages } from "./q/secretScrubber.ts"
import type {
  QCloudAttestationKind,
  QSecretEgressPolicy,
  QSplitFailoverPolicy,
  QSplitTrustTier
} from "@openagentsinc/shared/agent-q-routing.ts"
import {
  extractQwen4ToolParamTypes,
  wrapPsionicQwen4ResponseForToolCalls,
  type Qwen4ToolParamSchemaMap
} from "./providers/qwen4XmlToolCalls.ts"
import { detectReasoningRepeatSeverity } from "./harness/loopBreaker.ts"
import {
  canonicalizeOpenAiToolsForPrefix,
  normalizeQwen4MessagesForPrefix
} from "./harness/prefixStability.ts"
import { PSIONIC_QWEN4_MODEL_ID, type PsionicTurnStatusUpdate } from "./psionicProviderPlugin.ts"
import {
  DEFAULT_OPENAGENTS_MODULES_DIR,
  QClassEModuleRegistry,
  wrapResponseWithClassEStreamInterception
} from "./q/classE/classERouter.ts"
import { Qwen4XmlToolDfa } from "./q/grammar/qwen4ToolDfa.ts"
import type { QClassEExecReceipt } from "./q/seams.ts"
import {
  buildThinkingCapCarryForwardCue,
  DEFAULT_Q_THINKING_CAP_POLICY,
  resolveThinkingBudgetForAttempt,
  wrapResponseWithThinkingCap,
  type QReasoningEffortLevel,
  type QThinkingCapHitReceipt,
  type QThinkingCapPolicy
} from "./q/guards/thinkingCap.ts"

export const AGENT_Q_PROVIDER_ID = "agent-q"
export const AGENT_Q_MODEL_ID = "agent-q"
export const AGENT_Q_MODEL_OPTION_ID = `${AGENT_Q_PROVIDER_ID}/${AGENT_Q_MODEL_ID}`
export const AGENT_Q_DISPLAY_NAME = "Agent Q"
export const AGENT_Q_CONTEXT_TOKENS = 262_144
export const AGENT_Q_OUTPUT_TOKENS = 32_768
export const DEFAULT_AGENT_Q_QWEN4_OUTPUT_TOKENS = 16_384

export type AgentQBackendMode = "auto" | "psionic-qwen4" | "scaffold"

export type AgentQInferenceLocation =
  | "local"
  | "remote_tailnet"
  | "remote_relay"
  | "cloud_e2ee_tunnel"
  | "cloud_https_pinned"

export interface ResolvedAgentQInferenceRoute {
  readonly kind: AgentQInferenceLocation
  readonly trustTier?: QSplitTrustTier | undefined
  readonly hostId: string
  readonly hostLabel: string
  readonly baseUrl: string
  /** Optional authenticated loopback bridge URL (`http://127.0.0.1:<p>`) for E2EE tunnel / SPKI-pinned HTTPS requests through `@opencode/sdk/effect`. */
  readonly transportUrl?: string | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly cancelUrl?: string | undefined
  readonly sessionCacheKey?: string | undefined
  readonly contextLimit?: number | undefined
  readonly visionReady?: boolean | undefined
  readonly mtpActive?: boolean | undefined
  readonly backend?: "metal" | "cuda" | "unknown" | undefined
  readonly gpuName?: string | undefined
  readonly zdr?: boolean | undefined
  readonly attestationKind?: QCloudAttestationKind | undefined
  readonly rttMs?: number | undefined
  readonly secretEgressPolicy?: QSecretEgressPolicy | undefined
  readonly failoverPolicy?: QSplitFailoverPolicy | undefined
  readonly signRequest?:
    | ((req: {
        readonly method: string
        readonly path: string
        readonly body: string | Uint8Array
        readonly requestId?: string | undefined
      }) => { readonly requestId: string; readonly headers: Readonly<Record<string, string>> })
    | undefined
  readonly cancelRequest?: ((requestId: string) => Promise<boolean>) | undefined
}

export interface AgentQRouteTelemetryEvent {
  readonly sessionId?: string | undefined
  readonly location: AgentQInferenceLocation
  readonly hostId: string
  readonly hostLabel: string
  readonly backend?: "metal" | "cuda" | "unknown" | undefined
  readonly gpuName?: string | undefined
  readonly zdr?: boolean | undefined
  readonly attestationKind?: QCloudAttestationKind | undefined
  readonly rttMs?: number | undefined
  readonly queuePosition?: number | undefined
  readonly scrubbedSecretsCount?: number | undefined
}

export interface AgentQProviderPluginOptions {
  readonly mode?: AgentQBackendMode | undefined
  readonly resolveInferenceRoute?:
    | ((sessionId: string | undefined) => Promise<ResolvedAgentQInferenceRoute | null | undefined>)
    | undefined
  readonly onRouteTelemetry?: ((ev: AgentQRouteTelemetryEvent) => void) | undefined
  readonly ensureQwen4ServerBaseUrl?: (() => Promise<string>) | undefined
  readonly restartQwen4Server?: (() => Promise<string>) | undefined
  readonly getContextLimit?: (() => number) | undefined
  readonly getReasoningEffort?: (() => QReasoningEffortLevel) | undefined
  readonly isVisionReady?: (() => boolean) | undefined
  readonly isMtpActive?: (() => boolean) | undefined
  readonly fallbackToScaffoldOnUnavailable?: boolean | undefined
  readonly enablePrefixPrewarm?: boolean | undefined
  readonly thinkingCap?: Partial<QThinkingCapPolicy> | false | undefined
  readonly modulesRootDir?: string | undefined
  readonly enableClassEStream?: boolean | undefined
  readonly onClassEExecReceipt?: ((receipt: QClassEExecReceipt) => void) | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onTelemetry?: ((telemetry: ProviderTurnTelemetry) => void) | undefined
  readonly onStreamProgress?: ((progress: ProviderStreamProgress) => void) | undefined
  readonly onTurnStatus?: ((status: PsionicTurnStatusUpdate) => void) | undefined
  readonly onThinkingCapHit?: ((receipt: QThinkingCapHitReceipt) => void) | undefined
  /** Optional repeat-loop bump query from the harness (`0 | 1 | 2` or `boolean`, #14487). */
  readonly shouldBumpSampling?: ((sessionId?: string) => boolean | 0 | 1 | 2) | undefined
  readonly onStreamPhaseChange?:
    | ((sessionId: string | undefined, phase: "no_output" | "thinking" | "tool_call" | "streaming") => void)
    | undefined
  readonly registerActiveStreamCanceller?:
    | ((sessionId: string, cancel: (() => void) | null) => void)
    | undefined
  readonly registerWorkspaceContextClearer?:
    | ((clearer: (sessionId: string) => void) => void)
    | undefined
  /** Consumes any queued `<context_delta kind="execution_host_changed">` block on mid-session execution-host switch (`OO-03`). */
  readonly consumeExecutionContextDelta?:
    | ((sessionId: string | undefined) => string | null | undefined)
    | undefined
  /** Emits measured `< 20 ms` remote `/v1/infer/cancel` latency receipts on `steer` / stream abort (`OO-03`). */
  readonly onRemoteCancelReceipt?:
    | ((receipt: {
        readonly sessionId?: string | undefined
        readonly requestId: string
        readonly cancelled: boolean
        readonly latencyMs: number
      }) => void)
    | undefined
}

export const isAgentQModelId = (rawModelId: string | undefined | null): boolean => {
  const clean = (rawModelId ?? "").trim().toLowerCase()
  if (clean.length === 0) return false
  return (
    clean === "q" ||
    clean === "oa:q" ||
    clean === "agent-q" ||
    clean === "agent q" ||
    clean === AGENT_Q_MODEL_OPTION_ID ||
    clean.startsWith(`${AGENT_Q_PROVIDER_ID}/`)
  )
}

const extractTextFromMessageContent = (content: unknown): string => {
  if (typeof content === "string") return content.trim()
  if (!Array.isArray(content)) return ""
  const parts: Array<string> = []
  for (const item of content) {
    if (typeof item === "string") {
      if (item.trim().length > 0) parts.push(item.trim())
      continue
    }
    if (typeof item === "object" && item !== null) {
      const rec = item as Record<string, unknown>
      if (rec["type"] === "text" && typeof rec["text"] === "string" && rec["text"].trim().length > 0) {
        parts.push(rec["text"].trim())
      }
    }
  }
  return parts.join("\n").trim()
}

const extractLastUserText = (parsedBody: Record<string, unknown> | null): string => {
  const messages = parsedBody?.["messages"]
  if (!Array.isArray(messages)) return ""
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]
    if (typeof msg !== "object" || msg === null || Array.isArray(msg)) continue
    const rec = msg as Record<string, unknown>
    if (rec["role"] !== "user") continue
    const text = extractTextFromMessageContent(rec["content"])
    if (text.length > 0) return text
  }
  return ""
}

export const buildAgentQPingPongReply = (userText: string): string => {
  const clean = userText
    .replace(/<session_context>[\s\S]*?<\/session_context>/g, "")
    .replace(/<step_zero_briefing>[\s\S]*?<\/step_zero_briefing>/g, "")
    .replace(/<context_delta>[\s\S]*?<\/context_delta>/g, "")
    .trim()
  if (clean.length === 0 || /^ping[.!?]*$/i.test(clean)) {
    return "pong"
  }
  if (/^pong[.!?]*$/i.test(clean)) {
    return "ping"
  }
  const clipped = clean.length > 240 ? `${clean.slice(0, 240)}…` : clean
  return `pong: ${clipped}`
}

let sharedLoopbackUrlPromise: Promise<string> | null = null

export const ensureAgentQLoopbackUrl = (): Promise<string> => {
  if (sharedLoopbackUrlPromise !== null) return sharedLoopbackUrlPromise
  sharedLoopbackUrlPromise = new Promise<string>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (chunk: Buffer) => chunks.push(chunk))
      req.on("end", () => {
        let parsedBody: Record<string, unknown> | null = null
        try {
          const raw = Buffer.concat(chunks).toString("utf8")
          if (raw.trim().length > 0) {
            const parsed = JSON.parse(raw) as unknown
            if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
              parsedBody = parsed as Record<string, unknown>
            }
          }
        } catch {
          // Ignore malformed JSON and respond with default pong.
        }

        const userText = extractLastUserText(parsedBody)
        const reply = buildAgentQPingPongReply(userText)
        const stream = parsedBody?.["stream"] !== false
        const completionId = `chatcmpl-agent-q-${Date.now()}`
        const created = Math.floor(Date.now() / 1000)
        const promptTokens = Math.max(1, Math.ceil(userText.length / 4))
        const completionTokens = Math.max(1, Math.ceil(reply.length / 4))
        const usage = {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens
        }

        if (!stream) {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              id: completionId,
              object: "chat.completion",
              created,
              model: AGENT_Q_MODEL_ID,
              choices: [
                {
                  index: 0,
                  message: { role: "assistant", content: reply },
                  finish_reason: "stop"
                }
              ],
              usage
            })
          )
          return
        }

        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive"
        })

        const firstChunk = {
          id: completionId,
          object: "chat.completion.chunk",
          created,
          model: AGENT_Q_MODEL_ID,
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: reply },
              finish_reason: null
            }
          ]
        }
        const stopChunk = {
          id: completionId,
          object: "chat.completion.chunk",
          created,
          model: AGENT_Q_MODEL_ID,
          choices: [
            {
              index: 0,
              delta: {},
              finish_reason: "stop"
            }
          ],
          usage
        }

        res.write(`data: ${JSON.stringify(firstChunk)}\n\n`)
        res.write(`data: ${JSON.stringify(stopChunk)}\n\n`)
        res.write("data: [DONE]\n\n")
        res.end()
      })
    })

    server.on("error", (err) => {
      sharedLoopbackUrlPromise = null
      reject(err)
    })

    server.listen(0, "127.0.0.1", () => {
      server.unref()
      const addr = server.address() as AddressInfo | null
      if (!addr || typeof addr.port !== "number") {
        sharedLoopbackUrlPromise = null
        reject(new Error("Agent Q loopback server failed to bind an ephemeral port."))
        return
      }
      resolve(`http://127.0.0.1:${addr.port}/v1/chat/completions`)
    })
  })
  return sharedLoopbackUrlPromise
}

/**
 * Triggers non-blocking `Snapshot A` system-prefix prewarm on `psionic-qwen4-serve`
 * (`/v1/prefix-prewarm`) so cold mmap / Turn-1 TTFT hits pre-persisted KV + GDN state.
 */
export const prewarmAgentQSystemPrefix = async (
  rawBaseUrl: string,
  systemMessages: ReadonlyArray<unknown>,
  tools?: unknown,
  reasoningEffort: QReasoningEffortLevel = "low",
  fetchImpl: typeof fetch = fetch,
  remoteOpts?: {
    readonly allowRemote?: boolean | undefined
    readonly allowPinnedHttps?: boolean | undefined
    readonly allowE2eeTunnel?: boolean | undefined
    readonly signRequest?: ResolvedAgentQInferenceRoute["signRequest"] | undefined
  }
): Promise<boolean> => {
  if (systemMessages.length === 0) return false
  let targetUrl: string
  try {
    targetUrl = resolvePsionicQwen4PrefixPrewarmUrl(rawBaseUrl, {
      allowRemote: remoteOpts?.allowRemote,
      allowPinnedHttps: remoteOpts?.allowPinnedHttps,
      allowE2eeTunnel: remoteOpts?.allowE2eeTunnel
    })
  } catch {
    return false
  }
  const canonicalTools =
    Array.isArray(tools) && tools.length > 0 ? canonicalizeOpenAiToolsForPrefix(tools) : []
  const normalizedSystem = normalizeQwen4MessagesForPrefix(systemMessages)
  const body = JSON.stringify({
    model: PSIONIC_QWEN4_MODEL_ID,
    reasoning_effort: reasoningEffort,
    ...(reasoningEffort === "off" ? { enable_thinking: false } : {}),
    system_only: false,
    messages: normalizedSystem.changed ? normalizedSystem.messages : systemMessages,
    ...(canonicalTools.length > 0 ? { tools: canonicalTools } : {})
  })
  const extraHeaders = remoteOpts?.signRequest
    ? remoteOpts.signRequest({ method: "POST", path: "/v1/prefix-prewarm", body }).headers
    : {}
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 1_500)
  try {
    const res = await fetchImpl(targetUrl, {
      method: "POST",
      headers: { "content-type": "application/json", ...extraHeaders },
      body,
      signal: ctrl.signal
    })
    return res.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

export const normalizeAgentQQwen4RequestBody = (
  bodyObj: Record<string, unknown>,
  options?: {
    readonly reasoningEffort?: QReasoningEffortLevel | undefined
    readonly maxOutputTokens?: number | undefined
    readonly repeatSamplingBump?: boolean | 0 | 1 | 2 | undefined
  }
): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...bodyObj }
  next["model"] = PSIONIC_QWEN4_MODEL_ID
  ensureStreamIncludeUsage(next)

  const signalLevel: 0 | 1 | 2 =
    options?.repeatSamplingBump === true
      ? 1
      : options?.repeatSamplingBump === 2
        ? 2
        : options?.repeatSamplingBump === 1
          ? 1
          : 0
  const reasoningSeverity: 0 | 1 | 2 = Array.isArray(next["messages"])
    ? detectReasoningRepeatSeverity(next["messages"])
    : 0
  const repeatLevel: 0 | 1 | 2 =
    signalLevel >= 2 || reasoningSeverity >= 2
      ? 2
      : signalLevel >= 1 || reasoningSeverity >= 1
        ? 1
        : 0

  delete next["repetition_penalty"]
  if (repeatLevel >= 2) {
    next["temperature"] = 0.6
    next["repeat_penalty"] = 1.0
    next["presence_penalty"] = 0.8
    next["frequency_penalty"] = 0.3
  } else {
    next["temperature"] = 0.0
    next["repeat_penalty"] = 1.0
    next["presence_penalty"] = 0
    next["frequency_penalty"] = 0
  }
  next["top_p"] = 0.95
  next["top_k"] = 40
  next["cache_prompt"] = true
  next["preserve_thinking"] = true

  if (Array.isArray(next["tools"]) && next["tools"].length > 0) {
    next["tools"] = canonicalizeOpenAiToolsForPrefix(next["tools"])
  }
  if (Array.isArray(next["messages"])) {
    const prefixNorm = normalizeQwen4MessagesForPrefix(next["messages"])
    if (prefixNorm.changed) {
      next["messages"] = prefixNorm.messages
    }
  }

  // Step down reasoning_effort to "off" at repeat severity >= 2 so Qwen4 cannot re-enter a
  // memorized verbatim `<think>` clone loop (#14487).
  const requestedEffort = options?.reasoningEffort ?? "low"
  const effort: QReasoningEffortLevel = repeatLevel >= 2 ? "off" : requestedEffort
  next["reasoning_effort"] = effort
  if (effort === "off") {
    next["enable_thinking"] = false
  } else {
    delete next["enable_thinking"]
  }

  if (typeof next["max_tokens"] !== "number" || next["max_tokens"] <= 0) {
    next["max_tokens"] = options?.maxOutputTokens ?? DEFAULT_AGENT_Q_QWEN4_OUTPUT_TOKENS
  }

  return next
}

const AGENT_Q_ZERO_COST: Model.Info["cost"] = [
  {
    input: Money.USDPerMillionTokens.zero,
    output: Money.USDPerMillionTokens.zero,
    cache: {
      read: Money.USDPerMillionTokens.zero,
      write: Money.USDPerMillionTokens.zero
    }
  }
]

interface AgentQRequestMeta {
  readonly isQwen4Backend: boolean
  readonly isRemoteRoute: boolean
  readonly remoteHostLabel?: string | undefined
  readonly remoteRequestId?: string | undefined
  readonly cancelRemoteRequest?: ((requestId: string) => Promise<boolean>) | undefined
  readonly failoverPolicy?: QSplitFailoverPolicy | undefined
  readonly modelId: string
  readonly sessionId?: string | undefined
  readonly toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
  readonly toolDfa?: Qwen4XmlToolDfa | undefined
  readonly maxThinkingTokens: number
  readonly attemptIndex: number
  readonly maxCarryForwardChars?: number | undefined
  readonly continueAfterCap?: ((receipt: QThinkingCapHitReceipt) => Promise<Response | null>) | undefined
}

export const shouldUseAgentQQwen4Backend = (
  options?: AgentQProviderPluginOptions | undefined
): boolean => {
  const mode = options?.mode ?? "auto"
  if (mode === "scaffold") return false
  if (mode === "psionic-qwen4") return true
  return (
    typeof options?.ensureQwen4ServerBaseUrl === "function" ||
    typeof options?.resolveInferenceRoute === "function"
  )
}

export const createAgentQProviderPlugin = (
  options: AgentQProviderPluginOptions = {}
): Plugin.Plugin =>
  Plugin.define({
    id: "openagents.provider.agent-q",
    effect: (ctx) =>
      Effect.gen(function* () {
        const providerID = Provider.ID.make(AGENT_Q_PROVIDER_ID)
        const useQwen4 = shouldUseAgentQQwen4Backend(options)
        const telemetryTracker = createOpenAiCompatibleTelemetryTracker<AgentQRequestMeta>()
        const reqMetaMap = new WeakMap<Request, AgentQRequestMeta>()
        const abortByRequest = new WeakMap<Request, AbortController>()
        const cappedAttemptBySession = new Map<string, number>()
        const workspaceTracker = createQwen4WorkspaceContextTracker({
          fetchImpl: options.fetchImpl
        })
        options.registerWorkspaceContextClearer?.((sessionId) => {
          workspaceTracker.clearSession(sessionId)
        })
        const classERegistry =
          options.enableClassEStream === false
            ? null
            : new QClassEModuleRegistry(options.modulesRootDir ?? DEFAULT_OPENAGENTS_MODULES_DIR)
        const activeRouteBySession = new Map<string, ResolvedAgentQInferenceRoute>()
        let lastActiveRoute: ResolvedAgentQInferenceRoute | null = null
        let lastQwen4BaseUrl = ""
        let prewarmedSignature = ""

        yield* ctx.provider.transform((editor) => {
          const rawCtx = options.getContextLimit?.()
          const contextLimit =
            typeof rawCtx === "number" && Number.isFinite(rawCtx) && rawCtx >= 4096
              ? Math.floor(rawCtx)
              : AGENT_Q_CONTEXT_TOKENS
          const modelInfo = buildOpenAiCompatibleModelInfo({
            providerID,
            modelId: AGENT_Q_MODEL_ID,
            name: AGENT_Q_DISPLAY_NAME,
            contextLimit,
            outputLimit: useQwen4 ? DEFAULT_AGENT_Q_QWEN4_OUTPUT_TOKENS : AGENT_Q_OUTPUT_TOKENS,
            supportsTools: useQwen4,
            supportsTemperature: useQwen4,
            supportsImages: useQwen4 && options.isVisionReady?.() === true,
            cost: AGENT_Q_ZERO_COST,
            ...(useQwen4
              ? {
                  compatibility: {
                    reasoningField: "reasoning_content",
                    supportsEffortUpdates: true
                  }
                }
              : {})
          })

          editor.add(
            buildOpenAiCompatibleProviderEntry({
              providerID,
              name: AGENT_Q_DISPLAY_NAME,
              baseURL: "http://127.0.0.1/v1",
              apiKey: "agent-q-local",
              models: [modelInfo]
            })
          )
        })

        yield* ctx.session.hook(
          "title",
          (event) =>
            Effect.sync(() => {
              if (event.result !== undefined) return
              event.result = useQwen4
                ? deriveLocalPsionicSessionTitle(event.messages)
                : "Agent Q Session"
            }),
          { providerID: AGENT_Q_PROVIDER_ID }
        )

        yield* ctx.tool.hook("execute.after", (event) =>
          Effect.sync(() => {
            if (!useQwen4 || event.status !== "completed" || !event.sessionID) return
            const sid = String(event.sessionID)
            if (!workspaceTracker.recordToolCompletion(sid, event)) return
            const activeRoute = activeRouteBySession.get(sid) ?? lastActiveRoute
            if (activeRoute && activeRoute.kind !== "local") {
              const isExternalCloud =
                activeRoute.kind === "cloud_e2ee_tunnel" ||
                activeRoute.kind === "cloud_https_pinned" ||
                activeRoute.trustTier === "external_cloud"
              const scrubEnabled =
                isExternalCloud ||
                (activeRoute.secretEgressPolicy ?? "scrub_secrets") === "scrub_secrets"
              workspaceTracker.schedulePush(activeRoute.baseUrl, sid, {
                ...(activeRoute.fetchImpl ? { fetchImpl: activeRoute.fetchImpl } : {}),
                allowRemote: true,
                allowPinnedHttps: activeRoute.kind === "cloud_https_pinned",
                allowE2eeTunnel: activeRoute.kind === "cloud_e2ee_tunnel",
                ...(activeRoute.sessionCacheKey
                  ? { extraHeaders: { "x-oa-session-key": activeRoute.sessionCacheKey } }
                  : {}),
                ...(activeRoute.signRequest ? { signRequest: activeRoute.signRequest } : {}),
                ...(scrubEnabled ? { scrubText: (t) => scrubSplitEgressText(t).text } : {})
              })
            } else if (lastQwen4BaseUrl.length > 0) {
              workspaceTracker.schedulePush(lastQwen4BaseUrl, sid)
            }
          })
        )

        yield* ctx.session.hook(
          "http.request",
          (event) =>
            Effect.gen(function* () {
              const { bodyText: initialBodyText, parsedBody } = yield* readJsonRequestBody(
                event.request
              )
              let bodyText = initialBodyText
              const sid = event.sessionID ? String(event.sessionID) : undefined
              const isAuxiliary = event.kind !== undefined && event.kind !== "primary"

              if (!useQwen4) {
                const targetUrl = yield* Effect.promise(() => ensureAgentQLoopbackUrl())
                const headers = buildOpenAiCompatibleHeaders(event.request.headers, {
                  stripAuthorization: true,
                  ensureJsonContentType: true,
                  hasBody: bodyText !== undefined,
                  clientHeader: "agent-q-scaffold"
                })
                event.request = new Request(targetUrl, {
                  method: "POST",
                  headers,
                  ...(bodyText !== undefined ? { body: bodyText } : {})
                })
                return
              }

              let resolvedRoute: ResolvedAgentQInferenceRoute | null = null
              if (options.resolveInferenceRoute) {
                const candidate = yield* Effect.promise(() => options.resolveInferenceRoute!(sid))
                if (candidate) {
                  resolvedRoute = candidate
                  lastActiveRoute = candidate
                  if (sid) activeRouteBySession.set(sid, candidate)
                }
              }

              const isRemoteRoute = resolvedRoute !== null && resolvedRoute.kind !== "local"
              let baseUrl = resolvedRoute?.baseUrl ?? "http://127.0.0.1:8093/v1"
              if (!isRemoteRoute && options.ensureQwen4ServerBaseUrl) {
                try {
                  baseUrl = yield* Effect.promise(() => options.ensureQwen4ServerBaseUrl!())
                } catch (err) {
                  if (options.fallbackToScaffoldOnUnavailable) {
                    const fallbackUrl = yield* Effect.promise(() => ensureAgentQLoopbackUrl())
                    const headers = buildOpenAiCompatibleHeaders(event.request.headers, {
                      stripAuthorization: true,
                      ensureJsonContentType: true,
                      hasBody: bodyText !== undefined,
                      clientHeader: "agent-q-scaffold-fallback"
                    })
                    event.request = new Request(fallbackUrl, {
                      method: "POST",
                      headers,
                      ...(bodyText !== undefined ? { body: bodyText } : {})
                    })
                    return
                  }
                  throw err
                }
              }

              lastQwen4BaseUrl = isRemoteRoute ? "" : baseUrl
              const isExternalCloudRoute =
                resolvedRoute !== null &&
                (resolvedRoute.kind === "cloud_e2ee_tunnel" ||
                  resolvedRoute.kind === "cloud_https_pinned" ||
                  resolvedRoute.trustTier === "external_cloud")
              const allowPinnedHttps = resolvedRoute?.kind === "cloud_https_pinned"
              const allowE2eeTunnel = resolvedRoute?.kind === "cloud_e2ee_tunnel"
              const endpoint =
                resolvedRoute?.transportUrl !== undefined
                  ? resolvePsionicQwen4Endpoint(resolvedRoute.transportUrl, { allowRemote: false })
                  : resolvePsionicQwen4Endpoint(baseUrl, {
                      allowRemote: isRemoteRoute,
                      allowPinnedHttps,
                      allowE2eeTunnel
                    })
              const targetUrl = endpoint.chatCompletionsUrl

              const attemptIndex = sid ? (cappedAttemptBySession.get(sid) ?? 0) : 0
              const policy =
                options.thinkingCap === false
                  ? undefined
                  : { ...DEFAULT_Q_THINKING_CAP_POLICY, ...options.thinkingCap }
              const budgetRes = policy
                ? resolveThinkingBudgetForAttempt(attemptIndex, policy)
                : {
                    attemptIndex,
                    maxThinkingTokens: 0,
                    reasoningEffort: options.getReasoningEffort?.() ?? ("low" as const)
                  }
              const effectiveEffort: QReasoningEffortLevel = isAuxiliary
                ? "off"
                : (options.getReasoningEffort?.() ?? budgetRes.reasoningEffort)

              let toolParamTypes: Qwen4ToolParamSchemaMap | undefined
              let toolDfa: Qwen4XmlToolDfa | undefined
              let scrubbedSecretsCount = 0
              let capturedEffectiveBody: Record<string, unknown> | null = null
              if (parsedBody !== null) {
                toolParamTypes = extractQwen4ToolParamTypes(parsedBody["tools"])
                toolDfa = new Qwen4XmlToolDfa(parsedBody["tools"])

                let effectiveParsedBody = parsedBody
                if (
                  !isAuxiliary &&
                  sid &&
                  options.consumeExecutionContextDelta &&
                  Array.isArray(effectiveParsedBody["messages"])
                ) {
                  const delta = options.consumeExecutionContextDelta(sid)
                  if (typeof delta === "string" && delta.trim().length > 0) {
                    const msgsCopy = [...(effectiveParsedBody["messages"] as Array<unknown>)]
                    let appendedToTailUser = false
                    for (let mi = msgsCopy.length - 1; mi >= 0; mi--) {
                      const cand = msgsCopy[mi]
                      if (
                        typeof cand === "object" &&
                        cand !== null &&
                        (cand as Record<string, unknown>)["role"] === "user"
                      ) {
                        const rec = cand as Record<string, unknown>
                        if (typeof rec["content"] === "string") {
                          msgsCopy[mi] = { ...rec, content: `${delta}\n\n${rec["content"]}` }
                          appendedToTailUser = true
                        } else if (Array.isArray(rec["content"])) {
                          msgsCopy[mi] = {
                            ...rec,
                            content: [{ type: "text", text: delta }, ...rec["content"]]
                          }
                          appendedToTailUser = true
                        }
                        break
                      }
                    }
                    if (!appendedToTailUser) {
                      msgsCopy.push({ role: "user", content: delta })
                    }
                    effectiveParsedBody = { ...effectiveParsedBody, messages: msgsCopy }
                  }
                }
                if (
                  isRemoteRoute &&
                  (isExternalCloudRoute ||
                    (resolvedRoute?.secretEgressPolicy ?? "scrub_secrets") === "scrub_secrets") &&
                  Array.isArray(effectiveParsedBody["messages"])
                ) {
                  const scrubRes = scrubSplitMessages(effectiveParsedBody["messages"] as Array<unknown>)
                  scrubbedSecretsCount = scrubRes.redactedCount
                  if (scrubRes.redactedCount > 0) {
                    effectiveParsedBody = { ...effectiveParsedBody, messages: scrubRes.messages }
                  }
                }
                capturedEffectiveBody = effectiveParsedBody

                if (
                  isRemoteRoute &&
                  options.enablePrefixPrewarm !== false &&
                  Array.isArray(effectiveParsedBody["messages"])
                ) {
                  const sysMsgs = (effectiveParsedBody["messages"] as Array<unknown>).filter(
                    (m) =>
                      typeof m === "object" &&
                      m !== null &&
                      (m as Record<string, unknown>)["role"] === "system"
                  )
                  const sig = `${baseUrl}::${resolvedRoute?.sessionCacheKey ?? "local"}::${effectiveEffort}::${sysMsgs.length}`
                  if (sysMsgs.length > 0 && prewarmedSignature !== sig) {
                    prewarmedSignature = sig
                    void prewarmAgentQSystemPrefix(
                      baseUrl,
                      sysMsgs,
                      effectiveParsedBody["tools"],
                      effectiveEffort,
                      resolvedRoute?.fetchImpl ?? options.fetchImpl,
                      isRemoteRoute
                        ? {
                            allowRemote: true,
                            allowPinnedHttps,
                            allowE2eeTunnel,
                            signRequest: resolvedRoute?.signRequest
                          }
                        : undefined
                    )
                  }
                }

                const repeatBump = isAuxiliary
                  ? 0
                  : (options.shouldBumpSampling?.(sid) ?? 0)
                bodyText = JSON.stringify(
                  normalizeAgentQQwen4RequestBody(effectiveParsedBody, {
                    reasoningEffort: effectiveEffort,
                    repeatSamplingBump: repeatBump
                  })
                )
              }

              if (!isAuxiliary && sid) {
                if (isRemoteRoute && resolvedRoute) {
                  const scrubEnabled =
                    isExternalCloudRoute ||
                    (resolvedRoute.secretEgressPolicy ?? "scrub_secrets") === "scrub_secrets"
                  workspaceTracker.schedulePush(baseUrl, sid, {
                    ...(resolvedRoute.fetchImpl ? { fetchImpl: resolvedRoute.fetchImpl } : {}),
                    allowRemote: true,
                    allowPinnedHttps,
                    allowE2eeTunnel,
                    ...(resolvedRoute.sessionCacheKey
                      ? { extraHeaders: { "x-oa-session-key": resolvedRoute.sessionCacheKey } }
                      : {}),
                    ...(resolvedRoute.signRequest ? { signRequest: resolvedRoute.signRequest } : {}),
                    ...(scrubEnabled ? { scrubText: (t) => scrubSplitEgressText(t).text } : {})
                  })
                } else {
                  workspaceTracker.schedulePush(baseUrl, sid)
                }
              }

              const headers = buildOpenAiCompatibleHeaders(event.request.headers, {
                stripAuthorization: true,
                ensureJsonContentType: true,
                hasBody: bodyText !== undefined,
                clientHeader: isRemoteRoute ? "agent-q-psionic-split-v1" : "agent-q-psionic-v1"
              })

              let remoteRequestId: string | undefined
              if (isRemoteRoute && resolvedRoute) {
                if (resolvedRoute.extraHeaders) {
                  for (const [k, v] of Object.entries(resolvedRoute.extraHeaders)) {
                    headers.set(k, v)
                  }
                }
                if (resolvedRoute.signRequest) {
                  const signed = resolvedRoute.signRequest({
                    method: "POST",
                    path: "/v1/chat/completions",
                    body: bodyText ?? ""
                  })
                  remoteRequestId = signed.requestId
                  for (const [k, v] of Object.entries(signed.headers)) {
                    headers.set(k, v)
                  }
                } else {
                  remoteRequestId = headers.get("x-oa-request-id") ?? `oa-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`
                  headers.set("x-oa-request-id", remoteRequestId)
                }
                if (resolvedRoute.sessionCacheKey && !headers.has("x-oa-session-key")) {
                  headers.set("x-oa-session-key", resolvedRoute.sessionCacheKey)
                }
                if (!isAuxiliary) {
                  options.onRouteTelemetry?.({
                    ...(sid ? { sessionId: sid } : {}),
                    location: resolvedRoute.kind,
                    hostId: resolvedRoute.hostId,
                    hostLabel: resolvedRoute.hostLabel,
                    ...(resolvedRoute.backend ? { backend: resolvedRoute.backend } : {}),
                    ...(resolvedRoute.gpuName ? { gpuName: resolvedRoute.gpuName } : {}),
                    ...(resolvedRoute.zdr !== undefined ? { zdr: resolvedRoute.zdr } : {}),
                    ...(resolvedRoute.attestationKind
                      ? { attestationKind: resolvedRoute.attestationKind }
                      : {}),
                    ...(resolvedRoute.rttMs !== undefined ? { rttMs: resolvedRoute.rttMs } : {}),
                    scrubbedSecretsCount
                  })
                }
              } else if (!isAuxiliary) {
                options.onRouteTelemetry?.({
                  ...(sid ? { sessionId: sid } : {}),
                  location: "local",
                  hostId: "local",
                  hostLabel: "This Computer"
                })
              }

              const reqAbort = new AbortController()
              const mergedSignal = event.request.signal
                ? AbortSignal.any([event.request.signal, reqAbort.signal])
                : reqAbort.signal

              let cancelTriggered = false
              const triggerRemoteCancel = () => {
                if (cancelTriggered) return
                cancelTriggered = true
                if (isRemoteRoute && remoteRequestId && resolvedRoute?.cancelRequest) {
                  const rid = remoteRequestId
                  const cancelT0 = performance.now()
                  void resolvedRoute
                    .cancelRequest(rid)
                    .then((cancelled) => {
                      const latencyMs = Math.round((performance.now() - cancelT0) * 100) / 100
                      options.onRemoteCancelReceipt?.({
                        ...(sid ? { sessionId: sid } : {}),
                        requestId: rid,
                        cancelled,
                        latencyMs
                      })
                    })
                    .catch(() => undefined)
                }
              }

              if (!isAuxiliary && sid) {
                options.onStreamPhaseChange?.(sid, "no_output")
                options.registerActiveStreamCanceller?.(sid, () => {
                  triggerRemoteCancel()
                  reqAbort.abort(new Error("steer_preempted_idle_sample"))
                })
                mergedSignal.addEventListener(
                  "abort",
                  () => {
                    triggerRemoteCancel()
                    options.registerActiveStreamCanceller?.(sid, null)
                  },
                  { once: true }
                )
              }

              const continueAfterCap =
                !isAuxiliary &&
                capturedEffectiveBody !== null &&
                Array.isArray(capturedEffectiveBody["messages"])
                  ? async (receipt: QThinkingCapHitReceipt): Promise<Response | null> => {
                      if (mergedSignal.aborted) return null
                      const carryCue = buildThinkingCapCarryForwardCue(
                        receipt.truncatedDraft,
                        0,
                        policy?.maxCarryForwardChars
                      )
                      const contMessages = [
                        ...(capturedEffectiveBody["messages"] as ReadonlyArray<unknown>),
                        { role: "user", content: carryCue }
                      ]
                      const contBody = JSON.stringify(
                        normalizeAgentQQwen4RequestBody(
                          { ...capturedEffectiveBody, messages: contMessages },
                          { reasoningEffort: "off" }
                        )
                      )
                      const contHeaders = new Headers(headers)
                      if (isRemoteRoute && resolvedRoute?.signRequest) {
                        const signedCont = resolvedRoute.signRequest({
                          method: "POST",
                          path: "/v1/chat/completions",
                          body: contBody
                        })
                        for (const [k, v] of Object.entries(signedCont.headers)) {
                          contHeaders.set(k, v)
                        }
                      } else if (isRemoteRoute) {
                        contHeaders.set(
                          "x-oa-request-id",
                          `oa-cap-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`
                        )
                      }
                      if (sid && options.registerActiveStreamCanceller) {
                        options.registerActiveStreamCanceller(sid, () => {
                          triggerRemoteCancel()
                          reqAbort.abort(new Error("steer_preempted_idle_sample"))
                        })
                      }
                      const contFetch = resolvedRoute?.fetchImpl ?? options.fetchImpl ?? fetch
                      const rawCont = await contFetch(targetUrl, {
                        method: "POST",
                        headers: contHeaders,
                        body: contBody,
                        signal: mergedSignal
                      })
                      if (!rawCont.ok || !rawCont.body) return null
                      return wrapPsionicQwen4ResponseForToolCalls(rawCont, {
                        toolParamTypes,
                        onStatus: options.onTurnStatus
                          ? (status) => {
                              options.onTurnStatus?.({
                                ...(sid ? { sessionId: sid } : {}),
                                ...status
                              })
                            }
                          : undefined
                      })
                    }
                  : undefined

              const meta: AgentQRequestMeta = {
                isQwen4Backend: true,
                isRemoteRoute,
                ...(resolvedRoute?.hostLabel ? { remoteHostLabel: resolvedRoute.hostLabel } : {}),
                ...(remoteRequestId ? { remoteRequestId } : {}),
                ...(resolvedRoute?.cancelRequest
                  ? { cancelRemoteRequest: resolvedRoute.cancelRequest }
                  : {}),
                ...(resolvedRoute?.failoverPolicy
                  ? { failoverPolicy: resolvedRoute.failoverPolicy }
                  : {}),
                modelId: AGENT_Q_MODEL_OPTION_ID,
                ...(sid ? { sessionId: sid } : {}),
                ...(toolParamTypes ? { toolParamTypes } : {}),
                ...(toolDfa ? { toolDfa } : {}),
                maxThinkingTokens: options.thinkingCap === false ? 0 : budgetRes.maxThinkingTokens,
                attemptIndex,
                ...(policy?.maxCarryForwardChars !== undefined
                  ? { maxCarryForwardChars: policy.maxCarryForwardChars }
                  : {}),
                ...(continueAfterCap ? { continueAfterCap } : {})
              }

              const trackedReq = telemetryTracker.buildTrackedRequest({
                targetUrl,
                method: event.request.method,
                headers,
                bodyText,
                signal: mergedSignal,
                meta
              })
              reqMetaMap.set(trackedReq, meta)
              abortByRequest.set(trackedReq, reqAbort)
              event.request = trackedReq
            }),
          { providerID: AGENT_Q_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "http.response",
          (event) =>
            Effect.sync(() => {
              const meta = reqMetaMap.get(event.request)
              if (!meta?.isQwen4Backend) return
              const reqAbort = abortByRequest.get(event.request)
              const suppressAuxiliary = event.kind === "title"
              const sid = event.sessionID ? String(event.sessionID) : meta.sessionId

              let rawResponse = event.response
              if (
                !suppressAuxiliary &&
                sid &&
                rawResponse.body &&
                options.registerActiveStreamCanceller
              ) {
                const upstreamReader = rawResponse.body.getReader()
                let cancelled = false
                let closed = false
                let resolveEarly: (() => void) | null = null
                const earlyPromise = new Promise<{ readonly done: true; readonly value: undefined }>(
                  (resolve) => {
                    resolveEarly = () => resolve({ done: true, value: undefined })
                  }
                )
                const clearCanceller = () => options.registerActiveStreamCanceller?.(sid, null)
                const cancelUpstream = () => {
                  resolveEarly?.()
                  if (cancelled) return
                  cancelled = true
                  void upstreamReader.cancel().catch(() => undefined)
                }
                options.registerActiveStreamCanceller(sid, () => {
                  if (meta.isRemoteRoute && meta.remoteRequestId && meta.cancelRemoteRequest) {
                    void meta.cancelRemoteRequest(meta.remoteRequestId).catch(() => undefined)
                  }
                  cancelUpstream()
                  reqAbort?.abort(new Error("steer_preempted_idle_sample"))
                })
                if (reqAbort?.signal) {
                  reqAbort.signal.addEventListener("abort", () => cancelUpstream(), { once: true })
                }
                const guardedStream = new ReadableStream<Uint8Array>({
                  async pull(controller) {
                    if (closed) {
                      clearCanceller()
                      cancelUpstream()
                      return
                    }
                    if (reqAbort?.signal.aborted) {
                      clearCanceller()
                      cancelUpstream()
                      closed = true
                      controller.error(new Error("steer_preempted_idle_sample"))
                      return
                    }
                    try {
                      const { value, done } = await Promise.race([
                        upstreamReader.read(),
                        earlyPromise
                      ])
                      if (reqAbort?.signal.aborted) {
                        clearCanceller()
                        cancelUpstream()
                        closed = true
                        controller.error(new Error("steer_preempted_idle_sample"))
                        return
                      }
                      if (done) {
                        clearCanceller()
                        closed = true
                        controller.close()
                        return
                      }
                      options.onStreamPhaseChange?.(sid, "streaming")
                      if (value) controller.enqueue(value)
                    } catch (err) {
                      clearCanceller()
                      closed = true
                      controller.error(err)
                    }
                  },
                  cancel() {
                    clearCanceller()
                    closed = true
                    cancelUpstream()
                  }
                })
                rawResponse = new Response(guardedStream, {
                  status: rawResponse.status,
                  statusText: rawResponse.statusText,
                  headers: rawResponse.headers
                })
              }

              const xmlNormalized = wrapPsionicQwen4ResponseForToolCalls(rawResponse, {
                toolParamTypes: meta.toolParamTypes,
                onStatus:
                  suppressAuxiliary || !options.onTurnStatus
                    ? undefined
                    : (status) => {
                        options.onTurnStatus?.({
                          ...(sid ? { sessionId: sid } : {}),
                          ...status
                        })
                      }
              })

              const capWrapped =
                meta.maxThinkingTokens > 0 && !suppressAuxiliary
                  ? wrapResponseWithThinkingCap(xmlNormalized, {
                      maxThinkingTokens: meta.maxThinkingTokens,
                      attemptIndex: meta.attemptIndex,
                      ...(meta.maxCarryForwardChars !== undefined
                        ? { maxCarryForwardChars: meta.maxCarryForwardChars }
                        : {}),
                      ...(sid ? { sessionId: sid } : {}),
                      ...(meta.continueAfterCap ? { continueAfterCap: meta.continueAfterCap } : {}),
                      onBudgetHit: (receipt) => {
                        if (sid) {
                          cappedAttemptBySession.set(sid, meta.attemptIndex + 1)
                        }
                        options.onThinkingCapHit?.(receipt)
                      },
                      onCleanFinish: () => {
                        if (sid) {
                          cappedAttemptBySession.delete(sid)
                        }
                      }
                    })
                  : (() => {
                      if (sid && !suppressAuxiliary) {
                        cappedAttemptBySession.delete(sid)
                      }
                      return xmlNormalized
                    })()

              const remoteInlineClassE = rawResponse.headers.get("x-oa-classe-inline") === "1"
              const classEWrapped =
                classERegistry !== null && !suppressAuxiliary && !remoteInlineClassE
                  ? wrapResponseWithClassEStreamInterception(capWrapped, classERegistry, {
                      onReceipt: options.onClassEExecReceipt
                    })
                  : capWrapped

              event.response = telemetryTracker.wrapResponse(event.request, classEWrapped, {
                onTelemetry: suppressAuxiliary ? undefined : options.onTelemetry,
                onStreamProgress: suppressAuxiliary ? undefined : options.onStreamProgress,
                isDsparkActive: () => options.isMtpActive?.() === true,
                emitFallbackWithoutUsage: () => true
              })
            }),
          { providerID: AGENT_Q_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "retry",
          (event) =>
            Effect.gen(function* () {
              const errMsg = String(event.error.message ?? "")
              if (
                errMsg.includes("steer_preempted_idle_sample") ||
                errMsg.includes("AbortError") ||
                event.error.status === 400
              ) {
                event.decision = { retry: false }
                return
              }
              const activeRemote = event.sessionID
                ? activeRouteBySession.get(String(event.sessionID))
                : undefined
              if (activeRemote && activeRemote.kind !== "local") {
                // Never restart local GPU sidecar when a remote Tailscale inference route failed;
                // obey failoverPolicy fail-closed / 1 fast reconnect for transient 502/503.
                if (activeRemote.failoverPolicy === "fail_closed" || event.error.status === 403) {
                  event.decision = { retry: false }
                  return
                }
                if (
                  event.attempt <= 1 &&
                  (event.error.status === undefined ||
                    event.error.status === 502 ||
                    event.error.status === 503)
                ) {
                  event.decision = { retry: true, delay: 500 }
                  return
                }
                event.decision = { retry: false }
                return
              }
              if (
                useQwen4 &&
                event.attempt <= 2 &&
                (event.error.status === undefined ||
                  event.error.status === 502 ||
                  event.error.status === 503)
              ) {
                if (options.restartQwen4Server) {
                  const restarted = yield* Effect.promise(() =>
                    options
                      .restartQwen4Server!()
                      .then((u) => typeof u === "string" && u.trim().length > 0)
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
          { providerID: AGENT_Q_PROVIDER_ID }
        )
      })
  })
