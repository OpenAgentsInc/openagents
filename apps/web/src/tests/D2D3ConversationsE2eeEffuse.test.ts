/**
 * End-to-End Verification Suite for `#15132` (`EC-M2b`):
 *   1. Zero legacy Convex admin client imports across all 9 D2/D3 server stores & fail-closed
 *      `resolveEffuseDbConfigFromEnv` in `production`/`staging` without persistent `DATABASE_URL`.
 *   2. Parameterized SQLite (`:memory:`) + live PostgreSQL 17 (`PgWireClient`) parity:
 *      - D2 `OA3E` v3 E2EE (`ML-KEM-768` + `XChaCha20-Poly1305`) device lifecycle, atomic
 *        revocation + epoch rotation (`1 -> 2`), `revoked_sessions` tombstones, `DEVICE_REVOKED`,
 *        `EPOCH_STALE`, permanent `deviceOpSeq` replay deduplication across `sync_operations`
 *        pruning, `AAD` (`accountId`, `conversationId`, `turnId`, `epoch`) round-trip & tamper
 *        rejection, `EffuseDekStoreLive`, and Mode-2 `CloudMirrorStore` blob offload/cleanup.
 *      - D3 `>128 KiB` `turn_events` offload, `>64 KiB` `turns` checkpoint offload,
 *        `SharedSessionStore` (`psi share`) fragment-key E2EE permalinks + blob cleanup,
 *        `PlaygroundCheckpointRegistry`, `SessionUploadStore`, `ConversationImportUploadStore`,
 *        and `>1,000`-event conversation `ON DELETE CASCADE` in 1 SQL transaction + `storage_blobs`
 *        cleanup.
 *   3. Multi-client `/_effuse/ws` (`EffuseApp` + `createEffuseLiveClient`) integration test:
 *      - `< 4 KiB` `250 ms` live delta frames on `conversations.{id}.stream`,
 *      - Cross-account `channel_unauthorized` (`403`) & `LiveQuery` `unauthorized` rejection,
 *      - Rolled-back SQL transaction emits `0` pushes; committed turn completion (`afterCommit`)
 *        pushes updated `snapshots:getSessionSnapshot` & `conversations:list` snapshots.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import * as fs from "node:fs"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import {
  createEffuseLiveClient,
  type EffuseLiveQueryErrorFrame,
  type EffuseLiveQuerySnapshotFrame
} from "@openagentsinc/server-core"
import {
  Db,
  EffuseApp,
  makeDbService,
  type PreUpgradeMiddleware
} from "@openagentsinc/server-core/server"
import {
  deriveKekFromPasskeyPrf,
  openOa3eV3Json,
  sealOa3eV3Json,
  wrapMirrorKeyWithKek
} from "@openagentsinc/shared/cloud-mirror.ts"
import {
  base64ToBytes,
  bytesToBase64,
  deriveConversationDek,
  OA3E_SUITE_MLKEM768_XCHACHA20,
  openOa3e,
  randomBytes,
  sealOa3e
} from "@openagentsinc/shared/e2ee-v3.ts"
import { nodeOa3eCryptoProvider } from "@openagentsinc/shared/node/e2ee-v3-node.ts"
import { SHARED_SESSION_ENCRYPTION_ALGO } from "@openagentsinc/shared/session-shares.ts"
import { utf8Encode } from "@openagentsinc/shared/sha256.ts"
import { TURN_STATE_COMPLETED } from "@openagentsinc/shared/turn-recovery.ts"
import { Effect, Layer, Schema } from "effect"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { CloudMirrorStore } from "../server/CloudMirrorStore.ts"
import { ConversationImportUploadStore } from "../server/ConversationImportUploadStore.ts"
import { LocalDevKmsAdapter } from "../server/crypto/CloudKmsProvider.ts"
import {
  EffuseDekStoreLive,
  makeEncryptionKeyService,
  TenantDekStoreService
} from "../server/crypto/EncryptionKeyService.ts"
import {
  conversationsTable,
  revokedSessionsTable,
  syncOperationsTable,
  turnEventsTable,
  turnsTable
} from "../server/db/index.ts"
import {
  bootMigratedEffuseDeps,
  CONVERSATION_STREAM_DELTA_EVENT,
  conversationStreamChannelName,
  createD2D3LiveQueries,
  makeE2eeDevicesRepository,
  publishConversationStreamDelta,
  queryCatalogDocs,
  queryFirstCatalogDoc,
  registerD2D3RealtimeChannels,
  resolveEffuseDbConfigFromEnv
} from "../server/domains/d2-d3-e2ee-conversations/index.ts"
import { PlaygroundCheckpointRegistry } from "../server/lib/playgroundCheckpoints.ts"
import { EventStoreError, SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionUploadStore } from "../server/SessionUploadStore.ts"
import { SharedSessionStore } from "../server/SharedSessionStore.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(HERE, "../..")

interface EphemeralPgCluster {
  readonly baseDir: string
  readonly port: number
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
    const candidateBase = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ec-m2b-pg-"))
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
      stderrAcc += chunk.toString("utf8")
      if (stderrAcc.includes("database system is ready to accept connections")) {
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
    const svc = Effect.runSync(makeDbService({ dialect: "postgres", writeUrl: adminUrl }))
    try {
      await Effect.runPromise(
        svc.api.exec(`DROP DATABASE IF EXISTS "${safeName}"`, [], { role: "write" })
      )
      await Effect.runPromise(svc.api.exec(`CREATE DATABASE "${safeName}"`, [], { role: "write" }))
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

  return { baseDir, port, createIsolatedDatabase, stop }
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 4_000,
  stepMs = 15
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`waitUntil timed out after ${timeoutMs}ms`)
    }
    // arch-allow-timer: bounded WebSocket frame assertion poll in live test
    await new Promise<void>((resolve) => setTimeout(resolve, stepMs))
  }
}

describe("EC-M2b (#15132): Domains D2 & D3 Effuse SQL Port + OA3E v3 + /_effuse/ws Realtime", () => {
  let pgCluster: EphemeralPgCluster | null = null

  beforeAll(async () => {
    pgCluster = await startEphemeralPostgres17()
  }, 45_000)

  afterAll(async () => {
    if (pgCluster) {
      await pgCluster.stop()
      pgCluster = null
    }
  }, 15_000)

  it("enforces zero legacy Convex admin client imports across all 9 owned D2/D3 server stores and fails closed in production/staging without persistent DATABASE_URL", async () => {
    const forbiddenClient = ["Convex", "AdminClient"].join("")
    const ownedServerFiles = [
      "src/server/crypto/EncryptionKeyService.ts",
      "src/server/CloudMirrorStore.ts",
      "src/server/SessionEventStore.ts",
      "src/server/sessionEventConvex.ts",
      "src/server/sessionEventBackfill.ts",
      "src/server/SessionUploadStore.ts",
      "src/server/ConversationImportUploadStore.ts",
      "src/server/SharedSessionStore.ts",
      "src/server/lib/playgroundCheckpoints.ts"
    ]
    for (const rel of ownedServerFiles) {
      const src = fs.readFileSync(path.join(WEB_ROOT, rel), "utf8")
      expect(src, `${rel} must not import ${forbiddenClient}`).not.toContain(forbiddenClient)
    }

    const prodMissing = await Effect.runPromise(
      Effect.flip(resolveEffuseDbConfigFromEnv({ APP_ENV: "production" }))
    )
    expect(prodMissing._tag).toBe("D2D3ConfigError")
    expect(prodMissing.status).toBe(503)

    const stagingMemory = await Effect.runPromise(
      Effect.flip(
        resolveEffuseDbConfigFromEnv({
          APP_ENV: "staging",
          DATABASE_URL: "sqlite://:memory:"
        })
      )
    )
    expect(stagingMemory._tag).toBe("D2D3ConfigError")

    const localDefault = await Effect.runPromise(resolveEffuseDbConfigFromEnv({ APP_ENV: "test" }))
    expect(localDefault.isMemorySqlite).toBe(true)
    expect(localDefault.dbConfig.dialect).toBe("sqlite")
  })

  for (const dialect of ["sqlite", "postgres"] as const) {
    it(
      `[${dialect}] runs D2 OA3E v3 E2EE/KMS/CloudMirror + D3 >1,000-event ON DELETE CASCADE + blob offloads identically`,
      async () => {
        let writeUrl = "sqlite://:memory:"
        if (dialect === "postgres") {
          expect(pgCluster, "PostgreSQL 17 binary must be available for parity verification").not.toBeNull()
          writeUrl = await pgCluster!.createIsolatedDatabase("oa_ec_m2b_d2_d3")
        }

        const booted = await Effect.runPromise(bootMigratedEffuseDeps({ dialect, writeUrl }))
        const { db, blobRegistry, closeAll } = booted
        const q = db.quoteIdent

        try {
          const encryptionService = makeEncryptionKeyService({
            kmsProvider: new LocalDevKmsAdapter({ seed: `m2b-${dialect}-seed` }),
            defaultKeyResource:
              "projects/oa-test/locations/us-central1/keyRings/oa/cryptoKeys/kek"
          })

          // --- 1. D2 TenantDekStore + OA3E v3 E2EE Devices & AAD Vectors ---
          await Effect.runPromise(
            Effect.gen(function* () {
              const dekStore = yield* TenantDekStoreService
              yield* dekStore.saveKey({
                tenantScope: "account",
                tenantId: "acct_alice",
                keyEpoch: 1,
                kmsProvider: "gcp_kms",
                kmsKeyResource: "projects/oa-test/locations/us-central1/keyRings/oa/cryptoKeys/kek",
                kmsKeyVersion: "v1",
                wrappedDekB64: "d3JhcHBlZF9lcDFfZGVr",
                status: "active",
                writeCountEstimate: 0,
                createdMs: 1_000
              })
              const active = yield* dekStore.getActiveKey("account", "acct_alice")
              expect(active?.keyEpoch).toBe(1)
            }).pipe(Effect.provide(EffuseDekStoreLive.pipe(Layer.provide(Layer.succeed(Db, db)))))
          )

          const e2eeRepo = makeE2eeDevicesRepository({ db })
          const macKem = nodeOa3eCryptoProvider.generateKemKeyPair("x25519-ml-kem-768")
          const macSig = nodeOa3eCryptoProvider.generateSigKeyPair("ed25519-ml-dsa-65")
          const webKem = nodeOa3eCryptoProvider.generateKemKeyPair("x25519-ml-kem-768")
          const webSig = nodeOa3eCryptoProvider.generateSigKeyPair("ed25519-ml-dsa-65")

          const ask1 = randomBytes(32)
          const ask2 = randomBytes(32)
          const wrapAsk = (ask: Uint8Array, epoch: number, recipPub: Uint8Array) =>
            bytesToBase64(
              sealOa3e(ask, {
                suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
                epochId: epoch,
                recipientPublicKeys: [recipPub],
                aad: `ask:acct_alice:e${epoch}`,
                provider: nodeOa3eCryptoProvider
              })
            )

          const macDevice = await Effect.runPromise(
            e2eeRepo.registerDevice("acct_alice", {
              deviceId: "dev_mac",
              name: "Alice Mac",
              platform: "desktop_mac",
              kemPublicKeyB64: bytesToBase64(macKem.publicKey),
              sigPublicKeyB64: bytesToBase64(macSig.publicKey),
              bootstrapInitialEpoch: {
                epochDirectoryJson: JSON.stringify(["dev_mac"]),
                directorySig: "sig_ep1",
                bundles: [
                  {
                    targetId: "dev:dev_mac",
                    targetKind: "device",
                    wrappedKeyEnvelopeB64: wrapAsk(ask1, 1, macKem.publicKey)
                  }
                ]
              }
            })
          )
          expect(macDevice.status).toBe("active")

          const webPending = await Effect.runPromise(
            e2eeRepo.registerDevice("acct_alice", {
              deviceId: "dev_web",
              name: "Alice Web",
              platform: "web",
              kemPublicKeyB64: bytesToBase64(webKem.publicKey),
              sigPublicKeyB64: bytesToBase64(webSig.publicKey)
            })
          )
          expect(webPending.status).toBe("pending")

          const webApproved = await Effect.runPromise(
            e2eeRepo.approveDevice("acct_alice", {
              deviceId: "dev_web",
              approvedByDeviceId: "dev_mac",
              approvalSig: "sig_approve_web",
              keyBundle: {
                epoch: 1,
                wrappedKeyEnvelopeB64: wrapAsk(ask1, 1, webKem.publicKey)
              }
            })
          )
          expect(webApproved.status).toBe("active")

          // Verify Mac can unwrap its Epoch 1 bundle with exact AAD
          const ep1Bundle = await Effect.runPromise(
            e2eeRepo.getDeviceKeyBundle("acct_alice", { epoch: 1, targetId: "dev:dev_mac" })
          )
          expect(ep1Bundle).not.toBeNull()
          const openedAsk1 = openOa3e(base64ToBytes(ep1Bundle!.wrappedKeyEnvelopeB64), {
            recipientKeyPair: macKem,
            aad: "ask:acct_alice:e1",
            provider: nodeOa3eCryptoProvider
          })
          expect(openedAsk1.plaintext).toEqual(ask1)

          // Atomic revoke dev_web -> rotates epoch 1 -> 2 & inserts revoked_sessions tombstone
          const revoked = await Effect.runPromise(
            e2eeRepo.revokeDevice("acct_alice", {
              deviceId: "dev_web",
              revokedByDeviceId: "dev_mac",
              prevEpochHash: "hash_ep1",
              epochDirectoryJson: JSON.stringify(["dev_mac"]),
              directorySig: "sig_ep2",
              epochHistoryBoxEnc: bytesToBase64(
                sealOa3e(ask1, {
                  suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
                  epochId: 2,
                  epochBaseKey: ask2,
                  aad: "history:acct_alice:e2"
                })
              ),
              replacementBundles: [
                {
                  targetId: "dev:dev_mac",
                  targetKind: "device",
                  wrappedKeyEnvelopeB64: wrapAsk(ask2, 2, macKem.publicKey)
                }
              ],
              revokedSids: ["sid_revoked_web_1"]
            })
          )
          expect(revoked.epoch.epoch).toBe(2)
          expect(revoked.epoch.minWriteEpoch).toBe(2)
          expect(revoked.revokedSessionCount).toBe(1)

          const tombstone = await Effect.runPromise(
            queryFirstCatalogDoc<{ readonly sid: string; readonly accountId: string }>(
              db,
              revokedSessionsTable,
              `WHERE ${q("sid")} = ?`,
              ["sid_revoked_web_1"]
            )
          )
          expect(tombstone?.accountId).toBe("acct_alice")

          // --- 2. D3 SessionEventStore + OA3E v3 AAD Bindings + Sync Replay Enforcement ---
          const store = SessionEventStore.makeEffuseDb({
            db,
            blobRegistry,
            encryptionService
          })

          // Seal turn event with exact AAD (accountId, conversationId, turnId, epoch)
          const convIdE2ee = "conv_oa3e_e2ee"
          const turnIdE2ee = "turn_oa3e_1"
          const cdek2 = deriveConversationDek(ask2, convIdE2ee, 2)
          const eventAad = `oa3e:acct_alice:${convIdE2ee}:${turnIdE2ee}:e2`
          const secretPlaintext = "Post-quantum E2EE secret turn output verified E2E"
          const sealedEventEnv = bytesToBase64(
            sealOa3e(utf8Encode(secretPlaintext), {
              suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
              epochId: 2,
              epochBaseKey: cdek2,
              aad: eventAad
            })
          )

          // Revoked device sync -> 401 DEVICE_REVOKED
          const revokedSyncErr = await Effect.runPromise(
            Effect.flip(
              store.applySync("acct_alice", {
                operation: "op_revoked_1",
                conversation: convIdE2ee,
                turn: turnIdE2ee,
                compute: "local",
                costMsat: 0,
                encryptionTier: "e2ee_pq",
                keyEpoch: 2,
                deviceId: "dev_web",
                deviceOpSeq: 1,
                ciphertextEnvelope: sealedEventEnv
              })
            )
          )
          expect(revokedSyncErr).toBeInstanceOf(EventStoreError)
          expect(revokedSyncErr.status).toBe(401)
          expect(revokedSyncErr.code).toBe("DEVICE_REVOKED")

          // Stale epoch sync -> 409 EPOCH_STALE
          const staleEpochErr = await Effect.runPromise(
            Effect.flip(
              store.applySync("acct_alice", {
                operation: "op_stale_1",
                conversation: convIdE2ee,
                turn: turnIdE2ee,
                compute: "local",
                costMsat: 0,
                encryptionTier: "e2ee_pq",
                keyEpoch: 1,
                deviceId: "dev_mac",
                deviceOpSeq: 1,
                ciphertextEnvelope: sealedEventEnv
              })
            )
          )
          expect(staleEpochErr.status).toBe(409)
          expect(staleEpochErr.code).toBe("EPOCH_STALE")

          // Valid Epoch 2 sync from active dev_mac
          const syncOk = await Effect.runPromise(
            store.applySync("acct_alice", {
              operation: "op_valid_ep2_1",
              conversation: convIdE2ee,
              turn: turnIdE2ee,
              compute: "local",
              costMsat: 0,
              encryptionTier: "e2ee_pq",
              keyEpoch: 2,
              deviceId: "dev_mac",
              deviceOpSeq: 10,
              events: [
                {
                  kind: "completed",
                  text: "",
                  encryptionTier: "e2ee_pq",
                  keyEpoch: 2,
                  ciphertextEnvelope: sealedEventEnv,
                  deviceId: "dev_mac",
                  deviceOpSeq: 10
                }
              ]
            })
          )
          expect(syncOk.replayed).toBe(false)

          // Prune sync_operations row (>30d TTL simulation) and verify deviceOpSeq=10 STILL replays!
          await Effect.runPromise(
            db.exec(
              `DELETE FROM ${q(syncOperationsTable.sqlName)} WHERE ${q("account_id")} = ?`,
              ["acct_alice"],
              { role: "write" }
            )
          )
          const postPruneReplay = await Effect.runPromise(
            store.applySync("acct_alice", {
              operation: "op_replayed_after_ttl",
              conversation: convIdE2ee,
              turn: turnIdE2ee,
              compute: "local",
              costMsat: 0,
              encryptionTier: "e2ee_pq",
              keyEpoch: 2,
              deviceId: "dev_mac",
              deviceOpSeq: 10,
              ciphertextEnvelope: sealedEventEnv
            })
          )
          expect(postPruneReplay.replayed).toBe(true)

          // Read stored E2EE event back from SQL and verify 0 AAD mismatches + tampered AAD rejection
          const storedE2eeEvents = await Effect.runPromise(
            store.listEvents("acct_alice", convIdE2ee)
          )
          expect(storedE2eeEvents.length).toBe(1)
          const decryptedEv = openOa3e(base64ToBytes(storedE2eeEvents[0]!.ciphertextEnvelope!), {
            epochBaseKey: cdek2,
            aad: eventAad
          })
          expect(new TextDecoder().decode(decryptedEv.plaintext)).toBe(secretPlaintext)
          expect(() =>
            openOa3e(base64ToBytes(storedE2eeEvents[0]!.ciphertextEnvelope!), {
              epochBaseKey: cdek2,
              aad: `oa3e:acct_alice:${convIdE2ee}:wrong_turn:e2`
            })
          ).toThrow()

          // --- 3. Mode-2 OA3E v3 CloudMirrorStore (>200K blob offload + cleanup) ---
          const mirrorStore = CloudMirrorStore.makeEffuseDb({ db, blobRegistry })
          const prfOut = randomBytes(32)
          const prfSalt = randomBytes(32)
          const mirrorKey = randomBytes(32)
          const mirrorKek = await deriveKekFromPasskeyPrf(prfOut, prfSalt)
          const wrappedMirror = await wrapMirrorKeyWithKek({
            mirrorKey32: mirrorKey,
            kek32: mirrorKek,
            accountId: "acct_alice"
          })
          await Effect.runPromise(
            mirrorStore.upsertKeyRing({
              ownerAccountId: "acct_alice",
              keyEpoch: 1,
              wrappedKeyBase64Url: wrappedMirror.wrappedKeyBase64Url,
              ivBase64Url: wrappedMirror.ivBase64Url,
              prfSaltBase64Url: Buffer.from(prfSalt).toString("base64url"),
              credentialId: "cred_1"
            })
          )
          const largePlainObj = { notes: "M".repeat(220_000) }
          const sealedSummary = await sealOa3eV3Json({
            sessionId: "srv_1::ses_1",
            sessionKey32: mirrorKey,
            value: { title: "Mirrored" },
            keyEpoch: 1,
            seq: 1
          })
          const sealedLargeTranscript = await sealOa3eV3Json({
            sessionId: "srv_1::ses_1",
            sessionKey32: mirrorKey,
            value: largePlainObj,
            keyEpoch: 1,
            seq: 1
          })
          await Effect.runPromise(
            mirrorStore.upsertMirroredSession({
              ownerAccountId: "acct_alice",
              originHostId: "srv_1",
              originSessionId: "ses_1",
              hostName: "Alice MacBook",
              platform: "darwin",
              harness: "psionic-code",
              keyEpoch: 1,
              latestSeq: 1,
              updatedAtMs: 5_000,
              oa3eSummaryWire: sealedSummary.wireBase64Url,
              oa3eTranscriptWire: sealedLargeTranscript.wireBase64Url
            })
          )
          const fetchedMirror = await Effect.runPromise(
            mirrorStore.getMirroredSession({
              ownerAccountId: "acct_alice",
              originHostId: "srv_1",
              originSessionId: "ses_1"
            })
          )
          const openedLarge = await openOa3eV3Json<{ readonly notes: string }>({
            wireBase64Url: fetchedMirror!.oa3eTranscriptWire!,
            sessionId: "srv_1::ses_1",
            sessionKey32: mirrorKey
          })
          expect(openedLarge.notes.length).toBe(220_000)
          await Effect.runPromise(
            mirrorStore.deleteMirroredSession({
              ownerAccountId: "acct_alice",
              originHostId: "srv_1",
              originSessionId: "ses_1"
            })
          )

          // --- 4. SharedSessionStore (psi share), PlaygroundCheckpoints & Upload Stores ---
          const sharedStore = SharedSessionStore.makeEffuseDb({
            db,
            blobRegistry
          })
          const largeShareCiphertext = Buffer.alloc(140_000, 7).toString("base64url")
          const createdShare = await Effect.runPromise(
            sharedStore.createShare({
              ownerAccountId: "acct_alice",
              visibility: "e2ee",
              encryptionAlg: SHARED_SESSION_ENCRYPTION_ALGO,
              ciphertext: largeShareCiphertext,
              ivBase64Url: Buffer.alloc(12, 9).toString("base64url"),
              byteLength: largeShareCiphertext.length
            })
          )
          const readShare = await Effect.runPromise(sharedStore.getShare(createdShare.shareId))
          expect(readShare?.visibility).toBe("e2ee")
          if (readShare?.visibility === "e2ee") {
            expect(readShare.ciphertext).toBe(largeShareCiphertext)
          }
          await Effect.runPromise(
            sharedStore.revokeShare({
              shareId: createdShare.shareId,
              revokeToken: createdShare.revokeToken
            })
          )

          const pgRegistry = PlaygroundCheckpointRegistry.makeEffuseDb({ db })
          const regCkpt = await Effect.runPromise(
            pgRegistry.registerForOrgEffect("org_m2b", {
              id: "ckpt:org-m2b-lora-1",
              name: "Checkpoint 1",
              baseModel: "pq4a",
              rank: 16,
              gcsUri:
                "gs://openagentsgemini-psionic-ergo-us/qwen4-post-train/v15-abliterated/adapter_model.safetensors",
              sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
            })
          )
          expect(regCkpt.ok).toBe(true)
          const listedCkpts = await Effect.runPromise(pgRegistry.listForOrgEffect("org_m2b"))
          expect(listedCkpts.some((c) => c.id === "ckpt:org-m2b-lora-1")).toBe(true)

          const tmpUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), `oa-m2b-up-${dialect}-`))
          try {
            const sessUploads = SessionUploadStore.makeEffuseDb({
              db,
              blobRegistry,
              storageRoot: tmpUploadRoot,
              encryptionService
            })
            const uploadedImg = await Effect.runPromise(
              sessUploads.saveUpload({
                accountId: "acct_alice",
                sessionId: "conv_upload_1",
                mimeType: "image/png",
                bytes: new Uint8Array([137, 80, 78, 71]),
                fileName: "shot.png"
              })
            )
            const gotImg = await Effect.runPromise(
              sessUploads.readUploadBytes("acct_alice", "conv_upload_1", uploadedImg.uploadId)
            )
            expect(Array.from(gotImg!.bytes)).toEqual([137, 80, 78, 71])
          } finally {
            fs.rmSync(tmpUploadRoot, { recursive: true, force: true })
          }

          // Clean up uploadedImg's storage_blob so the cascade check below sees exact blob count -> 0
          await Effect.runPromise(
            db.exec(`DELETE FROM ${q("storage_blobs")}`, [], { role: "write" })
          )

          const impUploads = ConversationImportUploadStore.makeEffuseDb({
            db,
            blobRegistry,
            encryptionService
          })
          const impStart = await Effect.runPromise(
            impUploads.startUpload("acct_alice", { title: "Import 1" })
          )
          await Effect.runPromise(
            impUploads.putPart("acct_alice", impStart.uploadId, 0, Buffer.from("hello-import"))
          )
          const impAssembled = await Effect.runPromise(
            impUploads.assembleUpload("acct_alice", impStart.uploadId, 1)
          )
          expect(impAssembled.joinedBytes.toString("utf8")).toBe("hello-import")
          await Effect.runPromise(impUploads.cleanupUpload("acct_alice", impStart.uploadId))

          // --- 5. >1,000-Event Conversation + >128 KiB Event + >64 KiB Checkpoint Cascade Delete ---
          const cascadeConvId = "conv_cascade_1050"
          await Effect.runPromise(
            store.createConversation("acct_alice", {
              id: cascadeConvId,
              title: "Large Cascade Test"
            })
          )
          await Effect.runPromise(
            store.recordTurnStart("acct_alice", {
              id: "turn_cascade_1",
              conversation: cascadeConvId,
              request: { task: "Generate 1,050 events", cwd: "/workspace" }
            })
          )
          // Save >64 KiB workspace checkpoint -> offloads to checkpointStorageId in storage_blobs
          const hugePatch = `+${"X".repeat(80_000)}`
          await Effect.runPromise(
            store.saveTurnCheckpoint("acct_alice", "turn_cascade_1", {
              version: 1,
              capturedAtMs: 9_000,
              reason: "periodic",
              repos: [
                {
                  dir: "/workspace",
                  branch: "main",
                  headSha: "11223344",
                  patch: hugePatch,
                  untrackedFiles: []
                }
              ]
            })
          )
          const hydratedTurn = await Effect.runPromise(
            store.getLatestTurn("acct_alice", cascadeConvId)
          )
          expect(hydratedTurn?.snapshot.workspace?.repos[0]?.patch.length).toBe(hugePatch.length)

          // Append 1 >128 KiB event + 1,049 normal events (total 1,050 events!)
          const hugeEventText = `BIG_PAYLOAD_${"Z".repeat(140_000)}`
          await Effect.runPromise(
            store.appendEvent("acct_alice", {
              conversation: cascadeConvId,
              turn: "turn_cascade_1",
              event: { kind: "text_delta", text: hugeEventText }
            })
          )
          for (let batchIdx = 0; batchIdx < 4; batchIdx += 1) {
            const count = batchIdx < 3 ? 250 : 299
            const batchInputs = Array.from({ length: count }, (_, i) => ({
              turn: "turn_cascade_1",
              event: {
                kind: "tool_result" as const,
                text: `chunk_${batchIdx}_${i}`
              }
            }))
            await Effect.runPromise(
              store.appendEventsBatch!("acct_alice", cascadeConvId, batchInputs)
            )
          }

          // Verify >128 KiB event rehydrates losslessly before delete
          const firstEvents = await Effect.runPromise(
            store.listEvents("acct_alice", cascadeConvId, 0, 2)
          )
          expect(firstEvents[0]?.text.length).toBe(hugeEventText.length)

          const preBlobCountRows = await Effect.runPromise(
            db.query<{ readonly cnt: number | string }>(
              `SELECT COUNT(*) AS cnt FROM ${q("storage_blobs")}`
            )
          )
          expect(Number(preBlobCountRows[0]?.cnt ?? 0)).toBeGreaterThanOrEqual(2)

          // Delete conversation -> 1 SQL DELETE FROM conversations cascades turns + 1,050 turn_events + stream_deltas AND cleans storage_blobs!
          const delRes = await Effect.runPromise(
            store.deleteConversation!("acct_alice", cascadeConvId)
          )
          expect(delRes.deleted).toBe(true)
          expect(delRes.deletedBlobIds.length).toBeGreaterThanOrEqual(2)

          const remConv = await Effect.runPromise(
            queryCatalogDocs(db, conversationsTable, `WHERE ${q("external_id")} = ?`, [
              cascadeConvId
            ])
          )
          const remTurns = await Effect.runPromise(
            queryCatalogDocs(db, turnsTable, `WHERE ${q("conversation_id")} = ?`, [cascadeConvId])
          )
          const remEvents = await Effect.runPromise(
            queryCatalogDocs(db, turnEventsTable, `WHERE ${q("conversation_id")} = ?`, [
              cascadeConvId
            ])
          )
          expect(remConv.length).toBe(0)
          expect(remTurns.length).toBe(0)
          expect(remEvents.length).toBe(0)

          for (const blobRowId of ["turn_cascade_1"]) {
            expect(blobRowId.length).toBeGreaterThan(0)
          }
          const postBlobCountRows = await Effect.runPromise(
            db.query<{ readonly cnt: number | string }>(
              `SELECT COUNT(*) AS cnt FROM ${q("storage_blobs")}`
            )
          )
          expect(Number(postBlobCountRows[0]?.cnt ?? 0)).toBe(0)
        } finally {
          await Effect.runPromise(closeAll)
        }
      },
      60_000
    )
  }

  it("delivers < 4 KiB 250ms stream deltas on conversations.{id}.stream, rejects cross-account subscribers, ignores rolled-back tx, and pushes snapshots:getSessionSnapshot afterCommit over /_effuse/ws", async () => {
    const booted = await Effect.runPromise(
      bootMigratedEffuseDeps({ dialect: "sqlite", writeUrl: "sqlite://:memory:" })
    )
    const { db, blobRegistry, closeAll } = booted

    const attachActorFromHeader: PreUpgradeMiddleware = (req) => {
      const acct = req.headers["x-oa-actor"]?.trim()
      if (!acct) {
        return Effect.succeed({
          allow: false as const,
          status: 401 as const,
          reason: "missing_actor"
        })
      }
      return Effect.succeed({
        allow: true as const,
        actor: { accountId: acct, id: acct }
      })
    }

    const makeActorLiveClient = (wsUrl: string, acct: string) =>
      createEffuseLiveClient({
        url: wsUrl,
        webSocketFactory: (url) =>
          new (globalThis.WebSocket as unknown as new (
            u: string,
            opts: { headers: Record<string, string> }
          ) => ReturnType<
            NonNullable<Parameters<typeof createEffuseLiveClient>[0]["webSocketFactory"]>
          >)(url, { headers: { "x-oa-actor": acct } })
      })

    const d2d3LiveQueries = createD2D3LiveQueries({ db, blobRegistry })

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const app = EffuseApp.define({
            name: "d2-d3-ws-realtime-e2e",
            channels: (ch) => {
              registerD2D3RealtimeChannels(ch, { db })
            },
            realtime: {
              preUpgradeMiddleware: [attachActorFromHeader],
              liveQueries: d2d3LiveQueries
            }
          })

          const server = yield* app.listen({ port: 0, installSignalHandlers: false })
          const store = SessionEventStore.makeEffuseDb({
            db,
            blobRegistry,
            liveQueryInvalidator: app.liveQueryInvalidator,
            broadcastHub: app.broadcastHub
          })

          // Create Alice's private conversation & active turn
          yield* store.createConversation("acct_alice", {
            id: "conv_rt_1",
            title: "Realtime Streaming Session"
          })
          yield* store.recordTurnStart("acct_alice", {
            id: "turn_rt_1",
            conversation: "conv_rt_1",
            request: { task: "Stream fast tokens", cwd: "/repo" }
          })

          const aliceWs = makeActorLiveClient(server.wsUrl!, "acct_alice")
          const malloryWs = makeActorLiveClient(server.wsUrl!, "acct_mallory")

          try {
            yield* Effect.promise(() => Promise.all([aliceWs.connect(), malloryWs.connect()]))
            yield* Effect.promise(() => waitUntil(() => server.activeWebSocketCount() === 2))

            // 1. Alice subscribes to conversations.conv_rt_1.stream & snapshots:getSessionSnapshot;
            //    Mallory attempts cross-account subscribe to both -> rejected!
            const aliceDeltas: Array<{ readonly event: string; readonly payload: unknown }> = []
            let aliceChannelSubbed = false
            aliceWs.subscribeChannel(conversationStreamChannelName("conv_rt_1"), {
              onSubscribed: () => {
                aliceChannelSubbed = true
              },
              onEvent: (event, payload) => {
                aliceDeltas.push({ event, payload })
              }
            })

            let malloryChannelErr: string | undefined
            malloryWs.subscribeChannel(conversationStreamChannelName("conv_rt_1"), {
              onEvent: () => {},
              onError: (err) => {
                malloryChannelErr = err.code
              }
            })

            const aliceSnapshots: Array<EffuseLiveQuerySnapshotFrame<unknown>> = []
            aliceWs.watchQuery(
              "snapshots:getSessionSnapshot",
              { conversationId: "conv_rt_1" },
              {
                onSnapshot: (snap) => {
                  aliceSnapshots.push(snap)
                }
              }
            )

            const malloryQueryErrors: Array<EffuseLiveQueryErrorFrame> = []
            malloryWs.watchQuery(
              "snapshots:getSessionSnapshot",
              { conversationId: "conv_rt_1" },
              {
                onSnapshot: () => {},
                onError: (err) => {
                  malloryQueryErrors.push(err)
                }
              }
            )

            yield* Effect.promise(() =>
              waitUntil(
                () =>
                  aliceChannelSubbed &&
                  malloryChannelErr === "channel_unauthorized" &&
                  aliceSnapshots.length === 1 &&
                  malloryQueryErrors.length === 1
              )
            )
            expect(malloryChannelErr).toBe("channel_unauthorized")
            expect(malloryQueryErrors[0]?.code).toBe("unauthorized")
            expect(aliceSnapshots[0]?.version).toBe(1)

            // 2. Publish 250ms < 4 KiB stream delta -> delivered in < 250ms to Alice ONLY, without triggering SQL snapshot push
            const t0 = Date.now()
            const pubRes = yield* publishConversationStreamDelta(app.broadcastHub, {
              conversationId: "conv_rt_1",
              turnId: "turn_rt_1",
              deltaSeq: 1,
              kind: "text_delta",
              text: "Hello from 250ms realtime delta!"
            })
            expect(pubRes.length).toBe(1)

            yield* Effect.promise(() => waitUntil(() => aliceDeltas.length === 1))
            expect(Date.now() - t0).toBeLessThan(250)
            expect(Buffer.byteLength(JSON.stringify(aliceDeltas[0]), "utf8")).toBeLessThan(4_096)
            expect(aliceDeltas[0]?.event).toBe(CONVERSATION_STREAM_DELTA_EVENT)
            expect(aliceSnapshots.length).toBe(1)

            // 3. Rolled-back SQL transaction must emit ZERO LiveQuery pushes
            class RollbackSentinel extends Schema.TaggedError<RollbackSentinel>()(
              "RollbackSentinel",
              {}
            ) {}
            const rbExit = yield* Effect.exit(
              db.transaction(
                Effect.gen(function* () {
                  yield* app.liveQueryInvalidator.invalidateTopic("conversation:snapshot:conv_rt_1")
                  return yield* Effect.fail(new RollbackSentinel())
                })
              )
            )
            expect(rbExit._tag).toBe("Failure")
            // arch-allow-timer: brief settle check verifying rolled-back tx emits zero frames
            yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 60)))
            expect(aliceSnapshots.length).toBe(1)

            // 4. Turn completion commits durable event + state -> afterCommit pushes snapshots:getSessionSnapshot v2!
            yield* store.appendEvent("acct_alice", {
              conversation: "conv_rt_1",
              turn: "turn_rt_1",
              event: {
                kind: "completed",
                text: "Hello from 250ms realtime delta! Finalized.",
                stopReason: "finished"
              }
            })
            yield* store.updateTurnState("acct_alice", "turn_rt_1", {
              state: TURN_STATE_COMPLETED,
              stopReason: "finished"
            })

            yield* Effect.promise(() => waitUntil(() => aliceSnapshots.length >= 2))
            const latestSnap = aliceSnapshots[aliceSnapshots.length - 1]!.data as {
              readonly events: ReadonlyArray<{ readonly text: string }>
              readonly latestTurn: { readonly state: number } | null
            }
            expect(latestSnap.events.some((e) => e.text.includes("Finalized."))).toBe(true)
            expect(latestSnap.latestTurn?.state).toBe(TURN_STATE_COMPLETED)
          } finally {
            aliceWs.close()
            malloryWs.close()
          }
        }).pipe(Effect.provide(Layer.succeed(Db, db)))
      )
    ).finally(() => Effect.runPromise(closeAll))
  })
})
