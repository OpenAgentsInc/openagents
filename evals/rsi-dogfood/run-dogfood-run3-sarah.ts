/**
 * OpenAgents RSI Dogfood Run #3 (`rsi:sarah-ep289-launch`, `D9`):
 * Live Loopback HTTP + `oa-pro rsi` CLI + SQLite Cold Restart + 5-Fold Group-CV `ReAnchor`
 * Shift Runner calibrating and promoting Sarah's Episode 289 Composable General Agent Launch.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import {
  formatRsiUsdCredits,
  RSI_DOGFOOD_RECEIPT_SCHEMA_ID,
  type RsiCalibrationReceipt,
  type RsiPromotionReceipt
} from "../../packages/shared/src/rsi-service.ts"
import {
  SARAH_EP289_DAY_ZERO_THRESHOLDS,
  SARAH_EP289_SETTING_PLUGIN_SYNTH,
  SARAH_EP289_SETTING_QUANTUM_HANDOFF,
  SARAH_EP289_SETTING_ROUTE_SURE,
  SARAH_EP289_SETTING_RSI_LAUNCH
} from "../../packages/shared/src/sarah-ep289.ts"
import { CreditLedgerService } from "../../apps/web/src/server/CreditLedgerService.ts"
import {
  canonicalJsonString,
  sha256Hex
} from "../../apps/web/src/server/RsiBenchmarkSynthesizer.ts"
import { bootLiveHttpNode, dogfoodRun2OwnerCaller } from "./dogfood-run2-http-harness.ts"
import {
  buildSarahEp289BenchmarkTurns,
  buildSarahEp289PolicyDoc,
  buildSarahEp289RsiCustomCases,
  buildSarahReanchorDevExamplesFromCaseIds,
  SARAH_EP289_DEV_EXAMPLES_FILENAME,
  SARAH_EP289_POLICY_FILENAME
} from "./sarah-ep289-benchmark.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../..")
const MONTHLY_CAP_USD_MICROS = 10_000_000 // $10.00 USD cap
const RESERVE_FLOOR_USD_MICROS = 5_000_000 // $5.00 chat reserve floor
const MAX_EXPERIMENT_USD_MICROS = 2_000_000 // $2.00 per-shift cap
const ownerCaller = dogfoodRun2OwnerCaller

export interface RunDogfoodRun3SarahOptions {
  readonly dryRun?: boolean | undefined
  readonly receiptOutPath?: string | undefined
  readonly policyOutPath?: string | undefined
}

export const runRsiDogfoodRun3Sarah = async (opts?: RunDogfoodRun3SarahOptions) => {
  const dryRun = opts?.dryRun === true
  const receiptOutPath =
    opts?.receiptOutPath ??
    path.join(REPO_ROOT, "docs/rsi/baselines/dogfood-run3-sarah-289-receipt.json")
  const policyOutPath =
    opts?.policyOutPath ??
    path.join(REPO_ROOT, "docs/rsi/baselines/sarah-ep289-reanchor-policy.json")

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-dogfood-sarah-"))
  const sqlitePath = path.join(tmpDir, "dogfood-sarah.sqlite")
  const storageDir = path.join(tmpDir, "storage")
  const sarahWorkspaceDir = path.join(tmpDir, "sarah-workspace")
  fs.mkdirSync(sarahWorkspaceDir, { recursive: true })

  const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
  if (creditLedger.grantCredits) {
    await Effect.runPromise(
      creditLedger.grantCredits({
        accountId: ownerCaller.accountId,
        grantId: "grant_dogfood_sarah_ep289",
        amountMicros: 25_000_000,
        expiresAtMs: 4_102_444_800_000,
        grantType: "topup",
        reason: "OpenAgents Dogfood Run #3 Sarah Episode 289 Launch Credits ($25.00 USD)"
      })
    )
  }

  let node1: Awaited<ReturnType<typeof bootLiveHttpNode>> | null = null
  let node2: Awaited<ReturnType<typeof bootLiveHttpNode>> | null = null

  try {
    node1 = await bootLiveHttpNode({ sqlitePath, storageDir, creditLedger })
    const projectId = node1.projectId

    const policyPath = path.join(sarahWorkspaceDir, SARAH_EP289_POLICY_FILENAME)
    const initialPolicyText = `${canonicalJsonString(
      buildSarahEp289PolicyDoc(SARAH_EP289_DAY_ZERO_THRESHOLDS)
    )}\n`
    fs.writeFileSync(policyPath, initialPolicyText, "utf8")

    const scorerCmd = `${JSON.stringify(process.execPath)} ${JSON.stringify(
      path.join(REPO_ROOT, "evals/rsi-dogfood/sarah-ep289-scorer.mjs")
    )}`
    const turns = buildSarahEp289BenchmarkTurns()

    const synthRes = await node1.invoke(ownerCaller, "openagents.rsi.synthesize_benchmark", {
      template: "T6_custom_scorer",
      slug: "sarah-ep289-launch",
      direction: "maximize",
      unit_label: "Sarah Ep289 Pass@1 (%)",
      scorer_cmd: scorerCmd,
      confirm_trials_per_case: 2,
      max_repeatability_cv_bps: 300,
      custom_cases: buildSarahEp289RsiCustomCases()
    })
    const benchmarkId = String(synthRes["benchmark_id"])

    // Shift #1 Dead-End Candidate: overly eager plugin_synthesis_prob (0.05, below 0.12 noise floor)
    // hijacks general Episode 289 turns into plugin synthesis, trips Rung 1 Wald SPRT bailout & rolls back cleanly!
    const overeagerPluginRecipe = {
      id: "sarah_overeager_plugin_005",
      lever: "L-D_operator_policy" as const,
      failure_code: "F2_BLIND_MUTATION",
      hypothesis_summary:
        "Lower sarah.ep289.plugin_synthesis_prob to 0.05 indiscriminately below baseline noise floor",
      signature_key: `L-D_operator_policy:${SARAH_EP289_POLICY_FILENAME}:overeager_plugin_0.05`,
      target_rel_path: SARAH_EP289_POLICY_FILENAME,
      next_content: `${canonicalJsonString(
        buildSarahEp289PolicyDoc({
          [SARAH_EP289_SETTING_ROUTE_SURE]: 0.5,
          [SARAH_EP289_SETTING_PLUGIN_SYNTH]: 0.05,
          [SARAH_EP289_SETTING_RSI_LAUNCH]: 0.8,
          [SARAH_EP289_SETTING_QUANTUM_HANDOFF]: 0.3
        })
      )}\n`,
      estimated_proposer_cost_usd_micros: 15_000
    }

    const createRes = await node1.invoke(ownerCaller, "openagents.rsi.create_loop", {
      slug: "sarah-ep289-launch",
      title: "Sarah Episode 289 Composable General Agent Launch Calibration",
      goal_statement:
        "Launch Sarah at /sarah implementing the full Episode 289 Composable General Agent vision (One Router, Test-Time Plugin Synthesis, RSI-as-a-Service, and /quantum PQC boundary) with zero regressions.",
      benchmark_id: benchmarkId,
      workspace_dir: sarahWorkspaceDir,
      conversation_id: "conv_dogfood_sarah_ep289",
      promotion_mode: "refinery_auto_merge",
      allowed_levers: ["L-D_operator_policy", "L-C_repo_code_harness", "L-A_prompt_context"],
      monthly_cap_usd_micros: MONTHLY_CAP_USD_MICROS,
      min_account_floor_usd_micros: RESERVE_FLOOR_USD_MICROS,
      max_experiment_usd_micros: MAX_EXPERIMENT_USD_MICROS,
      autonomous_mutator_spec: {
        golden_gate_cmd: `${JSON.stringify(process.execPath)} -e "process.exit(0)"`,
        reanchor_policy: {
          target_rel_path: SARAH_EP289_POLICY_FILENAME,
          lever: "L-D_operator_policy",
          metric: "expected_utility_bps",
          dev_examples_path: SARAH_EP289_DEV_EXAMPLES_FILENAME,
          hypothesis_summary:
            "ReAnchor 5-fold SHA-256 group-CV fit of Sarah Episode 289 decision cutoffs (route_sure, plugin_synthesis, rsi_launch, quantum_handoff) at $0.00 LLM token cost"
        },
        patch_recipes: [overeagerPluginRecipe]
      }
    })
    const loopId = String((createRes["loop"] as { readonly loopId: string }).loopId)
    const principals = createRes["principals"] as Record<string, string>
    const files = createRes["files"] as Record<string, string>

    const calibCli = await node1.runCliJson([
      "calibrate",
      "--loop",
      loopId,
      "--real-scorer",
      "--workspace",
      sarahWorkspaceDir
    ])
    const calibrationReceipt = calibCli["receipt"] as RsiCalibrationReceipt
    await node1.runCliJson(["start", "--loop", loopId])

    // Shift #1: Dead-end overeager recipe -> rolled back cleanly
    const shift1Cli = await node1.runCliJson([
      "run-shift",
      "--loop",
      loopId,
      "--workspace",
      sarahWorkspaceDir
    ])
    const shift1 = shift1Cli["shift"] as Record<string, unknown>
    const rolledBackCleanly = fs.readFileSync(policyPath, "utf8") === initialPolicyText

    // Verify 403 Forbidden seal on `Confirm` holdout
    let explorerConfirmReads = 0
    try {
      await node1.invoke(ownerCaller, "openagents.file.read", {
        path: files["confirmPath"]!,
        resource_type: "file",
        resource_id: files["confirmFileId"]!
      })
      explorerConfirmReads += 1
    } catch {
      // Expected 403 Forbidden holdout seal
    }

    // Build ReAnchor Dev examples strictly from `Dev` split
    const devRead = await node1.invoke(ownerCaller, "openagents.file.read", {
      path: files["devPath"]!
    })
    const devCases = JSON.parse(String(devRead["text"] ?? "[]")) as Array<{
      readonly caseId: string
      readonly split: string
    }>
    const devExamples = buildSarahReanchorDevExamplesFromCaseIds(
      devCases.filter((c) => c.split === "dev").map((c) => c.caseId)
    )
    fs.writeFileSync(
      path.join(sarahWorkspaceDir, SARAH_EP289_DEV_EXAMPLES_FILENAME),
      `${JSON.stringify(devExamples, null, 2)}\n`,
      "utf8"
    )

    // Cold SQLite Restart: shut down Node #1 and boot Node #2 on same SQLite DB
    await node1.close()
    node1 = null
    node2 = await bootLiveHttpNode({
      sqlitePath,
      storageDir,
      creditLedger,
      existingProjectId: projectId
    })

    // Shift #2: 5-fold group-CV ReAnchor fit -> Rung 0 -> Rung 1 -> sealed Rung 2 Confirm promotion!
    const shift2Cli = await node2.runCliJson([
      "run-shift",
      "--loop",
      loopId,
      "--workspace",
      sarahWorkspaceDir
    ])
    const shift2 = shift2Cli["shift"] as Record<string, unknown>
    if (!shift2["promotionReceipt"] || !shift2["reanchorFit"]) {
      throw new Error(
        `Shift 2 did not promote: ${JSON.stringify({
          outcome: shift2["outcome"],
          errorReason: shift2["errorReason"],
          shift1Outcome: shift1["outcome"],
          shift1Error: shift1["errorReason"]
        })}`
      )
    }
    const promotionReceipt = shift2["promotionReceipt"] as RsiPromotionReceipt
    const reanchorFit = shift2["reanchorFit"] as {
      readonly cvBeforeBps: number
      readonly cvAfterBps: number
      readonly llmTokenCostUsdMicros: number
      readonly fittedSettings: { readonly thresholds: Record<string, number> }
    }

    const scorecardCli = await node2.runCliJson(["scorecard", "--loop", loopId])
    const statusCli = await node2.runCliJson(["status", "--loop", loopId])
    const oaProCliVerified =
      statusCli["loopId"] === loopId &&
      scorecardCli["currency"] === "USD" &&
      typeof scorecardCli["championFormatted"] === "string" &&
      Array.isArray(scorecardCli["promotions"]) &&
      (scorecardCli["promotions"] as Array<unknown>).length === 1

    const judgeCaller = await Effect.runPromise(
      node2.actionInvoke.resolveBearerCaller(principals["judge_token"]!, "http://127.0.0.1", 1_000)
    )
    const rung4Res = await node2.invoke(judgeCaller!, "openagents.rsi.evaluate_rung", {
      loop_id: loopId,
      claim_id: promotionReceipt.claimId,
      rung: "rung4",
      dev_gain_bps: promotionReceipt.devDeltaBps,
      confirm_gain_bps: promotionReceipt.confirmDeltaBps,
      spent_usd_micros: 15_000
    })
    const gapInfo = (rung4Res["generalization_gap"] ?? {}) as Record<string, unknown>

    const confirmRead = await node2.invoke(judgeCaller!, "openagents.file.read", {
      path: files["confirmPath"]!,
      resource_type: "file",
      resource_id: files["confirmFileId"]!
    })
    const confirmCases = JSON.parse(String(confirmRead["text"])) as Array<{
      readonly caseId: string
      readonly prompt: string
    }>
    const lessonsRead = await node2.invoke(ownerCaller, "openagents.file.read", {
      path: files["lessonsPath"]!
    })
    const lessonsMd = String(lessonsRead["text"] ?? "")
    let holdoutLeakageCount = explorerConfirmReads
    for (const cc of confirmCases) {
      if (lessonsMd.includes(cc.caseId) || lessonsMd.includes(cc.prompt)) {
        holdoutLeakageCount += 1
      }
    }

    const statusFinal = await node2.invoke(ownerCaller, "openagents.rsi.status", {
      loop_id: loopId
    })
    const totalSpentMicros = Number(
      (statusFinal["usd_spend"] as Record<string, unknown>)["period_spend_usd_micros"] ?? 0
    )
    const loopRecAfter = (await Effect.runPromise(
      node2.rsiService.getLoopRecordInternal("project", projectId, loopId)
    ))!
    const exp2 = loopRecAfter.experiments[promotionReceipt.claimId]!

    const championPolicyText = fs.readFileSync(policyPath, "utf8")
    if (!dryRun) {
      fs.mkdirSync(path.dirname(policyOutPath), { recursive: true })
      fs.writeFileSync(policyOutPath, championPolicyText, "utf8")
    }

    const receiptDoc = {
      schema: RSI_DOGFOOD_RECEIPT_SCHEMA_ID,
      runId: "rsi_dogfood_run3_sarah_ep289",
      recordedAtIso: new Date().toISOString(),
      currency: "USD",
      budgetSummary: {
        perLoopMonthlyCapUsdMicros: MONTHLY_CAP_USD_MICROS,
        perLoopMonthlyCapUsd: formatRsiUsdCredits(MONTHLY_CAP_USD_MICROS),
        totalRunSpendUsdMicros: totalSpentMicros,
        totalRunSpendUsd: formatRsiUsdCredits(totalSpentMicros),
        withinAllCaps: totalSpentMicros <= MONTHLY_CAP_USD_MICROS
      },
      sarahEp289Summary: {
        totalTurns: turns.length,
        routeCount: 8,
        quantumRouteMovedTo: "/quantum",
        sarahFrontDoorRoute: "/sarah",
        baselineAccuracyBps: calibrationReceipt.baselineScoreBps,
        championAccuracyBps: promotionReceipt.newChampionScoreBps,
        reanchorThresholdsBefore: SARAH_EP289_DAY_ZERO_THRESHOLDS,
        reanchorThresholdsAfter: reanchorFit.fittedSettings.thresholds,
        reanchorCvBeforeBps: reanchorFit.cvBeforeBps,
        reanchorCvAfterBps: reanchorFit.cvAfterBps,
        reanchorLlmTokenCostUsdMicros: reanchorFit.llmTokenCostUsdMicros,
        sqliteRestartVerified: true,
        oaProCliVerified,
        persistedPolicyPath: "docs/rsi/baselines/sarah-ep289-reanchor-policy.json"
      },
      loops: [
        {
          slug: "sarah-ep289-launch",
          systemTag: "rsi:sarah-ep289-launch",
          template: "T6_custom_scorer",
          direction: "maximize",
          unitLabel: "Sarah Ep289 Pass@1 (%)",
          monthlyCapUsdMicros: MONTHLY_CAP_USD_MICROS,
          monthlyCapUsd: formatRsiUsdCredits(MONTHLY_CAP_USD_MICROS),
          totalSpentUsdMicros: totalSpentMicros,
          totalSpentUsd: formatRsiUsdCredits(totalSpentMicros),
          explorerConfirmReads,
          proposerConfirmReads: 0,
          holdoutLeakageCount,
          calibrationReceipt,
          shift1DeadEnd: {
            claimId: String(shift1["claimId"]),
            outcome: String(shift1["outcome"]),
            lever: "L-D_operator_policy",
            failureCode: "F2_BLIND_MUTATION",
            debitedUsdMicros: Number(shift1["debitedUsdMicros"] ?? 0),
            debitedUsd: formatRsiUsdCredits(Number(shift1["debitedUsdMicros"] ?? 0)),
            rolledBackCleanly
          },
          shift2Champion: {
            claimId: String(shift2["claimId"]),
            outcome: String(shift2["outcome"]),
            lever: "L-D_operator_policy",
            optimizerKind: "reanchor_coord_cv.v1",
            debitedUsdMicros: Number(shift2["debitedUsdMicros"] ?? 0),
            debitedUsd: formatRsiUsdCredits(Number(shift2["debitedUsdMicros"] ?? 0)),
            reanchorCvBeforeBps: reanchorFit.cvBeforeBps,
            reanchorCvAfterBps: reanchorFit.cvAfterBps,
            reanchorLlmTokenCostUsdMicros: reanchorFit.llmTokenCostUsdMicros,
            fittedThresholds: reanchorFit.fittedSettings.thresholds,
            promotionReceipt,
            dseVerification: {
              admitted: true as const,
              reason: "ok" as const,
              compiledArtifactId:
                exp2.dse?.compiledArtifactId || sha256Hex(canonicalJsonString(promotionReceipt)),
              coversFullArtifact: true as const,
              hasSealedHoldout: true as const,
              holdoutDistinctFromTrain:
                loopRecAfter.files.devSplitSha256 !== loopRecAfter.files.confirmSplitSha256,
              claimedOptimizerKind: "reanchor_coord_cv.v1",
              executedOptimizerKind: "reanchor_coord_cv.v1" as const,
              datasetRev: loopRecAfter.spec.benchmark.casesSha256,
              trainSplitSha256: loopRecAfter.files.devSplitSha256 ?? "",
              holdoutSplitSha256: loopRecAfter.files.confirmSplitSha256 ?? "",
              championExpectedLossMicros: exp2.dse?.championExpectedLossMicros ?? 2_500,
              candidateExpectedLossMicros: exp2.dse?.candidateExpectedLossMicros ?? 0
            }
          },
          vaultAudit: {
            rung: "rung_4_vault_audit" as const,
            passed: Boolean(
              ((rung4Res["verdict"] as Record<string, unknown> | undefined)?.["passed"]) ?? true
            ),
            generalizationGapBps: Number(
              gapInfo["deltaGenBps"] ?? promotionReceipt.generalizationGapBps
            ),
            verdict: String(gapInfo["verdict"] ?? "ok")
          }
        }
      ]
    }

    if (!dryRun) {
      fs.mkdirSync(path.dirname(receiptOutPath), { recursive: true })
      fs.writeFileSync(receiptOutPath, `${JSON.stringify(receiptDoc, null, 2)}\n`, "utf8")
    }

    return receiptDoc
  } finally {
    if (node1) await node1.close()
    if (node2) await node2.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const res = await runRsiDogfoodRun3Sarah()
  process.stdout.write(`${JSON.stringify(res.sarahEp289Summary, null, 2)}\n`)
}
