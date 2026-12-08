import { Data, Context, Effect, Layer } from "effect"
import {
  computeMemoryContentDigest,
  computeMemoryEventDigest,
  deriveMemorySourceRef,
  groupMemoryConflicts,
  isFactActiveAt,
  makeMemoryFactId,
  MEMORY_GENESIS_DIGEST,
  rankMemoryFacts,
  resolveMemoryOwnerKey,
  scanMemoryWriteForSecrets,
  validateMemoryKey,
  validateMemoryText,
  validateMemoryValidityWindow,
  verifyMemoryEventChain,
  type ForgetMemoryFactRequest,
  type MemoryChainVerification,
  type MemoryEventRecord,
  type MemoryFactRecord,
  type MemoryForgetReceipt,
  type MemoryScope,
  type MemoryScopeTarget,
  type MemorySearchResult,
  type MemorySourceKind,
  type MemoryWriteReceipt,
  type RememberMemoryFactRequest,
  type ReviseMemoryFactRequest
} from "@openagentsinc/shared/memory-ledger.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  type ConvexAdminError,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import {
  EncryptionKeyService,
  type EncryptionKeyServiceApi
} from "./crypto/EncryptionKeyService.ts"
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

const makeMemoryEventRecordId = (scope: MemoryScope, ownerKey: string, sequence: number): string =>
  `ev_${scope}_${ownerKey}_${sequence}`

const resolveMemoryTenant = (
  accountId: string,
  scope: MemoryScope,
  ownerKey: string
): { readonly tenantScope: VaultTenantScope; readonly tenantId: string; readonly teamId?: string | undefined } =>
  scope === "team"
    ? { tenantScope: "team", tenantId: ownerKey, teamId: ownerKey }
    : { tenantScope: "account", tenantId: accountId }

const encryptMemoryText = (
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

const decryptMemoryText = (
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

export interface SearchMemoryFactsInput {
  readonly scope?: MemoryScope | undefined
  readonly ownerKey?: string | undefined
  readonly scopes?: ReadonlyArray<MemoryScopeTarget> | undefined
  readonly query?: string | undefined
  readonly nowMs?: number | undefined
  readonly limit?: number | undefined
}

export interface VerifyMemoryChainInput {
  readonly scope: MemoryScope
  readonly ownerKey?: string | undefined
}

export interface MemoryLedgerStoreApi {
  readonly mode: "convex" | "memory"
  readonly rememberFact: (
    accountId: string,
    input: RememberMemoryFactRequest
  ) => Effect.Effect<MemoryWriteReceipt, MemoryLedgerStoreError>
  readonly reviseFact: (
    accountId: string,
    input: ReviseMemoryFactRequest
  ) => Effect.Effect<MemoryWriteReceipt, MemoryLedgerStoreError>
  readonly forgetFact: (
    accountId: string,
    input: ForgetMemoryFactRequest
  ) => Effect.Effect<MemoryForgetReceipt, MemoryLedgerStoreError>
  readonly searchFacts: (
    accountId: string,
    input?: SearchMemoryFactsInput
  ) => Effect.Effect<MemorySearchResult, MemoryLedgerStoreError>
  readonly verifyChain: (
    accountId: string,
    input: VerifyMemoryChainInput
  ) => Effect.Effect<MemoryChainVerification, MemoryLedgerStoreError>
  readonly getRawStoredForInspection?: (
    accountId: string,
    input: VerifyMemoryChainInput
  ) => Effect.Effect<{
    readonly events: ReadonlyArray<MemoryEventRecord>
    readonly facts: ReadonlyArray<MemoryFactRecord>
  }>
}

interface ValidatedMemoryWrite {
  readonly key: string
  readonly ownerKey: string
  readonly text: string
  readonly nowMs: number
  readonly validFromMs: number
  readonly validUntilMs: number
  readonly sourceKind: MemorySourceKind
  readonly sourceRef: string
}

const validateMemoryWriteInput = (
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
  const secretCheck = scanMemoryWriteForSecrets({
    key: keyRes.key,
    text: textRes.text,
    sourceRef: sourceRes.sourceRef,
    citationRef: input.citationRef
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
    sourceRef: sourceRes.sourceRef
  })
}

const resolveNowMs = (nowMs?: number | undefined): number =>
  nowMs !== undefined && Number.isFinite(nowMs) && nowMs >= 0
    ? Math.floor(nowMs)
    : Date.now()

const pickOptionalProvenance = (input: {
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

const mapConvexMemoryError = (err: ConvexAdminError): MemoryLedgerStoreError => {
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

interface ConvexMemoryEventDoc extends MemoryEventRecord {
  readonly _id?: string
  readonly _creationTime?: number
}

interface ConvexMemoryFactDoc extends MemoryFactRecord {
  readonly _id?: string
  readonly _creationTime?: number
}

const stripEventDoc = (doc: ConvexMemoryEventDoc): MemoryEventRecord => ({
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
  validFromMs: doc.validFromMs,
  validUntilMs: doc.validUntilMs,
  contentDigest: doc.contentDigest,
  previousDigest: doc.previousDigest,
  digest: doc.digest,
  createdMs: doc.createdMs
})

const stripFactDoc = (doc: ConvexMemoryFactDoc): MemoryFactRecord => ({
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
  sourceKind: doc.sourceKind,
  sourceRef: doc.sourceRef,
  ...(doc.sourceConversationId !== undefined
    ? { sourceConversationId: doc.sourceConversationId }
    : {}),
  ...(doc.sourceTurnId !== undefined ? { sourceTurnId: doc.sourceTurnId } : {}),
  ...(doc.citationRef !== undefined ? { citationRef: doc.citationRef } : {}),
  validFromMs: doc.validFromMs,
  validUntilMs: doc.validUntilMs,
  createdMs: doc.createdMs,
  updatedMs: doc.updatedMs
})

interface MutableMemoryEvent {
  accountId: string
  sequence: number
  op: MemoryEventRecord["op"]
  scope: MemoryScope
  ownerKey: string
  key: string
  text: string
  redacted: boolean
  reason: MemoryEventRecord["reason"]
  sourceKind: MemorySourceKind
  sourceRef: string
  sourceConversationId?: string | undefined
  sourceTurnId?: string | undefined
  citationRef?: string | undefined
  validFromMs: number
  validUntilMs: number
  contentDigest: string
  previousDigest: string
  digest: string
  createdMs: number
}

interface MutableMemoryFact {
  factId: string
  accountId: string
  scope: MemoryScope
  ownerKey: string
  key: string
  version: number
  text: string
  state: MemoryFactRecord["state"]
  reason: MemoryFactRecord["reason"]
  eventSeq: number
  supersededBySeq?: number | undefined
  sourceKind: MemorySourceKind
  sourceRef: string
  sourceConversationId?: string | undefined
  sourceTurnId?: string | undefined
  citationRef?: string | undefined
  validFromMs: number
  validUntilMs: number
  createdMs: number
  updatedMs: number
}

export class MemoryLedgerStore extends Context.Service<
  MemoryLedgerStore,
  MemoryLedgerStoreApi
>()("openagents/MemoryLedgerStore") {
  static readonly makeMemory = (options?: MemoryLedgerStoreOptions): MemoryLedgerStoreApi => {
    const encryptionService = options?.encryptionService ?? null
    const encryptAtRest = options?.encryptAtRest
    // Chain events keyed by `${accountId}\0${scope}\0${ownerKey}`
    const eventsByChain = new Map<string, Array<MutableMemoryEvent>>()
    // All facts keyed by `accountId`
    const factsByAccount = new Map<string, Array<MutableMemoryFact>>()

    const chainKey = (accountId: string, scope: MemoryScope, ownerKey: string): string =>
      `${accountId}\0${scope}\0${ownerKey}`

    const getEvents = (accountId: string, scope: MemoryScope, ownerKey: string) => {
      const k = chainKey(accountId, scope, ownerKey)
      let list = eventsByChain.get(k)
      if (!list) {
        list = []
        eventsByChain.set(k, list)
      }
      return list
    }

    const getFacts = (accountId: string) => {
      let list = factsByAccount.get(accountId)
      if (!list) {
        list = []
        factsByAccount.set(accountId, list)
      }
      return list
    }

    const cloneEvent = (e: MutableMemoryEvent): MemoryEventRecord => stripEventDoc(e)
    const cloneFact = (f: MutableMemoryFact): MemoryFactRecord => stripFactDoc(f)

    const decryptEventsForChain = (
      accountId: string,
      events: ReadonlyArray<MutableMemoryEvent>
    ): Effect.Effect<ReadonlyArray<MemoryEventRecord>, MemoryLedgerStoreError> =>
      Effect.forEach(events, (e) => {
        if (e.redacted || e.text.length === 0 || !isVaultCryptoV2Envelope(e.text)) {
          return Effect.succeed(cloneEvent(e))
        }
        return decryptMemoryText(encryptionService, {
          accountId,
          scope: e.scope,
          ownerKey: e.ownerKey,
          recordId: makeMemoryEventRecordId(e.scope, e.ownerKey, e.sequence),
          stored: e.text,
          subPurpose: "event_text"
        }).pipe(Effect.map((plainText) => ({ ...cloneEvent(e), text: plainText })))
      })

    const decryptFact = (
      accountId: string,
      f: MutableMemoryFact
    ): Effect.Effect<MemoryFactRecord, MemoryLedgerStoreError> => {
      if (f.text.length === 0 || !isVaultCryptoV2Envelope(f.text)) {
        return Effect.succeed(cloneFact(f))
      }
      return decryptMemoryText(encryptionService, {
        accountId,
        scope: f.scope,
        ownerKey: f.ownerKey,
        recordId: f.factId,
        stored: f.text,
        subPurpose: "fact_text"
      }).pipe(Effect.map((plainText) => ({ ...cloneFact(f), text: plainText })))
    }

    return MemoryLedgerStore.of({
      mode: "memory",

      rememberFact: (accountId, input) =>
        Effect.gen(function*() {
          const w = yield* validateMemoryWriteInput(accountId, input)
          const keyRes = { key: w.key }
          const ownerRes = { ownerKey: w.ownerKey }
          const textRes = { text: w.text }
          const nowMs = w.nowMs
          const windowRes = { validFromMs: w.validFromMs, validUntilMs: w.validUntilMs }
          const sourceKind = w.sourceKind
          const sourceRes = { sourceRef: w.sourceRef }

          const events = getEvents(accountId, input.scope, ownerRes.ownerKey)
          const decryptedEvents = yield* decryptEventsForChain(accountId, events)
          const preCheck = verifyMemoryEventChain(input.scope, ownerRes.ownerKey, decryptedEvents)
          if (!preCheck.ok) {
            return yield* Effect.fail(
              new MemoryLedgerStoreError(
                preCheck.reason ?? "Memory ledger chain integrity check failed.",
                409,
                "log_integrity"
              )
            )
          }

          const accountFacts = getFacts(accountId)
          const slotFacts = accountFacts.filter(
            (f) =>
              f.scope === input.scope &&
              f.ownerKey === ownerRes.ownerKey &&
              f.key === keyRes.key
          )
          let maxVersion = 0
          const liveFacts: Array<MutableMemoryFact> = []
          for (const f of slotFacts) {
            if (f.version > maxVersion) maxVersion = f.version
            if (f.state === "current" || f.state === "conflict") {
              const plainFact = yield* decryptFact(accountId, f)
              if (plainFact.text === textRes.text) {
                return yield* Effect.fail(
                  new MemoryLedgerStoreError(
                    "An identical live memory fact already exists for this key.",
                    409,
                    "same"
                  )
                )
              }
              liveFacts.push(f)
            }
          }

          const sequence = events.length
          const previousDigest =
            sequence > 0 ? events[sequence - 1]!.digest : MEMORY_GENESIS_DIGEST
          const contentDigest = computeMemoryContentDigest({
            key: keyRes.key,
            text: textRes.text,
            sourceRef: sourceRes.sourceRef
          })
          const digest = computeMemoryEventDigest({
            accountId,
            sequence,
            op: "remember",
            scope: input.scope,
            ownerKey: ownerRes.ownerKey,
            key: keyRes.key,
            reason: "none",
            sourceKind,
            sourceRef: sourceRes.sourceRef,
            validFromMs: windowRes.validFromMs,
            validUntilMs: windowRes.validUntilMs,
            contentDigest,
            previousDigest,
            createdMs: nowMs
          })

          const version = maxVersion + 1
          const factId = makeMemoryFactId({
            accountId,
            scope: input.scope,
            ownerKey: ownerRes.ownerKey,
            key: keyRes.key,
            version,
            eventSeq: sequence
          })

          const encEventText = yield* encryptMemoryText(encryptionService, encryptAtRest, {
            accountId,
            scope: input.scope,
            ownerKey: ownerRes.ownerKey,
            recordId: makeMemoryEventRecordId(input.scope, ownerRes.ownerKey, sequence),
            plaintext: textRes.text,
            subPurpose: "event_text"
          })
          const encFactText = yield* encryptMemoryText(encryptionService, encryptAtRest, {
            accountId,
            scope: input.scope,
            ownerKey: ownerRes.ownerKey,
            recordId: factId,
            plaintext: textRes.text,
            subPurpose: "fact_text"
          })

          const nextEvent: MutableMemoryEvent = {
            accountId,
            sequence,
            op: "remember",
            scope: input.scope,
            ownerKey: ownerRes.ownerKey,
            key: keyRes.key,
            text: encEventText.value,
            redacted: false,
            reason: "none",
            sourceKind,
            sourceRef: sourceRes.sourceRef,
            ...pickOptionalProvenance(input),
            validFromMs: windowRes.validFromMs,
            validUntilMs: windowRes.validUntilMs,
            contentDigest,
            previousDigest,
            digest,
            createdMs: nowMs
          }
          events.push(nextEvent)

          const isConflict = liveFacts.length > 0
          const conflictingFactIds: Array<string> = []
          if (isConflict) {
            for (const lf of liveFacts) {
              lf.state = "conflict"
              lf.updatedMs = nowMs
              conflictingFactIds.push(lf.factId)
            }
          }

          const nextFact: MutableMemoryFact = {
            factId,
            accountId,
            scope: input.scope,
            ownerKey: ownerRes.ownerKey,
            key: keyRes.key,
            version,
            text: encFactText.value,
            state: isConflict ? "conflict" : "current",
            reason: "none",
            eventSeq: sequence,
            sourceKind,
            sourceRef: sourceRes.sourceRef,
            ...pickOptionalProvenance(input),
            validFromMs: windowRes.validFromMs,
            validUntilMs: windowRes.validUntilMs,
            createdMs: nowMs,
            updatedMs: nowMs
          }
          accountFacts.push(nextFact)
          if (isConflict) {
            conflictingFactIds.push(factId)
          }

          return {
            ok: true as const,
            op: "remember" as const,
            fact: { ...cloneFact(nextFact), text: textRes.text },
            event: { ...cloneEvent(nextEvent), text: textRes.text },
            conflict: isConflict,
            conflictingFactIds,
            supersededFactIds: [],
            digestPrefix: digest.slice(0, 12)
          }
        }),

      reviseFact: (accountId, input) =>
        Effect.gen(function*() {
          const w = yield* validateMemoryWriteInput(accountId, input)
          const keyRes = { key: w.key }
          const ownerRes = { ownerKey: w.ownerKey }
          const textRes = { text: w.text }
          const nowMs = w.nowMs
          const windowRes = { validFromMs: w.validFromMs, validUntilMs: w.validUntilMs }
          const sourceKind = w.sourceKind
          const sourceRes = { sourceRef: w.sourceRef }

          const events = getEvents(accountId, input.scope, ownerRes.ownerKey)
          const decryptedEvents = yield* decryptEventsForChain(accountId, events)
          const preCheck = verifyMemoryEventChain(input.scope, ownerRes.ownerKey, decryptedEvents)
          if (!preCheck.ok) {
            return yield* Effect.fail(
              new MemoryLedgerStoreError(
                preCheck.reason ?? "Memory ledger chain integrity check failed.",
                409,
                "log_integrity"
              )
            )
          }

          const accountFacts = getFacts(accountId)
          const slotFacts = accountFacts.filter(
            (f) =>
              f.scope === input.scope &&
              f.ownerKey === ownerRes.ownerKey &&
              f.key === keyRes.key
          )
          let maxVersion = 0
          const liveFacts: Array<MutableMemoryFact> = []
          for (const f of slotFacts) {
            if (f.version > maxVersion) maxVersion = f.version
            if (f.state === "current" || f.state === "conflict") {
              liveFacts.push(f)
            }
          }
          if (liveFacts.length === 0) {
            return yield* Effect.fail(
              new MemoryLedgerStoreError(
                `Live memory fact "${keyRes.key}" not found.`,
                404,
                "not_found"
              )
            )
          }

          const hasConflict = liveFacts.some((f) => f.state === "conflict")
          if (hasConflict && input.reason !== "resolve") {
            return yield* Effect.fail(
              new MemoryLedgerStoreError(
                'Conflicting facts for this key must be settled using revise with reason "resolve".',
                409,
                "conflict_requires_resolve"
              )
            )
          }
          if (!hasConflict) {
            for (const lf of liveFacts) {
              if (lf.state === "current") {
                const plain = yield* decryptFact(accountId, lf)
                if (plain.text === textRes.text) {
                  return yield* Effect.fail(
                    new MemoryLedgerStoreError(
                      "Revised text matches the current live memory fact.",
                      409,
                      "same"
                    )
                  )
                }
              }
            }
          }

          const sequence = events.length
          const previousDigest =
            sequence > 0 ? events[sequence - 1]!.digest : MEMORY_GENESIS_DIGEST
          const contentDigest = computeMemoryContentDigest({
            key: keyRes.key,
            text: textRes.text,
            sourceRef: sourceRes.sourceRef
          })
          const digest = computeMemoryEventDigest({
            accountId,
            sequence,
            op: "revise",
            scope: input.scope,
            ownerKey: ownerRes.ownerKey,
            key: keyRes.key,
            reason: input.reason,
            sourceKind,
            sourceRef: sourceRes.sourceRef,
            validFromMs: windowRes.validFromMs,
            validUntilMs: windowRes.validUntilMs,
            contentDigest,
            previousDigest,
            createdMs: nowMs
          })

          const version = maxVersion + 1
          const factId = makeMemoryFactId({
            accountId,
            scope: input.scope,
            ownerKey: ownerRes.ownerKey,
            key: keyRes.key,
            version,
            eventSeq: sequence
          })

          const encEventText = yield* encryptMemoryText(encryptionService, encryptAtRest, {
            accountId,
            scope: input.scope,
            ownerKey: ownerRes.ownerKey,
            recordId: makeMemoryEventRecordId(input.scope, ownerRes.ownerKey, sequence),
            plaintext: textRes.text,
            subPurpose: "event_text"
          })
          const encFactText = yield* encryptMemoryText(encryptionService, encryptAtRest, {
            accountId,
            scope: input.scope,
            ownerKey: ownerRes.ownerKey,
            recordId: factId,
            plaintext: textRes.text,
            subPurpose: "fact_text"
          })

          const nextEvent: MutableMemoryEvent = {
            accountId,
            sequence,
            op: "revise",
            scope: input.scope,
            ownerKey: ownerRes.ownerKey,
            key: keyRes.key,
            text: encEventText.value,
            redacted: false,
            reason: input.reason,
            sourceKind,
            sourceRef: sourceRes.sourceRef,
            ...pickOptionalProvenance(input),
            validFromMs: windowRes.validFromMs,
            validUntilMs: windowRes.validUntilMs,
            contentDigest,
            previousDigest,
            digest,
            createdMs: nowMs
          }
          events.push(nextEvent)

          const supersededFactIds: Array<string> = []
          for (const lf of liveFacts) {
            lf.state = "superseded"
            lf.supersededBySeq = sequence
            lf.updatedMs = nowMs
            supersededFactIds.push(lf.factId)
          }

          const nextFact: MutableMemoryFact = {
            factId,
            accountId,
            scope: input.scope,
            ownerKey: ownerRes.ownerKey,
            key: keyRes.key,
            version,
            text: encFactText.value,
            state: "current",
            reason: input.reason,
            eventSeq: sequence,
            sourceKind,
            sourceRef: sourceRes.sourceRef,
            ...pickOptionalProvenance(input),
            validFromMs: windowRes.validFromMs,
            validUntilMs: windowRes.validUntilMs,
            createdMs: nowMs,
            updatedMs: nowMs
          }
          accountFacts.push(nextFact)

          return {
            ok: true as const,
            op: "revise" as const,
            fact: { ...cloneFact(nextFact), text: textRes.text },
            event: { ...cloneEvent(nextEvent), text: textRes.text },
            conflict: false,
            conflictingFactIds: [],
            supersededFactIds,
            digestPrefix: digest.slice(0, 12)
          }
        }),

      forgetFact: (accountId, input) =>
        Effect.gen(function*() {
          const keyRes = validateMemoryKey(input.scope, input.key)
          if (!keyRes.ok) {
            return yield* Effect.fail(new MemoryLedgerStoreError(keyRes.reason, 400, "invalid_key"))
          }
          const ownerRes = resolveMemoryOwnerKey(accountId, input.scope, input.ownerKey)
          if (!ownerRes.ok) {
            return yield* Effect.fail(
              new MemoryLedgerStoreError(ownerRes.reason, 400, "invalid_owner_key")
            )
          }
          const sourceRes = deriveMemorySourceRef({
            sourceKind: "event",
            sourceRef: input.sourceRef,
            sourceConversationId: input.sourceConversationId,
            sourceTurnId: input.sourceTurnId
          })
          if (!sourceRes.ok) {
            return yield* Effect.fail(
              new MemoryLedgerStoreError(sourceRes.reason, 400, "invalid_source")
            )
          }
          const secretCheck = scanMemoryWriteForSecrets({ sourceRef: sourceRes.sourceRef })
          if (!secretCheck.ok) {
            return yield* Effect.fail(
              new MemoryLedgerStoreError(secretCheck.reason, 400, "secret_detected", {
                rule: secretCheck.rule,
                field: secretCheck.field
              })
            )
          }

          const nowMs = resolveNowMs(input.nowMs)
          const events = getEvents(accountId, input.scope, ownerRes.ownerKey)
          const decryptedEvents = yield* decryptEventsForChain(accountId, events)
          const preCheck = verifyMemoryEventChain(input.scope, ownerRes.ownerKey, decryptedEvents)
          if (!preCheck.ok) {
            return yield* Effect.fail(
              new MemoryLedgerStoreError(
                preCheck.reason ?? "Memory ledger chain integrity check failed.",
                409,
                "log_integrity"
              )
            )
          }

          const accountFacts = getFacts(accountId)
          const slotFacts = accountFacts.filter(
            (f) =>
              f.scope === input.scope &&
              f.ownerKey === ownerRes.ownerKey &&
              f.key === keyRes.key
          )
          const hasLive = slotFacts.some((f) => f.state === "current" || f.state === "conflict")
          if (!hasLive) {
            return yield* Effect.fail(
              new MemoryLedgerStoreError(
                `Live memory fact "${keyRes.key}" not found.`,
                404,
                "not_found"
              )
            )
          }

          const sequence = events.length
          const previousDigest =
            sequence > 0 ? events[sequence - 1]!.digest : MEMORY_GENESIS_DIGEST
          const validFromMs = 0
          const validUntilMs = 1
          const contentDigest = computeMemoryContentDigest({
            key: keyRes.key,
            text: "",
            sourceRef: sourceRes.sourceRef
          })
          const digest = computeMemoryEventDigest({
            accountId,
            sequence,
            op: "forget",
            scope: input.scope,
            ownerKey: ownerRes.ownerKey,
            key: keyRes.key,
            reason: "none",
            sourceKind: "event",
            sourceRef: sourceRes.sourceRef,
            validFromMs,
            validUntilMs,
            contentDigest,
            previousDigest,
            createdMs: nowMs
          })

          const forgetEvent: MutableMemoryEvent = {
            accountId,
            sequence,
            op: "forget",
            scope: input.scope,
            ownerKey: ownerRes.ownerKey,
            key: keyRes.key,
            text: "",
            redacted: false,
            reason: "none",
            sourceKind: "event",
            sourceRef: sourceRes.sourceRef,
            ...pickOptionalProvenance(input),
            validFromMs,
            validUntilMs,
            contentDigest,
            previousDigest,
            digest,
            createdMs: nowMs
          }

          let redactedEventCount = 0
          for (const prev of events) {
            if (prev.op !== "forget" && prev.key === keyRes.key) {
              prev.text = ""
              prev.redacted = true
              redactedEventCount += 1
            }
          }
          events.push(forgetEvent)

          for (const f of slotFacts) {
            if (f.state === "current" || f.state === "conflict") {
              f.supersededBySeq = sequence
            }
            f.text = ""
            f.state = "forgotten"
            f.updatedMs = nowMs
          }

          const postEvents = yield* decryptEventsForChain(accountId, events)
          const postCheck = verifyMemoryEventChain(input.scope, ownerRes.ownerKey, postEvents)
          if (!postCheck.ok) {
            return yield* Effect.fail(
              new MemoryLedgerStoreError(
                postCheck.reason ?? "Post-forget chain verification failed.",
                409,
                "log_integrity"
              )
            )
          }

          return {
            ok: true as const,
            op: "forget" as const,
            scope: input.scope,
            ownerKey: ownerRes.ownerKey,
            key: keyRes.key,
            event: cloneEvent(forgetEvent),
            redactedEventCount,
            forgottenFactCount: slotFacts.length,
            chainVerified: true,
            digestPrefix: digest.slice(0, 12)
          }
        }),

      searchFacts: (accountId, input) =>
        Effect.gen(function*() {
          const nowMs = resolveNowMs(input?.nowMs)
          const accountFacts = getFacts(accountId)

          let filtered: Array<MutableMemoryFact>
          if (input?.scopes !== undefined && input.scopes.length > 0) {
            const targetSet = new Set(
              input.scopes
                .map((s) => ({ scope: s.scope, ownerKey: s.ownerKey.trim() }))
                .filter((s) => s.ownerKey.length > 0)
                .map((s) => `${s.scope}\0${s.ownerKey}`)
            )
            filtered = accountFacts.filter(
              (f) =>
                (f.state === "current" || f.state === "conflict") &&
                targetSet.has(`${f.scope}\0${f.ownerKey}`)
            )
          } else {
            const cleanOwner = (input?.ownerKey ?? "").trim()
            const effectiveOwner =
              cleanOwner.length > 0
                ? cleanOwner
                : input?.scope === "user"
                  ? accountId
                  : ""
            filtered = accountFacts.filter((f) => {
              if (f.state !== "current" && f.state !== "conflict") return false
              if (input?.scope !== undefined && f.scope !== input.scope) return false
              if (effectiveOwner.length > 0 && f.ownerKey !== effectiveOwner) return false
              return true
            })
          }

          const decryptedFiltered = yield* Effect.forEach(filtered, (f) => decryptFact(accountId, f))
          const activeFacts = decryptedFiltered.filter((f) => isFactActiveAt(f, nowMs))
          const { conflicts, conflictKeys } = groupMemoryConflicts(decryptedFiltered)
          const ranked = rankMemoryFacts(activeFacts, input?.query, input?.limit)

          return {
            facts: ranked.map((r) => ({ fact: r.fact, score: r.score })),
            conflicts: [...conflicts],
            conflictKeys: [...conflictKeys],
            totalActive: activeFacts.length
          }
        }),

      verifyChain: (accountId, input) =>
        Effect.gen(function*() {
          const ownerRes = resolveMemoryOwnerKey(accountId, input.scope, input.ownerKey)
          if (!ownerRes.ok) {
            return yield* Effect.fail(
              new MemoryLedgerStoreError(ownerRes.reason, 400, "invalid_owner_key")
            )
          }
          const events = getEvents(accountId, input.scope, ownerRes.ownerKey)
          const decryptedEvents = yield* decryptEventsForChain(accountId, events)
          const check = verifyMemoryEventChain(input.scope, ownerRes.ownerKey, decryptedEvents)
          if (!check.ok) return check

          const forgotten = getFacts(accountId).filter(
            (f) =>
              f.scope === input.scope &&
              f.ownerKey === ownerRes.ownerKey &&
              f.state === "forgotten"
          )
          for (const f of forgotten) {
            if (f.text !== "") {
              return {
                ok: false,
                status: "exposed" as const,
                index: f.eventSeq,
                checkedCount: events.length,
                redactedCount: check.redactedCount,
                headDigest: check.headDigest,
                scope: input.scope,
                ownerKey: ownerRes.ownerKey,
                reason: `Forgotten memory fact "${f.key}" (v${f.version}) still contains readable text.`
              }
            }
          }

          return check
        }),

      getRawStoredForInspection: (accountId, input) =>
        Effect.sync(() => {
          const ownerRes = resolveMemoryOwnerKey(accountId, input.scope, input.ownerKey)
          if (!ownerRes.ok) return { events: [], facts: [] }
          const rawEvents = getEvents(accountId, input.scope, ownerRes.ownerKey).map(cloneEvent)
          const rawFacts = getFacts(accountId)
            .filter((f) => f.scope === input.scope && f.ownerKey === ownerRes.ownerKey)
            .map(cloneFact)
          return { events: rawEvents, facts: rawFacts }
        })
    })
  }

  static readonly layerMemory: Layer.Layer<MemoryLedgerStore> = Layer.effect(
    MemoryLedgerStore,
    Effect.gen(function*() {
      const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
      return MemoryLedgerStore.makeMemory({
        encryptionService: ctxEnc._tag === "Some" ? ctxEnc.value : null
      })
    })
  )

  static readonly makeConvex = (
    client: ConvexAdminClientApi,
    options?: MemoryLedgerStoreOptions
  ): MemoryLedgerStoreApi => {
    const encryptionService = options?.encryptionService ?? null
    const encryptAtRest = options?.encryptAtRest

    const convexSlotRecordId = (scope: MemoryScope, ownerKey: string, key: string): string =>
      `slot_${scope}_${ownerKey}_${key}`

    const decryptConvexFact = (
      accountId: string,
      doc: ConvexMemoryFactDoc
    ): Effect.Effect<MemoryFactRecord, MemoryLedgerStoreError> => {
      const stripped = stripFactDoc(doc)
      if (!isVaultCryptoV2Envelope(stripped.text)) return Effect.succeed(stripped)
      return decryptMemoryText(encryptionService, {
        accountId,
        scope: stripped.scope,
        ownerKey: stripped.ownerKey,
        recordId: convexSlotRecordId(stripped.scope, stripped.ownerKey, stripped.key),
        stored: stripped.text,
        subPurpose: "convex_text"
      }).pipe(Effect.map((plain) => ({ ...stripped, text: plain })))
    }

    const decryptConvexEvent = (
      accountId: string,
      doc: ConvexMemoryEventDoc
    ): Effect.Effect<MemoryEventRecord, MemoryLedgerStoreError> => {
      const stripped = stripEventDoc(doc)
      if (!isVaultCryptoV2Envelope(stripped.text)) return Effect.succeed(stripped)
      return decryptMemoryText(encryptionService, {
        accountId,
        scope: stripped.scope,
        ownerKey: stripped.ownerKey,
        recordId: convexSlotRecordId(stripped.scope, stripped.ownerKey, stripped.key),
        stored: stripped.text,
        subPurpose: "convex_text"
      }).pipe(Effect.map((plain) => ({ ...stripped, text: plain })))
    }

    interface ConvexWriteReceiptDoc {
      readonly ok: true
      readonly op: "remember" | "revise"
      readonly fact: ConvexMemoryFactDoc
      readonly event: ConvexMemoryEventDoc
      readonly conflict: boolean
      readonly conflictingFactIds: ReadonlyArray<string>
      readonly supersededFactIds: ReadonlyArray<string>
      readonly digestPrefix: string
    }

    interface ConvexForgetReceiptDoc {
      readonly ok: true
      readonly op: "forget"
      readonly scope: MemoryScope
      readonly ownerKey: string
      readonly key: string
      readonly event: ConvexMemoryEventDoc
      readonly redactedEventCount: number
      readonly forgottenFactCount: number
      readonly chainVerified: boolean
      readonly digestPrefix: string
    }

    interface ConvexSearchResultDoc {
      readonly facts: ReadonlyArray<{ readonly fact: ConvexMemoryFactDoc; readonly score: number }>
      readonly conflicts: MemorySearchResult["conflicts"]
      readonly conflictKeys: ReadonlyArray<string>
      readonly totalActive: number
    }

    const prepareConvexText = (
      accountId: string,
      input: {
        readonly scope: MemoryScope
        readonly ownerKey?: string | undefined
        readonly key: string
        readonly text: string
        readonly sourceRef?: string | undefined
        readonly citationRef?: string | undefined
      }
    ): Effect.Effect<string, MemoryLedgerStoreError> =>
      Effect.gen(function*() {
        if (!encryptionService) return input.text
        const keyRes = validateMemoryKey(input.scope, input.key)
        const ownerRes = resolveMemoryOwnerKey(accountId, input.scope, input.ownerKey)
        const textRes = validateMemoryText(input.text)
        if (!keyRes.ok || !ownerRes.ok || !textRes.ok) {
          return input.text
        }
        const secretCheck = scanMemoryWriteForSecrets({
          key: keyRes.key,
          text: textRes.text,
          sourceRef: input.sourceRef,
          citationRef: input.citationRef
        })
        if (!secretCheck.ok) {
          return yield* Effect.fail(
            new MemoryLedgerStoreError(secretCheck.reason, 400, "secret_detected", {
              rule: secretCheck.rule,
              field: secretCheck.field
            })
          )
        }
        const enc = yield* encryptMemoryText(encryptionService, encryptAtRest, {
          accountId,
          scope: input.scope,
          ownerKey: ownerRes.ownerKey,
          recordId: convexSlotRecordId(input.scope, ownerRes.ownerKey, keyRes.key),
          plaintext: textRes.text,
          subPurpose: "convex_text"
        })
        return enc.value
      })

    return MemoryLedgerStore.of({
      mode: "convex",

      rememberFact: (accountId, input) =>
        Effect.gen(function*() {
          const storedText = yield* prepareConvexText(accountId, input)
          const res = yield* client
            .mutation<ConvexWriteReceiptDoc>("memory:rememberFactInternal", {
              accountId,
              scope: input.scope,
              ...(input.ownerKey !== undefined ? { ownerKey: input.ownerKey } : {}),
              key: input.key,
              text: storedText,
              ...(input.sourceKind !== undefined ? { sourceKind: input.sourceKind } : {}),
              ...(input.sourceRef !== undefined ? { sourceRef: input.sourceRef } : {}),
              ...(input.sourceConversationId !== undefined
                ? { sourceConversationId: input.sourceConversationId }
                : {}),
              ...(input.sourceTurnId !== undefined ? { sourceTurnId: input.sourceTurnId } : {}),
              ...(input.citationRef !== undefined ? { citationRef: input.citationRef } : {}),
              ...(input.validFromMs !== undefined ? { validFromMs: input.validFromMs } : {}),
              ...(input.validUntilMs !== undefined ? { validUntilMs: input.validUntilMs } : {}),
              ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
              ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {})
            })
            .pipe(Effect.mapError(mapConvexMemoryError))
          const fact = yield* decryptConvexFact(accountId, res.fact)
          const event = yield* decryptConvexEvent(accountId, res.event)
          return {
            ok: true as const,
            op: res.op,
            fact,
            event,
            conflict: res.conflict,
            conflictingFactIds: [...res.conflictingFactIds],
            supersededFactIds: [...res.supersededFactIds],
            digestPrefix: res.digestPrefix
          }
        }),

      reviseFact: (accountId, input) =>
        Effect.gen(function*() {
          const storedText = yield* prepareConvexText(accountId, input)
          const res = yield* client
            .mutation<ConvexWriteReceiptDoc>("memory:reviseFactInternal", {
              accountId,
              scope: input.scope,
              ...(input.ownerKey !== undefined ? { ownerKey: input.ownerKey } : {}),
              key: input.key,
              text: storedText,
              reason: input.reason,
              ...(input.sourceKind !== undefined ? { sourceKind: input.sourceKind } : {}),
              ...(input.sourceRef !== undefined ? { sourceRef: input.sourceRef } : {}),
              ...(input.sourceConversationId !== undefined
                ? { sourceConversationId: input.sourceConversationId }
                : {}),
              ...(input.sourceTurnId !== undefined ? { sourceTurnId: input.sourceTurnId } : {}),
              ...(input.citationRef !== undefined ? { citationRef: input.citationRef } : {}),
              ...(input.validFromMs !== undefined ? { validFromMs: input.validFromMs } : {}),
              ...(input.validUntilMs !== undefined ? { validUntilMs: input.validUntilMs } : {}),
              ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
              ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {})
            })
            .pipe(Effect.mapError(mapConvexMemoryError))
          const fact = yield* decryptConvexFact(accountId, res.fact)
          const event = yield* decryptConvexEvent(accountId, res.event)
          return {
            ok: true as const,
            op: res.op,
            fact,
            event,
            conflict: res.conflict,
            conflictingFactIds: [...res.conflictingFactIds],
            supersededFactIds: [...res.supersededFactIds],
            digestPrefix: res.digestPrefix
          }
        }),

      forgetFact: (accountId, input) =>
        client
          .mutation<ConvexForgetReceiptDoc>("memory:forgetFactInternal", {
            accountId,
            scope: input.scope,
            ...(input.ownerKey !== undefined ? { ownerKey: input.ownerKey } : {}),
            key: input.key,
            ...(input.sourceRef !== undefined ? { sourceRef: input.sourceRef } : {}),
            ...(input.sourceConversationId !== undefined
              ? { sourceConversationId: input.sourceConversationId }
              : {}),
            ...(input.sourceTurnId !== undefined ? { sourceTurnId: input.sourceTurnId } : {}),
            ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {})
          })
          .pipe(
            Effect.map((res): MemoryForgetReceipt => ({
              ok: true,
              op: "forget",
              scope: res.scope,
              ownerKey: res.ownerKey,
              key: res.key,
              event: stripEventDoc(res.event),
              redactedEventCount: res.redactedEventCount,
              forgottenFactCount: res.forgottenFactCount,
              chainVerified: res.chainVerified,
              digestPrefix: res.digestPrefix
            })),
            Effect.mapError(mapConvexMemoryError)
          ),

      searchFacts: (accountId, input) =>
        Effect.gen(function*() {
          const deferRankingLocally = Boolean(encryptionService && input?.query && input.query.trim().length > 0)
          const res = yield* client
            .query<ConvexSearchResultDoc>("memory:searchFactsInternal", {
              accountId,
              ...(input?.scope !== undefined ? { scope: input.scope } : {}),
              ...(input?.ownerKey !== undefined ? { ownerKey: input.ownerKey } : {}),
              ...(input?.scopes !== undefined ? { scopes: input.scopes } : {}),
              ...(!deferRankingLocally && input?.query !== undefined ? { query: input.query } : {}),
              ...(input?.nowMs !== undefined ? { nowMs: input.nowMs } : {}),
              ...(!deferRankingLocally && input?.limit !== undefined ? { limit: input.limit } : {})
            })
            .pipe(Effect.mapError(mapConvexMemoryError))

          const decryptedFacts = yield* Effect.forEach(res.facts, (r) =>
            decryptConvexFact(accountId, r.fact).pipe(Effect.map((fact) => ({ fact, score: r.score })))
          )
          const decryptedConflicts = yield* Effect.forEach(res.conflicts, (c) =>
            Effect.forEach(c.versions, (v) =>
              decryptMemoryText(encryptionService, {
                accountId,
                scope: c.scope,
                ownerKey: c.ownerKey,
                recordId: convexSlotRecordId(c.scope, c.ownerKey, c.key),
                stored: v.text,
                subPurpose: "convex_text"
              }).pipe(Effect.map((plain) => ({ ...v, text: plain })))
            ).pipe(Effect.map((versions) => ({ ...c, versions })))
          )

          if (deferRankingLocally) {
            const reranked = rankMemoryFacts(
              decryptedFacts.map((r) => r.fact),
              input?.query,
              input?.limit
            )
            return {
              facts: reranked.map((r) => ({ fact: r.fact, score: r.score })),
              conflicts: decryptedConflicts,
              conflictKeys: [...res.conflictKeys],
              totalActive: res.totalActive
            }
          }

          return {
            facts: decryptedFacts,
            conflicts: decryptedConflicts,
            conflictKeys: [...res.conflictKeys],
            totalActive: res.totalActive
          }
        }),

      verifyChain: (accountId, input) =>
        client
          .query<MemoryChainVerification>("memory:verifyMemoryChainInternal", {
            accountId,
            scope: input.scope,
            ...(input.ownerKey !== undefined ? { ownerKey: input.ownerKey } : {})
          })
          .pipe(Effect.mapError(mapConvexMemoryError))
    })
  }

  static readonly layerConvex = (
    config: ConvexAdminClientConfig,
    options?: MemoryLedgerStoreOptions
  ): Layer.Layer<MemoryLedgerStore> =>
    Layer.effect(
      MemoryLedgerStore,
      Effect.gen(function*() {
        const ctxEnc = yield* Effect.serviceOption(EncryptionKeyService)
        return MemoryLedgerStore.makeConvex(ConvexAdminClient.make(config), {
          ...options,
          encryptionService:
            options?.encryptionService !== undefined
              ? options.encryptionService
              : ctxEnc._tag === "Some"
                ? ctxEnc.value
                : null
        })
      })
    )

  static readonly layerFromEnv: Layer.Layer<MemoryLedgerStore> = Layer.unwrap(
    Effect.sync(() => {
      const convex = resolveConvexAdminEnv()
      if (convex !== null) {
        return MemoryLedgerStore.layerConvex(convex)
      }
      return MemoryLedgerStore.layerMemory
    })
  )
}
