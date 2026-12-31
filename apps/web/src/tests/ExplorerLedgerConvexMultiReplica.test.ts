/**
 * Domain D6 `ExplorerLedgerService.makeEffuseDb` Multi-Replica SQL Persistence Suite
 * (`#15133` `EC-M2c`).
 *
 * Exercises 3 stateless `ExplorerLedgerService` replicas (`Replica A`, `Replica B`,
 * `Replica C` with zero shared JS memory) backed by both `sqlite://:memory:` and live
 * PostgreSQL 17 (`PgWireClient`).
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { type DbApi, makeDbService } from "@openagentsinc/server-core/server"
import {
  EXPLORER_DISCLOSURE_CHANGE_SCHEMA_V1,
  EXPLORER_TX_ATTESTATION_SCHEMA_V1,
  type ExplorerTxAttestationV1
} from "@openagentsinc/shared/explorer.ts"
import { getPublicKeyHex, pubkeyHexToNpub } from "@openagentsinc/shared/nip-schnorr.ts"
import { Effect } from "effect"
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import {
  createIsolatedMemoryDbBundleEffect,
  D6_MIGRATIONS,
  ensureDomainMigrations
} from "../server/domains/d4-d6-fleet-gateway-explorer/index.ts"
import { ExplorerLedgerService } from "../server/explorer/ExplorerLedgerService.ts"

const BUYER_SK = "1111111111111111111111111111111111111111111111111111111111111111"
const SELLER_SK = "2222222222222222222222222222222222222222222222222222222222222222"
const BROKER_SK = "3333333333333333333333333333333333333333333333333333333333333333"

const BUYER_PK = getPublicKeyHex(BUYER_SK)
const SELLER_PK = getPublicKeyHex(SELLER_SK)
const BROKER_PK = getPublicKeyHex(BROKER_SK)

const BUYER_ACTOR = `npub:${pubkeyHexToNpub(BUYER_PK)}`
const SELLER_ACTOR = `npub:${pubkeyHexToNpub(SELLER_PK)}`

interface EphemeralPgCluster {
  readonly createIsolatedDatabase: (dbName: string) => Promise<string>
  readonly stop: () => Promise<void>
}

async function allocateFreeLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close((err) => (err ? reject(err) : resolve(port)))
    })
  })
}

function discoverPostgresBinDirs(): ReadonlyArray<string> {
  const dirs: Array<string> = []
  for (const brewCellar of ["/opt/homebrew/Cellar", "/usr/local/Cellar"]) {
    if (fs.existsSync(brewCellar)) {
      for (const pkg of ["postgresql@17", "postgresql@16", "postgresql"]) {
        const pkgDir = path.join(brewCellar, pkg)
        if (!fs.existsSync(pkgDir)) continue
        for (const ver of fs.readdirSync(pkgDir).sort().reverse()) {
          const binDir = path.join(pkgDir, ver, "bin")
          if (fs.existsSync(path.join(binDir, "initdb"))) {
            dirs.push(binDir)
          }
        }
      }
    }
  }
  for (const sysDir of [
    "/usr/lib/postgresql/17/bin",
    "/usr/lib/postgresql/16/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin"
  ]) {
    if (fs.existsSync(path.join(sysDir, "initdb"))) {
      dirs.push(sysDir)
    }
  }
  return dirs
}

async function startEphemeralPostgres17(): Promise<EphemeralPgCluster | null> {
  const binDirs = discoverPostgresBinDirs()
  if (binDirs.length === 0) return null

  let selectedPostgresBin: string | null = null
  let baseDir = ""
  let dataDir = ""
  let sockDir = ""

  for (const binDir of binDirs) {
    const candidateBase = fs.mkdtempSync(path.join(os.tmpdir(), "oa-d6-pg-"))
    const candidateData = path.join(candidateBase, "data")
    const candidateSock = path.join(candidateBase, "sock")
    fs.mkdirSync(candidateSock, { recursive: true })
    try {
      execFileSync(
        path.join(binDir, "initdb"),
        ["-D", candidateData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"],
        { stdio: "pipe", timeout: 30_000 }
      )
      selectedPostgresBin = path.join(binDir, "postgres")
      baseDir = candidateBase
      dataDir = candidateData
      sockDir = candidateSock
      break
    } catch {
      fs.rmSync(candidateBase, { recursive: true, force: true })
    }
  }

  if (!selectedPostgresBin) return null

  const port = await allocateFreeLoopbackPort()
  const proc: ChildProcess = spawn(
    selectedPostgresBin,
    ["-D", dataDir, "-k", sockDir, "-h", "127.0.0.1", "-p", String(port), "-F"],
    { stdio: ["ignore", "pipe", "pipe"] }
  )

  await new Promise<void>((resolve, reject) => {
    let stderrAcc = ""
    // arch-allow-timer: hard 15s abort guard while waiting for local PostgreSQL 17 socket readiness
    const timeoutId = setTimeout(() => {
      proc.kill("SIGKILL")
      reject(new Error(`PostgreSQL 17 startup timed out: ${stderrAcc}`))
    }, 15_000)
    const onText = (chunk: Buffer) => {
      const s = chunk.toString("utf8")
      stderrAcc += s
      if (s.includes("database system is ready to accept connections")) {
        clearTimeout(timeoutId)
        resolve()
      }
    }
    proc.stdout?.on("data", onText)
    proc.stderr?.on("data", onText)
    proc.once("exit", (code) => {
      clearTimeout(timeoutId)
      reject(new Error(`PostgreSQL 17 exited prematurely (${code}): ${stderrAcc}`))
    })
  })

  const adminUrl = `postgres://postgres@127.0.0.1:${port}/postgres`

  const createIsolatedDatabase = async (dbName: string): Promise<string> => {
    const safeName = dbName.replace(/[^a-z0-9_]/gi, "_").toLowerCase()
    const svc = await Effect.runPromise(makeDbService({ dialect: "postgres", writeUrl: adminUrl }))
    try {
      await Effect.runPromise(
        svc.api.exec(`DROP DATABASE IF EXISTS "${safeName}"`, [], { role: "write" })
      )
      await Effect.runPromise(
        svc.api.exec(`CREATE DATABASE "${safeName}"`, [], { role: "write" })
      )
    } finally {
      await Effect.runPromise(svc.closeAll)
    }
    return `postgres://postgres@127.0.0.1:${port}/${safeName}`
  }

  const stop = async (): Promise<void> => {
    if (proc.exitCode === null && !proc.killed) {
      await new Promise<void>((resolve) => {
        proc.once("exit", () => resolve())
        proc.kill("SIGINT")
        // arch-allow-timer: hard 5s kill fallback for ephemeral postgres shutdown
        setTimeout(() => {
          if (proc.exitCode === null) proc.kill("SIGKILL")
          resolve()
        }, 5_000)
      })
    }
    fs.rmSync(baseDir, { recursive: true, force: true })
  }

  return { createIsolatedDatabase, stop }
}

describe("ExplorerLedgerService Effuse SQL multi-replica persistence (SQLite + PostgreSQL 17)", () => {
  let pgCluster: EphemeralPgCluster | null = null
  let pgDbSeq = 0

  beforeAll(async () => {
    pgCluster = await startEphemeralPostgres17()
  }, 45_000)

  afterAll(async () => {
    if (pgCluster) {
      await pgCluster.stop()
      pgCluster = null
    }
  })

  const openBackendDb = async (
    backend: "sqlite" | "postgres"
  ): Promise<{ readonly db: DbApi; readonly close: () => Promise<void> }> => {
    if (backend === "sqlite") {
      const b = await Effect.runPromise(createIsolatedMemoryDbBundleEffect(D6_MIGRATIONS))
      return {
        db: b.db,
        close: () => Effect.runPromise(b.closeAll)
      }
    }
    if (!pgCluster) {
      throw new Error("PostgreSQL 17 binary must be available for live PgWireClient parity.")
    }
    pgDbSeq += 1
    const dbUrl = await pgCluster.createIsolatedDatabase(`d6_explorer_${pgDbSeq}`)
    const built = await Effect.runPromise(makeDbService({ dialect: "postgres", writeUrl: dbUrl }))
    await Effect.runPromise(ensureDomainMigrations(built.api, D6_MIGRATIONS))
    return {
      db: built.api,
      close: () => Effect.runPromise(built.closeAll)
    }
  }

  for (const backend of ["sqlite", "postgres"] as const) {
    describe(`[${backend}]`, () => {
      it("persists ingestAttestations (earn_trace_sale, earn_trace_refund, p2p_spark_transfer) on Replica A and reads immediately from cold Replicas B and C", async () => {
        const handle = await openBackendDb(backend)
        try {
          const baseMs = Date.now() - 10_000
          const ledgerOptions = {
            seedGenesis: false,
            blindSaltSecret: "test-blind-salt",
            sealEncryptionSecret: "test-seal-secret"
          } as const

          const replicaA = ExplorerLedgerService.makeEffuseDb({
            db: handle.db,
            options: ledgerOptions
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

          const [saleResult, refundResult] = brokerIngestRes.results
          const [p2pResult] = p2pIngestRes.results
          assert.isDefined(saleResult)
          assert.isDefined(refundResult)
          assert.isDefined(p2pResult)

          const replicaB = ExplorerLedgerService.makeEffuseDb({
            db: handle.db,
            options: ledgerOptions
          })

          const txSaleB = await Effect.runPromise(replicaB.getPublicTransaction(saleResult!.txId))
          const txRefundB = await Effect.runPromise(
            replicaB.getPublicTransaction(refundResult!.txId)
          )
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

          const replicaC = ExplorerLedgerService.makeEffuseDb({
            db: handle.db,
            options: ledgerOptions
          })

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
        } finally {
          await handle.close()
        }
      })

      it("persists tier_1 -> tier_2 bilateral promotion, changeDisclosure, owner sealedMeta decryption, cursors, and royalty sweeps across replicas", async () => {
        const handle = await openBackendDb(backend)
        try {
          const baseMs = Date.now() - 10_000
          const ledgerOptions = {
            seedGenesis: false,
            blindSaltSecret: "test-blind-salt",
            sealEncryptionSecret: "test-seal-secret"
          } as const

          const replicaA = ExplorerLedgerService.makeEffuseDb({
            db: handle.db,
            options: ledgerOptions
          })
          const replicaB = ExplorerLedgerService.makeEffuseDb({
            db: handle.db,
            options: ledgerOptions
          })
          const replicaC = ExplorerLedgerService.makeEffuseDb({
            db: handle.db,
            options: ledgerOptions
          })

          // 1. Sender unilateral claim on Replica A -> tier_1, recipient claim on Replica B -> tier_2 promotion!
          const senderClaim = await Effect.runPromise(
            replicaA.ingestAttestations(
              [
                {
                  schema: EXPLORER_TX_ATTESTATION_SCHEMA_V1,
                  settlementAnchorKey: "spark:bilateral_test_001",
                  parentTxId: null,
                  txKind: "p2p_spark_transfer",
                  rail: "spark_l2",
                  reporterRole: "sender",
                  reporterPubkeyHex: BUYER_PK,
                  disclosureLevel: "L0_public_full",
                  settledAtMs: baseMs + 1_000,
                  amountMsat: 200_000,
                  feeMsat: 0,
                  amountUsdMicros: 250_000,
                  payerActorKey: BUYER_ACTOR,
                  payeeActorKey: SELLER_ACTOR,
                  workKind: "peer_transfer",
                  artifactKey: null,
                  memo: "Public before disclosure change",
                  proofs: [
                    {
                      kind: "nostr_kind_3191",
                      ref: "ev_sender_1",
                      signerPubkeyHex: BUYER_PK,
                      verifiedAtMs: baseMs + 1_000
                    }
                  ]
                }
              ],
              {
                authenticatedAccountId: "acct_buyer_owner",
                authenticatedPubkeyHex: BUYER_PK,
                nowMs: baseMs + 1_000
              }
            )
          )
          assert.strictEqual(
            senderClaim.results[0]!.verificationTier,
            "tier_1_unilateral_signed_claim"
          )

          const recipientClaim = await Effect.runPromise(
            replicaB.ingestAttestations(
              [
                {
                  schema: EXPLORER_TX_ATTESTATION_SCHEMA_V1,
                  settlementAnchorKey: "spark:bilateral_test_001",
                  parentTxId: null,
                  txKind: "p2p_spark_transfer",
                  rail: "spark_l2",
                  reporterRole: "recipient",
                  reporterPubkeyHex: SELLER_PK,
                  disclosureLevel: "L0_public_full",
                  settledAtMs: baseMs + 1_000,
                  amountMsat: 200_000,
                  feeMsat: 0,
                  amountUsdMicros: 250_000,
                  payerActorKey: BUYER_ACTOR,
                  payeeActorKey: SELLER_ACTOR,
                  workKind: "peer_transfer",
                  artifactKey: null,
                  memo: "Public before disclosure change",
                  proofs: [
                    {
                      kind: "nostr_kind_3191",
                      ref: "ev_recipient_1",
                      signerPubkeyHex: SELLER_PK,
                      verifiedAtMs: baseMs + 1_500
                    }
                  ]
                }
              ],
              {
                authenticatedPubkeyHex: SELLER_PK,
                nowMs: baseMs + 1_500
              }
            )
          )
          assert.isTrue(recipientClaim.results[0]!.promoted)
          assert.strictEqual(
            recipientClaim.results[0]!.verificationTier,
            "tier_2_bilateral_or_gateway_verified"
          )

          const txId = recipientClaim.results[0]!.txId

          // 2. Replica A downgrades leg 0 to L2_public_redacted via changeDisclosure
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
          assert.strictEqual(updatedA.legs[0]!.actorKey, "redacted")

          // 3. Replicas B and C see redacted public row without double-counting KPIs, while owner decrypts sealedMeta
          const refreshedPageB = await Effect.runPromise(replicaB.listTransactions({ limit: 20 }))
          assert.strictEqual(refreshedPageB.items.length, 1)
          assert.strictEqual(refreshedPageB.items[0]!.disclosureLevel, "L2_public_redacted")
          assert.strictEqual(refreshedPageB.items[0]!.legs[0]!.actorKey, "redacted")

          const statsB = await Effect.runPromise(replicaB.getStats(baseMs + 6_000))
          assert.strictEqual(statsB.settledTxCount, 1)
          assert.strictEqual(statsB.settledBitcoinSats, 0)
          assert.strictEqual(statsB.settledCloudUsdMicros, 250_000)

          const txC = await Effect.runPromise(replicaC.getPublicTransaction(txId))
          assert.isNotNull(txC)
          assert.strictEqual(txC!.disclosureLevel, "L2_public_redacted")

          const ownerRowsC = await Effect.runPromise(
            replicaC.listOwnerTransactions({ accountId: "acct_buyer_owner", limit: 10 })
          )
          assert.strictEqual(ownerRowsC.length, 1)
          assert.isNotNull(ownerRowsC[0]!.unredacted)
          assert.include(ownerRowsC[0]!.unredacted!.rawActorKeys, BUYER_ACTOR)

          // 4. Monotonic ingestion cursors & idempotent royalty sweep across replicas
          await Effect.runPromise(
            replicaA.advanceIngestionCursor({
              sourceId: "ch4_nostr_relay",
              lastEventCreatedAtSec: 1_765_000_100,
              lastEventId: "ev_100",
              ch103SetDigest: "digest_1",
              processedCount: 12,
              updatedAtMs: baseMs + 7_000
            })
          )
          // Stale cursor update on Replica B must not regress lastEventCreatedAtSec or lastEventId
          await Effect.runPromise(
            replicaB.advanceIngestionCursor({
              sourceId: "ch4_nostr_relay",
              lastEventCreatedAtSec: 1_765_000_050,
              lastEventId: "ev_050",
              ch103SetDigest: null,
              processedCount: 5,
              updatedAtMs: baseMs + 7_100
            })
          )
          const cursorC = await Effect.runPromise(replicaC.getIngestionCursor("ch4_nostr_relay"))
          assert.isNotNull(cursorC)
          assert.strictEqual(cursorC!.lastEventCreatedAtSec, 1_765_000_100)
          assert.strictEqual(cursorC!.lastEventId, "ev_100")
          assert.strictEqual(cursorC!.ch103SetDigest, "digest_1")
          assert.strictEqual(cursorC!.processedCount, 12)

          await Effect.runPromise(
            replicaA.accrueRoyaltyMsat({
              authorPubkey: SELLER_PK,
              deltaMsat: 2_450,
              receiptId: "rcpt_roy_1",
              nowMs: baseMs + 8_000
            })
          )
          const sweep1 = await Effect.runPromise(
            replicaB.recordRoyaltySweep({
              authorPubkey: SELLER_PK,
              sweptSats: 2,
              heldAfterMsat: 450,
              receiptsDigest: "roy_digest_001",
              sparkTransferId: "spark_roy_xfer_001",
              nowMs: baseMs + 8_500
            })
          )
          assert.isFalse(sweep1.alreadySwept)
          assert.isNotNull(sweep1.sweepTx)

          const sweepReplayC = await Effect.runPromise(
            replicaC.recordRoyaltySweep({
              authorPubkey: SELLER_PK,
              sweptSats: 2,
              heldAfterMsat: 450,
              receiptsDigest: "roy_digest_001",
              sparkTransferId: "spark_roy_xfer_001",
              nowMs: baseMs + 9_000
            })
          )
          assert.isTrue(sweepReplayC.alreadySwept)
          assert.strictEqual(sweepReplayC.ledger.lifetimeSweptSats, 2)
          assert.strictEqual(sweepReplayC.ledger.heldMsat, 450)
        } finally {
          await handle.close()
        }
      })
    })
  }
})
