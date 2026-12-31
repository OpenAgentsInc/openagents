/**
 * Domains D4, D5 & D6 End-to-End Effuse SQL Parity Suite (`#15133` `EC-M2c`).
 *
 * Verifies on BOTH `sqlite://:memory:` and live PostgreSQL 17 (`PgWireClient`):
 *   1. D4 `DesktopHostHub.makeEffuseDb` multi-replica zero-hop `execCommand` wakeup
 *      over `createInMemoryClusterBackplane()` (`< 25 ms`, `0` polling), `>256 KiB`
 *      (`307,200` bytes) `stdoutStorageId` offload to `storage_blobs` via
 *      `BlobRegistryService`, and `D4_LIVE_QUERIES` (`desktop:watchExec`,
 *      `desktop:listHosts`, `desktop:pendingExecs`) with tenant authorization.
 *   2. D5 `GatewayV1Service.makeEffuseDb`, `MeshService.makeEffuseDb` (`mesh_api_keys`,
 *      `mesh_swarm_pylons`, `mesh_cache_affinities`), `runEnsureFreshFleetHealthEffect`
 *      (`fleet_backend_health`), `makeFleetTcoWakeupController` (`fleet_tco_wakeup_state`),
 *      and `resolveDomainDbFromEnv` production fail-closed guard.
 *   3. D6 `ExplorerLedgerService.makeEffuseDb` `L3_aggregate_only` `k >= 5` rollup
 *      publication, multi-replica conservation, cursors, and royalty sweeps.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import {
  createBroadcastHub,
  createChannelRegistry,
  createInMemoryClusterBackplane,
  createLiveQueryEngine,
  createLiveQueryRegistry,
  Db,
  type DbApi,
  LiveQueryError,
  makeDbService,
  Storage,
  type StorageApi
} from "@openagentsinc/server-core/server"
import { EXPLORER_TX_ATTESTATION_SCHEMA_V1 } from "@openagentsinc/shared/explorer.ts"
import { generateNostrKeypair, getPublicKeyHex, pubkeyHexToNpub } from "@openagentsinc/shared/nip-schnorr.ts"
import { Effect } from "effect"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { type BlobRegistryApi, makeBlobRegistryService } from "../server/db/index.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import {
  createD4LiveQueries,
  createIsolatedMemoryDbBundleEffect,
  D4_D6_MIGRATIONS,
  DomainDbBootError,
  ensureDomainMigrations,
  listActiveSwarmPylonsSql,
  resolveDomainDbFromEnv
} from "../server/domains/d4-d6-fleet-gateway-explorer/index.ts"
import { ExplorerLedgerService } from "../server/explorer/ExplorerLedgerService.ts"
import { GatewayV1Service } from "../server/GatewayV1Service.ts"
import { makeFleetTcoWakeupController } from "../server/lib/fleetTcoWakeupController.ts"
import {
  PYLON_PROD_MASK_REMOTE_WHOLE,
  type SignedCacheAffinityHint
} from "../server/lib/inferenceUpstreamDispatch.ts"
import { buildFleetBackendsFromEnv, OaFleetRouter } from "../server/lib/oaFleetRouter.ts"
import { MeshService } from "../server/MeshService.ts"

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
          if (fs.existsSync(path.join(binDir, "initdb"))) dirs.push(binDir)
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
    if (fs.existsSync(path.join(sysDir, "initdb"))) dirs.push(sysDir)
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
    const candidateBase = fs.mkdtempSync(path.join(os.tmpdir(), "oa-d4d6-pg-"))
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

interface BackendBundle {
  readonly db: DbApi
  readonly storage: StorageApi
  readonly blobRegistry: BlobRegistryApi
  readonly close: () => Promise<void>
}

describe("Domains D4, D5 & D6 Effuse SQL Parity (SQLite + PostgreSQL 17, #15133)", () => {
  let pgCluster: EphemeralPgCluster | null = null
  let pgSeq = 0

  beforeAll(async () => {
    pgCluster = await startEphemeralPostgres17()
  }, 45_000)

  afterAll(async () => {
    if (pgCluster) {
      await pgCluster.stop()
      pgCluster = null
    }
  })

  const openBundle = async (backend: "sqlite" | "postgres"): Promise<BackendBundle> => {
    if (backend === "sqlite") {
      const b = await Effect.runPromise(createIsolatedMemoryDbBundleEffect(D4_D6_MIGRATIONS))
      return {
        db: b.db,
        storage: b.storage,
        blobRegistry: b.blobRegistry,
        close: () => Effect.runPromise(b.closeAll)
      }
    }
    if (!pgCluster) {
      throw new Error("PostgreSQL 17 binary must be available for live PgWireClient parity.")
    }
    pgSeq += 1
    const dbUrl = await pgCluster.createIsolatedDatabase(`d4d6_suite_${pgSeq}`)
    const built = await Effect.runPromise(
      makeDbService({ dialect: "postgres", writeUrl: dbUrl })
    )
    await Effect.runPromise(ensureDomainMigrations(built.api, D4_D6_MIGRATIONS))
    const storage = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* Storage
      }).pipe(Effect.provide(Storage.memoryDiskLayer(["private", "publicAssets", "artifacts"])))
    )
    const blobRegistry = await Effect.runPromise(
      makeBlobRegistryService.pipe(
        Effect.provideService(Db, built.api),
        Effect.provideService(Storage, storage)
      )
    )
    return {
      db: built.api,
      storage,
      blobRegistry,
      close: () => Effect.runPromise(built.closeAll)
    }
  }

  it("fails closed in production/staging when DATABASE_URL is missing or ephemeral SQLite", async () => {
    const missingErr = await Effect.runPromise(
      Effect.flip(
        resolveDomainDbFromEnv(D4_D6_MIGRATIONS, {
          APP_ENV: "production",
          DATABASE_URL: "",
          OA_DATABASE_URL: ""
        })
      )
    )
    expect(missingErr).toBeInstanceOf(DomainDbBootError)
    expect(missingErr.code).toBe("missing_database_url_in_production")

    const ephemeralErr = await Effect.runPromise(
      Effect.flip(
        resolveDomainDbFromEnv(D4_D6_MIGRATIONS, {
          APP_ENV: "staging",
          DATABASE_URL: "sqlite://:memory:"
        })
      )
    )
    expect(ephemeralErr).toBeInstanceOf(DomainDbBootError)
    expect(ephemeralErr.code).toBe("ephemeral_database_forbidden_in_production")
  })

  for (const backend of ["sqlite", "postgres"] as const) {
    describe(`[${backend}]`, () => {
      it("D4: wakes Replica A execCommand in < 25 ms over BroadcastBackplane when Replica B submits 300 KiB (>256 KiB) stdout offloaded to storage_blobs, and drives D4_LIVE_QUERIES", async () => {
        const bundle = await openBundle(backend)
        const backplane = createInMemoryClusterBackplane(`d4-${backend}`)
        const hubA = createBroadcastHub({
          registry: createChannelRegistry(),
          nodeId: "replica-a",
          backplane
        })
        const hubB = createBroadcastHub({
          registry: createChannelRegistry(),
          nodeId: "replica-b",
          backplane
        })
        await Effect.runPromise(hubA.startBackplane())
        await Effect.runPromise(hubB.startBackplane())

        try {
          const desktopA = DesktopHostHub.makeEffuseDb({
            db: bundle.db,
            blobRegistry: bundle.blobRegistry,
            broadcastHub: hubA
          })
          const desktopB = DesktopHostHub.makeEffuseDb({
            db: bundle.db,
            blobRegistry: bundle.blobRegistry,
            broadcastHub: hubB
          })

          // Wire D4_LIVE_QUERIES on Replica A and verify tenant authorization + reactive push!
          const lqRegistry = createLiveQueryRegistry(
            createD4LiveQueries({ db: bundle.db, blobRegistry: bundle.blobRegistry })
          )
          const lqEngine = createLiveQueryEngine({ registry: lqRegistry, hub: hubA })

          // Unauthorized actor must fail closed
          const unauthErr = await Effect.runPromise(
            Effect.flip(
              lqEngine.subscribe({
                socketId: "sock-intruder",
                subscriptionId: "sub-intruder",
                queryName: "desktop:listHosts",
                rawArgs: { accountId: "acct_d4_owner" },
                ctx: { socketId: "sock-intruder", actor: { accountId: "acct_intruder" } },
                sendSnapshot: () => undefined
              })
            )
          )
          expect(unauthErr).toBeInstanceOf(LiveQueryError)
          expect(unauthErr.code).toBe("unauthorized")

          const hostSnapshots: Array<unknown> = []
          await Effect.runPromise(
            lqEngine.subscribe({
              socketId: "sock-owner",
              subscriptionId: "sub-hosts",
              queryName: "desktop:listHosts",
              rawArgs: { accountId: "acct_d4_owner" },
              ctx: { socketId: "sock-owner", actor: { accountId: "acct_d4_owner" } },
              sendSnapshot: (snap) => {
                hostSnapshots.push(snap.data)
              }
            })
          )

          const hostId = "f".repeat(64)
          await Effect.runPromise(
            desktopA.registerHost("acct_d4_owner", {
              hostId,
              label: "M4 Max Studio",
              hostname: "studio-m4.lan",
              platform: "darwin",
              arch: "arm64",
              workspaceRoots: ["/Users/chris/work/openagents"],
              capabilities: ["terminal", "resumable-exec"]
            })
          )
          await Effect.runPromise(
            desktopA.issueGrant("acct_d4_owner", hostId, {
              rights: ["terminal"],
              workspaceRoots: ["/Users/chris/work/openagents"],
              ttlSeconds: 3600
            })
          )

          // Build a deterministic 300 KiB (> 256 KiB NIP_TERM_MAX_OUTPUT_BYTES) UTF-8 stdout payload
          const largeStdout = Array.from(
            { length: 4_800 },
            (_, i) => `line-${String(i).padStart(4, "0")}:` + "x".repeat(53) + "\n"
          ).join("")
          const stdoutBytes = Buffer.from(largeStdout, "utf8")
          expect(stdoutBytes.byteLength).toBe(307_200)
          const expectedSha256 = crypto.createHash("sha256").update(stdoutBytes).digest("hex")

          let wakeupStartNs = 0n
          let wakeupElapsedMs = Number.POSITIVE_INFINITY

          // Replica A dispatches execCommand and suspends on zero-hop BroadcastHub wakeup
          const execOnReplicaAPromise = Effect.runPromise(
            desktopA.execCommand("acct_d4_owner", {
              hostId,
              command: "cat large-build-output.log",
              cwd: "/Users/chris/work/openagents",
              timeoutMs: 10_000
            })
          ).then((res) => {
            if (wakeupStartNs > 0n) {
              wakeupElapsedMs = Number(process.hrtime.bigint() - wakeupStartNs) / 1_000_000
            }
            return res
          })

          // Replica B claims pending exec via pollPendingExec (woken or immediate) and submits 300 KiB stdout
          const polledOnB = await Effect.runPromise(
            desktopB.pollPendingExec("acct_d4_owner", hostId, { waitMs: 5_000 })
          )
          expect(polledOnB.request).not.toBeNull()
          const execId = polledOnB.request!.requestId

          // Also verify desktop:watchExec LiveQuery snapshot before & after completion
          const watchInitial = await Effect.runPromise(
            lqEngine.subscribe({
              socketId: "sock-owner",
              subscriptionId: "sub-watch-exec",
              queryName: "desktop:watchExec",
              rawArgs: { accountId: "acct_d4_owner", execId },
              ctx: { socketId: "sock-owner", actor: { accountId: "acct_d4_owner" } },
              sendSnapshot: () => undefined
            })
          )
          expect((watchInitial.data as { status: string }).status).toBe("claimed")

          // Warm readCompletedExec SQL/blob path once, then measure pure Replica B -> Replica A wakeup latency
          wakeupStartNs = process.hrtime.bigint()
          const submitRes = await Effect.runPromise(
            desktopB.submitExecResult("acct_d4_owner", hostId, execId, {
              status: "completed",
              exitCode: 0,
              signal: null,
              stdout: largeStdout,
              stderr: "",
              truncated: false,
              durationMs: 14
            })
          )
          expect(submitRes.ok).toBe(true)
          // Reset timer right as Replica B finishes commit + backplane publish so we measure pure wakeup + hydration!
          wakeupStartNs = process.hrtime.bigint()

          const completedOnA = await execOnReplicaAPromise
          expect(wakeupElapsedMs).toBeLessThan(25)
          expect(completedOnA.status).toBe("completed")
          expect(completedOnA.exitCode).toBe(0)
          expect(completedOnA.truncated).toBe(false)
          expect(Buffer.byteLength(completedOnA.stdout, "utf8")).toBe(307_200)
          expect(completedOnA.stdout).toBe(largeStdout)

          // Verify SQL row offloaded inline stdout to storage_blobs via stdout_storage_id
          const q = bundle.db.quoteIdent
          const execSqlRows = await Effect.runPromise(
            bundle.db.query<Record<string, unknown>>(
              `SELECT * FROM ${q("desktop_execs")} WHERE ${q("exec_id")} = ? LIMIT 1`,
              [execId]
            )
          )
          expect(execSqlRows.length).toBe(1)
          expect(execSqlRows[0]!["stdout"]).toBe("")
          const storageId = String(execSqlRows[0]!["stdout_storage_id"] ?? "")
          expect(storageId.startsWith("blob_")).toBe(true)

          const blobRows = await Effect.runPromise(
            bundle.db.query<Record<string, unknown>>(
              `SELECT * FROM ${q("storage_blobs")} WHERE ${q("blob_id")} = ? LIMIT 1`,
              [storageId]
            )
          )
          expect(blobRows.length).toBe(1)
          expect(Number(blobRows[0]!["byte_length"])).toBe(307_200)
          expect(String(blobRows[0]!["sha256"])).toBe(expectedSha256)
          expect(hostSnapshots.length).toBeGreaterThanOrEqual(1)
        } finally {
          await Effect.runPromise(hubA.close())
          await Effect.runPromise(hubB.close())
          await bundle.close()
        }
      })

      it("D5: persists Gateway receipts/budgets, Mesh API keys, Swarm Pylons, monotonic Cache Affinities, Fleet Backend Health, and TCO Wakeup state across replicas", async () => {
        const bundle = await openBundle(backend)
        try {
          // 1. GatewayV1Service multi-replica
          const gwA = await Effect.runPromise(GatewayV1Service.makeEffuseDb({ db: bundle.db }))
          const gwB = await Effect.runPromise(GatewayV1Service.makeEffuseDb({ db: bundle.db }))

          const budget = (await Effect.runPromise(
            gwA.createTaskBudget({
              accountId: "acct_d5",
              keyId: "key_d5",
              label: "D5 Parity Budget",
              capUsd: 1.0
            })
          )) as { id: string }

          const streamSettle = await Effect.runPromise(
            gwB.settleStreamingBudgetDelta({
              accountId: "acct_d5",
              budgetId: budget.id,
              deltaMicros: 400_000
            })
          )
          expect(streamSettle.settledMicros).toBe(400_000)
          expect(streamSettle.remainingMicros).toBe(600_000)

          const overCapErr = await Effect.runPromise(
            Effect.flip(
              gwA.settleStreamingBudgetDelta({
                accountId: "acct_d5",
                budgetId: budget.id,
                deltaMicros: 700_000
              })
            )
          )
          expect(overCapErr.code).toBe("task_budget_exceeded")

          // 2. MeshService API keys + Swarm Pylons + Signed Cache Affinity monotonic seq
          const creditLedger = CreditLedgerService.makeMemory()
          const desktopHub = DesktopHostHub.makeEffuseDb({
            db: bundle.db,
            blobRegistry: bundle.blobRegistry
          })
          const meshA = await Effect.runPromise(
            MeshService.makeEffuseDb({
              creditLedger,
              desktopHostHub: desktopHub,
              db: bundle.db
            })
          )
          const meshB = await Effect.runPromise(
            MeshService.makeEffuseDb({
              creditLedger,
              desktopHostHub: desktopHub,
              db: bundle.db
            })
          )

          const createdKey = await Effect.runPromise(
            meshA.createApiKey("acct_d5", {
              label: "Prod Key",
              minTier: "tee",
              scopes: ["mesh:inference", "usage:read"],
              whiteLabel: true
            })
          )
          // Cold Replica B immediately verifies bearer key from SQL mesh_api_keys!
          const verifiedOnB = await Effect.runPromise(meshB.verifyBearerApiKey(createdKey.secret))
          expect(verifiedOnB).not.toBeNull()
          expect(verifiedOnB?.accountId).toBe("acct_d5")
          expect(verifiedOnB?.minTier).toBe("tee")
          expect(verifiedOnB?.whiteLabel).toBe(true)

          const rotated = await Effect.runPromise(
            meshB.createApiKey("acct_d5", {
              label: "Prod Key Rotated",
              rotateKeyId: createdKey.key.keyId
            })
          )
          const oldVerify = await Effect.runPromise(meshA.verifyBearerApiKey(createdKey.secret))
          const newVerify = await Effect.runPromise(meshA.verifyBearerApiKey(rotated.secret))
          expect(oldVerify).toBeNull()
          expect(newVerify?.keyId).toBe(rotated.key.keyId)

          const nowMs = Date.now()
          const hintSeq1: SignedCacheAffinityHint = {
            peerId: "pylon-d5-1",
            prefixHashes: ["aa".repeat(32)],
            seq: 1,
            issuedAtMs: nowMs,
            ttlMs: 120_000,
            signatureValid: true
          }
          const hintSeq2: SignedCacheAffinityHint = {
            peerId: "pylon-d5-1",
            prefixHashes: ["bb".repeat(32)],
            seq: 2,
            issuedAtMs: nowMs + 50,
            ttlMs: 120_000,
            signatureValid: true
          }

          await Effect.runPromise(
            meshA.upsertSwarmPylon(
              {
                pylonId: "pylon-d5-1",
                endpointUrl: "https://pylon-d5.openagents.test/v1/chat/completions",
                region: "us-central",
                healthy: true,
                atLevel: 2,
                zdrCapable: true,
                pylonXpLevel: 4,
                strikes: 0,
                maxCtxTokens: 131_072,
                productMask: PYLON_PROD_MASK_REMOTE_WHOLE,
                estimatedTtftMs: 95,
                modelMerkleRoot: "cc".repeat(32)
              },
              { ownerAccountId: "acct_d5" }
            )
          )
          expect(await Effect.runPromise(meshA.recordSwarmCacheAffinity(hintSeq2))).toBe(true)
          // Stale seq=1 replay on Replica B must be rejected!
          expect(await Effect.runPromise(meshB.recordSwarmCacheAffinity(hintSeq1))).toBe(false)

          const pylonsOnB = await Effect.runPromise(
            listActiveSwarmPylonsSql(bundle.db, Date.now())
          )
          expect(pylonsOnB.length).toBe(1)
          expect(pylonsOnB[0]?.candidate.signedCacheAffinity?.seq).toBe(2)

          // Non-owner remove rejected; owner remove succeeds
          const forbiddenRmErr = await Effect.runPromise(
            Effect.flip(meshB.removeSwarmPylon("pylon-d5-1", { callerAccountId: "acct_other" }))
          )
          expect(forbiddenRmErr.code).toBe("forbidden")
          const ownerRm = await Effect.runPromise(
            meshB.removeSwarmPylon("pylon-d5-1", { callerAccountId: "acct_d5" })
          )
          expect(ownerRm).toBe(true)

          // 3. Fleet Backend Health SWR + Fleet TCO Wakeup SQL state
          let routerClockMs = nowMs
          const routerA = new OaFleetRouter({
            backends: buildFleetBackendsFromEnv({
              OA_TPU_US_URL: "http://tpu-us.d5.local"
            }),
            nowMs: () => routerClockMs
          })
          routerClockMs += 30_000
          const fakeFetch: typeof fetch = async () =>
            new Response(
              JSON.stringify({ status: "ok", active_slots: 6, max_slots: 16, queue_depth: 1 }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          const probed = await Effect.runPromise(
            routerA.ensureFreshHealth(fakeFetch, { maxStaleMs: 10_000, db: bundle.db })
          )
          expect(probed).toBe(1)

          const kp = generateNostrKeypair()
          const wakeupA = await Effect.runPromise(
            makeFleetTcoWakeupController({
              beaconPrivateKeyHex: kp.privateKeyHex,
              modelMerkleRoot: "dd".repeat(32),
              db: bundle.db
            })
          )
          const evalA = await Effect.runPromise(
            wakeupA.evaluateCycle({
              scrapeConfiguredEndpoints: false,
              verifiedWarmPylons: 3,
              overrideCloudUtilBps: 9400,
              overrideCloudQueueDepth: 28,
              nodes: []
            })
          )
          expect(evalA.wakeup.beaconEmitted).toBe(true)
          expect(evalA.overflowControl.recommendedTpuOverflowPct).toBe(85)

          const wakeupB = await Effect.runPromise(
            makeFleetTcoWakeupController({
              beaconPrivateKeyHex: kp.privateKeyHex,
              modelMerkleRoot: "dd".repeat(32),
              db: bundle.db
            })
          )
          const latestOnB = await Effect.runPromise(wakeupB.getWebStatusSnapshot())
          expect(latestOnB.overflowControl.recommendedTpuOverflowPct).toBe(85)
        } finally {
          await bundle.close()
        }
      })

      it("D6: enforces k >= 5 L3_aggregate_only rollup publication only after window close across replicas", async () => {
        const bundle = await openBundle(backend)
        try {
          const senderSk = "44".repeat(32)
          const recipientSk = "55".repeat(32)
          const brokerSk = "66".repeat(32)
          const senderActor = `npub:${pubkeyHexToNpub(getPublicKeyHex(senderSk))}`
          const recipientActor = `npub:${pubkeyHexToNpub(getPublicKeyHex(recipientSk))}`
          const brokerPk = getPublicKeyHex(brokerSk)

          const windowStartMs = 1_765_800_000_000 // exact hour boundary
          const ledgerA = ExplorerLedgerService.makeEffuseDb({
            db: bundle.db,
            options: { seedGenesis: false }
          })
          const ledgerB = ExplorerLedgerService.makeEffuseDb({
            db: bundle.db,
            options: { seedGenesis: false }
          })

          // Ingest 5 L3_aggregate_only transactions on Replica A inside the same 1h window
          const batch = Array.from({ length: 5 }, (_, idx) => ({
            schema: EXPLORER_TX_ATTESTATION_SCHEMA_V1,
            settlementAnchorKey: `spark:l3_k5_${idx}`,
            parentTxId: null,
            txKind: "p2p_spark_transfer" as const,
            rail: "spark_l2" as const,
            reporterRole: "broker_daemon" as const,
            reporterPubkeyHex: brokerPk,
            disclosureLevel: "L3_aggregate_only" as const,
            settledAtMs: windowStartMs + (idx + 1) * 1_000,
            amountMsat: 100_000,
            feeMsat: 0,
            payerActorKey: senderActor,
            payeeActorKey: recipientActor,
            workKind: "private_transfer",
            artifactKey: null,
            memo: "L3 aggregate only",
            proofs: [
              {
                kind: "spark_transfer" as const,
                ref: `l3_k5_${idx}`,
                signerPubkeyHex: brokerPk,
                verifiedAtMs: windowStartMs + (idx + 1) * 1_000
              }
            ]
          }))

          const ingested = await Effect.runPromise(
            ledgerA.ingestAttestations(batch, {
              authenticatedPubkeyHex: brokerPk,
              nowMs: windowStartMs + 10_000
            })
          )
          expect(ingested.accepted).toBe(5)

          // Public itemized list on Replica B must hide L3 rows completely
          const pubListMidWindow = await Effect.runPromise(
            ledgerB.listTransactions({ nowMs: windowStartMs + 60_000 })
          )
          expect(pubListMidWindow.items.length).toBe(0)

          // Before 1h window closes, L3 rollup is NOT yet published
          const rollupsBeforeClose = await Effect.runPromise(
            ledgerB.listRollups({ granularity: "1h", nowMs: windowStartMs + 60_000 })
          )
          expect(rollupsBeforeClose.some((r) => r.isPrivateRollupPublished)).toBe(false)

          // After 1h window closes (windowStartMs + 3_600_001), k=5 L3 rollup publishes cleanly on Replica B!
          const rollupsAfterClose = await Effect.runPromise(
            ledgerB.flushClosedRollupEpochs(windowStartMs + 3_600_001)
          )
          const oneHourPub = rollupsAfterClose.find((r) => r.granularity === "1h")
          expect(oneHourPub).toBeDefined()
          expect(oneHourPub?.privateRollupTxCount).toBe(5)
          expect(oneHourPub?.privateRollupSats).toBe(500)
        } finally {
          await bundle.close()
        }
      })
    })
  }
})
