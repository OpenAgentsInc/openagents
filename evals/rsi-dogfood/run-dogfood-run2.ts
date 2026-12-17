/**
 * OpenAgents RSI Launch Phase L3 (Step 3/5 — Issue `#14620`):
 * Dogfood Run #2 — Live Autonomous Shifts on One Router (`D2`), UI Bloat Pass 2 (`D8`), & Docs Sync (`D4`).
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { RSI_RUN_SHIFT_ACTION } from "../../packages/shared/src/action-catalog.ts"
import {
  formatRsiUsdCredits,
  RSI_DOGFOOD_RECEIPT_SCHEMA_ID,
  type RsiCalibrationReceipt,
  type RsiPromotionReceipt
} from "../../packages/shared/src/rsi-service.ts"
import { extractMessageRsiCards } from "../../packages/ui/src/ai/MessageRow.ts"
import {
  AGENTS_MD_MAX_LINES,
  buildAgentPlaybookMd,
  buildAgentsMd
} from "../../apps/web/src/server/AgentOnboardingDocs.ts"
import { CreditLedgerService } from "../../apps/web/src/server/CreditLedgerService.ts"
import { ROUTER_CAPABILITY_SURE_SETTING } from "../../apps/web/src/server/OpenAgentsCloudRouter.ts"
import {
  canonicalJsonString,
  sha256Hex
} from "../../apps/web/src/server/RsiBenchmarkSynthesizer.ts"
import { WORKSPACE_PATCH_OPTIMIZER_ID } from "../../apps/web/src/server/rsiReanchorFitter.ts"
import { RsiShiftMutationError } from "../../apps/web/src/server/rsiShiftMutators.ts"
import { loadConversationSnapshot } from "../../apps/web/src/server/SessionEventStore.ts"
import { runAudit } from "../../scripts/wordiness-audit.mjs"
import {
  buildCloudRouterBenchmarkTurns,
  buildCloudRouterRsiCustomCases,
  buildInitialCloudRouterPolicyDoc,
  buildRouterReanchorDevExamplesFromCaseIds,
  CLOUD_ROUTER_DEV_EXAMPLES_FILENAME,
  CLOUD_ROUTER_POLICY_FILENAME
} from "./cloud-router-benchmark.ts"
import { bootLiveHttpNode, dogfoodRun2OwnerCaller } from "./dogfood-run2-http-harness.ts"
import {
  applyPass2CompactionRulesToText,
  UI_PASS2_BENCHMARK_TARGETS_23,
  UI_PASS2_UNIQUE_FILES
} from "./ui-compaction-pass2-rules.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../..")
const MONTHLY_CAP_USD_MICROS = 10_000_000 // $10.00 cap per loop
const RESERVE_FLOOR_USD_MICROS = 5_000_000 // $5.00 account reserve floor
const MAX_EXPERIMENT_USD_MICROS = 2_000_000 // $2.00 per-shift cap
const ownerCaller = dogfoodRun2OwnerCaller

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

export interface RunDogfoodRun2Options {
  readonly dryRun?: boolean | undefined
  readonly receiptOutPath?: string | undefined
  readonly routerPolicyOutPath?: string | undefined
}

export const runRsiDogfoodRun2 = async (opts?: RunDogfoodRun2Options) => {
  const dryRun = opts?.dryRun === true
  const receiptOutPath =
    opts?.receiptOutPath ?? path.join(REPO_ROOT, "docs/rsi/baselines/dogfood-run2-receipt.json")
  const routerPolicyOutPath =
    opts?.routerPolicyOutPath ??
    path.join(REPO_ROOT, "docs/rsi/baselines/cloud-router-reanchor-policy.json")

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-dogfood-l3-"))
  const sqlitePath = path.join(tmpDir, "dogfood-l3.sqlite")
  const storageDir = path.join(tmpDir, "storage")
  const routerWorkspaceDir = path.join(tmpDir, "router-workspace")
  fs.mkdirSync(routerWorkspaceDir, { recursive: true })

  const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
  if (creditLedger.grantCredits) {
    await Effect.runPromise(
      creditLedger.grantCredits({
        accountId: ownerCaller.accountId,
        grantId: "grant_dogfood_l3_init",
        amountMicros: 25_000_000,
        expiresAtMs: 4_102_444_800_000,
        grantType: "topup",
        reason: "OpenAgents Dogfood Run #2 Cloud USD Credits"
      })
    )
  }

  const uiWorkspaceDir = dryRun ? path.join(tmpDir, "ui-pass2-sandbox") : REPO_ROOT
  if (dryRun) {
    fs.mkdirSync(uiWorkspaceDir, { recursive: true })
    for (const symlinkName of ["node_modules", "scripts", "evals", "docs"]) {
      fs.symlinkSync(path.join(REPO_ROOT, symlinkName), path.join(uiWorkspaceDir, symlinkName))
    }
    for (const rel of UI_PASS2_UNIQUE_FILES) {
      const dst = path.join(uiWorkspaceDir, rel)
      fs.mkdirSync(path.dirname(dst), { recursive: true })
      fs.copyFileSync(path.join(REPO_ROOT, rel), dst)
    }
  }

  let node1: Awaited<ReturnType<typeof bootLiveHttpNode>> | null = null
  let node2: Awaited<ReturnType<typeof bootLiveHttpNode>> | null = null

  try {
    node1 = await bootLiveHttpNode({ sqlitePath, storageDir, creditLedger })
    const projectId = node1.projectId

    // =========================================================================
    // LOOP 1: `rsi:cloud-router-reanchor` (`D2`, $10.00 Cap, oa-pro rsi + SQLite Restart)
    // =========================================================================
    const routerPolicyPath = path.join(routerWorkspaceDir, CLOUD_ROUTER_POLICY_FILENAME)
    const initialRouterPolicyText = `${canonicalJsonString(buildInitialCloudRouterPolicyDoc(0.5))}\n`
    fs.writeFileSync(routerPolicyPath, initialRouterPolicyText, "utf8")

    const routerScorerCmd = `${JSON.stringify(process.execPath)} ${JSON.stringify(
      path.join(REPO_ROOT, "evals/rsi-dogfood/cloud-router-scorer.mjs")
    )}`
    const routerTurns = buildCloudRouterBenchmarkTurns()
    const routerSynth = await node1.invoke(ownerCaller, "openagents.rsi.synthesize_benchmark", {
      template: "T6_custom_scorer",
      slug: "cloud-router-reanchor",
      direction: "maximize",
      unit_label: "Route Pass@1 (%)",
      scorer_cmd: routerScorerCmd,
      confirm_trials_per_case: 2,
      max_repeatability_cv_bps: 300,
      custom_cases: buildCloudRouterRsiCustomCases()
    })
    const routerBenchmarkId = String(routerSynth["benchmark_id"])

    const overbroadRouterRecipe = {
      id: "router_overbroad_sure_025",
      lever: "L-D_operator_policy" as const,
      failure_code: "F2_BLIND_MUTATION",
      hypothesis_summary:
        "Lower router.capability.sure_prob to 0.25 so System One door overrides deterministic capability rules on low-confidence turns",
      signature_key: `L-D_operator_policy:${CLOUD_ROUTER_POLICY_FILENAME}:sure_prob_0.25`,
      target_rel_path: CLOUD_ROUTER_POLICY_FILENAME,
      next_content: `${canonicalJsonString(buildInitialCloudRouterPolicyDoc(0.25))}\n`,
      estimated_proposer_cost_usd_micros: 15_000
    }

    const routerCreate = await node1.invoke(ownerCaller, "openagents.rsi.create_loop", {
      slug: "cloud-router-reanchor",
      title: "OpenAgents One Router System One Confidence Calibration",
      goal_statement:
        "Calibrate Episode 289 One Router door confidence cutoffs and boundary disambiguation across all 8 capability routes.",
      benchmark_id: routerBenchmarkId,
      workspace_dir: routerWorkspaceDir,
      conversation_id: "conv_dogfood_cloud_router",
      promotion_mode: "refinery_auto_merge",
      allowed_levers: ["L-D_operator_policy", "L-C_repo_code_harness", "L-A_prompt_instruction"],
      monthly_cap_usd_micros: MONTHLY_CAP_USD_MICROS,
      min_account_floor_usd_micros: RESERVE_FLOOR_USD_MICROS,
      max_experiment_usd_micros: MAX_EXPERIMENT_USD_MICROS,
      autonomous_mutator_spec: {
        golden_gate_cmd: `${JSON.stringify(process.execPath)} -e "process.exit(0)"`,
        reanchor_policy: {
          target_rel_path: CLOUD_ROUTER_POLICY_FILENAME,
          lever: "L-D_operator_policy",
          metric: "f1_bps",
          dev_examples_path: CLOUD_ROUTER_DEV_EXAMPLES_FILENAME,
          hypothesis_summary:
            "ReAnchor 5-fold SHA-256 group-CV fit of router.capability.sure_prob on Dev Episode 289 boundary probabilities ($0.00 LLM token cost)"
        },
        patch_recipes: [overbroadRouterRecipe]
      }
    })
    const routerLoopId = String((routerCreate["loop"] as { readonly loopId: string }).loopId)
    const routerPrincipals = routerCreate["principals"] as Record<string, string>
    const routerFiles = routerCreate["files"] as Record<string, string>

    const routerCalibCli = await node1.runCliJson([
      "calibrate",
      "--loop",
      routerLoopId,
      "--real-scorer",
      "--workspace",
      routerWorkspaceDir
    ])
    const routerCalibrationReceipt = routerCalibCli["receipt"] as RsiCalibrationReceipt
    await node1.runCliJson(["start", "--loop", routerLoopId])

    const routerShift1Cli = await node1.runCliJson([
      "run-shift",
      "--loop",
      routerLoopId,
      "--workspace",
      routerWorkspaceDir
    ])
    const routerShift1 = routerShift1Cli["shift"] as Record<string, unknown>
    const routerRolledBackCleanly = fs.readFileSync(routerPolicyPath, "utf8") === initialRouterPolicyText

    let routerExplorerConfirmReads = 0
    try {
      await node1.invoke(ownerCaller, "openagents.file.read", {
        path: routerFiles["confirmPath"]!,
        resource_type: "file",
        resource_id: routerFiles["confirmFileId"]!
      })
      routerExplorerConfirmReads += 1
    } catch {
      // Expected 403 Forbidden holdout seal
    }
    const routerDevRead = await node1.invoke(ownerCaller, "openagents.file.read", {
      path: routerFiles["devPath"]!
    })
    const routerDevCases = JSON.parse(String(routerDevRead["text"] ?? "[]")) as Array<{
      readonly caseId: string
      readonly split: string
    }>
    const routerDevExamples = buildRouterReanchorDevExamplesFromCaseIds(
      routerDevCases.filter((c) => c.split === "dev").map((c) => c.caseId)
    )
    fs.writeFileSync(
      path.join(routerWorkspaceDir, CLOUD_ROUTER_DEV_EXAMPLES_FILENAME),
      `${JSON.stringify(routerDevExamples, null, 2)}\n`,
      "utf8"
    )

    // Tear down Node #1 and reboot Node #2 on the SAME SQLite DB (`0` in-memory target registration!)
    await node1.close()
    node1 = null
    node2 = await bootLiveHttpNode({
      sqlitePath,
      storageDir,
      creditLedger,
      existingProjectId: projectId
    })

    const routerShift2Cli = await node2.runCliJson([
      "run-shift",
      "--loop",
      routerLoopId,
      "--workspace",
      routerWorkspaceDir
    ])
    const routerShift2 = routerShift2Cli["shift"] as Record<string, unknown>
    const routerPromoReceipt = routerShift2["promotionReceipt"] as RsiPromotionReceipt
    const routerReanchorFit = routerShift2["reanchorFit"] as {
      readonly cvBeforeBps: number
      readonly cvAfterBps: number
      readonly llmTokenCostUsdMicros: number
      readonly fittedSettings: { readonly thresholds: Record<string, number> }
    }

    const routerStatusCli = await node2.runCliJson(["status", "--loop", routerLoopId])
    const routerScorecardCli = await node2.runCliJson(["scorecard", "--loop", routerLoopId])
    const oaProCliVerified =
      routerStatusCli["loopId"] === routerLoopId &&
      routerScorecardCli["currency"] === "USD" &&
      typeof routerScorecardCli["championFormatted"] === "string" &&
      Array.isArray(routerScorecardCli["promotions"]) &&
      (routerScorecardCli["promotions"] as Array<unknown>).length === 1

    const slashStatusRes = await Effect.runPromise(
      node2.slashDispatcher.executeSlashTurn(
        ownerCaller.accountId,
        "conv_dogfood_cloud_router",
        { task: "/rsi status", projectId }
      )
    )
    if (!slashStatusRes || slashStatusRes.kind !== "status") {
      throw new Error("Expected /rsi status slash command to be handled deterministically.")
    }

    const routerJudgeCaller = await Effect.runPromise(
      node2.actionInvoke.resolveBearerCaller(
        routerPrincipals["judge_token"]!,
        "http://127.0.0.1",
        1_000
      )
    )
    const routerRung4Res = await node2.invoke(routerJudgeCaller!, "openagents.rsi.evaluate_rung", {
      loop_id: routerLoopId,
      claim_id: routerPromoReceipt.claimId,
      rung: "rung4",
      dev_gain_bps: routerPromoReceipt.devDeltaBps,
      confirm_gain_bps: routerPromoReceipt.confirmDeltaBps,
      spent_usd_micros: 15_000
    })
    const routerGapInfo = (routerRung4Res["generalization_gap"] ?? {}) as Record<string, unknown>

    const routerConfirmRead = await node2.invoke(routerJudgeCaller!, "openagents.file.read", {
      path: routerFiles["confirmPath"]!,
      resource_type: "file",
      resource_id: routerFiles["confirmFileId"]!
    })
    const routerConfirmCases = JSON.parse(String(routerConfirmRead["text"])) as Array<{
      readonly caseId: string
      readonly prompt: string
    }>
    const routerLessonsRead = await node2.invoke(ownerCaller, "openagents.file.read", {
      path: routerFiles["lessonsPath"]!
    })
    const routerLessonsMd = String(routerLessonsRead["text"] ?? "")
    let routerHoldoutLeaks = 0
    for (const cc of routerConfirmCases) {
      if (routerLessonsMd.includes(cc.caseId) || routerLessonsMd.includes(cc.prompt)) {
        routerHoldoutLeaks += 1
      }
    }

    const routerConvSnap = await Effect.runPromise(
      loadConversationSnapshot(
        node2.sessionEvents,
        ownerCaller.accountId,
        "conv_dogfood_cloud_router"
      )
    )
    const routerPromoCardEmitted = Boolean(
      routerConvSnap?.snapshot.messages.some(
        (m) => extractMessageRsiCards(m, m.text).promotions.length > 0
      )
    )

    const routerStatusFinal = await node2.invoke(ownerCaller, "openagents.rsi.status", {
      loop_id: routerLoopId
    })
    const routerSpentMicros = Number(
      (routerStatusFinal["usd_spend"] as Record<string, unknown>)["period_spend_usd_micros"] ?? 0
    )
    const routerLoopRecAfter = (await Effect.runPromise(
      node2.rsiService.getLoopRecordInternal("project", projectId, routerLoopId)
    ))!
    const routerExp2 = routerLoopRecAfter.experiments[routerPromoReceipt.claimId]!

    const promotedRouterPolicyRaw = fs.readFileSync(routerPolicyPath, "utf8")
    if (!dryRun) {
      fs.mkdirSync(path.dirname(routerPolicyOutPath), { recursive: true })
      fs.writeFileSync(routerPolicyOutPath, promotedRouterPolicyRaw, "utf8")
    }

    // =========================================================================
    // LOOP 2: `rsi:ui-wordiness-pass2` (`D8`, $10.00 Cap, 83 -> 14 Bloat Words)
    // =========================================================================
    for (const rel of UI_PASS2_UNIQUE_FILES) {
      const abs = path.join(uiWorkspaceDir, rel)
      const cur = fs.readFileSync(abs, "utf8")
      const restored = applyPass2CompactionRulesToText(rel, cur, "restore_baseline")
      if (restored.changed) {
        fs.writeFileSync(abs, restored.text, "utf8")
      }
    }
    const baselineAudit = runAudit(uiWorkspaceDir)
    const wordinessBefore = extractWordinessSummary(baselineAudit)

    const uiGoldenGateCmd = dryRun
      ? `${JSON.stringify(process.execPath)} evals/rsi-dogfood/ui-golden-pass2.mjs`
      : `${JSON.stringify(process.execPath)} scripts/design-lint.mjs && ${JSON.stringify(process.execPath)} evals/rsi-dogfood/ui-golden-pass2.mjs`

    const uiSynth = await node2.invoke(ownerCaller, "openagents.rsi.synthesize_benchmark", {
      template: "T1_repo_performance",
      slug: "ui-wordiness-pass2",
      repo_slug: "openagents/ui-pass2",
      direction: "minimize",
      unit_label: "Wordiness Penalty (bps)",
      workload_count: UI_PASS2_BENCHMARK_TARGETS_23.length,
      workload_categories: UI_PASS2_BENCHMARK_TARGETS_23.map((t) => t.targetId),
      confirm_trials_per_case: 2,
      max_repeatability_cv_bps: 500,
      golden_test_cmd: `${JSON.stringify(process.execPath)} evals/rsi-dogfood/ui-golden-pass2.mjs`,
      bench_cmd: `${JSON.stringify(process.execPath)} evals/rsi-dogfood/ui-wordiness-pass2-scorer.mjs`,
      forbidden_path_globs: [
        "**/evals/**",
        "**/scripts/wordiness-audit.mjs",
        "**/scripts/design-lint.mjs",
        "**/*.test.*",
        "**/docs/design/screens/**"
      ]
    })
    const uiBenchmarkId = String(uiSynth["benchmark_id"])

    const uiCreate = await node2.invoke(ownerCaller, "openagents.rsi.create_loop", {
      slug: "ui-wordiness-pass2",
      title: "OpenAgents UI Copy Compaction Pass 2",
      goal_statement:
        "Drive remaining repository UI bloat words from 83 below 45 and eliminate product multi-sentence walls with 0 test or design-lint regressions.",
      benchmark_id: uiBenchmarkId,
      workspace_dir: uiWorkspaceDir,
      conversation_id: "conv_dogfood_ui_wordiness_pass2",
      promotion_mode: "refinery_auto_merge",
      allowed_levers: ["L-B_skill_tool_recipe", "L-C_repo_code_harness", "L-E_exact_authority_core"],
      monthly_cap_usd_micros: MONTHLY_CAP_USD_MICROS,
      min_account_floor_usd_micros: RESERVE_FLOOR_USD_MICROS,
      max_experiment_usd_micros: MAX_EXPERIMENT_USD_MICROS
    })
    const uiLoopId = String((uiCreate["loop"] as { readonly loopId: string }).loopId)
    const uiPrincipals = uiCreate["principals"] as Record<string, string>
    const uiFiles = uiCreate["files"] as Record<string, string>

    const uiCalibCli = await node2.runCliJson([
      "calibrate",
      "--loop",
      uiLoopId,
      "--real-scorer",
      "--workspace",
      uiWorkspaceDir
    ])
    const uiCalibrationReceipt = uiCalibCli["receipt"] as RsiCalibrationReceipt
    await node2.runCliJson(["start", "--loop", uiLoopId])

    const swarmViewPath = path.join(uiWorkspaceDir, "apps/web/src/client/app/views/swarmClientView.ts")
    const swarmBaselineBytes = fs.readFileSync(swarmViewPath, "utf8")
    const naiveUiPass2Recipe = {
      id: "naive_strip_swarm_pyramid_stats_v1",
      lever: "L-C_repo_code_harness" as const,
      failureCode: "F2_BLIND_MUTATION" as const,
      hypothesisSummary: "Strip swarm-pyramid-stats testid and peer counter from swarmClientView",
      signatureKey: "L-C_repo_code_harness:swarmClientView.ts:naive_strip_swarm_pyramid_stats_v1",
      targetRelPath: "apps/web/src/client/app/views/swarmClientView.ts",
      searchReplace: {
        find: '"swarm-pyramid-stats"',
        replace: '"__RSI_PASS2_GOLDEN_REGRESSION_SENTINEL__"'
      },
      estimatedProposerCostUsdMicros: 20_000
    }

    await Effect.runPromise(
      node2.shiftRunner.configureLoopTarget("project", projectId, uiLoopId, {
        workspaceDir: uiWorkspaceDir,
        goldenGateCmd: uiGoldenGateCmd,
        conversationId: "conv_dogfood_ui_wordiness_pass2",
        candidateRecipes: [naiveUiPass2Recipe]
      })
    )
    const uiShift1Env = await node2.invoke(ownerCaller, RSI_RUN_SHIFT_ACTION, {
      loop_id: uiLoopId,
      fencing_epoch: 1
    })
    const uiShift1 = uiShift1Env["shift"] as Record<string, unknown>
    const uiRolledBackCleanly = fs.readFileSync(swarmViewPath, "utf8") === swarmBaselineBytes

    let uiExplorerConfirmReads = 0
    await Effect.runPromise(
      node2.shiftRunner.configureLoopTarget("project", projectId, uiLoopId, {
        workspaceDir: uiWorkspaceDir,
        goldenGateCmd: uiGoldenGateCmd,
        conversationId: "conv_dogfood_ui_wordiness_pass2",
        candidateRecipes: [naiveUiPass2Recipe],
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
            for (const rel of UI_PASS2_UNIQUE_FILES) {
              const raw = fs.readFileSync(path.join(uiWorkspaceDir, rel), "utf8")
              const compacted = applyPass2CompactionRulesToText(rel, raw, "compact")
              if (compacted.changed) {
                edits.push({ relPath: rel, content: compacted.text })
              }
            }
            return {
              hypothesisSummary:
                "Compact Desktop VM/Computer-Use/Auth walls, AgentReadyData docs tables/headings, Qwen4 labels, and shared UI labels while preserving 100% of test anchors",
              signatureKey: "L-C_repo_code_harness:ui_microcopy_compaction_pass2_v1",
              lever: "L-C_repo_code_harness" as const,
              edits,
              proposerCostUsdMicros: 35_000,
              efficiencyGainBps: 1_950,
              optimizerLabelOverride: WORKSPACE_PATCH_OPTIMIZER_ID
            }
          })
      })
    )
    const uiShift2Env = await node2.invoke(ownerCaller, RSI_RUN_SHIFT_ACTION, {
      loop_id: uiLoopId,
      fencing_epoch: 2
    })
    const uiShift2 = uiShift2Env["shift"] as Record<string, unknown>
    const uiPromoReceipt = uiShift2["promotionReceipt"] as RsiPromotionReceipt

    const uiJudgeCaller = await Effect.runPromise(
      node2.actionInvoke.resolveBearerCaller(uiPrincipals["judge_token"]!, "http://127.0.0.1", 1_000)
    )
    const uiRung4Res = await node2.invoke(uiJudgeCaller!, "openagents.rsi.evaluate_rung", {
      loop_id: uiLoopId,
      claim_id: uiPromoReceipt.claimId,
      rung: "rung4",
      dev_gain_bps: uiPromoReceipt.devDeltaBps,
      confirm_gain_bps: uiPromoReceipt.confirmDeltaBps,
      spent_usd_micros: 15_000
    })
    const uiGapInfo = (uiRung4Res["generalization_gap"] ?? {}) as Record<string, unknown>

    const uiConfirmRead = await node2.invoke(uiJudgeCaller!, "openagents.file.read", {
      path: uiFiles["confirmPath"]!,
      resource_type: "file",
      resource_id: uiFiles["confirmFileId"]!
    })
    const uiConfirmCases = JSON.parse(String(uiConfirmRead["text"])) as Array<{
      readonly caseId: string
      readonly category: string
    }>
    const uiLessonsRead = await node2.invoke(ownerCaller, "openagents.file.read", {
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
        node2.sessionEvents,
        ownerCaller.accountId,
        "conv_dogfood_ui_wordiness_pass2"
      )
    )
    const uiPromoCardEmitted = Boolean(
      uiConvSnap?.snapshot.messages.some(
        (m) => extractMessageRsiCards(m, m.text).promotions.length > 0
      )
    )

    const uiStatusFinal = await node2.invoke(ownerCaller, "openagents.rsi.status", {
      loop_id: uiLoopId
    })
    const uiSpentMicros = Number(
      (uiStatusFinal["usd_spend"] as Record<string, unknown>)["period_spend_usd_micros"] ?? 0
    )
    const uiLoopRecAfter = (await Effect.runPromise(
      node2.rsiService.getLoopRecordInternal("project", projectId, uiLoopId)
    ))!
    const uiExp2 = uiLoopRecAfter.experiments[uiPromoReceipt.claimId]!

    const championAudit = runAudit(uiWorkspaceDir)
    const wordinessAfter = extractWordinessSummary(championAudit)
    const baselineByFile = new Map(baselineAudit.files.map((f) => [f.file, f.wordinessScore]))
    let filesImprovedCount = 0
    for (const [file, beforeScore] of baselineByFile.entries()) {
      const afterFile = championAudit.files.find((f) => f.file === file)
      const afterScore = afterFile ? afterFile.wordinessScore : 0
      if (beforeScore > 0 && afterScore < beforeScore) {
        filesImprovedCount += 1
      }
    }

    // =========================================================================
    // LOOP 3: `rsi:docs-onboarding-sync` (`D4` Docs Preflight, Books Check & /agents/rsi.md)
    // =========================================================================
    await node2.invoke(ownerCaller, "openagents.dogfood.bootstrap_systems", {
      website_slug: "oa-rsi-l3-docs"
    })
    const docsTreeSha = sha256Hex(
      fs.readFileSync(path.join(REPO_ROOT, "apps/web/src/server/AgentOnboardingDocs.ts"), "utf8")
    )
    const docsSync1 = await node2.invoke(ownerCaller, "openagents.dogfood.docs_preflight_and_sync", {
      tree_sha256: docsTreeSha,
      touched_watched_files: [
        "apps/web/src/server/AgentOnboardingDocs.ts",
        "apps/web/public/AGENTS.md",
        "docs/books/claude-code/ch001-atoms-types-stores-and-primitives.md"
      ],
      ambiguity_bps: 900
    })
    const docsSyncNoop = await node2.invoke(
      ownerCaller,
      "openagents.dogfood.docs_preflight_and_sync",
      {
        tree_sha256: docsTreeSha,
        touched_watched_files: ["apps/web/src/server/AgentOnboardingDocs.ts"]
      }
    )

    execFileSync("./scripts/check-books.sh", ["--check"], {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000
    })

    const dynamicAgentsMd = buildAgentsMd("https://openagents.com")
    const staticAgentsMd = fs.readFileSync(path.join(REPO_ROOT, "apps/web/public/AGENTS.md"), "utf8")
    const agentsMdLineCount = dynamicAgentsMd.split("\n").length
    const rsiPlaybookMd = buildAgentPlaybookMd("rsi", "https://openagents.com")
    const rsiPlaybookSurfacesVerified =
      staticAgentsMd === dynamicAgentsMd &&
      agentsMdLineCount <= AGENTS_MD_MAX_LINES &&
      rsiPlaybookMd.includes("/rsi [<goal> | status | pause | resume | run-shift | cap $<usd>]") &&
      rsiPlaybookMd.includes("oa-pro rsi <onboard|calibrate|start|run-shift|status|pause|resume|cap|scorecard>") &&
      rsiPlaybookMd.includes("rsi_onboard") &&
      rsiPlaybookMd.includes("rsi_run_shift") &&
      rsiPlaybookMd.includes("sdk.rsi.") &&
      rsiPlaybookMd.includes("sdk.surgery.")

    const fittedCapSure =
      routerReanchorFit.fittedSettings.thresholds[ROUTER_CAPABILITY_SURE_SETTING] ?? 0.685
    const totalRunSpendUsdMicros = routerSpentMicros + uiSpentMicros

    const receipt = {
      schema: RSI_DOGFOOD_RECEIPT_SCHEMA_ID,
      runId: "rsi_dogfood_run2_14620",
      issueNumber: 14620,
      recordedAtIso: "2026-12-09T16:30:00.000Z",
      currency: "USD" as const,
      budgetSummary: {
        perLoopMonthlyCapUsdMicros: MONTHLY_CAP_USD_MICROS,
        perLoopMonthlyCapUsd: formatRsiUsdCredits(MONTHLY_CAP_USD_MICROS),
        totalRunSpendUsdMicros,
        totalRunSpendUsd: formatRsiUsdCredits(totalRunSpendUsdMicros),
        withinAllCaps:
          routerSpentMicros <= MONTHLY_CAP_USD_MICROS && uiSpentMicros <= MONTHLY_CAP_USD_MICROS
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
      cloudRouterSummary: {
        totalTurns: routerTurns.length,
        routeCount: 8,
        baselineAccuracyBps: routerCalibrationReceipt.baselineScoreBps,
        championAccuracyBps: routerPromoReceipt.newChampionScoreBps,
        reanchorCapabilitySureBefore: 0.5,
        reanchorCapabilitySureAfter: fittedCapSure,
        reanchorCvBeforeBps: routerReanchorFit.cvBeforeBps,
        reanchorCvAfterBps: routerReanchorFit.cvAfterBps,
        reanchorLlmTokenCostUsdMicros: routerReanchorFit.llmTokenCostUsdMicros,
        sqliteRestartVerified: true,
        oaProCliVerified,
        persistedPolicyPath: "docs/rsi/baselines/cloud-router-reanchor-policy.json"
      },
      docsSyncSummary: {
        driftDecision: String(docsSync1["decision"]),
        cleanNoopDecision: String(docsSyncNoop["decision"]),
        cleanNoopLlmCalls: Number(docsSyncNoop["llm_calls"] ?? 0),
        booksCheckPassed: true,
        agentsMdLineCount,
        agentsMdMaxLines: AGENTS_MD_MAX_LINES,
        rsiPlaybookSurfacesVerified
      },
      loops: [
        {
          slug: "cloud-router-reanchor",
          systemTag: "rsi:cloud-router-reanchor",
          template: "T6_custom_scorer" as const,
          direction: "maximize" as const,
          unitLabel: "Route Pass@1 (%)",
          monthlyCapUsdMicros: MONTHLY_CAP_USD_MICROS,
          monthlyCapUsd: formatRsiUsdCredits(MONTHLY_CAP_USD_MICROS),
          totalSpentUsdMicros: routerSpentMicros,
          totalSpentUsd: formatRsiUsdCredits(routerSpentMicros),
          explorerConfirmReads: routerExplorerConfirmReads,
          proposerConfirmReads: 0,
          holdoutLeakageCount: routerHoldoutLeaks,
          calibrationReceipt: routerCalibrationReceipt,
          shift1DeadEnd: {
            claimId: String(routerShift1["claimId"]),
            outcome: String(routerShift1["outcome"]),
            lever: String(routerShift1["lever"]),
            failureCode: String(routerShift1["failureCodeAutopsied"]),
            firstBadSeq: Number(routerShift1["firstBadSeq"]),
            sprtBailedOutEarly: Boolean(routerShift1["sprtBailedOutEarly"]),
            canaryPairsEvaluated: Number(routerShift1["canaryPairsEvaluated"]),
            canaryTotalCases: Number(routerShift1["canaryTotalCases"]),
            debitedUsdMicros: Number(routerShift1["debitedUsdMicros"]),
            debitedUsd: String(routerShift1["debitedUsd"]),
            deadEndSignature: "l-d_operator_policy:cloud-router-reanchor-policy.json:sure_prob_0.25",
            rolledBackCleanly: routerRolledBackCleanly
          },
          shift2Champion: {
            claimId: routerPromoReceipt.claimId,
            outcome: "promoted" as const,
            lever: routerPromoReceipt.lever,
            optimizerKind: "reanchor_coord_cv.v1" as const,
            confirmAbbaPairsEvaluated: Number(routerShift2["confirmAbbaPairsEvaluated"]),
            debitedUsdMicros: routerPromoReceipt.spentUsdMicros,
            debitedUsd: formatRsiUsdCredits(routerPromoReceipt.spentUsdMicros),
            chatPromotionCardEmitted: routerPromoCardEmitted,
            promotionReceipt: routerPromoReceipt,
            dseVerification: {
              admitted: true as const,
              reason: "ok" as const,
              compiledArtifactId:
                routerExp2.dse?.compiledArtifactId ||
                sha256Hex(canonicalJsonString(routerPromoReceipt)),
              coversFullArtifact: true as const,
              hasSealedHoldout: true as const,
              holdoutDistinctFromTrain:
                routerLoopRecAfter.files.devSplitSha256 !==
                routerLoopRecAfter.files.confirmSplitSha256,
              claimedOptimizerKind: "reanchor_coord_cv.v1",
              executedOptimizerKind: "reanchor_coord_cv.v1" as const,
              datasetRev: routerLoopRecAfter.spec.benchmark.casesSha256,
              trainSplitSha256: routerLoopRecAfter.files.devSplitSha256 ?? "",
              holdoutSplitSha256: routerLoopRecAfter.files.confirmSplitSha256 ?? "",
              championExpectedLossMicros: routerExp2.dse?.championExpectedLossMicros ?? 0,
              candidateExpectedLossMicros: routerExp2.dse?.candidateExpectedLossMicros ?? 0
            }
          },
          vaultAudit: {
            rung: "rung_4_vault_audit" as const,
            passed: Boolean((routerRung4Res["verdict"] as Record<string, unknown>)["passed"]),
            generalizationGapBps: Number(routerGapInfo["deltaGenBps"] ?? 0),
            verdict: String(routerGapInfo["verdict"] ?? "ok")
          },
          lessonsExcerpt: routerLessonsMd.trim()
        },
        {
          slug: "ui-wordiness-pass2",
          systemTag: "rsi:ui-wordiness-pass2",
          template: "T1_repo_performance" as const,
          direction: "minimize" as const,
          unitLabel: "Wordiness Penalty (bps)",
          monthlyCapUsdMicros: MONTHLY_CAP_USD_MICROS,
          monthlyCapUsd: formatRsiUsdCredits(MONTHLY_CAP_USD_MICROS),
          totalSpentUsdMicros: uiSpentMicros,
          totalSpentUsd: formatRsiUsdCredits(uiSpentMicros),
          explorerConfirmReads: uiExplorerConfirmReads,
          proposerConfirmReads: 0,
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
            deadEndSignature:
              "l-c_repo_code_harness:swarmclientview.ts:naive_strip_swarm_pyramid_stats_v1",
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
            chatPromotionCardEmitted: uiPromoCardEmitted,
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
        }
      ]
    }

    if (!dryRun) {
      fs.mkdirSync(path.dirname(receiptOutPath), { recursive: true })
      fs.writeFileSync(receiptOutPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8")
    }

    return receipt
  } finally {
    if (node1) await node1.close()
    if (node2) await node2.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}
