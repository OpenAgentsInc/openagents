/**
 * End-to-End `@effect/vitest` Suite for RSI Phase R4 (`#14590`):
 * `RsiLoopService`, `openagents.rsi.*@v1` Uniform Action Bus, Sealed `403` Holdouts,
 * SPRT Bailout, Two-Hop Release Refinery Promotion, 4-Tripwire USD Cutoffs + Top-Up Auto-Resume,
 * Confect Table Schemas, and Internal Dogfood Bootstrap.
 */
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { makeMemoryFileSystem } from "@openagentsinc/shared/node/effect-filesystem.ts"
import {
  decodeRsiCalibrationReceiptJsonOption,
  decodeRsiPromotionReceiptJsonOption,
  RSI_CALIBRATION_SCHEMA_ID,
  RSI_PROMOTION_RECEIPT_SCHEMA_ID,
  RSI_SCORE_SCHEMA_ID
} from "@openagentsinc/shared/rsi-service.ts"
import convexSchema from "../../confect/_generated/convexSchema"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { DogfoodSystemsService } from "../server/DogfoodSystemsService.ts"
import { InteractionService } from "../server/InteractionService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { AutonomousSubstrateRoutes } from "../server/routes/autonomousSubstrateRoutes.ts"
import { RsiBenchmarkSynthesizer } from "../server/RsiBenchmarkSynthesizer.ts"
import { RsiLoopService } from "../server/RsiLoopService.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeSubstrateSchedulerDaemon } from "../server/SubstrateSchedulerDaemon.ts"
import { makeSqliteSubstratePersistence } from "../server/substrateSqliteStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceDatabaseService } from "../server/WorkspaceDatabaseService.ts"
import { WorkspaceFunctionService } from "../server/WorkspaceFunctionService.ts"
import { WorkspaceKnowledgeAndTelemetryService } from "../server/WorkspaceKnowledgeAndTelemetryService.ts"
import { WorkspaceMachineService } from "../server/WorkspaceMachineService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { WorkspaceWebsiteService } from "../server/WorkspaceWebsiteService.ts"

const FORBIDDEN_CRYPTO_UI_TERMS = /\b(sats|satoshis|bitcoin|lightning|lnurl|bolt11|wallet)\b/i

const makeFullRsiTestHarness = async (opts?: {
  readonly initialCreditMicros?: number | undefined
  readonly enforceBalance?: boolean | undefined
}) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-r4-test-"))
  const sqlitePath = path.join(tmpDir, "substrate.sqlite")
  const secret = "rsi-phase-r4-session-secret-0123456789!"

  const persistence = makeSqliteSubstratePersistence({ dbPath: sqlitePath })
  const creditLedger = CreditLedgerService.makeMemory({
    enforceBalance: opts?.enforceBalance ?? true
  })
  if ((opts?.initialCreditMicros ?? 50_000_000) > 0 && creditLedger.grantCredits) {
    await Effect.runPromise(
      creditLedger.grantCredits({
        accountId: "acct_alice",
        grantId: "grant_initial_alice",
        amountMicros: opts?.initialCreditMicros ?? 50_000_000,
        expiresAtMs: 4_102_444_800_000,
        grantType: "topup",
        reason: "Initial Cloud USD Credits"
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
  const workspaceFunctions = WorkspaceFunctionService.makeMemory({
    actionInvoke,
    workloadGovernance: governance,
    autonomousSubstrate: substrate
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
    sessionSecret: secret,
    apiTokens: new Map(),
    defaultDevAccount: "acct_dev"
  })

  const storeLayer = Layer.mergeAll(
    SessionEventStore.layerMemory,
    TeamProjectStore.layerMemory
  )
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
  const teamProjects = Context.get(builtCtx, TeamProjectStore)

  const createdProj = await Effect.runPromise(
    teamProjects.upsertProject("acct_alice", {
      name: "Acme Checkout Service",
      githubRepo: "acme/checkout-service"
    })
  )
  const projectId = createdProj.id

  const dogfoodSystems = DogfoodSystemsService.makeMemory({
    actionInvoke,
    autonomousSubstrate: substrate,
    interactionService: interactionSvc,
    persistence
  })

  const memFs = makeMemoryFileSystem()
  const synthLayer = RsiBenchmarkSynthesizer.makeLayer().pipe(Layer.provide(memFs.layer))
  const synthCtx = await Effect.runPromise(Effect.scoped(Layer.build(synthLayer)))
  const benchmarkSynthesizer = Context.get(synthCtx, RsiBenchmarkSynthesizer)

  const rsiLoopLayer = RsiLoopService.layerFromEnv.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ActionInvokeService, actionInvoke),
        Layer.succeed(RsiBenchmarkSynthesizer, benchmarkSynthesizer),
        Layer.succeed(CreditLedgerService, creditLedger)
      )
    )
  )
  const rsiCtx = await Effect.runPromise(Effect.scoped(Layer.build(rsiLoopLayer)))
  const rsiService = Context.get(rsiCtx, RsiLoopService)

  const schedulerDaemon = await Effect.runPromise(
    makeSubstrateSchedulerDaemon({
      config: {
        enabled: true,
        tickIntervalMs: 1_000,
        maxBackoffMs: 10_000,
        leaseTtlMs: 30_000,
        jitterBps: 0,
        maxConsecutiveFailures: 3,
        holderId: "sched_rsi_test_leader",
        leaseKey: "substrate_scheduler_primary",
        fleetProbeEnabled: false,
        slackSupportBridgeEnabled: false
      },
      actionInvoke,
      autonomousSubstrate: substrate,
      workspaceFunctions,
      workspaceMachines: machineSvc,
      dogfoodSystems,
      persistence
    })
  )

  const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(interactionLayer))
  const serverLayer = Layer.mergeAll(
    ActionInvokeRoutes,
    AutonomousSubstrateRoutes,
    HttpServer.layerServices
  ).pipe(
    Layer.provide(Layer.mergeAll(interactionLayer, bridgeLayer)),
    Layer.provide(HttpServer.layerServices)
  )

  const { handler, dispose } = HttpRouter.toWebHandler(serverLayer)
  const server = http.createServer(async (req, res) => {
    const chunks: Array<Buffer> = []
    for await (const c of req) chunks.push(Buffer.from(c))
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
    const addr = server.address() as { port: number }
    const init: RequestInit = {
      method: req.method ?? "GET",
      headers: req.headers as Record<string, string>,
      ...(req.method !== "GET" && req.method !== "HEAD" && body !== undefined
        ? { body: new Uint8Array(body) }
        : {})
    }
    const webRes = await handler(
      new Request(`http://127.0.0.1:${addr.port}${req.url || "/"}`, init)
    )
    res.statusCode = webRes.status
    webRes.headers.forEach((v, k) => res.setHeader(k, v))
    res.end(Buffer.from(await webRes.arrayBuffer()))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`

  const aliceToken = signSessionToken(
    { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
    secret
  )

  const invokeHttp = async (
    bearer: string,
    action: string,
    input: Record<string, unknown> = {},
    idempotencyKey?: string
  ) => {
    const r = await fetch(`${origin}/api/v1/invoke`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        action,
        scope: "project",
        scope_id: projectId,
        input,
        options: {
          version: 1,
          ...(idempotencyKey !== undefined ? { idempotency_key: idempotencyKey } : {})
        }
      }),
      signal: AbortSignal.timeout(15_000)
    })
    return {
      status: r.status,
      body: (await r.json()) as Record<string, any>
    }
  }

  const cleanup = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await dispose()
    persistence.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  return {
    origin,
    projectId,
    aliceToken,
    creditLedger,
    rsiService,
    schedulerDaemon,
    invokeHttp,
    cleanup
  }
}

describe("RSI Phase R4 (#14590): Confect Schemas, RsiLoopService, Sealed 403 Holdouts, SPRT, Refinery & USD Cutoffs", () => {
  it("registers additive Confect tables rsiLoops and rsiPromotions with required indexes in convexSchema", () => {
    const tables = (convexSchema as unknown as { tables: Record<string, any> }).tables
    expect(tables["rsiLoops"]).toBeDefined()
    expect(tables["rsiPromotions"]).toBeDefined()

    const loopIndexes = (tables["rsiLoops"].indexes as Array<{ indexDescriptor: string }>).map(
      (idx) => idx.indexDescriptor
    )
    expect(loopIndexes).toEqual(
      expect.arrayContaining([
        "by_loopId",
        "by_project_status",
        "by_account_status",
        "by_systemTag"
      ])
    )

    const promoIndexes = (
      tables["rsiPromotions"].indexes as Array<{ indexDescriptor: string }>
    ).map((idx) => idx.indexDescriptor)
    expect(promoIndexes).toEqual(
      expect.arrayContaining(["by_promotionId", "by_loop_created"])
    )
  })

  it.live(
    "executes full RSI lifecycle: T1 & T6 synthesis -> 403/200 sealed Confirm holdouts -> Null-probe rejection & live subprocess calibration -> SPRT early futility bailout + 409 dead-end dedupe + kb.search -> Rung 0..3 Confirm win + Two-Hop Refinery promotion",
    () =>
      Effect.promise(async () => {
        const h = await makeFullRsiTestHarness({ initialCreditMicros: 50_000_000 })
        try {
          // 1a. Synthesize T1_repo_performance benchmark
          const synthT1 = await h.invokeHttp(
            h.aliceToken,
            "openagents.rsi.synthesize_benchmark",
            {
              template: "T1_repo_performance",
              slug: "checkout-p95",
              repo_slug: "acme/checkout-service",
              golden_test_cmd: "pnpm test",
              bench_cmd: "pnpm bench:json",
              direction: "minimize",
              unit_label: "p95_ms",
              workload_count: 15
            },
            "idemp_synth_t1"
          )
          expect(synthT1.status).toBe(200)
          expect(synthT1.body.result.benchmark_id).toMatch(/^rsib_/)
          expect(synthT1.body.result.splits.dev_path).toBe(
            "/workspace/rsi/checkout-p95/splits/dev.json"
          )
          expect(synthT1.body.result.splits.confirm_path).toBe(
            "/workspace/rsi/checkout-p95/splits/confirm.json"
          )
          expect(synthT1.body.result.splits.vault_path).toBe(
            "/workspace/rsi/checkout-p95/splits/vault.json"
          )

          // 1b. Synthesize T6_custom_scorer with a real Node subprocess scorer emitting openagents.rsi.score.v1
          const realNodeScorerScript = [
            'let raw = "";',
            'process.stdin.setEncoding("utf8");',
            'process.stdin.on("data", (c) => (raw += c));',
            'process.stdin.on("end", () => {',
            "  const req = JSON.parse(raw.trim());",
            '  if (req.probeMode === "null_probe") {',
            `    console.log(JSON.stringify({ schema: "${RSI_SCORE_SCHEMA_ID}", passed: false, score_bps: 0, golden_regressed: false, harness_errors: 0 }));`,
            "    process.exit(1);",
            "  }",
            `  console.log(JSON.stringify({ schema: "${RSI_SCORE_SCHEMA_ID}", passed: true, score_bps: 6200, golden_regressed: false, harness_errors: 0 }));`,
            "  process.exit(0);",
            "});"
          ].join(" ")

          const t6Cases = Array.from({ length: 20 }, (_, idx) => ({
            case_id: `harbor_case_${String(idx + 1).padStart(2, "0")}`,
            category: idx % 2 === 0 ? "sql" : "cache",
            prompt: `Optimize query batch ${idx + 1}`,
            verifier_ground_truth: { secret_confirm_oracle: `TOP_SECRET_HOLDOUT_${idx + 1}` }
          }))

          const synthT6 = await h.invokeHttp(
            h.aliceToken,
            "openagents.rsi.synthesize_benchmark",
            {
              template: "T6_custom_scorer",
              slug: "sql-agent-bench",
              scorer_kind: "command",
              executable: process.execPath,
              args: ["-e", realNodeScorerScript],
              direction: "maximize",
              unit_label: "Pass@1 (bps)",
              require_null_zero: true,
              expected_schema_id: RSI_SCORE_SCHEMA_ID,
              cases: t6Cases
            },
            "idemp_synth_t6"
          )
          expect(synthT6.status).toBe(200)
          const benchId = synthT6.body.result.benchmark_id as string
          const confirmFileId = synthT6.body.result.splits.confirm_file_id as string

          // 2. Create loop with Two-Hop Release Refinery auto-merge
          const createRes = await h.invokeHttp(
            h.aliceToken,
            "openagents.rsi.create_loop",
            {
              slug: "sql-agent-bench",
              title: "SQL Agent Pass@1 Hillclimb",
              goal_statement: "Raise SQL agent Pass@1 without regressing golden checks.",
              benchmark_id: benchId,
              promotion_mode: "refinery_auto_merge",
              allowed_levers: [
                "L-A_prompt_context",
                "L-B_skill_tool_recipe",
                "L-C_repo_code_harness",
                "L-F_sovereign_lora"
              ],
              monthly_cap_usd_micros: 10_000_000,
              min_account_floor_usd_micros: 5_000_000,
              max_experiment_usd_micros: 1_500_000
            },
            "idemp_create_sql_loop"
          )
          expect(createRes.status).toBe(200)
          const loopId = createRes.body.result.loop.loopId as string
          const proposerToken = createRes.body.result.principals.proposer_token as string
          const judgeToken = createRes.body.result.principals.judge_token as string
          expect(proposerToken.startsWith("oa_collab1.")).toBe(true)
          expect(judgeToken.startsWith("oa_collab1.")).toBe(true)

          // 3. Verify sealed holdouts: Proposer token gets 403 on Confirm split (with AND without resource_id!), Judge gets 200!
          const proposerReadWithId = await h.invokeHttp(proposerToken, "openagents.file.read", {
            path: "/workspace/rsi/sql-agent-bench/splits/confirm.json",
            resource_type: "file",
            resource_id: confirmFileId
          })
          expect(proposerReadWithId.status).toBe(403)

          const proposerReadPathOnly = await h.invokeHttp(proposerToken, "openagents.file.read", {
            path: "/workspace/rsi/sql-agent-bench/splits/confirm.json"
          })
          expect(proposerReadPathOnly.status).toBe(403)

          const judgeReadConfirm = await h.invokeHttp(judgeToken, "openagents.file.read", {
            path: "/workspace/rsi/sql-agent-bench/splits/confirm.json",
            resource_type: "file",
            resource_id: confirmFileId
          })
          expect(judgeReadConfirm.status).toBe(200)
          expect(judgeReadConfirm.body.result.text).toContain("TOP_SECRET_HOLDOUT_")
          const confirmCasesParsed = JSON.parse(judgeReadConfirm.body.result.text as string) as Array<{
            caseId: string
            verifierPayload: { secret_confirm_oracle: string }
          }>
          const confirmOnlyOracleToken = confirmCasesParsed[0]!.verifierPayload.secret_confirm_oracle

          // 4a. Calibrate: vacuous Null probe is rejected fail-closed!
          const vacuousCalib = await h.invokeHttp(h.aliceToken, "openagents.rsi.calibrate", {
            loop_id: loopId,
            probe_simulation: {
              null_passed: true,
              null_score_bps: 10_000
            }
          })
          expect(vacuousCalib.status).toBe(422)
          expect(vacuousCalib.body.error.code).toBe("calibration_failed")
          expect(vacuousCalib.body.error.details.reason).toBe("null_probe_vacuous")

          // 4b. Calibrate with real OS Node subprocess scorer -> transitions to `ready` & debits exact USD-micros!
          const validCalib = await h.invokeHttp(
            h.aliceToken,
            "openagents.rsi.calibrate",
            {
              loop_id: loopId,
              calibration_trials: 3,
              calibration_usd_micros: 250_000
            },
            "idemp_calib_ok"
          )
          expect(validCalib.status).toBe(200)
          expect(validCalib.body.result.loop.status).toBe("ready")
          expect(validCalib.body.result.loop.baselineScoreBps).toBe(6_200)
          expect(validCalib.body.result.loop.championScoreBps).toBe(6_200)
          expect(validCalib.body.result.confirm_protected_403_verified).toBe(true)
          expect(validCalib.body.result.debited_usd).toBe("$0.25")
          const decodedCalibReceipt = decodeRsiCalibrationReceiptJsonOption(
            validCalib.body.result.calibration_receipt_json
          )
          expect(decodedCalibReceipt._tag).toBe("Some")
          if (decodedCalibReceipt._tag === "Some") {
            expect(decodedCalibReceipt.value.schema).toBe(RSI_CALIBRATION_SCHEMA_ID)
          }

          const postCalibCredits = await Effect.runPromise(
            h.creditLedger.getAccountSummary("acct_alice")
          )
          expect(postCalibCredits.balanceUsdMicros).toBe(49_750_000)

          // 5. Start loop & tick SubstrateSchedulerDaemon RRULE shift
          const started = await h.invokeHttp(h.aliceToken, "openagents.rsi.start", {
            loop_id: loopId,
            rrule: "FREQ=MINUTELY;INTERVAL=5",
            expected_revision: validCalib.body.result.loop.revision
          })
          expect(started.status).toBe(200)
          expect(started.body.result.loop.status).toBe("active")
          expect(started.body.result.schedule_id).toMatch(/^sched_/)

          const tickReport = await Effect.runPromise(
            h.schedulerDaemon.runOnce({ nowMs: Date.now() + 600_000 })
          )
          expect(tickReport.acquiredLease).toBe(true)
          expect(tickReport.schedulesTriggered).toBeGreaterThanOrEqual(1)

          // 6. Claim losing hypothesis -> Rung 1 SPRT early futility bailout (n10=4, n01=1 at 6 of 12 pairs)
          const claimBad = await h.invokeHttp(proposerToken, "openagents.rsi.claim_experiment", {
            loop_id: loopId,
            lever: "L-A_prompt_context",
            hypothesis_summary: "Strip SQL schema hints from system prompt",
            hypothesis_signature: "strip-sql-schema-hints-v1"
          })
          expect(claimBad.status).toBe(200)
          const badClaimId = claimBad.body.result.claim.claimId as string

          // Build 12 canary pairs where pairs 1..6 yield 4 regressions (n10=4) and 1 rescue (n01=1) + 1 tie
          const twelveCanaryTrials = [
            { base_bps: 10_000, cand_bps: 0, cost_usd_micros: 15_000 }, // regression 1
            { base_bps: 0, cand_bps: 10_000, cost_usd_micros: 15_000 }, // rescue 1
            { base_bps: 10_000, cand_bps: 0, cost_usd_micros: 15_000 }, // regression 2
            { base_bps: 10_000, cand_bps: 10_000, cost_usd_micros: 15_000 }, // tie
            { base_bps: 10_000, cand_bps: 0, cost_usd_micros: 15_000 }, // regression 3
            { base_bps: 10_000, cand_bps: 0, cost_usd_micros: 15_000 }, // regression 4 -> n10 - n01 = 3 at pair 6 -> ABORT!
            { base_bps: 0, cand_bps: 10_000, cost_usd_micros: 15_000 },
            { base_bps: 0, cand_bps: 10_000, cost_usd_micros: 15_000 },
            { base_bps: 0, cand_bps: 10_000, cost_usd_micros: 15_000 },
            { base_bps: 0, cand_bps: 10_000, cost_usd_micros: 15_000 },
            { base_bps: 0, cand_bps: 10_000, cost_usd_micros: 15_000 },
            { base_bps: 0, cand_bps: 10_000, cost_usd_micros: 15_000 }
          ]

          const rung1Abort = await h.invokeHttp(proposerToken, "openagents.rsi.evaluate_rung", {
            loop_id: loopId,
            claim_id: badClaimId,
            rung: "rung1",
            paired_trials: twelveCanaryTrials
          })
          expect(rung1Abort.status).toBe(200)
          expect(rung1Abort.body.result.verdict.passed).toBe(false)
          expect(rung1Abort.body.result.verdict.stopReason).toBe("early_futility_bailout")
          expect(rung1Abort.body.result.verdict.completedPairs).toBe(6)
          expect(rung1Abort.body.result.verdict.regressionsN10).toBe(4)
          expect(rung1Abort.body.result.verdict.rescuesN01).toBe(1)
          // Only 6 * $0.015 = $0.09 (90_000 micros) consumed instead of all 12 pairs!
          expect(rung1Abort.body.result.verdict.spentUsdMicros).toBe(90_000)

          // Verify Proposer cannot invoke Rung 3 (`Confirm`) directly!
          const proposerRung3Forbidden = await h.invokeHttp(
            proposerToken,
            "openagents.rsi.evaluate_rung",
            {
              loop_id: loopId,
              claim_id: badClaimId,
              rung: "rung3",
              n01: 6,
              n10: 0
            }
          )
          expect(proposerRung3Forbidden.status).toBe(403)
          expect(proposerRung3Forbidden.body.error.code).toBe("holdout_boundary_violated")

          // Roll back bad experiment -> writes rsi_dead_ends + lease-fenced lessons.md
          const rollbackRes = await h.invokeHttp(
            h.aliceToken,
            "openagents.rsi.promote_or_rollback",
            {
              loop_id: loopId,
              claim_id: badClaimId,
              first_bad_seq: 7,
              failure_code: "F1_PREMISE_DRIFT",
              reason: "Stripping SQL schema DDL caused blind table-name hallucinations at seq 7"
            }
          )
          expect(rollbackRes.status).toBe(200)
          expect(rollbackRes.body.result.decision).toBe("rollback")
          expect(rollbackRes.body.result.dead_end.lessons_count).toBe(1)

          // Re-claiming the same dead-end signature fails closed with 409 duplicate_dead_end_signature (Law IV)!
          const duplicateClaim = await h.invokeHttp(
            proposerToken,
            "openagents.rsi.claim_experiment",
            {
              loop_id: loopId,
              lever: "L-A_prompt_context",
              hypothesis_summary: "Retry stripping SQL schema hints",
              hypothesis_signature: "strip-sql-schema-hints-v1"
            }
          )
          expect(duplicateClaim.status).toBe(409)
          expect(duplicateClaim.body.error.code).toBe("duplicate_dead_end_signature")

          // Distilled negative lesson is immediately searchable via openagents.kb.search (with 0 holdout leaks!)
          const kbSearch = await h.invokeHttp(proposerToken, "openagents.kb.search", {
            query: "hallucinations seq 7"
          })
          expect(kbSearch.status).toBe(200)
          expect(kbSearch.body.result.count).toBeGreaterThanOrEqual(1)
          expect(kbSearch.body.result.results[0].path_or_type).toBe(
            "/workspace/rsi/sql-agent-bench/lessons.md"
          )

          const kbHoldoutProbe = await h.invokeHttp(proposerToken, "openagents.kb.search", {
            query: confirmOnlyOracleToken
          })
          expect(kbHoldoutProbe.status).toBe(200)
          expect(kbHoldoutProbe.body.result.count).toBe(0)

          // 7. Winning candidate ascends rung0 -> rung1 -> rung2 -> rung3 (Confirm n01=6, n10=0) -> Two-Hop Refinery promotion!
          const claimWin = await h.invokeHttp(proposerToken, "openagents.rsi.claim_experiment", {
            loop_id: loopId,
            lever: "L-C_repo_code_harness",
            hypothesis_summary: "Add prepared-statement schema introspection preloader",
            hypothesis_signature: "prepared-stmt-schema-preloader-v1"
          })
          expect(claimWin.status).toBe(200)
          const winClaimId = claimWin.body.result.claim.claimId as string

          const r0 = await h.invokeHttp(proposerToken, "openagents.rsi.evaluate_rung", {
            loop_id: loopId,
            claim_id: winClaimId,
            rung: "rung0",
            touched_paths: ["src/sql/preloader.ts"],
            spent_usd_micros: 10_000
          })
          expect(r0.status).toBe(200)
          expect(r0.body.result.verdict.passed).toBe(true)

          const r1 = await h.invokeHttp(proposerToken, "openagents.rsi.evaluate_rung", {
            loop_id: loopId,
            claim_id: winClaimId,
            rung: "rung1",
            completed_pairs: 8,
            n01: 4,
            n10: 0,
            candidate_score_bps: 7_400,
            spent_usd_micros: 80_000
          })
          expect(r1.status).toBe(200)
          expect(r1.body.result.verdict.passed).toBe(true)

          const r2 = await h.invokeHttp(proposerToken, "openagents.rsi.evaluate_rung", {
            loop_id: loopId,
            claim_id: winClaimId,
            rung: "rung2",
            completed_pairs: 9,
            n01: 5,
            n10: 0,
            candidate_score_bps: 7_500,
            spent_usd_micros: 110_000
          })
          expect(r2.status).toBe(200)
          expect(r2.body.result.verdict.passed).toBe(true)

          // Judge executes Rung 3 on sealed Confirm split (n01=6, n10=0)
          const r3 = await h.invokeHttp(judgeToken, "openagents.rsi.evaluate_rung", {
            loop_id: loopId,
            claim_id: winClaimId,
            rung: "rung3",
            completed_pairs: 6,
            n01: 6,
            n10: 0,
            candidate_score_bps: 7_600,
            spent_usd_micros: 220_000
          })
          expect(r3.status).toBe(200)
          expect(r3.body.result.verdict.passed).toBe(true)
          expect(r3.body.result.verdict.pMcNemarOneSided).toBeCloseTo(0.015625, 6)
          expect(r3.body.result.verdict.bootstrapLow95Bps).toBeGreaterThan(0)
          // Judge Channel-Break: zero Confirm prompts or secrets leaked in response!
          expect(JSON.stringify(r3.body)).not.toContain("TOP_SECRET_HOLDOUT_")

          // Promote via Two-Hop Release Refinery (`reviewer != author`)
          const promoteRes = await h.invokeHttp(
            h.aliceToken,
            "openagents.rsi.promote_or_rollback",
            {
              loop_id: loopId,
              claim_id: winClaimId,
              verify_command: 'printf "hop1-green"'
            }
          )
          expect(promoteRes.status).toBe(200)
          expect(promoteRes.body.result.decision).toBe("promote")
          expect(promoteRes.body.result.loop.championScoreBps).toBe(7_600)
          expect(promoteRes.body.result.refinery.merge_commit_sha).toMatch(/^[0-9a-f]{40}$/)
          expect(promoteRes.body.result.refinery.author_principal_id).not.toBe(
            promoteRes.body.result.refinery.reviewer_principal_id
          )
          expect(
            promoteRes.body.result.promotion_receipt.costPerBasisPointMicros
          ).toBe(300) // 420_000 micros / +1_400 bps = 300 micros/bps

          const decodedPromo = decodeRsiPromotionReceiptJsonOption(
            promoteRes.body.result.promotion_receipt_json
          )
          expect(decodedPromo._tag).toBe("Some")
          if (decodedPromo._tag === "Some") {
            expect(decodedPromo.value.schema).toBe(RSI_PROMOTION_RECEIPT_SCHEMA_ID)
          }

          // Inspect status & ledger: clean USD strings only, both win & dead-end recorded!
          const statusSnap = await h.invokeHttp(h.aliceToken, "openagents.rsi.status", {
            loop_id: loopId
          })
          expect(statusSnap.status).toBe(200)
          expect(statusSnap.body.result.baseline_score_bps).toBe(6_200)
          expect(statusSnap.body.result.champion_score_bps).toBe(7_600)
          expect(statusSnap.body.result.net_gain_bps).toBe(1_400)
          expect(statusSnap.body.result.promotions_count).toBe(1)
          expect(statusSnap.body.result.experiments_count).toBe(2)
          expect(statusSnap.body.result.lessons_count).toBe(1)
          expect(statusSnap.body.result.usd_spend.period_spend_usd).toBe("$0.76")
          expect(FORBIDDEN_CRYPTO_UI_TERMS.test(JSON.stringify(statusSnap.body.result))).toBe(
            false
          )

          const ledgerSnap = await h.invokeHttp(h.aliceToken, "openagents.rsi.ledger", {
            loop_id: loopId
          })
          expect(ledgerSnap.status).toBe(200)
          expect(ledgerSnap.body.result.experiments.length).toBe(2)
          expect(ledgerSnap.body.result.promotions.length).toBe(1)
          expect(ledgerSnap.body.result.dead_ends.length).toBe(1)

          // 8. Verify Rung 4 (`Vault` generalization gap audit) freezes loop after 3 consecutive high-gap runs
          for (let i = 1; i <= 3; i += 1) {
            const gapClaim = await h.invokeHttp(proposerToken, "openagents.rsi.claim_experiment", {
              loop_id: loopId,
              lever: "L-A_prompt_context",
              hypothesis_summary: `Overfit candidate ${i}`,
              hypothesis_signature: `overfit-cand-sig-${i}`
            })
            expect(gapClaim.status).toBe(200)
            const r4 = await h.invokeHttp(judgeToken, "openagents.rsi.evaluate_rung", {
              loop_id: loopId,
              claim_id: gapClaim.body.result.claim.claimId,
              rung: "rung4",
              dev_gain_bps: 1_800,
              confirm_gain_bps: 200,
              spent_usd_micros: 10_000
            })
            expect(r4.status).toBe(200)
            if (i < 3) {
              expect(r4.body.result.generalization_gap.verdict).toBe("warn_high_gap")
            } else {
              expect(r4.body.result.generalization_gap.verdict).toBe("freeze_overfit_audit")
              expect(r4.body.result.loop_status).toBe("frozen_overfit_audit")
            }
          }
        } finally {
          await h.cleanup()
        }
      }),
    30_000
  )

  it.live(
    "enforces 85% conservation (blocking L-F_sovereign_lora), $5.00 reserve floor + reactive sync_credit_balance top-up auto-resume, 100% tag cap hard cutoff, and idempotent 5-loop bootstrap_dogfood",
    () =>
      Effect.promise(async () => {
        const h = await makeFullRsiTestHarness({ initialCreditMicros: 50_000_000 })
        try {
          // 1. Provision & calibrate a loop with a $10.00 monthly tag cap and $5.00 reserve floor
          const synth = await h.invokeHttp(h.aliceToken, "openagents.rsi.synthesize_benchmark", {
            template: "T1_repo_performance",
            slug: "spend-guard-loop",
            repo_slug: "acme/spend-guard",
            golden_test_cmd: "pnpm test",
            bench_cmd: "pnpm bench",
            direction: "maximize",
            unit_label: "Pass@1 (bps)",
            workload_count: 12
          })
          const created = await h.invokeHttp(h.aliceToken, "openagents.rsi.create_loop", {
            slug: "spend-guard-loop",
            benchmark_id: synth.body.result.benchmark_id,
            allowed_levers: ["L-A_prompt_context", "L-C_repo_code_harness", "L-F_sovereign_lora"],
            monthly_cap_usd_micros: 10_000_000, // $10.00 cap
            min_account_floor_usd_micros: 5_000_000 // $5.00 reserve floor
          })
          const loopId = created.body.result.loop.loopId as string

          await h.invokeHttp(h.aliceToken, "openagents.rsi.calibrate", {
            loop_id: loopId,
            calibration_usd_micros: 0,
            probe_simulation: {
              null_passed: false,
              broken_golden_caught: true,
              trial_scores_bps: [7_000, 7_000, 7_000],
              trial_cost_usd_micros: 0
            }
          })
          await h.invokeHttp(h.aliceToken, "openagents.rsi.start", { loop_id: loopId })

          // 2. Drive tag spend to 85% ($8.50 of $10.00) -> conserving_85 blocks L-F_sovereign_lora!
          await h.invokeHttp(h.aliceToken, "openagents.billing.record_tag_usage", {
            tag: "rsi:spend-guard-loop",
            amount_usd_micros: 8_500_000
          })

          const status85 = await h.invokeHttp(h.aliceToken, "openagents.rsi.status", {
            loop_id: loopId
          })
          expect(status85.body.result.usd_spend.cutoff_decision).toBe("soft_tier_85_conserve")
          expect(status85.body.result.usd_spend.period_spend_usd).toBe("$8.50")

          const loraBlocked = await h.invokeHttp(h.aliceToken, "openagents.rsi.claim_experiment", {
            loop_id: loopId,
            lever: "L-F_sovereign_lora",
            hypothesis_summary: "Forge rank-32 LoRA during conservation window"
          })
          expect(loraBlocked.status).toBe(409)
          expect(loraBlocked.body.error.code).toBe("cutoff_tripped")

          const cheapAllowed = await h.invokeHttp(h.aliceToken, "openagents.rsi.claim_experiment", {
            loop_id: loopId,
            dev_plateau_streak: 5, // Even with plateau >= 3, auto-selector avoids L-F at 85% conserve!
            hypothesis_summary: "Cheap L-A prompt refinement under 85% conservation"
          })
          expect(cheapAllowed.status).toBe(200)
          expect(cheapAllowed.body.result.loop_status).toBe("conserving_85")
          expect(cheapAllowed.body.result.claim.lever).not.toBe("L-F_sovereign_lora")

          // 3. Breach $5.00 account reserve floor (balance = $3.00) -> hard cutoff pauses loop (`paused_cutoff`)!
          const floorBreached = await h.invokeHttp(
            h.aliceToken,
            "openagents.rsi.claim_experiment",
            {
              loop_id: loopId,
              balance_usd_micros: 3_000_000,
              hypothesis_summary: "Attempt claim below $5.00 reserve floor"
            }
          )
          expect(floorBreached.status).toBe(429)
          expect(floorBreached.body.error.code).toBe("cutoff_tripped")
          expect(floorBreached.body.error.details.reason).toBe("cutoff_balance_floor")

          const pausedStatus = await h.invokeHttp(h.aliceToken, "openagents.rsi.status", {
            loop_id: loopId
          })
          expect(pausedStatus.body.result.loop.status).toBe("paused_cutoff")

          // 4. Top up credits via `openagents.billing.sync_credit_balance` ($3.00 -> $25.00) -> reactive wait workflow auto-unblocks loop!
          const syncTopup = await h.invokeHttp(
            h.aliceToken,
            "openagents.billing.sync_credit_balance",
            {
              prev_balance_usd_micros: 3_000_000,
              next_balance_usd_micros: 25_000_000,
              low_floor_usd_micros: 5_000_000
            }
          )
          expect(syncTopup.status).toBe(200)
          expect(syncTopup.body.result.emitted_event).toBe("billing.credit_topped_up")

          const unblockedStatus = await h.invokeHttp(h.aliceToken, "openagents.rsi.status", {
            loop_id: loopId,
            balance_usd_micros: 25_000_000
          })
          expect(unblockedStatus.body.result.loop.status).toBe("conserving_85")

          const claimAfterTopup = await h.invokeHttp(
            h.aliceToken,
            "openagents.rsi.claim_experiment",
            {
              loop_id: loopId,
              balance_usd_micros: 25_000_000,
              hypothesis_summary: "Unblocked claim after credit top-up"
            }
          )
          expect(claimAfterTopup.status).toBe(200)

          // 5. Drive tag spend to 100% ($10.00 / $10.00) -> hard tag cap pauses loop!
          await h.invokeHttp(h.aliceToken, "openagents.billing.record_tag_usage", {
            tag: "rsi:spend-guard-loop",
            amount_usd_micros: 1_500_000
          })
          const capTripped = await h.invokeHttp(h.aliceToken, "openagents.rsi.claim_experiment", {
            loop_id: loopId,
            balance_usd_micros: 25_000_000,
            hypothesis_summary: "Blocked at 100% monthly tag cap"
          })
          expect(capTripped.status).toBe(429)
          expect(capTripped.body.error.details.reason).toBe("cutoff_tag_spend_cap")

          // 6. `openagents.rsi.bootstrap_dogfood` idempotently initializes all 5 internal dogfood loops!
          const boot1 = await h.invokeHttp(h.aliceToken, "openagents.rsi.bootstrap_dogfood", {})
          expect(boot1.status).toBe(200)
          expect(boot1.body.result.count).toBe(5)
          const bootTags = (boot1.body.result.loops as Array<{ system_tag: string }>).map(
            (l) => l.system_tag
          )
          expect(bootTags).toEqual([
            "rsi:agent-q-tbench",
            "rsi:transcript-friction",
            "rsi:behavioral-surgery",
            "rsi:company-operators",
            "rsi:ui-simplification"
          ])
          for (const dogfoodLoop of boot1.body.result.loops as Array<any>) {
            expect(dogfoodLoop.status).toBe("ready")
            expect(dogfoodLoop.already_bootstrapped).toBe(false)
            expect(dogfoodLoop.monthly_cap_usd.startsWith("$")).toBe(true)

            const st = await h.invokeHttp(h.aliceToken, "openagents.rsi.status", {
              loop_id: dogfoodLoop.loop_id,
              balance_usd_micros: 25_000_000
            })
            expect(st.status).toBe(200)
            expect(FORBIDDEN_CRYPTO_UI_TERMS.test(JSON.stringify(st.body.result))).toBe(false)
          }

          const boot2 = await h.invokeHttp(h.aliceToken, "openagents.rsi.bootstrap_dogfood", {})
          expect(boot2.status).toBe(200)
          expect(boot2.body.result.count).toBe(5)
          expect(
            (boot2.body.result.loops as Array<any>).every((l) => l.already_bootstrapped === true)
          ).toBe(true)
        } finally {
          await h.cleanup()
        }
      }),
    30_000
  )
})
