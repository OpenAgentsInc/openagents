/**
 * Gap G3 Split Realtime Path for Domains D2 & D3 (`#15132`):
 *   1. `conversations.{conversationId}.stream` (`channels.private`) + `publishConversationStreamDelta`
 *      for `< 4 KiB` `250 ms` coalesced token/reasoning frames with zero full-snapshot SQL re-reads.
 *   2. `D2_D3_LIVE_QUERIES` (`conversations:list`, `snapshots:getSessionSnapshot`, `e2eeDevices:list`)
 *      with strict `ctx.actor` ACL enforcement and `afterCommit` `LiveQueryInvalidator` topics.
 */
import type { EncryptionTierWire } from "@openagentsinc/shared/cloud-wire.ts"
import {
  BroadcastError,
  type BroadcastDeliveryReceipt,
  type BroadcastHub,
  type ChannelRegistry,
  Db,
  type DbApi,
  LiveQuery,
  type LiveQueryContext,
  type LiveQueryDefinition
} from "@openagentsinc/server-core/server"
import { Effect, Option, Schema } from "effect"
import { BlobRegistryService, type BlobRegistryApi } from "../../db/index.ts"
import type { MemoryAccessResolvers } from "../../sessionEventCompaction.ts"
import type { SessionEventStoreOptions } from "../../sessionEventCrypto.ts"
import {
  clampUtf8,
  findAccessibleConversationDocSql,
  resolveTeamRoleSql,
  utf8ByteLength
} from "./conversationAccessSql.ts"
import { getSessionSnapshotWireSql, appendStreamDeltaSql } from "./d3HydrationAndMappers.ts"
import { buildEffuseSessionEventStoreApi } from "./d3SessionEventStoreSql.ts"
import { makeE2eeDevicesRepository } from "./e2eeDevicesRepo.ts"

export const CONVERSATION_STREAM_CHANNEL_PATTERN =
  "conversations.{conversationId}.stream" as const
export const CONVERSATION_STREAM_DELTA_EVENT = "stream.delta" as const
export const MAX_STREAM_DELTA_FRAME_BYTES = 4_096 as const

export function conversationStreamChannelName(conversationId: string): string {
  return `conversations.${conversationId.trim()}.stream`
}

export function extractActorAccountId(actor: unknown): string | null {
  if (typeof actor === "string" && actor.trim().length > 0) {
    return actor.trim()
  }
  if (typeof actor === "object" && actor !== null) {
    const rec = actor as Record<string, unknown>
    if (typeof rec["accountId"] === "string" && rec["accountId"].trim().length > 0) {
      return rec["accountId"].trim()
    }
    if (typeof rec["id"] === "string" && rec["id"].trim().length > 0) {
      return rec["id"].trim()
    }
  }
  return null
}

export const ConversationStreamDeltaPayloadSchema = Schema.Struct({
  conversationId: Schema.String,
  turnId: Schema.String,
  deltaSeq: Schema.Int,
  kind: Schema.Literals(["text_delta", "thinking_delta", "tool_progress"]),
  text: Schema.String,
  encryptionTier: Schema.optional(Schema.Literals(["pro_tee", "pro_cloud_cmek", "e2ee_pq"])),
  keyEpoch: Schema.optional(Schema.Int),
  ciphertextEnvelope: Schema.optional(Schema.String),
  deviceId: Schema.optional(Schema.String),
  deviceOpSeq: Schema.optional(Schema.Int),
  createdMs: Schema.Int
})

export type ConversationStreamDeltaPayload = typeof ConversationStreamDeltaPayloadSchema.Type

export interface ConversationStreamDeltaInput {
  readonly conversationId: string
  readonly turnId: string
  readonly deltaSeq: number
  readonly kind: "text_delta" | "thinking_delta" | "tool_progress"
  readonly text: string
  readonly encryptionTier?: EncryptionTierWire | undefined
  readonly keyEpoch?: number | undefined
  readonly ciphertextEnvelope?: string | undefined
  readonly deviceId?: string | undefined
  readonly deviceOpSeq?: number | undefined
  readonly createdMs?: number | undefined
}

export interface EffusePrivateChannelRegistrar {
  readonly private: (
    pattern: string,
    authorizeOrConfig: any
  ) => unknown
}

export function registerD2D3RealtimeChannels(
  channels: ChannelRegistry | EffusePrivateChannelRegistrar,
  deps: {
    readonly db: DbApi
    readonly accessResolvers?: MemoryAccessResolvers | undefined
  }
): void {
  const authorizeFn = (
    ctx: { readonly actor?: unknown; readonly user?: unknown },
    params: Readonly<Record<string, string>>
  ) => {
    const actorAccountId = extractActorAccountId(ctx.actor ?? ctx.user)
    const conversationId = (params["conversationId"] ?? "").trim()
    if (!actorAccountId || conversationId.length === 0) {
      return Effect.succeed(false)
    }
    return findAccessibleConversationDocSql(
      deps.db,
      actorAccountId,
      conversationId,
      false,
      deps.accessResolvers
    ).pipe(
      Effect.map((doc) => doc !== null),
      Effect.orElseSucceed(() => false)
    )
  }

  if ("match" in channels && typeof channels.match === "function") {
    channels.private(CONVERSATION_STREAM_CHANNEL_PATTERN, {
      authorize: authorizeFn,
      events: {
        [CONVERSATION_STREAM_DELTA_EVENT]: ConversationStreamDeltaPayloadSchema
      }
    })
    return
  }

  channels.private(CONVERSATION_STREAM_CHANNEL_PATTERN, authorizeFn)
}

const estimateEnvelopeJsonBytes = (
  channel: string,
  payload: ConversationStreamDeltaPayload
): number =>
  utf8ByteLength(
    JSON.stringify({
      type: "event",
      channel,
      event: CONVERSATION_STREAM_DELTA_EVENT,
      payload,
      sentAtIso: "2026-12-28T00:00:00.000Z"
    })
  )

/**
 * Publishes `< 4 KiB` coalesced `250 ms` token/reasoning stream delta frame(s) directly
 * to `conversations.{conversationId}.stream` without triggering full-snapshot SQL queries.
 */
export const publishConversationStreamDelta = Effect.fn(
  "D2D3Realtime.publishConversationStreamDelta"
)(function* (
  broadcastHub: BroadcastHub,
  delta: ConversationStreamDeltaInput,
  options?: {
    readonly exceptSocketId?: string | undefined
    readonly db?: DbApi | undefined
    readonly ownerAccountId?: string | undefined
    readonly persistDeltaRow?: boolean | undefined
  }
): Effect.fn.Return<ReadonlyArray<BroadcastDeliveryReceipt>, BroadcastError> {
  const channel = conversationStreamChannelName(delta.conversationId)
  const createdMs = Math.trunc(delta.createdMs ?? Date.now())
  const baseSeq = Math.max(1, Math.trunc(delta.deltaSeq))

  const buildPayload = (
    seq: number,
    textSlice: string
  ): ConversationStreamDeltaPayload => ({
    conversationId: delta.conversationId.trim(),
    turnId: delta.turnId.trim(),
    deltaSeq: seq,
    kind: delta.kind,
    text: textSlice,
    ...(delta.encryptionTier !== undefined ? { encryptionTier: delta.encryptionTier } : {}),
    ...(delta.keyEpoch !== undefined ? { keyEpoch: Math.trunc(delta.keyEpoch) } : {}),
    ...(delta.ciphertextEnvelope !== undefined
      ? { ciphertextEnvelope: delta.ciphertextEnvelope }
      : {}),
    ...(delta.deviceId !== undefined ? { deviceId: delta.deviceId } : {}),
    ...(delta.deviceOpSeq !== undefined ? { deviceOpSeq: Math.trunc(delta.deviceOpSeq) } : {}),
    createdMs
  })

  const frames: Array<ConversationStreamDeltaPayload> = []
  const initialCandidate = buildPayload(baseSeq, delta.text)
  const initialBytes = estimateEnvelopeJsonBytes(channel, initialCandidate)

  if (initialBytes < MAX_STREAM_DELTA_FRAME_BYTES) {
    frames.push(initialCandidate)
  } else if (delta.ciphertextEnvelope !== undefined && delta.ciphertextEnvelope.length > 0) {
    return yield* new BroadcastError({
      code: "event_schema_invalid",
      status: 413,
      channel,
      message: `Encrypted OA3E stream delta frame (${initialBytes} bytes) exceeds ${MAX_STREAM_DELTA_FRAME_BYTES}-byte realtime frame cap.`
    })
  } else {
    const emptyShellBytes = estimateEnvelopeJsonBytes(channel, buildPayload(baseSeq, ""))
    const textBudgetBytes = Math.max(256, MAX_STREAM_DELTA_FRAME_BYTES - emptyShellBytes - 64)
    let remaining = delta.text
    let seq = baseSeq
    while (remaining.length > 0) {
      const clamped = clampUtf8(remaining, textBudgetBytes)
      const chunkText = clamped.text.length > 0 ? clamped.text : remaining.slice(0, 1)
      frames.push(buildPayload(seq, chunkText))
      remaining = remaining.slice(chunkText.length)
      seq += 1
    }
  }

  const receipts: Array<BroadcastDeliveryReceipt> = []
  for (const frame of frames) {
    if (options?.persistDeltaRow && options.db && options.ownerAccountId) {
      yield* appendStreamDeltaSql({
        db: options.db,
        accountId: options.ownerAccountId,
        conversationId: frame.conversationId,
        turnId: frame.turnId,
        deltaSeq: frame.deltaSeq,
        kind: frame.kind,
        text: frame.text,
        encryptionTier: frame.encryptionTier,
        keyEpoch: frame.keyEpoch,
        ciphertextEnvelope: frame.ciphertextEnvelope,
        deviceId: frame.deviceId,
        deviceOpSeq: frame.deviceOpSeq,
        createdMs: frame.createdMs
      }).pipe(Effect.ignore)
    }

    const receipt = yield* broadcastHub.broadcast({
      channel,
      event: CONVERSATION_STREAM_DELTA_EVENT,
      payload: frame,
      exceptSocketId: options?.exceptSocketId
    })
    receipts.push(receipt)
  }

  return receipts
})

// ---- Typed Coarse `LiveQuery` Definitions (`D2_D3_LIVE_QUERIES`) ----

export const ConversationsListArgsSchema = Schema.Struct({
  accountId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  includeArchived: Schema.optional(Schema.Boolean),
  limit: Schema.optional(Schema.Number)
})

export const SessionSnapshotArgsSchema = Schema.Struct({
  conversationId: Schema.String
})

export const E2eeDevicesListArgsSchema = Schema.Struct({
  accountId: Schema.optional(Schema.String),
  includeRevoked: Schema.optional(Schema.Boolean)
})

const SessionSnapshotWireResultSchema = Schema.Struct({
  conversation: Schema.NullOr(Schema.Unknown),
  events: Schema.Array(Schema.Unknown),
  streamDeltas: Schema.Array(Schema.Unknown),
  latestTurn: Schema.NullOr(Schema.Unknown)
})

export function createD2D3LiveQueries(deps: {
  readonly db: DbApi
  readonly blobRegistry?: BlobRegistryApi | undefined
  readonly storeOptions?: SessionEventStoreOptions | undefined
}) {
  const store = buildEffuseSessionEventStoreApi({
    ...deps.storeOptions,
    db: deps.db,
    blobRegistry: deps.blobRegistry
  })
  const e2eeRepo = makeE2eeDevicesRepository({ db: deps.db })

  const conversationsList = LiveQuery.define({
    name: "conversations:list",
    argsSchema: ConversationsListArgsSchema,
    resultSchema: Schema.Array(Schema.Unknown),
    topics: (args, ctx) => {
      const actorId = extractActorAccountId(ctx.actor) ?? args.accountId?.trim() ?? ""
      const topics: Array<string> = []
      if (actorId.length > 0) {
        topics.push(`conversations:account:${actorId}`)
      }
      if (args.teamId && args.teamId.trim().length > 0) {
        topics.push(`conversations:team:${args.teamId.trim()}`)
      }
      return topics
    },
    authorize: (args, ctx) => {
      const actorId = extractActorAccountId(ctx.actor)
      if (!actorId) return false
      if (args.accountId !== undefined && args.accountId.trim() !== actorId) {
        return false
      }
      if (args.teamId && args.teamId.trim().length > 0) {
        return resolveTeamRoleSql(
          deps.db,
          actorId,
          args.teamId.trim(),
          deps.storeOptions
        ).pipe(
          Effect.map((role) => role !== null),
          Effect.orElseSucceed(() => false)
        )
      }
      return true
    },
    run: (args, ctx) => {
      const actorId = extractActorAccountId(ctx.actor)!
      return store.listConversations(actorId, {
        includeArchived: args.includeArchived,
        limit: args.limit,
        teamId: args.teamId,
        projectId: args.projectId
      })
    }
  })

  const sessionSnapshot = LiveQuery.define({
    name: "snapshots:getSessionSnapshot",
    argsSchema: SessionSnapshotArgsSchema,
    resultSchema: SessionSnapshotWireResultSchema,
    topics: (args) => [`conversation:snapshot:${args.conversationId.trim()}`],
    authorize: (args, ctx) => {
      const actorId = extractActorAccountId(ctx.actor)
      const convId = args.conversationId.trim()
      if (!actorId || convId.length === 0) return false
      return findAccessibleConversationDocSql(
        deps.db,
        actorId,
        convId,
        false,
        deps.storeOptions
      ).pipe(
        Effect.map((doc) => doc !== null),
        Effect.orElseSucceed(() => false)
      )
    },
    run: (args, ctx) => {
      const actorId = extractActorAccountId(ctx.actor)!
      return getSessionSnapshotWireSql({
        db: deps.db,
        blobRegistry: deps.blobRegistry,
        options: deps.storeOptions,
        accountId: actorId,
        conversationId: args.conversationId.trim()
      })
    }
  })

  const e2eeDevicesList = LiveQuery.define({
    name: "e2eeDevices:list",
    argsSchema: E2eeDevicesListArgsSchema,
    resultSchema: Schema.Array(Schema.Unknown),
    topics: (args, ctx) => {
      const actorId = extractActorAccountId(ctx.actor) ?? args.accountId?.trim() ?? ""
      return actorId.length > 0 ? [`e2ee:devices:${actorId}`] : []
    },
    authorize: (args, ctx) => {
      const actorId = extractActorAccountId(ctx.actor)
      if (!actorId) return false
      if (args.accountId !== undefined && args.accountId.trim() !== actorId) {
        return false
      }
      return true
    },
    run: (args, ctx) => {
      const actorId = extractActorAccountId(ctx.actor)!
      return e2eeRepo.listDevices(actorId, { includeRevoked: args.includeRevoked })
    }
  })

  return [conversationsList, sessionSnapshot, e2eeDevicesList] as const
}

/**
 * Context-driven `D2_D3_LIVE_QUERIES` resolving `Db` and optional `BlobRegistryService`
 * directly from the Effuse server `Layer`.
 */
export const D2_D3_LIVE_QUERIES: ReadonlyArray<
  LiveQueryDefinition<any, any, unknown, unknown, Db>
> = [
  LiveQuery.define({
    name: "conversations:list",
    argsSchema: ConversationsListArgsSchema,
    resultSchema: Schema.Array(Schema.Unknown),
    topics: (args, ctx: LiveQueryContext<unknown>) => {
      const actorId = extractActorAccountId(ctx.actor) ?? args.accountId?.trim() ?? ""
      const topics: Array<string> = []
      if (actorId.length > 0) topics.push(`conversations:account:${actorId}`)
      if (args.teamId && args.teamId.trim().length > 0) {
        topics.push(`conversations:team:${args.teamId.trim()}`)
      }
      return topics
    },
    authorize: (args, ctx) =>
      Effect.gen(function* () {
        const actorId = extractActorAccountId(ctx.actor)
        if (!actorId) return false
        if (args.accountId !== undefined && args.accountId.trim() !== actorId) {
          return false
        }
        if (args.teamId && args.teamId.trim().length > 0) {
          const db = yield* Db
          const role = yield* resolveTeamRoleSql(db, actorId, args.teamId.trim()).pipe(
            Effect.orElseSucceed(() => null)
          )
          return role !== null
        }
        return true
      }),
    run: (args, ctx) =>
      Effect.gen(function* () {
        const db = yield* Db
        const blobOpt = yield* Effect.serviceOption(BlobRegistryService)
        const store = buildEffuseSessionEventStoreApi({
          db,
          blobRegistry: Option.isSome(blobOpt) ? blobOpt.value : undefined
        })
        return yield* store.listConversations(extractActorAccountId(ctx.actor)!, {
          includeArchived: args.includeArchived,
          limit: args.limit,
          teamId: args.teamId,
          projectId: args.projectId
        })
      })
  }),

  LiveQuery.define({
    name: "snapshots:getSessionSnapshot",
    argsSchema: SessionSnapshotArgsSchema,
    resultSchema: SessionSnapshotWireResultSchema,
    topics: (args) => [`conversation:snapshot:${args.conversationId.trim()}`],
    authorize: (args, ctx) =>
      Effect.gen(function* () {
        const actorId = extractActorAccountId(ctx.actor)
        const convId = args.conversationId.trim()
        if (!actorId || convId.length === 0) return false
        const db = yield* Db
        const found = yield* findAccessibleConversationDocSql(db, actorId, convId, false).pipe(
          Effect.orElseSucceed(() => null)
        )
        return found !== null
      }),
    run: (args, ctx) =>
      Effect.gen(function* () {
        const db = yield* Db
        const blobOpt = yield* Effect.serviceOption(BlobRegistryService)
        return yield* getSessionSnapshotWireSql({
          db,
          blobRegistry: Option.isSome(blobOpt) ? blobOpt.value : undefined,
          accountId: extractActorAccountId(ctx.actor)!,
          conversationId: args.conversationId.trim()
        })
      })
  }),

  LiveQuery.define({
    name: "e2eeDevices:list",
    argsSchema: E2eeDevicesListArgsSchema,
    resultSchema: Schema.Array(Schema.Unknown),
    topics: (args, ctx) => {
      const actorId = extractActorAccountId(ctx.actor) ?? args.accountId?.trim() ?? ""
      return actorId.length > 0 ? [`e2ee:devices:${actorId}`] : []
    },
    authorize: (args, ctx) => {
      const actorId = extractActorAccountId(ctx.actor)
      if (!actorId) return false
      if (args.accountId !== undefined && args.accountId.trim() !== actorId) {
        return false
      }
      return true
    },
    run: (args, ctx) =>
      Effect.gen(function* () {
        const db = yield* Db
        const repo = makeE2eeDevicesRepository({ db })
        return yield* repo.listDevices(extractActorAccountId(ctx.actor)!, {
          includeRevoked: args.includeRevoked
        })
      })
  })
]
