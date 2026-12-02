import { randomUUID } from "node:crypto"
import { Effect, Schema } from "effect"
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
 * Google / Linux Foundation A2A (Agent-to-Agent) Protocol Client (#46 / ACP-5).
 *
 * - Agent Card discovery (`GET /.well-known/agent.json`) decoded strictly with
 *   Effect `Schema` (capabilities, skills, auth schemes, streaming flag)
 * - Strict SSRF enforcement on BOTH the discovery URL and the Agent Card's
 *   advertised JSON-RPC `url`
 * - JSON-RPC `tasks/sendSubscribe` (SSE streaming `TaskStatusUpdateEvent` +
 *   `TaskArtifactUpdateEvent` mapped onto canonical `openagents.chat.event.v2`)
 *   with automatic fallback to `tasks/send`
 * - `tasks/get` and `tasks/cancel`
 */

// ---- Strict A2A Agent Card Effect Schemas ----

export const A2aAgentCapabilities = Schema.Struct({
  streaming: Schema.optional(Schema.Boolean),
  pushNotifications: Schema.optional(Schema.Boolean),
  stateTransitionHistory: Schema.optional(Schema.Boolean)
})
export type A2aAgentCapabilities = typeof A2aAgentCapabilities.Type

export const A2aAgentAuthentication = Schema.Struct({
  schemes: Schema.Array(Schema.String),
  credentials: Schema.optional(Schema.NullOr(Schema.String))
})
export type A2aAgentAuthentication = typeof A2aAgentAuthentication.Type

export const A2aAgentProvider = Schema.Struct({
  organization: Schema.String,
  url: Schema.optional(Schema.String)
})
export type A2aAgentProvider = typeof A2aAgentProvider.Type

export const A2aAgentSkill = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
  tags: Schema.optional(Schema.Array(Schema.String)),
  examples: Schema.optional(Schema.Array(Schema.String)),
  inputModes: Schema.optional(Schema.Array(Schema.String)),
  outputModes: Schema.optional(Schema.Array(Schema.String))
})
export type A2aAgentSkill = typeof A2aAgentSkill.Type

export const A2aAgentCard = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  url: Schema.String,
  version: Schema.String,
  documentationUrl: Schema.optional(Schema.NullOr(Schema.String)),
  provider: Schema.optional(A2aAgentProvider),
  capabilities: Schema.optional(A2aAgentCapabilities),
  authentication: Schema.optional(Schema.NullOr(A2aAgentAuthentication)),
  securitySchemes: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  defaultInputModes: Schema.optional(Schema.Array(Schema.String)),
  defaultOutputModes: Schema.optional(Schema.Array(Schema.String)),
  skills: Schema.Array(A2aAgentSkill)
})
export type A2aAgentCard = typeof A2aAgentCard.Type

export type A2aTaskState =
  | "submitted"
  | "working"
  | "input-required"
  | "completed"
  | "canceled"
  | "failed"
  | "unknown"

export interface A2aArtifactSummary {
  readonly name: string
  readonly description?: string | undefined
  readonly text: string
  readonly mimeType?: string | undefined
  readonly uri?: string | undefined
}

export interface A2aTaskResult {
  readonly taskId: string
  readonly sessionId?: string | undefined
  readonly state: A2aTaskState
  readonly text: string
  readonly artifacts: ReadonlyArray<A2aArtifactSummary>
  readonly pullRequests: ReadonlyArray<ExtractedPullRequestLink>
  readonly blockingQuestion?: string | undefined
  readonly eventsEmitted: number
}

export interface A2aClientConfig {
  readonly baseUrl: string
  readonly credentials?: ResolvedRemoteCredentials | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly allowLoopbackForTest?: boolean | undefined
}

const DEFAULT_A2A_TIMEOUT_MS = 60_000

const normalizeA2aTaskState = (raw: unknown): A2aTaskState => {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : ""
  if (s === "submitted") return "submitted"
  if (s === "working" || s === "running") return "working"
  if (s === "input-required" || s === "input_required") return "input-required"
  if (s === "completed" || s === "done") return "completed"
  if (s === "canceled" || s === "cancelled") return "canceled"
  if (s === "failed" || s === "error") return "failed"
  return "unknown"
}

const extractPartsText = (
  parts: unknown
): {
  readonly text: string
  readonly dataPayloads: ReadonlyArray<{ readonly mimeType?: string | undefined; readonly uri?: string | undefined; readonly content: string }>
} => {
  if (!Array.isArray(parts)) return { text: "", dataPayloads: [] }
  const textParts: Array<string> = []
  const dataPayloads: Array<{
    readonly mimeType?: string | undefined
    readonly uri?: string | undefined
    readonly content: string
  }> = []

  for (const item of parts) {
    const p = asJsonRecord(item)
    if (!p) continue
    const kind = String(p["type"] ?? p["kind"] ?? "").trim().toLowerCase()
    if (kind === "text" || typeof p["text"] === "string") {
      const t = typeof p["text"] === "string" ? p["text"] : ""
      if (t.length > 0) textParts.push(t)
    } else if (kind === "data" || p["data"] !== undefined) {
      dataPayloads.push({
        mimeType: "application/json",
        content: JSON.stringify(p["data"])
      })
    } else if (kind === "file" || p["file"] !== undefined) {
      const f = asJsonRecord(p["file"]) ?? {}
      const mimeType = typeof f["mimeType"] === "string" ? f["mimeType"] : undefined
      const uri = typeof f["uri"] === "string" ? f["uri"] : undefined
      const name = typeof f["name"] === "string" ? f["name"] : "artifact"
      dataPayloads.push({
        ...(mimeType !== undefined ? { mimeType } : {}),
        ...(uri !== undefined ? { uri } : {}),
        content: uri ? `${name} (${uri})` : name
      })
    }
  }
  return { text: textParts.join("\n"), dataPayloads }
}

export interface A2aClientApi {
  readonly discoverAgentCard: () => Effect.Effect<A2aAgentCard, RemoteRuntimeError>
  readonly sendTaskSubscribe: (input: {
    readonly taskId?: string | undefined
    readonly sessionId?: string | undefined
    readonly message: string
    readonly metadata?: Readonly<Record<string, unknown>> | undefined
    readonly threadTitle?: string | undefined
    readonly agentCard?: A2aAgentCard | undefined
    readonly signal?: AbortSignal | undefined
    readonly sink: RemoteEventSink
  }) => Effect.Effect<A2aTaskResult, RemoteRuntimeError>
  readonly sendTask: (input: {
    readonly taskId?: string | undefined
    readonly sessionId?: string | undefined
    readonly message: string
    readonly metadata?: Readonly<Record<string, unknown>> | undefined
    readonly threadTitle?: string | undefined
    readonly endpointUrl?: string | undefined
    readonly sink: RemoteEventSink
  }) => Effect.Effect<A2aTaskResult, RemoteRuntimeError>
  readonly getTask: (input: {
    readonly taskId: string
    readonly historyLength?: number | undefined
    readonly endpointUrl?: string | undefined
  }) => Effect.Effect<Record<string, unknown>, RemoteRuntimeError>
  readonly cancelTask: (input: {
    readonly taskId: string
    readonly endpointUrl?: string | undefined
    readonly sink?: RemoteEventSink | undefined
  }) => Effect.Effect<{ readonly taskId: string; readonly state: A2aTaskState }, RemoteRuntimeError>
}

export const makeA2aAgentClient = (config: A2aClientConfig): A2aClientApi => {
  const fetchImpl = config.fetchImpl ?? fetch
  const timeoutMs = config.timeoutMs ?? DEFAULT_A2A_TIMEOUT_MS

  const validateEndpoint = (rawUrl: string) =>
    validateRemoteRuntimeUrl(rawUrl, {
      protocolKind: "http",
      allowLoopbackForTest: config.allowLoopbackForTest
    })

  const buildHeaders = (accept: string): Record<string, string> =>
    mergeSafeOutboundHeaders({
      base: {
        "Content-Type": "application/json",
        Accept: accept
      },
      extraHeaders: config.extraHeaders,
      secretHeaders: config.credentials?.headers,
      bearerToken: config.credentials?.bearerToken,
      apiKey: config.credentials?.apiKey
    })

  const discoverAgentCard: A2aClientApi["discoverAgentCard"] = () =>
    Effect.gen(function*() {
      const validatedBase = yield* validateEndpoint(config.baseUrl)
      const candidates = [
        `${validatedBase}/.well-known/agent.json`,
        `${validatedBase}/.well-known/agent-card.json`
      ]
      const headers = mergeSafeOutboundHeaders({
        base: { Accept: "application/json" },
        extraHeaders: config.extraHeaders,
        secretHeaders: config.credentials?.headers,
        bearerToken: config.credentials?.bearerToken,
        apiKey: config.credentials?.apiKey
      })

      let rawCard: unknown = null
      let lastError: RemoteRuntimeError | null = null

      for (const candidateUrl of candidates) {
        const res = yield* Effect.tryPromise({
          try: async () => {
            const controller = new AbortController()
            const timer = setTimeout(() => controller.abort(), timeoutMs)
            try {
              return await fetchImpl(candidateUrl, {
                method: "GET",
                headers,
                redirect: "error",
                signal: controller.signal
              })
            } finally {
              clearTimeout(timer)
            }
          },
          catch: (err) => {
            const isAbort = err instanceof Error && err.name === "AbortError"
            return new RemoteRuntimeError(
              isAbort
                ? `A2A Agent Card discovery timed out after ${timeoutMs}ms.`
                : `A2A Agent Card discovery failed: ${err instanceof Error ? err.message : String(err)}`,
              isAbort ? 504 : 502,
              isAbort ? "timeout" : "connection_failed"
            )
          }
        })

        if (res.status === 404) {
          lastError = new RemoteRuntimeError(
            `A2A Agent Card not found at ${candidateUrl} (HTTP 404).`,
            404,
            "not_found"
          )
          continue
        }
        if (!res.ok) {
          const text = yield* Effect.promise(() => res.text().catch(() => ""))
          return yield* Effect.fail(
            new RemoteRuntimeError(
              `A2A Agent Card discovery returned HTTP ${res.status}: ${sanitizeProviderShortText(text, 200)}`,
              res.status === 401 || res.status === 403 ? res.status : 502,
              res.status === 401 || res.status === 403 ? "auth_required" : "upstream_error"
            )
          )
        }
        rawCard = yield* Effect.tryPromise({
          try: () => res.json(),
          catch: () =>
            new RemoteRuntimeError(
              "A2A Agent Card response was not valid JSON.",
              502,
              "protocol_error"
            )
        })
        break
      }

      if (rawCard === null) {
        return yield* Effect.fail(
          lastError ?? new RemoteRuntimeError("A2A Agent Card not found.", 404, "not_found")
        )
      }

      const decoded = yield* Schema.decodeUnknownEffect(A2aAgentCard)(rawCard).pipe(
        Effect.mapError(
          (err) =>
            new RemoteRuntimeError(
              `Invalid A2A Agent Card schema: ${sanitizeProviderShortText(String(err), 300)}`,
              502,
              "protocol_error"
            )
        )
      )

      // SSRF-validate the Agent Card's advertised RPC URL too!
      yield* validateEndpoint(decoded.url)
      return decoded
    })

  const rpcJsonCall = (
    endpointUrl: string,
    method: string,
    params: Record<string, unknown>
  ): Effect.Effect<Record<string, unknown>, RemoteRuntimeError> =>
    Effect.gen(function*() {
      const validated = yield* validateEndpoint(endpointUrl)
      const rpcId = `a2a_${randomUUID().slice(0, 12)}`
      const res = yield* Effect.tryPromise({
        try: async () => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), timeoutMs)
          try {
            return await fetchImpl(validated, {
              method: "POST",
              headers: buildHeaders("application/json"),
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: rpcId,
                method,
                params
              }),
              redirect: "error",
              signal: controller.signal
            })
          } finally {
            clearTimeout(timer)
          }
        },
        catch: (err) => {
          const isAbort = err instanceof Error && err.name === "AbortError"
          return new RemoteRuntimeError(
            isAbort
              ? `A2A RPC "${method}" timed out after ${timeoutMs}ms.`
              : `A2A RPC "${method}" failed: ${err instanceof Error ? err.message : String(err)}`,
            isAbort ? 504 : 502,
            isAbort ? "timeout" : "connection_failed"
          )
        }
      })

      const rawText = yield* Effect.promise(() => res.text().catch(() => ""))
      if (!res.ok) {
        return yield* Effect.fail(
          new RemoteRuntimeError(
            `A2A RPC "${method}" returned HTTP ${res.status}: ${sanitizeProviderShortText(rawText, 240)}`,
            res.status === 401 || res.status === 403 ? res.status : 502,
            res.status === 401 || res.status === 403 ? "auth_required" : "upstream_error"
          )
        )
      }

      let parsed: Record<string, unknown> | null = null
      try {
        parsed = asJsonRecord(JSON.parse(rawText))
      } catch {
        parsed = null
      }
      if (!parsed) {
        return yield* Effect.fail(
          new RemoteRuntimeError(`A2A RPC "${method}" returned invalid JSON.`, 502, "protocol_error")
        )
      }
      if (parsed["error"] !== undefined) {
        const errRec = asJsonRecord(parsed["error"])
        const errMsg =
          typeof errRec?.["message"] === "string"
            ? errRec["message"]
            : `A2A RPC "${method}" returned an error.`
        return yield* Effect.fail(new RemoteRuntimeError(errMsg, 502, "upstream_error"))
      }
      return asJsonRecord(parsed["result"]) ?? parsed
    })

  const emitA2aEnvelopeEvents = (input: {
    readonly envelopes: ReadonlyArray<Record<string, unknown>>
    readonly taskId: string
    readonly sessionId?: string | undefined
    readonly threadTitle: string
    readonly cancelled: boolean
    readonly sink: RemoteEventSink
  }): Effect.Effect<A2aTaskResult, RemoteRuntimeError> =>
    Effect.gen(function*() {
      let eventsEmitted = 0
      let state: A2aTaskState = input.cancelled ? "canceled" : "working"
      let accumulatedText = ""
      let blockingQuestion: string | undefined
      const artifacts: Array<A2aArtifactSummary> = []
      const pullRequests: Array<ExtractedPullRequestLink> = []
      const seenPrUrls = new Set<string>()
      const emitMeta = { sourceDevice: "a2a-agent" }

      const emitPrs = (value: unknown) =>
        Effect.gen(function*() {
          for (const pr of extractPullRequestLinksFromUnknown(value)) {
            if (!seenPrUrls.has(pr.url)) {
              seenPrUrls.add(pr.url)
              pullRequests.push(pr)
              yield* input.sink.emitEvent(makePullRequestArtifactEvent(pr), emitMeta)
              eventsEmitted += 1
            }
          }
        })

      const processArtifactObj = (artObj: Record<string, unknown>) =>
        Effect.gen(function*() {
          const name = sanitizeProviderShortText(
            String(artObj["name"] ?? artObj["artifactId"] ?? "artifact"),
            120
          )
          const description =
            typeof artObj["description"] === "string" && artObj["description"].trim().length > 0
              ? sanitizeProviderShortText(artObj["description"], 300)
              : undefined
          const extracted = extractPartsText(artObj["parts"])
          const firstData = extracted.dataPayloads[0]
          const combinedText =
            extracted.text || extracted.dataPayloads.map((d) => d.content).join("\n")

          artifacts.push({
            name,
            ...(description !== undefined ? { description } : {}),
            text: combinedText,
            ...(firstData?.mimeType !== undefined ? { mimeType: firstData.mimeType } : {}),
            ...(firstData?.uri !== undefined ? { uri: firstData.uri } : {})
          })

          if (extracted.text.length > 0) {
            accumulatedText += (accumulatedText.length > 0 ? "\n" : "") + extracted.text
            yield* input.sink.emitEvent(
              sanitizeCloudEventInputForStorage({
                kind: "text_delta",
                text: extracted.text
              }),
              emitMeta
            )
            eventsEmitted += 1
          }

          if (extracted.dataPayloads.length > 0 || name !== "response") {
            yield* input.sink.emitEvent(
              sanitizeCloudEventInputForStorage({
                kind: "tool_result",
                toolId: `a2a_art_${artifacts.length}`,
                toolName: "a2a_artifact",
                toolArgs: JSON.stringify({
                  name,
                  ...(description !== undefined ? { description } : {}),
                  ...(firstData?.mimeType !== undefined ? { mimeType: firstData.mimeType } : {}),
                  ...(firstData?.uri !== undefined ? { uri: firstData.uri } : {})
                }),
                text: combinedText,
                failed: false
              }),
              emitMeta
            )
            eventsEmitted += 1
          }

          yield* emitPrs(artObj)
        })

      yield* input.sink.emitEvent(
        sanitizeCloudEventInputForStorage({
          kind: "started",
          text: `A2A task ${input.taskId}`,
          stopReason: "phase:a2a_task"
        }),
        emitMeta
      )
      eventsEmitted += 1

      for (const env of input.envelopes) {
        const statusObj = asJsonRecord(env["status"])
        if (statusObj) {
          state = normalizeA2aTaskState(statusObj["state"])
          const msgObj = asJsonRecord(statusObj["message"])
          const extracted = extractPartsText(msgObj?.["parts"])
          if (state === "submitted" || state === "working") {
            if (extracted.text.length > 0) {
              yield* input.sink.emitEvent(
                sanitizeCloudEventInputForStorage({
                  kind: "thinking_delta",
                  text: extracted.text
                }),
                emitMeta
              )
              eventsEmitted += 1
            }
          } else if (state === "input-required") {
            blockingQuestion =
              sanitizeProviderShortText(
                extracted.text || "Remote A2A agent requires additional input.",
                500
              )
            yield* input.sink.emitEvent(
              sanitizeCloudEventInputForStorage({
                kind: "approval",
                approvalStatus: "requested",
                text: blockingQuestion,
                toolName: "a2a_input_required",
                toolArgs: input.taskId,
                question: true,
                options: ["Reply to agent"]
              }),
              emitMeta
            )
            eventsEmitted += 1
            if (input.sink.notifyPush) {
              yield* input.sink.notifyPush({
                triggerKind: "waiting_on_user",
                threadTitle: input.threadTitle,
                detail: blockingQuestion,
                discriminator: `a2a:input:${input.taskId}`
              })
            }
          } else if (state === "completed") {
            if (extracted.text.length > 0) {
              accumulatedText += (accumulatedText.length > 0 ? "\n" : "") + extracted.text
              yield* input.sink.emitEvent(
                sanitizeCloudEventInputForStorage({
                  kind: "text_delta",
                  text: extracted.text
                }),
                emitMeta
              )
              eventsEmitted += 1
            }
            yield* emitPrs(statusObj)
          } else if (state === "failed") {
            const failMsg = extracted.text || "A2A task failed."
            accumulatedText = failMsg
          }
        }

        const singleArtifact = asJsonRecord(env["artifact"])
        if (singleArtifact) {
          yield* processArtifactObj(singleArtifact)
        }
        if (Array.isArray(env["artifacts"])) {
          for (const rawArt of env["artifacts"]) {
            const artObj = asJsonRecord(rawArt)
            if (artObj) yield* processArtifactObj(artObj)
          }
        }
      }

      if (input.cancelled || state === "canceled") {
        state = "canceled"
        yield* input.sink.emitEvent(
          sanitizeCloudEventInputForStorage({
            kind: "cancelled",
            text: "A2A task cancelled.",
            stopReason: "canceled"
          }),
          emitMeta
        )
        eventsEmitted += 1
      } else if (state === "failed") {
        yield* input.sink.emitEvent(
          sanitizeCloudEventInputForStorage({
            kind: "failed",
            text: accumulatedText || "A2A task failed.",
            failed: true,
            stopReason: "failed"
          }),
          emitMeta
        )
        eventsEmitted += 1
        if (input.sink.notifyPush) {
          yield* input.sink.notifyPush({
            triggerKind: "turn_failed",
            threadTitle: input.threadTitle,
            detail: accumulatedText || "A2A task failed.",
            discriminator: `a2a:failed:${input.taskId}`
          })
        }
      } else if (state !== "input-required") {
        if (state === "working" || state === "submitted" || state === "unknown") {
          state = "completed"
        }
        yield* input.sink.emitEvent(
          sanitizeCloudEventInputForStorage({
            kind: "completed",
            text: accumulatedText,
            stopReason: "finished"
          }),
          emitMeta
        )
        eventsEmitted += 1
        if (input.sink.notifyPush) {
          yield* input.sink.notifyPush({
            triggerKind: pullRequests.length > 0 ? "ready_for_review" : "turn_completed",
            threadTitle: input.threadTitle,
            detail: accumulatedText.slice(0, 200) || "A2A task completed.",
            discriminator: `a2a:done:${input.taskId}`
          })
        }
      }

      return {
        taskId: input.taskId,
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        state,
        text: accumulatedText,
        artifacts,
        pullRequests,
        ...(blockingQuestion !== undefined ? { blockingQuestion } : {}),
        eventsEmitted
      }
    })

  const sendTask: A2aClientApi["sendTask"] = (input) =>
    Effect.gen(function*() {
      const taskId = input.taskId?.trim() || `task_${randomUUID().slice(0, 12)}`
      const endpoint = input.endpointUrl ?? config.baseUrl
      const result = yield* rpcJsonCall(endpoint, "tasks/send", {
        id: taskId,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        message: {
          role: "user",
          parts: [{ type: "text", text: input.message }]
        },
        ...(input.metadata ? { metadata: input.metadata } : {})
      })
      return yield* emitA2aEnvelopeEvents({
        envelopes: [result],
        taskId,
        sessionId: input.sessionId,
        threadTitle: input.threadTitle ?? `A2A Task ${taskId}`,
        cancelled: false,
        sink: input.sink
      })
    })

  const sendTaskSubscribe: A2aClientApi["sendTaskSubscribe"] = (input) =>
    Effect.gen(function*() {
      const taskId = input.taskId?.trim() || `task_${randomUUID().slice(0, 12)}`
      const endpoint = input.agentCard?.url ?? config.baseUrl
      const validated = yield* validateEndpoint(endpoint)

      // If agent card explicitly declares streaming === false, use tasks/send directly
      if (input.agentCard?.capabilities?.streaming === false) {
        return yield* sendTask({
          taskId,
          sessionId: input.sessionId,
          message: input.message,
          metadata: input.metadata,
          threadTitle: input.threadTitle,
          endpointUrl: validated,
          sink: input.sink
        })
      }

      const controller = new AbortController()
      let cancelled = false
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
      const timer = setTimeout(() => controller.abort(), timeoutMs)

      const envelopes: Array<Record<string, unknown>> = []
      let shouldFallbackToSync = false

      try {
        const res = yield* Effect.tryPromise({
          try: () =>
            fetchImpl(validated, {
              method: "POST",
              headers: buildHeaders("text/event-stream, application/json"),
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: `a2a_${randomUUID().slice(0, 12)}`,
                method: "tasks/sendSubscribe",
                params: {
                  id: taskId,
                  ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                  message: {
                    role: "user",
                    parts: [{ type: "text", text: input.message }]
                  },
                  ...(input.metadata ? { metadata: input.metadata } : {})
                }
              }),
              redirect: "error",
              signal: controller.signal
            }),
          catch: (err) => {
            if (cancelled || input.signal?.aborted) {
              cancelled = true
              return new RemoteRuntimeError("A2A task stream cancelled.", 499, "cancelled")
            }
            const isAbort = err instanceof Error && err.name === "AbortError"
            return new RemoteRuntimeError(
              isAbort
                ? `A2A tasks/sendSubscribe timed out after ${timeoutMs}ms.`
                : `A2A tasks/sendSubscribe failed: ${err instanceof Error ? err.message : String(err)}`,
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

        if (res !== null) {
          if (res.status === 405 || res.status === 501) {
            shouldFallbackToSync = true
          } else if (!res.ok) {
            const rawErr = yield* Effect.promise(() => res.text().catch(() => ""))
            return yield* Effect.fail(
              new RemoteRuntimeError(
                `A2A tasks/sendSubscribe returned HTTP ${res.status}: ${sanitizeProviderShortText(rawErr, 240)}`,
                res.status === 401 || res.status === 403 ? res.status : 502,
                res.status === 401 || res.status === 403 ? "auth_required" : "upstream_error"
              )
            )
          } else {
            const contentType = (res.headers.get("content-type") ?? "").toLowerCase()
            if (contentType.includes("application/json") && !contentType.includes("text/event-stream")) {
              const rawJson = yield* Effect.promise(() => res.json().catch(() => null))
              const rec = asJsonRecord(rawJson)
              const errObj = asJsonRecord(rec?.["error"])
              if (errObj && (errObj["code"] === -32601 || errObj["code"] === -32004)) {
                shouldFallbackToSync = true
              } else if (errObj) {
                return yield* Effect.fail(
                  new RemoteRuntimeError(
                    String(errObj["message"] ?? "A2A tasks/sendSubscribe returned JSON-RPC error."),
                    502,
                    "upstream_error"
                  )
                )
              } else if (rec) {
                const resultRec = asJsonRecord(rec["result"]) ?? rec
                envelopes.push(resultRec)
              }
            } else {
              yield* Effect.tryPromise({
                try: () =>
                  consumeSseResponse(
                    res,
                    (frame) => {
                      const data = frame.data.trim()
                      if (!data || data === "[DONE]") return
                      try {
                        const parsed = asJsonRecord(JSON.parse(data))
                        if (!parsed) return
                        const errObj = asJsonRecord(parsed["error"])
                        if (errObj) {
                          if (errObj["code"] === -32601 || errObj["code"] === -32004) {
                            shouldFallbackToSync = true
                            return
                          }
                          envelopes.push({
                            status: {
                              state: "failed",
                              message: {
                                role: "agent",
                                parts: [
                                  {
                                    type: "text",
                                    text: String(errObj["message"] ?? "A2A task failed.")
                                  }
                                ]
                              }
                            }
                          })
                          return
                        }
                        const resultRec = asJsonRecord(parsed["result"]) ?? parsed
                        envelopes.push(resultRec)
                      } catch {
                        // ignore non-JSON SSE heartbeat frames
                      }
                    },
                    controller.signal
                  ),
                catch: (err) => {
                  if (cancelled || input.signal?.aborted) {
                    cancelled = true
                    return new RemoteRuntimeError("A2A task stream cancelled.", 499, "cancelled")
                  }
                  const isAbort = err instanceof Error && err.name === "AbortError"
                  return new RemoteRuntimeError(
                    isAbort
                      ? `A2A SSE stream timed out after ${timeoutMs}ms.`
                      : `A2A SSE stream interrupted: ${err instanceof Error ? err.message : String(err)}`,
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

      if (shouldFallbackToSync && !cancelled) {
        return yield* sendTask({
          taskId,
          sessionId: input.sessionId,
          message: input.message,
          metadata: input.metadata,
          threadTitle: input.threadTitle,
          endpointUrl: validated,
          sink: input.sink
        })
      }

      return yield* emitA2aEnvelopeEvents({
        envelopes,
        taskId,
        sessionId: input.sessionId,
        threadTitle: input.threadTitle ?? input.agentCard?.name ?? `A2A Task ${taskId}`,
        cancelled,
        sink: input.sink
      })
    })

  const getTask: A2aClientApi["getTask"] = (input) =>
    rpcJsonCall(input.endpointUrl ?? config.baseUrl, "tasks/get", {
      id: input.taskId.trim(),
      ...(input.historyLength !== undefined ? { historyLength: input.historyLength } : {})
    })

  const cancelTask: A2aClientApi["cancelTask"] = (input) =>
    Effect.gen(function*() {
      const taskId = input.taskId.trim()
      const res = yield* rpcJsonCall(input.endpointUrl ?? config.baseUrl, "tasks/cancel", {
        id: taskId
      })
      const statusObj = asJsonRecord(res["status"])
      const state = normalizeA2aTaskState(statusObj?.["state"] ?? "canceled")
      if (input.sink) {
        yield* input.sink.emitEvent(
          sanitizeCloudEventInputForStorage({
            kind: "cancelled",
            text: `Cancelled A2A task ${taskId}`,
            stopReason: "canceled"
          }),
          { sourceDevice: "a2a-agent" }
        )
      }
      return { taskId, state }
    })

  return {
    discoverAgentCard,
    sendTaskSubscribe,
    sendTask,
    getTask,
    cancelTask
  }
}
