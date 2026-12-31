/**
 * Domain D2 SQL Repository — OA3E v3 E2EE Devices, Account Key Epochs, Device Key Bundles,
 * Revoked Session Tombstones & Sync Relay Preconditions (`#15132`).
 */
import type { EncryptionTierWire } from "@openagentsinc/shared/cloud-wire.ts"
import {
  canonicalEncryptedEnvelopeDigest,
  canonicalSyncDigest,
  type CanonicalSyncDigestInput
} from "@openagentsinc/shared/sync-digest.ts"
import type { DbApi, DbError, LiveQueryInvalidatorApi } from "@openagentsinc/server-core/server"
import { Effect, Schema } from "effect"
import {
  accountKeyEpochsTable,
  deviceKeyBundlesTable,
  devicesTable,
  revokedSessionsTable,
  type SqlRowCodecError
} from "../../db/index.ts"
import { queryCatalogDocs, queryFirstCatalogDoc, upsertCatalogDoc } from "./runtimeEnv.ts"

export type E2eeBundleTargetKind = "device" | "passkey_prf" | "recovery_kit"
export type E2eeDeviceStatus = "pending" | "active" | "revoked"

export class E2eeDeviceRepoError extends Schema.TaggedError<E2eeDeviceRepoError>()(
  "E2eeDeviceRepoError",
  {
    code: Schema.Literals([
      "INVALID_INPUT",
      "DEVICE_NOT_FOUND",
      "DEVICE_REVOKED",
      "APPROVER_NOT_ACTIVE",
      "DB_ERROR"
    ]),
    status: Schema.Int,
    reason: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export interface E2eeDeviceDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly deviceId: string
  readonly name: string
  readonly platform: string
  readonly kemPublicKeyB64?: string | undefined
  readonly sigPublicKeyB64?: string | undefined
  readonly status?: E2eeDeviceStatus | undefined
  readonly approvedByDeviceId?: string | undefined
  readonly approvalSig?: string | undefined
  readonly lastCommittedDeviceOpSeq?: number | undefined
  readonly revokedAtMs?: number | undefined
  readonly lastSyncMs: number
  readonly createdMs: number
}

export interface AccountKeyEpochDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly epoch: number
  readonly minWriteEpoch: number
  readonly prevEpochHash: string
  readonly epochDirectoryJson: string
  readonly epochHistoryBoxEnc?: string | undefined
  readonly directorySig: string
  readonly createdByDeviceId?: string | undefined
  readonly createdMs: number
}

export interface DeviceKeyBundleDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly epoch: number
  readonly targetId: string
  readonly targetKind?: E2eeBundleTargetKind | undefined
  readonly wrappedKeyEnvelopeB64: string
  readonly createdByDeviceId?: string | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

interface RevokedSessionDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly sid: string
  readonly accountId: string
  readonly revokedAtMs: number
  readonly reason?: string | undefined
  readonly expiresAtMs?: number | undefined
}

export const isDeviceRevokedDoc = (doc: {
  readonly status?: string | undefined
  readonly revokedAtMs?: number | undefined
}): boolean => doc.status === "revoked" || doc.revokedAtMs !== undefined

export const inferBundleTargetKind = (targetId: string): E2eeBundleTargetKind => {
  if (targetId.startsWith("prf:")) return "passkey_prf"
  if (targetId === "recovery_kit" || targetId.startsWith("recovery:")) {
    return "recovery_kit"
  }
  return "device"
}

export type E2eeSyncPrecheckOutcome =
  | { readonly kind: "ok" }
  | { readonly kind: "device_revoked"; readonly deviceId: string }
  | {
      readonly kind: "epoch_stale"
      readonly providedEpoch: number
      readonly minWriteEpoch: number
      readonly currentEpoch: number
    }
  | {
      readonly kind: "replayed_op_seq"
      readonly deviceId: string
      readonly deviceOpSeq: number
      readonly lastCommittedDeviceOpSeq: number
    }

export const computeSyncOperationDigest = (
  args: CanonicalSyncDigestInput & {
    readonly keyEpoch?: number | undefined
    readonly ciphertextEnvelope?: string | undefined
    readonly deviceId?: string | undefined
    readonly deviceOpSeq?: number | undefined
  }
): string => {
  if (args.ciphertextEnvelope !== undefined && args.ciphertextEnvelope.length > 0) {
    return canonicalEncryptedEnvelopeDigest({
      operation: args.operation,
      conversation: args.conversation,
      turn: args.turn,
      keyEpoch: args.keyEpoch ?? 1,
      ciphertextEnvelope: args.ciphertextEnvelope,
      compute: args.compute,
      deviceId: args.deviceId,
      deviceOpSeq: args.deviceOpSeq
    })
  }
  return canonicalSyncDigest(args)
}

export const checkE2eeSyncPreconditionsSql = (
  db: DbApi,
  input: {
    readonly accountId: string
    readonly deviceId?: string | undefined
    readonly deviceOpSeq?: number | undefined
    readonly keyEpoch?: number | undefined
    readonly encryptionTier?: EncryptionTierWire | string | undefined
    readonly hasCiphertextEnvelope: boolean
  }
): Effect.Effect<E2eeSyncPrecheckOutcome, DbError | SqlRowCodecError> =>
  Effect.gen(function* () {
    const q = db.quoteIdent
    const cleanDeviceId = input.deviceId?.trim() ?? ""

    if (cleanDeviceId.length > 0) {
      const devDoc = yield* queryFirstCatalogDoc<E2eeDeviceDoc>(
        db,
        devicesTable,
        `WHERE ${q("account_id")} = ? AND ${q("device_id")} = ?`,
        [input.accountId, cleanDeviceId]
      )
      if (devDoc !== null) {
        if (isDeviceRevokedDoc(devDoc)) {
          return {
            kind: "device_revoked" as const,
            deviceId: cleanDeviceId
          }
        }
        const lastSeq = devDoc.lastCommittedDeviceOpSeq
        if (
          input.deviceOpSeq !== undefined &&
          Number.isInteger(input.deviceOpSeq) &&
          input.deviceOpSeq > 0 &&
          lastSeq !== undefined &&
          input.deviceOpSeq <= lastSeq
        ) {
          return {
            kind: "replayed_op_seq" as const,
            deviceId: cleanDeviceId,
            deviceOpSeq: input.deviceOpSeq,
            lastCommittedDeviceOpSeq: lastSeq
          }
        }
      }
    }

    const shouldCheckEpoch =
      input.keyEpoch !== undefined ||
      input.encryptionTier === "e2ee_pq" ||
      input.hasCiphertextEnvelope

    if (shouldCheckEpoch) {
      const latestEpoch = yield* queryFirstCatalogDoc<AccountKeyEpochDoc>(
        db,
        accountKeyEpochsTable,
        `WHERE ${q("account_id")} = ? ORDER BY ${q("epoch")} DESC`,
        [input.accountId]
      )
      if (latestEpoch !== null) {
        const providedEpoch = input.keyEpoch ?? 0
        if (providedEpoch < latestEpoch.minWriteEpoch) {
          return {
            kind: "epoch_stale" as const,
            providedEpoch,
            minWriteEpoch: latestEpoch.minWriteEpoch,
            currentEpoch: latestEpoch.epoch
          }
        }
      }
    }

    return { kind: "ok" as const }
  })

export const recordCommittedDeviceOpSeqSql = (
  db: DbApi,
  input: {
    readonly accountId: string
    readonly deviceId?: string | undefined
    readonly deviceOpSeq?: number | undefined
    readonly nowMs: number
  }
): Effect.Effect<void, DbError | SqlRowCodecError> =>
  Effect.gen(function* () {
    const cleanDeviceId = input.deviceId?.trim() ?? ""
    if (
      cleanDeviceId.length === 0 ||
      input.deviceOpSeq === undefined ||
      !Number.isInteger(input.deviceOpSeq) ||
      input.deviceOpSeq <= 0
    ) {
      return
    }
    const q = db.quoteIdent
    const devDoc = yield* queryFirstCatalogDoc<E2eeDeviceDoc>(
      db,
      devicesTable,
      `WHERE ${q("account_id")} = ? AND ${q("device_id")} = ?`,
      [input.accountId, cleanDeviceId]
    )
    if (devDoc !== null && !isDeviceRevokedDoc(devDoc)) {
      const prev = devDoc.lastCommittedDeviceOpSeq ?? 0
      if (input.deviceOpSeq > prev) {
        yield* upsertCatalogDoc<E2eeDeviceDoc>(
          db,
          devicesTable,
          {
            ...devDoc,
            lastCommittedDeviceOpSeq: input.deviceOpSeq,
            lastSyncMs: input.nowMs
          },
          input.nowMs
        )
      }
    }
  })

const mapDbErr = (cause: DbError | SqlRowCodecError): E2eeDeviceRepoError =>
  new E2eeDeviceRepoError({
    code: "DB_ERROR",
    status: 503,
    reason: cause.message,
    cause
  })

export interface RegisterE2eeDeviceInput {
  readonly deviceId: string
  readonly name: string
  readonly platform: string
  readonly kemPublicKeyB64: string
  readonly sigPublicKeyB64: string
  readonly bootstrapInitialEpoch?:
    | {
        readonly epochDirectoryJson: string
        readonly directorySig: string
        readonly bundles?: ReadonlyArray<{
          readonly targetId: string
          readonly targetKind?: E2eeBundleTargetKind | undefined
          readonly wrappedKeyEnvelopeB64: string
        }> | undefined
      }
    | undefined
  readonly nowMs?: number | undefined
}

export interface ApproveE2eeDeviceInput {
  readonly deviceId: string
  readonly approvedByDeviceId: string
  readonly approvalSig: string
  readonly epochUpdate?:
    | {
        readonly epoch: number
        readonly minWriteEpoch?: number | undefined
        readonly prevEpochHash: string
        readonly epochDirectoryJson: string
        readonly epochHistoryBoxEnc?: string | undefined
        readonly directorySig: string
      }
    | undefined
  readonly keyBundle?:
    | {
        readonly epoch: number
        readonly wrappedKeyEnvelopeB64: string
      }
    | undefined
  readonly nowMs?: number | undefined
}

export interface RevokeE2eeDeviceInput {
  readonly deviceId: string
  readonly revokedByDeviceId: string
  readonly prevEpochHash: string
  readonly epochDirectoryJson: string
  readonly epochHistoryBoxEnc?: string | undefined
  readonly directorySig: string
  readonly replacementBundles: ReadonlyArray<{
    readonly targetId: string
    readonly targetKind?: E2eeBundleTargetKind | undefined
    readonly wrappedKeyEnvelopeB64: string
  }>
  readonly revokedSids?: ReadonlyArray<string> | undefined
  readonly reason?: string | undefined
  readonly nowMs?: number | undefined
}

export interface RevokeE2eeDeviceResult {
  readonly device: E2eeDeviceDoc
  readonly epoch: AccountKeyEpochDoc
  readonly uploadedBundles: number
  readonly revokedSessionCount: number
}

export interface E2eeDevicesRepositoryApi {
  readonly registerDevice: (
    accountId: string,
    args: RegisterE2eeDeviceInput
  ) => Effect.Effect<E2eeDeviceDoc, E2eeDeviceRepoError>
  readonly approveDevice: (
    accountId: string,
    args: ApproveE2eeDeviceInput
  ) => Effect.Effect<E2eeDeviceDoc, E2eeDeviceRepoError>
  readonly revokeDevice: (
    accountId: string,
    args: RevokeE2eeDeviceInput
  ) => Effect.Effect<RevokeE2eeDeviceResult, E2eeDeviceRepoError>
  readonly listDevices: (
    accountId: string,
    opts?: { readonly includeRevoked?: boolean | undefined } | undefined
  ) => Effect.Effect<ReadonlyArray<E2eeDeviceDoc>, E2eeDeviceRepoError>
  readonly getEpochChain: (
    accountId: string,
    opts?: { readonly afterEpoch?: number | undefined } | undefined
  ) => Effect.Effect<ReadonlyArray<AccountKeyEpochDoc>, E2eeDeviceRepoError>
  readonly getDeviceKeyBundle: (
    accountId: string,
    opts: { readonly targetId: string; readonly epoch?: number | undefined }
  ) => Effect.Effect<DeviceKeyBundleDoc | null, E2eeDeviceRepoError>
  readonly uploadDeviceKeyBundle: (
    accountId: string,
    args: {
      readonly epoch: number
      readonly targetId: string
      readonly targetKind?: E2eeBundleTargetKind | undefined
      readonly wrappedKeyEnvelopeB64: string
      readonly createdByDeviceId?: string | undefined
      readonly nowMs?: number | undefined
    }
  ) => Effect.Effect<DeviceKeyBundleDoc, E2eeDeviceRepoError>
  readonly isSessionRevoked: (
    sid: string
  ) => Effect.Effect<boolean, E2eeDeviceRepoError>
}

export function makeE2eeDevicesRepository(deps: {
  readonly db: DbApi
  readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
}): E2eeDevicesRepositoryApi {
  const { db, liveQueryInvalidator } = deps
  const q = db.quoteIdent

  const emitDevicesTopic = (accountId: string): Effect.Effect<void> =>
    liveQueryInvalidator !== undefined
      ? Effect.asVoid(liveQueryInvalidator.invalidateTopics([`e2ee:devices:${accountId}`]))
      : Effect.void

  const upsertBundleInTx = (args: {
    readonly accountId: string
    readonly epoch: number
    readonly targetId: string
    readonly targetKind?: E2eeBundleTargetKind | undefined
    readonly wrappedKeyEnvelopeB64: string
    readonly createdByDeviceId?: string | undefined
    readonly now: number
  }): Effect.Effect<DeviceKeyBundleDoc, DbError | SqlRowCodecError> =>
    Effect.gen(function* () {
      const existing = yield* queryFirstCatalogDoc<DeviceKeyBundleDoc>(
        db,
        deviceKeyBundlesTable,
        `WHERE ${q("account_id")} = ? AND ${q("epoch")} = ? AND ${q("target_id")} = ?`,
        [args.accountId, args.epoch, args.targetId]
      )
      const resolvedKind = args.targetKind ?? inferBundleTargetKind(args.targetId)
      if (existing !== null) {
        return yield* upsertCatalogDoc<DeviceKeyBundleDoc>(
          db,
          deviceKeyBundlesTable,
          {
            ...existing,
            targetKind: resolvedKind,
            wrappedKeyEnvelopeB64: args.wrappedKeyEnvelopeB64,
            ...(args.createdByDeviceId !== undefined
              ? { createdByDeviceId: args.createdByDeviceId }
              : {}),
            updatedMs: args.now
          },
          args.now
        )
      }
      return yield* upsertCatalogDoc<DeviceKeyBundleDoc>(
        db,
        deviceKeyBundlesTable,
        {
          accountId: args.accountId,
          epoch: args.epoch,
          targetId: args.targetId,
          targetKind: resolvedKind,
          wrappedKeyEnvelopeB64: args.wrappedKeyEnvelopeB64,
          ...(args.createdByDeviceId !== undefined
            ? { createdByDeviceId: args.createdByDeviceId }
            : {}),
          createdMs: args.now,
          updatedMs: args.now
        },
        args.now
      )
    })

  return {
    registerDevice: (accountId, args) =>
      db
        .transaction(
          Effect.gen(function* () {
            const deviceId = args.deviceId.trim()
            const name = args.name.trim()
            const platform = args.platform.trim()
            const kemPublicKeyB64 = args.kemPublicKeyB64.trim()
            const sigPublicKeyB64 = args.sigPublicKeyB64.trim()

            if (
              deviceId.length === 0 ||
              name.length === 0 ||
              platform.length === 0 ||
              kemPublicKeyB64.length === 0 ||
              sigPublicKeyB64.length === 0
            ) {
              return yield* new E2eeDeviceRepoError({
                code: "INVALID_INPUT",
                status: 400,
                reason:
                  "deviceId, name, platform, kemPublicKeyB64, and sigPublicKeyB64 must be non-empty"
              })
            }

            const existing = yield* queryFirstCatalogDoc<E2eeDeviceDoc>(
              db,
              devicesTable,
              `WHERE ${q("account_id")} = ? AND ${q("device_id")} = ?`,
              [accountId, deviceId]
            ).pipe(Effect.mapError(mapDbErr))

            if (existing !== null && isDeviceRevokedDoc(existing)) {
              return yield* new E2eeDeviceRepoError({
                code: "DEVICE_REVOKED",
                status: 401,
                reason: `Device ${deviceId} is permanently revoked and cannot be re-registered`
              })
            }

            const now = args.nowMs ?? Date.now()
            const existingActive = yield* queryFirstCatalogDoc<E2eeDeviceDoc>(
              db,
              devicesTable,
              `WHERE ${q("account_id")} = ? AND ${q("status")} = ?`,
              [accountId, "active"]
            ).pipe(Effect.mapError(mapDbErr))

            const isBootstrapFounding =
              args.bootstrapInitialEpoch !== undefined && existingActive === null
            const nextStatus: "active" | "pending" =
              isBootstrapFounding || (existing !== null && existing.status === "active")
                ? "active"
                : "pending"

            const savedDevice = yield* upsertCatalogDoc<E2eeDeviceDoc>(
              db,
              devicesTable,
              existing !== null
                ? {
                    ...existing,
                    name,
                    platform,
                    kemPublicKeyB64,
                    sigPublicKeyB64,
                    status: nextStatus,
                    lastSyncMs: now
                  }
                : {
                    accountId,
                    deviceId,
                    name,
                    platform,
                    kemPublicKeyB64,
                    sigPublicKeyB64,
                    status: nextStatus,
                    lastCommittedDeviceOpSeq: 0,
                    lastSyncMs: now,
                    createdMs: now
                  },
              now
            ).pipe(Effect.mapError(mapDbErr))

            if (isBootstrapFounding && args.bootstrapInitialEpoch !== undefined) {
              const existingEpoch1 = yield* queryFirstCatalogDoc<AccountKeyEpochDoc>(
                db,
                accountKeyEpochsTable,
                `WHERE ${q("account_id")} = ? AND ${q("epoch")} = ?`,
                [accountId, 1]
              ).pipe(Effect.mapError(mapDbErr))

              if (existingEpoch1 === null) {
                yield* upsertCatalogDoc<AccountKeyEpochDoc>(
                  db,
                  accountKeyEpochsTable,
                  {
                    accountId,
                    epoch: 1,
                    minWriteEpoch: 1,
                    prevEpochHash: "",
                    epochDirectoryJson: args.bootstrapInitialEpoch.epochDirectoryJson,
                    directorySig: args.bootstrapInitialEpoch.directorySig,
                    createdByDeviceId: deviceId,
                    createdMs: now
                  },
                  now
                ).pipe(Effect.mapError(mapDbErr))
              }

              for (const bundle of args.bootstrapInitialEpoch.bundles ?? []) {
                yield* upsertBundleInTx({
                  accountId,
                  epoch: 1,
                  targetId: bundle.targetId,
                  targetKind: bundle.targetKind,
                  wrappedKeyEnvelopeB64: bundle.wrappedKeyEnvelopeB64,
                  createdByDeviceId: deviceId,
                  now
                }).pipe(Effect.mapError(mapDbErr))
              }
            }

            yield* emitDevicesTopic(accountId)
            return savedDevice
          })
        )
        .pipe(
          Effect.mapError((err) =>
            err instanceof E2eeDeviceRepoError ? err : mapDbErr(err)
          )
        ),

    approveDevice: (accountId, args) =>
      db
        .transaction(
          Effect.gen(function* () {
            const deviceId = args.deviceId.trim()
            const approverId = args.approvedByDeviceId.trim()
            const approvalSig = args.approvalSig.trim()
            if (deviceId.length === 0 || approverId.length === 0 || approvalSig.length === 0) {
              return yield* new E2eeDeviceRepoError({
                code: "INVALID_INPUT",
                status: 400,
                reason: "deviceId, approvedByDeviceId, and approvalSig are required"
              })
            }

            const target = yield* queryFirstCatalogDoc<E2eeDeviceDoc>(
              db,
              devicesTable,
              `WHERE ${q("account_id")} = ? AND ${q("device_id")} = ?`,
              [accountId, deviceId]
            ).pipe(Effect.mapError(mapDbErr))

            if (target === null) {
              return yield* new E2eeDeviceRepoError({
                code: "DEVICE_NOT_FOUND",
                status: 404,
                reason: `Device ${deviceId} is not registered`
              })
            }
            if (isDeviceRevokedDoc(target)) {
              return yield* new E2eeDeviceRepoError({
                code: "DEVICE_REVOKED",
                status: 401,
                reason: `Device ${deviceId} is permanently revoked and cannot be approved`
              })
            }

            const approver = yield* queryFirstCatalogDoc<E2eeDeviceDoc>(
              db,
              devicesTable,
              `WHERE ${q("account_id")} = ? AND ${q("device_id")} = ?`,
              [accountId, approverId]
            ).pipe(Effect.mapError(mapDbErr))

            if (approver === null || approver.status !== "active" || isDeviceRevokedDoc(approver)) {
              return yield* new E2eeDeviceRepoError({
                code: "APPROVER_NOT_ACTIVE",
                status: 403,
                reason: `Approving device ${approverId} is not an active trusted device`
              })
            }

            const now = args.nowMs ?? Date.now()
            const updatedDevice = yield* upsertCatalogDoc<E2eeDeviceDoc>(
              db,
              devicesTable,
              {
                ...target,
                status: "active",
                approvedByDeviceId: approverId,
                approvalSig,
                lastSyncMs: now
              },
              now
            ).pipe(Effect.mapError(mapDbErr))

            if (args.epochUpdate !== undefined) {
              const existingEpoch = yield* queryFirstCatalogDoc<AccountKeyEpochDoc>(
                db,
                accountKeyEpochsTable,
                `WHERE ${q("account_id")} = ? AND ${q("epoch")} = ?`,
                [accountId, args.epochUpdate.epoch]
              ).pipe(Effect.mapError(mapDbErr))

              if (existingEpoch === null) {
                yield* upsertCatalogDoc<AccountKeyEpochDoc>(
                  db,
                  accountKeyEpochsTable,
                  {
                    accountId,
                    epoch: args.epochUpdate.epoch,
                    minWriteEpoch: args.epochUpdate.minWriteEpoch ?? args.epochUpdate.epoch,
                    prevEpochHash: args.epochUpdate.prevEpochHash,
                    epochDirectoryJson: args.epochUpdate.epochDirectoryJson,
                    ...(args.epochUpdate.epochHistoryBoxEnc !== undefined
                      ? { epochHistoryBoxEnc: args.epochUpdate.epochHistoryBoxEnc }
                      : {}),
                    directorySig: args.epochUpdate.directorySig,
                    createdByDeviceId: approverId,
                    createdMs: now
                  },
                  now
                ).pipe(Effect.mapError(mapDbErr))
              }
            }

            if (args.keyBundle !== undefined) {
              yield* upsertBundleInTx({
                accountId,
                epoch: args.keyBundle.epoch,
                targetId: `dev:${deviceId}`,
                targetKind: "device",
                wrappedKeyEnvelopeB64: args.keyBundle.wrappedKeyEnvelopeB64,
                createdByDeviceId: approverId,
                now
              }).pipe(Effect.mapError(mapDbErr))
            }

            yield* emitDevicesTopic(accountId)
            return updatedDevice
          })
        )
        .pipe(
          Effect.mapError((err) =>
            err instanceof E2eeDeviceRepoError ? err : mapDbErr(err)
          )
        ),

    revokeDevice: (accountId, args) =>
      db
        .transaction(
          Effect.gen(function* () {
            const targetDeviceId = args.deviceId.trim()
            const revokerDeviceId = args.revokedByDeviceId.trim()
            if (targetDeviceId.length === 0 || revokerDeviceId.length === 0) {
              return yield* new E2eeDeviceRepoError({
                code: "INVALID_INPUT",
                status: 400,
                reason: "deviceId and revokedByDeviceId must be non-empty"
              })
            }
            if (args.directorySig.trim().length === 0 || args.epochDirectoryJson.trim().length === 0) {
              return yield* new E2eeDeviceRepoError({
                code: "INVALID_INPUT",
                status: 400,
                reason: "Signed epochDirectoryJson and directorySig are required for revocation rotation"
              })
            }

            const target = yield* queryFirstCatalogDoc<E2eeDeviceDoc>(
              db,
              devicesTable,
              `WHERE ${q("account_id")} = ? AND ${q("device_id")} = ?`,
              [accountId, targetDeviceId]
            ).pipe(Effect.mapError(mapDbErr))

            if (target === null) {
              return yield* new E2eeDeviceRepoError({
                code: "DEVICE_NOT_FOUND",
                status: 404,
                reason: `Device ${targetDeviceId} not found`
              })
            }

            const revoker = yield* queryFirstCatalogDoc<E2eeDeviceDoc>(
              db,
              devicesTable,
              `WHERE ${q("account_id")} = ? AND ${q("device_id")} = ?`,
              [accountId, revokerDeviceId]
            ).pipe(Effect.mapError(mapDbErr))

            if (revoker === null || revoker.status !== "active" || isDeviceRevokedDoc(revoker)) {
              return yield* new E2eeDeviceRepoError({
                code: "APPROVER_NOT_ACTIVE",
                status: 403,
                reason: `Revoking device ${revokerDeviceId} must be an active trusted device`
              })
            }

            const forbiddenTargetId = `dev:${targetDeviceId}`
            for (const b of args.replacementBundles) {
              if (b.targetId.trim() === forbiddenTargetId) {
                return yield* new E2eeDeviceRepoError({
                  code: "INVALID_INPUT",
                  status: 400,
                  reason: `Replacement key bundles must never target revoked device ${targetDeviceId}`
                })
              }
            }

            const now = args.nowMs ?? Date.now()
            const updatedDevice = yield* upsertCatalogDoc<E2eeDeviceDoc>(
              db,
              devicesTable,
              {
                ...target,
                status: "revoked",
                revokedAtMs: target.revokedAtMs ?? now
              },
              now
            ).pipe(Effect.mapError(mapDbErr))

            const latestEpoch = yield* queryFirstCatalogDoc<AccountKeyEpochDoc>(
              db,
              accountKeyEpochsTable,
              `WHERE ${q("account_id")} = ? ORDER BY ${q("epoch")} DESC`,
              [accountId]
            ).pipe(Effect.mapError(mapDbErr))

            const nextEpoch = latestEpoch !== null ? latestEpoch.epoch + 1 : 2
            const createdEpoch = yield* upsertCatalogDoc<AccountKeyEpochDoc>(
              db,
              accountKeyEpochsTable,
              {
                accountId,
                epoch: nextEpoch,
                minWriteEpoch: nextEpoch,
                prevEpochHash: args.prevEpochHash,
                epochDirectoryJson: args.epochDirectoryJson,
                ...(args.epochHistoryBoxEnc !== undefined
                  ? { epochHistoryBoxEnc: args.epochHistoryBoxEnc }
                  : {}),
                directorySig: args.directorySig,
                createdByDeviceId: revokerDeviceId,
                createdMs: now
              },
              now
            ).pipe(Effect.mapError(mapDbErr))

            let uploadedBundles = 0
            for (const bundle of args.replacementBundles) {
              yield* upsertBundleInTx({
                accountId,
                epoch: nextEpoch,
                targetId: bundle.targetId.trim(),
                targetKind: bundle.targetKind,
                wrappedKeyEnvelopeB64: bundle.wrappedKeyEnvelopeB64,
                createdByDeviceId: revokerDeviceId,
                now
              }).pipe(Effect.mapError(mapDbErr))
              uploadedBundles += 1
            }

            let revokedSessionCount = 0
            for (const rawSid of args.revokedSids ?? []) {
              const sid = rawSid.trim()
              if (sid.length === 0) continue
              const existingSid = yield* queryFirstCatalogDoc<RevokedSessionDoc>(
                db,
                revokedSessionsTable,
                `WHERE ${q("sid")} = ?`,
                [sid]
              ).pipe(Effect.mapError(mapDbErr))
              if (existingSid === null) {
                yield* upsertCatalogDoc<RevokedSessionDoc>(
                  db,
                  revokedSessionsTable,
                  {
                    sid,
                    accountId,
                    revokedAtMs: now,
                    reason: args.reason ?? `device_revoked:${targetDeviceId}`
                  },
                  now
                ).pipe(Effect.mapError(mapDbErr))
              }
              revokedSessionCount += 1
            }

            yield* emitDevicesTopic(accountId)
            return {
              device: updatedDevice,
              epoch: createdEpoch,
              uploadedBundles,
              revokedSessionCount
            }
          })
        )
        .pipe(
          Effect.mapError((err) =>
            err instanceof E2eeDeviceRepoError ? err : mapDbErr(err)
          )
        ),

    listDevices: (accountId, opts) =>
      queryCatalogDocs<E2eeDeviceDoc>(
        db,
        devicesTable,
        `WHERE ${q("account_id")} = ? ORDER BY ${q("created_ms")} ASC, ${q("device_id")} ASC`,
        [accountId]
      ).pipe(
        Effect.map((rows) =>
          opts?.includeRevoked === false ? rows.filter((d) => !isDeviceRevokedDoc(d)) : rows
        ),
        Effect.mapError(mapDbErr)
      ),

    getEpochChain: (accountId, opts) =>
      opts?.afterEpoch !== undefined
        ? queryCatalogDocs<AccountKeyEpochDoc>(
            db,
            accountKeyEpochsTable,
            `WHERE ${q("account_id")} = ? AND ${q("epoch")} > ? ORDER BY ${q("epoch")} ASC`,
            [accountId, opts.afterEpoch]
          ).pipe(Effect.mapError(mapDbErr))
        : queryCatalogDocs<AccountKeyEpochDoc>(
            db,
            accountKeyEpochsTable,
            `WHERE ${q("account_id")} = ? ORDER BY ${q("epoch")} ASC`,
            [accountId]
          ).pipe(Effect.mapError(mapDbErr)),

    getDeviceKeyBundle: (accountId, opts) =>
      Effect.gen(function* () {
        const cleanTarget = opts.targetId.trim()
        if (cleanTarget.length === 0) {
          return yield* new E2eeDeviceRepoError({
            code: "INVALID_INPUT",
            status: 400,
            reason: "targetId must be non-empty"
          })
        }

        if (cleanTarget.startsWith("dev:")) {
          const targetDeviceId = cleanTarget.slice(4)
          const devDoc = yield* queryFirstCatalogDoc<E2eeDeviceDoc>(
            db,
            devicesTable,
            `WHERE ${q("account_id")} = ? AND ${q("device_id")} = ?`,
            [accountId, targetDeviceId]
          ).pipe(Effect.mapError(mapDbErr))
          if (devDoc !== null && isDeviceRevokedDoc(devDoc)) {
            return yield* new E2eeDeviceRepoError({
              code: "DEVICE_REVOKED",
              status: 401,
              reason: `Device ${targetDeviceId} is revoked and cannot fetch key bundles`
            })
          }
        }

        let resolvedEpoch = opts.epoch
        if (resolvedEpoch === undefined) {
          const latest = yield* queryFirstCatalogDoc<AccountKeyEpochDoc>(
            db,
            accountKeyEpochsTable,
            `WHERE ${q("account_id")} = ? ORDER BY ${q("epoch")} DESC`,
            [accountId]
          ).pipe(Effect.mapError(mapDbErr))
          if (latest === null) return null
          resolvedEpoch = latest.epoch
        }

        return yield* queryFirstCatalogDoc<DeviceKeyBundleDoc>(
          db,
          deviceKeyBundlesTable,
          `WHERE ${q("account_id")} = ? AND ${q("epoch")} = ? AND ${q("target_id")} = ?`,
          [accountId, resolvedEpoch, cleanTarget]
        ).pipe(Effect.mapError(mapDbErr))
      }),

    uploadDeviceKeyBundle: (accountId, args) =>
      db
        .transaction(
          Effect.gen(function* () {
            const cleanTarget = args.targetId.trim()
            if (cleanTarget.length === 0 || args.wrappedKeyEnvelopeB64.trim().length === 0) {
              return yield* new E2eeDeviceRepoError({
                code: "INVALID_INPUT",
                status: 400,
                reason: "targetId and wrappedKeyEnvelopeB64 must be non-empty"
              })
            }
            if (!Number.isInteger(args.epoch) || args.epoch < 1) {
              return yield* new E2eeDeviceRepoError({
                code: "INVALID_INPUT",
                status: 400,
                reason: "epoch must be a positive integer"
              })
            }

            if (cleanTarget.startsWith("dev:")) {
              const targetDeviceId = cleanTarget.slice(4)
              const devDoc = yield* queryFirstCatalogDoc<E2eeDeviceDoc>(
                db,
                devicesTable,
                `WHERE ${q("account_id")} = ? AND ${q("device_id")} = ?`,
                [accountId, targetDeviceId]
              ).pipe(Effect.mapError(mapDbErr))
              if (devDoc !== null && isDeviceRevokedDoc(devDoc)) {
                return yield* new E2eeDeviceRepoError({
                  code: "DEVICE_REVOKED",
                  status: 401,
                  reason: `Cannot upload key bundle for revoked device ${targetDeviceId}`
                })
              }
            }

            const saved = yield* upsertBundleInTx({
              accountId,
              epoch: args.epoch,
              targetId: cleanTarget,
              targetKind: args.targetKind,
              wrappedKeyEnvelopeB64: args.wrappedKeyEnvelopeB64.trim(),
              createdByDeviceId: args.createdByDeviceId,
              now: args.nowMs ?? Date.now()
            }).pipe(Effect.mapError(mapDbErr))
            yield* emitDevicesTopic(accountId)
            return saved
          })
        )
        .pipe(
          Effect.mapError((err) =>
            err instanceof E2eeDeviceRepoError ? err : mapDbErr(err)
          )
        ),

    isSessionRevoked: (sid) =>
      Effect.map(
        queryFirstCatalogDoc<RevokedSessionDoc>(
          db,
          revokedSessionsTable,
          `WHERE ${q("sid")} = ?`,
          [sid.trim()]
        ).pipe(Effect.mapError(mapDbErr)),
        (doc) => doc !== null
      )
  }
}
