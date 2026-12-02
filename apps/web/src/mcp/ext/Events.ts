import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { Clock, Context, Data, Effect, Layer, Schema } from "effect"
import type { McpAccountContext } from "../OAuthServer.ts"

/**
 * Pure Effect implementation of MCP Events (`io.modelcontextprotocol/events`, `SEP-3415`):
 *  - `events/subscribe`, `events/unsubscribe`, `events/list_subscriptions`, `events/list`
 *  - Cursor-paginated durable event log with event ID deduplication
 *  - SSRF-safe webhook target validation (HTTPS required; blocks private/link-local/metadata IPs)
 *  - HMAC-SHA256 webhook payload signing (`X-MCP-Signature-256: t=<sec>,v1=<hex>`) and
 *    constant-time verification with replay window protection
 */

export const MCP_EVENTS_EXTENSION_ID = "io.modelcontextprotocol/events" as const

export class McpEventsError extends Data.TaggedError("McpEventsError")<{
  readonly code: number
  readonly message: string
}> {}

export const EventSubscribeParamsSchema = Schema.Struct({
  eventTypes: Schema.Array(Schema.String),
  webhookUrl: Schema.optional(Schema.String),
  webhookSecret: Schema.optional(Schema.String),
  filter: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})

export const EventUnsubscribeParamsSchema = Schema.Struct({
  subscriptionId: Schema.String
})

export const EventListParamsSchema = Schema.Struct({
  cursor: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.Number),
  eventTypes: Schema.optional(Schema.Array(Schema.String))
})

export interface McpEventSubscription {
  readonly subscriptionId: string
  readonly accountId: string
  readonly eventTypes: ReadonlyArray<string>
  readonly webhookUrl?: string | undefined
  readonly webhookSecret?: string | undefined
  readonly filter?: Readonly<Record<string, unknown>> | undefined
  readonly createdAtMs: number
}

export interface McpEventSubscriptionPublic {
  readonly subscriptionId: string
  readonly eventTypes: ReadonlyArray<string>
  readonly webhookUrl?: string | undefined
  readonly hasWebhookSecret: boolean
  readonly filter?: Readonly<Record<string, unknown>> | undefined
  readonly createdAt: string
}

export interface McpEventRecord {
  readonly id: string
  readonly cursor: string
  readonly seq: number
  readonly accountId: string
  readonly eventType: string
  readonly payload: Readonly<Record<string, unknown>>
  readonly occurredAt: string
  readonly occurredAtMs: number
}

export interface McpEventsListResult {
  readonly events: ReadonlyArray<{
    readonly id: string
    readonly eventType: string
    readonly payload: Readonly<Record<string, unknown>>
    readonly occurredAt: string
  }>
  readonly nextCursor?: string | undefined
  readonly hasMore: boolean
}

export interface WebhookDeliveryRecord {
  readonly subscriptionId: string
  readonly webhookUrl: string
  readonly eventId: string
  readonly status: number
  readonly ok: boolean
}

const PRIVATE_IP_PATTERNS = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^::1$/,
  /^\[::1\]$/,
  /^fc/i,
  /^fd/i,
  /^fe80:/i
]

/**
 * SSRF-safe webhook URL validation:
 *  - Requires HTTPS (loopback HTTP allowed ONLY when `allowLoopback: true` for tests/dev)
 *  - Blocks RFC 1918, loopback, link-local, and cloud metadata (`169.254.169.254`, `metadata.google.internal`) hosts
 */
export const validateWebhookUrl = (
  rawUrl: string,
  options?: { readonly allowLoopback?: boolean | undefined }
): Effect.Effect<string, McpEventsError> =>
  Effect.suspend(() => {
    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      return Effect.fail(new McpEventsError({ code: -32602, message: "Malformed webhookUrl" }))
    }
    if (parsed.username || parsed.password) {
      return Effect.fail(
        new McpEventsError({ code: -32602, message: "Webhook URL must not contain embedded credentials" })
      )
    }
    const host = parsed.hostname.toLowerCase()
    const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]"

    if (options?.allowLoopback === true && isLoopback && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
      return Effect.succeed(parsed.toString())
    }
    if (parsed.protocol !== "https:") {
      return Effect.fail(
        new McpEventsError({ code: -32602, message: "Webhook URL must use HTTPS" })
      )
    }
    if (
      isLoopback ||
      host.endsWith(".localhost") ||
      host.endsWith(".internal") ||
      host === "metadata.google.internal" ||
      PRIVATE_IP_PATTERNS.some((re) => re.test(host))
    ) {
      return Effect.fail(
        new McpEventsError({
          code: -32602,
          message: `Webhook host '${host}' is blocked by SSRF policy`
        })
      )
    }
    return Effect.succeed(parsed.toString())
  })

/**
 * Computes an `X-MCP-Signature-256` header (`t=<unixSec>,v1=<hmacSha256Hex>`).
 */
export const signWebhookPayload = (
  secret: string,
  timestampSec: number,
  rawBody: string
): string => {
  const sig = createHmac("sha256", secret)
    .update(`${timestampSec}.${rawBody}`, "utf8")
    .digest("hex")
  return `t=${timestampSec},v1=${sig}`
}

/**
 * Verifies an incoming `X-MCP-Signature-256` header using constant-time comparison
 * and enforces a bounded replay window (default 300s).
 */
export const verifyWebhookSignature = (options: {
  readonly secret: string
  readonly signatureHeader: string | null | undefined
  readonly rawBody: string
  readonly nowMs?: number | undefined
  readonly maxSkewSeconds?: number | undefined
}): boolean => {
  if (!options.secret || !options.signatureHeader) return false
  const parts = options.signatureHeader.split(",").map((p) => p.trim())
  let tsStr = ""
  let v1 = ""
  for (const part of parts) {
    if (part.startsWith("t=")) tsStr = part.slice(2).trim()
    else if (part.startsWith("v1=")) v1 = part.slice(3).trim()
  }
  const ts = Number(tsStr)
  if (!Number.isInteger(ts) || v1.length !== 64 || !/^[0-9a-f]{64}$/i.test(v1)) {
    return false
  }
  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000)
  const maxSkew = options.maxSkewSeconds ?? 300
  if (Math.abs(nowSec - ts) > maxSkew) return false

  const expected = createHmac("sha256", options.secret)
    .update(`${ts}.${options.rawBody}`, "utf8")
    .digest("hex")
  const a = Buffer.from(v1.toLowerCase(), "utf8")
  const b = Buffer.from(expected.toLowerCase(), "utf8")
  return a.length === b.length && timingSafeEqual(a, b)
}

export interface McpEventsApi {
  readonly subscribe: (
    accountId: string,
    params: typeof EventSubscribeParamsSchema.Type
  ) => Effect.Effect<McpEventSubscriptionPublic, McpEventsError>
  readonly unsubscribe: (
    accountId: string,
    subscriptionId: string
  ) => Effect.Effect<{ readonly unsubscribed: boolean; readonly subscriptionId: string }>
  readonly listSubscriptions: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<McpEventSubscriptionPublic>>
  readonly getSubscriptionSecret: (
    subscriptionId: string
  ) => Effect.Effect<{ readonly accountId: string; readonly secret: string } | null>
  readonly listEvents: (
    accountId: string,
    params?: typeof EventListParamsSchema.Type | undefined
  ) => Effect.Effect<McpEventsListResult, McpEventsError>
  readonly publishEvent: (options: {
    readonly accountId: string
    readonly eventType: string
    readonly payload: Readonly<Record<string, unknown>>
    readonly idempotencyKey?: string | undefined
    readonly deliverWebhooks?: boolean | undefined
  }) => Effect.Effect<{
    readonly event: McpEventRecord
    readonly deduplicated: boolean
    readonly deliveries: ReadonlyArray<WebhookDeliveryRecord>
  }>
}

export interface McpEventsConfig {
  readonly allowLoopbackWebhooks?: boolean | undefined
  readonly maxRetainedEventsPerAccount?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

const toPublicSubscription = (sub: McpEventSubscription): McpEventSubscriptionPublic => ({
  subscriptionId: sub.subscriptionId,
  eventTypes: [...sub.eventTypes],
  ...(sub.webhookUrl !== undefined ? { webhookUrl: sub.webhookUrl } : {}),
  hasWebhookSecret: Boolean(sub.webhookSecret),
  ...(sub.filter !== undefined ? { filter: sub.filter } : {}),
  createdAt: new Date(sub.createdAtMs).toISOString()
})

const matchesEventType = (
  subscribed: ReadonlyArray<string>,
  eventType: string
): boolean => {
  if (subscribed.length === 0 || subscribed.includes("*")) return true
  return subscribed.some((pattern) => {
    if (pattern === eventType) return true
    if (pattern.endsWith(".*")) {
      const prefix = pattern.slice(0, -1)
      return eventType.startsWith(prefix)
    }
    return false
  })
}

export class McpEvents extends Context.Service<McpEvents, McpEventsApi>()(
  "openagents/mcp/ext/Events"
) {
  static readonly makeMemory = (config?: McpEventsConfig): McpEventsApi => {
    const maxRetained = Math.max(32, config?.maxRetainedEventsPerAccount ?? 1_000)
    const fetchFn = config?.fetchImpl ?? fetch
    const subscriptions = new Map<string, McpEventSubscription>()
    const eventsByAccount = new Map<string, Array<McpEventRecord>>()
    const idempotencyIndex = new Map<string, McpEventRecord>()
    let nextSeq = 0

    return McpEvents.of({
      subscribe: (accountId, params) =>
        Effect.gen(function*() {
          const eventTypes = params.eventTypes.map((t) => t.trim()).filter((t) => t.length > 0)
          if (eventTypes.length === 0) {
            return yield* Effect.fail(
              new McpEventsError({ code: -32602, message: "At least one eventType is required" })
            )
          }
          let validatedUrl: string | undefined
          if (params.webhookUrl !== undefined && params.webhookUrl.trim().length > 0) {
            validatedUrl = yield* validateWebhookUrl(params.webhookUrl.trim(), {
              allowLoopback: config?.allowLoopbackWebhooks
            })
          }
          const nowMs = yield* Clock.currentTimeMillis
          const subscriptionId = `evsub_${randomBytes(12).toString("hex")}`
          const sub: McpEventSubscription = {
            subscriptionId,
            accountId,
            eventTypes,
            ...(validatedUrl !== undefined ? { webhookUrl: validatedUrl } : {}),
            ...(params.webhookSecret ? { webhookSecret: params.webhookSecret } : {}),
            ...(params.filter !== undefined ? { filter: params.filter } : {}),
            createdAtMs: nowMs
          }
          subscriptions.set(subscriptionId, sub)
          return toPublicSubscription(sub)
        }),

      unsubscribe: (accountId, subscriptionId) =>
        Effect.sync(() => {
          const existing = subscriptions.get(subscriptionId)
          if (!existing || existing.accountId !== accountId) {
            return { unsubscribed: false, subscriptionId }
          }
          subscriptions.delete(subscriptionId)
          return { unsubscribed: true, subscriptionId }
        }),

      listSubscriptions: (accountId) =>
        Effect.sync(() => {
          const out: Array<McpEventSubscriptionPublic> = []
          for (const sub of subscriptions.values()) {
            if (sub.accountId === accountId) out.push(toPublicSubscription(sub))
          }
          return out
        }),

      getSubscriptionSecret: (subscriptionId) =>
        Effect.sync(() => {
          const sub = subscriptions.get(subscriptionId)
          if (!sub || !sub.webhookSecret) return null
          return { accountId: sub.accountId, secret: sub.webhookSecret }
        }),

      listEvents: (accountId, params) =>
        Effect.suspend(() => {
          const list = eventsByAccount.get(accountId) ?? []
          let afterSeq = 0
          if (params?.cursor !== undefined && params.cursor.trim().length > 0) {
            const parsed = Number(params.cursor.replace(/^cur_/, ""))
            if (!Number.isInteger(parsed) || parsed < 0) {
              return Effect.fail(
                new McpEventsError({ code: -32602, message: `Invalid cursor '${params.cursor}'` })
              )
            }
            afterSeq = parsed
          }
          const limit = Math.max(1, Math.min(200, Math.floor(params?.limit ?? 50)))
          const filterTypes = params?.eventTypes ?? []
          const matching = list.filter(
            (ev) =>
              ev.seq > afterSeq &&
              (filterTypes.length === 0 || matchesEventType(filterTypes, ev.eventType))
          )
          const page = matching.slice(0, limit)
          const hasMore = matching.length > limit
          const nextCursor = page.length > 0 ? page[page.length - 1]!.cursor : undefined
          return Effect.succeed({
            events: page.map((ev) => ({
              id: ev.id,
              eventType: ev.eventType,
              payload: ev.payload,
              occurredAt: ev.occurredAt
            })),
            ...(nextCursor !== undefined ? { nextCursor } : {}),
            hasMore
          })
        }),

      publishEvent: (options) =>
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          if (options.idempotencyKey) {
            const dupKey = `${options.accountId}\0${options.idempotencyKey}`
            const existing = idempotencyIndex.get(dupKey)
            if (existing) {
              return { event: existing, deduplicated: true, deliveries: [] }
            }
          }

          nextSeq += 1
          const event: McpEventRecord = {
            id: `evt_${randomBytes(10).toString("hex")}`,
            cursor: `cur_${nextSeq}`,
            seq: nextSeq,
            accountId: options.accountId,
            eventType: options.eventType,
            payload: options.payload,
            occurredAt: new Date(nowMs).toISOString(),
            occurredAtMs: nowMs
          }

          let list = eventsByAccount.get(options.accountId)
          if (!list) {
            list = []
            eventsByAccount.set(options.accountId, list)
          }
          list.push(event)
          if (list.length > maxRetained) {
            list.splice(0, list.length - maxRetained)
          }
          if (options.idempotencyKey) {
            idempotencyIndex.set(`${options.accountId}\0${options.idempotencyKey}`, event)
          }

          const deliveries: Array<WebhookDeliveryRecord> = []
          if (options.deliverWebhooks !== false) {
            const rawBody = JSON.stringify({
              id: event.id,
              eventType: event.eventType,
              occurredAt: event.occurredAt,
              payload: event.payload
            })
            const tsSec = Math.floor(nowMs / 1000)

            for (const sub of subscriptions.values()) {
              if (
                sub.accountId !== options.accountId ||
                !sub.webhookUrl ||
                !matchesEventType(sub.eventTypes, options.eventType)
              ) {
                continue
              }
              const headers: Record<string, string> = {
                "content-type": "application/json",
                "x-mcp-event-id": event.id,
                "x-mcp-subscription-id": sub.subscriptionId,
                ...(sub.webhookSecret
                  ? {
                      "x-mcp-signature-256": signWebhookPayload(sub.webhookSecret, tsSec, rawBody)
                    }
                  : {})
              }
              const delivery = yield* Effect.tryPromise({
                try: async () => {
                  const res = await fetchFn(sub.webhookUrl!, {
                    method: "POST",
                    headers,
                    body: rawBody
                  })
                  return {
                    subscriptionId: sub.subscriptionId,
                    webhookUrl: sub.webhookUrl!,
                    eventId: event.id,
                    status: res.status,
                    ok: res.ok
                  }
                },
                catch: () => ({
                  subscriptionId: sub.subscriptionId,
                  webhookUrl: sub.webhookUrl!,
                  eventId: event.id,
                  status: 0,
                  ok: false
                })
              }).pipe(Effect.catch((fallback) => Effect.succeed(fallback)))
              deliveries.push(delivery)
            }
          }

          return { event, deduplicated: false, deliveries }
        })
    })
  }

  static readonly layerMemory = (config?: McpEventsConfig) =>
    Layer.succeed(McpEvents, McpEvents.makeMemory(config))
}

export const isEventsMethod = (method: string | undefined): boolean =>
  method === "events/subscribe" ||
  method === "events/unsubscribe" ||
  method === "events/list_subscriptions" ||
  method === "events/list"

/**
 * Dispatches JSON-RPC 2.0 `events/*` requests (`SEP-3415`) against `McpEvents`.
 */
export const handleEventsJsonRpc = (
  envelope: {
    readonly id: string | number
    readonly method: string
    readonly params?: unknown
  },
  account: McpAccountContext,
  events: McpEventsApi
): Effect.Effect<
  | { readonly jsonrpc: "2.0"; readonly id: string | number; readonly result: unknown }
  | { readonly jsonrpc: "2.0"; readonly id: string | number; readonly error: { readonly code: number; readonly message: string } }
> =>
  Effect.gen(function*() {
    const rawParams = envelope.params ?? {}
    if (envelope.method === "events/subscribe") {
      const decoded = yield* Schema.decodeUnknownEffect(EventSubscribeParamsSchema)(rawParams).pipe(
        Effect.mapError((err) => new McpEventsError({ code: -32602, message: String(err) }))
      )
      const sub = yield* events.subscribe(account.accountId, decoded)
      return { jsonrpc: "2.0" as const, id: envelope.id, result: sub }
    }
    if (envelope.method === "events/unsubscribe") {
      const decoded = yield* Schema.decodeUnknownEffect(EventUnsubscribeParamsSchema)(rawParams).pipe(
        Effect.mapError((err) => new McpEventsError({ code: -32602, message: String(err) }))
      )
      const res = yield* events.unsubscribe(account.accountId, decoded.subscriptionId)
      return { jsonrpc: "2.0" as const, id: envelope.id, result: res }
    }
    if (envelope.method === "events/list_subscriptions") {
      const subs = yield* events.listSubscriptions(account.accountId)
      return { jsonrpc: "2.0" as const, id: envelope.id, result: { subscriptions: subs } }
    }
    if (envelope.method === "events/list") {
      const decoded = yield* Schema.decodeUnknownEffect(EventListParamsSchema)(rawParams).pipe(
        Effect.mapError((err) => new McpEventsError({ code: -32602, message: String(err) }))
      )
      const res = yield* events.listEvents(account.accountId, decoded)
      return { jsonrpc: "2.0" as const, id: envelope.id, result: res }
    }
    return yield* Effect.fail(
      new McpEventsError({ code: -32601, message: `Method not found: ${envelope.method}` })
    )
  }).pipe(
    Effect.catch((err) =>
      Effect.succeed({
        jsonrpc: "2.0" as const,
        id: envelope.id,
        error: { code: err.code, message: err.message }
      })
    )
  )
