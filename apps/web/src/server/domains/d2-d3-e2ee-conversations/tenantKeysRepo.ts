/**
 * Domain D2 SQL Repository — Tenant DEK Wrapping (`tenant_encryption_keys`) &
 * Enterprise Customer-Managed KMS Keys (`cmk_configurations`, `#15132`).
 */
import type { DbApi } from "@openagentsinc/server-core/server"
import { Effect } from "effect"
import type {
  CmkConfigStatus,
  CmkConfigurationRecord,
  KmsProviderKind,
  TenantEncryptionKeyRecord
} from "../../crypto/CloudKmsProvider.ts"
import { toVaultCryptoError } from "../../crypto/KmsEffectServices.ts"
import type { VaultCryptoError, VaultTenantScope } from "../../crypto/VaultCryptoV2.ts"
import { cmkConfigurationsTable, tenantEncryptionKeysTable } from "../../db/index.ts"
import { queryCatalogDocs, queryFirstCatalogDoc, upsertCatalogDoc } from "./runtimeEnv.ts"

interface TenantKeySqlDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly tenantScope: VaultTenantScope
  readonly tenantId: string
  readonly keyEpoch: number
  readonly kmsProvider: KmsProviderKind
  readonly kmsKeyResource: string
  readonly kmsKeyVersion: string
  readonly hkdfSaltKeyVersion?: string | undefined
  readonly wrappedDekB64: string
  readonly cmkConfigId?: string | undefined
  readonly status: TenantEncryptionKeyRecord["status"]
  readonly writeCountEstimate: number
  readonly createdMs: number
  readonly rotatedAtMs?: number | undefined
  readonly revokedAtMs?: number | undefined
}

interface CmkConfigSqlDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly teamId: string
  readonly cmkKeyId: string
  readonly kmsProvider: "gcp_kms" | "aws_kms"
  readonly kmsKeyResource: string
  readonly serviceAccountEmail: string
  readonly status: CmkConfigStatus
  readonly lastVerifiedMs: number
  readonly createdMs: number
}

const toKeyRecord = (doc: TenantKeySqlDoc): TenantEncryptionKeyRecord => ({
  tenantScope: doc.tenantScope,
  tenantId: doc.tenantId,
  keyEpoch: doc.keyEpoch,
  kmsProvider: doc.kmsProvider,
  kmsKeyResource: doc.kmsKeyResource,
  kmsKeyVersion: doc.kmsKeyVersion,
  ...(doc.hkdfSaltKeyVersion !== undefined ? { hkdfSaltKeyVersion: doc.hkdfSaltKeyVersion } : {}),
  wrappedDekB64: doc.wrappedDekB64,
  ...(doc.cmkConfigId !== undefined ? { cmkConfigId: doc.cmkConfigId } : {}),
  status: doc.status,
  writeCountEstimate: doc.writeCountEstimate,
  createdMs: doc.createdMs,
  ...(doc.rotatedAtMs !== undefined ? { rotatedAtMs: doc.rotatedAtMs } : {}),
  ...(doc.revokedAtMs !== undefined ? { revokedAtMs: doc.revokedAtMs } : {})
})

const toCmkRecord = (doc: CmkConfigSqlDoc): CmkConfigurationRecord => ({
  teamId: doc.teamId,
  cmkKeyId: doc.cmkKeyId,
  kmsProvider: doc.kmsProvider,
  kmsKeyResource: doc.kmsKeyResource,
  serviceAccountEmail: doc.serviceAccountEmail,
  status: doc.status,
  lastVerifiedMs: doc.lastVerifiedMs,
  createdMs: doc.createdMs
})

export interface EffuseTenantDekStoreEffects {
  readonly getActiveKey: (
    tenantScope: VaultTenantScope,
    tenantId: string
  ) => Effect.Effect<TenantEncryptionKeyRecord | null, VaultCryptoError>
  readonly getKeyByEpoch: (
    tenantScope: VaultTenantScope,
    tenantId: string,
    keyEpoch: number
  ) => Effect.Effect<TenantEncryptionKeyRecord | null, VaultCryptoError>
  readonly listKeys: (
    tenantScope: VaultTenantScope,
    tenantId: string
  ) => Effect.Effect<ReadonlyArray<TenantEncryptionKeyRecord>, VaultCryptoError>
  readonly listKeysNeedingRekey: (opts: {
    readonly targetKmsKeyVersion: string
    readonly limit?: number | undefined
  }) => Effect.Effect<ReadonlyArray<TenantEncryptionKeyRecord>, VaultCryptoError>
  readonly saveKey: (
    record: TenantEncryptionKeyRecord
  ) => Effect.Effect<TenantEncryptionKeyRecord, VaultCryptoError>
  readonly rekeyWrappedDek: (params: {
    readonly tenantScope: VaultTenantScope
    readonly tenantId: string
    readonly keyEpoch: number
    readonly kmsKeyResource: string
    readonly kmsKeyVersion: string
    readonly wrappedDekB64: string
  }) => Effect.Effect<TenantEncryptionKeyRecord | null, VaultCryptoError>
  readonly getTeamCmk: (
    teamId: string
  ) => Effect.Effect<CmkConfigurationRecord | null, VaultCryptoError>
  readonly getCmkById: (
    cmkKeyId: string
  ) => Effect.Effect<CmkConfigurationRecord | null, VaultCryptoError>
  readonly saveTeamCmk: (
    record: CmkConfigurationRecord
  ) => Effect.Effect<CmkConfigurationRecord, VaultCryptoError>
  readonly updateTeamCmkStatus: (
    teamId: string,
    status: CmkConfigStatus,
    verifiedMs?: number | undefined
  ) => Effect.Effect<void, VaultCryptoError>
}

export function makeEffuseTenantDekStoreEffects(db: DbApi): EffuseTenantDekStoreEffects {
  const q = db.quoteIdent

  return {
    getActiveKey: Effect.fn("effuseDekStore.getActiveKey")(function* (
      tenantScope: VaultTenantScope,
      tenantId: string
    ) {
      const doc = yield* queryFirstCatalogDoc<TenantKeySqlDoc>(
        db,
        tenantEncryptionKeysTable,
        `WHERE ${q("tenant_scope")} = ? AND ${q("tenant_id")} = ? AND ${q("status")} = ? ORDER BY ${q("key_epoch")} DESC`,
        [tenantScope, tenantId, "active"]
      ).pipe(Effect.mapError(toVaultCryptoError))
      return doc ? toKeyRecord(doc) : null
    }),

    getKeyByEpoch: Effect.fn("effuseDekStore.getKeyByEpoch")(function* (
      tenantScope: VaultTenantScope,
      tenantId: string,
      keyEpoch: number
    ) {
      const doc = yield* queryFirstCatalogDoc<TenantKeySqlDoc>(
        db,
        tenantEncryptionKeysTable,
        `WHERE ${q("tenant_scope")} = ? AND ${q("tenant_id")} = ? AND ${q("key_epoch")} = ?`,
        [tenantScope, tenantId, keyEpoch]
      ).pipe(Effect.mapError(toVaultCryptoError))
      return doc ? toKeyRecord(doc) : null
    }),

    listKeys: Effect.fn("effuseDekStore.listKeys")(function* (
      tenantScope: VaultTenantScope,
      tenantId: string
    ) {
      const docs = yield* queryCatalogDocs<TenantKeySqlDoc>(
        db,
        tenantEncryptionKeysTable,
        `WHERE ${q("tenant_scope")} = ? AND ${q("tenant_id")} = ? ORDER BY ${q("key_epoch")} ASC`,
        [tenantScope, tenantId]
      ).pipe(Effect.mapError(toVaultCryptoError))
      return docs.map(toKeyRecord)
    }),

    listKeysNeedingRekey: Effect.fn("effuseDekStore.listKeysNeedingRekey")(function* (opts) {
      const cap = Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 500)
      const docs = yield* queryCatalogDocs<TenantKeySqlDoc>(
        db,
        tenantEncryptionKeysTable,
        `WHERE ${q("kms_key_version")} <> ? AND ${q("status")} <> ? ORDER BY ${q("created_ms")} ASC LIMIT ?`,
        [opts.targetKmsKeyVersion, "revoked", cap]
      ).pipe(Effect.mapError(toVaultCryptoError))
      return docs.map(toKeyRecord)
    }),

    saveKey: Effect.fn("effuseDekStore.saveKey")(function* (record: TenantEncryptionKeyRecord) {
      return yield* db
        .transaction(
          Effect.gen(function* () {
            const now = record.createdMs || Date.now()
            if (record.status === "active") {
              const priorActive = yield* queryCatalogDocs<TenantKeySqlDoc>(
                db,
                tenantEncryptionKeysTable,
                `WHERE ${q("tenant_scope")} = ? AND ${q("tenant_id")} = ? AND ${q("status")} = ?`,
                [record.tenantScope, record.tenantId, "active"]
              )
              for (const prior of priorActive) {
                if (prior.keyEpoch !== record.keyEpoch) {
                  yield* upsertCatalogDoc<TenantKeySqlDoc>(
                    db,
                    tenantEncryptionKeysTable,
                    {
                      ...prior,
                      status: "decrypt_only",
                      rotatedAtMs: prior.rotatedAtMs ?? now
                    },
                    now
                  )
                }
              }
            }

            const existing = yield* queryFirstCatalogDoc<TenantKeySqlDoc>(
              db,
              tenantEncryptionKeysTable,
              `WHERE ${q("tenant_scope")} = ? AND ${q("tenant_id")} = ? AND ${q("key_epoch")} = ?`,
              [record.tenantScope, record.tenantId, record.keyEpoch]
            )

            const saved = yield* upsertCatalogDoc<TenantKeySqlDoc>(
              db,
              tenantEncryptionKeysTable,
              {
                ...(existing ? { _id: existing._id, _creationTime: existing._creationTime } : {}),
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
              },
              now
            )
            return toKeyRecord(saved)
          })
        )
        .pipe(Effect.mapError(toVaultCryptoError))
    }),

    rekeyWrappedDek: Effect.fn("effuseDekStore.rekeyWrappedDek")(function* (params) {
      return yield* db
        .transaction(
          Effect.gen(function* () {
            const existing = yield* queryFirstCatalogDoc<TenantKeySqlDoc>(
              db,
              tenantEncryptionKeysTable,
              `WHERE ${q("tenant_scope")} = ? AND ${q("tenant_id")} = ? AND ${q("key_epoch")} = ?`,
              [params.tenantScope, params.tenantId, params.keyEpoch]
            )
            if (!existing) return null
            const saved = yield* upsertCatalogDoc<TenantKeySqlDoc>(
              db,
              tenantEncryptionKeysTable,
              {
                ...existing,
                kmsKeyResource: params.kmsKeyResource,
                kmsKeyVersion: params.kmsKeyVersion,
                wrappedDekB64: params.wrappedDekB64
              },
              Date.now()
            )
            return toKeyRecord(saved)
          })
        )
        .pipe(Effect.mapError(toVaultCryptoError))
    }),

    getTeamCmk: Effect.fn("effuseDekStore.getTeamCmk")(function* (teamId: string) {
      const doc = yield* queryFirstCatalogDoc<CmkConfigSqlDoc>(
        db,
        cmkConfigurationsTable,
        `WHERE ${q("team_id")} = ? ORDER BY ${q("created_ms")} DESC`,
        [teamId]
      ).pipe(Effect.mapError(toVaultCryptoError))
      return doc ? toCmkRecord(doc) : null
    }),

    getCmkById: Effect.fn("effuseDekStore.getCmkById")(function* (cmkKeyId: string) {
      const doc = yield* queryFirstCatalogDoc<CmkConfigSqlDoc>(
        db,
        cmkConfigurationsTable,
        `WHERE ${q("cmk_key_id")} = ?`,
        [cmkKeyId]
      ).pipe(Effect.mapError(toVaultCryptoError))
      return doc ? toCmkRecord(doc) : null
    }),

    saveTeamCmk: Effect.fn("effuseDekStore.saveTeamCmk")(function* (record: CmkConfigurationRecord) {
      return yield* db
        .transaction(
          Effect.gen(function* () {
            const existing = yield* queryFirstCatalogDoc<CmkConfigSqlDoc>(
              db,
              cmkConfigurationsTable,
              `WHERE ${q("team_id")} = ?`,
              [record.teamId]
            )
            const now = record.lastVerifiedMs || record.createdMs || Date.now()
            const saved = yield* upsertCatalogDoc<CmkConfigSqlDoc>(
              db,
              cmkConfigurationsTable,
              {
                ...(existing ? { _id: existing._id, _creationTime: existing._creationTime } : {}),
                teamId: record.teamId,
                cmkKeyId: record.cmkKeyId,
                kmsProvider: record.kmsProvider,
                kmsKeyResource: record.kmsKeyResource,
                serviceAccountEmail: record.serviceAccountEmail,
                status: record.status,
                lastVerifiedMs: record.lastVerifiedMs,
                createdMs: record.createdMs
              },
              now
            )
            return toCmkRecord(saved)
          })
        )
        .pipe(Effect.mapError(toVaultCryptoError))
    }),

    updateTeamCmkStatus: Effect.fn("effuseDekStore.updateTeamCmkStatus")(function* (
      teamId: string,
      status: CmkConfigStatus,
      verifiedMs?: number | undefined
    ) {
      yield* db
        .transaction(
          Effect.gen(function* () {
            const existing = yield* queryFirstCatalogDoc<CmkConfigSqlDoc>(
              db,
              cmkConfigurationsTable,
              `WHERE ${q("team_id")} = ?`,
              [teamId]
            )
            if (!existing) return
            const now = verifiedMs ?? Date.now()
            yield* upsertCatalogDoc<CmkConfigSqlDoc>(
              db,
              cmkConfigurationsTable,
              {
                ...existing,
                status,
                ...(verifiedMs !== undefined ? { lastVerifiedMs: verifiedMs } : {})
              },
              now
            )
          })
        )
        .pipe(Effect.mapError(toVaultCryptoError))
    })
  }
}
