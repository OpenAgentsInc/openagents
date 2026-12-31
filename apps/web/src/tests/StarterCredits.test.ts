import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import * as fs from "node:fs"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import {
  computeCloudTurnCostMicros,
  computeInferenceCostMicros,
  evaluateGitHubAccountAge,
  formatCreditExpiryRemaining,
  formatUsdCredits,
  isManagedProviderAccountId,
  LEGACY_STARTER_GRANT_TYPE,
  STARTER_CREDIT_EXPIRY_MS,
  STARTER_CREDIT_MICROS,
  STARTER_GITHUB_MIN_AGE_MS,
  STARTER_GRANT_TYPE,
  STARTER_MAX_CLAIMS
} from "@openagentsinc/shared/credits.ts"
import { MANAGED_PROVIDER_ACCOUNT_ID } from "@openagentsinc/shared/provider-accounts.ts"
import { Db, type DbApi, makeDbService, Migrations } from "@openagentsinc/server-core/server"
import { Effect, Layer, Redacted } from "effect"
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth, signNativeAccessToken, signSessionToken } from "../server/Auth.ts"
import { ChatAuthGuard } from "../server/chatAuthGuard.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { WEB_MIGRATIONS } from "../server/db/migrations/index.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { makeInferenceRoutes } from "../server/routes/inferenceRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkOSService, type WorkOSServiceApi } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const TEST_SECRET = "test-starter-credits-secret-0123456789abcdef"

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
    const candidateBase = fs.mkdtempSync(path.join(os.tmpdir(), "oa-d1-sc-pg-"))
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

async function runEffuseCreditLedgerInvariants(db: DbApi) {
  const now = 1_800_000_000_000
  const oldCreatedAt = now - 200 * 86_400_000
  const thirtyDaysMs = 30 * 86_400_000
  const expiresAtMs = now + thirtyDaysMs

  const ledger = CreditLedgerService.makeEffuseDb({
    db,
    enforceBalance: true,
    maxStarterClaims: 3,
    requireExistingTeam: false
  })

  // 1. Seed 2 legacy $50 (`github_starter_50`) grants + 1 expired trial grant
  await Effect.runPromise(
    Effect.gen(function* () {
      const creditsRepo = CreditLedgerService.makeEffuseDb({
        db,
        enforceBalance: true,
        maxStarterClaims: 3,
        requireExistingTeam: false
      })
      yield* Effect.promise(() =>
        Effect.runPromise(
          db.exec(
            `DELETE FROM ${db.quoteIdent("credit_grants")} WHERE 1=0`,
            [],
            { role: "write" }
          )
        )
      )
      void creditsRepo
    })
  )

  // Seed legacy grants via makeD1CreditsRepository seedInitialGrants
  const { makeD1CreditsRepository } = await import(
    "../server/domains/d1-accounts-billing/index.ts"
  )
  const rawRepo = makeD1CreditsRepository({
    db,
    enforceBalance: true,
    maxStarterClaims: 3,
    requireExistingTeam: false
  })
  await Effect.runPromise(
    rawRepo.seedInitialGrants([
      {
        grantId: `${LEGACY_STARTER_GRANT_TYPE}:1001`,
        grantType: LEGACY_STARTER_GRANT_TYPE,
        accountId: "acct_legacy_full",
        githubUserId: "1001",
        githubLogin: "legacy-full",
        initialMicros: 50_000_000,
        remainingMicros: 50_000_000,
        grantedAtMs: now - 3_600_000,
        expiresAtMs: now - 3_600_000 + STARTER_CREDIT_EXPIRY_MS,
        updatedMs: now - 3_600_000
      },
      {
        grantId: `signup_trial_2:npub_a7b8d9fcd5d2173a`,
        grantType: "signup_trial_2",
        accountId: "npub_a7b8d9fcd5d2173a",
        githubUserId: "",
        githubLogin: "",
        initialMicros: 2_000_000,
        remainingMicros: 1_755_789,
        grantedAtMs: now - 3_600_000,
        expiresAtMs: 0,
        updatedMs: now - 1_800_000
      }
    ])
  )

  const beforeBumpFull = await Effect.runPromise(
    ledger.getAccountSummary("acct_legacy_full", now)
  )
  expect(beforeBumpFull.balanceUsdMicros).toBe(50_000_000)
  expect(beforeBumpFull.starterClaimsUsed).toBe(0)
  expect(beforeBumpFull.starterClaimsCap).toBe(3)
  expect(beforeBumpFull.starterCapReached).toBe(false)

  // 2. claimGitHubStarter issues $10 generic credits once per GitHub account and enforces cap
  const newAttempt = await Effect.runPromise(
    ledger.claimGitHubStarter({
      accountId: "acct_third",
      githubUserId: "1003",
      githubLogin: "tester-three",
      githubCreatedAtMs: oldCreatedAt,
      nowMs: now + 400
    })
  )
  expect(newAttempt.ok).toBe(true)
  expect(newAttempt.alreadyClaimedBySelf).toBe(false)
  expect(newAttempt.status.balanceUsdMicros).toBe(STARTER_CREDIT_MICROS)
  expect(newAttempt.status.starterClaimed).toBe(true)

  const dupGhAttempt = await Effect.runPromise(
    ledger.claimGitHubStarter({
      accountId: "acct_fourth",
      githubUserId: "1003",
      githubLogin: "tester-three",
      githubCreatedAtMs: oldCreatedAt,
      nowMs: now + 500
    })
  )
  expect(dupGhAttempt.ok).toBe(false)
  expect(dupGhAttempt.code).toBe("github_already_claimed")

  // 3. Custom expiring credits idempotency, conflict protection, and FIFO expiry
  const accountId = "npub_a7b8d9fcd5d2173a"
  const before = await Effect.runPromise(ledger.getAccountSummary(accountId, now))
  expect(before.balanceUsdMicros).toBe(0)

  const badExpiry = await Effect.runPromise(
    ledger.grantCredits!({
      accountId,
      grantId: "manual_grant:bad_expiry",
      amountMicros: 150_000_000,
      expiresAtMs: now,
      nowMs: now
    })
  )
  expect(badExpiry.ok).toBe(false)
  expect(badExpiry.code).toBe("invalid_grant")

  const badType = await Effect.runPromise(
    ledger.grantCredits!({
      accountId,
      grantId: "manual_grant:bad_type",
      grantType: "starter_github_100",
      amountMicros: 150_000_000,
      expiresAtMs,
      nowMs: now
    })
  )
  expect(badType.ok).toBe(false)
  expect(badType.code).toBe("reserved_grant_type")

  const granted = await Effect.runPromise(
    ledger.grantCredits!({
      accountId,
      grantId: "manual_grant:offgrid:150usd",
      amountMicros: 150_000_000,
      expiresAtMs,
      reason: "manual_grant_sn_offgrid",
      nowMs: now
    })
  )
  expect(granted.ok).toBe(true)
  expect(granted.alreadyGranted).toBe(false)
  expect(granted.status.balanceUsdMicros).toBe(150_000_000)

  const retry = await Effect.runPromise(
    ledger.grantCredits!({
      accountId,
      grantId: "manual_grant:offgrid:150usd",
      amountMicros: 150_000_000,
      expiresAtMs,
      nowMs: now + 100
    })
  )
  expect(retry.ok).toBe(true)
  expect(retry.alreadyGranted).toBe(true)
  expect(retry.status.balanceUsdMicros).toBe(150_000_000)

  const conflict = await Effect.runPromise(
    ledger.grantCredits!({
      accountId: "acct_other",
      grantId: "manual_grant:offgrid:150usd",
      amountMicros: 150_000_000,
      expiresAtMs,
      nowMs: now + 200
    })
  )
  expect(conflict.ok).toBe(false)
  expect(conflict.code).toBe("grant_id_conflict")

  // Deduct with turnId idempotency (published GA list rate: 200k * $3.00/M + 50k * $15.00/M = 1_350_000 micros)
  const neonTurnCost = computeInferenceCostMicros({
    model: "google/gemini-4-neon",
    inputTokens: 200_000,
    outputTokens: 50_000
  })
  expect(neonTurnCost).toBe(1_350_000)

  const deduct1 = await Effect.runPromise(
    ledger.deduct({
      accountId,
      amountMicros: neonTurnCost,
      reason: "sandbox_turn:test",
      model: "google/gemini-4-neon",
      turnId: "turn_direct_1",
      inputTokens: 200_000,
      outputTokens: 50_000,
      nowMs: now + 500
    })
  )
  expect(deduct1.ok).toBe(true)
  expect(deduct1.deductedMicros).toBe(1_350_000)
  expect(deduct1.balanceUsdMicros).toBe(148_650_000)

  const deductDup = await Effect.runPromise(
    ledger.deduct({
      accountId,
      amountMicros: neonTurnCost,
      reason: "sandbox_turn:test",
      model: "google/gemini-4-neon",
      turnId: "turn_direct_1",
      nowMs: now + 600
    })
  )
  expect(deductDup.ok).toBe(true)
  expect(deductDup.alreadyDeducted).toBe(true)
  expect(deductDup.deductedMicros).toBe(0)
  expect(deductDup.balanceUsdMicros).toBe(148_650_000)

  const ledgerPage = await Effect.runPromise(ledger.listLedgerEntries(accountId, { limit: 10 }))
  const grantEntry = ledgerPage.entries.find((e) => e.grantId === "manual_grant:offgrid:150usd")
  expect(grantEntry?.kind).toBe("grant")
  expect(grantEntry?.amountMicros).toBe(150_000_000)
  expect(grantEntry?.reason).toBe("manual_grant_sn_offgrid")

  const afterExpiry = await Effect.runPromise(ledger.getAccountSummary(accountId, expiresAtMs))
  expect(afterExpiry.balanceUsdMicros).toBe(0)

  // 4. Live recomputation when an earlier grant expired while a newer grant remains active
  const multiAcct = "acct_multigrant_live"
  await Effect.runPromise(
    rawRepo.seedInitialGrants([
      {
        grantId: `expired_grant:${multiAcct}`,
        grantType: "starter_github_100",
        accountId: multiAcct,
        githubUserId: "777",
        githubLogin: "multigrant",
        initialMicros: 100_000_000,
        remainingMicros: 2_000_000,
        grantedAtMs: now - 3 * 86_400_000,
        expiresAtMs: now - 60_000,
        updatedMs: now - 120_000
      },
      {
        grantId: `active_grant:${multiAcct}`,
        grantType: "manual_grant",
        accountId: multiAcct,
        githubUserId: "",
        githubLogin: "",
        initialMicros: 100_000_000,
        remainingMicros: 100_000_000,
        grantedAtMs: now - 3_600_000,
        expiresAtMs,
        updatedMs: now - 3_600_000
      }
    ])
  )
  const multiSummary = await Effect.runPromise(ledger.getAccountSummary(multiAcct, now))
  expect(multiSummary.balanceUsdMicros).toBe(100_000_000)
  expect(multiSummary.nearestExpiryMs).toBe(expiresAtMs)
}

describe("$10 GitHub starter credits, GA list-rate billing & Effuse Db parity (SQLite + PostgreSQL 17)", () => {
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

  it("formats USD credits strictly in USD and prices google/gemini-4-neon at published GA list rates ($3.00/$0.15/$15.00)", () => {
    expect(formatUsdCredits(0)).toBe("$0.00")
    expect(formatUsdCredits(100_000_000)).toBe("$100.00")
    expect(formatUsdCredits(50_000_000)).toBe("$50.00")
    expect(formatUsdCredits(49_820_000)).toBe("$49.82")
    expect(formatUsdCredits(500)).toBe("<$0.01")
    expect(STARTER_CREDIT_MICROS).toBe(10_000_000)
    expect(STARTER_MAX_CLAIMS).toBe(50)

    const now = 1_800_000_000_000
    expect(formatCreditExpiryRemaining(now + 3 * 86_400_000, now)).toBe("3d left")
    expect(formatCreditExpiryRemaining(now + 12 * 3_600_000, now)).toBe("12h left")
    expect(formatCreditExpiryRemaining(now - 1, now)).toBe("Expired")

    const tooNew = evaluateGitHubAccountAge(now - 29 * 86_400_000, now)
    expect(tooNew.eligible).toBe(false)
    expect(tooNew.ageDays).toBe(29)

    const exact30 = evaluateGitHubAccountAge(now - STARTER_GITHUB_MIN_AGE_MS, now)
    expect(exact30.eligible).toBe(true)
    expect(exact30.ageDays).toBe(30)

    // Published Google AI Studio GA On-Demand list rates ($3.00/M input, $15.00/M output):
    // 100k * $3.00/M = 300_000 + 10k * $15.00/M = 150_000 => 450_000 micros ($0.45)
    const cost = computeInferenceCostMicros({
      model: "google/gemini-4-neon",
      inputTokens: 100_000,
      outputTokens: 10_000
    })
    expect(cost).toBe(450_000)

    expect(isManagedProviderAccountId(undefined)).toBe(true)
    expect(isManagedProviderAccountId("")).toBe(true)
    expect(isManagedProviderAccountId(MANAGED_PROVIDER_ACCOUNT_ID)).toBe(true)
    expect(isManagedProviderAccountId("managed_credits")).toBe(true)
    expect(isManagedProviderAccountId("pa_claude_personal")).toBe(false)

    // estInput = max(128, 100 + 20_000) = 20_100 => 20_100 * 3.00 + 10_000 * 15.00 = 60_300 + 150_000 = 210_300 micros
    const outOnlyCost = computeCloudTurnCostMicros({
      model: "google/gemini-4-neon",
      usageEvents: [{ input: 0, output: 10_000 }],
      userPromptChars: 400
    })
    expect(outOnlyCost).toBe(210_300)
  })

  it("claims $10 starter credits, deducts FIFO, and expires existing grants cleanly in makeMemory", async () => {
    const now = 1_800_000_000_000
    const ledger = CreditLedgerService.makeMemory({
      enforceBalance: true,
      initialGrants: [
        {
          grantId: "github_starter_10_gh_42001",
          grantType: STARTER_GRANT_TYPE,
          accountId: "wos_user_existing",
          githubUserId: "42001",
          githubLogin: "veterandev",
          initialMicros: STARTER_CREDIT_MICROS,
          remainingMicros: STARTER_CREDIT_MICROS,
          grantedAtMs: now,
          expiresAtMs: now + STARTER_CREDIT_EXPIRY_MS,
          updatedMs: now
        }
      ]
    })

    const claimRes = await Effect.runPromise(
      ledger.claimGitHubStarter({
        accountId: "wos_user_new",
        githubUserId: "99001",
        githubLogin: "veterannew",
        githubCreatedAtMs: now - 400 * 86_400_000,
        nowMs: now
      })
    )
    expect(claimRes.ok).toBe(true)
    expect(claimRes.alreadyClaimedBySelf).toBe(false)
    expect(claimRes.status.balanceUsdMicros).toBe(STARTER_CREDIT_MICROS)
    expect(claimRes.status.starterClaimed).toBe(true)

    const deductRes = await Effect.runPromise(
      ledger.deduct({
        accountId: "wos_user_existing",
        amountMicros: 1_250_000,
        reason: "inference:google/gemini-4-neon",
        nowMs: now + 60_000
      })
    )
    expect(deductRes.ok).toBe(true)
    expect(deductRes.deductedMicros).toBe(1_250_000)
    expect(deductRes.balanceUsdMicros).toBe(STARTER_CREDIT_MICROS - 1_250_000)

    const afterExpiry = await Effect.runPromise(
      ledger.getAccountSummary("wos_user_existing", now + STARTER_CREDIT_EXPIRY_MS)
    )
    expect(afterExpiry.balanceUsdMicros).toBe(0)
    expect(afterExpiry.starterClaimed).toBe(true)
    expect(afterExpiry.starterGrant?.expired).toBe(true)
  })

  it("wires GET /api/credits/status, POST /api/credits/claim, 402 inference gate, and GA list-rate usage deduction E2E", async () => {
    const now = Date.now()
    const profilesByToken: Record<
      string,
      {
        readonly id: number
        readonly login: string
        readonly name: string
        readonly email: string
        readonly created_at: string
      }
    > = {
      gh_token_old: {
        id: 777001,
        login: "olddev",
        name: "Old Dev",
        email: "old@openagents.test",
        created_at: new Date(now - 90 * 86_400_000).toISOString()
      },
      gh_token_new: {
        id: 777002,
        login: "newdev",
        name: "New Dev",
        email: "new@openagents.test",
        created_at: new Date(now - 5 * 86_400_000).toISOString()
      }
    }

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url === "https://api.github.com/user") {
        const hdrs = (init?.headers ?? {}) as Record<string, string>
        const authHdr = hdrs["authorization"] ?? hdrs["Authorization"] ?? ""
        const tok = authHdr.replace(/^Bearer\s+/i, "").trim()
        const prof = profilesByToken[tok]
        if (!prof) return new Response("unauthorized", { status: 401 })
        return new Response(JSON.stringify(prof), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (url.includes("/chat/completions")) {
        return new Response(
          JSON.stringify({
            id: "chatcmpl-test",
            choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 200_000, completion_tokens: 50_000 }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }

    const authSvc = Auth.make({
      mode: "required",
      sessionSecret: TEST_SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    const ghStore = GitHubConnectionStore.makeMemory({
      clientId: "gh_client_id",
      clientSecret: "gh_client_secret",
      encryptionKey: TEST_SECRET,
      fetchImpl: mockFetch
    })
    const creditLedger = CreditLedgerService.makeMemory({
      enforceBalance: true,
      initialGrants: [
        {
          grantId: "manual:wos_u1",
          grantType: "manual_grant",
          accountId: "wos_u1",
          githubUserId: "",
          githubLogin: "",
          initialMicros: STARTER_CREDIT_MICROS,
          remainingMicros: STARTER_CREDIT_MICROS,
          grantedAtMs: now - 10_000,
          expiresAtMs: now + 30 * 86_400_000,
          updatedMs: now - 10_000
        }
      ]
    })
    const baseLayer = Layer.mergeAll(
      Layer.succeed(Auth, authSvc),
      SessionEventStore.layerMemory,
      Layer.succeed(GitHubConnectionStore, ghStore),
      Layer.succeed(CreditLedgerService, creditLedger),
      WorkOSService.layerDisabled,
      Layer.succeed(
        WorkerBackend,
        WorkerBackend.makeRemote({
          baseUrl: "https://sandbox.test",
          token: "tok",
          fetchImpl: mockFetch
        })
      ),
      WorkspaceService.layerFromEnv
    )
    const fullLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
    const routes = Layer.mergeAll(
      ApiRoutes,
      makeInferenceRoutes({
        env: {
          OA_INFERENCE_URL: "https://vertex.test/v1/chat/completions",
          OA_INFERENCE_TOKEN: "vertex-test-token"
        },
        fetchImpl: mockFetch
      }),
      HttpServer.layerServices
    ).pipe(Layer.provide(fullLayer))

    const { dispose, handler } = HttpRouter.toWebHandler(routes, { disableLogger: true })
    try {
      const tokenUser1 = signNativeAccessToken(
        {
          accountId: "wos_u1",
          kind: "person",
          label: "User 1",
          workosUserId: "u1",
          email: "u1@openagents.test"
        },
        TEST_SECRET
      )
      const tokenUser2 = signNativeAccessToken(
        {
          accountId: "wos_u2",
          kind: "person",
          label: "User 2",
          workosUserId: "u2",
          email: "u2@openagents.test"
        },
        TEST_SECRET
      )
      const tokenYoung = signNativeAccessToken(
        {
          accountId: "wos_young",
          kind: "person",
          label: "Young User",
          workosUserId: "young",
          email: "young@openagents.test"
        },
        TEST_SECRET
      )

      const blockedInf = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenUser2}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: "google/gemini-4-neon",
            messages: [{ role: "user", content: "hello" }]
          })
        })
      )
      expect(blockedInf.status).toBe(402)

      const blockedTurn = await handler(
        new Request("https://openagents.test/api/sessions/sess-credits-1/turn", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenUser2}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            task: "say hi",
            model: "google/gemini-4-neon",
            providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID
          })
        })
      )
      expect(blockedTurn.status).toBe(402)

      await Effect.runPromise(
        ghStore.save("wos_young", {
          token: "gh_token_new",
          login: "newdev",
          name: "New Dev",
          email: "new@openagents.test",
          scopes: ["read:user"]
        })
      )
      const youngClaim = await handler(
        new Request("https://openagents.test/api/credits/claim", {
          method: "POST",
          headers: { authorization: `Bearer ${tokenYoung}` }
        })
      )
      expect(youngClaim.status).toBe(403)
      expect(((await youngClaim.json()) as Record<string, unknown>)["code"]).toBe(
        "github_account_too_new"
      )

      await Effect.runPromise(
        ghStore.save("wos_u2", {
          token: "gh_token_old",
          login: "olddev",
          name: "Old Dev",
          email: "old@openagents.test",
          scopes: ["read:user"]
        })
      )
      const okClaim = await handler(
        new Request("https://openagents.test/api/credits/claim", {
          method: "POST",
          headers: { authorization: `Bearer ${tokenUser2}` }
        })
      )
      expect(okClaim.status).toBe(200)
      const okBody = (await okClaim.json()) as {
        ok: boolean
        claimed: boolean
        status: { balanceUsdMicros: number; starterClaimed: boolean }
      }
      expect(okBody.ok).toBe(true)
      expect(okBody.status.balanceUsdMicros).toBe(STARTER_CREDIT_MICROS)

      // 200k input * $3.00/M = $0.60 + 50k output * $15.00/M = $0.75 => $1.35 (1_350_000 micros) deducted -> $8.65 left
      const okInf = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenUser1}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: "google/gemini-4-neon",
            messages: [{ role: "user", content: "hello" }]
          })
        })
      )
      expect(okInf.status).toBe(200)

      const afterStatusRes = await handler(
        new Request("https://openagents.test/api/credits/status", {
          method: "GET",
          headers: { authorization: `Bearer ${tokenUser1}` }
        })
      )
      const afterStatus = (await afterStatusRes.json()) as {
        balanceUsdMicros: number
        balanceFormatted: string
      }
      expect(afterStatus.balanceUsdMicros).toBe(8_650_000)
      expect(afterStatus.balanceFormatted).toBe("$8.65")

      const prevBridgeToken = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      process.env["OA_SANDBOX_BRIDGE_TOKEN"] = "sandbox-credits-test-token"
      try {
        const sandboxEventsPayload = {
          accountId: "wos_u1",
          conversation: "sess-sandbox-1",
          turn: "turn-sandbox-1",
          operation: "op-sandbox-complete-1",
          model: "google/gemini-4-neon",
          providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
          events: [
            {
              kind: "usage",
              usage: { input: 100_000, output: 10_000, cacheRead: 0, cacheWrite: 0, reasoning: 0 }
            },
            { kind: "completed", text: "Done implementing the feature.", stopReason: "finished" }
          ]
        }
        const ingestRes = await handler(
          new Request("https://openagents.test/api/internal/sandbox/events", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-oa-sandbox-token": "sandbox-credits-test-token"
            },
            body: JSON.stringify(sandboxEventsPayload)
          })
        )
        expect(ingestRes.status).toBe(200)

        // 100k * $3.00/M + 10k * $15.00/M = 450_000 micros deducted -> 8_650_000 - 450_000 = 8_200_000
        const afterSandboxRes = await handler(
          new Request("https://openagents.test/api/credits/status", {
            method: "GET",
            headers: { authorization: `Bearer ${tokenUser1}` }
          })
        )
        const afterSandbox = (await afterSandboxRes.json()) as { balanceUsdMicros: number }
        expect(afterSandbox.balanceUsdMicros).toBe(8_200_000)

        // Replaying exact same operation must NOT double-deduct
        const replayRes = await handler(
          new Request("https://openagents.test/api/internal/sandbox/events", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-oa-sandbox-token": "sandbox-credits-test-token"
            },
            body: JSON.stringify(sandboxEventsPayload)
          })
        )
        expect(replayRes.status).toBe(200)
        const afterReplayRes = await handler(
          new Request("https://openagents.test/api/credits/status", {
            method: "GET",
            headers: { authorization: `Bearer ${tokenUser1}` }
          })
        )
        const afterReplay = (await afterReplayRes.json()) as { balanceUsdMicros: number }
        expect(afterReplay.balanceUsdMicros).toBe(8_200_000)

        // BYO provider sandbox turn must deduct $0
        const byoRes = await handler(
          new Request("https://openagents.test/api/internal/sandbox/events", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-oa-sandbox-token": "sandbox-credits-test-token"
            },
            body: JSON.stringify({
              ...sandboxEventsPayload,
              turn: "turn-sandbox-byo-1",
              operation: "op-sandbox-byo-1",
              providerAccountId: "pa_claude_byo"
            })
          })
        )
        expect(byoRes.status).toBe(200)
        const afterByoRes = await handler(
          new Request("https://openagents.test/api/credits/status", {
            method: "GET",
            headers: { authorization: `Bearer ${tokenUser1}` }
          })
        )
        const afterByo = (await afterByoRes.json()) as { balanceUsdMicros: number }
        expect(afterByo.balanceUsdMicros).toBe(8_200_000)
      } finally {
        if (prevBridgeToken === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
        else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeToken
      }
    } finally {
      await dispose()
    }
  })

  it(
    "enforces 50-tester cap, custom grants, turnId idempotency, and live multi-grant expiry on SQLite :memory:",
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
        await runEffuseCreditLedgerInvariants(svc.api)
      } finally {
        await Effect.runPromise(svc.closeAll)
      }
    },
    30_000
  )

  it(
    "enforces identical starter cap, custom grants, turnId idempotency, and live expiry on PostgreSQL 17",
    async () => {
      expect(pgCluster, "PostgreSQL 17 must be present").not.toBeNull()
      const pgUrl = await pgCluster!.createIsolatedDatabase("d1_starter_credits")
      const svc = await Effect.runPromise(
        makeDbService({ dialect: "postgres", writeUrl: pgUrl })
      )
      try {
        await Effect.runPromise(
          Migrations.run(WEB_MIGRATIONS, { env: "development" }).pipe(
            Effect.provideService(Db, svc.api)
          )
        )
        await runEffuseCreditLedgerInvariants(svc.api)
      } finally {
        await Effect.runPromise(svc.closeAll)
      }
    },
    60_000
  )

  it("allows signed-in users through /claim and supports WorkOS Pipes PKCE native GitHub connection", async () => {
    const now = Date.now()
    let pipesConnected = false
    const authCalls: Array<{ readonly userId: string; readonly returnTo: string }> = []
    const finishCalls: Array<{ readonly connectCode: string; readonly codeVerifier: string }> = []

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url === "https://api.github.com/user") {
        return new Response(
          JSON.stringify({
            id: 888901,
            login: "ios_beta_tester",
            name: "iOS Beta Tester",
            email: "ios@openagents.test",
            created_at: new Date(now - 365 * 86_400_000).toISOString()
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }

    const authSvc = Auth.make({
      mode: "required",
      sessionSecret: TEST_SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    const ghStore = GitHubConnectionStore.makeMemory({
      clientId: "Ov23lirHI1DWTzZ1zT1u",
      clientSecret: "gh_client_secret",
      encryptionKey: TEST_SECRET,
      fetchImpl: mockFetch
    })
    const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
    const workosStub: WorkOSServiceApi = {
      enabled: true,
      clientId: "client_test_prod",
      actionSecretConfigured: false,
      webhookSecretConfigured: false,
      getAuthKitUrl: () => Effect.succeed("https://auth.workos.test/authorize"),
      authenticateWithCode: () => Effect.die("unused"),
      startMagicAuth: () => Effect.die("unused"),
      verifyMagicAuth: () => Effect.die("unused"),
      handleAction: () => Effect.die("unused"),
      verifyWebhook: () => Effect.die("unused"),
      getGitHubAuthorizeUrl: (opts) => {
        authCalls.push({ userId: opts.userId, returnTo: opts.returnTo })
        return Effect.succeed(
          "https://api.workos.com/data-integrations/github/authorize-redirect?token=wos_pipes_tok"
        )
      },
      finishGitHubConnection: (opts) => {
        finishCalls.push(opts)
        pipesConnected = true
        return Effect.void
      },
      getGitHubStatus: () =>
        Effect.succeed({
          connected: pipesConnected,
          needsReauth: false,
          scopes: pipesConnected ? ["read:user", "user:email"] : [],
          missingScopes: [],
          login: pipesConnected ? "ios_beta_tester" : null,
          accountIdentifier: pipesConnected ? "ios_beta_tester" : null
        }),
      getGitHubCredentials: () =>
        Effect.succeed(
          pipesConnected
            ? {
                token: Redacted.make("gho_pipes_live_token"),
                login: "ios_beta_tester",
                name: "iOS Beta Tester",
                email: "ios@openagents.test",
                scopes: ["read:user", "user:email"],
                missingScopes: []
              }
            : null
        ),
      disconnectGitHub: () => {
        pipesConnected = false
        return Effect.void
      },
      saveGitHubConnection: () => Effect.void
    }

    const claimDummyRoute = HttpRouter.add(
      "GET",
      "/claim",
      Effect.succeed(HttpServerResponse.text("claim-page", { status: 200 }))
    )
    const baseLayer = Layer.mergeAll(
      Layer.succeed(Auth, authSvc),
      SessionEventStore.layerMemory,
      Layer.succeed(GitHubConnectionStore, ghStore),
      Layer.succeed(CreditLedgerService, creditLedger),
      Layer.succeed(WorkOSService, workosStub),
      Layer.succeed(
        WorkerBackend,
        WorkerBackend.makeRemote({
          baseUrl: "https://sandbox.test",
          token: "tok",
          fetchImpl: mockFetch
        })
      ),
      WorkspaceService.layerFromEnv
    )
    const fullLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
    const routes = Layer.mergeAll(
      ChatAuthGuard,
      claimDummyRoute,
      ApiRoutes,
      HttpServer.layerServices
    ).pipe(Layer.provide(fullLayer))
    const { dispose, handler } = HttpRouter.toWebHandler(routes, { disableLogger: true })

    try {
      const cookie = `oa_session=${signSessionToken(
        { accountId: "wos_new", kind: "person", label: "New User", email: "new@openagents.test" },
        TEST_SECRET
      )}`
      const claimRes = await handler(
        new Request("https://openagents.com/claim", { headers: { cookie } })
      )
      expect(claimRes.status).toBe(200)

      const nativeBearer = signNativeAccessToken(
        {
          accountId: "wos_ios_user",
          kind: "person",
          label: "iOS User",
          workosUserId: "user_01IOS_TESTER",
          email: "ios@openagents.test"
        },
        TEST_SECRET
      )
      const connectRes = await handler(
        new Request("https://openagents.com/api/auth/github/connect", {
          method: "POST",
          headers: {
            host: "openagents.com",
            "x-forwarded-proto": "https",
            authorization: `Bearer ${nativeBearer}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            returnTo: "/claim?auto_claim=1",
            nativeRedirectUri: "openagents://github/callback"
          })
        })
      )
      expect(connectRes.status).toBe(200)
      const connectJson = (await connectRes.json()) as { ok: boolean; authorizeUrl: string }
      expect(connectJson.authorizeUrl).toMatch(
        /^https:\/\/openagents\.com\/api\/auth\/github\/native-start\?token=/
      )

      const startRes = await handler(
        new Request(connectJson.authorizeUrl, {
          headers: { host: "openagents.com", "x-forwarded-proto": "https" }
        })
      )
      expect(startRes.status).toBe(302)
      const pkceMatch = (startRes.headers.get("set-cookie") ?? "").match(/oa_gh_pkce=([^;]+)/)
      expect(pkceMatch).not.toBeNull()

      const callbackRes = await handler(
        new Request(
          "https://openagents.com/api/auth/workos/callback?connect_code=cc_ios_123&state=wos_st_456",
          {
            headers: {
              host: "openagents.com",
              "x-forwarded-proto": "https",
              cookie: `oa_gh_pkce=${pkceMatch![1]}`
            }
          }
        )
      )
      expect(callbackRes.status).toBe(200)
      expect(finishCalls).toHaveLength(1)
    } finally {
      await dispose()
    }
  })
})
