import { createHmac, timingSafeEqual } from "node:crypto"
import { Effect, Redacted } from "effect"
import type { CloudSyncEventInput } from "@openagentsinc/shared/cloud-wire.ts"
import type { NotificationTriggerKind } from "@openagentsinc/shared/mobile-notifications.ts"
import { sanitizeProviderShortText } from "@openagentsinc/shared/provider-security.ts"
import type { GitHubWebhookStateStoreApi } from "../GitHubWebhookService.ts"
import {
  asJsonRecord,
  extractPullRequestLinksFromUnknown,
  makePullRequestArtifactEvent,
  mergeSafeOutboundHeaders,
  RemoteRuntimeError,
  sanitizeCloudEventInputForStorage,
  sha256Hex,
  validateRemoteRuntimeUrl,
  type ExtractedPullRequestLink,
  type RemoteEventSink,
  type ResolvedRemoteCredentials
} from "./common.ts"

/**
 * Cognition Devin API v3 + Signed Webhook Adapter (#46 / ACP-5).
 *
 * Runs directly on the OpenAgents control plane (zero Cloud Run sandbox
 * required):
 * - Creates, steers, inspects, lists, and cancels Devin v3 sessions
 * - Extracts structured outputs, blocking questions, status transitions, and
 *   GitHub PR links into canonical `openagents.chat.event.v2` events
 * - Verifies signed webhooks via constant-time HMAC-SHA256 (`X-Devin-Signature`
 *   / `X-Signature-256` with `sha256=` prefix tolerance)
 * - Deduplicates webhook deliveries via `GitHubWebhookStateStore` (`webhookState`)
 *   so retries are 100% idempotent
 */

export type DevinSessionStatus =
  | "working"
  | "blocked"
  | "finished"
  | "stopped"
  | "failed"
  | "unknown"

export interface DevinSessionMessage {
  readonly id: string
  readonly role: "user" | "assistant" | "system"
  readonly text: string
  readonly createdAtMs: number
}

export interface DevinSessionRecord {
  readonly sessionId: string
  readonly url?: string | undefined
  readonly title: string
  readonly status: DevinSessionStatus
  readonly rawStatus: string
  readonly structuredOutput?: Record<string, unknown> | undefined
  readonly pullRequests: ReadonlyArray<ExtractedPullRequestLink>
  readonly blockingQuestion?: string | undefined
  readonly messages: ReadonlyArray<DevinSessionMessage>
  readonly tags: ReadonlyArray<string>
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

export interface DevinCreateSessionInput {
  readonly prompt: string
  readonly title?: string | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly snapshotId?: string | undefined
  readonly playbookId?: string | undefined
  readonly knowledgeIds?: ReadonlyArray<string> | undefined
  readonly idempotent?: boolean | undefined
  readonly unlisted?: boolean | undefined
  readonly maxAcuLimit?: number | undefined
}

export interface DevinClientConfig {
  readonly baseUrl: string
  readonly credentials?: ResolvedRemoteCredentials | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly allowLoopbackForTest?: boolean | undefined
}

const DEFAULT_DEVIN_TIMEOUT_MS = 30_000
const RAW_HEX_64_RE = /^[0-9a-fA-F]{64}$/
const PREFIXED_SHA256_RE = /^sha256=([0-9a-fA-F]{64})$/i

export const normalizeDevinSessionStatus = (raw: unknown): DevinSessionStatus => {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : ""
  if (
    s === "working" ||
    s === "running" ||
    s === "in_progress" ||
    s === "active" ||
    s === "started" ||
    s === "queued" ||
    s === "resumed"
  ) {
    return "working"
  }
  if (
    s === "blocked" ||
    s === "waiting_for_input" ||
    s === "waiting_on_user" ||
    s === "needs_input" ||
    s === "paused" ||
    s === "input_required"
  ) {
    return "blocked"
  }
  if (s === "finished" || s === "completed" || s === "done" || s === "succeeded") {
    return "finished"
  }
  if (s === "stopped" || s === "cancelled" || s === "canceled" || s === "terminated" || s === "expired") {
    return "stopped"
  }
  if (s === "failed" || s === "error") {
    return "failed"
  }
  return "unknown"
}

const parseTimestampMs = (raw: unknown, fallback: number): number => {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 100_000_000_000 ? Math.round(raw * 1000) : Math.round(raw)
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Date.parse(raw.trim())
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return fallback
}

export const buildDevinV3Url = (validatedBaseUrl: string, subPath: string): string => {
  const cleanSub = subPath.startsWith("/") ? subPath : `/${subPath}`
  const trimmed = validatedBaseUrl.replace(/\/+$/, "")
  if (trimmed.endsWith("/v3")) {
    return `${trimmed}${cleanSub}`
  }
  if (trimmed.endsWith("/v1")) {
    return `${trimmed.slice(0, -3)}/v3${cleanSub}`
  }
  return `${trimmed}/v3${cleanSub}`
}

const parseDevinMessage = (raw: unknown, idx: number, fallbackMs: number): DevinSessionMessage | null => {
  const rec = asJsonRecord(raw)
  if (!rec) return null
  const textCandidate =
    typeof rec["message"] === "string"
      ? rec["message"]
      : typeof rec["text"] === "string"
        ? rec["text"]
        : typeof rec["content"] === "string"
          ? rec["content"]
          : ""
  const text = textCandidate.trim()
  if (text.length === 0) return null

  const rawRole = String(rec["type"] ?? rec["role"] ?? rec["origin"] ?? "assistant")
    .trim()
    .toLowerCase()
  const role: "user" | "assistant" | "system" =
    rawRole === "user" || rawRole === "user_message" || rawRole === "human"
      ? "user"
      : rawRole === "system"
        ? "system"
        : "assistant"
  const createdAtMs = parseTimestampMs(
    rec["timestamp"] ?? rec["created_at"] ?? rec["createdAtMs"],
    fallbackMs + idx
  )
  const rawId =
    typeof rec["id"] === "string" && rec["id"].trim().length > 0
      ? rec["id"].trim()
      : typeof rec["event_id"] === "string" && rec["event_id"].trim().length > 0
        ? rec["event_id"].trim()
        : `msg_${idx}_${sha256Hex(`${role}:${text}:${createdAtMs}`).slice(0, 12)}`
  return { id: rawId, role, text, createdAtMs }
}

export const parseDevinSessionRecord = (
  raw: unknown,
  nowMs = Date.now()
): DevinSessionRecord => {
  const rec = asJsonRecord(raw) ?? {}
  const sessionId = String(rec["session_id"] ?? rec["id"] ?? "").trim()
  const rawStatus = String(rec["status_enum"] ?? rec["status"] ?? "unknown").trim()
  const status = normalizeDevinSessionStatus(rawStatus)
  const title =
    sanitizeProviderShortText(
      String(rec["title"] ?? rec["prompt"] ?? (sessionId ? `Devin ${sessionId}` : "Devin Session")),
      160
    ) || "Devin Session"
  const url =
    typeof rec["url"] === "string" && rec["url"].trim().length > 0 ? rec["url"].trim() : undefined
  const structuredOutput = asJsonRecord(rec["structured_output"]) ?? undefined
  const createdAtMs = parseTimestampMs(rec["created_at"] ?? rec["createdAtMs"], nowMs)
  const updatedAtMs = parseTimestampMs(rec["updated_at"] ?? rec["updatedAtMs"], createdAtMs)

  const rawMessages = Array.isArray(rec["messages"])
    ? rec["messages"]
    : Array.isArray(rec["events"])
      ? rec["events"]
      : []
  const messages: Array<DevinSessionMessage> = []
  for (let i = 0; i < rawMessages.length; i += 1) {
    const parsed = parseDevinMessage(rawMessages[i], i, createdAtMs)
    if (parsed) messages.push(parsed)
  }

  const tags = Array.isArray(rec["tags"])
    ? rec["tags"].filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    : []

  const pullRequests = extractPullRequestLinksFromUnknown({
    pull_request: rec["pull_request"],
    pull_requests: rec["pull_requests"],
    pr_url: rec["pr_url"],
    structured_output: structuredOutput,
    messages: messages.map((m) => m.text)
  })

  let blockingQuestion: string | undefined
  for (const candidate of [
    rec["blocked_reason"],
    rec["question"],
    structuredOutput?.["question"],
    structuredOutput?.["blocked_reason"]
  ]) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      blockingQuestion = sanitizeProviderShortText(candidate, 500)
      break
    }
  }
  if (!blockingQuestion && status === "blocked") {
    const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant")
    if (lastAssistant) {
      blockingQuestion = sanitizeProviderShortText(lastAssistant.text, 500)
    } else {
      blockingQuestion = "Devin is blocked and requires input to continue."
    }
  }

  return {
    sessionId,
    ...(url !== undefined ? { url } : {}),
    title,
    status,
    rawStatus,
    ...(structuredOutput !== undefined ? { structuredOutput } : {}),
    pullRequests,
    ...(blockingQuestion !== undefined ? { blockingQuestion } : {}),
    messages,
    tags,
    createdAtMs,
    updatedAtMs
  }
}

export const extractDevinPullRequestLinks = (
  payload: unknown
): ReadonlyArray<ExtractedPullRequestLink> => extractPullRequestLinksFromUnknown(payload)

export interface DevinClientApi {
  readonly createSession: (
    input: DevinCreateSessionInput
  ) => Effect.Effect<DevinSessionRecord, RemoteRuntimeError>
  readonly sendMessage: (
    sessionId: string,
    message: string
  ) => Effect.Effect<{ readonly ok: boolean; readonly session?: DevinSessionRecord | undefined }, RemoteRuntimeError>
  readonly getSession: (
    sessionId: string
  ) => Effect.Effect<DevinSessionRecord, RemoteRuntimeError>
  readonly listSessions: (opts?: {
    readonly limit?: number | undefined
    readonly offset?: number | undefined
    readonly status?: string | undefined
  }) => Effect.Effect<ReadonlyArray<DevinSessionRecord>, RemoteRuntimeError>
  readonly cancelSession: (
    sessionId: string
  ) => Effect.Effect<{ readonly cancelled: boolean; readonly sessionId: string }, RemoteRuntimeError>
}

export const makeDevinCloudClient = (config: DevinClientConfig): DevinClientApi => {
  const fetchImpl = config.fetchImpl ?? fetch
  const timeoutMs = config.timeoutMs ?? DEFAULT_DEVIN_TIMEOUT_MS

  const requestJson = <T>(
    method: "GET" | "POST" | "DELETE",
    subPath: string,
    body?: unknown,
    query?: Readonly<Record<string, string | number | undefined>>
  ): Effect.Effect<T, RemoteRuntimeError> =>
    Effect.gen(function*() {
      const validatedBase = yield* validateRemoteRuntimeUrl(config.baseUrl, {
        protocolKind: "http",
        allowLoopbackForTest: config.allowLoopbackForTest
      })
      const baseEndpoint = buildDevinV3Url(validatedBase, subPath)
      const urlObj = new URL(baseEndpoint)
      if (query) {
        for (const [k, v] of Object.entries(query)) {
          if (v !== undefined && String(v).trim().length > 0) {
            urlObj.searchParams.set(k, String(v))
          }
        }
      }

      const headers = mergeSafeOutboundHeaders({
        base: {
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {})
        },
        extraHeaders: config.extraHeaders,
        secretHeaders: config.credentials?.headers,
        bearerToken: config.credentials?.bearerToken,
        apiKey: config.credentials?.apiKey
      })

      return yield* Effect.tryPromise({
        try: async () => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), timeoutMs)
          try {
            const res = await fetchImpl(urlObj.toString(), {
              method,
              headers,
              ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
              redirect: "error",
              signal: controller.signal
            })
            const rawText = await res.text()
            if (!res.ok) {
              throw new RemoteRuntimeError(
                `Devin API v3 ${method} ${subPath} returned HTTP ${res.status}: ${rawText.slice(0, 240)}`,
                res.status === 401 || res.status === 403 ? res.status : 502,
                res.status === 401 || res.status === 403 ? "auth_required" : "upstream_error"
              )
            }
            if (rawText.trim().length === 0) return {} as T
            try {
              return JSON.parse(rawText) as T
            } catch {
              throw new RemoteRuntimeError(
                `Devin API v3 returned invalid JSON for ${method} ${subPath}.`,
                502,
                "protocol_error"
              )
            }
          } finally {
            clearTimeout(timer)
          }
        },
        catch: (err) => {
          if (err instanceof RemoteRuntimeError) return err
          const isAbort = err instanceof Error && err.name === "AbortError"
          return new RemoteRuntimeError(
            isAbort
              ? `Devin API v3 ${method} ${subPath} timed out after ${timeoutMs}ms.`
              : `Devin API v3 request failed: ${err instanceof Error ? err.message : String(err)}`,
            isAbort ? 504 : 502,
            isAbort ? "timeout" : "connection_failed"
          )
        }
      })
    })

  const encodeSessionId = (sessionId: string): Effect.Effect<string, RemoteRuntimeError> => {
    const clean = sessionId.trim()
    if (clean.length === 0 || clean.length > 160 || /[/?#\\\s]/.test(clean)) {
      return Effect.fail(
        new RemoteRuntimeError("Invalid Devin sessionId.", 400, "invalid_input")
      )
    }
    return Effect.succeed(encodeURIComponent(clean))
  }

  return {
    createSession: (input) =>
      Effect.gen(function*() {
        const prompt = input.prompt.trim()
        if (prompt.length === 0) {
          return yield* Effect.fail(
            new RemoteRuntimeError("Devin prompt cannot be empty.", 400, "invalid_input")
          )
        }
        const payload: Record<string, unknown> = {
          prompt,
          ...(input.title ? { title: input.title } : {}),
          ...(input.tags && input.tags.length > 0 ? { tags: [...input.tags] } : {}),
          ...(input.snapshotId ? { snapshot_id: input.snapshotId } : {}),
          ...(input.playbookId ? { playbook_id: input.playbookId } : {}),
          ...(input.knowledgeIds && input.knowledgeIds.length > 0
            ? { knowledge_ids: [...input.knowledgeIds] }
            : {}),
          ...(input.idempotent !== undefined ? { idempotent: input.idempotent } : {}),
          ...(input.unlisted !== undefined ? { unlisted: input.unlisted } : {}),
          ...(input.maxAcuLimit !== undefined ? { max_acu_limit: input.maxAcuLimit } : {})
        }
        const raw = yield* requestJson<unknown>("POST", "/sessions", payload)
        return parseDevinSessionRecord(raw)
      }),

    sendMessage: (sessionId, message) =>
      Effect.gen(function*() {
        const encoded = yield* encodeSessionId(sessionId)
        const text = message.trim()
        if (text.length === 0) {
          return yield* Effect.fail(
            new RemoteRuntimeError("Message to Devin cannot be empty.", 400, "invalid_input")
          )
        }
        const raw = yield* requestJson<unknown>("POST", `/sessions/${encoded}/message`, {
          message: text
        })
        const rec = asJsonRecord(raw)
        const session =
          rec && (typeof rec["session_id"] === "string" || typeof rec["status"] === "string")
            ? parseDevinSessionRecord(rec)
            : undefined
        return { ok: true, ...(session !== undefined ? { session } : {}) }
      }),

    getSession: (sessionId) =>
      Effect.gen(function*() {
        const encoded = yield* encodeSessionId(sessionId)
        const raw = yield* requestJson<unknown>("GET", `/sessions/${encoded}`)
        return parseDevinSessionRecord(raw)
      }),

    listSessions: (opts) =>
      Effect.gen(function*() {
        const raw = yield* requestJson<unknown>("GET", "/sessions", undefined, {
          ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
          ...(opts?.offset !== undefined ? { offset: opts.offset } : {}),
          ...(opts?.status !== undefined ? { status: opts.status } : {})
        })
        const rec = asJsonRecord(raw)
        const list = Array.isArray(raw)
          ? raw
          : Array.isArray(rec?.["sessions"])
            ? rec["sessions"]
            : Array.isArray(rec?.["items"])
              ? rec["items"]
              : Array.isArray(rec?.["data"])
                ? rec["data"]
                : []
        return list.map((item) => parseDevinSessionRecord(item)).filter((s) => s.sessionId.length > 0)
      }),

    cancelSession: (sessionId) =>
      Effect.gen(function*() {
        const encoded = yield* encodeSessionId(sessionId)
        const primary = yield* Effect.result(
          requestJson<unknown>("POST", `/sessions/${encoded}/cancel`, {})
        )
        if (primary._tag === "Success") {
          return { cancelled: true, sessionId: sessionId.trim() }
        }
        // Fallback to DELETE /v3/sessions/:id if cancel sub-route isn't enabled
        yield* requestJson<unknown>("DELETE", `/sessions/${encoded}`)
        return { cancelled: true, sessionId: sessionId.trim() }
      })
  }
}

// ---- Signed Devin Webhook Verification & Event Translation ----

export const computeDevinWebhookSignature = (
  rawBody: string | Uint8Array,
  secret: string
): string => `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`

export interface VerifyDevinWebhookSignatureOptions {
  readonly rawBody: string | Uint8Array
  readonly signatureHeader: string | null | undefined
  readonly secret: string
}

/**
 * Verifies a Devin webhook signature (`X-Devin-Signature` or `X-Signature-256`)
 * using constant-time HMAC-SHA256 (`timingSafeEqual`). Tolerates both
 * `sha256=<64-hex>` and bare `<64-hex>` formats.
 */
export const verifyDevinWebhookSignature = (
  opts: VerifyDevinWebhookSignatureOptions
): boolean => {
  if (typeof opts.secret !== "string" || opts.secret.trim().length === 0) {
    return false
  }
  if (typeof opts.signatureHeader !== "string" || opts.signatureHeader.trim().length === 0) {
    return false
  }
  const trimmed = opts.signatureHeader.trim()
  const prefixedMatch = PREFIXED_SHA256_RE.exec(trimmed)
  const hex = prefixedMatch
    ? prefixedMatch[1]!
    : RAW_HEX_64_RE.test(trimmed)
      ? trimmed
      : null
  if (hex === null) return false

  const provided = Buffer.from(hex, "hex")
  const expected = createHmac("sha256", opts.secret).update(opts.rawBody).digest()
  if (provided.length !== expected.length) return false
  return timingSafeEqual(expected, provided)
}

export type DevinWebhookEventType =
  | "session.message"
  | "session.status_changed"
  | "session.blocked"
  | "session.pr_created"
  | "session.finished"
  | "session.stopped"
  | "session.failed"
  | "unknown"

export interface ParsedDevinWebhookEvent {
  readonly eventType: DevinWebhookEventType
  readonly rawEventType: string
  readonly deliveryId: string
  readonly sessionId: string
  readonly title?: string | undefined
  readonly status?: DevinSessionStatus | undefined
  readonly message?: string | undefined
  readonly messageRole?: "user" | "assistant" | "system" | undefined
  readonly blockingQuestion?: string | undefined
  readonly pullRequests: ReadonlyArray<ExtractedPullRequestLink>
  readonly structuredOutput?: Record<string, unknown> | undefined
  readonly accountId?: string | undefined
  readonly runtimeId?: string | undefined
  readonly conversationId?: string | undefined
  readonly turnId?: string | undefined
  readonly timestampMs: number
}

const normalizeDevinWebhookEventType = (
  rawEvent: string,
  status: DevinSessionStatus | undefined,
  hasPr: boolean
): DevinWebhookEventType => {
  const lower = rawEvent.trim().toLowerCase()
  if (lower === "session.message" || lower === "message.created" || lower === "message") {
    return "session.message"
  }
  if (lower === "session.blocked" || lower === "session.needs_input" || lower === "session.waiting_for_input") {
    return "session.blocked"
  }
  if (lower === "session.pr_created" || lower === "pull_request.created" || lower === "session.pull_request") {
    return "session.pr_created"
  }
  if (lower === "session.finished" || lower === "session.completed") {
    return "session.finished"
  }
  if (lower === "session.stopped" || lower === "session.cancelled" || lower === "session.canceled") {
    return "session.stopped"
  }
  if (lower === "session.failed" || lower === "session.error") {
    return "session.failed"
  }
  if (lower === "session.status_changed" || lower === "session.updated" || lower === "status_changed") {
    if (status === "blocked") return "session.blocked"
    if (status === "finished") return "session.finished"
    if (status === "stopped") return "session.stopped"
    if (status === "failed") return "session.failed"
    if (hasPr) return "session.pr_created"
    return "session.status_changed"
  }
  return "unknown"
}

export const parseDevinWebhookPayload = (input: {
  readonly rawBody: string
  readonly payload: unknown
  readonly deliveryIdHeader?: string | null | undefined
  readonly nowMs?: number | undefined
}): ParsedDevinWebhookEvent => {
  const nowMs = input.nowMs ?? Date.now()
  const root = asJsonRecord(input.payload) ?? {}
  const data = asJsonRecord(root["data"]) ?? asJsonRecord(root["session"]) ?? root
  const metadata = asJsonRecord(root["metadata"]) ?? asJsonRecord(data["metadata"]) ?? {}

  const rawEventType = String(root["event"] ?? root["type"] ?? root["event_type"] ?? "").trim()
  const sessionId = String(
    data["session_id"] ?? root["session_id"] ?? data["id"] ?? root["sessionId"] ?? ""
  ).trim()

  const rawStatus = data["status_enum"] ?? data["status"] ?? root["status"]
  const status = rawStatus !== undefined ? normalizeDevinSessionStatus(rawStatus) : undefined

  const msgObj = asJsonRecord(root["message"]) ?? asJsonRecord(data["message"])
  const message =
    typeof root["message"] === "string"
      ? root["message"]
      : typeof data["message"] === "string"
        ? data["message"]
        : typeof msgObj?.["text"] === "string"
          ? msgObj["text"]
          : typeof msgObj?.["content"] === "string"
            ? msgObj["content"]
            : typeof data["text"] === "string"
              ? data["text"]
              : undefined

  const rawMsgRole = String(msgObj?.["role"] ?? data["role"] ?? "assistant").trim().toLowerCase()
  const messageRole: "user" | "assistant" | "system" =
    rawMsgRole === "user" ? "user" : rawMsgRole === "system" ? "system" : "assistant"

  const structuredOutput =
    asJsonRecord(data["structured_output"]) ?? asJsonRecord(root["structured_output"]) ?? undefined
  const pullRequests = extractPullRequestLinksFromUnknown({
    pull_request: data["pull_request"] ?? root["pull_request"],
    pull_requests: data["pull_requests"] ?? root["pull_requests"],
    pr_url: data["pr_url"] ?? root["pr_url"],
    structured_output: structuredOutput,
    message
  })

  const eventType = normalizeDevinWebhookEventType(rawEventType, status, pullRequests.length > 0)

  let blockingQuestion: string | undefined
  for (const candidate of [
    data["question"],
    data["blocked_reason"],
    root["question"],
    root["blocked_reason"],
    structuredOutput?.["question"]
  ]) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      blockingQuestion = sanitizeProviderShortText(candidate, 500)
      break
    }
  }
  if (!blockingQuestion && eventType === "session.blocked") {
    blockingQuestion = message
      ? sanitizeProviderShortText(message, 500)
      : "Devin is blocked and waiting for your response."
  }

  const headerDelivery = (input.deliveryIdHeader ?? "").trim()
  const payloadDelivery = String(
    root["delivery_id"] ?? root["event_id"] ?? root["id"] ?? ""
  ).trim()
  const deliveryId =
    headerDelivery.length > 0
      ? headerDelivery
      : payloadDelivery.length > 0
        ? payloadDelivery
        : `sha256_${sha256Hex(`${rawEventType}:${sessionId}:${input.rawBody}`).slice(0, 32)}`

  const titleCandidate =
    typeof data["title"] === "string" && data["title"].trim().length > 0
      ? data["title"].trim()
      : typeof root["title"] === "string" && root["title"].trim().length > 0
        ? root["title"].trim()
        : undefined

  const readOptStr = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined

  const timestampMs = parseTimestampMs(
    root["timestamp"] ?? root["created_at"] ?? data["updated_at"],
    nowMs
  )

  return {
    eventType,
    rawEventType,
    deliveryId,
    sessionId,
    ...(titleCandidate !== undefined ? { title: titleCandidate } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(message !== undefined ? { message } : {}),
    messageRole,
    ...(blockingQuestion !== undefined ? { blockingQuestion } : {}),
    pullRequests,
    ...(structuredOutput !== undefined ? { structuredOutput } : {}),
    ...(readOptStr(metadata["accountId"] ?? root["accountId"]) !== undefined
      ? { accountId: readOptStr(metadata["accountId"] ?? root["accountId"]) }
      : {}),
    ...(readOptStr(metadata["runtimeId"] ?? root["runtimeId"]) !== undefined
      ? { runtimeId: readOptStr(metadata["runtimeId"] ?? root["runtimeId"]) }
      : {}),
    ...(readOptStr(metadata["conversationId"] ?? root["conversationId"]) !== undefined
      ? { conversationId: readOptStr(metadata["conversationId"] ?? root["conversationId"]) }
      : {}),
    ...(readOptStr(metadata["turnId"] ?? root["turnId"]) !== undefined
      ? { turnId: readOptStr(metadata["turnId"] ?? root["turnId"]) }
      : {}),
    timestampMs
  }
}

export interface DevinEventTranslation {
  readonly events: ReadonlyArray<CloudSyncEventInput>
  readonly notifications: ReadonlyArray<{
    readonly triggerKind: NotificationTriggerKind
    readonly detail: string
    readonly discriminator: string
  }>
}

/**
 * Translates a Devin session update or signed webhook payload into canonical
 * `openagents.chat.event.v2` events and mobile push triggers.
 */
export const translateDevinWebhookToCanonicalEvents = (
  ev: ParsedDevinWebhookEvent
): DevinEventTranslation => {
  const events: Array<CloudSyncEventInput> = []
  const notifications: Array<{
    readonly triggerKind: NotificationTriggerKind
    readonly detail: string
    readonly discriminator: string
  }> = []

  for (const pr of ev.pullRequests) {
    events.push(makePullRequestArtifactEvent(pr, ev.timestampMs))
  }

  switch (ev.eventType) {
    case "session.message": {
      if (ev.message && ev.message.trim().length > 0) {
        events.push(
          sanitizeCloudEventInputForStorage({
            kind: ev.messageRole === "user" ? "user_message" : "text_delta",
            text: ev.message,
            createdAtMs: ev.timestampMs
          })
        )
      }
      break
    }
    case "session.status_changed": {
      events.push(
        sanitizeCloudEventInputForStorage({
          kind: "started",
          text: ev.message ?? `Devin status: ${ev.status ?? "working"}`,
          stopReason: `phase:devin_${ev.status ?? "working"}`,
          createdAtMs: ev.timestampMs
        })
      )
      break
    }
    case "session.blocked": {
      const question = ev.blockingQuestion ?? "Devin requires input to continue."
      events.push(
        sanitizeCloudEventInputForStorage({
          kind: "approval",
          approvalStatus: "requested",
          text: question,
          toolName: "devin_question",
          toolArgs: ev.sessionId,
          question: true,
          options: ["Reply to Devin"],
          createdAtMs: ev.timestampMs
        })
      )
      notifications.push({
        triggerKind: "waiting_on_user",
        detail: question,
        discriminator: `devin:${ev.sessionId}:${ev.deliveryId}`
      })
      break
    }
    case "session.pr_created": {
      const firstPr = ev.pullRequests[0]
      const summary =
        ev.message && ev.message.trim().length > 0
          ? ev.message.trim()
          : firstPr
            ? `Opened pull request ${firstPr.url}`
            : "Devin opened a pull request."
      events.push(
        sanitizeCloudEventInputForStorage({
          kind: "text_delta",
          text: summary,
          createdAtMs: ev.timestampMs
        })
      )
      notifications.push({
        triggerKind: "ready_for_review",
        detail: firstPr ? firstPr.url : summary,
        discriminator: `devin:pr:${ev.sessionId}:${firstPr?.number ?? ev.deliveryId}`
      })
      break
    }
    case "session.finished": {
      const summary =
        ev.message?.trim() ||
        (typeof ev.structuredOutput?.["summary"] === "string"
          ? ev.structuredOutput["summary"].trim()
          : "") ||
        (ev.pullRequests[0] ? `Completed with PR ${ev.pullRequests[0].url}` : "Devin session finished.")
      events.push(
        sanitizeCloudEventInputForStorage({
          kind: "completed",
          text: summary,
          stopReason: "finished",
          createdAtMs: ev.timestampMs
        })
      )
      notifications.push({
        triggerKind: ev.pullRequests.length > 0 ? "ready_for_review" : "turn_completed",
        detail: summary,
        discriminator: `devin:finished:${ev.sessionId}:${ev.deliveryId}`
      })
      break
    }
    case "session.stopped": {
      events.push(
        sanitizeCloudEventInputForStorage({
          kind: "cancelled",
          text: ev.message ?? "Devin session stopped.",
          stopReason: "stopped",
          createdAtMs: ev.timestampMs
        })
      )
      break
    }
    case "session.failed": {
      const errText = ev.message?.trim() || "Devin session failed."
      events.push(
        sanitizeCloudEventInputForStorage({
          kind: "failed",
          text: errText,
          failed: true,
          stopReason: "failed",
          createdAtMs: ev.timestampMs
        })
      )
      notifications.push({
        triggerKind: "turn_failed",
        detail: errText,
        discriminator: `devin:failed:${ev.sessionId}:${ev.deliveryId}`
      })
      break
    }
    case "unknown": {
      if (ev.message && ev.message.trim().length > 0) {
        events.push(
          sanitizeCloudEventInputForStorage({
            kind: "text_delta",
            text: ev.message,
            createdAtMs: ev.timestampMs
          })
        )
      }
      break
    }
  }

  return { events, notifications }
}

export interface ProcessDevinWebhookInput {
  readonly rawBody: string
  readonly signatureHeader: string | null | undefined
  readonly deliveryIdHeader?: string | null | undefined
  readonly secret: string
  readonly webhookStateStore: GitHubWebhookStateStoreApi
  readonly sink: RemoteEventSink
  readonly threadTitle?: string | undefined
}

export interface ProcessDevinWebhookResult {
  readonly ok: true
  readonly duplicate: boolean
  readonly deliveryId: string
  readonly eventType: DevinWebhookEventType
  readonly sessionId: string
  readonly eventsEmitted: number
  readonly notificationsTriggered: number
  readonly pullRequests: ReadonlyArray<ExtractedPullRequestLink>
}

export const processSignedDevinWebhook = (
  input: ProcessDevinWebhookInput
): Effect.Effect<ProcessDevinWebhookResult, RemoteRuntimeError> =>
  Effect.gen(function*() {
    if (!input.secret || input.secret.trim().length === 0) {
      return yield* Effect.fail(
        new RemoteRuntimeError(
          "Devin webhook signing secret is not configured.",
          503,
          "webhook_unconfigured"
        )
      )
    }

    const valid = verifyDevinWebhookSignature({
      rawBody: input.rawBody,
      signatureHeader: input.signatureHeader,
      secret: input.secret
    })
    if (!valid) {
      return yield* Effect.fail(
        new RemoteRuntimeError("Invalid Devin webhook HMAC-SHA256 signature.", 401, "invalid_signature")
      )
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(input.rawBody)
    } catch {
      return yield* Effect.fail(
        new RemoteRuntimeError("Invalid JSON in Devin webhook body.", 400, "invalid_input")
      )
    }

    const parsed = parseDevinWebhookPayload({
      rawBody: input.rawBody,
      payload: parsedJson,
      deliveryIdHeader: input.deliveryIdHeader
    })

    const dedupeKey = `devin:${parsed.deliveryId}`
    const claim = yield* input.webhookStateStore
      .claimDelivery(dedupeKey, { eventName: parsed.eventType })
      .pipe(
        Effect.mapError(
          (err) =>
            new RemoteRuntimeError(
              `Webhook delivery dedupe failed: ${err.message}`,
              503,
              "upstream_error"
            )
        )
      )

    if (claim.duplicate) {
      return {
        ok: true,
        duplicate: true,
        deliveryId: parsed.deliveryId,
        eventType: parsed.eventType,
        sessionId: parsed.sessionId,
        eventsEmitted: 0,
        notificationsTriggered: 0,
        pullRequests: parsed.pullRequests
      }
    }

    const translation = translateDevinWebhookToCanonicalEvents(parsed)
    for (const ev of translation.events) {
      yield* input.sink.emitEvent(ev, { sourceDevice: "devin-cloud" })
    }

    let notificationsTriggered = 0
    if (input.sink.notifyPush) {
      for (const notif of translation.notifications) {
        yield* input.sink.notifyPush({
          triggerKind: notif.triggerKind,
          threadTitle: input.threadTitle ?? parsed.title ?? `Devin ${parsed.sessionId}`,
          detail: notif.detail,
          discriminator: notif.discriminator
        })
        notificationsTriggered += 1
      }
    }

    return {
      ok: true,
      duplicate: false,
      deliveryId: parsed.deliveryId,
      eventType: parsed.eventType,
      sessionId: parsed.sessionId,
      eventsEmitted: translation.events.length,
      notificationsTriggered,
      pullRequests: parsed.pullRequests
    }
  })

/**
 * Emits initial Devin session state (creation / steer response) into canonical
 * `openagents.chat.event.v2` events and triggers mobile notifications if the
 * returned session is already blocked, finished, or failed.
 */
export const emitDevinSessionSnapshot = (
  session: DevinSessionRecord,
  sink: RemoteEventSink
): Effect.Effect<number, RemoteRuntimeError> =>
  Effect.gen(function*() {
    let emitted = 0
    yield* sink.emitEvent(
      sanitizeCloudEventInputForStorage({
        kind: "started",
        text: session.url ? `Devin session ${session.sessionId} (${session.url})` : `Devin session ${session.sessionId}`,
        stopReason: `phase:devin_${session.status}`,
        createdAtMs: session.createdAtMs
      }),
      { sourceDevice: "devin-cloud" }
    )
    emitted += 1

    for (const pr of session.pullRequests) {
      yield* sink.emitEvent(makePullRequestArtifactEvent(pr, session.updatedAtMs), {
        sourceDevice: "devin-cloud"
      })
      emitted += 1
    }

    for (const msg of session.messages) {
      if (msg.role === "assistant") {
        yield* sink.emitEvent(
          sanitizeCloudEventInputForStorage({
            kind: "text_delta",
            text: msg.text,
            createdAtMs: msg.createdAtMs
          }),
          { sourceDevice: "devin-cloud" }
        )
        emitted += 1
      }
    }

    if (session.status === "blocked") {
      const q = session.blockingQuestion ?? "Devin requires input to continue."
      yield* sink.emitEvent(
        sanitizeCloudEventInputForStorage({
          kind: "approval",
          approvalStatus: "requested",
          text: q,
          toolName: "devin_question",
          toolArgs: session.sessionId,
          question: true,
          options: ["Reply to Devin"],
          createdAtMs: session.updatedAtMs
        }),
        { sourceDevice: "devin-cloud" }
      )
      emitted += 1
      if (sink.notifyPush) {
        yield* sink.notifyPush({
          triggerKind: "waiting_on_user",
          threadTitle: session.title,
          detail: q,
          discriminator: `devin:blocked:${session.sessionId}`
        })
      }
    } else if (session.status === "finished") {
      const lastAssistant = [...session.messages].reverse().find((m) => m.role === "assistant")
      const summary =
        lastAssistant?.text ??
        (session.pullRequests[0]
          ? `Completed with PR ${session.pullRequests[0].url}`
          : "Devin session finished.")
      yield* sink.emitEvent(
        sanitizeCloudEventInputForStorage({
          kind: "completed",
          text: summary,
          stopReason: "finished",
          createdAtMs: session.updatedAtMs
        }),
        { sourceDevice: "devin-cloud" }
      )
      emitted += 1
      if (sink.notifyPush) {
        yield* sink.notifyPush({
          triggerKind: session.pullRequests.length > 0 ? "ready_for_review" : "turn_completed",
          threadTitle: session.title,
          detail: summary,
          discriminator: `devin:finished:${session.sessionId}`
        })
      }
    } else if (session.status === "failed") {
      yield* sink.emitEvent(
        sanitizeCloudEventInputForStorage({
          kind: "failed",
          text: "Devin session failed.",
          failed: true,
          stopReason: "failed",
          createdAtMs: session.updatedAtMs
        }),
        { sourceDevice: "devin-cloud" }
      )
      emitted += 1
      if (sink.notifyPush) {
        yield* sink.notifyPush({
          triggerKind: "turn_failed",
          threadTitle: session.title,
          detail: "Devin session failed.",
          discriminator: `devin:failed:${session.sessionId}`
        })
      }
    }

    return emitted
  })

// Re-export Redacted type convenience for callers
export type { Redacted }
