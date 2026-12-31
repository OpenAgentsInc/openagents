import { Db, type DbApi } from "@openagentsinc/server-core/server"
import { Context, Effect, Layer, ManagedRuntime } from "effect"
import {
  type CmkConfigStatus,
  type CmkConfigurationRecord,
  createKmsProviderFromEnv,
  type KmsProvider,
  type KmsProviderKind,
  TenantDekManager,
  type TenantDekStore,
  type TenantEncryptionKeyRecord
} from "./CloudKmsProvider.ts"
import {
  KmsProviderService,
  makeUnconfiguredProductionKmsProvider,
  readKmsEnvConfig,
  TenantDekManagerService,
  TenantDekStoreService,
  toVaultCryptoError,
  type TenantDekStoreServiceApi
} from "./KmsEffectServices.ts"
import {
  isVaultCryptoV2Envelope,
  VaultCryptoError,
  type VaultTenantScope
} from "./VaultCryptoV2.ts"
import {
  acquireAmbientOrEnvEffuseDeps,
  createLazyIsolatedEffuseDeps
} from "../domains/d2-d3-e2ee-conversations/runtimeEnv.ts"
import {
  makeEffuseTenantDekStoreEffects,
  type EffuseTenantDekStoreEffects
} from "../domains/d2-d3-e2ee-conversations/tenantKeysRepo.ts"

export {
  KmsProviderService,
  readKmsEnvConfig,
  TenantDekManagerService,
  TenantDekStoreService
}

/**
 * Effuse SQL-backed `TenantDekStore` persisting wrapped DEKs (`tenant_encryption_keys`)
 * and enterprise CMEK configs (`cmk_configurations`) identically on SQLite & PostgreSQL 17.
 */
export class EffuseTenantDekStore implements TenantDekStore {
  private readonly runtime = ManagedRuntime.make(Layer.empty)
  private readonly getEffectsEffect: Effect.Effect<EffuseTenantDekStoreEffects, VaultCryptoError>
  private readonly lazyHandle?: ReturnType<typeof createLazyIsolatedEffuseDeps> | undefined

  constructor(db?: DbApi | undefined) {
    if (db !== undefined) {
      const direct = makeEffuseTenantDekStoreEffects(db)
      this.getEffectsEffect = Effect.succeed(direct)
    } else {
      const lazy = createLazyIsolatedEffuseDeps()
      this.lazyHandle = lazy
      let cached: EffuseTenantDekStoreEffects | null = null
      this.getEffectsEffect = Effect.gen(function* () {
        if (cached !== null) return cached
        const deps = yield* lazy.getDeps().pipe(Effect.mapError(toVaultCryptoError))
        cached = makeEffuseTenantDekStoreEffects(deps.db)
        return cached
      })
    }
  }

  readonly effects: Omit<TenantDekStoreServiceApi, "raw"> = {
    getActiveKey: (scope, id) =>
      Effect.flatMap(this.getEffectsEffect, (e) => e.getActiveKey(scope, id)),
    getKeyByEpoch: (scope, id, epoch) =>
      Effect.flatMap(this.getEffectsEffect, (e) => e.getKeyByEpoch(scope, id, epoch)),
    listKeys: (scope, id) =>
      Effect.flatMap(this.getEffectsEffect, (e) => e.listKeys(scope, id)),
    saveKey: (rec) => Effect.flatMap(this.getEffectsEffect, (e) => e.saveKey(rec)),
    getTeamCmk: (teamId) => Effect.flatMap(this.getEffectsEffect, (e) => e.getTeamCmk(teamId)),
    saveTeamCmk: (rec) => Effect.flatMap(this.getEffectsEffect, (e) => e.saveTeamCmk(rec)),
    updateTeamCmkStatus: (teamId, status, verifiedMs) =>
      Effect.flatMap(this.getEffectsEffect, (e) =>
        e.updateTeamCmkStatus(teamId, status, verifiedMs)
      )
  }

  getActiveKey(
    tenantScope: VaultTenantScope,
    tenantId: string
  ): Promise<TenantEncryptionKeyRecord | null> {
    return this.runtime.runPromise(this.effects.getActiveKey(tenantScope, tenantId))
  }

  getKeyByEpoch(
    tenantScope: VaultTenantScope,
    tenantId: string,
    keyEpoch: number
  ): Promise<TenantEncryptionKeyRecord | null> {
    return this.runtime.runPromise(this.effects.getKeyByEpoch(tenantScope, tenantId, keyEpoch))
  }

  listKeys(
    tenantScope: VaultTenantScope,
    tenantId: string
  ): Promise<ReadonlyArray<TenantEncryptionKeyRecord>> {
    return this.runtime.runPromise(this.effects.listKeys(tenantScope, tenantId))
  }

  saveKey(record: TenantEncryptionKeyRecord): Promise<TenantEncryptionKeyRecord> {
    return this.runtime.runPromise(this.effects.saveKey(record))
  }

  getTeamCmk(teamId: string): Promise<CmkConfigurationRecord | null> {
    return this.runtime.runPromise(this.effects.getTeamCmk(teamId))
  }

  saveTeamCmk(record: CmkConfigurationRecord): Promise<CmkConfigurationRecord> {
    return this.runtime.runPromise(this.effects.saveTeamCmk(record))
  }

  updateTeamCmkStatus(
    teamId: string,
    status: CmkConfigStatus,
    verifiedMs?: number
  ): Promise<void> {
    return this.runtime.runPromise(this.effects.updateTeamCmkStatus(teamId, status, verifiedMs))
  }

  async dispose(): Promise<void> {
    if (this.lazyHandle) {
      await this.runtime.runPromise(this.lazyHandle.close()).catch(() => undefined)
    }
    await this.runtime.dispose()
  }
}

/**
 * Legacy structural alias kept solely so standalone CLI scripts (`scripts/backfill-session-events-kms.ts`)
 * compile cleanly while `EC-M5` completes script retirement.
 */
export class ConvexTenantDekStore extends EffuseTenantDekStore {
  constructor(dbOrLegacy?: unknown) {
    const candidateDb =
      typeof dbOrLegacy === "object" &&
      dbOrLegacy !== null &&
      "dialect" in dbOrLegacy &&
      "transaction" in dbOrLegacy
        ? (dbOrLegacy as DbApi)
        : undefined
    super(candidateDb)
  }
}

export const EffuseDekStoreLive: Layer.Layer<TenantDekStoreService, never, Db> = Layer.effect(
  TenantDekStoreService,
  Effect.gen(function* () {
    const db = yield* Db
    const effects = makeEffuseTenantDekStoreEffects(db)
    const raw = yield* Effect.acquireRelease(
      Effect.sync(() => new EffuseTenantDekStore(db)),
      (store) => Effect.promise(() => store.dispose()).pipe(Effect.ignore)
    )
    return TenantDekStoreService.of({
      raw,
      ...effects
    })
  })
)

export const ConvexDekStoreLive = EffuseDekStoreLive

export interface EncryptionStatusSnapshot {
  readonly kmsProvider: KmsProviderKind
  readonly cloudKmsConfigured: boolean
  readonly activeKeyEpoch: number | null
  readonly teamCmkActive: boolean
  readonly teamCmkKeyId?: string | undefined
  readonly teamCmkStatus?: CmkConfigStatus | undefined
}

export interface WorkspaceFileEncryptionResult {
  readonly encrypted: boolean
  readonly cmkKeyId?: string | undefined
  readonly keyEpoch?: number | undefined
  readonly extractedText?: string | undefined
  readonly bytesEnvelope?: string | undefined
}

export interface WorkspaceFileDecryptionResult {
  readonly bytes?: Buffer | undefined
  readonly extractedText?: string | undefined
}

export interface RecordStringEncryptionResult {
  readonly encrypted: boolean
  readonly value: string
  readonly keyEpoch?: number | undefined
  readonly cmkKeyId?: string | undefined
}

export interface RecordBytesEncryptionResult {
  readonly encrypted: boolean
  readonly bytes: Uint8Array
  readonly envelope?: string | undefined
  readonly keyEpoch?: number | undefined
  readonly cmkKeyId?: string | undefined
}

export interface EncryptionKeyServiceApi {
  readonly manager: TenantDekManager
  readonly kmsProviderKind: KmsProviderKind
  readonly cloudKmsConfigured: boolean
  readonly getStatus: (params: {
    readonly accountId: string
    readonly teamId?: string | undefined
  }) => Effect.Effect<EncryptionStatusSnapshot, VaultCryptoError>
  readonly getTeamCmk: (
    teamId: string
  ) => Effect.Effect<CmkConfigurationRecord | null, VaultCryptoError>
  readonly registerTeamCmk: (params: {
    readonly teamId: string
    readonly kmsKeyResource: string
    readonly kmsProvider?: "gcp_kms" | "aws_kms" | undefined
    readonly serviceAccountEmail?: string | undefined
  }) => Effect.Effect<
    {
      readonly ok: true
      readonly cmkKeyId: string
      readonly status: CmkConfigStatus
      readonly keyEpoch: number
      readonly kmsKeyVersion: string
    },
    VaultCryptoError
  >
  readonly evictTeamDeks: (teamId: string) => Effect.Effect<{ readonly evictedCount: number }>
  readonly encryptWorkspaceFile: (params: {
    readonly fileId: string
    readonly ownerScope: "account" | "team" | "project"
    readonly ownerId: string
    readonly teamId?: string | undefined
    readonly bytes: Buffer
    readonly extractedText?: string | undefined
  }) => Effect.Effect<WorkspaceFileEncryptionResult, VaultCryptoError>
  readonly decryptWorkspaceFile: (params: {
    readonly fileId: string
    readonly ownerScope: "account" | "team" | "project"
    readonly ownerId: string
    readonly teamId?: string | undefined
    readonly cmkKeyId?: string | undefined
    readonly extractedText?: string | undefined
    readonly bytesEnvelope?: string | undefined
  }) => Effect.Effect<WorkspaceFileDecryptionResult, VaultCryptoError>
  readonly encryptRecordString: (params: {
    readonly tableName: string
    readonly tenantScope: VaultTenantScope
    readonly tenantId: string
    readonly recordId: string
    readonly plaintext: string
    readonly subPurpose?: string | undefined
    readonly teamId?: string | undefined
    readonly forceEncrypt?: boolean | undefined
  }) => Effect.Effect<RecordStringEncryptionResult, VaultCryptoError>
  readonly decryptRecordString: (params: {
    readonly tableName: string
    readonly tenantScope: VaultTenantScope
    readonly tenantId: string
    readonly recordId: string
    readonly stored: string
    readonly subPurpose?: string | undefined
    readonly teamId?: string | undefined
  }) => Effect.Effect<string, VaultCryptoError>
  readonly encryptRecordBytes: (params: {
    readonly tableName: string
    readonly tenantScope: VaultTenantScope
    readonly tenantId: string
    readonly recordId: string
    readonly plaintext: Uint8Array
    readonly subPurpose?: string | undefined
    readonly teamId?: string | undefined
    readonly forceEncrypt?: boolean | undefined
  }) => Effect.Effect<RecordBytesEncryptionResult, VaultCryptoError>
  readonly decryptRecordBytes: (params: {
    readonly tableName: string
    readonly tenantScope: VaultTenantScope
    readonly tenantId: string
    readonly recordId: string
    readonly stored: Uint8Array
    readonly subPurpose?: string | undefined
    readonly teamId?: string | undefined
  }) => Effect.Effect<Uint8Array, VaultCryptoError>
}

const resolveWorkspaceFileTenant = (params: {
  readonly ownerScope: "account" | "team" | "project"
  readonly ownerId: string
  readonly teamId?: string | undefined
}): { readonly tenantScope: VaultTenantScope; readonly tenantId: string } => {
  if (params.teamId && params.teamId.trim().length > 0) {
    return { tenantScope: "team", tenantId: params.teamId.trim() }
  }
  if (params.ownerScope === "team") {
    return { tenantScope: "team", tenantId: params.ownerId }
  }
  if (params.ownerScope === "project") {
    return { tenantScope: "workspace", tenantId: params.ownerId }
  }
  return { tenantScope: "account", tenantId: params.ownerId }
}

const resolveRecordTenant = (params: {
  readonly tenantScope: VaultTenantScope
  readonly tenantId: string
  readonly teamId?: string | undefined
}): { readonly tenantScope: VaultTenantScope; readonly tenantId: string } => {
  if (params.teamId && params.teamId.trim().length > 0) {
    return { tenantScope: "team", tenantId: params.teamId.trim() }
  }
  return { tenantScope: params.tenantScope, tenantId: params.tenantId }
}

const OA_V2_ASCII_PREFIX = [0x6f, 0x61, 0x5f, 0x76, 0x32, 0x3a] as const

export const hasVaultV2BytesPrefix = (bytes: Uint8Array): boolean => {
  if (bytes.byteLength < OA_V2_ASCII_PREFIX.length) return false
  for (let i = 0; i < OA_V2_ASCII_PREFIX.length; i += 1) {
    if (bytes[i] !== OA_V2_ASCII_PREFIX[i]) return false
  }
  return true
}

const buildEncryptionKeyServiceFromManager = (
  manager: TenantDekManager,
  cloudKmsConfigured: boolean
): EncryptionKeyServiceApi => {
  const kmsProviderKind = manager.kmsProvider.providerKind

  return {
    manager,
    kmsProviderKind,
    cloudKmsConfigured,

    getStatus: Effect.fn("encryptionKeyService.getStatus")(function* ({ accountId, teamId }) {
      return yield* Effect.tryPromise({
        try: async () => {
          const teamCmk = teamId ? await manager.store.getTeamCmk(teamId) : null
          const activeKey = teamId
            ? await manager.store.getActiveKey("team", teamId)
            : await manager.store.getActiveKey("account", accountId)
          return {
            kmsProvider: kmsProviderKind,
            cloudKmsConfigured,
            activeKeyEpoch: activeKey?.keyEpoch ?? null,
            teamCmkActive: Boolean(teamCmk && teamCmk.status === "active"),
            ...(teamCmk ? { teamCmkKeyId: teamCmk.cmkKeyId, teamCmkStatus: teamCmk.status } : {})
          }
        },
        catch: toVaultCryptoError
      })
    }),

    getTeamCmk: Effect.fn("encryptionKeyService.getTeamCmk")(function* (teamId: string) {
      return yield* Effect.tryPromise({
        try: () => manager.store.getTeamCmk(teamId),
        catch: toVaultCryptoError
      })
    }),

    registerTeamCmk: Effect.fn("encryptionKeyService.registerTeamCmk")(function* (params) {
      return yield* Effect.tryPromise({
        try: async () => {
          const res = await manager.registerTeamCmk(params)
          return {
            ok: true as const,
            cmkKeyId: res.cmkConfig.cmkKeyId,
            status: res.cmkConfig.status,
            keyEpoch: res.keyRecord.keyEpoch,
            kmsKeyVersion: res.kmsKeyVersion
          }
        },
        catch: toVaultCryptoError
      })
    }),

    evictTeamDeks: (teamId) =>
      Effect.sync(() => ({
        evictedCount: manager.evictTenant("team", teamId)
      })),

    encryptWorkspaceFile: Effect.fn("encryptionKeyService.encryptWorkspaceFile")(function* (
      params
    ) {
      return yield* Effect.tryPromise({
        try: async (): Promise<WorkspaceFileEncryptionResult> => {
          const tenant = resolveWorkspaceFileTenant(params)
          const teamCmk =
            tenant.tenantScope === "team" ? await manager.getCachedTeamCmk(tenant.tenantId) : null
          const hasTeamCmk = Boolean(teamCmk && teamCmk.status !== "revoked")
          if (!hasTeamCmk && !cloudKmsConfigured) {
            return {
              encrypted: false,
              ...(params.extractedText !== undefined ? { extractedText: params.extractedText } : {})
            }
          }
          const bytesRes = await manager.encryptBytes({
            tableName: "workspaceFiles",
            tenantScope: tenant.tenantScope,
            tenantId: tenant.tenantId,
            recordId: params.fileId,
            plaintext: params.bytes,
            subPurpose: "file_bytes"
          })
          const textRes =
            params.extractedText !== undefined
              ? await manager.encryptString({
                  tableName: "workspaceFiles",
                  tenantScope: tenant.tenantScope,
                  tenantId: tenant.tenantId,
                  recordId: params.fileId,
                  plaintext: params.extractedText,
                  subPurpose: "extracted_text"
                })
              : null
          return {
            encrypted: true,
            ...(teamCmk?.cmkKeyId
              ? { cmkKeyId: teamCmk.cmkKeyId }
              : bytesRes.cmkConfigId
                ? { cmkKeyId: bytesRes.cmkConfigId }
                : {}),
            keyEpoch: bytesRes.keyEpoch,
            ...(textRes ? { extractedText: textRes.envelope } : {}),
            bytesEnvelope: bytesRes.envelope
          }
        },
        catch: toVaultCryptoError
      })
    }),

    decryptWorkspaceFile: Effect.fn("encryptionKeyService.decryptWorkspaceFile")(function* (
      params
    ) {
      return yield* Effect.tryPromise({
        try: async (): Promise<WorkspaceFileDecryptionResult> => {
          const tenant = resolveWorkspaceFileTenant(params)
          let bytes: Buffer | undefined
          let extractedText = params.extractedText
          if (params.bytesEnvelope && isVaultCryptoV2Envelope(params.bytesEnvelope)) {
            bytes = await manager.decryptBytes({
              tableName: "workspaceFiles",
              tenantScope: tenant.tenantScope,
              tenantId: tenant.tenantId,
              recordId: params.fileId,
              envelope: params.bytesEnvelope,
              subPurpose: "file_bytes"
            })
          }
          if (params.extractedText && isVaultCryptoV2Envelope(params.extractedText)) {
            extractedText = await manager.decryptString({
              tableName: "workspaceFiles",
              tenantScope: tenant.tenantScope,
              tenantId: tenant.tenantId,
              recordId: params.fileId,
              envelope: params.extractedText,
              subPurpose: "extracted_text"
            })
            if (!bytes) {
              bytes = Buffer.from(extractedText, "utf8")
            }
          }
          return {
            ...(bytes !== undefined ? { bytes } : {}),
            ...(extractedText !== undefined ? { extractedText } : {})
          }
        },
        catch: toVaultCryptoError
      })
    }),

    encryptRecordString: Effect.fn("encryptionKeyService.encryptRecordString")(function* (params) {
      return yield* Effect.tryPromise({
        try: async (): Promise<RecordStringEncryptionResult> => {
          const tenant = resolveRecordTenant(params)
          const teamCmk =
            tenant.tenantScope === "team" ? await manager.getCachedTeamCmk(tenant.tenantId) : null
          const hasTeamCmk = Boolean(teamCmk && teamCmk.status !== "revoked")
          if (!hasTeamCmk && !cloudKmsConfigured && !params.forceEncrypt) {
            return { encrypted: false, value: params.plaintext }
          }
          const enc = await manager.encryptString({
            tableName: params.tableName,
            tenantScope: tenant.tenantScope,
            tenantId: tenant.tenantId,
            recordId: params.recordId,
            plaintext: params.plaintext,
            subPurpose: params.subPurpose
          })
          return {
            encrypted: true,
            value: enc.envelope,
            keyEpoch: enc.keyEpoch,
            ...(teamCmk?.cmkKeyId
              ? { cmkKeyId: teamCmk.cmkKeyId }
              : enc.cmkConfigId
                ? { cmkKeyId: enc.cmkConfigId }
                : {})
          }
        },
        catch: toVaultCryptoError
      })
    }),

    decryptRecordString: Effect.fn("encryptionKeyService.decryptRecordString")(function* (params) {
      return yield* Effect.tryPromise({
        try: async (): Promise<string> => {
          if (!isVaultCryptoV2Envelope(params.stored)) {
            return params.stored
          }
          const tenant = resolveRecordTenant(params)
          return await manager.decryptString({
            tableName: params.tableName,
            tenantScope: tenant.tenantScope,
            tenantId: tenant.tenantId,
            recordId: params.recordId,
            envelope: params.stored,
            subPurpose: params.subPurpose
          })
        },
        catch: toVaultCryptoError
      })
    }),

    encryptRecordBytes: Effect.fn("encryptionKeyService.encryptRecordBytes")(function* (params) {
      return yield* Effect.tryPromise({
        try: async (): Promise<RecordBytesEncryptionResult> => {
          const tenant = resolveRecordTenant(params)
          const teamCmk =
            tenant.tenantScope === "team" ? await manager.getCachedTeamCmk(tenant.tenantId) : null
          const hasTeamCmk = Boolean(teamCmk && teamCmk.status !== "revoked")
          if (!hasTeamCmk && !cloudKmsConfigured && !params.forceEncrypt) {
            return { encrypted: false, bytes: params.plaintext }
          }
          const enc = await manager.encryptBytes({
            tableName: params.tableName,
            tenantScope: tenant.tenantScope,
            tenantId: tenant.tenantId,
            recordId: params.recordId,
            plaintext: params.plaintext,
            subPurpose: params.subPurpose
          })
          return {
            encrypted: true,
            envelope: enc.envelope,
            bytes: Buffer.from(enc.envelope, "utf8"),
            keyEpoch: enc.keyEpoch,
            ...(teamCmk?.cmkKeyId
              ? { cmkKeyId: teamCmk.cmkKeyId }
              : enc.cmkConfigId
                ? { cmkKeyId: enc.cmkConfigId }
                : {})
          }
        },
        catch: toVaultCryptoError
      })
    }),

    decryptRecordBytes: Effect.fn("encryptionKeyService.decryptRecordBytes")(function* (params) {
      return yield* Effect.tryPromise({
        try: async (): Promise<Uint8Array> => {
          if (!hasVaultV2BytesPrefix(params.stored)) {
            return params.stored
          }
          const asUtf8 = Buffer.from(params.stored).toString("utf8")
          if (!isVaultCryptoV2Envelope(asUtf8)) {
            return params.stored
          }
          const tenant = resolveRecordTenant(params)
          const buf = await manager.decryptBytes({
            tableName: params.tableName,
            tenantScope: tenant.tenantScope,
            tenantId: tenant.tenantId,
            recordId: params.recordId,
            envelope: asUtf8,
            subPurpose: params.subPurpose
          })
          return new Uint8Array(buf)
        },
        catch: toVaultCryptoError
      })
    })
  }
}

export interface MakeEncryptionKeyServiceOptions {
  readonly db?: DbApi | undefined
  readonly kmsProvider?: KmsProvider | undefined
  readonly defaultKeyResource?: string | undefined
  readonly store?: TenantDekStore | undefined
  readonly ttlMs?: number | undefined
  readonly maxEntries?: number | undefined
  readonly nowMs?: (() => number) | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export const makeEncryptionKeyService = (
  opts?: MakeEncryptionKeyServiceOptions
): EncryptionKeyServiceApi => {
  let kmsConfigured = true
  let resolved: { readonly kmsProvider: KmsProvider; readonly defaultKeyResource: string }
  if (opts?.kmsProvider && opts?.defaultKeyResource) {
    resolved = { kmsProvider: opts.kmsProvider, defaultKeyResource: opts.defaultKeyResource }
  } else {
    try {
      resolved = createKmsProviderFromEnv(opts?.env)
    } catch (err) {
      if (err instanceof VaultCryptoError && err.reason === "kms_unconfigured") {
        kmsConfigured = false
        resolved = {
          kmsProvider: makeUnconfiguredProductionKmsProvider(err.message),
          defaultKeyResource: "unconfigured://OA_KMS_KEY_RESOURCE"
        }
      } else {
        throw err
      }
    }
  }

  const store = opts?.store ?? new EffuseTenantDekStore(opts?.db)
  const manager = new TenantDekManager({
    kmsProvider: opts?.kmsProvider ?? resolved.kmsProvider,
    defaultKeyResource: opts?.defaultKeyResource ?? resolved.defaultKeyResource,
    store,
    ttlMs: opts?.ttlMs,
    maxEntries: opts?.maxEntries,
    nowMs: opts?.nowMs
  })

  const cloudKmsConfigured = kmsConfigured && manager.kmsProvider.providerKind !== "local_dev"
  return buildEncryptionKeyServiceFromManager(manager, cloudKmsConfigured)
}

export class EncryptionKeyService extends Context.Service<
  EncryptionKeyService,
  EncryptionKeyServiceApi
>()("openagents/EncryptionKeyService") {
  static readonly makeEffuseDb = (opts: MakeEncryptionKeyServiceOptions & { readonly db: DbApi }) =>
    makeEncryptionKeyService(opts)

  static readonly makeMemory = (opts?: MakeEncryptionKeyServiceOptions) =>
    makeEncryptionKeyService(opts)

  static readonly layerFromServices: Layer.Layer<
    EncryptionKeyService,
    never,
    KmsProviderService | TenantDekManagerService
  > = Layer.effect(
    EncryptionKeyService,
    Effect.gen(function* () {
      const kms = yield* KmsProviderService
      const manager = yield* TenantDekManagerService
      return EncryptionKeyService.of(
        buildEncryptionKeyServiceFromManager(manager, kms.cloudKmsConfigured)
      )
    })
  )

  static readonly layerEffuseDb = (
    opts: MakeEncryptionKeyServiceOptions & { readonly db: DbApi }
  ): Layer.Layer<EncryptionKeyService> =>
    Layer.effect(
      EncryptionKeyService,
      Effect.acquireRelease(
        Effect.sync(() => EncryptionKeyService.of(makeEncryptionKeyService(opts))),
        (svc) =>
          Effect.promise(async () => {
            svc.manager.evictAll()
            if (svc.manager.store instanceof EffuseTenantDekStore) {
              await svc.manager.store.dispose()
            }
          }).pipe(Effect.ignore)
      )
    )

  static readonly layerMemory = (
    opts?: MakeEncryptionKeyServiceOptions
  ): Layer.Layer<EncryptionKeyService> =>
    Layer.effect(
      EncryptionKeyService,
      Effect.acquireRelease(
        Effect.sync(() => EncryptionKeyService.of(makeEncryptionKeyService(opts))),
        (svc) =>
          Effect.promise(async () => {
            svc.manager.evictAll()
            if (svc.manager.store instanceof EffuseTenantDekStore) {
              await svc.manager.store.dispose()
            }
          }).pipe(Effect.ignore)
      )
    )

  static readonly layerFromEnv: Layer.Layer<EncryptionKeyService> = Layer.effect(
    EncryptionKeyService,
    Effect.gen(function* () {
      const deps = yield* acquireAmbientOrEnvEffuseDeps().pipe(Effect.orDie)
      const store = yield* Effect.acquireRelease(
        Effect.sync(() => new EffuseTenantDekStore(deps.db)),
        (s) => Effect.promise(() => s.dispose()).pipe(Effect.ignore)
      )
      const svc = yield* Effect.acquireRelease(
        Effect.sync(() => makeEncryptionKeyService({ store })),
        (s) => Effect.sync(() => { s.manager.evictAll() })
      )
      return EncryptionKeyService.of(svc)
    })
  )
}
