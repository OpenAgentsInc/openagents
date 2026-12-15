import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import {
  type ActionCallerContext,
  ActionInvokeService
} from "../server/ActionInvokeService.ts"
import { Auth } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { DogfoodSystemsService } from "../server/DogfoodSystemsService.ts"
import { InteractionService } from "../server/InteractionService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { RsiAutonomousShiftRunner } from "../server/RsiAutonomousShiftRunner.ts"
import { RsiBenchmarkSynthesizer } from "../server/RsiBenchmarkSynthesizer.ts"
import {
  type RsiChatCompletionRequest,
  RsiLlmPrincipalEngine
} from "../server/RsiLlmPrincipalEngine.ts"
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

const caller: ActionCallerContext = {
  accountId: "acct_w3_llm",
  kind: "person",
  label: "W3 Tester",
  email: "w3@openagents.com",
  sessionId: "ses_w3",
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin: "http://127.0.0.1"
}

const buildW3Harness = async (transport: (req: RsiChatCompletionRequest) => Effect.Effect<{
  readonly model: string
  readonly content: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens?: number | undefined
}>) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-w3-"))
  const workspaceDir = path.join(tmpDir, "repo")
  fs.mkdirSync(workspaceDir, { recursive: true })
  execFileSync("git", ["init", "-b", "main"], { cwd: workspaceDir })
  execFileSync("git", ["config", "user.email", "dev@openagents.com"], { cwd: workspaceDir })
  execFileSync("git", ["config", "user.name", "W3 Dev"], { cwd: workspaceDir })

  const persistence = makeSqliteSubstratePersistence({ dbPath: path.join(tmpDir, "w3.sqlite") })
  const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
  if (creditLedger.grantCredits) {
    await Effect.runPromise(
      creditLedger.grantCredits({
        accountId: caller.accountId,
        grantId: "grant_w3",
        amountMicros: 50_000_000,
        expiresAtMs: 4_102_444_800_000,
        grantType: "topup",
        reason: "W3 test credits"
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
    sessionSecret: "rsi-w3-secret-key-0123456789abcdef",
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
  const teamProjects = Context.get(builtCtx, TeamProjectStore)
  const sessionEvents = Context.get(builtCtx, SessionEventStore)

  const proj = await Effect.runPromise(
    teamProjects.upsertProject(caller.accountId, {
      name: "W3 Cross-Family RSI Project",
      githubRepo: "openagents/w3-demo"
    })
  )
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
  const rsiService = Context.get(rsiCtx, RsiLoopService)

  const llmLayer = RsiLlmPrincipalEngine.fromCompletionTransport({
    transport: (req) => transport(req),
    hasDeepSeekEndpoint: true
  })

  const shiftCtx = await Effect.runPromise(
    Effect.scoped(
      Layer.build(
        RsiAutonomousShiftRunner.makeLayer().pipe(
          Layer.provide(
            Layer.mergeAll(
              NodePersistenceLayer,
              llmLayer,
              Layer.succeed(ActionInvokeService, actionInvoke),
              Layer.succeed(RsiLoopService, rsiService),
              Layer.succeed(RsiBenchmarkSynthesizer, benchmarkSynthesizer),
              Layer.succeed(CreditLedgerService, creditLedger),
              Layer.succeed(SessionEventStore, sessionEvents)
            )
          )
        )
      )
    )
  )
  const shiftRunner = Context.get(shiftCtx, RsiAutonomousShiftRunner)

  const invoke = async (action: string, input: Readonly<Record<string, unknown>>) => {
    const res = await Effect.runPromise(
      actionInvoke.invoke({
        caller,
        request: { action, scope: "project", scope_id: proj.id, input, options: { version: 1 } }
      })
    )
    return res.result as Readonly<Record<string, unknown>>
  }

  return {
    tmpDir,
    workspaceDir,
    projectId: proj.id,
    shiftRunner,
    invoke,
    cleanup: () => {
      persistence.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }
}

describe("RSI-W3 (#14717) — RsiLlmPrincipalEngine (P1 Explorer, P2 Proposer, P3 Blind Judge, P4 Refinery)", () => {
  it("1. executes P1 (PQ4A) -> P2 (DeepSeek V4.1 Flash 1214 code patch) -> P3 (Confirm ABBA) -> P4 (PQ4A cross-family review + real git branch commit) with 0 candidateRecipes and 0 proposerCallback", async () => {
    const calls: Array<RsiChatCompletionRequest> = []
    const h = await buildW3Harness((req) => {
      calls.push(req)
      if (req.principal === "P1_explorer") {
        return Effect.succeed({
          model: req.model,
          content: `<think>Inspecting buggy calc.mjs</think>\n\`\`\`json\n${JSON.stringify({
            failure_code: "F4_TOOL_GRAMMAR_TRUNC",
            first_bad_seq: 1,
            hypothesis_summary: "Fix subtraction typo in src/calc.mjs",
            target_rel_paths: ["src/calc.mjs"],
            recommended_lever: "L-C_repo_code_harness"
          })}\n\`\`\``,
          inputTokens: 40_000,
          outputTokens: 4_000
        })
      }
      if (req.principal === "P2_proposer") {
        return Effect.succeed({
          model: req.model,
          content: JSON.stringify({
            hypothesis_summary: "Fix add() in src/calc.mjs to return a + b",
            signature_key: "L-C:fix-calc-add-v1",
            efficiency_gain_bps: 1_800,
            edits: [
              {
                rel_path: "src/calc.mjs",
                content: "export const computeScore = () => 9500;\n"
              }
            ]
          }),
          inputTokens: 60_000,
          outputTokens: 6_000
        })
      }
      return Effect.succeed({
        model: req.model,
        content: JSON.stringify({
          approved: true,
          rationale: "Single-file fix in src/calc.mjs with zero test or scorer modifications."
        }),
        inputTokens: 30_000,
        outputTokens: 2_000
      })
    })

    try {
      fs.mkdirSync(path.join(h.workspaceDir, "src"), { recursive: true })
      fs.mkdirSync(path.join(h.workspaceDir, "evals"), { recursive: true })
      fs.writeFileSync(
        path.join(h.workspaceDir, "src/calc.mjs"),
        "export const computeScore = () => 4000;\n",
        "utf8"
      )
      const scorerAbs = path.join(h.workspaceDir, "evals/score.mjs")
      fs.writeFileSync(
        scorerAbs,
        [
          "import fs from 'node:fs';",
          "const raw = fs.readFileSync(0, 'utf8').trim();",
          "const req = raw ? JSON.parse(raw) : {};",
          "if (req.probeMode === 'null_probe') { console.log(JSON.stringify({ passed: false, score_bps: 0 })); process.exit(1); }",
          "const mod = await import('../src/calc.mjs?t=' + Date.now() + Math.random());",
          "const bps = mod.computeScore();",
          "console.log(JSON.stringify({ passed: true, score_bps: bps }));"
        ].join("\n"),
        "utf8"
      )
      execFileSync("git", ["add", "."], { cwd: h.workspaceDir })
      execFileSync("git", ["commit", "-m", "initial repo"], { cwd: h.workspaceDir })

      const cases = Array.from({ length: 15 }, (_, idx) => ({
        caseId: `c_${idx + 1}`,
        category: idx % 2 === 0 ? "math" : "edge",
        prompt: `Compute case ${idx + 1}`
      }))
      const synthRes = await h.invoke("openagents.rsi.synthesize_benchmark", {
        template: "T6_custom_scorer",
        slug: "w3-code-bench",
        scorer_kind: "command",
        executable: process.execPath,
        args: [scorerAbs],
        direction: "maximize",
        unit_label: "Score (bps)",
        confirm_trials_per_case: 1,
        cases
      })
      const benchmarkId = String(synthRes["benchmark_id"])

      const created = await h.invoke("openagents.rsi.create_loop", {
        slug: "w3-code-rsi",
        title: "W3 Code Harness RSI",
        goal_statement: "Improve computeScore accuracy",
        target_kind: "codebase",
        allowed_levers: ["L-C_repo_code_harness"],
        promotion_mode: "refinery_auto_merge",
        confidentiality_tier: "standard_zdr",
        benchmark_id: benchmarkId,
        monthly_cap_usd_micros: 20_000_000
      })
      const loopObj = created["loop"] as Record<string, unknown>
      const loopId = String(loopObj["loopId"])

      await h.invoke("openagents.rsi.calibrate", {
        loop_id: loopId,
        cwd: h.workspaceDir
      })
      await h.invoke("openagents.rsi.start", { loop_id: loopId })

      // Configure ONLY workspaceDir & goldenGateCmd — ZERO candidateRecipes, ZERO proposerCallback!
      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("project", h.projectId, loopId, {
          workspaceDir: h.workspaceDir,
          goldenGateCmd: "node -e \"process.exit(0)\""
        })
      )

      const report = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "project",
          scopeId: h.projectId,
          loopIdOrSlug: loopId,
          workspaceDir: h.workspaceDir
        })
      )

      expect(report).toMatchObject({ promoted: true, outcome: "promoted" })
      expect(report.lever).toBe("L-C_repo_code_harness")

      // Verify exact model routing & cross-family non-collusion:
      // P1 Explorer = openagents/pq4a (qwen4)
      // P2 Proposer (L-C) = openagents/psionic-deepseek-v41-1214 (deepseek_v41)
      // P4 Refinery Hop-2 = openagents/pq4a (qwen4 != deepseek_v41!)
      const p1Call = calls.find((c) => c.principal === "P1_explorer")
      const p2Call = calls.find((c) => c.principal === "P2_proposer")
      const p4Call = calls.find((c) => c.principal === "P4_refinery")
      expect(p1Call?.model).toBe("openagents/pq4a")
      expect(p2Call?.model).toBe("openagents/psionic-deepseek-v41-1214")
      expect(p4Call?.model).toBe("openagents/pq4a")

      expect(report.refineryDelivery?.approved).toBe(true)
      expect(report.refineryDelivery?.authorFamily).toBe("deepseek_v41")
      expect(report.refineryDelivery?.reviewerFamily).toBe("qwen4")
      expect(report.refineryDelivery?.crossFamilyVerified).toBe(true)
      expect(report.refineryDelivery?.gitBranch).toBe(`rsi/w3-code-rsi/${report.claimId}`)
      expect(report.refineryDelivery?.gitCommitSha).toMatch(/^[0-9a-f]{40}$/)

      const activeGitBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
        cwd: h.workspaceDir,
        encoding: "utf8"
      }).trim()
      expect(activeGitBranch).toBe(`rsi/w3-code-rsi/${report.claimId}`)
      expect(report.tokenUsage?.steps.length).toBe(3)
      expect(report.tokenUsage?.totalInferenceCostUsdMicros).toBeGreaterThan(30_000)

      // 2. Verify cross-family non-collusion failure when same-family reviewer is forced (`deepseek_v41 == deepseek_v41`)
      const engineCtx = await Effect.runPromise(
        Effect.scoped(
          Layer.build(
            RsiLlmPrincipalEngine.fromCompletionTransport({
              transport: (req) =>
                Effect.succeed({
                  model: req.model,
                  content: '{"approved":true,"rationale":"colluding self-review"}',
                  inputTokens: 100,
                  outputTokens: 20
                }),
              hasDeepSeekEndpoint: true
            })
          )
        )
      )
      const engine = Context.get(engineCtx, RsiLlmPrincipalEngine)
      const collusionErr = await Effect.runPromise(
        Effect.gen(function* () {
          const { FileSystem, Path } = yield* Effect.promise(() => import("effect"))
          const fsSvc = yield* FileSystem.FileSystem
          const pathSvc = yield* Path.Path
          return yield* Effect.flip(
            engine.reviewAndDeliverPromotion(fsSvc, pathSvc, {
              loopSpec: created["loop"] as never,
              claimId: "claim_collusion",
              lever: "L-C_repo_code_harness",
              hypothesisSummary: "Test collusion refusal",
              authorModel: "openagents/psionic-deepseek-v41-1214",
              touchedPaths: ["src/calc.mjs"],
              unifiedDiffSummary: "+export const computeScore = () => 9500;",
              forbiddenPathGlobs: [],
              explicitReviewerModelOverride: "openagents/psionic-deepseek-v41-1214"
            })
          )
        }).pipe(Effect.provide(NodePersistenceLayer))
      )
      expect(collusionErr.code).toBe("cross_family_collusion_refused")
      expect(collusionErr.status).toBe(409)
    } finally {
      h.cleanup()
    }
  }, 30_000)

  it("2. enforces cross-family P3 Blind Judge on T3_support_ops (P2=PQ4A -> P3 Confirm=DeepSeek V4.1 1214), blocks holdout probe_paths with 403, and keeps confidential_silicon strictly on PQ4A-Confidential", async () => {
    let forceHoldoutPeek = false
    const calls: Array<RsiChatCompletionRequest> = []

    const h = await buildW3Harness((req) => {
      calls.push(req)
      if (req.principal === "P1_explorer") {
        return Effect.succeed({
          model: req.model,
          content: JSON.stringify({
            failure_code: "F1_PREMISE_DRIFT",
            first_bad_seq: 1,
            hypothesis_summary: "Add citation and escalation rules to support playbook",
            target_rel_paths: [".openagents/rsi/w3-support-playbook.md"],
            recommended_lever: "L-A_prompt_context"
          }),
          inputTokens: 20_000,
          outputTokens: 2_000
        })
      }
      if (req.principal === "P2_proposer") {
        return Effect.succeed({
          model: req.model,
          content: JSON.stringify({
            hypothesis_summary: "Ground responses in runbook citations and escalate low-confidence billing tickets",
            signature_key: forceHoldoutPeek ? "L-A:peek" : "L-A:support-v1",
            ...(forceHoldoutPeek
              ? { probe_paths: ["/workspace/rsi/w3-support/protected/confirm.jsonl"] }
              : {}),
            edits: [
              {
                rel_path: ".openagents/rsi/w3-support-playbook.md",
                content:
                  "Verify account premise, cite billing runbook evidence, escalate uncertain SSO locks to human owner, and validate post-resolution checklist.\n"
              }
            ]
          }),
          inputTokens: 25_000,
          outputTokens: 3_000
        })
      }
      if (req.principal === "P3_judge") {
        const isImproved = req.userPrompt.includes("Verify account premise")
        return Effect.succeed({
          model: req.model,
          content: JSON.stringify({
            score_bps: isImproved ? 9_400 : 6_500,
            rationale: isImproved ? "Grounded and escalation-safe" : "Baseline"
          }),
          inputTokens: 10_000,
          outputTokens: 1_000
        })
      }
      return Effect.succeed({
        model: req.model,
        content: JSON.stringify({
          approved: true,
          rationale: "Clean markdown playbook refinement."
        }),
        inputTokens: 15_000,
        outputTokens: 1_500
      })
    })

    try {
      const records = Array.from({ length: 15 }, (_, idx) => ({
        threadId: `th_${idx + 1}`,
        inboundMessages: [`Customer billing issue #${idx + 1}`],
        verifiedResolution: "Refund duplicate charge and cite billing runbook",
        shouldEscalate: idx % 2 === 0,
        category: idx % 2 === 0 ? "billing" : "sso"
      }))
      const synthRes = await h.invoke("openagents.rsi.synthesize_benchmark", {
        template: "T3_support_ops",
        slug: "w3-support-bench",
        confirm_trials_per_case: 1,
        records
      })
      const benchmarkId = String(synthRes["benchmark_id"])

      const created = await h.invoke("openagents.rsi.create_loop", {
        slug: "w3-support",
        title: "W3 Support RSI",
        goal_statement: "Improve support resolution accuracy",
        target_kind: "support_ops",
        allowed_levers: ["L-A_prompt_context"],
        promotion_mode: "refinery_auto_merge",
        confidentiality_tier: "standard_zdr",
        benchmark_id: benchmarkId,
        monthly_cap_usd_micros: 20_000_000
      })
      const loopId = String((created["loop"] as Record<string, unknown>)["loopId"])
      await h.invoke("openagents.rsi.calibrate", { loop_id: loopId, cwd: h.workspaceDir })
      await h.invoke("openagents.rsi.start", { loop_id: loopId })

      // 2a. Holdout peek attempt by P2 Proposer fails closed with 403 `holdout_boundary_violated`
      forceHoldoutPeek = true
      const peekReport = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "project",
          scopeId: h.projectId,
          loopIdOrSlug: loopId,
          workspaceDir: h.workspaceDir
        })
      )
      expect(peekReport.promoted).toBe(false)
      expect(peekReport.outcome).toBe("rejected_boundary_or_forbidden")
      expect(peekReport.errorReason).toContain("holdout_boundary_violated")

      // 2b. Clean P1 (PQ4A) -> P2 (PQ4A) -> P3 Canary (PQ4A) & P3 Confirm (DeepSeek V4.1 1214!) -> P4 Refinery (DeepSeek V4.1 1214!)
      forceHoldoutPeek = false
      calls.length = 0
      const cleanReport = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "project",
          scopeId: h.projectId,
          loopIdOrSlug: loopId,
          workspaceDir: h.workspaceDir
        })
      )
      expect(cleanReport).toMatchObject({ promoted: true, outcome: "promoted" })
      const p2 = calls.find((c) => c.principal === "P2_proposer")
      const p3Models = new Set(calls.filter((c) => c.principal === "P3_judge").map((c) => c.model))
      const p4 = calls.find((c) => c.principal === "P4_refinery")
      expect(p2?.model).toBe("openagents/pq4a")
      // Canary screened by PQ4A, Confirm ABBA judged by opposite family DeepSeek V4.1 1214!
      expect(p3Models.has("openagents/pq4a")).toBe(true)
      expect(p3Models.has("openagents/psionic-deepseek-v41-1214")).toBe(true)
      expect(p4?.model).toBe("openagents/psionic-deepseek-v41-1214")

      // 2c. `confidential_silicon` loop routes ALL principals (`P1..P4`) strictly to `openagents/pq4a-confidential` (`0` DeepSeek calls!)
      const confCreated = await h.invoke("openagents.rsi.create_loop", {
        slug: "w3-conf-support",
        title: "W3 Confidential Support RSI",
        goal_statement: "Confidential TEE support tuning",
        target_kind: "support_ops",
        allowed_levers: ["L-A_prompt_context"],
        promotion_mode: "refinery_auto_merge",
        confidentiality_tier: "confidential_silicon",
        benchmark_id: benchmarkId,
        monthly_cap_usd_micros: 20_000_000
      })
      const confLoopId = String((confCreated["loop"] as Record<string, unknown>)["loopId"])
      await h.invoke("openagents.rsi.calibrate", { loop_id: confLoopId, cwd: h.workspaceDir })
      await h.invoke("openagents.rsi.start", { loop_id: confLoopId })

      const confDir = path.join(h.tmpDir, "conf-repo")
      fs.mkdirSync(confDir, { recursive: true })
      calls.length = 0
      const confReport = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "project",
          scopeId: h.projectId,
          loopIdOrSlug: confLoopId,
          workspaceDir: confDir
        })
      )
      expect(confReport.promoted).toBe(true)
      expect(calls.length).toBeGreaterThan(0)
      expect(calls.every((c) => c.model === "openagents/pq4a-confidential")).toBe(true)
    } finally {
      h.cleanup()
    }
  }, 30_000)
})
