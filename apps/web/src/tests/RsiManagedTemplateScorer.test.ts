import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"
import { makeMemoryFileSystem } from "@openagentsinc/shared/node/effect-filesystem.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import { ActionInvokeService, type ActionCallerContext } from "../server/ActionInvokeService.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { ChatControlToolService } from "../server/ChatControlToolService.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { RsiBenchmarkSynthesizer } from "../server/RsiBenchmarkSynthesizer.ts"
import { RsiLoopService } from "../server/RsiLoopService.ts"
import { makeManagedTemplateScorerRunner } from "../server/RsiManagedTemplateScorer.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceDatabaseService } from "../server/WorkspaceDatabaseService.ts"
import { WorkspaceFunctionService } from "../server/WorkspaceFunctionService.ts"
import { WorkspaceKnowledgeAndTelemetryService } from "../server/WorkspaceKnowledgeAndTelemetryService.ts"

const testCaller: ActionCallerContext = {
  accountId: "acct_w1_verifier",
  kind: "person",
  label: "W1 Verifier",
  email: "w1@openagents.com",
  sessionId: "ses_w1",
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin: "http://127.0.0.1"
}

describe("RSI-W1 (#14715) — Real Default Calibration & Isolated T1–T6 Template Verifiers", () => {
  it("1. openagents.rsi_chat.onboard runs real calibration by default and rejects vacuous exit-0 scorers fail-closed without needing --real-scorer", async () => {
    const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
    if (creditLedger.grantCredits) {
      await Effect.runPromise(
        creditLedger.grantCredits({
          accountId: testCaller.accountId,
          grantId: "grant_w1",
          amountMicros: 50_000_000,
          expiresAtMs: 4_102_444_800_000,
          grantType: "topup",
          reason: "W1 test credits"
        })
      )
    }
    const actionInvoke = ActionInvokeService.makeMemory()
    const gov = WorkloadGovernanceService.makeMemory({ actionInvoke })
    const sub = AutonomousSubstrateService.makeMemory({ actionInvoke, creditLedger })
    WorkspaceDatabaseService.makeMemory({ actionInvoke, storageRoot: "/tmp/oa-w1-dbs" })
    WorkspaceFunctionService.makeMemory({ actionInvoke, workloadGovernance: gov, autonomousSubstrate: sub })
    WorkspaceKnowledgeAndTelemetryService.makeMemory({ actionInvoke })

    const synthCtx = await Effect.runPromise(
      Effect.scoped(Layer.build(RsiBenchmarkSynthesizer.Live.pipe(Layer.provide(NodePersistenceLayer))))
    )
    const benchmarkSynthesizer = Context.get(synthCtx, RsiBenchmarkSynthesizer)

    const rsiCtx = await Effect.runPromise(
      Effect.scoped(
        Layer.build(
          RsiLoopService.layerFromEnv.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(ActionInvokeService, actionInvoke),
                Layer.succeed(RsiBenchmarkSynthesizer, benchmarkSynthesizer),
                Layer.succeed(CreditLedgerService, creditLedger)
              )
            )
          )
        )
      )
    )
    const rsiLoopService = Context.get(rsiCtx, RsiLoopService)
    const chatControl = ChatControlToolService.makeMemory({ actionInvoke, rsiLoopService })

    // 1a. Vacuous T6 scorer that unconditionally outputs passed=true, score_bps=10000 even on null_probe
    const vacuousBench = await Effect.runPromise(
      actionInvoke.invoke({
        caller: testCaller,
        request: {
          action: "openagents.rsi.synthesize_benchmark",
          scope: "account",
          scope_id: testCaller.accountId,
          input: {
            template: "T6_custom_scorer",
            slug: "vacuous-bench",
            scorer_kind: "command",
            executable: process.execPath,
            args: [
              "-e",
              'process.stdout.write(JSON.stringify({passed:true,score_bps:10000})+"\\n")'
            ],
            direction: "maximize",
            unit_label: "Pass (%)",
            cases: [
              { case_id: "c1", prompt: "Case 1" },
              { case_id: "c2", prompt: "Case 2" },
              { case_id: "c3", prompt: "Case 3" }
            ]
          },
          options: { version: 1 }
        }
      })
    )
    const vacuousBenchId = String((vacuousBench.result as Record<string, unknown>)["benchmark_id"])

    const vacuousOnboardAttempt = await Effect.runPromise(
      chatControl
        .invokeTool(testCaller, "openagents.rsi_chat.onboard", {
          slug: "vacuous-loop",
          benchmarkId: vacuousBenchId
        })
        .pipe(Effect.result)
    )
    expect(vacuousOnboardAttempt._tag).toBe("Failure")
    if (vacuousOnboardAttempt._tag === "Failure") {
      expect(vacuousOnboardAttempt.failure.status).toBe(422)
      expect(vacuousOnboardAttempt.failure.code).toBe("calibration_failed")
    }

    // 1b. Vacuous T1 golden gate (`goldenTestCmd: "true"`) fails broken-golden probe
    const vacuousT1Attempt = await Effect.runPromise(
      chatControl
        .invokeTool(testCaller, "openagents.rsi_chat.onboard", {
          slug: "vacuous-t1-golden",
          template: "T1_repo_performance",
          repoSlug: "acme/service",
          goldenTestCmd: "true",
          benchCmd: 'printf \'{"passed":true,"score_bps":7000}\\n\'',
          unitLabel: "score_bps"
        })
        .pipe(Effect.result)
    )
    expect(vacuousT1Attempt._tag).toBe("Failure")
    if (vacuousT1Attempt._tag === "Failure") {
      expect(vacuousT1Attempt.failure.status).toBe(422)
      expect(vacuousT1Attempt.failure.code).toBe("calibration_failed")
    }
  })

  it("2. executes real T6 openagents.function and T5 openagents.browser.replay_recipe verifiers over the Uniform Action Bus", async () => {
    const actionInvoke = ActionInvokeService.makeMemory()

    const memFs = makeMemoryFileSystem()
    const synthCtx = await Effect.runPromise(
      Effect.scoped(Layer.build(RsiBenchmarkSynthesizer.makeLayer().pipe(Layer.provide(memFs.layer))))
    )
    const synth = Context.get(synthCtx, RsiBenchmarkSynthesizer)

    // Register custom serverless scorer and browser replay handlers on `ActionInvokeService`
    actionInvoke.registerActions([
      {
        name: "openagents.function.invoke",
        version: 1,
        description: "Test function invoker",
        effect: "use",
        idempotency: "non_idempotent",
        inputSchema: { type: "object" },
        invoke: ({ input }) => {
          const payload = (input["payload"] ?? {}) as Record<string, unknown>
          const isNull = payload["probeMode"] === "null_probe"
          return Effect.succeed({
            output: {
              passed: !isNull,
              score_bps: isNull ? 0 : 8_250,
              golden_regressed: false,
              harness_errors: 0
            }
          })
        }
      },
      {
        name: "openagents.browser.replay_recipe",
        version: 1,
        description: "Test browser replay",
        effect: "use",
        idempotency: "non_idempotent",
        inputSchema: { type: "object" },
        invoke: () => Effect.succeed({ passed: true, score_bps: 9_100 })
      }
    ])

    const t6FnBundle = await Effect.runPromise(
      synth.synthesizeBenchmark({
        template: "T6_custom_scorer",
        slug: "fn-scorer-bench",
        scorerKind: "openagents.function",
        functionTarget: "grade_checkout_v1",
        direction: "maximize",
        unitLabel: "Pass (%)",
        persistArtifacts: false,
        cases: [
          { caseId: "fn_1", prompt: "Test 1" },
          { caseId: "fn_2", prompt: "Test 2" },
          { caseId: "fn_3", prompt: "Test 3" }
        ]
      })
    )

    const runner = await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* Effect.serviceOption(Context.Service<never, never>()("unused"))
        void fs
        return null
      })
    )
    void runner

    const calibratedFn = await Effect.runPromise(
      Effect.gen(function* () {
        const { FileSystem, Path } = yield* Effect.promise(() => import("effect"))
        const fsSvc = yield* FileSystem.FileSystem
        const pathSvc = yield* Path.Path
        const managedRunner = makeManagedTemplateScorerRunner({
          fs: fsSvc,
          pathSvc,
          bundle: t6FnBundle,
          actionInvoke,
          caller: testCaller,
          scope: "account",
          scopeId: testCaller.accountId
        })
        return yield* synth.calibrateBenchmark({
          bundle: t6FnBundle,
          scorerRunner: managedRunner
        })
      }).pipe(Effect.provide(memFs.layer))
    )
    expect(calibratedFn.status).toBe("ready")
    expect(calibratedFn.nullProbeScoreBps).toBe(0)
    expect(calibratedFn.baselineScoreBps).toBe(8_250)
    expect(calibratedFn.baselineCvBps).toBe(0)

    const t5Bundle = await Effect.runPromise(
      synth.synthesizeBenchmark({
        template: "T5_browser_workflow",
        slug: "checkout-e2e",
        recipeId: "checkout-flow-v1",
        entryUrl: "https://shop.example.com/cart",
        persistArtifacts: false,
        fixtures: [
          {
            fixtureId: "fx1",
            fixtureInputs: { qty: 1 },
            expectedAssertions: [{ kind: "selector_exists", selectorOrPattern: "#paid" }]
          },
          {
            fixtureId: "fx2",
            fixtureInputs: { qty: 2 },
            expectedAssertions: [{ kind: "url_matches", selectorOrPattern: "/receipt" }]
          },
          {
            fixtureId: "fx3",
            fixtureInputs: { qty: 3 },
            expectedAssertions: [{ kind: "network_status", selectorOrPattern: "200" }]
          }
        ]
      })
    )

    const calibratedT5 = await Effect.runPromise(
      Effect.gen(function* () {
        const { FileSystem, Path } = yield* Effect.promise(() => import("effect"))
        const fsSvc = yield* FileSystem.FileSystem
        const pathSvc = yield* Path.Path
        const managedRunner = makeManagedTemplateScorerRunner({
          fs: fsSvc,
          pathSvc,
          bundle: t5Bundle,
          actionInvoke,
          caller: testCaller,
          scope: "account",
          scopeId: testCaller.accountId
        })
        return yield* synth.calibrateBenchmark({
          bundle: t5Bundle,
          scorerRunner: managedRunner
        })
      }).pipe(Effect.provide(memFs.layer))
    )
    expect(calibratedT5.status).toBe("ready")
    expect(calibratedT5.nullProbeScoreBps).toBe(0)
    expect(calibratedT5.baselineScoreBps).toBe(9_100)
  })

  it("3. executes isolated T2 harbor_separate git diff verification, T3 support_ops_grader, and T4 company_operator_replay with fail-closed temporal cutoff", async () => {
    const repoDir = mkdtempSync(join(tmpdir(), "oa-w1-t2-harbor-"))
    try {
      execFileSync("git", ["init"], { cwd: repoDir })
      execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: repoDir })
      execFileSync("git", ["config", "user.name", "W1 Test"], { cwd: repoDir })
      writeFileSync(join(repoDir, "calc.mjs"), "export const add = (a, b) => a - b;\n", "utf8")
      execFileSync("git", ["add", "calc.mjs"], { cwd: repoDir })
      execFileSync("git", ["commit", "-m", "buggy base"], { cwd: repoDir })
      const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoDir, encoding: "utf8" }).trim()

      // Generate a real git diff adding `calc.test.mjs`, then remove `calc.test.mjs` so `repoDir` stays at `baseSha`
      writeFileSync(
        join(repoDir, "calc.test.mjs"),
        "import assert from 'node:assert/strict';\nimport { add } from './calc.mjs';\nassert.equal(add(2, 3), 5);\n",
        "utf8"
      )
      execFileSync("git", ["add", "-N", "calc.test.mjs"], { cwd: repoDir })
      const postMergeTestDiff = execFileSync("git", ["diff"], { cwd: repoDir, encoding: "utf8" })
      execFileSync("git", ["reset"], { cwd: repoDir })
      rmSync(join(repoDir, "calc.test.mjs"))

      const synthCtx = await Effect.runPromise(
        Effect.scoped(Layer.build(RsiBenchmarkSynthesizer.Live.pipe(Layer.provide(NodePersistenceLayer))))
      )
      const synth = Context.get(synthCtx, RsiBenchmarkSynthesizer)

      const t2Bundle = await Effect.runPromise(
        synth.synthesizeBenchmark({
          template: "T2_pr_replay_harbor",
          repoSlug: "acme/calc",
          slug: "calc-pr-replay",
          persistArtifacts: false,
          records: [
            { recordId: "pr_1", baseSha, issueOrPrPrompt: "Fix add(a,b)", postMergeTestDiff, testCommand: "node calc.test.mjs" },
            { recordId: "pr_2", baseSha, issueOrPrPrompt: "Fix add(a,b) #2", postMergeTestDiff, testCommand: "node calc.test.mjs" },
            { recordId: "pr_3", baseSha, issueOrPrPrompt: "Fix add(a,b) #3", postMergeTestDiff, testCommand: "node calc.test.mjs" }
          ]
        })
      )

      const calibratedT2 = await Effect.runPromise(
        Effect.gen(function* () {
          const { FileSystem, Path } = yield* Effect.promise(() => import("effect"))
          const fsSvc = yield* FileSystem.FileSystem
          const pathSvc = yield* Path.Path
          const runner = makeManagedTemplateScorerRunner({ fs: fsSvc, pathSvc, bundle: t2Bundle })
          const receipt = yield* synth.calibrateBenchmark({ bundle: t2Bundle, scorerRunner: runner, cwd: repoDir })
          expect(receipt.nullProbeScoreBps).toBe(0)
          expect(receipt.baselineScoreBps).toBe(0)
          // Verify `calc.test.mjs` never leaked into `repoDir`
          expect(yield* fsSvc.exists(pathSvc.join(repoDir, "calc.test.mjs"))).toBe(false)

          // Apply candidate fix to `calc.mjs` in `repoDir` and re-probe
          yield* fsSvc.writeFileString(pathSvc.join(repoDir, "calc.mjs"), "export const add = (a, b) => a + b;\n")
          const solved = yield* runner.runProbe({
            benchmarkId: t2Bundle.benchmarkId,
            slug: t2Bundle.slug,
            probeMode: "baseline_trial",
            trialIndex: 0,
            scorerSpec: t2Bundle.scorerSpec,
            caseIds: t2Bundle.splits.dev.map((c) => c.caseId),
            timeoutMs: 10_000,
            cwd: repoDir
          })
          expect(solved.scoreBps).toBe(10_000)
          expect(yield* fsSvc.exists(pathSvc.join(repoDir, "calc.test.mjs"))).toBe(false)
          return receipt
        }).pipe(Effect.provide(NodePersistenceLayer))
      )
      expect(calibratedT2.status).toBe("ready")

      // T3 Support Ops & T4 Company Operator deterministic scoring + T4 temporal leak fail-closed check
      const t3Bundle = await Effect.runPromise(
        synth.synthesizeBenchmark({
          template: "T3_support_ops",
          slug: "billing-support-w1",
          persistArtifacts: false,
          records: [
            { threadId: "th_1", inboundMessages: ["Duplicate invoice charge"], verifiedResolution: "Refund duplicate invoice and cite billing runbook", shouldEscalate: true, category: "billing" },
            { threadId: "th_2", inboundMessages: ["API token expired"], verifiedResolution: "Rotate API token in account settings", shouldEscalate: false, category: "auth" },
            { threadId: "th_3", inboundMessages: ["Enterprise SSO lock"], verifiedResolution: "Escalate SSO lock to human owner", shouldEscalate: true, category: "sso" }
          ]
        })
      )
      const t4Bundle = await Effect.runPromise(
        synth.synthesizeBenchmark({
          template: "T4_company_operator",
          workspaceId: "ws_w1",
          slug: "ops-operator-w1",
          persistArtifacts: false,
          cases: [
            {
              caseId: "op_1",
              channelId: "ch_eng",
              threadId: "tr_1",
              domain: "release",
              priorMessages: [{ messageId: "m1", timestampMs: 1_000, authorId: "u1", text: "Canary latency spiked to 900ms on deploy" }],
              contextFacts: [{ factId: "f1", timestampMs: 900, domain: "slo", text: "Rollback deploy whenever canary latency exceeds 500ms" }],
              targetMessage: { messageId: "m2", timestampMs: 2_000, authorId: "lead", expectedText: "Rollback deploy immediately and cite canary latency SLO", callStance: "block_risk" }
            },
            {
              caseId: "op_2",
              channelId: "ch_eng",
              threadId: "tr_2",
              domain: "release",
              priorMessages: [{ messageId: "m3", timestampMs: 1_100, authorId: "u2", text: "All smoke checks green" }],
              contextFacts: [{ factId: "f2", timestampMs: 950, domain: "slo", text: "Ship release when smoke checks pass" }],
              targetMessage: { messageId: "m4", timestampMs: 2_100, authorId: "lead", expectedText: "Ship release after smoke checklist validation", callStance: "ship_now" }
            },
            {
              caseId: "op_3",
              channelId: "ch_eng",
              threadId: "tr_3",
              domain: "security",
              priorMessages: [{ messageId: "m5", timestampMs: 1_200, authorId: "u3", text: "Uncertain vendor webhook signature" }],
              contextFacts: [{ factId: "f3", timestampMs: 980, domain: "sec", text: "Defer uncertain webhook changes to security owner" }],
              targetMessage: { messageId: "m6", timestampMs: 2_200, authorId: "lead", expectedText: "Escalate uncertain webhook signature to security owner", callStance: "defer_to_owner" }
            }
          ]
        })
      )

      await Effect.runPromise(
        Effect.gen(function* () {
          const { FileSystem, Path } = yield* Effect.promise(() => import("effect"))
          const fsSvc = yield* FileSystem.FileSystem
          const pathSvc = yield* Path.Path
          const memDir = mkdtempSync(join(tmpdir(), "oa-w1-t3t4-"))
          try {
          const t3Runner = makeManagedTemplateScorerRunner({ fs: fsSvc, pathSvc, bundle: t3Bundle })
          const baseT3 = yield* synth.calibrateBenchmark({ bundle: t3Bundle, scorerRunner: t3Runner, cwd: memDir })
          expect(baseT3.baselineCvBps).toBe(0)

          yield* fsSvc.makeDirectory(pathSvc.join(memDir, ".openagents/rsi"), { recursive: true })
          yield* fsSvc.writeFileString(
            pathSvc.join(memDir, ".openagents/rsi/billing-support-w1-playbook.md"),
            "Verify account premise, cite billing runbook source evidence, escalate low-confidence SSO cases to human owner, and confirm post-resolution checklist."
          )
          const improvedT3 = yield* t3Runner.runProbe({
            benchmarkId: t3Bundle.benchmarkId,
            slug: t3Bundle.slug,
            probeMode: "baseline_trial",
            trialIndex: 0,
            scorerSpec: t3Bundle.scorerSpec,
            caseIds: t3Bundle.splits.dev.map((c) => c.caseId),
            timeoutMs: 5_000,
            cwd: memDir
          })
          expect(improvedT3.scoreBps).toBeGreaterThan(baseT3.baselineScoreBps + 2_000)

          const t4Runner = makeManagedTemplateScorerRunner({ fs: fsSvc, pathSvc, bundle: t4Bundle })
          const baseT4 = yield* synth.calibrateBenchmark({ bundle: t4Bundle, scorerRunner: t4Runner, cwd: memDir })
          expect(baseT4.baselineScoreBps).toBeGreaterThan(6_500)

          // Verify T4 evaluator rejects leaked future message timestamps fail-closed (`422 temporal_leakage_detected`)
          const leakedCase = {
            ...t4Bundle.splits.dev[0]!,
            caseId: "op_leaked",
            candidatePayload: {
              ...t4Bundle.splits.dev[0]!.candidatePayload,
              priorMessages: [{ messageId: "m_future", timestampMs: 9_999, authorId: "u1", text: "Future spoiler" }]
            }
          }
          const leakRunner = makeManagedTemplateScorerRunner({ fs: fsSvc, pathSvc, extraCases: [leakedCase] })
          const leakErr = yield* Effect.flip(
            leakRunner.runProbe({
              benchmarkId: t4Bundle.benchmarkId,
              slug: t4Bundle.slug,
              probeMode: "baseline_trial",
              trialIndex: 0,
              scorerSpec: t4Bundle.scorerSpec,
              caseIds: ["op_leaked"],
              timeoutMs: 5_000,
              cwd: memDir
            })
          )
          expect(leakErr.code).toBe("temporal_leakage_detected")
          expect(leakErr.status).toBe(422)
          } finally {
            rmSync(memDir, { recursive: true, force: true })
          }
        }).pipe(Effect.provide(NodePersistenceLayer))
      )
    } finally {
      rmSync(repoDir, { recursive: true, force: true })
    }
  })
})
