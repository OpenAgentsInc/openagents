import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import * as fs from "node:fs"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import {
  Db,
  type DbApi,
  DbError,
  makeDbService,
  Migrations,
  quoteIdentifierForDialect
} from "@openagentsinc/server-core/server"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { WEB_MIGRATIONS } from "../server/db/migrations/index.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import {
  AUTH_API_RATE_LIMIT_POLICY,
  AuthRateLimitStore,
  extractRateLimitClientKey,
  type AuthRateLimitStoreApi
} from "../server/RateLimitService.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import {
  WorkOSError,
  WorkOSService,
  type WorkOSServiceApi,
  type WorkOSUserProfile
} from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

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
      // ignore unreadable /nix/store entries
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
    const candidateBase = fs.mkdtempSync(path.join(os.tmpdir(), "oa-d1-rl-pg-"))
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

const makeTestWorkOS = (overrides?: Partial<WorkOSServiceApi>): WorkOSServiceApi => ({
  ...WorkOSService.makeDisabled(),
  enabled: true,
  clientId: "client_test_otp",
  startMagicAuth: ({ email }) => Effect.succeed({ id: "magic_1", email }),
  verifyMagicAuth: ({ email, code }) =>
    code === "654321"
      ? Effect.succeed({
          id: "user_otp_ok",
          email,
          firstName: "Alice",
          lastName: "Tester",
          profilePictureUrl: null,
          organizationId: null
        })
      : Effect.fail(new WorkOSError("Invalid verification code.", 400, "invalid_code")),
  ...overrides
})

const makeMagicHandler = (opts: {
  readonly workos: WorkOSServiceApi
  readonly authRateLimitStore: AuthRateLimitStoreApi
}) => {
  const layer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
    Layer.provide(
      SessionHub.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(
              Auth,
              Auth.make({
                mode: "required",
                sessionSecret: "otp-rate-limit-test-secret-32-bytes!!",
                apiTokens: new Map(),
                defaultDevAccount: "acct_dev"
              })
            ),
            SessionEventStore.layerMemory,
            EnvironmentStore.layerMemory,
            Layer.succeed(WorkOSService, opts.workos),
            Layer.succeed(AuthRateLimitStore, opts.authRateLimitStore),
            WorkerBackend.layerUnattached(),
            WorkspaceService.layerFromEnv
          )
        )
      )
    ),
    Layer.provide(HttpServer.layerServices)
  )
  return HttpRouter.toWebHandler(layer, { disableLogger: true })
}

async function runDistributedRateLimitScenario(
  createSharedDb: () => Promise<{ readonly db: DbApi; readonly close: () => Promise<void> }>
) {
  const { db, close } = await createSharedDb()
  let nowMs = Date.UTC(2026, 11, 1, 10, 0, 0)
  let workosStartCalls = 0
  let workosVerifyCalls = 0

  const workos = makeTestWorkOS({
    startMagicAuth: ({ email }) => {
      workosStartCalls += 1
      return Effect.succeed({ id: `magic_${workosStartCalls}`, email })
    },
    verifyMagicAuth: ({ email, code }) => {
      workosVerifyCalls += 1
      if (code === "654321") {
        return Effect.succeed({
          id: "user_ok",
          email,
          firstName: "Alice",
          lastName: null,
          profilePictureUrl: null,
          organizationId: null
        })
      }
      return Effect.fail(new WorkOSError("Invalid verification code.", 400, "invalid_code"))
    }
  })

  // Two separate cold-start server instances sharing ONLY Effuse Db (zero shared RAM)
  const storeA = AuthRateLimitStore.makeEffuseDb({ db, now: () => nowMs })
  const storeB = AuthRateLimitStore.makeEffuseDb({ db, now: () => nowMs })
  const instanceA = makeMagicHandler({ workos, authRateLimitStore: storeA })
  const instanceB = makeMagicHandler({ workos, authRateLimitStore: storeB })

  try {
    // 1. magic/start caps at 5 sends per 600s across separate instances BEFORE calling WorkOS
    for (let i = 0; i < 5; i++) {
      const target = i % 2 === 0 ? instanceA.handler : instanceB.handler
      const res = await target(
        new Request("https://openagents.com/api/auth/workos/magic/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "StartCap@OpenAgents.com" })
        })
      )
      expect(res.status).toBe(200)
    }
    expect(workosStartCalls).toBe(5)

    const blockedStart = await instanceB.handler(
      new Request("https://openagents.com/api/auth/workos/magic/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "startcap@openagents.com" })
      })
    )
    expect(blockedStart.status).toBe(429)
    expect(blockedStart.headers.get("content-type")).toContain("application/problem+json")
    expect(Number(blockedStart.headers.get("retry-after"))).toBeGreaterThan(0)
    expect(blockedStart.headers.get("ratelimit-policy")).toBe(
      '"auth-magic-start-email";q=5;w=600'
    )
    expect(workosStartCalls).toBe(5)

    // 2. Durable 15 failed verifies / 3600s across 3 separate 10m windows & cold starts
    const targetEmail = "lockout@openagents.com"
    for (let wave = 0; wave < 3; wave++) {
      const resend = await instanceA.handler(
        new Request("https://openagents.com/api/auth/workos/magic/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: targetEmail })
        })
      )
      expect(resend.status).toBe(200)

      for (let attempt = 0; attempt < 5; attempt++) {
        const target = (wave + attempt) % 2 === 0 ? instanceA.handler : instanceB.handler
        const bad = await target(
          new Request("https://openagents.com/api/auth/workos/magic/verify", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email: targetEmail, code: "000000" })
          })
        )
        expect(bad.status).toBe(400)
      }

      const beforeCalls = workosVerifyCalls
      const shortLocked = await instanceB.handler(
        new Request("https://openagents.com/api/auth/workos/magic/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: targetEmail, code: "654321" })
        })
      )
      expect(shortLocked.status).toBe(429)
      expect(shortLocked.headers.get("content-type")).toContain("application/problem+json")
      expect(Number(shortLocked.headers.get("retry-after"))).toBeGreaterThan(0)
      expect(workosVerifyCalls).toBe(beforeCalls)

      nowMs += 601_000
    }

    // 15 failures recorded within ~30 minutes -> 1-hour lockout holds even after magic/start resend
    const resendAfter15 = await instanceA.handler(
      new Request("https://openagents.com/api/auth/workos/magic/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: targetEmail })
      })
    )
    expect(resendAfter15.status).toBe(200)

    const callsBeforeHourlyBlock = workosVerifyCalls
    const hourlyLocked = await instanceB.handler(
      new Request("https://openagents.com/api/auth/workos/magic/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: targetEmail, code: "654321" })
      })
    )
    expect(hourlyLocked.status).toBe(429)
    expect(hourlyLocked.headers.get("ratelimit-policy")).toBe(
      '"auth-magic-verify-email-1h";q=15;w=3600'
    )
    expect(Number(hourlyLocked.headers.get("retry-after"))).toBeGreaterThan(600)
    expect(workosVerifyCalls).toBe(callsBeforeHourlyBlock)

    // 3. Successful verify clears failure budget
    const okEmail = "gooduser@openagents.com"
    for (let i = 0; i < 2; i++) {
      const bad = await instanceA.handler(
        new Request("https://openagents.com/api/auth/workos/magic/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: okEmail, code: "111111" })
        })
      )
      expect(bad.status).toBe(400)
    }
    const okRes = await instanceB.handler(
      new Request("https://openagents.com/api/auth/workos/magic/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: okEmail, code: "654321" })
      })
    )
    expect(okRes.status).toBe(200)

    // 4. IPv6 /64 prefix normalization prevents host-rotation rate-limit evasion across instances
    const ipv6Rotations = [
      "2001:db8:abcd:0012::1",
      "2001:db8:abcd:12:9999:8888:7777:6666",
      "[2001:DB8:ABCD:12:dead:beef:cafe:1234]:51820"
    ]
    for (const candidate of ipv6Rotations) {
      expect(extractRateLimitClientKey({ "x-forwarded-for": candidate })).toBe(
        "2001:0db8:abcd:0012::/64"
      )
    }
    for (let i = 0; i < AUTH_API_RATE_LIMIT_POLICY.limit; i++) {
      const hostVariant = `2001:db8:abcd:12::${(i + 1).toString(16)}`
      const targetStore = i % 2 === 0 ? storeA : storeB
      const dec = await Effect.runPromise(
        targetStore.checkAndConsumeIpBucket!(hostVariant, "auth", AUTH_API_RATE_LIMIT_POLICY)
      )
      expect(dec.allowed).toBe(true)
    }
    const rotatedHostBlocked = await Effect.runPromise(
      storeB.checkAndConsumeIpBucket!(
        "2001:db8:abcd:12:ffff:eeee:dddd:cccc",
        "auth",
        AUTH_API_RATE_LIMIT_POLICY
      )
    )
    expect(rotatedHostBlocked.allowed).toBe(false)
    expect(rotatedHostBlocked.remaining).toBe(0)
  } finally {
    await Promise.all([instanceA.dispose(), instanceB.dispose()])
    await close()
  }
}

describe("Domain D1 Effuse AuthRateLimitStore (SQLite :memory: + PostgreSQL 17 + IPv6 /64)", () => {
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

  it(
    "enforces 5/10m magic/start cap, 15/hr failed-verify lockout, and IPv6 /64 prefix buckets on SQLite :memory:",
    async () => {
      await runDistributedRateLimitScenario(async () => {
        const svc = await Effect.runPromise(
          makeDbService({ dialect: "sqlite", writeUrl: "sqlite://:memory:" })
        )
        await Effect.runPromise(
          Migrations.run(WEB_MIGRATIONS, { env: "development" }).pipe(
            Effect.provideService(Db, svc.api)
          )
        )
        return {
          db: svc.api,
          close: () => Effect.runPromise(svc.closeAll)
        }
      })
    },
    30_000
  )

  it(
    "enforces identical OTP lockouts and IPv6 /64 buckets on live PostgreSQL 17",
    async () => {
      expect(pgCluster, "PostgreSQL 17 binaries must be present in test environment").not.toBeNull()
      const pgUrl = await pgCluster!.createIsolatedDatabase("d1_auth_ratelimits")
      await runDistributedRateLimitScenario(async () => {
        const svc = await Effect.runPromise(
          makeDbService({ dialect: "postgres", writeUrl: pgUrl })
        )
        await Effect.runPromise(
          Migrations.run(WEB_MIGRATIONS, { env: "development" }).pipe(
            Effect.provideService(Db, svc.api)
          )
        )
        return {
          db: svc.api,
          close: () => Effect.runPromise(svc.closeAll)
        }
      })
    },
    60_000
  )

  it("bounds stalled workos.startMagicAuth and verifyMagicAuth with hard timeout -> 504 without penalizing OTP failure count", async () => {
    const prevTimeout = process.env["OA_WORKOS_MAGIC_TIMEOUT_MS"]
    process.env["OA_WORKOS_MAGIC_TIMEOUT_MS"] = "35"
    let startSignalAborted = false
    let verifySignalAborted = false
    let verifyShouldHang = true

    const stallingWorkOS = makeTestWorkOS({
      startMagicAuth: ({ signal }) =>
        Effect.tryPromise({
          try: () =>
            // arch-allow-promise: test abort signal listener bridge
            new Promise<{ readonly id: string; readonly email: string }>((_resolve, reject) => {
              signal?.addEventListener("abort", () => {
                startSignalAborted = true
                reject(new Error("aborted"))
              })
            }),
          catch: () => new WorkOSError("aborted", 502, "aborted")
        }),
      verifyMagicAuth: ({ email, code, signal }) => {
        if (!verifyShouldHang) {
          return Effect.succeed({
            id: "user_after_timeout",
            email,
            firstName: "Recovered",
            lastName: null,
            profilePictureUrl: null,
            organizationId: null
          })
        }
        return Effect.tryPromise({
          try: () =>
            // arch-allow-promise: test abort signal listener bridge
            new Promise<WorkOSUserProfile>((_resolve, reject) => {
              signal?.addEventListener("abort", () => {
                verifySignalAborted = true
                reject(new Error(`aborted:${code}`))
              })
            }),
          catch: () => new WorkOSError("aborted", 502, "aborted")
        })
      }
    })

    const { handler, dispose } = makeMagicHandler({
      workos: stallingWorkOS,
      authRateLimitStore: AuthRateLimitStore.makeMemory()
    })

    try {
      const startRes = await handler(
        new Request("https://openagents.com/api/auth/workos/magic/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "stall@openagents.com" })
        })
      )
      expect(startRes.status).toBe(504)
      expect(startSignalAborted).toBe(true)

      for (let i = 0; i < 6; i++) {
        const verifyTimeout = await handler(
          new Request("https://openagents.com/api/auth/workos/magic/verify", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email: "stall-verify@openagents.com", code: "654321" })
          })
        )
        expect(verifyTimeout.status).toBe(504)
      }
      expect(verifySignalAborted).toBe(true)

      verifyShouldHang = false
      const recovered = await handler(
        new Request("https://openagents.com/api/auth/workos/magic/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "stall-verify@openagents.com", code: "654321" })
        })
      )
      expect(recovered.status).toBe(200)
    } finally {
      if (prevTimeout === undefined) delete process.env["OA_WORKOS_MAGIC_TIMEOUT_MS"]
      else process.env["OA_WORKOS_MAGIC_TIMEOUT_MS"] = prevTimeout
      await dispose()
    }
  })

  it("falls back gracefully to transient SQLite memory rate limits when persistent Db errors", async () => {
    const brokenErr = new DbError({
      code: "connection_lost",
      dialect: "postgres",
      message: "Database temporarily unreachable"
    })
    const failingDb: DbApi = {
      dialect: "postgres",
      quoteIdent: (id) => quoteIdentifierForDialect("postgres", id),
      query: () => Effect.fail(brokenErr),
      exec: () => Effect.fail(brokenErr),
      transaction: () => Effect.fail(brokenErr),
      observeTransaction: () => Effect.void,
      withWriter: (eff) => eff,
      withCursor: () => Effect.fail(brokenErr),
      markStickyWriter: () => Effect.void,
      stats: () => ({
        writerQueries: 0,
        readerQueries: 0,
        idlePings: 0,
        lostConnectionRetries: 0,
        conflictRetries: 0,
        passwordProviderCalls: 0,
        sqliteBeginImmediateCount: 0
      }),
      inspectPool: () => ({
        activeWriters: 0,
        activeReaders: 0,
        idleWriters: 0,
        idleReaders: 0,
        maxConnections: 1,
        writerBackendPids: []
      }),
      failNextCommitWithUnknownOnceForTest: vi.fn(),
      severNextQueryOnceForTest: vi.fn()
    }

    const store = AuthRateLimitStore.makeEffuseDb({ db: failingDb, mode: "effuse_db" })
    expect(store.mode).toBe("effuse_db")
    const { handler, dispose } = makeMagicHandler({
      workos: makeTestWorkOS(),
      authRateLimitStore: store
    })
    try {
      for (let i = 0; i < 5; i++) {
        const res = await handler(
          new Request("https://openagents.com/api/auth/workos/magic/start", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email: "fallback@openagents.com" })
          })
        )
        expect(res.status).toBe(200)
      }
      const blocked = await handler(
        new Request("https://openagents.com/api/auth/workos/magic/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "fallback@openagents.com" })
        })
      )
      expect(blocked.status).toBe(429)
    } finally {
      await dispose()
    }
  })
})
