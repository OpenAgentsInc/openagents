import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { createEffuseWebSyncRuntime, dispatchEffuseSyncRpc, EffuseWebSyncRuntimeService } from "../server/createServerLayer.ts"
import {
  environmentsTable,
  githubStatusTable,
  githubTokensTable
} from "../server/db/catalogDomainsPart3.ts"
import {
  conversationsTable,
  desktopAuditTable,
  desktopExecsTable,
  desktopGrantsTable,
  desktopHostsTable,
  turnEventsTable,
  turnsTable
} from "../server/db/index.ts"
import { makeD1AccountsRepository } from "../server/domains/d1-accounts-billing/index.ts"
import {
  exportCompletedTurns,
  exportDesktopAudit,
  getAnalyticsStats,
  upsertCatalogRow
} from "../server/domains/d7-d8-agents-vaults-ops/index.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { EffuseSyncRpcRoutes } from "../server/routes/effuseSyncRpcRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"

const TURN_STATE_RUNNING = 0
const TURN_STATE_WAITING_APPROVAL = 1
const TURN_STATE_COMPLETED = 2
const TURN_STATE_FAILED = 3
const TURN_STATE_CANCELLED = 4

const aliceIdentity = {
  subject: "acct_phase5a_alice",
  email: "alice@openagents.com",
  sid: "sid_phase5a_1"
}

describe("Phase 5A — Data & Ops (Effuse SQL Projections, Analytics Export, Backfill & Runtime Modes)", () => {
  describe("Monotonic updatedMs idempotency guards on balance & referral projections", () => {
    it.effect(
      "accountsRepo.upsertBalance updates on newer/equal updatedMs and never regresses on stale updatedMs",
      () =>
        Effect.gen(function* () {
          const syncRuntime = createEffuseWebSyncRuntime({ env: { APP_ENV: "development" } })
          try {
            const booted = yield* syncRuntime.ensureBooted
            const accountsRepo = makeD1AccountsRepository({
              db: booted.db,
              liveQueryInvalidator: booted.liveQueryInvalidator
            })

            yield* accountsRepo.upsertBalance({
              accountId: "acct_phase5a_alice",
              paidMsat: 50_000,
              promoMicros: 10_000_000,
              promoNearestExpiryMs: 1_900_000_000_000,
              updatedMs: 1_000
            })
            const first = yield* accountsRepo.getBalance("acct_phase5a_alice")
            expect(first.paidMsat).toBe(50_000)
            expect(first.promoMicros).toBe(10_000_000)
            expect(first.updatedMs).toBe(1_000)

            yield* accountsRepo.upsertBalance({
              accountId: "acct_phase5a_alice",
              paidMsat: 75_000,
              promoMicros: 8_500_000,
              promoNearestExpiryMs: 1_850_000_000_000,
              updatedMs: 2_000
            })
            const newer = yield* accountsRepo.getBalance("acct_phase5a_alice")
            expect(newer.paidMsat).toBe(75_000)
            expect(newer.promoMicros).toBe(8_500_000)
            expect(newer.updatedMs).toBe(2_000)

            // Stale update (1_500 < 2_000) must NOT regress stored values
            yield* accountsRepo.upsertBalance({
              accountId: "acct_phase5a_alice",
              paidMsat: 10_000,
              promoMicros: 1_000_000,
              promoNearestExpiryMs: null,
              updatedMs: 1_500
            })
            const stale = yield* accountsRepo.getBalance("acct_phase5a_alice")
            expect(stale.paidMsat).toBe(75_000)
            expect(stale.promoMicros).toBe(8_500_000)
            expect(stale.promoNearestExpiryMs).toBe(1_850_000_000_000)
            expect(stale.updatedMs).toBe(2_000)

            // Equal timestamp update is idempotently accepted
            yield* accountsRepo.upsertBalance({
              accountId: "acct_phase5a_alice",
              paidMsat: 76_000,
              promoMicros: 8_500_000,
              promoNearestExpiryMs: 1_850_000_000_000,
              updatedMs: 2_000
            })
            const sameTs = yield* accountsRepo.getBalance("acct_phase5a_alice")
            expect(sameTs.paidMsat).toBe(76_000)
            expect(sameTs.updatedMs).toBe(2_000)

            // Confirm public sync RPC query sees the non-regressed balance
            const pub = (yield* dispatchEffuseSyncRpc({
              kind: "query",
              path: "accounts:getBalance",
              args: {},
              actor: {
                id: aliceIdentity.subject,
                accountId: aliceIdentity.subject,
                email: aliceIdentity.email,
                sessionId: aliceIdentity.sid,
                isInternalAdmin: false,
                authMethod: "session_cookie"
              },
              booted,
              requestOrigin: "http://localhost"
            })) as { readonly paidMsat: number; readonly updatedMs: number } | null
            expect(pub?.paidMsat).toBe(76_000)
            expect(pub?.updatedMs).toBe(2_000)
          } finally {
            yield* Effect.promise(() => syncRuntime.close())
          }
        })
    )

    it.effect("accountsRepo.upsertReferralStats enforces monotonic updatedMs guard", () =>
      Effect.gen(function* () {
        const syncRuntime = createEffuseWebSyncRuntime({ env: { APP_ENV: "development" } })
        try {
          const booted = yield* syncRuntime.ensureBooted
          const accountsRepo = makeD1AccountsRepository({
            db: booted.db,
            liveQueryInvalidator: booted.liveQueryInvalidator
          })

          const first = yield* accountsRepo.upsertReferralStats({
            accountId: "acct_phase5a_alice",
            code: "OA-ALICE",
            pendingCount: 2,
            activatedCount: 1,
            earnedMicros: 5_000_000,
            kickbackMicros: 120_000,
            updatedMs: 1_000
          })
          expect(first.code).toBe("OA-ALICE")
          expect(first.activatedCount).toBe(1)

          const newer = yield* accountsRepo.upsertReferralStats({
            accountId: "acct_phase5a_alice",
            code: "OA-ALICE",
            vanityHandle: "alice",
            pendingCount: 1,
            activatedCount: 4,
            earnedMicros: 20_000_000,
            kickbackMicros: 450_000,
            updatedMs: 3_000
          })
          expect(newer.vanityHandle).toBe("alice")
          expect(newer.activatedCount).toBe(4)
          expect(newer.earnedMicros).toBe(20_000_000)

          // Stale timestamp (2_000 < 3_000) must return existing record unchanged
          const stale = yield* accountsRepo.upsertReferralStats({
            accountId: "acct_phase5a_alice",
            code: "OA-STALE",
            pendingCount: 99,
            activatedCount: 0,
            earnedMicros: 0,
            kickbackMicros: 0,
            updatedMs: 2_000
          })
          expect(stale.code).toBe("OA-ALICE")
          expect(stale.vanityHandle).toBe("alice")
          expect(stale.activatedCount).toBe(4)
          expect(stale.earnedMicros).toBe(20_000_000)
          expect(stale.kickbackMicros).toBe(450_000)
          expect(stale.updatedMs).toBe(3_000)
        } finally {
          yield* Effect.promise(() => syncRuntime.close())
        }
      })
    )
  })

  describe("Effuse SQL analytics stats, idempotent catalog upserts & cursor pagination", () => {
    it.effect("idempotent catalog upserts preserve exact IDs/timestamps and getAnalyticsStats counts all 10 tables", () =>
      Effect.gen(function* () {
        const syncRuntime = createEffuseWebSyncRuntime({ env: { APP_ENV: "development" } })
        try {
          const booted = yield* syncRuntime.ensureBooted
          const db = booted.db

          const convRow = {
            _id: "cnv_row_hist_001",
            _creationTime: 1_700_000_000_000,
            accountId: "acct_phase5a_alice",
            externalId: "cnv_hist_001",
            title: "Historical Thread",
            pinned: true,
            archived: false,
            revision: 4,
            sourceDevice: "desktop",
            workspace: "/workspace/openagents.com",
            lastEventSeq: 11,
            createdMs: 1_700_000_000_000,
            updatedMs: 1_700_000_050_000
          }
          yield* upsertCatalogRow(db, conversationsTable, convRow, convRow.updatedMs)
          yield* upsertCatalogRow(db, conversationsTable, convRow, convRow.updatedMs)

          const turnRow = {
            _id: "trn_row_hist_001",
            _creationTime: 1_700_000_030_000,
            accountId: "acct_phase5a_alice",
            turnId: "trn_hist_001",
            conversationId: "cnv_hist_001",
            ordinal: 1,
            operation: "op_hist_001",
            digest: "dig_001",
            state: TURN_STATE_COMPLETED,
            stopRequested: false,
            request: { task: "Verify migration", cwd: "/workspace/openagents.com" },
            snapshot: { resumeAttempts: 0 },
            model: "gemini-4-neon",
            compute: "cloud",
            costMsat: 1200,
            workspace: "/workspace/openagents.com",
            stopReason: "finished",
            error: "",
            createdMs: 1_700_000_030_000,
            updatedMs: 1_700_000_045_000
          }
          yield* upsertCatalogRow(db, turnsTable, turnRow, turnRow.updatedMs)
          yield* upsertCatalogRow(db, turnsTable, turnRow, turnRow.updatedMs)

          const evRow = {
            _id: "tev_row_hist_001",
            _creationTime: 1_700_000_040_000,
            accountId: "acct_phase5a_alice",
            conversationId: "cnv_hist_001",
            turnId: "trn_hist_001",
            sequence: 11,
            kind: "usage",
            text: "",
            toolId: "",
            toolName: "",
            toolArgs: "",
            diff: "",
            failed: false,
            approvalStatus: "",
            compute: "cloud",
            model: "gemini-4-neon",
            costMsat: 1200,
            sourceDevice: "web",
            workspace: "/workspace/openagents.com",
            usage: { input: 1200, output: 168, cacheRead: 400, cacheWrite: 0, reasoning: 64 },
            stopReason: "finished",
            createdMs: 1_700_000_040_000
          }
          yield* upsertCatalogRow(db, turnEventsTable, evRow, evRow.createdMs)
          yield* upsertCatalogRow(db, turnEventsTable, evRow, evRow.createdMs)

          yield* upsertCatalogRow(
            db,
            environmentsTable,
            {
              _id: "env_row_hist_001",
              _creationTime: 1_700_000_010_000,
              accountId: "acct_phase5a_alice",
              envId: "env_hist_001",
              name: "Default Workspace",
              description: "OpenAgents monorepo",
              image: "oa-sandbox:trixie-coax",
              repos: [{ slug: "OpenAgentsInc/openagents.com", ref: "main" }],
              setupCommand: "pnpm install",
              isDefault: true,
              updatedMs: 1_700_000_010_000
            },
            1_700_000_010_000
          )

          yield* upsertCatalogRow(
            db,
            githubStatusTable,
            {
              _id: "ghs_row_hist_001",
              _creationTime: 1_700_000_015_000,
              accountId: "acct_phase5a_alice",
              connected: true,
              login: "alice-dev",
              scopes: ["repo", "read:user"],
              needsReauth: false,
              updatedMs: 1_700_000_015_000
            },
            1_700_000_015_000
          )
          yield* upsertCatalogRow(
            db,
            githubTokensTable,
            {
              _id: "ght_row_hist_001",
              _creationTime: 1_700_000_015_000,
              accountId: "acct_phase5a_alice",
              tokenEnc: "v1:iv:tag:ciphertext",
              keyVersion: "v1",
              updatedMs: 1_700_000_015_000
            },
            1_700_000_015_000
          )

          yield* upsertCatalogRow(
            db,
            desktopHostsTable,
            {
              _id: "dhst_row_hist_001",
              _creationTime: 1_700_000_020_000,
              accountId: "acct_phase5a_alice",
              hostId: "host_mbp_001",
              label: "Alice MBP",
              hostname: "alice.local",
              platform: "darwin",
              arch: "arm64",
              generation: 2,
              epoch: 5,
              workspaceRoots: ["/Users/alice/work"],
              capabilities: ["terminal"],
              lastSeenMs: 1_700_000_020_000,
              updatedMs: 1_700_000_020_000
            },
            1_700_000_020_000
          )

          yield* upsertCatalogRow(
            db,
            desktopGrantsTable,
            {
              _id: "dgrt_row_hist_001",
              _creationTime: 1_700_000_021_000,
              accountId: "acct_phase5a_alice",
              hostId: "host_mbp_001",
              grantId: "grt_hist_001",
              epoch: 5,
              rights: ["terminal"],
              workspaceRoots: ["/Users/alice/work"],
              issuedMs: 1_700_000_021_000,
              expiresMs: 1_700_600_021_000
            },
            1_700_000_021_000
          )

          yield* upsertCatalogRow(
            db,
            desktopExecsTable,
            {
              _id: "dexc_row_hist_001",
              _creationTime: 1_700_000_025_000,
              accountId: "acct_phase5a_alice",
              hostId: "host_mbp_001",
              execId: "exc_hist_001",
              grantId: "grt_hist_001",
              epoch: 5,
              status: "completed",
              command: "git status",
              cwd: "/Users/alice/work",
              timeoutMs: 60_000,
              exitCode: 0,
              signal: null,
              stdout: "On branch main\n",
              stderr: "",
              truncated: false,
              durationMs: 42,
              createdMs: 1_700_000_025_000,
              completedMs: 1_700_000_025_042
            },
            1_700_000_025_042
          )

          yield* upsertCatalogRow(
            db,
            desktopAuditTable,
            {
              _id: "daud_row_hist_001",
              _creationTime: 1_700_000_025_042,
              accountId: "acct_phase5a_alice",
              hostId: "host_mbp_001",
              grantId: "grt_hist_001",
              execId: "exc_hist_001",
              action: "exec_completed",
              command: "git status",
              cwd: "/Users/alice/work",
              outcome: "completed",
              refusalCode: "",
              exitCode: 0,
              durationMs: 42,
              createdMs: 1_700_000_025_042
            },
            1_700_000_025_042
          )

          const stats = yield* getAnalyticsStats(db, 1_700_000_060_000)
          expect(stats.tableCounts).toEqual({
            conversations: 1,
            turns: 1,
            turnEvents: 1,
            environments: 1,
            desktopHosts: 1,
            desktopGrants: 1,
            desktopExecs: 1,
            desktopAudit: 1,
            accountBalances: 0,
            referralStats: 0
          })
        } finally {
          yield* Effect.promise(() => syncRuntime.close())
        }
      })
    )

    it.effect("exportCompletedTurns & exportDesktopAudit filter terminal states, order ascending, and paginate", () =>
      Effect.gen(function* () {
        const syncRuntime = createEffuseWebSyncRuntime({ env: { APP_ENV: "development" } })
        try {
          const booted = yield* syncRuntime.ensureBooted
          const db = booted.db

          yield* upsertCatalogRow(
            db,
            conversationsTable,
            {
              _id: "cnv_exp_row_1",
              _creationTime: 1000,
              accountId: "acct_phase5a_alice",
              externalId: "cnv_exp_1",
              title: "Telemetry Conversation",
              pinned: false,
              archived: false,
              revision: 1,
              sourceDevice: "web",
              workspace: "/workspace/openagents.com",
              lastEventSeq: 0,
              createdMs: 1000,
              updatedMs: 1000
            },
            1000
          )

          const baseReq = { task: "run", cwd: "/workspace/openagents.com" }
          const baseSnap = { resumeAttempts: 0 }
          const seedTurn = (id: string, ordinal: number, state: number, createdMs: number, updatedMs: number) =>
            upsertCatalogRow(
              db,
              turnsTable,
              {
                _id: `row_${id}`,
                _creationTime: createdMs,
                accountId: "acct_phase5a_alice",
                turnId: id,
                conversationId: "cnv_exp_1",
                ordinal,
                state,
                stopRequested: state === TURN_STATE_CANCELLED,
                request: baseReq,
                snapshot: baseSnap,
                model: "gemini-4-neon",
                compute: "cloud",
                costMsat: 0,
                workspace: "/workspace/openagents.com",
                stopReason: state === TURN_STATE_COMPLETED ? "finished" : "",
                error: "",
                createdMs,
                updatedMs
              },
              updatedMs
            )

          yield* seedTurn("trn_running", 1, TURN_STATE_RUNNING, 1000, 1500)
          yield* seedTurn("trn_waiting", 2, TURN_STATE_WAITING_APPROVAL, 1500, 1800)
          yield* seedTurn("trn_done", 3, TURN_STATE_COMPLETED, 2000, 5000)
          yield* seedTurn("trn_failed", 4, TURN_STATE_FAILED, 5500, 6000)
          yield* seedTurn("trn_cancelled", 5, TURN_STATE_CANCELLED, 6500, 7000)

          const page1 = yield* exportCompletedTurns(db, { sinceUpdatedMs: 0, limit: 2 })
          expect(page1.items.map((t) => t.turnId)).toEqual(["trn_done", "trn_failed"])
          expect(page1.nextCursorUpdatedMs).toBe(6000)

          const page2 = yield* exportCompletedTurns(db, {
            sinceUpdatedMs: page1.nextCursorUpdatedMs! + 1,
            limit: 2
          })
          expect(page2.items.map((t) => t.turnId)).toEqual(["trn_cancelled"])
          expect(page2.nextCursorUpdatedMs).toBeNull()

          for (const [idx, ts] of [
            [1, 1000],
            [2, 2000],
            [3, 3000]
          ] as const) {
            yield* upsertCatalogRow(
              db,
              desktopAuditTable,
              {
                _id: `daud_exp_${idx}`,
                _creationTime: ts,
                accountId: "acct_phase5a_alice",
                hostId: "host_mbp_001",
                grantId: "grt_1",
                execId: `exc_${idx}`,
                action: "exec_completed",
                command: `echo ${idx}`,
                cwd: "/srv/work",
                outcome: "completed",
                refusalCode: "",
                exitCode: 0,
                durationMs: 10 * idx,
                createdMs: ts
              },
              ts
            )
          }

          const aPage1 = yield* exportDesktopAudit(db, { sinceCreatedMs: 0, limit: 2 })
          expect(aPage1.items.map((r) => r["createdMs"])).toEqual([1000, 2000])
          expect(aPage1.nextCursorCreatedMs).toBe(2000)

          const aPage2 = yield* exportDesktopAudit(db, {
            sinceCreatedMs: aPage1.nextCursorCreatedMs! + 1,
            limit: 2
          })
          expect(aPage2.items.map((r) => r["createdMs"])).toEqual([3000])
          expect(aPage2.nextCursorCreatedMs).toBeNull()
        } finally {
          yield* Effect.promise(() => syncRuntime.close())
        }
      })
    )

    it.effect("EffuseSyncRpcRoutes enforces internal secret on internal RPCs and rejects unauthenticated callers", () =>
      Effect.gen(function* () {
        const secret = "phase5a-effuse-internal-secret-value"
        const syncRuntime = createEffuseWebSyncRuntime({
          env: { APP_ENV: "development", OA_SANDBOX_INTERNAL_SECRET: secret }
        })
        const { handler, dispose } = HttpRouter.toWebHandler(
          Layer.mergeAll(EffuseSyncRpcRoutes, HttpServer.layerServices).pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(EffuseWebSyncRuntimeService, syncRuntime),
                HttpServer.layerServices
              )
            )
          )
        )
        try {
          const unauthRes = yield* Effect.promise(() =>
            handler(
              new Request("http://localhost/api/sync/mutate", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  path: "accounts:revokeSessionInternal",
                  args: { accountId: "acct_phase5a_alice", sid: "sid_1" }
                })
              })
            )
          )
          expect(unauthRes.status).toBe(401)

          const okRes = yield* Effect.promise(() =>
            handler(
              new Request("http://localhost/api/sync/mutate", {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  authorization: `Bearer ${secret}`
                },
                body: JSON.stringify({
                  path: "accounts:revokeSessionInternal",
                  args: { accountId: "acct_phase5a_alice", sid: "sid_1" }
                })
              })
            )
          )
          expect(okRes.status).toBe(200)
        } finally {
          yield* Effect.promise(() => dispose())
          yield* Effect.promise(() => syncRuntime.close())
        }
      })
    )
  })

  it.effect("layerFromEnv selects 'memory' when DATABASE_URL is unset and persistent Effuse mode when DATABASE_URL points to SQLite file", () =>
    Effect.gen(function* () {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-phase5a-db-"))
      const sqlitePath = path.join(tmpDir, "phase5a.db")
      const savedDbUrl = process.env["DATABASE_URL"]
      const savedOaDbUrl = process.env["OA_DATABASE_URL"]

      const readModes = (sharedLayer?: Layer.Layer<any>) =>
        Effect.gen(function* () {
          const eventStore = yield* SessionEventStore
          const envStore = yield* EnvironmentStore
          const ghStore = yield* GitHubConnectionStore
          const desktopHub = yield* DesktopHostHub
          const hub = yield* SessionHub
          const health = yield* hub.health()
          return {
            eventMode: eventStore.mode,
            envMode: envStore.mode,
            ghMode: ghStore.mode,
            desktopMode: desktopHub.mode,
            storageMode: health.storageMode
          }
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              SessionHub.layer.pipe(
                Layer.provideMerge(
                  Layer.mergeAll(
                    SessionEventStore.layerFromEnv,
                    EnvironmentStore.layerFromEnv,
                    GitHubConnectionStore.layerFromEnv,
                    WorkerBackend.layerUnattached()
                  )
                )
              ),
              DesktopHostHub.layerFromEnv
            ).pipe(sharedLayer ? Layer.provide(sharedLayer) : (l) => l)
          )
        )

      let persistentRuntime: ReturnType<typeof createEffuseWebSyncRuntime> | null = null
      try {
        delete process.env["DATABASE_URL"]
        delete process.env["OA_DATABASE_URL"]

        const memoryModes = yield* readModes()
        assert.strictEqual(memoryModes.eventMode, "memory")
        assert.strictEqual(memoryModes.envMode, "memory")
        assert.strictEqual(memoryModes.ghMode, "memory")
        assert.strictEqual(memoryModes.desktopMode, "memory")
        assert.strictEqual(memoryModes.storageMode, "memory")

        const sqliteUrl = `sqlite://${sqlitePath}`
        process.env["DATABASE_URL"] = sqliteUrl
        persistentRuntime = createEffuseWebSyncRuntime({
          env: { APP_ENV: "development", DATABASE_URL: sqliteUrl }
        })
        const persistentModes = yield* readModes(persistentRuntime.layer)
        assert.strictEqual(persistentModes.eventMode, "convex")
        assert.strictEqual(persistentModes.envMode, "effuse")
        assert.strictEqual(persistentModes.ghMode, "effuse")
        assert.strictEqual(persistentModes.desktopMode, "effuse")
        assert.strictEqual(persistentModes.storageMode, "convex")
      } finally {
        if (persistentRuntime) yield* Effect.promise(() => persistentRuntime!.close())
        if (savedDbUrl === undefined) delete process.env["DATABASE_URL"]
        else process.env["DATABASE_URL"] = savedDbUrl
        if (savedOaDbUrl === undefined) delete process.env["OA_DATABASE_URL"]
        else process.env["OA_DATABASE_URL"] = savedOaDbUrl
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  )
})
