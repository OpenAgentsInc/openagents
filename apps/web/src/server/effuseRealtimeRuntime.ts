/**
 * Shared Effuse `Db` + `Storage` + `BlobRegistryService` + `BroadcastHub` + `LiveQueryEngine`
 * + `/_effuse/ws` WebSocket Runtime for `apps/web` (`#15135`, `EC-M3a`).
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import type http from "node:http"
import {
  attachEffuseWebSocketServer, type AttachedEffuseWebSocketServer, Broadcast,
  type BroadcastBackplane, type BroadcastHub, createBroadcastHub, createChannelRegistry,
  createInMemoryClusterBackplane, createLiveQueryEngine, createLiveQueryInvalidator,
  createLiveQueryRegistry, createPostgresListenNotifyBackplane, createRedisPubSubBackplane,
  Db, type DbApi, DbError, type DefinedSchedule, type DiskDriverConfig,
  ensureLiveQueryInternalChannelRegistered, inferDialectFromUrl, type LiveQueryEngine,
  LiveQueryInvalidator, type LiveQueryInvalidatorApi, type LiveQueryRegistry,
  makeDbService, MigrationError, Migrations, type PreUpgradeMiddleware, Storage, type StorageApi
} from "@openagentsinc/effuse/server"
import {
  Clock, Config, ConfigProvider, Context, Deferred, Duration, Effect, Layer, ManagedRuntime, Schema
} from "effect"
import { Auth, type AuthServiceApi, resolvePrincipalSessionId } from "./Auth.ts"
import type { EncryptionKeyServiceApi } from "./crypto/EncryptionKeyService.ts"
import {
  type BlobRegistryApi, BlobRegistryService, makeBlobRegistryService, WEB_MIGRATIONS
} from "./db/index.ts"
import {
  makeE2eeDevicesRepository, registerD2D3RealtimeChannels
} from "./domains/d2-d3-e2ee-conversations/index.ts"
import { registerWebMaintenanceSchedule } from "./domains/d7-d8-agents-vaults-ops/index.ts"
import {
  buildExtendedWebLiveQueries, enrichConversationWire, enrichEventWire, enrichTurnWire
} from "./routes/effuseSyncRpcDispatchPart2.ts"
import { SyncTokenService, type SyncTokenServiceApi } from "./SyncTokenService.ts"

export { enrichConversationWire, enrichEventWire, enrichTurnWire }
export const EFFUSE_WS_PATH = "/_effuse/ws" as const

export class EffuseRealtimeBootError extends Schema.TaggedError<EffuseRealtimeBootError>()(
  "EffuseRealtimeBootError",
  {
    code: Schema.Literals(["missing_persistent_db", "ephemeral_db_forbidden", "migration_failed"]),
    message: Schema.String
  }
) {}

export interface SyncAuthenticatedActor {
  readonly id: string
  readonly accountId: string
  readonly sessionId?: string | undefined
  readonly email?: string | undefined
  readonly label?: string | undefined
  readonly isInternalAdmin: boolean
  readonly authMethod: "internal_secret" | "session_cookie" | "bearer" | "sync_jwt" | "oa3e_pss1" | "nip98"
}

export interface BootedEffuseWebSyncState {
  readonly db: DbApi
  readonly isMemorySqlite: boolean
  readonly storage: StorageApi
  readonly blobRegistry: BlobRegistryApi
  readonly broadcastHub: BroadcastHub
  readonly liveQueryInvalidator: LiveQueryInvalidatorApi
  readonly liveQueryRegistry: LiveQueryRegistry
  readonly liveQueryEngine: LiveQueryEngine
  readonly maintenanceSchedule: DefinedSchedule
  readonly close: Effect.Effect<void>
}

export interface EffuseWebSyncRuntime {
  readonly ensureBooted: Effect.Effect<BootedEffuseWebSyncState, EffuseRealtimeBootError | DbError>
  readonly runEffect: <A, E>(
    eff: Effect.Effect<A, E, Db | Storage | BlobRegistryService | Broadcast | LiveQueryInvalidator>
  ) => Promise<A>
  readonly layer: Layer.Layer<Db | Storage | BlobRegistryService | Broadcast | LiveQueryInvalidator | EffuseWebSyncRuntimeService>
  readonly bindAuthServices: (services: {
    readonly auth?: AuthServiceApi | undefined
    readonly syncTokens?: SyncTokenServiceApi | undefined
    readonly encryption?: EncryptionKeyServiceApi | undefined
  }) => void
  readonly getEncryption: () => EncryptionKeyServiceApi | undefined
  readonly resolveCallerAuth: (input: {
    readonly headers: Readonly<Record<string, string | undefined>>
    readonly method: string
    readonly url?: string | undefined
    readonly actingAsSubject?: string | undefined
  }) => Effect.Effect<SyncAuthenticatedActor | null>
  readonly preUpgradeMiddleware: PreUpgradeMiddleware
  readonly close: () => Promise<void>
}

export class EffuseWebSyncRuntimeService extends Context.Service<
  EffuseWebSyncRuntimeService,
  EffuseWebSyncRuntime
>()("@openagentsinc/web/server/EffuseWebSyncRuntimeService") {}

const runtimeByLayer = new WeakMap<object, EffuseWebSyncRuntime>()
let latestRuntime: EffuseWebSyncRuntime | null = null

export const bindServerLayerEffuseRuntime = <L extends object>(layer: L, runtime: EffuseWebSyncRuntime): L => {
  runtimeByLayer.set(layer, runtime)
  latestRuntime = runtime
  return layer
}
export const getServerLayerEffuseRuntime = (layer: object): EffuseWebSyncRuntime | undefined => runtimeByLayer.get(layer)
export const getLatestEffuseWebSyncRuntime = (): EffuseWebSyncRuntime | null => latestRuntime

const constantTimeMatch = (aStr: string, bStr: string): boolean => {
  if (!aStr || !bStr) return false
  const a = Buffer.from(aStr, "utf8")
  const b = Buffer.from(bStr, "utf8")
  return a.length === b.length && timingSafeEqual(a, b)
}

const isMemorySqlite = (url: string): boolean => {
  const l = url.trim().toLowerCase()
  return !l || l === ":memory:" || l === "sqlite::memory:" || l === "sqlite://:memory:" || l.includes("mode=memory")
}

const readSyncEnvConfig = (envOverride?: Readonly<Record<string, string | undefined>>) =>
  Effect.gen(function* () {
    const provider = envOverride ? ConfigProvider.fromUnknown(envOverride) : ConfigProvider.fromEnv()
    const str = (k: string) => Config.withDefault(Config.String(k), "").parse(provider).pipe(Effect.orElseSucceed(() => ""))
    const dbUrl = (yield* str("DATABASE_URL")).trim() || (yield* str("OA_DATABASE_URL")).trim()
    const appEnv = (yield* str("APP_ENV")).trim().toLowerCase() || (yield* str("OA_ENV")).trim().toLowerCase()
    const vercelEnv = (yield* str("VERCEL_ENV")).trim().toLowerCase()
    const kSvc = (yield* str("K_SERVICE")).trim()
    const effectiveEnv = appEnv || (vercelEnv === "production" || kSvc ? "production" : vercelEnv === "preview" ? "staging" : "development")
    const sessSecret = (yield* str("OA_SESSION_SECRET")).trim()
    return {
      databaseUrl: dbUrl,
      effectiveEnv,
      redisUrl: (yield* str("REDIS_URL")).trim() || (yield* str("OA_REDIS_URL")).trim(),
      backplaneMode: (yield* str("OA_REALTIME_BACKPLANE")).trim().toLowerCase(),
      s3Bucket: (yield* str("OA_BLOB_S3_BUCKET")).trim(),
      s3Region: (yield* str("OA_BLOB_S3_REGION")).trim() || "auto",
      s3Endpoint: (yield* str("OA_BLOB_S3_ENDPOINT")).trim(),
      s3AccessKeyId: (yield* str("OA_BLOB_S3_ACCESS_KEY_ID")).trim(),
      s3SecretAccessKey: (yield* str("OA_BLOB_S3_SECRET_ACCESS_KEY")).trim(),
      localBlobRoot: (yield* str("OA_BLOB_LOCAL_ROOT")).trim(),
      storageSigningKey: sessSecret || "effuse-web-blob-signing-key-32b!",
      pairingSecret: (yield* str("OA_PAIRING_SECRET")).trim() || (yield* str("PSIONIC_PAIRING_SECRET")).trim() || sessSecret,
      internalSecrets: [
        (yield* str("OA_SANDBOX_INTERNAL_SECRET")).trim(),
        (yield* str("OA_CONVEX_INTERNAL_SECRET")).trim(),
        (yield* str("OA_SANDBOX_BRIDGE_TOKEN")).trim(),
        (yield* str("CONVEX_DEPLOY_KEY")).trim(),
        (yield* str("OA_CONVEX_DEPLOY_KEY")).trim()
      ].filter((s) => s.length > 0)
    }
  })

const verifyOa3ePss1Token = (token: string, pairingSecret: string, nowMs: number): { readonly deviceId: string } | null => {
  if (!token.startsWith("pss1.") || !pairingSecret) return null
  const parts = token.split(".")
  if (parts.length !== 4) return null
  const [, expStr, deviceId, providedMac] = parts as [string, string, string, string]
  if (!/^\d+$/.test(expStr) || !/^[a-zA-Z0-9_-]{4,64}$/.test(deviceId) || !providedMac) return null
  const key = createHash("sha256").update(`psionic-server-session-hmac-v1:${pairingSecret}`, "utf8").digest()
  const expectedMac = createHmac("sha256", key).update(`${expStr}:${deviceId}`, "utf8").digest("base64url")
  if (!constantTimeMatch(providedMac, expectedMac)) return null
  if (Number(expStr) * 1000 <= nowMs) return null
  return { deviceId }
}

export function createEffuseWebSyncRuntime(options?: {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}): EffuseWebSyncRuntime {
  const runner = ManagedRuntime.make(Layer.empty)
  let bootState:
    | { tag: "uninit" }
    | { tag: "init"; done: Deferred.Deferred<BootedEffuseWebSyncState, EffuseRealtimeBootError | DbError> }
    | { tag: "ready"; value: BootedEffuseWebSyncState } = { tag: "uninit" }
  let boundAuth: AuthServiceApi | undefined
  let boundSyncTokens: SyncTokenServiceApi | undefined
  let boundEncryption: EncryptionKeyServiceApi | undefined

  const bootOnceEffect: Effect.Effect<BootedEffuseWebSyncState, EffuseRealtimeBootError | DbError> = Effect.gen(function* () {
    const cfg = yield* readSyncEnvConfig(options?.env)
    const strictCloud = cfg.effectiveEnv === "production" || cfg.effectiveEnv === "staging"
    if (strictCloud && !cfg.databaseUrl) {
      return yield* new EffuseRealtimeBootError({ code: "missing_persistent_db", message: `DATABASE_URL is required in APP_ENV=${cfg.effectiveEnv}.` })
    }
    if (strictCloud && (isMemorySqlite(cfg.databaseUrl) || inferDialectFromUrl(cfg.databaseUrl) === "sqlite")) {
      return yield* new EffuseRealtimeBootError({ code: "ephemeral_db_forbidden", message: `Ephemeral/SQLite DATABASE_URL is forbidden in APP_ENV=${cfg.effectiveEnv}.` })
    }
    const resolvedUrl = cfg.databaseUrl || "sqlite://:memory:"
    const dialect = inferDialectFromUrl(resolvedUrl)
    const builtDb = yield* makeDbService({ dialect, writeUrl: resolvedUrl })
    for (let attempt = 0; ; attempt += 1) {
      const mig = yield* Migrations.run(WEB_MIGRATIONS, { env: "development" }).pipe(
        Effect.provideService(Db, builtDb.api),
        Effect.map(() => ({ ok: true as const })),
        Effect.catch((err: DbError | MigrationError) => Effect.succeed({ ok: false as const, err }))
      )
      if (mig.ok) break
      if (mig.err instanceof MigrationError && mig.err.code === "lock_busy" && attempt < 40) {
        yield* Effect.sleep(Duration.millis(15))
        continue
      }
      return yield* new EffuseRealtimeBootError({ code: "migration_failed", message: `WEB_MIGRATIONS failed: ${mig.err.message}` })
    }

    const diskCfg: DiskDriverConfig = cfg.s3Bucket
      ? {
          driver: "s3", bucket: cfg.s3Bucket, region: cfg.s3Region, ...(cfg.s3Endpoint ? { endpoint: cfg.s3Endpoint } : {}),
          credentialsProvider: () => ({ accessKeyId: cfg.s3AccessKeyId, secretAccessKey: cfg.s3SecretAccessKey })
        }
      : cfg.localBlobRoot
        ? { driver: "local", root: cfg.localBlobRoot, signingKey: cfg.storageSigningKey }
        : { driver: "memory", signingKey: cfg.storageSigningKey }
    const storageLayer = cfg.s3Bucket || cfg.localBlobRoot
      ? Storage.layer({ defaultDisk: "private", signingKey: cfg.storageSigningKey, disks: { private: diskCfg, publicAssets: diskCfg, artifacts: diskCfg } })
      : Storage.memoryDiskLayer(["private", "publicAssets", "artifacts"])
    const storage = yield* Storage.pipe(Effect.provide(storageLayer))
    const blobRegistry = yield* makeBlobRegistryService.pipe(Effect.provideService(Db, builtDb.api), Effect.provideService(Storage, storage))

    const backplane: BroadcastBackplane =
      dialect === "postgres" && cfg.backplaneMode === "postgres"
        ? createPostgresListenNotifyBackplane({ postgres: { url: resolvedUrl } })
        : cfg.redisUrl
          ? createRedisPubSubBackplane({ redis: { url: cfg.redisUrl } })
          : createInMemoryClusterBackplane()
    const channelRegistry = createChannelRegistry()
    registerD2D3RealtimeChannels(channelRegistry, { db: builtDb.api })
    const broadcastHub = createBroadcastHub({ registry: channelRegistry, backplane })
    ensureLiveQueryInternalChannelRegistered(broadcastHub)
    yield* Effect.ignore(broadcastHub.startBackplane())
    const liveQueryInvalidator = createLiveQueryInvalidator(broadcastHub)
    const liveQueryRegistry = createLiveQueryRegistry(
      buildExtendedWebLiveQueries(builtDb.api, blobRegistry, () => boundEncryption)
    )
    const svcContextLayer = Layer.mergeAll(
      Layer.succeed(Db, builtDb.api), Layer.succeed(Storage, storage),
      Layer.succeed(BlobRegistryService, blobRegistry), Layer.succeed(Broadcast, broadcastHub),
      Layer.succeed(LiveQueryInvalidator, liveQueryInvalidator)
    )
    const liveQueryEngine = createLiveQueryEngine({
      registry: liveQueryRegistry,
      hub: broadcastHub,
      runEffect: <A, E>(eff: Effect.Effect<A, E, any>) =>
        runner.runPromise((eff as Effect.Effect<A, E, never>).pipe(Effect.provide(svcContextLayer)))
    })
    const maintenanceSchedule = registerWebMaintenanceSchedule({ db: builtDb.api, blobRegistry, liveQueryInvalidator })
    return {
      db: builtDb.api, isMemorySqlite: isMemorySqlite(resolvedUrl), storage, blobRegistry,
      broadcastHub, liveQueryInvalidator, liveQueryRegistry, liveQueryEngine, maintenanceSchedule,
      close: Effect.all([Effect.ignore(broadcastHub.close()), builtDb.closeAll], { discard: true })
    }
  })

  const ensureBooted: EffuseWebSyncRuntime["ensureBooted"] = Effect.gen(function* () {
    if (bootState.tag === "ready") return bootState.value
    if (bootState.tag === "init") return yield* Deferred.await(bootState.done)
    const done = yield* Deferred.make<BootedEffuseWebSyncState, EffuseRealtimeBootError | DbError>()
    bootState = { tag: "init", done }
    return yield* bootOnceEffect.pipe(
      Effect.onExit((exit) => {
        bootState = exit._tag === "Success" ? { tag: "ready", value: exit.value } : { tag: "uninit" }
        return Deferred.done(done, exit)
      })
    )
  })

  const resolveCallerAuth: EffuseWebSyncRuntime["resolveCallerAuth"] = (input) =>
    Effect.gen(function* () {
      const booted = yield* ensureBooted.pipe(Effect.orDie)
      const cfg = yield* readSyncEnvConfig(options?.env)
      const hdrs: Record<string, string | undefined> = {}
      for (const [k, v] of Object.entries(input.headers)) hdrs[k.toLowerCase()] = v

      let queryToken = hdrs["x-oa-ws-query-token"]?.trim() ?? ""
      let queryActingAs = hdrs["x-oa-acting-as-account-id"]?.trim() ?? ""
      if (input.url) {
        try {
          const parsedUrl = new URL(input.url, `http://${hdrs["host"] ?? "localhost"}`)
          if (!queryToken) queryToken = (parsedUrl.searchParams.get("token") ?? "").trim()
          if (!queryActingAs) queryActingAs = (parsedUrl.searchParams.get("actingAsAccountId") ?? parsedUrl.searchParams.get("actingAs") ?? "").trim()
        } catch (urlErr) { void urlErr }
      }
      const rawAuth = (hdrs["authorization"] ?? "").trim()
      const sandboxHdr = (hdrs["x-oa-sandbox-token"] ?? hdrs["x-oa-internal-secret"] ?? "").trim()
      const bearerVal = rawAuth.toLowerCase().startsWith("bearer ")
        ? rawAuth.slice(7).trim()
        : rawAuth.toLowerCase().startsWith("convex ")
          ? rawAuth.slice(7).trim()
          : queryToken

      const secretCandidates = [sandboxHdr, bearerVal].filter((c) => c.length > 0)
      if (secretCandidates.some((cand) => cfg.internalSecrets.some((sec) => constantTimeMatch(cand, sec)))) {
        const actingAs = (
          input.actingAsSubject?.trim() || queryActingAs ||
          (hdrs["x-oa-account-id"] ?? "").trim() || (hdrs["x-oa-actor"] ?? "").trim() || "internal_system"
        )
        return { id: actingAs, accountId: actingAs, isInternalAdmin: true, authMethod: "internal_secret" }
      }

      if (!hdrs["authorization"] && queryToken) hdrs["authorization"] = queryToken.toLowerCase().startsWith("bearer ") ? queryToken : `Bearer ${queryToken}`
      const effectiveAuth = boundAuth ?? Auth.makeEffuseDb({ ...Auth.resolveConfigFromEnv(options?.env), db: booted.db })
      const resolvedPrincipal = yield* effectiveAuth.resolveHeaders(hdrs, input.method, input.url).pipe(Effect.orElseSucceed(() => null))
      if (resolvedPrincipal && resolvedPrincipal.authMethod !== "dev_local") {
        const sid = resolvePrincipalSessionId(resolvedPrincipal)
        if (boundSyncTokens?.isSessionRevoked(sid)) return null
        return {
          id: resolvedPrincipal.accountId, accountId: resolvedPrincipal.accountId, sessionId: sid,
          email: resolvedPrincipal.email, label: resolvedPrincipal.label, isInternalAdmin: false,
          authMethod: resolvedPrincipal.authMethod === "session_cookie" ? "session_cookie" : resolvedPrincipal.authMethod === "nip98" ? "nip98" : "bearer"
        }
      }

      if (bearerVal) {
        const syncSvc = boundSyncTokens ?? (yield* SyncTokenService.pipe(Effect.provide(SyncTokenService.layerFromEnv), Effect.orElseSucceed(() => null)))
        if (syncSvc) {
          const jwtOk = yield* syncSvc.verifySyncToken(bearerVal).pipe(Effect.orElseSucceed(() => null))
          if (jwtOk) {
            const revokedInSql = yield* makeE2eeDevicesRepository({ db: booted.db }).isSessionRevoked(jwtOk.claims.sid).pipe(Effect.orElseSucceed(() => false))
            if (!revokedInSql) {
              return {
                id: jwtOk.claims.sub, accountId: jwtOk.claims.sub, sessionId: jwtOk.claims.sid,
                email: jwtOk.claims.email, label: jwtOk.claims.name, isInternalAdmin: false, authMethod: "sync_jwt"
              }
            }
          }
        }
        const nowMs = yield* Clock.currentTimeMillis
        const pss1 = verifyOa3ePss1Token(bearerVal, cfg.pairingSecret, nowMs)
        if (pss1) {
          const q = booted.db.quoteIdent
          const devRows = yield* booted.db.query<Record<string, unknown>>(
            `SELECT ${q("account_id")}, ${q("status")}, ${q("revoked_at_ms")} FROM ${q("devices")} WHERE ${q("device_id")} = ? LIMIT 1`, [pss1.deviceId]
          ).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
          const dev = devRows[0]
          if (dev && (dev["status"] === "revoked" || (dev["revoked_at_ms"] !== null && dev["revoked_at_ms"] !== undefined))) return null
          const acctId = dev && typeof dev["account_id"] === "string" && dev["account_id"].trim() ? dev["account_id"].trim() : `acct_${pss1.deviceId}`
          return { id: acctId, accountId: acctId, sessionId: `pss1:${pss1.deviceId}`, isInternalAdmin: false, authMethod: "oa3e_pss1" }
        }
      }
      return null
    })

  const preUpgradeMiddleware: PreUpgradeMiddleware = (req) =>
    resolveCallerAuth({ headers: req.headers, method: "GET", url: req.path }).pipe(
      Effect.map((actor) =>
        actor
          ? { allow: true as const, actor, ...(req.clientIp ? { clientIp: req.clientIp } : {}), metadata: { actor } }
          : { allow: false as const, status: 401 as const, reason: "Authentication required for /_effuse/ws." }
      )
    )

  const self: EffuseWebSyncRuntime = {
    ensureBooted,
    runEffect: (eff) => runner.runPromise(
      Effect.flatMap(ensureBooted.pipe(Effect.orDie), (b) =>
        eff.pipe(
          Effect.provide(Layer.mergeAll(
            Layer.succeed(Db, b.db), Layer.succeed(Storage, b.storage),
            Layer.succeed(BlobRegistryService, b.blobRegistry), Layer.succeed(Broadcast, b.broadcastHub),
            Layer.succeed(LiveQueryInvalidator, b.liveQueryInvalidator)
          ))
        )
      )
    ),
    layer: Layer.unwrap(
      Effect.map(ensureBooted.pipe(Effect.orDie), (b) =>
        Layer.mergeAll(
          Layer.succeed(Db, b.db), Layer.succeed(Storage, b.storage),
          Layer.succeed(BlobRegistryService, b.blobRegistry), Layer.succeed(Broadcast, b.broadcastHub),
          Layer.succeed(LiveQueryInvalidator, b.liveQueryInvalidator), Layer.succeed(EffuseWebSyncRuntimeService, self)
        )
      )
    ),
    bindAuthServices: (s) => {
      if (s.auth) boundAuth = s.auth
      if (s.syncTokens) boundSyncTokens = s.syncTokens
      if (s.encryption) boundEncryption = s.encryption
    },
    getEncryption: () => boundEncryption,
    resolveCallerAuth,
    preUpgradeMiddleware,
    close: async () => {
      if (bootState.tag === "ready") {
        const cur = bootState.value
        bootState = { tag: "uninit" }
        await runner.runPromise(cur.close)
      }
      await runner.dispose()
    }
  }
  latestRuntime = self
  return self
}

export function attachOpenAgentsEffuseWebSocket(
  httpServer: http.Server,
  runtimeOrLayer?: EffuseWebSyncRuntime | object
): AttachedEffuseWebSocketServer {
  const resolveActiveRuntime = (): EffuseWebSyncRuntime =>
    (runtimeOrLayer && "preUpgradeMiddleware" in runtimeOrLayer
      ? (runtimeOrLayer as EffuseWebSyncRuntime)
      : (runtimeOrLayer ? getServerLayerEffuseRuntime(runtimeOrLayer) : undefined) ??
        getLatestEffuseWebSyncRuntime()) ?? createEffuseWebSyncRuntime()

  httpServer.prependListener("upgrade", (req) => {
    const rawUrl = req.url ?? "/"
    if (!rawUrl.startsWith(EFFUSE_WS_PATH)) return
    try {
      const u = new URL(rawUrl, `http://${req.headers.host ?? "localhost"}`)
      if (u.pathname !== EFFUSE_WS_PATH) return
      const tok = (u.searchParams.get("token") ?? "").trim()
      const act = (u.searchParams.get("actingAsAccountId") ?? u.searchParams.get("actingAs") ?? "").trim()
      if (tok) req.headers["x-oa-ws-query-token"] = tok
      if (act && !req.headers["x-oa-acting-as-account-id"]) req.headers["x-oa-acting-as-account-id"] = act
    } catch (e) { void e }
  })

  const placeholderRegistry = createChannelRegistry()
  const placeholderHub = createBroadcastHub({ registry: placeholderRegistry })
  const placeholderInvalidator = createLiveQueryInvalidator(placeholderHub)
  const placeholderLqRegistry = createLiveQueryRegistry()

  const proxyHub: BroadcastHub = {
    nodeId: "oa-effuse-proxy",
    registry: placeholderRegistry,
    subscribeSocket: (i) => Effect.flatMap(resolveActiveRuntime().ensureBooted.pipe(Effect.orDie), (b) => b.broadcastHub.subscribeSocket(i)),
    unsubscribeSocket: (ch, sid) => { const r = resolveActiveRuntime(); void r.runEffect(Effect.map(r.ensureBooted.pipe(Effect.orDie), (b) => b.broadcastHub.unsubscribeSocket(ch, sid))) },
    unsubscribeSocketFromAll: (sid) => { const r = resolveActiveRuntime(); void r.runEffect(Effect.map(r.ensureBooted.pipe(Effect.orDie), (b) => b.broadcastHub.unsubscribeSocketFromAll(sid))) },
    presenceMembers: () => [],
    broadcast: (i) => Effect.flatMap(resolveActiveRuntime().ensureBooted.pipe(Effect.orDie), (b) => b.broadcastHub.broadcast(i)),
    deliverRemoteEnvelope: (m) => Effect.flatMap(resolveActiveRuntime().ensureBooted.pipe(Effect.orDie), (b) => b.broadcastHub.deliverRemoteEnvelope(m)),
    startBackplane: () => Effect.flatMap(resolveActiveRuntime().ensureBooted.pipe(Effect.orDie), (b) => b.broadcastHub.startBackplane()),
    close: () => Effect.flatMap(resolveActiveRuntime().ensureBooted.pipe(Effect.orDie), (b) => b.broadcastHub.close())
  }
  const proxyEngine: LiveQueryEngine = {
    registry: placeholderLqRegistry,
    invalidator: placeholderInvalidator,
    subscribe: (i) => Effect.flatMap(resolveActiveRuntime().ensureBooted.pipe(Effect.orDie), (b) => b.liveQueryEngine.subscribe(i)),
    unsubscribe: (sid, subId) => { const r = resolveActiveRuntime(); void r.runEffect(Effect.map(r.ensureBooted.pipe(Effect.orDie), (b) => b.liveQueryEngine.unsubscribe(sid, subId))) },
    unsubscribeAllForSocket: (sid) => { const r = resolveActiveRuntime(); void r.runEffect(Effect.map(r.ensureBooted.pipe(Effect.orDie), (b) => b.liveQueryEngine.unsubscribeAllForSocket(sid))) },
    activeSubscriptionCount: () => 0
  }

  return attachEffuseWebSocketServer({
    server: httpServer,
    hub: proxyHub,
    liveQueryEngine: proxyEngine,
    path: EFFUSE_WS_PATH,
    preUpgradeMiddleware: [(req) => resolveActiveRuntime().preUpgradeMiddleware(req)]
  })
}
