import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { TestConfect as TestConfect_ } from "@confect/test"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import {
  TURN_STATE_CANCELLED,
  TURN_STATE_COMPLETED,
  TURN_STATE_FAILED,
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL
} from "../../confect/shared/schemas"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const modules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeTestLayer = () =>
  TestConfect_.layer(confectSchema, convexSchema, modules)

const aliceIdentity = {
  subject: "acct_phase5a_alice",
  issuer: "https://openagents.com",
  email: "alice@openagents.com",
  sid: "sid_phase5a_1",
  trust: "L2"
}

const REPO_ROOT = path.resolve(import.meta.dirname, "../..")

describe("Phase 5A — Data & Ops (Projections, Analytics Export, Backfill & Neon Retirement)", () => {
  it.layer(makeTestLayer(), { buildPerTest: true })(
    "Monotonic updatedMs idempotency guards on balance & referral projections",
    (test) => {
      test.effect(
        "accounts:upsertBalanceInternal updates on newer/equal updatedMs and never regresses on stale updatedMs",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect

            const first = yield* c.mutation(
              refs.internal.accounts.upsertBalanceInternal,
              {
                accountId: "acct_phase5a_alice",
                paidMsat: 50_000,
                promoMicros: 10_000_000,
                promoNearestExpiryMs: 1_900_000_000_000,
                updatedMs: 1_000
              }
            )
            expect(first.paidMsat).toBe(50_000)
            expect(first.promoMicros).toBe(10_000_000)
            expect(first.updatedMs).toBe(1_000)

            const newer = yield* c.mutation(
              refs.internal.accounts.upsertBalanceInternal,
              {
                accountId: "acct_phase5a_alice",
                paidMsat: 75_000,
                promoMicros: 8_500_000,
                promoNearestExpiryMs: 1_850_000_000_000,
                updatedMs: 2_000
              }
            )
            expect(newer.paidMsat).toBe(75_000)
            expect(newer.promoMicros).toBe(8_500_000)
            expect(newer.updatedMs).toBe(2_000)

            // Stale update (1_500 < 2_000) must NOT regress stored values
            const stale = yield* c.mutation(
              refs.internal.accounts.upsertBalanceInternal,
              {
                accountId: "acct_phase5a_alice",
                paidMsat: 10_000,
                promoMicros: 1_000_000,
                promoNearestExpiryMs: null,
                updatedMs: 1_500
              }
            )
            expect(stale.paidMsat).toBe(75_000)
            expect(stale.promoMicros).toBe(8_500_000)
            expect(stale.promoNearestExpiryMs).toBe(1_850_000_000_000)
            expect(stale.updatedMs).toBe(2_000)

            // Equal timestamp update is idempotently accepted
            const sameTs = yield* c.mutation(
              refs.internal.accounts.upsertBalanceInternal,
              {
                accountId: "acct_phase5a_alice",
                paidMsat: 76_000,
                promoMicros: 8_500_000,
                promoNearestExpiryMs: 1_850_000_000_000,
                updatedMs: 2_000
              }
            )
            expect(sameTs.paidMsat).toBe(76_000)
            expect(sameTs.updatedMs).toBe(2_000)

            // Confirm public reactive query sees the non-regressed balance
            const pub = yield* c
              .withIdentity(aliceIdentity)
              .query(refs.public.accounts.getBalance, {})
            expect(pub?.paidMsat).toBe(76_000)
            expect(pub?.updatedMs).toBe(2_000)
          })
      )

      test.effect(
        "accounts:upsertReferralStatsInternal enforces monotonic updatedMs guard",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect

            const first = yield* c.mutation(
              refs.internal.accounts.upsertReferralStatsInternal,
              {
                accountId: "acct_phase5a_alice",
                code: "OA-ALICE",
                pendingCount: 2,
                activatedCount: 1,
                earnedMicros: 5_000_000,
                kickbackMicros: 120_000,
                updatedMs: 1_000
              }
            )
            expect(first.code).toBe("OA-ALICE")
            expect(first.activatedCount).toBe(1)

            const newer = yield* c.mutation(
              refs.internal.accounts.upsertReferralStatsInternal,
              {
                accountId: "acct_phase5a_alice",
                code: "OA-ALICE",
                vanityHandle: "alice",
                pendingCount: 1,
                activatedCount: 4,
                earnedMicros: 20_000_000,
                kickbackMicros: 450_000,
                updatedMs: 3_000
              }
            )
            expect(newer.vanityHandle).toBe("alice")
            expect(newer.activatedCount).toBe(4)
            expect(newer.earnedMicros).toBe(20_000_000)

            // Stale timestamp (2_000 < 3_000) must return existing record unchanged
            const stale = yield* c.mutation(
              refs.internal.accounts.upsertReferralStatsInternal,
              {
                accountId: "acct_phase5a_alice",
                code: "OA-STALE",
                pendingCount: 99,
                activatedCount: 0,
                earnedMicros: 0,
                kickbackMicros: 0,
                updatedMs: 2_000
              }
            )
            expect(stale.code).toBe("OA-ALICE")
            expect(stale.vanityHandle).toBe("alice")
            expect(stale.activatedCount).toBe(4)
            expect(stale.earnedMicros).toBe(20_000_000)
            expect(stale.kickbackMicros).toBe(450_000)
            expect(stale.updatedMs).toBe(3_000)
          })
      )
    }
  )

  it.layer(makeTestLayer(), { buildPerTest: true })(
    "Incremental analytics export, table counts, idempotent backfill & internal HTTP routes",
    (test) => {
      test.effect(
        "backfill mutations preserve exact IDs/timestamps and are 100% idempotent on re-run",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect

            const convArgs = {
              accountId: "acct_phase5a_alice",
              externalId: "cnv_hist_001",
              title: "Historical Neon Thread",
              pinned: true,
              archived: false,
              revision: 4,
              sourceDevice: "desktop",
              workspace: "/workspace/openagents.com",
              lastEventSeq: 10,
              createdMs: 1_700_000_000_000,
              updatedMs: 1_700_000_050_000
            } as const

            const conv1 = yield* c.mutation(
              refs.internal.analytics.backfillConversationInternal,
              convArgs
            )
            const conv2 = yield* c.mutation(
              refs.internal.analytics.backfillConversationInternal,
              convArgs
            )
            expect(conv1.inserted).toBe(true)
            expect(conv2.inserted).toBe(false)

            const evArgs = {
              accountId: "acct_phase5a_alice",
              conversationId: "cnv_hist_001",
              turnId: "trn_hist_001",
              sequence: 11,
              kind: "usage" as const,
              text: "",
              toolId: "",
              toolName: "",
              toolArgs: "",
              diff: "",
              failed: false,
              approvalStatus: "" as const,
              compute: "cloud" as const,
              model: "gemini-4-neon",
              costMsat: 1200,
              sourceDevice: "web",
              workspace: "/workspace/openagents.com",
              usage: {
                input: 1200,
                output: 168,
                cacheRead: 400,
                cacheWrite: 0,
                reasoning: 64,
                ttftMs: 340,
                decodeMs: 2000
              },
              stopReason: "finished",
              createdMs: 1_700_000_040_000
            }

            const ev1 = yield* c.mutation(
              refs.internal.analytics.backfillTurnEventInternal,
              evArgs
            )
            const ev2 = yield* c.mutation(
              refs.internal.analytics.backfillTurnEventInternal,
              evArgs
            )
            expect(ev1.inserted).toBe(true)
            expect(ev2.inserted).toBe(false)

            // Verify parent conversation lastEventSeq advanced from 10 -> 11
            const convDoc = yield* c.query(
              refs.internal.snapshots.getConversationInternal,
              {
                accountId: "acct_phase5a_alice",
                externalId: "cnv_hist_001"
              }
            )
            expect(convDoc?.lastEventSeq).toBe(11)
            expect(convDoc?.revision).toBe(4)
            expect(convDoc?.createdMs).toBe(1_700_000_000_000)

            const turnArgs = {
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
              compute: "cloud" as const,
              costMsat: 1200,
              workspace: "/workspace/openagents.com",
              stopReason: "finished",
              error: "",
              createdMs: 1_700_000_030_000,
              updatedMs: 1_700_000_045_000
            }

            const trn1 = yield* c.mutation(
              refs.internal.analytics.backfillTurnInternal,
              turnArgs
            )
            const trn2 = yield* c.mutation(
              refs.internal.analytics.backfillTurnInternal,
              turnArgs
            )
            expect(trn1.inserted).toBe(true)
            expect(trn2.inserted).toBe(false)

            const envArgs = {
              accountId: "acct_phase5a_alice",
              envId: "env_hist_001",
              name: "Default Workspace",
              description: "OpenAgents monorepo",
              image: "oa-sandbox:trixie-coax",
              repos: [{ slug: "OpenAgentsInc/openagents.com", ref: "main" }],
              setupCommand: "pnpm install",
              isDefault: true,
              updatedMs: 1_700_000_010_000
            }
            expect(
              (yield* c.mutation(refs.internal.analytics.backfillEnvironmentInternal, envArgs))
                .inserted
            ).toBe(true)
            expect(
              (yield* c.mutation(refs.internal.analytics.backfillEnvironmentInternal, envArgs))
                .inserted
            ).toBe(false)

            const ghArgs = {
              accountId: "acct_phase5a_alice",
              connected: true,
              login: "alice-dev",
              scopes: ["repo", "read:user"],
              needsReauth: false,
              tokenEnc: "v1:iv:tag:ciphertext",
              keyVersion: "v1",
              updatedMs: 1_700_000_015_000
            }
            expect(
              (yield* c.mutation(refs.internal.analytics.backfillGitHubConnectionInternal, ghArgs))
                .inserted
            ).toBe(true)
            expect(
              (yield* c.mutation(refs.internal.analytics.backfillGitHubConnectionInternal, ghArgs))
                .inserted
            ).toBe(false)

            const hostArgs = {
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
            }
            expect(
              (yield* c.mutation(refs.internal.analytics.backfillDesktopHostInternal, hostArgs))
                .inserted
            ).toBe(true)
            expect(
              (yield* c.mutation(refs.internal.analytics.backfillDesktopHostInternal, hostArgs))
                .inserted
            ).toBe(false)

            const grantArgs = {
              accountId: "acct_phase5a_alice",
              hostId: "host_mbp_001",
              grantId: "grt_hist_001",
              epoch: 5,
              rights: ["terminal" as const],
              workspaceRoots: ["/Users/alice/work"],
              issuedMs: 1_700_000_021_000,
              expiresMs: 1_700_600_021_000
            }
            expect(
              (yield* c.mutation(refs.internal.analytics.backfillDesktopGrantInternal, grantArgs))
                .inserted
            ).toBe(true)
            expect(
              (yield* c.mutation(refs.internal.analytics.backfillDesktopGrantInternal, grantArgs))
                .inserted
            ).toBe(false)

            const execArgs = {
              accountId: "acct_phase5a_alice",
              hostId: "host_mbp_001",
              execId: "exc_hist_001",
              grantId: "grt_hist_001",
              epoch: 5,
              status: "completed" as const,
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
            }
            expect(
              (yield* c.mutation(refs.internal.analytics.backfillDesktopExecInternal, execArgs))
                .inserted
            ).toBe(true)
            expect(
              (yield* c.mutation(refs.internal.analytics.backfillDesktopExecInternal, execArgs))
                .inserted
            ).toBe(false)

            const auditArgs = {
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
            }
            expect(
              (yield* c.mutation(refs.internal.analytics.backfillDesktopAuditInternal, auditArgs))
                .inserted
            ).toBe(true)
            expect(
              (yield* c.mutation(refs.internal.analytics.backfillDesktopAuditInternal, auditArgs))
                .inserted
            ).toBe(false)

            const counts = yield* c.query(refs.internal.analytics.tableCountsInternal)
            expect(counts).toEqual({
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
          })
      )

      test.effect(
        "exportCompletedTurnsInternal & exportDesktopAuditInternal filter, enrich, order ascending, and paginate",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect

            yield* c.mutation(refs.internal.analytics.backfillConversationInternal, {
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
            })

            const baseReq = { task: "run", cwd: "/workspace/openagents.com" }
            const baseSnap = { resumeAttempts: 0 }

            // Seed 5 turns: running (excluded), waiting_approval (excluded), completed, failed, cancelled
            yield* c.mutation(refs.internal.analytics.backfillTurnInternal, {
              accountId: "acct_phase5a_alice",
              turnId: "trn_running",
              conversationId: "cnv_exp_1",
              ordinal: 1,
              state: TURN_STATE_RUNNING,
              stopRequested: false,
              request: baseReq,
              snapshot: baseSnap,
              model: "gemini-4-neon",
              compute: "cloud",
              costMsat: 0,
              workspace: "/workspace/openagents.com",
              stopReason: "",
              error: "",
              createdMs: 1000,
              updatedMs: 1500
            })
            yield* c.mutation(refs.internal.analytics.backfillTurnInternal, {
              accountId: "acct_phase5a_alice",
              turnId: "trn_waiting",
              conversationId: "cnv_exp_1",
              ordinal: 2,
              state: TURN_STATE_WAITING_APPROVAL,
              stopRequested: false,
              request: baseReq,
              snapshot: baseSnap,
              model: "gemini-4-neon",
              compute: "cloud",
              costMsat: 0,
              workspace: "/workspace/openagents.com",
              stopReason: "",
              error: "",
              createdMs: 1500,
              updatedMs: 1800
            })
            yield* c.mutation(refs.internal.analytics.backfillTurnInternal, {
              accountId: "acct_phase5a_alice",
              turnId: "trn_done",
              conversationId: "cnv_exp_1",
              ordinal: 3,
              state: TURN_STATE_COMPLETED,
              stopRequested: false,
              request: baseReq,
              snapshot: baseSnap,
              model: "gemini-4-neon",
              compute: "cloud",
              costMsat: 2500,
              workspace: "/workspace/openagents.com",
              stopReason: "finished",
              error: "",
              createdMs: 2000,
              updatedMs: 5000
            })
            yield* c.mutation(refs.internal.analytics.backfillTurnInternal, {
              accountId: "acct_phase5a_alice",
              turnId: "trn_failed",
              conversationId: "cnv_exp_1",
              ordinal: 4,
              state: TURN_STATE_FAILED,
              stopRequested: false,
              request: baseReq,
              snapshot: baseSnap,
              model: "gemini-4-neon",
              compute: "sandbox",
              costMsat: 800,
              workspace: "/workspace/openagents.com",
              stopReason: "failed",
              error: "timeout",
              createdMs: 5500,
              updatedMs: 6000
            })
            yield* c.mutation(refs.internal.analytics.backfillTurnInternal, {
              accountId: "acct_phase5a_alice",
              turnId: "trn_cancelled",
              conversationId: "cnv_exp_1",
              ordinal: 5,
              state: TURN_STATE_CANCELLED,
              stopRequested: true,
              request: baseReq,
              snapshot: baseSnap,
              model: "inkling-2-mini",
              compute: "local",
              costMsat: 0,
              workspace: "/workspace/openagents.com",
              stopReason: "cancelled",
              error: "",
              createdMs: 6500,
              updatedMs: 7000
            })

            // Add tool_call + usage events for trn_done
            yield* c.mutation(refs.internal.analytics.backfillTurnEventInternal, {
              accountId: "acct_phase5a_alice",
              conversationId: "cnv_exp_1",
              turnId: "trn_done",
              sequence: 1,
              kind: "tool_call",
              text: "",
              toolId: "tool_1",
              toolName: "shell",
              toolArgs: "ls",
              diff: "",
              failed: false,
              approvalStatus: "",
              compute: "cloud",
              model: "gemini-4-neon",
              costMsat: 0,
              sourceDevice: "web",
              workspace: "/workspace/openagents.com",
              usage: null,
              stopReason: "",
              createdMs: 2500
            })
            yield* c.mutation(refs.internal.analytics.backfillTurnEventInternal, {
              accountId: "acct_phase5a_alice",
              conversationId: "cnv_exp_1",
              turnId: "trn_done",
              sequence: 2,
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
              costMsat: 2500,
              sourceDevice: "web",
              workspace: "/workspace/openagents.com",
              usage: {
                input: 500,
                output: 84,
                cacheRead: 100,
                cacheWrite: 20,
                reasoning: 10,
                ttftMs: 340,
                decodeMs: 2000
              },
              stopReason: "",
              createdMs: 4900
            })

            // Add tool_result-only events for trn_failed (matches OpenCode/sandbox turns that emit tool_result without tool_call)
            yield* c.mutation(refs.internal.analytics.backfillTurnEventInternal, {
              accountId: "acct_phase5a_alice",
              conversationId: "cnv_exp_1",
              turnId: "trn_failed",
              sequence: 3,
              kind: "tool_result",
              text: "ok",
              toolId: "tool_res_1",
              toolName: "Bash",
              toolArgs: "git log -n 5",
              diff: "",
              failed: false,
              approvalStatus: "",
              compute: "sandbox",
              model: "gemini-4-neon",
              costMsat: 0,
              sourceDevice: "sandbox",
              workspace: "/workspace/openagents.com",
              usage: null,
              stopReason: "0",
              createdMs: 5500
            })
            yield* c.mutation(refs.internal.analytics.backfillTurnEventInternal, {
              accountId: "acct_phase5a_alice",
              conversationId: "cnv_exp_1",
              turnId: "trn_failed",
              sequence: 4,
              kind: "tool_result",
              text: "file content",
              toolId: "tool_res_2",
              toolName: "Read",
              toolArgs: "README.md",
              diff: "",
              failed: false,
              approvalStatus: "",
              compute: "sandbox",
              model: "gemini-4-neon",
              costMsat: 0,
              sourceDevice: "sandbox",
              workspace: "/workspace/openagents.com",
              usage: null,
              stopReason: "",
              createdMs: 5600
            })

            // Page 1 (limit 2): trn_done (5000), trn_failed (6000)
            const page1 = yield* c.query(
              refs.internal.analytics.exportCompletedTurnsInternal,
              { sinceMs: 0, limit: 2 }
            )
            expect(page1.hasMore).toBe(true)
            expect(page1.turns.map((t) => t.turnId)).toEqual(["trn_done", "trn_failed"])
            expect(page1.nextSinceMs).toBe(6000)

            const doneSummary = page1.turns[0]!
            expect(doneSummary.status).toBe("completed")
            expect(doneSummary.conversationTitle).toBe("Telemetry Conversation")
            expect(doneSummary.ttftMs).toBe(340)
            expect(doneSummary.decodeMs).toBe(2000)
            expect(doneSummary.toksPerSec).toBe(42)
            expect(doneSummary.toolCallCount).toBe(1)
            expect(doneSummary.eventCount).toBe(2)
            expect(doneSummary.durationMs).toBe(3000)

            const failedSummary = page1.turns[1]!
            expect(failedSummary.toolCallCount).toBe(2)
            expect(failedSummary.eventCount).toBe(2)

            // Page 2 (sinceMs = page1.nextSinceMs): trn_cancelled (7000)
            const page2 = yield* c.query(
              refs.internal.analytics.exportCompletedTurnsInternal,
              { sinceMs: page1.nextSinceMs, limit: 2 }
            )
            expect(page2.hasMore).toBe(false)
            expect(page2.turns.map((t) => [t.turnId, t.status])).toEqual([
              ["trn_cancelled", "cancelled"]
            ])
            expect(page2.nextSinceMs).toBe(7000)

            // Seed 3 desktop audit rows and verify ascending pagination
            for (const [idx, ts] of [
              [1, 1000],
              [2, 2000],
              [3, 3000]
            ] as const) {
              yield* c.mutation(refs.internal.analytics.backfillDesktopAuditInternal, {
                accountId: "acct_phase5a_alice",
                hostId: "host_mbp_001",
                grantId: "grt_1",
                execId: `exc_${idx}`,
                action: "exec_completed",
                command: `echo ${idx}`,
                cwd: "/Users/alice/work",
                outcome: "completed",
                refusalCode: "",
                exitCode: 0,
                durationMs: 10 * idx,
                createdMs: ts
              })
            }

            const aPage1 = yield* c.query(
              refs.internal.analytics.exportDesktopAuditInternal,
              { sinceMs: 0, limit: 2 }
            )
            expect(aPage1.hasMore).toBe(true)
            expect(aPage1.rows.map((r) => r.createdMs)).toEqual([1000, 2000])
            expect(aPage1.nextSinceMs).toBe(2000)

            const aPage2 = yield* c.query(
              refs.internal.analytics.exportDesktopAuditInternal,
              { sinceMs: aPage1.nextSinceMs, limit: 2 }
            )
            expect(aPage2.hasMore).toBe(false)
            expect(aPage2.rows.map((r) => r.createdMs)).toEqual([3000])
            expect(aPage2.nextSinceMs).toBe(3000)
          })
      )

      test.effect(
        "confect/http.ts internal projection & analytics routes enforce OA_CONVEX_INTERNAL_SECRET and execute end-to-end",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const prevSecret = process.env["OA_CONVEX_INTERNAL_SECRET"]
            const secret = "phase5a-test-internal-secret-value"
            process.env["OA_CONVEX_INTERNAL_SECRET"] = secret

            try {
              // Unauthorized requests rejected
              const unauthRes = yield* c.fetch("/internal/analytics/stats", {
                method: "GET"
              })
              expect(unauthRes.status).toBe(401)

              const wrongSecretRes = yield* c.fetch("/internal/projections/account-balance", {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  "x-oa-convex-secret": "wrong-secret"
                },
                body: JSON.stringify({})
              })
              expect(wrongSecretRes.status).toBe(401)

              // POST /internal/projections/account-balance (newer + stale regression guard)
              const balRes1 = yield* c.fetch("/internal/projections/account-balance", {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  "x-oa-convex-secret": secret
                },
                body: JSON.stringify({
                  accountId: "acct_phase5a_alice",
                  paidMsat: 120_000,
                  promoMicros: 5_000_000,
                  promoNearestExpiryMs: 1_900_000_000_000,
                  updatedMs: 5_000
                })
              })
              expect(balRes1.status).toBe(200)
              const balJson1 = (yield* Effect.promise(() => balRes1.json())) as Record<string, any>
              expect(balJson1["ok"]).toBe(true)
              expect(balJson1["balance"]["paidMsat"]).toBe(120_000)

              const balResStale = yield* c.fetch("/internal/projections/account-balance", {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  authorization: `Bearer ${secret}`
                },
                body: JSON.stringify({
                  accountId: "acct_phase5a_alice",
                  paidMsat: 1_000,
                  promoMicros: 0,
                  promoNearestExpiryMs: null,
                  updatedMs: 4_000
                })
              })
              expect(balResStale.status).toBe(200)
              const balJsonStale = (yield* Effect.promise(() => balResStale.json())) as Record<
                string,
                any
              >
              expect(balJsonStale["balance"]["paidMsat"]).toBe(120_000)
              expect(balJsonStale["balance"]["updatedMs"]).toBe(5_000)

              // POST /internal/projections/referral-stats
              const refRes = yield* c.fetch("/internal/projections/referral-stats", {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  "x-oa-convex-secret": secret
                },
                body: JSON.stringify({
                  accountId: "acct_phase5a_alice",
                  code: "OA-PHASE5A",
                  vanityHandle: "alice",
                  pendingCount: 3,
                  activatedCount: 2,
                  earnedMicros: 10_000_000,
                  kickbackMicros: 250_000,
                  updatedMs: 6_000
                })
              })
              expect(refRes.status).toBe(200)
              const refJson = (yield* Effect.promise(() => refRes.json())) as Record<string, any>
              expect(refJson["ok"]).toBe(true)
              expect(refJson["referralStats"]["code"]).toBe("OA-PHASE5A")
              expect(refJson["referralStats"]["vanityHandle"]).toBe("alice")

              // GET /internal/analytics/export-turns & /export-desktop-audit
              const turnsRes = yield* c.fetch(
                "/internal/analytics/export-turns?sinceMs=0&limit=50",
                {
                  method: "GET",
                  headers: { "x-oa-convex-secret": secret }
                }
              )
              expect(turnsRes.status).toBe(200)
              const turnsJson = (yield* Effect.promise(() => turnsRes.json())) as Record<
                string,
                any
              >
              expect(turnsJson["ok"]).toBe(true)
              expect(Array.isArray(turnsJson["turns"])).toBe(true)

              const auditRes = yield* c.fetch(
                "/internal/analytics/export-desktop-audit?sinceMs=0&limit=50",
                {
                  method: "GET",
                  headers: { "x-oa-convex-secret": secret }
                }
              )
              expect(auditRes.status).toBe(200)
              const auditJson = (yield* Effect.promise(() => auditRes.json())) as Record<
                string,
                any
              >
              expect(auditJson["ok"]).toBe(true)
              expect(Array.isArray(auditJson["rows"])).toBe(true)

              // GET /internal/analytics/stats returns restore_errors: 0 & live counts
              const statsRes = yield* c.fetch("/internal/analytics/stats", {
                method: "GET",
                headers: { "x-oa-convex-secret": secret }
              })
              expect(statsRes.status).toBe(200)
              const statsJson = (yield* Effect.promise(() => statsRes.json())) as Record<
                string,
                any
              >
              expect(statsJson["ok"]).toBe(true)
              expect(statsJson["restore_errors"]).toBe(0)
              expect(statsJson["counts"]["accountBalances"]).toBe(1)
              expect(statsJson["counts"]["referralStats"]).toBe(1)

              // GET /health remains public
              const healthRes = yield* c.fetch("/health", { method: "GET" })
              expect(healthRes.status).toBe(200)
            } finally {
              if (prevSecret === undefined) delete process.env["OA_CONVEX_INTERNAL_SECRET"]
              else process.env["OA_CONVEX_INTERNAL_SECRET"] = prevSecret
            }
          })
      )
    }
  )

  it.effect(
    "Retired Postgres runtime: layerFromEnv selects 'convex' with Convex env and 'memory' otherwise even when DATABASE_URL is set",
    () =>
      Effect.gen(function*() {
        const saved = {
          CONVEX_URL: process.env["CONVEX_URL"],
          OA_CONVEX_URL: process.env["OA_CONVEX_URL"],
          CONVEX_DEPLOY_KEY: process.env["CONVEX_DEPLOY_KEY"],
          OA_CONVEX_DEPLOY_KEY: process.env["OA_CONVEX_DEPLOY_KEY"],
          DATABASE_URL: process.env["DATABASE_URL"],
          POSTGRES_URL: process.env["POSTGRES_URL"],
          OA_DATABASE_URL: process.env["OA_DATABASE_URL"]
        }

        const readModes = () =>
          Effect.gen(function*() {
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
              )
            )
          )

        try {
          // Case 1: Only legacy DATABASE_URL / POSTGRES_URL present -> MUST select memory (zero Postgres fallback)
          delete process.env["CONVEX_URL"]
          delete process.env["OA_CONVEX_URL"]
          delete process.env["CONVEX_DEPLOY_KEY"]
          delete process.env["OA_CONVEX_DEPLOY_KEY"]
          process.env["DATABASE_URL"] = "postgresql://user:pass@neon.example/db"
          process.env["POSTGRES_URL"] = "postgresql://user:pass@neon.example/db"
          process.env["OA_DATABASE_URL"] = "postgresql://user:pass@neon.example/db"

          const memoryModes = yield* readModes()
          assert.strictEqual(memoryModes.eventMode, "memory")
          assert.strictEqual(memoryModes.envMode, "memory")
          assert.strictEqual(memoryModes.ghMode, "memory")
          assert.strictEqual(memoryModes.desktopMode, "memory")
          assert.strictEqual(memoryModes.storageMode, "memory")

          // Case 2: Convex env present -> selects convex
          process.env["CONVEX_URL"] = "https://convex.openagents.com"
          process.env["CONVEX_DEPLOY_KEY"] = "prod:test_deploy_key"

          const convexModes = yield* readModes()
          assert.strictEqual(convexModes.eventMode, "convex")
          assert.strictEqual(convexModes.envMode, "convex")
          assert.strictEqual(convexModes.ghMode, "convex")
          assert.strictEqual(convexModes.desktopMode, "convex")
          assert.strictEqual(convexModes.storageMode, "convex")
        } finally {
          for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k]
            else process.env[k] = v
          }
        }
      })
  )

  it("all present Phase 5A data/ops CLIs and restore drill script pass strict syntax checks", () => {
    const mjsScripts = [
      path.join(REPO_ROOT, "scripts/migrate-neon-to-convex.mjs"),
      path.join(REPO_ROOT, "scripts/export-convex-analytics.mjs"),
      path.join(REPO_ROOT, "scripts/sync-oa-analytics-to-convex.mjs")
    ]
    for (const scriptPath of mjsScripts) {
      if (!fs.existsSync(scriptPath)) continue
      execFileSync(process.execPath, ["--check", scriptPath], { stdio: "pipe" })
      const helpOut = execFileSync(process.execPath, [scriptPath, "--help"], {
        encoding: "utf8",
        stdio: "pipe"
      })
      expect(helpOut).toContain("Usage:")
    }

    const restoreDrillScript = path.join(REPO_ROOT, "deploy/convex/restore-drill-staging.sh")
    if (fs.existsSync(restoreDrillScript)) {
      execFileSync("bash", ["-n", restoreDrillScript], { stdio: "pipe" })
    }
  })
})
