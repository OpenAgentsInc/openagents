/**
 * Typed Realtime Channels, Pre-Upgrade Middleware, Event Fan-Out & Memory-Amplification
 * Hardening (`@openagentsinc/server-core/server/broadcast`).
 *
 * Enforces mandatory transport & heap safety invariants:
 * 1. Pre-Upgrade Middleware (`runPreUpgradeMiddleware`): executes origin, proxy, IPv6 `/64`
 *    rate-limit, and auth checks BEFORE completing `101 Switching Protocols` WebSocket upgrades
 *    or holding open SSE sockets — rejected peers allocate `0` socket slots.
 * 2. Public Channel `channel_data` Drop: on `channels.public(...)` subscriptions, untrusted
 *    client `channel_data` is unconditionally discarded as raw bytes WITHOUT `JSON.parse`.
 * 3. Authorize-Before-Parse on Private & Presence Channels: runs server-side `authorize` /
 *    `authorizeMember` BEFORE parsing `channel_data`, enforces strict byte-length, container
 *    nesting depth (`<= 32`), and total key-count (`<= 1_000`) bounds, and derives presence
 *    member `{ id, info }` strictly from server `authorizeMember` return values.
 */
import * as crypto from "node:crypto"
import { Context, Effect, Layer, Result, Schema } from "effect"

export const DEFAULT_MAX_CHANNEL_DATA_BYTES = 4_096 as const
export const DEFAULT_MAX_CHANNEL_DATA_DEPTH = 16 as const
export const DEFAULT_MAX_CHANNEL_DATA_KEYS = 128 as const
export const HARD_MAX_CHANNEL_DATA_DEPTH = 32 as const
export const HARD_MAX_CHANNEL_DATA_KEYS = 1_000 as const

export const BroadcastErrorCode = Schema.Literals([
  "channel_not_registered",
  "channel_unauthorized",
  "channel_data_too_large",
  "channel_data_invalid_json",
  "channel_data_complexity_exceeded",
  "event_schema_invalid",
  "pre_upgrade_rejected",
  "sink_delivery_failed"
])
export type BroadcastErrorCode = typeof BroadcastErrorCode.Type

export class BroadcastError extends Schema.TaggedError<BroadcastError>()("BroadcastError", {
  code: BroadcastErrorCode,
  status: Schema.Int,
  channel: Schema.optional(Schema.String),
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown)
}) {}

export type ChannelKind = "public" | "private" | "presence"

export interface PresenceMember<
  Info extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>
> {
  readonly id: string
  readonly info: Info
}

export interface ChannelAuthAccessor {
  readonly actor?: unknown
  readonly requireActor: <Actor = unknown>() => Effect.Effect<Actor, BroadcastError>
}

export interface ChannelSubscriptionContext<Actor = unknown> {
  readonly socketId: string
  readonly actor?: Actor | undefined
  readonly headers?: Readonly<Record<string, string | undefined>> | undefined
  readonly clientIp?: string | undefined
  readonly auth: ChannelAuthAccessor
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

export function createChannelSubscriptionContext<Actor = unknown>(input: {
  readonly socketId: string
  readonly actor?: Actor | undefined
  readonly headers?: Readonly<Record<string, string | undefined>> | undefined
  readonly clientIp?: string | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}): ChannelSubscriptionContext<Actor> {
  return {
    socketId: input.socketId,
    actor: input.actor,
    headers: input.headers,
    clientIp: input.clientIp,
    metadata: input.metadata,
    auth: {
      actor: input.actor,
      requireActor: <A = unknown>() =>
        input.actor !== undefined && input.actor !== null
          ? Effect.succeed(input.actor as A)
          : Effect.fail(
              new BroadcastError({
                code: "channel_unauthorized",
                status: 401,
                message: "Authentication required for private or presence channel."
              })
            )
    }
  }
}

export type ChannelParams = Readonly<Record<string, string>>

export type PrivateChannelAuthorizer<Actor = unknown> = (
  ctx: ChannelSubscriptionContext<Actor>,
  params: ChannelParams
) => boolean | Promise<boolean> | Effect.Effect<boolean, unknown>

export type PresenceChannelAuthorizer<
  Actor = unknown,
  Info extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>
> = (
  ctx: ChannelSubscriptionContext<Actor>,
  params: ChannelParams
) =>
  | PresenceMember<Info>
  | null
  | false
  | Promise<PresenceMember<Info> | null | false>
  | Effect.Effect<PresenceMember<Info> | null | false, unknown>

export type ChannelEventSchemaMap = Readonly<Record<string, Schema.Top>>

export interface PublicChannelOptions {
  readonly events?: ChannelEventSchemaMap | undefined
}

export interface PrivateChannelOptions<Actor = unknown> {
  readonly authorize: PrivateChannelAuthorizer<Actor>
  readonly events?: ChannelEventSchemaMap | undefined
}

export interface PresenceChannelOptions<
  Actor = unknown,
  Info extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>
> {
  readonly authorizeMember: PresenceChannelAuthorizer<Actor, Info>
  readonly events?: ChannelEventSchemaMap | undefined
}

type CompiledPatternSegment =
  | { readonly kind: "literal"; readonly value: string }
  | { readonly kind: "param"; readonly name: string }

export interface RegisteredChannelDefinition {
  readonly kind: ChannelKind
  readonly pattern: string
  readonly segments: ReadonlyArray<CompiledPatternSegment>
  readonly events: ChannelEventSchemaMap
  readonly authorizePrivate?: PrivateChannelAuthorizer<any> | undefined
  readonly authorizePresence?: PresenceChannelAuthorizer<any, any> | undefined
}

function compileChannelPattern(pattern: string): ReadonlyArray<CompiledPatternSegment> {
  const trimmed = pattern.trim().replace(/^(?:private-|presence-)/, "")
  if (trimmed.length === 0) {
    throw new Error("Channel pattern must be non-empty.")
  }
  const rawSegments = trimmed.split(".")
  return rawSegments.map((seg) => {
    if (seg.startsWith("{") && seg.endsWith("}") && seg.length > 2) {
      const paramName = seg.slice(1, -1).trim()
      if (paramName.length === 0 || !/^[A-Za-z0-9_]+$/.test(paramName)) {
        throw new Error(`Invalid channel parameter "${seg}" in pattern "${pattern}".`)
      }
      return { kind: "param" as const, name: paramName }
    }
    if (seg.length === 0) {
      throw new Error(`Empty segment in channel pattern "${pattern}".`)
    }
    return { kind: "literal" as const, value: seg }
  })
}

function normalizeWireChannelName(channelName: string): {
  readonly cleanName: string
  readonly explicitPrefix: "private" | "presence" | undefined
} {
  const trimmed = channelName.trim()
  if (trimmed.startsWith("presence-")) {
    return { cleanName: trimmed.slice("presence-".length), explicitPrefix: "presence" }
  }
  if (trimmed.startsWith("private-")) {
    return { cleanName: trimmed.slice("private-".length), explicitPrefix: "private" }
  }
  return { cleanName: trimmed, explicitPrefix: undefined }
}

export function matchChannelPattern(
  segments: ReadonlyArray<CompiledPatternSegment>,
  cleanChannelName: string
): ChannelParams | undefined {
  if (
    cleanChannelName.length === 0 ||
    cleanChannelName.length > 256 ||
    cleanChannelName.includes("..") ||
    cleanChannelName.includes("/") ||
    cleanChannelName.includes("\\") ||
    /\s/.test(cleanChannelName)
  ) {
    return undefined
  }
  const parts = cleanChannelName.split(".")
  if (parts.length !== segments.length) return undefined
  const params: Record<string, string> = {}
  for (let i = 0; i < segments.length; i++) {
    const spec = segments[i]!
    const actual = parts[i]!
    if (actual.length === 0) return undefined
    if (spec.kind === "literal") {
      if (actual !== spec.value) return undefined
    } else {
      params[spec.name] = actual
    }
  }
  return params
}

export interface ChannelRegistry {
  readonly public: (pattern: string, options?: PublicChannelOptions | undefined) => ChannelRegistry
  readonly private: <Actor = unknown>(
    pattern: string,
    authorizeOrOptions: PrivateChannelAuthorizer<Actor> | PrivateChannelOptions<Actor>
  ) => ChannelRegistry
  readonly presence: <
    Actor = unknown,
    Info extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>
  >(
    pattern: string,
    authorizeOrOptions: PresenceChannelAuthorizer<Actor, Info> | PresenceChannelOptions<Actor, Info>
  ) => ChannelRegistry
  readonly listDefinitions: () => ReadonlyArray<RegisteredChannelDefinition>
  readonly resolve: (
    channelName: string
  ) => { readonly definition: RegisteredChannelDefinition; readonly params: ChannelParams } | undefined
}

export function createChannelRegistry(): ChannelRegistry {
  const definitions: Array<RegisteredChannelDefinition> = []

  const registry: ChannelRegistry = {
    public: (pattern, options) => {
      definitions.push({
        kind: "public",
        pattern,
        segments: compileChannelPattern(pattern),
        events: options?.events ?? {}
      })
      return registry
    },
    private: (pattern, authorizeOrOptions) => {
      const opts: PrivateChannelOptions<any> =
        typeof authorizeOrOptions === "function"
          ? { authorize: authorizeOrOptions }
          : authorizeOrOptions
      definitions.push({
        kind: "private",
        pattern,
        segments: compileChannelPattern(pattern),
        events: opts.events ?? {},
        authorizePrivate: opts.authorize
      })
      return registry
    },
    presence: (pattern, authorizeOrOptions) => {
      const opts: PresenceChannelOptions<any, any> =
        typeof authorizeOrOptions === "function"
          ? { authorizeMember: authorizeOrOptions }
          : authorizeOrOptions
      definitions.push({
        kind: "presence",
        pattern,
        segments: compileChannelPattern(pattern),
        events: opts.events ?? {},
        authorizePresence: opts.authorizeMember
      })
      return registry
    },
    listDefinitions: () => [...definitions],
    resolve: (channelName) => {
      const { cleanName, explicitPrefix } = normalizeWireChannelName(channelName)
      for (const def of definitions) {
        if (explicitPrefix !== undefined && def.kind !== explicitPrefix) {
          continue
        }
        const params = matchChannelPattern(def.segments, cleanName)
        if (params !== undefined) {
          return { definition: def, params }
        }
      }
      return undefined
    }
  }

  return registry
}

// ---- Pre-Upgrade WebSocket / SSE Middleware Pipeline ----

export interface PreUpgradeRequest {
  readonly transport: "websocket" | "sse"
  readonly path: string
  readonly origin?: string | undefined
  readonly host?: string | undefined
  readonly clientIp?: string | undefined
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly actor?: unknown
}

export type PreUpgradeMiddlewareResult =
  | {
      readonly allow: true
      readonly actor?: unknown
      readonly clientIp?: string | undefined
      readonly metadata?: Readonly<Record<string, unknown>> | undefined
    }
  | {
      readonly allow: false
      readonly status: 400 | 401 | 403 | 429
      readonly reason: string
      readonly responseHeaders?: Readonly<Record<string, string>> | undefined
    }

export type PreUpgradeMiddleware = (
  request: PreUpgradeRequest
) =>
  | PreUpgradeMiddlewareResult
  | Promise<PreUpgradeMiddlewareResult>
  | Effect.Effect<PreUpgradeMiddlewareResult, BroadcastError>

export type PreUpgradePipelineOutcome =
  | {
      readonly allowed: true
      readonly request: PreUpgradeRequest
      readonly metadata: Readonly<Record<string, unknown>>
    }
  | {
      readonly allowed: false
      readonly status: number
      readonly reason: string
      readonly responseHeaders: Readonly<Record<string, string>>
    }

export const runPreUpgradeMiddleware = Effect.fn("EffuseBroadcast.runPreUpgradeMiddleware")(
  function* (request: PreUpgradeRequest, middlewares: ReadonlyArray<PreUpgradeMiddleware>) {
    let currentReq: PreUpgradeRequest = { ...request }
    let mergedMeta: Record<string, unknown> = {}

    for (const mw of middlewares) {
      const rawOut = mw(currentReq)
      const stepRes = yield* Effect.result(
        Effect.isEffect(rawOut)
          ? rawOut
          : rawOut instanceof Promise
            ? Effect.tryPromise({
                try: () => rawOut,
                catch: (cause) =>
                  new BroadcastError({
                    code: "pre_upgrade_rejected",
                    status: 403,
                    message: cause instanceof Error ? cause.message : String(cause),
                    cause
                  })
              })
            : Effect.succeed(rawOut)
      )

      if (Result.isFailure(stepRes)) {
        const err = stepRes.failure
        const failOut: PreUpgradePipelineOutcome = {
          allowed: false,
          status: err.status,
          reason: err.message,
          responseHeaders: {}
        }
        return failOut
      }

      const verdict = stepRes.success
      if (!verdict.allow) {
        const denyOut: PreUpgradePipelineOutcome = {
          allowed: false,
          status: verdict.status,
          reason: verdict.reason,
          responseHeaders: verdict.responseHeaders ?? {}
        }
        return denyOut
      }

      if (verdict.actor !== undefined) {
        currentReq = { ...currentReq, actor: verdict.actor }
      }
      if (verdict.clientIp !== undefined) {
        currentReq = { ...currentReq, clientIp: verdict.clientIp }
      }
      if (verdict.metadata !== undefined) {
        mergedMeta = { ...mergedMeta, ...verdict.metadata }
      }
    }

    const okOut: PreUpgradePipelineOutcome = {
      allowed: true,
      request: currentReq,
      metadata: mergedMeta
    }
    return okOut
  }
)

export function createOriginAllowlistPreUpgradeGuard(
  allowedOrigins: ReadonlyArray<string>
): PreUpgradeMiddleware {
  const normalizedSet = new Set(allowedOrigins.map((o) => o.trim().toLowerCase()))
  return (req) => {
    const origin = (req.origin ?? req.headers["origin"] ?? "").trim().toLowerCase()
    if (origin.length === 0 || !normalizedSet.has(origin)) {
      return {
        allow: false,
        status: 403,
        reason: `Origin "${req.origin ?? ""}" is not permitted for realtime upgrade.`
      }
    }
    return { allow: true }
  }
}

// ---- Bounded `channel_data` Inspection (Post-Auth Only!) ----

function measureJsonComplexity(
  value: unknown,
  maxDepth: number,
  maxKeys: number
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  let totalKeys = 0
  const stack: Array<{ readonly node: unknown; readonly depth: number }> = [
    { node: value, depth: 0 }
  ]
  while (stack.length > 0) {
    const current = stack.pop()!
    if (typeof current.node !== "object" || current.node === null) {
      continue
    }
    const nextDepth = current.depth + 1
    if (nextDepth > maxDepth) {
      return {
        ok: false,
        reason: `channel_data nesting depth exceeds cap (${maxDepth}).`
      }
    }
    if (Array.isArray(current.node)) {
      totalKeys += current.node.length
      if (totalKeys > maxKeys) {
        return {
          ok: false,
          reason: `channel_data element/key count exceeds cap (${maxKeys}).`
        }
      }
      for (const item of current.node) {
        stack.push({ node: item, depth: nextDepth })
      }
    } else {
      const keys = Object.keys(current.node)
      totalKeys += keys.length
      if (totalKeys > maxKeys) {
        return {
          ok: false,
          reason: `channel_data key count exceeds cap (${maxKeys}).`
        }
      }
      const rec = current.node as Record<string, unknown>
      for (const k of keys) {
        if (k === "__proto__" || k === "constructor" || k === "prototype") {
          return {
            ok: false,
            reason: `Forbidden prototype-pollution key "${k}" in channel_data.`
          }
        }
        stack.push({ node: rec[k], depth: nextDepth })
      }
    }
  }
  return { ok: true }
}

function parseBoundedChannelData(
  rawChannelData: string | Uint8Array,
  channel: string,
  options: {
    readonly maxBytes: number
    readonly maxDepth: number
    readonly maxKeys: number
  }
): Effect.Effect<Readonly<Record<string, unknown>>, BroadcastError> {
  const encoder = new TextEncoder()
  const decoder = new TextDecoder("utf-8", { fatal: false })
  const byteLength =
    typeof rawChannelData === "string"
      ? encoder.encode(rawChannelData).byteLength
      : rawChannelData.byteLength

  if (byteLength > options.maxBytes) {
    return Effect.fail(
      new BroadcastError({
        code: "channel_data_too_large",
        status: 413,
        channel,
        message: `channel_data (${byteLength} B) exceeds maximum ${options.maxBytes} B.`
      })
    )
  }

  const text =
    typeof rawChannelData === "string" ? rawChannelData : decoder.decode(rawChannelData)
  if (text.trim().length === 0) {
    return Effect.succeed({})
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (cause) {
    return Effect.fail(
      new BroadcastError({
        code: "channel_data_invalid_json",
        status: 422,
        channel,
        message: "Malformed JSON in channel_data.",
        cause
      })
    )
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return Effect.fail(
      new BroadcastError({
        code: "channel_data_invalid_json",
        status: 422,
        channel,
        message: "channel_data must decode to a JSON object."
      })
    )
  }

  const complexity = measureJsonComplexity(parsed, options.maxDepth, options.maxKeys)
  if (!complexity.ok) {
    return Effect.fail(
      new BroadcastError({
        code: "channel_data_complexity_exceeded",
        status: 422,
        channel,
        message: complexity.reason
      })
    )
  }

  return Effect.succeed(parsed as Readonly<Record<string, unknown>>)
}

function runAuthorizerEffect<T>(
  value: T | Promise<T> | Effect.Effect<T, unknown>,
  channel: string
): Effect.Effect<T, unknown> {
  if (Effect.isEffect(value)) {
    return value
  }
  if (value instanceof Promise) {
    return Effect.tryPromise({
      try: () => value,
      catch: (cause) =>
        new BroadcastError({
          code: "channel_unauthorized",
          status: 403,
          channel,
          message: cause instanceof Error ? cause.message : String(cause),
          cause
        })
    })
  }
  return Effect.succeed(value)
}

export interface AuthorizeChannelSubscriptionInput<Actor = unknown> {
  readonly registry: ChannelRegistry
  readonly channel: string
  readonly ctx: ChannelSubscriptionContext<Actor>
  readonly rawChannelData?: string | Uint8Array | undefined
  readonly maxChannelDataBytes?: number | undefined
  readonly maxChannelDataDepth?: number | undefined
  readonly maxChannelDataKeys?: number | undefined
}

export interface AuthorizedChannelSubscription {
  readonly channel: string
  readonly kind: ChannelKind
  readonly params: ChannelParams
  readonly channelDataDropped: boolean
  readonly parsedChannelData?: Readonly<Record<string, unknown>> | undefined
  readonly member?: PresenceMember | undefined
}

export const authorizeChannelSubscription = Effect.fn(
  "EffuseBroadcast.authorizeChannelSubscription"
)(function* <Actor = unknown>(input: AuthorizeChannelSubscriptionInput<Actor>) {
  const resolved = input.registry.resolve(input.channel)
  if (!resolved) {
    return yield* new BroadcastError({
      code: "channel_not_registered",
      status: 404,
      channel: input.channel,
      message: `Channel "${input.channel}" is not registered.`
    })
  }

  const { definition, params } = resolved
  const maxBytes = Math.max(64, input.maxChannelDataBytes ?? DEFAULT_MAX_CHANNEL_DATA_BYTES)
  const maxDepth = Math.min(
    HARD_MAX_CHANNEL_DATA_DEPTH,
    Math.max(1, input.maxChannelDataDepth ?? DEFAULT_MAX_CHANNEL_DATA_DEPTH)
  )
  const maxKeys = Math.min(
    HARD_MAX_CHANNEL_DATA_KEYS,
    Math.max(1, input.maxChannelDataKeys ?? DEFAULT_MAX_CHANNEL_DATA_KEYS)
  )

  if (definition.kind === "public") {
    const pubDecision: AuthorizedChannelSubscription = {
      channel: input.channel,
      kind: "public",
      params,
      channelDataDropped: input.rawChannelData !== undefined
    }
    return pubDecision
  }

  if (definition.kind === "private") {
    const authFn = definition.authorizePrivate
    if (!authFn) {
      return yield* new BroadcastError({
        code: "channel_unauthorized",
        status: 403,
        channel: input.channel,
        message: `Channel "${input.channel}" has no authorizer configured.`
      })
    }

    const authRes = yield* Effect.result(
      runAuthorizerEffect(authFn(input.ctx, params), input.channel)
    )
    if (Result.isFailure(authRes) || authRes.success !== true) {
      return yield* new BroadcastError({
        code: "channel_unauthorized",
        status: 403,
        channel: input.channel,
        message: `Subscription denied for private channel "${input.channel}".`,
        ...(Result.isFailure(authRes) ? { cause: authRes.failure } : {})
      })
    }

    const parsedChannelData =
      input.rawChannelData !== undefined
        ? yield* parseBoundedChannelData(input.rawChannelData, input.channel, {
            maxBytes,
            maxDepth,
            maxKeys
          })
        : undefined

    const privDecision: AuthorizedChannelSubscription = {
      channel: input.channel,
      kind: "private",
      params,
      channelDataDropped: false,
      ...(parsedChannelData !== undefined ? { parsedChannelData } : {})
    }
    return privDecision
  }

  const memberFn = definition.authorizePresence
  if (!memberFn) {
    return yield* new BroadcastError({
      code: "channel_unauthorized",
      status: 403,
      channel: input.channel,
      message: `Presence channel "${input.channel}" has no authorizeMember callback.`
    })
  }

  const memberRes = yield* Effect.result(
    runAuthorizerEffect(memberFn(input.ctx, params), input.channel)
  )
  if (
    Result.isFailure(memberRes) ||
    memberRes.success === false ||
    memberRes.success === null ||
    typeof memberRes.success.id !== "string" ||
    memberRes.success.id.trim().length === 0
  ) {
    return yield* new BroadcastError({
      code: "channel_unauthorized",
      status: 403,
      channel: input.channel,
      message: `Subscription denied for presence channel "${input.channel}".`,
      ...(Result.isFailure(memberRes) ? { cause: memberRes.failure } : {})
    })
  }

  const serverVerifiedMember: PresenceMember = {
    id: memberRes.success.id,
    info: { ...memberRes.success.info }
  }

  const parsedChannelData =
    input.rawChannelData !== undefined
      ? yield* parseBoundedChannelData(input.rawChannelData, input.channel, {
          maxBytes,
          maxDepth,
          maxKeys
        })
      : undefined

  const presDecision: AuthorizedChannelSubscription = {
    channel: input.channel,
    kind: "presence",
    params,
    channelDataDropped: false,
    member: serverVerifiedMember,
    ...(parsedChannelData !== undefined ? { parsedChannelData } : {})
  }
  return presDecision
})

// ---- Pluggable Tunnel & Encrypted Wake Relay Sinks ----

export interface BroadcastEnvelope<Payload = unknown> {
  readonly channel: string
  readonly event: string
  readonly payload: Payload
  readonly sentAtIso: string
}

export interface BlindTlsTunnelBroadcastSink {
  readonly tunnelId: string
  readonly publishFrame: (
    envelope: BroadcastEnvelope<unknown>,
    options?: { readonly exceptSocketId?: string | undefined }
  ) => Effect.Effect<{ readonly deliveredPeerCount: number }, BroadcastError>
}

export interface SealedNotifyWakeEnvelope {
  readonly recipientDeviceId: string
  readonly channelDigestHex: string
  readonly sealedCiphertextBase64: string
  readonly sentAtIso: string
}

export interface SealedNotifyRelaySink {
  readonly sealAndPublishWake: (input: {
    readonly channel: string
    readonly event: string
    readonly serializedPayloadUtf8: Uint8Array
    readonly exceptSocketId?: string | undefined
  }) => Effect.Effect<{ readonly queuedWakeCount: number }, BroadcastError>
}

export interface BroadcastSubscriberSocket {
  readonly socketId: string
  readonly send: (envelope: BroadcastEnvelope<unknown>) => void | Effect.Effect<void, BroadcastError>
  readonly member?: PresenceMember | undefined
}

export interface BroadcastDeliveryReceipt {
  readonly channel: string
  readonly event: string
  readonly deliveredSocketIds: ReadonlyArray<string>
  readonly skippedSocketId?: string | undefined
  readonly tunnelDeliveredPeers: number
  readonly sealedWakeCount: number
  readonly backplanePublished?: boolean | undefined
}

export interface BroadcastBackplaneEnvelope {
  readonly originNodeId: string
  readonly envelope: BroadcastEnvelope<unknown>
  readonly exceptSocketId?: string | undefined
}

export interface BroadcastBackplane {
  readonly name: string
  readonly publish: (msg: BroadcastBackplaneEnvelope) => Effect.Effect<void, BroadcastError>
  readonly subscribe: (
    onMessage: (msg: BroadcastBackplaneEnvelope) => void
  ) => Effect.Effect<() => Effect.Effect<void>, BroadcastError>
  readonly close?: (() => Effect.Effect<void>) | undefined
}

export function createInMemoryClusterBackplane(name = "memory-cluster"): BroadcastBackplane {
  const listeners = new Set<(msg: BroadcastBackplaneEnvelope) => void>()
  return {
    name,
    publish: (msg) =>
      Effect.sync(() => {
        for (const listener of [...listeners]) {
          try {
            listener(msg)
          } catch {
            // Isolate peer subscriber errors
          }
        }
      }),
    subscribe: (onMessage) =>
      Effect.sync(() => {
        listeners.add(onMessage)
        return () =>
          Effect.sync(() => {
            listeners.delete(onMessage)
          })
      }),
    close: () =>
      Effect.sync(() => {
        listeners.clear()
      })
  }
}

export interface BroadcastToChannelInput<Payload = unknown> {
  readonly registry: ChannelRegistry
  readonly subscribers: ReadonlyMap<string, ReadonlyArray<BroadcastSubscriberSocket>>
  readonly channel: string
  readonly event: string
  readonly payload: Payload
  readonly exceptSocketId?: string | undefined
  readonly blindTlsSink?: BlindTlsTunnelBroadcastSink | undefined
  readonly sealedNotifySink?: SealedNotifyRelaySink | undefined
  readonly nowIso?: string | undefined
}

export const broadcastToChannel = Effect.fn("EffuseBroadcast.broadcastToChannel")(function* <
  Payload = unknown
>(input: BroadcastToChannelInput<Payload>) {
  const resolved = input.registry.resolve(input.channel)
  if (!resolved) {
    return yield* new BroadcastError({
      code: "channel_not_registered",
      status: 404,
      channel: input.channel,
      message: `Cannot broadcast to unregistered channel "${input.channel}".`
    })
  }

  const eventSchema = resolved.definition.events[input.event]
  let validatedPayload: unknown = input.payload
  if (eventSchema !== undefined) {
    const pureEventSchema = eventSchema as unknown as Schema.Codec<
      unknown,
      unknown,
      never,
      never
    >
    const check = Schema.decodeUnknownResult(pureEventSchema)(input.payload)
    if (Result.isFailure(check)) {
      return yield* new BroadcastError({
        code: "event_schema_invalid",
        status: 422,
        channel: input.channel,
        message: `Payload for event "${input.event}" on channel "${input.channel}" failed schema validation: ${String(check.failure)}`,
        cause: check.failure
      })
    }
    validatedPayload = check.success
  }

  const envelope: BroadcastEnvelope<unknown> = {
    channel: input.channel,
    event: input.event,
    payload: validatedPayload,
    sentAtIso: input.nowIso ?? new Date().toISOString()
  }

  const channelSockets = input.subscribers.get(input.channel) ?? []
  const deliveredSocketIds: Array<string> = []

  for (const sock of channelSockets) {
    if (input.exceptSocketId !== undefined && sock.socketId === input.exceptSocketId) {
      continue
    }
    const sendOut = sock.send(envelope)
    if (Effect.isEffect(sendOut)) {
      yield* sendOut
    }
    deliveredSocketIds.push(sock.socketId)
  }

  let tunnelDeliveredPeers = 0
  if (input.blindTlsSink) {
    const tunnelRes = yield* input.blindTlsSink.publishFrame(envelope, {
      exceptSocketId: input.exceptSocketId
    })
    tunnelDeliveredPeers = tunnelRes.deliveredPeerCount
  }

  let sealedWakeCount = 0
  if (input.sealedNotifySink) {
    const serialized = new TextEncoder().encode(JSON.stringify(envelope))
    const wakeRes = yield* input.sealedNotifySink.sealAndPublishWake({
      channel: input.channel,
      event: input.event,
      serializedPayloadUtf8: serialized,
      exceptSocketId: input.exceptSocketId
    })
    sealedWakeCount = wakeRes.queuedWakeCount
  }

  const receipt: BroadcastDeliveryReceipt = {
    channel: input.channel,
    event: input.event,
    deliveredSocketIds,
    ...(input.exceptSocketId !== undefined ? { skippedSocketId: input.exceptSocketId } : {}),
    tunnelDeliveredPeers,
    sealedWakeCount
  }
  return receipt
})

export interface BroadcastHub {
  readonly nodeId: string
  readonly registry: ChannelRegistry
  readonly subscribeSocket: <Actor = unknown>(input: {
    readonly channel: string
    readonly socket: BroadcastSubscriberSocket
    readonly ctx: ChannelSubscriptionContext<Actor>
    readonly rawChannelData?: string | Uint8Array | undefined
  }) => Effect.Effect<AuthorizedChannelSubscription, BroadcastError>
  readonly unsubscribeSocket: (channel: string, socketId: string) => void
  readonly unsubscribeSocketFromAll: (socketId: string) => void
  readonly presenceMembers: (channel: string) => ReadonlyArray<PresenceMember>
  readonly broadcast: <Payload = unknown>(input: {
    readonly channel: string
    readonly event: string
    readonly payload: Payload
    readonly exceptSocketId?: string | undefined
  }) => Effect.Effect<BroadcastDeliveryReceipt, BroadcastError>
  readonly deliverRemoteEnvelope: (
    msg: BroadcastBackplaneEnvelope
  ) => Effect.Effect<ReadonlyArray<string>, BroadcastError>
  readonly startBackplane: () => Effect.Effect<void, BroadcastError>
  readonly close: () => Effect.Effect<void>
}

export function createBroadcastHub(options: {
  readonly registry: ChannelRegistry
  readonly nodeId?: string | undefined
  readonly backplane?: BroadcastBackplane | undefined
  readonly blindTlsSink?: BlindTlsTunnelBroadcastSink | undefined
  readonly sealedNotifySink?: SealedNotifyRelaySink | undefined
}): BroadcastHub {
  const nodeId = options.nodeId?.trim() || `effuse-node-${crypto.randomUUID()}`
  const subscribers = new Map<string, Array<BroadcastSubscriberSocket>>()
  let backplaneUnsubscribe: (() => Effect.Effect<void>) | undefined

  const deliverRemoteEnvelope = (
    msg: BroadcastBackplaneEnvelope
  ): Effect.Effect<ReadonlyArray<string>, BroadcastError> =>
    Effect.gen(function* () {
      if (msg.originNodeId === nodeId) {
        return []
      }
      const channelSockets = subscribers.get(msg.envelope.channel) ?? []
      const delivered: Array<string> = []
      for (const sock of [...channelSockets]) {
        if (msg.exceptSocketId !== undefined && sock.socketId === msg.exceptSocketId) {
          continue
        }
        const sendOut = sock.send(msg.envelope)
        if (Effect.isEffect(sendOut)) {
          yield* sendOut
        }
        delivered.push(sock.socketId)
      }
      return delivered
    })

  const startBackplane = (): Effect.Effect<void, BroadcastError> =>
    Effect.gen(function* () {
      if (!options.backplane || backplaneUnsubscribe !== undefined) return
      backplaneUnsubscribe = yield* options.backplane.subscribe((msg) => {
        if (msg.originNodeId === nodeId) return
        void Effect.runPromise(Effect.ignore(deliverRemoteEnvelope(msg)))
      })
    })

  const close = (): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (backplaneUnsubscribe !== undefined) {
        const unsub = backplaneUnsubscribe
        backplaneUnsubscribe = undefined
        yield* Effect.ignore(unsub())
      }
      if (options.backplane?.close) {
        yield* Effect.ignore(options.backplane.close())
      }
      subscribers.clear()
    })

  return {
    nodeId,
    registry: options.registry,
    subscribeSocket: (subInput) =>
      Effect.gen(function* () {
        const decision = yield* authorizeChannelSubscription({
          registry: options.registry,
          channel: subInput.channel,
          ctx: subInput.ctx,
          rawChannelData: subInput.rawChannelData
        })
        const list = subscribers.get(subInput.channel) ?? []
        const filtered = list.filter((s) => s.socketId !== subInput.socket.socketId)
        filtered.push({
          ...subInput.socket,
          ...(decision.member !== undefined ? { member: decision.member } : {})
        })
        subscribers.set(subInput.channel, filtered)
        return decision
      }),
    unsubscribeSocket: (channel, socketId) => {
      const list = subscribers.get(channel)
      if (!list) return
      const next = list.filter((s) => s.socketId !== socketId)
      if (next.length === 0) {
        subscribers.delete(channel)
      } else {
        subscribers.set(channel, next)
      }
    },
    unsubscribeSocketFromAll: (socketId) => {
      for (const [channel, list] of [...subscribers.entries()]) {
        const next = list.filter((s) => s.socketId !== socketId)
        if (next.length === 0) {
          subscribers.delete(channel)
        } else if (next.length !== list.length) {
          subscribers.set(channel, next)
        }
      }
    },
    presenceMembers: (channel) => {
      const list = subscribers.get(channel) ?? []
      const byId = new Map<string, PresenceMember>()
      for (const sock of list) {
        if (sock.member && !byId.has(sock.member.id)) {
          byId.set(sock.member.id, sock.member)
        }
      }
      return [...byId.values()]
    },
    broadcast: (bcast) =>
      Effect.gen(function* () {
        const nowIso = new Date().toISOString()
        const receipt = yield* broadcastToChannel({
          registry: options.registry,
          subscribers,
          channel: bcast.channel,
          event: bcast.event,
          payload: bcast.payload,
          exceptSocketId: bcast.exceptSocketId,
          blindTlsSink: options.blindTlsSink,
          sealedNotifySink: options.sealedNotifySink,
          nowIso
        })
        let backplanePublished = false
        if (options.backplane) {
          yield* options.backplane.publish({
            originNodeId: nodeId,
            envelope: {
              channel: bcast.channel,
              event: bcast.event,
              payload: bcast.payload,
              sentAtIso: nowIso
            },
            ...(bcast.exceptSocketId !== undefined ? { exceptSocketId: bcast.exceptSocketId } : {})
          })
          backplanePublished = true
        }
        return {
          ...receipt,
          backplanePublished
        }
      }),
    deliverRemoteEnvelope,
    startBackplane,
    close
  }
}

export class Broadcast extends Context.Service<Broadcast, BroadcastHub>()(
  "@openagentsinc/server-core/server/Broadcast"
) {
  static readonly layer = (options?: {
    readonly registry?: ChannelRegistry | undefined
    readonly nodeId?: string | undefined
    readonly backplane?: BroadcastBackplane | undefined
    readonly blindTlsSink?: BlindTlsTunnelBroadcastSink | undefined
    readonly sealedNotifySink?: SealedNotifyRelaySink | undefined
  }): Layer.Layer<Broadcast> =>
    Layer.sync(Broadcast, () =>
      Broadcast.of(
        createBroadcastHub({
          registry: options?.registry ?? createChannelRegistry(),
          nodeId: options?.nodeId,
          backplane: options?.backplane,
          blindTlsSink: options?.blindTlsSink,
          sealedNotifySink: options?.sealedNotifySink
        })
      )
    )

  static readonly scopedLayer = (options?: {
    readonly registry?: ChannelRegistry | undefined
    readonly nodeId?: string | undefined
    readonly backplane?: BroadcastBackplane | undefined
    readonly blindTlsSink?: BlindTlsTunnelBroadcastSink | undefined
    readonly sealedNotifySink?: SealedNotifyRelaySink | undefined
  }): Layer.Layer<Broadcast, BroadcastError> =>
    Layer.effect(
      Broadcast,
      Effect.acquireRelease(
        Effect.gen(function* () {
          const hub = createBroadcastHub({
            registry: options?.registry ?? createChannelRegistry(),
            nodeId: options?.nodeId,
            backplane: options?.backplane,
            blindTlsSink: options?.blindTlsSink,
            sealedNotifySink: options?.sealedNotifySink
          })
          yield* hub.startBackplane()
          return Broadcast.of(hub)
        }),
        (hub) => hub.close()
      )
    )
}
