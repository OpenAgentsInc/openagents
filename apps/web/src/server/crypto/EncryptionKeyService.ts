import { Context, Effect, Layer, ManagedRuntime } from "effect"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  resolveConvexAdminEnv
} from "../ConvexAdminClient.ts"
import {
  type CmkConfigStatus,
  type CmkConfigurationRecord,
  createKmsProviderFromEnv,
  InMemoryTenantDekStore,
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

export {
  KmsProviderService,
  readKmsEnvConfig,
  TenantDekManagerService,
  TenantDekStoreService
}

/**
 * Effect v4 service wrapping `TenantDekManager`, `KmsProviderService`, and Convex/In-Memory
 * `tenantEncryptionKeys` + `cmkConfigurations` persistence (#14504).
 */

const mapKeyRow = (row: Record<string, unknown>): TenantEncryptionKeyRecord => ({
  tenantScope: (row["tenantScope"] as VaultTenantScope) ?? "account",
  tenantId: String(row["tenantId"] ?? ""),
  keyEpoch: Number(row["keyEpoch"] ?? 1),
  kmsProvider: (row["kmsProvider"] as KmsProviderKind) ?? "local_dev",
  kmsKeyResource: String(row["kmsKeyResource"] ?? ""),
  kmsKeyVersion: String(row["kmsKeyVersion"] ?? ""),
  ...(typeof row["hkdfSaltKeyVersion"] === "string"
    ? { hkdfSaltKeyVersion: row["hkdfSaltKeyVersion"] }
    : {}),
  wrappedDekB64: String(row["wrappedDekB64"] ?? ""),
  ...(typeof row["cmkConfigId"] === "string" ? { cmkConfigId: row["cmkConfigId"] } : {}),
  status: (row["status"] as TenantEncryptionKeyRecord["status"]) ?? "active",
  writeCountEstimate: Number(row["writeCountEstimate"] ?? 0),
  createdMs: Number(row["createdMs"] ?? 0),
  ...(typeof row["rotatedAtMs"] === "number" ? { rotatedAtMs: row["rotatedAtMs"] } : {}),
  ...(typeof row["revokedAtMs"] === "number" ? { revokedAtMs: row["revokedAtMs"] } : {})
})

const mapCmkRow = (row: Record<string, unknown>): CmkConfigurationRecord => ({
  teamId: String(row["teamId"] ?? ""),
  cmkKeyId: String(row["cmkKeyId"] ?? ""),
  kmsProvider: (row["kmsProvider"] as "gcp_kms" | "aws_kms") ?? "gcp_kms",
  kmsKeyResource: String(row["kmsKeyResource"] ?? ""),
  serviceAccountEmail: String(row["serviceAccountEmail"] ?? ""),
  status: (row["status"] as CmkConfigStatus) ?? "pending_verify",
  lastVerifiedMs: Number(row["lastVerifiedMs"] ?? 0),
  createdMs: Number(row["createdMs"] ?? 0)
})

const makeConvexTenantDekStoreEffects = (convex: ConvexAdminClientApi) => ({
  getActiveKey: Effect.fn("convexDekStore.getActiveKey")(function*(
    tenantScope: VaultTenantScope,
    tenantId: string
  ) {
    const row = yield* convex
      .query<Record<string, unknown> | null>("encryptionKeys:getActiveTenantKeyInternal", {
        tenantScope,
        tenantId
      })
      .pipe(Effect.mapError(toVaultCryptoError))
    return row ? mapKeyRow(row) : null
  }),

  getKeyByEpoch: Effect.fn("convexDekStore.getKeyByEpoch")(function*(
    tenantScope: VaultTenantScope,
    tenantId: string,
    keyEpoch: number
  ) {
    const row = yield* convex
      .query<Record<string, unknown> | null>("encryptionKeys:getTenantKeyByEpochInternal", {
        tenantScope,
        tenantId,
        keyEpoch
      })
      .pipe(Effect.mapError(toVaultCryptoError))
    return row ? mapKeyRow(row) : null
  }),

  listKeys: Effect.fn("convexDekStore.listKeys")(function*(
    tenantScope: VaultTenantScope,
    tenantId: string
  ) {
    const rows = yield* convex
      .query<ReadonlyArray<Record<string, unknown>>>("encryptionKeys:listTenantKeysInternal", {
        tenantScope,
        tenantId
      })
      .pipe(Effect.mapError(toVaultCryptoError))
    return rows.map(mapKeyRow)
  }),

  saveKey: Effect.fn("convexDekStore.saveKey")(function*(record: TenantEncryptionKeyRecord) {
    const saved = yield* convex
      .mutation<Record<string, unknown>>("encryptionKeys:upsertTenantKeyInternal", {
        tenantScope: record.tenantScope,
        tenantId: record.tenantId,
        keyEpoch: record.keyEpoch,
        kmsProvider: record.kmsProvider,
        kmsKeyResource: record.kmsKeyResource,
        kmsKeyVersion: record.kmsKeyVersion,
        ...(record.hkdfSaltKeyVersion !== undefined
          ? { hkdfSaltKeyVersion: record.hkdfSaltKeyVersion }
          : {}),
        wrappedDekB64: record.wrappedDekB64,
        ...(record.cmkConfigId !== undefined ? { cmkConfigId: record.cmkConfigId } : {}),
        status: record.status,
        writeCountEstimate: record.writeCountEstimate,
        createdMs: record.createdMs,
        ...(record.rotatedAtMs !== undefined ? { rotatedAtMs: record.rotatedAtMs } : {}),
        ...(record.revokedAtMs !== undefined ? { revokedAtMs: record.revokedAtMs } : {})
      })
      .pipe(Effect.mapError(toVaultCryptoError))
    return mapKeyRow(saved)
  }),

  getTeamCmk: Effect.fn("convexDekStore.getTeamCmk")(function*(teamId: string) {
    const row = yield* convex
      .query<Record<string, unknown> | null>("encryptionKeys:getTeamCmkConfigInternal", { teamId })
      .pipe(Effect.mapError(toVaultCryptoError))
    return row ? mapCmkRow(row) : null
  }),

  saveTeamCmk: Effect.fn("convexDekStore.saveTeamCmk")(function*(record: CmkConfigurationRecord) {
    const saved = yield* convex
      .mutation<Record<string, unknown>>("encryptionKeys:upsertCmkConfigInternal", {
        teamId: record.teamId,
        cmkKeyId: record.cmkKeyId,
        kmsProvider: record.kmsProvider,
        kmsKeyResource: record.kmsKeyResource,
        serviceAccountEmail: record.serviceAccountEmail,
        status: record.status,
        lastVerifiedMs: record.lastVerifiedMs,
        createdMs: record.createdMs
      })
      .pipe(Effect.mapError(toVaultCryptoError))
    return mapCmkRow(saved)
  }),

  updateTeamCmkStatus: Effect.fn("convexDekStore.updateTeamCmkStatus")(function*(
    teamId: string,
    status: CmkConfigStatus,
    verifiedMs?: number
  ) {
    yield* convex
      .mutation("encryptionKeys:updateCmkConfigStatusInternal", {
        teamId,
        status,
        ...(verifiedMs !== undefined ? { lastVerifiedMs: verifiedMs } : {})
      })
      .pipe(Effect.mapError(toVaultCryptoError))
  })
})

export class ConvexTenantDekStore implements TenantDekStore {
  private readonly runtime = ManagedRuntime.make(Layer.empty)
  private readonly effects: ReturnType<typeof makeConvexTenantDekStoreEffects>

  constructor(convex: ConvexAdminClientApi) {
    this.effects = makeConvexTenantDekStoreEffects(convex)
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

  dispose(): Promise<void> {
    return this.runtime.dispose()
  }
}

export const ConvexDekStoreLive: Layer.Layer<
  TenantDekStoreService,
  never,
  ConvexAdminClient
> = Layer.effect(
  TenantDekStoreService,
  Effect.gen(function*() {
    const convex = yield* ConvexAdminClient
    const effects = makeConvexTenantDekStoreEffects(convex)
    const raw = yield* Effect.acquireRelease(
      Effect.sync(() => new ConvexTenantDekStore(convex)),
      (store) => Effect.promise(() => store.dispose()).pipe(Effect.ignore)
    )
    const api: TenantDekStoreServiceApi = {
      raw,
      ...effects
    }
    return TenantDekStoreService.of(api)
  })
)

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

const OA_V2_ASCII_PREFIX = [0x6f, 0x61, 0x5f, 0x76, 0x32, 0x3a] as const // "oa_v2:"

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

    getStatus: Effect.fn("encryptionKeyService.getStatus")(function*({
      accountId,
      teamId
    }: {
      readonly accountId: string
      readonly teamId?: string | undefined
    }) {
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

    getTeamCmk: Effect.fn("encryptionKeyService.getTeamCmk")(function*(teamId: string) {
      return yield* Effect.tryPromise({
        try: () => manager.store.getTeamCmk(teamId),
        catch: toVaultCryptoError
      })
    }),

    registerTeamCmk: Effect.fn("encryptionKeyService.registerTeamCmk")(function*(params: {
      readonly teamId: string
      readonly kmsKeyResource: string
      readonly kmsProvider?: "gcp_kms" | "aws_kms" | undefined
      readonly serviceAccountEmail?: string | undefined
    }) {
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

    encryptWorkspaceFile: Effect.fn("encryptionKeyService.encryptWorkspaceFile")(function*(params: {
      readonly fileId: string
      readonly ownerScope: "account" | "team" | "project"
      readonly ownerId: string
      readonly teamId?: string | undefined
      readonly bytes: Buffer
      readonly extractedText?: string | undefined
    }) {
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

    decryptWorkspaceFile: Effect.fn("encryptionKeyService.decryptWorkspaceFile")(function*(params: {
      readonly fileId: string
      readonly ownerScope: "account" | "team" | "project"
      readonly ownerId: string
      readonly teamId?: string | undefined
      readonly cmkKeyId?: string | undefined
      readonly extractedText?: string | undefined
      readonly bytesEnvelope?: string | undefined
    }) {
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

    encryptRecordString: Effect.fn("encryptionKeyService.encryptRecordString")(function*(params: {
      readonly tableName: string
      readonly tenantScope: VaultTenantScope
      readonly tenantId: string
      readonly recordId: string
      readonly plaintext: string
      readonly subPurpose?: string | undefined
      readonly teamId?: string | undefined
      readonly forceEncrypt?: boolean | undefined
    }) {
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

    decryptRecordString: Effect.fn("encryptionKeyService.decryptRecordString")(function*(params: {
      readonly tableName: string
      readonly tenantScope: VaultTenantScope
      readonly tenantId: string
      readonly recordId: string
      readonly stored: string
      readonly subPurpose?: string | undefined
      readonly teamId?: string | undefined
    }) {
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

    encryptRecordBytes: Effect.fn("encryptionKeyService.encryptRecordBytes")(function*(params: {
      readonly tableName: string
      readonly tenantScope: VaultTenantScope
      readonly tenantId: string
      readonly recordId: string
      readonly plaintext: Uint8Array
      readonly subPurpose?: string | undefined
      readonly teamId?: string | undefined
      readonly forceEncrypt?: boolean | undefined
    }) {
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

    decryptRecordBytes: Effect.fn("encryptionKeyService.decryptRecordBytes")(function*(params: {
      readonly tableName: string
      readonly tenantScope: VaultTenantScope
      readonly tenantId: string
      readonly recordId: string
      readonly stored: Uint8Array
      readonly subPurpose?: string | undefined
      readonly teamId?: string | undefined
    }) {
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

export const makeEncryptionKeyService = (opts?: {
  readonly kmsProvider?: KmsProvider | undefined
  readonly defaultKeyResource?: string | undefined
  readonly store?: TenantDekStore | undefined
  readonly ttlMs?: number | undefined
  readonly maxEntries?: number | undefined
  readonly nowMs?: (() => number) | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}): EncryptionKeyServiceApi => {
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

  const manager = new TenantDekManager({
    kmsProvider: opts?.kmsProvider ?? resolved.kmsProvider,
    defaultKeyResource: opts?.defaultKeyResource ?? resolved.defaultKeyResource,
    store: opts?.store ?? new InMemoryTenantDekStore(),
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
  static readonly layerFromServices: Layer.Layer<
    EncryptionKeyService,
    never,
    KmsProviderService | TenantDekManagerService
  > = Layer.effect(
    EncryptionKeyService,
    Effect.gen(function*() {
      const kms = yield* KmsProviderService
      const manager = yield* TenantDekManagerService
      return EncryptionKeyService.of(
        buildEncryptionKeyServiceFromManager(manager, kms.cloudKmsConfigured)
      )
    })
  )

  static readonly layerMemory = (opts?: {
    readonly kmsProvider?: KmsProvider | undefined
    readonly defaultKeyResource?: string | undefined
    readonly store?: TenantDekStore | undefined
    readonly ttlMs?: number | undefined
    readonly maxEntries?: number | undefined
    readonly nowMs?: (() => number) | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
  }): Layer.Layer<EncryptionKeyService> =>
    Layer.effect(
      EncryptionKeyService,
      Effect.acquireRelease(
        Effect.sync(() => EncryptionKeyService.of(makeEncryptionKeyService(opts))),
        (svc) => Effect.sync(() => { svc.manager.evictAll() })
      )
    )

  static readonly layerFromEnv: Layer.Layer<EncryptionKeyService> = Layer.unwrap(
    Effect.gen(function*() {
      const env = resolveConvexAdminEnv()
      if (!env) {
        return EncryptionKeyService.layerMemory()
      }
      const convexLayer = ConvexAdminClient.layer({
        convexUrl: env.convexUrl,
        deployKey: env.deployKey
      })
      const storeLayer = ConvexDekStoreLive.pipe(Layer.provide(convexLayer))
      const kmsLayer = KmsProviderService.FromEnvLive()
      const depsLayer = Layer.mergeAll(kmsLayer, storeLayer)
      const managerLayer = TenantDekManagerService.layer().pipe(Layer.provide(depsLayer))
      return EncryptionKeyService.layerFromServices.pipe(
        Layer.provide(Layer.mergeAll(kmsLayer, managerLayer))
      )
    })
  )
}
