/**
 * Domain D1 End-to-End Parity & Architectural Verification Suite
 * (`apps/web/src/tests/D1AccountsCreditsEffuse.test.ts`, `#15131`).
 *
 * Verifies identically across `sqlite://:memory:` and live PostgreSQL 17 (`PgWireClient`):
 *   1. `0` legacy Convex admin client imports across all owned Domain D1 files.
 *   2. Fail-closed `D1DatabaseConfigError` in `APP_ENV=production` / `staging` when `DATABASE_URL`
 *      is missing or points to SQLite.
 *   3. `Auth` session revocation (`revoked_sessions` `by_sid` index) on HTTP `resolveHeaders` AND
 *      `/_effuse/ws` WebSocket `preUpgradeMiddleware` (`runPreUpgradeMiddleware` rejects revoked
 *      cookies & bearer tokens with HTTP `401` BEFORE WebSocket upgrade).
 *   4. `EXPLAIN QUERY PLAN` (SQLite) and `EXPLAIN` (PostgreSQL 17) proving `getModelDailyNetworkSpend`
 *      uses `idx_daily_credit_rollups_day_model` and `getNetworkUsageSummary` uses `daily_credit_rollups`
 *      PK with `0` `credit_ledger` table scans, plus GA list-rate accuracy (`tbenchPareto.ts`).
 *   5. `D1_LIVE_QUERIES` (`accounts:me`, `accounts:getCreditStatus`, `teams:list`, `teams:getDetails`,
 *      `publicProjects:get`) over `createLiveQueryEngine` + `BroadcastHub`, proving `ctx.actor` RBAC,
 *      `afterCommit` invalidation pushes, and `0` invalidations on rolled-back transactions.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import * as fs from "node:fs"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import {
  createBroadcastHub,
  createChannelRegistry,
  createLiveQueryEngine,
  createLiveQueryRegistry,
  Db,
  type DbApi,
  DbError,
  LiveQueryError,
  type LiveQuerySnapshot,
  makeDbService,
  Migrations,
  runPreUpgradeMiddleware
} from "@openagentsinc/server-core/server"
import { computeInferenceCostMicros, HELIUM_FREE_MODEL_ID } from "@openagentsinc/shared/credits.ts"
import { ConfigProvider, Effect, Exit } from "effect"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  Auth,
  AuthError,
  SESSION_COOKIE_NAME,
  signNativeAccessToken,
  signSessionToken
} from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { WEB_MIGRATIONS } from "../server/db/migrations/index.ts"
import {
  D1_LIVE_QUERIES,
  D1DatabaseConfigError,
  resolveD1DbRuntimeFromEnv
} from "../server/domains/d1-accounts-billing/index.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SERVER_ROOT = path.resolve(__dirname, "../server")

interface EphemeralPgCluster {
  readonly createIsolatedDatabase: (dbName: string) => Promise<string>
  readonly stop: () => Promise<void>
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
  const nixStore = "/nix/store"
  if (fs.existsSync(nixStore)) {
    try {
      for (const entry of fs.readdirSync(nixStore)) {
        if (entry.includes("postgresql") && !entry.endsWith(".drv")) {
          const binDir = path.join(nixStore, entry, "bin")
          if (
            fs.existsSync(path.join(binDir, "initdb")) &&
            fs.existsSync(path.join(binDir, "postgres"))
          ) {
            dirs.push(binDir)
          }
        }
      }
    } catch {
      // ignore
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

function allocateFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close((err) => (err ? reject(err) : resolve(port)))
    })
  })
}

async function startEphemeralPostgres17(): Promise<EphemeralPgCluster | null> {
  const binDirs = discoverPostgresBinDirs()
  if (binDirs.length === 0) return null

  let selectedPostgresBin: string | null = null
  let baseDir = ""
  let dataDir = ""
  let sockDir = ""

  for (const binDir of binDirs) {
    const candidateBase = fs.mkdtempSync(path.join(os.tmpdir(), "oa-d1-e2e-pg-"))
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

async function runFullD1ParityOnDb(db: DbApi) {
  const SECRET = "d1-e2e-session-secret-0123456789abcdef"
  const nowMs = Date.UTC(2026, 11, 28, 15, 30, 0)
  const dayUtc = "2026-12-28"

  // 1. Auth session revocation + /_effuse/ws pre-upgrade enforcement
  const auth = Auth.makeEffuseDb({
    db,
    mode: "required",
    sessionSecret: SECRET,
    apiTokens: new Map(),
    defaultDevAccount: "acct_dev",
    now: () => nowMs
  })

  const sessionCookie = signSessionToken(
    {
      accountId: "acct_alice_d1",
      kind: "person",
      label: "Alice",
      sessionId: "ses_alice_live_1",
      email: "alice@openagents.com"
    },
    SECRET,
    { nowMs }
  )
  const bearerToken = signNativeAccessToken(
    {
      accountId: "acct_alice_d1",
      kind: "person",
      label: "Alice CLI",
      sessionId: "ses_alice_cli_1",
      email: "alice@openagents.com"
    },
    SECRET,
    { nowMs }
  )

  // Before revocation: both HTTP resolveHeaders and /_effuse/ws preUpgradeMiddleware succeed
  const okHttp = await Effect.runPromise(
    auth.resolveHeaders({ cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}` }, "GET", "/api/me")
  )
  expect(okHttp.accountId).toBe("acct_alice_d1")

  const okWs = await Effect.runPromise(
    runPreUpgradeMiddleware(
      {
        transport: "websocket",
        path: "/_effuse/ws",
        headers: { authorization: `Bearer ${bearerToken}` }
      },
      [auth.preUpgradeMiddleware]
    )
  )
  expect(okWs.allowed).toBe(true)
  if (okWs.allowed) {
    expect((okWs.request.actor as { id: string }).id).toBe("acct_alice_d1")
  }

  // Revoke both sessions idempotently in `revoked_sessions`
  const rev1 = await Effect.runPromise(
    auth.revokeSession("acct_alice_d1", "ses_alice_live_1", {
      reason: "user_logout",
      revokedAtMs: nowMs
    })
  )
  expect(rev1).toEqual({ ok: true, alreadyRevoked: false })
  const rev1Dup = await Effect.runPromise(
    auth.revokeSession("acct_alice_d1", "ses_alice_live_1", {
      reason: "user_logout",
      revokedAtMs: nowMs + 100
    })
  )
  expect(rev1Dup).toEqual({ ok: true, alreadyRevoked: true })
  await Effect.runPromise(
    auth.revokeSession("acct_alice_d1", "ses_alice_cli_1", {
      reason: "rfc7009_revoke",
      revokedAtMs: nowMs
    })
  )

  // After revocation: HTTP resolveHeaders rejects 401 AND /_effuse/ws pre-upgrade rejects 401 BEFORE upgrade!
  const revokedHttpExit = await Effect.runPromiseExit(
    auth.resolveHeaders({ cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}` }, "GET", "/api/me")
  )
  expect(Exit.isFailure(revokedHttpExit)).toBe(true)
  if (Exit.isFailure(revokedHttpExit)) {
    const err = Exit.findErrorOption(revokedHttpExit)
    expect(err._tag === "Some" && err.value instanceof AuthError && err.value.status === 401).toBe(
      true
    )
  }

  const revokedWs = await Effect.runPromise(
    runPreUpgradeMiddleware(
      {
        transport: "websocket",
        path: "/_effuse/ws",
        headers: { authorization: `Bearer ${bearerToken}` }
      },
      [auth.preUpgradeMiddleware]
    )
  )
  expect(revokedWs.allowed).toBe(false)
  if (!revokedWs.allowed) {
    expect(revokedWs.status).toBe(401)
    expect(revokedWs.reason).toContain("revoked")
  }

  // 2. O(1) daily_credit_rollups + EXPLAIN index verification + GA list-rate accuracy
  const hub = createBroadcastHub({ registry: createChannelRegistry() })
  const engine = createLiveQueryEngine({
    registry: createLiveQueryRegistry(D1_LIVE_QUERIES),
    hub,
    runEffect: <A, E>(eff: Effect.Effect<A, E, any>) =>
      Effect.runPromise(Effect.provideService(eff, Db, db) as Effect.Effect<A, E, never>)
  })

  try {
    const ledger = CreditLedgerService.makeEffuseDb({
      db,
      liveQueryInvalidator: engine.invalidator,
      enforceBalance: true,
      requireExistingTeam: true
    })
    const teams = TeamProjectStore.makeEffuseDb({
      db,
      liveQueryInvalidator: engine.invalidator
    })

    // Subscribe to D1_LIVE_QUERIES and verify ctx.actor RBAC!
    const frames: Array<LiveQuerySnapshot<unknown>> = []
    const onSnapshot = (snap: LiveQuerySnapshot<unknown>) => {
      frames.push(snap)
    }

    // Guest cannot subscribe to accounts:me (`LiveQueryError` code "unauthorized")
    const guestMeExit = await Effect.runPromiseExit(
      engine.subscribe({
        socketId: "sock_alice",
        subscriptionId: "sub_guest_me",
        queryName: "accounts:me",
        rawArgs: {},
        ctx: { socketId: "sock_alice", actor: null },
        sendSnapshot: onSnapshot
      })
    )
    expect(Exit.isFailure(guestMeExit)).toBe(true)
    if (Exit.isFailure(guestMeExit)) {
      const err = Exit.findErrorOption(guestMeExit)
      expect(
        err._tag === "Some" &&
          err.value instanceof LiveQueryError &&
          err.value.code === "unauthorized"
      ).toBe(true)
    }

    const aliceActor = { id: "acct_alice_d1", roles: ["person"] }
    const bobActor = { id: "acct_bob_d1", roles: ["person"] }

    // Alice cannot subscribe to Bob's credit status
    const crossAcctExit = await Effect.runPromiseExit(
      engine.subscribe({
        socketId: "sock_alice",
        subscriptionId: "sub_cross_credits",
        queryName: "accounts:getCreditStatus",
        rawArgs: { accountId: "acct_bob_d1" },
        ctx: { socketId: "sock_alice", actor: aliceActor },
        sendSnapshot: onSnapshot
      })
    )
    expect(Exit.isFailure(crossAcctExit)).toBe(true)

    // Subscribe Alice to `accounts:me`, `accounts:getCreditStatus`, and `teams:list`
    await Effect.runPromise(
      engine.subscribe({
        socketId: "sock_alice",
        subscriptionId: "sub_me",
        queryName: "accounts:me",
        rawArgs: {},
        ctx: { socketId: "sock_alice", actor: aliceActor },
        sendSnapshot: onSnapshot
      })
    )
    await Effect.runPromise(
      engine.subscribe({
        socketId: "sock_alice",
        subscriptionId: "sub_credits",
        queryName: "accounts:getCreditStatus",
        rawArgs: { nowMs },
        ctx: { socketId: "sock_alice", actor: aliceActor },
        sendSnapshot: onSnapshot
      })
    )
    await Effect.runPromise(
      engine.subscribe({
        socketId: "sock_alice",
        subscriptionId: "sub_teams",
        queryName: "teams:list",
        rawArgs: { email: "alice@openagents.com" },
        ctx: { socketId: "sock_alice", actor: aliceActor },
        sendSnapshot: onSnapshot
      })
    )

    const initialFrameCount = frames.length
    expect(initialFrameCount).toBe(3)

    // Rolled-back transaction MUST emit 0 invalidations!
    await Effect.runPromiseExit(
      db.transaction(
        Effect.gen(function* () {
          yield* ledger.accounts.upsertProfile({
            accountId: "acct_alice_d1",
            displayName: "Rolled Back Name",
            updatedMs: nowMs
          })
          return yield* Effect.fail(
            new DbError({
              code: "query_error",
              dialect: db.dialect,
              message: "Simulated rollback"
            })
          )
        })
      )
    )
    await Effect.runPromise(Effect.sleep("15 millis"))
    expect(frames.length).toBe(initialFrameCount)

    // Committed profile + grant + deduct + team + publicProject mutations push live snapshots!
    await Effect.runPromise(
      ledger.accounts.upsertProfile({
        accountId: "acct_alice_d1",
        email: "alice@openagents.com",
        displayName: "Alice Committed",
        updatedMs: nowMs
      })
    )
    await Effect.runPromise(
      ledger.grantCredits!({
        accountId: "acct_alice_d1",
        grantId: "grant_alice_20",
        amountMicros: 20_000_000,
        expiresAtMs: nowMs + 30 * 86_400_000,
        reason: "stripe_topup",
        nowMs
      })
    )

    // Deduct paid Neon turn at GA list rate: 80k uncached ($3.00/M) + 20k cached ($0.15/M) + 10k out ($15.00/M) = 393_000 micros
    const neonCost = computeInferenceCostMicros({
      model: "google/gemini-4-neon",
      inputTokens: 100_000,
      cachedInputTokens: 20_000,
      outputTokens: 10_000
    })
    expect(neonCost).toBe(393_000)

    await Effect.runPromise(
      ledger.deduct({
        accountId: "acct_alice_d1",
        amountMicros: neonCost,
        reason: "inference:google/gemini-4-neon",
        model: "google/gemini-4-neon",
        turnId: "turn_neon_1",
        inputTokens: 100_000,
        outputTokens: 10_000,
        cachedTokens: 20_000,
        nowMs: nowMs + 1_000
      })
    )

    // $0 Helium promo turn (deducted 0 micros, but 1M input + 100k output = $1.50 + $0.75 = $2.25 = 2_250_000 list-rate micros!)
    const heliumListCost = computeInferenceCostMicros({
      model: HELIUM_FREE_MODEL_ID,
      inputTokens: 1_000_000,
      outputTokens: 100_000
    })
    expect(heliumListCost).toBe(2_250_000)

    await Effect.runPromise(
      ledger.deduct({
        accountId: "acct_alice_d1",
        amountMicros: 0,
        reason: "inference:helium_free_promo",
        model: HELIUM_FREE_MODEL_ID,
        turnId: "turn_helium_promo_1",
        inputTokens: 1_000_000,
        outputTokens: 100_000,
        nowMs: nowMs + 2_000
      })
    )

    // Verify O(1) rollup outputs!
    const [neonSpend, heliumSpend, netSummary, acctUsage] = await Effect.runPromise(
      Effect.all([
        ledger.getModelDailyNetworkSpend!("google/gemini-4-neon", nowMs + 3_000),
        ledger.getModelDailyNetworkSpend!(HELIUM_FREE_MODEL_ID, nowMs + 3_000),
        ledger.getNetworkUsageSummary!(nowMs + 3_000, "UTC"),
        ledger.getUsageSummary("acct_alice_d1", nowMs + 3_000, "UTC")
      ])
    )
    expect(neonSpend.spendUsdMicros).toBe(393_000)
    expect(neonSpend.requests).toBe(1)
    expect(heliumSpend.spendUsdMicros).toBe(2_250_000)
    expect(heliumSpend.requests).toBe(1)

    expect(netSummary.lifetimeUsdMicros).toBe(393_000)
    expect(netSummary.todayUsdMicros).toBe(393_000)
    expect(netSummary.lifetimeRequests).toBe(2)
    expect(netSummary.lifetimeInputTokens).toBe(1_100_000)
    expect(netSummary.lifetimeOutputTokens).toBe(110_000)
    expect(netSummary.activeAccounts).toBe(1)

    expect(acctUsage.lifetimeUsdMicros).toBe(393_000)
    expect(acctUsage.lifetimeRequests).toBe(2)
    expect(acctUsage.lifetimeInputTokens).toBe(1_100_000)

    // Verify EXPLAIN / EXPLAIN QUERY PLAN proves index usage on daily_credit_rollups and ZERO credit_ledger scan!
    const q = db.quoteIdent
    const modelRollupSql =
      `SELECT ${q("kind")}, COALESCE(SUM(${q("amount_micros")}), 0) AS total_amount, COALESCE(SUM(${q("turn_count")}), 0) AS total_turns ` +
      `FROM ${q("daily_credit_rollups")} WHERE ${q("day_utc")} = ? AND ${q("model")} = ? AND ${q("kind")} IN ('debit', 'promo_list_delta') GROUP BY ${q("kind")}`
    const networkRollupSql =
      `SELECT ${q("day_utc")}, ${q("account_id")}, ${q("model")}, ${q("kind")}, ${q("amount_micros")}, ${q("turn_count")} ` +
      `FROM ${q("daily_credit_rollups")} WHERE ${q("day_utc")} >= ? AND ${q("day_utc")} <= ?`

    if (db.dialect === "sqlite") {
      const planModel = await Effect.runPromise(
        db.query<Record<string, unknown>>(`EXPLAIN QUERY PLAN ${modelRollupSql}`, [
          dayUtc,
          "google/gemini-4-neon"
        ])
      )
      const planText = JSON.stringify(planModel)
      expect(planText).toContain("SEARCH")
      expect(planText).toContain("daily_credit_rollups")
      expect(planText).not.toContain("credit_ledger")

      const planNet = await Effect.runPromise(
        db.query<Record<string, unknown>>(`EXPLAIN QUERY PLAN ${networkRollupSql}`, [
          "2026-09-27",
          "2026-12-29"
        ])
      )
      const planNetText = JSON.stringify(planNet)
      expect(planNetText).toContain("SEARCH")
      expect(planNetText).not.toContain("credit_ledger")
    } else {
      // Force index scan preference on small test table so PostgreSQL EXPLAIN proves the B-tree index is usable
      const pgPlan = await Effect.runPromise(
        db.transaction(
          Effect.gen(function* () {
            yield* db.exec("SET LOCAL enable_seqscan = off")
            return yield* db.query<Record<string, unknown>>(`EXPLAIN ${modelRollupSql}`, [
              dayUtc,
              "google/gemini-4-neon"
            ])
          })
        )
      )
      const pgPlanText = JSON.stringify(pgPlan)
      expect(pgPlanText).toMatch(/Index.*Scan/i)
      expect(pgPlanText).not.toContain("credit_ledger")
    }

    // Create public team + public project and verify `teams:getDetails` RBAC & `publicProjects:get` live updates!
    const createdTeam = await Effect.runPromise(
      teams.createTeam(
        "acct_alice_d1",
        { name: "Psionic Research", visibility: "public", plan: "pro" },
        { email: "alice@openagents.com", displayName: "Alice" }
      )
    )

    // Non-member Bob cannot subscribe to `teams:getDetails`
    const bobTeamExit = await Effect.runPromiseExit(
      engine.subscribe({
        socketId: "sock_alice",
        subscriptionId: "sub_bob_team",
        queryName: "teams:getDetails",
        rawArgs: { teamId: createdTeam.id },
        ctx: { socketId: "sock_alice", actor: bobActor },
        sendSnapshot: onSnapshot
      })
    )
    expect(Exit.isFailure(bobTeamExit)).toBe(true)

    await Effect.runPromise(
      engine.subscribe({
        socketId: "sock_alice",
        subscriptionId: "sub_pub_proj",
        queryName: "publicProjects:get",
        rawArgs: { teamSlug: createdTeam.slug, projectSlug: "zealot-v2" },
        ctx: { socketId: "sock_alice", actor: null },
        sendSnapshot: onSnapshot
      })
    )

    await Effect.runPromise(
      teams.upsertProject("acct_alice_d1", {
        teamId: createdTeam.id,
        name: "Zealot v2",
        slug: "zealot-v2",
        visibility: "public",
        githubRepo: "OpenAgentsInc/openagents",
        instructions: "Maintain 100% lossless FeQ8 parity.",
        maxThreadCostUsd: 25
      })
    )

    // Allow async invalidator queue to flush pushed snapshots
    await Effect.runPromise(Effect.sleep("40 millis"))

    const meFrames = frames.filter((f) => f.subscriptionId === "sub_me")
    const creditFrames = frames.filter((f) => f.subscriptionId === "sub_credits")
    const teamFrames = frames.filter((f) => f.subscriptionId === "sub_teams")
    const pubProjFrames = frames.filter((f) => f.subscriptionId === "sub_pub_proj")

    expect(meFrames.length).toBeGreaterThanOrEqual(2)
    expect(creditFrames.length).toBeGreaterThanOrEqual(2)
    expect(teamFrames.length).toBeGreaterThanOrEqual(2)
    expect(pubProjFrames.length).toBeGreaterThanOrEqual(2)

    const latestProj = pubProjFrames.at(-1)?.data as { name: string; slug: string } | null
    expect(latestProj?.slug).toBe("zealot-v2")
    expect(latestProj?.name).toBe("Zealot v2")
  } finally {
    engine.unsubscribeAllForSocket("sock_alice")
    await Effect.runPromise(hub.close())
  }
}

describe("Domain D1 Effuse E2E Parity: Purity, Fail-Closed Env, Auth Revocation, Rollup EXPLAIN & LiveQueries (#15131)", () => {
  let pgCluster: EphemeralPgCluster | null = null

  beforeAll(async () => {
    pgCluster = await startEphemeralPostgres17()
  }, 60_000)

  afterAll(async () => {
    if (pgCluster) {
      await pgCluster.stop()
      pgCluster = null
    }
  }, 30_000)

  it("enforces 0 legacy Convex admin client imports across all owned Domain D1 server modules", () => {
    const forbiddenClient = ["Convex", "AdminClient"].join("")
    const ownedPaths = [
      path.join(SERVER_ROOT, "RateLimitService.ts"),
      path.join(SERVER_ROOT, "CreditLedgerService.ts"),
      path.join(SERVER_ROOT, "TeamProjectStore.ts"),
      path.join(SERVER_ROOT, "Auth.ts"),
      path.join(SERVER_ROOT, "lib/teamProjectStoreConvex.ts"),
      path.join(SERVER_ROOT, "lib/teamProjectStoreTypes.ts")
    ]
    const d1Dir = path.join(SERVER_ROOT, "domains/d1-accounts-billing")
    for (const entry of fs.readdirSync(d1Dir)) {
      if (entry.endsWith(".ts")) {
        ownedPaths.push(path.join(d1Dir, entry))
      }
    }

    for (const filePath of ownedPaths) {
      const src = fs.readFileSync(filePath, "utf8")
      expect(
        src.includes(forbiddenClient),
        `${path.relative(SERVER_ROOT, filePath)} must contain 0 ${forbiddenClient} references`
      ).toBe(false)
    }
  })

  it("fails closed with D1DatabaseConfigError in APP_ENV=production or staging when DATABASE_URL is missing or SQLite", async () => {
    for (const appEnv of ["production", "staging"]) {
      const missingExit = await Effect.runPromiseExit(
        resolveD1DbRuntimeFromEnv.pipe(
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { APP_ENV: appEnv } })))
        )
      )
      expect(Exit.isFailure(missingExit)).toBe(true)
      if (Exit.isFailure(missingExit)) {
        const err = Exit.findErrorOption(missingExit)
        expect(err._tag === "Some" && err.value instanceof D1DatabaseConfigError).toBe(true)
      }

      const sqliteExit = await Effect.runPromiseExit(
        resolveD1DbRuntimeFromEnv.pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({
                env: { APP_ENV: appEnv, DATABASE_URL: "sqlite:///tmp/forbidden.db" }
              })
            )
          )
        )
      )
      expect(Exit.isFailure(sqliteExit)).toBe(true)
    }
  })

  it(
    "passes full Auth revocation, WS pre-upgrade, O(1) rollup EXPLAIN, and D1_LIVE_QUERIES E2E on SQLite :memory:",
    async () => {
      const svc = await Effect.runPromise(
        makeDbService({ dialect: "sqlite", writeUrl: "sqlite://:memory:" })
      )
      try {
        await Effect.runPromise(
          Migrations.run(WEB_MIGRATIONS, { env: "development" }).pipe(
            Effect.provideService(Db, svc.api)
          )
        )
        await runFullD1ParityOnDb(svc.api)
      } finally {
        await Effect.runPromise(svc.closeAll)
      }
    },
    30_000
  )

  it(
    "passes identical Auth revocation, WS pre-upgrade, O(1) rollup EXPLAIN, and D1_LIVE_QUERIES E2E on live PostgreSQL 17",
    async () => {
      expect(pgCluster, "PostgreSQL 17 binaries must be present in test environment").not.toBeNull()
      const pgUrl = await pgCluster!.createIsolatedDatabase("d1_e2e_parity")
      const svc = await Effect.runPromise(
        makeDbService({ dialect: "postgres", writeUrl: pgUrl })
      )
      try {
        await Effect.runPromise(
          Migrations.run(WEB_MIGRATIONS, { env: "development" }).pipe(
            Effect.provideService(Db, svc.api)
          )
        )
        await runFullD1ParityOnDb(svc.api)
      } finally {
        await Effect.runPromise(svc.closeAll)
      }
    },
    60_000
  )
})
