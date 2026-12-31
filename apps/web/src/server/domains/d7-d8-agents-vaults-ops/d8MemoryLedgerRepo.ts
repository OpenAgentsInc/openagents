/**
 * Domain D8 Effuse SQL Repository — Hash-Chained Memory Ledger (`EC-M2d`, `#15134`):
 *   - `memory_facts` + `memory_events` (`makeMemoryLedgerRepo`)
 */
import type { DbError } from "@openagentsinc/server-core/server"
import {
  computeMemoryContentDigest,
  computeMemoryEventDigest,
  deriveMemorySourceRef,
  filterMemoryFactsByPredicate,
  groupMemoryConflicts,
  isFactActiveAt,
  makeMemoryFactId,
  MEMORY_GENESIS_DIGEST,
  rankMemoryFacts,
  resolveMemoryOwnerKey,
  scanMemoryWriteForSecrets,
  validateMemoryKey,
  verifyMemoryEventChain,
  type ForgetMemoryFactRequest,
  type MemoryApplicabilityPredicate,
  type MemoryChainVerification,
  type MemoryEventRecord,
  type MemoryFactRecord,
  type MemoryForgetReceipt,
  type MemoryScope,
  type MemoryScopeTarget,
  type MemorySearchResult,
  type MemorySourceKind,
  type MemoryTurnContextDescriptor,
  type MemoryWriteReceipt,
  type RememberMemoryFactRequest,
  type ReviseMemoryFactRequest
} from "@openagentsinc/shared/memory-ledger.ts"
import { Effect } from "effect"
import { isVaultCryptoV2Envelope } from "../../crypto/VaultCryptoV2.ts"
import {
  memoryEventsTable,
  memoryFactsTable
} from "../../db/catalogDomainsPart3.ts"
import {
  decryptMemoryText,
  encryptMemoryText,
  makeMemoryEventRecordId,
  MemoryLedgerStoreError,
  pickOptionalProvenance,
  resolveNowMs,
  stripEventDoc,
  stripFactDoc,
  validateMemoryWriteInput,
  type MemoryLedgerStoreOptions
} from "../../memoryLedgerHelpers.ts"
import {
  type EffuseDomainDeps,
  selectDecodedRows,
  upsertCatalogRow
} from "./dbRuntime.ts"

export interface MemoryEventRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly sequence: number
  readonly op: MemoryEventRecord["op"]
  readonly scope: MemoryScope
  readonly ownerKey: string
  readonly key: string
  readonly text: string
  readonly redacted: boolean
  readonly reason: MemoryEventRecord["reason"]
  readonly sourceKind: MemorySourceKind
  readonly sourceRef: string
  readonly sourceConversationId?: string | undefined
  readonly sourceTurnId?: string | undefined
  readonly citationRef?: string | undefined
  readonly validFromMs: number
  readonly validUntilMs: number
  readonly contentDigest: string
  readonly previousDigest: string
  readonly digest: string
  readonly createdMs: number
}

export interface MemoryFactRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly factId: string
  readonly accountId: string
  readonly scope: MemoryScope
  readonly ownerKey: string
  readonly key: string
  readonly version: number
  readonly text: string
  readonly state: MemoryFactRecord["state"]
  readonly reason: MemoryFactRecord["reason"]
  readonly eventSeq: number
  readonly supersededBySeq?: number | undefined
  readonly sourceKind: MemorySourceKind
  readonly sourceRef: string
  readonly sourceConversationId?: string | undefined
  readonly sourceTurnId?: string | undefined
  readonly citationRef?: string | undefined
  readonly validFromMs: number
  readonly validUntilMs: number
  readonly createdMs: number
  readonly updatedMs: number
}

const PREDICATE_ENVELOPE_PREFIX = '{"__oa_mem_p1":1,'

const packStoredMemoryText = (
  storedText: string,
  predicate: MemoryApplicabilityPredicate | undefined
): string => {
  if (predicate === undefined) return storedText
  return JSON.stringify({ __oa_mem_p1: 1, t: storedText, p: predicate })
}

const unpackStoredMemoryText = (
  raw: string
): {
  readonly storedText: string
  readonly predicate?: MemoryApplicabilityPredicate | undefined
} => {
  if (!raw.startsWith(PREDICATE_ENVELOPE_PREFIX)) {
    return { storedText: raw }
  }
  try {
    const parsed = JSON.parse(raw) as {
      readonly __oa_mem_p1?: unknown
      readonly t?: unknown
      readonly p?: MemoryApplicabilityPredicate
    }
    if (parsed.__oa_mem_p1 === 1 && typeof parsed.t === "string") {
      return {
        storedText: parsed.t,
        ...(parsed.p !== undefined ? { predicate: parsed.p } : {})
      }
    }
  } catch (err) {
    void err
  }
  return { storedText: raw }
}

const mapDbMemoryErr = (err: DbError): MemoryLedgerStoreError =>
  new MemoryLedgerStoreError(err.message, 503, "db_error", { cause: err })

export const makeMemoryLedgerRepo = (
  deps: EffuseDomainDeps,
  options?: MemoryLedgerStoreOptions
) => {
  const { db } = deps
  const q = db.quoteIdent
  const encryptionService = options?.encryptionService ?? null
  const encryptAtRest = options?.encryptAtRest

  const decodeEventRowToRecord = (doc: MemoryEventRowDoc): MemoryEventRecord => {
    const unpacked = unpackStoredMemoryText(doc.text)
    return stripEventDoc({
      ...doc,
      text: unpacked.storedText,
      ...(unpacked.predicate !== undefined ? { predicate: unpacked.predicate } : {})
    })
  }

  const decodeFactRowsWithSupersededLinks = (
    rows: ReadonlyArray<MemoryFactRowDoc>
  ): ReadonlyArray<MemoryFactRecord> => {
    const bySlotSeq = new Map<string, string>()
    for (const r of rows) {
      bySlotSeq.set(`${r.scope}\0${r.ownerKey}\0${r.key}\0${r.eventSeq}`, r.factId)
    }
    return rows.map((doc) => {
      const unpacked = unpackStoredMemoryText(doc.text)
      const supersededByMemoryId =
        doc.supersededBySeq !== undefined && doc.state === "superseded"
          ? bySlotSeq.get(`${doc.scope}\0${doc.ownerKey}\0${doc.key}\0${doc.supersededBySeq}`)
          : undefined
      return stripFactDoc({
        ...doc,
        text: unpacked.storedText,
        ...(unpacked.predicate !== undefined ? { predicate: unpacked.predicate } : {}),
        ...(supersededByMemoryId !== undefined ? { supersededByMemoryId } : {})
      })
    })
  }

  const decryptEventsForChain = (
    accountId: string,
    rows: ReadonlyArray<MemoryEventRowDoc>
  ): Effect.Effect<ReadonlyArray<MemoryEventRecord>, MemoryLedgerStoreError> =>
    Effect.forEach(rows, (row) => {
      const rec = decodeEventRowToRecord(row)
      if (rec.redacted || rec.text.length === 0 || !isVaultCryptoV2Envelope(rec.text)) {
        return Effect.succeed(rec)
      }
      return decryptMemoryText(encryptionService, {
        accountId,
        scope: rec.scope,
        ownerKey: rec.ownerKey,
        recordId: makeMemoryEventRecordId(rec.scope, rec.ownerKey, rec.sequence),
        stored: rec.text,
        subPurpose: "event_text"
      }).pipe(Effect.map((plainText) => ({ ...rec, text: plainText })))
    })

  const decryptFactRecord = (
    accountId: string,
    rec: MemoryFactRecord
  ): Effect.Effect<MemoryFactRecord, MemoryLedgerStoreError> => {
    if (rec.text.length === 0 || !isVaultCryptoV2Envelope(rec.text)) {
      return Effect.succeed(rec)
    }
    return decryptMemoryText(encryptionService, {
      accountId,
      scope: rec.scope,
      ownerKey: rec.ownerKey,
      recordId: rec.factId,
      stored: rec.text,
      subPurpose: "fact_text"
    }).pipe(Effect.map((plainText) => ({ ...rec, text: plainText })))
  }

  const loadEventsInScope = (
    accountId: string,
    scope: MemoryScope,
    ownerKey: string
  ): Effect.Effect<ReadonlyArray<MemoryEventRowDoc>, MemoryLedgerStoreError> =>
    selectDecodedRows<MemoryEventRowDoc>(
      db,
      memoryEventsTable,
      `WHERE ${q("account_id")} = ? AND ${q("scope")} = ? AND ${q("owner_key")} = ? ORDER BY ${q("sequence")} ASC`,
      [accountId, scope, ownerKey]
    ).pipe(Effect.mapError(mapDbMemoryErr))

  const loadSlotFacts = (
    accountId: string,
    scope: MemoryScope,
    ownerKey: string,
    key: string
  ): Effect.Effect<ReadonlyArray<MemoryFactRowDoc>, MemoryLedgerStoreError> =>
    selectDecodedRows<MemoryFactRowDoc>(
      db,
      memoryFactsTable,
      `WHERE ${q("account_id")} = ? AND ${q("scope")} = ? AND ${q("owner_key")} = ? AND ${q("key")} = ? ORDER BY ${q("version")} ASC`,
      [accountId, scope, ownerKey, key]
    ).pipe(Effect.mapError(mapDbMemoryErr))

  const rememberFact = (
    accountId: string,
    input: RememberMemoryFactRequest
  ): Effect.Effect<MemoryWriteReceipt, MemoryLedgerStoreError> =>
    Effect.gen(function* () {
      const w = yield* validateMemoryWriteInput(accountId, input)
      return yield* db
        .transaction(
          Effect.gen(function* () {
            const eventRows = yield* loadEventsInScope(accountId, input.scope, w.ownerKey)
            const decryptedEvents = yield* decryptEventsForChain(accountId, eventRows)
            const preCheck = verifyMemoryEventChain(input.scope, w.ownerKey, decryptedEvents)
            if (!preCheck.ok) {
              return yield* Effect.fail(
                new MemoryLedgerStoreError(
                  preCheck.reason ?? "Memory ledger chain integrity check failed.",
                  409,
                  "log_integrity"
                )
              )
            }

            const slotRows = yield* loadSlotFacts(accountId, input.scope, w.ownerKey, w.key)
            const slotRecords = decodeFactRowsWithSupersededLinks(slotRows)
            let maxVersion = 0
            const liveRows: Array<MemoryFactRowDoc> = []
            for (let idx = 0; idx < slotRows.length; idx += 1) {
              const row = slotRows[idx]!
              const rec = slotRecords[idx]!
              if (row.version > maxVersion) maxVersion = row.version
              if (row.state === "current" || row.state === "conflict") {
                const plainFact = yield* decryptFactRecord(accountId, rec)
                if (plainFact.text === w.text) {
                  return yield* Effect.fail(
                    new MemoryLedgerStoreError(
                      "An identical live memory fact already exists for this key.",
                      409,
                      "same"
                    )
                  )
                }
                liveRows.push(row)
              }
            }

            const sequence = eventRows.length
            const previousDigest =
              sequence > 0 ? eventRows[sequence - 1]!.digest : MEMORY_GENESIS_DIGEST
            const contentDigest = computeMemoryContentDigest({
              key: w.key,
              text: w.text,
              sourceRef: w.sourceRef,
              ...(w.predicate !== undefined ? { predicate: w.predicate } : {})
            })
            const digest = computeMemoryEventDigest({
              accountId,
              sequence,
              op: "remember",
              scope: input.scope,
              ownerKey: w.ownerKey,
              key: w.key,
              reason: "none",
              sourceKind: w.sourceKind,
              sourceRef: w.sourceRef,
              validFromMs: w.validFromMs,
              validUntilMs: w.validUntilMs,
              contentDigest,
              previousDigest,
              createdMs: w.nowMs
            })

            const version = maxVersion + 1
            const factId = makeMemoryFactId({
              accountId,
              scope: input.scope,
              ownerKey: w.ownerKey,
              key: w.key,
              version,
              eventSeq: sequence
            })

            const encEventText = yield* encryptMemoryText(encryptionService, encryptAtRest, {
              accountId,
              scope: input.scope,
              ownerKey: w.ownerKey,
              recordId: makeMemoryEventRecordId(input.scope, w.ownerKey, sequence),
              plaintext: w.text,
              subPurpose: "event_text"
            })
            const encFactText = yield* encryptMemoryText(encryptionService, encryptAtRest, {
              accountId,
              scope: input.scope,
              ownerKey: w.ownerKey,
              recordId: factId,
              plaintext: w.text,
              subPurpose: "fact_text"
            })

            const provenance = pickOptionalProvenance(input)
            const storedEventText = packStoredMemoryText(encEventText.value, w.predicate)
            const storedFactText = packStoredMemoryText(encFactText.value, w.predicate)

            yield* upsertCatalogRow(
              db,
              memoryEventsTable,
              {
                accountId,
                sequence,
                op: "remember",
                scope: input.scope,
                ownerKey: w.ownerKey,
                key: w.key,
                text: storedEventText,
                redacted: false,
                reason: "none",
                sourceKind: w.sourceKind,
                sourceRef: w.sourceRef,
                ...provenance,
                validFromMs: w.validFromMs,
                validUntilMs: w.validUntilMs,
                contentDigest,
                previousDigest,
                digest,
                createdMs: w.nowMs
              },
              w.nowMs
            ).pipe(Effect.mapError(mapDbMemoryErr))

            const isConflict = liveRows.length > 0
            const conflictingFactIds: Array<string> = []
            if (isConflict) {
              for (const lf of liveRows) {
                if (lf.state !== "conflict") {
                  yield* upsertCatalogRow(
                    db,
                    memoryFactsTable,
                    { ...lf, state: "conflict", updatedMs: w.nowMs },
                    w.nowMs
                  ).pipe(Effect.mapError(mapDbMemoryErr))
                }
                conflictingFactIds.push(lf.factId)
              }
            }

            const newState: MemoryFactRecord["state"] = isConflict ? "conflict" : "current"
            yield* upsertCatalogRow(
              db,
              memoryFactsTable,
              {
                factId,
                accountId,
                scope: input.scope,
                ownerKey: w.ownerKey,
                key: w.key,
                version,
                text: storedFactText,
                state: newState,
                reason: "none",
                eventSeq: sequence,
                sourceKind: w.sourceKind,
                sourceRef: w.sourceRef,
                ...provenance,
                validFromMs: w.validFromMs,
                validUntilMs: w.validUntilMs,
                createdMs: w.nowMs,
                updatedMs: w.nowMs
              },
              w.nowMs
            ).pipe(Effect.mapError(mapDbMemoryErr))

            if (isConflict) conflictingFactIds.push(factId)

            const eventOut: MemoryEventRecord = {
              accountId,
              sequence,
              op: "remember",
              scope: input.scope,
              ownerKey: w.ownerKey,
              key: w.key,
              text: w.text,
              redacted: false,
              reason: "none",
              sourceKind: w.sourceKind,
              sourceRef: w.sourceRef,
              ...provenance,
              ...(w.predicate !== undefined ? { predicate: w.predicate } : {}),
              validFromMs: w.validFromMs,
              validUntilMs: w.validUntilMs,
              contentDigest,
              previousDigest,
              digest,
              createdMs: w.nowMs
            }

            const factOut: MemoryFactRecord = {
              factId,
              accountId,
              scope: input.scope,
              ownerKey: w.ownerKey,
              key: w.key,
              version,
              text: w.text,
              state: newState,
              reason: "none",
              eventSeq: sequence,
              sourceKind: w.sourceKind,
              sourceRef: w.sourceRef,
              ...provenance,
              ...(w.predicate !== undefined ? { predicate: w.predicate } : {}),
              validFromMs: w.validFromMs,
              validUntilMs: w.validUntilMs,
              createdMs: w.nowMs,
              updatedMs: w.nowMs
            }

            return {
              ok: true as const,
              op: "remember" as const,
              fact: factOut,
              event: eventOut,
              conflict: isConflict,
              conflictingFactIds,
              supersededFactIds: [],
              digestPrefix: digest.slice(0, 12)
            }
          })
        )
        .pipe(
          Effect.mapError((err) =>
            err instanceof MemoryLedgerStoreError ? err : mapDbMemoryErr(err)
          )
        )
    })

  const reviseFact = (
    accountId: string,
    input: ReviseMemoryFactRequest
  ): Effect.Effect<MemoryWriteReceipt, MemoryLedgerStoreError> =>
    Effect.gen(function* () {
      const w = yield* validateMemoryWriteInput(accountId, input)
      return yield* db
        .transaction(
          Effect.gen(function* () {
            const eventRows = yield* loadEventsInScope(accountId, input.scope, w.ownerKey)
            const decryptedEvents = yield* decryptEventsForChain(accountId, eventRows)
            const preCheck = verifyMemoryEventChain(input.scope, w.ownerKey, decryptedEvents)
            if (!preCheck.ok) {
              return yield* Effect.fail(
                new MemoryLedgerStoreError(
                  preCheck.reason ?? "Memory ledger chain integrity check failed.",
                  409,
                  "log_integrity"
                )
              )
            }

            const slotRows = yield* loadSlotFacts(accountId, input.scope, w.ownerKey, w.key)
            const slotRecords = decodeFactRowsWithSupersededLinks(slotRows)
            let maxVersion = 0
            const livePairs: Array<{
              readonly row: MemoryFactRowDoc
              readonly rec: MemoryFactRecord
            }> = []
            for (let idx = 0; idx < slotRows.length; idx += 1) {
              const row = slotRows[idx]!
              const rec = slotRecords[idx]!
              if (row.version > maxVersion) maxVersion = row.version
              if (row.state === "current" || row.state === "conflict") {
                livePairs.push({ row, rec })
              }
            }
            if (livePairs.length === 0) {
              return yield* Effect.fail(
                new MemoryLedgerStoreError(
                  `Live memory fact "${w.key}" not found.`,
                  404,
                  "not_found"
                )
              )
            }

            const hasConflict = livePairs.some((p) => p.row.state === "conflict")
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
              for (const p of livePairs) {
                if (p.row.state === "current") {
                  const plain = yield* decryptFactRecord(accountId, p.rec)
                  const predicateChanged =
                    (w.predicate !== undefined || plain.predicate !== undefined) &&
                    JSON.stringify(w.predicate ?? null) !== JSON.stringify(plain.predicate ?? null)
                  if (plain.text === w.text && !predicateChanged) {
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

            const sequence = eventRows.length
            const previousDigest =
              sequence > 0 ? eventRows[sequence - 1]!.digest : MEMORY_GENESIS_DIGEST
            const contentDigest = computeMemoryContentDigest({
              key: w.key,
              text: w.text,
              sourceRef: w.sourceRef,
              ...(w.predicate !== undefined ? { predicate: w.predicate } : {})
            })
            const digest = computeMemoryEventDigest({
              accountId,
              sequence,
              op: "revise",
              scope: input.scope,
              ownerKey: w.ownerKey,
              key: w.key,
              reason: input.reason,
              sourceKind: w.sourceKind,
              sourceRef: w.sourceRef,
              validFromMs: w.validFromMs,
              validUntilMs: w.validUntilMs,
              contentDigest,
              previousDigest,
              createdMs: w.nowMs
            })

            const version = maxVersion + 1
            const factId = makeMemoryFactId({
              accountId,
              scope: input.scope,
              ownerKey: w.ownerKey,
              key: w.key,
              version,
              eventSeq: sequence
            })

            const encEventText = yield* encryptMemoryText(encryptionService, encryptAtRest, {
              accountId,
              scope: input.scope,
              ownerKey: w.ownerKey,
              recordId: makeMemoryEventRecordId(input.scope, w.ownerKey, sequence),
              plaintext: w.text,
              subPurpose: "event_text"
            })
            const encFactText = yield* encryptMemoryText(encryptionService, encryptAtRest, {
              accountId,
              scope: input.scope,
              ownerKey: w.ownerKey,
              recordId: factId,
              plaintext: w.text,
              subPurpose: "fact_text"
            })

            const provenance = pickOptionalProvenance(input)
            const storedEventText = packStoredMemoryText(encEventText.value, w.predicate)
            const storedFactText = packStoredMemoryText(encFactText.value, w.predicate)

            yield* upsertCatalogRow(
              db,
              memoryEventsTable,
              {
                accountId,
                sequence,
                op: "revise",
                scope: input.scope,
                ownerKey: w.ownerKey,
                key: w.key,
                text: storedEventText,
                redacted: false,
                reason: input.reason,
                sourceKind: w.sourceKind,
                sourceRef: w.sourceRef,
                ...provenance,
                validFromMs: w.validFromMs,
                validUntilMs: w.validUntilMs,
                contentDigest,
                previousDigest,
                digest,
                createdMs: w.nowMs
              },
              w.nowMs
            ).pipe(Effect.mapError(mapDbMemoryErr))

            const supersededFactIds: Array<string> = []
            for (const p of livePairs) {
              yield* upsertCatalogRow(
                db,
                memoryFactsTable,
                {
                  ...p.row,
                  state: "superseded",
                  supersededBySeq: sequence,
                  updatedMs: w.nowMs
                },
                w.nowMs
              ).pipe(Effect.mapError(mapDbMemoryErr))
              supersededFactIds.push(p.row.factId)
            }

            yield* upsertCatalogRow(
              db,
              memoryFactsTable,
              {
                factId,
                accountId,
                scope: input.scope,
                ownerKey: w.ownerKey,
                key: w.key,
                version,
                text: storedFactText,
                state: "current",
                reason: input.reason,
                eventSeq: sequence,
                sourceKind: w.sourceKind,
                sourceRef: w.sourceRef,
                ...provenance,
                validFromMs: w.validFromMs,
                validUntilMs: w.validUntilMs,
                createdMs: w.nowMs,
                updatedMs: w.nowMs
              },
              w.nowMs
            ).pipe(Effect.mapError(mapDbMemoryErr))

            const eventOut: MemoryEventRecord = {
              accountId,
              sequence,
              op: "revise",
              scope: input.scope,
              ownerKey: w.ownerKey,
              key: w.key,
              text: w.text,
              redacted: false,
              reason: input.reason,
              sourceKind: w.sourceKind,
              sourceRef: w.sourceRef,
              ...provenance,
              ...(w.predicate !== undefined ? { predicate: w.predicate } : {}),
              validFromMs: w.validFromMs,
              validUntilMs: w.validUntilMs,
              contentDigest,
              previousDigest,
              digest,
              createdMs: w.nowMs
            }

            const factOut: MemoryFactRecord = {
              factId,
              accountId,
              scope: input.scope,
              ownerKey: w.ownerKey,
              key: w.key,
              version,
              text: w.text,
              state: "current",
              reason: input.reason,
              eventSeq: sequence,
              sourceKind: w.sourceKind,
              sourceRef: w.sourceRef,
              ...provenance,
              ...(w.predicate !== undefined ? { predicate: w.predicate } : {}),
              validFromMs: w.validFromMs,
              validUntilMs: w.validUntilMs,
              createdMs: w.nowMs,
              updatedMs: w.nowMs
            }

            return {
              ok: true as const,
              op: "revise" as const,
              fact: factOut,
              event: eventOut,
              conflict: false,
              conflictingFactIds: [],
              supersededFactIds,
              digestPrefix: digest.slice(0, 12)
            }
          })
        )
        .pipe(
          Effect.mapError((err) =>
            err instanceof MemoryLedgerStoreError ? err : mapDbMemoryErr(err)
          )
        )
    })

  const forgetFact = (
    accountId: string,
    input: ForgetMemoryFactRequest
  ): Effect.Effect<MemoryForgetReceipt, MemoryLedgerStoreError> =>
    Effect.gen(function* () {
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

      return yield* db
        .transaction(
          Effect.gen(function* () {
            const eventRows = yield* loadEventsInScope(accountId, input.scope, ownerRes.ownerKey)
            const decryptedEvents = yield* decryptEventsForChain(accountId, eventRows)
            const preCheck = verifyMemoryEventChain(
              input.scope,
              ownerRes.ownerKey,
              decryptedEvents
            )
            if (!preCheck.ok) {
              return yield* Effect.fail(
                new MemoryLedgerStoreError(
                  preCheck.reason ?? "Memory ledger chain integrity check failed.",
                  409,
                  "log_integrity"
                )
              )
            }

            const slotRows = yield* loadSlotFacts(
              accountId,
              input.scope,
              ownerRes.ownerKey,
              keyRes.key
            )
            const hasLive = slotRows.some(
              (f) => f.state === "current" || f.state === "conflict"
            )
            if (!hasLive) {
              return yield* Effect.fail(
                new MemoryLedgerStoreError(
                  `Live memory fact "${keyRes.key}" not found.`,
                  404,
                  "not_found"
                )
              )
            }

            const sequence = eventRows.length
            const previousDigest =
              sequence > 0 ? eventRows[sequence - 1]!.digest : MEMORY_GENESIS_DIGEST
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

            const provenance = pickOptionalProvenance(input)
            yield* upsertCatalogRow(
              db,
              memoryEventsTable,
              {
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
                ...provenance,
                validFromMs,
                validUntilMs,
                contentDigest,
                previousDigest,
                digest,
                createdMs: nowMs
              },
              nowMs
            ).pipe(Effect.mapError(mapDbMemoryErr))

            let redactedEventCount = 0
            for (const prev of eventRows) {
              if (prev.op !== "forget" && prev.key === keyRes.key) {
                if (!prev.redacted || prev.text !== "") {
                  yield* upsertCatalogRow(
                    db,
                    memoryEventsTable,
                    { ...prev, text: "", redacted: true },
                    nowMs
                  ).pipe(Effect.mapError(mapDbMemoryErr))
                }
                redactedEventCount += 1
              }
            }

            for (const factRow of slotRows) {
              const wasLive = factRow.state === "current" || factRow.state === "conflict"
              yield* upsertCatalogRow(
                db,
                memoryFactsTable,
                {
                  ...factRow,
                  text: "",
                  state: "forgotten",
                  ...(wasLive ? { supersededBySeq: sequence } : {}),
                  updatedMs: nowMs
                },
                nowMs
              ).pipe(Effect.mapError(mapDbMemoryErr))
            }

            const postRows = yield* loadEventsInScope(accountId, input.scope, ownerRes.ownerKey)
            const postEvents = yield* decryptEventsForChain(accountId, postRows)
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

            const forgetEventOut: MemoryEventRecord = {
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
              ...provenance,
              validFromMs,
              validUntilMs,
              contentDigest,
              previousDigest,
              digest,
              createdMs: nowMs
            }

            return {
              ok: true as const,
              op: "forget" as const,
              scope: input.scope,
              ownerKey: ownerRes.ownerKey,
              key: keyRes.key,
              event: forgetEventOut,
              redactedEventCount,
              forgottenFactCount: slotRows.length,
              chainVerified: true,
              digestPrefix: digest.slice(0, 12)
            }
          })
        )
        .pipe(
          Effect.mapError((err) =>
            err instanceof MemoryLedgerStoreError ? err : mapDbMemoryErr(err)
          )
        )
    })

  const searchFacts = (
    accountId: string,
    input?: {
      readonly scope?: MemoryScope | undefined
      readonly ownerKey?: string | undefined
      readonly scopes?: ReadonlyArray<MemoryScopeTarget> | undefined
      readonly query?: string | undefined
      readonly turnContext?: MemoryTurnContextDescriptor | undefined
      readonly nowMs?: number | undefined
      readonly limit?: number | undefined
    }
  ): Effect.Effect<MemorySearchResult, MemoryLedgerStoreError> =>
    Effect.gen(function* () {
      const nowMs = resolveNowMs(input?.nowMs)
      const allAccountRows = yield* selectDecodedRows<MemoryFactRowDoc>(
        db,
        memoryFactsTable,
        `WHERE ${q("account_id")} = ?`,
        [accountId]
      ).pipe(Effect.mapError(mapDbMemoryErr))

      const allRecords = decodeFactRowsWithSupersededLinks(allAccountRows)

      let filtered: Array<MemoryFactRecord>
      if (input?.scopes !== undefined && input.scopes.length > 0) {
        const targetSet = new Set(
          input.scopes
            .map((s) => ({ scope: s.scope, ownerKey: s.ownerKey.trim() }))
            .filter((s) => s.ownerKey.length > 0)
            .map((s) => `${s.scope}\0${s.ownerKey}`)
        )
        filtered = allRecords.filter(
          (f) =>
            (f.state === "current" || f.state === "conflict") &&
            targetSet.has(`${f.scope}\0${f.ownerKey}`)
        )
      } else {
        const cleanOwner = (input?.ownerKey ?? "").trim()
        const effectiveOwner =
          cleanOwner.length > 0 ? cleanOwner : input?.scope === "user" ? accountId : ""
        filtered = allRecords.filter((f) => {
          if (f.state !== "current" && f.state !== "conflict") return false
          if (input?.scope !== undefined && f.scope !== input.scope) return false
          if (effectiveOwner.length > 0 && f.ownerKey !== effectiveOwner) return false
          return true
        })
      }

      const decryptedFiltered = yield* Effect.forEach(filtered, (f) =>
        decryptFactRecord(accountId, f)
      )
      const activeFacts = decryptedFiltered.filter((f) => isFactActiveAt(f, nowMs))
      const scopedActiveFacts =
        input?.turnContext !== undefined
          ? filterMemoryFactsByPredicate(activeFacts, input.turnContext)
          : activeFacts
      const { conflicts, conflictKeys } = groupMemoryConflicts(decryptedFiltered)
      const ranked = rankMemoryFacts(scopedActiveFacts, input?.query, input?.limit)

      return {
        facts: ranked.map((r) => ({ fact: r.fact, score: r.score })),
        conflicts: [...conflicts],
        conflictKeys: [...conflictKeys],
        totalActive: scopedActiveFacts.length
      }
    })

  const verifyChain = (
    accountId: string,
    input: { readonly scope: MemoryScope; readonly ownerKey?: string | undefined }
  ): Effect.Effect<MemoryChainVerification, MemoryLedgerStoreError> =>
    Effect.gen(function* () {
      const ownerRes = resolveMemoryOwnerKey(accountId, input.scope, input.ownerKey)
      if (!ownerRes.ok) {
        return yield* Effect.fail(
          new MemoryLedgerStoreError(ownerRes.reason, 400, "invalid_owner_key")
        )
      }
      const eventRows = yield* loadEventsInScope(accountId, input.scope, ownerRes.ownerKey)
      const decryptedEvents = yield* decryptEventsForChain(accountId, eventRows)
      const check = verifyMemoryEventChain(input.scope, ownerRes.ownerKey, decryptedEvents)
      if (!check.ok) return check

      const forgottenRows = yield* selectDecodedRows<MemoryFactRowDoc>(
        db,
        memoryFactsTable,
        `WHERE ${q("account_id")} = ? AND ${q("scope")} = ? AND ${q("owner_key")} = ? AND ${q("state")} = ?`,
        [accountId, input.scope, ownerRes.ownerKey, "forgotten"]
      ).pipe(Effect.mapError(mapDbMemoryErr))

      for (const f of forgottenRows) {
        if (f.text !== "") {
          return {
            ok: false,
            status: "exposed" as const,
            index: f.eventSeq,
            checkedCount: eventRows.length,
            redactedCount: check.redactedCount,
            headDigest: check.headDigest,
            scope: input.scope,
            ownerKey: ownerRes.ownerKey,
            reason: `Forgotten memory fact "${f.key}" (v${f.version}) still contains readable text.`
          }
        }
      }

      return check
    })

  const getRawStoredForInspection = (
    accountId: string,
    input: { readonly scope: MemoryScope; readonly ownerKey?: string | undefined }
  ): Effect.Effect<{
    readonly events: ReadonlyArray<MemoryEventRecord>
    readonly facts: ReadonlyArray<MemoryFactRecord>
  }> =>
    Effect.gen(function* () {
      const ownerRes = resolveMemoryOwnerKey(accountId, input.scope, input.ownerKey)
      if (!ownerRes.ok) return { events: [], facts: [] }
      const eventRows = yield* selectDecodedRows<MemoryEventRowDoc>(
        db,
        memoryEventsTable,
        `WHERE ${q("account_id")} = ? AND ${q("scope")} = ? AND ${q("owner_key")} = ? ORDER BY ${q("sequence")} ASC`,
        [accountId, input.scope, ownerRes.ownerKey]
      ).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<MemoryEventRowDoc>))

      const factRows = yield* selectDecodedRows<MemoryFactRowDoc>(
        db,
        memoryFactsTable,
        `WHERE ${q("account_id")} = ? AND ${q("scope")} = ? AND ${q("owner_key")} = ? ORDER BY ${q("version")} ASC`,
        [accountId, input.scope, ownerRes.ownerKey]
      ).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<MemoryFactRowDoc>))

      return {
        events: eventRows.map(decodeEventRowToRecord),
        facts: decodeFactRowsWithSupersededLinks(factRows)
      }
    })

  return {
    rememberFact,
    reviseFact,
    forgetFact,
    searchFacts,
    verifyChain,
    getRawStoredForInspection
  }
}
