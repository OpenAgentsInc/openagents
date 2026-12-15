import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { TestConfect as TestConfect_ } from "@confect/test"
import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import { RSI_PROMOTION_RECEIPT_SCHEMA_ID } from "@openagentsinc/shared/rsi-service.ts"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import {
  deriveConversationRsiLoopSnapshot,
  getConvexRsiLoopSnapshot,
  resetRsiClientLoopOverrides,
  syncConvexRsiLoopsToClientStore
} from "../client/components/rsiSidebarBridge.ts"
import {
  type ActionCallerContext,
  ActionInvokeService
} from "../server/ActionInvokeService.ts"
import { Auth } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { type ConvexAdminClientApi } from "../server/ConvexAdminClient.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { DogfoodSystemsService } from "../server/DogfoodSystemsService.ts"
import { InteractionService } from "../server/InteractionService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { RsiBenchmarkSynthesizer } from "../server/RsiBenchmarkSynthesizer.ts"
import {
  makeConvexRsiConvexControlStore,
  RsiConvexControlStore,
  type RsiConvexControlStoreApi
} from "../server/RsiConvexControlStore.ts"
import { RsiLoopService } from "../server/RsiLoopService.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeSqliteSubstratePersistence } from "../server/substrateSqliteStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceDatabaseService } from "../server/WorkspaceDatabaseService.ts"
import { WorkspaceFunctionService } from "../server/WorkspaceFunctionService.ts"
import { WorkspaceKnowledgeAndTelemetryService } from "../server/WorkspaceKnowledgeAndTelemetryService.ts"
import { WorkspaceMachineService } from "../server/WorkspaceMachineService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { WorkspaceWebsiteService } from "../server/WorkspaceWebsiteService.ts"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const confectModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const testConfectLayer = TestConfect_.layer(
  confectSchema,
  convexSchema,
  confectModules
)

const FORBIDDEN_CRYPTO_UI_TERMS = /\b(sats|satoshis|bitcoin|lightning|lnurl|bolt11|wallet)\b/i

const aliceCaller: ActionCallerContext = {
  accountId: "acct_alice",
  kind: "person",
  label: "Alice",
  email: "alice@openagents.com",
  sessionId: "ses_alice_w5",
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin: "http://127.0.0.1"
}

const makeTestConfectAdminAdapter = (
  confect: Context.Service.Shape<typeof TestConfect>
): ConvexAdminClientApi => ({
  url: "https://convex.test.local",
  query: <T = unknown>(pathName: string, args: Record<string, unknown> = {}) => {
    switch (pathName) {
      case "rsi:getRsiLoopInternal":
        return confect
          .query(refs.internal.rsi.getRsiLoopInternal, args as never)
          .pipe(Effect.orDie) as unknown as Effect.Effect<T, never>
      case "rsi:listRsiLoopsInternal":
        return confect
          .query(refs.internal.rsi.listRsiLoopsInternal, args as never)
          .pipe(Effect.orDie) as unknown as Effect.Effect<T, never>
      default:
        return Effect.die(`Unexpected query path in test adapter: ${pathName}`)
    }
  },
  mutation: <T = unknown>(pathName: string, args: Record<string, unknown> = {}) => {
    switch (pathName) {
      case "rsi:upsertRsiLoop":
        return confect
          .mutation(refs.internal.rsi.upsertRsiLoop, args as never)
          .pipe(Effect.orDie) as unknown as Effect.Effect<T, never>
      case "rsi:recordRsiPromotion":
        return confect
          .mutation(refs.internal.rsi.recordRsiPromotion, args as never)
          .pipe(Effect.orDie) as unknown as Effect.Effect<T, never>
      default:
        return Effect.die(`Unexpected mutation path in test adapter: ${pathName}`)
    }
  },
  action: () => Effect.die("Unexpected action call in test adapter"),
  watchDesktopExec: () => Effect.succeed(null)
})

const makeIsolatedRsiReplica = async (
  convexControlStore: RsiConvexControlStoreApi,
  label: string
) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `oa-rsi-w5-${label}-`))
  const persistence = makeSqliteSubstratePersistence({
    dbPath: path.join(tmpDir, "substrate.sqlite")
  })
  const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
  if (creditLedger.grantCredits) {
    await Effect.runPromise(
      creditLedger.grantCredits({
        accountId: "acct_alice",
        grantId: `grant_${label}`,
        amountMicros: 30_000_000,
        expiresAtMs: 4_102_444_800_000,
        grantType: "topup",
        reason: "Test Credits"
      })
    )
  }

  const actionInvoke = ActionInvokeService.makeMemory({ persistence })
  const governance = WorkloadGovernanceService.makeMemory({ actionInvoke, persistence })
  const substrate = AutonomousSubstrateService.makeMemory({
    actionInvoke,
    creditLedger,
    persistence
  })
  WorkspaceDatabaseService.makeMemory({
    actionInvoke,
    storageRoot: path.join(tmpDir, "dbs"),
    persistence
  })
  WorkspaceFunctionService.makeMemory({
    actionInvoke,
    workloadGovernance: governance,
    autonomousSubstrate: substrate,
    persistence
  })
  const machineSvc = WorkspaceMachineService.makeMemory({
    actionInvoke,
    storageRoot: path.join(tmpDir, "machines"),
    persistence
  })
  const websiteSvc = WorkspaceWebsiteService.makeMemory({
    actionInvoke,
    machineService: machineSvc,
    persistence
  })
  WorkspaceKnowledgeAndTelemetryService.makeMemory({ actionInvoke, persistence })

  const auth = Auth.make({
    mode: "required",
    sessionSecret: `rsi-w5-secret-${label}-0123456789abcdef`,
    apiTokens: new Map(),
    defaultDevAccount: "acct_dev"
  })
  const storeLayer = Layer.mergeAll(SessionEventStore.layerMemory, TeamProjectStore.layerMemory)
  const wsStoreLayer = ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(storeLayer))
  const baseControl = SessionHub.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        wsStoreLayer,
        Layer.succeed(Auth, auth),
        Layer.succeed(ActionInvokeService, actionInvoke),
        Layer.succeed(AutonomousSubstrateService, substrate),
        Layer.succeed(WorkspaceMachineService, machineSvc),
        Layer.succeed(WorkspaceWebsiteService, websiteSvc),
        Layer.succeed(CreditLedgerService, creditLedger),
        WorkerBackend.layerUnattached(),
        DesktopHostHub.layerMemory,
        WorkspaceService.layerFromEnv
      )
    )
  )
  const interactionLayer = InteractionService.layerMemory().pipe(Layer.provideMerge(baseControl))
  const builtCtx = await Effect.runPromise(Effect.scoped(Layer.build(interactionLayer)))
  const interactionSvc = Context.get(builtCtx, InteractionService)
  DogfoodSystemsService.makeMemory({
    actionInvoke,
    autonomousSubstrate: substrate,
    interactionService: interactionSvc,
    persistence
  })

  const synthCtx = await Effect.runPromise(
    Effect.scoped(Layer.build(RsiBenchmarkSynthesizer.Live.pipe(Layer.provide(NodePersistenceLayer))))
  )
  const benchmarkSynthesizer = Context.get(synthCtx, RsiBenchmarkSynthesizer)

  const rsiLoopLayer = RsiLoopService.layerFromEnv.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ActionInvokeService, actionInvoke),
        Layer.succeed(RsiBenchmarkSynthesizer, benchmarkSynthesizer),
        Layer.succeed(CreditLedgerService, creditLedger),
        Layer.succeed(RsiConvexControlStore, convexControlStore)
      )
    )
  )
  const rsiCtx = await Effect.runPromise(Effect.scoped(Layer.build(rsiLoopLayer)))
  const rsiService = Context.get(rsiCtx, RsiLoopService)

  const invoke = (
    caller: ActionCallerContext,
    action: string,
    scope: "account" | "project",
    scopeId: string,
    input: Readonly<Record<string, unknown>> = {}
  ) =>
    Effect.runPromise(
      actionInvoke.invoke({
        caller,
        request: { action, scope, scope_id: scopeId, input, options: { version: 1 } }
      })
    ).then((env) => env.result as Readonly<Record<string, unknown>>)

  return {
    tmpDir,
    rsiService,
    invoke,
    cleanup: () => {
      persistence.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }
}

describe("RSI-W5 Convex Control Store & Reactive Sidebar Bridge (#14719)", () => {
  it.effect(
    "enforces multi-tenant visibility in Confect rsiLoops & rsiPromotions queries and projects USD-only sidebar snapshots",
    () =>
      Effect.gen(function* () {
        resetRsiClientLoopOverrides()
        const confect = yield* TestConfect
        const now = 1_765_000_000_000
        const sha = "a".repeat(64)

        // Create a team project owned by acct_alice, with acct_bob as team member, and acct_mallory as outsider
        const alice = confect.withIdentity({
          subject: "acct_alice",
          issuer: "https://openagents.com",
          tokenIdentifier: "https://openagents.com|acct_alice",
          email: "alice@openagents.com"
        })
        const bob = confect.withIdentity({
          subject: "acct_bob",
          issuer: "https://openagents.com",
          tokenIdentifier: "https://openagents.com|acct_bob",
          email: "bob@openagents.com"
        })
        const mallory = confect.withIdentity({
          subject: "acct_mallory",
          issuer: "https://openagents.com",
          tokenIdentifier: "https://openagents.com|acct_mallory",
          email: "mallory@openagents.com"
        })

        const createdTeam = yield* alice.mutation(refs.public.teams.create, {
          name: "Psionic RSI Team",
          description: "Psionic RSI Team"
        })
        const teamId = createdTeam.id
        const inviteRes = yield* alice.mutation(refs.public.teams.inviteMember, {
          teamId,
          email: "bob@openagents.com",
          role: "member"
        })
        if (inviteRes.invitation) {
          yield* bob.mutation(refs.public.teams.acceptInvitation, {
            inviteId: inviteRes.invitation.id
          })
        }
        const createdProject = yield* alice.mutation(refs.public.projects.upsert, {
          teamId,
          name: "DQ4A Support Router",
          slug: "dq4a-support-router"
        })

        yield* confect.mutation(refs.internal.rsi.upsertRsiLoop, {
          loopId: "rsi_team_loop_1",
          projectId: createdProject.projectId,
          teamId,
          ownerAccountId: "acct_alice",
          slug: "dq4a-router",
          systemTag: "rsi:dq4a-router",
          title: "DQ4A Support Router Loop",
          goalStatement: "Improve pass rate on customer routing.",
          targetKind: "support_ops",
          allowedLevers: ["L-A_prompt_context", "L-F_sovereign_lora"],
          promotionMode: "draft_pr_human_merge",
          confidentialityTier: "confidential_silicon",
          benchmark: {
            benchmarkId: "bench_dq4a_1",
            scaffoldId: "t3.support.v1",
            direction: "maximize",
            unitLabel: "pass rate",
            casesSha256: sha,
            scorerSha256: sha,
            policySha256: sha,
            devCaseCount: 24,
            canaryCaseCount: 8,
            confirmCaseCount: 24,
            vaultCaseCount: 12,
            confirmTrialsPerCase: 1,
            maxRepeatabilityCvBps: 500,
            forbiddenPathGlobs: ["tests/**"]
          },
          budget: {
            systemTag: "rsi:dq4a-router",
            monthlyCapUsdMicros: 50_000_000,
            minAccountFloorUsdMicros: 5_000_000,
            maxExperimentUsdMicros: 2_000_000,
            maxConsecutiveFailures: 5
          },
          baselineScoreBps: 6200,
          championScoreBps: 7450,
          championArtifactRef: "https://github.com/acme/router/pull/142",
          status: "active",
          periodSpendUsdMicros: 1_850_000,
          totalPromotions: 1,
          totalExperiments: 3,
          highGapStreak: 0,
          activeExperimentId: "exp_dq4a_4",
          activeRung: "rung_3_confirm_abba",
          revision: 4,
          createdAtMs: now,
          updatedAtMs: now + 5_000
        })

        yield* confect.mutation(refs.internal.rsi.recordRsiPromotion, {
          promotionId: "promo_dq4a_1",
          loopId: "rsi_team_loop_1",
          experimentId: "exp_dq4a_3",
          lever: "L-A_prompt_context",
          baselineScoreBps: 6200,
          previousChampionBps: 6200,
          newChampionBps: 7450,
          confirmDeltaBps: 1250,
          pMcNemar: 0.008,
          spentUsdMicros: 620_000,
          marginalRoiMicrosPerBps: 496,
          artifactRef: "https://github.com/acme/router/pull/142",
          createdAtMs: now + 4_000
        })

        // Owner Alice sees it by account & project
        const aliceAccountState = yield* alice.query(refs.public.rsi.listRsiLoopsByAccount, {})
        expect(aliceAccountState.loops).toHaveLength(1)
        expect(aliceAccountState.promotions).toHaveLength(1)

        // Team member Bob can read the shared project's loop & promotions
        const bobProjectState = yield* bob.query(refs.public.rsi.listRsiLoopsByProject, {
          projectId: createdProject.projectId
        })
        expect(bobProjectState?.loops).toHaveLength(1)
        expect(bobProjectState?.promotions).toHaveLength(1)

        const bobSingle = yield* bob.query(refs.public.rsi.getRsiLoopByIdOrSlug, {
          loopIdOrSlug: "dq4a-router",
          projectId: createdProject.projectId
        })
        expect(bobSingle?.loop.loopId).toBe("rsi_team_loop_1")

        // Non-member Mallory is denied across all public queries
        const malloryProjectState = yield* mallory.query(refs.public.rsi.listRsiLoopsByProject, {
          projectId: createdProject.projectId
        })
        expect(malloryProjectState).toBeNull()
        const mallorySingle = yield* mallory.query(refs.public.rsi.getRsiLoopByIdOrSlug, {
          loopIdOrSlug: "rsi_team_loop_1"
        })
        expect(mallorySingle).toBeNull()
        const malloryPromos = yield* mallory.query(refs.public.rsi.listRsiPromotionsByLoop, {
          loopId: "rsi_team_loop_1"
        })
        expect(malloryPromos).toHaveLength(0)

        // Reactive sidebar bridge projection (USD-only, zero crypto terms)
        const projected = syncConvexRsiLoopsToClientStore(aliceAccountState)
        expect(projected).toHaveLength(1)
        const sidebarSnap = deriveConversationRsiLoopSnapshot({
          rsiLoop: getConvexRsiLoopSnapshot("rsi_team_loop_1") ?? null,
          includeClientStore: true
        })
        expect(sidebarSnap).not.toBeNull()
        expect(sidebarSnap?.baselineFormatted).toBe("62% pass rate")
        expect(sidebarSnap?.championFormatted).toBe("74.5% pass rate")
        expect(sidebarSnap?.deltaFormatted).toBe("+12.5%")
        expect(sidebarSnap?.activeShift).toEqual({
          rungLabel: "Rung 3 Blind Judge",
          experimentId: "exp_dq4a_4"
        })
        expect(sidebarSnap?.spentUsdMicros).toBe(1_850_000)
        expect(sidebarSnap?.monthlyCapUsdMicros).toBe(50_000_000)
        expect(sidebarSnap?.promotedOutputs[0]?.prNumber).toBe(142)
        expect(JSON.stringify(sidebarSnap)).not.toMatch(FORBIDDEN_CRYPTO_UI_TERMS)
      }).pipe(Effect.provide(testConfectLayer))
  )

  it.effect(
    "mirrors RsiLoopService lifecycle & promotions on Replica #1 and hydrates stateless Replica #2 via TestConfect",
    () =>
      Effect.gen(function* () {
        const confect = yield* TestConfect
        const adminClient = makeTestConfectAdminAdapter(confect)
        const convexStore = makeConvexRsiConvexControlStore(adminClient)

        const replica1 = yield* Effect.promise(() =>
          makeIsolatedRsiReplica(convexStore, "replica1")
        )
        const replica2 = yield* Effect.promise(() =>
          makeIsolatedRsiReplica(convexStore, "replica2")
        )

        yield* Effect.ensuring(
          Effect.gen(function* () {
            const tmpBenchDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-w5-bench-"))
            const scorerPath = path.join(tmpBenchDir, "score.mjs")
            fs.writeFileSync(
              scorerPath,
              [
                'import fs from "node:fs";',
                'const stdinText = fs.readFileSync(0, "utf8").trim();',
                "const req = stdinText ? JSON.parse(stdinText) : {};",
                'if (req.probeMode === "null_probe") {',
                '  process.stdout.write(JSON.stringify({ schema: "openagents.rsi.score.v1", passed: false, score_bps: 0, golden_regressed: false, harness_errors: 0 }) + "\\n");',
                "  process.exit(1);",
                "}",
                'process.stdout.write(JSON.stringify({ schema: "openagents.rsi.score.v1", passed: true, score_bps: 7000, golden_regressed: false, harness_errors: 0 }) + "\\n");'
              ].join("\n"),
              "utf8"
            )

            const cases = Array.from({ length: 18 }, (_, idx) => ({
              case_id: `case_${idx + 1}`,
              category: idx % 2 === 0 ? "routing" : "billing",
              prompt: `Evaluate customer request #${idx + 1}`,
              candidate_input: { requestId: idx + 1 },
              verifier_ground_truth: { expected: idx + 1 }
            }))

            try {
              const synthRes = yield* Effect.promise(() =>
                replica1.invoke(
                  aliceCaller,
                  "openagents.rsi.synthesize_benchmark",
                  "account",
                  "acct_alice",
                  {
                    template: "T6_custom_scorer",
                    slug: "multi-replica-loop",
                    scorer_kind: "command",
                    executable: process.execPath,
                    args: [scorerPath],
                    direction: "maximize",
                    unit_label: "Pass@1 (%)",
                    confirm_trials_per_case: 1,
                    forbidden_path_globs: ["**/score.mjs"],
                    cases
                  }
                )
              )
              const benchmarkId = String(synthRes["benchmark_id"])

              const createdRes = yield* Effect.promise(() =>
                replica1.invoke(aliceCaller, "openagents.rsi.create_loop", "account", "acct_alice", {
                  slug: "multi-replica-loop",
                  title: "Multi-Replica Durable RSI Loop",
                  benchmark_id: benchmarkId,
                  monthly_cap_usd_micros: 40_000_000
                })
              )
              const loopObj = createdRes["loop"] as { readonly loopId: string }
              const loopId = loopObj.loopId

              yield* Effect.promise(() =>
                replica1.invoke(aliceCaller, "openagents.rsi.calibrate", "account", "acct_alice", {
                  loop_id: loopId,
                  calibration_trials: 2,
                  calibration_usd_micros: 80_000
                })
              )
              yield* Effect.promise(() =>
                replica1.invoke(aliceCaller, "openagents.rsi.start", "account", "acct_alice", {
                  loop_id: loopId,
                  rrule: "FREQ=MINUTELY;INTERVAL=10"
                })
              )

              // Append a verified promotion on Replica #1 and mirror it to Convex
              const rec1 = yield* replica1.rsiService.getLoopRecordInternal(
                "account",
                "acct_alice",
                loopId
              )
              expect(rec1).not.toBeNull()
              if (rec1) {
                rec1.promotions.push({
                  schema: RSI_PROMOTION_RECEIPT_SCHEMA_ID,
                  promotionId: "promo_replica1_win",
                  loopId,
                  claimId: "claim_replica1_1",
                  lever: "L-A_prompt_context",
                  promotionMode: rec1.spec.promotionMode,
                  admitted: true,
                  reason: "promoted",
                  previousScoreBps: 7000,
                  newChampionScoreBps: 8400,
                  confirmDeltaBps: 1400,
                  devDeltaBps: 1500,
                  generalizationGapBps: 100,
                  rescuesN01: 6,
                  regressionsN10: 0,
                  pMcNemarOneSided: 0.015625,
                  bootstrapLow95Bps: 800,
                  bootstrapHigh95Bps: 2000,
                  efficiencyGainBps: 150,
                  spentUsdMicros: 450_000,
                  costPerBasisPointMicros: 321,
                  promotedArtifactRef: "https://github.com/acme/repo/pull/88",
                  createdAtMs: 1_765_000_100_000
                })
                rec1.totalPromotions = 1
                rec1.totalExperiments = 1
                rec1.periodSpendUsdMicros += 450_000
                rec1.spec = {
                  ...rec1.spec,
                  championScoreBps: 8400,
                  championArtifactRef: "https://github.com/acme/repo/pull/88",
                  revision: rec1.spec.revision + 1,
                  updatedAtMs: rec1.spec.updatedAtMs + 1000
                }
                yield* convexStore.upsertLoop(rec1.spec, {
                  periodSpendUsdMicros: rec1.periodSpendUsdMicros,
                  totalPromotions: rec1.totalPromotions,
                  totalExperiments: rec1.totalExperiments,
                  highGapStreak: rec1.highGapStreak,
                  activeExperimentId: null,
                  activeRung: null
                })
                yield* convexStore.recordPromotion(rec1.spec, rec1.promotions[0]!)
              }

              // Replica #2 (completely empty SQLite DB!) hydrates loop, spend, and promotions from TestConfect
              const statusOnReplica2 = yield* Effect.promise(() =>
                replica2.invoke(aliceCaller, "openagents.rsi.status", "account", "acct_alice", {
                  loop_id: loopId
                })
              )
              const hydratedLoop = statusOnReplica2["loop"] as {
                readonly loopId: string
                readonly status: string
                readonly championScoreBps: number | null
              }
              expect(hydratedLoop.loopId).toBe(loopId)
              expect(hydratedLoop.status).toBe("active")
              expect(hydratedLoop.championScoreBps).toBe(8400)
              expect(statusOnReplica2["promotions_count"]).toBe(1)
              expect(
                (statusOnReplica2["recent_promotions"] as ReadonlyArray<unknown>).length
              ).toBe(1)

              // Pause on Replica #2 -> persists back to TestConfect!
              yield* Effect.promise(() =>
                replica2.invoke(aliceCaller, "openagents.rsi.pause", "account", "acct_alice", {
                  loop_id: loopId
                })
              )
              const confectAfterPause = yield* confect.query(refs.internal.rsi.getRsiLoopInternal, {
                loopIdOrSlug: loopId
              })
              expect(confectAfterPause?.loop.status).toBe("paused_user")
              expect(confectAfterPause?.promotions).toHaveLength(1)
            } finally {
              fs.rmSync(tmpBenchDir, { recursive: true, force: true })
            }
          }),
          Effect.sync(() => {
            replica1.cleanup()
            replica2.cleanup()
          })
        )
      }).pipe(Effect.provide(testConfectLayer))
  )
})
