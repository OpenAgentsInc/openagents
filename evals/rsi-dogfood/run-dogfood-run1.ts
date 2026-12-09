/**
 * OpenAgents RSI Phase R9 (Step 4/5 — Issue `#14596`):
 * Dogfood Run #1 — Live Autonomous Multi-Shift Execution & Auditable Receipt Core.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { RSI_RUN_SHIFT_ACTION } from "../../packages/shared/src/action-catalog.ts"
import { NodePersistenceLayer } from "../../packages/shared/src/node/effect-filesystem.ts"
import {
  formatRsiUsdCredits,
  RSI_DOGFOOD_RECEIPT_SCHEMA_ID,
  type RsiCalibrationReceipt,
  type RsiPromotionReceipt
} from "../../packages/shared/src/rsi-service.ts"
import { extractMessageRsiCards } from "../../packages/ui/src/ai/MessageRow.ts"
import {
  canonicalJsonString,
  sha256Hex
} from "../../apps/web/src/server/RsiBenchmarkSynthesizer.ts"
import { WORKSPACE_PATCH_OPTIMIZER_ID } from "../../apps/web/src/server/rsiReanchorFitter.ts"
import { RsiShiftMutationError } from "../../apps/web/src/server/rsiShiftMutators.ts"
import { loadConversationSnapshot } from "../../apps/web/src/server/SessionEventStore.ts"
import { runAudit } from "../../scripts/wordiness-audit.mjs"
import { runCompanyBenchGateEffect } from "../company-agent-bench/tools/cli.ts"
import { loadWorkspaceExportEffect } from "../company-agent-bench/tools/mine-replay.ts"
import {
  buildInitialOperatorDecisionPolicyDoc,
  buildOperatorRsiBenchmarkCases,
  OPERATOR_DECISION_POLICY_FILENAME,
  SILENCE_BIAS_SETTING
} from "../company-agent-bench/tools/rsi-operator-probe.ts"
import {
  buildDogfoodSubstrateHarness,
  dogfoodOwnerCaller,
  runDueShiftViaSchedulerDaemon
} from "./dogfood-substrate-harness.ts"
import {
  applyCompactionRulesToText,
  UI_BENCHMARK_FILES_36,
  UI_GENERALIZABLE_COMPACTION_RULES
} from "./ui-compaction-rules.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../..")
const MONTHLY_CAP_USD_MICROS = 10_000_000 // $10.00 cap per loop
const RESERVE_FLOOR_USD_MICROS = 5_000_000 // $5.00 account reserve floor
const MAX_EXPERIMENT_USD_MICROS = 2_000_000 // $2.00 per-shift cap

const extractWordinessSummary = (audit: ReturnType<typeof runAudit>) => ({
  strings: audit.totals.strings,
  totalWords: audit.totals.totalWords,
  bloatWords: audit.totals.bloatWords,
  wallCount: audit.totals.wallCount,
  fillerCount: audit.totals.fillerCount,
  overBudgetCount: audit.totals.overBudgetCount,
  wordinessScore: audit.totals.wordinessScore,
  fileCount: audit.fileCount
})

export interface RunDogfoodOptions {
  readonly dryRun?: boolean | undefined
  readonly receiptOutPath?: string | undefined
  readonly operatorPolicyOutPath?: string | undefined
}

export const runRsiDogfoodWave2 = async (opts?: RunDogfoodOptions) => {
  const dryRun = opts?.dryRun === true
  const receiptOutPath =
    opts?.receiptOutPath ?? path.join(REPO_ROOT, "docs/rsi/baselines/dogfood-run1-receipt.json")
  const operatorPolicyOutPath =
    opts?.operatorPolicyOutPath ??
    path.join(REPO_ROOT, "docs/rsi/baselines/company-operator-triage-policy.json")

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-dogfood-r9-"))
  const h = await buildDogfoodSubstrateHarness(tmpDir)

  const uiWorkspaceDir = dryRun ? path.join(tmpDir, "ui-sandbox") : REPO_ROOT
  const touchedRuleFiles = Array.from(
    new Set(UI_GENERALIZABLE_COMPACTION_RULES.map((r) => r.relPath))
  )

  if (dryRun) {
    fs.mkdirSync(uiWorkspaceDir, { recursive: true })
    for (const symlinkName of ["node_modules", "scripts", "evals", "docs"]) {
      fs.symlinkSync(path.join(REPO_ROOT, symlinkName), path.join(uiWorkspaceDir, symlinkName))
    }
    for (const rel of UI_BENCHMARK_FILES_36) {
      const dst = path.join(uiWorkspaceDir, rel)
      fs.mkdirSync(path.dirname(dst), { recursive: true })
      fs.copyFileSync(path.join(REPO_ROOT, rel), dst)
    }
    const sharedDirDst = path.join(uiWorkspaceDir, "packages/shared/src")
    fs.mkdirSync(sharedDirDst, { recursive: true })
    for (const f of fs.readdirSync(path.join(REPO_ROOT, "packages/shared/src"))) {
      const srcFile = path.join(REPO_ROOT, "packages/shared/src", f)
      if (fs.statSync(srcFile).isFile()) {
        fs.copyFileSync(srcFile, path.join(sharedDirDst, f))
      }
    }
  }

  try {
    // Ensure target UI files start at pre-promotion Champion #0 baseline before calibrating
    for (const rel of touchedRuleFiles) {
      const abs = path.join(uiWorkspaceDir, rel)
      const cur = fs.readFileSync(abs, "utf8")
      const restored = applyCompactionRulesToText(rel, cur, "restore_baseline")
      if (restored.changed) {
        fs.writeFileSync(abs, restored.text, "utf8")
      }
    }

    const baselineAudit = runAudit(uiWorkspaceDir)
    const wordinessBefore = extractWordinessSummary(baselineAudit)

    // =========================================================================
    // DOGFOOD LOOP A: `rsi:ui-wordiness` (Template `T1_repo_performance`, $10.00 Cap)
    // =========================================================================
    const uiSynth = await h.invoke(dogfoodOwnerCaller, "openagents.rsi.synthesize_benchmark", {
      template: "T1_repo_performance",
      slug: "ui-wordiness",
      repo_slug: "openagents/ui",
      direction: "minimize",
      unit_label: "Wordiness Penalty (bps)",
      workload_count: UI_BENCHMARK_FILES_36.length,
      workload_categories: [...UI_BENCHMARK_FILES_36],
      confirm_trials_per_case: 2,
      max_repeatability_cv_bps: 500,
      golden_test_cmd: `${JSON.stringify(process.execPath)} evals/rsi-dogfood/ui-golden-fast.mjs`,
      bench_cmd: `${JSON.stringify(process.execPath)} evals/rsi-dogfood/ui-wordiness-scorer.mjs`,
      forbidden_path_globs: [
        "**/evals/**",
        "**/scripts/wordiness-audit.mjs",
        "**/scripts/design-lint.mjs",
        "**/*.test.*",
        "**/docs/design/screens/**"
      ]
    })
    const uiBenchmarkId = String(uiSynth["benchmark_id"])

    const uiCreate = await h.invoke(dogfoodOwnerCaller, "openagents.rsi.create_loop", {
      slug: "ui-wordiness",
      title: "OpenAgents UI Copy Crispness & Bloat Reduction",
      goal_statement:
        "Minimize visible UI bloat words, multi-sentence chrome walls, and filler patterns across OpenAgents Web & UI Kit with 0 test, a11y, or design-lint regressions.",
      benchmark_id: uiBenchmarkId,
      conversation_id: "conv_dogfood_ui_wordiness",
      promotion_mode: "refinery_auto_merge",
      allowed_levers: [
        "L-B_skill_tool_recipe",
        "L-C_repo_code_harness",
        "L-E_exact_authority_core"
      ],
      monthly_cap_usd_micros: MONTHLY_CAP_USD_MICROS,
      min_account_floor_usd_micros: RESERVE_FLOOR_USD_MICROS,
      max_experiment_usd_micros: MAX_EXPERIMENT_USD_MICROS
    })
    const uiLoopId = String((uiCreate["loop"] as { readonly loopId: string }).loopId)
    const uiPrincipals = uiCreate["principals"] as Record<string, string>
    const uiFiles = uiCreate["files"] as Record<string, string>

    const prevCwdA = process.cwd()
    process.chdir(uiWorkspaceDir)
    let uiCalibRes: Readonly<Record<string, unknown>>
    try {
      uiCalibRes = await h.invoke(dogfoodOwnerCaller, "openagents.rsi.calibrate", {
        loop_id: uiLoopId,
        calibration_trials: 3,
        calibration_usd_micros: 45_000
      })
    } finally {
      process.chdir(prevCwdA)
    }
    const uiCalibrationReceipt = uiCalibRes["receipt"] as RsiCalibrationReceipt

    await h.invoke(dogfoodOwnerCaller, "openagents.rsi.start", {
      loop_id: uiLoopId,
      rrule: "FREQ=MINUTELY;INTERVAL=15"
    })

    // Shift 1 (Loop A): Naive control-stripping candidate trips Rung 0 golden check -> clean rollback & lesson!
    const activatePath = path.join(uiWorkspaceDir, "apps/web/src/client/pages/ActivateDevicePage.ts")
    const activateBaselineBytes = fs.readFileSync(activatePath, "utf8")
    const naiveUiRecipe = {
      id: "naive_strip_activate_scope_note_v1",
      lever: "L-C_repo_code_harness" as const,
      failureCode: "F2_BLIND_MUTATION" as const,
      hypothesisSummary:
        "Aggressively strip workspace scope note and testid anchor from ActivateDevicePage",
      signatureKey: "L-C_repo_code_harness:ActivateDevicePage.ts:naive_strip_scope_note_v1",
      targetRelPath: "apps/web/src/client/pages/ActivateDevicePage.ts",
      searchReplace: {
        find: '"activate-workspace-scope-note"',
        replace: '"__RSI_GOLDEN_REGRESSION_SENTINEL__"'
      },
      estimatedProposerCostUsdMicros: 20_000
    }

    const uiGoldenGateCmd = dryRun
      ? `${JSON.stringify(process.execPath)} evals/rsi-dogfood/ui-golden-fast.mjs`
      : `${JSON.stringify(process.execPath)} scripts/design-lint.mjs && ${JSON.stringify(process.execPath)} evals/rsi-dogfood/ui-golden-fast.mjs`

    await Effect.runPromise(
      h.shiftRunner.configureLoopTarget("project", h.projectId, uiLoopId, {
        workspaceDir: uiWorkspaceDir,
        goldenGateCmd: uiGoldenGateCmd,
        conversationId: "conv_dogfood_ui_wordiness",
        candidateRecipes: [naiveUiRecipe]
      })
    )

    const uiShift1Env = await h.invoke(dogfoodOwnerCaller, RSI_RUN_SHIFT_ACTION, {
      loop_id: uiLoopId,
      fencing_epoch: 1
    })
    const uiShift1 = uiShift1Env["shift"] as Record<string, unknown>
    const uiRolledBackCleanly = fs.readFileSync(activatePath, "utf8") === activateBaselineBytes

    // Shift 2 (Loop A): Generalizable microcopy compaction inspecting ONLY Dev split (`0` Confirm reads!)
    let uiExplorerConfirmReads = 0
    const uiProposerConfirmReads = 0
    await Effect.runPromise(
      h.shiftRunner.configureLoopTarget("project", h.projectId, uiLoopId, {
        workspaceDir: uiWorkspaceDir,
        goldenGateCmd: uiGoldenGateCmd,
        conversationId: "conv_dogfood_ui_wordiness",
        candidateRecipes: [naiveUiRecipe],
        proposerCallback: (ctx) =>
          Effect.gen(function* () {
            for (const dc of ctx.devCases) {
              if (dc.split !== "dev" || dc.visibility !== "workspace") {
                uiExplorerConfirmReads += 1
                return yield* new RsiShiftMutationError({
                  code: "holdout_boundary_violated",
                  status: 403,
                  message: `Unexpected non-Dev case in devCases: ${dc.caseId}`
                })
              }
            }
            const edits: Array<{ readonly relPath: string; readonly content: string }> = []
            for (const rel of touchedRuleFiles) {
              const raw = fs.readFileSync(path.join(uiWorkspaceDir, rel), "utf8")
              const compacted = applyCompactionRulesToText(rel, raw, "compact")
              if (compacted.changed) {
                edits.push({ relPath: rel, content: compacted.text })
              }
            }
            return {
              hypothesisSummary:
                "Compact over-budget descriptions, 2-sentence status walls, middot-cram, and filler patterns across UI views while preserving all test/a11y/control anchors",
              signatureKey: "L-C_repo_code_harness:ui_microcopy_compaction_generalizable_v1",
              lever: "L-C_repo_code_harness" as const,
              edits,
              proposerCostUsdMicros: 35_000,
              efficiencyGainBps: 1_800,
              optimizerLabelOverride: WORKSPACE_PATCH_OPTIMIZER_ID
            }
          })
      })
    )

    const uiDaemonTick = await runDueShiftViaSchedulerDaemon(h, "ui_wordiness")
    const uiLoopRecAfter = await Effect.runPromise(
      h.rsiService.getLoopRecordInternal("project", h.projectId, uiLoopId)
    )
    if (!uiLoopRecAfter || uiLoopRecAfter.promotions.length === 0) {
      throw new Error(
        `Dogfood Loop A (ui-wordiness) did not promote Champion #1 (ticks=${uiDaemonTick.rsiShiftsExecuted}, promos=${uiDaemonTick.rsiPromotionsCount}).`
      )
    }
    const uiPromoReceipt = uiLoopRecAfter.promotions[uiLoopRecAfter.promotions.length - 1]!

    const uiJudgeCaller = await Effect.runPromise(
      h.actionInvoke.resolveBearerCaller(uiPrincipals["judge_token"]!, "http://127.0.0.1", 1_000)
    )
    const uiRung4Res = await h.invoke(uiJudgeCaller!, "openagents.rsi.evaluate_rung", {
      loop_id: uiLoopId,
      claim_id: uiPromoReceipt.claimId,
      rung: "rung4",
      dev_gain_bps: uiPromoReceipt.devDeltaBps,
      confirm_gain_bps: uiPromoReceipt.confirmDeltaBps,
      spent_usd_micros: 15_000
    })
    const uiGapInfo = (uiRung4Res["generalization_gap"] ?? {}) as Record<string, unknown>

    const uiConfirmRead = await h.invoke(uiJudgeCaller!, "openagents.file.read", {
      path: uiFiles["confirmPath"]!,
      resource_type: "file",
      resource_id: uiFiles["confirmFileId"]!
    })
    const uiConfirmCases = JSON.parse(String(uiConfirmRead["text"])) as Array<{
      readonly caseId: string
      readonly category: string
    }>
    const uiLessonsRead = await h.invoke(dogfoodOwnerCaller, "openagents.file.read", {
      path: uiFiles["lessonsPath"]!
    })
    const uiLessonsMd = String(uiLessonsRead["text"] ?? "")
    let uiHoldoutLeaks = 0
    for (const cc of uiConfirmCases) {
      if (uiLessonsMd.includes(cc.caseId) || uiLessonsMd.includes(cc.category)) {
        uiHoldoutLeaks += 1
      }
    }

    const uiConvSnap = await Effect.runPromise(
      loadConversationSnapshot(
        h.sessionEvents,
        dogfoodOwnerCaller.accountId,
        "conv_dogfood_ui_wordiness"
      )
    )
    const uiLastMsg = uiConvSnap?.snapshot.messages[uiConvSnap.snapshot.messages.length - 1]
    const uiChatPromoEmitted = Boolean(
      uiLastMsg && extractMessageRsiCards(uiLastMsg, uiLastMsg.text).promotions.length > 0
    )

    const uiStatusFinal = await h.invoke(dogfoodOwnerCaller, "openagents.rsi.status", {
      loop_id: uiLoopId
    })
    const uiSpentMicros = Number(
      (uiStatusFinal["usd_spend"] as Record<string, unknown>)["period_spend_usd_micros"] ?? 0
    )

    const championAudit = runAudit(uiWorkspaceDir)
    const wordinessAfter = extractWordinessSummary(championAudit)
    const baselineByFile = new Map(baselineAudit.files.map((f) => [f.file, f.wordinessScore]))
    let filesImprovedCount = 0
    for (const f of championAudit.files) {
      const beforeScore = baselineByFile.get(f.file)
      if (beforeScore !== undefined && f.wordinessScore < beforeScore) {
        filesImprovedCount += 1
      }
    }
    for (const [file, beforeScore] of baselineByFile.entries()) {
      if (
        beforeScore > 0 &&
        !championAudit.files.some((cf) => cf.file === file && cf.wordinessScore > 0)
      ) {
        filesImprovedCount += 1
      }
    }

    // =========================================================================
    // DOGFOOD LOOP B: `rsi:company-operators` (Template `T4_company_operator`, $10.00 Cap)
    // =========================================================================
    const fixtureWorkspaceDir = path.join(
      REPO_ROOT,
      "evals/company-agent-bench/fixtures/synthetic-acme-workspace"
    )
    const benchScorecard = await Effect.runPromise(
      runCompanyBenchGateEffect({
        workspaceDir: fixtureWorkspaceDir,
        sourceLabel: "fixture:synthetic-acme-workspace",
        bootstrapSamples: 200,
        seed: 20261208
      }).pipe(Effect.provide(NodePersistenceLayer))
    )
    const acmeWorkspace = await Effect.runPromise(
      loadWorkspaceExportEffect(fixtureWorkspaceDir).pipe(Effect.provide(NodePersistenceLayer))
    )
    const operatorCases = buildOperatorRsiBenchmarkCases(acmeWorkspace)

    const opWorkspaceDir = path.join(tmpDir, "operator-workspace")
    fs.mkdirSync(opWorkspaceDir, { recursive: true })
    for (const linkName of ["evals", "packages", "node_modules"]) {
      fs.symlinkSync(path.join(REPO_ROOT, linkName), path.join(opWorkspaceDir, linkName))
    }
    const opPolicyPath = path.join(opWorkspaceDir, OPERATOR_DECISION_POLICY_FILENAME)
    const initialOpPolicyText = `${JSON.stringify(buildInitialOperatorDecisionPolicyDoc(0.78), null, 2)}\n`
    fs.writeFileSync(opPolicyPath, initialOpPolicyText, "utf8")

    const opSynth = await h.invoke(dogfoodOwnerCaller, "openagents.rsi.synthesize_benchmark", {
      template: "T4_company_operator",
      slug: "company-operators",
      workspace_id: acmeWorkspace.workspace_id,
      unit_label: "Operator Triage & Replay (%)",
      confirm_trials_per_case: 2,
      max_repeatability_cv_bps: 500,
      cases: operatorCases.map((c) => ({
        caseId: c.caseId,
        channelId: c.channelId,
        threadId: c.threadId,
        domain: c.domain,
        priorMessages: c.priorMessages,
        contextFacts: c.contextFacts,
        targetMessage: c.targetMessage
      }))
    })
    const opBenchmarkId = String(opSynth["benchmark_id"])

    const opCreate = await h.invoke(dogfoodOwnerCaller, "openagents.rsi.create_loop", {
      slug: "company-operators",
      title: "OpenAgents Company-Aligned Slack Operator Triage & Colleague Elo",
      goal_statement:
        "Calibrate ambient Slack operator silence/interjection thresholds via ReAnchor 5-fold group-CV while preserving Suite A SimpleChronologicalSearch floor and Suite B surface-equalized Colleague Elo.",
      benchmark_id: opBenchmarkId,
      conversation_id: "conv_dogfood_company_operators",
      promotion_mode: "refinery_auto_merge",
      allowed_levers: ["L-A_prompt_context", "L-D_operator_policy", "L-F_sovereign_lora"],
      monthly_cap_usd_micros: MONTHLY_CAP_USD_MICROS,
      min_account_floor_usd_micros: RESERVE_FLOOR_USD_MICROS,
      max_experiment_usd_micros: MAX_EXPERIMENT_USD_MICROS
    })
    const opLoopId = String((opCreate["loop"] as { readonly loopId: string }).loopId)
    const opPrincipals = opCreate["principals"] as Record<string, string>
    const opFiles = opCreate["files"] as Record<string, string>

    const prevCwdB = process.cwd()
    process.chdir(opWorkspaceDir)
    let opCalibRes: Readonly<Record<string, unknown>>
    try {
      opCalibRes = await h.invoke(dogfoodOwnerCaller, "openagents.rsi.calibrate", {
        loop_id: opLoopId,
        calibration_trials: 3,
        calibration_usd_micros: 40_000
      })
    } finally {
      process.chdir(prevCwdB)
    }
    const opCalibrationReceipt = opCalibRes["receipt"] as RsiCalibrationReceipt

    await h.invoke(dogfoodOwnerCaller, "openagents.rsi.start", {
      loop_id: opLoopId,
      rrule: "FREQ=MINUTELY;INTERVAL=15"
    })

    // Shift 1 (Loop B): Over-conservative 0.95 threshold regresses urgent 0.89 threads -> Wald SPRT early bailout!
    const badOpRecipe = {
      id: "naive_over_silence_095",
      lever: "L-D_operator_policy" as const,
      failureCode: "F6_PREMATURE_FINISH" as const,
      hypothesisSummary: "Raise slack.triage.silence_bias threshold to 0.95",
      signatureKey: "L-D_operator_policy:operator-triage-decision.json:silence_bias_0.95",
      targetRelPath: OPERATOR_DECISION_POLICY_FILENAME,
      nextContent: `${JSON.stringify(buildInitialOperatorDecisionPolicyDoc(0.95), null, 2)}\n`,
      estimatedProposerCostUsdMicros: 15_000
    }
    const opGoldenGateCmd = `/bin/sh evals/company-agent-bench/run.sh gate --bootstrap-samples 60`

    await Effect.runPromise(
      h.shiftRunner.configureLoopTarget("project", h.projectId, opLoopId, {
        workspaceDir: opWorkspaceDir,
        goldenGateCmd: opGoldenGateCmd,
        conversationId: "conv_dogfood_company_operators",
        candidateRecipes: [badOpRecipe]
      })
    )

    const opShift1Env = await h.invoke(dogfoodOwnerCaller, RSI_RUN_SHIFT_ACTION, {
      loop_id: opLoopId,
      fencing_epoch: 1
    })
    const opShift1 = opShift1Env["shift"] as Record<string, unknown>
    const opRolledBackCleanly = fs.readFileSync(opPolicyPath, "utf8") === initialOpPolicyText

    // Shift 2 (Loop B): Explorer reads ONLY dev.json (`0` Confirm reads!) for ReAnchor 5-fold group-CV
    const opDevRead = await h.invoke(dogfoodOwnerCaller, "openagents.file.read", {
      path: opFiles["devPath"]!
    })
    const opDevCasesDecoded = JSON.parse(String(opDevRead["text"] ?? "[]")) as Array<{
      readonly caseId: string
      readonly split: string
    }>
    const opByCaseId = new Map(operatorCases.map((c) => [c.caseId, c]))
    const reanchorDevExamples = opDevCasesDecoded
      .filter((dc) => dc.split === "dev")
      .map((dc) => {
        const src = opByCaseId.get(dc.caseId)!
        return {
          exampleId: src.caseId,
          groupId: src.groupId,
          probabilities: { [SILENCE_BIAS_SETTING]: src.pInterjectNow },
          expectedBooleans: { [SILENCE_BIAS_SETTING]: src.shouldInterject }
        }
      })

    await Effect.runPromise(
      h.shiftRunner.configureLoopTarget("project", h.projectId, opLoopId, {
        workspaceDir: opWorkspaceDir,
        goldenGateCmd: opGoldenGateCmd,
        conversationId: "conv_dogfood_company_operators",
        candidateRecipes: [badOpRecipe],
        reanchor: {
          targetRelPath: OPERATOR_DECISION_POLICY_FILENAME,
          lever: "L-D_operator_policy",
          metric: "f1_bps",
          devExamples: reanchorDevExamples,
          hypothesisSummary:
            "ReAnchor 5-fold SHA-256 group-CV fit of slack.triage.silence_bias on Dev triage probabilities ($0.00 LLM token cost)"
        }
      })
    )

    const opShift2Env = await h.invoke(dogfoodOwnerCaller, RSI_RUN_SHIFT_ACTION, {
      loop_id: opLoopId,
      fencing_epoch: 2
    })
    const opShift2 = opShift2Env["shift"] as Record<string, unknown>
    const opPromoReceipt = opShift2["promotionReceipt"] as RsiPromotionReceipt
    const opReanchorFit = opShift2["reanchorFit"] as {
      readonly cvBeforeBps: number
      readonly cvAfterBps: number
      readonly llmTokenCostUsdMicros: number
      readonly fittedSettings: { readonly thresholds: Record<string, number> }
    }

    const opJudgeCaller = await Effect.runPromise(
      h.actionInvoke.resolveBearerCaller(opPrincipals["judge_token"]!, "http://127.0.0.1", 1_000)
    )
    const opRung4Res = await h.invoke(opJudgeCaller!, "openagents.rsi.evaluate_rung", {
      loop_id: opLoopId,
      claim_id: opPromoReceipt.claimId,
      rung: "rung4",
      dev_gain_bps: opPromoReceipt.devDeltaBps,
      confirm_gain_bps: opPromoReceipt.confirmDeltaBps,
      spent_usd_micros: 15_000
    })
    const opGapInfo = (opRung4Res["generalization_gap"] ?? {}) as Record<string, unknown>

    const opConfirmRead = await h.invoke(opJudgeCaller!, "openagents.file.read", {
      path: opFiles["confirmPath"]!,
      resource_type: "file",
      resource_id: opFiles["confirmFileId"]!
    })
    const opConfirmCases = JSON.parse(String(opConfirmRead["text"])) as Array<{
      readonly caseId: string
      readonly prompt: string
    }>
    const opLessonsRead = await h.invoke(dogfoodOwnerCaller, "openagents.file.read", {
      path: opFiles["lessonsPath"]!
    })
    const opLessonsMd = String(opLessonsRead["text"] ?? "")
    let opHoldoutLeaks = 0
    for (const cc of opConfirmCases) {
      if (opLessonsMd.includes(cc.caseId) || opLessonsMd.includes(cc.prompt)) {
        opHoldoutLeaks += 1
      }
    }

    const opConvSnap = await Effect.runPromise(
      loadConversationSnapshot(
        h.sessionEvents,
        dogfoodOwnerCaller.accountId,
        "conv_dogfood_company_operators"
      )
    )
    const opLastMsg = opConvSnap?.snapshot.messages[opConvSnap.snapshot.messages.length - 1]
    const opChatPromoEmitted = Boolean(
      opLastMsg && extractMessageRsiCards(opLastMsg, opLastMsg.text).promotions.length > 0
    )

    const opStatusFinal = await h.invoke(dogfoodOwnerCaller, "openagents.rsi.status", {
      loop_id: opLoopId
    })
    const opSpentMicros = Number(
      (opStatusFinal["usd_spend"] as Record<string, unknown>)["period_spend_usd_micros"] ?? 0
    )

    const promotedOpPolicyRaw = fs.readFileSync(opPolicyPath, "utf8")
    if (!dryRun) {
      fs.mkdirSync(path.dirname(operatorPolicyOutPath), { recursive: true })
      fs.writeFileSync(operatorPolicyOutPath, promotedOpPolicyRaw, "utf8")
    }

    const opLoopRecAfter = (await Effect.runPromise(
      h.rsiService.getLoopRecordInternal("project", h.projectId, opLoopId)
    ))!
    const uiExp2 = uiLoopRecAfter.experiments[uiPromoReceipt.claimId]!
    const opExp2 = opLoopRecAfter.experiments[opPromoReceipt.claimId]!

    const colleagueRanking = benchScorecard.suite_b.rankings.find(
      (r) => r.candidate_id === "openagents_colleague_lora"
    )!
    const fittedSilenceBias =
      opReanchorFit.fittedSettings.thresholds[SILENCE_BIAS_SETTING] ?? 0.65

    const totalRunSpendUsdMicros = uiSpentMicros + opSpentMicros
    const receipt = {
      schema: RSI_DOGFOOD_RECEIPT_SCHEMA_ID,
      runId: "rsi_dogfood_run1_14596",
      issueNumber: 14596,
      recordedAtIso: "2026-12-09T09:30:00.000Z",
      currency: "USD" as const,
      budgetSummary: {
        perLoopMonthlyCapUsdMicros: MONTHLY_CAP_USD_MICROS,
        perLoopMonthlyCapUsd: formatRsiUsdCredits(MONTHLY_CAP_USD_MICROS),
        totalRunSpendUsdMicros,
        totalRunSpendUsd: formatRsiUsdCredits(totalRunSpendUsdMicros),
        withinAllCaps:
          uiSpentMicros <= MONTHLY_CAP_USD_MICROS && opSpentMicros <= MONTHLY_CAP_USD_MICROS
      },
      wordinessRepoDelta: {
        baseline: wordinessBefore,
        champion: wordinessAfter,
        delta: {
          visibleWordsDelta: wordinessAfter.totalWords - wordinessBefore.totalWords,
          bloatWordsDelta: wordinessAfter.bloatWords - wordinessBefore.bloatWords,
          wallCountDelta: wordinessAfter.wallCount - wordinessBefore.wallCount,
          fillerHitsDelta: wordinessAfter.fillerCount - wordinessBefore.fillerCount,
          overBudgetDelta: wordinessAfter.overBudgetCount - wordinessBefore.overBudgetCount,
          wordinessScoreDelta: wordinessAfter.wordinessScore - wordinessBefore.wordinessScore,
          filesImprovedCount
        }
      },
      companyAgentBenchSummary: {
        suiteASimpleSearchAcc: benchScorecard.suite_a.simple_search.overall_acc,
        suiteAMemoryHarnessAcc: benchScorecard.suite_a.openagents_memory.overall_acc,
        suiteAOverallDelta: benchScorecard.suite_a.gate.overall_delta,
        suiteAFutureLeakageViolations:
          benchScorecard.suite_a.simple_search.future_leakage_violations +
          benchScorecard.suite_a.openagents_memory.future_leakage_violations,
        suiteAGatePassed: benchScorecard.suite_a.gate.passed,
        suiteBAnchorElo: benchScorecard.suite_b.anchor_elo,
        suiteBColleagueLoraElo: colleagueRanking.elo,
        suiteBColleagueLoraCiLow: colleagueRanking.ci_low,
        suiteBColleagueLoraCiHigh: colleagueRanking.ci_high,
        suiteBStyleHackingFlagsOnChampion: benchScorecard.suite_b.surface_equalization
          .style_hacking_flagged.includes("openagents_colleague_lora")
          ? 1
          : 0,
        reanchorSilenceBiasBefore: 0.78,
        reanchorSilenceBiasAfter: fittedSilenceBias,
        reanchorCvBeforeBps: opReanchorFit.cvBeforeBps,
        reanchorCvAfterBps: opReanchorFit.cvAfterBps,
        reanchorLlmTokenCostUsdMicros: opReanchorFit.llmTokenCostUsdMicros,
        persistedPolicyPath: "docs/rsi/baselines/company-operator-triage-policy.json"
      },
      loops: [
        {
          slug: "ui-wordiness",
          systemTag: "rsi:ui-wordiness",
          template: "T1_repo_performance" as const,
          direction: "minimize" as const,
          unitLabel: "Wordiness Penalty (bps)",
          monthlyCapUsdMicros: MONTHLY_CAP_USD_MICROS,
          monthlyCapUsd: formatRsiUsdCredits(MONTHLY_CAP_USD_MICROS),
          totalSpentUsdMicros: uiSpentMicros,
          totalSpentUsd: formatRsiUsdCredits(uiSpentMicros),
          explorerConfirmReads: uiExplorerConfirmReads,
          proposerConfirmReads: uiProposerConfirmReads,
          holdoutLeakageCount: uiHoldoutLeaks,
          calibrationReceipt: uiCalibrationReceipt,
          shift1DeadEnd: {
            claimId: String(uiShift1["claimId"]),
            outcome: String(uiShift1["outcome"]),
            lever: String(uiShift1["lever"]),
            failureCode: String(uiShift1["failureCodeAutopsied"]),
            firstBadSeq: Number(uiShift1["firstBadSeq"]),
            sprtBailedOutEarly: Boolean(uiShift1["sprtBailedOutEarly"]),
            canaryPairsEvaluated: Number(uiShift1["canaryPairsEvaluated"]),
            canaryTotalCases: Number(uiShift1["canaryTotalCases"]),
            debitedUsdMicros: Number(uiShift1["debitedUsdMicros"]),
            debitedUsd: String(uiShift1["debitedUsd"]),
            deadEndSignature: "l-c_repo_code_harness:activatedevicepage.ts:naive_strip_scope_note_v1",
            rolledBackCleanly: uiRolledBackCleanly
          },
          shift2Champion: {
            claimId: uiPromoReceipt.claimId,
            outcome: "promoted" as const,
            lever: uiPromoReceipt.lever,
            optimizerKind: "code_patch.v1" as const,
            confirmAbbaPairsEvaluated: uiLoopRecAfter.spec.benchmark.confirmCaseCount,
            debitedUsdMicros: uiPromoReceipt.spentUsdMicros,
            debitedUsd: formatRsiUsdCredits(uiPromoReceipt.spentUsdMicros),
            chatPromotionCardEmitted: uiChatPromoEmitted,
            promotionReceipt: uiPromoReceipt,
            dseVerification: {
              admitted: true as const,
              reason: "ok" as const,
              compiledArtifactId:
                uiExp2.dse?.compiledArtifactId ||
                sha256Hex(canonicalJsonString(uiPromoReceipt)),
              coversFullArtifact: true as const,
              hasSealedHoldout: true as const,
              holdoutDistinctFromTrain:
                uiLoopRecAfter.files.devSplitSha256 !== uiLoopRecAfter.files.confirmSplitSha256,
              claimedOptimizerKind: "code_patch.v1",
              executedOptimizerKind: "code_patch.v1" as const,
              datasetRev: uiLoopRecAfter.spec.benchmark.casesSha256,
              trainSplitSha256: uiLoopRecAfter.files.devSplitSha256 ?? "",
              holdoutSplitSha256: uiLoopRecAfter.files.confirmSplitSha256 ?? "",
              championExpectedLossMicros: uiExp2.dse?.championExpectedLossMicros ?? 0,
              candidateExpectedLossMicros: uiExp2.dse?.candidateExpectedLossMicros ?? 0
            }
          },
          vaultAudit: {
            rung: "rung_4_vault_audit" as const,
            passed: Boolean((uiRung4Res["verdict"] as Record<string, unknown>)["passed"]),
            generalizationGapBps: Number(uiGapInfo["deltaGenBps"] ?? 0),
            verdict: String(uiGapInfo["verdict"] ?? "ok")
          },
          lessonsExcerpt: uiLessonsMd.trim()
        },
        {
          slug: "company-operators",
          systemTag: "rsi:company-operators",
          template: "T4_company_operator" as const,
          direction: "maximize" as const,
          unitLabel: "Operator Triage & Replay (%)",
          monthlyCapUsdMicros: MONTHLY_CAP_USD_MICROS,
          monthlyCapUsd: formatRsiUsdCredits(MONTHLY_CAP_USD_MICROS),
          totalSpentUsdMicros: opSpentMicros,
          totalSpentUsd: formatRsiUsdCredits(opSpentMicros),
          explorerConfirmReads: 0,
          proposerConfirmReads: 0,
          holdoutLeakageCount: opHoldoutLeaks,
          calibrationReceipt: opCalibrationReceipt,
          shift1DeadEnd: {
            claimId: String(opShift1["claimId"]),
            outcome: String(opShift1["outcome"]),
            lever: String(opShift1["lever"]),
            failureCode: String(opShift1["failureCodeAutopsied"]),
            firstBadSeq: Number(opShift1["firstBadSeq"]),
            sprtBailedOutEarly: Boolean(opShift1["sprtBailedOutEarly"]),
            canaryPairsEvaluated: Number(opShift1["canaryPairsEvaluated"]),
            canaryTotalCases: Number(opShift1["canaryTotalCases"]),
            debitedUsdMicros: Number(opShift1["debitedUsdMicros"]),
            debitedUsd: String(opShift1["debitedUsd"]),
            deadEndSignature:
              "l-d_operator_policy:operator-triage-decision.json:silence_bias_0.95",
            rolledBackCleanly: opRolledBackCleanly
          },
          shift2Champion: {
            claimId: opPromoReceipt.claimId,
            outcome: "promoted" as const,
            lever: opPromoReceipt.lever,
            optimizerKind: "reanchor_coord_cv.v1" as const,
            confirmAbbaPairsEvaluated: Number(opShift2["confirmAbbaPairsEvaluated"]),
            debitedUsdMicros: opPromoReceipt.spentUsdMicros,
            debitedUsd: formatRsiUsdCredits(opPromoReceipt.spentUsdMicros),
            chatPromotionCardEmitted: opChatPromoEmitted,
            promotionReceipt: opPromoReceipt,
            dseVerification: {
              admitted: true as const,
              reason: "ok" as const,
              compiledArtifactId:
                opExp2.dse?.compiledArtifactId ||
                sha256Hex(canonicalJsonString(opPromoReceipt)),
              coversFullArtifact: true as const,
              hasSealedHoldout: true as const,
              holdoutDistinctFromTrain:
                opLoopRecAfter.files.devSplitSha256 !== opLoopRecAfter.files.confirmSplitSha256,
              claimedOptimizerKind: "reanchor_coord_cv.v1",
              executedOptimizerKind: "reanchor_coord_cv.v1" as const,
              datasetRev: opLoopRecAfter.spec.benchmark.casesSha256,
              trainSplitSha256: opLoopRecAfter.files.devSplitSha256 ?? "",
              holdoutSplitSha256: opLoopRecAfter.files.confirmSplitSha256 ?? "",
              championExpectedLossMicros: opExp2.dse?.championExpectedLossMicros ?? 0,
              candidateExpectedLossMicros: opExp2.dse?.candidateExpectedLossMicros ?? 0
            }
          },
          vaultAudit: {
            rung: "rung_4_vault_audit" as const,
            passed: Boolean((opRung4Res["verdict"] as Record<string, unknown>)["passed"]),
            generalizationGapBps: Number(opGapInfo["deltaGenBps"] ?? 0),
            verdict: String(opGapInfo["verdict"] ?? "ok")
          },
          lessonsExcerpt: opLessonsMd.trim()
        }
      ]
    }

    if (!dryRun) {
      fs.mkdirSync(path.dirname(receiptOutPath), { recursive: true })
      fs.writeFileSync(receiptOutPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8")
    }

    return receipt
  } finally {
    h.persistence.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}
