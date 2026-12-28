import { Data, Effect } from "effect"
import {
  deriveMemorySourceRef,
  resolveMemoryOwnerKey,
  scanMemoryWriteForSecrets,
  validateMemoryKey,
  validateMemoryPredicate,
  validateMemoryText,
  validateMemoryValidityWindow,
  type MemoryApplicabilityPredicate,
  type MemoryEventRecord,
  type MemoryFactRecord,
  type MemoryScope,
  type MemorySourceKind,
  type RememberMemoryFactRequest,
  type ReviseMemoryFactRequest
} from "@openagentsinc/shared/memory-ledger.ts"
import type { LegacyRpcErrorLike } from "./domains/d7-d8-agents-vaults-ops/dbRuntime.ts"
import type { EncryptionKeyServiceApi } from "./crypto/EncryptionKeyService.ts"
import {
  isVaultCryptoV2Envelope,
  type VaultCryptoError,
  type VaultTenantScope
} from "./crypto/VaultCryptoV2.ts"

export class MemoryLedgerStoreError extends Data.TaggedError("MemoryLedgerStoreError")<{
  readonly status: number
  readonly code: string
  readonly message: string
  readonly rule?: string | undefined
  readonly field?: string | undefined
  readonly cause?: unknown
}> {
  constructor(
    message: string,
    status = 500,
    code = "memory_error",
    opts?: { readonly rule?: string | undefined; readonly field?: string | undefined; readonly cause?: unknown }
  ) {
    super({
      message,
      status,
      code,
      ...(opts?.rule !== undefined ? { rule: opts.rule } : {}),
      ...(opts?.field !== undefined ? { field: opts.field } : {}),
      ...(opts?.cause !== undefined ? { cause: opts.cause } : {})
    })
  }
}

export interface MemoryLedgerStoreOptions {
  readonly encryptionService?: EncryptionKeyServiceApi | null | undefined
  readonly encryptAtRest?: boolean | undefined
}

const mapMemoryCryptoError = (err: VaultCryptoError): MemoryLedgerStoreError =>
  new MemoryLedgerStoreError(err.message, err.status, err.reason, { cause: err })

export const makeMemoryEventRecordId = (
  scope: MemoryScope,
  ownerKey: string,
  sequence: number
): string => `ev_${scope}_${ownerKey}_${sequence}`

const resolveMemoryTenant = (
  accountId: string,
  scope: MemoryScope,
  ownerKey: string
): { readonly tenantScope: VaultTenantScope; readonly tenantId: string; readonly teamId?: string | undefined } =>
  scope === "team"
    ? { tenantScope: "team", tenantId: ownerKey, teamId: ownerKey }
    : { tenantScope: "account", tenantId: accountId }

export const encryptMemoryText = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  encryptAtRest: boolean | undefined,
  params: {
    readonly accountId: string
    readonly scope: MemoryScope
    readonly ownerKey: string
    readonly recordId: string
    readonly plaintext: string
    readonly subPurpose: string
  }
): Effect.Effect<{ readonly encrypted: boolean; readonly value: string }, MemoryLedgerStoreError> => {
  if (!encryptionService || params.plaintext.length === 0) {
    return Effect.succeed({ encrypted: false, value: params.plaintext })
  }
  const tenant = resolveMemoryTenant(params.accountId, params.scope, params.ownerKey)
  return encryptionService
    .encryptRecordString({
      tableName: "memoryLedger",
      tenantScope: tenant.tenantScope,
      tenantId: tenant.tenantId,
      recordId: params.recordId,
      plaintext: params.plaintext,
      subPurpose: params.subPurpose,
      ...(tenant.teamId ? { teamId: tenant.teamId } : {}),
      ...(encryptAtRest !== undefined ? { forceEncrypt: encryptAtRest } : {})
    })
    .pipe(
      Effect.map((res) => ({ encrypted: res.encrypted, value: res.value })),
      Effect.mapError(mapMemoryCryptoError)
    )
}

export const decryptMemoryText = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  params: {
    readonly accountId: string
    readonly scope: MemoryScope
    readonly ownerKey: string
    readonly recordId: string
    readonly stored: string
    readonly subPurpose: string
  }
): Effect.Effect<string, MemoryLedgerStoreError> => {
  if (!isVaultCryptoV2Envelope(params.stored)) {
    return Effect.succeed(params.stored)
  }
  if (!encryptionService) {
    return Effect.fail(
      new MemoryLedgerStoreError(
        "Encrypted memory ledger record requires EncryptionKeyService.",
        503,
        "kms_unconfigured"
      )
    )
  }
  const tenant = resolveMemoryTenant(params.accountId, params.scope, params.ownerKey)
  return encryptionService
    .decryptRecordString({
      tableName: "memoryLedger",
      tenantScope: tenant.tenantScope,
      tenantId: tenant.tenantId,
      recordId: params.recordId,
      stored: params.stored,
      subPurpose: params.subPurpose,
      ...(tenant.teamId ? { teamId: tenant.teamId } : {})
    })
    .pipe(Effect.mapError(mapMemoryCryptoError))
}

export interface ValidatedMemoryWrite {
  readonly key: string
  readonly ownerKey: string
  readonly text: string
  readonly nowMs: number
  readonly validFromMs: number
  readonly validUntilMs: number
  readonly sourceKind: MemorySourceKind
  readonly sourceRef: string
  readonly predicate?: MemoryApplicabilityPredicate | undefined
}

export const resolveNowMs = (nowMs?: number | undefined): number =>
  nowMs !== undefined && Number.isFinite(nowMs) && nowMs >= 0
    ? Math.floor(nowMs)
    : Date.now()

export const validateMemoryWriteInput = (
  accountId: string,
  input: RememberMemoryFactRequest | ReviseMemoryFactRequest
): Effect.Effect<ValidatedMemoryWrite, MemoryLedgerStoreError> => {
  const keyRes = validateMemoryKey(input.scope, input.key)
  if (!keyRes.ok) return Effect.fail(new MemoryLedgerStoreError(keyRes.reason, 400, "invalid_key"))
  const ownerRes = resolveMemoryOwnerKey(accountId, input.scope, input.ownerKey)
  if (!ownerRes.ok) {
    return Effect.fail(new MemoryLedgerStoreError(ownerRes.reason, 400, "invalid_owner_key"))
  }
  const textRes = validateMemoryText(input.text)
  if (!textRes.ok) {
    return Effect.fail(new MemoryLedgerStoreError(textRes.reason, 400, "invalid_text"))
  }
  const nowMs = resolveNowMs(input.nowMs)
  const windowRes = validateMemoryValidityWindow({
    validFromMs: input.validFromMs,
    validUntilMs: input.validUntilMs,
    ttlMs: input.ttlMs,
    nowMs
  })
  if (!windowRes.ok) {
    return Effect.fail(new MemoryLedgerStoreError(windowRes.reason, 400, "invalid_window"))
  }
  const sourceKind: MemorySourceKind = input.sourceKind ?? "event"
  const sourceRes = deriveMemorySourceRef({
    sourceKind,
    sourceRef: input.sourceRef,
    sourceConversationId: input.sourceConversationId,
    sourceTurnId: input.sourceTurnId,
    citationRef: input.citationRef
  })
  if (!sourceRes.ok) {
    return Effect.fail(new MemoryLedgerStoreError(sourceRes.reason, 400, "invalid_source"))
  }
  let validatedPredicate: MemoryApplicabilityPredicate | undefined
  if (input.predicate !== undefined) {
    const predRes = validateMemoryPredicate(input.predicate)
    if (!predRes.ok) {
      return Effect.fail(new MemoryLedgerStoreError(predRes.reason, 400, "invalid_predicate"))
    }
    validatedPredicate = predRes.predicate
  }
  const secretCheck = scanMemoryWriteForSecrets({
    key: keyRes.key,
    text: textRes.text,
    sourceRef: sourceRes.sourceRef,
    citationRef: input.citationRef,
    ...(validatedPredicate !== undefined ? { predicate: validatedPredicate } : {})
  })
  if (!secretCheck.ok) {
    return Effect.fail(
      new MemoryLedgerStoreError(secretCheck.reason, 400, "secret_detected", {
        rule: secretCheck.rule,
        field: secretCheck.field
      })
    )
  }
  return Effect.succeed({
    key: keyRes.key,
    ownerKey: ownerRes.ownerKey,
    text: textRes.text,
    nowMs,
    validFromMs: windowRes.validFromMs,
    validUntilMs: windowRes.validUntilMs,
    sourceKind,
    sourceRef: sourceRes.sourceRef,
    ...(validatedPredicate !== undefined ? { predicate: validatedPredicate } : {})
  })
}

export const pickOptionalProvenance = (input: {
  readonly sourceConversationId?: string | undefined
  readonly sourceTurnId?: string | undefined
  readonly citationRef?: string | undefined
}): {
  readonly sourceConversationId?: string
  readonly sourceTurnId?: string
  readonly citationRef?: string
} => ({
  ...(input.sourceConversationId !== undefined && input.sourceConversationId.trim().length > 0
    ? { sourceConversationId: input.sourceConversationId.trim() }
    : {}),
  ...(input.sourceTurnId !== undefined && input.sourceTurnId.trim().length > 0
    ? { sourceTurnId: input.sourceTurnId.trim() }
    : {}),
  ...(input.citationRef !== undefined && input.citationRef.trim().length > 0
    ? { citationRef: input.citationRef.trim() }
    : {})
})

export const mapConvexMemoryError = (err: LegacyRpcErrorLike): MemoryLedgerStoreError => {
  const data = err.errorData
  if (data !== null && typeof data === "object") {
    const rec = data as Record<string, unknown>
    const tag = typeof rec["_tag"] === "string" ? rec["_tag"] : ""
    const reason = typeof rec["reason"] === "string" ? rec["reason"] : err.message
    if (tag === "MemorySecretDetectedError") {
      const rule = typeof rec["rule"] === "string" ? rec["rule"] : undefined
      const field = typeof rec["field"] === "string" ? rec["field"] : undefined
      return new MemoryLedgerStoreError(reason, 400, "secret_detected", { rule, field })
    }
    if (tag === "InvalidMemoryInputError") {
      const code = typeof rec["code"] === "string" ? rec["code"] : "invalid_input"
      const status = code === "same" || code === "conflict_requires_resolve" ? 409 : 400
      return new MemoryLedgerStoreError(reason, status, code)
    }
    if (tag === "MemoryFactNotFoundError") {
      const key = typeof rec["key"] === "string" ? rec["key"] : ""
      return new MemoryLedgerStoreError(
        key.length > 0 ? `Live memory fact "${key}" not found.` : "Live memory fact not found.",
        404,
        "not_found"
      )
    }
    if (tag === "MemoryIntegrityError") {
      return new MemoryLedgerStoreError(reason, 409, "log_integrity")
    }
  }

  const msg = err.message
  if (msg.includes("MemorySecretDetectedError")) {
    return new MemoryLedgerStoreError(msg, 400, "secret_detected")
  }
  if (msg.includes("MemoryFactNotFoundError")) {
    return new MemoryLedgerStoreError(msg, 404, "not_found")
  }
  if (msg.includes("MemoryIntegrityError")) {
    return new MemoryLedgerStoreError(msg, 409, "log_integrity")
  }
  if (msg.includes("InvalidMemoryInputError")) {
    return new MemoryLedgerStoreError(msg, 400, "invalid_input")
  }
  return new MemoryLedgerStoreError(msg, err.status, "convex_error")
}

export interface ConvexMemoryEventDoc extends MemoryEventRecord {
  readonly _id?: string
  readonly _creationTime?: number
}

export interface ConvexMemoryFactDoc extends MemoryFactRecord {
  readonly _id?: string
  readonly _creationTime?: number
}

export const stripEventDoc = (doc: ConvexMemoryEventDoc): MemoryEventRecord => ({
  accountId: doc.accountId,
  sequence: doc.sequence,
  op: doc.op,
  scope: doc.scope,
  ownerKey: doc.ownerKey,
  key: doc.key,
  text: doc.text,
  redacted: doc.redacted,
  reason: doc.reason,
  sourceKind: doc.sourceKind,
  sourceRef: doc.sourceRef,
  ...(doc.sourceConversationId !== undefined
    ? { sourceConversationId: doc.sourceConversationId }
    : {}),
  ...(doc.sourceTurnId !== undefined ? { sourceTurnId: doc.sourceTurnId } : {}),
  ...(doc.citationRef !== undefined ? { citationRef: doc.citationRef } : {}),
  ...(doc.predicate !== undefined ? { predicate: doc.predicate } : {}),
  validFromMs: doc.validFromMs,
  validUntilMs: doc.validUntilMs,
  contentDigest: doc.contentDigest,
  previousDigest: doc.previousDigest,
  digest: doc.digest,
  createdMs: doc.createdMs
})

export const stripFactDoc = (doc: ConvexMemoryFactDoc): MemoryFactRecord => ({
  factId: doc.factId,
  accountId: doc.accountId,
  scope: doc.scope,
  ownerKey: doc.ownerKey,
  key: doc.key,
  version: doc.version,
  text: doc.text,
  state: doc.state,
  reason: doc.reason,
  eventSeq: doc.eventSeq,
  ...(doc.supersededBySeq !== undefined ? { supersededBySeq: doc.supersededBySeq } : {}),
  ...(doc.supersededByMemoryId !== undefined
    ? { supersededByMemoryId: doc.supersededByMemoryId }
    : {}),
  sourceKind: doc.sourceKind,
  sourceRef: doc.sourceRef,
  ...(doc.sourceConversationId !== undefined
    ? { sourceConversationId: doc.sourceConversationId }
    : {}),
  ...(doc.sourceTurnId !== undefined ? { sourceTurnId: doc.sourceTurnId } : {}),
  ...(doc.citationRef !== undefined ? { citationRef: doc.citationRef } : {}),
  ...(doc.predicate !== undefined ? { predicate: doc.predicate } : {}),
  validFromMs: doc.validFromMs,
  validUntilMs: doc.validUntilMs,
  createdMs: doc.createdMs,
  updatedMs: doc.updatedMs
})
