import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import * as fs from "node:fs"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import {
  computeInferenceCostMicros,
  isTeamCreditAccountId,
  parseTeamCreditAccountId,
  resolveBillingAccountId,
  teamCreditAccountId,
  USD_MICROS_PER_DOLLAR
} from "@openagentsinc/shared/credits.ts"
import { Db, type DbApi, makeDbService, Migrations } from "@openagentsinc/server-core/server"
import { Effect, Exit, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { WEB_MIGRATIONS } from "../server/db/migrations/index.ts"
import { D1AccountAccessError } from "../server/domains/d1-accounts-billing/index.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { makeInferenceRoutes } from "../server/routes/inferenceRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const TEST_SECRET = "test-team-credits-secret-0123456789"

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
    const candidateBase = fs.mkdtempSync(path.join(os.tmpdir(), "oa-d1-tc-pg-"))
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

async function runSharedDbTeamCreditScenario(db: DbApi) {
  const chrisId = "wos_chris"
  const jordanId = "wos_jordan"
  const outsiderId = "wos_outsider"
  const nowMs = Date.now()
  const threeMonthsMs = 90 * 24 * 60 * 60 * 1000

  const teamStore = TeamProjectStore.makeEffuseDb({ db })
  const ledger = CreditLedgerService.makeEffuseDb({
    db,
    enforceBalance: true,
    requireExistingTeam: true
  })

  // Chris creates Arena Hall team and invites Jordan as member
  const createdTeam = await Effect.runPromise(
    teamStore.createTeam(chrisId, { name: "Arena Hall", description: "Arena Hall team" })
  )
  const teamId = createdTeam.id
  const inviteRes = await Effect.runPromise(
    teamStore.inviteMember(chrisId, teamId, {
      email: `${jordanId}@example.com`,
      role: "member"
    })
  )
  expect(inviteRes.invitation).not.toBeNull()
  await Effect.runPromise(
    teamStore.acceptInvitation(jordanId, inviteRes.invitation!.id, {
      email: `${jordanId}@example.com`,
      displayName: "Jordan"
    })
  )

  // Chris has $475 personal credits; Jordan has $0 personal credits
  const chrisGrant = await Effect.runPromise(
    ledger.grantCredits!({
      accountId: chrisId,
      grantId: "grant_chris_personal_475",
      amountMicros: 475 * USD_MICROS_PER_DOLLAR,
      expiresAtMs: nowMs + threeMonthsMs,
      grantType: "manual_grant",
      reason: "Personal balance",
      nowMs
    })
  )
  expect(chrisGrant.ok).toBe(true)
  expect(chrisGrant.status.balanceUsdMicros).toBe(475 * USD_MICROS_PER_DOLLAR)

  // Granting to a nonexistent team fails closed (`team_not_found`)
  const missingTeamGrant = await Effect.runPromise(
    ledger.grantTeamCredits!({
      teamId: "nonexistent-team-id",
      grantId: "grant_missing_team",
      amountMicros: 1000 * USD_MICROS_PER_DOLLAR,
      expiresAtMs: nowMs + threeMonthsMs,
      nowMs
    })
  )
  expect(missingTeamGrant.ok).toBe(false)
  expect(missingTeamGrant.code).toBe("team_not_found")

  // Grant $1,000 for 3 months to Arena Hall (and verify idempotency)
  const teamGrant1 = await Effect.runPromise(
    ledger.grantTeamCredits!({
      teamId,
      grantId: "grant_arena_hall_1000_3m",
      amountMicros: 1000 * USD_MICROS_PER_DOLLAR,
      expiresAtMs: nowMs + threeMonthsMs,
      grantType: "team_grant",
      reason: "Arena Hall $1000 3-month credit",
      actorAccountId: chrisId,
      nowMs
    })
  )
  expect(teamGrant1.ok).toBe(true)
  expect(teamGrant1.alreadyGranted).toBe(false)
  expect(teamGrant1.teamName).toBe("Arena Hall")
  expect(teamGrant1.status.balanceUsdMicros).toBe(1000 * USD_MICROS_PER_DOLLAR)

  const teamGrantReplay = await Effect.runPromise(
    ledger.grantTeamCredits!({
      teamId,
      grantId: "grant_arena_hall_1000_3m",
      amountMicros: 1000 * USD_MICROS_PER_DOLLAR,
      expiresAtMs: nowMs + threeMonthsMs,
      nowMs
    })
  )
  expect(teamGrantReplay.ok).toBe(true)
  expect(teamGrantReplay.alreadyGranted).toBe(true)
  expect(teamGrantReplay.status.balanceUsdMicros).toBe(1000 * USD_MICROS_PER_DOLLAR)

  // Member vs Outsider RBAC on accounts.getBalance
  const chrisPersonalBal = await Effect.runPromise(ledger.accounts.getBalance(chrisId))
  const chrisTeamBal = await Effect.runPromise(
    ledger.accounts.getBalance(chrisId, teamCreditAccountId(teamId))
  )
  const jordanTeamBal = await Effect.runPromise(
    ledger.accounts.getBalance(jordanId, teamCreditAccountId(teamId))
  )
  const outsiderTeamExit = await Effect.runPromiseExit(
    ledger.accounts.getBalance(outsiderId, teamCreditAccountId(teamId))
  )

  expect(chrisPersonalBal.promoMicros).toBe(475 * USD_MICROS_PER_DOLLAR)
  expect(chrisTeamBal.promoMicros).toBe(1000 * USD_MICROS_PER_DOLLAR)
  expect(jordanTeamBal.promoMicros).toBe(1000 * USD_MICROS_PER_DOLLAR)
  expect(Exit.isFailure(outsiderTeamExit)).toBe(true)
  if (Exit.isFailure(outsiderTeamExit)) {
    const err = Exit.findErrorOption(outsiderTeamExit)
    expect(err._tag === "Some" && err.value instanceof D1AccountAccessError).toBe(true)
  }

  // GA list rate for google/gemini-4-neon (200k * $3.00/M + 50k * $15.00/M = 1_350_000 micros)
  const expectedTurnCost = computeInferenceCostMicros({
    model: "google/gemini-4-neon",
    inputTokens: 200_000,
    outputTokens: 50_000
  })
  expect(expectedTurnCost).toBe(1_350_000)

  // Team turn by Chris deducts ONLY from Arena Hall and records actorAccountId + teamId
  await Effect.runPromise(
    ledger.deduct({
      accountId: chrisId,
      teamId,
      amountMicros: expectedTurnCost,
      reason: "cloud_turn:conv_arena_hall_1",
      model: "google/gemini-4-neon",
      turnId: "turn_team_1",
      inputTokens: 200_000,
      outputTokens: 50_000,
      nowMs: nowMs + 1_000
    })
  )

  const chrisPersonalAfter = await Effect.runPromise(ledger.accounts.getBalance(chrisId))
  const teamAfter = await Effect.runPromise(
    ledger.accounts.getBalance(jordanId, teamCreditAccountId(teamId))
  )
  expect(chrisPersonalAfter.promoMicros).toBe(475 * USD_MICROS_PER_DOLLAR)
  expect(teamAfter.promoMicros).toBe(1000 * USD_MICROS_PER_DOLLAR - expectedTurnCost)

  const teamLedger = await Effect.runPromise(
    ledger.listLedgerEntries(teamCreditAccountId(teamId))
  )
  const debitEntry = teamLedger.entries.find((e) => e.kind === "debit")
  expect(debitEntry?.amountMicros).toBe(expectedTurnCost)
  expect(debitEntry?.teamId).toBe(teamId)
  expect(debitEntry?.actorAccountId).toBe(chrisId)

  // Personal turn by Chris deducts strictly from Chris's personal balance, NOT Arena Hall
  await Effect.runPromise(
    ledger.deduct({
      accountId: chrisId,
      amountMicros: expectedTurnCost,
      reason: "cloud_turn:conv_chris_personal_1",
      model: "google/gemini-4-neon",
      turnId: "turn_personal_1",
      inputTokens: 200_000,
      outputTokens: 50_000,
      nowMs: nowMs + 2_000
    })
  )
  const chrisPersonalFinal = await Effect.runPromise(ledger.accounts.getBalance(chrisId))
  const teamFinal = await Effect.runPromise(
    ledger.accounts.getBalance(chrisId, teamCreditAccountId(teamId))
  )
  expect(chrisPersonalFinal.promoMicros).toBe(475 * USD_MICROS_PER_DOLLAR - expectedTurnCost)
  expect(teamFinal.promoMicros).toBe(1000 * USD_MICROS_PER_DOLLAR - expectedTurnCost)
}

describe("Team Credits — Effuse Db isolation, SERIALIZABLE turn billing, and HTTP routes", () => {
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

  it("billing principal helpers keep personal and team IDs strictly disjoint", () => {
    const teamId = "f859ce5b-0bdb-4656-adb7-b032b08be605"
    const principal = teamCreditAccountId(teamId)
    expect(principal).toBe(`team:${teamId}`)
    expect(isTeamCreditAccountId(principal)).toBe(true)
    expect(parseTeamCreditAccountId(principal)).toBe(teamId)
    expect(isTeamCreditAccountId("wos_user_chris")).toBe(false)
    expect(parseTeamCreditAccountId("wos_user_chris")).toBeNull()
    expect(resolveBillingAccountId("wos_user_chris", teamId)).toBe(principal)
    expect(resolveBillingAccountId("wos_user_chris", null)).toBe("wos_user_chris")
    expect(resolveBillingAccountId("wos_user_chris", "")).toBe("wos_user_chris")
  })

  it(
    "SQLite :memory: — team credit grant, member/non-member isolation, and ACID team vs personal turn deduction",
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
        await runSharedDbTeamCreditScenario(svc.api)
      } finally {
        await Effect.runPromise(svc.closeAll)
      }
    },
    30_000
  )

  it(
    "PostgreSQL 17 — team credit grant, member/non-member isolation, and SERIALIZABLE team vs personal turn deduction",
    async () => {
      expect(pgCluster, "PostgreSQL 17 must be present").not.toBeNull()
      const pgUrl = await pgCluster!.createIsolatedDatabase("d1_team_credits")
      const svc = await Effect.runPromise(
        makeDbService({ dialect: "postgres", writeUrl: pgUrl })
      )
      try {
        await Effect.runPromise(
          Migrations.run(WEB_MIGRATIONS, { env: "development" }).pipe(
            Effect.provideService(Db, svc.api)
          )
        )
        await runSharedDbTeamCreditScenario(svc.api)
      } finally {
        await Effect.runPromise(svc.closeAll)
      }
    },
    60_000
  )

  it("HTTP routes: team credits status, usage summary, ledger, and 402 admission enforcement", async () => {
    const chrisId = "wos_chris_http"
    const jordanId = "wos_jordan_http"
    const outsiderId = "wos_outsider_http"
    const nowMs = Date.now()
    const expiryMs = nowMs + 90 * 24 * 60 * 60 * 1000

    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: TEST_SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev"
      })
    )
    const teamStore = TeamProjectStore.makeMemory()
    const teamStoreLayer = Layer.succeed(TeamProjectStore, teamStore)
    const creditLedger = CreditLedgerService.makeMemory({
      enforceBalance: true,
      initialGrants: [
        {
          grantId: "personal_chris_475",
          grantType: "manual_grant",
          accountId: chrisId,
          githubUserId: "",
          githubLogin: "",
          initialMicros: 475 * USD_MICROS_PER_DOLLAR,
          remainingMicros: 475 * USD_MICROS_PER_DOLLAR,
          grantedAtMs: nowMs,
          expiresAtMs: expiryMs,
          updatedMs: nowMs
        }
      ]
    })
    const creditLedgerLayer = Layer.succeed(CreditLedgerService, creditLedger)

    const fundedTeam = await Effect.runPromise(
      teamStore.createTeam(chrisId, { name: "Arena Hall" })
    )
    const emptyTeam = await Effect.runPromise(
      teamStore.createTeam(chrisId, { name: "Unfunded Team" })
    )
    const inv = await Effect.runPromise(
      teamStore.inviteMember(chrisId, fundedTeam.id, {
        email: "jordan@arenahall.example",
        role: "member"
      })
    )
    if (inv.invitation) {
      await Effect.runPromise(
        teamStore.acceptInvitation(jordanId, inv.invitation.id, {
          email: "jordan@arenahall.example",
          displayName: "Jordan"
        })
      )
    }

    await Effect.runPromise(
      creditLedger.grantTeamCredits!({
        teamId: fundedTeam.id,
        grantId: "arena_hall_1000",
        amountMicros: 1000 * USD_MICROS_PER_DOLLAR,
        expiresAtMs: expiryMs,
        actorAccountId: chrisId,
        nowMs
      })
    )

    const baseLayer = Layer.mergeAll(
      authLayer,
      SessionEventStore.layerMemory,
      Layer.succeed(
        WorkerBackend,
        WorkerBackend.makeRemote({
          baseUrl: "https://sandbox.test",
          token: "tok",
          fetchImpl: async () => new Response("offline", { status: 503 })
        })
      ),
      WorkspaceService.layerFromEnv,
      GitHubConnectionStore.layerMemory,
      WorkOSService.layerDisabled,
      teamStoreLayer,
      creditLedgerLayer
    )
    const fullLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
    const routes = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(fullLayer)
    )
    const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true })

    const tokenFor = (accountId: string) =>
      signNativeAccessToken(
        {
          accountId,
          kind: "person",
          label: accountId,
          sessionId: `sess_${accountId}`,
          email: `${accountId}@example.com`
        },
        TEST_SECRET
      )

    try {
      const chrisPersonalRes = await handler(
        new Request("http://localhost/api/credits/status", {
          headers: { authorization: `Bearer ${tokenFor(chrisId)}` }
        })
      )
      expect(chrisPersonalRes.status).toBe(200)
      expect(((await chrisPersonalRes.json()) as Record<string, unknown>)["balanceUsdMicros"]).toBe(
        475 * USD_MICROS_PER_DOLLAR
      )

      const chrisTeamRes = await handler(
        new Request(`http://localhost/api/credits/status?teamId=${encodeURIComponent(fundedTeam.id)}`, {
          headers: { authorization: `Bearer ${tokenFor(chrisId)}` }
        })
      )
      expect(chrisTeamRes.status).toBe(200)
      const chrisTeamJson = (await chrisTeamRes.json()) as Record<string, unknown>
      expect(chrisTeamJson["balanceUsdMicros"]).toBe(1000 * USD_MICROS_PER_DOLLAR)
      expect(chrisTeamJson["scope"]).toBe("team")
      expect(chrisTeamJson["teamName"]).toBe("Arena Hall")

      const jordanTeamUsage = await handler(
        new Request(`http://localhost/api/v1/usage/summary?teamId=${encodeURIComponent(fundedTeam.id)}`, {
          headers: { authorization: `Bearer ${tokenFor(jordanId)}` }
        })
      )
      expect(jordanTeamUsage.status).toBe(200)
      expect(((await jordanTeamUsage.json()) as Record<string, unknown>)["usdCreditsMicros"]).toBe(
        1000 * USD_MICROS_PER_DOLLAR
      )

      const outsiderStatus = await handler(
        new Request(`http://localhost/api/credits/status?teamId=${encodeURIComponent(fundedTeam.id)}`, {
          headers: { authorization: `Bearer ${tokenFor(outsiderId)}` }
        })
      )
      expect(outsiderStatus.status).toBe(403)

      const unfundedTurn = await handler(
        new Request("http://localhost/api/sessions/sess_unfunded_team/turn", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenFor(chrisId)}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({ task: "Hello from unfunded team", teamId: emptyTeam.id })
        })
      )
      expect(unfundedTurn.status).toBe(402)

      const outsiderPersonalTurn = await handler(
        new Request("http://localhost/api/sessions/sess_outsider_personal/turn", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenFor(outsiderId)}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({ task: "Hello outsider" })
        })
      )
      expect(outsiderPersonalTurn.status).toBe(402)

      const jordanImplicitOrgTurn = await handler(
        new Request("http://localhost/api/sessions/sess_jordan_personal/turn", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenFor(jordanId)}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({ task: "Hello personal" })
        })
      )
      expect(jordanImplicitOrgTurn.status).not.toBe(402)
    } finally {
      await dispose()
    }
  })

  it("POST /api/v1/inference draws against funded org credits when personal starter credits are expired (with or without x-openagents-team-id)", async () => {
    const chrisId = "wos_chris_inf"
    const jordanId = "wos_jordan_inf"
    const outsiderId = "wos_outsider_inf"
    const nowMs = Date.now()

    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: TEST_SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev"
      })
    )
    const teamStore = TeamProjectStore.makeMemory()
    const creditLedger = CreditLedgerService.makeMemory({
      enforceBalance: true,
      initialGrants: [
        {
          grantId: "jordan_expired_starter",
          grantType: "starter_github_10",
          accountId: jordanId,
          githubUserId: "gh_jordan",
          githubLogin: "jordan",
          initialMicros: 10 * USD_MICROS_PER_DOLLAR,
          remainingMicros: 10 * USD_MICROS_PER_DOLLAR,
          grantedAtMs: nowMs - 10 * 24 * 60 * 60 * 1000,
          expiresAtMs: nowMs - 24 * 60 * 60 * 1000,
          updatedMs: nowMs - 10 * 24 * 60 * 60 * 1000
        }
      ]
    })
    const sharedLayer = Layer.mergeAll(
      authLayer,
      Layer.succeed(TeamProjectStore, teamStore),
      Layer.succeed(CreditLedgerService, creditLedger)
    )

    const arenaHall = await Effect.runPromise(
      teamStore.createTeam(
        chrisId,
        { name: "Arena Hall" },
        { email: "chris@openagents.com", displayName: "Chris" }
      )
    )
    const inv = await Effect.runPromise(
      teamStore.inviteMember(chrisId, arenaHall.id, {
        email: "jordan@arenahall.io",
        role: "member"
      })
    )
    if (inv.invitation) {
      await Effect.runPromise(
        teamStore.acceptInvitation(jordanId, inv.invitation.id, {
          email: "jordan@arenahall.io",
          displayName: "Jordan"
        })
      )
    }

    const initialTeamMicros = 1000 * USD_MICROS_PER_DOLLAR
    await Effect.runPromise(
      creditLedger.grantTeamCredits!({
        teamId: arenaHall.id,
        grantId: "arena_hall_inf_1000",
        amountMicros: initialTeamMicros,
        expiresAtMs: nowMs + 90 * 24 * 60 * 60 * 1000,
        actorAccountId: chrisId,
        nowMs
      })
    )

    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          id: "chatcmpl-test",
          object: "chat.completion",
          model: "google/gemini-4-neon",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "Connected to Linear." },
              finish_reason: "stop"
            }
          ],
          usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )

    const routes = Layer.mergeAll(
      makeInferenceRoutes({
        env: {
          OA_INFERENCE_URL: "https://upstream.test/v1/chat/completions",
          OA_INFERENCE_TOKEN: "test-key"
        },
        fetchImpl: fakeFetch
      }),
      HttpServer.layerServices
    ).pipe(Layer.provide(sharedLayer))
    const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true })

    const tokenFor = (accountId: string, email: string) =>
      signNativeAccessToken(
        { accountId, kind: "person", label: accountId, sessionId: `sess_${accountId}`, email },
        TEST_SECRET
      )

    try {
      const outsiderRes = await handler(
        new Request("http://localhost/api/v1/inference", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenFor(outsiderId, "outsider@example.com")}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: "google/gemini-4-neon",
            messages: [{ role: "user", content: "hi" }],
            stream: false
          })
        })
      )
      expect(outsiderRes.status).toBe(402)

      const jordanFallbackRes = await handler(
        new Request("http://localhost/api/v1/inference", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenFor(jordanId, "jordan@arenahall.io")}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: "google/gemini-4-neon",
            messages: [{ role: "user", content: "are you connected to linear?" }],
            stream: false
          })
        })
      )
      expect(jordanFallbackRes.status).toBe(200)
      const afterFallback = await Effect.runPromise(
        creditLedger.getAccountSummary(teamCreditAccountId(arenaHall.id))
      )
      expect(afterFallback.balanceUsdMicros).toBeLessThan(initialTeamMicros)

      const jordanHeaderRes = await handler(
        new Request("http://localhost/api/v1/inference", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenFor(jordanId, "jordan@arenahall.io")}`,
            "x-openagents-team-id": arenaHall.id,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: "google/gemini-4-neon",
            messages: [{ role: "user", content: "list issues" }],
            stream: false
          })
        })
      )
      expect(jordanHeaderRes.status).toBe(200)
      const afterHeader = await Effect.runPromise(
        creditLedger.getAccountSummary(teamCreditAccountId(arenaHall.id))
      )
      expect(afterHeader.balanceUsdMicros).toBeLessThan(afterFallback.balanceUsdMicros)
    } finally {
      await dispose()
    }
  })
})
