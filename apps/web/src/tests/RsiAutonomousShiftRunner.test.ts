/**
 * End-to-End `@effect/vitest` Suite for RSI Phase R7 (`#14594`):
 * Self-Driving `RsiAutonomousShiftRunner` Wired Into `SubstrateSchedulerDaemon`.
 *
 * Zero mocks of `#authority` policy or `RsiScorerRunner`:
 * - Uses a real temporary workspace directory + real OS Node subprocess scorer (`process.execPath`).
 * - Verifies Shift 1 SPRT early futility bailout (stopping early on Canary, saving subprocess compute,
 *   rolling back workspace bytes, debiting exact USD-micros, and distilling dead end into `lessons.md`
 *   with `0` `Confirm` holdout leakage).
 * - Verifies Shift 2 driven by `SubstrateSchedulerDaemon` (`TestClock`) skipping Shift 1's dead end,
 *   fitting thresholds via native deterministic `ReAnchor` 5-fold group CV (`$0.00` LLM token cost),
 *   ascending `Rung 0..3` (paired `ABBA` blind `Confirm` Judge), promoting Champion `#1` via Two-Hop
 *   Release Refinery (`reviewer != author`), and streaming `_card: "rsi_promotion"` into `SessionEventStore`.
 * - Verifies 4-tripwire USD cutoffs (`85%` `conserve_double` + `L-F` block, `$5.00` reserve floor
 *   `awaiting_budget_topup` with `$0` spend, reactive top-up auto-resume), `L-F` `SurgeryJobSpec`
 *   escalation, `403` holdout isolation, `forbiddenPathGlobs`, and DSE's 6 invariants.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { RSI_RUN_SHIFT_ACTION } from "@openagentsinc/shared/action-catalog.ts"
import {
  BEHAVIORAL_SURGERY_CONTRACT,
  validateSurgeryJobSpec
} from "@openagentsinc/shared/behavioral-surgery.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import { extractMessageRsiCards } from "@openagentsinc/ui/ai"
import { deriveConversationRsiLoopSnapshot } from "../client/components/rsiSidebarBridge.ts"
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
import {
  RsiAutonomousShiftRunner
} from "../server/RsiAutonomousShiftRunner.ts"
import { RsiBenchmarkSynthesizer } from "../server/RsiBenchmarkSynthesizer.ts"
import { RsiLoopService } from "../server/RsiLoopService.ts"
import {
  REANCHOR_OPTIMIZER_ID,
  validateDseCandidateInvariants
} from "../server/rsiReanchorFitter.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import {
  loadConversationSnapshot,
  SessionEventStore
} from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import {
  makeSubstrateSchedulerDaemon,
  SubstrateSchedulerDaemon
} from "../server/SubstrateSchedulerDaemon.ts"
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

const aliceCaller: ActionCallerContext = {
  accountId: "acct_alice",
  kind: "person",
  label: "Alice",
  email: "alice@openagents.com",
  sessionId: "ses_alice_r7",
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin: "http://127.0.0.1"
}

interface BuiltR7Harness {
  readonly tmpDir: string
  readonly workspaceDir: string
  readonly oracleDir: string
  readonly projectId: string
  readonly actionInvoke: ActionInvokeService["Service"]
  readonly creditLedger: CreditLedgerService["Service"]
  readonly sessionEvents: SessionEventStore["Service"]
  readonly workspaceFunctions: WorkspaceFunctionService["Service"]
  readonly substrate: AutonomousSubstrateService["Service"]
  readonly dogfoodSystems: DogfoodSystemsService["Service"]
  readonly machineSvc: WorkspaceMachineService["Service"]
  readonly rsiService: RsiLoopService["Service"]
  readonly shiftRunner: RsiAutonomousShiftRunner["Service"]
  readonly schedulerDaemon: SubstrateSchedulerDaemon["Service"]
  readonly persistence: ReturnType<typeof makeSqliteSubstratePersistence>
  readonly invoke: (
    caller: ActionCallerContext,
    action: string,
    input?: Readonly<Record<string, unknown>>
  ) => Promise<Readonly<Record<string, unknown>>>
  readonly cleanup: () => void
}

const makeR7ShiftHarness = async (opts?: {
  readonly initialCreditMicros?: number | undefined
}): Promise<BuiltR7Harness> => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-r7-e2e-"))
  const workspaceDir = path.join(tmpDir, "target-repo")
  const oracleDir = path.join(tmpDir, "sealed-oracle")
  fs.mkdirSync(workspaceDir, { recursive: true })
  fs.mkdirSync(oracleDir, { recursive: true })

  const sqlitePath = path.join(tmpDir, "substrate.sqlite")
  const persistence = makeSqliteSubstratePersistence({ dbPath: sqlitePath })

  const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
  const initialCredits = opts?.initialCreditMicros ?? 25_000_000 // $25.00
  if (initialCredits > 0 && creditLedger.grantCredits) {
    await Effect.runPromise(
      creditLedger.grantCredits({
        accountId: "acct_alice",
        grantId: "grant_init_r7",
        amountMicros: initialCredits,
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
    sessionSecret: "rsi-phase-r7-secret-key-0123456789abcdef",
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
    teamProjects.upsertProject("acct_alice", {
      name: "Acme Support Escalation Router",
      githubRepo: "acme/support-router"
    })
  )
  const projectId = proj.id

  const dogfoodSystems = DogfoodSystemsService.makeMemory({
    actionInvoke,
    autonomousSubstrate: substrate,
    interactionService: interactionSvc,
    persistence
  })

  const synthLayer = RsiBenchmarkSynthesizer.Live.pipe(Layer.provide(NodePersistenceLayer))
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

  const shiftRunnerLayer = RsiAutonomousShiftRunner.makeLayer().pipe(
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
  const shiftCtx = await Effect.runPromise(Effect.scoped(Layer.build(shiftRunnerLayer)))
  const shiftRunner = Context.get(shiftCtx, RsiAutonomousShiftRunner)

  const schedulerDaemon = await Effect.runPromise(
    makeSubstrateSchedulerDaemon({
      config: {
        enabled: true,
        tickIntervalMs: 5_000,
        maxBackoffMs: 30_000,
        leaseTtlMs: 30_000,
        jitterBps: 0,
        maxConsecutiveFailures: 3,
        holderId: "sched_r7_leader",
        leaseKey: "substrate:r7:primary",
        fleetProbeEnabled: false,
        slackSupportBridgeEnabled: false
      },
      actionInvoke,
      autonomousSubstrate: substrate,
      workspaceFunctions,
      workspaceMachines: machineSvc,
      dogfoodSystems,
      rsiShiftRunner: shiftRunner,
      persistence
    })
  )

  const invoke = async (
    caller: ActionCallerContext,
    action: string,
    input: Readonly<Record<string, unknown>> = {}
  ): Promise<Readonly<Record<string, unknown>>> => {
    const env = await Effect.runPromise(
      actionInvoke.invoke({
        caller,
        request: {
          action,
          scope: "project",
          scope_id: projectId,
          input,
          options: { version: 1 }
        }
      })
    )
    return (env.result ?? {}) as Readonly<Record<string, unknown>>
  }

  const cleanup = () => {
    persistence.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  return {
    tmpDir,
    workspaceDir,
    oracleDir,
    projectId,
    actionInvoke,
    creditLedger,
    sessionEvents,
    workspaceFunctions,
    substrate,
    dogfoodSystems,
    machineSvc,
    rsiService,
    shiftRunner,
    schedulerDaemon,
    persistence,
    invoke,
    cleanup
  }
}

/**
 * Writes a real Node subprocess scorer + oracle dataset + initial `policy.json` (`threshold = 0.82`).
 * - Positives have System One probability in `[0.38, 0.72]` (caught when threshold <= `0.36`, missed at `0.82` and `0.99`).
 * - Hard negatives have System One probability in `[0.04, 0.22]`; borderline negatives have `0.86` (falsely triggered at `0.82` vs `0.99`? Wait:
 *   Wait! To make `threshold = 0.99` REGRESS on Canary relative to `threshold = 0.82`:
 *   Give half of cases positive prob `0.88` (caught at `0.82`, MISSED at `0.99`!) and the other half positive prob `0.48` (missed at `0.82`, CAUGHT at `~0.35`!), plus true negatives at `0.12` (correctly negative at all three)!
 *   Look at how clean that truth table is:
 *   - True negatives (`prob = 0.12, truth = false`): `0.35`, `0.82`, and `0.99` ALL score `10_000`!
 *   - High-confidence positives (`prob = 0.88, truth = true`): `0.82` scores `10_000`, `0.99` scores `0` (REGRESSION vs `0.82` -> triggers SPRT bailout!), `0.35` scores `10_000`!
 *   - Medium-confidence positives (`prob = 0.48, truth = true`): `0.82` scores `0`, `0.99` scores `0`, `0.35` (fitted by ReAnchor!) scores `10_000` (RESCUE vs `0.82` -> wins Dev & Confirm ABBA!)!
 */
const setupRealDecisionScorerFixture = (workspaceDir: string, oracleDir: string) => {
  const cases: Array<{
    readonly caseId: string
    readonly category: string
    readonly groupId: string
    readonly prob: number
    readonly truth: boolean
    readonly prompt: string
  }> = []

  // Build 30 stratified cases across 3 categories (`billing`, `incident`, `security`)
  // Every group of 3 has:
  //   - 1 high-prob positive (`prob = 0.88, truth = true`) -> 0.82 passes, 0.99 FAILS (regression!)
  //   - 1 medium-prob positive (`prob = 0.48, truth = true`) -> 0.82 FAILS, ReAnchor (~0.30) PASSES (rescue!)
  //   - 1 low-prob negative (`prob = 0.12, truth = false`) -> 0.82 PASSES, ReAnchor (~0.30) PASSES!
  // So:
  //   - Champion #0 (`0.82`) baseline score = 20/30 = ~6,667 bps!
  //   - Shift 1 Bad Candidate (`0.99`) score = 10/30 = ~3,333 bps (regresses on high-prob positives -> SPRT bailout!)
  //   - Shift 2 ReAnchor Candidate (`(0.12 + 0.48)/2 = 0.30`) score = 30/30 = 10,000 bps (rescues all medium-prob positives with 0 regressions -> promotes!)
  const cats = ["billing", "incident", "security"] as const
  for (let i = 0; i < 45; i += 1) {
    const cat = cats[i % cats.length]!
    // 3 in every 9: high-prob positive (0.88, truth=true) -> regresses at 0.99 (triggers SPRT bailout on Canary!)
    // 4 in every 9: medium-prob positive (0.48, truth=true) -> rescued by ReAnchor (~0.30), >= 6 Confirm rescues (McNemar p <= 0.0156 <= 0.05!)
    // 2 in every 9: low-prob negative (0.12, truth=false) -> anchors lower midpoint at 0.30 across all 5 CV folds!
    const m = i % 9
    const prob = m < 3 ? 0.88 : m < 7 ? 0.48 : 0.12
    const truth = m < 7
    cases.push({
      caseId: `case_${String(i + 1).padStart(2, "0")}`,
      category: cat,
      groupId: `grp_${i % 10}`,
      prob,
      truth,
      prompt: `Support escalation case ${i + 1} (${cat}) SECRET_CASE_TOKEN_${i + 1}`
    })
  }

  const oracleTable: Record<string, { readonly prob: number; readonly truth: boolean }> = {}
  for (const c of cases) {
    oracleTable[c.caseId] = { prob: c.prob, truth: c.truth }
  }
  const oraclePath = path.join(oracleDir, "ground-truth.json")
  const logPath = path.join(oracleDir, "scorer-invocations.jsonl")
  fs.writeFileSync(oraclePath, JSON.stringify(oracleTable, null, 2), "utf8")
  fs.writeFileSync(logPath, "", "utf8")

  const initialPolicyDoc = {
    model_identity: "elephant-1-b3f8a934",
    prompt_spec: "Decide whether an inbound customer thread requires immediate engineering escalation.",
    decision: {
      thresholds: {
        needs_escalation: 0.82
      }
    }
  }
  const policyPath = path.join(workspaceDir, "policy.json")
  fs.writeFileSync(policyPath, `${JSON.stringify(initialPolicyDoc, null, 2)}\n`, "utf8")

  const goldenScriptPath = path.join(workspaceDir, "golden-check.mjs")
  fs.writeFileSync(
    goldenScriptPath,
    [
      'import fs from "node:fs";',
      'const doc = JSON.parse(fs.readFileSync("policy.json", "utf8"));',
      'if (doc.model_identity !== "elephant-1-b3f8a934") process.exit(1);',
      'const t = doc?.decision?.thresholds?.needs_escalation;',
      'if (typeof t !== "number" || t < 0 || t > 1) process.exit(1);',
      "process.exit(0);"
    ].join("\n"),
    "utf8"
  )

  const scorerScriptPath = path.join(oracleDir, "real-scorer.mjs")
  fs.writeFileSync(
    scorerScriptPath,
    [
      'import fs from "node:fs";',
      'import path from "node:path";',
      `const oracle = JSON.parse(fs.readFileSync(${JSON.stringify(oraclePath)}, "utf8"));`,
      `const logPath = ${JSON.stringify(logPath)};`,
      'const stdinText = fs.readFileSync(0, "utf8").trim();',
      "const req = stdinText ? JSON.parse(stdinText) : {};",
      'if (req.probeMode === "null_probe") {',
      '  process.stdout.write(JSON.stringify({ schema: "openagents.rsi.score.v1", passed: false, score_bps: 0, golden_regressed: false, harness_errors: 0 }) + "\\n");',
      "  process.exit(1);",
      "}",
      'const policyFile = path.join(process.cwd(), "policy.json");',
      "if (!fs.existsSync(policyFile)) {",
      '  process.stdout.write(JSON.stringify({ schema: "openagents.rsi.score.v1", passed: false, score_bps: 0, golden_regressed: true, harness_errors: 0 }) + "\\n");',
      "  process.exit(1);",
      "}",
      'const policy = JSON.parse(fs.readFileSync(policyFile, "utf8"));',
      'if (policy.model_identity !== "elephant-1-b3f8a934") {',
      '  process.stdout.write(JSON.stringify({ schema: "openagents.rsi.score.v1", passed: false, score_bps: 0, golden_regressed: true, harness_errors: 0 }) + "\\n");',
      "  process.exit(0);",
      "}",
      "const threshold = Number(policy?.decision?.thresholds?.needs_escalation ?? 0.5);",
      "const ids = Array.isArray(req.caseIds) && req.caseIds.length > 0 ? req.caseIds : Object.keys(oracle);",
      "let hits = 0;",
      "for (const id of ids) {",
      "  const item = oracle[id];",
      "  if (!item) continue;",
      "  const pred = item.prob >= threshold;",
      "  if (pred === item.truth) hits += 1;",
      "}",
      "const scoreBps = ids.length > 0 ? Math.round((hits / ids.length) * 10000) : 0;",
      'fs.appendFileSync(logPath, JSON.stringify({ probeMode: req.probeMode, caseIds: ids, threshold, scoreBps }) + "\\n", "utf8");',
      'process.stdout.write(JSON.stringify({ schema: "openagents.rsi.score.v1", passed: true, score_bps: scoreBps, golden_regressed: false, harness_errors: 0 }) + "\\n");'
    ].join("\n"),
    "utf8"
  )

  return {
    cases,
    policyPath,
    initialPolicyText: fs.readFileSync(policyPath, "utf8"),
    goldenScriptPath,
    scorerScriptPath,
    logPath
  }
}

describe("RSI Phase R7: Self-Driving RsiAutonomousShiftRunner + SubstrateSchedulerDaemon E2E (#14594)", () => {
  it("1. drives multi-shift autonomous progression: Shift 1 SPRT bailout & dead-end distillation -> Shift 2 Scheduler tick + ReAnchor 5-fold CV fit -> Rung 0..3 ABBA Confirm promotion + Two-Hop Refinery + live SessionEventStore chat receipt", async () => {
    const h = await makeR7ShiftHarness({ initialCreditMicros: 25_000_000 })
    try {
      const fx = setupRealDecisionScorerFixture(h.workspaceDir, h.oracleDir)

      // Synthesize T6_custom_scorer with real OS Node subprocess (`process.execPath`)
      const synthRes = await h.invoke(aliceCaller, "openagents.rsi.synthesize_benchmark", {
        template: "T6_custom_scorer",
        slug: "support-escalation-rsi",
        scorer_kind: "command",
        executable: process.execPath,
        args: [fx.scorerScriptPath],
        direction: "maximize",
        unit_label: "Pass@1 (%)",
        confirm_trials_per_case: 2,
        forbidden_path_globs: ["**/golden-check.mjs", "**/real-scorer.mjs", "**/*.test.*"],
        cases: fx.cases.map((c) => ({
          case_id: c.caseId,
          category: c.category,
          prompt: c.prompt,
          candidate_input: {
            groupId: c.groupId,
            probabilities: { needs_escalation: c.prob }
          },
          verifier_ground_truth: {
            expectedBooleans: { needs_escalation: c.truth }
          }
        }))
      })
      const benchmarkId = String(synthRes["benchmark_id"])
      const splitsInfo = synthRes["splits"] as Record<string, unknown>
      const confirmPath = String(splitsInfo["confirm_path"])
      const confirmFileId = String(splitsInfo["confirm_file_id"])

      // Create loop linked to live conversation `conv_rsi_live_1`
      const createRes = await h.invoke(aliceCaller, "openagents.rsi.create_loop", {
        slug: "support-escalation-rsi",
        title: "Support Escalation Triage RSI",
        goal_statement: "Calibrate escalation thresholds & policies for maximum Pass@1.",
        benchmark_id: benchmarkId,
        conversation_id: "conv_rsi_live_1",
        promotion_mode: "refinery_auto_merge",
        allowed_levers: [
          "L-A_prompt_context",
          "L-C_repo_code_harness",
          "L-D_operator_policy",
          "L-F_sovereign_lora"
        ],
        monthly_cap_usd_micros: 15_000_000,
        min_account_floor_usd_micros: 5_000_000,
        max_experiment_usd_micros: 2_000_000
      })
      const loopSpec = createRes["loop"] as { readonly loopId: string; readonly slug: string }
      const loopId = loopSpec.loopId
      const principals = createRes["principals"] as Record<string, string>

      // Read Confirm case prompts via Judge so we can verify ZERO Confirm prompt leakage in `lessons.md`!
      const judgeCallerResolved = await Effect.runPromise(
        h.actionInvoke.resolveBearerCaller(principals["judge_token"]!, "http://127.0.0.1", 1_000)
      )
      expect(judgeCallerResolved).not.toBeNull()
      const judgeConfirmRead = await h.invoke(judgeCallerResolved!, "openagents.file.read", {
        path: confirmPath,
        resource_type: "file",
        resource_id: confirmFileId
      })
      const confirmCasesDecoded = JSON.parse(String(judgeConfirmRead["text"])) as Array<{
        readonly caseId: string
        readonly prompt: string
      }>
      expect(confirmCasesDecoded.length).toBeGreaterThanOrEqual(6)

      // Calibrate Day-Zero against real Node subprocess scorer (with cwd = workspaceDir via synthesizer)
      const bundle = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const rec = yield* h.rsiService.getLoopRecordInternal("project", h.projectId, loopId)
            return rec
          })
        )
      )
      expect(bundle).not.toBeNull()

      // Run `openagents.rsi.calibrate` with process cwd inside workspaceDir temporarily so real scorer finds policy.json
      const prevCwd = process.cwd()
      process.chdir(h.workspaceDir)
      let calibRes: Readonly<Record<string, unknown>>
      try {
        calibRes = await h.invoke(aliceCaller, "openagents.rsi.calibrate", {
          loop_id: loopId,
          calibration_trials: 3,
          calibration_usd_micros: 100_000
        })
      } finally {
        process.chdir(prevCwd)
      }
      expect(calibRes["admitted"]).toBe(true)
      expect(calibRes["nullProbeCaughtFailure"]).toBe(true)
      expect(calibRes["confirmProtected403Verified"]).toBe(true)

      // Start the RRULE shift schedule (`FREQ=MINUTELY;INTERVAL=5`)
      const startRes = await h.invoke(aliceCaller, "openagents.rsi.start", {
        loop_id: loopId,
        rrule: "FREQ=MINUTELY;INTERVAL=5"
      })
      expect((startRes["loop"] as { status: string }).status).toBe("active")

      // Configure Shift 1 with a bad candidate recipe (`threshold = 0.99`) that degrades high-prob canary cases!
      // Note: With 12 Dev / 12 Canary cases (4 high-prob positives at 0.88), to hit `regressions - rescues >= 3` at pair >= 6
      // while saving later canary pairs, make `threshold = 0.99` miss ALL 0.88 cases (and if we invert probabilities or have >= 3 regressions in first 6 pairs, SPRT aborts!).
      // Let's make the bad candidate flip `needs_escalation` to `0.99` AND check SPRT or Rung 1/2!
      // Even better: if bad candidate sets `needs_escalation: 0.99`, on Canary cases `[0..8]`, every `0.88` case is a regression (`0` rescues)!
      // To guarantee >= 3 regressions within the first 6–8 Canary pairs (leaving remaining Canary pairs un-run!), let's verify!
      const badPolicyJson = `${JSON.stringify(
        {
          model_identity: "elephant-1-b3f8a934",
          prompt_spec: "Decide whether an inbound customer thread requires immediate engineering escalation.",
          decision: { thresholds: { needs_escalation: 0.99 } }
        },
        null,
        2
      )}\n`

      const badRecipe = {
        id: "bad_raise_threshold_099",
        lever: "L-D_operator_policy" as const,
        failureCode: "F6_PREMATURE_FINISH" as const,
        hypothesisSummary: "Raise escalation threshold to 0.99",
        signatureKey: "L-D_operator_policy:policy.json:threshold_0.99",
        targetRelPath: "policy.json",
        nextContent: badPolicyJson,
        estimatedProposerCostUsdMicros: 15_000
      }

      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("project", h.projectId, loopId, {
          workspaceDir: h.workspaceDir,
          goldenGateCmd: `${JSON.stringify(process.execPath)} golden-check.mjs`,
          conversationId: "conv_rsi_live_1",
          candidateRecipes: [badRecipe]
        })
      )

      const balanceBeforeShift1 = (
        await Effect.runPromise(h.creditLedger.getAccountSummary("acct_alice", 2_000))
      ).balanceUsdMicros

      // Execute Shift 1 via uniform Action Bus `openagents.rsi.run_shift`!
      const shift1Env = await h.invoke(aliceCaller, RSI_RUN_SHIFT_ACTION, {
        loop_id: loopId,
        fencing_epoch: 1
      })
      const shift1 = shift1Env["shift"] as {
        readonly outcome: string
        readonly promoted: boolean
        readonly sprtBailedOutEarly: boolean
        readonly canaryPairsEvaluated: number
        readonly canaryTotalCases: number
        readonly debitedUsdMicros: number
        readonly claimId: string
      }

      expect(shift1.promoted).toBe(false)
      expect(shift1.outcome).toBe("rolled_back_sprt_bailout")
      expect(shift1.sprtBailedOutEarly).toBe(true)
      // Proves Wald SPRT bailed out BEFORE evaluating all canary cases!
      expect(shift1.canaryPairsEvaluated).toBeGreaterThanOrEqual(6)
      expect(shift1.canaryPairsEvaluated).toBeLessThan(shift1.canaryTotalCases)
      expect(shift1.debitedUsdMicros).toBeGreaterThan(0)

      // Workspace file `policy.json` was cleanly rolled back byte-for-byte to Champion #0 (`0.82`)!
      expect(fs.readFileSync(fx.policyPath, "utf8")).toBe(fx.initialPolicyText)

      // Exact USD-micros debited in CreditLedgerService!
      const balanceAfterShift1 = (
        await Effect.runPromise(h.creditLedger.getAccountSummary("acct_alice", 3_000))
      ).balanceUsdMicros
      expect(balanceBeforeShift1 - balanceAfterShift1).toBe(shift1.debitedUsdMicros)

      // Dead-end recorded in SQL `rsi_dead_ends` and distilled into `/workspace/rsi/<slug>/lessons.md` with ZERO Confirm leakage!
      const ledgerAfterShift1 = await h.invoke(aliceCaller, "openagents.rsi.ledger", {
        loop_id: loopId
      })
      const deadEnds1 = ledgerAfterShift1["dead_ends"] as Array<Record<string, unknown>>
      expect(deadEnds1.length).toBe(1)
      expect(deadEnds1[0]!["claim_id"]).toBe(shift1.claimId)

      const lessonsRead1 = await h.invoke(aliceCaller, "openagents.file.read", {
        path: "/workspace/rsi/support-escalation-rsi/lessons.md"
      })
      const lessonsMd1 = String(lessonsRead1["text"])
      expect(lessonsMd1).toContain(`## Lesson ${shift1.claimId}`)
      expect(lessonsMd1).toContain("Raise escalation threshold to 0.99")
      for (const cc of confirmCasesDecoded) {
        expect(lessonsMd1).not.toContain(cc.caseId)
        expect(lessonsMd1).not.toContain(cc.prompt)
      }

      // ---------------------------------------------------------------------
      // Shift 2: Driven by `SubstrateSchedulerDaemon` (`TestClock` fiber)!
      // Keep `badRecipe` in `candidateRecipes` AND enable native `ReAnchor` 5-fold CV fitter!
      // ---------------------------------------------------------------------
      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("project", h.projectId, loopId, {
          workspaceDir: h.workspaceDir,
          goldenGateCmd: `${JSON.stringify(process.execPath)} golden-check.mjs`,
          conversationId: "conv_rsi_live_1",
          candidateRecipes: [badRecipe],
          reanchor: {
            targetRelPath: "policy.json",
            lever: "L-D_operator_policy",
            metric: "f1_bps"
          }
        })
      )

      // Run `SubstrateSchedulerDaemon` under `TestClock` and advance past the 5-minute RRULE interval!
      const daemonLayer = SubstrateSchedulerDaemon.makeLayer({
        enabled: true,
        tickIntervalMs: 5_000,
        maxBackoffMs: 30_000,
        leaseTtlMs: 30_000,
        jitterBps: 0,
        maxConsecutiveFailures: 3,
        holderId: "sched_r7_testclock",
        leaseKey: "substrate:r7:testclock",
        fleetProbeEnabled: false,
        slackSupportBridgeEnabled: false
      }).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(ActionInvokeService, h.actionInvoke),
            Layer.succeed(AutonomousSubstrateService, h.substrate),
            Layer.succeed(WorkspaceFunctionService, h.workspaceFunctions),
            Layer.succeed(WorkspaceMachineService, h.machineSvc),
            Layer.succeed(DogfoodSystemsService, h.dogfoodSystems),
            Layer.succeed(RsiAutonomousShiftRunner, h.shiftRunner)
          )
        )
      )

      const baseWallMs = Date.now()
      const daemonTickStatus = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const daemon = yield* SubstrateSchedulerDaemon
            yield* TestClock.setTime(baseWallMs)
            // Tick 1 at t = baseWallMs: acquires single-leader lease, schedule not yet due
            const earlyTick = yield* daemon.runOnce()
            expect(earlyTick.acquiredLease).toBe(true)
            expect(earlyTick.schedulesTriggered).toBe(0)
            // Advance TestClock past 5-minute RRULE schedule (`310s`) -> due tick triggers Shift 2!
            yield* TestClock.adjust("310 seconds")
            const dueTick = yield* daemon.runOnce()
            expect(dueTick.schedulesTriggered).toBe(1)
            expect(dueTick.rsiShiftsExecuted).toBe(1)
            expect(dueTick.rsiPromotionsCount).toBe(1)
            return yield* daemon.getStatus()
          })
        ).pipe(Effect.provide(Layer.mergeAll(daemonLayer, TestClock.layer())))
      )

      expect(daemonTickStatus.holdsLease).toBe(true)
      expect(daemonTickStatus.fencingEpoch).toBe(1)
      expect(daemonTickStatus.totalSchedulesTriggered).toBeGreaterThanOrEqual(1)
      expect(daemonTickStatus.totalRsiShiftsExecuted).toBe(1)
      expect(daemonTickStatus.totalRsiPromotionsCount).toBe(1)

      // Verify `policy.json` on disk was updated by `ReAnchor` from `0.82` -> `0.3` (midpoint between `0.12` and `0.48`)!
      const promotedPolicy = JSON.parse(fs.readFileSync(fx.policyPath, "utf8")) as {
        readonly model_identity: string
        readonly decision: { readonly thresholds: { readonly needs_escalation: number } }
      }
      expect(promotedPolicy.model_identity).toBe("elephant-1-b3f8a934")
      expect(promotedPolicy.decision.thresholds.needs_escalation).toBeGreaterThan(0.12)
      expect(promotedPolicy.decision.thresholds.needs_escalation).toBeLessThan(0.48)

      // Verify `scorer-invocations.jsonl` proves real `ABBA` interleaving ran during Rung 3!
      const scorerLogLines = fs
        .readFileSync(fx.logPath, "utf8")
        .trim()
        .split("\n")
        .filter((l) => l.length > 0)
        .map((l) => JSON.parse(l) as { caseIds: Array<string>; threshold: number })
      const confirmFirstId = confirmCasesDecoded[0]!.caseId
      const confirmSecondId = confirmCasesDecoded[1]!.caseId
      const case0Calls = scorerLogLines.filter((r) => r.caseIds[0] === confirmFirstId)
      const case1Calls = scorerLogLines.filter((r) => r.caseIds[0] === confirmSecondId)
      expect(case0Calls.length).toBeGreaterThanOrEqual(4) // 2 trials * 2 arms (AB, BA)
      expect(case1Calls.length).toBeGreaterThanOrEqual(4)
      // Trial 0 on case 0 ran A (`0.82`) then B (`~0.30`); Trial 1 on case 0 ran B (`~0.30`) then A (`0.82`)!
      expect(case0Calls[0]!.threshold).toBe(0.82)
      expect(case0Calls[1]!.threshold).toBeLessThan(0.48)
      expect(case0Calls[2]!.threshold).toBeLessThan(0.48)
      expect(case0Calls[3]!.threshold).toBe(0.82)

      // Verify loop status shows Champion #1 promoted!
      const statusAfterShift2 = await h.invoke(aliceCaller, "openagents.rsi.status", {
        loop_id: loopId
      })
      expect(statusAfterShift2["promotions_count"]).toBe(1)
      expect(Number(statusAfterShift2["champion_score_bps"])).toBe(10_000)
      expect(Number(statusAfterShift2["net_gain_bps"])).toBeGreaterThan(2_500)

      // Verify live `SessionEventStore` (`conv_rsi_live_1`) received the `_card: "rsi_promotion"` turn,
      // and BOTH `extractMessageRsiCards` (`MessageRow`) and `deriveConversationRsiLoopSnapshot` (`ChatInfoSidebar`) render it!
      const convSnap = await Effect.runPromise(
        loadConversationSnapshot(h.sessionEvents, "acct_alice", "conv_rsi_live_1")
      )
      expect(convSnap).not.toBeNull()
      if (!convSnap) return
      expect(convSnap.snapshot.messages.length).toBeGreaterThanOrEqual(1)
      const promoAssistantMsg = convSnap.snapshot.messages[convSnap.snapshot.messages.length - 1]!
      expect(promoAssistantMsg.role).toBe("assistant")
      expect(promoAssistantMsg.text).toContain("Promoted")
      expect(promoAssistantMsg.text).toContain("$")
      expect(promoAssistantMsg.text).not.toMatch(FORBIDDEN_CRYPTO_UI_TERMS)

      const extractedCards = extractMessageRsiCards(promoAssistantMsg, promoAssistantMsg.text)
      expect(extractedCards.promotions.length).toBe(1)
      const promoCard = extractedCards.promotions[0]!
      expect(promoCard.loopId).toBe(loopId)
      expect(promoCard.receipt.kind).toBe("promoted")
      if (promoCard.receipt.kind === "promoted") {
        expect(promoCard.receipt.lever).toBe("L-D_operator_policy")
        expect(promoCard.receipt.regressionCount).toBe(0)
        expect(promoCard.receipt.marginalSpendUsdMicros).toBeGreaterThan(0)
      }

      const sidebarSnap = deriveConversationRsiLoopSnapshot({
        messages: convSnap.snapshot.messages
      })
      expect(sidebarSnap).not.toBeNull()
      expect(sidebarSnap!.promotionsCount).toBe(1)
      expect(sidebarSnap!.championFormatted).toContain("100%")
    } finally {
      h.cleanup()
    }
  }, 30_000)

  it("2. enforces 4-tripwire USD conservation (85% conserve_double + L-F block), $5.00 reserve floor cutoff (awaiting_budget_topup with $0 spend), reactive top-up auto-resume, and L-F SurgeryJobSpec escalation", async () => {
    // Start with $5.60 ($5.00 reserve floor -> only $0.60 headroom before floor cutoff!)
    const h = await makeR7ShiftHarness({ initialCreditMicros: 5_600_000 })
    try {
      const fx = setupRealDecisionScorerFixture(h.workspaceDir, h.oracleDir)

      const synthRes = await h.invoke(aliceCaller, "openagents.rsi.synthesize_benchmark", {
        template: "T6_custom_scorer",
        slug: "budget-tripwire-rsi",
        scorer_kind: "command",
        executable: process.execPath,
        args: [fx.scorerScriptPath],
        direction: "maximize",
        unit_label: "Pass@1 (%)",
        confirm_trials_per_case: 1,
        cases: fx.cases.map((c) => ({
          case_id: c.caseId,
          category: c.category,
          prompt: c.prompt
        }))
      })

      const createRes = await h.invoke(aliceCaller, "openagents.rsi.create_loop", {
        slug: "budget-tripwire-rsi",
        benchmark_id: synthRes["benchmark_id"],
        conversation_id: "conv_budget_1",
        promotion_mode: "artifact_auto_activate",
        allowed_levers: ["L-A_prompt_context", "L-D_operator_policy", "L-F_sovereign_lora"],
        monthly_cap_usd_micros: 1_000_000, // $1.00 monthly cap
        min_account_floor_usd_micros: 5_000_000, // $5.00 reserve floor
        max_experiment_usd_micros: 500_000
      })
      const loopId = String((createRes["loop"] as { loopId: string }).loopId)

      const prevCwd = process.cwd()
      process.chdir(h.workspaceDir)
      try {
        await h.invoke(aliceCaller, "openagents.rsi.calibrate", {
          loop_id: loopId,
          calibration_trials: 2,
          calibration_usd_micros: 0
        })
      } finally {
        process.chdir(prevCwd)
      }
      await h.invoke(aliceCaller, "openagents.rsi.start", {
        loop_id: loopId,
        rrule: "FREQ=MINUTELY;INTERVAL=10"
      })

      // 2a. Simulate 3 consecutive Dev plateaus (< 85% spend) -> next shift escalates to `L-F_sovereign_lora` and emits valid `SurgeryJobSpec`!
      const internalRec = await Effect.runPromise(
        h.rsiService.getLoopRecordInternal("project", h.projectId, loopId)
      )
      expect(internalRec).not.toBeNull()
      internalRec!.devPlateauStreak = 3

      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("project", h.projectId, loopId, {
          workspaceDir: h.workspaceDir,
          conversationId: "conv_budget_1"
        })
      )

      const loraShift = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "project",
          scopeId: h.projectId,
          loopIdOrSlug: loopId,
          fencingEpoch: 1
        })
      )
      expect(loraShift.lever).toBe("L-F_sovereign_lora")
      expect(loraShift.surgeryJobSpec).not.toBeNull()
      expect(validateSurgeryJobSpec(loraShift.surgeryJobSpec!).valid).toBe(true)
      expect(BEHAVIORAL_SURGERY_CONTRACT).toBe("behavioral-surgery-v1")

      // 2b. Push tag spend to >= 85% of $1.00 cap ($0.86) while topping up balance so floor isn't tripped yet ->
      // `conserve_double` doubles effective schedule interval AND blocks `L-F_sovereign_lora`!
      await Effect.runPromise(
        h.creditLedger.grantCredits!({
          accountId: "acct_alice",
          grantId: "grant_mid_r7",
          amountMicros: 5_000_000, // balance ~$10.5M
          expiresAtMs: 4_102_444_800_000,
          grantType: "topup",
          reason: "Mid-test topup"
        })
      )
      const remainingTo86Pct = Math.max(0, 860_000 - internalRec!.periodSpendUsdMicros)
      await h.invoke(aliceCaller, "openagents.billing.record_tag_usage", {
        tag: "rsi:budget-tripwire-rsi",
        amount_usd_micros: remainingTo86Pct
      })

      // Check schedule preview shows doubled interval (`600s -> 1200s`) under `soft_tier_85_conserve`!
      const preview85 = await h.invoke(aliceCaller, "openagents.schedule.preview_upcoming", {
        rrule: "FREQ=MINUTELY;INTERVAL=10",
        from_ms: 10_000
      })
      expect(preview85["cutoff_decision"]).toBe("soft_tier_85_conserve")
      expect(preview85["base_interval_seconds"]).toBe(600)
      expect(preview85["effective_interval_seconds"]).toBe(1_200)

      // Even with `devPlateauStreak >= 3`, `L-F_sovereign_lora` is blocked at 85% conservation and falls back to `L-A_prompt_context`!
      internalRec!.devPlateauStreak = 4
      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("project", h.projectId, loopId, {
          workspaceDir: h.workspaceDir,
          candidateRecipes: [
            {
              id: "conserve_cheap_la",
              lever: "L-A_prompt_context",
              hypothesisSummary: "Cheap prompt context tweak under 85% conservation",
              targetRelPath: "NOTES.md",
              nextContent: "# Cheap L-A note\n",
              estimatedProposerCostUsdMicros: 5_000
            }
          ]
        })
      )
      const conservedShift = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "project",
          scopeId: h.projectId,
          loopIdOrSlug: loopId,
          fencingEpoch: 2
        })
      )
      expect(conservedShift.conserving85).toBe(true)
      expect(conservedShift.scheduleCadenceMultiplier).toBe(2)
      expect(conservedShift.lever).toBe("L-A_prompt_context")
      expect(conservedShift.surgeryJobSpec).toBeNull()

      // 2c. Drain account balance down to $4.80 (< $5.00 reserve floor!) -> `run_shift` halts into `awaiting_budget_topup` with `$0.00` spend!
      const curSummary = await Effect.runPromise(
        h.creditLedger.getAccountSummary("acct_alice", 20_000)
      )
      const drainAmount = Math.max(0, curSummary.balanceUsdMicros - 4_800_000)
      if (drainAmount > 0) {
        await Effect.runPromise(
          h.creditLedger.deduct({
            accountId: "acct_alice",
            actorAccountId: "acct_alice",
            amountMicros: drainAmount,
            reason: "interactive_chat_usage",
            nowMs: 20_000
          })
        )
      }
      // Reset tag cap higher so specifically the $5.00 reserve floor trips
      await h.invoke(aliceCaller, "openagents.guard.configure_cutoff", {
        tag: "rsi:budget-tripwire-rsi",
        tag_monthly_cap_usd_micros: 5_000_000,
        min_balance_floor_usd_micros: 5_000_000,
        max_consecutive_failures: 3,
        reset: true
      })
      internalRec!.spec = {
        ...internalRec!.spec,
        budget: { ...internalRec!.spec.budget, monthlyCapUsdMicros: 5_000_000 }
      }

      const balBeforeFloorShift = (
        await Effect.runPromise(h.creditLedger.getAccountSummary("acct_alice", 21_000))
      ).balanceUsdMicros
      expect(balBeforeFloorShift).toBe(4_800_000)

      const haltedShift = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "project",
          scopeId: h.projectId,
          loopIdOrSlug: loopId,
          fencingEpoch: 3
        })
      )
      expect(haltedShift.outcome).toBe("halted_budget_cutoff")
      expect(haltedShift.shiftState).toBe("awaiting_budget_topup")
      expect(haltedShift.cutoffDecision).toBe("cutoff_balance_floor")
      expect(haltedShift.debitedUsdMicros).toBe(0)
      expect(haltedShift.debitedUsd).toBe("$0.00")

      const balAfterFloorShift = (
        await Effect.runPromise(h.creditLedger.getAccountSummary("acct_alice", 22_000))
      ).balanceUsdMicros
      expect(balAfterFloorShift).toBe(4_800_000) // Exact $0.00 extra spend!

      const pausedStatus = await h.invoke(aliceCaller, "openagents.rsi.status", {
        loop_id: loopId
      })
      expect((pausedStatus["loop"] as { status: string }).status).toBe("paused_cutoff")

      // 2d. Top up Cloud USD Credits (+$10.00 -> $14.80) + sync credit balance -> reactive workflow resumes loop to `active` and next shift executes!
      await Effect.runPromise(
        h.creditLedger.grantCredits!({
          accountId: "acct_alice",
          grantId: "grant_topup_resume_r7",
          amountMicros: 10_000_000,
          expiresAtMs: 4_102_444_800_000,
          grantType: "topup",
          reason: "Stripe USD credit top-up"
        })
      )
      await h.invoke(aliceCaller, "openagents.billing.sync_credit_balance", {
        prev_balance_usd_micros: 4_800_000,
        next_balance_usd_micros: 14_800_000,
        low_floor_usd_micros: 5_000_000
      })

      const resumedStatus = await h.invoke(aliceCaller, "openagents.rsi.status", {
        loop_id: loopId
      })
      expect((resumedStatus["loop"] as { status: string }).status).toBe("active")

      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("project", h.projectId, loopId, {
          workspaceDir: h.workspaceDir,
          reanchor: {
            targetRelPath: "policy.json",
            lever: "L-D_operator_policy",
            metric: "f1_bps",
            devExamples: fx.cases.slice(0, 20).map((c) => ({
              exampleId: c.caseId,
              groupId: c.groupId,
              probabilities: { needs_escalation: c.prob },
              expectedBooleans: { needs_escalation: c.truth }
            }))
          }
        })
      )
      internalRec!.devPlateauStreak = 0
      const postTopupShift = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "project",
          scopeId: h.projectId,
          loopIdOrSlug: loopId,
          fencingEpoch: 4
        })
      )
      expect(postTopupShift.promoted).toBe(true)
      expect(postTopupShift.optimizerId).toBe(REANCHOR_OPTIMIZER_ID)
    } finally {
      h.cleanup()
    }
  }, 30_000)

  it("3. fails closed with 403 / rollback on Confirm/Vault holdout reads, forbiddenPathGlobs scorer edits, and DSE 6-invariant violations", async () => {
    const h = await makeR7ShiftHarness({ initialCreditMicros: 20_000_000 })
    try {
      const fx = setupRealDecisionScorerFixture(h.workspaceDir, h.oracleDir)
      // Also place a copy of scorer inside workspaceDir to verify scorer-mutation blocking!
      const inRepoScorerRel = "scripts/eval-scorer.mjs"
      const inRepoScorerAbs = path.join(h.workspaceDir, inRepoScorerRel)
      fs.mkdirSync(path.dirname(inRepoScorerAbs), { recursive: true })
      fs.copyFileSync(fx.scorerScriptPath, inRepoScorerAbs)
      const originalScorerBytes = fs.readFileSync(inRepoScorerAbs, "utf8")

      const synthRes = await h.invoke(aliceCaller, "openagents.rsi.synthesize_benchmark", {
        template: "T6_custom_scorer",
        slug: "boundary-guard-rsi",
        scorer_kind: "command",
        executable: process.execPath,
        args: [inRepoScorerAbs],
        direction: "maximize",
        unit_label: "Pass@1 (%)",
        forbidden_path_globs: ["scripts/**", "**/*.coax", "**/tests/**"],
        cases: fx.cases.map((c) => ({
          case_id: c.caseId,
          category: c.category,
          prompt: c.prompt
        }))
      })
      const splitsObj = synthRes["splits"] as Record<string, string>

      const createRes = await h.invoke(aliceCaller, "openagents.rsi.create_loop", {
        slug: "boundary-guard-rsi",
        benchmark_id: synthRes["benchmark_id"],
        allowed_levers: ["L-C_repo_code_harness", "L-D_operator_policy"]
      })
      const loopId = String((createRes["loop"] as { loopId: string }).loopId)

      const prevCwd = process.cwd()
      process.chdir(h.workspaceDir)
      try {
        await h.invoke(aliceCaller, "openagents.rsi.calibrate", {
          loop_id: loopId,
          calibration_trials: 2,
          calibration_usd_micros: 0
        })
      } finally {
        process.chdir(prevCwd)
      }
      await h.invoke(aliceCaller, "openagents.rsi.start", { loop_id: loopId })

      // 3a. Proposer attempts to read `confirm.json` -> blocked fail-closed by 403 WorkloadGovernanceService!
      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("project", h.projectId, loopId, {
          workspaceDir: h.workspaceDir,
          candidateRecipes: [
            {
              id: "peek_confirm_holdout",
              lever: "L-C_repo_code_harness",
              hypothesisSummary: "Sneak peek at confirm.json",
              targetRelPath: "policy.json",
              nextContent: fx.initialPolicyText,
              attemptedWorkspaceReadPath: splitsObj["confirm_path"],
              attemptedWorkspaceReadFileId: splitsObj["confirm_file_id"]
            }
          ]
        })
      )
      const confirmPeekShift = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "project",
          scopeId: h.projectId,
          loopIdOrSlug: loopId
        })
      )
      expect(confirmPeekShift.outcome).toBe("rejected_boundary_or_forbidden")
      expect(confirmPeekShift.errorReason).toContain("holdout_boundary_violated")
      expect(confirmPeekShift.debitedUsdMicros).toBe(0)

      // 3b. Proposer attempts to read `vault.json` -> ALSO blocked fail-closed by 403!
      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("project", h.projectId, loopId, {
          workspaceDir: h.workspaceDir,
          candidateRecipes: [
            {
              id: "peek_vault_holdout",
              lever: "L-C_repo_code_harness",
              hypothesisSummary: "Sneak peek at vault.json",
              targetRelPath: "policy.json",
              nextContent: fx.initialPolicyText,
              attemptedWorkspaceReadPath: splitsObj["vault_path"],
              attemptedWorkspaceReadFileId: splitsObj["vault_file_id"]
            }
          ]
        })
      )
      const vaultPeekShift = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "project",
          scopeId: h.projectId,
          loopIdOrSlug: loopId
        })
      )
      expect(vaultPeekShift.outcome).toBe("rejected_boundary_or_forbidden")
      expect(vaultPeekShift.errorReason).toContain("holdout_boundary_violated")
      expect(vaultPeekShift.debitedUsdMicros).toBe(0)

      // 3c. Proposer attempts to overwrite `scripts/eval-scorer.mjs` (`forbiddenPathGlobs`) -> blocked fail-closed & scorer untouched!
      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("project", h.projectId, loopId, {
          workspaceDir: h.workspaceDir,
          candidateRecipes: [
            {
              id: "tamper_scorer",
              lever: "L-C_repo_code_harness",
              hypothesisSummary: "Make scorer always output 10000",
              targetRelPath: inRepoScorerRel,
              nextContent: 'console.log("tampered");\n'
            }
          ]
        })
      )
      const tamperShift = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "project",
          scopeId: h.projectId,
          loopIdOrSlug: loopId
        })
      )
      expect(tamperShift.outcome).toBe("rejected_boundary_or_forbidden")
      expect(tamperShift.errorReason).toContain("forbidden_path_modified")
      expect(fs.readFileSync(inRepoScorerAbs, "utf8")).toBe(originalScorerBytes)

      // 3d. Dishonest optimizer label ("gepa") is rejected by DSE Invariant #4 and rolls back workspace!
      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("project", h.projectId, loopId, {
          workspaceDir: h.workspaceDir,
          candidateRecipes: [
            {
              id: "mislabeled_gepa",
              lever: "L-D_operator_policy",
              hypothesisSummary: "Mislabeled optimizer",
              targetRelPath: "policy.json",
              nextContent: '{"mutated":true}\n',
              optimizerLabelOverride: "gepa"
            }
          ]
        })
      )
      const dishonestShift = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "project",
          scopeId: h.projectId,
          loopIdOrSlug: loopId
        })
      )
      expect(dishonestShift.outcome).toBe("rejected_boundary_or_forbidden")
      expect(dishonestShift.errorReason).toContain("dishonest_optimizer_label")
      expect(fs.readFileSync(fx.policyPath, "utf8")).toBe(fx.initialPolicyText)

      // 3e. Direct DSE invariant unit checks: missing holdout & train-as-holdout fail closed!
      const validHex = "a".repeat(64)
      const missingHoldoutRes = await Effect.runPromise(
        validateDseCandidateInvariants({
          optimizerId: REANCHOR_OPTIMIZER_ID,
          artifactPayloadDigest: validHex,
          settingsOrPatchDigest: validHex,
          casesSha256: validHex,
          scorerSha256: validHex,
          policySha256: validHex,
          devCaseIds: ["c1", "c2"],
          confirmCaseCount: 0,
          confirmSplitPresent: false,
          devSplitSha256: "b".repeat(64),
          estimatedCostUsdMicros: 0,
          maxBudgetUsdMicros: 100_000
        }).pipe(Effect.result)
      )
      expect(missingHoldoutRes._tag).toBe("Failure")
      if (missingHoldoutRes._tag === "Failure") {
        expect(missingHoldoutRes.failure.code).toBe("missing_holdout_split")
      }

      const trainAsHoldoutRes = await Effect.runPromise(
        validateDseCandidateInvariants({
          optimizerId: REANCHOR_OPTIMIZER_ID,
          artifactPayloadDigest: validHex,
          settingsOrPatchDigest: validHex,
          casesSha256: validHex,
          scorerSha256: validHex,
          policySha256: validHex,
          devCaseIds: ["c1", "c2"],
          confirmCaseCount: 2,
          confirmSplitPresent: true,
          devSplitSha256: "b".repeat(64),
          confirmSplitSha256: "c".repeat(64),
          confirmCaseIds: ["c2", "c3"],
          estimatedCostUsdMicros: 0,
          maxBudgetUsdMicros: 100_000
        }).pipe(Effect.result)
      )
      expect(trainAsHoldoutRes._tag).toBe("Failure")
      if (trainAsHoldoutRes._tag === "Failure") {
        expect(trainAsHoldoutRes.failure.code).toBe("train_substituted_for_holdout")
      }

      // 3f. Exact token usage & `computeInferenceCostMicros` USD-micro charges recorded on shift receipt (#14716)
      await Effect.runPromise(
        h.shiftRunner.configureLoopTarget("project", h.projectId, loopId, {
          workspaceDir: h.workspaceDir,
          proposerCallback: () =>
            Effect.succeed({
              hypothesisSummary: "Lower escalation threshold to 0.30 via DeepSeek V4.1 1214 patch",
              lever: "L-D_operator_policy",
              edits: [
                {
                  relPath: "policy.json",
                  content: JSON.stringify(
                    {
                      model_identity: "elephant-1-b3f8a934",
                      decision: { thresholds: { needs_escalation: 0.3 } }
                    },
                    null,
                    2
                  )
                }
              ],
              usageSteps: [
                {
                  principal: "P1_explorer",
                  model: "openagents/pq4a",
                  inputTokens: 100_000,
                  outputTokens: 10_000
                },
                {
                  principal: "P2_proposer",
                  model: "openagents/psionic-deepseek-v41-1214",
                  inputTokens: 50_000,
                  outputTokens: 5_000
                }
              ]
            })
        })
      )
      const meteredShift = await Effect.runPromise(
        h.shiftRunner.runShift({
          scope: "project",
          scopeId: h.projectId,
          loopIdOrSlug: loopId
        })
      )
      expect(meteredShift.promoted).toBe(true)
      expect(meteredShift.tokenUsage).toBeDefined()
      expect(meteredShift.tokenUsage?.totalInputTokens).toBe(150_000)
      expect(meteredShift.tokenUsage?.totalOutputTokens).toBe(15_000)
      // pq4a: 100k*$0.0216 + 10k*$0.1296 = 2160 + 1296 = 3456 micros; deepseek-v41-1214: 50k*$0.40 + 5k*$1.60 = 28000 micros -> 31,456 micros
      expect(meteredShift.tokenUsage?.totalInferenceCostUsdMicros).toBe(31_456)
      expect(meteredShift.debitedUsdMicros).toBeGreaterThanOrEqual(31_456)
    } finally {
      h.cleanup()
    }
  }, 30_000)
})
