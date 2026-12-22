/**
 * Convex-backed `ExplorerLedgerServiceApi` adapter (`explorer:*Internal` via `ConvexAdminClient`)
 * with local read-through projection and clean fallback (`#15019` `EX-02`).
 */
import {
  computeExplorerPairKey,
  EXPLORER_TX_SCHEMA_V1,
  projectForPublicExplorer,
  type RawExplorerTransactionInput
} from "@openagentsinc/shared/explorer.ts"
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

export const makeExplorerLedgerConvex = (
  convex: ConvexAdminClientApi,
  mirror: ExplorerLedgerServiceApi,
  options: ExplorerLedgerServiceOptions = {}
): ExplorerLedgerServiceApi => {
  const sealSecret = options.sealEncryptionSecret ?? "openagents-explorer-seal-key-v1"

  const persistTxToConvex = (
    res: RecordExplorerTxResult,
    raw: RawExplorerTransactionInput,
    opts?: RecordExplorerTxOptions
  ): Effect.Effect<void> => {
    const tx = res.tx
    const debitLeg = tx.legs.find((l) => l.direction === "debit")
    const creditLeg = tx.legs.find((l) => l.direction === "credit")
    const txRow = {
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
      ingestionSources: [opts?.ingestionSource ?? "gateway_convex"],
      createdAtMs: tx.createdAtMs,
      settledAtMs: tx.settledAtMs,
      updatedAtMs: opts?.nowMs ?? tx.settledAtMs
    }
    const legRows = tx.legs.map((leg) => ({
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

    const projected = projectForPublicExplorer(raw, {
      blindSaltSecret: options.blindSaltSecret
    })
    const sealedMetaRows =
      projected.sealedMeta !== null
        ? [
            {
              metaId: `${tx.txId}:${opts?.ownerAccountId ?? opts?.ownerPubkeyHex ?? "owner"}`,
              txId: tx.txId,
              settlementAnchorKey: tx.settlementAnchorKey,
              ownerActorKey: projected.sealedMeta.rawActorKeys[0] ?? "owner",
              ownerAccountId: opts?.ownerAccountId ?? null,
              ownerPubkeyHex: opts?.ownerPubkeyHex?.toLowerCase() ?? null,
              blindSaltHex: projected.sealedMeta.blindSaltHex,
              sealedPayloadCiphertext: encryptSealedPayload(sealSecret, projected.sealedMeta),
              createdAtMs: tx.createdAtMs,
              updatedAtMs: opts?.nowMs ?? tx.settledAtMs
            }
          ]
        : []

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
        Effect.orElseSucceed(() => undefined)
      )
  }

  return {
    ...mirror,
    mode: "convex",

    recordTransaction: (raw, opts) =>
      Effect.gen(function* () {
        const res = yield* mirror.recordTransaction(raw, opts)
        yield* persistTxToConvex(res, raw, opts)
        return res
      }),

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
          .pipe(Effect.orElseSucceed(() => entry))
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
          .pipe(Effect.orElseSucceed(() => res.ledger))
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
