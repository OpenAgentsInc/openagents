/**
 * Convex-backed `ExplorerLedgerServiceApi` adapter (`explorer:*Internal` via `ConvexAdminClient`)
 * with local read-through projection, TTL-throttled multi-replica hydration, and durable
 * persistence across `recordTransaction`, `ingestAttestations`, `changeDisclosure`, and
 * `recordRoyaltySweep` (`#15019` `EX-02`).
 */
import {
  computeExplorerPairKey,
  EXPLORER_TX_SCHEMA_V1,
  projectForPublicExplorer,
  type ExplorerConservation,
  type ExplorerDisclosureLevel,
  type ExplorerLegDirection,
  type ExplorerLegRole,
  type ExplorerLegStatus,
  type ExplorerPrimaryUnit,
  type ExplorerProofRef,
  type ExplorerRail,
  type ExplorerSealedMetaRecord,
  type ExplorerTransactionLeg,
  type ExplorerTransactionV1,
  type ExplorerTxFamily,
  type ExplorerTxKind,
  type ExplorerTxStatus,
  type ExplorerVerificationTier,
  type ExplorerWorkMetricValue,
  type RawExplorerTransactionInput
} from "@openagentsinc/shared/explorer.ts"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import type { ConvexAdminClientApi } from "../ConvexAdminClient.ts"
import {
  decryptSealedPayload,
  encryptSealedPayload,
  type ExplorerIngestionCursor,
  type ExplorerLedgerServiceApi,
  type ExplorerLedgerServiceOptions,
  type RecordExplorerTxOptions,
  type RecordExplorerTxResult
} from "./explorerLedgerTypes.ts"

const DEFAULT_SYNC_TTL_MS = 2_000
const COLD_BOOT_MAX_PAGES = 5
const SYNC_PAGE_LIMIT = 100

interface ConvexExplorerTxRow {
  readonly txId: string
  readonly settlementAnchorKey: string
  readonly parentTxId: string | null
  readonly family: ExplorerTxFamily
  readonly txKind: ExplorerTxKind
  readonly status: ExplorerTxStatus
  readonly rail: ExplorerRail
  readonly primaryUnit: ExplorerPrimaryUnit
  readonly realBitcoinMoved: boolean
  readonly verificationTier: ExplorerVerificationTier
  readonly disclosureLevel: ExplorerDisclosureLevel
  readonly isPublicRowVisible: boolean
  readonly primaryPayerActorKey: string
  readonly primaryPayeeActorKey: string
  readonly legCount: number
  readonly primaryArtifactKey: string | null
  readonly artifactLabel: string | null
  readonly workKind: string
  readonly summary: string
  readonly amountBand: string | null
  readonly grossSats: number | null
  readonly grossMsat: number | null
  readonly feeSats: number | null
  readonly grossUsdMicros: number | null
  readonly conservationVerified: boolean
  readonly conservationJson: string | null
  readonly workMetricsJson: string | null
  readonly proofsJson: string
  readonly ingestionSources: ReadonlyArray<string>
  readonly createdAtMs: number
  readonly settledAtMs: number
  readonly updatedAtMs: number
}

interface ConvexExplorerLegRow {
  readonly legId: string
  readonly txId: string
  readonly legIdx: number
  readonly family: ExplorerTxFamily
  readonly txKind: ExplorerTxKind
  readonly rail: ExplorerRail
  readonly realBitcoinMoved: boolean
  readonly legDisclosureLevel: ExplorerDisclosureLevel
  readonly isPublicRowVisible: boolean
  readonly direction: ExplorerLegDirection
  readonly actorKey: string
  readonly counterpartyActorKey: string | null
  readonly pairKey: string | null
  readonly role: ExplorerLegRole
  readonly shareBps: number
  readonly amountBand: string | null
  readonly amountSats: number | null
  readonly amountMsat: number | null
  readonly amountUsdMicros: number | null
  readonly status: ExplorerLegStatus
  readonly workKind: string
  readonly artifactKey: string | null
  readonly memo: string | null
  readonly settledAtMs: number
}

interface ConvexExplorerTxWithLegs {
  readonly tx: ConvexExplorerTxRow
  readonly legs: ReadonlyArray<ConvexExplorerLegRow>
}

interface ConvexSealedMetaRow {
  readonly metaId: string
  readonly txId: string
  readonly settlementAnchorKey: string
  readonly ownerActorKey: string
  readonly ownerAccountId: string | null
  readonly ownerPubkeyHex: string | null
  readonly blindSaltHex: string
  readonly sealedPayloadCiphertext: string
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

const parseJsonSafe = <T>(raw: string | null | undefined): T | null => {
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

const reconstructPublicTxFromConvexRow = (
  row: ConvexExplorerTxWithLegs
): {
  readonly tx: ExplorerTransactionV1
  readonly updatedAtMs: number
  readonly ingestionSources: ReadonlyArray<string>
} => {
  const txRow = row.tx
  const conservation = parseJsonSafe<ExplorerConservation>(txRow.conservationJson)
  const workMetrics = parseJsonSafe<Readonly<Record<string, ExplorerWorkMetricValue>>>(
    txRow.workMetricsJson
  )
  const proofs = parseJsonSafe<ReadonlyArray<ExplorerProofRef>>(txRow.proofsJson) ?? []
  const legs: ReadonlyArray<ExplorerTransactionLeg> = [...row.legs]
    .sort((a, b) => a.legIdx - b.legIdx)
    .map((leg) => ({
      legIdx: leg.legIdx,
      direction: leg.direction,
      legDisclosureLevel: leg.legDisclosureLevel,
      actorKey: leg.actorKey,
      counterpartyActorKey: leg.counterpartyActorKey,
      role: leg.role,
      shareBps: leg.shareBps,
      amountBand: leg.amountBand,
      amountMsat: leg.amountMsat,
      amountSats: leg.amountSats,
      amountUsdMicros: leg.amountUsdMicros,
      status: leg.status,
      workKind: leg.workKind,
      artifactKey: leg.artifactKey,
      memo: leg.memo
    }))

  const tx: ExplorerTransactionV1 = {
    schema: EXPLORER_TX_SCHEMA_V1,
    txId: txRow.txId,
    settlementAnchorKey: txRow.settlementAnchorKey,
    parentTxId: txRow.parentTxId,
    family: txRow.family,
    txKind: txRow.txKind,
    status: txRow.status,
    rail: txRow.rail,
    primaryUnit: txRow.primaryUnit,
    realBitcoinMoved: txRow.realBitcoinMoved,
    verificationTier: txRow.verificationTier,
    disclosureLevel: txRow.disclosureLevel,
    isPublicRowVisible: txRow.isPublicRowVisible,
    createdAtMs: txRow.createdAtMs,
    settledAtMs: txRow.settledAtMs,
    summary: txRow.summary,
    amountBand: txRow.amountBand,
    conservationVerified: txRow.conservationVerified,
    conservation,
    work: {
      workKind: txRow.workKind,
      primaryArtifactKey: txRow.primaryArtifactKey,
      artifactLabel: txRow.artifactLabel,
      ...(workMetrics ? { metrics: workMetrics } : {})
    },
    legs,
    proofs
  }

  return {
    tx,
    updatedAtMs: txRow.updatedAtMs,
    ingestionSources: txRow.ingestionSources
  }
}

export const makeExplorerLedgerConvex = (
  convex: ConvexAdminClientApi,
  mirror: ExplorerLedgerServiceApi,
  options: ExplorerLedgerServiceOptions = {}
): ExplorerLedgerServiceApi => {
  const sealSecret = options.sealEncryptionSecret ?? "openagents-explorer-seal-key-v1"
  const syncTtlMs = options.convexSyncTtlMs ?? DEFAULT_SYNC_TTL_MS

  let hasCompletedInitialSync = false
  let lastSyncCompletedAtMs = 0
  let inFlightSync: Deferred.Deferred<void> | null = null

  const buildEnvelopeRows = (
    tx: ExplorerTransactionV1,
    opts: {
      readonly ingestionSource: string
      readonly updatedAtMs: number
      readonly sealedMeta?: ExplorerSealedMetaRecord | null | undefined
      readonly ownerAccountId?: string | null | undefined
      readonly ownerPubkeyHex?: string | null | undefined
    }
  ): {
    readonly txRow: ConvexExplorerTxRow
    readonly legRows: ReadonlyArray<ConvexExplorerLegRow>
    readonly sealedMetaRows: ReadonlyArray<ConvexSealedMetaRow>
  } => {
    const debitLeg = tx.legs.find((l) => l.direction === "debit")
    const creditLeg = tx.legs.find((l) => l.direction === "credit")
    const txRow: ConvexExplorerTxRow = {
      txId: tx.txId,
      settlementAnchorKey: tx.settlementAnchorKey,
      parentTxId: tx.parentTxId,
      family: tx.family,
      txKind: tx.txKind,
      status: tx.status,
      rail: tx.rail,
      primaryUnit: tx.primaryUnit,
      realBitcoinMoved: tx.realBitcoinMoved,
      verificationTier: tx.verificationTier,
      disclosureLevel: tx.disclosureLevel,
      isPublicRowVisible: tx.isPublicRowVisible,
      primaryPayerActorKey: debitLeg?.actorKey ?? "redacted",
      primaryPayeeActorKey: creditLeg?.actorKey ?? "redacted",
      legCount: tx.legs.length,
      primaryArtifactKey: tx.work?.primaryArtifactKey ?? null,
      artifactLabel: tx.work?.artifactLabel ?? null,
      workKind: tx.work?.workKind ?? "transfer",
      summary: tx.summary,
      amountBand: tx.amountBand,
      grossSats: tx.conservation ? Math.floor(tx.conservation.grossInMsat / 1000) : null,
      grossMsat: tx.conservation ? tx.conservation.grossInMsat : null,
      feeSats: tx.conservation ? Math.floor(tx.conservation.feeMsat / 1000) : null,
      grossUsdMicros: tx.conservation ? tx.conservation.grossInUsdMicros : null,
      conservationVerified: tx.conservationVerified,
      conservationJson: tx.conservation ? JSON.stringify(tx.conservation) : null,
      workMetricsJson: tx.work?.metrics ? JSON.stringify(tx.work.metrics) : null,
      proofsJson: JSON.stringify(tx.proofs),
      ingestionSources: [opts.ingestionSource],
      createdAtMs: tx.createdAtMs,
      settledAtMs: tx.settledAtMs,
      updatedAtMs: opts.updatedAtMs
    }
    const legRows: ReadonlyArray<ConvexExplorerLegRow> = tx.legs.map((leg) => ({
      legId: `${tx.txId}:${leg.legIdx}`,
      txId: tx.txId,
      legIdx: leg.legIdx,
      family: tx.family,
      txKind: tx.txKind,
      rail: tx.rail,
      realBitcoinMoved: tx.realBitcoinMoved,
      legDisclosureLevel: leg.legDisclosureLevel,
      isPublicRowVisible: tx.isPublicRowVisible,
      direction: leg.direction,
      actorKey: leg.actorKey,
      counterpartyActorKey: leg.counterpartyActorKey,
      pairKey: computeExplorerPairKey(leg.actorKey, leg.counterpartyActorKey),
      role: leg.role,
      shareBps: leg.shareBps,
      amountBand: leg.amountBand,
      amountSats: leg.amountSats,
      amountMsat: leg.amountMsat,
      amountUsdMicros: leg.amountUsdMicros,
      status: leg.status,
      workKind: leg.workKind,
      artifactKey: leg.artifactKey,
      memo: leg.memo,
      settledAtMs: tx.settledAtMs
    }))

    const sealedMeta = opts.sealedMeta ?? null
    const sealedMetaRows: ReadonlyArray<ConvexSealedMetaRow> =
      sealedMeta !== null
        ? [
            {
              metaId: `${tx.txId}:${opts.ownerAccountId ?? opts.ownerPubkeyHex ?? "owner"}`,
              txId: tx.txId,
              settlementAnchorKey: tx.settlementAnchorKey,
              ownerActorKey: sealedMeta.rawActorKeys[0] ?? "owner",
              ownerAccountId: opts.ownerAccountId ?? null,
              ownerPubkeyHex: opts.ownerPubkeyHex?.toLowerCase() ?? null,
              blindSaltHex: sealedMeta.blindSaltHex,
              sealedPayloadCiphertext: encryptSealedPayload(sealSecret, sealedMeta),
              createdAtMs: tx.createdAtMs,
              updatedAtMs: opts.updatedAtMs
            }
          ]
        : []

    return { txRow, legRows, sealedMetaRows }
  }

  const persistEnvelopeToConvex = (
    tx: ExplorerTransactionV1,
    opts: {
      readonly ingestionSource: string
      readonly updatedAtMs: number
      readonly sealedMeta?: ExplorerSealedMetaRecord | null | undefined
      readonly ownerAccountId?: string | null | undefined
      readonly ownerPubkeyHex?: string | null | undefined
    }
  ): Effect.Effect<void> => {
    const { legRows, sealedMetaRows, txRow } = buildEnvelopeRows(tx, opts)
    return convex
      .mutation("explorer:upsertEnvelopeInternal", {
        txRow,
        legRows,
        sealedMetaRows,
        actorRows: [],
        rollupDeltas: []
      })
      .pipe(
        Effect.asVoid,
        Effect.catch((err) =>
          Effect.logWarning("Explorer Convex upsertEnvelopeInternal failed", {
            txId: tx.txId,
            settlementAnchorKey: tx.settlementAnchorKey,
            ingestionSource: opts.ingestionSource,
            error: String(err)
          })
        )
      )
  }

  const persistTxToConvex = (
    res: RecordExplorerTxResult,
    raw: RawExplorerTransactionInput,
    opts?: RecordExplorerTxOptions
  ): Effect.Effect<void> => {
    const projected = projectForPublicExplorer(raw, {
      blindSaltSecret: options.blindSaltSecret
    })
    return persistEnvelopeToConvex(res.tx, {
      ingestionSource: opts?.ingestionSource ?? "gateway_convex",
      updatedAtMs: opts?.nowMs ?? res.tx.settledAtMs,
      sealedMeta: projected.sealedMeta,
      ownerAccountId: opts?.ownerAccountId ?? null,
      ownerPubkeyHex: opts?.ownerPubkeyHex ?? null
    })
  }

  const hydrateConvexRows = (rows: ReadonlyArray<ConvexExplorerTxWithLegs>): void => {
    for (const row of rows) {
      const reconstructed = reconstructPublicTxFromConvexRow(row)
      mirror.hydratePublicTransaction(reconstructed.tx, {
        updatedAtMs: reconstructed.updatedAtMs,
        ingestionSources: reconstructed.ingestionSources
      })
    }
  }

  const runSyncFromConvex = (): Effect.Effect<void> =>
    Effect.gen(function* () {
      const isColdBoot = !hasCompletedInitialSync
      const maxPages = isColdBoot ? COLD_BOOT_MAX_PAGES : 1
      let beforeSettledAtMs: number | undefined = undefined

      for (let pageIdx = 0; pageIdx < maxPages; pageIdx += 1) {
        const page: ReadonlyArray<ConvexExplorerTxWithLegs> = yield* convex.query<
          ReadonlyArray<ConvexExplorerTxWithLegs>
        >("explorer:listPublicTransactionsInternal", {
          limit: SYNC_PAGE_LIMIT,
          includeUnconfirmed: true,
          ...(beforeSettledAtMs !== undefined ? { beforeSettledAtMs } : {})
        })
        hydrateConvexRows(page)
        if (page.length < SYNC_PAGE_LIMIT) {
          break
        }
        const last: ConvexExplorerTxWithLegs | undefined = page[page.length - 1]
        if (!last || (beforeSettledAtMs !== undefined && last.tx.settledAtMs >= beforeSettledAtMs)) {
          break
        }
        beforeSettledAtMs = last.tx.settledAtMs
      }

      hasCompletedInitialSync = true
      lastSyncCompletedAtMs = Date.now()
    }).pipe(
      Effect.catch((err) => {
        lastSyncCompletedAtMs = Date.now()
        return Effect.logWarning("Explorer Convex sync failed; serving local mirror state", {
          error: String(err)
        })
      })
    )

  const ensureSyncedFromConvex = (): Effect.Effect<void> =>
    Effect.gen(function* () {
      const nowMs = Date.now()
      if (hasCompletedInitialSync && nowMs - lastSyncCompletedAtMs < syncTtlMs) {
        return
      }
      if (inFlightSync !== null) {
        yield* Deferred.await(inFlightSync)
        return
      }
      const deferred = yield* Deferred.make<void>()
      inFlightSync = deferred
      yield* runSyncFromConvex().pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            inFlightSync = null
            return Deferred.succeed(deferred, undefined).pipe(Effect.asVoid)
          })
        )
      )
    })

  const fetchAndHydrateByTxId = (
    txId: string,
    includeUnconfirmed?: boolean
  ): Effect.Effect<ExplorerTransactionV1 | null> =>
    Effect.gen(function* () {
      const found = yield* convex
        .query<ConvexExplorerTxWithLegs | null>("explorer:getPublicTransactionInternal", {
          txId: txId.trim(),
          includeUnconfirmed: includeUnconfirmed ?? true
        })
        .pipe(
          Effect.catch((err) =>
            Effect.logWarning("Explorer Convex getPublicTransactionInternal failed", {
              txId,
              error: String(err)
            }).pipe(Effect.as(null))
          )
        )
      if (found === null) return null
      const reconstructed = reconstructPublicTxFromConvexRow(found)
      mirror.hydratePublicTransaction(reconstructed.tx, {
        updatedAtMs: reconstructed.updatedAtMs,
        ingestionSources: reconstructed.ingestionSources
      })
      return reconstructed.tx
    })

  return {
    ...mirror,
    mode: "convex",

    recordTransaction: (raw, opts) =>
      Effect.gen(function* () {
        const res = yield* mirror.recordTransaction(raw, opts)
        yield* persistTxToConvex(res, raw, opts)
        return res
      }),

    ingestAttestations: (attestations, opts) =>
      Effect.gen(function* () {
        const res = yield* mirror.ingestAttestations(attestations, opts)
        const ingestionSource = opts?.ingestionSource ?? "http_ingest_v1"
        const attByAnchor = new Map(attestations.map((a) => [a.settlementAnchorKey, a]))

        for (const item of res.results) {
          const matchingAtt = attByAnchor.get(item.settlementAnchorKey)
          const reporterPk =
            matchingAtt?.reporterPubkeyHex.trim().toLowerCase() ??
            opts?.authenticatedPubkeyHex?.trim().toLowerCase() ??
            null
          let tx = yield* mirror.getPublicTransaction(item.txId, { includeUnconfirmed: true })
          let sealedMeta: ExplorerSealedMetaRecord | null = null

          if (tx === null || item.disclosureLevel !== "L0_public_full") {
            const ownerEntries = yield* mirror.listOwnerTransactions({
              accountId: opts?.authenticatedAccountId ?? null,
              pubkeyHex: reporterPk,
              limit: 100
            })
            const owned = ownerEntries.find((entry) => entry.txId === item.txId)
            if (owned) {
              if (tx === null) tx = owned.publicTx
              sealedMeta = owned.unredacted
            }
          }

          if (tx !== null) {
            yield* persistEnvelopeToConvex(tx, {
              ingestionSource,
              updatedAtMs: opts?.nowMs ?? Math.max(tx.settledAtMs, Date.now()),
              sealedMeta,
              ownerAccountId: opts?.authenticatedAccountId ?? null,
              ownerPubkeyHex: reporterPk
            })
          }
        }
        return res
      }),

    changeDisclosure: (input) =>
      Effect.gen(function* () {
        const localBefore = yield* mirror.getPublicTransaction(input.change.txId, {
          includeUnconfirmed: true
        })
        if (localBefore === null) {
          yield* fetchAndHydrateByTxId(input.change.txId, true)
        }
        const updatedTx = yield* mirror.changeDisclosure(input)
        const ownerPk =
          input.pubkeyHex?.trim().toLowerCase() ??
          input.change.actorPubkeyHex?.trim().toLowerCase() ??
          null
        let sealedMeta: ExplorerSealedMetaRecord | null = null
        if (updatedTx.disclosureLevel !== "L0_public_full") {
          const ownerEntries = yield* mirror.listOwnerTransactions({
            accountId: input.accountId ?? null,
            pubkeyHex: ownerPk,
            limit: 100
          })
          sealedMeta = ownerEntries.find((e) => e.txId === updatedTx.txId)?.unredacted ?? null
        }
        yield* persistEnvelopeToConvex(updatedTx, {
          ingestionSource: "disclosure_change",
          updatedAtMs: Math.max(updatedTx.settledAtMs + 1, input.change.requestedAtMs),
          sealedMeta,
          ownerAccountId: input.accountId ?? null,
          ownerPubkeyHex: ownerPk
        })
        return updatedTx
      }),

    listTransactions: (query) =>
      ensureSyncedFromConvex().pipe(Effect.flatMap(() => mirror.listTransactions(query))),

    getPublicTransaction: (txId, opts) =>
      Effect.gen(function* () {
        const local = yield* mirror.getPublicTransaction(txId, opts)
        if (local !== null) return local
        const hydrated = yield* fetchAndHydrateByTxId(txId, opts?.includeUnconfirmed ?? true)
        if (hydrated === null) return null
        return yield* mirror.getPublicTransaction(txId, opts)
      }),

    getStats: (nowMs) => ensureSyncedFromConvex().pipe(Effect.flatMap(() => mirror.getStats(nowMs))),

    getGraph: (query) => ensureSyncedFromConvex().pipe(Effect.flatMap(() => mirror.getGraph(query))),

    getActor: (actorId, opts) =>
      ensureSyncedFromConvex().pipe(Effect.flatMap(() => mirror.getActor(actorId, opts))),

    getArtifact: (artifactKey) =>
      ensureSyncedFromConvex().pipe(Effect.flatMap(() => mirror.getArtifact(artifactKey))),

    listRollups: (query) =>
      ensureSyncedFromConvex().pipe(Effect.flatMap(() => mirror.listRollups(query))),

    accrueRoyaltyMsat: (input) =>
      Effect.gen(function* () {
        const entry = yield* mirror.accrueRoyaltyMsat(input)
        yield* convex
          .mutation("explorer:upsertRoyaltyLedgerInternal", {
            row: {
              authorPubkey: entry.authorPubkey,
              actorKey: entry.actorKey,
              heldMsat: entry.heldMsat,
              pendingSweepMsat: entry.pendingSweepMsat,
              lifetimeAccruedMsat: entry.lifetimeAccruedMsat,
              lifetimeSweptSats: entry.lifetimeSweptSats,
              sweptReplayKeysJson: JSON.stringify(entry.sweptReplayKeys),
              lastReceiptId: entry.lastReceiptId,
              lastSweepTxId: entry.lastSweepTxId,
              updatedAtMs: entry.updatedAtMs
            }
          })
          .pipe(
            Effect.catch((err) =>
              Effect.logWarning("Explorer Convex upsertRoyaltyLedgerInternal failed", {
                authorPubkey: entry.authorPubkey,
                error: String(err)
              }).pipe(Effect.as(entry))
            )
          )
        return entry
      }),

    recordRoyaltySweep: (input) =>
      Effect.gen(function* () {
        const res = yield* mirror.recordRoyaltySweep(input)
        yield* convex
          .mutation("explorer:upsertRoyaltyLedgerInternal", {
            row: {
              authorPubkey: res.ledger.authorPubkey,
              actorKey: res.ledger.actorKey,
              heldMsat: res.ledger.heldMsat,
              pendingSweepMsat: res.ledger.pendingSweepMsat,
              lifetimeAccruedMsat: res.ledger.lifetimeAccruedMsat,
              lifetimeSweptSats: res.ledger.lifetimeSweptSats,
              sweptReplayKeysJson: JSON.stringify(res.ledger.sweptReplayKeys),
              lastReceiptId: res.ledger.lastReceiptId,
              lastSweepTxId: res.ledger.lastSweepTxId,
              updatedAtMs: res.ledger.updatedAtMs
            }
          })
          .pipe(
            Effect.catch((err) =>
              Effect.logWarning("Explorer Convex upsertRoyaltyLedgerInternal failed", {
                authorPubkey: res.ledger.authorPubkey,
                error: String(err)
              }).pipe(Effect.as(res.ledger))
            )
          )
        if (res.sweepTx && !res.alreadySwept) {
          yield* persistEnvelopeToConvex(res.sweepTx, {
            ingestionSource: "channel1_royalty_sweeper",
            updatedAtMs: input.nowMs ?? res.sweepTx.settledAtMs,
            ownerPubkeyHex: input.authorPubkey
          })
        }
        return res
      }),

    listOwnerTransactions: (owner) =>
      Effect.gen(function* () {
        const convexRows = yield* convex
          .query<
            ReadonlyArray<{
              readonly txId: string
              readonly sealedPayloadCiphertext: string
            }>
          >("explorer:listOwnerSealedMetaInternal", {
            ...(owner.accountId ? { ownerAccountId: owner.accountId } : {}),
            ...(owner.pubkeyHex ? { ownerPubkeyHex: owner.pubkeyHex } : {}),
            ...(owner.limit !== undefined ? { limit: owner.limit } : {})
          })
          .pipe(Effect.orElseSucceed(() => []))
        const memRows = yield* mirror.listOwnerTransactions(owner)
        if (convexRows.length === 0) return memRows
        const byId = new Map(memRows.map((r) => [r.txId, r]))
        for (const row of convexRows) {
          if (!byId.has(row.txId)) {
            const unredacted = decryptSealedPayload(sealSecret, row.sealedPayloadCiphertext)
            if (unredacted) {
              byId.set(row.txId, {
                txId: row.txId,
                publicTx: {
                  schema: EXPLORER_TX_SCHEMA_V1,
                  txId: row.txId,
                  settlementAnchorKey: unredacted.settlementAnchorKey,
                  parentTxId: null,
                  family: "cloud_credits",
                  txKind: "cloud_inference_or_sponsored_turn",
                  status: "settled",
                  rail: "oa_usd_credits",
                  primaryUnit: "usd_micros",
                  realBitcoinMoved: false,
                  verificationTier: "tier_2_bilateral_or_gateway_verified",
                  disclosureLevel: "L3_aggregate_only",
                  isPublicRowVisible: false,
                  createdAtMs: 0,
                  settledAtMs: 0,
                  summary: unredacted.rawSummary,
                  amountBand: null,
                  conservationVerified: true,
                  conservation: null,
                  work: unredacted.rawWork,
                  legs: [],
                  proofs: []
                },
                unredacted
              })
            }
          }
        }
        return Array.from(byId.values())
      }),

    getIngestionCursor: (sourceId) =>
      convex
        .query<ExplorerIngestionCursor | null>("explorer:getIngestionCursorInternal", {
          sourceId
        })
        .pipe(
          Effect.flatMap((found) =>
            found !== null ? Effect.succeed(found) : mirror.getIngestionCursor(sourceId)
          ),
          Effect.catch(() => mirror.getIngestionCursor(sourceId))
        ),

    advanceIngestionCursor: (cursor) =>
      Effect.gen(function* () {
        const local = yield* mirror.advanceIngestionCursor(cursor)
        return yield* convex
          .mutation<ExplorerIngestionCursor>("explorer:advanceIngestionCursorInternal", {
            cursor: local
          })
          .pipe(Effect.orElseSucceed(() => local))
      })
  }
}
