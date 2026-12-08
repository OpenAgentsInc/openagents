import { Context, Effect, Layer } from "effect"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  resolveConvexAdminEnv
} from "../ConvexAdminClient.ts"
import {
  CmekUnavailableError,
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
  isVaultCryptoV2Envelope,
  VaultCryptoError,
  type VaultTenantScope
} from "./VaultCryptoV2.ts"

/**
 * Effect v4 service wrapping `TenantDekManager`, `KmsProvider`, and Convex/In-Memory
 * `tenantEncryptionKeys` + `cmkConfigurations` persistence.
 */

export class ConvexTenantDekStore implements TenantDekStore {
  private readonly convex: ConvexAdminClientApi

  constructor(convex: ConvexAdminClientApi) {
    this.convex = convex
  }

  private mapKeyRow(row: Record<string, unknown>): TenantEncryptionKeyRecord {
    return {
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
    }
  }

  private mapCmkRow(row: Record<string, unknown>): CmkConfigurationRecord {
    return {
      teamId: String(row["teamId"] ?? ""),
      cmkKeyId: String(row["cmkKeyId"] ?? ""),
      kmsProvider: (row["kmsProvider"] as "gcp_kms" | "aws_kms") ?? "gcp_kms",
      kmsKeyResource: String(row["kmsKeyResource"] ?? ""),
      serviceAccountEmail: String(row["serviceAccountEmail"] ?? ""),
      status: (row["status"] as CmkConfigStatus) ?? "pending_verify",
      lastVerifiedMs: Number(row["lastVerifiedMs"] ?? 0),
      createdMs: Number(row["createdMs"] ?? 0)
    }
  }

  async getActiveKey(
    tenantScope: VaultTenantScope,
    tenantId: string
  ): Promise<TenantEncryptionKeyRecord | null> {
    const row = await Effect.runPromise(
      this.convex.query<Record<string, unknown> | null>(
        "encryptionKeys:getActiveTenantKeyInternal",
        { tenantScope, tenantId }
      )
    )
    return row ? this.mapKeyRow(row) : null
  }

  async getKeyByEpoch(
    tenantScope: VaultTenantScope,
    tenantId: string,
    keyEpoch: number
  ): Promise<TenantEncryptionKeyRecord | null> {
    const row = await Effect.runPromise(
      this.convex.query<Record<string, unknown> | null>(
        "encryptionKeys:getTenantKeyByEpochInternal",
        { tenantScope, tenantId, keyEpoch }
      )
    )
    return row ? this.mapKeyRow(row) : null
  }

  async listKeys(
    tenantScope: VaultTenantScope,
    tenantId: string
  ): Promise<ReadonlyArray<TenantEncryptionKeyRecord>> {
    const rows = await Effect.runPromise(
      this.convex.query<ReadonlyArray<Record<string, unknown>>>(
        "encryptionKeys:listTenantKeysInternal",
        { tenantScope, tenantId }
      )
    )
    return rows.map((r) => this.mapKeyRow(r))
  }

  async saveKey(record: TenantEncryptionKeyRecord): Promise<TenantEncryptionKeyRecord> {
    const saved = await Effect.runPromise(
      this.convex.mutation<Record<string, unknown>>("encryptionKeys:upsertTenantKeyInternal", {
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
    )
    return this.mapKeyRow(saved)
  }

  async getTeamCmk(teamId: string): Promise<CmkConfigurationRecord | null> {
    const row = await Effect.runPromise(
      this.convex.query<Record<string, unknown> | null>(
        "encryptionKeys:getTeamCmkConfigInternal",
        { teamId }
      )
    )
    return row ? this.mapCmkRow(row) : null
  }

  async saveTeamCmk(record: CmkConfigurationRecord): Promise<CmkConfigurationRecord> {
    const saved = await Effect.runPromise(
      this.convex.mutation<Record<string, unknown>>("encryptionKeys:upsertCmkConfigInternal", {
        teamId: record.teamId,
        cmkKeyId: record.cmkKeyId,
        kmsProvider: record.kmsProvider,
        kmsKeyResource: record.kmsKeyResource,
        serviceAccountEmail: record.serviceAccountEmail,
        status: record.status,
        lastVerifiedMs: record.lastVerifiedMs,
        createdMs: record.createdMs
      })
    )
    return this.mapCmkRow(saved)
  }

  async updateTeamCmkStatus(
    teamId: string,
    status: CmkConfigStatus,
    verifiedMs?: number
  ): Promise<void> {
    await Effect.runPromise(
      this.convex.mutation("encryptionKeys:updateCmkConfigStatusInternal", {
        teamId,
        status,
        ...(verifiedMs !== undefined ? { lastVerifiedMs: verifiedMs } : {})
      })
    )
  }
}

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

const mapUnknownToCryptoError = (err: unknown): VaultCryptoError => {
  if (err instanceof CmekUnavailableError) return err
  if (err instanceof VaultCryptoError) return err
  return new VaultCryptoError(
    "kms_unconfigured",
    err instanceof Error ? err.message : "Encryption key operation failed.",
    503
  )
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

/**
 * Fail-closed KMS adapter used when the HTTP server boots in production before
 * `OA_KMS_KEY_RESOURCE` is provisioned. Keeps non-KMS routes booting cleanly
 * while strictly refusing every wrap/unwrap/verify operation with HTTP 503
 * (`kms_unconfigured`) and zero fallback to local dev keys.
 */
class UnconfiguredProductionKmsAdapter implements KmsProvider {
  readonly providerKind: KmsProviderKind = "gcp_kms"
  readonly #message: string

  constructor(message: string) {
    this.#message = message
  }

  async wrapDek(_keyResource: string, _dek32: Buffer): Promise<never> {
    throw new VaultCryptoError("kms_unconfigured", this.#message, 503)
  }

  async unwrapDek(_keyResource: string, _wrappedDekB64: string): Promise<never> {
    throw new VaultCryptoError("kms_unconfigured", this.#message, 503)
  }

  async verifyKeyAccess(_keyResource: string): Promise<never> {
    throw new VaultCryptoError("kms_unconfigured", this.#message, 503)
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
          kmsProvider: new UnconfiguredProductionKmsAdapter(err.message),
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

  const kmsProviderKind = manager.kmsProvider.providerKind
  const cloudKmsConfigured = kmsConfigured && kmsProviderKind !== "local_dev"

  return {
    manager,
    kmsProviderKind,
    cloudKmsConfigured,

    getStatus: ({ accountId, teamId }) =>
      Effect.tryPromise({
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
        catch: mapUnknownToCryptoError
      }),

    getTeamCmk: (teamId) =>
      Effect.tryPromise({
        try: () => manager.store.getTeamCmk(teamId),
        catch: mapUnknownToCryptoError
      }),

    registerTeamCmk: (params) =>
      Effect.tryPromise({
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
        catch: mapUnknownToCryptoError
      }),

    evictTeamDeks: (teamId) =>
      Effect.sync(() => ({
        evictedCount: manager.evictTenant("team", teamId)
      })),

    encryptWorkspaceFile: (params) =>
      Effect.tryPromise({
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
        catch: mapUnknownToCryptoError
      }),

    decryptWorkspaceFile: (params) =>
      Effect.tryPromise({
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
        catch: mapUnknownToCryptoError
      }),

    encryptRecordString: (params) =>
      Effect.tryPromise({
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
        catch: mapUnknownToCryptoError
      }),

    decryptRecordString: (params) =>
      Effect.tryPromise({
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
        catch: mapUnknownToCryptoError
      }),

    encryptRecordBytes: (params) =>
      Effect.tryPromise({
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
        catch: mapUnknownToCryptoError
      }),

    decryptRecordBytes: (params) =>
      Effect.tryPromise({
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
        catch: mapUnknownToCryptoError
      })
  }
}

export class EncryptionKeyService extends Context.Service<
  EncryptionKeyService,
  EncryptionKeyServiceApi
>()("openagents/EncryptionKeyService") {
  static readonly layerMemory = (opts?: {
    readonly kmsProvider?: KmsProvider | undefined
    readonly defaultKeyResource?: string | undefined
    readonly store?: TenantDekStore | undefined
    readonly ttlMs?: number | undefined
    readonly maxEntries?: number | undefined
    readonly nowMs?: (() => number) | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
  }): Layer.Layer<EncryptionKeyService> =>
    Layer.sync(EncryptionKeyService, () => EncryptionKeyService.of(makeEncryptionKeyService(opts)))

  static readonly layerFromEnv: Layer.Layer<EncryptionKeyService> = Layer.unwrap(
    Effect.gen(function*() {
      const env = resolveConvexAdminEnv()
      if (!env) {
        return EncryptionKeyService.layerMemory()
      }
      return Layer.effect(
        EncryptionKeyService,
        Effect.gen(function*() {
          const convexClient = yield* ConvexAdminClient
          return EncryptionKeyService.of(
            makeEncryptionKeyService({
              store: new ConvexTenantDekStore(convexClient)
            })
          )
        })
      ).pipe(
        Layer.provide(
          ConvexAdminClient.layer({
            convexUrl: env.convexUrl,
            deployKey: env.deployKey
          })
        )
      )
    })
  )
}
