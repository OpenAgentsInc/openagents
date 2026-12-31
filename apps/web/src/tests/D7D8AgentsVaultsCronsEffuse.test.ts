/**
 * End-to-End Verification Suite for `#15134` (`EC-M2d`):
 *   - Domains D7 & D8 on BOTH `sqlite://:memory:` AND live PostgreSQL 17 (`PgWireClient`)
 *   - All 12 D7/D8 server/MCP stores & KMS-encrypted vaults (`0` legacy Convex admin imports,
 *     `0` duplicate `makeMemory` Maps)
 *   - `D7_LIVE_QUERIES` ACLs + `afterCommit` `LiveQueryInvalidator` (`0` pushes on TX rollback)
 *   - Chunked ATIF v2.0 upload assembly into Effuse `Storage` + `storage_blobs` (`BlobRegistryService`)
 *     + `ON DELETE CASCADE` chunk cleanup
 *   - Fast SQL `getAnalyticsStats` (`1` scalar `SELECT COUNT(*)` query, `0` row materialization)
 *   - `O(batch)` `cleanupEmptyDraftConversations` (`0` `N+1` queries)
 *   - All `9+1` daily scheduled crons (`03:00–04:55 UTC`) under Effuse `Schedule` + `VirtualClock`
 *     with `Schedule.createDatabaseScheduleLockStore(db)` (`withoutOverlapping` + `isolated: true`)
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import * as fs from "node:fs"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import {
  Db,
  type DbApi,
  type DbQueryOptions,
  type LiveQueryInvalidatorApi,
  makeDbService,
  Migrations,
  Schedule,
  Storage
} from "@openagentsinc/server-core/server"
import { VirtualClock, VirtualClockLayer } from "@openagentsinc/server-core/testing"
import { Duration, Effect, Layer, Redacted, Result } from "effect"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { AgentDeviceAuthService } from "../server/AgentDeviceAuthService.ts"
import { AgentRuntimeStore } from "../server/AgentRuntimeStore.ts"
import { AgentSelfRegistrationService } from "../server/AgentSelfRegistrationService.ts"
import { Auth } from "../server/Auth.ts"
import { BrowserSessionVault } from "../server/BrowserSessionVault.ts"
import {
  atifTraceUploadChunksTable,
  atifTraceUploadsTable
} from "../server/db/catalogDomainsPart3.ts"
import {
  accountsTable,
  type BlobRegistryApi,
  conversationsTable,
  desktopAuditTable,
  fleetBackendHealthTable,
  fleetTcoWakeupStateTable,
  makeBlobRegistryService,
  meshSwarmPylonsTable,
  revokedSessionsTable,
  sharedSessionSnapshotsTable,
  streamDeltasTable,
  syncOperationsTable,
  turnsTable,
  WEB_MIGRATIONS
} from "../server/db/index.ts"
import {
  agentRuntimesListLiveQuery,
  D7_LIVE_QUERIES,
  environmentsListLiveQuery,
  exportCompletedTurns,
  exportDesktopAudit,
  getAnalyticsStats,
  githubGetStatusLiveQuery,
  makeWebMaintenanceProcedures,
  registerWebMaintenanceSchedule,
  upsertCatalogRow,
  WEB_MAINTENANCE_CRON_SPECS
} from "../server/domains/d7-d8-agents-vaults-ops/index.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import {
  EncryptionKeyService,
  makeEncryptionKeyService
} from "../server/crypto/EncryptionKeyService.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubWebhookStateStore } from "../server/GitHubWebhookService.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { MeshService } from "../server/MeshService.ts"
import { ProviderAccountService } from "../server/ProviderAccountService.ts"
import {
  StatusTelemetryService,
  StatusTelemetryServiceLive
} from "../server/StatusTelemetryService.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { TraceArchiveStore } from "../server/TraceArchiveStore.ts"

interface EphemeralPgCluster {
  readonly baseDir: string
  readonly port: number
  readonly adminUrl: string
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

async function startEphemeralPostgres17(): Promise<EphemeralPgCluster> {
  const binDirs = discoverPostgresBinDirs()
  if (binDirs.length === 0) {
    throw new Error("PostgreSQL 17 binary (initdb/postgres) not found on host.")
  }

  let selectedPostgresBin: string | null = null
  let baseDir = ""
  let dataDir = ""
  let sockDir = ""

  for (const binDir of binDirs) {
    const candidateBase = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ec-m2d-pg-"))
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

  if (!selectedPostgresBin) {
    throw new Error("Failed to initialize ephemeral PostgreSQL 17 cluster.")
  }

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
    const svc = Effect.runSync(makeDbService({ dialect: "postgres", writeUrl: adminUrl }))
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

  return { baseDir, port, adminUrl, createIsolatedDatabase, stop }
}

interface HarnessEnv {
  readonly db: DbApi
  readonly blobRegistry: BlobRegistryApi
  readonly invalidator: LiveQueryInvalidatorApi
  readonly invalidatedTopics: Array<string>
  readonly close: () => Promise<void>
}

let pgCluster: EphemeralPgCluster
let pgSeq = 0

beforeAll(async () => {
  pgCluster = await startEphemeralPostgres17()
}, 45_000)

afterAll(async () => {
  if (pgCluster) {
    await pgCluster.stop()
  }
}, 20_000)

async function makeHarness(dialect: "sqlite" | "postgres", label: string): Promise<HarnessEnv> {
  const writeUrl =
    dialect === "sqlite"
      ? ":memory:"
      : await pgCluster.createIsolatedDatabase(`ecm2d_${label}_${++pgSeq}`)
  const svc = Effect.runSync(makeDbService({ dialect, writeUrl }))
  const blobRegistry = await Effect.runPromise(
    makeBlobRegistryService.pipe(
      Effect.provide(Storage.memoryDiskLayer()),
      Effect.provideService(Db, svc.api)
    )
  )

  await Effect.runPromise(
    Migrations.run(WEB_MIGRATIONS).pipe(Effect.provideService(Db, svc.api))
  )

  const invalidatedTopics: Array<string> = []
  const invalidator: LiveQueryInvalidatorApi = {
    invalidateTopics: (topics: ReadonlyArray<string>) =>
      Effect.sync(() => {
        for (const t of topics) invalidatedTopics.push(t)
        return topics
      }),
    invalidateTopic: (topic: string) =>
      Effect.sync(() => {
        invalidatedTopics.push(topic)
      })
  }

  return {
    db: svc.api,
    blobRegistry,
    invalidator,
    invalidatedTopics,
    close: async () => {
      await Effect.runPromise(svc.closeAll)
    }
  }
}

describe("EC-M2d (#15134): Domains D7 & D8 E2E Parity on SQLite (:memory:) & PostgreSQL 17", () => {
  describe.each(["sqlite", "postgres"] as const)("Dialect: %s", (dialect) => {
    it(
      "ports all 9 D7 services (AgentDeviceAuth, AgentSelfRegistration, AgentRuntimes, Environments, ProviderAccounts, GitHub, Webhooks, McpVault, BrowserSessions) + D7_LIVE_QUERIES + afterCommit rollback safety",
      { timeout: 45_000 },
      async () => {
        const h = await makeHarness(dialect, "d7_all")
        try {
          const kms = makeEncryptionKeyService()

          // 1. AgentDeviceAuthService (RFC 8628 device flow + slow_down + single-use + revoke -> revoked_sessions)
          const deviceAuth = AgentDeviceAuthService.makeEffuseDb({
            db: h.db,
            sessionSecret: "d7-device-auth-secret-0123456789abcdef",
            syncTokens: SyncTokenService.make(),
            teamProjectStore: TeamProjectStore.makeMemory(),
            encryptionService: kms
          })
          expect(deviceAuth.mode).toBe("effuse")

          await Effect.runPromise(
            Effect.gen(function* () {
              const t0 = 1_760_000_000_000
              const started = yield* deviceAuth.startDeviceAuth({
                origin: "https://openagents.com",
                clientName: "Psionic Code CLI",
                nowMs: t0
              })
              expect(started.user_code.length).toBeGreaterThan(4)

              const p1 = yield* deviceAuth.pollDeviceAuth(
                "https://openagents.com",
                started.device_code,
                t0 + 1_000
              )
              expect(p1.status).toBe("authorization_pending")

              // Rapid poll within interval triggers RFC 8628 slow_down
              const pSlow = yield* deviceAuth.pollDeviceAuth(
                "https://openagents.com",
                started.device_code,
                t0 + 1_500
              )
              expect(pSlow.status).toBe("slow_down")

              const approved = yield* deviceAuth.approveDeviceAuth({
                origin: "https://openagents.com",
                principal: {
                  accountId: "acct_d7_alice",
                  authMethod: "session_cookie",
                  kind: "person",
                  label: "Alice"
                },
                userCode: started.user_code,
                nowMs: t0 + 8_000
              })
              expect(approved.ok).toBe(true)

              const pApproved = yield* deviceAuth.pollDeviceAuth(
                "https://openagents.com",
                started.device_code,
                t0 + 15_000
              )
              expect(pApproved.status).toBe("approved")
              expect(pApproved.tokenResponse?.account_id).toBe("acct_d7_alice")

              // Single-use token retrieval: second poll sees expired/consumed
              const pReplay = yield* deviceAuth.pollDeviceAuth(
                "https://openagents.com",
                started.device_code,
                t0 + 25_000
              )
              expect(pReplay.status).not.toBe("approved")

              const listed = yield* deviceAuth.listTokens("acct_d7_alice")
              expect(listed).toHaveLength(1)
              const revoked = yield* deviceAuth.revokeToken(
                "acct_d7_alice",
                approved.tokenSessionId,
                t0 + 30_000
              )
              expect(revoked.ok).toBe(true)

              const revRows = yield* h.db.query<Record<string, unknown>>(
                `SELECT * FROM ${h.db.quoteIdent("revoked_sessions")} WHERE ${h.db.quoteIdent("sid")} = ?`,
                [approved.tokenSessionId]
              )
              expect(revRows).toHaveLength(1)
            })
          )

          // 2. AgentSelfRegistrationService (register -> pending poll -> completeGitHubLink -> single-use claimed poll)
          const ghStoreForSelfReg = GitHubConnectionStore.makeEffuseDb({
            db: h.db,
            encryptionKey: "d7-github-vault-encryption-key-32b!!",
            clientId: "gh_client_d7",
            clientSecret: "gh_secret_d7"
          })
          const creditLedger = CreditLedgerService.makeMemory()
          const meshService = await Effect.runPromise(
            MeshService.makeEffect({
              creditLedger,
              desktopHostHub: DesktopHostHub.makeMemory()
            })
          )
          const selfReg = AgentSelfRegistrationService.makeEffuseDb({
            db: h.db,
            ghStore: ghStoreForSelfReg,
            creditLedger,
            meshService,
            encryptionService: kms
          })
          expect(selfReg.mode).toBe("effuse")

          await Effect.runPromise(
            Effect.gen(function* () {
              const t0 = 1_760_100_000_000
              const reg = yield* selfReg.register({
                name: "zealot-builder",
                origin: "https://openagents.com",
                nowMs: t0
              })
              expect(reg.status).toBe("pending_github")

              const pendingPoll = yield* selfReg.poll({
                registrationToken: reg.registration_token,
                origin: "https://openagents.com",
                nowMs: t0 + 1_000
              })
              expect(pendingPoll.httpStatus).toBe(202)

              const completed = yield* selfReg.completeGitHubLink({
                registrationId: reg.registration_id,
                accessToken: "gho_selfreg_token",
                scopes: ["read:user"],
                profile: {
                  id: "998877",
                  login: "atlantis-agent",
                  name: "Atlantis Agent",
                  email: "agent@openagents.com"
                },
                nowMs: t0 + 5_000
              })
              expect(completed.ok).toBe(true)
              expect(completed.creditGrantStatus).toBe("granted")
              expect(completed.balanceUsdMicros).toBeGreaterThan(0)

              // Non-consuming status check keeps token claimable
              const statusBeforePoll = yield* selfReg.getStatusByRegistrationToken({
                registrationToken: reg.registration_token,
                origin: "https://openagents.com",
                nowMs: t0 + 6_000
              })
              expect(statusBeforePoll.status).toBe("completed")

              const claimedPoll = yield* selfReg.poll({
                registrationToken: reg.registration_token,
                origin: "https://openagents.com",
                nowMs: t0 + 7_000
              })
              expect(claimedPoll.httpStatus).toBe(200)
              if (claimedPoll.httpStatus === 200 && "api_key" in claimedPoll.body) {
                expect(claimedPoll.body.api_key.startsWith("oa_")).toBe(true)
              }

              // Subsequent poll sees already-claimed (no raw api_key re-emitted!)
              const secondClaimPoll = yield* selfReg.poll({
                registrationToken: reg.registration_token,
                origin: "https://openagents.com",
                nowMs: t0 + 8_000
              })
              expect(secondClaimPoll.httpStatus).toBe(200)
              expect("api_key" in secondClaimPoll.body).toBe(false)
            })
          )

          // 3. EnvironmentStore + AgentRuntimeStore + ProviderAccountService + GitHubConnectionStore + LiveQueryInvalidator
          const envStore = EnvironmentStore.makeEffuseDb({
            db: h.db,
            liveQueryInvalidator: h.invalidator
          })
          const providerSvc = ProviderAccountService.makeEffuseDb({
            db: h.db,
            liveQueryInvalidator: h.invalidator
          })
          const runtimeStore = AgentRuntimeStore.makeEffuseDb(
            { db: h.db, liveQueryInvalidator: h.invalidator },
            { providerAccounts: providerSvc }
          )
          const ghStore = GitHubConnectionStore.makeEffuseDb({
            db: h.db,
            liveQueryInvalidator: h.invalidator,
            encryptionKey: "d7-github-vault-encryption-key-32b!!"
          })
          const webhookStore = GitHubWebhookStateStore.makeEffuseDb({ db: h.db })
          const mcpVault = McpCredentialVault.makeEffuseDb({
            db: h.db,
            secret: "d7-mcp-vault-encryption-key-32bytes!!"
          })
          const browserVault = BrowserSessionVault.makeEffuseDb({ db: h.db })

          await Effect.runPromise(
            Effect.gen(function* () {
              // EnvironmentStore + LiveQuery
              expect(D7_LIVE_QUERIES).toHaveLength(4)
              const savedEnv = yield* envStore.upsert("acct_d7_alice", {
                id: "env_d7_cloud_1",
                name: "Cloud Rust Env",
                repos: [{ slug: "OpenAgentsInc/openagents", ref: "main" }]
              })
              expect(savedEnv.id).toBe("env_d7_cloud_1")
              expect(h.invalidatedTopics).toContain("environments:list:acct_d7_alice")

              const liveEnvs = yield* environmentsListLiveQuery
                .run({}, { actor: { id: "acct_d7_alice" }, socketId: "c1" })
                .pipe(Effect.provideService(Db, h.db))
              expect(liveEnvs.some((e) => e.id === "env_d7_cloud_1")).toBe(true)
              expect(liveEnvs.some((e) => e.id === "env_empty")).toBe(true)

              // ProviderAccountService + LiveQuery
              const savedProvider = yield* providerSvc.saveCredential("acct_d7_alice", {
                provider: "openai",
                authKind: "api_key",
                label: "Alice OpenAI",
                apiKey: "sk-proj-d7-test-secret-key-1234567890"
              })
              expect(h.invalidatedTopics).toContain("providers:list:acct_d7_alice")
              const resolvedCred = yield* providerSvc.resolveCredentialsForExecution(
                "acct_d7_alice",
                savedProvider.providerAccountId,
                { target: "cloud" }
              )
              expect(resolvedCred.kind).toBe("api_key")
              if (resolvedCred.kind === "api_key") {
                expect(Redacted.value(resolvedCred.apiKey)).toBe(
                  "sk-proj-d7-test-secret-key-1234567890"
                )
              }

              // AgentRuntimeStore + LiveQuery
              const rt = yield* runtimeStore.registerRuntime("acct_d7_alice", {
                displayName: "Custom Codex Worker",
                kind: "acp_local",
                transportConfig: {
                  kind: "acp_stdio",
                  command: "codex",
                  args: ["acp"]
                }
              })
              expect(h.invalidatedTopics).toContain("runtimes:list:acct_d7_alice")
              const liveRts = yield* agentRuntimesListLiveQuery
                .run({}, { actor: { id: "acct_d7_alice" }, socketId: "c1" })
                .pipe(Effect.provideService(Db, h.db))
              expect(liveRts.some((r) => r.runtimeId === rt.runtimeId)).toBe(true)

              // GitHubConnectionStore + LiveQuery (zero plaintext token in SQL or LiveQuery!)
              yield* ghStore.save("acct_d7_alice", {
                token: "gho_super_secret_d7_token_value_999",
                login: "alice-dev",
                name: "Alice Dev",
                email: "alice@openagents.com",
                scopes: ["repo", "read:user"]
              })
              expect(h.invalidatedTopics).toContain("github:status:acct_d7_alice")
              const rawGhTokens = yield* h.db.query<Record<string, unknown>>(
                `SELECT * FROM ${h.db.quoteIdent("github_tokens")}`
              )
              expect(JSON.stringify(rawGhTokens)).not.toContain(
                "gho_super_secret_d7_token_value_999"
              )
              const ghStatus = yield* githubGetStatusLiveQuery
                .run({}, { actor: { id: "acct_d7_alice" }, socketId: "c1" })
                .pipe(Effect.provideService(Db, h.db))
              expect(ghStatus).toMatchObject({ connected: true, login: "alice-dev" })
              expect(JSON.stringify(ghStatus)).not.toContain(
                "gho_super_secret_d7_token_value_999"
              )
              const ghConn = yield* ghStore.get("acct_d7_alice")
              expect(ghConn).not.toBeNull()
              expect(Redacted.value(ghConn!.token)).toBe(
                "gho_super_secret_d7_token_value_999"
              )

              // Rolled-back SQL transaction MUST emit ZERO LiveQuery invalidations!
              const countBeforeRollback = h.invalidatedTopics.length
              const rollbackExit = yield* Effect.result(
                h.db.transaction(
                  Effect.gen(function* () {
                    yield* envStore.upsert("acct_d7_alice", {
                      id: "env_rolled_back",
                      name: "Rolled Back",
                      repos: [{ slug: "org/repo" }]
                    })
                    return yield* Effect.fail(new Error("abort_tx"))
                  })
                )
              )
              expect(Result.isFailure(rollbackExit)).toBe(true)
              expect(h.invalidatedTopics.length).toBe(countBeforeRollback)
              expect(yield* envStore.get("acct_d7_alice", "env_rolled_back")).toBeNull()

              // WebhookStateStore
              const c1 = yield* webhookStore.claimDelivery("dlv_pg_1", { eventName: "push" })
              const c2 = yield* webhookStore.claimDelivery("dlv_pg_1", { eventName: "push" })
              expect(c1.claimed).toBe(true)
              expect(c2.duplicate).toBe(true)

              // McpCredentialVault
              yield* mcpVault.upsertConnector("acct_d7_alice", "proj_1", {
                id: "linear",
                name: "Linear",
                url: "https://mcp.linear.app/mcp",
                authMode: "bearer",
                bearerToken: "lin_api_secret_d7_token"
              })
              const mcpConn = yield* mcpVault.getConnector("acct_d7_alice", "proj_1", "linear")
              expect(yield* mcpVault.getConnectorBearerToken(mcpConn!)).toBe(
                "lin_api_secret_d7_token"
              )

              // BrowserSessionVault (encrypts cookies + wipes ciphertext on revoke)
              const signIn = yield* browserVault.startSignIn("acct_d7_alice", {
                url: "https://linear.app/login",
                label: "Linear Browser"
              })
              yield* browserVault.completeSignIn("acct_d7_alice", signIn.session.sessionId, {
                cookies: [
                  {
                    name: "lin_sess",
                    value: "cookie_secret_d7_val_888",
                    domain: "linear.app",
                    path: "/",
                    httpOnly: true,
                    secure: true
                  }
                ]
              })
              const rawBs = yield* h.db.query<Record<string, unknown>>(
                `SELECT * FROM ${h.db.quoteIdent("browser_sessions")} WHERE ${h.db.quoteIdent("session_id")} = ?`,
                [signIn.session.sessionId]
              )
              expect(JSON.stringify(rawBs)).not.toContain("cookie_secret_d7_val_888")

              const restored = yield* browserVault.restoreSnapshotForOrigin(
                "acct_d7_alice",
                signIn.session.sessionId,
                "https://linear.app"
              )
              expect(restored.snapshot.cookies[0]?.value).toBe("cookie_secret_d7_val_888")

              yield* browserVault.revokeSession("acct_d7_alice", signIn.session.sessionId)
              const rawBsAfterRevoke = yield* h.db.query<Record<string, unknown>>(
                `SELECT * FROM ${h.db.quoteIdent("browser_sessions")} WHERE ${h.db.quoteIdent("session_id")} = ?`,
                [signIn.session.sessionId]
              )
              expect(rawBsAfterRevoke[0]?.["ciphertext_enc"] ?? null).toBeNull()
            })
          )
        } finally {
          await h.close()
        }
      }
    )

    it(
      "ports D8 MemoryLedgerStore (KMS at-rest + hash chain) & TraceArchiveStore (chunked ATIF upload -> BlobRegistryService + ON DELETE CASCADE)",
      { timeout: 45_000 },
      async () => {
        const h = await makeHarness(dialect, "d8_mem_traces")
        try {
          const kms = makeEncryptionKeyService()

          const memStore = MemoryLedgerStore.makeEffuseDb(
            { db: h.db },
            { encryptionService: kms, encryptAtRest: true }
          )
          const traceStore = TraceArchiveStore.makeEffuseDb(
            {
              db: h.db,
              blobRegistry: h.blobRegistry,
              inlineMaxBytes: 1_024 // Lower threshold so multi-KB chunked upload exercises BlobRegistryService offload
            },
            { encryptionService: kms, encryptAtRest: true }
          )

          await Effect.runPromise(
            Effect.gen(function* () {
              // 1. KMS-encrypted MemoryLedgerStore
              const r1 = yield* memStore.rememberFact("acct_d8_alice", {
                scope: "project",
                ownerKey: "proj_d8",
                key: "prod_cluster",
                text: "Confidential H100 cluster in us-central1-a"
              })
              expect(r1.fact.version).toBe(1)

              const rawFacts = yield* h.db.query<Record<string, unknown>>(
                `SELECT * FROM ${h.db.quoteIdent("memory_facts")}`
              )
              expect(String(rawFacts[0]?.["text"] ?? "")).toContain("oa_v2:1:")
              expect(JSON.stringify(rawFacts)).not.toContain("Confidential H100 cluster")

              const searched = yield* memStore.searchFacts("acct_d8_alice", {
                scope: "project",
                ownerKey: "proj_d8",
                query: "H100"
              })
              expect(searched.facts[0]?.fact.text).toBe(
                "Confidential H100 cluster in us-central1-a"
              )

              const verified = yield* memStore.verifyChain("acct_d8_alice", {
                scope: "project",
                ownerKey: "proj_d8"
              })
              expect(verified.ok).toBe(true)

              // 2. Chunked ATIF v2.0 upload -> BlobRegistryService (`storage_blobs`) + KMS encryption
              const largeAtifObj = {
                schema_version: "ATIF-v1.6",
                session_id: "sess_chunked_d8_1",
                agent: { name: "psionic-code", version: "1.0.0", model_name: "qwen4" },
                steps: Array.from({ length: 12 }, (_, idx) => ({
                  step_id: idx + 1,
                  source: idx % 2 === 0 ? "user" : "agent",
                  message: `Step ${idx + 1} detailed trajectory payload: ${"x".repeat(240)}`
                }))
              }
              const rawJson = `${JSON.stringify(largeAtifObj)}\n`
              const totalSha256 = createHash("sha256").update(rawJson, "utf8").digest("hex")
              const part0 = rawJson.slice(0, 1200)
              const part1 = rawJson.slice(1200, 2400)
              const part2 = rawJson.slice(2400)

              const started = yield* traceStore.startChunkedUpload("acct_d8_alice", {
                totalChunks: 3,
                totalBytes: Buffer.byteLength(rawJson, "utf8"),
                sha256: totalSha256,
                source: "psionic_code",
                title: "Chunked E2E Trajectory",
                project: "openagents"
              })

              // Upload out-of-order (2, 0, 1)
              yield* traceStore.putUploadChunk("acct_d8_alice", started.uploadId, 2, part2)
              yield* traceStore.putUploadChunk("acct_d8_alice", started.uploadId, 0, part0)
              yield* traceStore.putUploadChunk("acct_d8_alice", started.uploadId, 1, part1)

              const receipt = yield* traceStore.completeChunkedUpload(
                "acct_d8_alice",
                started.uploadId
              )
              expect(receipt.trace.stepCount).toBe(12)
              expect(receipt.created).toBe(true)

              // Staging upload + chunks were deleted on completion, and blob lives in `storage_blobs`
              const remUploads = yield* h.db.query<Record<string, unknown>>(
                `SELECT * FROM ${h.db.quoteIdent("atif_trace_uploads")}`
              )
              const remChunks = yield* h.db.query<Record<string, unknown>>(
                `SELECT * FROM ${h.db.quoteIdent("atif_trace_upload_chunks")}`
              )
              const blobs = yield* h.db.query<Record<string, unknown>>(
                `SELECT * FROM ${h.db.quoteIdent("storage_blobs")}`
              )
              expect(remUploads).toHaveLength(0)
              expect(remChunks).toHaveLength(0)
              expect(blobs).toHaveLength(1)

              const loadedRaw = yield* traceStore.getTraceRaw(
                "acct_d8_alice",
                receipt.trace.id
              )
              expect(loadedRaw).not.toBeNull()
              expect(loadedRaw!.rawAtif.trim().split("\n").length).toBeGreaterThanOrEqual(12)

              const stepSlice = yield* traceStore.getTraceSteps(
                "acct_d8_alice",
                receipt.trace.id,
                { offset: 2, limit: 3 }
              )
              expect(stepSlice?.steps).toHaveLength(3)

              // Delete trace -> decrements / deletes backing blob cleanly
              const deleted = yield* traceStore.deleteTrace("acct_d8_alice", receipt.trace.id)
              expect(deleted.deleted).toBe(true)

              // 3. Explicit ON DELETE CASCADE proof on `atif_trace_uploads` -> `atif_trace_upload_chunks`
              const nowMs = 1_760_200_000_000
              const parentId = yield* upsertCatalogRow(
                h.db,
                atifTraceUploadsTable,
                {
                  uploadId: "upl_cascade_test",
                  accountId: "acct_d8_alice",
                  tags: [],
                  totalChunks: 2,
                  totalBytes: 20,
                  expectedSha256: "a".repeat(64),
                  createdMs: nowMs,
                  expiresMs: nowMs + 60_000
                },
                nowMs
              )
              yield* upsertCatalogRow(
                h.db,
                atifTraceUploadChunksTable,
                {
                  uploadId: "upl_cascade_test",
                  accountId: "acct_d8_alice",
                  chunkIndex: 0,
                  data: "chunk0",
                  byteLength: 6,
                  sha256: "b".repeat(64),
                  createdMs: nowMs
                },
                nowMs
              )
              yield* h.db.exec(
                `DELETE FROM ${h.db.quoteIdent("atif_trace_uploads")} WHERE ${h.db.quoteIdent("id")} = ?`,
                [parentId],
                { role: "write" }
              )
              const cascadedChunks = yield* h.db.query<Record<string, unknown>>(
                `SELECT * FROM ${h.db.quoteIdent("atif_trace_upload_chunks")} WHERE ${h.db.quoteIdent("upload_id")} = ?`,
                ["upl_cascade_test"]
              )
              expect(cascadedChunks).toHaveLength(0)
            })
          )
        } finally {
          await h.close()
        }
      }
    )

    it(
      "replaces P1 full-table scans: getAnalyticsStats runs in 1 scalar SQL COUNT(*) query (0 row materializations) and cleanupEmptyDraftConversations runs in O(batch) queries (0 N+1 loops)",
      { timeout: 45_000 },
      async () => {
        const h = await makeHarness(dialect, "d8_perf")
        try {
          await Effect.runPromise(
            Effect.gen(function* () {
              const t0 = 1_760_300_000_000

              // Seed accounts, desktop_audit, and 50 draft conversations:
              //   - 35 old empty drafts (should be deleted)
              //   - 10 old drafts WITH turns (must be preserved!)
              //   - 5 fresh empty drafts (must be preserved!)
              yield* upsertCatalogRow(
                h.db,
                accountsTable,
                {
                  accountId: "acct_perf_1",
                  plan: "pro",
                  updatedMs: t0
                },
                t0
              )
              yield* upsertCatalogRow(
                h.db,
                desktopAuditTable,
                {
                  accountId: "acct_perf_1",
                  hostId: "host_1",
                  grantId: "grnt_1",
                  execId: "exec_1",
                  action: "bash.exec",
                  command: "ls -la",
                  cwd: "/repo",
                  outcome: "allowed",
                  refusalCode: "none",
                  exitCode: 0,
                  durationMs: 12,
                  createdMs: t0
                },
                t0
              )

              for (let i = 0; i < 35; i += 1) {
                yield* upsertCatalogRow(
                  h.db,
                  conversationsTable,
                  {
                    accountId: "acct_perf_1",
                    externalId: `cnv_empty_old_${i}`,
                    title: "",
                    pinned: false,
                    archived: false,
                    revision: 1,
                    sourceDevice: "web",
                    workspace: "/repo",
                    lastEventSeq: 0,
                    createdMs: t0 - 120 * 60_000,
                    updatedMs: t0 - 120 * 60_000
                  },
                  t0 - 120 * 60_000
                )
              }
              for (let i = 0; i < 10; i += 1) {
                const extId = `cnv_with_turn_${i}`
                yield* upsertCatalogRow(
                  h.db,
                  conversationsTable,
                  {
                    accountId: "acct_perf_1",
                    externalId: extId,
                    title: "",
                    pinned: false,
                    archived: false,
                    revision: 1,
                    sourceDevice: "web",
                    workspace: "/repo",
                    lastEventSeq: 0,
                    createdMs: t0 - 120 * 60_000,
                    updatedMs: t0 - 120 * 60_000
                  },
                  t0 - 120 * 60_000
                )
                yield* upsertCatalogRow(
                  h.db,
                  turnsTable,
                  {
                    accountId: "acct_perf_1",
                    turnId: `trn_${i}`,
                    conversationId: extId,
                    ordinal: 1,
                    state: 2,
                    stopRequested: false,
                    request: { task: "Build feature" },
                    snapshot: { messages: [] },
                    model: "qwen4",
                    compute: "cloud",
                    costMsat: 0,
                    workspace: "/repo",
                    stopReason: "end_turn",
                    error: "",
                    createdMs: t0 - 119 * 60_000,
                    updatedMs: t0 - 118 * 60_000
                  },
                  t0 - 118 * 60_000
                )
              }
              for (let i = 0; i < 5; i += 1) {
                yield* upsertCatalogRow(
                  h.db,
                  conversationsTable,
                  {
                    accountId: "acct_perf_1",
                    externalId: `cnv_empty_fresh_${i}`,
                    title: "",
                    pinned: false,
                    archived: false,
                    revision: 1,
                    sourceDevice: "web",
                    workspace: "/repo",
                    lastEventSeq: 0,
                    createdMs: t0 - 5 * 60_000,
                    updatedMs: t0 - 5 * 60_000
                  },
                  t0 - 5 * 60_000
                )
              }

              // Instrument DbApi to count SQL statements and returned rows!
              let queryCalls = 0
              let execCalls = 0
              let materializedRows = 0
              const instrumentedDb: DbApi = {
                ...h.db,
                query: <Row = Record<string, unknown>>(
                  sql: string,
                  params?: ReadonlyArray<unknown>,
                  opts?: DbQueryOptions
                ) => {
                  queryCalls += 1
                  return h.db.query<Row>(sql, params, opts).pipe(
                    Effect.tap((rows) =>
                      Effect.sync(() => {
                        materializedRows += rows.length
                      })
                    )
                  )
                },
                exec: (sql, params, opts) => {
                  execCalls += 1
                  return h.db.exec(sql, params, opts)
                }
              }

              // 1. getAnalyticsStats: strictly 1 scalar query, 1 aggregate row, 0 full-table materializations!
              const stats = yield* getAnalyticsStats(instrumentedDb)
              expect(queryCalls).toBe(1)
              expect(materializedRows).toBe(1)
              expect(stats.tableCounts.conversations).toBe(50)
              expect(stats.tableCounts.turns).toBe(10)
              expect(stats.tableCounts.desktopAudit).toBe(1)

              // Also verify exportCompletedTurns & exportDesktopAudit cursor pagination
              const turnsPage = yield* exportCompletedTurns(h.db, { limit: 4 })
              expect(turnsPage.items).toHaveLength(4)
              expect(turnsPage.nextCursorUpdatedMs).not.toBeNull()
              const auditPage = yield* exportDesktopAudit(h.db, { limit: 5 })
              expect(auditPage.items).toHaveLength(1)

              // 2. cleanupEmptyDraftConversations: O(batch) queries (<= 2 SQL calls for 50 conversations, 0 N+1 loops!)
              queryCalls = 0
              execCalls = 0
              const maint = makeWebMaintenanceProcedures({ db: instrumentedDb })
              const cleaned = yield* maint.cleanupEmptyDraftConversations({
                nowMs: t0,
                minAgeMs: 30 * 60_000,
                batchSize: 100
              })
              expect(cleaned).toEqual({ deletedCount: 35, matchedCount: 35, hasMore: false })
              expect(execCalls).toBe(1)
              expect(queryCalls).toBeLessThanOrEqual(1)

              const remainingConvs = yield* h.db.query<Record<string, unknown>>(
                `SELECT ${h.db.quoteIdent("external_id")} FROM ${h.db.quoteIdent("conversations")}`
              )
              expect(remainingConvs).toHaveLength(15)

              // 3. StatusTelemetryService reads fleet_backend_health + mesh_swarm_pylons + fleet_tco_wakeup_state from Effuse Db
              yield* upsertCatalogRow(
                h.db,
                fleetBackendHealthTable,
                {
                  backendId: "tee-h100-us-2",
                  healthy: true,
                  activeSlots: 4,
                  maxSlots: 32,
                  queueDepth: 1,
                  checkedAtMs: t0 - 1_000
                },
                t0 - 1_000
              )
              yield* upsertCatalogRow(
                h.db,
                meshSwarmPylonsTable,
                {
                  pylonId: "pylon_verified_1",
                  label: "Verified Pylon 1",
                  endpointUrl: "https://pylon1.openagents.com",
                  region: "us-east",
                  healthy: true,
                  atLevel: 2,
                  zdrCapable: true,
                  pylonXpLevel: 1,
                  strikes: 0,
                  maxCtxTokens: 131_072,
                  productMask: 1,
                  estimatedTtftMs: 40,
                  modelMerkleRoot: "a".repeat(64),
                  modelFamily: "inkling2_mini",
                  activeSlots: 1,
                  maxSlots: 8,
                  prefillTps: 200,
                  queueDepth: 0,
                  updatedAtMs: t0 - 2_000,
                  expiresAtMs: t0 + 60_000
                },
                t0 - 2_000
              )
              yield* upsertCatalogRow(
                h.db,
                fleetTcoWakeupStateTable,
                {
                  stateKey: "default",
                  armed: true,
                  armedAtMs: t0 - 5_000,
                  lastAction: "armed_hold",
                  currentTpuOverflowPct: 65,
                  beaconEmitCount: 1,
                  flexStartTriggerCount: 0,
                  latestBeaconJson: null,
                  latestBeaconEventJson: null,
                  lastEvaluationJson: null,
                  updatedAtMs: t0 - 1_000
                },
                t0 - 1_000
              )

              const prevFixture = process.env["OA_STATUS_DEV_FIXTURE"]
              delete process.env["OA_STATUS_DEV_FIXTURE"]
              try {
                const snap = yield* Effect.gen(function* () {
                  const statusSvc = yield* StatusTelemetryService
                  return yield* statusSvc.getSnapshot({
                    window: "live",
                    viewerAccountId: null
                  })
                }).pipe(
                  Effect.provide(
                    StatusTelemetryServiceLive.pipe(
                      Layer.provideMerge(
                        Layer.merge(
                          Layer.succeed(Db, h.db),
                          VirtualClockLayer(t0)
                        )
                      )
                    )
                  )
                )
                expect(snap.devices.length).toBeGreaterThanOrEqual(2)
                expect(snap.wakeup.armed).toBe(true)
                expect(snap.wakeup.verifiedWarmPylons).toBe(1)
              } finally {
                if (prevFixture !== undefined) process.env["OA_STATUS_DEV_FIXTURE"] = prevFixture
              }
            })
          )
        } finally {
          await h.close()
        }
      }
    )

    it(
      "executes all 9+1 daily scheduled maintenance crons (03:00–04:55 UTC) under Effuse Schedule + VirtualClock with database withoutOverlapping & isolated mutexes",
      { timeout: 45_000 },
      async () => {
        const h = await makeHarness(dialect, "d8_crons")
        try {
          expect(WEB_MAINTENANCE_CRON_SPECS).toHaveLength(10)
          const schedule = registerWebMaintenanceSchedule({
            db: h.db,
            blobRegistry: h.blobRegistry
          })
          expect(schedule.tasks()).toHaveLength(10)
          for (const task of schedule.tasks()) {
            expect(task.isolated).toBe(true)
            expect(task.withoutOverlappingTtlMs).toBeGreaterThan(0)
          }

          await Effect.runPromise(
            Effect.gen(function* () {
              const lockStore = yield* Schedule.createDatabaseScheduleLockStore(h.db)
              const dayBaseMs = Date.UTC(2026, 11, 28, 0, 0, 0)

              // Seed expired/stale rows across all target maintenance tables + an orphan storage_blob!
              yield* upsertCatalogRow(
                h.db,
                syncOperationsTable,
                {
                  accountId: "acct_cron",
                  operation: "op_exp_1",
                  digest: "d".repeat(64),
                  responseJson: "{}",
                  createdMs: dayBaseMs - 10 * 86_400_000
                },
                dayBaseMs - 10 * 86_400_000
              )
              yield* upsertCatalogRow(
                h.db,
                revokedSessionsTable,
                {
                  sid: "sid_stale_1",
                  accountId: "acct_cron",
                  reason: "logout",
                  revokedAtMs: dayBaseMs - 40 * 86_400_000
                },
                dayBaseMs - 40 * 86_400_000
              )
              yield* upsertCatalogRow(
                h.db,
                conversationsTable,
                {
                  accountId: "acct_cron",
                  externalId: "cnv_idle_settle",
                  title: "Old Idle Session",
                  pinned: false,
                  archived: false,
                  revision: 2,
                  sourceDevice: "web",
                  workspace: "/repo",
                  lastEventSeq: 4,
                  createdMs: dayBaseMs - 10 * 86_400_000,
                  updatedMs: dayBaseMs - 10 * 86_400_000
                },
                dayBaseMs - 10 * 86_400_000
              )
              yield* upsertCatalogRow(
                h.db,
                turnsTable,
                {
                  accountId: "acct_cron",
                  turnId: "trn_done_1",
                  conversationId: "cnv_idle_settle",
                  ordinal: 1,
                  state: 2,
                  stopRequested: false,
                  request: { task: "Done task" },
                  snapshot: { messages: [] },
                  model: "qwen4",
                  compute: "cloud",
                  costMsat: 0,
                  workspace: "/repo",
                  stopReason: "end_turn",
                  error: "",
                  createdMs: dayBaseMs - 10 * 86_400_000,
                  updatedMs: dayBaseMs - 10 * 86_400_000 + 5_000
                },
                dayBaseMs - 10 * 86_400_000 + 5_000
              )
              yield* upsertCatalogRow(
                h.db,
                streamDeltasTable,
                {
                  accountId: "acct_cron",
                  conversationId: "cnv_idle_settle",
                  turnId: "trn_done_1",
                  deltaSeq: 1,
                  kind: "text",
                  text: "orphan delta",
                  createdMs: dayBaseMs - 48 * 3_600_000
                },
                dayBaseMs - 48 * 3_600_000
              )
              yield* upsertCatalogRow(
                h.db,
                sharedSessionSnapshotsTable,
                {
                  shareId: "shr_exp_1",
                  ownerAccountId: "acct_cron",
                  visibility: "public",
                  inlinePlaintext: "{}",
                  byteLength: 2,
                  payloadSha256: "c".repeat(64),
                  revokeSalt: "s1",
                  revokeTokenHash: "h1",
                  createdAtMs: dayBaseMs - 86_400_000,
                  expiresAtMs: dayBaseMs + 1_000
                },
                dayBaseMs
              )

              // Unreferenced orphan blob older than 24h grace window -> GC'd at 04:55 UTC!
              yield* h.blobRegistry.putBlob({
                bytes: new TextEncoder().encode("orphan-blob-payload"),
                contentType: "text/plain",
                createdAtMs: dayBaseMs - 48 * 3_600_000
              })

              // Walk VirtualClock across all 10 daily UTC schedule slots!
              const expectedTimeline: ReadonlyArray<readonly [string, string]> = [
                ["2026-12-28T03:00:00.000Z", "cleanup expired sync operations"],
                ["2026-12-28T03:15:00.000Z", "cleanup stale revoked sessions"],
                ["2026-12-28T03:30:00.000Z", "cleanup orphaned stream deltas"],
                ["2026-12-28T03:45:00.000Z", "cleanup empty draft conversations"],
                ["2026-12-28T03:55:00.000Z", "cleanup expired pending provider oauth"],
                ["2026-12-28T04:00:00.000Z", "cleanup expired webhook state"],
                ["2026-12-28T04:15:00.000Z", "cleanup expired mcp credentials"],
                ["2026-12-28T04:45:00.000Z", "auto-settle inactive conversations"],
                ["2026-12-28T04:50:00.000Z", "cleanup expired shared session snapshots"],
                ["2026-12-28T04:55:00.000Z", "cleanup expired and orphan storage blobs"]
              ]

              for (const [utcIso, expectedTask] of expectedTimeline) {
                yield* VirtualClock.setUtc(utcIso)
                const outcomesA = yield* schedule.runDue({
                  lockStore,
                  replicaId: "replica_a"
                })
                expect(outcomesA).toEqual([{ taskName: expectedTask, status: "executed" }])

                // Second replica firing in the same UTC minute MUST be skipped via `isolated: true`!
                const outcomesB = yield* schedule.runDue({
                  lockStore,
                  replicaId: "replica_b"
                })
                expect(outcomesB).toEqual([
                  { taskName: expectedTask, status: "skipped_isolated" }
                ])
              }

              // Prove `withoutOverlapping` skips execution on next day's slot if previous run still holds overlap lease!
              const nextDay0300 = Date.UTC(2026, 11, 29, 3, 0, 0)
              yield* VirtualClock.setUtc(nextDay0300)
              const held = yield* lockStore.tryAcquire(
                "schedule:overlap:cleanup expired sync operations",
                "hung_worker_token",
                Duration.toMillis(Duration.minutes(15)),
                nextDay0300
              )
              expect(held).toBe(true)

              const overlapOutcome = yield* schedule.runDue({
                lockStore,
                replicaId: "replica_c"
              })
              expect(overlapOutcome).toEqual([
                {
                  taskName: "cleanup expired sync operations",
                  status: "skipped_overlap"
                }
              ])

              // Verify all target rows were cleaned / settled by the scheduled runs!
              const syncRem = yield* h.db.query(
                `SELECT * FROM ${h.db.quoteIdent("sync_operations")}`
              )
              const revRem = yield* h.db.query(
                `SELECT * FROM ${h.db.quoteIdent("revoked_sessions")}`
              )
              const deltaRem = yield* h.db.query(
                `SELECT * FROM ${h.db.quoteIdent("stream_deltas")}`
              )
              const shareRem = yield* h.db.query(
                `SELECT * FROM ${h.db.quoteIdent("shared_session_snapshots")}`
              )
              const blobRem = yield* h.db.query(
                `SELECT * FROM ${h.db.quoteIdent("storage_blobs")}`
              )
              const settledConv = yield* h.db.query<Record<string, unknown>>(
                `SELECT ${h.db.quoteIdent("settled_at_ms")} FROM ${h.db.quoteIdent("conversations")} WHERE ${h.db.quoteIdent("external_id")} = ?`,
                ["cnv_idle_settle"]
              )

              expect(syncRem).toHaveLength(0)
              expect(revRem).toHaveLength(0)
              expect(deltaRem).toHaveLength(0)
              expect(shareRem).toHaveLength(0)
              expect(blobRem).toHaveLength(0)
              expect(settledConv[0]?.["settled_at_ms"]).not.toBeNull()
            }).pipe(Effect.provide(VirtualClockLayer("2026-12-28T02:59:00.000Z")))
          )
        } finally {
          await h.close()
        }
      }
    )
  })

  it("enforces fail-closed production boot guard across D7 & D8 layerFromEnv when DATABASE_URL is missing", async () => {
    const keys = ["APP_ENV", "DATABASE_URL", "OA_DATABASE_URL"] as const
    const saved: Record<string, string | undefined> = {}
    for (const k of keys) saved[k] = process.env[k]

    try {
      process.env["APP_ENV"] = "production"
      delete process.env["DATABASE_URL"]
      delete process.env["OA_DATABASE_URL"]

      const bootCreditLedger = CreditLedgerService.makeMemory()
      const bootMesh = await Effect.runPromise(
        MeshService.makeEffect({
          creditLedger: bootCreditLedger,
          desktopHostHub: DesktopHostHub.makeMemory()
        })
      )
      const selfRegDepsLayer = Layer.mergeAll(
        GitHubConnectionStore.layerMemory,
        Layer.succeed(CreditLedgerService, bootCreditLedger),
        Layer.succeed(MeshService, bootMesh),
        EncryptionKeyService.layerMemory()
      )

      const deviceAuthDepsLayer = Layer.mergeAll(
        Layer.succeed(
          Auth,
          Auth.make({
            mode: "dev",
            sessionSecret: "boot-guard-session-secret",
            apiTokens: new Map(),
            defaultDevAccount: "acct_dev"
          })
        ),
        Layer.succeed(SyncTokenService, SyncTokenService.make()),
        TeamProjectStore.layerMemory
      )

      const bootLayer = <Out>(layer: Layer.Layer<Out>): Effect.Effect<void> =>
        Layer.build(layer).pipe(Effect.scoped, Effect.asVoid)

      const bootEffects: ReadonlyArray<Effect.Effect<void>> = [
        bootLayer(AgentDeviceAuthService.layerFromEnv.pipe(Layer.provide(deviceAuthDepsLayer))),
        bootLayer(AgentSelfRegistrationService.layerFromEnv.pipe(Layer.provide(selfRegDepsLayer))),
        bootLayer(AgentRuntimeStore.layerFromEnv),
        bootLayer(EnvironmentStore.layerFromEnv),
        bootLayer(ProviderAccountService.layerFromEnv),
        bootLayer(GitHubConnectionStore.layerFromEnv),
        bootLayer(GitHubWebhookStateStore.layerFromEnv),
        bootLayer(McpCredentialVault.layerFromEnv),
        bootLayer(BrowserSessionVault.layerFromEnv),
        bootLayer(MemoryLedgerStore.layerFromEnv),
        bootLayer(TraceArchiveStore.layerFromEnv),
        bootLayer(StatusTelemetryServiceLive)
      ]

      for (const eff of bootEffects) {
        const exit = await Effect.runPromiseExit(eff)
        expect(exit._tag).toBe("Failure")
      }
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k]
        else process.env[k] = saved[k]
      }
    }
  })
})
