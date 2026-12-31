import type { DbApi } from "@openagentsinc/server-core/server"
import {
  makeCanonicalOriginKey,
  type CloudMirrorKeyRingWire,
  type CloudMirroredSessionWire,
  type UpsertCloudMirroredSessionRequest
} from "@openagentsinc/shared/cloud-mirror.ts"
import { Context, Effect, Layer, Schema } from "effect"
import type { BlobRegistryApi } from "./db/index.ts"
import { buildEffuseCloudMirrorMethods } from "./domains/d2-d3-e2ee-conversations/cloudMirrorRepo.ts"
import {
  acquireAmbientOrEnvEffuseDeps,
  createLazyIsolatedEffuseDeps
} from "./domains/d2-d3-e2ee-conversations/runtimeEnv.ts"
import { boundedMapSet } from "./lib/managedToolGatewayExec.ts"

export const MAX_TRIGGER_PAUSE_CACHE_ENTRIES = 4_096 as const

export class CloudMirrorStoreError extends Schema.TaggedError<
  CloudMirrorStoreError,
  { readonly brand: unique symbol }
>()("CloudMirrorStoreError", {
  message: Schema.String,
  status: Schema.Number,
  code: Schema.String
}) {}

export interface UpsertKeyRingInput {
  readonly ownerAccountId: string
  readonly keyEpoch: number
  readonly wrappedKeyBase64Url: string
  readonly ivBase64Url: string
  readonly prfSaltBase64Url: string
  readonly credentialId?: string | undefined
  readonly nowMs?: number | undefined
}

export interface UpsertMirroredSessionStoreInput extends UpsertCloudMirroredSessionRequest {
  readonly ownerAccountId: string
}

export interface HandoffTriggerPauseState {
  readonly paused: boolean
  readonly handoffId: string
  readonly activeSurface: "local" | "cloud"
  readonly updatedAtMs: number
}

export interface CloudMirrorStoreApi {
  readonly mode: "convex" | "memory"
  readonly upsertKeyRing: (
    input: UpsertKeyRingInput
  ) => Effect.Effect<CloudMirrorKeyRingWire, CloudMirrorStoreError>
  readonly getKeyRing: (
    ownerAccountId: string
  ) => Effect.Effect<CloudMirrorKeyRingWire | null, CloudMirrorStoreError>
  readonly upsertMirroredSession: (
    input: UpsertMirroredSessionStoreInput
  ) => Effect.Effect<CloudMirroredSessionWire, CloudMirrorStoreError>
  readonly listMirroredSessions: (input: {
    readonly ownerAccountId: string
    readonly originHostId?: string | undefined
    readonly limit?: number | undefined
  }) => Effect.Effect<ReadonlyArray<CloudMirroredSessionWire>, CloudMirrorStoreError>
  readonly getMirroredSession: (input: {
    readonly ownerAccountId: string
    readonly originHostId: string
    readonly originSessionId: string
  }) => Effect.Effect<CloudMirroredSessionWire | null, CloudMirrorStoreError>
  readonly markContinuedConversation: (input: {
    readonly ownerAccountId: string
    readonly originHostId: string
    readonly originSessionId: string
    readonly continuedConversationId: string
    readonly nowMs?: number | undefined
  }) => Effect.Effect<boolean, CloudMirrorStoreError>
  readonly deleteMirroredSession: (input: {
    readonly ownerAccountId: string
    readonly originHostId: string
    readonly originSessionId: string
  }) => Effect.Effect<boolean, CloudMirrorStoreError>
  readonly setHandoffTriggerPauseState: (input: {
    readonly ownerAccountId: string
    readonly originHostId: string
    readonly originSessionId: string
    readonly paused: boolean
    readonly handoffId: string
    readonly activeSurface: "local" | "cloud"
    readonly updatedAtMs?: number | undefined
  }) => Effect.Effect<HandoffTriggerPauseState>
  readonly getHandoffTriggerPauseState: (input: {
    readonly ownerAccountId: string
    readonly originHostId: string
    readonly originSessionId: string
  }) => Effect.Effect<HandoffTriggerPauseState | null>
}

export const makeEffuseCloudMirrorStore = (deps: {
  readonly db: DbApi
  readonly blobRegistry?: BlobRegistryApi | undefined
  readonly mode?: "convex" | "memory" | undefined
}): CloudMirrorStoreApi => {
  const methods = buildEffuseCloudMirrorMethods({
    db: deps.db,
    blobRegistry: deps.blobRegistry,
    makeError: (shape) => new CloudMirrorStoreError(shape)
  })
  const triggerPauseByKey = new Map<string, HandoffTriggerPauseState>()
  return {
    mode: deps.mode ?? "memory",
    ...methods,
    setHandoffTriggerPauseState: (input) =>
      Effect.gen(function* () {
        const key = `${input.ownerAccountId.trim()}:${makeCanonicalOriginKey(input.originHostId, input.originSessionId)}`
        const state: HandoffTriggerPauseState = {
          paused: input.paused,
          handoffId: input.handoffId.trim(),
          activeSurface: input.activeSurface,
          updatedAtMs: input.updatedAtMs ?? Date.now()
        }
        boundedMapSet(triggerPauseByKey, key, state, MAX_TRIGGER_PAUSE_CACHE_ENTRIES)
        yield* methods
          .upsertHandoffTriggerPauseState({
            ownerAccountId: input.ownerAccountId,
            originHostId: input.originHostId,
            originSessionId: input.originSessionId,
            state
          })
          .pipe(Effect.ignore)
        return state
      }),
    getHandoffTriggerPauseState: ({ ownerAccountId, originHostId, originSessionId }) =>
      Effect.gen(function* () {
        const key = `${ownerAccountId.trim()}:${makeCanonicalOriginKey(originHostId, originSessionId)}`
        const persisted = yield* methods
          .readHandoffTriggerPauseState({ ownerAccountId, originHostId, originSessionId })
          .pipe(Effect.orElseSucceed(() => null))
        if (persisted !== null) {
          boundedMapSet(triggerPauseByKey, key, persisted, MAX_TRIGGER_PAUSE_CACHE_ENTRIES)
          return persisted
        }
        return triggerPauseByKey.get(key) ?? null
      })
  }
}

export const makeMemoryCloudMirrorStore = (): CloudMirrorStoreApi => {
  const lazy = createLazyIsolatedEffuseDeps()
  let cached: CloudMirrorStoreApi | null = null
  const triggerPauseByKey = new Map<string, HandoffTriggerPauseState>()

  const getStore = (): Effect.Effect<CloudMirrorStoreApi, CloudMirrorStoreError> => {
    if (cached !== null) return Effect.succeed(cached)
    return lazy.getDeps().pipe(
      Effect.map((deps) => {
        if (cached === null) {
          cached = makeEffuseCloudMirrorStore({
            db: deps.db,
            blobRegistry: deps.blobRegistry,
            mode: "memory"
          })
        }
        return cached
      }),
      Effect.mapError(
        (cause) =>
          new CloudMirrorStoreError({
            message: cause instanceof Error ? cause.message : String(cause),
            status: 503,
            code: "mirror_storage_error"
          })
      )
    )
  }

  return {
    mode: "memory",
    upsertKeyRing: (input) => Effect.flatMap(getStore(), (s) => s.upsertKeyRing(input)),
    getKeyRing: (owner) => Effect.flatMap(getStore(), (s) => s.getKeyRing(owner)),
    upsertMirroredSession: (input) =>
      Effect.flatMap(getStore(), (s) => s.upsertMirroredSession(input)),
    listMirroredSessions: (input) =>
      Effect.flatMap(getStore(), (s) => s.listMirroredSessions(input)),
    getMirroredSession: (input) => Effect.flatMap(getStore(), (s) => s.getMirroredSession(input)),
    markContinuedConversation: (input) =>
      Effect.flatMap(getStore(), (s) => s.markContinuedConversation(input)),
    deleteMirroredSession: (input) =>
      Effect.flatMap(getStore(), (s) => s.deleteMirroredSession(input)),
    setHandoffTriggerPauseState: (input) =>
      Effect.gen(function* () {
        const key = `${input.ownerAccountId.trim()}:${makeCanonicalOriginKey(input.originHostId, input.originSessionId)}`
        const state: HandoffTriggerPauseState = {
          paused: input.paused,
          handoffId: input.handoffId.trim(),
          activeSurface: input.activeSurface,
          updatedAtMs: input.updatedAtMs ?? Date.now()
        }
        boundedMapSet(triggerPauseByKey, key, state, MAX_TRIGGER_PAUSE_CACHE_ENTRIES)
        const storeOpt = yield* Effect.option(getStore())
        if (storeOpt._tag === "Some") {
          return yield* storeOpt.value.setHandoffTriggerPauseState(input)
        }
        return state
      }),
    getHandoffTriggerPauseState: ({ ownerAccountId, originHostId, originSessionId }) =>
      Effect.gen(function* () {
        const key = `${ownerAccountId.trim()}:${makeCanonicalOriginKey(originHostId, originSessionId)}`
        const storeOpt = yield* Effect.option(getStore())
        if (storeOpt._tag === "Some") {
          const persisted = yield* storeOpt.value.getHandoffTriggerPauseState({
            ownerAccountId,
            originHostId,
            originSessionId
          })
          if (persisted !== null) {
            boundedMapSet(triggerPauseByKey, key, persisted, MAX_TRIGGER_PAUSE_CACHE_ENTRIES)
            return persisted
          }
        }
        return triggerPauseByKey.get(key) ?? null
      })
  }
}

export class CloudMirrorStore extends Context.Service<CloudMirrorStore, CloudMirrorStoreApi>()(
  "openagents/CloudMirrorStore"
) {
  static readonly makeEffuseDb = makeEffuseCloudMirrorStore

  static readonly makeMemory = makeMemoryCloudMirrorStore

  static readonly layerEffuseDb = (deps: {
    readonly db: DbApi
    readonly blobRegistry?: BlobRegistryApi | undefined
  }): Layer.Layer<CloudMirrorStore> =>
    Layer.succeed(CloudMirrorStore, CloudMirrorStore.of(makeEffuseCloudMirrorStore(deps)))

  static readonly layerMemory: Layer.Layer<CloudMirrorStore> = Layer.sync(
    CloudMirrorStore,
    makeMemoryCloudMirrorStore
  )

  static readonly layerFromEnv: Layer.Layer<CloudMirrorStore> = Layer.effect(
    CloudMirrorStore,
    Effect.gen(function* () {
      const deps = yield* acquireAmbientOrEnvEffuseDeps().pipe(Effect.orDie)
      return CloudMirrorStore.of(
        makeEffuseCloudMirrorStore({
          db: deps.db,
          blobRegistry: deps.blobRegistry,
          mode: deps.isEphemeralMemory ? "memory" : "convex"
        })
      )
    })
  )
}
