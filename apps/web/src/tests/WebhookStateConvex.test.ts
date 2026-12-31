import { Db, DbError } from "@openagentsinc/server-core/server"
import { describe, expect, it } from "@effect/vitest"
import type { ProjectPullRequest } from "@openagentsinc/shared/teams-projects.ts"
import { Effect, Layer, Result } from "effect"
import { vi } from "vitest"
import { prFixIterationsTable, webhookDeliveriesTable } from "../server/db/catalogDomainsPart3.ts"
import {
  createLazyMemoryEffuseDeps,
  type LegacyRpcClientLike,
  makeStructuralHttpRpcClient,
  makeWebMaintenanceProcedures,
  registerWebMaintenanceSchedule,
  selectDecodedRows,
  WEB_MAINTENANCE_CRON_SPECS
} from "../server/domains/d7-d8-agents-vaults-ops/index.ts"
import {
  DEFAULT_WEBHOOK_DELIVERY_TTL_MS,
  type GitHubWebhookDeps,
  GitHubWebhookStateError,
  GitHubWebhookStateStore,
  type GitHubWebhookStateStoreApi,
  MAX_WEBHOOK_DELIVERY_TTL_MS,
  MIN_WEBHOOK_DELIVERY_TTL_MS,
  parseGitHubWebhookPayload,
  processGitHubWebhookEvent
} from "../server/GitHubWebhookService.ts"

const makeTrackedPr = (overrides?: Partial<ProjectPullRequest>): ProjectPullRequest => ({
  id: "pr_effuse_1",
  projectId: "proj_effuse_1",
  conversationId: "conv_effuse_1",
  repoSlug: "OpenAgentsInc/DemoRepo",
  prNumber: 42,
  title: "Persist webhook state in Effuse Db",
  url: "https://github.com/OpenAgentsInc/DemoRepo/pull/42",
  branchName: "oa/issue-15134",
  status: "open",
  ciPassed: 0,
  ciInProgress: 0,
  ciFailed: 0,
  additions: 120,
  deletions: 12,
  autoMerge: false,
  autoFixCi: true,
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
  ...overrides
})

const makeFailingCheckRunPayload = (repoSlug: string, prNumber: number, name = "vitest") => ({
  action: "completed",
  repository: { full_name: repoSlug },
  check_run: {
    name,
    status: "completed",
    conclusion: "failure",
    html_url: `https://github.com/${repoSlug}/runs/1001`,
    head_sha: "sha_fail_1",
    check_suite: { head_branch: "oa/issue-15134" },
    pull_requests: [{ number: prNumber }],
    output: { summary: "Assertion failed in test suite" }
  }
})

const makeSynchronizePrPayload = (repoSlug: string, prNumber: number) => ({
  action: "synchronize",
  repository: { full_name: repoSlug },
  pull_request: {
    number: prNumber,
    title: "Persist webhook state in Effuse Db",
    html_url: `https://github.com/${repoSlug}/pull/${prNumber}`,
    state: "open",
    draft: false,
    merged: false,
    additions: 125,
    deletions: 12,
    head: { ref: "oa/issue-15134" }
  }
})

describe("Effuse webhook_deliveries, pr_fix_iterations, GitHubWebhookStateStore & Daily TTL Crons (#15134)", () => {
  it("registers daily TTL pruning crons for both webhook state and mcp credentials in WEB_MAINTENANCE_CRON_SPECS & Effuse Schedule", () => {
    const webhookSpec = WEB_MAINTENANCE_CRON_SPECS.find(
      (s) => s.procedure === "maintenance:cleanupExpiredWebhookState"
    )
    expect(webhookSpec).toEqual(
      expect.objectContaining({
        name: "cleanup expired webhook state",
        procedure: "maintenance:cleanupExpiredWebhookState",
        cron: "0 4 * * *"
      })
    )
    const mcpSpec = WEB_MAINTENANCE_CRON_SPECS.find(
      (s) => s.procedure === "maintenance:cleanupExpiredMcpCredentials"
    )
    expect(mcpSpec).toEqual(
      expect.objectContaining({
        name: "cleanup expired mcp credentials",
        procedure: "maintenance:cleanupExpiredMcpCredentials",
        cron: "15 4 * * *"
      })
    )

    const { db, blobRegistry } = createLazyMemoryEffuseDeps()
    const schedule = registerWebMaintenanceSchedule({
      db,
      blobRegistry
    })
    const jobNames = schedule.tasks().map((j) => j.name)
    expect(jobNames).toContain("cleanup expired webhook state")
    expect(jobNames).toContain("cleanup expired mcp credentials")
  })

  it.effect(
    "deduplicates trimmed IDs, enforces single winner under concurrency, ignores blank IDs, and allows re-claim after expiry",
    () =>
      Effect.gen(function* () {
        vi.useFakeTimers({ toFake: ["Date"] })
        try {
          const startMs = Date.UTC(2026, 10, 10, 0, 0, 0)
          vi.setSystemTime(startMs)

          const { db } = createLazyMemoryEffuseDeps()
          const store = GitHubWebhookStateStore.makeEffuseDb({ db })
          expect(store.mode).toBe("effuse")

          const blank = yield* store.claimDelivery("   ")
          expect(blank).toMatchObject({ claimed: false, duplicate: false, deliveryId: "" })
          expect(yield* store.hasDelivery("   ")).toBe(false)

          const first = yield* store.claimDelivery("dlv_abc_1", {
            eventName: "check_run",
            ttlMs: 60_000
          })
          expect(first.claimed).toBe(true)
          expect(first.duplicate).toBe(false)
          expect(first.deliveryId).toBe("dlv_abc_1")
          expect(yield* store.hasDelivery("dlv_abc_1")).toBe(true)

          const dup = yield* store.claimDelivery("  dlv_abc_1  ", { eventName: "check_run" })
          expect(dup.claimed).toBe(false)
          expect(dup.duplicate).toBe(true)

          const race = yield* Effect.all(
            [
              store.claimDelivery("dlv_race_1", { eventName: "check_run", ttlMs: 60_000 }),
              store.claimDelivery("dlv_race_1", { eventName: "check_run", ttlMs: 60_000 }),
              store.claimDelivery("dlv_race_1", { eventName: "check_run", ttlMs: 60_000 }),
              store.claimDelivery("dlv_race_1", { eventName: "check_run", ttlMs: 60_000 })
            ],
            { concurrency: "unbounded" }
          )
          expect(race.filter((r) => r.claimed).length).toBe(1)
          expect(race.filter((r) => r.duplicate).length).toBe(3)

          vi.advanceTimersByTime(61_000)
          expect(yield* store.hasDelivery("dlv_abc_1")).toBe(false)
          const reclaimed = yield* store.claimDelivery("dlv_abc_1", {
            eventName: "pull_request",
            ttlMs: 60_000
          })
          expect(reclaimed.claimed).toBe(true)
          expect(reclaimed.duplicate).toBe(false)
          expect(yield* store.hasDelivery("dlv_abc_1")).toBe(true)
        } finally {
          vi.useRealTimers()
        }
      })
  )

  it.effect(
    "enforces default 3-round breaker across mixed-case repoSlugs, custom limits (2 and 0), and clean resets",
    () =>
      Effect.gen(function* () {
        const { db } = createLazyMemoryEffuseDeps()
        const store = GitHubWebhookStateStore.makeEffuseDb({ db })

        expect(yield* store.getPrFixIteration("OpenAgentsInc/DemoRepo", 42)).toBe(0)

        const r1 = yield* store.tryIncrementPrFixIteration({
          repoSlug: "OpenAgentsInc/DemoRepo",
          prNumber: 42,
          projectId: "proj_1",
          reason: "github_ci_failed:vitest"
        })
        expect(r1).toEqual({ allowed: true, currentIterations: 0, nextIteration: 1, limit: 3 })

        const r2 = yield* store.tryIncrementPrFixIteration({
          repoSlug: "openagentsinc/demorepo",
          prNumber: 42
        })
        expect(r2).toEqual({ allowed: true, currentIterations: 1, nextIteration: 2, limit: 3 })

        const r3 = yield* store.tryIncrementPrFixIteration({
          repoSlug: "  OPENAGENTSINC/DEMOREPO  ",
          prNumber: 42
        })
        expect(r3).toEqual({ allowed: true, currentIterations: 2, nextIteration: 3, limit: 3 })

        const r4 = yield* store.tryIncrementPrFixIteration({
          repoSlug: "OpenAgentsInc/DemoRepo",
          prNumber: 42
        })
        expect(r4).toEqual({ allowed: false, currentIterations: 3, nextIteration: 3, limit: 3 })
        expect(yield* store.getPrFixIteration("openagentsinc/demorepo", 42)).toBe(3)

        yield* store.resetPrFixIteration("OPENAGENTSINC/DEMOREPO", 42)
        expect(yield* store.getPrFixIteration("OpenAgentsInc/DemoRepo", 42)).toBe(0)
        const afterReset = yield* store.tryIncrementPrFixIteration({
          repoSlug: "OpenAgentsInc/DemoRepo",
          prNumber: 42
        })
        expect(afterReset).toEqual({
          allowed: true,
          currentIterations: 0,
          nextIteration: 1,
          limit: 3
        })

        const c1 = yield* store.tryIncrementPrFixIteration({
          repoSlug: "org/custom2",
          prNumber: 7,
          maxIterations: 2
        })
        const c2 = yield* store.tryIncrementPrFixIteration({
          repoSlug: "org/custom2",
          prNumber: 7,
          maxIterations: 2
        })
        const c3 = yield* store.tryIncrementPrFixIteration({
          repoSlug: "org/custom2",
          prNumber: 7,
          maxIterations: 2
        })
        expect(c1.allowed).toBe(true)
        expect(c2.allowed).toBe(true)
        expect(c3).toEqual({ allowed: false, currentIterations: 2, nextIteration: 2, limit: 2 })

        const z1 = yield* store.tryIncrementPrFixIteration({
          repoSlug: "org/zero",
          prNumber: 9,
          maxIterations: 0
        })
        expect(z1).toEqual({ allowed: false, currentIterations: 0, nextIteration: 0, limit: 0 })
      })
  )

  it.effect(
    "preserves delivery dedupe, 3-round circuit breaker, and synchronize reset across brand-new cold-start service instances",
    () =>
      Effect.gen(function* () {
        const { db } = createLazyMemoryEffuseDeps()
        let trackedPr = makeTrackedPr()
        let dispatchedTurns = 0
        const triageUpdates: Array<{ readonly triageState: string }> = []

        const makeDeps = (stateStore: GitHubWebhookStateStoreApi): GitHubWebhookDeps => ({
          findTrackedPullRequests: () =>
            Effect.succeed([{ pr: trackedPr, ownerAccountId: "acct_alice" }]),
          updatePullRequest: (_acct, _proj, _prId, patch) =>
            Effect.sync(() => {
              trackedPr = {
                ...trackedPr,
                ...(patch.status !== undefined ? { status: patch.status } : {}),
                ...(patch.title !== undefined ? { title: patch.title } : {}),
                ...(patch.ciPassed !== undefined ? { ciPassed: patch.ciPassed } : {}),
                ...(patch.ciInProgress !== undefined
                  ? { ciInProgress: patch.ciInProgress }
                  : {}),
                ...(patch.ciFailed !== undefined ? { ciFailed: patch.ciFailed } : {}),
                ...(patch.additions !== undefined ? { additions: patch.additions } : {}),
                ...(patch.deletions !== undefined ? { deletions: patch.deletions } : {})
              }
              return trackedPr
            }),
          dispatchThreadTurn: () =>
            Effect.sync(() => {
              dispatchedTurns += 1
            }),
          tryAutoMergePr: () => Effect.succeed({ merged: false }),
          updateThreadState: ({ triageState }) =>
            Effect.sync(() => {
              triageUpdates.push({ triageState })
            }),
          stateStore
        })

        const failEvent = parseGitHubWebhookPayload(
          "check_run",
          makeFailingCheckRunPayload(trackedPr.repoSlug, trackedPr.prNumber)
        )
        const syncEvent = parseGitHubWebhookPayload(
          "pull_request",
          makeSynchronizePrPayload(trackedPr.repoSlug, trackedPr.prNumber)
        )

        const storeA = GitHubWebhookStateStore.makeEffuseDb({ db })
        for (const dlv of ["dlv_1", "dlv_2", "dlv_3"]) {
          const res = yield* processGitHubWebhookEvent(makeDeps(storeA), failEvent, {
            deliveryId: dlv
          })
          expect(res.duplicate).toBe(false)
          expect(res.actions.some((a) => a.kind === "turn_dispatched")).toBe(true)
        }
        expect(dispatchedTurns).toBe(3)

        const storeB = GitHubWebhookStateStore.makeEffuseDb({ db })
        const replay = yield* processGitHubWebhookEvent(makeDeps(storeB), failEvent, {
          deliveryId: "dlv_1"
        })
        expect(replay.duplicate).toBe(true)
        expect(replay.actions).toEqual([{ kind: "duplicate_delivery", deliveryId: "dlv_1" }])
        expect(dispatchedTurns).toBe(3)

        const tripped = yield* processGitHubWebhookEvent(makeDeps(storeB), failEvent, {
          deliveryId: "dlv_4"
        })
        expect(tripped.duplicate).toBe(false)
        expect(dispatchedTurns).toBe(3)
        const esc = tripped.actions.find((a) => a.kind === "circuit_breaker_escalated")
        expect(esc).toBeDefined()
        if (esc && esc.kind === "circuit_breaker_escalated") {
          expect(esc.attempts).toBe(3)
          expect(esc.limit).toBe(3)
          expect(esc.triageState).toBe("waiting_on_user")
        }
        expect(triageUpdates).toEqual([{ triageState: "waiting_on_user" }])

        const synced = yield* processGitHubWebhookEvent(makeDeps(storeB), syncEvent, {
          deliveryId: "dlv_5"
        })
        expect(synced.duplicate).toBe(false)

        const storeC = GitHubWebhookStateStore.makeEffuseDb({ db })
        const postReset = yield* processGitHubWebhookEvent(makeDeps(storeC), failEvent, {
          deliveryId: "dlv_6"
        })
        expect(postReset.duplicate).toBe(false)
        expect(postReset.actions.some((a) => a.kind === "turn_dispatched")).toBe(true)
        expect(dispatchedTurns).toBe(4)
      })
  )

  it.live(
    "fails closed with GitHubWebhookStateError(503) when database is unavailable and ignores non-critical reset failures",
    () =>
      Effect.gen(function* () {
        const failPayload = makeFailingCheckRunPayload("OpenAgentsInc/HttpColdStart", 77)
        const syncPayload = makeSynchronizePrPayload("OpenAgentsInc/HttpColdStart", 77)
        const { db: baseDb } = createLazyMemoryEffuseDeps()
        const failingDb: Db["Service"] = {
          ...baseDb,
          query: () =>
            Effect.fail(
              new DbError({ code: "query_error", dialect: "sqlite", message: "DB unreachable" })
            ),
          exec: () =>
            Effect.fail(
              new DbError({ code: "query_error", dialect: "sqlite", message: "DB unreachable" })
            ),
          transaction: () =>
            Effect.fail(
              new DbError({
                code: "transaction_error",
                dialect: "sqlite",
                message: "DB unreachable"
              })
            )
        }

        const directOutage = yield* processGitHubWebhookEvent(
          {
            findTrackedPullRequests: () => Effect.succeed([]),
            updatePullRequest: () => Effect.succeed(null),
            dispatchThreadTurn: () => Effect.void,
            tryAutoMergePr: () => Effect.succeed({ merged: false }),
            stateStore: GitHubWebhookStateStore.makeEffuseDb({ db: failingDb })
          },
          parseGitHubWebhookPayload("check_run", failPayload),
          { deliveryId: "direct_offline_1" }
        ).pipe(Effect.result)
        expect(Result.isFailure(directOutage)).toBe(true)
        if (Result.isFailure(directOutage)) {
          expect(directOutage.failure).toBeInstanceOf(GitHubWebhookStateError)
          expect(directOutage.failure.status).toBe(503)
        }

        const partialFailStore: GitHubWebhookStateStoreApi = {
          ...GitHubWebhookStateStore.makeMemory(),
          resetPrFixIteration: () =>
            Effect.fail(new GitHubWebhookStateError("Transient reset error", 503))
        }
        const resetSoft = yield* processGitHubWebhookEvent(
          {
            findTrackedPullRequests: () =>
              Effect.succeed([{ pr: makeTrackedPr(), ownerAccountId: "acct_alice" }]),
            updatePullRequest: () => Effect.succeed(makeTrackedPr()),
            dispatchThreadTurn: () => Effect.void,
            tryAutoMergePr: () => Effect.succeed({ merged: false }),
            stateStore: partialFailStore
          },
          parseGitHubWebhookPayload("pull_request", syncPayload),
          { deliveryId: "soft_reset_dlv" }
        )
        expect(resetSoft.ok).toBe(true)
      })
  )

  it.effect(
    "GitHubWebhookStateStore.layerFromEnv selects Effuse Db vs local memory and fails closed in production without DATABASE_URL",
    () =>
      Effect.gen(function* () {
        const keys = ["DATABASE_URL", "OA_DATABASE_URL", "APP_ENV"] as const
        const saved: Record<string, string | undefined> = {}
        for (const k of keys) saved[k] = process.env[k]

        try {
          for (const k of keys) delete process.env[k]
          const mem = yield* GitHubWebhookStateStore.pipe(
            Effect.provide(GitHubWebhookStateStore.layerFromEnv)
          )
          expect(mem.mode).toBe("memory")

          const { db } = createLazyMemoryEffuseDeps()
          const effuse = yield* GitHubWebhookStateStore.pipe(
            Effect.provide(
              GitHubWebhookStateStore.layerFromEnv.pipe(Layer.provide(Layer.succeed(Db, db)))
            )
          )
          expect(effuse.mode).toBe("effuse")

          process.env["APP_ENV"] = "production"
          const prodExit = yield* Effect.exit(
            GitHubWebhookStateStore.pipe(Effect.provide(GitHubWebhookStateStore.layerFromEnv))
          )
          expect(prodExit._tag).toBe("Failure")
        } finally {
          for (const k of keys) {
            if (saved[k] === undefined) delete process.env[k]
            else process.env[k] = saved[k]
          }
        }
      })
  )

  it.effect(
    "prunes expired deliveries and >30d stale PR fix iterations across bounded batches while keeping fresh rows",
    () =>
      Effect.gen(function* () {
        vi.useFakeTimers({ toFake: ["Date"] })
        try {
          const oct1 = Date.UTC(2026, 9, 1, 0, 0, 0)
          vi.setSystemTime(oct1)

          const { db } = createLazyMemoryEffuseDeps()
          const store = GitHubWebhookStateStore.makeEffuseDb({ db })
          const maint = makeWebMaintenanceProcedures({ db })

          for (const i of [1, 2, 3, 4]) {
            yield* store.claimDelivery(`dlv_old_${i}`, { eventName: "check_run" })
          }
          for (const prNum of [101, 102, 103]) {
            yield* store.tryIncrementPrFixIteration({
              repoSlug: "org/stale-repo",
              prNumber: prNum
            })
          }

          vi.advanceTimersByTime(35 * 24 * 60 * 60 * 1000)
          const nowAfter35d = Date.now()
          yield* store.claimDelivery("dlv_fresh_1", { eventName: "check_run" })
          yield* store.tryIncrementPrFixIteration({
            repoSlug: "org/fresh-repo",
            prNumber: 201
          })

          const firstBatch = yield* maint.cleanupExpiredWebhookState({
            nowMs: nowAfter35d,
            batchSize: 3
          })
          expect(firstBatch).toEqual({
            deletedCount: 3,
            deletedDeliveries: 3,
            deletedIterations: 0,
            hasMore: true
          })

          // Drain remaining batches
          let hasMore = firstBatch.hasMore
          while (hasMore) {
            const next = yield* maint.cleanupExpiredWebhookState({
              nowMs: nowAfter35d,
              batchSize: 3
            })
            hasMore = next.hasMore
          }

          const deliveries = yield* selectDecodedRows<{ readonly deliveryId: string }>(
            db,
            webhookDeliveriesTable
          )
          const iterations = yield* selectDecodedRows<{
            readonly repoSlug: string
            readonly prNumber: number
          }>(db, prFixIterationsTable)

          expect(deliveries.map((d) => d.deliveryId)).toEqual(["dlv_fresh_1"])
          expect(iterations.map((r) => `${r.repoSlug}#${r.prNumber}`)).toEqual([
            "org/fresh-repo#201"
          ])
        } finally {
          vi.useRealTimers()
        }
      })
  )

  it.effect(
    "regression: structural HTTP wire serialization never emits JSON null for NaN/Infinity ttlMs, maxIterations, or prNumber, and maps 4xx/5xx to 503",
    () =>
      Effect.gen(function* () {
        const sentPayloads: Array<{
          readonly path: string
          readonly args: Record<string, unknown>
        }> = []

        const strictHttpClient = makeStructuralHttpRpcClient({
          convexUrl: "http://rpc-webhook-wire.local",
          deployKey: "dev:wire-key",
          fetchImpl: (async (_input, init) => {
            const parsed = JSON.parse(String(init?.body ?? "{}")) as {
              readonly path: string
              readonly args: Record<string, unknown>
            }
            sentPayloads.push(parsed)
            for (const [k, v] of Object.entries(parsed.args)) {
              if (v === null) {
                return new Response(
                  JSON.stringify({
                    status: "error",
                    errorMessage: `ArgumentValidationError: ${k} was null`
                  }),
                  { status: 500, headers: { "content-type": "application/json" } }
                )
              }
            }
            const value =
              parsed.path === "webhookState:claimDeliveryInternal"
                ? {
                    claimed: true,
                    duplicate: false,
                    deliveryId: String(parsed.args["deliveryId"] ?? ""),
                    receivedMs: 1_700_000_000_000,
                    expiresAtMs: 1_700_604_800_000
                  }
                : parsed.path === "webhookState:tryIncrementPrFixIterationInternal"
                  ? { allowed: true, currentIterations: 0, nextIteration: 1, limit: 3 }
                  : parsed.path === "webhookState:getPrFixIterationInternal"
                    ? { iterations: 1, updatedMs: 1_700_000_000_000 }
                    : { reset: true }
            return new Response(JSON.stringify({ status: "success", value }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }) as typeof fetch
        })

        const store = GitHubWebhookStateStore.makeConvex({
          client: strictHttpClient,
          deliveryTtlMs: Number.NaN
        })

        yield* store.claimDelivery("dlv_wire_nan", { ttlMs: Number.NaN })
        yield* store.claimDelivery("dlv_wire_inf", { ttlMs: Number.POSITIVE_INFINITY })
        yield* store.claimDelivery("dlv_wire_zero", { ttlMs: 0 })
        yield* store.claimDelivery("dlv_wire_neg", { ttlMs: -5_000 })
        yield* store.claimDelivery("dlv_wire_huge", { ttlMs: 1e18 })
        yield* store.tryIncrementPrFixIteration({
          repoSlug: "org/wire",
          prNumber: Number.NaN,
          maxIterations: Number.NaN
        })
        yield* store.tryIncrementPrFixIteration({
          repoSlug: "org/wire",
          prNumber: 42.9,
          maxIterations: Number.POSITIVE_INFINITY
        })
        yield* store.tryIncrementPrFixIteration({
          repoSlug: "org/wire",
          prNumber: Number.POSITIVE_INFINITY,
          maxIterations: -5
        })
        yield* store.getPrFixIteration("org/wire", 42.9)
        yield* store.resetPrFixIteration("org/wire", Number.NaN)

        expect(sentPayloads.length).toBe(10)
        for (const idx of [0, 1, 2, 3]) {
          expect("ttlMs" in sentPayloads[idx]!.args).toBe(false)
        }
        expect(sentPayloads[4]!.args["ttlMs"]).toBe(MAX_WEBHOOK_DELIVERY_TTL_MS)
        expect(sentPayloads[5]!.args["prNumber"]).toBe(0)
        expect("maxIterations" in sentPayloads[5]!.args).toBe(false)
        expect(sentPayloads[6]!.args["prNumber"]).toBe(42)
        expect("maxIterations" in sentPayloads[6]!.args).toBe(false)
        expect(sentPayloads[7]!.args["prNumber"]).toBe(0)
        expect("maxIterations" in sentPayloads[7]!.args).toBe(false)
        expect(sentPayloads[8]!.args["prNumber"]).toBe(42)
        expect(sentPayloads[9]!.args["prNumber"]).toBe(0)

        for (const upstreamStatus of [401, 403, 404, 429, 500, 502]) {
          const errClient: LegacyRpcClientLike = {
            url: "http://rpc-err.local",
            query: () =>
              Effect.fail({ status: upstreamStatus, message: "upstream auth/routing failure" }),
            mutation: () =>
              Effect.fail({ status: upstreamStatus, message: "upstream auth/routing failure" })
          }
          const errStore = GitHubWebhookStateStore.makeConvex({ client: errClient })
          const res = yield* errStore.claimDelivery("dlv_err_1").pipe(Effect.result)
          expect(Result.isFailure(res)).toBe(true)
          if (Result.isFailure(res)) {
            expect(res.failure).toBeInstanceOf(GitHubWebhookStateError)
            expect(res.failure.status).toBe(503)
            expect(res.failure.message).toContain(`(${upstreamStatus})`)
          }
        }
      })
  )

  it.effect(
    "regression: strict Memory vs EffuseDb parity for fractional prNumber and ttlMs/maxIterations extremes",
    () =>
      Effect.gen(function* () {
        vi.useFakeTimers({ toFake: ["Date"] })
        try {
          const startMs = Date.UTC(2026, 10, 15, 0, 0, 0)
          vi.setSystemTime(startMs)

          const { db } = createLazyMemoryEffuseDeps()
          const effuseStore = GitHubWebhookStateStore.makeEffuseDb({ db })
          const memStore = GitHubWebhookStateStore.makeMemory()

          const effInc = yield* effuseStore.tryIncrementPrFixIteration({
            repoSlug: "Org/FracRepo",
            prNumber: 42.9
          })
          const memInc = yield* memStore.tryIncrementPrFixIteration({
            repoSlug: "Org/FracRepo",
            prNumber: 42.9
          })
          expect(effInc).toEqual(memInc)
          expect(yield* effuseStore.getPrFixIteration("org/fracrepo", 42)).toBe(1)
          expect(yield* memStore.getPrFixIteration("org/fracrepo", 42)).toBe(1)

          const ttlCases: ReadonlyArray<readonly [string, number, number]> = [
            ["zero", 0, DEFAULT_WEBHOOK_DELIVERY_TTL_MS],
            ["neg", -5_000, DEFAULT_WEBHOOK_DELIVERY_TTL_MS],
            ["nan", Number.NaN, DEFAULT_WEBHOOK_DELIVERY_TTL_MS],
            ["inf", Number.POSITIVE_INFINITY, DEFAULT_WEBHOOK_DELIVERY_TTL_MS],
            ["small", 500, MIN_WEBHOOK_DELIVERY_TTL_MS],
            ["huge", 1e18, MAX_WEBHOOK_DELIVERY_TTL_MS]
          ]
          for (const [label, inputTtl, expectedTtl] of ttlCases) {
            const eRes = yield* effuseStore.claimDelivery(`dlv_par_${label}`, {
              ttlMs: inputTtl
            })
            const mRes = yield* memStore.claimDelivery(`dlv_par_${label}`, {
              ttlMs: inputTtl
            })
            expect(eRes.expiresAtMs - eRes.receivedMs, `Effuse ttl case ${label}`).toBe(
              expectedTtl
            )
            expect(mRes.expiresAtMs - mRes.receivedMs, `Memory ttl case ${label}`).toBe(
              expectedTtl
            )
          }

          for (const [label, maxIter, expectedAllowed, expectedLimit] of [
            ["zero", 0, false, 0],
            ["neg", -5, true, 3],
            ["nan", Number.NaN, true, 3],
            ["inf", Number.POSITIVE_INFINITY, true, 3]
          ] as const) {
            const eRes = yield* effuseStore.tryIncrementPrFixIteration({
              repoSlug: `org/max_${label}`,
              prNumber: 1,
              maxIterations: maxIter
            })
            const mRes = yield* memStore.tryIncrementPrFixIteration({
              repoSlug: `org/max_${label}`,
              prNumber: 1,
              maxIterations: maxIter
            })
            expect(eRes).toEqual(mRes)
            expect(eRes.allowed).toBe(expectedAllowed)
            expect(eRes.limit).toBe(expectedLimit)
          }
        } finally {
          vi.useRealTimers()
        }
      })
  )
})
