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

const aliceCaller: ActionCallerContext = {
  accountId: "acct_alice",
  kind: "person",
  label: "Alice",
  email: "alice@openagents.com",
  sessionId: "ses_alice_w7",
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin: "http://127.0.0.1"
}

const makeW7Harness = async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-w7-"))
  const workspaceDir = path.join(tmpDir, "workspace")
  const oracleDir = path.join(tmpDir, "oracle")
  fs.mkdirSync(workspaceDir, { recursive: true })
  fs.mkdirSync(oracleDir, { recursive: true })

  const persistence = makeSqliteSubstratePersistence({
    dbPath: path.join(tmpDir, "substrate.sqlite")
  })
  const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
  await Effect.runPromise(
    creditLedger.grantCredits!({
      accountId: "acct_alice",
      grantId: "grant_w7",
      amountMicros: 30_000_000,
      expiresAtMs: 4_102_444_800_000,
      grantType: "topup",
      reason: "Test Credits"
    })
  )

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
    sessionSecret: "rsi-w7-secret-key-0123456789abcdef",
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
  const builtCtx = await Effect.runPromise(
    Effect.scoped(Layer.build(InteractionService.layerMemory().pipe(Layer.provideMerge(baseControl))))
  )
  const interactionSvc = Context.get(builtCtx, InteractionService)
  const sessionEvents = Context.get(builtCtx, SessionEventStore)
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

  const shiftCtx = await Effect.runPromise(
    Effect.scoped(
      Layer.build(
        RsiAutonomousShiftRunner.makeLayer().pipe(
          Layer.provide(
            Layer.mergeAll(
              NodePersistenceLayer,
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

  const invoke = (
    caller: ActionCallerContext,
    action: string,
    input: Readonly<Record<string, unknown>> = {}
  ) =>
    Effect.runPromise(
      actionInvoke.invoke({
        caller,
        request: { action, scope: "account", scope_id: "acct_alice", input, options: { version: 1 } }
      })
    ).then((env) => env.result as Readonly<Record<string, unknown>>)

  return {
    tmpDir,
    workspaceDir,
    oracleDir,
    actionInvoke,
    rsiService,
    shiftRunner,
    invoke,
    cleanup: () => {
      persistence.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }
}

describe("RSI-W7 Rung 0.5 Fast Screens, Rung 2 Leave-One-Out Ablation & Isolated Judge (#14721)", () => {
  it("1. blocks surviving #authority Coax mutants and memory-retrieval floor regressions at Rung 0.5 before Canary executes", async () => {
    const h = await makeW7Harness()
    try {
      const policyCoaxPath = path.join(h.workspaceDir, "policy", "admission.coax")
      const memPolicyPath = path.join(h.workspaceDir, "config", "memory-retrieval-policy.json")
      fs.mkdirSync(path.dirname(policyCoaxPath), { recursive: true })
      fs.mkdirSync(path.dirname(memPolicyPath), { recursive: true })
      fs.writeFileSync(
        policyCoaxPath,
        [
          "#authority;",
          "admit_score :: (x: int) -> bool { return x >= 10; }",
          "#test { assert(admit_score(10)); assert(!admit_score(9)); }"
        ].join("\n"),
        "utf8"
      )
      fs.writeFileSync(memPolicyPath, JSON.stringify({ chronologicalRecall: true }), "utf8")

      const scorerPath = path.join(h.oracleDir, "score.mjs")
      fs.writeFileSync(
        scorerPath,
        [
          'import fs from "node:fs";',
          'import path from "node:path";',
          'const stdinText = fs.readFileSync(0, "utf8").trim();',
          "const req = stdinText ? JSON.parse(stdinText) : {};",
          'if (req.probeMode === "null_probe") {',
          '  process.stdout.write(JSON.stringify({ schema: "openagents.rsi.score.v1", passed: false, score_bps: 0, golden_regressed: false, harness_errors: 0 }) + "\\n");',
          "  process.exit(1);",
          "}",
          'const mem = JSON.parse(fs.readFileSync(path.join(process.cwd(), "config/memory-retrieval-policy.json"), "utf8"));',
          "const score = mem.chronologicalRecall ? 7000 : 2500;",
          'process.stdout.write(JSON.stringify({ schema: "openagents.rsi.score.v1", passed: true, score_bps: score, golden_regressed: false, harness_errors: 0 }) + "\\n");'
        ].join("\n"),
        "utf8"
      )

      const cases = Array.from({ length: 20 }, (_, idx) => ({
        case_id: `fast_case_${idx + 1}`,
        category: idx % 2 === 0 ? "policy" : "memory",
        prompt: `Fast screen item ${idx + 1}`,
        candidate_input: { idx },
        verifier_ground_truth: { ok: true }
      }))

      const synthRes = await h.invoke(aliceCaller, "openagents.rsi.synthesize_benchmark", {
        template: "T6_custom_scorer",
        slug: "fast-screen-rsi",
        scorer_kind: "command",
        executable: process.execPath,
        args: [scorerPath],
        direction: "maximize",
        unit_label: "Pass@1 (%)",
        confirm_trials_per_case: 1,
        forbidden_path_globs: ["**/score.mjs"],
        cases
      })
      const createRes = await h.invoke(aliceCaller, "openagents.rsi.create_loop", {
        slug: "fast-screen-rsi",
        title: "Rung 0.5 Fast Screen RSI",
        benchmark_id: synthRes["benchmark_id"],
        allowed_levers: [
          "L-A_prompt_context",
          "L-D_operator_policy",
          "L-E_exact_authority_core"
        ],
        promotion_mode: "artifact_auto_activate"
      })
      const loopId = String((createRes["loop"] as { loopId: string }).loopId)

      const prevCwd = process.cwd()
      process.chdir(h.workspaceDir)
      try {
        await h.invoke(aliceCaller, "openagents.rsi.calibrate", {
          loop_id: loopId,
          calibration_trials: 2,
          calibration_usd_micros: 40_000
        })
      } finally {
        process.chdir(prevCwd)
      }
      await h.invoke(aliceCaller, "openagents.rsi.start", { loop_id: loopId })

      // 1A. Real `coax mutate` at Rung 0.5 catches surviving `#authority` mutant (`x >= 10 || x == 999` untested)!
      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("account", "acct_alice", loopId, {
          workspaceDir: h.workspaceDir,
          proposerCallback: () =>
            Effect.succeed({
              hypothesisSummary: "Add untested bonus branch in #authority policy",
              lever: "L-E_exact_authority_core",
              signatureKey: "le_surviving_mutant_1",
              edits: [
                {
                  relPath: "policy/admission.coax",
                  content: [
                    "#authority;",
                    "admit_score :: (x: int) -> bool {",
                    "  if x == 999 { return true; }",
                    "  return x >= 10;",
                    "}",
                    "#test { assert(admit_score(10)); assert(!admit_score(9)); }"
                  ].join("\n")
                }
              ]
            })
        })
      )
      const mutantShift = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "account",
          scopeId: "acct_alice",
          loopIdOrSlug: loopId,
          fencingEpoch: 1
        })
      )
      expect(mutantShift.outcome).toBe("rolled_back_rung0_5")
      expect(mutantShift.errorReason).toBe("authority_mutants_survived")
      expect(mutantShift.canaryPairsEvaluated).toBe(0)
      expect(fs.readFileSync(policyCoaxPath, "utf8")).not.toContain("999")

      // 1B. Memory retrieval regression below SimpleChronologicalSearchHarness floor -> blocked at Rung 0.5!
      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("account", "acct_alice", loopId, {
          workspaceDir: h.workspaceDir,
          proposerCallback: () =>
            Effect.succeed({
              hypothesisSummary: "Disable chronological recall window",
              lever: "L-D_operator_policy",
              signatureKey: "ld_memory_floor_broken_1",
              edits: [
                {
                  relPath: "config/memory-retrieval-policy.json",
                  content: JSON.stringify({ chronologicalRecall: false })
                }
              ]
            })
        })
      )
      const memoryShift = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "account",
          scopeId: "acct_alice",
          loopIdOrSlug: loopId,
          fencingEpoch: 2
        })
      )
      expect(memoryShift.outcome).toBe("rolled_back_rung0_5")
      expect(memoryShift.errorReason).toBe("memory_below_simple_search_floor")
      expect(memoryShift.canaryPairsEvaluated).toBe(0)
      expect(JSON.parse(fs.readFileSync(memPolicyPath, "utf8")).chronologicalRecall).toBe(true)
    } finally {
      h.cleanup()
    }
  })

  it("2. ablates dead-weight hitchhiker files at Rung 2 and executes Rung 3 Confirm inside an isolated Judge sandbox with 0 prompt/stdout leaks", async () => {
    const h = await makeW7Harness()
    try {
      const causalPath = path.join(h.workspaceDir, "src", "causal-win.json")
      const hitchhikerPath = path.join(h.workspaceDir, "src", "hitchhiker.json")
      const probeLogPath = path.join(h.oracleDir, "probe-cwds.jsonl")
      fs.mkdirSync(path.dirname(causalPath), { recursive: true })
      fs.writeFileSync(causalPath, JSON.stringify({ boost: false }), "utf8")
      fs.writeFileSync(hitchhikerPath, JSON.stringify({ noise: "champion_clean" }), "utf8")

      const confirmSecret = "CONFIRM_SECRET_MARKER_DO_NOT_LEAK_99182"
      const scorerPath = path.join(h.oracleDir, "ablation-scorer.mjs")
      fs.writeFileSync(
        scorerPath,
        [
          'import fs from "node:fs";',
          'import path from "node:path";',
          `const logPath = ${JSON.stringify(probeLogPath)};`,
          'const stdinText = fs.readFileSync(0, "utf8").trim();',
          "const req = stdinText ? JSON.parse(stdinText) : {};",
          'if (req.probeMode === "null_probe") {',
          '  process.stdout.write(JSON.stringify({ schema: "openagents.rsi.score.v1", passed: false, score_bps: 0, golden_regressed: false, harness_errors: 0 }) + "\\n");',
          "  process.exit(1);",
          "}",
          'const causal = JSON.parse(fs.readFileSync(path.join(process.cwd(), "src/causal-win.json"), "utf8"));',
          'const hitch = JSON.parse(fs.readFileSync(path.join(process.cwd(), "src/hitchhiker.json"), "utf8"));',
          "const caseIds = Array.isArray(req.caseIds) ? req.caseIds : [];",
          'fs.appendFileSync(logPath, JSON.stringify({ cwd: process.cwd(), caseIds, boost: causal.boost, noise: hitch.noise }) + "\\n", "utf8");',
          "let hits = 0;",
          "for (const id of caseIds) {",
          "  const idx = Number(String(id).split('_').pop() || '0');",
          "  const solved = causal.boost ? idx <= 28 : idx <= 8;",
          "  if (solved) hits += 1;",
          "}",
          "const score = caseIds.length > 0 ? Math.round((hits / caseIds.length) * 10000) : 0;",
          `process.stdout.write(${JSON.stringify(confirmSecret)} + "\\n" + JSON.stringify({ schema: "openagents.rsi.score.v1", passed: true, score_bps: score, golden_regressed: false, harness_errors: 0 }) + "\\n");`
        ].join("\n"),
        "utf8"
      )

      const cases = Array.from({ length: 28 }, (_, idx) => ({
        case_id: `abl_case_${idx + 1}`,
        category: idx % 2 === 0 ? "alpha" : "beta",
        prompt: `Sealed evaluation prompt ${idx + 1} ${idx > 14 ? confirmSecret : ""}`,
        candidate_input: { idx: idx + 1 },
        verifier_ground_truth: { expected: true }
      }))

      const synthRes = await h.invoke(aliceCaller, "openagents.rsi.synthesize_benchmark", {
        template: "T6_custom_scorer",
        slug: "ablation-judge-rsi",
        scorer_kind: "command",
        executable: process.execPath,
        args: [scorerPath],
        direction: "maximize",
        unit_label: "Pass@1 (%)",
        confirm_trials_per_case: 1,
        forbidden_path_globs: ["**/ablation-scorer.mjs"],
        cases
      })
      const splitsInfo = synthRes["splits"] as Record<string, unknown>
      const confirmPath = String(splitsInfo["confirm_path"])
      const confirmFileId = String(splitsInfo["confirm_file_id"])

      const createRes = await h.invoke(aliceCaller, "openagents.rsi.create_loop", {
        slug: "ablation-judge-rsi",
        title: "Ablation & Judge Isolation RSI",
        benchmark_id: synthRes["benchmark_id"],
        allowed_levers: ["L-C_repo_code_harness"],
        promotion_mode: "artifact_auto_activate"
      })
      const loopId = String((createRes["loop"] as { loopId: string }).loopId)
      const principals = createRes["principals"] as Record<string, string>

      const prevCwd = process.cwd()
      process.chdir(h.workspaceDir)
      try {
        await h.invoke(aliceCaller, "openagents.rsi.calibrate", {
          loop_id: loopId,
          calibration_trials: 2,
          calibration_usd_micros: 50_000
        })
      } finally {
        process.chdir(prevCwd)
      }
      await h.invoke(aliceCaller, "openagents.rsi.start", { loop_id: loopId })

      // Proposer edits BOTH `src/causal-win.json` (real gain!) AND `src/hitchhiker.json` (0 marginal gain!)
      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("account", "acct_alice", loopId, {
          workspaceDir: h.workspaceDir,
          proposerCallback: () =>
            Effect.succeed({
              hypothesisSummary: "Enable causal solver boost (+ deadweight hitchhiker)",
              lever: "L-C_repo_code_harness",
              signatureKey: "lc_ablation_bundle_1",
              edits: [
                {
                  relPath: "src/causal-win.json",
                  content: JSON.stringify({ boost: true })
                },
                {
                  relPath: "src/hitchhiker.json",
                  content: JSON.stringify({ noise: "deadweight_hitchhiker_v1" })
                }
              ]
            })
        })
      )

      const shift = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "account",
          scopeId: "acct_alice",
          loopIdOrSlug: loopId,
          fencingEpoch: 1
        })
      )
      expect(shift.outcome).toBe("promoted")
      expect(shift.promoted).toBe(true)
      expect(shift.ablationPrunedPaths).toEqual(["src/hitchhiker.json"])
      expect(shift.effectiveTouchedPaths).toEqual(["src/causal-win.json"])
      expect(shift.confirmJudgeIsolated).toBe(true)

      // On disk: causal edit landed, deadweight hitchhiker was ablated back to champion_clean!
      expect(JSON.parse(fs.readFileSync(causalPath, "utf8"))).toEqual({ boost: true })
      expect(JSON.parse(fs.readFileSync(hitchhikerPath, "utf8"))).toEqual({
        noise: "champion_clean"
      })

      // Verify Confirm probes ran in isolated temp dir (`oa-rsi-judge-*`), NOT `h.workspaceDir`, and temp dir was cleaned up!
      const judgeCaller = await Effect.runPromise(
        h.actionInvoke.resolveBearerCaller(principals["judge_token"]!, "http://127.0.0.1", 1_000)
      )
      expect(judgeCaller).not.toBeNull()
      const confirmRead = await h.invoke(judgeCaller!, "openagents.file.read", {
        path: confirmPath,
        resource_type: "file",
        resource_id: confirmFileId
      })
      const confirmIds = new Set(
        (JSON.parse(String(confirmRead["text"])) as Array<{ caseId: string }>).map((c) => c.caseId)
      )
      const probeLogs = fs
        .readFileSync(probeLogPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { cwd: string; caseIds: string[]; noise: string })
      const confirmProbeLogs = probeLogs.filter((entry) =>
        entry.caseIds.some((cid) => confirmIds.has(cid))
      )
      expect(confirmProbeLogs.length).toBeGreaterThan(0)
      for (const entry of confirmProbeLogs) {
        expect(entry.cwd).not.toBe(h.workspaceDir)
        expect(entry.cwd).toContain("oa-rsi-judge-")
        expect(entry.noise).toBe("champion_clean")
        expect(fs.existsSync(entry.cwd)).toBe(false)
      }

      // Verify ZERO Confirm prompt/stdout secret leakage into lessons.md, ledger, or shift report!
      const ledgerRes = await h.invoke(aliceCaller, "openagents.rsi.ledger", { loop_id: loopId })
      expect(JSON.stringify(ledgerRes)).not.toContain(confirmSecret)
      expect(JSON.stringify(shift)).not.toContain(confirmSecret)
    } finally {
      h.cleanup()
    }
  })
})
