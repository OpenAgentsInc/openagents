import type { BroadcastHub, DbApi, LiveQueryInvalidatorApi } from "@openagentsinc/server-core/server"
import { Context, Effect, Layer, Option } from "effect"
import { EncryptionKeyService } from "./crypto/EncryptionKeyService.ts"
import type { BlobRegistryApi } from "./db/index.ts"
import {
  buildEffuseSessionEventStoreApi,
  makeLazyMemorySessionEventStore,
  type EffuseSessionEventStoreApi,
  type EffuseSessionEventStoreConfig
} from "./domains/d2-d3-e2ee-conversations/d3SessionEventStoreSql.ts"
import { acquireAmbientOrEnvEffuseDeps } from "./domains/d2-d3-e2ee-conversations/runtimeEnv.ts"
import {
  EventStoreError,
  loadAllConversationEvents,
  loadConversationSnapshot,
  parseSnapshotCompactionQuery,
  type AppendEventInput,
  type AutoSettleResult,
  type ClaimTurnResumeResult,
  type ConversationSearchHit,
  type ForkConversationOptions,
  type ForkConversationResult,
  type LoadConversationSnapshotOptions,
  type LoadedConversationSnapshotResult,
  type RawStoredSessionInspection,
  type RecordTurnStartInput,
  type SessionEventStoreApi
} from "./sessionEventCompaction.ts"
import {
  buildConvexSessionEventStoreApi,
  type LegacySessionRpcClient
} from "./sessionEventConvex.ts"
import type { SessionEventStoreOptions } from "./sessionEventCrypto.ts"

export {
  EventStoreError,
  loadAllConversationEvents,
  loadConversationSnapshot,
  parseSnapshotCompactionQuery,
  type AppendEventInput,
  type AutoSettleResult,
  type ClaimTurnResumeResult,
  type ConversationSearchHit,
  type EffuseSessionEventStoreApi,
  type EffuseSessionEventStoreConfig,
  type ForkConversationOptions,
  type ForkConversationResult,
  type LoadConversationSnapshotOptions,
  type LoadedConversationSnapshotResult,
  type RawStoredSessionInspection,
  type RecordTurnStartInput,
  type SessionEventStoreApi,
  type SessionEventStoreOptions
}

export interface LegacyRpcStoreConfig {
  readonly convexUrl: string
  readonly deployKey: string
  readonly fetchImpl?: typeof fetch | undefined
}

const makeStructuralRpcClient = (cfg: LegacyRpcStoreConfig): LegacySessionRpcClient => {
  const baseUrl = cfg.convexUrl.replace(/\/+$/, "")
  const doCall = <T>(
    kind: "query" | "mutation",
    rpcPath: string,
    args?: Record<string, unknown>
  ) =>
    Effect.tryPromise({
      try: async () => {
        const f = cfg.fetchImpl ?? fetch
        const res = await f(`${baseUrl}/api/${kind}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Convex ${cfg.deployKey}`
          },
          body: JSON.stringify({ path: rpcPath, args: args ?? {}, format: "json" })
        })
        const json = (await res.json()) as {
          readonly status?: string
          readonly value?: T
          readonly errorMessage?: string
        }
        if (!res.ok || json.status === "error") {
          throw { message: json.errorMessage ?? `HTTP ${res.status}`, status: res.status || 502 }
        }
        return json.value as T
      },
      catch: (err) => {
        const rec = err as { readonly message?: unknown; readonly status?: unknown }
        return {
          message: typeof rec?.message === "string" ? rec.message : String(err),
          status: typeof rec?.status === "number" ? rec.status : 502
        }
      }
    })

  return {
    url: baseUrl,
    query: (p, a) => doCall("query", p, a),
    mutation: (p, a) => doCall("mutation", p, a)
  }
}

export class SessionEventStore extends Context.Service<
  SessionEventStore,
  SessionEventStoreApi
>()("openagents/SessionEventStore") {
  static readonly makeEffuseDb = (
    config: EffuseSessionEventStoreConfig
  ): EffuseSessionEventStoreApi => buildEffuseSessionEventStoreApi(config)

  static readonly makeMemory = (
    options?: SessionEventStoreOptions
  ): EffuseSessionEventStoreApi => makeLazyMemorySessionEventStore(options)

  static readonly makeMemoryEffect = (
    options?: SessionEventStoreOptions
  ): Effect.Effect<EffuseSessionEventStoreApi> =>
    Effect.sync(() => makeLazyMemorySessionEventStore(options))

  static readonly layerEffuseDb = (deps: {
    readonly db: DbApi
    readonly blobRegistry?: BlobRegistryApi | undefined
    readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
    readonly broadcastHub?: BroadcastHub | undefined
    readonly options?: SessionEventStoreOptions | undefined
  }): Layer.Layer<SessionEventStore> =>
    Layer.effect(
      SessionEventStore,
      Effect.gen(function* () {
        const encOpt = yield* Effect.serviceOption(EncryptionKeyService)
        return SessionEventStore.of(
          buildEffuseSessionEventStoreApi({
            ...deps.options,
            ...(deps.options?.encryptionService === undefined && Option.isSome(encOpt)
              ? { encryptionService: encOpt.value }
              : {}),
            db: deps.db,
            blobRegistry: deps.blobRegistry,
            liveQueryInvalidator: deps.liveQueryInvalidator,
            broadcastHub: deps.broadcastHub
          })
        )
      })
    )

  static readonly layerMemoryWith = (
    options?: SessionEventStoreOptions
  ): Layer.Layer<SessionEventStore> =>
    Layer.effect(SessionEventStore, SessionEventStore.makeMemoryEffect(options))

  static readonly layerMemory: Layer.Layer<SessionEventStore> =
    SessionEventStore.layerMemoryWith()

  /**
   * Legacy structural RPC adapter retained solely for pre-EC-M5 compatibility tests.
   */
  static readonly makeConvex = (
    client: LegacySessionRpcClient,
    options?: SessionEventStoreOptions
  ): SessionEventStoreApi =>
    SessionEventStore.of(buildConvexSessionEventStoreApi(client, options))

  static readonly layerConvex = (
    config: LegacyRpcStoreConfig,
    options?: SessionEventStoreOptions
  ): Layer.Layer<SessionEventStore> =>
    Layer.sync(SessionEventStore, () =>
      SessionEventStore.makeConvex(makeStructuralRpcClient(config), options)
    )

  static readonly layerFromEnv: Layer.Layer<SessionEventStore> = Layer.effect(
    SessionEventStore,
    Effect.gen(function* () {
      const encOpt = yield* Effect.serviceOption(EncryptionKeyService)
      const sharedEncryption = Option.isSome(encOpt) ? encOpt.value : undefined
      const deps = yield* acquireAmbientOrEnvEffuseDeps().pipe(Effect.orDie)
      return SessionEventStore.of(
        buildEffuseSessionEventStoreApi({
          ...(sharedEncryption ? { encryptionService: sharedEncryption } : {}),
          db: deps.db,
          blobRegistry: deps.blobRegistry,
          liveQueryInvalidator: deps.liveQueryInvalidator,
          broadcastHub: deps.broadcastHub,
          mode: deps.isEphemeralMemory ? "memory" : "convex"
        })
      )
    })
  )
}
