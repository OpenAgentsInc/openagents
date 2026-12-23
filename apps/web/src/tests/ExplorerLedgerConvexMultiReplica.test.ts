import { assert, describe, it } from "@effect/vitest"
import {
  EXPLORER_DISCLOSURE_CHANGE_SCHEMA_V1,
  EXPLORER_TX_ATTESTATION_SCHEMA_V1,
  type ExplorerTxAttestationV1
} from "@openagentsinc/shared/explorer.ts"
import { getPublicKeyHex, pubkeyHexToNpub } from "@openagentsinc/shared/nip-schnorr.ts"
import { Effect } from "effect"
import { ConvexAdminError, type ConvexAdminClientApi } from "../server/ConvexAdminClient.ts"
import { ExplorerLedgerService } from "../server/explorer/ExplorerLedgerService.ts"

const BUYER_SK = "1111111111111111111111111111111111111111111111111111111111111111"
const SELLER_SK = "2222222222222222222222222222222222222222222222222222222222222222"
const BROKER_SK = "3333333333333333333333333333333333333333333333333333333333333333"

const BUYER_PK = getPublicKeyHex(BUYER_SK)
const SELLER_PK = getPublicKeyHex(SELLER_SK)
const BROKER_PK = getPublicKeyHex(BROKER_SK)

const BUYER_ACTOR = `npub:${pubkeyHexToNpub(BUYER_PK)}`
const SELLER_ACTOR = `npub:${pubkeyHexToNpub(SELLER_PK)}`

interface StoredTxRow {
  readonly txId: string
  readonly settlementAnchorKey: string
  readonly disclosureLevel: string
  readonly isPublicRowVisible: boolean
  readonly settledAtMs: number
  readonly ingestionSources: ReadonlyArray<string>
  readonly [key: string]: unknown
}

interface StoredLegRow {
  readonly txId: string
  readonly legIdx: number
  readonly [key: string]: unknown
}

interface StoredSealedMetaRow {
  readonly metaId: string
  readonly txId: string
  readonly ownerAccountId: string | null
  readonly ownerPubkeyHex: string | null
  readonly sealedPayloadCiphertext: string
  readonly createdAtMs: number
  readonly [key: string]: unknown
}

/**
 * Shared in-memory mock of `ConvexAdminClientApi` matching the exact contract of
 * `apps/web/confect/explorer.impl.ts` (`explorer:*Internal`) across multiple replicas.
 */
const makeSharedMockConvex = () => {
  const txByAnchor = new Map<string, StoredTxRow>()
  const legsByTxId = new Map<string, ReadonlyArray<StoredLegRow>>()
  const sealedByMetaId = new Map<string, StoredSealedMetaRow>()
  const mutationCalls: Array<{ readonly path: string; readonly args: Record<string, unknown> }> = []
  const queryCalls: Array<{ readonly path: string; readonly args: Record<string, unknown> }> = []

  const getByTxId = (txId: string): StoredTxRow | null => {
    for (const row of txByAnchor.values()) {
      if (row.txId === txId) return row
    }
    return null
  }

  const client: ConvexAdminClientApi = {
    url: "https://mock-convex.openagents.test",

    mutation: <T = unknown>(path: string, args: Record<string, unknown> = {}) =>
      Effect.sync(() => {
        mutationCalls.push({ path, args })
        if (path === "explorer:upsertEnvelopeInternal") {
          const txRow = args["txRow"] as StoredTxRow
          const legRows = (args["legRows"] as ReadonlyArray<StoredLegRow>) ?? []
          const sealedMetaRows =
            (args["sealedMetaRows"] as ReadonlyArray<StoredSealedMetaRow>) ?? []
          const prev = txByAnchor.get(txRow.settlementAnchorKey)
          const mergedSources = Array.from(
            new Set([...(prev?.ingestionSources ?? []), ...txRow.ingestionSources])
          )
          txByAnchor.set(txRow.settlementAnchorKey, {
            ...txRow,
            ingestionSources: mergedSources
          })
          legsByTxId.set(
            txRow.txId,
            [...legRows].sort((a, b) => a.legIdx - b.legIdx)
          )
          for (const meta of sealedMetaRows) {
            sealedByMetaId.set(meta.metaId, meta)
          }
          return {
            txId: txRow.txId,
            created: !prev,
            verificationTier: txRow["verificationTier"]
          } as T
        }
        return {} as T
      }),

    query: <T = unknown>(path: string, args: Record<string, unknown> = {}) =>
      Effect.sync(() => {
        queryCalls.push({ path, args })
        if (path === "explorer:getPublicTransactionInternal") {
          const txId = String(args["txId"] ?? "")
          const includeUnconfirmed = args["includeUnconfirmed"] === true
          const tx = getByTxId(txId)
          if (!tx) return null as T
          if (tx.disclosureLevel === "L3_aggregate_only") return null as T
          if (!tx.isPublicRowVisible && !includeUnconfirmed) return null as T
          return {
            tx,
            legs: legsByTxId.get(tx.txId) ?? []
          } as T
        }

        if (path === "explorer:listPublicTransactionsInternal") {
          const limit = Math.min(100, Math.max(1, Math.trunc(Number(args["limit"] ?? 50))))
          const includeUnconfirmed = args["includeUnconfirmed"] === true
          const beforeSettledAtMs =
            typeof args["beforeSettledAtMs"] === "number" ? args["beforeSettledAtMs"] : undefined

          const rows = Array.from(txByAnchor.values())
            .filter((r) => {
              if (r.disclosureLevel === "L3_aggregate_only") return false
              if (!r.isPublicRowVisible && !includeUnconfirmed) return false
              if (beforeSettledAtMs !== undefined && r.settledAtMs >= beforeSettledAtMs) {
                return false
              }
              return true
            })
            .sort((a, b) => b.settledAtMs - a.settledAtMs)
            .slice(0, limit)
            .map((tx) => ({
              tx,
              legs: legsByTxId.get(tx.txId) ?? []
            }))
          return rows as T
        }

        if (path === "explorer:listOwnerSealedMetaInternal") {
          const ownerAccountId =
            typeof args["ownerAccountId"] === "string" ? args["ownerAccountId"] : null
          const ownerPubkeyHex =
            typeof args["ownerPubkeyHex"] === "string"
              ? args["ownerPubkeyHex"].toLowerCase()
              : null
          const matched = Array.from(sealedByMetaId.values()).filter(
            (m) =>
              (ownerAccountId !== null && m.ownerAccountId === ownerAccountId) ||
              (ownerPubkeyHex !== null && m.ownerPubkeyHex === ownerPubkeyHex)
          )
          return matched as T
        }

        return null as T
      }),

    action: () => Effect.fail(new ConvexAdminError("Not implemented in mock", 501)),
    watchDesktopExec: () => Effect.fail(new ConvexAdminError("Not implemented in mock", 501))
  }

  return { client, txByAnchor, legsByTxId, sealedByMetaId, mutationCalls, queryCalls }
}

describe("ExplorerLedgerConvex multi-replica persistence & hydration", () => {
  it("persists ingestAttestations (earn_trace_sale, earn_trace_refund, p2p_spark_transfer) from Replica A to Convex and hydrates cold Replicas B and C", async () => {
    const mock = makeSharedMockConvex()
    const baseMs = Date.now() - 10_000

    const replicaA = ExplorerLedgerService.makeConvex(mock.client, {
      seedGenesis: false,
      blindSaltSecret: "test-blind-salt",
      sealEncryptionSecret: "test-seal-secret",
      convexSyncTtlMs: 2_000
    })

    const traceSaleAtt: ExplorerTxAttestationV1 = {
      schema: EXPLORER_TX_ATTESTATION_SCHEMA_V1,
      settlementAnchorKey: "spark:trace_sale_001",
      parentTxId: null,
      txKind: "earn_trace_sale",
      rail: "spark_l2",
      reporterRole: "broker_daemon",
      reporterPubkeyHex: BROKER_PK,
      disclosureLevel: "L0_public_full",
      settledAtMs: baseMs + 1_000,
      amountMsat: 500_000,
      feeMsat: 0,
      payerActorKey: BUYER_ACTOR,
      payeeActorKey: SELLER_ACTOR,
      workKind: "trace_sale",
      artifactKey: "trace:atif_v2_session_001",
      artifactLabel: "ATIF v2.0 coding trace",
      workMetrics: { traceCount: 2, tokenCount: 14_200 },
      memo: "Purchased 2 verified ATIF traces",
      proofs: [
        {
          kind: "spark_transfer",
          ref: "trace_sale_001",
          signerPubkeyHex: BROKER_PK,
          verifiedAtMs: baseMs + 1_000
        }
      ]
    }

    const traceRefundAtt: ExplorerTxAttestationV1 = {
      schema: EXPLORER_TX_ATTESTATION_SCHEMA_V1,
      settlementAnchorKey: "spark:trace_refund_002",
      parentTxId: null,
      txKind: "earn_trace_refund",
      rail: "spark_l2",
      reporterRole: "broker_daemon",
      reporterPubkeyHex: BROKER_PK,
      disclosureLevel: "L0_public_full",
      settledAtMs: baseMs + 2_000,
      amountMsat: 100_000,
      feeMsat: 0,
      payerActorKey: SELLER_ACTOR,
      payeeActorKey: BUYER_ACTOR,
      workKind: "trace_refund",
      artifactKey: "trace:atif_v2_session_001",
      artifactLabel: "ATIF v2.0 coding trace refund",
      memo: "Refunded duplicate trace",
      proofs: [
        {
          kind: "spark_transfer",
          ref: "trace_refund_002",
          signerPubkeyHex: BROKER_PK,
          verifiedAtMs: baseMs + 2_000
        }
      ]
    }

    const p2pTransferAtt: ExplorerTxAttestationV1 = {
      schema: EXPLORER_TX_ATTESTATION_SCHEMA_V1,
      settlementAnchorKey: "spark:p2p_xfer_003",
      parentTxId: null,
      txKind: "p2p_spark_transfer",
      rail: "spark_l2",
      reporterRole: "share2_cosigner",
      reporterPubkeyHex: BUYER_PK,
      disclosureLevel: "L0_public_full",
      settledAtMs: baseMs + 3_000,
      amountMsat: 250_000,
      feeMsat: 0,
      payerActorKey: BUYER_ACTOR,
      payeeActorKey: SELLER_ACTOR,
      workKind: "peer_transfer",
      artifactKey: null,
      artifactLabel: null,
      memo: "Direct Spark transfer",
      proofs: [
        {
          kind: "spark_transfer",
          ref: "p2p_xfer_003",
          signerPubkeyHex: BUYER_PK,
          verifiedAtMs: baseMs + 3_000
        }
      ]
    }

    // 1. Replica A ingests all 3 transactions via ingestAttestations
    const brokerIngestRes = await Effect.runPromise(
      replicaA.ingestAttestations([traceSaleAtt, traceRefundAtt], {
        authenticatedPubkeyHex: BROKER_PK,
        ingestionSource: "http_ingest_v1",
        nowMs: baseMs + 3_500
      })
    )
    const p2pIngestRes = await Effect.runPromise(
      replicaA.ingestAttestations([p2pTransferAtt], {
        authenticatedPubkeyHex: BUYER_PK,
        ingestionSource: "http_ingest_v1",
        nowMs: baseMs + 3_600
      })
    )
    assert.strictEqual(brokerIngestRes.accepted, 2)
    assert.strictEqual(p2pIngestRes.accepted, 1)
    assert.strictEqual(mock.txByAnchor.size, 3)
    const upsertCalls = mock.mutationCalls.filter(
      (c) => c.path === "explorer:upsertEnvelopeInternal"
    )
    assert.strictEqual(upsertCalls.length, 3)

    const [saleResult, refundResult] = brokerIngestRes.results
    const [p2pResult] = p2pIngestRes.results
    assert.isDefined(saleResult)
    assert.isDefined(refundResult)
    assert.isDefined(p2pResult)

    // 2. Cold Replica B (never saw the POST!) immediately resolves all 3 via getPublicTransaction
    const replicaB = ExplorerLedgerService.makeConvex(mock.client, {
      seedGenesis: false,
      blindSaltSecret: "test-blind-salt",
      sealEncryptionSecret: "test-seal-secret",
      convexSyncTtlMs: 2_000
    })

    const txSaleB = await Effect.runPromise(replicaB.getPublicTransaction(saleResult!.txId))
    const txRefundB = await Effect.runPromise(replicaB.getPublicTransaction(refundResult!.txId))
    const txP2pB = await Effect.runPromise(replicaB.getPublicTransaction(p2pResult!.txId))

    assert.isNotNull(txSaleB)
    assert.isNotNull(txRefundB)
    assert.isNotNull(txP2pB)
    assert.strictEqual(txSaleB!.txKind, "earn_trace_sale")
    assert.strictEqual(txSaleB!.work?.metrics?.["traceCount"], 2)
    assert.strictEqual(txSaleB!.conservation?.grossInMsat, 500_000)
    assert.strictEqual(txRefundB!.txKind, "earn_trace_refund")
    assert.strictEqual(txP2pB!.txKind, "p2p_spark_transfer")
    assert.strictEqual(txP2pB!.verificationTier, "tier_3_rail_or_share2_verified")

    // 3. Cold Replica C (never saw POST or getPublicTransaction!) hydrates via ensureSyncedFromConvex
    const replicaC = ExplorerLedgerService.makeConvex(mock.client, {
      seedGenesis: false,
      blindSaltSecret: "test-blind-salt",
      sealEncryptionSecret: "test-seal-secret",
      convexSyncTtlMs: 2_000
    })

    const queriesBeforeC = mock.queryCalls.filter(
      (c) => c.path === "explorer:listPublicTransactionsInternal"
    ).length

    // Run concurrent reads on cold Replica C — must deduplicate into 1 sync query
    const [pageC, statsC, sellerActorC, artifactC, graphC] = await Effect.runPromise(
      Effect.all(
        [
          replicaC.listTransactions({ limit: 50 }),
          replicaC.getStats(baseMs + 5_000),
          replicaC.getActor(SELLER_ACTOR),
          replicaC.getArtifact("trace:atif_v2_session_001"),
          replicaC.getGraph({ window: "all", nowMs: baseMs + 5_000 })
        ],
        { concurrency: "unbounded" }
      )
    )

    const queriesAfterC = mock.queryCalls.filter(
      (c) => c.path === "explorer:listPublicTransactionsInternal"
    ).length
    assert.strictEqual(
      queriesAfterC - queriesBeforeC,
      1,
      "Concurrent cold-boot reads must share 1 deduplicated Convex list query"
    )

    assert.strictEqual(pageC.items.length, 3)
    assert.deepStrictEqual(
      new Set(pageC.items.map((t) => t.txKind)),
      new Set(["earn_trace_sale", "earn_trace_refund", "p2p_spark_transfer"])
    )

    assert.strictEqual(statsC.settledTxCount, 3)
    assert.strictEqual(statsC.settledBitcoinSats, 850)
    assert.strictEqual(statsC.tracesPurchasedCount, 2)

    assert.isNotNull(sellerActorC)
    assert.strictEqual(sellerActorC!.actor.txCount, 3)
    assert.strictEqual(sellerActorC!.actor.totalReceivedSats, 750)
    assert.strictEqual(sellerActorC!.actor.totalSentSats, 100)
    assert.strictEqual(sellerActorC!.actor.totalEarnedSats, 500)

    assert.isNotNull(artifactC)
    assert.strictEqual(artifactC!.txCount, 2)

    assert.isAtLeast(graphC.topology.nodes.length, 2)
    assert.isAtLeast(graphC.topology.edges.length, 1)
    assert.isAtLeast(graphC.dataflow.units.length, 2)
    assert.isAtLeast(graphC.dataflow.links.length, 1)
  })

  it("persists changeDisclosure on Replica A to Convex and reflects it on Replica B without double-counting KPIs", async () => {
    const mock = makeSharedMockConvex()
    const baseMs = Date.now() - 10_000

    const replicaA = ExplorerLedgerService.makeConvex(mock.client, {
      seedGenesis: false,
      blindSaltSecret: "test-blind-salt",
      sealEncryptionSecret: "test-seal-secret",
      convexSyncTtlMs: 0
    })

    // Warm Replica B with TTL=0 so each list/stats call refreshes from Convex
    const replicaB = ExplorerLedgerService.makeConvex(mock.client, {
      seedGenesis: false,
      blindSaltSecret: "test-blind-salt",
      sealEncryptionSecret: "test-seal-secret",
      convexSyncTtlMs: 0
    })

    const ingested = await Effect.runPromise(
      replicaA.ingestAttestations(
        [
          {
            schema: EXPLORER_TX_ATTESTATION_SCHEMA_V1,
            settlementAnchorKey: "spark:disclosure_test_001",
            parentTxId: null,
            txKind: "p2p_spark_transfer",
            rail: "spark_l2",
            reporterRole: "share2_cosigner",
            reporterPubkeyHex: BUYER_PK,
            disclosureLevel: "L0_public_full",
            settledAtMs: baseMs + 1_000,
            amountMsat: 200_000,
            feeMsat: 0,
            payerActorKey: BUYER_ACTOR,
            payeeActorKey: SELLER_ACTOR,
            workKind: "peer_transfer",
            artifactKey: null,
            memo: "Public before disclosure change",
            proofs: [
              {
                kind: "spark_transfer",
                ref: "disclosure_test_001",
                signerPubkeyHex: BUYER_PK,
                verifiedAtMs: baseMs + 1_000
              }
            ]
          }
        ],
        {
          authenticatedPubkeyHex: BUYER_PK,
          nowMs: baseMs + 1_000
        }
      )
    )
    const txId = ingested.results[0]!.txId

    // Replica B hydrates the initial L0 version
    const initialPageB = await Effect.runPromise(replicaB.listTransactions({ limit: 20 }))
    assert.strictEqual(initialPageB.items.length, 1)
    assert.strictEqual(initialPageB.items[0]!.disclosureLevel, "L0_public_full")
    assert.isNotNull(initialPageB.items[0]!.conservation)

    // Replica A downgrades leg 0 to L2_public_redacted via changeDisclosure
    const updatedA = await Effect.runPromise(
      replicaA.changeDisclosure({
        pubkeyHex: BUYER_PK,
        change: {
          schema: EXPLORER_DISCLOSURE_CHANGE_SCHEMA_V1,
          txId,
          legIdx: 0,
          targetDisclosureLevel: "L2_public_redacted",
          actorPubkeyHex: BUYER_PK,
          requestedAtMs: baseMs + 5_000
        }
      })
    )
    assert.strictEqual(updatedA.disclosureLevel, "L2_public_redacted")
    assert.strictEqual(updatedA.legs[0]!.legDisclosureLevel, "L2_public_redacted")
    assert.strictEqual(updatedA.legs[0]!.actorKey, "redacted")

    // Replica B refreshes and sees the updated L2_public_redacted state
    const refreshedPageB = await Effect.runPromise(replicaB.listTransactions({ limit: 20 }))
    assert.strictEqual(refreshedPageB.items.length, 1)
    assert.strictEqual(refreshedPageB.items[0]!.disclosureLevel, "L2_public_redacted")
    assert.strictEqual(refreshedPageB.items[0]!.legs[0]!.legDisclosureLevel, "L2_public_redacted")
    assert.strictEqual(refreshedPageB.items[0]!.legs[0]!.actorKey, "redacted")

    // Verify KPIs were NOT double-counted across repeated syncs
    const statsB = await Effect.runPromise(replicaB.getStats(baseMs + 6_000))
    assert.strictEqual(statsB.settledTxCount, 1)
    assert.strictEqual(statsB.settledBitcoinSats, 200)

    // Cold Replica C also sees the updated L2_public_redacted tx immediately on getPublicTransaction
    const replicaC = ExplorerLedgerService.makeConvex(mock.client, {
      seedGenesis: false,
      blindSaltSecret: "test-blind-salt",
      sealEncryptionSecret: "test-seal-secret"
    })
    const txC = await Effect.runPromise(replicaC.getPublicTransaction(txId))
    assert.isNotNull(txC)
    assert.strictEqual(txC!.disclosureLevel, "L2_public_redacted")
    assert.strictEqual(txC!.legs[0]!.legDisclosureLevel, "L2_public_redacted")
    assert.strictEqual(txC!.legs[0]!.actorKey, "redacted")
  })
})
